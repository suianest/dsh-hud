'use strict';

// ---------------------------------------------------------------------------
// HudWindow — owns the single frameless transparent window and its two-mode
// state machine (capsule <-> panel).
//
// Modes:
//   capsule  resident small pill, always-on-top, skipTaskbar, persists forever
//   panel    expanded 520x720 panel, transient; collapses on Esc / blur / hotkey
//
// The window is a single BrowserWindow that is programmatically resized with
// setContentSize() between the two sizes. Transparent windows cannot be
// user-resized (resizable:false) but CAN be resized programmatically.
//
// t5 additions over the skeleton:
//   - global hotkey toggle (src/hotkeys.js)
//   - focus policy: expand focuses the panel input; collapse returns focus to
//     the previously-focused OS window (hide() + showInactive())
//   - capsule edge snapping on drag release
//   - expand/collapse CSS animation (renderer-driven, with a main-side fallback)
//
// t6 additions:
//   - embeds the DSH Web UI via a WebContentsView (src/web-embed.js) over the
//     shell's #web-host region; detached in capsule mode, re-attached in panel
// ---------------------------------------------------------------------------

const { app, BrowserWindow, ipcMain, nativeTheme, screen, Menu, shell, clipboard, globalShortcut } = require('electron');
const { execFileSync, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const macros = require('./macros'); // 0.6.0 quick macros for the palette
const balance = require('./balance'); // 0.7.0 R-5 account balance under the palette
const { Toast } = require('./toast'); // R-6 in-app fallback card
const { captureSelection, buildAskPrompt, readSelectionViaIpc } = require('./selection'); // R-7 picked-text hotkey
const releaseNotes = require('./release-notes.json'); // 0.9.3 update announcement shipped with the asar

const {
  PANEL,
  PANEL_WIDE,
  CAPSULE,
  SHELL_INSET,
  CLAMP_MARGIN,
  EDGE_SNAP_DISTANCE,
  COLLAPSE_FORCE_TIMEOUT_MS,
} = require('./constants');
const { load: loadState, save: saveState } = require('./window-state');
const { createHotkeyController } = require('./hotkeys');
const WebEmbed = require('./web-embed');
const autostart = require('./autostart');
const { loadConfig } = require('./config');
const { menuItems: extensionMenuItems } = require('./extensions');
const notify = require('./notify');

// Where the capsule's「Token 补充」sends the user (DeepSeek usage/top-up page).
const TOKEN_TOPUP_URL = 'https://platform.deepseek.com/usage';

// Opt-in geometry/focus diagnostics (DSH_HUD_DIAG_LOG=<file>). Every relevant
// window event appends one line, which is how we chase "the window grew by
// itself" / "the panel collapsed on blur" without attaching a debugger.
const DIAG_LOG = process.env.DSH_HUD_DIAG_LOG || '';
function diag(msg) {
  if (!DIAG_LOG) return;
  try {
    fs.appendFileSync(DIAG_LOG, `${new Date().toISOString()} ${msg}\n`);
  } catch (_) { /* best effort */ }
}

// "0.5.6" > "0.5.5"; pre-release suffixes compare as their numeric prefix.
function isNewerVersion(candidate, current) {
  const parse = (v) => String(v || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

class HudWindow {
  constructor() {
    // Portable config (t26): env DSH_HUD_* -> config.local.json -> detect ->
    // defaults. app.getAppPath() may be absent in the unit-test stub, so guard.
    let appPath = null;
    try { if (typeof app.getAppPath === 'function') appPath = app.getAppPath(); } catch { /* keep null */ }
    this.config = loadConfig({ appPath }).config;

    this.win = null;
    this.mode = 'capsule';
    this.state = loadState();
    this.dragSession = null; // { offsetX, offsetY } while a drag is in flight
    this.hotkey = null; // hotkey controller (src/hotkeys.js)
    this._animatingOut = false; // true while the panel plays its collapse animation
    this._collapseTimer = null; // fallback timer for the collapse animation
    this._revealPending = false; // capsule<->panel switch is waiting for a paint
    this._revealTimer = null; // fallback timer for the paint handshake
    this.web = null; // WebEmbed (embedded DSH Web UI, t6)
    this._deferredReloadTimer = null; // P-15-2: pending nudge reload
    this._webBounds = null; // last #web-host rect from the shell renderer
    this._rightbarOpen = false; // DSH page's right column is expanded
    this._rightbarCooldownUntil = 0; // ignore self-induced reports right after a resize
    this._resizeSession = null;       // press-and-drag edge resize
    this._webLoaded = false; // true once the web view has been asked to load
    this._paletteOpen = false; // command palette overlay is visible (t35)
    this._panelUserSize = null; // last panel size the user dragged to (t38 B1)
    this._paletteItems = null; // Map<id, run()> for the open palette (t35)
    this._pluginUpdate = null; // {current, latest} from the host plugin (P-14 A)
    this._notifyFile = notify.stateFilePath(); // P-16 unread/glow state
    this._notify = notify.loadNotifyFile(this._notifyFile);
    this._notifyTimer = null; // re-emits once the 15s glow expires
    this._macros = macros.loadMacros(this._macroLoadFile()); // 0.6.0 quick macros
    this._status = { active: 0 }; // 0.6.0 running-turn indicator (status ring)
    this._pending = { active: false, sessionId: null, detail: '', count: 0 }; // R-6 waiting-for-approval
    this._lastPendingToastAt = 0;
    this._toast = null; // R-6 in-app fallback card
    this._balance = null; // 0.7.0 R-5 formatted text (null = unknown)
    this._balanceHint = ''; // 0.7.0 R-5: hint when no balance is configured
    this._balanceDetail = ''; // 0.8.0: 赠送/充值 breakdown for the toast
    this._balanceCache = balance.createBalanceCache(); // 60s ttl
    this._macroManagerOpen = false; // 0.7.0 R-9 overlay state
    this._whatsNewOpen = false; // 0.9.3 release-notes overlay
  }

  // True when transparent mode is active. DSH_HUD_OPAQUE=1 forces the opaque
  // fallback for GPUs/RDP where transparent windows render as a black box.
  isTransparent() {
    return process.env.DSH_HUD_OPAQUE !== '1';
  }

  // DSH_HUD_NO_ANIM=1 disables the expand/collapse animation (snap switch).
  animationsEnabled() {
    return process.env.DSH_HUD_NO_ANIM !== '1';
  }

  create() {
    const transparent = this.isTransparent();
    const win = new BrowserWindow({
      width: CAPSULE.width,
      height: CAPSULE.height,
      useContentSize: true, // width/height refer to the web page (exact 520 content area)
      frame: false,
      transparent,
      backgroundColor: transparent ? '#00000000' : '#161a2b',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false, // transparent windows get no native shadow; CSS shadow instead
      // Drop WS_THICKFRAME: with a frameless window Windows still reserved a
      // 2px resize border, so every setBounds/setPosition round-tripped through
      // the frame and the content area drifted to 522x722 (t13 #7).
      thickFrame: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        // The renderer runs with the OS sandbox disabled (electron is launched
        // with --no-sandbox) — see README-ENV.md. Keep webPreferences.sandbox in
        // sync with that launch flag.
        sandbox: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });

    // 'screen-saver' level keeps the HUD above fullscreen apps too.
    win.setAlwaysOnTop(true, 'screen-saver');

    // 诊断（临时）：任何把窗口显示出来的调用都记一条 + 调用方，用于排查
    // 「窗口自己弹出」。正式修复后删掉。
    for (const name of ['show', 'showInactive', 'focus', 'moveTop', 'setAlwaysOnTop']) {
      if (typeof win[name] !== 'function') continue;
      const orig = win[name].bind(win);
      win[name] = (...args) => {
        return orig(...args);
      };
    }

    this.win = win;
    this.web = new WebEmbed(win);
    this.web.create(); // create the view + wire its load/error events (no attach yet)
    this.web.log = (msg) => this._log(msg); // surface web lifecycle in hud.log
    this.web.onEscape = () => this.collapse(); // Esc inside the embedded UI collapses
    this.web.onTheme = (theme) => this._pushTheme(theme); // page theme -> shell colors (t34)
    this.web.onCommand = () => this._togglePalette(); // Ctrl+K inside the embedded UI (t35)
    this._theme = this._loadTheme(); // cached theme from a previous launch
    this._wireEvents();
    return win;
  }

  load() {
    // Load the local shell (capsule + panel chrome + #web-host placeholder).
    // The DSH Web UI itself is embedded via the WebContentsView (src/web-embed.js).
    // Paint the cached theme as soon as the shell DOM is ready (before the web
    // view reports), so a light-theme user never sees a dark flash on relaunch.
    this.win.webContents.once('did-finish-load', () => {
      if (this._theme) this._pushTheme(this._theme);
    });
    return this.win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  }

  // Register the global hotkey (must be after app 'ready'). Returns true when
  // the accelerator registered successfully.
  setupHotkey() {
    this.hotkey = createHotkeyController();
    const ok = this.hotkey.register(() => this.toggle());
    if (ok) {
      console.log(`[hud] 全局热键已注册: ${this.hotkey.accelerator}（切换胶囊/面板）`);
    }
    // R-7: 选中即问（默认 Ctrl+Alt+Q，可用 DSH_HUD_SELECTION_HOTKEY 覆盖）。
    this.selectionHotkey = null;
    const selAccel = String(process.env.DSH_HUD_SELECTION_HOTKEY || 'Control+Alt+Q').trim();
    if (selAccel) {
      try {
        const okSel = globalShortcut.register(selAccel, () => { void this.askSelection(); });
        if (okSel) this.selectionHotkey = selAccel;
        this._log(`selection hotkey: ${selAccel} register=${okSel ? 'ok' : 'failed'} (globalShortcut.isRegistered=${globalShortcut.isRegistered(selAccel)})`);
      } catch (err) {
        this._log(`selection hotkey: ${selAccel} exception ${err && err.message}`);
      }
    }
    return ok;
  }

  // R-7: 抓前台应用的选中文字，写进剪贴板并粘到面板输入框。
  // 面板本身在前台时不模拟 Ctrl+C（那会复制到我们自己的 UI），直接用剪贴板。
  async askSelection() {
    this._log('selection: hotkey fired');
    let text = '';
    try {
      const mine = this.win && !this.win.isDestroyed() && this.win.isFocused();
      if (mine || this.mode === 'panel') {
        const raw = clipboard.readText();
        const v = raw && typeof raw.then === 'function' ? await raw : raw;
        this._log(`selection: clipboard branch (type ${typeof raw})`);
        text = String(v || '');
      } else {
        let res = await captureSelection();
        if (!res.ok) {
          this._log(`selection: capture failed (${res.reason})`);
          const viaIpc = await readSelectionViaIpc({ ipcDir: this._ipcDir() });
          if (viaIpc.ok) {
            text = viaIpc.text;
            res = viaIpc;
            this._log('selection: captured via ipc');
          } else {
            this._log(`selection: ipc capture failed (${viaIpc.reason})`);
            // 兜底：用户可能已经手动 Ctrl+C。读剪贴板（排除我们自己的哨兵）。
            try {
              const raw2 = clipboard.readText();
              const v2 = raw2 && typeof raw2.then === 'function' ? await raw2 : raw2;
              const s2 = String(v2 || '');
              if (s2 && !/^__dsh_hud_sel__/.test(s2)) {
                text = s2;
                this._log(`selection: clipboard fallback len=${s2.length}`);
              } else {
                text = '';
              }
            } catch {
              text = '';
            }
          }
        } else {
          text = res.text;
        }
      }
    } catch (err) {
      this._log(`selection: capture error ${err && err.message}`);
    }
    this._log(`selection: resolved type=${typeof text} len=${String(text || '').length}`);
    text = String(text || '').trim();
    if (!text) {
      this._log('selection: nothing selected');
      this._showCard('DSH 助手 · 选中即问', '没读到选中文字：先在其它应用里选中，再按热键。');
      return false;
    }
    const prompt = buildAskPrompt(text);
    try { clipboard.writeText(prompt); } catch { /* clipboard busy */ }
    if (this.mode !== 'panel') this.showPanel({ focus: true });
    const wc = this.web && this.web.view && this.web.view.webContents;
    setTimeout(() => {
      try {
        if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
        wc.focus();
        wc.paste();
        this._log(`selection: pasted ${text.length} chars`);
      } catch (err) {
        this._log(`selection: paste failed ${err && err.message}`);
      }
    }, 400);
    return true;
  }

  _showCard(title, body) {
    try {
      if (!this._toast) this._toast = new Toast({ log: (m) => this._log(m) });
      this._toast.show({ title, body, onOpen: () => this.showPanel() });
    } catch (err) {
      this._log(`card failed: ${err && err.message}`);
    }
  }

  // ---- state machine ----

  showCapsule({ releaseFocus = true } = {}) {
    const wasPanel = this.mode === 'panel';
    this.mode = 'capsule'; // set FIRST so the blur handler won't re-enter
    const pos = this._capsulePosition();
    // 面板→胶囊：窗口尺寸先变、内容还是面板布局，会闪一帧面板（2026-11-16）。
    // 先清零不透明度，等 renderer 画出胶囊那一帧再显示。
    if (wasPanel) this._holdReveal();

    if (wasPanel && releaseFocus) {
      // 焦点策略(收起)：hide() 让 Windows 把前台焦点还给 Z 序里的上一个
      // 窗口，再 showInactive() 显示胶囊且不抢焦点。
      this.win.hide();
      this._applyBounds(pos, CAPSULE);
      this.win.showInactive();
    } else {
      this._applyBounds(pos, CAPSULE);
      // showInactive(): make it visible without stealing focus (resident pill).
      if (!this.win.isVisible()) this.win.showInactive();
    }

    this._hideWeb();
    this._emitState();
    if (wasPanel) this._armReveal();
  }

  showPanel(options = {}) {

    if (this._pending && this._pending.active) this.setPending({ active: false, sessionId: this._pending.sessionId });    const wantFocus = options.focus !== false;
    diag(`showPanel enter mode=${this.mode} visible=${!!this.win && this.win.isVisible()} focus=${wantFocus}`);
    // 重拉守卫（D4）：面板已展开且可见时，重复 showPanel 只做聚焦，不重排/
    // 不重挂载 WebContentsView，避免插件反复 re-launch 时反复抢焦点。
    if (
      this.mode === 'panel' &&
      this.win &&
      !this.win.isDestroyed() &&
      this.win.isVisible()
    ) {
      // 面板已经开着时不再抢前台：只有显式要求（控制消息 / 用户点击）
      // 才 focus。宏复制走 focus:false，避免把用户正在打字的 DSH 顶掉。
      if (wantFocus) {
        diag('showPanel guard -> focus()');
        this.win.focus();
        if (this.web) this.web.focus();
      }
      this._emitState();
      return;
    }
    const expanding = this.mode !== 'panel';
    this.mode = 'panel';
    // 打开面板就等于「看到了」，把还在发光/红点的完成提醒清掉（user 2026-12-01）。
    this.clearNotify('panel-open');
    const pos = this._panelPosition(this._panelSize());
    // 胶囊→面板：窗口先放大，胶囊 DOM 在新尺寸下会错位一帧（用户 2026-11-16）。
    // Always hide before the resize: the window may still be showing the
    // capsule layout, and resizing first paints it in the new geometry for a
    // frame (left-top whale residue, user 2026-12-01).
    // 用户 2026-12-01：展开时只压透明度（不 hide 窗口），手感更好，
    // 也保留了「渲染层画好再显示」的防残影效果。
    // P-18: always hide during the expand so a stale capsule frame can never
    // be composited into the bigger window (user 2026-12-03 repeated reports).
    if (expanding) this._holdReveal(true);
    // P-18: emit the panel state before resizing. On the first expand after an
    // update the renderer may not have switched layouts yet; resizing first
    // paints the capsule icon scaled up to the whole window for one frame.
    if (expanding) {
      this._refreshBalance(false);
      this._emitState();
    }
    this._applyBounds(pos, this._panelSize());
    // 展开时窗口保持隐藏/零不透明，等 renderer 画出面板首帧（hud:painted）
    // 再由 _reveal() 显示，避免旧胶囊布局在新几何下被合成一帧（2026-12-06 位移）。
    this._revealFocusOnShow = wantFocus;
    if (expanding) {
      // 立即以 opacity 0 显示：让 DWM/合成器用新尺寸持续出新帧，
      // 避免隐藏在 _reveal() 里 show() 时贴回旧快照（用户 2026-12-06 残影）。
      try { this.win.showInactive(); } catch { /* not supported */ }
      this._revealWasHidden = false;
    } else {
      this.win.show();
    }
    if (!expanding) this.win.focus();
    // 焦点策略(展开)：聚焦窗口；renderer 收到 state=panel 后上报 #web-host
    // 边界，主进程据此定位 WebContentsView。
    this._showWeb();
    // The view owns the composer: without this the window has OS focus but the
    // WebContentsView does not, so the first keystroke after a hotkey expand
    // went nowhere (t13 #9).
    if (this.web) this.web.focus();
    this._emitState();
    if (expanding) this._armReveal();
  }

  // --- reveal handshake (anti-flash across capsule/panel switches) ----------
  // The window is resized before the renderer has repainted, so for one frame
  // the old layout is shown in the new geometry. Hiding the window content for
  // that single frame removes the glitch. The renderer acks with hud:painted
  // after two rAFs; a timer is the fallback if the ack never arrives.
  _holdReveal(forceHide = false) {
    if (!this.win || this.win.isDestroyed()) return;
    this._revealPending = true;
    // On the very first expand after launch setOpacity(0) is not always applied
    // before the resize, so the stale capsule paints in the new geometry for a
    // frame (user 2026-12-01). Hiding the window outright removes that frame.
    if (forceHide && this.win.isVisible()) {
      this._revealWasHidden = true;
      try { this.win.hide(); } catch { /* not supported */ }
    }
    try { this.win.setOpacity(0); } catch { /* not supported */ }
  }

  _armReveal() {
    if (!this._revealPending) return;
    if (this._revealTimer) clearTimeout(this._revealTimer);
    this._revealTimer = setTimeout(() => this._reveal(), REVEAL_FALLBACK_MS);
  }

  _reveal() {
    if (this._revealTimer) {
      clearTimeout(this._revealTimer);
      this._revealTimer = null;
    }
    if (!this._revealPending) return;
    this._revealPending = false;
    if (this.win && !this.win.isDestroyed()) {
      if (this._revealWasHidden || (typeof this.win.isVisible === 'function' && !this.win.isVisible())) {
        this._revealWasHidden = false;
        try { this.win.showInactive(); } catch { /* not supported */ }
      }
      try { this.win.setOpacity(1); } catch { /* not supported */ }
      if (this.mode === 'panel' && this._revealFocusOnShow) {
        this._revealFocusOnShow = false;
        try { this.win.focus(); } catch { /* not supported */ }
        try { if (this.web) this.web.focus(); } catch { /* not supported */ }
      }
    }
  }

  // --- press-and-drag edge resize -------------------------------------------
  // The panel is narrower than the DSH toolbar, so some header actions are
  // clipped. Hovering must NOT widen anything (it felt uncontrollable), so the
  // width only changes while the user holds the mouse button on the panel edge
  // and drags outward (user 2026-11-08).
  _beginEdgeResize(side) {
    if (!this.win || this.win.isDestroyed() || this.mode !== 'panel') return;
    this._endEdgeResize(true);
    const b = this.win.getBounds();
    const cursor = screen.getCursorScreenPoint();
    const work = screen.getDisplayNearestPoint({ x: cursor.x, y: cursor.y }).workArea;
    const normalised = ['left', 'right', 'top', 'bottom'].includes(side) ? side : 'right';
    this._resizeSession = {
      side: normalised,
      vertical: normalised === 'top' || normalised === 'bottom',
      startX: b.x,
      startY: b.y,
      startWidth: b.width,
      startHeight: b.height,
      work,
    };
    diag(`edge resize start ${normalised} ${b.width}x${b.height}`);
  }

  // Applied from renderer-reported pointer deltas (DIP) rather than by polling
  // the global cursor: polling grew the window without bound on real Windows
  // (user 2026-11-10), because every tick re-applied a delta computed against
  // a moving window. Deltas only change when the mouse actually moves.
  _applyEdgeResize(dx, dy) {
    const s = this._resizeSession;
    if (!s || !this.win || this.win.isDestroyed() || this.mode !== 'panel') {
      this._endEdgeResize(true);
      return;
    }
    const work = s.work;
    const minW = PANEL.width;
    const minH = 420;
    const maxW = Math.min(work.width, 1400);
    const maxH = work.height;

    let x = s.startX;
    let y = s.startY;
    let width = s.startWidth;
    let height = s.startHeight;

    if (s.vertical) {
      const delta = Math.round(s.side === 'bottom' ? dy : -dy);
      height = Math.max(minH, Math.min(maxH, s.startHeight + delta));
      y = s.side === 'bottom' ? s.startY : s.startY + s.startHeight - height;
      // Cross axis comes from the session snapshot, never from getBounds():
      // reading back let Windows' invisible frame add a pixel on every
      // setBounds, so holding still crept 1px per event (user 2026-11-10).
      width = s.startWidth;
      x = s.startX;
    } else {
      const delta = Math.round(s.side === 'right' ? dx : -dx);
      width = Math.max(minW, Math.min(maxW, s.startWidth + delta));
      x = s.side === 'right' ? s.startX : s.startX + s.startWidth - width;
      height = s.startHeight;
      y = s.startY;
    }

    x = Math.max(work.x, Math.min(x, work.x + work.width - width));
    y = Math.max(work.y, Math.min(y, work.y + work.height - height));
    const cur = this.win.getBounds();
    if (cur.x === x && cur.y === y && cur.width === width && cur.height === height) return;
    if (process.env.DSH_HUD_DEBUG) {
      diag(`edge resize move ${s.side} dx=${dx} dy=${dy} ${cur.width}x${cur.height} -> ${width}x${height}`);
    }
    this.win.setBounds({ x, y, width, height });
    // Remember it immediately too: a drag can start before the pointer is
    // released, and that path must already know the resized size (t38 B1).
    this._panelUserSize = { width, height };
  }

  _endEdgeResize(silent) {
    if (this._resizeTimer) {
      clearInterval(this._resizeTimer);
      this._resizeTimer = null;
    }
    if (this._resizeSession && !silent && this.win && !this.win.isDestroyed()) {
      const b = this.win.getBounds();
      this._panelUserSize = { width: b.width, height: b.height };
      diag(`edge resize end ${b.width}x${b.height} (remembered)`);
    }
    this._resizeSession = null;
  }

  // Size the expanded panel for the embedded page's current layout: the DSH
  // right sidebar is an inline column, so opening it wants ~380 DIP more width
  // instead of an overlay drawer (user 2026-11-08).
  _panelSize() {
    // A size the user dragged to wins over the presets: otherwise collapsing
    // and re-expanding silently reverted the window to 520x720 (t38 B1).
    if (this._panelUserSize) return this._panelUserSize;
    return this._rightbarOpen ? PANEL_WIDE : PANEL;
  }

  // Called from the WebContentsView preload when the page's right column opens
  // or closes. Growing keeps the LEFT edge fixed (expands outward to the
  // right); if the display edge is in the way the rectangle is clamped back
  // on-screen instead of being pushed off.
  setRightbar(open) {
    const next = !!open;
    if (this._rightbarOpen === next) return;
    this._rightbarOpen = next;
    diag(`rightbar=${next}`);
    if (this.mode !== 'panel' || !this.win || this.win.isDestroyed()) return;
    const size = this._panelSize();
    this._rightbarCooldownUntil = Date.now() + 1500;
    const [cw, ch] = this.win.getContentSize();
    const b = this.win.getBounds();
    const wa = this._workAreaForPoint(b.x + 24, b.y + 24);
    const clamped = this._clamp({ x: b.x, y: b.y, width: size.width, height: size.height }, wa);
    this._applyBounds({ x: clamped.x, y: clamped.y }, size);
    void cw;
    void ch;
  }

  // Focus the HUD only if it is already visible (D4: second-instance must NOT
  // force the panel open). Visible -> raise/focus; not visible -> no-op.
  focusIfVisible() {
    if (!this.win || this.win.isDestroyed()) return;
    diag(`focusIfVisible visible=${this.win.isVisible()} mode=${this.mode}`);
    if (!this.win.isVisible()) return; // 不可见则不弹面板
    this.win.focus();
    if (this.mode === 'panel' && this.web) this.web.focus();
  }

  // 重新读取 discovery.json，用新鲜 tokenUrl 重铸 auth cookie（服务端 303 会
  // 跳回 clean URL，此后按 cookie 鉴权）；失败路径由 WebEmbed 的 did-fail-load /
  // 401 webRequest 兜底，停在自绘错误页（D3）。
  reloadWeb() {
    if (this.web) this.web.reload({ forceToken: true });
  }

  // P-15-2: the plugin nudges 'reload' after a DSH restart. If the view is in
  // the middle of a 401 -> error page -> token retry sequence, reloading now
  // aborts that navigation (ERR_ABORTED) and the panel stays blank ~8-15 s.
  // Wait for the in-flight navigation to settle (max ~3 s), then reload.
  reloadWebDeferred(reason = 'reload') {
    if (!this.web) return;
    if (this._deferredReloadTimer) {
      clearTimeout(this._deferredReloadTimer);
      this._deferredReloadTimer = null;
    }
    const attempt = (tries) => {
      this._deferredReloadTimer = null;
      if (!this.web) return;
      if (this.web.isLoading && this.web.isLoading()) {
        if (tries >= 12) {
          this._log(`deferred reload gave up waiting (${reason}); forcing reload`);
          this.web.reload({ forceToken: true });
          return;
        }
        if (tries === 0) this._log(`deferred reload: navigation in flight (${reason})`);
        this._deferredReloadTimer = setTimeout(() => attempt(tries + 1), 250);
        return;
      }
      this._log(`deferred reload: view idle, reloading (${reason})`);
      this.web.reload({ forceToken: true });
    };
    attempt(0);
  }

  // Persist the current position then exit. The context-menu 关闭项 and the
  // panel × button both route here so a quit never loses the last position.
  quit() {
    if (this.win && !this.win.isDestroyed()) {
      const [x, y] = this.win.getPosition();
      if (this.mode === 'capsule') this.state.capsule = { x, y };
      else this.state.panel = { x, y };
      saveState(this.state, { immediate: true });
    }
    app.quit();
  }

  // 右键菜单模板（可扩展）。数组 + separator 分组；后续加项时往数组里追加
  // 条目即可，无需改动 popup 逻辑。
  //
  // 「关闭 DSH 浮窗」已移除：胶囊和面板是点击联动的（点图标展开、图标随
  // 之隐藏），面板右上角自带 — 收起 / × 退出，右键里再放一个关闭项既重复
  // 又容易误触。
  buildContextMenu() {
    return [
      {
        label: '打开 DSH 桌面窗口',
        click: () => {
          this._log('menu: "打开 DSH 桌面窗口" clicked');
          try {
            this._openDshDesktop();
          } catch (err) {
            this._log('menu handler threw: ' + (err && err.message));
            console.error('[hud] open DSH desktop threw:', err);
          }
        },
      },
      {
        label: '打开 DSH 浮窗',
        click: () => {
          this._log('menu: "打开 DSH 浮窗" clicked');
          this.showPanel();
        },
      },
      {
        // 用户 2026-11-08：余额用尽时一键去充值页（系统浏览器打开）。
        label: 'Token 补充',
        click: () => {
          this._log('menu: "Token 补充" clicked');
          // Opened in-app: handing the URL to the system browser fails when an
          // elevated browser instance already exists (Windows refuses the
          // cross-integrity hand-off), and that is not something a floating
          // widget can fix. A dedicated window always works and keeps the user
          // in the capsule's context.
          this._openTokenWindow();
        },
      },
      {
        // P-09: in-app update, MVP scope (app.asar only, ~0.5 MB).
        label: '检查更新',
        click: () => {
          this._log('menu: "检查更新" clicked');
          this._checkUpdate().catch((err) => this._log('update check threw: ' + (err && err.message)));
        },
      },
      { type: 'separator' },
      {
        // 用户 2026-11-08：胶囊不再有 hover 关闭按钮，退出统一收进右键菜单。
        label: '退出 DSH 浮窗',
        click: () => {
          this._log('menu: "退出 DSH 浮窗" clicked');
          try {
            this.quit();
          } catch (err) {
            this._log('quit threw: ' + (err && err.message));
            console.error('[hud] quit threw:', err);
          }
        },
      },
      {
        label: '开机自启',
        type: 'checkbox',
        checked: autostart.isEnabled(),
        click: (item) => autostart.setEnabled(item.checked),
      },
      ...this._extensionMenuEntries(),
    ];
  }

  // 扩展点 1：其它模块 registerMenuItem 注册的条目追加在内置菜单之后。
  // 每个 click 都包一层 try/catch，避免第三方条目抛错把整个菜单搞挂。
  _extensionMenuEntries() {
    const ctx = { hud: this };
    return extensionMenuItems(ctx).map((item) => {
      if (!item.click) return item;
      const original = item.click;
      return {
        ...item,
        click: (...args) => {
          try {
            this._log('extension menu: ' + item.label);
            return original(ctx, ...args);
          } catch (err) {
            this._log('extension menu threw: ' + (err && err.message));
            console.error('[hud] extension menu item failed:', err);
            return undefined;
          }
        },
      };
    });
  }

  // Append a line to <userData>/hud.log. The menu lives in the main process, so
  // its failures are invisible in the renderer console; this file is the only
  // way to see whether a click reached us when the app was started by the user.
  // A plain window (native frame, so it can be moved/closed normally) that
  // shows the DeepSeek usage/top-up page. Reuses one window: a second click
  // raises the existing one instead of stacking new copies.
  /**
   * P-09: check the static manifest, then download + stage the new asar and
   * hand it to `updater.cjs` (a real Node process) right before quitting.
   */
  async _checkUpdate() {
    const { dialog } = require('electron');
    const updater = require('./updater');
    const current = app.getVersion();
    this._log('update: checking (current ' + current + ')');
    // Test-only override: point the updater at a local manifest so the
    // "check update -> show notes" path can be exercised without a real
    // release. Not documented in the user-facing guide; ignores when empty.
    const manifestOverride = (process.env.DSH_HUD_MANIFEST_URL || '').trim();
    if (manifestOverride) this._log('update: manifest override ' + manifestOverride);
    const r = await updater.checkForUpdate({
      current,
      manifestUrl: manifestOverride || undefined,
    });
    if (r.status === 'up-to-date') {
      this._log('update: up to date (' + current + ')');
      await dialog.showMessageBox(this.win, {
        type: 'info',
        message: '已是最新版本',
        detail: '当前版本 v' + current,
        buttons: ['好'],
      });
      return;
    }
    if (r.status === 'error') {
      this._log('update: check failed: ' + r.error);
      await dialog.showMessageBox(this.win, {
        type: 'error',
        message: '检查更新失败',
        detail: String(r.error || ''),
        buttons: ['好'],
      });
      return;
    }
    const ask = await dialog.showMessageBox(this.win, {
      type: 'question',
      message: '发现新版本 v' + r.latest,
      detail: (r.notes ? r.notes + '\n\n' : '') + '只需下载约 0.5 MB 的界面包，重启后生效。',
      buttons: ['下载并重启', '稍后'],
      defaultId: 0,
      cancelId: 1,
    });
    if (ask.response !== 0) return;

    const staged = await updater.downloadUpdate(r, { destDir: path.join(app.getPath('userData'), 'update') });
    this._log('update: staged ' + staged.staged + ' (' + staged.size + ' B)');
    const pendingFile = path.join(app.getPath('userData'), 'update-pending.json');
    updater.writePending({
      pendingFile,
      staged: staged.staged,
      version: r.latest,
      exe: process.execPath,
      args: process.argv.slice(1),
      asar: path.join(process.resourcesPath, 'app.asar'),
    });
    const helper = app.isPackaged
      ? path.join(process.resourcesPath, 'updater.cjs')
      : path.join(__dirname, '..', 'updater.cjs');
    try {
      spawn(process.execPath, [helper, pendingFile], {
        detached: true,
        stdio: 'ignore',
        cwd: path.dirname(helper),
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }).unref();
      this._log('update: helper spawned');
    } catch (err) {
      this._log('update: helper spawn failed: ' + (err && err.message));
      return;
    }
    app.quit();
  }

  // 0.9.3: bundled release notes rendered as a read-only card in the panel.
  _whatsNewPayload() {
    const n = releaseNotes || {};
    return {
      version: n.version || '',
      date: n.date || '',
      url: n.url || '',
      sections: Array.isArray(n.sections) ? n.sections : [],
    };
  }

  _openWhatsNew() {
    this._log('palette: whats-new (v' + ((releaseNotes && releaseNotes.version) || '?') + ')');
    const reveal = () => {
      if (!this.win || this.win.isDestroyed()) return;
      // The embedded DSH page is a native WebContentsView stacked above the
      // shell DOM; without detaching it the read-only card is rendered but
      // invisible (the view paints over it). Same trick as the macro manager.
      if (this.web) this.web.detach();
      this._whatsNewOpen = true;
      try {
        this.win.webContents.send('hud:whats-new', this._whatsNewPayload());
        this._log('whats-new: open');
      } catch (err) {
        this._log('whats-new: send failed: ' + (err && err.message));
      }
    };
    if (this.mode !== 'panel') {
      this.showPanel({ focus: true });
      // Paint handshake keeps the panel hidden until the first frame lands;
      // 260 ms covers the no-motion reveal plus IPC round-trip.
      setTimeout(reveal, 260);
      return;
    }
    reveal();
  }

  _closeWhatsNew() {
    if (!this._whatsNewOpen) return;
    this._whatsNewOpen = false;
    if (this.win && !this.win.isDestroyed()) {
      try { this.win.webContents.send('hud:whats-new-close'); } catch { /* gone */ }
    }
    if (this.web && this.mode === 'panel' && !this._macroManagerOpen) {
      this.web.attach();
      this.web.focus();
    }
    this._log('whats-new: closed');
  }

  _openTokenWindow() {    try {
      if (this._tokenWin && !this._tokenWin.isDestroyed()) {
        this._tokenWin.show();
        this._tokenWin.focus();
        return;
      }
      this._tokenWin = new BrowserWindow({
        width: 960,
        height: 780,
        minWidth: 640,
        minHeight: 480,
        title: 'Token 补充 — DeepSeek',
        autoHideMenuBar: true,
        webPreferences: {
          partition: 'persist:dsh-hud-site',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      this._tokenWin.on('closed', () => { this._tokenWin = null; });
      const load = () => {
        const wc = this._tokenWin && this._tokenWin.webContents;
        if (wc && typeof wc.loadURL === 'function') wc.loadURL(TOKEN_TOPUP_URL);
        else if (this._tokenWin && typeof this._tokenWin.loadURL === 'function') this._tokenWin.loadURL(TOKEN_TOPUP_URL);
      };
      load();
      this._log('token window opened: ' + TOKEN_TOPUP_URL);
    } catch (err) {
      this._log('token window failed: ' + (err && err.message));
      // Last resort: ask the shell. It may be refused, so leave the URL on the
      // clipboard for a manual paste.
      this._openExternalUrl(TOKEN_TOPUP_URL, 'token top-up');
    }
  }

  // Our process may run elevated (e.g. the HUD was started from an admin
  // console). shell.openExternal() then talks to an elevated browser instance,
  // and a later request from a normal-integrity process gets Edge's
  // "existing instance is running elevated — restart it?" dialog (user
  // 2026-11-08). Ask Explorer (always the logged-on user) to open the URL
  // instead, which keeps the browser at the user's own integrity level.
  _isElevated() {
    if (process.env.DSH_HUD_FORCE_ELEVATED === '1') return true;
    if (process.env.DSH_HUD_FORCE_ELEVATED === '0') return false;
    try {
      const out = execFileSync('whoami.exe', ['/groups'], { windowsHide: true, encoding: 'utf8' });
      // S-1-16-12288 = High integrity, S-1-16-16384 = System.
      return /S-1-16-(12288|16384)/.test(out);
    } catch (_) {
      return false;
    }
  }

  // Open an external URL without inheriting our integrity level when possible,
  // and keep the link on the clipboard so the user still has a way through if
  // the shell refuses to cooperate.
  _openExternalUrl(url, label) {
    const elevated = this._isElevated();
    this._log(`open url (${label}) elevated=${elevated}`);
    if (elevated) {
      try {
        const child = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' });
        child.unref();
        this._log(`explorer delegation started for ${label}`);
        return;
      } catch (err) {
        this._log('explorer delegation failed: ' + (err && err.message));
      }
    }
    try {
      const p = shell.openExternal(url);
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          this._log('openExternal failed: ' + (err && err.message));
          try { clipboard.writeText(url); } catch { /* no clipboard */ }
        });
      }
    } catch (err) {
      this._log('openExternal threw: ' + (err && err.message));
      try { clipboard.writeText(url); } catch { /* no clipboard */ }
    }
  }

  _log(message) {
    try {
      const dir = app.getPath('userData');
      const file = path.join(dir, 'hud.log');
      let stat = null;
      try { stat = fs.statSync(file); } catch { stat = null; }
      if (stat && stat.size > 512 * 1024) {
        try { fs.renameSync(file, file + '.1'); } catch { /* best effort */ }
      }
      const line = `${new Date().toISOString()} [hud] ${message}\n`;
      fs.appendFileSync(file, line);
    } catch (err) {
      console.error('[hud] log write failed:', err && err.message);
    }
  }

  // 打开（或前置）独立的 DSH 桌面应用。
  //
  // 走「直接 spawn 本体」而不是 explorer.exe：explorer 会静默丢弃来自本沙箱
  // 的启动请求（实测 `explorer.exe notepad.exe` 一个进程都不会出现，而同一条
  // 命令直接 Start-Process 立刻就能起）。直接 spawn 出的子进程虽然继承低完整
  // 性令牌，但它只需要完成单实例交接（requestSingleInstanceLock 失败 → 把启动
  // 请求转给主实例 → 自己退出），实测 4s 内正常退出且无崩溃事件。
  //
  // 置前交给 focus-dsh.ps1（EnumWindows + 校验 GetForegroundWindow），脚本
  // 会先给已经在前台的窗口一次 minimize→restore 的「弹一下」，否则用户看不
  // 出任何变化。激活期间临时让出置顶，避免胶囊/面板挡住刚调上来的窗口。
  _openDshDesktop() {
    let exe = this.config.dshExe;
    if (!exe) {
      // Low IL cannot read the desktop process path; the plugin (Medium) puts it
      // in discovery.json, so use that instead of failing silently.
      try {
        const d = require('./discovery').readDiscovery();
        if (d && typeof d.dshExe === 'string' && fs.existsSync(d.dshExe)) {
          exe = d.dshExe;
          this.config.dshExe = exe;
          this._log('desktop exe from discovery: ' + exe);
        }
      } catch (err) {
        this._log('discovery exe lookup failed: ' + (err && err.message));
      }
    }

    // Fold the panel down first: the panel renders the same DSH conversation
    // over most of the screen, so a desktop window opening *behind* it looks
    // like nothing happened at all (that was the "还是无法弹出" report).
    if (this.mode === 'panel') {
      this._log('collapsing panel before desktop activation');
      this.collapse();
    }
    // The capsule is 64x64, so it no longer hides the desktop app the way the
    // 520x720 panel did; keep it visible so the user always has the entry point
    // back (hiding it made the click look like "screen went blank").

    // The HUD runs at Low IL: UIPI silently drops ShowWindow/SetForegroundWindow
    // against the Medium-IL DSH window, so every local attempt looked successful
    // while doing nothing. The Cordis host is Medium, hence the request file.
    if (!exe) {
      this._log('desktop exe not detected; focusing by window title only');
      this._focusDshDesktop({ quiet: false });
      return;
    }

    this._requestDesktopFocus(exe).then((res) => {
      if (res) {
        this._log(`host request result: ok=${res.ok} out=${res.out}`);
        this._confirmDesktopFocus(res.out, !res.ok);
        return;
      }
      this._log('host bridge unavailable, falling back to local launch');
      // Spawning a second DSH from this Low-IL process is what made the click
      // look "silent": the copy cannot hand off to the Medium-IL primary and
      // exits without ever showing a window (report 2026-11-23).
      if (this._isDesktopRunning()) {
        this._log('desktop already running; skipped spawning another instance');
        this._notify('DSH 桌面已在运行，但 HUD 无权把它提到前台。请启用 dsh-hud-capsule 插件桥接，或直接点任务栏里的 DSH。');
        return;
      }
      this._launchDshDesktop(exe);
      setTimeout(() => this._focusDshDesktop({ quiet: true }), 900);
    });
  }

  // Ask the host plugin to launch + foreground the desktop app. Returns null
  // when no host answers (plugin disabled / not installed), so the caller can
  // fall back to the old best-effort path.
  _requestDesktopFocus(exe) {
    return new Promise((resolve) => {
      const dir = this._ipcDir();
      const id = `${process.pid}-${Date.now()}`;
      try {
        fs.mkdirSync(dir, { recursive: true });
        const tmp = path.join(dir, `request.${process.pid}.tmp`);
        fs.writeFileSync(tmp, JSON.stringify({ id, action: 'desktop', exe, at: Date.now() }));
        fs.renameSync(tmp, path.join(dir, 'request.json'));
        this._log('host request posted: ' + id);
      } catch (err) {
        this._log('host request failed: ' + (err && err.message));
        resolve(null);
        return;
      }
      const started = Date.now();
      const poll = () => {
        if (Date.now() - started > 12000) {
          this._log('host request timeout');
          resolve(null);
          return;
        }
        try {
          const res = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
          if (res && res.id === id) {
            resolve({ ok: !!res.ok, out: String(res.out || '') });
            return;
          }
        } catch {
          /* not written yet */
        }
        setTimeout(poll, 250);
      };
      setTimeout(poll, 400);
    });
  }

  _ipcDir() {
    if (this.config && this.config.ipcDir) return this.config.ipcDir;
    if (process.env.DSH_HUD_IPC_DIR) return process.env.DSH_HUD_IPC_DIR;
    // Both sides default to the same per-user directory: inside an asar the
    // repo-relative path resolves under resources/ and would never meet the
    // plugin's request file (packaged build, 2026-11-08).
    if (process.env.LOCALAPPDATA) {
      return path.join(process.env.LOCALAPPDATA, 'dsh-hud', 'ipc');
    }
    try {
      return path.resolve(app.getAppPath(), '..', 'artifacts', 'ipc');
    } catch {
      return path.join(app.getPath('userData'), 'ipc');
    }
  }

  // Get out of the way for a moment. Even a collapsed capsule is topmost, and
  // users judge "did it open?" by what they can see, so hide the HUD entirely
  // while the desktop window is raised, then come back as the capsule.
  _hideDuringActivation() {
    if (!this.win || this.win.isDestroyed()) return;
    if (this._hideTimer) {
      clearTimeout(this._hideTimer);
      this._hideTimer = null;
    }
    try {
      this.win.hide();
      this._log('hud hidden for activation');
    } catch (err) {
      this._log('hide for activation failed: ' + (err && err.message));
    }
    this._hideTimer = setTimeout(() => {
      this._hideTimer = null;
      if (!this.win || this.win.isDestroyed()) return;
      try {
        this.win.showInactive();
        this.win.setAlwaysOnTop(true, 'screen-saver');
        this._log('hud shown again after activation');
      } catch (err) {
        this._log('show after activation failed: ' + (err && err.message));
      }
    }, 2800);
  }

  // A tray-style notification so the click has visible feedback even when the
  // desktop window was already in front (then nothing else on screen changes).
  _confirmDesktopFocus(line, failed) {
    try {
      const { Notification } = require('electron');
      if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) {
        this._log('desktop notification unsupported');
        return;
      }
      const m = /^(?:focused|nofocus)\s+\d+\s+\d+\s*(.*)$/.exec(line || '');
      const target = (m && m[1]) || 'DSH 桌面窗口';
      const body = failed ? `没能切到前台：${target}` : `已切到桌面窗口：${target}`;
      new Notification({ title: 'DSH HUD', body, silent: true }).show();
      this._log('desktop notification: ' + body);
    } catch (err) {
      this._log('desktop notification failed: ' + (err && err.message));
    }
  }

  // One tasklist probe, cached briefly so repeated clicks do not spawn a
  // process each time. Only used to avoid starting a doomed second instance.
  _isDesktopRunning() {
    const now = Date.now();
    if (this._desktopProbe && now - this._desktopProbe.at < 2000) {
      return this._desktopProbe.running;
    }
    let running = false;
    let probeFailed = false;
    try {
      const out = execFileSync(
        'tasklist',
        ['/FI', 'IMAGENAME eq DeepSeek Harness.exe', '/NH'],
        { encoding: 'utf8', timeout: 4000, windowsHide: true }
      );
      running = /DeepSeek Harness\.exe/i.test(out || '');
    } catch (err) {
      probeFailed = true;
      this._log('desktop probe failed: ' + (err && err.message));
    }
    // A failed probe is not proof that nothing is running; assuming so launched
    // a doomed second instance (the silent-failure report).
    if (probeFailed) running = true;
    this._desktopProbe = { at: now, running };
    return running;
  }

  // Tray-style notification for feedback that must not depend on the panel.
  _notify(body) {
    try {
      const { Notification } = require('electron');
      if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) {
        this._log('notification unsupported: ' + body);
        return;
      }
      new Notification({ title: 'DSH HUD', body, silent: true }).show();
      this._log('notification: ' + body);
    } catch (err) {
      this._log('notification failed: ' + (err && err.message));
    }
  }

  _launchDshDesktop(exe) {
    if (!exe || !fs.existsSync(exe)) {
      console.error('[hud] DSH desktop exe not found:', exe);
      this._log('launch aborted, exe not found: ' + exe);
      return;
    }
    try {
      const { spawn } = require('child_process');
      // Direct spawn, not `explorer.exe <path>`: the shell drops launch
      // requests coming from this low-integrity sandbox (verified with
      // notepad — explorer returned but no process appeared). A direct child
      // inherits our token but only has to reach its single-instance hand-off:
      // the running primary receives "second-instance" and focuses its window.
      spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
      console.log('[hud] DSH desktop launch requested:', exe);
      this._log('launch requested: ' + exe);
    } catch (err) {
      console.error('[hud] launch DSH desktop failed:', err && err.message);
      this._log('launch failed: ' + (err && err.message));
    }
  }

  // Bring an already-running DSH window to the foreground. The helper only
  // enumerates windows and calls SetForegroundWindow, which a low-integrity
  // process is allowed to do; `quiet` skips the console noise used for
  // diagnostics.
  _focusDshDesktop({ quiet = false } = {}) {
    // PowerShell is an external process: it cannot read a path inside app.asar,
    // so the helper is copied to userData first and the copy is executed. The
    // copy is refreshed whenever the packaged script changes size.
    const script = this._materializeHelperScript();

    const log = (...args) => {
      if (!quiet) console.log(...args);
    };

    if (process.platform !== 'win32' || !script || !fs.existsSync(script)) {
      if (!quiet) console.log('[hud] focus helper unavailable');
      return;
    }

    try {
      const { spawn } = require('child_process');
      // PowerShell's Add-Type shells out to csc, which needs a writable TEMP.
      // In this sandbox %LOCALAPPDATA%\Temp is not writable ("access denied"),
      // so point the helper at a directory we know we can write.
      const tmpDir = path.join(app.getPath('userData'), 'tmp');
      try { fs.mkdirSync(tmpDir, { recursive: true }); } catch { /* best effort */ }
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ExePath', this._dshExe()],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, TEMP: tmpDir, TMP: tmpDir },
        },
      );
      let out = '';
      child.stdout.on('data', (b) => { out += b.toString(); });
      child.stderr.on('data', (b) => { out += b.toString(); });
      // 8s 兜底：脚本正常 0.5s 内结束，卡住时也要给出结果。
      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) {}
        log('[hud] focus helper timeout');
      }, 8000);
      child.on('close', (code) => {
        clearTimeout(timer);
        const line = out.trim().split(/\r?\n/)[0] || '';
        this._log(`focus helper exit=${code} out=${line}`);
        if (code === 0) log('[hud] DSH desktop focus:', line);
        else log('[hud] DSH desktop focus skipped:', line || `exit ${code}`);
        this._confirmDesktopFocus(line, code !== 0);
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        log('[hud] focus helper error:', err && err.message);
      });
    } catch (err) {
      log('[hud] focus helper failed:', err && err.message);
    }
  }

  // The exe the helper should look for. Passed to the script so it can match
  // the window by its owning *process image* — a handle dies with the process,
  // and the title carries the session name, so neither is stable long-term.
  _dshExe() {
    return this.config.dshExe || '';
  }

  // Copy focus-dsh.ps1 out of the (possibly asar-packed) app directory into
  // userData and return the real filesystem path, or null when unavailable.
  _materializeHelperScript() {
    try {
      const src = path.join(__dirname, '..', 'scripts', 'focus-dsh.ps1');
      if (!fs.existsSync(src)) return null;
      const dir = path.join(app.getPath('userData'), 'helpers');
      fs.mkdirSync(dir, { recursive: true });
      const dst = path.join(dir, 'focus-dsh.ps1');
      const srcSize = fs.statSync(src).size;
      let needCopy = true;
      try {
        needCopy = fs.statSync(dst).size !== srcSize;
      } catch {
        needCopy = true;
      }
      if (needCopy) fs.copyFileSync(src, dst);
      return dst;
    } catch (err) {
      console.error('[hud] helper script materialize failed:', err && err.message);
      return null;
    }
  }

  // Hotkey: toggle both ways (panel collapses with animation, capsule expands).
  toggle() {
    if (this.mode === 'panel') {
      // A second press during the collapse animation used to be swallowed by
      // collapse()'s _animatingOut guard; finish collapsing first so the
      // hotkey always does something (t13 #10).
      if (this._animatingOut) this._finishCollapse();
      else this.collapse();
      return;
    }
    this.showPanel();
  }

  // Collapse the panel. When animation is enabled, the renderer plays a short
  // fade/scale-out and then reports hud:collapse-done; a main-side fallback
  // timer guarantees the resize even if the renderer never answers.
  collapse() {
    diag(`collapse enter mode=${this.mode} animatingOut=${this._animatingOut}`);
    if (this.mode !== 'panel' || this._animatingOut) return;
    // The palette detaches the embedded view; collapsing first would leave it
    // detached and _paletteOpen stuck, killing Ctrl+K (t38 H1).
    if (this._paletteOpen) this._closePalette();
    if (!this.animationsEnabled()) {
      this.showCapsule();
      return;
    }
    this._animatingOut = true;
    this.win.webContents.send('hud:collapse-anim');
    this._collapseTimer = setTimeout(() => this._finishCollapse(), COLLAPSE_FORCE_TIMEOUT_MS);
  }

  _finishCollapse() {
    this._lastCollapseAt = Date.now();
    // The click that collapsed the panel may still be pressed (or its mouseup
    // may arrive late); remember where the cursor was so a stale event can be
    // told apart from a real click on the freshly shrunk capsule.
    if (this._collapseTimer) {
      clearTimeout(this._collapseTimer);
      this._collapseTimer = null;
    }
    this._animatingOut = false;
    this.showCapsule();
  }

  // ---- embedded Web UI (t6) ----

  // Attach the WebContentsView over #web-host and trigger the first load.
  _showWeb() {
    if (!this.web) return;
    if (!this._webBounds) {
      // Initial estimate so the view has a non-zero size before the renderer's
      // first report lands: card origin (transparent margin) + card inset.
      // The renderer corrects it a frame later.
      this._webBounds = {
        x: 14,
        y: 60,
        width: PANEL.width - 28,
        height: PANEL.height - 74,
      };
      this.web.setBounds(this._webBounds);
    }
    this.web.attach();
    if (!this._webLoaded) {
      this._webLoaded = true;
      this.web.load();
    }
  }

  // Detach (but keep alive) the WebContentsView while in capsule mode so it
  // does not float over the pill; re-attaching on the next panel reuses it.
  _hideWeb() {
    if (this.web) this.web.detach();
  }

  // ---- geometry helpers ----

  _applyBounds(pos, size) {
    if (!this.win || this.win.isDestroyed()) return;
    const w = Math.round(size.width);
    const h = Math.round(size.height);
    // Always move + size in ONE call when the content size is off by even 1 px.
    // Setposition-only lets Windows re-apply its (former) frame border and the
    // window creeps +2 px per move; the old ±2 px tolerance then *hid* the
    // drift instead of correcting it, which is why 522x722 survived (t13 #7).
    // With thickFrame:false the content size round-trips exactly, so a strict
    // comparison no longer oscillates.
    const [cw, ch] = this.win.getContentSize();
    if (cw !== w || ch !== h) {
      this.win.setBounds({ x: Math.round(pos.x), y: Math.round(pos.y), width: w, height: h });
    } else {
      this.win.setPosition(Math.round(pos.x), Math.round(pos.y), false);
    }
    diag(`applyBounds mode=${this.mode} size=${w}x${h} pos=${Math.round(pos.x)},${Math.round(pos.y)} -> content=${JSON.stringify(this.win.getContentSize())}`);
  }

  _workAreaForPoint(x, y) {
    return screen.getDisplayNearestPoint({ x, y }).workArea;
  }

  // Clamp a bounds rectangle into a display work area, keeping it fully
  // on-screen (with a small margin). Oversized windows top-left align.
  _clamp(bounds, wa) {
    const m = CLAMP_MARGIN;
    let { x, y } = bounds;
    const maxX = wa.x + wa.width - bounds.width - m;
    const maxY = wa.y + wa.height - bounds.height - m;
    x = Math.max(wa.x + m, Math.min(x, maxX));
    y = Math.max(wa.y + m, Math.min(y, maxY));
    if (bounds.width + m * 2 > wa.width) x = wa.x + m;
    if (bounds.height + m * 2 > wa.height) y = wa.y + m;
    return { x, y, width: bounds.width, height: bounds.height };
  }

  // 吸附屏幕边缘: if the capsule's left/top edge lands within
  // EDGE_SNAP_DISTANCE of a work-area edge, snap it flush to that edge
  // (keeping CLAMP_MARGIN). Snap only applies on the capsule (not the panel).
  _snapCapsule(x, y) {
    const wa = this._workAreaForPoint(
      x + CAPSULE.width / 2,
      y + CAPSULE.height / 2
    );
    const left = x - wa.x;
    const right = wa.x + wa.width - (x + CAPSULE.width);
    const top = y - wa.y;
    const bottom = wa.y + wa.height - (y + CAPSULE.height);
    const d = Math.min(left, right, top, bottom);
    if (d > EDGE_SNAP_DISTANCE) return { x, y };
    if (d === left) return { x: wa.x + CLAMP_MARGIN, y };
    if (d === right) return { x: wa.x + wa.width - CAPSULE.width - CLAMP_MARGIN, y };
    if (d === top) return { x, y: wa.y + CLAMP_MARGIN };
    return { x, y: wa.y + wa.height - CAPSULE.height - CLAMP_MARGIN };
  }

  // Keep part of the window inside a display's work area so a fast drag can
  // never park the HUD entirely off-screen (t13 #11). KEEP is the minimum
  // visible strip on the left/top; the top edge stays inside fully so the
  // capsule is always reachable.
  _clampToWorkArea(x, y, size) {
    const KEEP = 48;
    const wa = this._workAreaForPoint(x + size.width / 2, y + size.height / 2);
    return {
      x: Math.min(Math.max(x, wa.x - size.width + KEEP), wa.x + wa.width - KEEP),
      y: Math.min(Math.max(y, wa.y), wa.y + wa.height - KEEP),
    };
  }

  _capsulePosition() {
    const primary = screen.getPrimaryDisplay().workArea;
    const saved = this.state.capsule;
    // Default: bottom-right corner of the primary work area.
    const x = saved ? saved.x : primary.x + primary.width - CAPSULE.width - 40;
    const y = saved ? saved.y : primary.y + primary.height - CAPSULE.height - 40;
    const wa = this._workAreaForPoint(x, y);
    return this._clamp({ x, y, width: CAPSULE.width, height: CAPSULE.height }, wa);
  }

  _panelPosition(size = PANEL) {
    const cap = this._capsulePosition();
    const cx = cap.x + CAPSULE.width / 2;
    const cy = cap.y + CAPSULE.height / 2;
    const saved = this.state.panel;
    // Default: panel bottom sits just above the capsule (grows upward),
    // anchored to the display that holds the capsule.
    const x = saved ? saved.x : cap.x;
    const y = saved ? saved.y : cap.y - (size.height - CAPSULE.height);
    const wa = this._workAreaForPoint(cx, cy);
    return this._clamp({ x, y, width: size.width, height: size.height }, wa);
  }

  // The host plugin only *notices* a newer npm release (P-14 A). Keep it in
  // memory and surface a badge + one palette entry; nothing is auto-installed.
  setPluginUpdate(data) {
    const latest = data && typeof data.latest === 'string' ? data.latest : null;
    const current = data && typeof data.current === 'string' ? data.current : null;
    if (!latest) return;
    // Defence in depth: the plugin already filters, but never advertise a
    // version we are not actually behind (or a downgrade).
    if (current && !isNewerVersion(latest, current)) {
      this._log(`plugin update ignored: current=${current} latest=${latest}`);
      if (this._pluginUpdate) {
        this._pluginUpdate = null;
        this._emitState();
      }
      return;
    }
    this._pluginUpdate = { current, latest };
    this._log(`plugin update: current=${current} latest=${latest}`);
    this._emitState();
  }

  // P-16: the host plugin reports a finished turn. Only `done` is visualised;
  // everything else is logged and ignored (user 2026-11-29).
  setNotify(data) {
    const isDone = data && data.kind === 'done';
    // User 2026-12-28: a completion that arrives while the panel is open has
    // already been seen — skip it completely (no unread, no dot, no glow) for
    // every task, single or parallel, and even for a merged batch. Otherwise
    // collapsing the panel right after watching a completion left a red dot.
    // Clear any pre-existing badge too, so the collapsed capsule starts clean.
    if (isDone && this.mode === 'panel') {
      if (this._notify.unread > 0) this.clearNotify('panel-open');
      this._log(`notify skipped (seen: panel is open, running=${Number(data && data.running) || 0}, count=${Number(data && data.count) || 1}, session=${data && data.sessionId})`);
      return true;
    }
    const silentReason = this._notifySilentReason();
    const taskCount = Number(data && data.running);
    const completionCount = Number(data && data.count) || 1;
    const singleTask = isDone && taskCount === 1 && completionCount <= 1;
    if (silentReason && singleTask) {
      this._log(`notify suppressed (seen: ${silentReason}, single task, session=${data && data.sessionId})`);
      return true;
    }
    // User 2026-12-01 (option B): with multiple concurrent tasks finishing
    // while DSH itself is in front, still record unread but do not light the
    // capsule. The panel-open case is handled above and leaves no dot at all.
    if (silentReason) {
      const silent = notify.applyNotify(this._notify, data, Date.now(), { silent: true });
      if (!silent.changed) {
        this._log(`notify ignored: kind=${data && data.kind}`);
        return false;
      }
      this._notify = silent.state;
      notify.saveNotifyFile(this._notifyFile, this._notify);
      this._emitState();
      this._log(`notify recorded silently: unread=${this._notify.unread} (${silentReason}, kind=${data && data.kind})`);
      return true;
    }
    const before = notify.phaseOf(this._notify);
    const res = notify.applyNotify(this._notify, data);
    if (!res.changed) {
      this._log(`notify ignored: kind=${data && data.kind}`);
      return false;
    }
    this._notify = res.state;
    notify.saveNotifyFile(this._notifyFile, this._notify);
    this._armNotifyTimer();
    this._emitState();
    const after = notify.phaseOf(this._notify);
    this._log(`notify: unread=${this._notify.unread} phase=${before}->${after} session=${data && data.sessionId}`);
    return true;
  }

  // Why a completion should not glow right now ('' means "announce normally").
  _notifySilentReason() {
    if (this._dshIsForeground()) return 'dsh in foreground';
    return '';
  }

  // Clicking the capsule acknowledges the badge. Expansion is handled by the
  // drag-end path in main and stays independent of this (user 2026-11-29).
  clearNotify(reason = 'click') {
    if (notify.phaseOf(this._notify) === 'idle') return false;
    this._notify = notify.clearNotify(this._notify);
    notify.saveNotifyFile(this._notifyFile, this._notify);
    if (this._notifyTimer) {
      clearTimeout(this._notifyTimer);
      this._notifyTimer = null;
    }
    this._log(`notify cleared by ${reason}`);
    this._emitState();
    return true;
  }

  // Schedule one re-emit at the glow deadline so the capsule flips to the dot
  // without a repeating timer (and without depending on renderer clocks).
  _armNotifyTimer() {
    if (this._notifyTimer) {
      clearTimeout(this._notifyTimer);
      this._notifyTimer = null;
    }
    const left = this._notify.glowUntil - Date.now();
    if (!(left > 0)) return;
    this._notifyTimer = setTimeout(() => {
      this._notifyTimer = null;
      this._log('notify glow expired -> dot');
      this._emitState();
    }, Math.min(left + 20, 60_000));
    if (typeof this._notifyTimer.unref === 'function') this._notifyTimer.unref();
  }

  // P-19: the plugin (inside the DSH host, outside this app's job) samples the
  // foreground process and pushes a `foreground` control message. A probe run
  // from this process always reports NULL because of the job's UI restrictions,
  // so detection must live on the DSH side (measured 2026-12-01).
  noteForeground(data) {
    if (process.env.DSH_HUD_NO_FOCUS_WATCH === '1') return;
    if (!data || typeof data !== 'object') return;
    if (data.app !== 'dsh') {
      // The plugin now reports leaving DSH as well; invalidate immediately
      // instead of relying on the freshness window to expire.
      this._dshForegroundAt = 0;
      return;
    }
    this._dshForegroundAt = Date.now();
    if (this._notify.unread > 0) {
      this.clearNotify('dsh-focus');
    }
  }

  _dshIsForeground() {
    return Date.now() - (this._dshForegroundAt || 0) < FOCUS_FRESH_MS;
  }

  _copyPluginGuide() {
    const latest = this._pluginUpdate ? this._pluginUpdate.latest : 'latest';
    const text = `pnpm add dsh-hud-capsule@${latest}`;
    try { clipboard.writeText(text); } catch { /* no clipboard */ }
    this._log(`palette: plugin update guide copied (${text})`);
    this._closePalette();
  }

  // 0.6.0: run a macro straight into the embedded DSH composer.
  // 0.6.1: 以前只写剪贴板，用户还得自己 Ctrl+V（用户 2026-12-01 反馈体验差）。
  // 现在：写剪贴板 → 收起命令面板（顺带把焦点还给内嵌页）→ 调 webContents.paste()。
  // 剪贴板里仍保留宏正文，paste 万一没落进输入框还能手动补。
  _copyMacro(macro) {
    if (!macro || !macro.text) return;
    try { clipboard.writeText(macro.text); } catch { /* no clipboard */ }
    this._closePalette();
    // 面板本来就开着（宏只能从面板里的命令面板触发）；再调 showPanel 只会
    // 抢一次前台，把用户的 DSH 窗口顶下去（用户 2026-12-01）。
    if (this.mode !== 'panel') this.showPanel({ focus: false });
    const wc = this.web && this.web.view && this.web.view.webContents;
    const paste = () => {
      try {
        if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) {
          this._log(`palette: macro copied (${macro.id}) — no web view, paste skipped`);
          return;
        }
        if (typeof wc.focus === 'function') wc.focus();
        if (typeof wc.paste !== 'function') {
          this._log(`palette: macro copied (${macro.id}) — paste unavailable`);
          return;
        }
        wc.paste();
        this._log(`palette: macro pasted (${macro.id})`);
      } catch (err) {
        this._log(`palette: macro paste failed (${err && err.message})`);
      }
    };
    // attach + focus 都是同步的，直接贴；不需要等下一帧。
    paste();
  }

  // 0.6.0: running-turn count pushed by the plugin (agent/status transitions).
  // R-6 (0.9.0): the payload also carries a short detail and the number of open
  // approvals/questions so the toast can say what is waiting.
  setPending(data) {
    const active = !!(data && data.active === true);
    const sessionId = (data && data.sessionId) || null;
    const detail = data && typeof data.detail === 'string' ? data.detail : '';
    const count = data && Number.isFinite(Number(data.count)) ? Math.max(0, Number(data.count)) : 0;
    const prev = this._pending;
    const changed = active !== prev.active;
    const grew = active && prev.active && count > (prev.count || 0);
    this._pending = { active, sessionId, detail, count };
    this._log('pending: ' + (active ? `awaiting human (count=${count}${detail ? ', ' + detail : ''})` : 'cleared'));
    if (active && (changed || grew)) {
      const now = Date.now();
      const due = changed || now - this._lastPendingToastAt >= PENDING_TOAST_COOLDOWN_MS;
      if (due) {
        try {
          if (this._notifyPendingToast(detail, count)) this._lastPendingToastAt = now;
        } catch (err) {
          this._log('pending toast failed: ' + (err && err.message));
        }
      } else {
        this._log(`pending toast throttled (${now - this._lastPendingToastAt} ms since last)`);
      }
    }
    this._emitState();
  }

  // Only pop when the user cannot already see the amber band.
  _pendingToastSuppressed() {
    if (process.env.DSH_HUD_NO_TOAST === '1') return 'disabled by env';
    if (this.mode === 'panel' || (this.state && this.state.mode === 'panel')) return 'panel is open';
    try {
      if (this.win && typeof this.win.isFocused === 'function' && this.win.isFocused()) return 'hud is focused';
    } catch {
      /* window already gone */
    }
    return null;
  }

  _notifyPendingToast(detail, count) {
    const reason = this._pendingToastSuppressed();
    if (reason) {
      this._log(`pending toast skipped (${reason})`);
      return false;
    }
    const extra = count > 1 ? `（共 ${count} 个待确认）` : '';
    const body = (detail || '有操作在等待你的确认') + extra + '，点这里打开面板。';
    const { Notification } = require('electron');
    if (Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
      const n = new Notification({ title: 'DSH 助手 · 待确认', body });
      n.on('click', () => this.showPanel());
      n.show();
      this._log(`pending toast shown (count=${count}${detail ? ', ' + detail : ''})`);
      return true;
    }
    // Some portable installs have no AppUserModelID for WinRT; fall back to the
    // in-app card so the reminder is never silently lost.
    return this._notifyPendingCard(body, count);
  }

  _notifyPendingCard(body, count) {
    try {
      if (!this._toast) this._toast = new Toast({ log: (m) => this._log(m) });
      this._toast.show({ title: 'DSH 助手 · 待确认', body, onOpen: () => this.showPanel() });
      this._log(`pending toast shown (in-app card, count=${count})`);
      return true;
    } catch (err) {
      this._log('pending toast failed: ' + (err && err.message));
      return false;
    }
  }

  setStatus(data) {
    const active = data && Number.isFinite(Number(data.active)) ? Math.max(0, Number(data.active)) : 0;
    const changed = active !== this._status.active;
    this._status = { active };
    if (changed) {
      this._log(`status: active=${active}`);
      this._emitState();
    }
    // The watcher runs while a turn is in flight, so a completion that lands
    // while DSH is in front can be judged immediately (P-19).
  }

  // --- 0.7.0 R-5: account balance shown under the command palette ----------
  // Sources (first hit wins): %LOCALAPPDATA%\dsh-hud\balance.json, then the
  // DEEPSEEK_BALANCE env var. The host plugin may also push an authoritative
  // value through control.json ("balance"), which overrides both.
  _refreshBalance(force) {
    let next = null;
    try {
      next = balance.readBalance({ cache: this._balanceCache, force: !!force });
    } catch (err) {
      this._log('balance read failed: ' + (err && err.message));
    }
    const money = next && Number.isFinite(Number(next.total))
      ? balance.formatMoney(next.currency, next.total)
      : '';
    this._balanceHint = next && next.hint ? next.hint : '';
    this._balanceDetail = next && Array.isArray(next.detail) ? next.detail.join(' · ') : '';
    if (money === this._balance) return;
    this._balance = money;
    this._log('balance: ' + (money || 'unavailable'));
    this._emitState();
  }

  setBalance(data) {
    const total = data ? Number(data.total) : NaN;
    if (!Number.isFinite(total)) return false;
    const currency = data.currency || 'CNY';
    const text = balance.formatMoney(currency, total);
    if (text === this._balance) return false;
    this._balance = text;
    this._log('balance updated: ' + text);
    this._emitState();
    return true;
  }

  // --- 0.7.0 R-9: macro manager overlay ------------------------------------
  _macroPayload() {
    return {
      builtins: macros.BUILTIN.map((m) => ({ id: m.id, label: m.label, hint: m.hint || '' })),
      users: (this._macros || [])
        .filter((m) => !m.builtin)
        .map((m) => ({ id: m.id, label: m.label, text: m.text, hint: m.hint || '' })),
    };
  }

  _sendMacroSaved(payload) {
    if (!this.win || this.win.isDestroyed()) return;
    try {
      this.win.webContents.send('hud:macro-saved', payload);
    } catch { /* window went away */ }
  }

  _sendMacroData() {
    if (!this.win || this.win.isDestroyed()) return;
    try {
      this.win.webContents.send('hud:macro-data', this._macroPayload());
    } catch { /* window went away */ }
  }

  _openMacroManager() {
    if (this.mode !== 'panel') return;
    if (this._macroManagerOpen) {
      // Already open: refresh the list instead of going dead (the palette may
      // have been toggled on top of it).
      this._sendMacroData();
      return;
    }
    if (this._paletteOpen) {
      // Palette and manager share the detached-web slot; keep the main-process
      // flag in sync with the renderer, which hides the palette on macro open.
      this._paletteOpen = false;
      this.win.webContents.send('hud:palette-close', {});
    }
    this._macroManagerOpen = true;
    this._log('macro manager open request');
    // The embedded DSH view is a native layer on top of the shell DOM.
    if (this.web) this.web.detach();
    this._sendMacroData();
  }

  _closeMacroManager() {
    if (!this._macroManagerOpen) return;
    this._macroManagerOpen = false;
    this._log('macro manager closed');
    if (this.win && !this.win.isDestroyed()) {
      try { this.win.webContents.send('hud:macro-close'); } catch { /* gone */ }
    }
    if (this.web) {
      this.web.attach();
      this.web.focus();
    }
  }

  // Macros live in userData so the Low-integrity HUD process can write them
  // (%LOCALAPPDATA%\dsh-hud is created by the Medium-integrity plugin and is
  // not writable from this process). A legacy file there is still read once.
  _macroFile() {
    if (process.env.DSH_HUD_MACROS) return process.env.DSH_HUD_MACROS;
    return path.join(app.getPath('userData'), 'macros.json');
  }

  _macroLoadFile() {
    const file = this._macroFile();
    try {
      if (!fs.existsSync(file)) {
        const legacy = macros.macroFilePath();
        if (legacy && fs.existsSync(legacy)) return legacy;
      }
    } catch (err) { /* fall back to the userData path */ }
    return file;
  }

  _reloadMacros() {
    this._macros = macros.loadMacros(this._macroLoadFile());
    this._log('macros reloaded: ' + this._macros.length);
  }

  _saveMacro(payload) {
    const builtinIds = new Set(macros.BUILTIN.map((m) => m.id));
    const check = macros.validateMacro(payload, builtinIds);
    if (!check.ok) {
      this._log('macro save rejected: ' + check.error);
      this._sendMacroSaved({ ok: false, message: check.error });
      this._sendMacroData();
      return;
    }
    const users = (this._macros || [])
      .filter((m) => !m.builtin)
      .map(({ id, label, text, hint }) => ({ id, label, text, hint }));
    const idx = users.findIndex((m) => m.id === check.macro.id);
    if (idx >= 0) users[idx] = check.macro;
    else users.push(check.macro);
    try {
      macros.writeUserMacros(this._macroFile(), users)
    } catch (err) {
      this._log('macro write failed: ' + (err && err.message));
      this._sendMacroSaved({ ok: false, message: '写入失败: ' + (err && err.message) });
      this._sendMacroData();
      return;
    }
    this._reloadMacros();
    this._log('macro saved: ' + check.macro.id + (idx >= 0 ? ' (updated)' : ' (new)'));
    this._sendMacroData();
    this._sendMacroSaved({ ok: true, updated: idx >= 0, id: check.macro.id });
  }

  _deleteMacro(payload) {
    const id = payload && payload.id;
    if (!id) return;
    if (macros.BUILTIN.some((m) => m.id === id)) {
      this._log('macro delete rejected: builtin ' + id);
      this._sendMacroData();
      return;
    }
    const users = (this._macros || [])
      .filter((m) => !m.builtin && m.id !== id)
      .map(({ id: mid, label, text, hint }) => ({ id: mid, label, text, hint }));
    try {
      macros.writeUserMacros(this._macroFile(), users)
    } catch (err) {
      this._log('macro write failed: ' + (err && err.message));
      this._sendMacroSaved({ ok: false, message: '写入失败: ' + (err && err.message) });
      return;
    }
    this._reloadMacros();
    this._log('macro deleted: ' + id);
    this._sendMacroSaved({ ok: true, deleted: true, id });
    this._sendMacroData();
  }

  _emitState() {
    if (this.win && !this.win.isDestroyed()) {
      const payload = { mode: this.mode, opaque: !this.isTransparent() };
      // Only present when the host plugin reported a newer npm release, so the
      // common payload keeps its original shape (tests + renderer both rely on it).
      if (this._pluginUpdate) payload.pluginUpdate = this._pluginUpdate;
      // P-16: 'glow' (red outline) while a finished turn is fresh, then 'dot'.
      const alertPhase = notify.phaseOf(this._notify);
      if (alertPhase !== 'idle') payload.alert = { phase: alertPhase, unread: this._notify.unread };
      // 0.6.0: only present while turns are running, same shape-preserving rule.
      if (this._status.active > 0) payload.status = { active: this._status.active };
      if (this._pending.active) payload.pending = { sessionId: this._pending.sessionId, count: this._pending.count || 0 };
      this.win.webContents.send('hud:state', payload);
    }
  }

  _wireEvents() {
    const win = this.win;

    win.on('closed', () => {
      this.win = null;
      this.dragSession = null;
      if (this._collapseTimer) {
        clearTimeout(this._collapseTimer);
        this._collapseTimer = null;
      }
    });

    // 失焦收起 is OPT-IN only (DSH_HUD_BLUR_COLLAPSE=1). Default behaviour:
    // the expanded panel STAYS open when the user clicks another window —
    // collapsing on blur made the panel feel like a transient popup.
    win.on('blur', () => {
      diag(`blur mode=${this.mode} collapseEnabled=${process.env.DSH_HUD_BLUR_COLLAPSE === '1'}`);
      if (process.env.DSH_HUD_BLUR_COLLAPSE !== '1') return;
      if (this.mode === 'panel') this.collapse();
    });
    win.on('focus', () => diag(`focus mode=${this.mode}`));

    // The HUD is a fixed-size floating widget: never let the OS resize it
    // (edge drags on a frameless window can bypass resizable:false and grow
    // both states without bound).
    win.on('will-resize', (event) => {
      event.preventDefault();
      diag('will-resize prevented');
    });
    win.on('resize', () => {
      if (!win || win.isDestroyed()) return;
      const [w, h] = win.getContentSize();
      diag(`resize content=${w}x${h} mode=${this.mode}`);
    });

    // The panel header is now an app-region drag handle, so the OS moves the
    // window directly and hud:panel-save never runs. Persist from the window's
    // own move event instead (debounced: one write per drag, not per frame).
    let moveTimer = null;
    win.on('move', () => {
      if (moveTimer) clearTimeout(moveTimer);
      moveTimer = setTimeout(() => {
        if (!this.win || this.win.isDestroyed()) return;
        const [x, y] = this.win.getPosition();
        if (this.mode === 'capsule') this.state.capsule = { x, y };
        else this.state.panel = { x, y };
        saveState(this.state);
        diag(`move saved mode=${this.mode} pos=${x},${y}`);
      }, 400);
    });

    // Esc 收起 (authoritative; fires even if renderer focus is odd).
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        this.collapse();
      }
      // Ctrl+K opens the command palette when the panel is expanded (t35).
      if (input.type === 'keyDown' && (input.key === 'k' || input.key === 'K')
          && (input.control || input.meta) && this.mode === 'panel') {
        event.preventDefault();
        this._togglePalette();
      }
    });

    // 右键菜单（胶囊 / 面板顶栏，二者都在 shell 的 webContents 上；内嵌
    // DSH UI 的右键不受影响，因为它属于 WebContentsView 自己的 webContents）。
    win.webContents.on('context-menu', () => {
      Menu.buildFromTemplate(this.buildContextMenu()).popup({ window: win });
    });

    win.webContents.on('did-finish-load', () => this._emitState());

    // 多显示器/DPI 适配: re-clamp when the display topology or scale changes.
    this._reclamp = () => {
      if (this.win && !this.win.isDestroyed()) {
        if (this.mode === 'capsule') this.showCapsule();
        else this.showPanel();
      }
    };
    screen.on('display-added', this._reclamp);
    screen.on('display-removed', this._reclamp);
    screen.on('display-metrics-changed', this._reclamp);

    // ---- IPC (see preload.js + renderer/hud.js) ----
    // Drag protocol (t14 #12): the renderer sends the cursor offset within the
    // window at mousedown and then only signals "still dragging". Main derives
    // the absolute position from screen.getCursorScreenPoint() (virtual-desktop
    // DIP) minus the offset, which stays correct across displays with different
    // scale factors — the old renderer-side `e.screenX - window.screenX` mixed
    // two coordinate systems and jumped when the window changed displays.
    this._onDragStart = (_e, { offsetX, offsetY } = {}) => {
      // A resize gesture and a move gesture never overlap; drop the resize
      // session so the two cannot fight over setBounds (t38 B1).
      if (this._resizeSession) this._endEdgeResize(true);
      this.dragSession = {
        offsetX: Number(offsetX) || 0,
        offsetY: Number(offsetY) || 0,
      };
      diag(`drag-start mode=${this.mode} offset=${this.dragSession.offsetX},${this.dragSession.offsetY}`);
    };
    this._onDragMove = () => {
      if (!this.dragSession) return;
      // Re-assert the size on every move, atomically with the position (a bare
      // setPosition let Windows re-apply the content size + invisible border).
      const size = this.mode === 'panel' ? this._panelSize() : CAPSULE;
      const c = screen.getCursorScreenPoint();
      const p = this._clampToWorkArea(c.x - this.dragSession.offsetX, c.y - this.dragSession.offsetY, size);
      this.win.setBounds({ x: Math.round(p.x), y: Math.round(p.y), width: Math.round(size.width), height: Math.round(size.height) });
    };
    this._onDragEnd = (_e, { moved } = {}) => {
      if (this.dragSession) {
        const size = this.mode === 'panel' ? this._panelSize() : CAPSULE;
        const c = screen.getCursorScreenPoint();
        const p = this._clampToWorkArea(c.x - this.dragSession.offsetX, c.y - this.dragSession.offsetY, size);
        this._applyBounds(p, size);
      }
      this.dragSession = null;
      if (moved) {
        let [px, py] = this.win.getPosition();
        if (this.mode === 'capsule') {
          // 吸附屏幕边缘 + 记忆位置。
          const snapped = this._snapCapsule(px, py);
          this.win.setPosition(snapped.x, snapped.y, false);
          this.state.capsule = { x: snapped.x, y: snapped.y };
        } else {
          this.state.panel = { x: px, y: py };
        }
        saveState(this.state);
        // A click that arrives right after a drag is the tail of the drag
        // gesture (the window moved under the cursor), not a new intent.
      } else if (this.mode === 'capsule') {
        // User 2026-12-01: revert the time-window / cursor-position click guard —
        // it swallowed honest clicks (collapse then immediately reopen). A rare
        // stray re-delivered click that reopens the panel is the lesser evil.
        this.showPanel();
      }
      // 拖动结束：若期间 web-bounds 上报被抑制（t14 #24），补一次最终尺寸。
      this._syncWebBounds();
    };
    this._onCollapse = () => {
      this.collapse();
    };
    // Renderer finished the collapse animation -> perform the actual resize.
    this._onCollapseDone = () => {
      if (this._animatingOut) this._finishCollapse();
    };
    // Renderer painted the new mode -> drop the anti-flash opacity hold.
    this._onPainted = () => this._reveal();
    this._onQuit = () => this.quit();

    // ---- embedded Web UI (t6) ----
    // Shell renderer reports #web-host rect -> position the WebContentsView.
    this._onWebBounds = (_e, b) => {
      if (!b || typeof b !== 'object') return;
      this._webBounds = b;
      // 拖动期间 renderer 的 ResizeObserver 每帧都因 setBounds→resize 回报
      // 中间态，再 setBounds 形成抖动（t14 #24）：拖动中只记录，drag-end 后补。
      if (!this.dragSession && this.web) this.web.setBounds(b);
    };
    // Error-page actions (renderer/web-preload.js).
    this._onWebRetry = () => {
      if (this.web) this.web.reload({ forceToken: true });
    };
    this._onWebStartDsh = () => {
      if (this.web) this.web.startDsh();
    };
    // The embedded page reports its right column opening/closing; the panel
    // grows outward instead of turning it into an overlay drawer.
    this._onResizeStart = (_e, side) => this._beginEdgeResize(side);
    this._onResizeMove = (_e, d) => this._applyEdgeResize(Number(d && d.dx) || 0, Number(d && d.dy) || 0);
    this._onRightbar = (_e, open) => {
      // Ignore what our own resize just triggered: widening/closing changes the
      // layout branch, which looks like a state change and would ping-pong.
      if (this._rightbarCooldownUntil && Date.now() < this._rightbarCooldownUntil) {
        diag(`rightbar report ignored (cooldown) open=${!!open}`);
        return;
      }
      this.setRightbar(!!open);
    };
    // The embedded page reports its light/dark theme; the WebEmbed forwards it
    // back here (web.onTheme -> _pushTheme) and we relay it to the shell.
    this._onWebTheme = (_e, payload) => {
      // Accept { theme: 'light'|'dark' } (t34) or a bare 'light'/'dark' string
      // (t31 backward compatibility).
      const theme = payload && typeof payload === 'object' && payload.theme ? payload.theme : payload;
      if (this.web) this.web.setEmbeddedTheme(theme);
    };
    // Command palette: execute a selected action by id, then close + re-attach
    // the embedded view (t35). Failures are logged to hud.log, never crash.
    this._onPaletteExec = (_e, payload) => {
      const id = payload && payload.id;
      const run = this._paletteItems && this._paletteItems.get(id);
      this._closePalette();
      if (!run) return;
      try {
        run();
      } catch (err) {
        this._log('palette action threw: ' + (err && err.message));
        console.error('[hud] palette action failed:', err);
      }
    };
    this._onPaletteOpenRequest = () => this._togglePalette();
    this._onPaletteClose = () => this._closePalette();

    ipcMain.on('hud:drag-start', this._onDragStart);
    ipcMain.on('hud:drag-move', this._onDragMove);
    ipcMain.on('hud:drag-end', this._onDragEnd);
    ipcMain.on('hud:collapse', this._onCollapse);
    ipcMain.on('hud:collapse-done', this._onCollapseDone);
    ipcMain.on('hud:painted', this._onPainted);
    ipcMain.on('hud:quit', this._onQuit);
    ipcMain.on('hud:web-bounds', this._onWebBounds);
    ipcMain.on('hud:web-retry', this._onWebRetry);
    ipcMain.on('hud:web-start-dsh', this._onWebStartDsh);
    ipcMain.on('hud:rightbar', this._onRightbar);
    ipcMain.on('hud:web-theme', this._onWebTheme);
    ipcMain.on('hud:resize-start', this._onResizeStart);
    ipcMain.on('hud:resize-move', this._onResizeMove);
    ipcMain.on('hud:resize-end', () => this._endEdgeResize(false));
    this._onContextMenu = () => {
      try {
        Menu.buildFromTemplate(this.buildContextMenu()).popup({ window: this.win });
      } catch (err) {
        this._log('context menu failed: ' + (err && err.message));
      }
    };
    ipcMain.on('hud:context-menu', this._onContextMenu);
    ipcMain.on('hud:palette-exec', this._onPaletteExec);
    ipcMain.on('hud:palette-close', this._onPaletteClose);
    ipcMain.on('hud:palette-open-request', this._onPaletteOpenRequest);
    this._onNotifyClear = () => this.clearNotify();
    ipcMain.on('hud:notify-clear', this._onNotifyClear);
    // 0.7.0 R-9: macro manager overlay IPC.
    this._onMacroSave = (_e, payload) => this._saveMacro(payload);
    this._onMacroDelete = (_e, payload) => this._deleteMacro(payload);
    this._onMacroClose = () => this._closeMacroManager();
    this._onMacroRefresh = () => this._sendMacroData();
    ipcMain.on('hud:macro-save', this._onMacroSave);
    ipcMain.on('hud:macro-delete', this._onMacroDelete);
    ipcMain.on('hud:macro-hide', this._onMacroClose);
    ipcMain.on('hud:macro-refresh', this._onMacroRefresh);
    this._onWhatsNewHide = () => this._closeWhatsNew();
    ipcMain.on('hud:whats-new-hide', this._onWhatsNewHide);
    this._onOpenExternal = (_e, payload) => {
      const url = String((payload && payload.url) || '');
      // Only https GitHub links: the overlay must never become an open-anything bridge.
      if (!/^https:\/\/(www\.)?github\.com\//i.test(url)) {
        this._log('whats-new: refused external url');
        return;
      }
      shell.openExternal(url).catch((err) => this._log('whats-new: openExternal failed: ' + (err && err.message)));
    };
    ipcMain.on('hud:open-external', this._onOpenExternal);
  }

  // Re-apply the last reported #web-host rect (called after a drag so any
  // web-bounds updates suppressed while dragging settle to the final size).
  _syncWebBounds() {
    if (this.web && this._webBounds) this.web.setBounds(this._webBounds);
  }

  // Command palette (t35). The embedded DSH UI is a native WebContentsView that
  // sits on top of the shell DOM, so opening the palette detaches it first and
  // closing re-attaches it (restoring focus to the input). Actions are the
  // right-click menu items plus three built-ins; the renderer only ever sees
  // { id, label } — handlers stay here in the main process.
  // Ctrl+K and the toolbar button both toggle: pressing again must close the
  // palette (user 2026-11-10).
  _togglePalette() {
    if (this._paletteOpen) {
      this._closePalette();
      return;
    }
    if (this._whatsNewOpen) this._closeWhatsNew();
    this._openPalette();
  }

  _openPalette() {
    if (this.mode !== 'panel' || this._paletteOpen) return;
    // One overlay at a time (user 2026-12-04): the macro manager owns the
    // detached-web state, so opening the palette must close it first —
    // otherwise the manager ends up behind the re-attached native view.
    if (this._macroManagerOpen) this._closeMacroManager();
    this._refreshBalance(false);
    const builtin = [
      { id: 'open-dsh-desktop', label: '打开 DSH 桌面窗口', run: () => this._openDshDesktop() },
      { id: 'open-dsh-panel', label: '打开 DSH 浮窗', run: () => this.showPanel() },
      { id: 'token-topup', label: 'Token 补充', run: () => this._openTokenWindow() },
      { id: 'check-update', label: '检查更新', run: () => this._checkUpdate().catch(() => {}) },
      { id: 'whats-new', label: '更新公告 · v' + (releaseNotes.version || ''), run: () => this._openWhatsNew() },
      // 0.8.0 R-5: balance is no longer a footer line — it is an action.
      { id: 'balance', label: this._balanceLabel(), run: () => this._showBalance() },
      // 0.7.0 R-9: open the macro manager overlay (list/add/edit/delete).
      { id: 'macro-manage', label: '宏 · 管理…', run: () => this._openMacroManager() },
      // 测试项：只验证「仓库改动 → 构建 → 运行中的面板」这条通路，不做任何事。
    ];
    if (this._pluginUpdate) {
      builtin.push({
        id: 'plugin-update',
        label: `插件有新版本 v${this._pluginUpdate.latest}（复制升级命令）`,
        run: () => this._copyPluginGuide(),
      });
    }
    // 0.6.0: quick macros. Selecting one copies the text and opens the panel so
    // the user can paste it into the composer (no guessing at DSH internals).
    for (const m of this._macros) {
      builtin.push({
        id: `macro-${m.id}`,
        label: `${m.builtin ? '宏' : '我的宏'} · ${m.label}`,
        run: () => this._copyMacro(m),
      });
    }
    const items = builtin.slice();
    try {
      extensionMenuItems({ hud: this }).forEach((item, i) => {
        if (!item || !item.label) return;
        items.push({ id: `ext-${i}`, label: item.label, run: () => item.click({ hud: this }) });
      });
    } catch (err) {
      console.error('[hud] palette: extension items failed:', err && err.message);
    }
    this._paletteItems = new Map(items.map((it) => [it.id, it.run]));
    this._paletteOpen = true;
    this._log('palette open request (toggling)');
    this.web.detach(); // hide the native view so the DOM palette is clickable
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('hud:palette-open', {
        items: items.map(({ id, label }) => ({ id, label })),
      });
    }
  }

  // 0.8.0 R-5: ask the host plugin for a live balance refresh. Best effort:
  // resolves null when the plugin is absent or slow, so the toast still shows
  // the cached value instead of hanging.
  _requestBalanceRefresh() {
    return new Promise((resolve) => {
      // 0.8.0: never send an IPC action an older plugin does not implement — it
      // would read `balance` as "focus the DSH window" and pop the desktop app.
      const capsFile = path.join(process.env.LOCALAPPDATA || '', 'dsh-hud', 'plugin-caps.json');
      const caps = balance.readPluginCaps(capsFile);
      if (!caps || !caps.capabilities.includes('balance')) {
        this._log(
          'balance refresh skipped: ' +
            (caps ? `plugin ${caps.version} has no balance capability` : 'no plugin capabilities file'),
        );
        resolve(null);
        return;
      }
      const dir = this._ipcDir();
      const id = `${process.pid}-bal-${Date.now()}`;
      try {
        fs.mkdirSync(dir, { recursive: true });
        const tmp = path.join(dir, `request.${process.pid}.tmp`);
        fs.writeFileSync(tmp, JSON.stringify({ id, action: 'balance', at: Date.now() }));
        fs.renameSync(tmp, path.join(dir, 'request.json'));
      } catch (err) {
        this._log('balance refresh request failed: ' + (err && err.message));
        resolve(null);
        return;
      }
      const started = Date.now();
      const poll = () => {
        if (Date.now() - started > 3000) {
          this._log('balance refresh timeout');
          resolve(null);
          return;
        }
        try {
          const res = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
          if (res && res.id === id) {
            resolve({ ok: !!res.ok, out: String(res.out || '') });
            return;
          }
        } catch {
          /* not written yet */
        }
        setTimeout(poll, 200);
      };
      setTimeout(poll, 300);
    });
  }

  // 0.8.0: say *why* there is no number instead of showing a bare "余额" — a
  // silent "余额" reads like a wrong value (user 2026-12-04).
  _balanceLabel() {
    if (this._balance) return `余额 · ${this._balance}`;
    if (this._balanceHint && /未配置|not configured/i.test(this._balanceHint)) return '余额（未配置）';
    return '余额（更新失败）';
  }

  // 0.8.0 R-5: show the account balance as a toast instead of a permanent
  // footer line under the palette.
  async _showBalance() {
    // Real-time: ask the host plugin to hit the API right now (it owns the key
    // and the credential store), then read whatever it wrote back.
    this._log('palette: balance refresh requested');
    await this._requestBalanceRefresh();
    this._refreshBalance(true);
    const detail = this._balanceDetail ? `\n${this._balanceDetail}` : '';
    const body = this._balance
      ? `当前余额：${this._balance}${detail}`
      : (this._balanceHint ||
        '获取余额失败：插件没有返回数据。重启 DSH 桌面端后再试。');
    this._log('palette: balance ' + (this._balance || 'unavailable'));
    try {
      const { Notification } = require('electron');
      if (Notification && Notification.isSupported()) {
        new Notification({ title: 'DSH 助手 · 余额', body, silent: true }).show();
      }
    } catch (err) {
      this._log('balance toast failed: ' + (err && err.message));
    }
  }

  _closePalette() {
    if (!this._paletteOpen) return;
    this._paletteOpen = false;
    this._paletteItems = null;
    this._log('palette closed');
    // Hide the DOM overlay as well: main can close the palette on its own
    // (⌘ toggle / Ctrl+K / collapse), so the renderer would otherwise keep the
    // panel visible above the re-attached view.
    if (this.win && !this.win.isDestroyed()) {
      try { this.win.webContents.send('hud:palette-close'); } catch { /* gone */ }
    }
    // Re-attach the embedded view and give focus back to its input — unless
    // the macro manager is the overlay that still owns the detached view.
    if (this.web && !this._macroManagerOpen && !this._whatsNewOpen) {
      this.web.attach();
      this.web.focus();
    }
  }

  // Push the embedded page's theme to the shell renderer (t34). The panel and
  // the capsule live in the same BrowserWindow, so one 'hud:theme' message
  // switches the body class for both states; the shell defaults to dark. The
  // value is also persisted so the next launch paints the cached theme instead
  // of flashing the dark default while the embedded page boots.
  _pushTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    this._saveTheme(t);
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('hud:theme', t);
    }
  }

  _themeFile() {
    try {
      return path.join(app.getPath('userData'), 'theme.json');
    } catch (_) {
      return null;
    }
  }

  // Best-effort persistence (atomic tmp+rename, same pattern as window-state.js).
  _saveTheme(theme) {
    const p = this._themeFile();
    if (!p) return;
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ theme }, null, 2), 'utf8');
      fs.renameSync(tmp, p);
    } catch (e) {
      console.error('[hud] theme save failed:', e && e.message);
    }
  }

  _loadTheme() {
    const p = this._themeFile();
    if (p) {
      try {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (parsed && parsed.theme === 'light') return 'light';
        if (parsed && parsed.theme === 'dark') return 'dark';
      } catch (_) {
        /* fall through to the OS hint */
      }
    }
    // L1: no cached theme yet (very first launch). Starting from the OS
    // preference avoids painting the dark shell and then flipping to light.
    try {
      return nativeTheme && nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    } catch (_) {
      return null;
    }
  }

  // Release every global listener this window registered (t14 #19). The
  // BrowserWindow's own events (blur/focus/resize/move/…) die with the window,
  // but ipcMain and screen are process-global, so they must be removed by name
  // to keep a future "close then reopen" (or a second window) from registering
  // duplicate handlers — one click moving the window twice.
  destroy() {
    if (this.selectionHotkey) {
      try { globalShortcut.unregister(this.selectionHotkey); } catch { /* gone */ }
      this.selectionHotkey = null;
    }
    if (this._toast) {
      try {
        this._toast.destroy();
      } catch {
        /* already gone */
      }
      this._toast = null;
    }
    this._endEdgeResize(true);
    if (this.web) {
      this.web.destroy();
      this.web = null;
    }

    if (this._deferredReloadTimer) {
      clearTimeout(this._deferredReloadTimer);
      this._deferredReloadTimer = null;
    }

    if (this._revealTimer) {
      clearTimeout(this._revealTimer);
      this._revealTimer = null;
    }

    const ipcPairs = [
      ['hud:drag-start', this._onDragStart],
      ['hud:drag-move', this._onDragMove],
      ['hud:drag-end', this._onDragEnd],
      ['hud:collapse', this._onCollapse],
      ['hud:collapse-done', this._onCollapseDone],
      ['hud:painted', this._onPainted],
      ['hud:quit', this._onQuit],
      ['hud:web-bounds', this._onWebBounds],
      ['hud:web-retry', this._onWebRetry],
      ['hud:web-start-dsh', this._onWebStartDsh],
      ['hud:rightbar', this._onRightbar],
      ['hud:web-theme', this._onWebTheme],
      ['hud:resize-start', this._onResizeStart],
      ['hud:resize-move', this._onResizeMove],
      ['hud:context-menu', this._onContextMenu],
      ['hud:palette-exec', this._onPaletteExec],
      ['hud:palette-close', this._onPaletteClose],
      ['hud:palette-open-request', this._onPaletteOpenRequest],
      ['hud:macro-save', this._onMacroSave],
      ['hud:macro-delete', this._onMacroDelete],
      ['hud:macro-hide', this._onMacroClose],
      ['hud:macro-refresh', this._onMacroRefresh],
      ['hud:whats-new-hide', this._onWhatsNewHide],
      ['hud:open-external', this._onOpenExternal],
    ];
    for (const [channel, fn] of ipcPairs) {
      if (fn) ipcMain.removeListener(channel, fn);
    }

    if (this._reclamp) {
      screen.removeListener('display-added', this._reclamp);
      screen.removeListener('display-removed', this._reclamp);
      screen.removeListener('display-metrics-changed', this._reclamp);
    }

    if (this._collapseTimer) {
      clearTimeout(this._collapseTimer);
      this._collapseTimer = null;
    }
  }
}

module.exports = HudWindow;

// Reveal handshake: how long to wait for the renderer's paint ack before
// showing the window anyway (a dropped ack must never leave it invisible).
const REVEAL_FALLBACK_MS = 160;
// R-6: while one approval is already open, remind at most this often.
const PENDING_TOAST_COOLDOWN_MS = 30_000;
// P-19: a long-lived watcher streams the foreground process name; the badge
// only clears on two consecutive DSH samples. DSH sends a foreground heartbeat
// at most every 5 s while it stays in front, and now sends an explicit "other"
// message when it loses focus. FOCUS_FRESH_MS is only the fallback for an old
// plugin (no "other" message), so it must cover the 5 s heartbeat plus margin.
const FOCUS_FRESH_MS = 7000;
