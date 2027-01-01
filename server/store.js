'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ensureDirWritable } = require('./utils');

function createStore({ dataDir, maxMessages = 20000 }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbFile = path.join(dataDir, 'db.json');
  const defaultStorageDir = path.join(dataDir, 'uploads');

  const state = {
    messages: [],
    settings: {
      storageDir: defaultStorageDir,
      hostId: crypto.randomUUID(), // 主机唯一标识（换 IP 也不变，便于客户端自动重连识别同一台电脑）
    },
    deviceProfiles: {}, // senderId -> 自定义设备备注名（持久记忆，重连自动恢复）
  };

  function persist() {
    const tmp = dbFile + '.tmp';
    const payload = JSON.stringify(
      { messages: state.messages, settings: state.settings, deviceProfiles: state.deviceProfiles },
      null,
      0
    );
    fs.writeFileSync(tmp, payload, 'utf8');
    fs.renameSync(tmp, dbFile);
  }

  function load() {
    ensureDirWritable(defaultStorageDir);
    if (fs.existsSync(dbFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
        if (Array.isArray(raw.messages)) state.messages = raw.messages;
        if (raw.deviceProfiles && typeof raw.deviceProfiles === 'object') {
          state.deviceProfiles = { ...raw.deviceProfiles };
        }
        if (raw.settings && typeof raw.settings.hostId === 'string' && raw.settings.hostId) {
          state.settings.hostId = raw.settings.hostId;
        }
        if (raw.settings && typeof raw.settings.storageDir === 'string' && raw.settings.storageDir) {
          try {
            ensureDirWritable(raw.settings.storageDir);
            state.settings.storageDir = raw.settings.storageDir;
          } catch (err) {
            console.warn(`[存储] 原保存目录不可用（${err.message}），已回退至默认目录：${defaultStorageDir}`);
          }
        }
      } catch (err) {
        // 备份损坏的数据库文件，避免覆盖导致无法找回
        const backup = dbFile + `.corrupt-${Date.now()}.bak`;
        try {
          fs.copyFileSync(dbFile, backup);
          console.warn(`[存储] db.json 解析失败，已备份至 ${backup}`);
        } catch (_) {}
      }
    }
    // 按时间排序（稳定）
    state.messages.sort((a, b) => a.createdAt - b.createdAt);
    ensureDirWritable(state.settings.storageDir);
    persist();
  }

  load();

  function getSettings() {
    return { ...state.settings };
  }

  function setStorageDir(dir) {
    const raw = String(dir || '').trim();
    if (!raw || !path.isAbsolute(raw)) {
      throw Object.assign(new Error('请输入绝对路径（例如 D:\\Share 或 /Users/me/Downloads）'), { code: 'INVALID_DIR', status: 400 });
    }
    const resolved = path.resolve(raw);
    try {
      ensureDirWritable(resolved);
    } catch (err) {
      throw Object.assign(new Error(`目录不存在或无写入权限：${err.message}`), { code: 'DIR_NOT_WRITABLE', status: 400 });
    }
    state.settings.storageDir = resolved;
    persist();
    return getSettings();
  }

  function createTextMessage({ text, deviceName, deviceType, senderId, clientId }) {
    const trimmed = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!trimmed) {
      throw Object.assign(new Error('消息内容不能为空'), { code: 'EMPTY_MESSAGE', status: 400 });
    }
    if (trimmed.length > 10000) {
      throw Object.assign(new Error('单条消息最多 10000 字，建议作为文件发送'), { code: 'MESSAGE_TOO_LONG', status: 400 });
    }
    const msg = {
      id: crypto.randomUUID(),
      kind: 'text',
      text: trimmed,
      deviceName: sanitizeDeviceField(deviceName, '未知设备'),
      deviceType: sanitizeDeviceType(deviceType),
      senderId: senderId ? String(senderId).slice(0, 64) : null,
      createdAt: nextTimestamp(),
    };
    pushAndPersist(msg);
    return msg;
  }

  function createFileMessages(files, meta = {}) {
    if (!Array.isArray(files) || files.length === 0) {
      throw Object.assign(new Error('未接收到文件'), { code: 'NO_FILES', status: 400 });
    }
    const { classifyFile } = require('./fileTypes');
    const now = nextTimestamp();
    const deviceName = sanitizeDeviceField(meta.deviceName, '未知设备');
    const deviceType = sanitizeDeviceType(meta.deviceType);
    const senderId = meta.senderId ? String(meta.senderId).slice(0, 64) : null;

    const messages = files.map((f, idx) => {
      const origName = meta.names && meta.names[idx] ? meta.names[idx] : f.originalname;
      const cls = classifyFile(origName, f.mimetype);
      const batchId = meta.batchId ? String(meta.batchId).slice(0, 64) : null;
      const batchIndex = Number.isFinite(Number(meta.batchIndex)) ? Number(meta.batchIndex) : null;
      return {
        id: crypto.randomUUID(),
        kind: 'file',
        file: {
          name: origName,
          size: f.size,
          ext: cls.ext,
          mime: cls.mime,
          category: cls.category,
          previewType: cls.previewType,
          label: cls.label,
          extLabel: cls.extLabel,
          group: cls.group,
          storedPath: f.path,
        },
        deviceName,
        deviceType,
        senderId,
        ...(batchId && batchIndex !== null ? { batchId, batchIndex } : {}),
        createdAt: now + idx,
      };
    });
    for (const m of messages) state.messages.push(m);
    trimIfNeeded();
    persist();
    return messages;
  }

  function pushAndPersist(msg) {
    state.messages.push(msg);
    trimIfNeeded();
    persist();
  }

  function trimIfNeeded() {
    if (state.messages.length > maxMessages) {
      state.messages.splice(0, state.messages.length - maxMessages);
    }
  }

  let lastTs = 0;
  function nextTimestamp() {
    const now = Date.now();
    lastTs = now > lastTs ? now : lastTs + 1;
    return lastTs;
  }

  function getRawMessage(id) {
    return state.messages.find((m) => m.id === id) || null;
  }

  /** 转成前端公开格式（隐藏服务器内部路径，动态检查文件是否仍存在） */
  function toPublic(msg) {
    const base = {
      id: msg.id,
      kind: msg.kind,
      deviceName: msg.deviceName,
      deviceType: msg.deviceType,
      senderId: msg.senderId || null,
      createdAt: msg.createdAt,
    };
    if (msg.batchId) {
      base.batchId = msg.batchId;
      base.batchIndex = msg.batchIndex;
    }
    if (msg.kind === 'text') {
      base.text = msg.text;
    } else {
      const f = msg.file;
      const available = fs.existsSync(f.storedPath);
      base.file = {
        name: f.name,
        size: f.size,
        ext: f.ext,
        mime: f.mime,
        category: f.category,
        previewType: f.previewType,
        label: f.label,
        extLabel: f.extLabel,
        group: f.group,
        available,
        url: `/api/files/${msg.id}/raw`,
        downloadUrl: `/api/files/${msg.id}/raw?download=1`,
        textUrl: `/api/files/${msg.id}/text`,
      };
    }
    return base;
  }

  /** 分页查询：按时间升序返回；beforeId 用于向上加载更早记录 */
  function listMessages({ limit = 200, beforeId = null } = {}) {
    const all = state.messages;
    let end = all.length;
    if (beforeId) {
      const idx = all.findIndex((m) => m.id === beforeId);
      if (idx !== -1) end = idx;
    }
    const safeLimit = Math.max(1, Math.min(Number(limit) || 200, 500));
    const start = Math.max(0, end - safeLimit);
    const slice = all.slice(start, end);
    return {
      messages: slice.map(toPublic),
      hasMore: start > 0,
      total: all.length,
    };
  }

  function deleteMessages(ids, { removeFiles = true } = {}) {
    const idSet = new Set(ids);
    const removed = [];
    const kept = [];
    for (const m of state.messages) {
      if (idSet.has(m.id)) removed.push(m);
      else kept.push(m);
    }
    if (removed.length === 0) return { removedIds: [], failedFiles: [] };
    state.messages = kept;
    persist();

    const failedFiles = [];
    if (removeFiles) {
      for (const m of removed) {
        if (m.kind === 'file' && m.file && m.file.storedPath) {
          try {
            if (fs.existsSync(m.file.storedPath)) fs.unlinkSync(m.file.storedPath);
          } catch (err) {
            failedFiles.push({ name: m.file.name, reason: err.message });
          }
        }
      }
    }
    return { removedIds: removed.map((m) => m.id), failedFiles };
  }

  function clearMessages({ removeFiles = true } = {}) {
    const ids = state.messages.map((m) => m.id);
    return deleteMessages(ids, { removeFiles });
  }

  function getStats() {
    let fileCount = 0;
    let totalBytes = 0;
    let imageCount = 0;
    for (const m of state.messages) {
      if (m.kind === 'file') {
        fileCount += 1;
        totalBytes += m.file.size || 0;
        if (m.file.category === 'image') imageCount += 1;
      }
    }
    let freeBytes = null;
    try {
      if (fs.statfsSync) {
        const st = fs.statfsSync(state.settings.storageDir);
        freeBytes = Number(st.bavail) * Number(st.bsize);
      }
    } catch (_) {}

    return {
      messageCount: state.messages.length,
      fileCount,
      imageCount,
      totalBytes,
      freeBytes,
    };
  }

  function getDeviceProfile(senderId) {
    if (!senderId) return null;
    return state.deviceProfiles[String(senderId)] || null;
  }

  /** 保存设备自定义名，并同步更新历史消息中的来源名称 */
  function renameDeviceProfile(senderId, name) {
    const cleanName = String(name || '').trim().slice(0, 40);
    if (!cleanName) {
      throw Object.assign(new Error('设备名称不能为空'), { code: 'INVALID_NAME', status: 400 });
    }
    const sid = String(senderId).slice(0, 64);
    state.deviceProfiles[sid] = cleanName;
    const updatedMessages = [];
    for (const m of state.messages) {
      if (m.senderId === sid && m.deviceName !== cleanName) {
        m.deviceName = cleanName;
        updatedMessages.push(toPublic(m));
      }
    }
    persist();
    return { name: cleanName, updatedMessages };
  }

  return {
    getSettings,
    setStorageDir,
    getDeviceProfile,
    renameDeviceProfile,
    createTextMessage,
    createFileMessages,
    getRawMessage,
    toPublic,
    listMessages,
    deleteMessages,
    clearMessages,
    getStats,
    dataDir,
  };
}

function sanitizeDeviceField(val, fallback) {
  const s = String(val || '').trim().slice(0, 40);
  return s || fallback;
}

function sanitizeDeviceType(val) {
  return ['desktop', 'mobile', 'tablet'].includes(val) ? val : 'desktop';
}

module.exports = { createStore };
