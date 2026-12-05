'use strict';

// R-6 fallback: an in-app toast card.
//
// Windows toasts go through WinRT and need a registered AppUserModelID; on some
// portable installs Electron reports Notification.isSupported() === false and
// the reminder would silently vanish. This card is a small always-on-top,
// non-focusable window that behaves like a toast: bottom-right corner, auto
// hides, click opens the panel. It never steals focus.

const path = require('path');
const { BrowserWindow, screen } = require('electron');

const WIDTH = 384;
const HEIGHT = 100;
const MARGIN = 16;
const TTL_MS = 8000;

function cardHtml(title, body) {
  const esc = (s) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:transparent;font-family:"Microsoft YaHei UI","Segoe UI",sans-serif;-webkit-user-select:none;}
  .card{box-sizing:border-box;height:100%;display:flex;flex-direction:column;justify-content:center;gap:6px;
        padding:14px 16px;border-radius:14px;background:#151827;border:1px solid rgba(120,150,255,.30);
        box-shadow:0 12px 32px rgba(0,0,0,.45);color:#e8ecff;cursor:pointer;}
  .title{font-size:13px;font-weight:600;color:#8fb4ff;letter-spacing:.02em;}
  .body{font-size:12px;line-height:1.4;color:#cfd6ee;overflow-wrap:anywhere;}
  .hint{margin-top:2px;font-size:11px;color:#8a93b0;}
  </style></head><body>
  <div class="card" id="card">
    <div class="title">${esc(title)}</div>
    <div class="body">${esc(body)}</div>
    <div class="hint">点这里打开面板</div>
  </div>
  <script>
    const open = () => { location.href = 'hud-toast:open'; };
    document.getElementById('card').addEventListener('click', open);
  </script>
  </body></html>`;
}

class Toast {
  constructor(opts = {}) {
    this._log = typeof opts.log === 'function' ? opts.log : () => {};
    this.win = null;
    this.timer = null;
    this._onOpen = null;
  }

  _create() {
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      frame: false,
      transparent: false,
      backgroundColor: '#151827',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      focusable: false,
      show: false,
      hasShadow: false,
      alwaysOnTop: true,
      webPreferences: { contextIsolation: true, sandbox: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.on('closed', () => {
      this.win = null;
    });
    const onCardLink = (event, url) => {
      if (!String(url).startsWith('hud-toast:')) return;
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      this.hide();
      if (typeof this._onOpen === 'function') {
        try {
          this._onOpen();
        } catch (err) {
          this._log('toast click failed: ' + (err && err.message));
        }
      }
    };
    win.webContents.on('will-navigate', onCardLink);
    // Newer Electron can route custom-scheme navigations through
    // will-frame-navigate instead of will-navigate; listen to both.
    if (typeof win.webContents.on === 'function') {
      try {
        win.webContents.on('will-frame-navigate', (event) => onCardLink(event, event && event.url));
      } catch {
        /* older Electron without this event */
      }
    }
    this.win = win;
    return win;
  }

  show({ title, body, onOpen } = {}) {
    const win = this.win && !this.win.isDestroyed() ? this.win : this._create();
    this._onOpen = onOpen || null;
    const html = cardHtml(title || 'DSH 助手', body || '');
    const loaded = win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    if (loaded && typeof loaded.catch === 'function') {
      loaded.catch((err) => this._log('toast load failed: ' + (err && err.message)));
    }
    const area = screen.getPrimaryDisplay().workArea;
    win.setPosition(
      Math.round(area.x + area.width - WIDTH - MARGIN),
      Math.round(area.y + area.height - HEIGHT - MARGIN),
    );
    if (typeof win.showInactive === 'function') win.showInactive();
    else win.show();
    // Re-assert on top after showing: some shells (WeChat mini-program, full
    // screen launchers) grab the top spot between create() and show().
    win.setAlwaysOnTop(true, 'screen-saver');
    if (typeof win.moveTop === 'function') win.moveTop();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.hide(), TTL_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    return true;
  }

  hide() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  destroy() {
    this.hide();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

module.exports = { Toast, cardHtml, WIDTH, HEIGHT, TTL_MS };
