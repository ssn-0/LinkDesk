'use strict';

/**
 * 局域网自动发现（零原生依赖）：
 * 1. mDNS 服务广播（bonjour-service / 纯 JS），服务类型 _linkdesk._tcp.local.
 * 2. UDP 广播发现应答与主动探测（便于手机 APK 及网页端通过服务端代理快速搜索局域网主机）
 */
const dgram = require('dgram');
const os = require('os');
const { getLanAddresses } = require('./utils');

const DEFAULT_DISCOVERY_PORT = 45678;

function getBroadcastAddresses() {
  const addrs = new Set(['255.255.255.255']);
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const item of list) {
      const isV4 = item.family === 'IPv4' || item.family === 4;
      if (!isV4 || item.internal || !item.netmask) continue;
      try {
        const ipParts = item.address.split('.').map(Number);
        const maskParts = item.netmask.split('.').map(Number);
        const bcast = ipParts.map((p, i) => (p & maskParts[i]) | (~maskParts[i] & 255));
        addrs.add(bcast.join('.'));
      } catch (_) {}
    }
  }
  return Array.from(addrs);
}

function createDiscovery({ hostId, httpPort, hostname, discoveryPort = DEFAULT_DISCOVERY_PORT, enableMdns = true }) {
  let mdnsInstance = null;
  let mdnsService = null;
  let udpSocket = null;
  let actualDiscoveryPort = discoveryPort;
  let stopped = false;

  const hostDisplayName = hostname || os.hostname();

  // 1. UDP 广播监听与应答
  try {
    udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udpSocket.on('error', (err) => {
      console.warn('[自动发现] UDP 监听异常（不影响其他功能）：', err.message);
    });
    udpSocket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8').trim();
      if (text === 'LINKDESK_DISCOVER' || text.includes('"linkdesk-discover"')) {
        const reply = Buffer.from(
          JSON.stringify({
            app: 'LinkDesk',
            type: 'linkdesk-response',
            hostId,
            name: hostDisplayName,
            port: httpPort,
            ips: getLanAddresses().map((a) => a.address),
          }),
          'utf8'
        );
        try {
          udpSocket.send(reply, 0, reply.length, rinfo.port, rinfo.address, () => {});
        } catch (_) {}
      }
    });
    udpSocket.bind(discoveryPort, () => {
      try {
        udpSocket.setBroadcast(true);
      } catch (_) {}
      actualDiscoveryPort = udpSocket.address().port;
    });
  } catch (err) {
    console.warn('[自动发现] UDP 初始化失败：', err.message);
  }

  // 2. mDNS 服务发布
  if (enableMdns) {
    try {
      const { Bonjour } = require('bonjour-service');
      mdnsInstance = new Bonjour();
      mdnsService = mdnsInstance.publish({
        name: `LinkDesk-${hostId.slice(0, 6)}`,
        type: 'linkdesk',
        protocol: 'tcp',
        port: httpPort,
        txt: {
          hostId,
          name: hostDisplayName,
          port: String(httpPort),
          v: '1',
        },
      });
      mdnsService.on?.('error', (err) => {
        console.warn('[自动发现] mDNS 广播异常：', err.message);
      });
    } catch (err) {
      console.warn('[自动发现] mDNS 未启用（不影响 UDP 与手动连接）：', err.message);
    }
  }

  /** 主动搜索局域网内其他运行中的 LinkDesk 主机（超时后返回收集列表） */
  function scanNetwork({ timeoutMs = 1000 } = {}) {
    return new Promise((resolve) => {
      let scanner = null;
      const found = new Map();
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try {
          if (scanner) scanner.close();
        } catch (_) {}
        resolve(Array.from(found.values()));
      };

      const timer = setTimeout(finish, timeoutMs);

      try {
        scanner = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch (_) {
        return finish();
      }

      scanner.on('message', (msg, rinfo) => {
        try {
          const data = JSON.parse(msg.toString('utf8'));
          if (data && data.app === 'LinkDesk' && data.hostId && typeof data.port === 'number') {
            const key = `${data.hostId}`;
            // 同一台主机可能有多张网卡回复，保留优先地址，附带所有已知 IP 供选择
            if (!found.has(key)) {
              const preferredIp = (data.ips && data.ips[0]) || rinfo.address;
              found.set(key, {
                hostId: data.hostId,
                name: data.name || `电脑 (${preferredIp})`,
                ip: preferredIp,
                port: data.port,
                url: `http://${preferredIp}:${data.port}`,
                ips: data.ips || [rinfo.address],
                isSelf: data.hostId === hostId,
              });
            }
          }
        } catch (_) {}
      });

      scanner.on('error', () => finish());

      scanner.bind(0, () => {
        try {
          scanner.setBroadcast(true);
        } catch (_) {}
        const payload = Buffer.from('LINKDESK_DISCOVER', 'utf8');
        const targets = getBroadcastAddresses();
        for (const addr of targets) {
          try {
            scanner.send(payload, 0, payload.length, actualDiscoveryPort, addr, () => {});
          } catch (_) {}
        }
        // 再发一次给默认网关网段（部分设备对广播包丢弃敏感）
        setTimeout(() => {
          if (finished) return;
          for (const addr of targets) {
            try {
              scanner.send(payload, 0, payload.length, actualDiscoveryPort, addr, () => {});
            } catch (_) {}
          }
        }, 250);
      });
    });
  }

  function getDiscoveryPort() {
    return actualDiscoveryPort;
  }

  function stop() {
    stopped = true;
    try {
      if (mdnsService) mdnsService.stop();
    } catch (_) {}
    try {
      if (mdnsInstance) mdnsInstance.destroy();
    } catch (_) {}
    try {
      if (udpSocket) udpSocket.close();
    } catch (_) {}
  }

  return { scanNetwork, stop, getDiscoveryPort, isStopped: () => stopped };
}

module.exports = { createDiscovery, DEFAULT_DISCOVERY_PORT };
