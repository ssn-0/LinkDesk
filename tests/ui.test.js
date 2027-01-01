'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright-core');
const { startServer } = require('../server/index');

function findEdgePath() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('未找到本机 Edge 或 Chrome 浏览器，无法运行 UI 测试');
}

function makeTestPdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const content =
    'BT /F1 28 Tf 56 740 Td (LinkDesk PDF Preview) Tj 0 -46 Td (Office LAN Transfer Document) Tj ET';
  objects[3] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 0; i < objects.length; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'linkdesk-ui-'));
  const dataDir = path.join(tmpRoot, 'data');
  const shotDir = path.join(tmpRoot, 'shots');
  const assetDir = path.join(tmpRoot, 'assets');
  fs.mkdirSync(shotDir, { recursive: true });
  fs.mkdirSync(assetDir, { recursive: true });

  const srv = await startServer({ port: 0, dataDir, quiet: true, openBrowser: false });
  const base = `http://127.0.0.1:${srv.port}`;
  const browser = await chromium.launch({
    executablePath: findEdgePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const errors = [];
  function watchErrors(page, label) {
    page.on('pageerror', (err) => errors.push(`[${label}] pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        // 忽略 favicon 之类或预期网络断开测试期间的 WebSocket 报错
        const text = msg.text();
        if (/WebSocket connection to .* failed/i.test(text)) return;
        errors.push(`[${label}] console.error: ${text}`);
      }
    });
  }

  let passed = 0;
  function ok(name) {
    passed++;
    console.log(`  ✔ ${name}`);
  }

  try {
    // ---------- 桌面端上下文 ----------
    const ctxDesktop = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'zh-CN',
    });
    const desktop = await ctxDesktop.newPage();
    watchErrors(desktop, 'desktop');
    await desktop.goto(base, { waitUntil: 'networkidle' });

    // 等待二维码图片加载完成
    await desktop.waitForFunction(() => {
      const img = document.getElementById('qrThumbImg');
      return img && img.src.startsWith('data:image/png') && img.complete;
    });
    assert.ok(await desktop.locator('#connStatusPill.online').isVisible());
    ok('桌面端页面加载、二维码渲染、实时连接状态为「实时已连接」');
    await desktop.screenshot({ path: path.join(shotDir, '01-desktop-empty.png') });

    // 发送一条包含链接的办公消息
    await desktop.fill('#composerInput', '各位同事，新版设计稿和周报模板已上传，请查收：');
    await desktop.press('#composerInput', 'Enter');
    await desktop.waitForSelector('.text-card');
    assert.strictEqual(await desktop.locator('.text-card').count(), 1);
    ok('桌面端输入文本并按 Enter 发送成功');

    // 构造两张测试 PNG 图片
    const dataUrl1 = await desktop.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 960; c.height = 600;
      const ctx = c.getContext('2d');
      const g = ctx.createLinearGradient(0, 0, 960, 600);
      g.addColorStop(0, '#2563eb'); g.addColorStop(1, '#4f46e5');
      ctx.fillStyle = g; ctx.fillRect(0, 0, 960, 600);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      for (let i = 0; i < 6; i++) ctx.fillRect(60, 90 + i * 75, 200 + i * 90, 36);
      ctx.fillStyle = '#ffffff'; ctx.font = 'bold 42px sans-serif';
      ctx.fillText('Q1 销售业绩看板 - 2027', 60, 66);
      ctx.font = '22px sans-serif'; ctx.fillText('LinkDesk UI Test Image 01', 60, 540);
      return c.toDataURL('image/png');
    });
    const dataUrl2 = await desktop.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 800; c.height = 500;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ecfdf5'; ctx.fillRect(0, 0, 800, 500);
      ctx.fillStyle = '#059669'; ctx.fillRect(50, 50, 700, 60);
      ctx.fillStyle = '#047857'; ctx.font = 'bold 30px sans-serif';
      ctx.fillText('会议纪要白板拍照', 70, 95);
      ctx.fillStyle = '#10b981';
      for (let i = 0; i < 5; i++) ctx.fillRect(70, 150 + i * 60, 480 - i * 40, 24);
      return c.toDataURL('image/png');
    });

    const png1 = path.join(assetDir, 'Q1业绩看板设计稿.png');
    const png2 = path.join(assetDir, '白板讨论纪要.png');
    fs.writeFileSync(png1, Buffer.from(dataUrl1.split(',')[1], 'base64'));
    fs.writeFileSync(png2, Buffer.from(dataUrl2.split(',')[1], 'base64'));

    const pdfPath = path.join(assetDir, '产品需求说明书V2.pdf');
    fs.writeFileSync(pdfPath, makeTestPdf());

    const mdPath = path.join(assetDir, '周报模板.md');
    fs.writeFileSync(mdPath, '# 本周工作周报\n\n- 完成局域网互传工具上线\n- **核心指标**稳步增长\n\n```js\nconsole.log("hello");\n```\n', 'utf8');

    const txtPath = path.join(assetDir, '值班安排说明.txt');
    fs.writeFileSync(txtPath, '2027年元旦值班表\n1. 上午：王工负责巡检\n2. 下午：李工负责响应\n', 'utf8');

    await desktop.setInputFiles('#fileInput', [png1, png2, pdfPath, mdPath, txtPath]);
    // 等待全部上传完成（uploadingList 清空且图片卡片为 2 张）
    await desktop.waitForFunction(() => {
      const cards = document.querySelectorAll('#messageList .image-msg-card').length;
      const files = document.querySelectorAll('#messageList .file-card').length;
      const uploading = document.querySelectorAll('#uploadingList .upload-card').length;
      return cards === 2 && files === 3 && uploading === 0;
    }, null, { timeout: 15000 });
    await desktop.waitForTimeout(500);
    ok('通过 UI 一次性上传 5 个文件（图片/中文名 PDF/Markdown/TXT），全部成功显示');

    // 验证同批次上传的文件保持选择顺序（不因并发上传完成先后而颠倒）
    const shownNames = await desktop.evaluate(() =>
      Array.from(document.querySelectorAll('#messageList .msg-item')).slice(1).map((el) => {
        const img = el.querySelector('.image-thumb-box img');
        if (img) {
          // 从下载链接的卡片或覆盖名取
          return el.querySelector('.image-overlay-name')?.textContent || '';
        }
        return el.querySelector('.file-card-name')?.textContent || '';
      })
    );
    assert.deepStrictEqual(shownNames.slice(0, 5), [
      'Q1业绩看板设计稿.png',
      '白板讨论纪要.png',
      '产品需求说明书V2.pdf',
      '周报模板.md',
      '值班安排说明.txt',
    ]);
    ok('同批次多文件严格按用户选择顺序展示');

    // 图片灯箱测试：点击图片缩略图打开全屏大图
    await desktop.locator('.image-thumb-box').first().click();
    await desktop.waitForSelector('#lightbox:not([hidden])');
    await desktop.click('#lbZoomIn');
    const zoomLabel = await desktop.textContent('#lbZoomLabel');
    assert.notStrictEqual(zoomLabel, '100%');
    await desktop.keyboard.press('Escape');
    await desktop.waitForSelector('#lightbox', { state: 'hidden' });
    ok('图片灯箱放大与 Esc 关闭');

    // 预览 Markdown 文件并切换渲染模式
    await desktop.locator('.file-card', { hasText: '周报模板.md' }).click();
    await desktop.waitForFunction(() => {
      const pre = document.getElementById('pvTextPre');
      return pre && pre.textContent.includes('本周工作周报');
    });
    await desktop.click('#pvModeToggle');
    await desktop.waitForSelector('.preview-md-box h1');
    assert.ok((await desktop.textContent('.preview-md-box')).includes('本周工作周报'));
    await desktop.screenshot({ path: path.join(shotDir, '02-desktop-full-light.png') });
    ok('右侧预览面板 Markdown 源码与渲染切换');

    // 预览 PDF 文件（iframe 内嵌）
    await desktop.locator('.file-card', { hasText: '产品需求说明书V2.pdf' }).click();
    await desktop.waitForSelector('.preview-iframe');
    await desktop.waitForTimeout(800);
    ok('PDF 内嵌预览 iframe 正常加载');

    // 筛选与搜索测试
    await desktop.click('.nav-item[data-filter="text"]');
    await desktop.waitForTimeout(250);
    assert.strictEqual(await desktop.locator('.msg-item').count(), 1);
    await desktop.click('.nav-item[data-filter="image"]');
    await desktop.waitForTimeout(250);
    assert.strictEqual(await desktop.locator('.image-msg-card').count(), 2);
    await desktop.click('.nav-item[data-filter="all"]');
    await desktop.fill('#searchInput', '值班');
    await desktop.waitForTimeout(350);
    assert.strictEqual(await desktop.locator('.msg-item').count(), 1);
    assert.ok(await desktop.locator('.file-card', { hasText: '值班安排说明.txt' }).isVisible());
    await desktop.click('#searchClearBtn');
    await desktop.waitForTimeout(300);
    ok('分类筛选与关键词搜索工作正常');

    // 批量模式测试
    await desktop.click('#batchModeBtn');
    await desktop.locator('.msg-item .msg-check-input').first().check();
    await desktop.locator('.msg-item .msg-check-input').nth(2).check();
    assert.ok((await desktop.textContent('#batchSelectedCount')).includes('已选 2 项'));
    await desktop.click('#batchCancelBtn');
    ok('批量选择计数与取消');

    // 二维码弹窗测试
    await desktop.click('#showQrBtn');
    assert.ok(await desktop.locator('#qrModal:not([hidden])').isVisible());
    await desktop.keyboard.press('Escape');
    ok('二维码弹窗打开与 Esc 关闭');

    // ---------- 移动端上下文（iPhone 模拟） ----------
    const ctxMobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
      locale: 'zh-CN',
    });
    const mobile = await ctxMobile.newPage();
    watchErrors(mobile, 'mobile');
    await mobile.goto(base, { waitUntil: 'networkidle' });
    await mobile.waitForSelector('.text-card');

    // 桌面端应通过 WS 实时收到移动端上线设备列表（>= 2 台设备）
    await desktop.waitForFunction(() => Number(document.getElementById('onlineCount').textContent) >= 2);
    ok('手机端接入后，桌面端在线设备数实时更新（>= 2 台）');

    await mobile.screenshot({ path: path.join(shotDir, '03-mobile-home.png') });

    // 手机端打开菜单查看二维码与设备列表
    await mobile.tap('#menuBtn');
    await mobile.waitForFunction(() => document.getElementById('sidebar').classList.contains('open'));
    await mobile.waitForTimeout(380); // 等待抽屉滑入动画完成
    await mobile.screenshot({ path: path.join(shotDir, '04-mobile-drawer.png') });
    await mobile.tap('#sidebarCloseBtn');

    // 手机端发消息，桌面端不刷新实时收到
    await mobile.tap('#composerInput');
    await mobile.fill('#composerInput', '我在手机上，收到文件了，很清晰！');
    await mobile.tap('#sendTextBtn');
    await desktop.waitForFunction(() =>
      Array.from(document.querySelectorAll('.text-card')).some((el) => el.textContent.includes('我在手机上'))
    );
    await mobile.waitForFunction(() =>
      Array.from(document.querySelectorAll('.text-card')).some((el) => el.textContent.includes('我在手机上'))
    );
    ok('手机端发送消息并通过 WebSocket 实时同步到电脑端');

    // 手机端点击文本文件，全屏预览弹出
    await mobile.tap('.file-card:has-text("值班安排说明.txt")', { timeout: 5000 });
    await mobile.waitForFunction(() => {
      const p = document.getElementById('previewPanel');
      return p.classList.contains('open') && p.getBoundingClientRect().width >= 380;
    });
    await mobile.waitForFunction(() => {
      const pre = document.getElementById('pvTextPre');
      return pre && pre.textContent.includes('元旦值班表');
    });
    await mobile.waitForTimeout(380); // 等待预览抽屉滑入动画完成
    await mobile.screenshot({ path: path.join(shotDir, '05-mobile-preview.png') });
    await mobile.tap('#previewCloseBtn');
    ok('手机端点击文件弹出全屏预览抽屉并可关闭');

    // ---------- 断线重连不丢消息测试 ----------
    await fetch(`${base}/api/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '服务正常时的基线消息', deviceName: '模拟外部设备', deviceType: 'mobile' }),
    });
    // 强制关闭所有 WS 连接模拟断线
    for (const client of srv.wss.clients) client.terminate();

    await desktop.waitForFunction(() => {
      const pill = document.getElementById('connStatusPill');
      return !pill.classList.contains('online');
    });

    // 断线间隙由外部直接写入一条消息
    await fetch(`${base}/api/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '断线间隙发来的关键通知12345', deviceName: '模拟外部设备', deviceType: 'mobile' }),
    });

    // 等待自动重连成功并自动补拉显示这条消息
    await desktop.waitForSelector('#connStatusPill.online', { timeout: 10000 });
    await desktop.waitForFunction(() =>
      Array.from(document.querySelectorAll('.text-card')).some((el) => el.textContent.includes('断线间隙发来的关键通知12345'))
    , null, { timeout: 8000 });
    ok('WS 断线后自动重连恢复「实时已连接」，并自动补拉断线期间的消息（不丢消息）');

    // 深色主题截图（美观验证）
    await desktop.click('.nav-item[data-filter="all"]');
    await desktop.evaluate(() => window.scrollTo(0, 0));
    await desktop.click('#themeToggleBtn');
    await desktop.waitForTimeout(300);
    assert.strictEqual(await desktop.getAttribute('html', 'data-theme'), 'dark');
    await desktop.locator('.file-card', { hasText: '值班安排说明.txt' }).click();
    await desktop.waitForTimeout(500);
    await desktop.screenshot({ path: path.join(shotDir, '06-desktop-dark.png') });
    ok('深色办公主题切换正常');

    // 将截图复制一份到项目外的已知临时路径供查看（同时保留临时目录路径输出）
    const outDir = path.join(os.tmpdir(), 'linkdesk-preview-shots');
    fs.mkdirSync(outDir, { recursive: true });
    for (const f of fs.readdirSync(shotDir)) {
      fs.copyFileSync(path.join(shotDir, f), path.join(outDir, f));
    }
    console.log('截图保存目录：' + outDir);

    assert.deepStrictEqual(errors, [], '浏览器控制台或页面不应出现未捕获错误：\n' + errors.join('\n'));
    ok('桌面端与移动端全程 console/pageerror 零报错');

    console.log(`\nUI 端到端测试全部通过，共 ${passed} 项验证！`);
  } finally {
    await browser.close();
    await srv.close();
    // 清理测试临时文件，仅保留截图目录便于查看
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(assetDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

run().catch((err) => {
  console.error('\nUI 测试失败：', err);
  process.exit(1);
});
