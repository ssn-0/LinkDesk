package com.linkdesk.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.view.View;
import android.view.Window;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArrayList;

public class MainActivity extends Activity {
    private static final String PREFS_NAME = "linkdesk_prefs";
    private static final int REQ_FILE_CHOOSER = 1001;

    private WebView webView;
    private SharedPreferences prefs;
    private DiscoveryHelper discovery;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private volatile String connectedBaseUrl = null;
    private volatile boolean isShowingGuide = true;
    private volatile boolean isAutoConnecting = false;
    private ValueCallback<Uri[]> fileChooserCallback;

    private final List<StashedFile> pendingFiles = new CopyOnWriteArrayList<>();
    private final List<String> pendingTexts = new CopyOnWriteArrayList<>();

    private static class StashedFile {
        File file;
        String displayName;
        StashedFile(File f, String name) { this.file = f; this.displayName = name; }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);

        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#f6f7fb"));
        if (Build.VERSION.SDK_INT >= 23) {
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }

        discovery = new DiscoveryHelper(this);
        setupWebView();

        loadGuidePage();
        handleIncomingIntent(getIntent());
        attemptAutoConnect(false);
    }

    private void setupWebView() {
        webView = new WebView(this);
        setContentView(webView);
        WebSettingsHelper.configure(webView);

        webView.addJavascriptInterface(new NativeBridge(this), "AndroidNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String u = request.getUrl().toString();
                // 拦截文件下载链接交给原生保存（APK 内体验统一）
                if (u.contains("/api/files/") && u.contains("/raw")) {
                    Uri uri = Uri.parse(u);
                    boolean isDownload = "1".equals(uri.getQueryParameter("download"));
                    if (isDownload) {
                        String name = uri.getLastPathSegment();
                        saveRemoteFileAsync(u, "file-" + System.currentTimeMillis(), false, "save", null);
                        return true;
                    }
                }
                // 外部网页链接交给系统浏览器打开，保持互传界面不离开
                if (u.startsWith("http://") || u.startsWith("https://")) {
                    String base = connectedBaseUrl;
                    if (base != null && !u.startsWith(base)) {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u)));
                            return true;
                        } catch (Exception ignored) {}
                    }
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (!isShowingGuide && connectedBaseUrl != null && url != null && url.startsWith(connectedBaseUrl)) {
                    // 主页面加载成功，检查是否有暂存的分享内容需要上传
                    flushPendingShares();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !isShowingGuide) {
                    // 主页面连不上（例如电脑重启或换 IP）：回退到自动发现页重新搜索
                    mainHandler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (!isShowingGuide) {
                                Toast.makeText(MainActivity.this, "与电脑连接断开，正在自动重新查找电脑…", Toast.LENGTH_SHORT).show();
                                showGuideAndReconnect();
                            }
                        }
                    }, 1500);
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback, FileChooserParams fileParams) {
                if (fileChooserCallback != null) {
                    fileChooserCallback.onReceiveValue(null);
                }
                fileChooserCallback = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    startActivityForResult(Intent.createChooser(intent, "选择要发送的文件"), REQ_FILE_CHOOSER);
                } catch (ActivityNotFoundException e) {
                    fileChooserCallback = null;
                    Toast.makeText(MainActivity.this, "未找到系统文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
        });
    }

    private static class WebSettingsHelper {
        static void configure(WebView wv) {
            android.webkit.WebSettings s = wv.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setLoadWithOverviewMode(true);
            s.setUseWideViewPort(true);
            s.setSupportZoom(false);
            s.setBuiltInZoomControls(false);
            s.setMediaPlaybackRequiresUserGesture(false);
            s.setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void loadGuidePage() {
        isShowingGuide = true;
        connectedBaseUrl = null;
        webView.loadUrl("file:///android_asset/connect.html");
    }

    private void showGuideAndReconnect() {
        loadGuidePage();
        attemptAutoConnect(true);
    }

    public String getSavedHostUrl() {
        return prefs.getString("lastHostUrl", "");
    }

    public void retryDiscovery() {
        attemptAutoConnect(true);
    }

    /** 自动连接：优先直连上次记住的主机地址；失败则 UDP/mDNS 搜索同一台主机或可用主机 */
    public void attemptAutoConnect(final boolean forceRediscover) {
        if (isAutoConnecting) return;
        isAutoConnecting = true;

        new Thread(new Runnable() {
            @Override public void run() {
                // 1. 先试上次记住的地址（记忆免扫码）
                final String lastUrl = prefs.getString("lastHostUrl", "");
                if (!forceRediscover && lastUrl != null && lastUrl.startsWith("http")) {
                    if (Uploader.checkHealth(lastUrl, 1500)) {
                        onFoundTarget(lastUrl);
                        return;
                    }
                }

                // 2. 局域网自动发现（UDP + mDNS）
                if (isShowingGuide) {
                    mainHandler.post(new Runnable() {
                        @Override public void run() {
                            callJs("window.guideSetStatus && window.guideSetStatus(" + JSONObject.quote("正在搜索同一 Wi-Fi 下的电脑…") + ")");
                        }
                    });
                }

                final boolean[] delivered = {false};
                discovery.start(3800, new DiscoveryHelper.Callback() {
                    @Override public void onResults(JSONArray hosts) {
                        if (hosts.length() == 0) return;
                        final JSONArray copy = hosts;
                        mainHandler.post(new Runnable() {
                            @Override public void run() {
                                if (isShowingGuide) {
                                    callJs("window.guideShowHosts && window.guideShowHosts(" + copy.toString() + ")");
                                }
                            }
                        });

                        // 若尚未连接上，自动连接：优先与历史 hostId 相同的主机，否则当仅有一台可用时直接自动连
                        if (!delivered[0] && connectedBaseUrl == null) {
                            // 在后台线程逐个验证可达性（取第一个健康的即连，若记住过 lastHostId 优先选它）
                            new Thread(new Runnable() {
                                @Override public void run() {
                                    String savedHostId = prefs.getString("lastHostId", "");
                                    String bestUrl = null;
                                    int count = copy.length();
                                    for (int i = 0; i < count; i++) {
                                        JSONObject h = copy.optJSONObject(i);
                                        if (h == null) continue;
                                        String u = h.optString("url");
                                        String hid = h.optString("hostId");
                                        if (Uploader.checkHealth(u, 1500)) {
                                            if (!savedHostId.isEmpty() && savedHostId.equals(hid)) {
                                                bestUrl = u;
                                                break; // 精确命中上次同一台电脑，直接用
                                            }
                                            if (bestUrl == null) bestUrl = u;
                                        }
                                    }
                                    // 多台候选且没有历史匹配时，把选择交给用户点一下（不盲目连错电脑）
                                    if (bestUrl != null && (count == 1 || (!savedHostId.isEmpty()))) {
                                        delivered[0] = true;
                                        onFoundTarget(bestUrl);
                                    }
                                }
                            }).start();
                        }
                    }
                });

                mainHandler.postDelayed(new Runnable() {
                    @Override public void run() {
                        isAutoConnecting = false;
                        if (connectedBaseUrl == null && isShowingGuide) {
                            callJs("window.guideSetStatus && window.guideSetStatus(" + JSONObject.quote("未自动搜到电脑：请确认电脑端已打开闪传且手机与电脑在同一 Wi-Fi。也可手动输入下方地址连接。") + ")");
                        }
                    }
                }, 4200);
            }
        }).start();
    }

    private void onFoundTarget(String baseUrl) {
        final String clean = Uploader.trimSlash(baseUrl);
        mainHandler.post(new Runnable() {
            @Override public void run() {
                if (isShowingGuide || !clean.equals(connectedBaseUrl)) {
                    loadServerPage(clean);
                }
            }
        });
    }

    private void loadServerPage(String baseUrl) {
        connectedBaseUrl = Uploader.trimSlash(baseUrl);
        isShowingGuide = false;
        isAutoConnecting = false;
        discovery.stop();
        prefs.edit().putString("lastHostUrl", connectedBaseUrl).apply();
        webView.loadUrl(connectedBaseUrl + "/");
        flushPendingShares();
    }

    public void tryManualConnectAsync(final String input) {
        String raw = input == null ? "" : input.trim();
        if (raw.isEmpty()) {
            notifyTransfer(false, "请输入电脑端显示的地址");
            return;
        }
        String normalized = normalizeHostInput(raw);
        callJs("window.guideSetStatus && window.guideSetStatus(" + JSONObject.quote("正在连接 " + normalized + " …") + ")");
        new Thread(new Runnable() {
            @Override public void run() {
                if (Uploader.checkHealth(normalized, 2500)) {
                    onFoundTarget(normalized);
                } else {
                    mainHandler.post(new Runnable() {
                        @Override public void run() {
                            Toast.makeText(MainActivity.this, "连接失败：请检查地址或电脑服务是否已启动", Toast.LENGTH_LONG).show();
                            callJs("window.guideSetStatus && window.guideSetStatus(" + JSONObject.quote("连接失败，请核对电脑「连接设备」弹窗里的地址和端口") + ")");
                        }
                    });
                }
            }
        }).start();
    }

    private String normalizeHostInput(String raw) {
        String s = raw.trim();
        if (s.startsWith("https://")) s = s.substring(8);
        else if (s.startsWith("http://")) s = s.substring(7);
        // 去掉末尾路径（如果用户复制了整个带路径链接，只保留 host:port）
        int slash = s.indexOf('/');
        if (slash >= 0) s = s.substring(0, slash);
        if (!s.contains(":")) s = s + ":8080";
        return "http://" + s;
    }

    /* ==================== 系统「分享到闪传」处理 ==================== */

    @SuppressWarnings("deprecation")
    private void handleIncomingIntent(Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        boolean isSend = Intent.ACTION_SEND.equals(action);
        boolean isMultiple = Intent.ACTION_SEND_MULTIPLE.equals(action);
        if (!isSend && !isMultiple) return;

        String mimeType = intent.getType();
        int addedFiles = 0;
        int addedTexts = 0;

        if (isSend) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (text != null && !text.trim().isEmpty() && (mimeType == null || mimeType.startsWith("text/"))) {
                pendingTexts.add(text.trim());
                addedTexts++;
            }
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri == null && intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
                uri = intent.getClipData().getItemAt(0).getUri();
            }
            if (uri != null) {
                if (stashUri(uri)) addedFiles++;
            }
        } else if (isMultiple) {
            ArrayList<Uri> uris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (uris != null) {
                for (Uri u : uris) {
                    if (u != null && stashUri(u)) addedFiles++;
                }
            }
        }

        if (addedFiles > 0 || addedTexts > 0) {
            final String tip = "收到分享内容（文件 " + addedFiles + " 个" + (addedTexts > 0 ? "、文本 " + addedTexts + " 条" : "") + "），正在发往电脑…";
            Toast.makeText(this, tip, Toast.LENGTH_LONG).show();
            mainHandler.postDelayed(new Runnable() {
                @Override public void run() {
                    flushPendingShares();
                    if (connectedBaseUrl == null) attemptAutoConnect(true);
                }
            }, 300);
        }
    }

    private boolean stashUri(Uri uri) {
        File outFile = null;
        InputStream in = null;
        try {
            String name = queryDisplayName(uri);
            if (name == null || name.trim().isEmpty()) {
                String last = uri.getLastPathSegment();
                name = last != null ? last : ("分享文件_" + System.currentTimeMillis());
            }
            // 清理文件名中的非法路径字符
            name = name.replace("/", "_").replace("\\", "_");
            File dir = new File(getCacheDir(), "shared_inbox");
            if (!dir.exists()) dir.mkdirs();
            outFile = new File(dir, System.currentTimeMillis() + "_" + Math.abs(name.hashCode() % 10000) + "_" + name);
            in = getContentResolver().openInputStream(uri);
            if (in == null) return false;
            FileOutputStream fos = new FileOutputStream(outFile);
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) fos.write(buf, 0, n);
            fos.close();
            pendingFiles.add(new StashedFile(outFile, name));
            return true;
        } catch (Exception e) {
            if (outFile != null) outFile.delete();
            return false;
        } finally {
            try { if (in != null) in.close(); } catch (IOException ignored) {}
        }
    }

    private String queryDisplayName(Uri uri) {
        Cursor c = null;
        try {
            c = getContentResolver().query(uri, null, null, null, null);
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) return c.getString(idx);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        return uri.getLastPathSegment();
    }

    private volatile boolean isUploadingShares = false;

    private void flushPendingShares() {
        final String base = connectedBaseUrl;
        if (base == null || isUploadingShares) return;
        if (pendingFiles.isEmpty() && pendingTexts.isEmpty()) return;

        isUploadingShares = true;
        final String deviceName = "我的手机";
        new Thread(new Runnable() {
            @Override public void run() {
                int okCount = 0;
                int failCount = 0;

                for (String text : pendingTexts) {
                    if (Uploader.sendTextMessage(base, text, deviceName)) {
                        pendingTexts.remove(text);
                        okCount++;
                    } else {
                        failCount++;
                    }
                }

                for (StashedFile sf : pendingFiles) {
                    final int done = okCount;
                    final int total = pendingFiles.size() + pendingTexts.size();
                    mainHandler.post(new Runnable() {
                        @Override public void run() {
                            callJs("window.LinkDeskNativeCallback && window.LinkDeskNativeCallback('shareUploadStatus', " +
                                    JSONObject.quote("{\"text\":\"正在上传分享的文件到电脑…\",\"level\":\"info\"}") + ")");
                        }
                    });
                    if (Uploader.uploadSingleFile(base, sf.file, sf.displayName, deviceName)) {
                        sf.file.delete();
                        pendingFiles.remove(sf);
                        okCount++;
                    } else {
                        failCount++;
                    }
                }

                final int fOk = okCount;
                final int fFail = failCount;
                mainHandler.post(new Runnable() {
                    @Override public void run() {
                        if (fOk > 0 && fFail == 0) {
                            Toast.makeText(MainActivity.this, "分享内容已全部发送到电脑！", Toast.LENGTH_LONG).show();
                            callJs("window.LinkDeskNativeCallback && window.LinkDeskNativeCallback('shareUploadStatus', " +
                                    JSONObject.quote("{\"text\":\"你分享的内容已全部发送到电脑！\",\"level\":\"success\"}") + ")");
                        } else if (fFail > 0) {
                            Toast.makeText(MainActivity.this, "部分分享内容未发送成功（失败 " + fFail + " 项），请确认电脑在线后重试", Toast.LENGTH_LONG).show();
                        }
                    }
                });
                isUploadingShares = false;
            }
        }).start();
    }

    /* ==================== 原生保存相册 / 保存文件 / 打开 / 分享 ==================== */

    public void saveRemoteFileAsync(final String urlStr, final String fileName, final boolean toGallery, final String mode, final String mimeHint) {
        notifyToast("正在准备文件，请稍候…");
        new Thread(new Runnable() {
            @Override public void run() {
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(urlStr).openConnection();
                    conn.setConnectTimeout(10000);
                    conn.setReadTimeout(120000);
                    conn.setRequestMethod("GET");
                    if (conn.getResponseCode() != 200) {
                        notifyTransfer(false, "下载文件失败（源文件可能已被移动或删除）");
                        return;
                    }

                    String mime = conn.getContentType();
                    if (mime != null && mime.contains(";")) mime = mime.substring(0, mime.indexOf(';')).trim();
                    if (mime == null || mime.isEmpty() || "application/octet-stream".equals(mime)) {
                        if (mimeHint != null && !mimeHint.isEmpty()) mime = mimeHint;
                        else mime = guessMime(fileName, toGallery);
                    }

                    String safeName = sanitizeName(fileName);
                    if (toGallery && !safeName.contains(".")) safeName += ".jpg";

                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                    String folder = toGallery ? EnvironmentDir.pictures() : EnvironmentDir.downloads();
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, folder + "/LinkDesk");

                    ContentResolver resolver = getContentResolver();
                    Uri collection = toGallery
                            ? MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                            : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);

                    Uri itemUri = null;
                    try {
                        itemUri = resolver.insert(collection, values);
                    } catch (Exception e) {
                        // 同名冲突兜底：加时间戳再插
                        String alt = addTimestampToName(safeName);
                        values.put(MediaStore.MediaColumns.DISPLAY_NAME, alt);
                        itemUri = resolver.insert(collection, values);
                    }

                    if (itemUri == null) {
                        notifyTransfer(false, "无法创建保存位置");
                        return;
                    }

                    OutputStream os = null;
                    InputStream is = null;
                    try {
                        os = resolver.openOutputStream(itemUri, "w");
                        is = conn.getInputStream();
                        byte[] buf = new byte[32 * 1024];
                        int n;
                        while ((n = is.read(buf)) != -1) os.write(buf, 0, n);
                        os.flush();
                    } catch (Exception writeErr) {
                        try { resolver.delete(itemUri, null, null); } catch (Exception ignored) {}
                        throw writeErr;
                    } finally {
                        try { if (os != null) os.close(); } catch (Exception ignored) {}
                        try { if (is != null) is.close(); } catch (Exception ignored) {}
                    }

                    final Uri finalUri = itemUri;
                    final String finalMime = mime;
                    final String finalSafeName = safeName;
                    mainHandler.post(new Runnable() {
                        @Override public void run() {
                            if ("view".equals(mode)) {
                                launchViewIntent(finalUri, finalMime, finalSafeName);
                            } else if ("share".equals(mode)) {
                                launchShareIntent(finalUri, finalMime);
                            } else {
                                notifyTransfer(true, toGallery ? "已保存到手机相册（LinkDesk 相簿）" : "已保存到 手机存储/Download/LinkDesk");
                            }
                        }
                    });
                } catch (Exception e) {
                    notifyTransfer(false, "保存失败：" + e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    private void launchViewIntent(Uri uri, String mime, String fileName) {
        try {
            Intent view = new Intent(Intent.ACTION_VIEW);
            view.setDataAndType(uri, mime);
            view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(view, "用其他应用打开");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(chooser);
        } catch (ActivityNotFoundException e) {
            // 若没找到对应打开应用，改为弹分享面板兜底
            launchShareIntent(uri, mime);
            notifyTransfer(false, "未找到可直接打开此格式的应用，已为你打开分享面板");
        }
    }

    private void launchShareIntent(Uri uri, String mime) {
        try {
            Intent share = new Intent(Intent.ACTION_SEND);
            share.putExtra(Intent.EXTRA_STREAM, uri);
            share.setType(mime == null ? "*/*" : mime);
            share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(share, "分享文件");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(chooser);
        } catch (Exception e) {
            notifyTransfer(false, "无法打开分享面板：" + e.getMessage());
        }
    }

    private String guessMime(String name, boolean image) {
        String ext = "";
        int dot = name.lastIndexOf('.');
        if (dot >= 0) ext = name.substring(dot + 1).toLowerCase(Locale.US);
        if ("pdf".equals(ext)) return "application/pdf";
        if ("png".equals(ext)) return "image/png";
        if ("jpg".equals(ext) || "jpeg".equals(ext)) return "image/jpeg";
        if ("webp".equals(ext)) return "image/webp";
        if ("gif".equals(ext)) return "image/gif";
        if ("mp4".equals(ext)) return "video/mp4";
        if ("zip".equals(ext)) return "application/zip";
        if (image) return "image/jpeg";
        return "*/*";
    }

    private static class EnvironmentDir {
        static String pictures() { return android.os.Environment.DIRECTORY_PICTURES; }
        static String downloads() { return android.os.Environment.DIRECTORY_DOWNLOADS; }
    }

    private String sanitizeName(String name) {
        if (name == null || name.trim().isEmpty()) return "file_" + System.currentTimeMillis();
        String s = name.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        if (s.length() > 100) {
            String ext = s.contains(".") ? s.substring(s.lastIndexOf('.')) : "";
            s = s.substring(0, Math.min(80, s.length() - ext.length())) + ext;
        }
        return s;
    }

    private String addTimestampToName(String name) {
        String ts = new SimpleDateFormat("HHmmss", Locale.US).format(new Date());
        int dot = name.lastIndexOf('.');
        if (dot > 0) return name.substring(0, dot) + "_" + ts + name.substring(dot);
        return name + "_" + ts;
    }

    /* ==================== 通用回调工具 ==================== */

    private void notifyToast(String msg) {
        mainHandler.post(new Runnable() {
            @Override public void run() {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void notifyTransfer(boolean ok, String msg) {
        final String payload;
        String json = "{\"ok\":" + (ok ? "true" : "false") + ",\"message\":" + JSONObject.quote(msg == null ? "" : msg) + "}";
        payload = json;
        mainHandler.post(new Runnable() {
            @Override public void run() {
                callJs("window.LinkDeskNativeCallback && window.LinkDeskNativeCallback('transferResult', " + JSONObject.quote(payload) + ")");
            }
        });
    }

    private void callJs(final String script) {
        mainHandler.post(new Runnable() {
            @Override public void run() {
                try {
                    if (webView != null) webView.evaluateJavascript(script, null);
                } catch (Exception ignored) {}
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER) {
            if (fileChooserCallback != null) {
                if (resultCode == RESULT_OK && data != null) {
                    List<Uri> list = new ArrayList<>();
                    ClipData clip = data.getClipData();
                    if (clip != null) {
                        for (int i = 0; i < clip.getItemCount(); i++) list.add(clip.getItemAt(i).getUri());
                    } else if (data.getData() != null) {
                        list.add(data.getData());
                    }
                    fileChooserCallback.onReceiveValue(list.toArray(new Uri[0]));
                } else {
                    fileChooserCallback.onReceiveValue(null);
                }
                fileChooserCallback = null;
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack() && !isShowingGuide) {
            webView.goBack();
        } else {
            // 返回桌面而不直接销毁进程，方便下次秒开（Android 标准行为）
            moveTaskToBack(true);
        }
    }

    @Override
    protected void onDestroy() {
        try { discovery.stop(); } catch (Exception ignored) {}
        if (webView != null) {
            try { webView.destroy(); } catch (Exception ignored) {}
        }
        super.onDestroy();
    }
}
