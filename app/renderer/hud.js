'use strict';

// ---------------------------------------------------------------------------
// Renderer logic: manual drag (screen-coordinate based) + state sync +
// expand/collapse animation + web-host bounds reporting.
//
// The capsule icon and panel header are drag handles. Manual drag (rather than
// CSS -webkit-app-region) lets us distinguish a click (expand) from a drag
// (move) on the capsule, and avoids the "no click events on drag regions"
// limitation of app-region.
//
// On entering panel mode the renderer measures #web-host (the region the
// WebContentsView will overlay) and reports it to main via hud.reportWebBounds.
// The DSH Web UI owns its own composer, so the shell has no input bar.
// ---------------------------------------------------------------------------

(function () {
  const CLICK_THRESHOLD = 4; // DIP, must match constants.CLICK_THRESHOLD
  const hud = window.hud;

  if (!hud) return; // preload failed — nothing we can do

  const body = document.body;
  const capsuleDrag = document.getElementById('capsule-drag');
  const panelDrag = document.getElementById('panel-drag');
  const panelCollapse = document.getElementById('panel-collapse');
  const panelClose = document.getElementById('panel-close');
  const panelCommand = document.getElementById('panel-command');
  const panelCard = document.getElementById('panel-card');
  const webHost = document.getElementById('web-host');
  const palette = document.getElementById('palette');
  const paletteInput = document.getElementById('palette-input');
  const paletteList = document.getElementById('palette-list');
  const paletteBackdrop = document.getElementById('palette-backdrop');
  // 0.7.0 R-9: macro manager overlay.
  const macroManager = document.getElementById('macro-manager');
  const macroList = document.getElementById('macro-list');
  const macroForm = document.getElementById('macro-form');
  const macroLabel = document.getElementById('macro-label');
  const macroText = document.getElementById('macro-text');
  const macroMsg = document.getElementById('macro-msg');
  const macroClose = document.getElementById('macro-close');
  const macroDelete = document.getElementById('macro-delete');
  const macroNew = document.getElementById('macro-new');
  // 0.9.3: release notes overlay.
  const whatsNew = document.getElementById('whats-new');
  const wnTitle = document.getElementById('wn-title');
  const wnMeta = document.getElementById('wn-meta');
  const wnSections = document.getElementById('wn-sections');
  const wnClose = document.getElementById('wn-close');
  const wnLink = document.getElementById('wn-link');
  const wnCopy = document.getElementById('wn-copy');
  let whatsNewPayload = null;
  const capsuleIcon = document.getElementById('capsule-drag');

  function reportWebBounds() {
    if (!webHost) return;
    // readHostBounds (host-bounds.js) uses offsetWidth/offsetHeight for size so
    // the report stays exact even while the expand animation's scale transform
    // is in flight (t21 #3). Returns null while the panel is not laid out.
    const b = window.__readHostBounds(webHost);
    if (!b) return;
    hud.reportWebBounds(b);
  }

  // Keep the embedded WebContentsView aligned whenever #web-host changes size,
  // not only when the panel opens: a DPI change, an OS-driven resize, or a font
  // reflow would otherwise leave the native view stuck at its old rect.
  let resizeScheduled = false;
  function scheduleReport() {
    if (resizeScheduled) return;
    resizeScheduled = true;
    requestAnimationFrame(() => {
      resizeScheduled = false;
      reportWebBounds();
    });
  }
  if (webHost && typeof ResizeObserver === 'function') {
    new ResizeObserver(scheduleReport).observe(webHost);
  }
  window.addEventListener('resize', scheduleReport);

  // 0.8.0: the shell must never scroll. Wheel events that land on the shell
  // (the 8px margins around the embedded page) used to move the whole card and
  // read as "the capsule border grows outward" (user 2026-12-04).
  window.addEventListener(
    'wheel',
    (event) => {
      if (event.target === document.documentElement || event.target === document.body) {
        event.preventDefault();
      }
    },
    { passive: false },
  );

  function setMode(mode) {
    // P-20 (2026-12-01): every hud:state used to re-apply the mode classes and
    // replay the expand animation, even when the mode had not changed. A turn
    // start/finish (status ring, notify glow) therefore looked like the panel
    // collapsing and popping open again. Only animate on a real mode change.
    const targetClass = mode === 'panel' ? 'state-panel' : 'state-capsule';
    if (body.classList.contains(targetClass) && body.classList.contains('state-capsule') === (mode === 'capsule') && body.classList.contains('state-panel') === (mode === 'panel')) {
      return;
    }
    // 切换模式的这一帧禁用所有 CSS 过渡/动画：panel-card 自带
    // transform/opacity transition，会在切换时补间出一帧旧画面（2016-12-07 闪）。
    body.classList.add('no-motion');
    body.classList.toggle('state-capsule', mode === 'capsule');
    body.classList.toggle('state-panel', mode === 'panel');
    requestAnimationFrame(() => requestAnimationFrame(() => body.classList.remove('no-motion')));
    if (mode === 'panel') {
      // Measure BEFORE the expand animation applies its scale transform (t21 #3):
      // at this point #panel is displayed and laid out, but .anim-expand has not
      // been added yet, so getBoundingClientRect() returns the true layout rect.
      requestAnimationFrame(() => {
        reportWebBounds();
        // 2026-12-07: 展开不再播放缩放动画——动画期间窗口是透明的，
        // 卡片从胶囊尺寸放大的一两帧会被看成「残影/闪一下」。
        panelCard.classList.remove('anim-expand', 'anim-collapse');
      });
    } else {
      panelCard.classList.remove('anim-expand', 'anim-collapse');
    }
  }

  // 展开动画：先移除旧类 + 强制 reflow，保证连续展开时动画能重放。
  function playExpand() {
    panelCard.classList.remove('anim-expand', 'anim-collapse');
    void panelCard.offsetWidth;
    panelCard.classList.add('anim-expand');
  }

  // 收起动画：由主进程 hud:collapse-anim 触发，播完通知主进程缩窗。
  function playCollapse() {
    panelCard.classList.remove('anim-expand');
    void panelCard.offsetWidth;
    panelCard.classList.add('anim-collapse');
  }

  // 胶囊边缘吸附提示（t35）：拖拽期间在最近的工作区边显示 2px 高亮，吸附后
  // 淡出。只在 renderer 用 CSS class 切换；主进程仍负责最终 setPosition。
  // 用 window.screen 的 avail* 作近似（当前显示器的可用区，DIP）。
  const SNAP_DISTANCE = 24; // DIP，须与 constants.EDGE_SNAP_DISTANCE 一致
  let snapFadeTimer = null;
  function updateSnapHint() {
    if (!capsuleIcon) return;
    const s = window.screen || {};
    const left = typeof s.availLeft === 'number' ? s.availLeft : 0;
    const top = typeof s.availTop === 'number' ? s.availTop : 0;
    const right = left + (typeof s.availWidth === 'number' ? s.availWidth : window.outerWidth);
    const bottom = top + (typeof s.availHeight === 'number' ? s.availHeight : window.outerHeight);
    const w = window.outerWidth || window.innerWidth;
    const h = window.outerHeight || window.innerHeight;
    const dist = {
      left: window.screenX - left,
      top: window.screenY - top,
      right: right - (window.screenX + w),
      bottom: bottom - (window.screenY + h),
    };
    let edge = null;
    let best = Infinity;
    for (const [k, d] of Object.entries(dist)) {
      if (d <= SNAP_DISTANCE && d < best) { best = d; edge = k; }
    }
    capsuleIcon.classList.toggle('capsule-snap-left', edge === 'left');
    capsuleIcon.classList.toggle('capsule-snap-right', edge === 'right');
    capsuleIcon.classList.toggle('capsule-snap-top', edge === 'top');
    capsuleIcon.classList.toggle('capsule-snap-bottom', edge === 'bottom');
  }
  function scheduleSnapFade() {
    if (snapFadeTimer) clearTimeout(snapFadeTimer);
    snapFadeTimer = setTimeout(() => {
      snapFadeTimer = null;
      if (capsuleIcon) {
        capsuleIcon.classList.remove('capsule-snap-left', 'capsule-snap-right',
          'capsule-snap-top', 'capsule-snap-bottom');
      }
    }, 180);
  }

  function attachDrag(handle) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let offsetX = 0;
    let offsetY = 0;
    let moved = false;

    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      // Never start a drag on an interactive child (close / collapse buttons):
      // their mousedown bubbles up here and would otherwise turn a click into
      // a drag (t13 #5/#6).
      if (e.target.closest('button, [role="button"], .panel-btn')) return;
      dragging = true;
      moved = false;
      startX = e.screenX;
      startY = e.screenY;
      // Cursor offset within the window content (clientX/clientY are CSS px ==
      // DIP, stable across displays). Main derives the absolute position from
      // screen.getCursorScreenPoint() - offset, so the window no longer jumps
      // when crossing displays with different scale factors (t14 #12).
      offsetX = e.clientX;
      offsetY = e.clientY;
      hud.dragStart({ offsetX, offsetY });
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      // The button may be released outside the window, where no mouseup is
      // delivered; without this the window keeps following the cursor forever
      // (t13 #4).
      if ((e.buttons & 1) === 0) {
        dragging = false;
        hud.dragEnd({ moved });
        scheduleSnapFade();
        return;
      }
      const dx = e.screenX - startX;
      const dy = e.screenY - startY;
      if (!moved && Math.hypot(dx, dy) > CLICK_THRESHOLD) moved = true;
      // Main positions the window from the cursor; the renderer only signals
      // "still dragging" (t14 #12).
      if (moved) {
        hud.dragMove({});
        updateSnapHint();
      }
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      // A click (not a drag) also acknowledges the unread dot. This is sent
      // on its own channel: expanding the panel stays main's job.
      if (!moved) hud.clearNotify();
      hud.dragEnd({ moved });
      scheduleSnapFade();
    });
  }

  // The panel header moves the window natively via -webkit-app-region: drag
  // (see hud.css), so only the capsule needs the manual drag implementation —
  // binding both to the same header produced double drags and phantom
  // dragStart on button clicks (t13 #5/#6).
  attachDrag(capsuleDrag);

  panelClose.addEventListener('click', () => hud.quit());
  panelCollapse.addEventListener('click', () => hud.collapse());

  // 收起动画握手：播完 collapse-out 后告诉主进程执行真正的缩窗。
  panelCard.addEventListener('animationend', (e) => {
    if (e.animationName === 'collapse-out') {
      // Keep .anim-collapse (fill-mode forwards, opacity 0) until the main
      // process resizes the window and the capsule state arrives. Removing it
      // here made the panel card pop back at full size for a frame, so the
      // 64x64 window briefly showed the panel's top-left corner.
      hud.collapseDone();
    } else if (e.animationName === 'expand-in') {
      panelCard.classList.remove('anim-expand');
      // t21 #3: re-measure after the transform is removed so the final rect is
      // exact (belt-and-suspenders for any frame where the measurement raced
      // the animation).
      reportWebBounds();
    }
  });

  hud.onCollapseAnim(() => playCollapse());

  // --- manual edge resize ---------------------------------------------------
  // Two invisible 8 DIP strips on the panel's left/right edges. Pressing on one
  // starts a resize session in main (which follows the cursor itself, since the
  // pointer may leave the window); releasing ends it. No hover behaviour: the
  // window must never grow on its own (user 2026-11-08).
  for (const side of ['left', 'right', 'top', 'bottom']) {
    const grip = document.createElement('div');
    grip.className = `edge-grip edge-grip-${side}`;
    grip.setAttribute('aria-hidden', 'true');
    let origin = null;
    grip.addEventListener('pointerdown', (e) => {
      if (!body.classList.contains('state-panel')) return;
      e.preventDefault();
      e.stopPropagation();
      try { grip.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      origin = { x: e.screenX, y: e.screenY };
      window.hud.resizeStart(side);
    });
    // Report pointer deltas (DIP) instead of letting main poll the cursor:
    // polling made the window grow without bound on real Windows (2026-11-10).
    grip.addEventListener('pointermove', (e) => {
      if (!origin) return;
      window.hud.resizeMove({ dx: e.screenX - origin.x, dy: e.screenY - origin.y });
    });
    const stop = (e) => {
      origin = null;
      try { grip.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      window.hud.resizeEnd();
    };
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);
    document.body.appendChild(grip);
  }

  // --- 命令面板（t35） -----------------------------------------------------
  // 主进程打开前会 web.detach() 让出 DOM 层；renderer 只渲染 {id,label}，
  // 真正的动作 handler 都在主进程（hud.paletteExec 发 id 回去）。
  panelCommand.addEventListener('click', () => hud.paletteOpen());

  // Right-click anywhere on the shell opens the same menu the capsule uses, so
  // "打开 DSH 桌面窗口 / Token 补充 / 检查更新 / 开机自启" are reachable from
  // the panel too (the embedded view has its own context menu, that is fine).
  document.addEventListener('contextmenu', (event) => {
    if (!hud.openMenu) return;
    event.preventDefault();
    hud.openMenu();
  });

  // ---- 0.7.0 R-9: macro manager (list + add/edit/delete, no restart) ----
  let macroBuiltin = [];
  let macroUser = [];
  let macroEditingId = '';
  let macroEditingCustom = false;

  function setMacroMsg(text) {
    if (macroMsg) macroMsg.textContent = text || '';
  }

  function updateMacroButtons() {
    // 删除 only makes sense for a macro the user owns.
    if (macroDelete) macroDelete.disabled = !macroEditingCustom;
  }

  function fillMacroForm(macro, custom = false, { keepMsg = false } = {}) {
    macroEditingId = macro ? macro.id : '';
    macroEditingCustom = !!macro && !!custom;
    if (macroLabel) macroLabel.value = macro ? macro.label : '';
    if (macroText) macroText.value = macro ? macro.text : '';
    if (!keepMsg) setMacroMsg('');
    updateMacroButtons();
  }

  function macroRow(m, isBuiltin) {
    const li = document.createElement('li');
    li.className = 'macro-row';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = m.label || m.id;
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = isBuiltin ? '内置' : '我的';
    li.appendChild(name);
    li.appendChild(tag);
    li.addEventListener('click', () => fillMacroForm(isBuiltin ? null : m, !isBuiltin));
    return li;
  }

  function renderMacroRows() {
    if (!macroList) return;
    macroList.textContent = '';
    macroBuiltin.forEach((m) => macroList.appendChild(macroRow(m, true)));
    macroUser.forEach((m) => macroList.appendChild(macroRow(m, false)));
    if (!macroBuiltin.length && !macroUser.length) {
      const li = document.createElement('li');
      li.className = 'macro-row';
      li.textContent = '还没有自定义宏';
      macroList.appendChild(li);
    }
  }

  function openMacroManager(payload) {
    const alreadyOpen = !!macroManager && !macroManager.hidden;
    const builtins = payload && (payload.builtins || payload.builtin);
    const users = payload && (payload.users || payload.user);
    macroBuiltin = Array.isArray(builtins) ? builtins : [];
    macroUser = Array.isArray(users) ? users : [];
    // Re-sending data after a save must not wipe the form the user is editing.
    if (!alreadyOpen) fillMacroForm(null);
    else updateMacroButtons();
    renderMacroRows();
    // Only one overlay at a time: opening the manager dismisses the palette.
    closePalette();
    if (macroManager) macroManager.hidden = false;
    if (macroLabel) macroLabel.focus();
  }

  function closeMacroManager() {
    if (macroManager) macroManager.hidden = true;
    fillMacroForm(null);
    setMacroMsg('');
  }

  // 0.9.3: release notes overlay — read-only card fed by the bundled JSON.
  function closeWhatsNew() {
    if (whatsNew) whatsNew.hidden = true;
    if (hud.whatsNewHide) hud.whatsNewHide();
  }

  function openWhatsNew(payload) {
    whatsNewPayload = payload || null;
    closeMacroManager();
    closePalette();
    if (!whatsNew) return;
    const p = payload || {};
    if (wnTitle) wnTitle.textContent = '更新公告 · v' + (p.version || '?');
    if (wnMeta) wnMeta.textContent = p.date ? '发布于 ' + p.date : '';
    if (wnSections) {
      wnSections.textContent = '';
      (p.sections || []).forEach((sec) => {
        const h = document.createElement('h4');
        h.textContent = sec.title || '';
        wnSections.appendChild(h);
        const ul = document.createElement('ul');
        (sec.items || []).forEach((it) => {
          const li = document.createElement('li');
          li.textContent = it;
          ul.appendChild(li);
        });
        wnSections.appendChild(ul);
      });
    }
    if (wnLink) wnLink.setAttribute('href', p.url || '#');
    whatsNew.hidden = false;
  }

  function copyWhatsNew() {
    const p = whatsNewPayload;
    if (!p) return;
    const lines = ['DSH HUD v' + (p.version || '') + (p.date ? ' (' + p.date + ')' : '')];
    (p.sections || []).forEach((sec) => {
      lines.push('', '【' + (sec.title || '') + '】');
      (sec.items || []).forEach((it) => lines.push('· ' + it));
    });
    const text = lines.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    if (wnCopy) wnCopy.textContent = '已复制';
    setTimeout(() => { if (wnCopy) wnCopy.textContent = '复制更新内容'; }, 1500);
  }

  // 新建 is the single create/save entry: empty form clears and focuses, a
  // filled form saves (updating the selected custom macro when one is open).
  function saveMacroFromForm() {
    const label = macroLabel ? macroLabel.value.trim() : '';
    const text = macroText ? macroText.value : '';
    if (!label) { setMacroMsg('标签不能为空'); if (macroLabel) macroLabel.focus(); return; }
    if (!text.trim()) { setMacroMsg('正文不能为空'); if (macroText) macroText.focus(); return; }
    setMacroMsg('保存中…');
    hud.macroSave({ id: macroEditingCustom ? macroEditingId : '', label, text });
  }

  function onMacroNewClick() {
    const label = macroLabel ? macroLabel.value.trim() : '';
    const text = macroText ? macroText.value.trim() : '';
    if (!label && !text) {
      fillMacroForm(null);
      if (macroLabel) macroLabel.focus();
      return;
    }
    saveMacroFromForm();
  }

  if (macroForm) {
    macroForm.addEventListener('submit', (e) => {
      e.preventDefault();
      saveMacroFromForm();
    });
  }
  if (macroClose) macroClose.addEventListener('click', () => hud.macroHide());
  if (macroNew) macroNew.addEventListener('click', onMacroNewClick);
  // Delete is destructive: first click arms a confirmation, second click
  // within 3 s deletes. Any other action disarms it.
  let macroDeleteArmedUntil = 0;
  let macroDeleteTimer = null;
  function disarmMacroDelete() {
    macroDeleteArmedUntil = 0;
    if (macroDeleteTimer) { clearTimeout(macroDeleteTimer); macroDeleteTimer = null; }
    if (macroDelete) macroDelete.textContent = '删除';
  }
  if (macroDelete) {
    macroDelete.addEventListener('click', () => {
      if (!macroEditingCustom || !macroEditingId) return;
      if (Date.now() > macroDeleteArmedUntil) {
        macroDeleteArmedUntil = Date.now() + 3000;
        macroDelete.textContent = '确认删除';
        setMacroMsg('再点一次删除「' + (macroLabel ? macroLabel.value.trim() : '') + '」，3 秒后取消');
        macroDeleteTimer = setTimeout(() => { disarmMacroDelete(); setMacroMsg(''); }, 3000);
        return;
      }
      disarmMacroDelete();
      const id = macroEditingId;
      hud.macroDelete(id);
      fillMacroForm(null);
      setMacroMsg('已删除');
    });
  }
  // Esc closes the macro manager overlay (it swallows the key so the palette
  // handler below never sees it).
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !macroManager || macroManager.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    closeMacroManager();
    if (hud.macroHide) hud.macroHide();
  }, true);
  hud.onMacroData((payload) => openMacroManager(payload));
  hud.onMacroClose(() => closeMacroManager());
  hud.onWhatsNew((payload) => openWhatsNew(payload));
  hud.onWhatsNewClose(() => { if (whatsNew) whatsNew.hidden = true; });
  if (wnClose) wnClose.addEventListener('click', () => closeWhatsNew());
  if (wnCopy) wnCopy.addEventListener('click', copyWhatsNew);
  if (wnLink) {
    wnLink.addEventListener('click', (e) => {
      e.preventDefault();
      const href = wnLink.getAttribute('href');
      if (href && href !== '#' && hud.openExternal) hud.openExternal(href);
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !whatsNew || whatsNew.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    closeWhatsNew();
  }, true);
  hud.onMacroSaved((payload) => {
    if (!payload) return;
    if (payload.ok) {
      disarmMacroDelete();
      if (payload.id) {
        const saved = macroUser.find((m) => m.id === payload.id);
        if (saved) fillMacroForm(saved, true, { keepMsg: true });
        else if (!payload.deleted) fillMacroForm(null);
      } else {
        fillMacroForm(null);
      }
      setMacroMsg(payload.deleted ? '已删除' : (payload.updated ? '已更新' : '已保存'));
    } else {
      setMacroMsg(payload.message || '保存失败');
    }
  });

  let paletteAll = [];       // 全部条目 [{id,label}]
  let paletteRendered = [];  // 当前过滤后 [{id,label}]
  let paletteSelected = 0;

  function renderPalette() {
    const q = (paletteInput.value || '').trim().toLowerCase();
    paletteRendered = paletteAll.filter((it) => (it.label || '').toLowerCase().includes(q));
    if (paletteList) paletteList.textContent = '';
    if (!paletteList) return;
    if (paletteRendered.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'palette-empty';
      empty.textContent = '无匹配命令';
      paletteList.appendChild(empty);
      return;
    }
    paletteSelected = Math.max(0, Math.min(paletteSelected, paletteRendered.length - 1));
    paletteRendered.forEach((it, i) => {
      const li = document.createElement('li');
      li.className = 'palette-item' + (i === paletteSelected ? ' selected' : '');
      li.textContent = it.label;
      li.addEventListener('click', () => {
        closePalette();
        hud.paletteExec(it.id);
      });
      paletteList.appendChild(li);
    });
  }

  function openPalette(payload) {
    // Palettes and the macro manager must never stack (user 2026-12-04: the
    // manager stayed behind the palette and looked stuck). Re-opening the
    // palette closes the manager first.
    closeMacroManager();
    paletteAll = (payload && Array.isArray(payload.items)) ? payload.items : [];
    paletteSelected = 0;
    if (palette) palette.hidden = false;
    if (paletteBackdrop) paletteBackdrop.hidden = false;
    if (paletteInput) paletteInput.value = '';
    renderPalette();
    if (paletteInput) paletteInput.focus();
  }

  function closePalette() {
    if (palette) palette.hidden = true;
    if (paletteBackdrop) paletteBackdrop.hidden = true;
    if (paletteInput) paletteInput.value = '';
    if (paletteList) paletteList.textContent = '';
    paletteAll = [];
    paletteRendered = [];
    paletteSelected = 0;
  }

  if (paletteInput) {
    paletteInput.addEventListener('input', renderPalette);
    paletteInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (paletteRendered.length) paletteSelected = (paletteSelected + 1) % paletteRendered.length;
        renderPalette();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (paletteRendered.length) paletteSelected = (paletteSelected - 1 + paletteRendered.length) % paletteRendered.length;
        renderPalette();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const sel = paletteRendered[paletteSelected];
        if (sel) {
          closePalette();
          hud.paletteExec(sel.id);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePalette();
        hud.paletteClose();
      }
    });
  }

  hud.onPaletteOpen((payload) => openPalette(payload));
  if (hud.onPaletteClose) hud.onPaletteClose(() => closePalette());

  hud.onTheme((theme) => {
    // Drive CSS variables via html[data-hud-theme="light"|"dark"] (t34). Absence
    // of the attribute = the dark default declared in :root, so an unreported
    // theme never flashes light.
    document.documentElement.dataset.hudTheme = theme === 'light' ? 'light' : 'dark';
  });

  let dotArmed = false;
  let fadeTimer = null;

  let paintedMode = null;
  hud.onState((state) => {
    if (panelCommand) panelCommand.classList.toggle('has-update', !!(state && state.pluginUpdate));
    // P-16: red glow right after a turn finishes, then a plain red dot until
    // the capsule is clicked.
    const capsuleRoot = document.getElementById('capsule');
    const capsuleDot = document.getElementById('capsule-dot');
    const alertPhase = state && state.alert ? state.alert.phase : 'idle';
    if (capsuleRoot) capsuleRoot.dataset.alert = alertPhase === 'glow' ? 'glow' : '';
    // A badge stays up for the whole unread period (user 2026-12-03): two turns
    // finishing one after the other used to blink the dot away and back (each
    // completion re-enters the glow phase). Once the dot has appeared it must
    // survive later glows until the unread state is actually cleared.
    if (capsuleDot) {
      if (alertPhase === 'idle') {
        dotArmed = false;
        capsuleDot.hidden = true;
      } else if (alertPhase === 'dot') {
        dotArmed = true;
        capsuleDot.hidden = false;
      } else {
        capsuleDot.hidden = !dotArmed;
      }
    }
    // 3-second fade-out after a run stops (user picked option C, 2026-12-05).
    // pending / running still win immediately; only the idle transition lingers.
    const applyStatusAttr = (pending, running) => {
      if (!capsuleRoot) return;
      if (fadeTimer) { clearTimeout(fadeTimer); fadeTimer = null; }
      if (pending) { capsuleRoot.dataset.status = 'pending'; return; }
      if (running) { capsuleRoot.dataset.status = 'running'; return; }
      const prev = capsuleRoot.dataset.status;
      if (prev === 'running' || prev === 'fading') {
        capsuleRoot.dataset.status = 'fading';
        fadeTimer = setTimeout(() => {
          fadeTimer = null;
          if (capsuleRoot && capsuleRoot.dataset.status === 'fading') capsuleRoot.dataset.status = '';
        }, 3000);
        return;
      }
      capsuleRoot.dataset.status = '';
    };

    // 0.6.0: a thin blue ring while any DSH turn is running. R-6: a pending
    // approval means the turn is blocked, so the band turns amber until the
    // user decides (red glow briefly overrides both).
    const pending = !!(state && state.pending);
    const running = !!(state && state.status && state.status.active > 0);
    // R-6: an unresolved approval blocks the turn, so amber replaces blue while
    // anything is waiting for the user. Red glow still wins for a moment.
    applyStatusAttr(pending, running);
    // R-8 角标：待确认数（琥珀，最高优先）→ 运行中会话数（蓝色，>1 才显示），
    // 单个运行会话已有蓝带，再挂数字只会添噪音。
    const countEl = document.getElementById('capsule-count');
    if (countEl) {
      const runningCount = (state && state.status && Number(state.status.active)) || 0;
      const pendingCount = (state && state.pending && Number(state.pending.count)) || 0;
      let n = 0;
      let kind = '';
      if (pendingCount > 0) {
        n = pendingCount;
        kind = 'pending';
      } else if (runningCount > 1) {
        n = runningCount;
        kind = 'running';
      }
      countEl.hidden = !(n > 0);
      countEl.textContent = n > 0 ? String(n) : '';
      if (kind) countEl.dataset.kind = kind;
      else delete countEl.dataset.kind;
    }
    setMode(state.mode);
    body.classList.toggle('opaque', !!state.opaque);
    if (state.mode !== paintedMode) {
      paintedMode = state.mode;
      // Two rAFs: the first lands the class change, the second guarantees the
      // browser has painted that frame before main clears the opacity hold.
      requestAnimationFrame(() => requestAnimationFrame(() => hud.painted()));
    }
  });
})();
