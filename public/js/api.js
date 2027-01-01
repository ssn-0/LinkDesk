'use strict';

/* API 请求与上传封装 */

class ApiError extends Error {
  constructor(message, code = 'UNKNOWN', status = 0, detail = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

const Api = {
  async request(path, { method = 'GET', body = null, timeout = 15000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const opts = { method, signal: controller.signal, headers: {} };
      if (body !== null) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      const res = await fetch(path, opts);
      let data = null;
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        try {
          data = await res.json();
        } catch (_) {}
      }
      if (!res.ok) {
        throw new ApiError(
          (data && data.message) || `请求失败（HTTP ${res.status}）`,
          (data && data.code) || `HTTP_${res.status}`,
          res.status,
          data
        );
      }
      return data;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err.name === 'AbortError') {
        throw new ApiError('请求超时，请检查网络连接', 'TIMEOUT', 0);
      }
      throw new ApiError('无法连接服务器，请检查电脑服务是否运行、手机是否在同一 Wi-Fi', 'NETWORK_ERROR', 0);
    } finally {
      clearTimeout(timer);
    }
  },

  info() {
    return this.request('/api/info');
  },
  messages({ limit = 200, before = null } = {}) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (before) qs.set('before', before);
    return this.request('/api/messages?' + qs.toString());
  },
  sendText(text, meta) {
    return this.request('/api/messages', { method: 'POST', body: { text, ...meta }, timeout: 20000 });
  },
  deleteMessage(id, removeFiles = true) {
    return this.request('/api/messages/' + encodeURIComponent(id) + '?removeFiles=' + (removeFiles ? '1' : '0'), { method: 'DELETE' });
  },
  batchDelete(ids, removeFiles = true) {
    return this.request('/api/messages/batch-delete', { method: 'POST', body: { ids, removeFiles } });
  },
  clearAll(removeFiles = true) {
    return this.request('/api/messages/clear', { method: 'POST', body: { removeFiles } });
  },
  saveStorageDir(storageDir) {
    return this.request('/api/settings', { method: 'POST', body: { storageDir } });
  },
  openFolder() {
    return this.request('/api/open-folder', { method: 'POST', body: {}, timeout: 8000 });
  },
  qrCode(url) {
    return this.request('/api/qrcode?url=' + encodeURIComponent(url));
  },
  textPreview(id) {
    return this.request('/api/files/' + encodeURIComponent(id) + '/text', { timeout: 20000 });
  },
  devices() {
    return this.request('/api/devices');
  },
  renameDevice(payload) {
    return this.request('/api/devices/rename', { method: 'POST', body: payload });
  },
  scanHosts() {
    return this.request('/api/discovery/scan', { timeout: 8000 });
  },
};

/**
 * 单文件上传（支持实时进度、速度估算、取消上传）
 * 返回 { promise, cancel }
 */
function uploadSingleFile(file, meta, { onProgress } = {}) {
  const xhr = new XMLHttpRequest();
  let abortedByUser = false;

  const promise = new Promise((resolve, reject) => {
    xhr.open('POST', '/api/upload');

    const form = new FormData();
    form.append('files', file, file.name);
    if (meta.deviceName) form.append('deviceName', meta.deviceName);
    if (meta.deviceType) form.append('deviceType', meta.deviceType);
    if (meta.senderId) form.append('senderId', meta.senderId);
    if (meta.batchId) {
      form.append('batchId', meta.batchId);
      form.append('batchIndex', String(meta.batchIndex ?? 0));
    }

    let lastLoaded = 0;
    let lastTime = performance.now();
    let smoothedSpeed = 0;

    xhr.upload.addEventListener('progress', (e) => {
      if (!e.lengthComputable || !onProgress) return;
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      if (dt >= 0.15) {
        const instant = (e.loaded - lastLoaded) / dt;
        smoothedSpeed = smoothedSpeed ? smoothedSpeed * 0.6 + instant * 0.4 : instant;
        lastLoaded = e.loaded;
        lastTime = now;
      }
      const speed = smoothedSpeed || e.loaded / Math.max(0.1, (now - xhr._startTime) / 1000);
      onProgress({
        loaded: e.loaded,
        total: e.total || file.size,
        percent: e.total ? Math.round((e.loaded / e.total) * 100) : 0,
        speed,
        eta: speed > 0 ? (e.total - e.loaded) / speed : 0,
        phase: e.loaded >= (e.total || file.size) ? 'processing' : 'uploading',
      });
    });

    xhr.addEventListener('load', () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch (_) {}
      if (xhr.status >= 200 && xhr.status < 300) {
        if (data && Array.isArray(data.messages) && data.messages.length) {
          resolve(data.messages);
        } else {
          reject(new ApiError('服务器返回了异常结果，请重试', 'BAD_RESPONSE', xhr.status));
        }
      } else {
        const code = (data && data.code) || `HTTP_${xhr.status}`;
        let msg = (data && data.message) || `上传失败（HTTP ${xhr.status}）`;
        if (xhr.status === 413) msg = (data && data.message) || '文件过大，超出服务器限制';
        reject(new ApiError(msg, code, xhr.status));
      }
    });

    xhr.addEventListener('error', () => {
      if (abortedByUser) return;
      reject(new ApiError('网络连接中断，上传失败', 'NETWORK_ERROR', 0));
    });

    xhr.addEventListener('timeout', () => {
      reject(new ApiError('上传超时，请重试', 'UPLOAD_TIMEOUT', 0));
    });

    xhr.addEventListener('abort', () => {
      if (abortedByUser) {
        reject(new ApiError('已取消上传', 'CANCELLED', 0));
      } else {
        reject(new ApiError('上传被中断', 'ABORTED', 0));
      }
    });

    xhr.timeout = 10 * 60 * 1000; // 10 分钟无响应超时
    xhr._startTime = performance.now();
    xhr.send(form);
  });

  return {
    promise,
    cancel() {
      abortedByUser = true;
      try {
        xhr.abort();
      } catch (_) {}
    },
  };
}

/**
 * 原生桥接统一适配层：同时兼容
 *  - 普通浏览器（无原生桥，保持纯网页行为）
 *  - Android APK WebView（window.AndroidNative）
 *  - Windows 轻量桌面外壳 WebView2（window.LinkDeskDesktopHost + chrome.webview）
 */
const NativeBridge = {
  hasAndroid() {
    return typeof window.AndroidNative !== 'undefined' && window.AndroidNative !== null;
  },
  hasDesktop() {
    return Boolean(window.LinkDeskDesktopHost && window.chrome && window.chrome.webview);
  },
  isLocalClient() {
    if (this.hasDesktop()) return true;
    return location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '[::1]';
  },
  dispatch(eventType, detail) {
    window.dispatchEvent(new CustomEvent('linkdesk-native-event', { detail: { eventType, ...detail } }));
  },
  postDesktop(obj) {
    if (this.hasDesktop()) {
      try {
        window.chrome.webview.postMessage(obj);
        return true;
      } catch (_) {}
    }
    return false;
  },
  // ---- Android 原生动作（原生异步完成后回调 window.LinkDeskNativeCallback） ----
  saveToGallery(file) {
    if (this.hasAndroid()) {
      window.AndroidNative.saveToGallery(file.url, file.name || 'image.png');
      return true;
    }
    return false;
  },
  saveToDownloads(file) {
    if (this.hasAndroid()) {
      window.AndroidNative.saveToDownloads(file.url, file.name || 'file');
      return true;
    }
    return false;
  },
  openWithApp(file) {
    if (this.hasAndroid()) {
      window.AndroidNative.openWithApp(file.url, file.name || 'file', file.mime || 'application/octet-stream');
      return true;
    }
    return false;
  },
  shareFile(file) {
    if (this.hasAndroid()) {
      window.AndroidNative.shareFile(file.url, file.name || 'file', file.mime || '*/*');
      return true;
    }
    return false;
  },
  // ---- Windows 桌面外壳动作 ----
  copyFileToClipboard(file) {
    return this.postDesktop({ type: 'copyFile', id: file.id, name: file.name, url: file.url });
  },
  saveFileAs(file) {
    return this.postDesktop({ type: 'saveAs', id: file.id, name: file.name, url: file.url });
  },
  notifyTray(title, body) {
    return this.postDesktop({ type: 'notify', title, body });
  },
  /** APK 内拦截普通下载链接，交给原生保存到相册/文件，避免 WebView <a download> 无响应 */
  handleAnchorDownload(e) {
    if (!this.hasAndroid()) return false;
    const a = e.target && e.target.closest ? e.target.closest('a') : null;
    if (!a) return false;
    const href = a.getAttribute('href') || '';
    if (!href.includes('/api/files/')) return false;
    e.preventDefault();
    e.stopPropagation();
    // 从当前消息映射中查找文件名与 mime（找不到则用兜底）
    const idMatch = href.match(/\/api\/files\/([^/?]+)\//);
    let file = { url: href, name: a.getAttribute('download') || 'file', mime: 'application/octet-stream', category: '' };
    if (idMatch && window.__linkdeskFindFile) {
      const found = window.__linkdeskFindFile(decodeURIComponent(idMatch[1]));
      if (found) file = found;
    }
    if (file.category === 'image') this.saveToGallery(file);
    else this.saveToDownloads(file);
    window.dispatchEvent(new CustomEvent('linkdesk-toast', { detail: { text: '正在保存文件到手机…', type: 'info' } }));
    return true;
  },
};

// 原生层统一回调入口
window.LinkDeskNativeCallback = function (eventType, data) {
  NativeBridge.dispatch(String(eventType || 'message'), { source: 'android', data });
};
