package com.linkdesk.app;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 纯原生 HttpURLConnection 网络传输工具（流式读写，不占用大内存）
 */
public class Uploader {

    public static boolean checkHealth(String baseUrl, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(trimSlash(baseUrl) + "/api/health");
            conn = (HttpURLConnection) u.openConnection();
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestMethod("GET");
            int code = conn.getResponseCode();
            if (code == 200) {
                InputStream is = conn.getInputStream();
                byte[] buf = new byte[1024];
                int n = is.read(buf);
                is.close();
                String body = n > 0 ? new String(buf, 0, n, StandardCharsets.UTF_8) : "";
                return body.contains("LinkDesk");
            }
            return false;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static boolean sendTextMessage(String baseUrl, String text, String deviceName) {
        HttpURLConnection conn = null;
        try {
            String body = new JSONObject()
                    .put("text", text)
                    .put("deviceName", deviceName)
                    .put("deviceType", "mobile")
                    .toString();
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);

            conn = (HttpURLConnection) new URL(trimSlash(baseUrl) + "/api/messages").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(20000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setFixedLengthStreamingMode(bytes.length);
            OutputStream os = conn.getOutputStream();
            os.write(bytes);
            os.flush();
            os.close();
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static boolean uploadSingleFile(String baseUrl, File file, String originalName, String deviceName) {
        HttpURLConnection conn = null;
        OutputStream out = null;
        try {
            String boundary = "----LinkDeskBoundary" + System.currentTimeMillis();
            String fileField = "files";

            ByteArrayOutputStream prefix = new ByteArrayOutputStream();
            writeUtf8(prefix, "--" + boundary + "\r\n");
            writeUtf8(prefix, "Content-Disposition: form-data; name=\"deviceName\"\r\n\r\n" + deviceName + "\r\n");
            writeUtf8(prefix, "--" + boundary + "\r\n");
            writeUtf8(prefix, "Content-Disposition: form-data; name=\"deviceType\"\r\n\r\nmobile\r\n");
            writeUtf8(prefix, "--" + boundary + "\r\n");
            String safeFileName = originalName == null || originalName.trim().isEmpty() ? file.getName() : originalName.replace("\"", "_");
            // 注意：服务端 decodeFilename 会把非 ASCII 按 latin1->utf8 还原，因此这里文件名按 UTF-8 原样写入头部
            writeUtf8(prefix, "Content-Disposition: form-data; name=\"" + fileField + "\"; filename=\"" + safeFileName + "\"\r\n");
            writeUtf8(prefix, "Content-Type: application/octet-stream\r\n\r\n");
            byte[] prefixBytes = prefix.toByteArray();

            ByteArrayOutputStream suffix = new ByteArrayOutputStream();
            writeUtf8(suffix, "\r\n--" + boundary + "--\r\n");
            byte[] suffixBytes = suffix.toByteArray();

            long totalLen = prefixBytes.length + file.length() + suffixBytes.length;

            conn = (HttpURLConnection) new URL(trimSlash(baseUrl) + "/api/upload").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10 * 60 * 1000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
            conn.setFixedLengthStreamingMode(totalLen);

            out = conn.getOutputStream();
            out.write(prefixBytes);

            FileInputStream fis = new FileInputStream(file);
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = fis.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            fis.close();

            out.write(suffixBytes);
            out.flush();
            out.close();
            out = null;

            int code = conn.getResponseCode();
            // 消费响应流确保连接正常回收
            InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            if (is != null) {
                byte[] tmp = new byte[2048];
                while (is.read(tmp) != -1) { /* drain */ }
                is.close();
            }
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            try { if (out != null) out.close(); } catch (Exception ignored) {}
            if (conn != null) conn.disconnect();
        }
    }

    private static void writeUtf8(ByteArrayOutputStream baos, String s) throws Exception {
        baos.write(s.getBytes(StandardCharsets.UTF_8));
    }

    public static String trimSlash(String url) {
        if (url == null) return "";
        String s = url.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }
}
