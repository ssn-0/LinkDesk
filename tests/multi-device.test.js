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
  throw new Error('未找到本机 Edge 或 Chrome');
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'linkdesk-multi-'));
  const dataDir = path.join(tmpRoot, 'data');
  const shotOut = path.join(os.tmpdir(), 'linkdesk-preview-shots');
  fs.mkdirSync(shotOut, { recursive: true });

  const srv = await startServer({ port: 0, dataDir, quiet: true, openBrowser: false });
  const base = `http://127.0.0.1:${srv.port}`;
  const browser = await chromium.launch({
    executablePath: findEdgePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const errors = [];
  function watch(page, label) {
    page.on('pageerror', (err) => errors.push(`[${label}] pageerror: ${err.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/WebSocket connection/i.test(m.text())) {
        errors.push(`[${label}] console.error: ${m.text()}`);
      }
    });
  }

  let passed = 0;
  const ok = (name) => {
    passed++;
    console.log(`  ✔ ${name}`);
  };

  try {
    // 1 台电脑 + 4 台手机同时连接
    const ctxPc = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    const pc = await ctxPc.newPage();
    watch(pc, 'pc');
    await pc.goto(base, { waitUntil: 'domcontentloaded' });

    const phones = [];
    const uaList = [
      { name: '小米Android', ua: 'Mozilla/5.0 (Linux; Android 15; 25113PN0EC) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', w: 390, h: 844 },
      { name: 'iPhone15', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1', w: 390, h: 844 },
      { name: '小屏iPhoneSE', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1', w: 375, h: 667 },
      { name: '华为Android', ua: 'Mozilla/5.0 (Linux; Android 14; HUAWEI Mate 60) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36', w: 412, h: 892 },
    ];

    for (let i = 0; i < uaList.length; i++) {
      const spec = uaList[i];
      const ctx = await browser.newContext({
        viewport: { width: spec.w, height: spec.h },
        isMobile: true,
        hasTouch: true,
        locale: 'zh-CN',
        userAgent: spec.ua,
      });
      const p = await ctx.newPage();
      watch(p, `phone${i}`);
      await p.goto(base, { waitUntil: 'domcontentloaded' });
      phones.push({ page: p, name: spec.name });
    }

    // 1. 全部 5 台设备都看到 5 台在线，角标都是 5
    for (const { page, name } of [{ page: pc, name: '电脑' }, ...phones]) {
      await page.waitForFunction(() => document.getElementById('topbarDeviceBadge').textContent === '5');
    }
    ok('1 台电脑 + 4 台手机共 5 台设备同时在线，所有端的在线人数角标均实时显示为 5');

    // 2. 五方交叉消息广播：电脑 → 4 台手机、手机0 → 其余 4 台、手机3 → 其余 4 台
    await pc.fill('#composerInput', '电脑群发：今天下午统一使用闪传互传资料');
    await pc.press('#composerInput', 'Enter');
    for (const { page } of phones) {
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.text-card')).some((e) => e.textContent.includes('电脑群发：今天下午统一使用闪传互传资料')));
    }
    ok('电脑端发送消息，4 台手机全部实时收到（无需刷新）');

    await phones[0].page.fill('#composerInput', '手机0发来的跨端同步测试');
    await phones[0].page.tap('#sendTextBtn');
    await pc.waitForFunction(() => Array.from(document.querySelectorAll('.text-card')).some((e) => e.textContent.includes('手机0发来的跨端同步测试')));
    for (const { page } of phones.slice(1)) {
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.text-card')).some((e) => e.textContent.includes('手机0发来的跨端同步测试')));
    }
    ok('任意一台手机发送消息，电脑与其余 3 台手机全部实时收到（多对多广播）');

    // 3. 文件上传多端同步
    const testFile = path.join(tmpRoot, '现场拍照汇总表.txt');
    fs.writeFileSync(testFile, '多设备并发互传测试文件内容', 'utf8');
    await phones[1].page.setInputFiles('#fileInput', [testFile]);
    await pc.waitForSelector('.file-card:has-text("现场拍照汇总表.txt")');
    for (const { page } of [phones[0], phones[2], phones[3]]) {
      await page.waitForSelector('.file-card:has-text("现场拍照汇总表.txt")');
    }
    ok('任一台手机上传文件，电脑与其余手机全部实时显示');

    // 4. 小屏手机抽屉一屏放下且不重叠（375×667）
    await phones[2].page.tap('#menuBtn');
    await phones[2].page.waitForFunction(() => document.getElementById('sidebar').classList.contains('open'));
    await phones[2].page.waitForTimeout(380);
    const drawerCheck = await phones[2].page.evaluate(() => {
      const sb = document.getElementById('sidebar');
      const rects = Array.from(sb.children)
        .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height > 0)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { cls: el.className, top: r.top, bottom: r.bottom };
        });
      for (let i = 1; i < rects.length; i++) {
        if (rects[i].top < rects[i - 1].bottom - 1) {
          return { ok: false, overlap: `${rects[i - 1].cls} 与 ${rects[i].cls}` };
        }
      }
      return { ok: true, scrollHeight: sb.scrollHeight, clientHeight: sb.clientHeight };
    });
    assert.ok(drawerCheck.ok, '手机抽屉不应重叠: ' + drawerCheck.overlap);
    assert.ok(drawerCheck.scrollHeight <= drawerCheck.clientHeight + 4, `手机抽屉应一屏放下，scroll=${drawerCheck.scrollHeight}, client=${drawerCheck.clientHeight}`);
    ok(`小屏 iPhone SE（375×667）抽屉精简后一屏完整放下（${drawerCheck.scrollHeight}px）且无任何重叠`);
    await phones[2].page.screenshot({ path: path.join(shotOut, '12-phone-drawer-clean.png') });

    // 5. 手机端打开连接中心弹窗（显示 5 台设备，内部滚动不撑爆弹窗）
    await phones[2].page.tap('#mobileDevicesEntry');
    await phones[2].page.waitForSelector('#qrModal:not([hidden])');
    await phones[2].page.waitForTimeout(350);
    assert.strictEqual(await phones[2].page.locator('#modalDeviceList .modal-device-item').count(), 5);
    const modalRectOk = await phones[2].page.evaluate(() => {
      const r = document.querySelector('#qrModal .conn-center-card').getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight;
    });
    assert.ok(modalRectOk, '连接中心弹窗在 5 台设备时也不应超出手机屏幕');
    await phones[2].page.screenshot({ path: path.join(shotOut, '13-phone-conn-center.png') });
    ok('手机端连接中心弹窗完整显示二维码、说明与 5 台设备列表（弹窗不超出屏幕）');
    await phones[2].page.tap('#qrModal .modal-close');

    // 6. 新设备接入提示：在当前 5 台设备基础上再接入第 6 台设备，PC 实时捕获提示 Toast
    const ctxPhone6 = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
    });
    const phone6 = await ctxPhone6.newPage();
    watch(phone6, 'phone6');
    await Promise.all([
      pc.waitForSelector('.toast:has-text("当前共 6 台在线")', { timeout: 8000 }),
      phone6.goto(base, { waitUntil: 'domcontentloaded' }),
    ]);
    await phone6.close();
    await ctxPhone6.close();
    ok('已有多台设备在线时，第 6 台新设备接入瞬间电脑端实时弹出「新设备已接入」提示');

    // 7. 设备改名全局同步 + 历史来源名更新 + 清除 localStorage 后持久记忆
    await pc.click('#openConnCenterBtn');
    await pc.waitForSelector('#qrModal:not([hidden])');
    const targetItem = pc.locator('#modalDeviceList .modal-device-item', { hasText: 'Android 手机' }).first();
    await targetItem.locator('.rename-device-btn').click();
    await pc.waitForSelector('#renameDeviceInput');
    await pc.fill('#renameDeviceInput', '1号测试手机');
    await pc.click('#genericModalFoot .btn-primary');

    for (const p of [pc, ...phones.map((x) => x.page)]) {
      await p.waitForFunction(() => document.getElementById('modalDeviceList').textContent.includes('1号测试手机'));
    }
    ok('给其中一台手机改名为「1号测试手机」后，其余所有在线设备列表同步显示新名字');

    const historyUpdated = await pc.evaluate(() => {
      const items = Array.from(document.querySelectorAll('.msg-item'));
      return items.some((it) => it.querySelector('.text-card')?.textContent.includes('手机0发来的跨端同步测试') && it.querySelector('.msg-sender')?.textContent === '1号测试手机');
    });
    assert.ok(historyUpdated, '历史消息来源名应同步更新');
    ok('该手机历史消息的来源名称在其他设备上同步更新');

    // 清除该手机 localStorage 并重载（新页面初始加载 modalDeviceList 还是空的，检查其 WS hello 后收到 profile:name 更新本地）
    await phones[0].page.evaluate(() => localStorage.removeItem('ld_device_name'));
    await phones[0].page.reload({ waitUntil: 'domcontentloaded' });
    await phones[0].page.waitForFunction(() => document.getElementById('modalDeviceList').textContent.includes('1号测试手机'));
    await phones[0].page.fill('#composerInput', '重连后仍用记住的名字');
    await phones[0].page.tap('#sendTextBtn');
    await pc.waitForFunction(() => {
      const items = Array.from(document.querySelectorAll('.msg-item'));
      return items.some((it) => it.querySelector('.text-card')?.textContent.includes('重连后仍用记住的名字') && it.querySelector('.msg-sender')?.textContent === '1号测试手机');
    });
    ok('清除浏览器 localStorage 并重连后，服务端持久记忆的设备备注名依然生效');

    await pc.screenshot({ path: path.join(shotOut, '14-pc-conn-center.png') });
    await pc.click('#qrModal .modal-close');
    await pc.waitForTimeout(300);
    await pc.screenshot({ path: path.join(shotOut, '10-pc-five-devices.png') });

    // 桌面端 5 台设备侧边栏区块不重叠断言
    const pcSideOk = await pc.evaluate(() => {
      const rects = Array.from(document.getElementById('sidebar').children)
        .filter((el) => el.getBoundingClientRect().height > 0)
        .map((el) => el.getBoundingClientRect());
      for (let i = 1; i < rects.length; i++) if (rects[i].top < rects[i - 1].bottom - 1) return false;
      return true;
    });
    assert.ok(pcSideOk, '电脑端 5 台设备在线时侧边栏不应重叠');
    ok('电脑端 5 台设备在线时侧边栏各区块无重叠');

    assert.deepStrictEqual(errors, [], '浏览器无报错：\n' + errors.join('\n'));
    ok('5~6 台多设备并发场景全程浏览器 console/pageerror 零报错');

    console.log(`\n多设备同连专项测试全部通过，共 ${passed} 项验证！截图目录：${shotOut}`);
  } finally {
    await browser.close();
    await srv.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) {}
  }
}

run().catch((err) => {
  console.error('\n多设备测试失败：', err);
  process.exit(1);
});
