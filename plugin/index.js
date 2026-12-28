/**
 * DSH HUD — token bridge + optional floating-window integration (t2 + t7 + t10).
 *
 * On activation it:
 *   1. publishes the authenticated DSH Web URL (with a fresh `?token=`) to
 *      `%LOCALAPPDATA%\dsh-hud\discovery.json` (t2);
 *   2. brings the Electron HUD app up when needed. There are three paths:
 *        - `autoStartWithDsh` (DEFAULT ON): a Windows scheduled task
 *          (`dsh-hud-launch`) created via PowerShell, which runs outside this
 *          process tree with a normal token, so no UAC prompt appears;
 *        - login Startup entry (written by the first-run `autostart` install);
 *        - two opt-in low-level paths, both default OFF: `spawnApp` (node.exe
 *          launcher as a direct subprocess — crashes inside this host:
 *          crashpad_client_win.cc:867, exit 0xFFFF7003) and `shellLaunch`
 *          (ask Explorer to run a generated .cmd — needs a human click).
 *      `/dsh-hud on|off|status` start/stop/report the capsule; `toggle|show|
 *      hide|reload` drive an already-running one.
 *      NOTE: this host process is Medium integrity (it can write
 *      %LOCALAPPDATA%), unlike the Low-IL shells the agent tools run in. That
 *      is what makes the `ipc/request.json` desktop-focus bridge work.
 *   3. watches for a Web-UI origin change (DSH web server rebinding to another
 *      port inside the same host process) and notifies the HUD to reload;
 *   4. registers the `/dsh-hud` command to open/hide the floating panel;
 *   5. on dispose, terminates the child, removes all files, and unregisters
 *      the command (no leftover process after DSH exits / uninstall).
 *
 * Service access is defensive (`ctx.get(...)` + undefined checks) so the
 * plugin degrades to the t2 token-bridge behavior when a service is absent.
 *
 * Verified against the live Host Service directory (cordis_inspect_query):
 *   - webApp.getAdvertisedUrl(): string
 *   - connection.authenticatedUrl(baseUrl): string   (fresh one-shot login token)
 *   - webServer.getOrigin(): string
 *   - subprocess.spawn(spec: SubprocessSpawnSpec): SubprocessHandle
 *   - commands.register(definition: CommandDefinition): () => void
 *
 * Notification contract (see docs/plugin-app-bridge.md):
 *   - `%LOCALAPPDATA%\dsh-hud\control.json` = { seq, action, at } — bumped on
 *     reload / show / hide / toggle; written via a unique tmp name + atomic
 *     rename (seq + pid), safe for concurrent writers and fs.watch.
 *   - newline-delimited JSON on the child's stdin (stdio.stdin: 'pipe'):
 *     { "type": "reload" | "show" | "hide" | "toggle", "seq": N }
 */
import { mkdir, writeFile, rename, rm, readdir, readFile, stat } from 'node:fs/promises';
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn, spawnSync } from 'node:child_process';

// Cordis 4 (DSH 0.3.x) moved the root context from `ctx.root` to
// `ctx[Context.root]` (`Symbol.for('cordis.root')`); reading `ctx.root` on the
// new runtime throws "cannot get property \"root\" without inject". Read the
// symbol first and fall back to the old property only when it is readable.
const CORDIS_ROOT = Symbol.for('cordis.root');
function rootContextOf(ctx) {
  if (!ctx) return ctx;
  try {
    const root = ctx[CORDIS_ROOT];
    if (root) return root;
  } catch {
    /* not a Cordis context */
  }
  try {
    if (ctx.root) return ctx.root;
  } catch {
    /* Cordis 4 without inject: no legacy root */
  }
  return ctx;
}

const SELECTION_PS = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName UIAutomationClient',
  'Add-Type -AssemblyName UIAutomationTypes',
  '$f = [System.Windows.Automation.AutomationElement]::FocusedElement',
  'if (-not $f) { Write-Output ""; exit 0 }',
  '$p = $f.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)',
  '$r = $p.GetSelection()',
  'if (-not $r -or $r.Length -eq 0) { Write-Output ""; exit 0 }',
  'Write-Output $r[0].GetText(-1)',
].join("; ");

function captureSelectionText() {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SELECTION_PS], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('uia timeout')); }, 4000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('uia exit ' + code + (err ? ': ' + err.trim().slice(0, 200) : '')));
      const text = out.replace(/\r/g, '').replace(/\n$/, '');
      if (!text.trim()) return reject(new Error('uia empty'));
      resolve(text);
    });
  });
}
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Diagnostics log. Overridable via DSH_HUD_DIAG_FILE (t15 #22: the path used
// to be hard-coded and unroutable on other machines). Rotated at 512 KB.
// Default lives under the OS temp dir: the host runtime runs at Low Mandatory
// Level and cannot write %LOCALAPPDATA% (t16 B4), but temp is always writable.
const DEFAULT_DIAG_FILE = path.join(os.tmpdir(), 'dsh-hud-plugin-diag.log');
const DIAG_MAX_BYTES = 512 * 1024;
// A discovery entry this fresh, owned by a live process, means the HUD is
// probably already up; a re-apply must not spawn a duplicate (t15 #21).
const FRESH_DISCOVERY_MS = 30_000;
// A *.tmp younger than this may belong to a write that is still in flight (this
// apply, a refresh tick, or another plugin instance). Only older leftovers from
// a crashed process are deleted (t16 B1: an unguarded sweep raced with our own
// discovery.json.tmp and made its rename fail with ENOENT).
const STALE_TMP_MS = 60_000;

// Repo root derived from this bundle's own location: <repo>/plugin/index.js →
// <repo>/. A fresh clone works without editing any path (t27 portability).
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_ELECTRON = path.join(REPO_ROOT, 'runtime', 'node_modules', 'electron', 'dist', 'electron.exe');
const DEFAULT_APP_DIR = path.join(REPO_ROOT, 'app');
const DEFAULT_LAUNCHER = path.join(REPO_ROOT, 'app', 'scripts', 'launch-hud.cjs');
// nodePath has no static default: env DSH_HUD_NODE → config.local.json.nodePath →
// process.execPath (the host is Node). See apply().
const LOCAL_CONFIG_FILE = path.join(REPO_ROOT, 'config.local.json');
// The DSH desktop app is a separate installed program, not part of this repo, so
// it cannot be derived from REPO_ROOT. Override via DSH_HUD_DSH_EXE or
// config.local.json.dshExe (t27).
// No machine-specific default: the HUD resolves the desktop exe (config /
// auto-detect) and sends it with the request; when nothing is known this stays
// empty and the request degrades to "focus the window by title only".
const DEFAULT_DSH_EXE = '';
// P-15-1: keyed by (pid, state dir, HUD dir) so a duplicate apply() in the same
// process is skipped, while tests that mount several isolated instances still run.
const APPLIED_KEYS = new Set();

const DEFAULT_REFRESH_MS = 15_000;
const DEFAULT_RESPAWN_DELAY_MS = 3_000;
const DEFAULT_MAX_RESPAWNS = 5;
// Reset the respawn counter only after a child has survived this long, so a
// persistent crash loop still trips maxRespawns (t8 D1) but a rare crash does
// not permanently disable auto-restart.
const STABLE_MS = 30_000;

// P-13: an unsigned exe that a background process launches can be frozen by
// Chinese AV suites (悟空/360/火绒/Defender) with no error at all — the user
// just sees "nothing happened". Whenever a launch fails or the child dies
// right away, say this instead of failing silently.
// P-14(A): the plugin never replaces its own files. DSH loads plugin code once
// per process (a self-update would still need a DSH restart), and pnpm owns
// node_modules (it would restore the tree on the next install). So the plugin
// only *notices* a newer npm release and hands the hint to the HUD.
const NPM_LATEST_URL = 'https://registry.npmjs.org/dsh-hud-capsule/latest';
const PLUGIN_UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
const PLUGIN_UPDATE_TIMEOUT_MS = 10_000;

const LAUNCH_BLOCKED_HINT =
  'DSH HUD 没有起来时，多半是被安全软件（悟空/360/火绒/Windows Defender）拦截了：' +
  '把 DSH HUD.exe 加进信任/白名单，或手动双击安装目录里的 DSH HUD.lnk 启动一次；' +
  '详见 README 的「安全软件拦截」一节';

function hudDir() {
  const base = process.env.LOCALAPPDATA;
  if (!base) throw new Error('LOCALAPPDATA is not set on this platform');
  return path.join(base, 'dsh-hud');
}

function discoveryFile() {
  return path.join(hudDir(), 'discovery.json');
}

function controlFile() {
  return path.join(hudDir(), 'control.json');
}

function pluginUpdateFile() {
  return path.join(hudDir(), 'plugin-update.json');
}

// This bundle's own version: <repo>/plugin/index.js → <repo>/package.json.
function pluginVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

function versionParts(v) {
  return String(v || '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
}

function isNewerVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const da = x[i] || 0;
    const db = y[i] || 0;
    if (da !== db) return da > db;
  }
  return false;
}

function portOf(urlString) {
  if (!urlString) return null;
  try {
    const url = new URL(urlString);
    return url.port || (url.protocol === 'https:' ? '443' : '80');
  } catch {
    return null;
  }
}

function originOf(urlString) {
  if (!urlString) return null;
  try {
    const url = new URL(urlString);
    return `${url.protocol}//${url.host}`;
  } catch {
    return urlString;
  }
}

function readJsonFileSync(file) {
  try {
    const obj = JSON.parse(readFileSync(file, 'utf8'));
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

// <repo>/config.local.json is the shared, git-ignored local override (same field
// names as the app side). Env vars (DSH_HUD_*) win over it; derived defaults
// apply when neither is set. Missing / unparseable → {} (t27).
function readLocalConfig() {
  const obj = readJsonFileSync(LOCAL_CONFIG_FILE);
  return obj || {};
}

// --- HUD / DSH desktop location (t36 P-02) -------------------------------
// The plugin must find the user's installed HUD (a portable Release folder) and
// the separate DSH desktop app, instead of assuming this repo is present. Both
// resolvers are pure (every path injectable) so they can be unit-tested and
// printed with `node -e` without mounting a full Cordis host.
// P-06: the packaged exe now lives in <root>/app/DSH HUD.exe (new layout); the
// old layout had it flat at <root>/DSH HUD.exe. The portable root (where the
// launcher and the writable udd/ live) is the parent of the app/ subdir in the
// new layout, and the exe's own dir in the old one.
function portableRootOf(exePath) {
  const dir = path.dirname(exePath);
  if (path.basename(dir).toLowerCase() === 'app') return path.dirname(dir);
  return dir;
}

export function resolveHud(opts = {}) {
  const localAppData = opts.localAppData ?? process.env.LOCALAPPDATA ?? '';
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const exePath = opts.exePath; // already-resolved explicit exe path
  const hudDir = opts.hudDir; // already-resolved explicit dir holding DSH HUD.exe

  if (exePath) {
    return existsSync(exePath)
      ? { found: true, mode: 'exe', exe: exePath, dir: path.dirname(exePath), root: portableRootOf(exePath) }
      : { found: false, mode: 'exe', reason: '未找到 HUD：exePath 指向的 exe 不存在（' + exePath + '）' };
  }
  if (hudDir) {
    // P-06: new layout (<root>/app/DSH HUD.exe) first, then the old flat one.
    const newExe = path.join(hudDir, 'app', 'DSH HUD.exe');
    const oldExe = path.join(hudDir, 'DSH HUD.exe');
    if (existsSync(newExe)) return { found: true, mode: 'exe', exe: newExe, dir: path.dirname(newExe), root: hudDir };
    if (existsSync(oldExe)) return { found: true, mode: 'exe', exe: oldExe, dir: path.dirname(oldExe), root: hudDir };
    return { found: false, mode: 'dir', reason: '未找到 HUD：hudDir 目录下没有 DSH HUD.exe（' + hudDir + '）' };
  }

  const candidates = [
    // P-06: new layout (<root>/app/DSH HUD.exe) first, then the old flat one.
    localAppData ? path.join(localAppData, 'DSH HUD', 'app', 'DSH HUD.exe') : '',
    localAppData ? path.join(localAppData, 'Programs', 'DSH HUD', 'app', 'DSH HUD.exe') : '',
    path.join(repoRoot, 'dist', 'win-unpacked', 'app', 'DSH HUD.exe'),
    localAppData ? path.join(localAppData, 'DSH HUD', 'DSH HUD.exe') : '',
    localAppData ? path.join(localAppData, 'Programs', 'DSH HUD', 'DSH HUD.exe') : '',
    path.join(repoRoot, 'dist', 'win-unpacked', 'DSH HUD.exe'),
  ];
  for (const exe of candidates) {
    if (exe && existsSync(exe)) return { found: true, mode: 'exe', exe, dir: path.dirname(exe), root: portableRootOf(exe) };
  }

  const devElectron = opts.devElectron ?? DEFAULT_ELECTRON;
  const devAppDir = opts.devAppDir ?? DEFAULT_APP_DIR;
  const devLauncher = opts.devLauncher ?? DEFAULT_LAUNCHER;
  if (existsSync(devElectron) && existsSync(devAppDir)) {
    return { found: true, mode: 'dev', electron: devElectron, appDir: devAppDir, launcher: devLauncher };
  }

  return {
    found: false,
    mode: 'missing',
    reason: '未找到 HUD，请下载 Release 包解压后设置 hudDir 或 DSH_HUD_DIR',
  };
}

// --- first-run app install (npm one-click) --------------------------------
// Installed from npm, the package only carries the plugin: the ~150 MB desktop
// app lives in a GitHub Release. On first activation — and only when no HUD is
// resolvable — download that zip, verify its sha256, and extract it into
// %LOCALAPPDATA%\\DSH HUD, so "install by package name" really is one click.
const RELEASE_API = 'https://api.github.com/repos/suianest/dsh-hud/releases/latest';
const AUTO_INSTALL_DIR = () => path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'DSH HUD');

// GitHub is unreliable behind the GFW, and a 150 MB body can stall forever, so
// every request gets a hard timeout and the download walks a mirror list
// (same proxies the standalone installer uses). Measured 2026-11-16: direct
// github.com ~15 KB/s with resets; ghproxy.net / gh-proxy.com ~110 KB/s; the
// ghfast.top proxy the installer used first was unreachable. — t40 P-04
const RELEASE_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 600_000;
const MIRROR_PREFIXES = ['https://ghproxy.net/', 'https://gh-proxy.com/', 'https://ghfast.top/'];

async function fetchWithTimeout(url, ms, init = {}) {
  const res = await fetch(url, {
    redirect: 'follow',
    ...init,
    signal: AbortSignal.timeout(ms),
  });
  if (!res.ok || !res.body) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res;
}

async function downloadTo(url, dest) {
  const once = async (u) => {
    const res = await fetchWithTimeout(u, DOWNLOAD_TIMEOUT_MS, {
      headers: { 'user-agent': 'dsh-hud-plugin' },
    });
    await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  };
  const sources = [url, ...MIRROR_PREFIXES.map((p) => p + url)];
  let lastErr;
  for (const src of sources) {
    try {
      await once(src);
      return dest;
    } catch (err) {
      lastErr = err;
      await rm(dest, { force: true }).catch(() => {});
    }
  }
  throw lastErr;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

export async function installHudApp(opts = {}) {
  if (process.platform !== 'win32') return { ok: false, message: 'only supported on Windows' };
  const dir = opts.dir || AUTO_INSTALL_DIR();
  const relRes = await fetchWithTimeout(RELEASE_API, RELEASE_TIMEOUT_MS, {
    headers: { 'user-agent': 'dsh-hud-plugin' },
  });
  const rel = await relRes.json();
  const asset = (rel.assets || []).find((a) => /^DSH-HUD-.*-win-x64\.zip$/.test(a.name));
  if (!asset) return { ok: false, message: 'release has no win-x64 zip' };
  const zip = path.join(os.tmpdir(), 'dsh-hud-' + (asset.id || Date.now()) + '.zip');
  await downloadTo(asset.browser_download_url, zip);
  const size = statSync(zip).size;
  if (asset.size && size !== asset.size) {
    await rm(zip, { force: true });
    throw new Error('size mismatch: expected ' + asset.size + ' got ' + size);
  }
  const digest = (asset.digest || '').replace(/^sha256:/, '').toLowerCase();
  if (digest) {
    const got = await sha256File(zip);
    if (got !== digest) {
      await rm(zip, { force: true });
      throw new Error('sha256 mismatch: expected ' + digest + ' got ' + got);
    }
  } else {
    // Older assets may not carry a digest; size is still enforced above.
    console.error('[dsh-hud] release asset has no sha256 digest; size check only');
  }
  await mkdir(dir, { recursive: true });
  const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
  const ps = 'Expand-Archive -LiteralPath ' + q(zip) + ' -DestinationPath ' + q(dir) + ' -Force';
  await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Expand-Archive exit ' + code))));
  });
  await rm(zip, { force: true });
  const exe = path.join(dir, 'app', 'DSH HUD.exe');
  return existsSync(exe)
    ? { ok: true, dir, message: 'installed ' + exe }
    : { ok: false, message: 'extracted but app/DSH HUD.exe is missing in ' + dir };
}

export function resolveDesktopExe(opts = {}) {
  const localAppData = opts.localAppData ?? process.env.LOCALAPPDATA ?? '';
  const explicit = opts.desktopExe;
  if (explicit) {
    // Explicit but missing → empty ("focus by title only"), never throw.
    return existsSync(explicit) ? explicit : '';
  }
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const candidates = [
    localAppData ? path.join(localAppData, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe') : '',
    localAppData ? path.join(localAppData, 'DeepSeek Harness', 'DeepSeek Harness.exe') : '',
    path.join(pf, 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    path.join(pf86, 'DeepSeek Harness', 'DeepSeek Harness.exe'),
  ];
  for (const exe of candidates) {
    if (exe && existsSync(exe)) return exe;
  }
  return '';
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but we lack permission to signal it.
    return Boolean(err) && err.code === 'EPERM';
  }
}

function ageMsOf(updatedAt) {
  if (typeof updatedAt !== 'string') return Infinity;
  const t = Date.parse(updatedAt);
  return Number.isNaN(t) ? Infinity : Date.now() - t;
}


/**
 * Decide what the host should do with one IPC request file.
 *
 * Extracted from the poll loop so the two-different-ids ping-pong can be tested
 * without a live host: a request is only skipped when its own id was already
 * handled (or when it never had an id), and `at` is accepted as an epoch number
 * or an ISO string — the previous version compared only numbers, so a string
 * timestamp skipped the TTL check and replayed its action on every tick.
 *
 * @param {{id?: string, at?: number|string}|null|undefined} req
 * @param {Set<string>} handledIds ids already processed since apply()
 * @param {number} [now] current epoch ms
 * @param {number} [ttlMs] how old a request may be and still run
 * @returns {'skip'|'expired'|'handle'}
 */
export function requestVerdict(req, handledIds, now = Date.now(), ttlMs = 120_000) {
  if (!req || typeof req !== 'object' || !req.id) return 'skip';
  if (handledIds && handledIds.has(req.id)) return 'skip';
  const stamp = typeof req.at === 'number' ? req.at : Date.parse(String(req.at ?? ''));
  if (Number.isFinite(stamp) && now - stamp > ttlMs) return 'expired';
  return 'handle';
}

// --- turn-done notifications (control.json action: "notify") ----------------
// One normally finished conversation turn is a "done" ping for the capsule, but
// turns end far faster than anyone wants to be pinged, so:
//   - one session is counted at most once per minute (NOTIFY_DEDUPE_MS);
//   - whatever lands in the next 5 s is fused into ONE control write whose
//     `count` says how many turns finished (NOTIFY_FLUSH_MS).
// Aborted / blocked / error / max-tokens / interrupted / forked endings are NOT
// "task done" (they need the user's attention), and a subagent finishing is
// internal noise. The listener must never influence the turn itself, so the
// handler swallows every error and DSH_HUD_NO_NOTIFY=1 registers nothing at all.
export const NOTIFY_DEDUPE_MS = 60_000;
export const NOTIFY_FLUSH_MS = 5_000;
const STATUS_HEARTBEAT_MS = Number(process.env.DSH_HUD_STATUS_HEARTBEAT_MS || 15_000) || 15_000;
const BALANCE_REFRESH_MS = 60_000;
const BALANCE_TIMEOUT_MS = 10_000;
const BALANCE_API_URL = 'https://api.deepseek.com/user/balance';
const BALANCE_HINT_TEXT = '余额未配置（config.json 填 apiKey 或设置 DEEPSEEK_API_KEY）';

/**
 * Pure gate for one Host `session/event` payload: announce only a normally
 * completed turn of a top-level conversation.
 *
 * @param {{type?: string, data?: {reason?: {kind?: string}}}|null|undefined} event
 * @param {{id?: string, header?: {origin?: string, id?: string}}|null|undefined} session
 * @returns {boolean}
 */
export function shouldNotifyTurn(event, session) {
  if (!event || event.type !== 'turn/end') return false;
  if (event.data?.reason?.kind !== 'completed') return false;
  return session?.header?.origin !== 'subagent';
}

/**
 * Pure gate for one Host `session/event` payload: flag a turn that is blocked
 * waiting for a human (approval / question). DSH reports this portably as
 * `turn/end` with `reason.kind === 'blocked'`.
 */
/**
 * Register the `session/event` listener that converts finished turns into
 * `control.json` notifications. Lives outside apply() so the handler, the 60 s
 * dedupe window and the 5 s coalescing can be tested with a fake ctx.
 *
 * @param {object} [opts]
 * @param {object} [opts.ctx] Cordis context; needs `on` (absent → no-op, e.g. a test double)
 * @param {(action: string, data?: object) => void} [opts.sendControl] control.json writer
 * @param {(...args: any[]) => void} [opts.log] diagnostics sink
 * @param {Record<string, string|undefined>} [opts.env] environment (default process.env)
 * @param {() => number} [opts.now] clock, injectable for the dedupe test
 * @param {(fn: Function, ms: number) => any} [opts.setTimer] timer impl
 * @param {(t: any) => void} [opts.clearTimer] timer impl
 * @returns {() => void} disposer: unregisters the listener and drops the buffer
 */
// 0.6.0 running-turn indicator: track how many agents are running and push the
// count to the HUD so it can show a thin blue ring on the capsule. One shared
// 250 ms timer keeps a burst of status flips to a single control write.
// P-19: the HUD app runs inside a Windows job whose UI restrictions make
// GetForegroundWindow return NULL for its children (measured 2026-12-01), so
// the foreground probe has to run from the DSH host instead. This watcher keeps
// one PowerShell alive while the plugin is loaded. "DSH foreground" here means
// the DSH main window is open on the desktop: visible and not minimized. A
// tray/background process with no open window reports "other", so completions
// still leave a notification for the user. The window may be behind another app.
const FOREGROUND_PS = "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class FgW5 { [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr h); [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr h); }'; while ($true) { $n = 'other'; try { foreach ($p in [System.Diagnostics.Process]::GetProcessesByName('DeepSeek Harness')) { $h = $p.MainWindowHandle; if ($h.ToInt64() -ne 0 -and [FgW5]::IsWindowVisible($h) -and -not [FgW5]::IsIconic($h)) { $n = 'DeepSeek Harness'; break } } } catch { }; [Console]::Out.WriteLine($n); [Console]::Out.Flush(); Start-Sleep -Milliseconds 500 }";

export function installForegroundWatch(opts) {
  const { sendControl, log, spawn: spawnImpl, after: setTimeoutImpl, cancel: clearTimeoutImpl } = opts;
  if (process.env.DSH_HUD_NO_FOCUS_WATCH === '1') return () => {};
  const spawnFn = spawnImpl || spawn;
  const schedule = setTimeoutImpl || setTimeout;
  const unschedule = clearTimeoutImpl || clearTimeout;

  let child = null;
  let hits = 0;
  let otherHits = 0;
  let lastReported = '';
  let lastSentAt = 0;
  let lastSampleAt = 0;
  let watchdog = null;
  let disposed = false;

  const onLine = (line) => {
    lastSampleAt = Date.now();
    const isDsh = /^deepseek harness$/i.test(line);
    if (!isDsh) {
      hits = 0;
      otherHits += 1;
      // Tell the HUD promptly when DSH loses the foreground; otherwise it has
      // to wait for the freshness window to expire before trusting a new state.
      if (otherHits >= 2 && lastReported === 'dsh') {
        lastReported = 'other';
        log('foreground: other');
        try { sendControl('foreground', { app: 'other', at: Date.now() }); } catch { /* best effort */ }
      }
      return;
    }
    otherHits = 0;
    hits += 1;
    const now = Date.now();
    if (hits >= 2 && (lastReported !== 'dsh' || now - lastSentAt > 5000)) {
      lastReported = 'dsh';
      lastSentAt = now;
      log('foreground: dsh');
      try { sendControl('foreground', { app: 'dsh', at: lastSentAt }); } catch { /* best effort */ }
    }
  };

  const start = () => {
    if (disposed) return;
    try {
      child = spawnFn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', FOREGROUND_PS,
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (err) {
      log('foreground watch unavailable: ' + (err && err.message));
      return;
    }
    log('foreground watcher started pid=' + (child && child.pid));
    hits = 0;
    let buffered = '';
    if (child.stdout) {
      if (child.stdout.setEncoding) child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buffered += chunk.toString();
        let idx;
        while ((idx = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, idx).trim();
          buffered = buffered.slice(idx + 1);
          if (line) onLine(line);
        }
      });
    }
    const gone = (code) => {
      if (child) log('foreground watcher exited code=' + (code === undefined ? '?' : code));
      if (child) child = null;
    };
    child.on('error', gone);
    child.on('close', gone);
    watchdog = setInterval(() => {
      if (disposed) return;
      if (child && Date.now() - lastSampleAt < 4000) return;
      if (child) { try { child.kill(); } catch { /* gone */ } child = null; }
      start();
    }, 3000);
    if (watchdog.unref) watchdog.unref();
  };

  start();
  log('foreground watch started');

  return () => {
    disposed = true;
    if (watchdog) { clearInterval(watchdog); watchdog = null; }
    if (child) { try { child.kill(); } catch { /* gone */ } child = null; }
  };
}

export function installStatusWatch(opts) {
  const { ctx, sendControl, log } = opts || {};
  if (!ctx || typeof ctx.on !== 'function') return () => {};
  if (process.env.DSH_HUD_NO_STATUS === '1') return () => {};
  const active = new Set();
  let timer = null;
  let disposed = false;
  const flush = () => {
    timer = null;
    if (disposed) return;
    try {
      sendControl('status', { active: active.size, at: Date.now() });
      log('status: active=' + active.size);
    } catch (err) {
      log('status write failed: ' + (err && err.message));
    }
  };
  const schedule = () => {
    if (timer || disposed) return;
    timer = setTimeout(flush, 250);
    if (typeof timer.unref === 'function') timer.unref();
  };
  const agentIdOf = (payload) => {
    if (!payload || typeof payload !== 'object') return '';
    const raw = payload.agent ?? payload.agentId ?? payload.id;
    if (!raw) return '';
    if (typeof raw === 'string') return raw;
    return String(raw.id ?? raw.agentId ?? '');
  };
  const statusOf = (payload) => {
    if (!payload || typeof payload !== 'object') return '';
    const raw = payload.status ?? payload.state;
    if (!raw) return '';
    if (typeof raw === 'string') return raw;
    return String(raw.status ?? raw.kind ?? raw.phase ?? '');
  };
  // A subagent session is an internal helper, not one of the user-facing
  // conversations the capsule badge counts. Without this gate every parallel
  // subagent inflates the number (and a disposed subagent that never emits
  // idle would leave the count stuck high).
  const isSubagent = (payload) => {
    const agent = payload && typeof payload === 'object' ? payload.agent : null;
    const origin = agent && typeof agent === 'object' ? agent.session?.header?.origin : '';
    return origin === 'subagent';
  };
  const handler = (payload) => {
    try {
      if (isSubagent(payload)) return;
      const id = agentIdOf(payload);
      if (!id) {
        if (process.env.DSH_HUD_STATUS_DEBUG === '1') {
          log('status payload ignored: ' + JSON.stringify(payload));
        }
        return;
      }
      const status = statusOf(payload);
      if (process.env.DSH_HUD_STATUS_DEBUG === '1') {
        log('status payload: agent=' + id + ' status=' + (status || '?'));
      }
      const running = /^(running|active|working|busy)$/i.test(status);
      if (running) active.add(id);
      else active.delete(id);
      schedule();
    } catch (err) {
      log('status handler failed: ' + (err && err.message));
    }
  };
  // Some agents leave the registry without ever publishing an idle status
  // (subagents, deleted sessions, aborted roots). Forget them on the disposal
  // edges so the badge count goes back down instead of only accumulating.
  const forget = (payload) => {
    try {
      const id = agentIdOf(payload);
      if (!id) return;
      if (active.delete(id)) schedule();
    } catch (err) {
      log('status dispose handler failed: ' + (err && err.message));
    }
  };
  // Reloading the plugin inside one host can leave an older module copy
  // running; only the newest status watcher may write control.json, otherwise
  // stale instances keep re-sending their own (possibly higher) counts.
  const sharedKey = Symbol.for('dsh-hud.status-watch');
  const shared = globalThis[sharedKey] || (globalThis[sharedKey] = { stop: null });
  if (typeof shared.stop === 'function') {
    try { shared.stop(); } catch { /* old copy already gone */ }
  }
  const disposeEvent = ctx.on('agent/status', handler);
  const disposeAgentGone = ctx.on('agent/disposed', forget);
  const disposeSessionGone = ctx.on('session/disposed', forget);
  const rootCtx = rootContextOf(ctx);
  const disposeRootEvents = [];
  if (rootCtx && rootCtx !== ctx && typeof rootCtx.on === 'function') {
    disposeRootEvents.push(rootCtx.on('agent/status', handler));
    disposeRootEvents.push(rootCtx.on('agent/disposed', forget));
    disposeRootEvents.push(rootCtx.on('session/disposed', forget));
  }
  // A HUD that (re)starts mid-turn would otherwise miss the transition and stay
  // dark until the next agent/status event. Re-announce the current state once a
  // minute while something is running, and once right away on apply.
  const heartbeat = setInterval(() => {
    if (disposed || active.size === 0) return;
    try {
      sendControl('status', { active: active.size, at: Date.now() });
    } catch (err) {
      log('status heartbeat failed: ' + (err && err.message));
    }
  }, STATUS_HEARTBEAT_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  // Stay quiet on an idle apply: an unsolicited active=0 would look like a
  // state change (and the "malformed payloads" test counts sends).
  if (active.size > 0) schedule();
  const stop = () => {
    if (disposed) return;
    disposed = true;
    clearInterval(heartbeat);
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    active.clear();
    if (typeof disposeEvent === 'function') disposeEvent();
    if (typeof disposeAgentGone === 'function') disposeAgentGone();
    if (typeof disposeSessionGone === 'function') disposeSessionGone();
    for (const dispose of disposeRootEvents) {
      if (typeof dispose === 'function') dispose();
    }
    if (shared.stop === stop) shared.stop = null;
  };
  shared.stop = stop;
  return stop;
}

const ASK_TOOL_NAMES = new Set(['ask_user_question']);

const SnapshotZstdMagic = Buffer.from('28b52ffd', 'hex');

// Plan B for cross-agent approvals: cordis `session/event` never leaves the
// scope of the session it was emitted on, so a plugin mounted under the primary
// agent cannot see approvals raised in other workspaces. The host still writes
// every session to disk (zstd-framed JSONL), so we tail the recent sessions and
// fold their approval records into the same pending signal.
export function snapshotSessionRoots(env = process.env) {
  const roots = [];
  const push = (dir) => {
    if (!dir) return;
    const sessions = path.join(dir, 'sessions');
    try {
      if (fs.existsSync(sessions)) roots.push(sessions);
    } catch {
      /* ignore */
    }
  };
  push(env.DSH_HOME);
  try {
    push(path.join(os.homedir(), '.dsh'));
  } catch {
    /* ignore */
  }
  return roots;
}

function frameOffsets(buf) {
  const at = [];
  let i = 0;
  while ((i = buf.indexOf(SnapshotZstdMagic, i)) !== -1) {
    at.push(i);
    i += SnapshotZstdMagic.length;
  }
  return at;
}

function applySnapshotEvents(open, lines) {
  for (const line of lines) {
    if (!line) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const type = event && event.type;
    const data = (event && event.data) || {};
    if (type === 'approval/asked') {
      open.add(String(data.id || 'unknown'));
    } else if (type === 'approval/decided') {
      open.delete(String(data.id || 'unknown'));
    } else if (type === 'turn/start' || type === 'turn/end') {
      open.clear();
    }
  }
}

// Returns the set of approval ids that are still waiting, aggregated over the
// recent sessions. `state` keeps a per-file read offset so each poll only pays
// for the bytes appended since the previous poll.
export function scanSessionApprovals({ roots = [], state = new Map(), now = Date.now(), windowMs = 30 * 60 * 1000, tailBytes = 512 * 1024, jumpBytes = 2 * 1024 * 1024, budgetBytes = 4 * 1024 * 1024, log = () => {} } = {}) {
  let budgetLeft = budgetBytes;
  const open = new Set();
  for (const root of roots) {
    let workspaces = [];
    try {
      workspaces = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ws of workspaces) {
      if (!ws.isDirectory()) continue;
      const wsDir = path.join(root, ws.name);
      let sessions = [];
      try {
        sessions = fs.readdirSync(wsDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const dir of sessions) {
        if (!dir.isDirectory()) continue;
        const file = path.join(wsDir, dir.name, 'session.v4.jsonl.zstd');
        let stat;
        try {
          stat = fs.statSync(file);
        } catch {
          continue;
        }
        if (process.env.DSH_HUD_SNAP_DEBUG === '1') log('snap seen ' + dir.name + ' size=' + stat.size + ' age=' + (now - stat.mtimeMs));
        if (now - stat.mtimeMs > windowMs) continue;
        // Size never disqualifies a session: a pending approval always sits
        // close to EOF, so we only ever read the tail and then follow appends.
        // A session that grows faster than `jumpBytes` per poll jumps to the
        // tail instead of burning the whole budget on old frames.
        const known = state.get(file) || { offset: 0, open: new Set(), scanned: false, mtimeMs: 0 };
        const firstSight = !known.scanned;
        const changed = firstSight || known.mtimeMs !== stat.mtimeMs || known.offset !== stat.size;
        if (changed) {
          if (firstSight || known.offset > stat.size) known.offset = Math.max(0, stat.size - tailBytes);
          if (stat.size - known.offset > jumpBytes) {
            known.offset = Math.max(0, stat.size - tailBytes);
          }
          if (known.offset < stat.size) {
            const readLen = stat.size - known.offset;
            // Defer this file to the next poll instead of truncating a frame.
            if (readLen > budgetLeft) continue;
            budgetLeft -= readLen;
            try {
              const buf = Buffer.alloc(readLen);
              const fd = fs.openSync(file, 'r');
              try {
                fs.readSync(fd, buf, 0, buf.length, known.offset);
              } finally {
                fs.closeSync(fd);
              }
              known.offset = stat.size;
              known.mtimeMs = stat.mtimeMs;
              known.scanned = true;
              const at = frameOffsets(buf);
              for (let k = 0; k < at.length; k += 1) {
                const start = at[k];
                const end = k + 1 < at.length ? at[k + 1] : buf.length;
                const frame = buf.subarray(start, end);
                if (frame.length <= SnapshotZstdMagic.length) continue;
                let text;
                try {
                  text = zlib.zstdDecompressSync(frame).toString('utf8');
                } catch {
                  continue;
                }
                if (process.env.DSH_HUD_SNAP_DEBUG === '1') log('snap frame ' + frame.length + ' chars=' + text.length);
              applySnapshotEvents(known.open, text.split('\n'));
              }
            } catch (err) {
              log('session snapshot read failed: ' + (err && err.message));
            }
          } else {
            known.mtimeMs = stat.mtimeMs;
            known.scanned = true;
          }
        }
        state.set(file, known);
        for (const id of known.open) open.add(id);
      }
    }
  }
  return open;
}

export function installApprovalWatch({ ctx, sendControl, log = () => {} } = {}) {
  if (!ctx || typeof ctx.on !== 'function') return () => {};
  if (process.env.DSH_HUD_NO_APPROVAL === '1') return () => {};
  // Two different "a human must answer" sources exist in DSH:
  //   1. approval/asked + approval/decided  — tool-call permission prompts
  //   2. session/event tool/call(name=ask_user_question) + tool/result — the
  //      agent's question tool
  // Both keep the turn alive, so both light the amber band.
  // Tokens, not just counters: an approval can surface twice (waterfall
  // `approval/request` + durable `approval/asked`), and each surface clears on
  // a different field (callId vs id). Tokens let us dedupe without losing the
  // "still waiting" state.
  const approvals = new Set();
  const labels = new Map(); // approval id / request key / callId -> short human label
  const questions = new Set();
  const requestTokens = new Set();
  const callIdOfApproval = new Map();
  let disposed = false;
  const countOpen = () => {
    const union = new Set(approvals);
    for (const id of snapshotOpen) union.add(id);
    return union.size + questions.size;
  };
  const snapshotOpen = new Set();
  const snapshotState = new Map();
  let snapshotTimer = null;
  const publish = (why) => {
    if (disposed) return;
    const count = countOpen();
    try {
      const detail = labels.size > 0 ? String([...labels.values()][0] || '') : '';
      sendControl('pending', { active: count > 0, count, detail, at: Date.now() });
      log('approval: open=' + count + (why ? ' (' + why + ')' : ''));
    } catch (err) {
      log('approval write failed: ' + (err && err.message));
    }
  };

  // Disk backstop for approvals that never reach this context (cross-agent
  // session events do not bubble). Polls the tail of every recent session.
  const pollSnapshots = () => {
    if (disposed) return;
    try {
      const next = scanSessionApprovals({ roots: snapshotSessionRoots(), state: snapshotState, log });
      const same = next.size === snapshotOpen.size && [...next].every((id) => snapshotOpen.has(id));
      if (same) return;
      snapshotOpen.clear();
      for (const id of next) snapshotOpen.add(id);
      if (next.size > 0) log('approval snapshot: waiting=' + next.size);
      publish('snapshot');
    } catch (err) {
      log('approval snapshot failed: ' + (err && err.message));
    }
  };
  if (process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT !== '1') {
    const snapMs = Number(process.env.DSH_HUD_SNAP_INTERVAL_MS || 2000) || 2000;
    snapshotTimer = setInterval(pollSnapshots, snapMs);
    if (typeof snapshotTimer.unref === 'function') snapshotTimer.unref();
  }
  // Kept as a cheap safety net: a future DSH may surface approvals as
  // top-level events. Dedupe by id makes double delivery harmless.
  const onAsked = (req) => {
    const id = String(req && req.id ? req.id : 'unknown');
    if (approvals.has(id)) return;
    approvals.add(id);
    labels.set(id, '工具 ' + (req && req.toolName ? req.toolName : 'shell') + ' 等待确认');
    log('approval asked: ' + (req && req.toolName ? req.toolName : '-'));
    publish('asked');
  };
  const onDecided = (req) => {
    const id = String(req && req.id ? req.id : 'unknown');
    labels.delete(id);
    if (approvals.delete(id)) publish('decided');
  };
  const offAsked = ctx.on('approval/asked', onAsked);
  const offDecided = ctx.on('approval/decided', onDecided);

  // Waterfall sources: these run *before* the durable session record exists,
  // and only fire in the host that owns the agent. Must always call next() or
  // the approval/question never resolves. Counting here keeps the amber band
  // correct when the session feed is not delivered to this plugin context.
  // IMPORTANT: the waterfall fires for *every* tool call that goes through the
  // policy gate, including ones auto-allowed without asking the user. Counting
  // it made plain read-only tools flash the amber band / toast. Only the
  // durable `approval/asked` (or a question actually waiting) counts as waiting.
  const requestSeen = new Set();
  const onApprovalRequest = (request, next) => {
    try {
      if (!disposed && request) {
        const key = 'c:' + String(request.callId || request.id || 'unknown');
        if (!requestSeen.has(key)) {
          requestSeen.add(key);
          log('approval requested: ' + (request.toolName || '-'));
        }
      }
    } catch (err) {
      log('approval request handler failed: ' + (err && err.message));
    }
    // DSH 0.3's approval service awaits the waterfall's *return value* and
    // normalizes undefined to 'unavailable'. Calling next() without returning
    // its result silently vetoes every answerer behind this observer (and
    // makes a pending IM approval look settled while dsh-im is still waiting).
    return typeof next === 'function' ? next() : undefined;
  };
  const offApprovalRequest = ctx.on('approval/request', onApprovalRequest);

  const onQuestionRequest = (request, next) => {
    try {
      if (!disposed) log('question requested (waterfall)');
    } catch {
      /* logging only */
    }
    return typeof next === 'function' ? next() : undefined;
  };
  const offQuestionRequest = ctx.on('user-questions/request', onQuestionRequest);
  const onSessionEvent = (_session, event) => {
    if (!event) return;
    const data = event.data || {};
    // DSH appends approvals to the session feed (session.append('approval/asked'))
    // instead of emitting a top-level cordis event, so this is the only place
    // they show up. Other workspaces' sessions arrive here too.
    if (event.type === 'approval/asked') {
      const id = String(data.id || 'unknown');
      if (approvals.has(id)) return;
      approvals.add(id);
      labels.set(id, '工具 ' + (data.toolName || 'shell') + ' 等待确认');
      if (data.callId) {
        const callId = String(data.callId);
        callIdOfApproval.set(id, callId);
        // The durable record supersedes the waterfall token for this call.
        requestTokens.delete('c:' + callId);
      }
      log('approval asked: ' + (data.toolName || '-'));
      publish('asked');
      return;
    }
    if (event.type === 'approval/decided') {
      const id = String(data.id || 'unknown');
      const callId = callIdOfApproval.get(id);
      callIdOfApproval.delete(id);
      const hadId = approvals.delete(id);
      labels.delete(id);
      if (callId !== undefined) labels.delete('c:' + callId);
      const hadCall = callId !== undefined ? requestTokens.delete('c:' + callId) : false;
      if (hadId || hadCall) publish('decided');
      return;
    }
    if (event.type === 'tool/call') {
      const name = String(data.name || '');
      if (ASK_TOOL_NAMES.has(name)) {
        questions.add(String(data.callId || 'unknown'));
        labels.set(String(data.callId || 'unknown'), '有提问在等待你回答');
        log('question asked: ' + name);
        publish('question');
      }
      return;
    }
    if (event.type === 'tool/result') {
      const message = data.message || {};
      const id = String(message.callId || message.toolCallId || data.callId || 'unknown');
      if (ASK_TOOL_NAMES.has(String(message.name || '')) || questions.has(id)) {
        labels.delete(id);
        if (questions.delete(id)) publish('answered');
      }
      return;
    }
    if (
      (event.type === 'turn/start' || event.type === 'turn/end') &&
      (approvals.size || questions.size || requestTokens.size)
    ) {
      approvals.clear();
      questions.clear();
      requestTokens.clear();
      requestSeen.clear();
      callIdOfApproval.clear();
      labels.clear();
      publish('turn ' + (event.type === 'turn/start' ? 'start' : 'end'));
    }
  };
  // Session events are emitted on each session's own context. A plugin mounted
  // under the *primary* agent only sees that agent's events (verified
  // 2026-12-04: approvals from another workspace never arrived). Listen on the
  // root context as well so every agent's session feed reaches us.
  const offSession = ctx.on('session/event', onSessionEvent);
  const root = rootContextOf(ctx);
  const offSessionRoot = root === ctx ? null : root.on('session/event', onSessionEvent);
  return () => {
    disposed = true;
    if (snapshotTimer) { clearInterval(snapshotTimer); snapshotTimer = null; }
    snapshotOpen.clear();
    snapshotState.clear();
    approvals.clear();
    questions.clear();
    requestTokens.clear();
    callIdOfApproval.clear();
    for (const off of [offAsked, offDecided, offApprovalRequest, offQuestionRequest, offSession, offSessionRoot]) {
      if (typeof off !== 'function') continue;
      off();
    }
  };
}

function balanceFile() {
  return path.join(hudDir(), 'balance.json');
}

function localConfigPath() {
  return path.join(hudDir(), 'config.json');
}

// 0.8.0: advertised capabilities. The HUD refuses to send an IPC action that
// the *running* plugin does not implement — otherwise an older plugin reads
// `balance` as a desktop-focus request and pops the DSH window (user 2026-12-04).
function pluginCapsFile() {
  return path.join(hudDir(), 'plugin-caps.json');
}

export function pluginCapsPayload(now = Date.now()) {
  return {
    version: '0.8.0',
    capabilities: ['balance', 'pending', 'status', 'notify', 'foreground'],
    updatedAt: new Date(now).toISOString(),
  };
}

export function writePluginCaps(now = Date.now()) {
  try {
    mkdirSync(hudDir(), { recursive: true });
    writeFileSync(pluginCapsFile(), JSON.stringify(pluginCapsPayload(now), null, 2) + '\n', 'utf8');
    return pluginCapsFile();
  } catch {
    return '';
  }
}

// R-5: keep %LOCALAPPDATA%/dsh-hud/balance.json fresh so the HUD can show the
// account balance under the command palette. The key never leaves this process:
// DEEPSEEK_API_KEY env wins, config.json `apiKey` is the fallback, and a missing
// key writes a one-line hint instead of an empty card.
export function installBalanceWatch({
  ctx = null,
  log = () => {},
  sendControl = null,
  env = process.env,
  fetchImpl = fetch,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (env && env.DSH_HUD_NO_BALANCE === '1') {
    return { dispose: () => {}, refresh: async () => ({ ok: false, out: 'balance disabled' }) };
  }
  let disposed = false;
  let timer = null;

  // Key resolution, same order as the pet plugin: process env → our config.json
  // → the DSH credential store (the key the chat route already uses).
  const keyOf = async () => {
    const fromEnv = env && env.DEEPSEEK_API_KEY;
    if (fromEnv && String(fromEnv).trim()) return String(fromEnv).trim();
    try {
      const cfg = JSON.parse(readFileSync(localConfigPath(), 'utf8'));
      if (cfg && typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) return cfg.apiKey.trim();
    } catch {
      /* no config.json */
    }
    try {
      const credentials = ctx && typeof ctx.get === 'function' ? ctx.get('credentials', false) : null;
      if (credentials && typeof credentials.resolve === 'function') {
        const resolved = await credentials.resolve('DEEPSEEK_API_KEY');
        if (resolved && typeof resolved.value === 'string' && resolved.value.trim()) return resolved.value.trim();
      }
    } catch {
      /* credential store optional */
    }
    return '';
  };

  const write = (payload) => {
    try {
      mkdirSync(path.dirname(balanceFile()), { recursive: true });
      writeFileSync(balanceFile(), JSON.stringify(payload, null, 2) + '\n', 'utf8');
    } catch (err) {
      log('balance write failed: ' + (err && err.message));
    }
  };

  const tick = async () => {
    timer = null;
    if (disposed) return { ok: false, out: 'disposed' };
    const key = await keyOf();
    if (!key) {
      write({ text: BALANCE_HINT_TEXT, unconfigured: true, fetchedAt: new Date().toISOString() });
      return { ok: false, out: BALANCE_HINT_TEXT };
    }
    try {
      const res = await fetchImpl(BALANCE_API_URL, {
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        signal: AbortSignal.timeout(BALANCE_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const body = await res.json();
      const infos = Array.isArray(body && body.balance_infos) ? body.balance_infos : [];
      if (infos.length === 0) throw new Error('no balance_infos');
      // CNY first (the account is billed in CNY), otherwise whatever comes back.
      const info = infos.find((it) => String(it && it.currency).toUpperCase() === 'CNY') || infos[0];
      const amount = info && (info.total_balance ?? info.balance);
      if (amount === undefined || amount === null || amount === '') throw new Error('no total_balance');
      const currency = String((info && info.currency) || 'CNY').toUpperCase();
      const total = Number(amount);
      if (!Number.isFinite(total)) throw new Error('bad total_balance');
      const granted = info && info.granted_balance !== undefined ? String(info.granted_balance) : '';
      const topped = info && info.topped_up_balance !== undefined ? String(info.topped_up_balance) : '';
      const fetchedAt = new Date().toISOString();
      write({ currency, total, granted, topped, fetchedAt });
      if (typeof sendControl === 'function') {
        sendControl('balance', { total, currency, granted, topped });
      }
      log('balance updated: ' + currency + ' ' + total + (granted ? ' granted=' + granted : '') + (topped ? ' topped=' + topped : ''));
      return { ok: true, out: currency + ' ' + total.toFixed(2) };
    } catch (err) {
      log('balance fetch failed: ' + (err && err.message));
      return { ok: false, out: 'balance fetch failed: ' + (err && err.message) };
    }
  };

  const schedule = () => {
    if (disposed) return;
    timer = setTimer(() => void tick().then(schedule), BALANCE_REFRESH_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  };

  void tick().then(schedule);

  return {
    refresh: () => tick(),
    dispose() {
      disposed = true;
      if (timer) {
        clearTimer(timer);
        timer = null;
      }
    },
  };
}

export function installTurnNotify({
  ctx,
  sendControl,
  log = () => {},
  env = process.env,
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (env && env.DSH_HUD_NO_NOTIFY === '1') return () => {};
  const on = ctx && typeof ctx.on === 'function' ? ctx.on.bind(ctx) : null;
  if (!on) return () => {};

  const lastAt = new Map(); // sessionId → epoch ms of its last announced turn
  const running = new Set(); // top-level sessionIds whose turn is in flight
  let pending = null; // { count, sessionId, at } | null
  let flushTimer = null;

  const flush = () => {
    flushTimer = null;
    const batch = pending;
    pending = null;
    if (!batch || batch.count <= 0) return;
    try {
      sendControl('notify', {
        kind: 'done',
        count: batch.count,
        sessionId: batch.sessionId,
        running: batch.running || 1,
        at: Date.now(),
      });
      log('notify: turn done session=' + batch.sessionId + ' queued=' + batch.count);
    } catch (err) {
      log('notify handler failed: ' + (err?.message ?? err));
    }
  };

  const handler = (session, event) => {
    try {
      const sessionId = String(session?.id ?? session?.header?.id ?? 'unknown');
      const subagent = session?.header?.origin === 'subagent';
      const type = event && event.type;
      // Track how many top-level tasks were in flight at the completion. The
      // HUD uses this to tell a single-task "already seen" completion (no dot)
      // apart from a multi-task one (keep the dot so other tasks are not missed).
      if (!subagent && type === 'turn/start') running.add(sessionId);
      let runningAtEnd = 0;
      if (!subagent && type === 'turn/end') {
        running.add(sessionId);
        runningAtEnd = running.size;
        running.delete(sessionId);
      }
      if (!shouldNotifyTurn(event, session)) return;
      const at = now();
      const prev = lastAt.get(sessionId);
      if (prev !== undefined && at - prev < NOTIFY_DEDUPE_MS) return;
      lastAt.set(sessionId, at);
      // A long-lived host sees one entry per session; prune the expired ones so
      // a weeks-old id cannot pin memory forever.
      if (lastAt.size > 256) {
        for (const [id, stamp] of lastAt) {
          if (at - stamp >= NOTIFY_DEDUPE_MS) lastAt.delete(id);
        }
      }
      if (!pending) pending = { count: 0, sessionId, at, running: 0 };
      pending.count += 1;
      pending.sessionId = sessionId;
      pending.at = at;
      if (runningAtEnd > pending.running) pending.running = runningAtEnd;
      if (flushTimer === null) {
        flushTimer = setTimer(flush, NOTIFY_FLUSH_MS);
        if (flushTimer && typeof flushTimer.unref === 'function') flushTimer.unref();
      }
    } catch (err) {
      // Never let a notification bug break the turn.
      log('notify handler failed: ' + (err?.message ?? err));
    }
  };

  let off = null;
  try {
    off = on('session/event', handler);
  } catch (err) {
    log('notify handler failed: ' + (err?.message ?? err));
    return () => {};
  }

  return () => {
    if (flushTimer !== null) clearTimer(flushTimer);
    flushTimer = null;
    pending = null;
    lastAt.clear();
    running.clear();
    if (typeof off === 'function') {
      try {
        off();
      } catch {
        /* already disposed */
      }
    }
  };
}

export function apply(ctx, config = {}) {
  const webApp = ctx.get('webApp');
  const connection = ctx.get('connection');
  const webServer = ctx.get('webServer');
  const subprocess = ctx.get('subprocess');
  const commands = ctx.get('commands');

  // Config resolution (high → low): Cordis row `config` → DSH_HUD_* env →
  // config.local.json → derived default. "env 优先" means env beats the repo file.
  const localConfig = readLocalConfig();
  const envStr = (name) => {
    const v = process.env[name];
    return v && v.trim() ? v : undefined;
  };
  const envBool = (name) => {
    const v = process.env[name];
    if (v === undefined || v === null || String(v).trim() === '') return undefined;
    const s = String(v).trim().toLowerCase();
    return s !== '0' && s !== 'false' && s !== 'no' && s !== 'off';
  };

  const cfg = {
    electronPath: config.electronPath ?? envStr('DSH_HUD_ELECTRON') ?? localConfig.electronPath ?? DEFAULT_ELECTRON,
    appDir: config.appDir ?? envStr('DSH_HUD_APP_DIR') ?? localConfig.appDir ?? DEFAULT_APP_DIR,
    launcherPath: config.launcherPath ?? envStr('DSH_HUD_LAUNCHER') ?? localConfig.launcherPath ?? DEFAULT_LAUNCHER,
    nodePath: config.nodePath ?? envStr('DSH_HUD_NODE') ?? localConfig.nodePath ?? process.execPath ?? '',
    dshExe: config.dshExe ?? envStr('DSH_HUD_DSH_EXE') ?? localConfig.dshExe ?? DEFAULT_DSH_EXE,
    // Both start paths are opt-in. Direct spawn crashes inside this host, and the
    // Explorer delegation surfaces a Windows approval prompt that needs a human
    // click every time, so neither is allowed to run by default. The capsule is
    // expected to come up from the login Startup entry (or a manual double-click
    // / the tray menu), while this plugin keeps discovery.json fresh.
    spawnApp: config.spawnApp ?? envBool('DSH_HUD_SPAWN_APP') ?? localConfig.spawnApp ?? false,
    shellLaunch: config.shellLaunch ?? envBool('DSH_HUD_SHELL_LAUNCH') ?? localConfig.shellLaunch ?? false,
    refreshMs: config.refreshMs ?? DEFAULT_REFRESH_MS,
    respawnDelayMs: config.respawnDelayMs ?? DEFAULT_RESPAWN_DELAY_MS,
    maxRespawns: config.maxRespawns ?? DEFAULT_MAX_RESPAWNS,
    // "Follow DSH": bring the capsule up when the host starts. Uses the silent
    // scheduled-task path, so it needs no click and cannot crash the host.
    // `autostart.json` (the tray menu's on/off) still wins: opting out there
    // means "do not start it behind my back", so we skip.
    autoStartWithDsh:
      config.autoStartWithDsh ?? envBool('DSH_HUD_AUTOSTART_WITH_DSH') ?? localConfig.autoStartWithDsh ?? true,
  };

  const dFile = discoveryFile();
  const cFile = controlFile();
  const dTmp = `${dFile}.tmp`;

  let disposed = false;
  const abort = new AbortController();
  let child = null; // SubprocessHandle | null
  let lastOrigin = null;
  let lastDiscoveryUrl = null;
  let controlSeq = 0;
  let respawnCount = 0;
  let respawnTimer = null;
  let stableTimer = null;
  let visible = false; // best-effort local state for command replies
  // Serializes control.json file writes. A unique tmp name per action prevents
  // ENOENT (t8 D2), but Windows MoveFileEx(REPLACE_EXISTING) still returns
  // EPERM when two renames target the same destination at the same instant;
  // chaining the writes makes the rename-to-control.json strictly sequential.
  let controlChain = Promise.resolve();

  const diagFile = process.env.DSH_HUD_DIAG_FILE || DEFAULT_DIAG_FILE;

  const rotateDiag = () => {
    try {
      if (statSync(diagFile).size > DIAG_MAX_BYTES) {
        try {
          renameSync(diagFile, `${diagFile}.1`);
        } catch {
          /* keep appending to the same file if rotation fails */
        }
      }
    } catch {
      /* file may not exist yet */
    }
  };

  const log = (...args) => {
    console.error('[dsh-hud]', ...args);
    try {
      rotateDiag();
      appendFileSync(diagFile, `${new Date().toISOString()} ${args.map((a) => String(a)).join(' ')}\n`);
    } catch {
      /* diagnostics are best-effort */
    }
  };

  // --- HUD / DSH desktop location (t36 P-02) ------------------------------
  // Explicit config → env → config.local.json → auto-detect. A miss degrades
  // to a skip + one clear log line (never a throw).
  const hudOptions = () => ({
    exePath: config.exePath ?? envStr('DSH_HUD_EXE') ?? localConfig.exePath,
    hudDir: config.hudDir ?? envStr('DSH_HUD_DIR') ?? localConfig.hudDir,
    devElectron: cfg.electronPath,
    devAppDir: cfg.appDir,
    devLauncher: cfg.launcherPath,
  });
  // Resolved once at apply time, but re-resolved after a first-run auto-install:
  // otherwise the fresh HUD is invisible to autostart/shortcut/task/auto-start
  // until DSH is restarted (t40 P-01).
  let hud = resolveHud(hudOptions());
  // DSH mounted this plugin entry twice in one process on 2026-11-24 (two
  // `apply pid=` lines and two autostart writes 4s apart). The first apply's
  // timers are still live, so the duplicate setup wins nothing and doubles the
  // side effects. Skip it, keyed so isolated test instances still mount.
  const applyKey = [process.pid, path.dirname(dFile), hud.dir || hud.appDir || '-', config.hudDir || ''].join('|');
  if (APPLIED_KEYS.has(applyKey)) {
    log('apply skipped (duplicate):', applyKey);
    return () => {};
  }
  APPLIED_KEYS.add(applyKey);
  const refreshHud = () => {
    hud = resolveHud(hudOptions());
    return hud;
  };
  const desktopExe = resolveDesktopExe({
    desktopExe: config.desktopExe ?? config.dshExe ?? envStr('DSH_HUD_DSH_EXE') ?? localConfig.desktopExe ?? localConfig.dshExe,
  });
  log(
    hud.found
      ? 'found HUD: ' + (hud.mode === 'exe' ? hud.exe : hud.electron + ' + ' + hud.appDir)
      : hud.reason,
  );

  // Snapshot of discovery.json as it existed BEFORE this apply rewrote it. On a
  // plugin re-apply (config refresh) the previous apply already spawned the HUD;
  // spawning again just hands off to the single-instance lock and exits 0
  // (t15 #21 spawn storm). A fresh, live discovery means "HUD likely already
  // running" → skip.
  const preExistingDiscovery = readJsonFileSync(dFile);

  let discoveryRetryTimer = null;
  const hudLikelyRunning = () => {
    const d = preExistingDiscovery;
    if (!d) return false;
    if (ageMsOf(d.updatedAt) > FRESH_DISCOVERY_MS) return false;
    const pid = Number(d.pid);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    return pidAlive(pid);
  };

  // --- discovery (t2) ------------------------------------------------------
  // Resolve services on every tick instead of once at apply time: after a
  // reboot the profile bundle can mount before `webApp`/`connection` are up,
  // and a captured `undefined` then keeps the refresh failing forever
  // ("no advertised URL or web server origin available", 2026-11-06).
  // DSH 0.3.x (Cordis 4) no longer exposes `connection.authenticatedUrl()`.
  // The Token Provider publishes the signed launch URL through the
  // `webserver/entry-url` event instead (web-app emits it on startup); remember
  // the token URL from that event and ask for a fresh one on demand when it
  // was emitted before this plugin loaded.
  let signedEntryUrl = '';
  let signedEntryOrigin = '';
  let signedEntryLogged = false;
  const rememberSignedEntries = (entries) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!entry || typeof entry.url !== 'string' || !/[?&]token=/.test(entry.url)) continue;
      signedEntryUrl = entry.url;
      signedEntryOrigin = originOf(entry.url) ?? '';
      if (!signedEntryLogged) {
        signedEntryLogged = true;
        log('signed entry URL captured (webserver/entry-url)');
      }
      return;
    }
  };
  let offSignedEntry = null;
  if (typeof ctx.on === 'function') {
    try {
      offSignedEntry = ctx.on('webserver/entry-url', (_baseUrl, entries) => rememberSignedEntries(entries));
    } catch (err) {
      log('entry-url subscribe failed: ' + (err?.message ?? err));
    }
  }
  const resolveSignedEntryUrl = (baseUrl, serverSvc) => {
    const baseOrigin = originOf(baseUrl) ?? '';
    if (signedEntryUrl && (!baseOrigin || !signedEntryOrigin || signedEntryOrigin === baseOrigin)) {
      return signedEntryUrl;
    }
    signedEntryUrl = '';
    signedEntryOrigin = '';
    const entries = [];
    try {
      if (serverSvc && typeof ctx.emit === 'function') {
        ctx.emit(serverSvc, 'webserver/entry-url', baseUrl, entries);
      }
    } catch (err) {
      log('entry-url emit failed: ' + (err?.message ?? err));
    }
    rememberSignedEntries(entries);
    return signedEntryUrl;
  };
  const resolveDiscovery = () => {
    const appSvc = ctx.get('webApp') ?? webApp;
    const serverSvc = ctx.get('webServer') ?? webServer;
    const connSvc = ctx.get('connection') ?? connection;
    const baseUrl =
      appSvc && typeof appSvc.getAdvertisedUrl === 'function'
        ? appSvc.getAdvertisedUrl()
        : serverSvc && typeof serverSvc.getOrigin === 'function'
          ? serverSvc.getOrigin()
          : '';
    if (!baseUrl) throw new Error('no advertised URL or web server origin available');

    const legacyUrl =
      connSvc && typeof connSvc.authenticatedUrl === 'function'
        ? connSvc.authenticatedUrl(baseUrl)
        : '';
    const url = legacyUrl || resolveSignedEntryUrl(baseUrl, serverSvc) || baseUrl;

    // P-15-2: discovery.port is documented as a number. portOf() returns the
    // URL's port as a string, so normalise it once here (null when unknown)
    // rather than leaking a string into the JSON contract.
    const rawPort =
      portOf(url) ??
      portOf(baseUrl) ??
      (serverSvc && typeof serverSvc.getOrigin === 'function' ? portOf(serverSvc.getOrigin()) : null);
    const portNum = rawPort == null || rawPort === '' ? null : Number(rawPort);
    const port = Number.isFinite(portNum) ? portNum : null;

    // A URL without a token means `connection` was not ready yet. Writing it
    // would make the HUD load an unauthenticated page and spin on HTTP 401
    // (2026-12-04: discovery.url had no ?token=, HUD retried every 400 ms).
    if (!/[?&]token=/.test(url) && process.env.DSH_HUD_ALLOW_ANON_DISCOVERY !== '1') {
      throw new Error('connection token not ready');
    }

    return {
      pid: process.pid,
      port,
      url,
      origin: originOf(url) ?? originOf(baseUrl),
      updatedAt: new Date().toISOString(),
    };
  };

  // Unique temp name per write: the refresh timer, a reload notification and a
  // re-apply can overlap, and a shared `discovery.json.tmp` makes the loser's
  // rename fail with ENOENT (seen every 15s on 2026-11-06 before the fix).
  let tmpSeq = 0;
  const discoveryTmpName = () =>
    path.join(path.dirname(dFile), `discovery.json.${process.pid}.${++tmpSeq}.tmp`);

  const writeDiscovery = async () => {
    // A dispose that lands while this write is in flight must not resurrect
    // discovery.json after the disposer removed it (flaky dispose test).
    if (disposed) return null;
    const d = resolveDiscovery();
    await mkdir(path.dirname(dFile), { recursive: true });
    const tmp = discoveryTmpName();
    await writeFile(
      tmp,
      JSON.stringify(
        {
          pid: d.pid,
          port: d.port,
          url: d.url,
          updatedAt: d.updatedAt,
          protocolVersion: PROTOCOL_VERSION,
          // Medium IL knows where the desktop app lives; the HUD runs at Low
          // IL and its own probe (Get-Process | .Path) is blocked there
          // (2026-11-23 "打开 DSH 桌面窗口" bug).
          dshExe: process.execPath,
        },
        null,
        2,
      ),
      'utf8',
    );
    await renameWithRetry(tmp, dFile);
    if (disposed) {
      await rm(dFile, { force: true }).catch(() => {});
      return null;
    }
    return d;
  };

  // P-14(A): notice a newer npm release and tell the HUD. Never replaces files:
  // DSH has already loaded this module, and pnpm owns node_modules.
  const checkPluginUpdate = async ({ force = false } = {}) => {
    const current = pluginVersion();
    if (!current) return null;
    let state = {};
    try {
      state = JSON.parse(await readFile(pluginUpdateFile(), 'utf8'));
    } catch {
      state = {};
    }
    const now = Date.now();
    const lastAt = state.lastCheckAt ? Date.parse(state.lastCheckAt) : 0;
    if (!force && lastAt && now - lastAt < PLUGIN_UPDATE_CHECK_MS) return state;

    let latest = null;
    try {
      const res = await fetch(NPM_LATEST_URL, { signal: AbortSignal.timeout(PLUGIN_UPDATE_TIMEOUT_MS) });
      if (res.ok) {
        const body = await res.json();
        if (body && typeof body.version === 'string') latest = body.version;
      }
    } catch (err) {
      log('plugin update check failed:', err?.message ?? err);
    }

    const next = {
      lastCheckAt: new Date(now).toISOString(),
      current,
      latest: latest || state.latest || null,
    };
    if (next.latest && isNewerVersion(next.latest, current) && state.notifiedFor !== next.latest) {
      next.notifiedFor = next.latest;
      sendControl('plugin-update', { current, latest: next.latest });
      log(`plugin update available: ${current} -> ${next.latest}`);
    }
    try {
      await writeFile(pluginUpdateFile(), JSON.stringify(next, null, 2), 'utf8');
    } catch (err) {
      log('plugin update state write failed:', err?.message ?? err);
    }
    return next;
  };

  // Remove leftover *.tmp files (from a previous crashed write) in the HUD dir.
  // Stale-only: a fresh tmp may be owned by a write that is still running, and
  // deleting it turns that write's rename into ENOENT (t16 B1).
  const cleanupTmpFiles = async () => {
    try {
      const dir = path.dirname(cFile);
      const entries = await readdir(dir);
      const now = Date.now();
      await Promise.all(
        entries
          .filter((name) => name.endsWith('.tmp'))
          .map(async (name) => {
            const full = path.join(dir, name);
            try {
              const st = await stat(full);
              if (now - st.mtimeMs < STALE_TMP_MS) return;
              await rm(full, { force: true });
            } catch {
              /* already gone */
            }
          }),
      );
    } catch {
      /* best effort */
    }
  };

  // Windows can refuse MoveFileEx with EPERM while another reader (fs.watch or
  // the HUD's 2s poll) still has the destination open; retry briefly instead of
  // dropping the notification (t16 B6: one flaky EPERM across 10 test runs).
  const renameWithRetry = async (from, to, attempts = 4) => {
    let lastErr;
    for (let i = 0; i < attempts; i++) {
      try {
        await rename(from, to);
        return;
      } catch (err) {
        lastErr = err;
        if (err?.code !== 'EPERM' && err?.code !== 'EBUSY') throw err;
        await new Promise((resolve) => setTimeout(resolve, 25 * (i + 1)));
      }
    }
    throw lastErr;
  };

  // --- control notifications ----------------------------------------------
  // The HUD polls control.json and reads whatever is on disk when it wakes up.
  // Two renames that land inside one poll window collapse into the last write,
  // so back-to-back actions (pending + status on the same turn end) used to
  // lose the first one. Space the writes out so each gets its own window.
  const CONTROL_GAP_MS = 160;
  let lastControlWriteAt = 0;
  const waitControlGap = async () => {
    const elapsed = Date.now() - lastControlWriteAt;
    if (lastControlWriteAt > 0 && elapsed < CONTROL_GAP_MS) {
      await new Promise((resolve) => setTimeout(resolve, CONTROL_GAP_MS - elapsed));
    }
  };
  const sendControl = (action, data) => {
    // The seq must be monotonic ACROSS plugin reloads: the HUD persists its
    // lastSeq and drops anything <= it, so restarting at 1 after a DSH restart
    // would silently swallow the first n commands (t13 #1). Date.now() jumps
    // the counter forward while keeping per-call uniqueness.
    controlSeq = Math.max(controlSeq + 1, Date.now());
    const seq = controlSeq;
    const payload = { seq, action, at: new Date().toISOString() };
    if (data && typeof data === 'object') payload.data = data;
    // Unique tmp name (pid + seq) so concurrent writes never collide on the
    // same temp file and never rename a path another writer already renamed
    // (t8 D2: was a shared control.json.tmp → ENOENT under concurrency).
    const tmp = `${cFile}.${process.pid}.${seq}.tmp`;

    controlChain = controlChain.then(async () => {
      try {
        await waitControlGap();
        await mkdir(path.dirname(cFile), { recursive: true });
        await writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
        await renameWithRetry(tmp, cFile);
        lastControlWriteAt = Date.now();
      } catch (err) {
        log('control.json write failed:', err?.message ?? err);
      }
    });

    if (child && child.stdin && !child.stdin.destroyed) {
      try {
        child.stdin.write(`${JSON.stringify(data ? { action, seq, data } : { action, seq })}\n`);
      } catch (err) {
        log('control stdin write failed:', err?.message ?? err);
      }
    }
    return payload;
  };

  // A HUD that was already running when DSH (re)started still points at the
  // old origin/token. Ask it to reload so the panel reconnects immediately
  // instead of waiting for its own 5s recovery poll.
  const nudgeReload = (delayMs, label) => {
    const timer = setTimeout(() => {
      try {
        sendControl('reload');
        log('reload nudge sent to HUD (' + label + ')');
      } catch (err) {
        log('reload nudge failed:', err?.message ?? err);
      }
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
  };

  const notifyReloadIfChanged = (d) => {
    if (d.origin && lastOrigin && d.origin !== lastOrigin) {
      sendControl('reload');
    }
    if (lastDiscoveryUrl && d.url && d.url !== lastDiscoveryUrl) {
      nudgeReload(600, 'discovery url changed');
    }
    lastOrigin = d.origin;
    lastDiscoveryUrl = d.url;
  };

  // --- child process management (t7) --------------------------------------
  // A missing or unset path degrades to a single skip + log line, never a throw
  // (t27). Returns the first missing item, or null when all are present.
  const missingFile = (label, p) => (p && existsSync(p) ? null : `${label} (${p || 'unset'})`);
  const missingSpawnFile = () =>
    missingFile('electronPath', cfg.electronPath) ??
    missingFile('nodePath', cfg.nodePath) ??
    missingFile('launcherPath', cfg.launcherPath) ??
    missingFile('appDir', cfg.appDir);
  const missingShellFile = () =>
    missingFile('electronPath', cfg.electronPath) ??
    missingFile('appDir', cfg.appDir);

  const scheduleRespawn = () => {
    if (disposed) return;
    if (respawnCount >= cfg.maxRespawns) {
      log('respawn limit reached; giving up auto-restart');
      return;
    }
    respawnCount += 1;
    const delay = cfg.respawnDelayMs * respawnCount; // linear backoff
    if (respawnTimer) clearTimeout(respawnTimer);
    respawnTimer = setTimeout(() => {
      respawnTimer = null;
      ensureRunning();
    }, delay);
  };

  const clearStable = () => {
    if (stableTimer) {
      clearTimeout(stableTimer);
      stableTimer = null;
    }
  };

  // --- shell launch (bypasses the host's child-process sandbox) ------------
  // A subprocess child of this host cannot boot Chromium here (crashpad
  // "not connected", exit 0x80000003): the pet plugin proves plain native GUI
  // children work, so it is Chromium's broker/crashpad pipes that are denied.
  // Explorer, however, starts programs in its own (unconfined) context: we hand
  // it a .cmd and let it do the spawn. This is what makes "capsule appears when
  // DSH starts" possible again.
  const hudUserData = () =>
    process.env.DSH_HUD_USER_DATA || path.join(path.dirname(cfg.appDir), 'artifacts', 'udd-hud');
  const shellLaunchCmdFile = () => path.join(hudUserData(), 'launch-hud.cmd');
  const shellLaunchScript = () =>
    [
      '@echo off',
      'rem Generated by the DSH HUD plugin; Explorer runs this at DSH startup.',
      'set "ELECTRON_RUN_AS_NODE="',
      'set "DSH_HUD_USER_DATA=' + hudUserData() + '"',
      'start "" "' + cfg.electronPath + '" --no-sandbox --user-data-dir="' +
        hudUserData() + '" "' + cfg.appDir + '"',
      '',
    ].join('\r\n');
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const countElectron = () =>
    new Promise((resolve) => {
      let out = '';
      try {
        const p = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command',
            "(Get-Process electron -ErrorAction SilentlyContinue | Measure-Object).Count"],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
        );
        p.stdout.on('data', (b) => { out += b.toString(); });
        p.on('error', () => resolve(0));
        p.on('close', () => resolve(Number(String(out).trim()) || 0));
        setTimeout(() => resolve(0), 4000);
      } catch {
        resolve(0);
      }
    });
  const launchViaShell = async () => {
    const file = shellLaunchCmdFile();
    try {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, shellLaunchScript(), 'ascii');
    } catch (err) {
      log('shell launch script write failed:', err?.message ?? err);
      return false;
    }
    log('shell launch: asking explorer to run', file);
    try {
      const p = spawn('explorer.exe', [file], { windowsHide: true, stdio: 'ignore' });
      p.on('error', (err) => log('explorer spawn error:', err?.message ?? err));
      p.unref();
    } catch (err) {
      log('explorer spawn failed:', err?.message ?? err);
      return false;
    }
    for (let i = 0; i < 6; i += 1) {
      await sleepMs(2000);
      if (disposed) return false;
      const n = await countElectron();
      if (n > 0) {
        log('shell launch succeeded: electron processes=' + n);
        return true;
      }
    }
    log('shell launch produced no electron process');
    return false;
  };

  const spawnChild = () => {
    if (disposed) return;
    if (!cfg.spawnApp) {
      log('skip spawn: spawnApp is disabled (HUD self-starts via login item / double-click)');
      return;
    }
    if (cfg.shellLaunch) {
      const missing = missingShellFile();
      if (missing) {
        log('skipping shell launch: missing or unset ' + missing);
        return;
      }
      void launchViaShell().then((ok) => {
        if (disposed) return;
        if (ok) return;
        log('shell launch unavailable; falling back to a direct subprocess (expected to crash here)');
        startChild();
      });
      return;
    }
    startChild();
  };

  const startChild = () => {
    if (disposed) return;
    if (!cfg.spawnApp) return;
    if (!subprocess || typeof subprocess.spawn !== 'function') {
      // t8 D5: a missing subprocess service is a deliberate skip, not a spawn failure.
      log('subprocess service unavailable; skipping spawn');
      return;
    }
    const missing = missingSpawnFile();
    if (missing) {
      log('skipping spawn: missing or unset ' + missing);
      return;
    }

    const env = {
      ...process.env,
      DSH_HUD_ELECTRON: cfg.electronPath,
      DSH_HUD_APP_DIR: cfg.appDir,
      DSH_HUD_DISCOVERY: dFile,
    };
    // The host process itself runs with ELECTRON_RUN_AS_NODE set; a direct
    // electron.exe child would boot in Node mode ("bad option: --no-sandbox").
    // We start node.exe with launch-hud.cjs, which re-spawns Electron from a
    // cleaned environment (node.exe itself ignores the variable).
    delete env.ELECTRON_RUN_AS_NODE;

    try {
      child = subprocess.spawn({
        argv: [cfg.nodePath, cfg.launcherPath],
        cwd: cfg.appDir,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 3_000,
        signal: abort.signal,
        env,
      });
    } catch (err) {
      log('spawn failed:', err?.message ?? err);
      log(LAUNCH_BLOCKED_HINT);
      child = null;
      return;
    }

    const handle = child;
    const spawnedAt = Date.now();
    const pipe = (name) => {
      const stream = handle && handle[name];
      if (!stream || typeof stream.on !== 'function') {
        log(`child.${name} not available`);
        return;
      }
      stream.setEncoding?.('utf8');
      stream.on('data', (chunk) => log(`child.${name}:`, String(chunk).trimEnd()));
    };
    pipe('stdout');
    pipe('stderr');

    // t8 D1: do NOT reset the counter on every spawn; only reset it after the
    // child has been stable for a while, so repeated crashes still trip
    // maxRespawns (diag shows "respawn limit reached" and then no new spawn).
    clearStable();
    stableTimer = setTimeout(() => {
      stableTimer = null;
      if (!disposed && child === handle) respawnCount = 0;
    }, STABLE_MS);

    log('spawned HUD', cfg.appDir, 'via', cfg.launcherPath);

    void child.done.then(
      (outcome) => {
        clearStable();
        child = null;
        if (disposed) return;
        log('HUD exited:', JSON.stringify(outcome));
        if (Date.now() - spawnedAt < 5_000 && outcome && outcome.code !== 0) {
          // Died within 5s: almost always a policy/AV block rather than a crash.
          log(LAUNCH_BLOCKED_HINT);
        }
        // Exit 0 means the app quit on purpose: either the user closed it, or we
        // handed off to an already-running instance (single-instance lock). In
        // both cases respawning would fight the user / thrash the lock, so stop.
        if (outcome && outcome.code === 0) {
          log('HUD exited cleanly; not respawning');
          return;
        }
        scheduleRespawn();
      },
      (err) => {
        clearStable();
        child = null;
        if (disposed) return;
        log('HUD spawn/exit error:', err?.message ?? err);
        scheduleRespawn();
      },
    );
  };

  const ensureRunning = () => {
    if (disposed) return false;
    if (child) return true; // a live child we spawned; do not duplicate (t15 #21)
    if (hudLikelyRunning()) {
      const d = preExistingDiscovery;
      log(
        'skip spawn: HUD likely already running (fresh discovery pid=' + d.pid +
          ' updatedAt=' + d.updatedAt + ' ageMs=' + ageMsOf(d.updatedAt) + ')',
      );
      return false;
    }
    spawnChild();
    return true;
  };

  // --- command (t7) --------------------------------------------------------
  let unregisterCommand = null;
  if (commands && typeof commands.register === 'function') {
    unregisterCommand = commands.register({
      name: 'dsh-hud',
      description: '开关 DSH 悬浮胶囊（DSH HUD）：on 启动 / off 退出 / status 查看',
      input: { hint: 'on | off | status | toggle | show | hide | reload（留空 = toggle）' },
      handler: async ({ rawInput = '' }) => {
        if (disposed) return { kind: 'error', text: 'DSH HUD 插件已卸载' };
        // Only manage the child when spawnApp is enabled; under the default the
        // HUD self-starts and this command just writes control.json for it.
        if (cfg.spawnApp) ensureRunning();
        const action = (rawInput || '').trim().toLowerCase();
        // "Running" = we spawned a live child (spawnApp) OR the HUD self-started
        // and left a fresh discovery entry owned by a live process. Under the
        // default spawnApp=false the child is always null, so the old `child`
        // check falsely reported "not running" even while the HUD was up (t22 #4).
        const hudRunning = () => Boolean(child) || hudLikelyRunning();
        // When the HUD is not running, distinguish "not up yet" from "can't find
        // the program at all" (t36 P-02): the latter must tell the user what to do.
        const notRunning = () =>
          hud.found
            ? '但 HUD 未在运行（指令被忽略）'
            : '且未找到 HUD（请设置 hudDir 或 DSH_HUD_DIR）';
        const note = (okText, failText) => ({
          kind: 'success',
          text:
            (hudRunning() ? okText : failText) +
            (hudRunning() && firstRunAutostart ? '（首次运行已自动添加开机启动与开始菜单快捷方式，可在右键菜单关闭）' : ''),
        });
        // 扩展点 2：非内置动作原样透传给 control.json，由 app 侧
        // extensions.registerControlAction 注册的 handler 处理。
        if (action === 'on') {
          if ((await hudProcessCount()) > 0) {
            sendControl('show');
            visible = true;
            return { kind: 'success', text: 'DSH 浮窗已打开（进程已在运行）' };
          }
          const ok = await ensureHudRunning();
          visible = ok;
          return ok
            ? { kind: 'success', text: 'DSH HUD 已启动' }
            : { kind: 'error', text: '启动失败：没有找到打包版 HUD（详见插件诊断日志）' };
        }
        if (action === 'off') {
          if ((await hudProcessCount()) <= 0) return { kind: 'success', text: 'DSH HUD 未在运行' };
          sendControl('quit');
          for (let i = 0; i < 8; i += 1) {
            await sleep(300);
            if ((await hudProcessCount()) <= 0) break;
          }
          if ((await hudProcessCount()) > 0) {
            return { kind: 'error', text: '已发送退出指令，但进程仍在（可手动结束 DSH HUD.exe）' };
          }
          visible = false;
          return { kind: 'success', text: 'DSH HUD 已关闭' };
        }
        if (action === 'status') {
          const n = await hudProcessCount();
          const where = hud.found ? hud.exe : '未找到安装目录';
          return {
            kind: n > 0 ? 'success' : 'info',
            text: (n > 0 ? `运行中（${n} 个进程）` : '未运行') + ' · ' + where,
          };
        }
        const builtins = ['show', 'hide', 'reload', 'toggle'];
        if (action && !builtins.includes(action)) {
          sendControl(action);
          return {
            kind: 'success',
            text: hudRunning()
              ? `已发送自定义动作：${action}`
              : `已发送动作 ${action}，${notRunning()}`,
          };
        }
        switch (action) {
          case 'show':
            sendControl('show');
            visible = true;
            return note('DSH 浮窗已打开', '已发送显示指令，' + notRunning());
          case 'hide':
            sendControl('hide');
            visible = false;
            return note('DSH 浮窗已隐藏', '已发送隐藏指令，' + notRunning());
          case 'reload':
            sendControl('reload');
            return note('已通知 DSH 浮窗重载 Web UI', '已发送重载指令，' + notRunning());
          case 'toggle':
          default:
            visible = !visible;
            sendControl('toggle');
            return note(
              visible ? 'DSH 浮窗已打开' : 'DSH 浮窗已隐藏',
              '已发送切换指令，' + notRunning(),
            );
        }
      },
    });
  }

  // --- startup + refresh ---------------------------------------------------
  log(
    'apply pid=' + process.pid,
    'LOCALAPPDATA=' + process.env.LOCALAPPDATA,
    'services=' +
      [webApp ? 'webApp' : '-', connection ? 'connection' : '-', webServer ? 'webServer' : '-', subprocess ? 'subprocess' : '-', commands ? 'commands' : '-'].join(','),
    'spawnApp=' + cfg.spawnApp,
    'electronExists=' + existsSync(cfg.electronPath),
  );
  // Start clean: a crashed/short-lived instance may leave *.tmp files behind,
  // and "one unique tmp per write" only holds if no stale ones survive (t12 D2).
  // Strictly sequential: the sweep must finish before the first discovery write
  // starts, otherwise it can delete the tmp of that very write (t16 B1).
  void (async () => {
    await cleanupTmpFiles();

    // Every step is isolated: one failure must not skip the rest (t40 P-03).
    try {
      const d = await writeDiscovery();
      log('discovery written port=' + d.port + ' origin=' + d.origin);
      notifyReloadIfChanged(d);
    } catch (err) {
      log('discovery write failed:', err?.message ?? err);
      // Early-boot race: `webApp`/`connection` mount late, so retry with a
      // widening delay instead of leaving the HUD with a stale/absent file.
      const delays = [2000, 4000, 8000, 15000, 30000];
      const retry = (i) => {
        if (disposed || i >= delays.length) return;
        discoveryRetryTimer = setTimeout(async () => {
          discoveryRetryTimer = null;
          if (disposed) return;
          try {
            const d = await writeDiscovery();
            log('discovery written port=' + d.port + ' origin=' + d.origin + ' (retry)');
            notifyReloadIfChanged(d);
          } catch (e2) {
            log('discovery retry failed:', e2?.message ?? e2);
            retry(i + 1);
          }
        }, delays[i]);
        if (discoveryRetryTimer.unref) discoveryRetryTimer.unref();
      };
      retry(0);
    }

    // npm installs carry the plugin only; fetch the app once when it is absent.
    if (process.platform === 'win32' && process.env.DSH_HUD_NO_AUTO_INSTALL !== '1' && !hud.found) {
      try {
        log('HUD not found; auto-installing from the latest release (first run)');
        const r = await installHudApp();
        log('auto-install:', r.ok ? r.message : 'failed: ' + r.message);
        if (r.ok) {
          refreshHud();
          log(
            hud.found
              ? 'HUD found after auto-install: ' + (hud.exe ?? hud.dir)
              : 'HUD still missing after auto-install (' + hud.reason + ')',
          );
        }
      } catch (err) {
        log('auto-install failed:', err?.message ?? err);
      }
    }

    try {
      const wantAutostart = autostartDesired();
      if (wantAutostart === true) {
        await applyAutostart(true);
      } else if (wantAutostart === false) {
        await applyAutostart(false);
      } else if (packagedLauncher() && process.env.DSH_HUD_NO_AUTOSTART !== '1') {
        // P-07: a fresh plugin-only install has no cookie and no shortcut, so
        // without this the capsule would never appear at logon. Install once,
        // then record the decision so a later "off" is never overridden.
        await installFirstRunAutostart();
      }
    } catch (err) {
      log('autostart step failed:', err?.message ?? err);
    }

    // Only the opt-in task path registers a scheduled task. Default installs
    // spawn the exe directly, so we never leave behind a task whose action is
    // an unsigned auto-start target (that is what AV tools flag).
    if (useTaskOnly()) {
      try {
        await ensureLaunchTask();
      } catch (err) {
        log('launch task setup failed:', err?.message ?? err);
      }
    } else {
      await removeLegacyLaunchTask();
    }

    // P-08: the HUD cannot write %APPDATA%\Roaming itself (Low IL), so the
    // Medium-IL host owns the Start-menu shortcut as well.
    try {
      await ensureStartMenuShortcut();
    } catch (err) {
      log('start-menu shortcut failed:', err?.message ?? err);
    }

    try {
      // Legacy opt-in path first: it starts the dev checkout synchronously.
      if (cfg.spawnApp) ensureRunning();
      // "Follow DSH" (packaged installs only): the scheduled task is the one
      // launcher that neither crashes the host nor needs a click.
      if (cfg.autoStartWithDsh && !cfg.spawnApp && packagedLauncher()) {
        if (autostartDesired() === false) {
          log('auto-start with DSH skipped (user turned autostart off)');
        } else if ((await hudProcessCount()) > 0) {
          log('capsule already running; skip auto-start');
          // The HUD outlived a DSH restart: it still holds the previous
          // origin/token, so ask it to reconnect instead of waiting for its
          // own recovery poll.
          sendControl('reload');
          nudgeReload(2500, 'HUD was already running');
        } else {
          const started = await ensureHudRunning();
          log(started ? 'auto-started with DSH' : 'auto-start with DSH failed (see log above)');
        }
      }
    } catch (err) {
      log('start-with-DSH step failed:', err?.message ?? err);
    }
  })();

  // --- host-side privileged actions ---------------------------------------
  // The HUD runs at Low Mandatory Level (it is started from a user shell); UIPI
  // silently drops ShowWindow/SetForegroundWindow aimed at a Medium-IL window,
  // which is why every "focused ..." log line was a no-op. This host process is
  // Medium, so the HUD posts a request file and the launch + focus happen here.
  const IPC_POLL_MS = 500;
  const DSH_DESKTOP_EXE = desktopExe;
  // 多个 IPC 目录里可能各有一个 request.json：只用单一 lastRequestId 去重时，
  // 两个文件的 id 会互相覆盖，导致「过期日志 + 重放 autostart」每 500ms 循环一次。
  // 改为按 id 集合去重（有上限），并在处理/丢弃后删除 request.json。
  const handledRequestIds = new Set();
  const markHandled = (id) => {
    if (!id) return;
    handledRequestIds.add(id);
    if (handledRequestIds.size > 64) {
      const first = handledRequestIds.values().next().value;
      if (first) handledRequestIds.delete(first);
    }
  };
  let ipcBusy = false;
  // Two writers exist: a dev checkout (Low IL, can only write inside the repo)
  // and a packaged build (profile may live elsewhere). Poll every candidate so
  // either layout reaches the bridge; DSH_HUD_IPC_DIR still wins outright.
  const ipcDirectories = () => {
    if (process.env.DSH_HUD_IPC_DIR) return [process.env.DSH_HUD_IPC_DIR];
    // Canonical folder first: the app writes here in both dev and packaged
    // runs (2026-11-23 desktop-focus bug), the legacy paths stay for older
    // builds that still drop their request next to the install root.
    const dirs = [];
    if (process.env.LOCALAPPDATA) {
      dirs.push(path.join(process.env.LOCALAPPDATA, 'dsh-hud', 'ipc'));
    }
    dirs.push(path.join(path.dirname(cfg.appDir), 'artifacts', 'ipc'));
    // Packaged installs write next to their own resources directory
    // (<root>/artifacts/ipc, or <root>/resources/artifacts/ipc when the asar is
    // under resources/). Without this the desktop-focus request silently times
    // out on any machine that is not the build machine (t40 P-02).
    if (hud.found) {
      // Compatibility: builds up to 0.5.7 derived their ipc dir from the asar
      // location (<root>/app/resources/app.asar → <root>/app/artifacts/ipc).
      // Users can update the plugin before the app, so keep polling that path.
      if (hud.dir) dirs.push(path.join(hud.dir, 'artifacts', 'ipc'));
      const root = hud.root ?? (hud.dir && path.basename(hud.dir) === 'app' ? path.dirname(hud.dir) : hud.dir);
      if (root) {
        dirs.push(path.join(root, 'artifacts', 'ipc'));
        dirs.push(path.join(root, 'resources', 'artifacts', 'ipc'));
      }
    }
    return dirs;
  };
  // A request that sat on disk while the host was down is history, not a
  // command; replaying it would e.g. steal focus minutes later.
  const IPC_REQUEST_TTL_MS = 120_000;

// Incremented whenever discovery/control payloads change shape. The HUD compares
// this against its own expectation and only warns on a mismatch (never blocks).
const PROTOCOL_VERSION = 1;

  // --- autostart (dev builds) ---------------------------------------------
  // The HUD runs at Low IL and cannot write the user's Startup folder, but this
  // host is Medium. The HUD therefore drops autostart.json next to its
  // user-data dir and asks us (via ipc/request.json {action:"autostart"}) to
  // install or remove the logon script.
  const hudUserDataDir = () =>
    process.env.DSH_HUD_USER_DATA || path.join(path.dirname(cfg.appDir), 'artifacts', 'udd-hud');
  const startupCmdFile = () =>
    path.join(
      process.env.APPDATA || '',
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'Startup',
      'dsh-hud.cmd',
    );
  // The login entry used to be a .cmd file, which flashes a console window on
  // every boot. A .vbs wrapper runs the same command with window style 0, so
  // nothing appears on screen (2026-12-03).
  const startupVbsFile = () =>
    path.join(
      process.env.APPDATA || '',
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'Startup',
      'dsh-hud.vbs',
    );
  // Preferred login entry on packaged builds: a plain .lnk shortcut. It is a
  // GUI shortcut, so Windows never opens a console window and no script host
  // (wscript/cmd) is involved (2026-12-03). The .vbs/.cmd versions are kept
  // only as fallbacks for dev builds or when shortcut creation fails.
  const startupLnkFile = () =>
    path.join(
      process.env.APPDATA || '',
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'Startup',
      'dsh-hud.lnk',
    );
  // The packaged build cannot start from a plain double-click on this machine
  // (Chromium's sandbox pipe creation is denied), so the logon entry has to
  // carry the same flags the desktop shortcut uses. Prefer the packaged exe;
  // fall back to the dev checkout when it has not been built.
  const packagedLauncher = () => {
    // A packaged Release folder can now come from hudDir/exePath or any of the
    // standard install locations, not just <repo>/dist/win-unpacked (t36 P-02).
    if (hud.mode === 'exe') return { exe: hud.exe, udd: path.join(hud.root ?? hud.dir, 'udd') };
    return null;
  };
  const autostartScript = () => {
    const packaged = packagedLauncher();
    if (packaged) {
      return [
        "' DSH HUD autostart (packaged build; delete this file to disable).",
        "' Runs the app without a console window (window style 0).",
        "' Every run appends one line to %LOCALAPPDATA%\\dsh-hud\\autostart.log so a",
        "' logon failure is diagnosable instead of a silent no-op (2026-12-04).",
        'On Error Resume Next',
        'Set sh = CreateObject("WScript.Shell")',
        'sh.Run """' + packaged.exe + '"" --no-sandbox --user-data-dir=""' +
          packaged.udd + '""", 0, False',
        'Dim fso, f, logDir, line',
        'logDir = "' + (process.env.LOCALAPPDATA || '') + '\\dsh-hud"',
        'Set fso = CreateObject("Scripting.FileSystemObject")',
        'If Not fso.FolderExists(logDir) Then fso.CreateFolder logDir',
        'Set f = fso.OpenTextFile(logDir & "\\autostart.log", 8, True)',
        'If Err.Number <> 0 Then',
        '  line = Now & " FAILED " & Err.Number & " " & Err.Description',
        'Else',
        '  line = Now & " started " & "' + packaged.exe.replace(/'/g, "''") + '"',
        'End If',
        'f.WriteLine line',
        'f.Close',
        '',
      ].join('\r\n');
    }
    return [
      "' DSH HUD autostart (dev build; delete this file to disable).",
      'Set sh = CreateObject("WScript.Shell")',
      'sh.Run """' + cfg.electronPath + '"" --no-sandbox --user-data-dir=""' +
        hudUserDataDir() + '"" ""' + cfg.appDir + '""", 0, False',
      '',
    ].join('\r\n');
  };
  // A temporary exe (test fixture, half-extracted zip) must never become the
  // logon entry: the file disappears and every login shows "Windows cannot
  // find ...". Same guard as the scheduled-task path.
  const isTempPath = (p) => {
    const t = os.tmpdir().toLowerCase();
    return String(p || '').toLowerCase().startsWith(t);
  };
  // The startup reconcile and the HUD's own logon toggle can arrive at the
  // same time. Both used to create/delete Startup\dsh-hud.lnk concurrently:
  // one side saved the .lnk while the other removed it or fell back to .vbs,
  // leaving a healthy install with a script wrapper instead of a shortcut.
  // Serialize every caller so each apply sees the previous result.
  let autostartChain = Promise.resolve();
  function applyAutostart(enabled) {
    const run = autostartChain.then(() => applyAutostartNow(enabled));
    autostartChain = run.then(() => undefined, () => undefined);
    return run;
  }
  async function applyAutostartNow(enabled) {
    const lnk = startupLnkFile();
    const vbs = startupVbsFile();
    const legacy = startupCmdFile();
    // The login entry is a .vbs wrapper: wscript is a GUI host, so it starts
    // the app with window style 0 and never opens a console (the old .cmd did,
    // 2026-12-03). The .lnk variant is only used once shortcut creation is
    // available at apply time; it is not required here.
    if (!enabled) {
      await rm(lnk, { force: true });
      await rm(vbs, { force: true });
      await rm(legacy, { force: true });
      log('autostart removed:', vbs);
      return vbs;
    }
    const packaged = packagedLauncher();
    const exe = packaged ? packaged.exe : cfg.electronPath;
    if (isTempPath(exe) && process.env.DSH_HUD_ALLOW_TEMP_AUTOSTART !== '1') {
      log('autostart skipped: launcher lives in a temp folder', exe);
      return vbs;
    }
    // Packaged builds prefer a plain .lnk: Windows treats it as an application
    // shortcut, so no console and no script host are involved (2026-12-03).
    // Always rewrite it on apply so a shortcut left behind by an older install
    // path (or deleted dist folder) is repaired instead of silently reused.
    if (packaged && process.env.DSH_HUD_AUTOSTART_LNK !== '0') {
      const made = await ensureStartupShortcut(packaged);
      if (made) {
        await rm(vbs, { force: true });
        await rm(legacy, { force: true });
        log('autostart installed:', made);
        return made;
      }
    }
    await mkdir(path.dirname(vbs), { recursive: true });
    await writeFile(vbs, autostartScript(), 'ascii');
    await rm(lnk, { force: true });
    await rm(legacy, { force: true });
    log('autostart installed:', vbs);
    return vbs;
  }
  let startupLnkInstalled = null;
  // Writes Startup\dsh-hud.lnk through WScript.Shell (Medium host). It is
  // rewritten on every apply so stale targets are repaired. Failure returns
  // null so the caller can fall back to .vbs.
  async function ensureStartupShortcut(packaged) {
    // Tests run with this guard and must not spawn PowerShell or touch the real
    // Startup folder; they cover the .vbs fallback instead.
    if (process.env.DSH_HUD_NO_STARTMENU === '1') return null;
    const lnk = startupLnkFile();
    await mkdir(path.dirname(lnk), { recursive: true });
    const args = '--no-sandbox --user-data-dir="' + packaged.udd + '"';
    const ps = [
      "$ErrorActionPreference = 'Stop';",
      '$ws = New-Object -ComObject WScript.Shell;',
      "$p = '" + psQuote(lnk) + "';",
      "$wantExe = '" + psQuote(packaged.exe) + "';",
      "$wantArgs = '" + psQuote(args) + "';",
      "$wantDir = '" + psQuote(path.dirname(packaged.exe)) + "';",
      '$lnk = $ws.CreateShortcut($p);',
      // Skip the write when the existing shortcut already points at the right
      // exe: rewriting a just-created .lnk while Explorer reads it can throw
      // FileLoadException and would wrongly downgrade a healthy .lnk to .vbs.
      'if (($lnk.TargetPath -ne $wantExe) -or ($lnk.Arguments -ne $wantArgs) -or ($lnk.WorkingDirectory -ne $wantDir)) {',
      '  $lnk.TargetPath = $wantExe;',
      '  $lnk.Arguments = $wantArgs;',
      '  $lnk.WorkingDirectory = $wantDir;',
      "  $lnk.IconLocation = '" + psQuote(packaged.exe + ',0') + "';",
      "  $lnk.Description = 'DSH HUD';",
      '  try { $lnk.Save() } catch { }',
      '}',
      '$chk = $ws.CreateShortcut($p);',
      "if ((Test-Path -LiteralPath $p) -and ($chk.TargetPath -eq $wantExe) -and ($chk.Arguments -eq $wantArgs)) { 'ok' } else { 'bad:' + $chk.TargetPath }",
    ].join(' ');
    let last = { code: -1, out: '' };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      last = await runPowerShell(ps);
      if (last.code === 0 && /(^|\s)ok\s*$/.test(last.out) && existsSync(lnk)) {
        startupLnkInstalled = lnk;
        log('autostart shortcut installed:', lnk);
        return lnk;
      }
      // Explorer can briefly lock a freshly written .lnk; one retry is enough
      // to distinguish that from a real failure.
      await new Promise((resolve) => setTimeout(resolve, 160));
    }
    log('autostart shortcut failed, falling back to .vbs:', last.out || 'exit ' + last.code);
    return null;
  }

  const readAutostartCookie = (file) => {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      return Boolean(j && j.enabled);
    } catch {
      return null;
    }
  };
  // 打包版把选择写在 <dist>/udd，开发版写在仓库 artifacts/udd-hud；谁最新
  // 就代表用户当前的心意，两者都缺省时返回 null（不擅自改系统登录项）。
  const autostartDesired = () => {
    const packaged = packagedLauncher();
    if (packaged) {
      const fromPackaged = readAutostartCookie(path.join(packaged.udd, 'autostart.json'));
      if (fromPackaged !== null) return fromPackaged;
    }
    return readAutostartCookie(path.join(hudUserDataDir(), 'autostart.json'));
  };

  // P-07: install the logon entry exactly once for a packaged install, then
  // leave an explicit cookie next to its user-data so the tray menu wins later.
  let firstRunAutostart = null;
  async function installFirstRunAutostart() {
    const packaged = packagedLauncher();
    if (!packaged) return null;
    const file = await applyAutostart(true);
    const cookie = path.join(packaged.udd, 'autostart.json');
    await mkdir(packaged.udd, { recursive: true });
    await writeFile(
      cookie,
      JSON.stringify({ enabled: true, by: 'plugin-first-run', at: new Date().toISOString() }, null, 2) + '\n',
      'utf8',
    );
    firstRunAutostart = file;
    log('autostart first-run installed:', file, 'cookie:', cookie);
    return file;
  }

  // P-08: the HUD cannot create this itself. Started from the desktop it runs
  // at Low Mandatory Level, and saving a .lnk under %APPDATA%\Roaming fails
  // with E_ACCESSDENIED (0x80070005). This host is Medium, so it does the one
  // write; the HUD keeps its own attempt as a fallback for Medium launches.
  const startMenuLink = () =>
    path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'DSH HUD.lnk');
  const psQuote = (s) => String(s).replace(/'/g, "''");
  const runPowerShell = (command, timeoutMs = 15_000) =>
    new Promise((resolve) => {
      let out = '';
      let done = false;
      const finish = (code) => {
        if (done) return;
        done = true;
        resolve({ code, out: out.trim() });
      };
      try {
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        child.stdout.on('data', (b) => { out += b.toString(); });
        child.stderr.on('data', (b) => { out += b.toString(); });
        child.on('error', (err) => { out += String(err?.message ?? err); finish(-1); });
        child.on('close', (code) => finish(code ?? -2));
        setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish(-3); }, timeoutMs);
      } catch (err) {
        out += String(err?.message ?? err);
        finish(-4);
      }
    });
  let startMenuLinkInstalled = null;
  async function ensureStartMenuShortcut() {
    if (process.env.DSH_HUD_NO_STARTMENU === '1') return null;
    const packaged = packagedLauncher();
    if (!packaged) return null;
    const link = startMenuLink();
    await mkdir(path.dirname(link), { recursive: true });
    const args = '--no-sandbox --user-data-dir="' + packaged.udd + '"';
    // Resolve the real Desktop through the shell known folder; USERPROFILE\Desktop
    // often still exists on OneDrive-redirected machines while the visible
    // desktop lives at OneDrive\Desktop. Existing .lnk files are rewritten so a
    // stale install path cannot keep the shortcut broken.
    const ps = [
      "$ErrorActionPreference = 'Stop';",
      '$ws = New-Object -ComObject WScript.Shell;',
      "$links = @('" + psQuote(link) + "', (Join-Path ([Environment]::GetFolderPath('Desktop')) 'DSH HUD.lnk'));",
      "$wantExe = '" + psQuote(packaged.exe) + "';",
      "$wantArgs = '" + psQuote(args) + "';",
      "$wantDir = '" + psQuote(path.dirname(packaged.exe)) + "';",
      'foreach ($p in $links) {',
      "  if (-not (Test-Path -LiteralPath (Split-Path -Parent $p))) { continue }",
      '  $lnk = $ws.CreateShortcut($p);',
      '  if (($lnk.TargetPath -ne $wantExe) -or ($lnk.Arguments -ne $wantArgs) -or ($lnk.WorkingDirectory -ne $wantDir)) {',
      '    $lnk.TargetPath = $wantExe;',
      '    $lnk.Arguments = $wantArgs;',
      '    $lnk.WorkingDirectory = $wantDir;',
      "    $lnk.IconLocation = '" + psQuote(packaged.exe + ',0') + "';",
      "    $lnk.Description = 'DSH HUD';",
      '    try { $lnk.Save() } catch { }',
      '  }',
      '}',
      "$start = $ws.CreateShortcut('" + psQuote(link) + "');",
      "if ((Test-Path -LiteralPath '" + psQuote(link) + "') -and ($start.TargetPath -eq $wantExe) -and ($start.Arguments -eq $wantArgs)) { 'ok' } else { 'bad:' + $start.TargetPath }",
    ].join(' ');
    const { code, out } = await runPowerShell(ps);
    if (code === 0 && /(^|\s)ok\s*$/.test(out)) {
      startMenuLinkInstalled = link;
      log('start-menu shortcut installed:', link);
      return link;
    }
    log('start-menu shortcut failed:', out || 'exit ' + code);
    return null;
  }

  // --- launch task (on/off from DSH) ---------------------------------------
  // 2026-11-13 the host's direct spawn died at 0x80000003 (Chromium setting up
  // crashpad/mojo). Re-tested 2026-11-18: the crash came from the child falling
  // back to the shared %APPDATA%\Electron profile -- with `--no-sandbox` plus a
  // writable `--user-data-dir` a direct spawn from this host stays up (verified
  // end-to-end, 5 processes, no 8s exit). Direct spawn is therefore the default
  // again; the per-user scheduled task is kept only as the opt-in fallback
  // (`DSH_HUD_USE_TASK=1`), because a task that starts an unsigned exe is what
  // AV like 悟空 flags. `off` uses the control channel's quit action.
  const LAUNCH_TASK = 'dsh-hud-launch';
  let launchTaskReady = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function removeLaunchTask() {
    const ps =
      "$ErrorActionPreference = 'SilentlyContinue';" +
      " if (Get-ScheduledTask -TaskName '" + LAUNCH_TASK + "' -ErrorAction SilentlyContinue)" +
      " { Unregister-ScheduledTask -TaskName '" + LAUNCH_TASK + "' -Confirm:$false }";
    await runPowerShell(ps, 15_000).catch(() => {});
    launchTaskReady = false;
    log('launch task removed (no valid HUD exe)');
  }

  async function ensureLaunchTask() {
    if (process.env.DSH_HUD_NO_LAUNCH_TASK === '1') return false;
    const packaged = packagedLauncher();
    if (!packaged) return false;
    // A task whose action points at a missing exe makes Windows pop
    // "找不到文件" on every logon. Tests used to resolve a throwaway exe under
    // %TEMP% and leave that task behind, so refuse anything that is not a real
    // installed binary (and never a temp path) and clean the stale task up.
    const tmp = path.resolve(os.tmpdir()).toLowerCase();
    if (!existsSync(packaged.exe) || path.resolve(packaged.exe).toLowerCase().startsWith(tmp)) {
      await removeLaunchTask();
      return false;
    }
    const ps = [
      "$ErrorActionPreference = 'Stop';",
      'try {',
      "$a = New-ScheduledTaskAction -Execute '" + psQuote(packaged.exe) + "'",
      "  -Argument '--no-sandbox --user-data-dir=\"" + psQuote(packaged.udd) + "\"'",
      "  -WorkingDirectory '" + psQuote(path.dirname(packaged.exe)) + "';",
      '$t = New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(1);',
      "Register-ScheduledTask -TaskName '" + LAUNCH_TASK + "' -Action $a -Trigger $t -Force | Out-Null;",
      "'ok'",
      "} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
    ].join(' ');
    const { code, out } = await runPowerShell(ps, 20_000);
    launchTaskReady = code === 0;
    log(launchTaskReady ? 'launch task ready: ' + LAUNCH_TASK : 'launch task failed: ' + (out || 'exit ' + code));
    return launchTaskReady;
  }

  const useTaskOnly = () => process.env.DSH_HUD_USE_TASK === '1';

  /**
   * Start the packaged HUD as a detached child of this host process.
   *
   * The child must get `--no-sandbox` and a writable `--user-data-dir`: without
   * them Chromium picks the shared `%APPDATA%\Electron` profile and aborts with
   * 0x80000003 before any of our JS runs. `detached` + `unref` keeps it alive
   * when DSH exits; `stdio: 'ignore'` keeps the pipes out of our process tree.
   */
  async function startHudDirect() {
    const packaged = packagedLauncher();
    if (!packaged) {
      log('direct launch skipped: no packaged launcher resolved');
      return false;
    }
    // Never let the child inherit ELECTRON_RUN_AS_NODE: some DSH shells set it,
    // and an Electron binary started with it runs as plain Node (no window).
    const childEnv = { ...process.env };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    try {
      const child = spawn(packaged.exe, ['--no-sandbox', '--user-data-dir=' + packaged.udd], {
        cwd: path.dirname(packaged.exe),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: childEnv,
      });
      child.on('error', (err) => log('direct launch error:', err?.message ?? err));
      child.unref();
      log('direct launch requested: ' + path.basename(packaged.exe) + ' pid=' + child.pid);
    } catch (err) {
      log('direct launch failed:', err?.message ?? err);
      return false;
    }
    for (let i = 0; i < 10; i += 1) {
      await sleep(600);
      if ((await hudProcessCount()) > 0) {
        log('direct launch confirmed: DSH HUD is running');
        nudgeReload(4000, 'direct launch');
        return true;
      }
    }
    log('direct launch: no DSH HUD process appeared within 6s');
    return false;
  }

  /** Default launcher: direct spawn first, scheduled task only as fallback. */
  async function ensureHudRunning() {
    if ((await hudProcessCount()) > 0) return true;
    if (!useTaskOnly()) {
      if (await startHudDirect()) return true;
      log('direct launch did not work; falling back to the scheduled task');
    }
    return startHudViaTask().catch(() => false);
  }

  /**
   * 0.5.4 and older always registered `dsh-hud-launch`. Now that the default is
   * a direct spawn, a leftover task is pure downside: a scheduled task pointing
   * at an unsigned exe is exactly what AV vendors flag. Drop it when we are not
   * in task mode (the fallback recreates it on demand).
   */
  async function removeLegacyLaunchTask() {
    if (useTaskOnly()) return;
    if (process.env.DSH_HUD_NO_LAUNCH_TASK === '1') return;
    try {
      const ps =
        "$ErrorActionPreference = 'SilentlyContinue';" +
        " if (Get-ScheduledTask -TaskName '" + LAUNCH_TASK + "' -ErrorAction SilentlyContinue)" +
        " { Unregister-ScheduledTask -TaskName '" + LAUNCH_TASK + "' -Confirm:$false; 'removed' } else { 'absent' }";
      const { out } = await runPowerShell(ps, 15_000);
      if (out.trim() === 'removed') log('legacy launch task removed (direct launch is the default now)');
    } catch (err) {
      log('legacy launch task cleanup failed:', err?.message ?? err);
    }
  }

  async function hudProcessCount() {
    const { code, out } = await runPowerShell(
      "(Get-Process -Name 'DSH HUD' -ErrorAction SilentlyContinue | Measure-Object).Count",
    );
    if (code !== 0) return -1;
    const n = Number.parseInt(out.trim(), 10);
    return Number.isFinite(n) ? n : -1;
  }

  async function startHudViaTask() {
    if (!launchTaskReady && !(await ensureLaunchTask())) return false;
    const { code } = await runPowerShell("Start-ScheduledTask -TaskName '" + LAUNCH_TASK + "'; 'ok'", 20_000);
    if (code !== 0) return false;
    for (let i = 0; i < 10; i += 1) {
      await sleep(600);
      if ((await hudProcessCount()) > 0) {
        nudgeReload(4000, 'scheduled task launch');
        return true;
      }
    }
    log('launch task ran but no DSH HUD process appeared');
    log(LAUNCH_BLOCKED_HINT);
    return false;
  }

  async function runFocusHelper() {
    const script = path.join(cfg.appDir, 'scripts', 'focus-dsh.ps1');
    if (!existsSync(script)) return { code: -1, out: 'helper missing' };
    return await new Promise((resolve) => {
      let out = '';
      let done = false;
      const finish = (code) => {
        if (done) return;
        done = true;
        resolve({ code, out: out.trim().split(/\r?\n/)[0] || '' });
      };
      try {
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ExePath', DSH_DESKTOP_EXE],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        child.stdout.on('data', (b) => { out += b.toString(); });
        child.stderr.on('data', (b) => { out += b.toString(); });
        child.on('error', (err) => { out += String(err?.message ?? err); finish(-2); });
        child.on('close', (code) => finish(code ?? -3));
        setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish(-4); }, 8000);
      } catch (err) {
        out += String(err?.message ?? err);
        finish(-5);
      }
    });
  }

  async function handleDesktopRequest(req) {
    const exe = req.exe || DSH_DESKTOP_EXE;
    log('ipc request:', req.action, exe);
    if (exe && existsSync(exe)) {
      try {
        spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
        log('ipc launch requested');
      } catch (err) {
        log('ipc launch failed:', err?.message ?? err);
      }
    }
    await new Promise((r) => setTimeout(r, 900));
    const { code, out } = await runFocusHelper();
    log('ipc focus helper exit=' + code + ' out=' + out);
    return { ok: code === 0, out: out || 'exit ' + code };
  }

  // The HUD runs at Low IL; a folder created here (Medium IL) carries a Medium
  // mandatory label, so the HUD's mkdir/write inside it fails with EPERM
  // (2026-11-23 "打开 DSH 桌面窗口" bug). Create the canonical folder ourselves
  // and drop its integrity label to Low so both sides can use it.
  const ensureIpcDirectory = () => {
    const la = process.env.LOCALAPPDATA;
    if (process.platform !== 'win32' || !la) return;
    const dir = path.join(la, 'dsh-hud', 'ipc');
    try {
      mkdirSync(dir, { recursive: true });
      const r = spawnSync('icacls', [dir, '/setintegritylevel', '(OI)(CI)Low'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      log('ipc dir ready:', dir, 'icacls=' + (r.status ?? 'n/a'));
    } catch (err) {
      log('ipc dir setup failed:', err?.message ?? err);
    }
  };
  ensureIpcDirectory();

  const ipcTimer = setInterval(() => {
    if (disposed || ipcBusy) return;
    for (const dir of ipcDirectories()) {
      let raw;
      try { raw = readFileSync(path.join(dir, 'request.json'), 'utf8'); } catch { continue; }
      let req;
      try { req = JSON.parse(raw); } catch { continue; }
      const verdict = requestVerdict(req, handledRequestIds, Date.now(), IPC_REQUEST_TTL_MS);
      if (verdict === 'skip') continue;
      if (verdict === 'expired') {
        markHandled(req.id);
        log('ipc request expired, dropped:', req.action, req.id);
        try { unlinkSync(path.join(dir, 'request.json')); } catch { /* best effort */ }
        continue;
      }
      markHandled(req.id);
      ipcBusy = true;
      const task = req.action === 'selection'
        ? captureSelectionText().then((text) => ({ ok: true, out: text })).catch((err) => ({ ok: false, out: String(err?.message ?? err) }))
        : req.action === 'autostart'
        ? applyAutostart(Boolean(req.enabled)).then((file) => ({ ok: true, out: 'autostart ' + (req.enabled ? 'on' : 'off') + ' ' + file }))
        : req.action === 'balance'
          ? balanceWatch.refresh()
          : handleDesktopRequest(req);
      void task
        .then(async (res) => {
          const file = path.join(dir, 'result.json');
          const tmp = `${file}.${process.pid}.tmp`;
          await mkdir(dir, { recursive: true });
          await writeFile(tmp, JSON.stringify({ id: req.id, ok: res.ok, out: res.out, at: Date.now() }, null, 2));
          await rename(tmp, file);
          try { unlinkSync(path.join(dir, 'request.json')); } catch { /* best effort */ }
        })
        .catch((err) => log('ipc handle failed:', err?.message ?? err))
        .finally(() => { ipcBusy = false; });
      return; // one request per tick
    }
  }, IPC_POLL_MS);

  let updateTimer = null;
  let updateKickTimer = null;
  if (process.env.DSH_HUD_NO_PLUGIN_UPDATE !== '1') {
    const kick = () => {
      if (disposed) return;
      void checkPluginUpdate().catch((err) => log('plugin update check failed:', err?.message ?? err));
    };
    updateKickTimer = setTimeout(kick, 10_000);
    updateTimer = setInterval(kick, PLUGIN_UPDATE_CHECK_MS);
    if (updateTimer.unref) updateTimer.unref();
    if (updateKickTimer.unref) updateKickTimer.unref();
  }

  // --- turn-done notifications (control.json action: "notify") ------------
  // Registered after every other setup so a notification bug can never delay
  // discovery/autostart. Unit tests set DSH_HUD_NO_NOTIFY=1, so this returns a
  // no-op and their fake ctx never sees an `on` call.
  const disposeNotify = installTurnNotify({ ctx, sendControl, log });
  const disposeStatus = installStatusWatch({ ctx, sendControl, log });
  const disposeApproval = installApprovalWatch({ ctx, sendControl, log });
  const disposeForeground = installForegroundWatch({ sendControl, log, spawn });
  const balanceWatch = installBalanceWatch({ ctx, log, sendControl });
  const capsFile = writePluginCaps();
  log('plugin caps written: ' + (capsFile || 'failed'));

  const timer = setInterval(() => {
    if (disposed) return;
    void writeDiscovery()
      .then((d) => notifyReloadIfChanged(d))
      .catch((err) => log('discovery refresh failed:', err?.message ?? err));
  }, cfg.refreshMs);

  // --- dispose -------------------------------------------------------------
  return () => {
    log('dispose: plugin unloaded pid=' + process.pid);
    disposed = true;
    APPLIED_KEYS.delete(applyKey);
    clearInterval(timer);
    if (discoveryRetryTimer) { clearTimeout(discoveryRetryTimer); discoveryRetryTimer = null; }
    clearInterval(ipcTimer);
    if (updateTimer) clearInterval(updateTimer);
    if (updateKickTimer) clearTimeout(updateKickTimer);
    if (respawnTimer) clearTimeout(respawnTimer);
    disposeNotify();
    disposeStatus();
    disposeApproval();
    disposeForeground();
    if (typeof offSignedEntry === 'function') {
      try {
        offSignedEntry();
      } catch {
        /* already disposed */
      }
    }
    balanceWatch.dispose();
    clearStable();
    abort.abort();
    if (child) {
      try {
        child.terminate();
      } catch {
        /* already gone */
      }
    }
    child = null;
    if (unregisterCommand) {
      try {
        unregisterCommand();
      } catch {
        /* ignore */
      }
    }
    void rm(dFile, { force: true }).catch(() => {});
    void rm(dTmp, { force: true }).catch(() => {});
    void rm(cFile, { force: true }).catch(() => {});
    void cleanupTmpFiles().catch(() => {});
  };
}
