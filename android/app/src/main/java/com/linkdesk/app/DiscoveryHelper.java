package com.linkdesk.app;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 局域网自动发现：UDP 广播探测 + 原生 NsdManager (mDNS) 双通道互补。
 * 不依赖任何第三方库。
 */
public class DiscoveryHelper {
    public interface Callback {
        void onResults(JSONArray hosts);
    }

    private final Context context;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile boolean running = false;
    private WifiManager.MulticastLock multicastLock;
    private DatagramSocket udpSocket;
    private NsdManager nsdManager;
    private NsdManager.DiscoveryListener nsdListener;
    private final Map<String, JSONObject> found = new LinkedHashMap<>();

    public DiscoveryHelper(Context context) {
        this.context = context.getApplicationContext();
    }

    public void start(int durationMs, final Callback callback) {
        stop();
        running = true;
        found.clear();

        acquireMulticastLock();

        // 1. UDP 广播探测（对应电脑服务端 45678 端口应答）
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    udpSocket = new DatagramSocket();
                    udpSocket.setBroadcast(true);
                    udpSocket.setSoTimeout(600);
                    byte[] payload = "LINKDESK_DISCOVER".getBytes("UTF-8");

                    long endAt = System.currentTimeMillis() + durationMs;
                    int round = 0;
                    while (running && System.currentTimeMillis() < endAt) {
                        round++;
                        sendBroadcast(udpSocket, payload, "255.255.255.255", 45678);
                        String subnetBcast = getSubnetBroadcastAddress();
                        if (subnetBcast != null && !"255.255.255.255".equals(subnetBcast)) {
                            sendBroadcast(udpSocket, payload, subnetBcast, 45678);
                        }

                        long listenUntil = Math.min(endAt, System.currentTimeMillis() + 1200);
                        while (running && System.currentTimeMillis() < listenUntil) {
                            try {
                                byte[] buf = new byte[4096];
                                DatagramPacket packet = new DatagramPacket(buf, buf.length);
                                udpSocket.receive(packet);
                                String text = new String(packet.getData(), packet.getOffset(), packet.getLength(), "UTF-8");
                                JSONObject obj = new JSONObject(text);
                                if ("LinkDesk".equals(obj.optString("app"))) {
                                    int port = obj.optInt("port", 8080);
                                    String ip = packet.getAddress().getHostAddress();
                                    String preferredIp = ip;
                                    org.json.JSONArray ips = obj.optJSONArray("ips");
                                    if (ips != null && ips.length() > 0) preferredIp = ips.optString(0, ip);
                                    addHost(obj.optString("hostId", ""), obj.optString("name", "办公电脑"), preferredIp, port, packet.getAddress().getHostAddress());
                                }
                            } catch (SocketTimeoutException ignored) {
                            } catch (Exception ignored) {
                            }
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    emitNow(callback);
                }
            }
        }).start();

        // 2. NSD (mDNS) 发现（对应 _linkdesk._tcp.local.）
        try {
            nsdManager = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
            if (nsdManager != null) {
                nsdListener = new NsdManager.DiscoveryListener() {
                    @Override public void onDiscoveryStarted(String serviceType) {}
                    @Override public void onDiscoveryStopped(String serviceType) {}
                    @Override public void onStartDiscoveryFailed(String serviceType, int errorCode) {}
                    @Override public void onStopDiscoveryFailed(String serviceType, int errorCode) {}

                    @Override
                    public void onServiceFound(NsdServiceInfo serviceInfo) {
                        if (!running || nsdManager == null) return;
                        try {
                            nsdManager.resolveService(serviceInfo, new NsdManager.ResolveListener() {
                                @Override public void onResolveFailed(NsdServiceInfo s, int errorCode) {}
                                @Override public void onServiceResolved(NsdServiceInfo s) {
                                    if (!running) return;
                                    try {
                                        InetAddress addr = s.getHost();
                                        if (addr != null) {
                                            String ip = addr.getHostAddress();
                                            int port = s.getPort();
                                            String name = s.getServiceName();
                                            addHost("", name, ip, port, ip);
                                        }
                                    } catch (Exception ignored) {}
                                }
                            });
                        } catch (Exception ignored) {}
                    }

                    @Override public void onServiceLost(NsdServiceInfo serviceInfo) {}
                };
                nsdManager.discoverServices("_linkdesk._tcp.", NsdManager.PROTOCOL_DNS_SD, nsdListener);
            }
        } catch (Exception ignored) {
        }

        // 定期回传当前已发现列表（界面及时刷新，不必等全部结束）
        for (int i = 1; i <= Math.ceil(durationMs / 1000.0); i++) {
            final long delay = i * 1000L;
            mainHandler.postDelayed(new Runnable() {
                @Override public void run() {
                    if (running || delay >= durationMs - 200) emitNow(callback);
                }
            }, delay);
        }

        mainHandler.postDelayed(new Runnable() {
            @Override public void run() { stop(); }
        }, durationMs);
    }

    private synchronized void addHost(String hostId, String name, String preferredIp, int port, String fromIp) {
        try {
            String key = preferredIp + ":" + port;
            JSONObject o = new JSONObject();
            o.put("hostId", hostId);
            o.put("name", name == null ? "办公电脑" : name.replaceFirst("^LinkDesk-", "电脑 "));
            o.put("ip", preferredIp);
            o.put("port", port);
            o.put("url", "http://" + preferredIp + ":" + port);
            // 如果 key 已存在则不重复（优先保留先发现的结果）
            if (!found.containsKey(key)) found.put(key, o);
        } catch (Exception ignored) {}
    }

    private void emitNow(final Callback callback) {
        if (callback == null) return;
        final JSONArray arr = new JSONArray();
        synchronized (this) {
            for (JSONObject o : found.values()) arr.put(o);
        }
        mainHandler.post(new Runnable() {
            @Override public void run() {
                if (callback != null) callback.onResults(arr);
            }
        });
    }

    private void sendBroadcast(DatagramSocket socket, byte[] payload, String targetIp, int port) {
        try {
            DatagramPacket p = new DatagramPacket(payload, payload.length, InetAddress.getByName(targetIp), port);
            socket.send(p);
        } catch (Exception ignored) {}
    }

    private void acquireMulticastLock() {
        try {
            WifiManager wm = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                multicastLock = wm.createMulticastLock("linkdesk_discovery");
                multicastLock.setReferenceCounted(false);
                multicastLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    private String getSubnetBroadcastAddress() {
        try {
            WifiManager wm = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
            if (wm == null) return null;
            android.net.DhcpInfo d = wm.getDhcpInfo();
            if (d == null || d.ipAddress == 0 || d.netmask == 0) return null;
            int broadcast = (d.ipAddress & d.netmask) | ~d.netmask;
            byte[] quads = new byte[4];
            for (int k = 0; k < 4; k++) quads[k] = (byte) ((broadcast >> (k * 8)) & 0xFF);
            return InetAddress.getByAddress(quads).getHostAddress();
        } catch (Exception e) {
            return null;
        }
    }

    public void stop() {
        running = false;
        if (nsdManager != null && nsdListener != null) {
            try { nsdManager.stopServiceDiscovery(nsdListener); } catch (Exception ignored) {}
        }
        nsdListener = null;
        try { if (udpSocket != null) udpSocket.close(); } catch (Exception ignored) {}
        udpSocket = null;
        try {
            if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
        } catch (Exception ignored) {}
        multicastLock = null;
    }
}
