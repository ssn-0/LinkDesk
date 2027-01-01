package com.linkdesk.app;

import android.webkit.JavascriptInterface;

/**
 * 暴露给网页 JS 的原生桥方法（window.AndroidNative.xxx）
 * 注意：全部方法内部转交 MainActivity 的异步线程执行，绝不阻塞 JS 线程。
 */
public class NativeBridge {
    private final MainActivity activity;

    public NativeBridge(MainActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public void saveToGallery(String url, String fileName) {
        activity.saveRemoteFileAsync(url, fileName, true, "save", null);
    }

    @JavascriptInterface
    public void saveToDownloads(String url, String fileName) {
        activity.saveRemoteFileAsync(url, fileName, false, "save", null);
    }

    @JavascriptInterface
    public void openWithApp(String url, String fileName, String mime) {
        activity.saveRemoteFileAsync(url, fileName, false, "view", mime);
    }

    @JavascriptInterface
    public void shareFile(String url, String fileName, String mime) {
        activity.saveRemoteFileAsync(url, fileName, false, "share", mime);
    }

    @JavascriptInterface
    public void connectToHost(String inputUrl) {
        activity.tryManualConnectAsync(inputUrl);
    }

    @JavascriptInterface
    public void rescan() {
        activity.retryDiscovery();
    }

    @JavascriptInterface
    public String getSavedHostUrl() {
        String s = activity.getSavedHostUrl();
        return s == null ? "" : s;
    }
}
