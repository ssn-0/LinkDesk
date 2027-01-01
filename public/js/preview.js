'use strict';

/* 右侧预览面板与全屏灯箱管理 */

class PreviewPanelManager {
  constructor({ onCloseOverlay, getImageList }) {
    this.panel = document.getElementById('previewPanel');
    this.nameEl = document.getElementById('previewFileName');
    this.metaEl = document.getElementById('previewFileMeta');
    this.toolbar = document.getElementById('previewToolbar');
    this.body = document.getElementById('previewBody');
    this.closeBtn = document.getElementById('previewCloseBtn');
    this.expandBtn = document.getElementById('previewExpandBtn');

    this.onCloseOverlay = onCloseOverlay || (() => {});
    this.getImageList = getImageList || (() => []);
    this.current = null;
    this.loadToken = 0;

    // 预览图片缩放旋转状态
    this.imgTransform = { scale: 1, rotate: 0 };

    this._bindEvents();
    this._restoreWidth();
    this.showPlaceholder();
  }

  isNarrowOverlay() {
    return window.innerWidth < 1360;
  }

  _bindEvents() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.expandBtn.addEventListener('click', () => this.toggleFullscreen());

    // 工具栏事件统一委托（避免重复绑定累积）
    this.toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn || !this.current) return;
      const act = btn.dataset.act;
      const img = this.body.querySelector('#pvImage');
      if (act === 'zoom-in') this.imgTransform.scale = Math.min(8, this.imgTransform.scale * 1.25);
      else if (act === 'zoom-out') this.imgTransform.scale = Math.max(0.1, this.imgTransform.scale / 1.25);
      else if (act === 'rotate') this.imgTransform.rotate = (this.imgTransform.rotate + 90) % 360;
      else if (act === 'reset') this.imgTransform = { scale: 1, rotate: 0 };
      else if (act === 'lightbox') return this.openImageLightbox(this.current);
      else if (act === 'native-save-gallery') {
        NativeBridge.saveToGallery(this.current.file);
        window.dispatchEvent(new CustomEvent('linkdesk-toast', { detail: { text: '正在保存到手机相册…', type: 'info' } }));
        return;
      } else if (act === 'native-save-file') {
        NativeBridge.saveToDownloads(this.current.file);
        window.dispatchEvent(new CustomEvent('linkdesk-toast', { detail: { text: '正在保存文件到手机…', type: 'info' } }));
        return;
      } else if (act === 'native-open-app') {
        NativeBridge.openWithApp(this.current.file);
        return;
      } else if (act === 'native-share-file') {
        NativeBridge.shareFile(this.current.file);
        return;
      } else if (act === 'native-copy-file') {
        if (this.onToast) this.onToast('正在复制文件到剪贴板…', 'info');
        NativeBridge.copyFileToClipboard({ ...this.current.file, id: this.current.id });
        return;
      } else if (act === 'native-save-as') {
        NativeBridge.saveFileAs({ ...this.current.file, id: this.current.id });
        return;
      }
      if (img) img.style.transform = `scale(${this.imgTransform.scale}) rotate(${this.imgTransform.rotate}deg)`;
    });

    // 拖拽调整宽度
    const resizer = document.getElementById('previewResizer');
    if (resizer) {
      let startX = 0;
      let startW = 0;
      const onMove = (e) => {
        const w = Math.min(780, Math.max(320, startW + (startX - e.clientX)));
        this.panel.style.width = w + 'px';
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        document.body.style.userSelect = '';
        try {
          localStorage.setItem('ld_preview_w', String(this.panel.offsetWidth));
        } catch (_) {}
      };
      resizer.addEventListener('mousedown', (e) => {
        e.preventDefault();
        startX = e.clientX;
        startW = this.panel.offsetWidth;
        document.body.style.userSelect = 'none';
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
    }

    window.addEventListener('resize', () => {
      if (!this.isNarrowOverlay() && this.current) {
        // 从窄屏回到宽屏时确保内嵌面板可见
        this.panel.classList.remove('collapsed');
      }
    });
  }

  _restoreWidth() {
    try {
      const saved = Number(localStorage.getItem('ld_preview_w'));
      if (saved >= 320 && saved <= 780 && window.innerWidth >= 1360) {
        this.panel.style.width = saved + 'px';
      }
    } catch (_) {}
  }

  _stopMedia() {
    // 停止音频/视频播放，防止后台残留声音
    this.body.querySelectorAll('video, audio').forEach((el) => {
      try {
        el.pause();
        el.removeAttribute('src');
        el.load();
      } catch (_) {}
    });
  }

  showPlaceholder() {
    this._stopMedia();
    this.current = null;
    this.loadToken++;
    this.nameEl.textContent = '快速预览';
    this.metaEl.textContent = '';
    this.toolbar.innerHTML = '';
    this.expandBtn.style.display = 'none';
    this.closeBtn.innerHTML = iconSvg('close');
    this.body.innerHTML = `
      <div class="preview-placeholder">
        <div class="preview-placeholder-icon">${iconSvg('eye')}</div>
        <p>点击任意文件或图片<br/>即可在此快速预览</p>
        <div class="preview-kbd-tips">
          <div><span>粘贴截图上传</span><span><kbd>Ctrl</kbd>+<kbd>V</kbd></span></div>
          <div><span>发送文本消息</span><span><kbd>Enter</kbd></span></div>
          <div><span>收起 / 展开左栏</span><span><kbd>Ctrl</kbd>+<kbd>B</kbd></span></div>
          <div><span>关闭预览 / 弹窗</span><span><kbd>Esc</kbd></span></div>
        </div>
      </div>`;
  }

  openPanelVisual() {
    this.panel.classList.remove('collapsed');
    if (this.isNarrowOverlay()) {
      this.panel.classList.add('open');
    }
  }

  close() {
    if (this.panel.classList.contains('fullscreen')) {
      this.panel.classList.remove('fullscreen');
    }
    if (this.isNarrowOverlay()) {
      this.panel.classList.remove('open');
      this.onCloseOverlay();
      this._stopMedia();
    } else {
      this.panel.classList.add('collapsed');
      this._stopMedia();
    }
  }

  isOpenVisible() {
    if (this.panel.classList.contains('fullscreen')) return true;
    if (this.isNarrowOverlay()) return this.panel.classList.contains('open');
    return !this.panel.classList.contains('collapsed');
  }

  toggleFullscreen() {
    if (!this.current) return;
    this.panel.classList.toggle('fullscreen');
    if (this.panel.classList.contains('fullscreen')) {
      this.panel.classList.remove('collapsed');
    }
  }

  /** 外部删除消息后检查当前预览是否失效 */
  handleDeleted(ids) {
    if (this.current && ids.includes(this.current.id)) {
      this.showPlaceholder();
      if (!this.isNarrowOverlay()) {
        // 宽屏保留空预览面板
      }
    }
  }

  /** 展示消息预览；openDrawer 为 true 时在窄屏下强制弹出抽屉 */
  show(msg, { openDrawer = true } = {}) {
    if (!msg || msg.kind !== 'file') return;
    this._stopMedia();
    this.current = msg;
    this.loadToken++;
    const token = this.loadToken;
    const f = msg.file;

    this.nameEl.textContent = f.name;
    this.nameEl.title = f.name;
    this.metaEl.textContent = `${f.label} · ${formatBytes(f.size)} · 来自 ${msg.deviceName}`;
    this.expandBtn.style.display = '';
    this.closeBtn.innerHTML = iconSvg(this.isNarrowOverlay() ? 'close' : 'close');
    this.imgTransform = { scale: 1, rotate: 0 };

    if (openDrawer) this.openPanelVisual();

    if (!f.available) {
      this.toolbar.innerHTML = '';
      this.body.innerHTML = `
        <div class="preview-unsupported">
          ${fileBadgeHtml(f)}
          <h4>${escapeHtml(f.name)}</h4>
          <p>源文件已不在保存目录中，可能已被移动或删除。</p>
        </div>`;
      return;
    }

    switch (f.previewType) {
      case 'image':
        this._renderImage(msg);
        break;
      case 'pdf':
        this._renderPdf(msg);
        break;
      case 'video':
        this._renderVideo(msg);
        break;
      case 'audio':
        this._renderAudio(msg);
        break;
      case 'text':
        this._renderText(msg, token);
        break;
      default:
        this._renderUnsupported(msg);
    }
  }

  _commonActionBtns(msg) {
    const f = msg.file;
    const isImg = f.category === 'image';
    if (NativeBridge.hasAndroid()) {
      return `
        <button class="btn btn-sm btn-soft" data-act="${isImg ? 'native-save-gallery' : 'native-save-file'}">${iconSvg('download')} ${isImg ? '保存到相册' : '保存到手机'}</button>
        <button class="btn btn-sm btn-ghost" data-act="native-open-app">用应用打开</button>
        <button class="btn btn-sm btn-ghost" data-act="native-share-file">分享</button>
      `;
    }
    const desktopExtra = NativeBridge.hasDesktop()
      ? `<button class="btn btn-sm btn-soft" data-act="native-copy-file" title="复制文件本体，可在微信/QQ或桌面按 Ctrl+V 粘贴">${iconSvg('copy')} 复制文件</button>
         <button class="btn btn-sm btn-ghost" data-act="native-save-as">另存为…</button>`
      : '';
    return `
      ${desktopExtra}
      <a class="btn btn-sm btn-soft" href="${f.downloadUrl}" download title="下载到本设备">
        ${iconSvg('download')}<span>下载</span>
      </a>
      <a class="btn btn-sm btn-ghost" href="${f.url}" target="_blank" rel="noopener" title="在浏览器新标签页打开">
        ${iconSvg('external')}<span>新窗口</span>
      </a>`;
  }

  _renderImage(msg) {
    const f = msg.file;
    this.toolbar.innerHTML = `
      <button class="btn btn-sm btn-ghost" data-act="zoom-in" title="放大">${iconSvg('zoom')} 放大</button>
      <button class="btn btn-sm btn-ghost" data-act="zoom-out" title="缩小">缩小</button>
      <button class="btn btn-sm btn-ghost" data-act="reset" title="还原大小与角度">还原</button>
      <button class="btn btn-sm btn-ghost" data-act="rotate" title="旋转 90°">旋转</button>
      <button class="btn btn-sm btn-primary" data-act="lightbox" title="全屏大图查看">${iconSvg('zoom')} 大图</button>
      ${this._commonActionBtns(msg)}
    `;

    this.body.innerHTML = `
      <div class="preview-stage-center">
        <img class="preview-image" id="pvImage" src="${f.url}" alt="${escapeHtml(f.name)}" draggable="false" />
      </div>
    `;
    const img = this.body.querySelector('#pvImage');
    const applyTransform = () => {
      const { scale, rotate } = this.imgTransform;
      img.style.transform = `scale(${scale}) rotate(${rotate}deg)`;
    };
    img.addEventListener('click', () => {
      this.openImageLightbox(msg);
    });
    img.addEventListener('dblclick', () => this.openImageLightbox(msg));
    img.addEventListener('error', () => {
      this.body.innerHTML = `
        <div class="preview-unsupported">
          ${fileBadgeHtml(f)}
          <h4>此图片格式暂不支持直接显示</h4>
          <p>${escapeHtml(f.ext.toUpperCase())} 格式（如部分手机 HEIC 照片或专业相机 RAW/TIFF）需要下载后用系统相册或专业软件打开。</p>
          <div class="preview-unsupported-btns">
            <a class="btn btn-primary" href="${f.downloadUrl}" download>${iconSvg('download')} 下载原图</a>
          </div>
        </div>`;
    });
  }

  _renderPdf(msg) {
    const f = msg.file;
    this.toolbar.innerHTML = this._commonActionBtns(msg);
    this.body.innerHTML = `
      <div class="preview-notice info">若下方未显示 PDF 内容（部分手机浏览器不支持内嵌 PDF），请点击「新窗口」或「下载」查看。</div>
      <div class="preview-frame-wrap">
        <iframe class="preview-iframe" src="${f.url}#view=FitH" title="PDF 预览"></iframe>
      </div>
    `;
  }

  _renderVideo(msg) {
    const f = msg.file;
    this.toolbar.innerHTML = this._commonActionBtns(msg);
    this.body.innerHTML = `
      <div class="preview-media">
        <video controls playsinline preload="metadata" src="${f.url}"></video>
        <div class="field-hint" style="text-align:center;margin-top:10px;">无法播放此编码格式时，请点击「下载」用本地播放器打开。</div>
      </div>
    `;
    const video = this.body.querySelector('video');
    video.addEventListener('error', () => {
      // 浏览器无法解码某些 MKV/AVI/WMV 编码
    });
  }

  _renderAudio(msg) {
    const f = msg.file;
    this.toolbar.innerHTML = this._commonActionBtns(msg);
    this.body.innerHTML = `
      <div class="preview-media" style="text-align:center;padding-top:48px;">
        <div class="file-badge cat-audio" style="width:76px;height:82px;margin:0 auto 18px;border-radius:18px;">
          ${iconSvg('music')}<span class="file-badge-ext">${escapeHtml(f.extLabel)}</span>
        </div>
        <div style="font-weight:600;margin-bottom:18px;word-break:break-all;">${escapeHtml(f.name)}</div>
        <audio controls preload="metadata" src="${f.url}" style="width:100%;"></audio>
      </div>
    `;
  }

  async _renderText(msg, token) {
    const f = msg.file;
    const isMd = f.ext === 'md' || f.ext === 'markdown';
    let mode = 'source';

    this.toolbar.innerHTML = `
      <span class="badge-online" id="pvEncodingBadge" style="background:var(--bg-soft);color:var(--text-2);">加载中…</span>
      ${isMd ? '<button class="btn btn-sm btn-soft" id="pvModeToggle">渲染预览</button>' : ''}
      <button class="btn btn-sm btn-ghost" id="pvCopyBtn">${iconSvg('copy')} 复制内容</button>
      ${this._commonActionBtns(msg)}
    `;
    this.body.innerHTML = `<div class="preview-text-box"><pre class="preview-text-pre" id="pvTextPre">正在读取文本内容…</pre></div>`;

    try {
      const data = await Api.textPreview(msg.id);
      if (token !== this.loadToken) return; // 已切换到其他文件

      const badge = document.getElementById('pvEncodingBadge');
      if (badge) badge.textContent = `${data.encoding}${data.truncated ? ' · 仅显示前 2MB' : ''}`;

      if (data.truncated) {
        const notice = document.createElement('div');
        notice.className = 'preview-notice';
        notice.textContent = '文本内容较大，仅预览前 2MB。完整内容请下载查看。';
        this.body.prepend(notice);
      }

      const renderSource = () => {
        const box = document.createElement('div');
        box.className = 'preview-text-box';
        const pre = document.createElement('pre');
        pre.id = 'pvTextPre';
        pre.className = 'preview-text-pre';
        if (data.size <= 256 * 1024 && ['js', 'ts', 'json', 'py', 'java', 'c', 'cpp', 'go', 'sh', 'sql', 'html', 'css', 'xml'].includes(f.ext)) {
          highlightCodeInto(pre, data.text);
        } else {
          pre.textContent = data.text || '（空文件）';
        }
        box.appendChild(pre);
        this.body.innerHTML = '';
        if (data.truncated) {
          const notice = document.createElement('div');
          notice.className = 'preview-notice';
          notice.textContent = '文本内容较大，仅预览前 2MB。完整内容请下载查看。';
          this.body.appendChild(notice);
        }
        this.body.appendChild(box);
      };

      const renderMd = () => {
        const wrap = document.createElement('div');
        wrap.className = 'preview-md-box';
        wrap.innerHTML = renderMarkdownSafe(data.text);
        this.body.innerHTML = '';
        this.body.appendChild(wrap);
      };

      renderSource();

      const toggleBtn = document.getElementById('pvModeToggle');
      if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
          mode = mode === 'source' ? 'md' : 'source';
          toggleBtn.textContent = mode === 'source' ? '渲染预览' : '查看源码';
          if (mode === 'md') renderMd();
          else renderSource();
        });
      }

      const copyBtn = document.getElementById('pvCopyBtn');
      if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
          const ok = await copyTextToClipboard(data.text);
          if (this.onToast) this.onToast(ok ? '文本内容已复制' : '复制失败，请手动选择复制', ok ? 'success' : 'error');
        });
      }
    } catch (err) {
      if (token !== this.loadToken) return;
      const pre = document.getElementById('pvTextPre');
      if (pre) pre.textContent = '预览失败：' + err.message;
    }
  }

  _renderUnsupported(msg) {
    const f = msg.file;
    this.toolbar.innerHTML = this._commonActionBtns(msg);

    const tipsMap = {
      word: 'Word / WPS 文字文档受浏览器限制无法直接渲染，局域网下载后双击即可用 Office / WPS 打开。',
      excel: 'Excel 表格无法直接在浏览器中预览，点击下载后用表格软件秒速打开。',
      ppt: 'PPT 演示文稿请点击下载后用 Office 或 WPS 演示打开。',
      archive: '压缩包需要先下载到设备，再用解压软件解压查看内容。',
      app: '程序或安装包请下载后谨慎安装（请确认来源可信）。',
      pdf: 'OFD 版式文档请下载后使用专用 OFD 阅读器打开。',
    };
    const tip = tipsMap[f.category] || '该文件类型不支持在浏览器中直接预览，您可以快速下载到当前设备查看。';

    this.body.innerHTML = `
      <div class="preview-unsupported">
        ${fileBadgeHtml(f)}
        <h4>${escapeHtml(f.name)}</h4>
        <p>${escapeHtml(f.label)} · ${formatBytes(f.size)}<br/>${escapeHtml(tip)}</p>
        <div class="preview-unsupported-btns">
          <a class="btn btn-primary" href="${f.downloadUrl}" download>${iconSvg('download')} 立即下载（${formatBytes(f.size)}）</a>
        </div>
      </div>
    `;
  }

  openImageLightbox(msg) {
    const list = this.getImageList().filter((m) => m.file && m.file.available);
    const items = list.length ? list : [msg];
    let index = items.findIndex((m) => m.id === msg.id);
    if (index === -1) index = 0;
    Lightbox.open(items, index);
  }
}

/* ---------------- 轻量代码高亮（DOM 构建，无 XSS 风险） ---------------- */
function highlightCodeInto(pre, code) {
  const pattern = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b(true|false|null|undefined|const|let|var|function|return|if|else|for|while|class|import|from|export|def|elif|in|not|and|or|public|private|static|void|int|string|async|await|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE)\b/g;
  let last = 0;
  let m;
  while ((m = pattern.exec(code)) !== null) {
    if (m.index > last) {
      pre.appendChild(document.createTextNode(code.slice(last, m.index)));
    }
    const span = document.createElement('span');
    span.textContent = m[0];
    if (m[1]) span.style.color = '#8a94a6';
    else if (m[2]) span.style.color = '#16a34a';
    else if (m[3]) span.style.color = '#d97706';
    else if (m[4]) span.style.color = '#2563eb';
    pre.appendChild(span);
    last = pattern.lastIndex;
  }
  if (last < code.length) pre.appendChild(document.createTextNode(code.slice(last)));
}

/* ---------------- 轻量安全 Markdown 渲染 ---------------- */
function renderMarkdownSafe(src) {
  const lines = String(src || '').split('\n');
  const html = [];
  let inCode = false;
  let codeBuf = [];
  let inList = false;
  let listType = '';

  const inline = (text) => {
    let s = escapeHtml(text);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return s;
  };

  const closeList = () => {
    if (inList) {
      html.push(listType === 'ul' ? '</ul>' : '</ol>');
      inList = false;
    }
  };

  for (const raw of lines) {
    if (/^```/.test(raw.trim())) {
      if (!inCode) {
        closeList();
        inCode = true;
        codeBuf = [];
      } else {
        html.push('<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>');
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(raw);
      continue;
    }

    const h = raw.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      closeList();
      const level = h[1].length;
      html.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(raw)) {
      if (!inList || listType !== 'ul') {
        closeList();
        html.push('<ul>');
        inList = true;
        listType = 'ul';
      }
      html.push('<li>' + inline(raw.replace(/^\s*[-*]\s+/, '')) + '</li>');
      continue;
    }
    if (/^\s*\d+\.\s+/.test(raw)) {
      if (!inList || listType !== 'ol') {
        closeList();
        html.push('<ol>');
        inList = true;
        listType = 'ol';
      }
      html.push('<li>' + inline(raw.replace(/^\s*\d+\.\s+/, '')) + '</li>');
      continue;
    }
    if (/^\s*>\s?/.test(raw)) {
      closeList();
      html.push('<blockquote>' + inline(raw.replace(/^\s*>\s?/, '')) + '</blockquote>');
      continue;
    }
    if (/^\s*---+\s*$/.test(raw)) {
      closeList();
      html.push('<hr/>');
      continue;
    }
    if (!raw.trim()) {
      closeList();
      continue;
    }
    closeList();
    html.push('<p>' + inline(raw) + '</p>');
  }
  if (inCode) html.push('<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>');
  closeList();
  return html.join('');
}

/* ---------------- 全屏图片灯箱 ---------------- */
const Lightbox = {
  items: [],
  index: 0,
  scale: 1,
  rotate: 0,
  tx: 0,
  ty: 0,
  dragging: false,
  moved: false,
  startX: 0,
  startY: 0,
  baseTx: 0,
  baseTy: 0,
  initialized: false,

  init() {
    if (this.initialized) return;
    this.initialized = true;
    this.root = document.getElementById('lightbox');
    this.stage = document.getElementById('lightboxStage');
    this.img = document.getElementById('lightboxImg');
    this.title = document.getElementById('lightboxTitle');
    this.zoomLabel = document.getElementById('lightboxZoomLabel') || document.getElementById('lbZoomLabel');
    this.counter = document.getElementById('lightboxCounter');
    this.dlLink = document.getElementById('lbDownload');

    document.getElementById('lbClose').addEventListener('click', () => this.close());
    document.getElementById('lbZoomIn').addEventListener('click', () => this.zoomBy(1.25));
    document.getElementById('lbZoomOut').addEventListener('click', () => this.zoomBy(1 / 1.25));
    document.getElementById('lbRotate').addEventListener('click', () => {
      this.rotate = (this.rotate + 90) % 360;
      this.applyTransform();
    });
    document.getElementById('lbFit').addEventListener('click', () => this.resetTransform());
    document.getElementById('lbPrev').addEventListener('click', (e) => {
      e.stopPropagation();
      this.step(-1);
    });
    document.getElementById('lbNext').addEventListener('click', (e) => {
      e.stopPropagation();
      this.step(1);
    });

    // 滚轮缩放
    this.stage.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12);
      },
      { passive: false }
    );

    // 拖拽平移
    this.stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.moved = false;
      this.startX = e.clientX;
      this.startY = e.clientY;
      this.baseTx = this.tx;
      this.baseTy = this.ty;
      try {
        this.stage.setPointerCapture(e.pointerId);
      } catch (_) {}
    });
    this.stage.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.startX;
      const dy = e.clientY - this.startY;
      if (Math.abs(dx) + Math.abs(dy) > 4) this.moved = true;
      if (this.moved) {
        this.tx = this.baseTx + dx;
        this.ty = this.baseTy + dy;
        this.applyTransform();
      }
    });
    const endDrag = () => {
      this.dragging = false;
    };
    this.stage.addEventListener('pointerup', (e) => {
      endDrag();
      // 点击空白处（非图片）且未拖动时关闭灯箱
      if (!this.moved && e.target === this.stage) this.close();
    });
    this.stage.addEventListener('pointercancel', endDrag);

    // 双击切换适应与放大
    this.img.addEventListener('dblclick', () => {
      if (this.scale !== 1) this.resetTransform();
      else {
        this.scale = 2;
        this.applyTransform();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (this.root.hidden) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      } else if (e.key === 'ArrowLeft') this.step(-1);
      else if (e.key === 'ArrowRight') this.step(1);
      else if (e.key === '+' || e.key === '=') this.zoomBy(1.25);
      else if (e.key === '-') this.zoomBy(1 / 1.25);
    });
  },

  open(items, index = 0) {
    this.init();
    this.items = items && items.length ? items : [];
    this.index = Math.max(0, Math.min(this.items.length - 1, index));
    this.root.hidden = false;
    this.resetTransform();
    this.renderCurrent();
  },

  close() {
    this.root.hidden = true;
    this.img.removeAttribute('src');
  },

  isOpen() {
    return this.root && !this.root.hidden;
  },

  step(delta) {
    if (this.items.length <= 1) return;
    this.index = (this.index + delta + this.items.length) % this.items.length;
    this.resetTransform();
    this.renderCurrent();
  },

  zoomBy(factor) {
    this.scale = Math.min(8, Math.max(0.15, this.scale * factor));
    this.applyTransform();
  },

  resetTransform() {
    this.scale = 1;
    this.rotate = 0;
    this.tx = 0;
    this.ty = 0;
    this.applyTransform();
  },

  applyTransform() {
    if (!this.img) return;
    this.img.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale}) rotate(${this.rotate}deg)`;
    if (this.zoomLabel) this.zoomLabel.textContent = Math.round(this.scale * 100) + '%';
  },

  renderCurrent() {
    const item = this.items[this.index];
    if (!item || !item.file) return;
    this.title.textContent = item.file.name;
    this.title.title = item.file.name;
    this.img.src = item.file.url;
    this.dlLink.href = item.file.downloadUrl;
    this.dlLink.setAttribute('download', item.file.name);
    const saveGalleryBtn = document.getElementById('lbSaveGalleryNative');
    const shareNativeBtn = document.getElementById('lbShareNative');
    if (saveGalleryBtn && shareNativeBtn) {
      const showNative = typeof NativeBridge !== 'undefined' && NativeBridge.hasAndroid();
      saveGalleryBtn.hidden = !showNative;
      shareNativeBtn.hidden = !showNative;
      saveGalleryBtn.onclick = () => NativeBridge.saveToGallery(item.file);
      shareNativeBtn.onclick = () => NativeBridge.shareFile(item.file);
      this.dlLink.onclick = showNative
        ? (ev) => {
            ev.preventDefault();
            NativeBridge.saveToGallery(item.file);
          }
        : null;
    }
    this.counter.textContent = this.items.length > 1
      ? `${this.index + 1} / ${this.items.length} · ${formatBytes(item.file.size)} · 滚轮缩放、拖拽平移、←/→ 切换`
      : `${item.file.label} · ${formatBytes(item.file.size)} · 滚轮缩放，Esc 关闭`;
    const showNav = this.items.length > 1;
    document.getElementById('lbPrev').style.display = showNav ? '' : 'none';
    document.getElementById('lbNext').style.display = showNav ? '' : 'none';
  },
};
