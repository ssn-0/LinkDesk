'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');

/** 修正 multer/busboy 默认 latin1 解码导致的中文文件名乱码 */
function decodeFilename(raw) {
  if (!raw) return 'unnamed';
  let name = String(raw);
  // 若包含 0x80~0xFF 字符，尝试 latin1 -> utf8 还原
  if (/[\u0080-\u00ff]/.test(name)) {
    try {
      const converted = Buffer.from(name, 'latin1').toString('utf8');
      if (!converted.includes('\uFFFD')) name = converted;
    } catch (_) {
      /* 保持原名 */
    }
  }
  // 去除目录部分与非法字符
  name = name.split(/[\\/]/).pop();
  name = name.replace(/[\u0000-\u001f<>:"|?*]/g, '').replace(/[. ]+$/g, '').trim();
  if (!name || name === '.' || name === '..') name = 'unnamed';
  // 限制文件名长度（保留扩展名）
  if (name.length > 160) {
    const ext = path.extname(name).slice(0, 16);
    name = name.slice(0, 160 - ext.length) + ext;
  }
  // Windows 保留设备名处理
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) {
    name = '_' + name;
  }
  return name;
}

/** 生成 RFC 5987 兼容的 Content-Disposition，兼容中文文件名 */
function contentDisposition(type, filename) {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/** 智能解码文本 Buffer：支持 UTF-8 / UTF-16LE / UTF-16BE BOM，以及 Windows 中文 GBK/GB18030 回退 */
function decodeTextBuffer(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: buf.subarray(3).toString('utf8'), encoding: 'UTF-8 (BOM)' };
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: buf.subarray(2).toString('utf16le'), encoding: 'UTF-16 LE' };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    // 手动按大端转小端
    const len = buf.length - 2 - ((buf.length - 2) % 2);
    const swapped = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i += 2) {
      swapped[i] = buf[i + 3];
      swapped[i + 1] = buf[i + 2];
    }
    return { text: swapped.toString('utf16le'), encoding: 'UTF-16 BE' };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { text, encoding: 'UTF-8' };
  } catch (_) {
    try {
      const text = new TextDecoder('gb18030', { fatal: true }).decode(buf);
      return { text, encoding: 'GB18030' };
    } catch (__) {
      return { text: buf.toString('utf8'), encoding: 'UTF-8 (部分字符可能乱码)' };
    }
  }
}

/** 解析 User-Agent 推断设备类型与默认名称 */
function parseUserAgent(ua = '') {
  const s = String(ua);
  let deviceType = 'desktop';
  if (/iPad|PlayBook|Silk/i.test(s) || (/Android/i.test(s) && !/Mobile/i.test(s))) {
    deviceType = 'tablet';
  } else if (/Mobi|Android|iPhone|iPod|Windows Phone/i.test(s)) {
    deviceType = 'mobile';
  }

  let osName = '设备';
  if (/iPhone/i.test(s)) osName = 'iPhone';
  else if (/iPad/i.test(s)) osName = 'iPad';
  else if (/Android/i.test(s)) {
    // Android 默认名称统一友好展示，具体型号可在页面「设置」中自定义命名
    osName = 'Android 手机';
  } else if (/Windows/i.test(s)) osName = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(s)) osName = 'Mac';
  else if (/Linux/i.test(s)) osName = 'Linux';
  else if (/HarmonyOS/i.test(s)) osName = '鸿蒙设备';

  let browser = '';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/Chrome\//i.test(s)) browser = 'Chrome';
  else if (/Safari\//i.test(s) && !/Chrome\//i.test(s)) browser = 'Safari';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/MicroMessenger/i.test(s)) browser = '微信';

  const defaultName = browser ? `${osName} · ${browser}` : osName;
  return { deviceType, osName, browser, defaultName };
}

/** 获取局域网 IPv4 地址列表（排除回环与 169.254 链路本地地址优先） */
function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const result = [];
  const seen = new Set();
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      const family = addr.family === 'IPv4' || addr.family === 4;
      if (!family || addr.internal || seen.has(addr.address)) continue;
      const isLinkLocal = addr.address.startsWith('169.254.');
      seen.add(addr.address);
      result.push({ name, address: addr.address, linkLocal: isLinkLocal });
    }
  }
  // 排序：非 169.254 优先；192.168 / 10. 优先于公网网卡；排除常见虚拟网卡靠后
  result.sort((a, b) => scoreIp(a) - scoreIp(b));
  return result.map(({ name, address }) => ({ name, address }));

  function scoreIp(item) {
    let s = 0;
    if (item.linkLocal) s += 1000;
    if (/^(vmware|vbox|virtualbox|vethernet|docker|hyper-v|蓝牙|bluetooth)/i.test(item.name)) s += 500;
    if (/^(192\.168\.|10\.)/.test(item.address)) s -= 100;
    return s;
  }
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val >= 100 || i === 0 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
}

function ensureDirWritable(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.accessSync(dir, fs.constants.W_OK);
}

/** 通过系统路由表确定默认出口网卡的局域网 IP（UDP connect 不会真实发出数据包，离线内网同样有效） */
function getDefaultRouteIp() {
  return new Promise((resolve) => {
    const dgram = require('dgram');
    const sock = dgram.createSocket('udp4');
    let done = false;
    const finish = (ip) => {
      if (done) return;
      done = true;
      try { sock.close(); } catch (_) {}
      resolve(ip || null);
    };
    sock.once('error', () => finish(null));
    try {
      // 192.0.2.1 属于 RFC5737 测试保留地址，仅用于让路由表选出本机出口接口，不会向公网发送数据
      sock.connect(80, '192.0.2.1', () => {
        try {
          const addr = sock.address();
          finish(addr && addr.address && addr.address !== '0.0.0.0' ? addr.address : null);
        } catch (_) {
          finish(null);
        }
      });
    } catch (_) {
      finish(null);
    }
    setTimeout(() => finish(null), 500).unref?.();
  });
}

module.exports = {
  decodeFilename,
  contentDisposition,
  decodeTextBuffer,
  parseUserAgent,
  getLanAddresses,
  formatBytes,
  ensureDirWritable,
  getDefaultRouteIp,
};
