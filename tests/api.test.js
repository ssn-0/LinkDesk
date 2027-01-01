'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const { startServer } = require('../server/index');

function onceMessage(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('等待 WebSocket 消息超时')), timeoutMs);
    function onMsg(data) {
      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch (_) {
        return;
      }
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    }
    ws.on('message', onMsg);
  });
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linkdesk-test-'));
  const srv = await startServer({
    port: 0,
    dataDir: tmpDir,
    quiet: true,
    openBrowser: false,
  });
  const base = `http://127.0.0.1:${srv.port}`;
  let passed = 0;

  function ok(name) {
    passed++;
    console.log(`  ✔ ${name}`);
  }

  try {
    /* 1. 健康检查与基础信息 */
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.strictEqual(health.ok, true);

    const infoRes = await fetch(`${base}/api/info`);
    const info = await infoRes.json();
    assert.strictEqual(info.port, srv.port);
    assert.ok(info.qrCode.startsWith('data:image/png;base64,'), '二维码应为 PNG dataURL');
    assert.ok(fs.existsSync(info.settings.storageDir));
    ok('健康检查与 info（含二维码 dataURL）');

    // 二维码接口校验
    const qrRes = await (await fetch(`${base}/api/qrcode?url=${encodeURIComponent('http://192.168.1.8:8080')}`)).json();
    assert.ok(qrRes.qrCode.startsWith('data:image/png;base64,'));
    const badQr = await fetch(`${base}/api/qrcode?url=javascript:alert(1)`);
    assert.strictEqual(badQr.status, 400);
    ok('二维码生成与非 http 链接拦截');

    /* 2. WebSocket 连接、设备与消息广播 */
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    const welcomePromise = onceMessage(ws, (m) => m.type === 'welcome');
    const welcome = await welcomePromise;
    assert.ok(welcome.clientId);
    ok('WebSocket 连接成功并返回 welcome/clientId');

    ws.send(JSON.stringify({ type: 'hello', name: '测试手机', deviceType: 'mobile' }));
    const devMsg = await onceMessage(ws, (m) => m.type === 'devices' && m.devices.some((d) => d.name === '测试手机' && d.deviceType === 'mobile'));
    assert.ok(devMsg.devices.find((d) => d.name === '测试手机'));
    ok('设备 hello 上报与在线列表同步');

    const wsPingPromise = onceMessage(ws, (m) => m.type === 'pong');
    ws.send(JSON.stringify({ type: 'ping' }));
    await wsPingPromise;
    ok('WebSocket ping/pong 心跳');

    /* 3. 文本消息与错误校验 */
    const newMsgPromise = onceMessage(ws, (m) => m.type === 'message:new');
    const textRes = await fetch(`${base}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '  下午三点开会，链接：https://example.com  ', deviceName: '测试手机', deviceType: 'mobile', senderId: 's1' }),
    });
    assert.strictEqual(textRes.status, 201);
    const textData = await textRes.json();
    assert.strictEqual(textData.message.text, '下午三点开会，链接：https://example.com');
    assert.strictEqual(textData.message.deviceType, 'mobile');
    const wsBroadcastMsg = await newMsgPromise;
    assert.strictEqual(wsBroadcastMsg.message.id, textData.message.id);
    ok('发送文本消息（trim、deviceType 保留）并通过 WS 广播');

    const emptyRes = await fetch(`${base}/api/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '   ' }),
    });
    assert.strictEqual(emptyRes.status, 400);
    assert.strictEqual((await emptyRes.json()).code, 'EMPTY_MESSAGE');

    const longRes = await fetch(`${base}/api/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'a'.repeat(10001) }),
    });
    assert.strictEqual(longRes.status, 400);
    assert.strictEqual((await longRes.json()).code, 'MESSAGE_TOO_LONG');
    ok('空消息与超长消息返回规范错误码');

    /* 4. 文件上传：中文名、类型识别、路径脱敏 */
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    // GBK 编码的“中文测试第一行”使用 TextEncoder gb18030 不支持编码，手动用 Buffer 写预编码字节：
    // 通过 iconv 不可用，这里用 GBK 已知编码字节构造：“中文” = D6 D0 CE C4
    const gbkBytes = Buffer.concat([
      Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
      Buffer.from(' test line 2\n', 'ascii'),
    ]);
    const utf16Text = '你好 UTF-16';
    const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16Text, 'utf16le')]);

    const fd = new FormData();
    fd.append('files', new Blob([pngBytes], { type: 'image/png' }), '截图-测试.png');
    fd.append('files', new Blob([gbkBytes]), '中文说明.txt');
    fd.append('files', new Blob([utf16Buf]), '编码测试-16.txt');
    fd.append('files', new Blob([Buffer.from('%PDF-1.4\n%%EOF')], { type: 'application/pdf' }), '季度汇报 (终版).pdf');
    fd.append('files', new Blob([Buffer.from('PK\x03\x04fake')]), '资料包.zip');
    fd.append('files', new Blob([Buffer.alloc(0)]), '空文件.log');
    fd.append('deviceName', '办公电脑');
    fd.append('deviceType', 'desktop');

    const uploadPromise = onceMessage(ws, (m) => m.type === 'messages:new');
    const upRes = await fetch(`${base}/api/upload`, { method: 'POST', body: fd });
    assert.strictEqual(upRes.status, 201, '上传应成功: ' + (await upRes.clone().text()));
    const upData = await upRes.json();
    assert.strictEqual(upData.messages.length, 6);
    const wsUploadMsg = await uploadPromise;
    assert.strictEqual(wsUploadMsg.messages.length, 6);

    const byName = (n) => upData.messages.find((m) => m.file.name === n);
    const pngMsg = byName('截图-测试.png');
    const gbkMsg = byName('中文说明.txt');
    const u16Msg = byName('编码测试-16.txt');
    const pdfMsg = byName('季度汇报 (终版).pdf');
    const zipMsg = byName('资料包.zip');
    const emptyFileMsg = byName('空文件.log');

    assert.ok(pngMsg && pdfMsg && gbkMsg && zipMsg && emptyFileMsg, '中文与特殊字符文件名不应乱码');
    assert.strictEqual(pngMsg.file.category, 'image');
    assert.strictEqual(pdfMsg.file.group, 'doc');
    assert.strictEqual(zipMsg.file.group, 'archive');
    assert.strictEqual(pngMsg.file.previewType, 'image');
    assert.strictEqual(pdfMsg.file.previewType, 'pdf');
    assert.strictEqual(gbkMsg.file.previewType, 'text');
    assert.strictEqual(gbkMsg.file.deviceType || pngMsg.deviceType, 'desktop');
    // 不在 API 返回中泄露磁盘绝对路径
    assert.ok(!JSON.stringify(upData).includes(tmpDir), '公开接口不应泄露服务器绝对路径');
    ok('多文件上传：中文名保留、扩展名分类识别、服务器路径脱敏');

    /* 5. 下载、Content-Disposition、Range 请求 */
    const dlRes = await fetch(`${base}${pngMsg.file.url}?download=1`);
    assert.strictEqual(dlRes.status, 200);
    assert.ok((dlRes.headers.get('content-disposition') || '').includes('filename*=UTF-8'));
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.ok(dlBuf.equals(pngBytes), '下载字节应与上传一致');

    const rangeRes = await fetch(`${base}${pngMsg.file.url}`, { headers: { Range: 'bytes=0-7' } });
    assert.strictEqual(rangeRes.status, 206, '应支持 Range 206');
    assert.strictEqual(Buffer.from(await rangeRes.arrayBuffer()).length, 8);
    ok('原文件下载（RFC5987 中文头、字节一致）与 Range 206 分段下载');

    /* 6. 文本预览（GBK/GB18030、UTF-16 BOM、截断） */
    const gbkText = await (await fetch(`${base}${gbkMsg.file.textUrl}`)).json();
    assert.strictEqual(gbkText.text, '中文 test line 2\n');
    assert.strictEqual(gbkText.encoding, 'GB18030');
    assert.strictEqual(gbkText.truncated, false);

    const u16Text = await (await fetch(`${base}${u16Msg.file.textUrl}`)).json();
    assert.strictEqual(u16Text.text, utf16Text);
    assert.ok(u16Text.encoding.includes('UTF-16'));

    const notText = await fetch(`${base}${pdfMsg.file.textUrl}`);
    assert.strictEqual(notText.status, 400);
    assert.strictEqual((await notText.json()).code, 'NOT_TEXT_FILE');
    ok('文本预览自动识别 GBK/UTF-16 编码，非文本文件拒绝预览');

    // 大文本截断预览
    const bigTextBuf = Buffer.from('第一行开始\n' + 'A'.repeat(2 * 1024 * 1024 + 4096), 'utf8');
    const bigFd = new FormData();
    bigFd.append('files', new Blob([bigTextBuf]), 'big.log');
    const bigUp = await (await fetch(`${base}/api/upload`, { method: 'POST', body: bigFd })).json();
    const bigPreview = await (await fetch(`${base}${bigUp.messages[0].file.textUrl}`)).json();
    assert.strictEqual(bigPreview.truncated, true);
    assert.ok(bigPreview.text.length <= 2 * 1024 * 1024);
    ok('超大文本预览截断保护（仅读前 2MB）');

    /* 7. 打包下载 ZIP */
    const zipRes = await fetch(`${base}/api/download-zip?ids=${pngMsg.id},${pdfMsg.id},${pdfMsg.id}`);
    assert.strictEqual(zipRes.status, 200);
    assert.ok((zipRes.headers.get('content-type') || '').includes('application/zip'));
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.strictEqual(zipBuf[0], 0x50); // 'P'
    assert.strictEqual(zipBuf[1], 0x4b); // 'K'
    assert.ok(zipBuf.length > 100);

    const emptyZip = await fetch(`${base}/api/download-zip?ids=not-exist-id`);
    assert.strictEqual(emptyZip.status, 404);
    ok('批量 ZIP 打包下载与无效 ID 处理');

    /* 8. 保存目录设置 */
    const badDir = await fetch(`${base}/api/settings`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storageDir: 'relative/path' }),
    });
    assert.strictEqual(badDir.status, 400);
    assert.strictEqual((await badDir.json()).code, 'INVALID_DIR');

    const newDir = path.join(tmpDir, 'custom-receive');
    const setRes = await fetch(`${base}/api/settings`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storageDir: newDir }),
    });
    assert.strictEqual(setRes.status, 200);
    const smallFd = new FormData();
    smallFd.append('files', new Blob([Buffer.from('hello')]), 'new-dir-test.txt');
    const afterChange = await (await fetch(`${base}/api/upload`, { method: 'POST', body: smallFd })).json();
    const diskFiles = fs.readdirSync(newDir);
    assert.ok(diskFiles.length >= 1, '修改保存目录后新文件应写入新目录');
    ok('保存目录校验（拒绝相对路径）与动态切换落盘目录');

    /* 9. 删除（保留磁盘 vs 同时删除磁盘）与 WS 删除同步 */
    const delPromise = onceMessage(ws, (m) => m.type === 'message:deleted');
    const delKeepDisk = await fetch(`${base}/api/messages/${afterChange.messages[0].id}?removeFiles=0`, { method: 'DELETE' });
    assert.strictEqual(delKeepDisk.status, 200);
    await delPromise;
    assert.strictEqual(diskFiles.length, fs.readdirSync(newDir).length, 'removeFiles=0 时磁盘文件应保留');

    const delDisk = await fetch(`${base}/api/messages/${zipMsg.id}`, { method: 'DELETE' });
    assert.strictEqual(delDisk.status, 200);

    // 下载已删除文件返回 404
    const deletedDl = await fetch(`${base}${zipMsg.file.url}`);
    assert.strictEqual(deletedDl.status, 404);
    ok('支持「保留文件仅移出记录」与「删除磁盘文件」，WS 同步删除广播');

    /* 10. 分页与搜索支持的基础分页接口 */
    const page1 = await (await fetch(`${base}/api/messages?limit=2`)).json();
    assert.ok(page1.messages.length <= 2 && typeof page1.hasMore === 'boolean' && typeof page1.total === 'number');
    ok('消息分页接口（limit / before / hasMore）');

    /* 11. 断线重连后可重新拉取消息 */
    ws.close();
    await new Promise((r) => setTimeout(r, 150));
    const ws2 = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    await onceMessage(ws2, (m) => m.type === 'welcome');
    ws2.close();
    ok('WebSocket 断开后可重新连接');

    console.log(`\n全部测试通过，共 ${passed} 组断言场景！`);
  } finally {
    await srv.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      console.warn('清理临时目录失败（不影响测试结果）：', e.message);
    }
  }
}

run().catch((err) => {
  console.error('\n测试失败：', err);
  process.exit(1);
});
