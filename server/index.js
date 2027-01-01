'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { exec, spawn } = require('child_process');

const express = require('express');
const multer = require('multer');
const archiver = require('archiver');
const QRCode = require('qrcode');
const { WebSocketServer, WebSocket } = require('ws');

const { createStore } = require('./store');
const { classifyFile } = require('./fileTypes');
const { createDiscovery, DEFAULT_DISCOVERY_PORT } = require('./discovery');
const {
  decodeFilename,
  contentDisposition,
  decodeTextBuffer,
  parseUserAgent,
  getLanAddresses,
  ensureDirWritable,
  getDefaultRouteIp,
} = require('./utils');

  const DEFAULT_PORT = Number(process.env.PORT || process.env.LINKDESK_PORT || 8080);
const MAX_FILE_SIZE = 4 * 1024 * 1024 * 1024; // 单文件 4GB
const MAX_FILES_PER_REQUEST = 50;
const TEXT_PREVIEW_LIMIT = 2 * 1024 * 1024; // 文本预览最多读取 2MB
const STORED_ONLY_EXT = new Set([
  'zip', 'rar', '7z', 'gz', 'bz2', 'xz', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif',
  'mp4', 'mov', 'webm', 'mkv', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'pdf', 'apk', 'iso',
]);

let cachedRouteIp = null;

function buildLanUrls(port) {
  const addrs = getLanAddresses();
  addrs.sort((a, b) => {
    if (a.address === cachedRouteIp) return -1;
    if (b.address === cachedRouteIp) return 1;
    return 0;
  });
  return addrs.map((a) => ({
    address: a.address,
    interfaceName: a.name,
    url: `http://${a.address}:${port}`,
  }));
}

function getClientIp(req) {
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function isLocalRequest(req) {
  const ip = getClientIp(req);
  return ip === '127.0.0.1' || ip === '::1';
}

function startServer(options = {}) {
  const rootDir = path.resolve(__dirname, '..');
  const publicDir = path.join(rootDir, 'public');
  const dataDir = path.resolve(
    options.dataDir || process.env.LINKDESK_DATA_DIR || path.join(rootDir, 'data')
  );
  const preferredPort = options.port != null ? Number(options.port) : DEFAULT_PORT;
  const host = options.host || '0.0.0.0';
  const quiet = Boolean(options.quiet);
  const shouldOpenBrowser =
    options.openBrowser != null
      ? Boolean(options.openBrowser)
      : process.env.LINKDESK_NO_OPEN !== '1';

  const store = createStore({ dataDir });
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  // 简单 CORS（方便同一局域网内通过不同地址访问时保持一致）
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  let discovery = null;
  let ipWatchTimer = null;
  let lastLanSignature = '';
  const enableDiscovery = options.disableDiscovery !== true;
  const discoveryPortOption = options.discoveryPort != null
    ? Number(options.discoveryPort)
    : Number(process.env.LINKDESK_DISCOVERY_PORT || DEFAULT_DISCOVERY_PORT);

  /* ---------------- WebSocket 实时同步与在线设备 ---------------- */
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  // 关键：ws 会把底层 HTTP server 的 listen error 转发到 wss 触发 'error' 事件。
  // 若不监听 wss 的 error，Node EventEmitter 会同步 throw 中断进程，导致下方端口顺延逻辑无法执行！
  wss.on('error', (err) => {
    if (!quiet && err && err.code !== 'EADDRINUSE') {
      console.error('[WebSocket] 服务错误：', err.message);
    }
  });
  /** ws -> { id, name, deviceType, osName, browser, ip, connectedAt } */
  const clients = new Map();

  function sendTo(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch (_) {}
    }
  }

  function broadcast(payload) {
    const raw = JSON.stringify(payload);
    for (const ws of clients.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(raw);
        } catch (_) {}
      }
    }
  }

  function getDevicesList() {
    return Array.from(clients.values()).map((c) => ({
      id: c.id,
      senderId: c.senderId,
      name: c.name,
      deviceType: c.deviceType,
      osName: c.osName,
      browser: c.browser,
      ip: c.ip,
      connectedAt: c.connectedAt,
    }));
  }

  function broadcastDevices() {
    broadcast({ type: 'devices', devices: getDevicesList() });
  }

  wss.on('connection', (ws, req) => {
    const uaInfo = parseUserAgent(req.headers['user-agent'] || '');
    const rawIp = req.socket.remoteAddress || '';
    const ip = rawIp.replace(/^::ffff:/, '');
    ws.isAlive = true;
    const client = {
      id: crypto.randomUUID().slice(0, 8),
      senderId: null,
      name: uaInfo.defaultName,
      deviceType: uaInfo.deviceType,
      osName: uaInfo.osName,
      browser: uaInfo.browser,
      ip,
      connectedAt: Date.now(),
    };
    clients.set(ws, client);

    sendTo(ws, {
      type: 'welcome',
      clientId: client.id,
      serverTime: Date.now(),
    });
    broadcastDevices();

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data) => {
      if (data.length > 64 * 1024) return;
      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch (_) {
        return;
      }
      if (msg.type === 'ping') {
        ws.isAlive = true;
        sendTo(ws, { type: 'pong', ts: Date.now() });
      } else if (msg.type === 'hello') {
        if (typeof msg.senderId === 'string' && msg.senderId.trim()) {
          client.senderId = msg.senderId.trim().slice(0, 64);
        }
        if (['desktop', 'mobile', 'tablet'].includes(msg.deviceType)) {
          client.deviceType = msg.deviceType;
        }
        // 优先使用服务端持久记忆中的备注名（例如从另一台设备帮它改的名）
        const remembered = client.senderId ? store.getDeviceProfile(client.senderId) : null;
        if (remembered) {
          client.name = remembered;
        } else if (typeof msg.name === 'string' && msg.name.trim()) {
          client.name = msg.name.trim().slice(0, 40);
        }
        if (remembered) {
          // 通知客户端同步本地保存的设备名
          sendTo(ws, { type: 'profile:name', name: remembered });
        }
        broadcastDevices();
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      broadcastDevices();
    });
    ws.on('error', () => {});
  });

  const heartbeatTimer = setInterval(() => {
    for (const ws of clients.keys()) {
      if (ws.isAlive === false) {
        try {
          ws.terminate();
        } catch (_) {}
        clients.delete(ws);
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch (_) {}
    }
  }, 30000);
  heartbeatTimer.unref?.();

  /* ---------------- 工具函数 ---------------- */
  function asyncWrap(fn) {
    return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  }

  function apiError(status, code, message, detail) {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    if (detail) err.detail = detail;
    return err;
  }

  function resolveDeviceType(reqType, reqUa) {
    if (['desktop', 'mobile', 'tablet'].includes(reqType)) return reqType;
    return parseUserAgent(reqUa || '').deviceType;
  }

  async function makeQrDataUrl(text) {
    return QRCode.toDataURL(text, {
      margin: 1,
      width: 320,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    });
  }

  async function getInfoPayload(port) {
    const lanUrls = buildLanUrls(port);
    const localUrl = `http://localhost:${port}`;
    const primaryUrl = lanUrls.length ? lanUrls[0].url : localUrl;
    let qrCode = null;
    try {
      qrCode = await makeQrDataUrl(primaryUrl);
    } catch (_) {}
    return {
      appName: '闪传 LinkDesk',
      version: '1.0.0',
      port,
      hostname: os.hostname(),
      localUrl,
      lanUrls,
      primaryUrl,
      qrCode,
      settings: store.getSettings(),
      stats: store.getStats(),
    };
  }

  function cleanupUploadedFiles(files) {
    if (!Array.isArray(files)) return;
    for (const f of files) {
      if (f && f.path) {
        try {
          if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
        } catch (_) {}
      }
    }
  }

  /* ---------------- API 路由 ---------------- */
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, app: 'LinkDesk', ts: Date.now() });
  });

  app.get(
    '/api/info',
    asyncWrap(async (req, res) => {
      const actualPort = server.address() && server.address().port ? server.address().port : preferredPort;
      res.json(await getInfoPayload(actualPort));
    })
  );

  app.get(
    '/api/qrcode',
    asyncWrap(async (req, res) => {
      const url = String(req.query.url || '').trim();
      if (!url || url.length > 300 || !/^https?:\/\//i.test(url)) {
        throw apiError(400, 'INVALID_URL', '无效的链接地址');
      }
      const qrCode = await makeQrDataUrl(url);
      res.json({ url, qrCode });
    })
  );

  app.get('/api/devices', (req, res) => {
    res.json({ devices: getDevicesList() });
  });

  // 设备重命名：支持按 senderId（同浏览器所有连接）或 clientId（单个连接）修改，持久记忆并同步历史消息来源名
  app.post('/api/devices/rename', (req, res, next) => {
    try {
      const { clientId, senderId } = req.body || {};
      const newName = String((req.body && req.body.name) || '').trim().slice(0, 40);
      if (!newName) throw apiError(400, 'INVALID_NAME', '设备名称不能为空');
      if (!clientId && !senderId) throw apiError(400, 'INVALID_TARGET', '缺少要修改的设备标识');

      let matchedSenderId = senderId ? String(senderId).slice(0, 64) : null;
      let touched = 0;
      for (const c of clients.values()) {
        const hit = (senderId && c.senderId === String(senderId).slice(0, 64)) || (!senderId && clientId && c.id === clientId);
        if (hit) {
          c.name = newName;
          if (!matchedSenderId && c.senderId) matchedSenderId = c.senderId;
          touched++;
        }
      }

      let updatedMessages = [];
      if (matchedSenderId) {
        const resRename = store.renameDeviceProfile(matchedSenderId, newName);
        updatedMessages = resRename.updatedMessages;
      }

      if (updatedMessages.length) {
        broadcast({ type: 'messages:updated', messages: updatedMessages });
      }
      broadcastDevices();
      res.json({ ok: true, name: newName, touched, updatedMessagesCount: updatedMessages.length });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/messages', (req, res, next) => {
    try {
      const result = store.listMessages({
        limit: req.query.limit ? Number(req.query.limit) : 200,
        beforeId: req.query.before ? String(req.query.before) : null,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/messages',
    asyncWrap(async (req, res) => {
      const body = req.body || {};
      const uaType = parseUserAgent(req.headers['user-agent'] || '');
      const deviceType = resolveDeviceType(body.deviceType, req.headers['user-agent']);
      const deviceName = body.deviceName || uaType.defaultName;
      const msg = store.createTextMessage({
        text: body.text,
        deviceName,
        deviceType,
        senderId: body.senderId,
      });
      const pub = store.toPublic(msg);
      broadcast({ type: 'message:new', message: pub });
      res.status(201).json({ message: pub });
    })
  );

  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      try {
        const dir = store.getSettings().storageDir;
        ensureDirWritable(dir);
        cb(null, dir);
      } catch (err) {
        cb(apiError(500, 'STORAGE_DIR_UNAVAILABLE', `保存目录不可写：${err.message}`));
      }
    },
    filename: (req, file, cb) => {
      const fixed = decodeFilename(file.originalname);
      let ext = path.extname(fixed).toLowerCase().replace(/[^a-z0-9]/g, '');
      if (ext.length > 12) ext = '';
      ext = ext ? '.' + ext : '';
      const unique = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}${ext}`;
      cb(null, unique);
    },
  });

  const multerUpload = multer({
    storage,
    limits: {
      fileSize: MAX_FILE_SIZE,
      files: MAX_FILES_PER_REQUEST,
      fields: 20,
    },
  }).array('files', MAX_FILES_PER_REQUEST);

  app.post('/api/upload', (req, res, next) => {
    multerUpload(req, res, (err) => {
      if (err) {
        cleanupUploadedFiles(req.files);
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return next(apiError(413, 'FILE_TOO_LARGE', '文件超过大小限制（单文件最大 4GB）'));
          }
          if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
            return next(apiError(400, 'TOO_MANY_FILES', `单次最多上传 ${MAX_FILES_PER_REQUEST} 个文件，请分批发送`));
          }
          return next(apiError(400, 'UPLOAD_ERROR', `上传失败：${err.message}`));
        }
        return next(err.status ? err : apiError(500, 'UPLOAD_FAILED', `文件保存失败：${err.message}`));
      }

      const files = req.files || [];
      if (!files.length) {
        return next(apiError(400, 'NO_FILES', '请选择要上传的文件'));
      }

      // 修正中文文件名
      const cleanNames = files.map((f) => decodeFilename(f.originalname));
      const uaType = parseUserAgent(req.headers['user-agent'] || '');
      const meta = {
        names: cleanNames,
        deviceName: (req.body && req.body.deviceName) || uaType.defaultName,
        deviceType: resolveDeviceType(req.body && req.body.deviceType, req.headers['user-agent']),
        senderId: (req.body && req.body.senderId) || null,
        batchId: (req.body && req.body.batchId) || null,
        batchIndex: req.body && req.body.batchIndex !== undefined ? req.body.batchIndex : null,
      };

      try {
        const created = store.createFileMessages(files, meta);
        const pubs = created.map((m) => store.toPublic(m));
        broadcast({ type: 'messages:new', messages: pubs });
        res.status(201).json({ messages: pubs });
      } catch (createErr) {
        // 入库失败时回滚已保存文件
        cleanupUploadedFiles(files);
        next(createErr);
      }
    });
  });

  app.get('/api/files/:id/raw', (req, res, next) => {
    const msg = store.getRawMessage(req.params.id);
    if (!msg || msg.kind !== 'file') {
      return next(apiError(404, 'NOT_FOUND', '文件记录不存在或已被删除'));
    }
    const f = msg.file;
    if (!fs.existsSync(f.storedPath)) {
      return next(apiError(404, 'FILE_MISSING', '源文件已不在保存目录中，可能已被移动或删除'));
    }
    const isDownload = req.query.download === '1' || req.query.download === 'true';
    const cls = classifyFile(f.name, f.mime);
    let contentType = cls.mime || 'application/octet-stream';
    const extraHeaders = {};
    if (contentType === 'text/html') {
      contentType = 'text/plain; charset=utf-8';
    } else if (contentType === 'image/svg+xml' && !isDownload) {
      // 允许 <img> 正常显示，同时禁止直接打开时执行脚本
      extraHeaders['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
    }
    if (contentType.startsWith('text/')) contentType = `${contentType}; charset=utf-8`;

    res.sendFile(path.resolve(f.storedPath), {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': contentDisposition(isDownload ? 'attachment' : 'inline', f.name),
        'Cache-Control': 'private, max-age=3600',
        ...extraHeaders,
      },
      dotfiles: 'allow',
    }, (err) => {
      if (err && !res.headersSent) next(err);
    });
  });

  app.get(
    '/api/files/:id/text',
    asyncWrap(async (req, res) => {
      const msg = store.getRawMessage(req.params.id);
      if (!msg || msg.kind !== 'file') {
        throw apiError(404, 'NOT_FOUND', '文件记录不存在或已被删除');
      }
      const f = msg.file;
      if (f.previewType !== 'text') {
        throw apiError(400, 'NOT_TEXT_FILE', '该文件不支持文本内容预览');
      }
      if (!fs.existsSync(f.storedPath)) {
        throw apiError(404, 'FILE_MISSING', '源文件已不在保存目录中，可能已被移动或删除');
      }
      const stat = fs.statSync(f.storedPath);
      const readSize = Math.min(stat.size, TEXT_PREVIEW_LIMIT);
      const fd = fs.openSync(f.storedPath, 'r');
      let buf;
      try {
        buf = Buffer.alloc(readSize);
        fs.readSync(fd, buf, 0, readSize, 0);
      } finally {
        fs.closeSync(fd);
      }
      const { text, encoding } = decodeTextBuffer(buf);
      res.json({
        text: text.replace(/\uFFFD$/, ''),
        encoding,
        truncated: stat.size > TEXT_PREVIEW_LIMIT,
        size: stat.size,
      });
    })
  );

  app.get('/api/download-zip', (req, res, next) => {
    const rawIds = String(req.query.ids || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!rawIds.length) return next(apiError(400, 'NO_IDS', '请选择要下载的文件'));
    if (rawIds.length > 300) return next(apiError(400, 'TOO_MANY_IDS', '单次打包最多 300 个文件'));

    const items = [];
    for (const id of rawIds) {
      const msg = store.getRawMessage(id);
      if (msg && msg.kind === 'file' && fs.existsSync(msg.file.storedPath)) {
        items.push(msg.file);
      }
    }
    if (!items.length) {
      return next(apiError(404, 'FILE_MISSING', '所选文件均不在保存目录中，无法打包下载'));
    }

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const zipName = `LinkDesk-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition('attachment', zipName));
    res.setHeader('Cache-Control', 'no-store');

    const archive = archiver('zip', { zlib: { level: 1 }, store: false });
    archive.on('error', (err) => {
      console.error('[ZIP] 打包出错：', err.message);
      try {
        res.destroy(err);
      } catch (_) {}
    });
    archive.pipe(res);

    const usedNames = new Set();
    for (const item of items) {
      let entryName = item.name || 'file';
      if (usedNames.has(entryName)) {
        const ext = path.extname(entryName);
        const stem = entryName.slice(0, entryName.length - ext.length);
        let i = 1;
        while (usedNames.has(`${stem} (${i})${ext}`)) i++;
        entryName = `${stem} (${i})${ext}`;
      }
      usedNames.add(entryName);
      const storeOnly = STORED_ONLY_EXT.has(String(item.ext || '').toLowerCase());
      archive.file(item.storedPath, { name: entryName, store: storeOnly });
    }
    archive.finalize();
  });

  app.delete('/api/messages/:id', (req, res) => {
    // 安全防误删：非电脑本机（手机/远程客户端）移出记录时强制保留电脑磁盘上的原文件
    const local = isLocalRequest(req);
    const removeFiles = local && req.query.removeFiles !== '0';
    const result = store.deleteMessages([req.params.id], { removeFiles });
    if (result.removedIds.length) {
      broadcast({ type: 'message:deleted', ids: result.removedIds });
    }
    res.json({ ok: true, keptOnDisk: !removeFiles, ...result, stats: store.getStats() });
  });

  app.post('/api/messages/batch-delete', (req, res) => {
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(String).slice(0, 1000) : [];
    if (!ids.length) return res.status(400).json({ code: 'NO_IDS', message: '请先选择要删除的消息' });
    const local = isLocalRequest(req);
    const removeFiles = local && !(req.body && req.body.removeFiles === false);
    const result = store.deleteMessages(ids, { removeFiles });
    if (result.removedIds.length) {
      broadcast({ type: 'message:deleted', ids: result.removedIds });
    }
    res.json({ ok: true, keptOnDisk: !removeFiles, ...result, stats: store.getStats() });
  });

  app.post('/api/messages/clear', (req, res) => {
    const local = isLocalRequest(req);
    if (!local) {
      return res.status(403).json({ code: 'LOCAL_ONLY', message: '「清空全部记录」仅允许在电脑端操作，手机上可单条左滑/点删除移出列表（电脑原文件会保留）' });
    }
    const removeFiles = !(req.body && req.body.removeFiles === false);
    const result = store.clearMessages({ removeFiles });
    broadcast({ type: 'messages:clear' });
    res.json({ ok: true, keptOnDisk: !removeFiles, removedCount: result.removedIds.length, failedFiles: result.failedFiles, stats: store.getStats() });
  });

  app.get(
    '/api/discovery/scan',
    asyncWrap(async (req, res) => {
      if (!discovery) return res.json({ hosts: [] });
      const hosts = await discovery.scanNetwork({ timeoutMs: 1100 });
      res.json({ hosts });
    })
  );

  app.post('/api/settings', (req, res, next) => {
    try {
      if (!isLocalRequest(req)) {
        throw apiError(403, 'LOCAL_ONLY', '为保护电脑文件，保存目录仅能在电脑本机修改');
      }
      const dir = req.body && req.body.storageDir;
      if (!dir || typeof dir !== 'string') {
        throw apiError(400, 'INVALID_DIR', '请提供保存目录路径');
      }
      // Windows 盘符路径兼容（Linux 上收到 C:\... 也提示，主要是本机 Windows 使用）
      const settings = store.setStorageDir(dir);
      const payload = { settings, stats: store.getStats() };
      broadcast({ type: 'settings:updated', ...payload });
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  // 打开保存文件夹（仅在请求来自本机时允许，方便桌面端一键定位文件）
  app.post('/api/open-folder', (req, res) => {
    const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (!['127.0.0.1', '::1', 'localhost'].includes(ip)) {
      return res.status(403).json({ code: 'FORBIDDEN', message: '仅电脑本机可直接打开保存文件夹', dir: store.getSettings().storageDir });
    }
    const dir = store.getSettings().storageDir;
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      return res.status(500).json({ code: 'OPEN_FAILED', message: '保存目录不存在且无法创建：' + err.message, dir });
    }

    if (process.platform === 'win32') {
      // Windows 正确打开方式：
      // 1) 不用 exec(cmd /c explorer)：explorer 成功也常返回退出码 1，且 windowsHide 会隐藏 GUI 窗口
      // 2) 直接 spawn explorer.exe（不经 cmd，无黑框、不需要 windowsHide），detached + unref 独立运行
      let child;
      try {
        child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore', windowsHide: false });
      } catch (err) {
        return res.status(500).json({ code: 'OPEN_FAILED', message: '无法启动资源管理器：' + err.message, dir });
      }
      let finished = false;
      child.once('error', (err) => {
        finished = true;
        if (!res.headersSent) {
          res.status(500).json({ code: 'OPEN_FAILED', message: '启动资源管理器失败：' + err.message, dir });
        }
      });
      child.unref();
      // 确认启动阶段未报错后再返回成功
      setTimeout(() => {
        if (!finished && !res.headersSent) res.json({ ok: true, dir });
      }, 300);
      return;
    }

    const cmd = process.platform === 'darwin' ? `open "${dir.replace(/"/g, '')}"` : `xdg-open "${dir.replace(/"/g, '')}"`;
    exec(cmd, { timeout: 6000 }, (err) => {
      if (err) {
        return res.status(500).json({ code: 'OPEN_FAILED', message: '系统未能自动弹出文件夹窗口，您可复制下方路径手动打开', dir });
      }
      res.json({ ok: true, dir });
    });
  });

  /* ---------------- 静态资源与错误处理 ---------------- */
  app.use(
    express.static(publicDir, {
      etag: true,
      maxAge: 0, // 使用 ETag 协商缓存（未变返回 304，变更立即生效，避免局域网内刷新拿不到新样式）
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    })
  );

  app.use('/api', (req, res) => {
    res.status(404).json({ code: 'NOT_FOUND', message: '请求的接口不存在' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    let status = err.status || 500;
    let code = err.code || 'INTERNAL_ERROR';
    let message = err.message || '服务器内部错误';

    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      status = 400;
      code = 'INVALID_JSON';
      message = '请求数据格式错误';
    } else if (err.type === 'entity.too.large') {
      status = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = '请求内容过大';
    }

    if (status >= 500) console.error('[服务错误]', err.message);
    res.status(status).json({ code, message });
  });

  /* ---------------- 启动监听（端口占用自动顺延） ---------------- */
  return new Promise((resolve, reject) => {
    let attemptPort = preferredPort;
    let attempts = 0;
    const maxAttempts = preferredPort === 0 ? 1 : 20;

    function tryListen(p) {
      attemptPort = p;
      server.once('error', onError);
      server.listen(p, host, onListening);
    }

    function onError(err) {
      if (err.code === 'EADDRINUSE' && attempts < maxAttempts - 1) {
        attempts += 1;
        if (!quiet) console.warn(`[提示] 端口 ${attemptPort} 已被占用，尝试端口 ${attemptPort + 1}...`);
        tryListen(attemptPort + 1);
      } else {
        reject(err);
      }
    }

    function onListening() {
      server.removeListener('error', onError);
      const actualPort = server.address().port;
      const close = () =>
        new Promise((res) => {
          clearInterval(heartbeatTimer);
          if (ipWatchTimer) clearInterval(ipWatchTimer);
          if (discovery) discovery.stop();
          for (const ws of wss.clients) {
            try {
              ws.close(1001, 'server shutdown');
            } catch (_) {}
          }
          try {
            wss.close(() => {});
          } catch (_) {}
          server.close(() => res());
          // 防止存在 keep-alive 连接导致 close 卡住
          setTimeout(res, 1500).unref?.();
        });

      resolve({ server, wss, app, store, port: actualPort, close, getDiscoveryPort: () => (discovery ? discovery.getDiscoveryPort() : null) });

      // 启动默认路由出口探测与自动发现广播
      getDefaultRouteIp().then((ip) => {
        cachedRouteIp = ip;
      });
      const hostId = store.getSettings().hostId;
      if (enableDiscovery) {
        discovery = createDiscovery({
          hostId,
          httpPort: actualPort,
          hostname: os.hostname(),
          discoveryPort: discoveryPortOption,
        });
      }
      lastLanSignature = JSON.stringify(getLanAddresses().map((a) => a.address));
      ipWatchTimer = setInterval(() => {
        getDefaultRouteIp().then((ip) => {
          cachedRouteIp = ip;
        });
        const sig = JSON.stringify(getLanAddresses().map((a) => a.address));
        if (sig !== lastLanSignature) {
          lastLanSignature = sig;
          broadcast({ type: 'network:changed', lanUrls: buildLanUrls(actualPort), primaryUrl: (buildLanUrls(actualPort)[0] || {}).url || `http://localhost:${actualPort}` });
        }
      }, 15000);
      ipWatchTimer.unref?.();

      if (!quiet) {
        printStartupBanner(actualPort, store.getSettings().storageDir);
      }
      if (shouldOpenBrowser) {
        openBrowser(`http://localhost:${actualPort}`);
      }
    }

    tryListen(preferredPort);
  });
}

function printStartupBanner(port, storageDir) {
  const lanUrls = buildLanUrls(port);
  const target = lanUrls.length ? lanUrls[0].url : `http://localhost:${port}`;
  console.log('');
  console.log('==============================================================');
  console.log('   闪传 LinkDesk · 局域网办公互传已启动');
  console.log('==============================================================');
  console.log(`   电脑本机访问： http://localhost:${port}`);
  if (lanUrls.length) {
    console.log('   手机/其他电脑访问（需连接同一 Wi-Fi 或局域网）：');
    for (const item of lanUrls) {
      console.log(`     → ${item.url}   (${item.interfaceName})`);
    }
  } else {
    console.log('   [提醒] 未检测到局域网 IP，请检查网络连接');
  }
  console.log(`   文件保存目录：${storageDir}`);
  console.log('--------------------------------------------------------------');
  console.log('   手机扫码即可连接（也可在网页右上角点击“手机连接”查看大图）：');
  try {
    // 同步终端二维码使用 qrcode-generator 不支持 Promise；用 qrcode 的 terminal 输出需异步，这里异步打印
    QRCode.toString(target, { type: 'terminal', small: true, margin: 1 }, (err, str) => {
      if (!err && str) {
        console.log(str.split('\n').map((l) => '   ' + l).join('\n'));
      }
      console.log('   按 Ctrl+C 停止服务');
      console.log('==============================================================\n');
    });
  } catch (_) {
    console.log('   按 Ctrl+C 停止服务\n');
  }
}

function openBrowser(url) {
  try {
    const cmd =
      process.platform === 'win32'
        ? `cmd /c start "" "${url}"`
        : process.platform === 'darwin'
          ? `open "${url}"`
          : `xdg-open "${url}"`;
    exec(cmd, () => {});
  } catch (_) {}
}

if (require.main === module) {
  // 支持 --port=xxxx 参数
  const argPort = process.argv.find((a) => a.startsWith('--port='));
  const port = argPort ? Number(argPort.split('=')[1]) : DEFAULT_PORT;

  startServer({ port })
    .then(({ close }) => {
      const shutdown = async () => {
        console.log('\n正在关闭闪传服务...');
        await close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('\n[启动失败] ' + err.message);
      if (err.code === 'EADDRINUSE') {
        console.error('端口长时间被占用，请通过 --port=8090 指定其他端口重试。');
      }
      process.exit(1);
    });
}

module.exports = { startServer };
