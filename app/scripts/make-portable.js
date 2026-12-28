'use strict';

// 本脚本也会在「ELECTRON_RUN_AS_NODE=1 DSH HUD/DeepSeek Harness.exe」下运行（本机无独立 node）。
// Electron 的 fs 默认会把 .asar 当归档解析，导致 copyFileSync('resources/default_app.asar') 报
// `ENOENT, not found in ...default_app.asar`；关掉 ASAR 支持后按普通文件复制。纯 node 下无副作用。
process.noAsar = true;

// ---------------------------------------------------------------------------
// make-portable.js — 手动打包 fallback（纯 JS，不 spawn 子进程）
//
// 产出 dist/win-unpacked/（可运行便携目录；运行时在 app/ 子目录，根目录只有
// 启动器 DSH HUD.lnk / 启动 DSH HUD.cmd / README.txt）+ dist/*.zip。
// 在 DSH agent 沙箱内可用（electron-builder 收集 node_modules 时 spawn pnpm
// 会撞 EPERM 边界，本脚本绕开它）。
//
// 注意：本脚本不嵌入图标、不写 exe 版本资源；完整构建请用
// build-portable.cmd（electron-builder，会做图标 + zip + 版本资源）。
//
// 用法：
//   node app\scripts\make-portable.js
// ---------------------------------------------------------------------------

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const asar = require('@electron/asar');

// APP_DIR 可被 DSH_HUD_APP_DIR 覆盖，供 t24 自测「缺件必须非 0 退出」：
// 把 app 复制到临时目录删掉某文件，再 DSH_HUD_APP_DIR=<temp> node make-portable.js。
// 只覆盖 APP_DIR；负测在 assertSourceFiles 阶段即退出，不会触及后续拷贝。
const APP_DIR = process.env.DSH_HUD_APP_DIR
  ? path.resolve(process.env.DSH_HUD_APP_DIR)
  : path.resolve(__dirname, '..');
const ROOT = path.resolve(APP_DIR, '..');
const ELECTRON_DIST = path.join(ROOT, 'runtime', 'node_modules', 'electron', 'dist');
// DSH_HUD_OUT_DIR lets a build go to a separate directory when the default
// dist/win-unpacked is locked by another process (for example the running
// HUD/DSH host on Windows). Default path is unchanged.
const OUT_DIR = process.env.DSH_HUD_OUT_DIR
  ? path.resolve(process.env.DSH_HUD_OUT_DIR)
  : path.join(ROOT, 'dist', 'win-unpacked');
// P-06: the Electron runtime (exe/resources/dll/locales) lives in OUT_DIR/app/;
// the root only holds launcher files (lnk/cmd/README.txt) so users never
// double-click the raw exe (which crashes before JS runs, 0x80000003).
const APP_OUT_DIR = path.join(OUT_DIR, 'app');
const STAGE_DIR = path.join(ROOT, 'dist', '.staging');
const EXE_NAME = 'DSH HUD.exe';

// 与 package.json build.files 保持一致（打包进 app.asar 的内容）。
const APP_FILES = ['main.js', 'preload.js', 'src', 'renderer', 'scripts', 'package.json'];

// 静态 canonical 清单（t24 #1）：逐条写死关键文件，供「打包前源文件存在性」
// 与「打包后 asar 条目」两处断言共用。必须静态，不能用 readdirSync 动态生成
// —— 否则删掉 src/hud-window.js 后清单里也没了它，断言永远查不出缺件。
const CANONICAL_FILES = [
  'main.js',
  'preload.js',
  'package.json',
  'src/autostart.js',
  'src/compact-css.js',
  'src/config.js',
  'src/constants.js',
  'src/control.js',
  'src/discovery.js',
  'src/extensions.js',
  'src/shortcut.js',
  'src/hotkeys.js',
  'src/hud-window.js',
  'src/web-embed.js',
  'src/window-state.js',
  'renderer/error.html',
  'renderer/host-bounds.js',
  'renderer/hud.css',
  'renderer/hud.js',
  'renderer/index.html',
  'renderer/web-preload.js',
  'renderer/whale.svg',
  'scripts/focus-dsh.ps1',
  'scripts/launch-hud.cjs',
  'src/updater.js',
  'src/selection.js',
  'src/toast.js',
];

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

// 打包开始前断言源文件齐全（t24 #1）：任何关键文件缺失立刻非 0 退出并打印。
function assertSourceFiles() {
  const missing = CANONICAL_FILES.filter((p) => !fs.existsSync(path.join(APP_DIR, p)));
  if (missing.length) {
    console.error('[make-portable] SOURCE FILE ASSERTION FAILED — missing:');
    for (const m of missing) console.error('  - ' + m);
    process.exit(1);
  }
  console.log(`[make-portable] source files assertion OK (${CANONICAL_FILES.length} canonical files present)`);
}

// afterPack 断言（t24 #1）：app.asar 必须包含 canonical 清单里的关键文件。任何
// 缺失都 console.error 并 process.exit(1)，让 CI/用户侧脚本能靠退出码判定构建失效。
async function assertAsarContents(asarPath) {
  const list = await asar.listPackage(asarPath);
  // @electron/asar listPackage returns entries like "\\main.js" and
  // "\\renderer\\error.html" (leading backslash + backslash separators).
  // Normalize to bare forward-slash paths before the membership check.
  const present = new Set(list.map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '')));

  const missing = CANONICAL_FILES.filter((p) => !present.has(p));
  if (missing.length) {
    console.error('[make-portable] ASAR CONTENT ASSERTION FAILED — missing:');
    for (const m of missing) console.error('  - ' + m);
    process.exit(1);
  }
  console.log(`[make-portable] asar content assertion OK (${CANONICAL_FILES.length} canonical entries present)`);
}

// ---------------------------------------------------------------------------
// 打包后处理（每次重建 dist 都会丢，必须在构建末尾自动补回来）：
//   1. resources/artifacts -> 仓库 artifacts 的目录联接：HUD 侧 _ipcDir() 在
//      打包后落到 resources\artifacts\ipc，插件轮询的是 仓库\artifacts\ipc，
//      两者必须指到同一份文件，否则「打开 DSH 桌面窗口」永远 host timeout。
//   2. 启动 DSH HUD.cmd（ASCII+CRLF，带 --no-sandbox 与可写 --user-data-dir）。
//   3. DSH HUD.lnk（无黑框的日常入口，参数同 cmd）。
// ---------------------------------------------------------------------------

function ensureIpcJunction() {
  const linkPath = path.join(APP_OUT_DIR, 'resources', 'artifacts');
  const target = path.join(ROOT, 'artifacts');
  if (!fs.existsSync(target)) {
    console.log('[make-portable] skip ipc junction: repo artifacts dir missing');
    return false;
  }
  try {
    const st = fs.lstatSync(linkPath);
    if (st.isSymbolicLink()) {
      const current = fs.readlinkSync(linkPath);
      if (path.resolve(current) === path.resolve(target)) return true;
      fs.unlinkSync(linkPath);
    } else {
      rmrf(linkPath);
    }
  } catch {
    /* missing: create below */
  }
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(target, linkPath, 'junction');
  console.log('[make-portable] ipc junction created:', linkPath, '->', target);
  return true;
}

function writeLauncherCmd() {
  const udd = path.join(OUT_DIR, 'udd');
  fs.mkdirSync(udd, { recursive: true });
  const body = [
    '@echo off',
    'rem DSH HUD launcher (packaged build).',
    'rem --no-sandbox and a writable --user-data-dir are both required here:',
    'rem Chromium fails before JS runs without them (see docs/environment.md).',
    'set "DSH_HUD_USER_DATA=%~dp0udd"',
    `start "" "%~dp0app\\${EXE_NAME}" --no-sandbox --user-data-dir="%~dp0udd"`,
    '',
  ].join('\r\n');
  const file = path.join(OUT_DIR, '启动 DSH HUD.cmd');
  fs.writeFileSync(file, body, 'ascii');
  console.log('[make-portable] launcher written:', file);
  return file;
}

function writeShortcut() {
  const lnk = path.join(OUT_DIR, 'DSH HUD.lnk');
  const exe = path.join(APP_OUT_DIR, EXE_NAME);
  const udd = path.join(OUT_DIR, 'udd');
  const ps = [
    "$s = New-Object -ComObject WScript.Shell;",
    `$l = $s.CreateShortcut('${lnk.replace(/'/g, "''")}');`,
    `$l.TargetPath = '${exe.replace(/'/g, "''")}';`,
    `$l.Arguments = '--no-sandbox --user-data-dir="${udd.replace(/'/g, "''")}"';`,
    `$l.WorkingDirectory = '${APP_OUT_DIR.replace(/'/g, "''")}';`,
    "$l.Save();",
  ].join(' ');
  try {
    require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'ignore',
    });
    console.log('[make-portable] shortcut written:', lnk);
    return true;
  } catch (err) {
    console.error('[make-portable] shortcut failed (launcher cmd still works):', err && err.message);
    return false;
  }
}

function writeReadme() {
  const file = path.join(OUT_DIR, 'README.txt');
  const body = [
    'DSH HUD - portable package',
    '',
    'Double-click "DSH HUD.lnk" (or run "Start DSH HUD.cmd") to start.',
    '',
    'Do NOT double-click app\\DSH HUD.exe directly: it needs the flags the',
    'shortcut passes, and starting it with no arguments crashes before any',
    'log is written (0x80000003).',
    '',
  ].join('\r\n');
  fs.writeFileSync(file, body, 'ascii');
  console.log('[make-portable] readme written:', file);
  return file;
}

// Minimal deterministic zip writer (deflate level 9, UTF-8 names, no zip64).
// Compress-Archive is slow and cannot exclude junctions reliably; this keeps
// the archive byte-stable across builds and skips reparse points by design.
function crc32Table() {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
}

function writeZipArchive(srcDir, zipPath) {
  const zlib = require('zlib');
  const table = crc32Table();
  const crc32 = (buf) => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const dosTime = (date) => {
    const time = ((date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)) & 0xffff;
    const day = (((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
    return { time, day };
  };
  const files = [];
  const walk = (dir, prefix) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) continue; // dev-only junction (resources/artifacts)
      if (st.isDirectory()) walk(abs, rel);
      else if (st.isFile()) files.push({ abs, rel, size: st.size, mtime: st.mtime });
    }
  };
  walk(srcDir, '');
  const fd = fs.openSync(zipPath, 'w');
  const central = [];
  let offset = 0;
  for (const f of files) {
    const raw = fs.readFileSync(f.abs);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const name = Buffer.from(f.rel, 'utf8');
    const crc = crc32(raw);
    const { time, day } = dosTime(f.mtime);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);             // version needed
    local.writeUInt16LE(0x0800, 6);         // UTF-8 names
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    fs.writeSync(fd, local);
    fs.writeSync(fd, name);
    fs.writeSync(fd, data);
    central.push({ name, crc, comp: data.length, size: raw.length, offset, time, day, method: useDeflate ? 8 : 0 });
    offset += local.length + name.length + data.length;
  }
  const cdStart = offset;
  for (const c of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(20, 6);
    h.writeUInt16LE(0x0800, 8);
    h.writeUInt16LE(c.method, 10);
    h.writeUInt16LE(c.time, 12);
    h.writeUInt16LE(c.day, 14);
    h.writeUInt32LE(c.crc, 16);
    h.writeUInt32LE(c.comp, 20);
    h.writeUInt32LE(c.size, 24);
    h.writeUInt16LE(c.name.length, 28);
    h.writeUInt32LE(c.offset, 42);
    fs.writeSync(fd, h);
    fs.writeSync(fd, c.name);
    offset += h.length + c.name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - cdStart, 12);
  end.writeUInt32LE(cdStart, 16);
  fs.writeSync(fd, end);
  fs.closeSync(fd);
  return { files: files.length, bytes: fs.statSync(zipPath).size };
}

function writeZip() {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8'));
  const zipPath = path.join(ROOT, 'dist', `DSH-HUD-${pkg.version}-win-x64.zip`);
  // Runtime state must never ship: boot.log / udd are per-machine artifacts.
  for (const junk of [path.join(OUT_DIR, 'app', 'boot.log'), path.join(OUT_DIR, 'udd')]) {
    try { fs.rmSync(junk, { recursive: true, force: true }); } catch { /* locked */ }
  }
  if (fs.existsSync(path.join(OUT_DIR, 'udd'))) {
    throw new Error('udd/ re-appeared (a DSH HUD instance is running) — stop it and rebuild, or the zip would ship Chromium caches');
  }
  try {
    fs.rmSync(zipPath, { force: true });
    const result = writeZipArchive(OUT_DIR, zipPath);
    console.log('[make-portable] zip:', zipPath, `${result.bytes} bytes (${(result.bytes / 1048576).toFixed(1)} MB), ${result.files} entries`);
    return zipPath;
  } catch (err) {
    console.error('[make-portable] zip failed (win-unpacked is still usable):', err && err.message);
    return null;
  }
}

function postBuild() {
  if (!fs.existsSync(OUT_DIR)) {
    console.error('[make-portable] post-build skipped: output dir missing:', OUT_DIR);
    process.exit(1);
  }
  ensureIpcJunction();
  writeLauncherCmd();
  writeShortcut();
  writeReadme();
  if (!process.argv.includes('--no-zip')) writeZip();
}

async function main() {
  const postOnly = process.argv.includes('--post-only');

  if (!postOnly) {
  // 0. 打包开始前先断言源文件齐全（t24 #1），缺件立刻非 0 退出。
  assertSourceFiles();

  // 1. 暂存 app 文件
  rmrf(STAGE_DIR);
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  for (const f of APP_FILES) {
    const s = path.join(APP_DIR, f);
    const d = path.join(STAGE_DIR, f);
    const st = fs.statSync(s);
    if (st.isDirectory()) {
      copyDir(s, d);
    } else {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
    }
  }

  // 2. 拷贝 Electron dist（runtime 44.7.0，与开发运行一致）。
  //    每次全量重建，避免旧 45.2.2 的 dll/locales 残留造成版本混杂（t21 #1）。
  rmrf(OUT_DIR);
  console.log('[make-portable] copying Electron dist (runtime 44.7.0) ...');
  copyDir(ELECTRON_DIST, APP_OUT_DIR);

  // 2b. 瘦身：Electron 自带 55 个语言包（约 49 MB）。HUD 只服务中文/英文用户，
  //     Chromium 在没有对应 .pak 时会回落到 en-US，所以保留少量即可。
  const KEEP_LOCALES = new Set(['en-US.pak', 'zh-CN.pak', 'zh-TW.pak']);
  const localesDir = path.join(APP_OUT_DIR, 'locales');
  if (fs.existsSync(localesDir)) {
    const removed = [];
    let freed = 0;
    for (const name of fs.readdirSync(localesDir)) {
      if (KEEP_LOCALES.has(name)) continue;
      const file = path.join(localesDir, name);
      freed += fs.statSync(file).size;
      fs.rmSync(file, { force: true });
      removed.push(name);
    }
    console.log(`[make-portable] locales pruned: kept ${KEEP_LOCALES.size}, removed ${removed.length} (${(freed / 1048576).toFixed(1)} MB)`);
  }

  // 3. 打包 app.asar
  const asarPath = path.join(APP_OUT_DIR, 'resources', 'app.asar');
  fs.mkdirSync(path.dirname(asarPath), { recursive: true });
  console.log('[make-portable] packing app.asar ...');
  await asar.createPackage(STAGE_DIR, asarPath);

  // 3b. afterPack 断言（t21 #1）：asar 必须包含关键脚本与源码，任何缺失非 0 退出。
  await assertAsarContents(asarPath);

  // 4. 重命名 exe
  const exeFrom = path.join(APP_OUT_DIR, 'electron.exe');
  const exeTo = path.join(APP_OUT_DIR, EXE_NAME);
  if (fs.existsSync(exeFrom)) {
    if (fs.existsSync(exeTo)) fs.rmSync(exeTo, { force: true });
    fs.renameSync(exeFrom, exeTo);
  }

  // 5. 清理暂存目录
  rmrf(STAGE_DIR);

  const list = await asar.listPackage(asarPath);
  console.log('[make-portable] app.asar entries:', list.length);

  // P-09: the swap helper runs as a real Node process, so it must live outside
  // the asar (it is also packed inside for dev parity).
  const helperSrc = path.join(APP_DIR, 'updater.cjs');
  const helperDest = path.join(APP_OUT_DIR, 'resources', 'updater.cjs');
  fs.copyFileSync(helperSrc, helperDest);
  const helperBody = fs.readFileSync(helperDest, 'utf8');
  if (!helperBody.includes('process.noAsar')) {
    console.error('[make-portable] updater helper is missing `process.noAsar = true` — app.asar swap would fail at runtime');
    process.exit(1);
  }
  console.log('[make-portable] updater helper:', helperDest);

  // Static manifest for the in-app update check. The release step uploads
  // `app.asar` as an asset next to the portable zip; this file points at it.
  const version = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).version;
  // 0.9.3: surface the release notes in the update dialog too (A: before upgrade).
  let notes = '';
  try {
    const rn = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'src', 'release-notes.json'), 'utf8'));
    if (rn && rn.version === version) {
      const items = (rn.sections || []).flatMap((s) => s.items || []);
      notes = items.slice(0, 4).map((t) => '• ' + t).join('\n');
      if (notes.length > 600) notes = notes.slice(0, 600) + '…';
    }
  } catch { /* notes stay empty; update dialog just omits them */ }
  const asarBuf = fs.readFileSync(asarPath);
  const manifest = {
    version,
    notes,
    appAsar: {
      url: `https://github.com/suianest/dsh-hud/releases/download/v${version}/app.asar`,
      sha256: crypto.createHash('sha256').update(asarBuf).digest('hex'),
      size: asarBuf.length,
    },
  };
  fs.writeFileSync(path.join(ROOT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log('[make-portable] manifest.json:', manifest.appAsar.size, 'bytes,', manifest.appAsar.sha256.slice(0, 12) + '…');
  console.log('[make-portable] exe:', exeTo, fs.existsSync(exeTo) ? 'OK' : 'MISSING');
  console.log('[make-portable] app.asar:', asarPath, `${fs.statSync(asarPath).size} bytes`);
  }

  postBuild();
  console.log('[make-portable] done:', OUT_DIR);
}

main().catch((err) => {
  console.error('[make-portable] failed:', err && err.stack ? err.stack : err);
  process.exit(1);
});
