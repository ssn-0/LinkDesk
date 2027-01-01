'use strict';

/* 闪传 LinkDesk 前端主应用 */

(function () {
  const $ = (id) => document.getElementById(id);

  /* ---------------- 本地标识与偏好 ---------------- */
  function ensureLocalId(key) {
    try {
      let v = localStorage.getItem(key);
      if (!v) {
        v = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
        localStorage.setItem(key, v);
      }
      return v;
    } catch (_) {
      return String(Date.now()) + Math.random().toString(16).slice(2);
    }
  }

  const state = {
    senderId: ensureLocalId('ld_sender_id'),
    clientId: null,
    deviceType: guessDeviceTypeLocal(),
    deviceName: defaultDeviceNameLocal(),
    messages: new Map(), // id -> msg
    sortedIds: [], // 按时间升序的 id
    hasMore: false,
    total: 0,
    filter: 'all',
    search: '',
    batchMode: false,
    selectedIds: new Set(),
    devices: [],
    knownDeviceIds: new Set(),
    hasReceivedDevices: false,
    info: null,
    qrCache: new Map(),
    selectedConnUrl: '',
    connState: 'connecting',
    ws: null,
    wsRetry: 0,
    wsReconnectTimer: null,
    lastWsMsgAt: 0,
    unreadNewCount: 0,
    titleFlashTimer: null,
    originalTitle: document.title,
    sendingText: false,
  };

  try {
    const savedName = localStorage.getItem('ld_device_name');
    if (savedName && savedName.trim()) state.deviceName = savedName.trim().slice(0, 40);
  } catch (_) {}

  const FILTER_TITLES = {
    all: '全部消息',
    text: '简短消息',
    image: '图片',
    doc: '办公文档',
    media: '音视频',
    archive: '压缩包',
  };

  /* ---------------- 初始化静态图标 ---------------- */
  document.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = iconSvg(el.dataset.icon);
  });

  /* ---------------- Toast 通知 ---------------- */
  function showToast(message, type = 'info', duration = null) {
    const container = $('toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : type === 'warning' ? 'alert' : 'info';

    const iconWrap = document.createElement('span');
    iconWrap.className = 'toast-icon';
    iconWrap.innerHTML = iconSvg(iconName);
    const body = document.createElement('div');
    body.className = 'toast-body';
    body.textContent = message;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', '关闭提示');
    closeBtn.textContent = '×';

    el.append(iconWrap, body, closeBtn);
    container.appendChild(el);

    const maxToasts = 4;
    while (container.children.length > maxToasts) {
      container.firstChild.remove();
    }

    let timer = null;
    const ttl = duration || (type === 'error' ? 5200 : type === 'warning' ? 4200 : 2800);
    const dismiss = () => {
      clearTimeout(timer);
      if (!el.isConnected) return;
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 200);
    };
    closeBtn.addEventListener('click', dismiss);
    el.addEventListener('mouseenter', () => clearTimeout(timer));
    el.addEventListener('mouseleave', () => {
      timer = setTimeout(dismiss, 1800);
    });
    timer = setTimeout(dismiss, ttl);
    return dismiss;
  }

  /* ---------------- 主题 ---------------- */
  function applyTheme(theme) {
    const t = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
    $('themeIcon').innerHTML =
      t === 'dark'
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
    try {
      localStorage.setItem('ld_theme', t);
    } catch (_) {}
  }
  (function initTheme() {
    let t = 'light';
    try {
      t = localStorage.getItem('ld_theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    } catch (_) {}
    applyTheme(t);
  })();

  /* ---------------- 预览面板实例 ---------------- */
  const Preview = new PreviewPanelManager({
    onCloseOverlay: () => updateScrim(),
    getImageList: () => getFilteredMessages().filter((m) => m.kind === 'file' && m.file.category === 'image'),
  });
  Preview.onToast = showToast;

  function updateScrim() {
    const sidebarOpen = $('sidebar').classList.contains('open');
    const previewOverlayOpen =
      Preview.isNarrowOverlay() && Preview.isOpenVisible() && window.innerWidth >= 768;
    $('globalScrim').hidden = !(sidebarOpen || previewOverlayOpen);
  }

  function closeDrawers() {
    $('sidebar').classList.remove('open');
    if (Preview.isNarrowOverlay()) Preview.panel.classList.remove('open');
    updateScrim();
  }

  /* ---------------- 消息排序与过滤 ---------------- */
  function compareMessages(a, b) {
    // 同一批次上传的文件严格按用户选择顺序排列（避免并发上传小文件插队）
    if (a.batchId && a.batchId === b.batchId) {
      return (a.batchIndex || 0) - (b.batchIndex || 0);
    }
    return a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id));
  }

  function sortMessageMap() {
    state.sortedIds = Array.from(state.messages.values())
      .sort(compareMessages)
      .map((m) => m.id);
    state.total = state.messages.size;
  }

  function mergeMessages(list) {
    if (!Array.isArray(list) || !list.length) return { added: 0, firstNewMsg: null };
    let added = 0;
    let firstNewMsg = null;
    for (const m of list) {
      if (!m || !m.id) continue;
      if (!state.messages.has(m.id)) {
        added++;
        if (!firstNewMsg) firstNewMsg = m;
      }
      state.messages.set(m.id, m);
    }
    sortMessageMap();
    return { added, firstNewMsg };
  }

  window.__linkdeskFindFile = function (id) {
    const m = state.messages.get(id);
    return m && m.file ? m.file : null;
  };

  // 原生桥事件统一接收（APK / 桌面外壳）
  window.addEventListener('linkdesk-native-event', (e) => {
    const { eventType, data: rawData } = e.detail || {};
    let data = rawData;
    if (typeof rawData === 'string') {
      try { data = JSON.parse(rawData); } catch (_) { data = { message: rawData }; }
    }
    data = data || {};
    if (eventType === 'transferResult' || eventType === 'desktop') {
      if (data.message) showToast(data.message, data.ok ? 'success' : 'error', data.ok ? 3800 : 5600);
    } else if (eventType === 'shareUploadStatus') {
      showToast(data.text || data.message || '', data.level || 'info', 4500);
    }
  });
  window.addEventListener('linkdesk-toast', (e) => {
    const d = e.detail || {};
    if (d.text) showToast(d.text, d.type || 'info');
  });

  // 捕获全局 <a download> 点击（APK 内走原生相册/下载目录保存）
  document.addEventListener('click', (e) => {
    if (NativeBridge.hasAndroid() && NativeBridge.handleAnchorDownload(e)) return;
  }, true);

  function removeMessagesByIds(ids) {
    let changed = false;
    for (const id of ids) {
      if (state.messages.delete(id)) {
        state.selectedIds.delete(id);
        changed = true;
      }
    }
    if (changed) {
      sortMessageMap();
      Preview.handleDeleted(ids);
    }
    return changed;
  }

  function matchesFilter(msg) {
    if (state.filter === 'text' && msg.kind !== 'text') return false;
    if (state.filter === 'image' && !(msg.kind === 'file' && msg.file.group === 'image')) return false;
    if (state.filter === 'doc' && !(msg.kind === 'file' && msg.file.group === 'doc')) return false;
    if (state.filter === 'media' && !(msg.kind === 'file' && msg.file.group === 'media')) return false;
    if (state.filter === 'archive' && !(msg.kind === 'file' && msg.file.group === 'archive')) return false;

    if (state.search) {
      const q = state.search.toLowerCase();
      const hay = msg.kind === 'text'
        ? msg.text + ' ' + (msg.deviceName || '')
        : msg.file.name + ' ' + msg.file.label + ' ' + (msg.deviceName || '');
      if (!hay.toLowerCase().includes(q)) return false;
    }
    return true;
  }

  function getFilteredMessages() {
    const result = [];
    for (const id of state.sortedIds) {
      const m = state.messages.get(id);
      if (m && matchesFilter(m)) result.push(m);
    }
    return result;
  }

  /* ---------------- 消息节点构建 ---------------- */
  function buildMessageNode(msg) {
    const item = document.createElement('div');
    item.className = 'msg-item';
    item.dataset.id = msg.id;
    item._msgRef = msg;

    // 批量勾选框
    const checkLabel = document.createElement('label');
    checkLabel.className = 'msg-checkbox';
    checkLabel.addEventListener('click', (e) => e.stopPropagation());
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'msg-check-input';
    cb.checked = state.selectedIds.has(msg.id);
    cb.addEventListener('change', () => toggleSelectId(msg.id, cb.checked));
    checkLabel.appendChild(cb);
    item.appendChild(checkLabel);

    // 头像
    const avatar = document.createElement('div');
    avatar.className = `msg-avatar dev-${msg.deviceType || 'desktop'}`;
    avatar.title = `${deviceTypeLabel(msg.deviceType)} · ${msg.deviceName}`;
    avatar.innerHTML = iconSvg(deviceIconName(msg.deviceType));
    item.appendChild(avatar);

    const body = document.createElement('div');
    body.className = 'msg-body';

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const senderSpan = document.createElement('span');
    senderSpan.className = 'msg-sender';
    senderSpan.textContent = msg.deviceName || '未知设备';
    meta.appendChild(senderSpan);
    if (msg.senderId && msg.senderId === state.senderId) {
      const selfBadge = document.createElement('span');
      selfBadge.className = 'msg-self-badge';
      selfBadge.textContent = '本机';
      meta.appendChild(selfBadge);
    }
    const timeSpan = document.createElement('span');
    timeSpan.className = 'msg-time';
    timeSpan.textContent = formatTime(msg.createdAt);
    meta.appendChild(timeSpan);
    body.appendChild(meta);

    if (msg.kind === 'text') {
      body.appendChild(buildTextCard(msg));
    } else if (msg.file.category === 'image' && msg.file.previewType === 'image' && msg.file.available) {
      body.appendChild(buildImageCard(msg));
    } else {
      body.appendChild(buildFileCard(msg));
    }

    item.appendChild(body);
    return item;
  }

  function deviceTypeLabel(t) {
    return t === 'mobile' ? '手机' : t === 'tablet' ? '平板' : '电脑';
  }

  function buildActionBtn(act, iconName, label, danger = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'action-mini-btn' + (danger ? ' danger' : '');
    btn.dataset.act = act;
    btn.innerHTML = iconSvg(iconName);
    const span = document.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
    return btn;
  }

  function buildTextCard(msg) {
    const card = document.createElement('div');
    card.className = 'msg-card text-card';
    const content = document.createElement('div');
    content.className = 'text-content';
    content.appendChild(textToFragmentWithLinks(msg.text));
    card.appendChild(content);

    const actions = document.createElement('div');
    actions.className = 'msg-card-actions';
    actions.appendChild(buildActionBtn('copy-text', 'copy', '复制'));

    // 存为 txt 文件
    const saveBtn = buildActionBtn('save-as-txt', 'file-text', '存为 .txt');
    saveBtn.title = '将这段文字保存为 txt 文件发送，方便归档或转发';
    actions.appendChild(saveBtn);
    actions.appendChild(buildActionBtn('delete', 'trash', '删除', true));
    card.appendChild(actions);
    return card;
  }

  function buildFileCard(msg) {
    const f = msg.file;
    const card = document.createElement('div');
    card.className = 'msg-card file-card';

    const badgeHolder = document.createElement('div');
    badgeHolder.innerHTML = fileBadgeHtml(f);
    card.appendChild(badgeHolder.firstChild);

    const fbody = document.createElement('div');
    fbody.className = 'file-card-body';
    const name = document.createElement('div');
    name.className = 'file-card-name';
    name.textContent = f.name;
    name.title = f.name;
    fbody.appendChild(name);

    const sub = document.createElement('div');
    sub.className = 'file-card-sub';
    sub.innerHTML = `<span>${escapeHtml(f.label)}</span><span class="file-sub-dot">${formatBytes(f.size)}</span><span class="file-sub-dot">${deviceTypeLabel(msg.deviceType)}端发来</span>`;
    if (!f.available) {
      sub.insertAdjacentHTML('beforeend', '<span class="missing-badge">源文件已移出</span>');
    }
    fbody.appendChild(sub);
    card.appendChild(fbody);

    const actions = document.createElement('div');
    actions.className = 'file-actions';
    if (f.available && f.previewType !== 'none') {
      const pvBtn = document.createElement('button');
      pvBtn.type = 'button';
      pvBtn.className = 'btn btn-sm btn-ghost';
      pvBtn.dataset.act = 'preview';
      pvBtn.innerHTML = iconSvg('eye') + '<span>预览</span>';
      actions.appendChild(pvBtn);
    }
    if (f.available && NativeBridge.hasDesktop()) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-sm btn-ghost';
      copyBtn.title = '复制文件本体到剪贴板，可在微信/QQ或桌面按 Ctrl+V 粘贴';
      copyBtn.dataset.act = 'copy-desktop-file';
      copyBtn.innerHTML = iconSvg('copy') + '<span>复制</span>';
      actions.appendChild(copyBtn);
    }
    if (f.available) {
      const dl = document.createElement('a');
      dl.className = 'btn btn-sm btn-soft';
      dl.href = f.downloadUrl;
      dl.setAttribute('download', f.name);
      dl.dataset.act = 'stop-prop';
      dl.innerHTML = iconSvg('download') + '<span>下载</span>';
      actions.appendChild(dl);
    }
    const delBtn = buildActionBtn('delete', 'trash', '删除', true);
    actions.appendChild(delBtn);
    card.appendChild(actions);
    return card;
  }

  function buildImageCard(msg) {
    const f = msg.file;
    const card = document.createElement('div');
    card.className = 'msg-card image-msg-card';

    const thumb = document.createElement('div');
    thumb.className = 'image-thumb-box';
    thumb.dataset.act = 'open-lightbox';
    thumb.title = '点击查看大图';

    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = f.url;
    img.alt = f.name;
    img.addEventListener('error', () => {
      thumb.innerHTML = `
        <div class="image-fallback">
          ${iconSvg('image')}
          <span>此图片格式暂不支持直接渲染</span>
          <a class="btn btn-sm btn-soft" href="${f.downloadUrl}" download data-act="stop-prop">下载查看</a>
        </div>`;
    });
    thumb.appendChild(img);

    const overlay = document.createElement('div');
    overlay.className = 'image-overlay-bar';
    overlay.innerHTML = `<span class="image-overlay-name">${escapeHtml(f.name)}</span>
      <span class="image-overlay-actions">
        <span class="image-overlay-btn">${iconSvg('zoom')} 放大查看</span>
      </span>`;
    thumb.appendChild(overlay);
    card.appendChild(thumb);

    const footer = document.createElement('div');
    footer.className = 'image-msg-footer';
    footer.innerHTML = `<span>${escapeHtml(f.label)} · ${formatBytes(f.size)}</span>`;
    const actions = document.createElement('div');
    actions.className = 'file-actions';
    const dl = document.createElement('a');
    dl.className = 'action-mini-btn';
    dl.href = f.downloadUrl;
    dl.setAttribute('download', f.name);
    dl.dataset.act = 'stop-prop';
    dl.innerHTML = iconSvg('download') + '<span>下载</span>';
    actions.appendChild(dl);
    actions.appendChild(buildActionBtn('delete', 'trash', '删除', true));
    footer.appendChild(actions);
    card.appendChild(footer);

    return card;
  }

  /* ---------------- 时间线增量渲染（Key-based Reconciliation） ---------------- */
  function renderTimeline({ scrollBehavior = 'auto' } = {}) {
    const listEl = $('messageList');
    const scroller = $('timelineScroll');
    const oldScrollHeight = scroller.scrollHeight;
    const oldScrollTop = scroller.scrollTop;
    const wasNearBottom = oldScrollHeight - oldScrollTop - scroller.clientHeight < 140;

    const filtered = getFilteredMessages();

    // 更新标题与计数
    updateCounts(filtered.length);
    updateEmptyState(filtered.length);
    $('loadMoreWrap').hidden = !(state.hasMore && !state.search && state.filter === 'all');

    // 构造目标 display 列表（含日期分组节点）
    const display = [];
    let lastDayKey = '';
    for (const m of filtered) {
      const dayKey = dateKeyOf(m.createdAt);
      if (dayKey !== lastDayKey) {
        display.push({ key: 'date-' + dayKey, isDate: true, ts: m.createdAt });
        lastDayKey = dayKey;
      }
      display.push({ key: m.id, isDate: false, msg: m });
    }

    // 现有节点映射
    const existing = new Map();
    for (const node of Array.from(listEl.children)) {
      if (node.dataset.dkey) existing.set(node.dataset.dkey, node);
    }

    const usedKeys = new Set();
    let prevNode = null;

    for (const item of display) {
      usedKeys.add(item.key);
      let node = existing.get(item.key);
      if (item.isDate) {
        if (!node) {
          node = document.createElement('div');
          node.className = 'date-divider';
          node.dataset.dkey = item.key;
          node.textContent = formatDateLabel(item.ts);
        }
      } else {
        const msg = item.msg;
        if (!node || node._msgRef !== msg) {
          const newNode = buildMessageNode(msg);
          newNode.dataset.dkey = item.key;
          newNode.classList.toggle('selected', Preview.current && Preview.current.id === msg.id);
          if (node) node.replaceWith(newNode);
          node = newNode;
        }
      }

      const expectedPos = prevNode ? prevNode.nextSibling : listEl.firstChild;
      if (node !== expectedPos) {
        listEl.insertBefore(node, expectedPos);
      }
      prevNode = node;
    }

    // 移除不再显示的节点
    for (const [key, node] of existing) {
      if (!usedKeys.has(key)) node.remove();
    }

    // 更新选中态、勾选态与连续消息紧凑样式
    let prevMsg = null;
    for (const item of display) {
      if (item.isDate) {
        prevMsg = null;
        continue;
      }
      const node = existing.get(item.key) && existing.get(item.key).isConnected
        ? existing.get(item.key)
        : listEl.querySelector(`.msg-item[data-dkey="${CSS.escape(item.key)}"]`);
      const el = listEl.querySelector(`[data-dkey="${CSS.escape(item.key)}"]`);
      if (!el) continue;
      const msg = item.msg;
      const compact =
        prevMsg &&
        prevMsg.deviceName === msg.deviceName &&
        prevMsg.deviceType === msg.deviceType &&
        msg.createdAt - prevMsg.createdAt < 3 * 60 * 1000;
      el.classList.toggle('compact', Boolean(compact));
      el.classList.toggle('checked', state.selectedIds.has(msg.id));
      el.classList.toggle('selected', !state.batchMode && Preview.current && Preview.current.id === msg.id);
      const cb = el.querySelector('.msg-check-input');
      if (cb) cb.checked = state.selectedIds.has(msg.id);
      prevMsg = msg;
    }

    updateBatchBar();

    // 滚动策略
    if (scrollBehavior === 'bottom' || (wasNearBottom && scrollBehavior !== 'keep')) {
      scrollToBottom(false);
    } else if (scrollBehavior === 'keep' || oldScrollHeight !== 0) {
      // 当上方新增内容导致高度变化时保持视口位置
      const delta = scroller.scrollHeight - oldScrollHeight;
      if (delta !== 0 && !wasNearBottom) {
        scroller.scrollTop = oldScrollTop + delta;
      }
    }
  }

  function dateKeyOf(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function scrollToBottom(smooth = true) {
    const scroller = $('timelineScroll');
    scroller.scrollTo({
      top: scroller.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    hideNewMsgPill();
  }

  function updateCounts(shownCount) {
    const counts = { all: 0, text: 0, image: 0, doc: 0, media: 0, archive: 0 };
    for (const m of state.messages.values()) {
      counts.all++;
      if (m.kind === 'text') counts.text++;
      else {
        const g = m.file.group;
        if (counts[g] !== undefined) counts[g]++;
      }
    }
    document.querySelectorAll('.nav-count').forEach((el) => {
      const k = el.dataset.count;
      el.textContent = counts[k] !== undefined ? String(counts[k]) : '0';
    });

    $('pageTitle').textContent = state.search ? `搜索：“${state.search}”` : FILTER_TITLES[state.filter] || '全部消息';
    $('pageSubtitle').textContent = state.search || state.filter !== 'all'
      ? `找到 ${shownCount} 条匹配记录`
      : `共 ${state.total} 条记录 · 同一网络，即传即达`;

    document.querySelectorAll('.nav-item').forEach((btn) => {
      const key = btn.dataset.filter || 'all';
      btn.classList.toggle('active', key === state.filter);
      // 同步折叠态悬停气泡文本（带实时数量）
      btn.dataset.tip = `${FILTER_TITLES[key] || '全部消息'}（${counts[key] ?? 0}）`;
    });
  }

  function updateEmptyState(shownCount) {
    const empty = $('emptyState');
    const uploadingVisible = $('uploadingList').children.length > 0;
    empty.hidden = shownCount > 0 || uploadingVisible;
    if (!empty.hidden) {
      if (state.search || state.filter !== 'all') {
        $('emptyTitle').textContent = '没有找到匹配的内容';
        $('emptyDesc').textContent = '试试更换搜索关键词，或切换到「全部消息」查看';
      } else {
        $('emptyTitle').textContent = '开始高效互传';
        $('emptyDesc').innerHTML = '将文件拖入页面任意位置，或直接 <kbd>Ctrl</kbd> + <kbd>V</kbd> 粘贴截图';
      }
    }
  }

  function handleIncomingNewMessages(messages) {
    const { added } = mergeMessages(messages);
    if (!added) return;
    renderTimeline({ scrollBehavior: 'auto' });
    checkNewMsgVisibility(messages);
  }

  function checkNewMsgVisibility(msgs) {
    const scroller = $('timelineScroll');
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160;
    const hasVisible = msgs.some((m) => matchesFilter(m));

    if (hasVisible && !nearBottom) {
      state.unreadNewCount += msgs.filter((m) => matchesFilter(m)).length;
      $('newMsgPillText').textContent = `${state.unreadNewCount} 条新消息，点击查看`;
      $('newMsgPill').hidden = false;
    }

    // 页面不可见时闪烁标题提醒，并在桌面托盘模式下弹原生气泡
    if (document.hidden) {
      startTitleFlash();
      if (NativeBridge.hasDesktop()) {
        const first = msgs[0];
        const body = first
          ? first.kind === 'text'
            ? first.text.slice(0, 60)
            : `${first.deviceName} 发来文件：${first.file.name}`
          : '收到新的互传消息';
        NativeBridge.notifyTray('闪传 · 收到新内容', body);
      }
    }
  }

  function startTitleFlash() {
    if (state.titleFlashTimer) return;
    let toggle = false;
    state.titleFlashTimer = setInterval(() => {
      if (!document.hidden) {
        clearInterval(state.titleFlashTimer);
        state.titleFlashTimer = null;
        document.title = state.originalTitle;
        return;
      }
      toggle = !toggle;
      document.title = toggle ? '【新消息】闪传 LinkDesk' : state.originalTitle;
    }, 1200);
  }

  function hideNewMsgPill() {
    state.unreadNewCount = 0;
    $('newMsgPill').hidden = true;
  }

  $('timelineScroll').addEventListener('scroll', () => {
    const scroller = $('timelineScroll');
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80) {
      hideNewMsgPill();
    }
  });

  $('newMsgPill').addEventListener('click', () => scrollToBottom(true));

  /* ---------------- 时间线点击事件委托 ---------------- */
  $('messageList').addEventListener('click', (e) => {
    const item = e.target.closest('.msg-item');
    if (!item) return;
    const msg = state.messages.get(item.dataset.id);
    if (!msg) return;

    if (state.batchMode) {
      toggleSelectId(msg.id, !state.selectedIds.has(msg.id));
      return;
    }

    // 链接点击与下载按钮不拦截
    if (e.target.closest('a') && !e.target.closest('[data-act]')) return;

    const actEl = e.target.closest('[data-act]');
    const act = actEl ? actEl.dataset.act : null;

    if (act === 'stop-prop') return;
    if (act === 'copy-text' && msg.kind === 'text') {
      e.stopPropagation();
      handleCopyText(msg.text, actEl);
      return;
    }
    if (act === 'save-as-txt' && msg.kind === 'text') {
      e.stopPropagation();
      saveTextAsFileMessage(msg);
      return;
    }
    if (act === 'delete') {
      e.stopPropagation();
      handleDeleteSingle(msg);
      return;
    }
    if (act === 'copy-desktop-file') {
      e.stopPropagation();
      showToast('正在复制文件到剪贴板…', 'info');
      NativeBridge.copyFileToClipboard({ ...msg.file, id: msg.id });
      return;
    }
    if (act === 'preview') {
      e.stopPropagation();
      selectAndPreview(msg, true);
      return;
    }
    if (act === 'open-lightbox') {
      e.stopPropagation();
      selectAndPreview(msg, false); // 右侧预览同步更新，但不弹出窄屏抽屉
      Preview.openImageLightbox(msg);
      return;
    }

    // 默认：文件卡片点击预览；文本卡片点击无特殊行为
    if (msg.kind === 'file') {
      selectAndPreview(msg, true);
    }
  });

  function selectAndPreview(msg, openDrawer) {
    Preview.show(msg, { openDrawer });
    updateScrim();
    // 更新列表选中样式
    document.querySelectorAll('.msg-item.selected').forEach((el) => el.classList.remove('selected'));
    const cur = $('messageList').querySelector(`.msg-item[data-id="${CSS.escape(msg.id)}"]`);
    if (cur) cur.classList.add('selected');
  }

  async function handleCopyText(text, btn) {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      if (btn) {
        const span = btn.querySelector('span');
        const old = span ? span.textContent : '';
        if (span) span.textContent = '已复制';
        btn.style.color = 'var(--success)';
        setTimeout(() => {
          if (span) span.textContent = old;
          btn.style.color = '';
        }, 1500);
      } else {
        showToast('已复制到剪贴板', 'success');
      }
    } else {
      showToast('复制失败，请长按或手动选中文字复制', 'warning');
    }
  }

  async function saveTextAsFileMessage(msg) {
    const pad = (n) => String(n).padStart(2, '0');
    const d = new Date(msg.createdAt);
    const fname = `消息记录-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.txt`;
    try {
      // 带 UTF-8 BOM 让 Windows 记事本双击直接识别中文不乱码
      const blob = new Blob(['\uFEFF' + msg.text], { type: 'text/plain;charset=utf-8' });
      const file = new File([blob], fname, { type: 'text/plain' });
      UploadQueue.enqueue([file]);
      showToast('正在将消息保存为 .txt 文件发送…', 'info');
    } catch (err) {
      showToast('生成文件失败：' + err.message, 'error');
    }
  }

  /* ---------------- 删除操作 ---------------- */
  async function handleDeleteSingle(msg) {
    // 乐观从界面移除
    const removedOk = removeMessagesByIds([msg.id]);
    const allowRemoveDisk = NativeBridge.isLocalClient();
    try {
      const res = await Api.deleteMessage(msg.id, allowRemoveDisk);
      renderTimeline({ scrollBehavior: 'keep' });
      showToast(res.keptOnDisk ? '已移出列表（电脑上的原文件已保留）' : '已删除该条记录及对应文件', 'info', 2600);
      refreshStatsOnly();
    } catch (err) {
      if (removedOk) mergeMessages([msg]);
      renderTimeline({ scrollBehavior: 'keep' });
      showToast('删除失败：' + err.message, 'error');
    }
  }

  /* ---------------- 文本输入与发送 ---------------- */
  const composerInput = $('composerInput');
  const sendTextBtn = $('sendTextBtn');

  function autoGrowTextarea() {
    composerInput.style.height = 'auto';
    composerInput.style.height = Math.min(composerInput.scrollHeight, 132) + 'px';
    const len = composerInput.value.length;
    sendTextBtn.disabled = !composerInput.value.trim() || state.sendingText;
    const cc = $('charCount');
    cc.hidden = len < 800;
    cc.textContent = `${len}/10000`;
  }

  composerInput.addEventListener('input', autoGrowTextarea);

  composerInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const isCoarseMobile = window.matchMedia('(pointer: coarse)').matches && window.innerWidth < 1024;
    if (e.shiftKey) return; // Shift+Enter 换行
    if (isCoarseMobile && !e.ctrlKey && !e.metaKey) return; // 手机软键盘 Enter 保留换行
    if (e.isComposing || e.keyCode === 229) return; // 中文输入法组词期间不发送
    e.preventDefault();
    sendCurrentText();
  });

  $('composerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    sendCurrentText();
  });

  async function sendCurrentText() {
    const text = composerInput.value.trim();
    if (!text || state.sendingText) return;
    state.sendingText = true;
    autoGrowTextarea();
    try {
      const res = await Api.sendText(text, {
        deviceName: state.deviceName,
        deviceType: state.deviceType,
        senderId: state.senderId,
      });
      mergeMessages([res.message]);
      composerInput.value = '';
      autoGrowTextarea();
      renderTimeline({ scrollBehavior: 'bottom' });
      scrollToBottom(true);
    } catch (err) {
      showToast('消息发送失败：' + err.message, 'error');
    } finally {
      state.sendingText = false;
      autoGrowTextarea();
    }
  }

  /* ---------------- 上传队列（并发 3、进度、取消、重试） ---------------- */
  const UploadQueue = {
    tasks: [],
    activeCount: 0,
    MAX_CONCURRENT: 3,
    lastErrorToastAt: 0,

    enqueue(files) {
      const arr = Array.from(files || []);
      if (!arr.length) return;

      // 过滤空文件或过大文件的友好提示（服务端仍做强校验）
      const valid = [];
      for (const f of arr) {
        if (f.size > 4 * 1024 * 1024 * 1024) {
          showToast(`「${f.name}」超过单文件 4GB 上限，已跳过`, 'error');
        } else {
          valid.push(f);
        }
      }
      if (!valid.length) return;
      if (valid.length > 100) {
        showToast('单次最多处理 100 个文件，其余请分批上传', 'warning');
      }

      const batchId = crypto.randomUUID ? crypto.randomUUID() : ensureLocalId('b_' + Date.now());
      valid.slice(0, 100).forEach((file, index) => {
        const task = {
          localId: ensureLocalId('tmp_' + Math.random()),
          batchId,
          batchIndex: index,
          file,
          name: file.name || '未命名文件',
          size: file.size,
          status: 'queued',
          percent: 0,
          speed: 0,
          eta: 0,
          loaded: 0,
          errorMsg: '',
          handle: null,
          el: null,
        };
        this.tasks.push(task);
        this.renderTaskCard(task);
      });
      updateEmptyState(getFilteredMessages().length);
      this.pump();
    },

    pump() {
      while (this.activeCount < this.MAX_CONCURRENT) {
        const next = this.tasks.find((t) => t.status === 'queued');
        if (!next) break;
        this.startTask(next);
      }
    },

    startTask(task) {
      task.status = 'uploading';
      task.errorMsg = '';
      task.percent = 0;
      task.speed = 0;
      this.activeCount++;
      this.renderTaskCard(task);

      const handle = uploadSingleFile(
        task.file,
        { deviceName: state.deviceName, deviceType: state.deviceType, senderId: state.senderId, batchId: task.batchId, batchIndex: task.batchIndex },
        {
          onProgress: (p) => {
            task.percent = p.percent;
            task.speed = p.speed;
            task.eta = p.eta;
            task.loaded = p.loaded;
            this.updateTaskCardProgress(task);
          },
        }
      );
      task.handle = handle;

      handle.promise
        .then((msgs) => {
          task.status = 'done';
          this.removeTaskLater(task, 0);
          handleIncomingNewMessages(msgs);
          refreshStatsOnly();

          // 若当前筛选/搜索导致刚传的文件不可见，给用户明确反馈
          if (msgs.some((m) => !matchesFilter(m))) {
            showToast(`「${task.name}」已上传完成，切换至「全部消息」或清空搜索即可查看`, 'info');
          }
        })
        .catch((err) => {
          if (err.code === 'CANCELLED') {
            task.status = 'cancelled';
            this.removeTaskLater(task, 0);
            return;
          }
          task.status = 'error';
          task.errorMsg = err.message || '上传失败';
          this.renderTaskCard(task);
          const now = Date.now();
          if (now - this.lastErrorToastAt > 4000) {
            this.lastErrorToastAt = now;
            showToast(`「${task.name}」上传失败：${task.errorMsg}`, 'error');
          }
        })
        .finally(() => {
          this.activeCount = Math.max(0, this.activeCount - 1);
          task.handle = null;
          this.pump();
        });
    },

    removeTaskLater(task, delay = 250) {
      setTimeout(() => {
        const idx = this.tasks.indexOf(task);
        if (idx !== -1) this.tasks.splice(idx, 1);
        if (task.el) {
          task.el.remove();
          task.el = null;
        }
        updateEmptyState(getFilteredMessages().length);
      }, delay);
    },

    renderTaskCard(task) {
      let card = task.el;
      if (!card) {
        card = document.createElement('div');
        card.className = 'upload-card';
        task.el = card;
        $('uploadingList').appendChild(card);
      }
      card.classList.toggle('is-error', task.status === 'error');

      const metaBadge = classifyLocalFile(task.name);
      card.innerHTML = `
        <div class="upload-card-top">
          ${metaBadge}
          <div class="upload-card-info">
            <div class="upload-card-name" title="${escapeHtml(task.name)}">${escapeHtml(task.name)}</div>
            <div class="upload-card-status" data-role="status"></div>
          </div>
          <div class="file-actions" data-role="btns"></div>
        </div>
        <div class="progress-track"><div class="progress-fill" data-role="bar" style="width:${task.percent}%"></div></div>
      `;

      const statusEl = card.querySelector('[data-role="status"]');
      const btnsEl = card.querySelector('[data-role="btns"]');

      if (task.status === 'error') {
        statusEl.textContent = '上传失败：' + task.errorMsg;
        const retryBtn = document.createElement('button');
        retryBtn.className = 'btn btn-sm btn-danger-soft';
        retryBtn.textContent = '重试';
        retryBtn.addEventListener('click', () => {
          task.status = 'queued';
          this.renderTaskCard(task);
          this.pump();
        });
        const removeBtn = document.createElement('button');
        removeBtn.className = 'btn btn-sm btn-ghost';
        removeBtn.textContent = '移除';
        removeBtn.addEventListener('click', () => this.removeTaskLater(task, 0));
        btnsEl.append(retryBtn, removeBtn);
      } else if (task.status === 'queued') {
        statusEl.textContent = `排队等待上传 · ${formatBytes(task.size)}`;
        this.appendCancelBtn(btnsEl, task);
      } else {
        this.updateTaskCardProgress(task);
        this.appendCancelBtn(btnsEl, task);
      }
      updateEmptyState(getFilteredMessages().length);
    },

    appendCancelBtn(container, task) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-sm btn-ghost';
      btn.textContent = '取消';
      btn.addEventListener('click', () => {
        if (task.handle) task.handle.cancel();
        else {
          task.status = 'cancelled';
          this.removeTaskLater(task, 0);
        }
      });
      container.appendChild(btn);
    },

    updateTaskCardProgress(task) {
      if (!task.el) return;
      const bar = task.el.querySelector('[data-role="bar"]');
      const status = task.el.querySelector('[data-role="status"]');
      if (bar) bar.style.width = `${Math.min(100, task.percent)}%`;
      if (status) {
        if (task.percent >= 100) {
          status.textContent = '服务器正在保存文件…';
        } else {
          status.textContent = `${task.percent}% · ${formatBytes(task.loaded)}/${formatBytes(task.size)} · ${formatSpeed(task.speed)}${task.eta ? ' · ' + formatEta(task.eta) : ''}`;
        }
      }
    },
  };

  function classifyLocalFile(name) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    const map = {
      doc: 'word', docx: 'word', wps: 'word', rtf: 'word',
      xls: 'excel', xlsx: 'excel', et: 'excel',
      ppt: 'ppt', pptx: 'ppt', dps: 'ppt',
      pdf: 'pdf',
      zip: 'archive', rar: 'archive', '7z': 'archive', gz: 'archive',
      mp4: 'video', mov: 'video', mkv: 'video', avi: 'video',
      mp3: 'audio', wav: 'audio', m4a: 'audio', flac: 'audio',
      txt: 'text', md: 'code', json: 'code', csv: 'excel',
    };
    let cat = map[ext] || 'other';
    if (/\.(jpe?g|png|gif|webp|bmp|heic|tiff?)$/i.test('.' + ext)) cat = 'image';
    const labelMap = { word: 'W', excel: 'X', ppt: 'P', pdf: 'PDF', archive: 'ZIP', video: '视频', audio: '音频', text: 'TXT', code: '</>', image: '图', other: (ext || 'FILE').slice(0, 4).toUpperCase() };
    return `<div class="file-badge cat-${cat}"><span style="font-weight:700;font-size:16px;">${escapeHtml(labelMap[cat] || 'F')}</span><span class="file-badge-ext">${escapeHtml(ext.slice(0, 4).toUpperCase() || 'FILE')}</span></div>`;
  }

  /* ---------------- 文件选择与粘贴上传 ---------------- */
  $('pickFilesBtn').addEventListener('click', () => $('fileInput').click());
  $('pickImagesBtn').addEventListener('click', () => $('imageInput').click());

  $('fileInput').addEventListener('change', (e) => {
    UploadQueue.enqueue(e.target.files);
    e.target.value = '';
  });
  $('imageInput').addEventListener('change', (e) => {
    UploadQueue.enqueue(e.target.files);
    e.target.value = '';
  });

  // Ctrl+V 粘贴截图/文件
  document.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd || !cd.items) return;
    const files = [];
    for (const item of Array.from(cd.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (!f) continue;
        if (f.type && f.type.startsWith('image/') && /^(image\.png|blob)$/i.test(f.name)) {
          const pad = (n) => String(n).padStart(2, '0');
          const d = new Date();
          const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
          const niceName = `截图-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${ext}`;
          files.push(new File([f], niceName, { type: f.type }));
        } else {
          files.push(f);
        }
      }
    }
    if (files.length) {
      e.preventDefault();
      UploadQueue.enqueue(files);
      showToast(`已读取 ${files.length} 个剪贴板文件/截图，开始上传`, 'info', 2000);
    }
  });

  /* ---------------- 全屏拖拽上传（支持文件夹递归） ---------------- */
  let dragDepth = 0;

  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    $('dropOverlay').hidden = false;
  });

  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('dropOverlay').hidden = true;
  });

  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('dropOverlay').hidden = true;

    const dt = e.dataTransfer;
    if (!dt) return;

    const collected = [];
    const MAX_DROP_FILES = 500;

    if (dt.items && dt.items.length && dt.items[0].webkitGetAsEntry) {
      const entries = [];
      for (const item of Array.from(dt.items)) {
        const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
        if (entry) entries.push(entry);
      }
      for (const entry of entries) {
        await traverseEntry(entry, collected, MAX_DROP_FILES, 0);
        if (collected.length >= MAX_DROP_FILES) break;
      }
    } else {
      for (const f of Array.from(dt.files || [])) collected.push(f);
    }

    if (!collected.length) {
      showToast('未检测到可上传的文件', 'warning');
      return;
    }
    if (collected.length >= MAX_DROP_FILES) {
      showToast(`一次最多上传 ${MAX_DROP_FILES} 个文件，超出部分已忽略`, 'warning');
    }
    UploadQueue.enqueue(collected);
  });

  async function traverseEntry(entry, out, limit, depth) {
    if (!entry || out.length >= limit || depth > 8) return;
    if (entry.isFile) {
      await new Promise((resolve) => {
        entry.file(
          (file) => {
            out.push(file);
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      // readEntries 每次最多返回约 100 项，必须循环读取直至为空
      while (out.length < limit) {
        const batch = await new Promise((resolve) => {
          reader.readEntries((items) => resolve(items || []), () => resolve([]));
        });
        if (!batch.length) break;
        for (const child of batch) {
          await traverseEntry(child, out, limit, depth + 1);
          if (out.length >= limit) return;
        }
      }
    }
  }

  /* ---------------- 批量选择、打包下载、批量删除 ---------------- */
  function toggleSelectId(id, checked) {
    if (checked) state.selectedIds.add(id);
    else state.selectedIds.delete(id);
    updateBatchBar();
    document.querySelectorAll(`.msg-item[data-id="${CSS.escape(id)}"]`).forEach((el) => {
      el.classList.toggle('checked', checked);
      const cb = el.querySelector('.msg-check-input');
      if (cb) cb.checked = checked;
    });
  }

  function setBatchMode(on) {
    state.batchMode = on;
    if (!on) state.selectedIds.clear();
    document.body.classList.toggle('batch-mode', on);
    $('batchBar').hidden = !on;
    $('batchModeBtn').classList.toggle('active', on);
    updateBatchBar();
    renderTimeline({ scrollBehavior: 'keep' });
  }

  function updateBatchBar() {
    if (!state.batchMode) return;
    const filtered = getFilteredMessages();
    const selectedCount = state.selectedIds.size;
    $('batchSelectedCount').textContent = `已选 ${selectedCount} 项`;

    const visibleSelected = filtered.filter((m) => state.selectedIds.has(m.id)).length;
    const allCb = $('selectAllCheckbox');
    allCb.checked = filtered.length > 0 && visibleSelected === filtered.length;
    allCb.indeterminate = visibleSelected > 0 && visibleSelected < filtered.length;

    $('batchDownloadBtn').disabled = selectedCount === 0;
    $('batchDeleteBtn').disabled = selectedCount === 0;
  }

  $('batchModeBtn').addEventListener('click', () => setBatchMode(!state.batchMode));
  $('batchCancelBtn').addEventListener('click', () => setBatchMode(false));

  $('selectAllCheckbox').addEventListener('change', (e) => {
    const filtered = getFilteredMessages();
    if (e.target.checked) filtered.forEach((m) => state.selectedIds.add(m.id));
    else state.selectedIds.clear();
    updateBatchBar();
    renderTimeline({ scrollBehavior: 'keep' });
  });

  $('batchDownloadBtn').addEventListener('click', () => {
    const ids = Array.from(state.selectedIds);
    const fileIds = ids.filter((id) => {
      const m = state.messages.get(id);
      return m && m.kind === 'file' && m.file.available;
    });
    if (!fileIds.length) {
      showToast('所选内容中没有可下载的文件（文本消息请使用复制）', 'warning');
      return;
    }
    if (fileIds.length < ids.length) {
      showToast(`已忽略 ${ids.length - fileIds.length} 项非文件或不可用记录，打包其余 ${fileIds.length} 个文件`, 'info');
    }
    // 通过隐藏 iframe 触发下载，避免当前页面跳转
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.src = '/api/download-zip?ids=' + encodeURIComponent(fileIds.join(','));
    document.body.appendChild(iframe);
    setTimeout(() => iframe.remove(), 120000);
    showToast(`已开始打包下载 ${fileIds.length} 个文件（ZIP），请留意浏览器下载列表`, 'success', 4500);
  });

  $('batchDeleteBtn').addEventListener('click', () => {
    const count = state.selectedIds.size;
    if (!count) return;
    openConfirmWithFileOption({
      title: `删除选中的 ${count} 项记录？`,
      desc: '删除后，各已连接设备上的消息列表也会同步移除该记录。',
      confirmText: '确认删除',
      onConfirm: async (removeFiles) => {
        const res = await Api.batchDelete(Array.from(state.selectedIds), removeFiles);
        removeMessagesByIds(res.removedIds);
        renderTimeline({ scrollBehavior: 'keep' });
        setBatchMode(false);
        refreshStatsOnly();
        if (res.failedFiles && res.failedFiles.length) {
          showToast(`记录已删除，但有 ${res.failedFiles.length} 个磁盘文件因被占用等原因未能删除`, 'warning');
        } else {
          showToast(`已删除 ${res.removedIds.length} 项记录`, 'success');
        }
      },
    });
  });

  $('clearAllBtn').addEventListener('click', () => {
    if (!NativeBridge.isLocalClient()) {
      showToast('为保护电脑文件，「清空全部记录」仅允许在电脑本机操作', 'info');
      return;
    }
    if (!state.total) {
      showToast('当前暂无消息记录', 'info');
      return;
    }
    openConfirmWithFileOption({
      title: `清空全部 ${state.total} 条互传记录？`,
      desc: '此操作会清空所有设备上的互传时间线。',
      confirmText: '全部清空',
      onConfirm: async (removeFiles) => {
        const res = await Api.clearAll(removeFiles);
        state.messages.clear();
        state.sortedIds = [];
        state.selectedIds.clear();
        state.hasMore = false;
        Preview.showPlaceholder();
        renderTimeline({ scrollBehavior: 'bottom' });
        refreshStatsOnly();
        showToast(removeFiles ? `已清空列表并清理 ${res.removedCount} 条记录` : '已清空消息列表（磁盘文件已保留）', 'success');
      },
    });
  });

  /* ---------------- 通用弹窗工具 ---------------- */
  function openGenericModal(title, bodyNodeOrHtml, footButtons = []) {
    $('genericModalTitle').textContent = title;
    const body = $('genericModalBody');
    body.innerHTML = '';
    if (typeof bodyNodeOrHtml === 'string') body.innerHTML = bodyNodeOrHtml;
    else if (bodyNodeOrHtml) body.appendChild(bodyNodeOrHtml);

    const foot = $('genericModalFoot');
    foot.innerHTML = '';
    for (const btn of footButtons) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn ' + (btn.className || 'btn-ghost');
      b.textContent = btn.text;
      b.addEventListener('click', () => btn.onClick(b));
      foot.appendChild(b);
    }
    $('genericModal').hidden = false;
  }

  function closeGenericModal() {
    $('genericModal').hidden = true;
  }

  function openConfirmWithFileOption({ title, desc, confirmText, onConfirm }) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <p>${escapeHtml(desc)}</p>
      <label class="radio-row"><input type="radio" name="delMode" value="disk" checked /><span><strong>同时删除磁盘文件</strong>（释放电脑磁盘空间）</span></label>
      <label class="radio-row"><input type="radio" name="delMode" value="record" /><span>仅从列表移除记录（保留已保存的文件）</span></label>
      <div class="field-hint" style="color:var(--danger);margin-top:10px;">提示：删除操作不可撤销，请谨慎确认。</div>
    `;
    openGenericModal(title, wrap, [
      { text: '取消', className: 'btn-ghost', onClick: closeGenericModal },
      {
        text: confirmText,
        className: 'btn-danger',
        onClick: async (btn) => {
          const checked = wrap.querySelector('input[name="delMode"]:checked');
          const removeFiles = checked ? checked.value === 'disk' : true;
          btn.disabled = true;
          btn.textContent = '处理中…';
          try {
            await onConfirm(removeFiles);
            closeGenericModal();
          } catch (err) {
            showToast('操作失败：' + err.message, 'error');
            btn.disabled = false;
            btn.textContent = confirmText;
          }
        },
      },
    ]);
  }

  // 弹窗通用关闭（点击关闭按钮或遮罩）
  document.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-close-modal]');
    if (!closer) return;
    const id = closer.dataset.closeModal;
    const modal = $(id);
    if (modal) modal.hidden = true;
  });

  /* ---------------- 存储与设备设置弹窗 ---------------- */
  $('openStorageSettingsBtn').addEventListener('click', () => {
    const storageDir = (state.info && state.info.settings && state.info.settings.storageDir) || '';
    const localClient = NativeBridge.isLocalClient();
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="field-group">
        <label class="field-label" for="settingDeviceName">本设备名称（发送消息时显示的来源）</label>
        <input class="field-input" id="settingDeviceName" maxlength="40" value="${escapeHtml(state.deviceName)}" placeholder="例如：张经理的电脑 / 我的小米手机" />
      </div>
      <div class="field-group">
        <label class="field-label" for="settingStorageDir">电脑文件保存目录（仅在电脑本机可修改）</label>
        <input class="field-input" id="settingStorageDir" value="${escapeHtml(storageDir)}" ${!localClient ? 'readonly style="background:var(--bg-main);color:var(--text-3);"' : ''} />
        <div class="field-hint">
          ${localClient ? '文件会自动保存到电脑的上述文件夹中（无需在浏览器下载列表翻找）。<br/>修改后新接收的文件存入新目录，历史文件仍保留在原位置不受影响。' : '当前你正在通过手机/其他设备连接：为保护电脑文件安全，保存目录只能在电脑本机修改。'}
        </div>
        <div class="field-hint" id="storageSettingError" style="color:var(--danger);margin-top:8px;"></div>
      </div>
    `;

    openGenericModal('设备与存储设置', wrap, [
      { text: '取消', className: 'btn-ghost', onClick: closeGenericModal },
      {
        text: '保存设置',
        className: 'btn-primary',
        onClick: async (btn) => {
          const errEl = $('storageSettingError');
          errEl.textContent = '';
          const newName = $('settingDeviceName').value.trim().slice(0, 40);
          const newDir = $('settingStorageDir').value.trim();

          btn.disabled = true;
          btn.textContent = '保存中…';
          try {
            if (localClient && newDir && (!state.info.settings || newDir !== state.info.settings.storageDir)) {
              const res = await Api.saveStorageDir(newDir);
              if (state.info) {
                state.info.settings = res.settings;
                state.info.stats = res.stats;
              }
              renderStorageStats(res.stats, res.settings.storageDir);
            }
            if (newName && newName !== state.deviceName) {
              state.deviceName = newName;
              try {
                localStorage.setItem('ld_device_name', newName);
              } catch (_) {}
              sendWs({ type: 'hello', name: newName, deviceType: state.deviceType, senderId: state.senderId });
            }
            closeGenericModal();
            showToast('设置已保存', 'success');
          } catch (err) {
            errEl.textContent = '保存失败：' + err.message;
          } finally {
            btn.disabled = false;
            btn.textContent = '保存设置';
          }
        },
      },
    ]);
  });

  $('openFolderBtn').addEventListener('click', async () => {
    try {
      const res = await Api.openFolder();
      showToast('已打开文件夹窗口（若未看到，请查看任务栏文件夹图标）', 'success', 3600);
      return res;
    } catch (err) {
      const dir =
        (err.detail && err.detail.dir) ||
        (state.info && state.info.settings && state.info.settings.storageDir) ||
        '';
      const isRemote = err.status === 403 || state.deviceType === 'mobile';
      const wrap = document.createElement('div');
      wrap.innerHTML = `
        <p>${isRemote ? '文件统一保存在<strong>电脑本机</strong>的这个文件夹中（手机端无法直接打开电脑磁盘窗口）：' : escapeHtml(err.message || '暂时无法自动弹出窗口，您可以通过下面的路径打开：')}</p>
        <div class="qr-url-row" style="margin-top:10px;">
          <code style="user-select:all;">${escapeHtml(dir)}</code>
          <button type="button" class="btn btn-sm btn-soft" id="copyDirPathBtn">复制路径</button>
        </div>
        <div class="field-hint" style="margin-top:12px;">
          ${isRemote ? '· 若想把文件保存到这台手机上，请直接点击消息文件上的「下载」按钮。<br/>' : '· 手动打开方法：按键盘 <kbd>Win</kbd> + <kbd>E</kbd> 打开文件资源管理器，在顶部地址栏粘贴上述路径后回车即可。<br/>'}
        </div>
      `;
      openGenericModal(isRemote ? '查看电脑保存位置' : '手动打开保存目录', wrap, [
        { text: '关闭', className: 'btn-ghost', onClick: closeGenericModal },
      ]);
      setTimeout(() => {
        const copyBtn = $('copyDirPathBtn');
        if (copyBtn) {
          copyBtn.addEventListener('click', async () => {
            const ok = await copyTextToClipboard(dir);
            copyBtn.textContent = ok ? '已复制' : '复制失败';
            if (ok) showToast('文件夹路径已复制到剪贴板', 'success');
            setTimeout(() => { copyBtn.textContent = '复制路径'; }, 1500);
          });
        }
      }, 50);
    }
  });

  /* ---------------- 帮助弹窗 ---------------- */
  $('helpBtn').addEventListener('click', () => {
    const html = `
      <ul class="help-list">
        <li><span class="help-step-num">1</span><div><strong>连接同一网络</strong><br/>手机连上电脑的 Wi-Fi（或同一办公内网），扫左侧二维码或浏览器输入连接地址即可使用，无需安装 App。</div></li>
        <li><span class="help-step-num">2</span><div><strong>三种极速发送方式</strong><br/>① 把文件或文件夹直接拖进窗口；② 截图后按 <kbd>Ctrl</kbd>+<kbd>V</kbd> 粘贴即发；③ 底部输入文字按 <kbd>Enter</kbd> 发送。</div></li>
        <li><span class="help-step-num">3</span><div><strong>预览与批量下载</strong><br/>点击任意文件右侧立即预览（图片可缩放旋转、文本自动识别 GBK/UTF-8、PDF/视频直接播放）。顶栏「批量选择」可打包 ZIP 下载。</div></li>
        <li><span class="help-step-num">4</span><div><strong>文件落盘位置</strong><br/>所有收到的文件都会自动保存到电脑服务端目录，无需逐个点击下载（左侧「设置」可修改目录）。</div></li>
      </ul>
      <div class="field-hint" style="margin-top:14px;padding:10px;background:var(--bg-soft);border-radius:8px;">
        <strong>手机扫码后打不开页面？</strong><br/>
        1. 确认手机与电脑在同一 Wi-Fi（关闭手机流量/代理试试）；<br/>
        2. 公司访客 Wi-Fi 常开启“AP 隔离”禁止互访，可换普通内网或电脑开热点；<br/>
        3. Windows 首次运行弹出防火墙提示时，勾选「专用网络」允许 Node.js 访问；<br/>
        4. 检查电脑是否开启了全局 VPN。
      </div>
    `;
    openGenericModal('使用指南与常见问题', html, [
      { text: '知道了', className: 'btn-primary', onClick: closeGenericModal },
    ]);
  });

  $('themeToggleBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  /* ---------------- 搜索与筛选 ---------------- */
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter || 'all';
      closeDrawers();
      renderTimeline({ scrollBehavior: 'bottom' });
    });
  });

  const onSearchInput = debounce(() => {
    state.search = $('searchInput').value.trim();
    $('searchClearBtn').hidden = !state.search;
    renderTimeline({ scrollBehavior: 'bottom' });
  }, 180);

  $('searchInput').addEventListener('input', onSearchInput);
  $('searchClearBtn').addEventListener('click', () => {
    $('searchInput').value = '';
    state.search = '';
    $('searchClearBtn').hidden = true;
    renderTimeline({ scrollBehavior: 'bottom' });
  });

  /* ---------------- 分页加载更早 ---------------- */
  $('loadMoreBtn').addEventListener('click', async () => {
    if (!state.sortedIds.length) return;
    const oldestId = state.sortedIds[0];
    const btn = $('loadMoreBtn');
    btn.disabled = true;
    btn.textContent = '加载中…';
    try {
      const res = await Api.messages({ limit: 200, before: oldestId });
      state.hasMore = res.hasMore;
      mergeMessages(res.messages);
      renderTimeline({ scrollBehavior: 'keep' });
    } catch (err) {
      showToast('加载更早记录失败：' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '加载更早的记录';
    }
  });

  /* ---------------- 二维码与连接信息 ---------------- */
  function renderConnInfo(info) {
    state.info = info;
    const urls = info.lanUrls || [];
    if (!state.selectedConnUrl) {
      state.selectedConnUrl = urls.length ? urls[0].url : info.localUrl;
    }

    $('primaryUrlText').textContent = state.selectedConnUrl.replace(/^https?:\/\//, '');
    updatePrimaryQr(state.selectedConnUrl);

    // 多网卡时提供切换
    const allOptions = urls.length ? urls : [{ url: info.localUrl, interfaceName: '本机' }];
    $('connAltWrap').hidden = allOptions.length <= 1;
    if (allOptions.length > 1) {
      const sel = $('connUrlSelect');
      sel.innerHTML = '';
      for (const u of allOptions) {
        const opt = document.createElement('option');
        opt.value = u.url;
        opt.textContent = `${u.url}（${u.interfaceName}）`;
        sel.appendChild(opt);
      }
      sel.value = state.selectedConnUrl;
    }

    renderStorageStats(info.stats, info.settings && info.settings.storageDir);
  }

  async function updatePrimaryQr(url) {
    if (state.qrCache.has(url)) {
      const cached = state.qrCache.get(url);
      $('qrThumbImg').src = cached;
      if (state.selectedConnUrl === url) {
        $('qrModalImg').src = cached;
        $('qrModalUrl').textContent = url;
      }
      return;
    }
    try {
      const res = await Api.qrCode(url);
      state.qrCache.set(url, res.qrCode);
      if (state.selectedConnUrl === url) {
        $('qrThumbImg').src = res.qrCode;
        $('qrModalImg').src = res.qrCode;
        $('qrModalUrl').textContent = url;
      }
    } catch (_) {
      if (state.info && state.info.qrCode) $('qrThumbImg').src = state.info.qrCode;
    }
  }

  function updateLocalOnlyUi() {
    const local = NativeBridge.isLocalClient();
    $('clearAllBtn').style.display = local ? '' : 'none';
  }

  function renderStorageStats(stats, storageDir) {
    if (!stats) return;
    $('storageSummary').textContent = `${stats.fileCount} 个文件 · ${formatBytes(stats.totalBytes)}`;
    if (stats.freeBytes != null) {
      const denominator = Math.max(stats.freeBytes + stats.totalBytes, 1);
      const usedPct = Math.min(100, (stats.totalBytes / denominator) * 100);
      // 蓝色条按实际占用比例显示（无文件时为 0），不再误导为磁盘占满
      $('storageBarFill').style.width = stats.totalBytes > 0 ? `${Math.max(2, usedPct)}%` : '0%';
      $('storageFreeText').textContent = `磁盘剩余可用 ${formatBytes(stats.freeBytes)}`;
      $('storageFreeText').title = `保存目录已存 ${formatBytes(stats.totalBytes)}，磁盘剩余可用 ${formatBytes(stats.freeBytes)}`;
    } else {
      $('storageFreeText').textContent = storageDir || '';
    }
  }

  async function refreshStatsOnly() {
    try {
      const info = await Api.info();
      if (state.info) {
        state.info.stats = info.stats;
        state.info.settings = info.settings;
      }
      renderStorageStats(info.stats, info.settings.storageDir);
    } catch (_) {}
  }

  $('connUrlSelect').addEventListener('change', (e) => {
    state.selectedConnUrl = e.target.value;
    $('primaryUrlText').textContent = state.selectedConnUrl.replace(/^https?:\/\//, '');
    updatePrimaryQr(state.selectedConnUrl);
  });

  async function scanNearbyHosts() {
    const listEl = $('nearbyHostsList');
    listEl.innerHTML = '<div class="field-hint" style="margin:4px 0;">正在搜索局域网内其他电脑主机…</div>';
    try {
      const res = await Api.scanHosts();
      const others = (res.hosts || []).filter((h) => !h.isSelf);
      if (!others.length) {
        listEl.innerHTML = '<div class="field-hint" style="margin:4px 0;">暂未发现其他独立电脑主机（当前设备都连接在同一台主机上，手机扫码或自动连接本机即可）。</div>';
        return;
      }
      listEl.innerHTML = '';
      for (const h of others) {
        const row = document.createElement('div');
        row.className = 'nearby-host-row';
        row.innerHTML = `
          <span class="device-avatar">${iconSvg('monitor')}</span>
          <div class="device-item-info" style="min-width:0;flex:1;">
            <div class="device-item-name">${escapeHtml(h.name)}</div>
            <div class="device-item-ip">${escapeHtml(h.url)}</div>
          </div>
          <button type="button" class="btn btn-sm btn-soft">连接此主机</button>
        `;
        row.querySelector('button').addEventListener('click', () => {
          switchToHost(h.url);
        });
        listEl.appendChild(row);
      }
    } catch (err) {
      listEl.innerHTML = '<div class="field-hint" style="margin:4px 0;">搜索超时，可稍后点击「重新搜索」。</div>';
    }
  }

  // 切换连接到另一台主机：APK 内走原生桥（会更新持久记忆 lastHostUrl 与分享上传目标），浏览器则直接跳转新地址
  function normalizeManualHostInput(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    s = s.replace(/^https?:\/\//i, '').split('/')[0];
    if (!s) return '';
    if (!s.includes(':')) s += ':8080';
    return 'http://' + s;
  }

  function switchToHost(rawUrl) {
    const target = normalizeManualHostInput(rawUrl);
    if (!target) {
      showToast('请先输入电脑地址（如 192.168.1.50 或 192.168.1.50:8080）', 'info');
      return;
    }
    if (typeof NativeBridge !== 'undefined' && NativeBridge.hasAndroid()) {
      showToast('正在切换到主机 ' + target + ' …', 'info', 3000);
      window.AndroidNative.connectToHost(target);
    } else {
      showToast('正在打开主机 ' + target + ' …', 'info', 2000);
      window.location.href = target + '/';
    }
  }

  $('manualHostConnectBtn').addEventListener('click', () => {
    switchToHost($('manualHostInput').value);
  });
  $('manualHostInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      switchToHost(e.target.value);
    }
  });

  function openQrModal() {
    const url = state.selectedConnUrl || (state.info && state.info.primaryUrl) || location.origin;
    $('qrModalUrl').textContent = url;
    updatePrimaryQr(url);
    renderDevices();
    $('qrModal').hidden = false;
    scanNearbyHosts();
  }

  $('rescanHostsBtn').addEventListener('click', scanNearbyHosts);

  $('showQrBtn').addEventListener('click', openQrModal);
  $('qrThumbBtn').addEventListener('click', openQrModal);
  $('openConnCenterBtn').addEventListener('click', openQrModal);
  $('manageDevicesBtn').addEventListener('click', openQrModal);
  $('mobileDevicesEntry').addEventListener('click', () => {
    closeDrawers();
    openQrModal();
  });
  $('primaryUrlChip').addEventListener('click', async () => {
    const url = state.selectedConnUrl || location.origin;
    const ok = await copyTextToClipboard(url);
    showToast(ok ? `连接地址已复制：${url}` : '复制失败，请手动复制地址：' + url, ok ? 'success' : 'warning');
  });

  $('copyQrUrlBtn').addEventListener('click', async () => {
    const ok = await copyTextToClipboard($('qrModalUrl').textContent);
    showToast(ok ? '连接地址已复制，可发送到微信/QQ 供手机打开' : '复制失败，请长按地址复制', ok ? 'success' : 'warning');
  });

  /* ---------------- 侧栏折叠（桌面）与移动端抽屉 ---------------- */
  function isDesktopSidebar() {
    return window.innerWidth >= 1024;
  }

  function setSidebarCollapsed(collapsed, persist = true) {
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    if (persist) {
      try {
        localStorage.setItem('ld_sidebar_collapsed', collapsed ? '1' : '0');
      } catch (_) {}
    }
    $('menuBtn').title = collapsed ? '展开侧栏 (Ctrl+B)' : '收起侧栏 (Ctrl+B)';
    const logo = document.querySelector('.brand-logo');
    if (logo) logo.title = collapsed ? '点击展开侧栏 (Ctrl+B)' : '闪传 LinkDesk';
  }

  function toggleSidebarCollapse() {
    if (!isDesktopSidebar()) return;
    setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
  }

  (function initSidebarCollapsed() {
    try {
      if (isDesktopSidebar() && localStorage.getItem('ld_sidebar_collapsed') === '1') {
        setSidebarCollapsed(true, false);
      }
    } catch (_) {}
    setSidebarCollapsed(document.body.classList.contains('sidebar-collapsed'), false);
  })();

  $('menuBtn').addEventListener('click', () => {
    if (isDesktopSidebar()) {
      toggleSidebarCollapse();
    } else {
      $('sidebar').classList.add('open');
      updateScrim();
    }
  });

  $('sidebarCloseBtn').addEventListener('click', () => {
    if (isDesktopSidebar()) {
      setSidebarCollapsed(true);
    } else {
      $('sidebar').classList.remove('open');
      updateScrim();
    }
  });

  document.querySelector('.brand-logo').addEventListener('click', () => {
    if (isDesktopSidebar() && document.body.classList.contains('sidebar-collapsed')) {
      setSidebarCollapsed(false);
    }
  });
  $('globalScrim').addEventListener('click', () => {
    closeDrawers();
  });
  window.addEventListener('resize', () => {
    updateScrim();
    $('menuBtn').title = isDesktopSidebar()
      ? (document.body.classList.contains('sidebar-collapsed') ? '展开侧栏 (Ctrl+B)' : '收起侧栏 (Ctrl+B)')
      : '打开菜单';
    if (window.innerWidth >= 1360) {
      $('sidebar').classList.remove('open');
      Preview.panel.classList.remove('open');
      updateScrim();
    }
  });

  /* ---------------- WebSocket 实时连接与同步 ---------------- */
  function setConnStatus(status, customText) {
    state.connState = status;
    const pill = $('connStatusPill');
    pill.classList.remove('online', 'reconnecting', 'offline');
    if (status === 'online') {
      pill.classList.add('online');
      $('connStatusText').textContent = '实时已连接';
      pill.title = '实时同步正常（WebSocket 已连接）';
    } else if (status === 'reconnecting') {
      pill.classList.add('reconnecting');
      $('connStatusText').textContent = customText || '重连中…';
      pill.title = '连接断开，正在自动重连（点击立即重连）';
    } else if (status === 'offline') {
      pill.classList.add('offline');
      $('connStatusText').textContent = customText || '连接已断开';
      pill.title = '点击尝试重新连接服务器';
    } else {
      $('connStatusText').textContent = '连接中…';
      pill.title = '正在连接服务器';
    }
  }

  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws`;
  }

  function connectWs() {
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    clearTimeout(state.wsReconnectTimer);

    let ws;
    try {
      ws = new WebSocket(wsUrl());
    } catch (_) {
      scheduleReconnect();
      return;
    }
    state.ws = ws;
    setConnStatus(state.wsRetry > 0 ? 'reconnecting' : 'connecting');

    const connectTimeout = setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) {
        try {
          ws.close();
        } catch (_) {}
      }
    }, 8000);

    ws.addEventListener('open', () => {
      clearTimeout(connectTimeout);
      const wasReconnect = state.wsRetry > 0;
      state.wsRetry = 0;
      state.lastWsMsgAt = Date.now();
      setConnStatus('online');
      sendWs({ type: 'hello', name: state.deviceName, deviceType: state.deviceType, senderId: state.senderId });

      // 重连或断线恢复后，主动拉取最新消息确保不丢消息
      if (wasReconnect) {
        resyncMessages(false);
      }
    });

    ws.addEventListener('message', (e) => {
      state.lastWsMsgAt = Date.now();
      let data;
      try {
        data = JSON.parse(e.data);
      } catch (_) {
        return;
      }
      switch (data.type) {
        case 'welcome':
          state.clientId = data.clientId;
          break;
        case 'pong':
          break;
        case 'message:new':
          if (data.message) handleIncomingNewMessages([data.message]);
          break;
        case 'messages:new':
          if (data.messages) handleIncomingNewMessages(data.messages);
          break;
        case 'message:deleted':
          if (Array.isArray(data.ids) && removeMessagesByIds(data.ids)) {
            renderTimeline({ scrollBehavior: 'keep' });
          }
          break;
        case 'messages:clear':
          state.messages.clear();
          state.sortedIds = [];
          state.selectedIds.clear();
          state.hasMore = false;
          Preview.showPlaceholder();
          renderTimeline({ scrollBehavior: 'keep' });
          break;
        case 'devices': {
          const list = data.devices || [];
          if (state.hasReceivedDevices) {
            const prevIds = state.knownDeviceIds;
            const newcomers = list.filter((d) => !prevIds.has(d.id) && !(state.clientId && d.id === state.clientId));
            if (newcomers.length === 1) {
              const d = newcomers[0];
              const tag = d.ip === '127.0.0.1' || d.ip === '::1' ? '同机新窗口' : '新设备已接入';
              showToast(`${tag}：${d.name}，当前共 ${list.length} 台在线`, 'success', 3200);
            } else if (newcomers.length > 1) {
              showToast(`有 ${newcomers.length} 台设备同时接入，当前共 ${list.length} 台在线`, 'success', 3200);
            }
          }
          state.knownDeviceIds = new Set(list.map((d) => d.id));
          state.hasReceivedDevices = true;
          state.devices = list;
          renderDevices();
          break;
        }
        case 'profile:name':
          if (data.name && data.name !== state.deviceName) {
            state.deviceName = data.name;
            try { localStorage.setItem('ld_device_name', data.name); } catch (_) {}
          }
          break;
        case 'messages:updated':
          if (Array.isArray(data.messages) && data.messages.length) {
            mergeMessages(data.messages);
            renderTimeline({ scrollBehavior: 'keep' });
            if (Preview.current) {
              const fresh = state.messages.get(Preview.current.id);
              if (fresh) {
                Preview.current = fresh;
                Preview.metaEl.textContent = `${fresh.file.label} · ${formatBytes(fresh.file.size)} · 来自 ${fresh.deviceName}`;
              }
            }
          }
          break;
        case 'settings:updated':
          if (state.info) {
            state.info.settings = data.settings;
            state.info.stats = data.stats;
          }
          renderStorageStats(data.stats, data.settings && data.settings.storageDir);
          break;
        case 'network:changed':
          if (Array.isArray(data.lanUrls)) {
            if (state.info) {
              state.info.lanUrls = data.lanUrls;
              state.info.primaryUrl = data.primaryUrl;
            }
            // 若当前展示的是旧的网卡地址则自动切到新主地址
            const stillValid = data.lanUrls.some((u) => u.url === state.selectedConnUrl);
            if (!stillValid && data.primaryUrl) {
              state.selectedConnUrl = data.primaryUrl;
              state.qrCache.delete(state.selectedConnUrl);
              $('primaryUrlText').textContent = state.selectedConnUrl.replace(/^https?:\/\//, '');
              updatePrimaryQr(state.selectedConnUrl);
              if (!$('qrModal').hidden) {
                $('qrModalUrl').textContent = state.selectedConnUrl;
              }
              showToast('检测到电脑网络 IP 变化，连接二维码已自动更新', 'info', 3600);
            }
          }
          break;
      }
    });

    ws.addEventListener('close', () => {
      clearTimeout(connectTimeout);
      if (state.ws === ws) {
        state.ws = null;
        scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch (_) {}
    });
  }

  function scheduleReconnect() {
    clearTimeout(state.wsReconnectTimer);
    const offline = !navigator.onLine;
    setConnStatus(offline ? 'offline' : 'reconnecting', offline ? '网络已断开' : '重连中…');
    const delay = Math.min(15000, 1000 * Math.pow(2, Math.min(state.wsRetry, 4))) + Math.floor(Math.random() * 500);
    state.wsRetry += 1;
    state.wsReconnectTimer = setTimeout(() => {
      connectWs();
    }, delay);
  }

  function sendWs(obj) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      try {
        state.ws.send(JSON.stringify(obj));
      } catch (_) {}
    }
  }

  $('connStatusPill').addEventListener('click', () => {
    // 手动点击立即重连并同步
    try {
      if (state.ws) state.ws.close();
    } catch (_) {}
    state.ws = null;
    state.wsRetry = 0;
    setConnStatus('connecting');
    connectWs();
    resyncMessages(true);
  });

  window.addEventListener('online', () => {
    showToast('网络连接已恢复，正在重新同步…', 'info');
    state.wsRetry = 0;
    try {
      if (state.ws) state.ws.close();
    } catch (_) {}
    state.ws = null;
    connectWs();
    resyncMessages(true);
  });

  window.addEventListener('offline', () => {
    setConnStatus('offline', '网络已断开');
  });

  // 手机锁屏/切后台后回到前台立即检查连接并补拉消息
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    document.title = state.originalTitle;
    const stale = Date.now() - state.lastWsMsgAt > 60000;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      state.wsRetry = 0;
      connectWs();
      resyncMessages(false);
    } else if (stale) {
      // 可能处于假死连接，主动重连
      try {
        state.ws.close();
      } catch (_) {}
    } else {
      // 即便看似在线也做一次轻量同步
      resyncMessages(false);
    }
  });

  let resyncInFlight = false;
  async function resyncMessages(notifyOnError) {
    if (resyncInFlight) return;
    resyncInFlight = true;
    try {
      const res = await Api.messages({ limit: 200 });
      const oldMap = new Map(state.messages);
      // 合并最近 200 条，同时保留本地更早分页加载的记录
      for (const m of res.messages) oldMap.set(m.id, m);
      // 清理：若服务端最近记录里没有某些“最新的”本地记录，且服务端 total 未超过本地，可能已被其他设备删除
      // 为安全起见，仅按服务端返回的最近窗口做删除对齐：
      if (res.total <= res.messages.length) {
        const serverIds = new Set(res.messages.map((m) => m.id));
        for (const id of Array.from(oldMap.keys())) {
          if (!serverIds.has(id)) oldMap.delete(id);
        }
      }
      state.messages = oldMap;
      state.hasMore = res.hasMore;
      sortMessageMap();
      renderTimeline({ scrollBehavior: 'auto' });

      // 若当前预览的文件已被删除则清空预览，若仍存在则同步最新引用
      if (Preview.current && !state.messages.has(Preview.current.id)) {
        Preview.showPlaceholder();
      } else if (Preview.current) {
        Preview.current = state.messages.get(Preview.current.id);
      }
      refreshStatsOnly();
    } catch (err) {
      if (notifyOnError) showToast('同步失败：' + err.message, 'error');
    } finally {
      resyncInFlight = false;
    }
  }

  // 心跳与假死检测 + WS 断开时的轻量 HTTP 轮询兜底
  setInterval(() => {
    if (document.hidden) return;
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      if (Date.now() - state.lastWsMsgAt > 75000) {
        try {
          state.ws.close();
        } catch (_) {}
      } else {
        sendWs({ type: 'ping' });
      }
    }
  }, 25000);

  setInterval(async () => {
    if (!document.hidden && (!state.ws || state.ws.readyState !== WebSocket.OPEN) && navigator.onLine) {
      // WS 断连期间用 HTTP 拉一次消息，并尝试恢复 WS
      resyncMessages(false);
      connectWs();
    }
  }, 20000);

  function renderDevices() {
    const count = state.devices.length;
    $('onlineCount').textContent = String(count);
    $('topbarDeviceBadge').textContent = String(count);
    $('modalDeviceCount').textContent = String(count);
    if ($('mdeOnlineCount')) $('mdeOnlineCount').textContent = String(count);
    $('showQrBtn').dataset.tip = `连接二维码与在线设备（当前 ${count} 台）`;

    // 1. 桌面侧边栏简要设备列表
    const list = $('deviceList');
    list.innerHTML = '';
    for (const d of state.devices) {
      const li = document.createElement('li');
      li.className = 'device-item';
      li.style.cursor = 'pointer';
      li.title = '点击查看连接二维码与管理设备';
      const isSelf = state.clientId && d.id === state.clientId;
      const isLocalPc = !isSelf && d.deviceType === 'desktop' && (d.ip === '127.0.0.1' || d.ip === '::1');
      li.innerHTML = `
        <span class="device-avatar">${iconSvg(deviceIconName(d.deviceType))}</span>
        <div class="device-item-info">
          <div class="device-item-name" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</div>
          <div class="device-item-ip">${escapeHtml(d.ip || '')}</div>
        </div>
        ${isSelf ? '<span class="self-tag">本机</span>' : isLocalPc ? '<span class="same-pc-tag" title="同一台电脑上的其他浏览器窗口">同机窗口</span>' : ''}
      `;
      li.addEventListener('click', openQrModal);
      list.appendChild(li);
    }
    if (!state.devices.length) {
      list.innerHTML = '<li class="device-item" style="color:var(--text-3);font-size:12px;">正在连接设备…</li>';
    }

    // 2. 连接中心弹窗详细设备列表（带改名按钮）
    const mList = $('modalDeviceList');
    mList.innerHTML = '';
    state.devices.forEach((d, idx) => {
      const isSelf = state.clientId && d.id === state.clientId;
      const isLocalPc = !isSelf && d.deviceType === 'desktop' && (d.ip === '127.0.0.1' || d.ip === '::1');
      const li = document.createElement('li');
      li.className = 'modal-device-item';
      const badgeHtml = isSelf
        ? '<span class="self-tag">本机</span>'
        : isLocalPc
          ? '<span class="same-pc-tag">同机窗口</span>'
          : '';
      li.innerHTML = `
        <span class="mdi-avatar">${iconSvg(deviceIconName(d.deviceType))}</span>
        <div class="mdi-body">
          <div class="mdi-name" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</div>
          <div class="mdi-sub">IP: ${escapeHtml(d.ip || '-')} · ${deviceTypeLabel(d.deviceType)}</div>
        </div>
        ${badgeHtml}
        <button type="button" class="btn btn-sm btn-ghost rename-device-btn" data-rename-idx="${idx}">改名</button>
      `;
      mList.appendChild(li);
    });
  }

  // 设备改名交互（在连接中心弹窗之上弹出输入框）
  $('modalDeviceList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rename-idx]');
    if (!btn) return;
    const dev = state.devices[Number(btn.dataset.renameIdx)];
    if (!dev) return;

    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="field-group">
        <label class="field-label" for="renameDeviceInput">为「${escapeHtml(dev.name)}」设置新名称</label>
        <input class="field-input" id="renameDeviceInput" maxlength="40" value="${escapeHtml(dev.name)}" placeholder="例如：小张的 iPhone / 会议室备用手机" />
        <div class="field-hint">
          改名后：<br/>
          1. 所有在线设备看到的设备名会<strong>立即同步更新</strong>；<br/>
          2. 这台设备此前发送的消息来源名称也会同步更新；<br/>
          3. 服务端会记住该设备，下次重新连接自动使用此名称。
        </div>
        <div class="field-hint" id="renameDeviceError" style="color:var(--danger);margin-top:6px;"></div>
      </div>
    `;
    openGenericModal('修改设备名称', wrap, [
      { text: '取消', className: 'btn-ghost', onClick: closeGenericModal },
      {
        text: '保存名称',
        className: 'btn-primary',
        onClick: async (b) => {
          const val = $('renameDeviceInput').value.trim();
          const errEl = $('renameDeviceError');
          if (!val) {
            errEl.textContent = '名称不能为空';
            return;
          }
          b.disabled = true;
          b.textContent = '保存中…';
          try {
            await Api.renameDevice({ clientId: dev.id, senderId: dev.senderId, name: val });
            // 若修改的是本设备，立即同步本页发送时使用的名字
            if ((dev.senderId && dev.senderId === state.senderId) || (state.clientId && dev.id === state.clientId)) {
              state.deviceName = val;
              try { localStorage.setItem('ld_device_name', val); } catch (_) {}
            }
            closeGenericModal();
            showToast(`设备名称已更新为「${val}」`, 'success');
          } catch (err) {
            errEl.textContent = '修改失败：' + err.message;
            b.disabled = false;
            b.textContent = '保存名称';
          }
        },
      },
    ]);
    setTimeout(() => {
      const inp = $('renameDeviceInput');
      if (inp) {
        inp.focus();
        inp.select();
      }
    }, 60);
  });

  /* ---------------- 全局键盘快捷键 ---------------- */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // 优先级：灯箱 → 弹窗 → 全屏预览 → 窄屏抽屉/侧栏 → 批量模式
      if (Lightbox.isOpen()) {
        Lightbox.close();
        return;
      }
      if (!$('genericModal').hidden) {
        closeGenericModal();
        return;
      }
      if (!$('qrModal').hidden) {
        $('qrModal').hidden = true;
        return;
      }
      if (Preview.panel.classList.contains('fullscreen')) {
        Preview.panel.classList.remove('fullscreen');
        return;
      }
      if ($('sidebar').classList.contains('open') || (Preview.isNarrowOverlay() && Preview.panel.classList.contains('open'))) {
        closeDrawers();
        return;
      }
      if (state.batchMode) {
        setBatchMode(false);
        return;
      }
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      if (isDesktopSidebar()) {
        e.preventDefault();
        toggleSidebarCollapse();
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !Lightbox.isOpen()) {
      e.preventDefault();
      $('searchInput').focus();
      $('searchInput').select();
    }
  });

  /* ---------------- 启动加载 ---------------- */
  async function init() {
    autoGrowTextarea();
    updateLocalOnlyUi();
    // 桌面宿主（WebView2）下显示文件本体复制提示
    if (NativeBridge.hasDesktop()) {
      document.body.classList.add('desktop-host-mode');
    }
    setConnStatus('connecting');
    connectWs();

    try {
      const [info, msgRes] = await Promise.all([Api.info(), Api.messages({ limit: 200 })]);
      renderConnInfo(info);
      state.hasMore = msgRes.hasMore;
      mergeMessages(msgRes.messages);
      renderTimeline({ scrollBehavior: 'bottom' });
      scrollToBottom(false);
    } catch (err) {
      showToast('初始化失败：' + err.message + '（请确认通过电脑服务端地址访问本页面）', 'error', 8000);
      renderTimeline();
    }
  }

  init();
})();
