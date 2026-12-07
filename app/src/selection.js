'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// R-7 选中即问：抓取"其它应用里当前选中的文字"。
//
// Windows 没有公开 API 能直接读别的进程的选区，业界通用做法是模拟一次
// Ctrl+C 再读剪贴板。这里用 PowerShell 的 SendKeys 发一次 ^c，轮询剪贴板
// 直到内容变化（或超时），最后把用户原来的剪贴板还回去。
//
// 已知边界（写进文档，不在代码里兜）：
//   - 目标窗口是管理员权限（Elevated）时，UIPI 会拦住模拟按键；
//   - 有些应用（部分游戏/浏览器全屏）不响应 SendKeys；
//   - 剪贴板被占用（RDP / 剪贴板管理器）时可能读不到。
// ---------------------------------------------------------------------------

// 注意：不在模块顶层 require('electron')——单测在纯 node 下跑，引到 electron
// 会触发二进制定位并报错。用的时候再取。
const { execFile, spawnSync } = require('child_process');

// 热键是 Ctrl+Alt+Q：按键后 Alt/Ctrl 的物理抬起可能还没被系统处理，
// 直接 SendKeys('^c') 会变成 Ctrl+Alt+C，落到应用的快捷键而不是复制。
// 先显式抬起修饰键、等一拍，再发复制。
const COPY_PS =
  "Add-Type -AssemblyName System.Windows.Forms;" +
  "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class KU{[DllImport(\"user32.dll\")]public static extern void keybd_event(byte b,byte s,uint f,IntPtr e);}';" +
  "[KU]::keybd_event(0x11,0,2,[IntPtr]::Zero);[KU]::keybd_event(0x12,0,2,[IntPtr]::Zero);[KU]::keybd_event(0x10,0,2,[IntPtr]::Zero);" +
  "Start-Sleep -Milliseconds 120;" +
  "[System.Windows.Forms.SendKeys]::SendWait('^c')";

// Electron 44 的 clipboard.readText()/writeText() 可能返回 Promise（真机实测
// readText 返回 Promise，直接 String() 会得到 "[object Promise]"）。统一 await。
async function readClipboard(clip) {
  try {
    const v = clip.readText();
    const text = v && typeof v.then === 'function' ? await v : v;
    return String(text == null ? '' : text);
  } catch {
    return '';
  }
}

async function writeClipboard(clip, text) {
  try {
    const r = clip.writeText(String(text == null ? '' : text));
    if (r && typeof r.then === 'function') await r;
    return true;
  } catch {
    return false; // 剪贴板不可用（RDP/被占用）
  }
}

// 发给前台窗口一个 Ctrl+C。windowsHide + 隐藏窗口，不闪控制台。
function sendCopyKey({ timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', COPY_PS],
        { windowsHide: true, timeout: timeoutMs },
        (err) => resolve({ ok: !err, error: err ? String(err.message || err) : '' }),
      );
    } catch (err) {
      resolve({ ok: false, error: String((err && err.message) || err) });
    }
  });
}

// 选中文字 → 提示词。空内容返回空串，调用方据此提示"没有选中文字"。
function buildAskPrompt(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return '';
  return `请解释下面这段内容：\n\n"""\n${body}\n"""\n`;
}

// UI Automation：直接问前台控件"你选了什么"，不碰剪贴板，也不受 UIPI 的
// 模拟按键限制（只读属性）。Notepad/Word/Edge 等支持 TextPattern 的控件可用。
const UIA_PS = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class FgD{[DllImport(\"user32.dll\")]public static extern IntPtr GetForegroundWindow();[DllImport(\"user32.dll\")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);}'",
  '$fh=[FgD]::GetForegroundWindow(); [uint32]$fpid=0; [void][FgD]::GetWindowThreadProcessId($fh,[ref]$fpid); $ftitle=(Get-Process -Id $fpid -ErrorAction SilentlyContinue).MainWindowTitle',
  'Add-Type -AssemblyName UIAutomationClient',
  'Add-Type -AssemblyName UIAutomationTypes',
  '$ErrorActionPreference = "Stop"',
  'try {',
  '  $e = [System.Windows.Automation.AutomationElement]::FocusedElement',
  '  $p = $e.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)',
  '  $parts = @()',
  '  foreach ($r in $p.GetSelection()) { $parts += $r.GetText(-1) }',
  '  [Console]::Out.Write(($parts -join "`n"))',
  '} catch { [Console]::Out.Write("ERR:" + $_.Exception.GetType().Name + ":" + $_.Exception.Message + "|fg=" + $fpid + "/" + $ftitle + "|name=" + $(if ($e) { $e.Current.Name } else { "" })) }',
].join('; ');

function readSelectionViaUia({ timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', UIA_PS],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          const text = String(stdout || '').trim();
          if (text.startsWith('ERR:')) resolve({ ok: false, reason: text.slice(0, 400) });
          else if (text === 'NOFOCUS') resolve({ ok: false, reason: 'uia no focused element' });
          else if (err && !text) resolve({ ok: false, reason: String(err.message || err) });
          else if (!text) resolve({ ok: false, reason: 'uia empty' });
          else resolve({ ok: true, text });
        },
      );
    } catch (err) {
      resolve({ ok: false, reason: String((err && err.message) || err) });
    }
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 抓取选中文字。返回 { ok, text, reason }。
// 依赖全部可注入，方便单测（不真的发按键、不碰真实剪贴板）。
function defaultClipboard() {
  try {
    const electron = require('electron');
    return electron && electron.clipboard ? electron.clipboard : null;
  } catch {
    return null;
  }
}

async function captureSelection({
  clip = null,
  sendCopy = sendCopyKey,
  readUia = readSelectionViaUia,
  preferUia = true,
  waitMs = 700,
  pollMs = 50,
  sleepImpl = sleep,
} = {}) {
  // 先试 UI Automation（只读、不碰剪贴板）；不支持再退回 Ctrl+C。
  let uiaReason = '';
  if (preferUia) {
    const uia = await readUia();
    if (uia && uia.ok && uia.text) return { ok: true, text: uia.text, via: 'uia' };
    uiaReason = (uia && uia.reason) || 'uia empty';
  }
  const board = clip || defaultClipboard();
  if (!board) return { ok: false, text: '', reason: 'clipboard unavailable' };
  const before = await readClipboard(board);
  // 先放一个哨兵：否则"剪贴板里原来就是这段文字"时，Ctrl+C 复制后内容没变化，
  // 会被误判成没复制成功（2026-12-06 真机复现）。
  const sentinel = `__dsh_hud_sel__${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  // 先写入哨兵并**回读校验**：写失败/被别的剪贴板管理器占着时，后面会把
  // 旧内容误当成"复制结果"（2026-12-06 真机出现 "[object Promise]" 就是这么来的）。
  if (!(await writeClipboard(board, sentinel))) {
    return { ok: false, text: '', reason: 'clipboard write failed' };
  }
  const seeded = await readClipboard(board);
  if (seeded !== sentinel) {
    return { ok: false, text: '', reason: 'clipboard seed failed' };
  }
  const sent = await sendCopy();
  if (!sent.ok) {
    await writeClipboard(board, before);
    return { ok: false, text: '', reason: sent.error || 'send copy failed' };
  }

  const deadline = Date.now() + Math.max(0, waitMs);
  let lastSeen = '';
  while (Date.now() < deadline) {
    const now = await readClipboard(board);
    lastSeen = now;
    if (now && now !== sentinel) {
      await writeClipboard(board, before); // 还原用户剪贴板
      return { ok: true, text: now };
    }
    await sleepImpl(pollMs);
  }
  await writeClipboard(board, before);
  return { ok: false, text: '', reason: `clipboard unchanged (last=${String(lastSeen).slice(0, 24)}; uia=${uiaReason.slice(0, 80)})` };
}


const CAPTURE_TASK = 'dsh-hud-capture';

function helperDir() {
  if (process.env.DSH_HUD_SEL_DIR) return process.env.DSH_HUD_SEL_DIR;
  return path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'dsh-hud');
}

function captureScript(dir) {
  return [
    '$ErrorActionPreference = "Stop"',
    '$dir = "' + dir + '"',
    '$req = Get-Content (Join-Path $dir "selection.req") -Raw -Encoding UTF8 | ConvertFrom-Json',
    'Add-Type -AssemblyName UIAutomationClient',
    'Add-Type -AssemblyName UIAutomationTypes',
    'try {',
    '  $e = [System.Windows.Automation.AutomationElement]::FocusedElement',
    '  $p = $e.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)',
    '  $parts = @()',
    '  foreach ($r in $p.GetSelection()) { $parts += $r.GetText(-1) }',
    '  $out = @{ token = $req.token; ok = $true; text = ($parts -join "`n") }',
    '} catch {',
    '  $out = @{ token = $req.token; ok = $false; error = ($_.Exception.GetType().Name + ": " + $_.Exception.Message) }',
    '}',
    '$out | ConvertTo-Json -Compress | Out-File -FilePath (Join-Path $dir "selection.res") -Encoding UTF8',
  ].join('; ');
}

function ensureCaptureTask({ log } = {}) {
  try {
    const dir = helperDir();
    fs.mkdirSync(dir, { recursive: true });
    const ps = path.join(dir, 'capture.ps1');
    fs.writeFileSync(ps, captureScript(dir), 'utf8');
    const cmd = path.join(dir, 'capture.cmd');
    fs.writeFileSync(cmd, '@echo off\r\npowershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0capture.ps1"\r\n', 'utf8');
    const q = spawnSync('schtasks.exe', ['/Query', '/TN', CAPTURE_TASK], { windowsHide: true, timeout: 8000 });
    if (q.status === 0) {
      if (log) log('selection task ready (already registered)');
      return true;
    }
    const reg = path.join(dir, 'register-task.ps1');
    const regBody = [
      '$ErrorActionPreference = "Stop"',
      '$a = New-ScheduledTaskAction -Execute "' + cmd.replace(/"/g, '`"') + '"',
      '$t = New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(1)',
      'Register-ScheduledTask -TaskName "dsh-hud-capture" -Action $a -Trigger $t -Force | Out-Null',
    ].join('\r\n') + '\r\n';
    fs.writeFileSync(reg, regBody, 'utf8');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', reg], { windowsHide: true, timeout: 15000 }, (err, out, errOut) => {
      if (err) {
        if (log) log('selection task create failed: ' + JSON.stringify({ code: err.code, msg: String(err.message || '').slice(-160), out: String(out || '').slice(-160), err: String(errOut || '').slice(-160) }));
        return;
      }
      if (log) log('selection task ready');
    });
    return true;
  } catch (err) {
    if (log) log('selection task setup failed: ' + (err && err.message));
    return false;
  }
}

function readSelectionViaTask({ timeoutMs = 5000, pollMs = 120, log } = {}) {
  return new Promise((resolve) => {
    try {
      const dir = helperDir();
      const reqFile = path.join(dir, 'selection.req');
      const resFile = path.join(dir, 'selection.res');
      const token = 'req_' + Date.now() + '_' + Math.floor(Math.random() * 1e6);
      try { fs.rmSync(resFile, { force: true }); } catch { /* ignore */ }
      fs.writeFileSync(reqFile, JSON.stringify({ token, at: new Date().toISOString() }), 'utf8');
      const started = Date.now();
      let done = false;
      try { fs.rmSync(resFile, { force: true }); } catch { /* ignore */ }
      execFile('schtasks.exe', ['/Run', '/TN', CAPTURE_TASK], { windowsHide: true, timeout: 8000 }, (err) => {
        if (err && log) log('selection task run failed: ' + String(err.message || err));
      });
      const timer = setInterval(() => {
        if (done) return;
        try {
          if (fs.existsSync(resFile)) {
            const raw = fs.readFileSync(resFile, 'utf8');
            const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
            if (data && data.token === token) {
              done = true;
              clearInterval(timer);
              resolve(data.ok ? { ok: true, text: String(data.text || ''), via: 'task' } : { ok: false, reason: 'task uia failed: ' + String(data.error || '') });
              return;
            }
          }
        } catch { /* file still being written */ }
        if (Date.now() - started > timeoutMs) {
          done = true;
          clearInterval(timer);
          resolve({ ok: false, reason: 'task timeout' });
        }
      }, pollMs);
      if (typeof timer.unref === 'function') timer.unref();
    } catch (err) {
      resolve({ ok: false, reason: 'task setup failed: ' + (err && err.message) });
    }
  });
}



/** Ask the DSH plugin (host process) to read the foreground selection. */
function readSelectionViaIpc({ ipcDir, timeoutMs = 2500, pollMs = 120 } = {}) {
  const crypto = require('crypto');
  const fs = require('fs');
  const path = require('path');
  const id = 'sel-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  const reqFile = path.join(ipcDir, 'request.json');
  const resFile = path.join(ipcDir, 'result.json');
  const started = Date.now();
  try {
    fs.mkdirSync(ipcDir, { recursive: true });
    fs.writeFileSync(reqFile, JSON.stringify({ id, action: 'selection', at: Date.now() }), 'utf8');
  } catch (err) {
    return { ok: false, reason: 'ipc write failed: ' + (err && err.message) };
  }
  return new Promise((resolve) => {
    const tick = () => {
      let res = null;
      try { res = JSON.parse(fs.readFileSync(resFile, 'utf8')); } catch { /* not ready */ }
      if (res && res.id === id) {
        try { fs.unlinkSync(resFile); } catch { /* best effort */ }
        if (res.ok && typeof res.out === 'string' && res.out.trim()) {
          return resolve({ ok: true, text: res.out, via: 'ipc' });
        }
        return resolve({ ok: false, reason: 'plugin ' + (res.out || 'empty') });
      }
      if (Date.now() - started >= timeoutMs) return resolve({ ok: false, reason: 'ipc timeout' });
      setTimeout(tick, pollMs);
    };
    tick();
  });
}

module.exports = { captureSelection, buildAskPrompt, sendCopyKey, readSelectionViaUia, ensureCaptureTask, readSelectionViaTask, readSelectionViaIpc, captureScript };