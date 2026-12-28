/**
 * Headless tests for plugin/index.js (t2 token bridge + t7 HUD integration +
 * t10 repair: spawnApp opt-in, D1 respawn limit, D2 unique control tmp, D5 skip log).
 *
 * The real Cordis Host is not available inside the test process, so this test
 * supplies a mocked service directory (`ctx.get`) and a mocked
 * `subprocess.spawn` handle. It verifies the plugin's side of the contract:
 * discovery.json contents/refresh, spawn argv/env, control.json + stdin
 * notifications, the /dsh-hud command, linear respawn backoff, dispose cleanup,
 * the spawnApp default (auto-start) / opt-out and the documented "missing subprocess
 * service" degradation.
 *
 * Run: node --test --test-isolation=none tests/e2e/unit/plugin.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT = '1';

// Unit tests must never touch real machine state: no Startup\dsh-hud.cmd, no
// scheduled-task rewrite, no 150 MB release download, no follow-DSH launch.
// Tests that exercise those paths opt back in explicitly (withPackagedHud).
process.env.DSH_HUD_NO_FOCUS_WATCH = '1';
process.env.DSH_HUD_NO_LAUNCH_TASK = '1';
process.env.DSH_HUD_NO_STARTMENU = '1';
process.env.DSH_HUD_NO_AUTO_INSTALL = '1';
// P-14(A): the update check would hit registry.npmjs.org — never in unit tests.
process.env.DSH_HUD_NO_PLUGIN_UPDATE = '1';
process.env.DSH_HUD_AUTOSTART_WITH_DSH = '0';
// Keep every apply() away from the real logon Startup folder; withPackagedHud
// swaps in its own temporary APPDATA slice on top of this one.
process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-hud-test-roaming-'));

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PLUGIN = path.resolve(ROOT, 'plugin', 'index.js');
const APP_DIR = path.resolve(ROOT, 'app');
const ELECTRON = path.resolve(ROOT, 'runtime', 'node_modules', 'electron', 'dist', 'electron.exe');
const NODE = process.execPath;
const LAUNCHER = path.resolve(ROOT, 'app', 'scripts', 'launch-hud.cjs');
process.env.DSH_HUD_AUTOSTART_WITH_DSH = '0';
const plugin = await import(pathToFileURL(PLUGIN).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 1500, step = 10, label = 'condition' } = {}) {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`timeout waiting for ${label}`);
    await sleep(step);
  }
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeHandle() {
  const done = deferred();
  const stdin = {
    destroyed: false,
    written: [],
    write(chunk) {
      this.written.push(chunk);
      return true;
    },
    destroy() {
      this.destroyed = true;
    },
  };
  return { done: done.promise, stdin, terminateCalls: 0, terminate() { this.terminateCalls += 1; }, _done: done };
}

function makeContext({
  advertised = 'http://127.0.0.1:51234/',
  token = 'T0K',
  spawnApp = false,
  withSubprocess = true,
} = {}) {
  const spawns = [];
  const commands = [];
  let base = advertised;
  let tok = token;
  const ctx = {
    get(name) {
      if (name === 'webApp') return { getAdvertisedUrl: () => base };
      if (name === 'connection') return { authenticatedUrl: (u) => `${u}?token=${tok}` };
      if (name === 'webServer') return { getOrigin: () => base };
      if (name === 'subprocess') {
        if (!withSubprocess) return undefined;
        return {
          spawn(spec) {
            const handle = makeHandle();
            spawns.push({ spec, handle });
            return handle;
          },
        };
      }
      if (name === 'commands') {
        return {
          register(def) {
            commands.push(def);
            return () => { def._unregistered = true; };
          },
        };
      }
      return undefined;
    },
  };
  return {
    ctx,
    spawns,
    commands,
    setOrigin(next, nextToken = tok) { base = next; tok = nextToken; },
    config(extra = {}) {
      return {
        electronPath: ELECTRON,
        appDir: APP_DIR,
        nodePath: NODE,
        launcherPath: LAUNCHER,
        spawnApp,
        shellLaunch: false, // keep the explorer path out of unit tests
        refreshMs: 10_000,
        respawnDelayMs: 20,
        maxRespawns: 3,
        ...extra,
      };
    },
  };
}

async function makeLocalAppData() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-hud-plugin-'));
  process.env.LOCALAPPDATA = dir;
  return {
    dir,
    discovery: path.join(dir, 'dsh-hud', 'discovery.json'),
    control: path.join(dir, 'dsh-hud', 'control.json'),
    async cleanup() {
      // The plugin's dispose() is synchronous by contract and fires its file
      // removals fire-and-forget; a plain rm can then race those deletes and
      // fail with ENOTEMPTY (M1, 2026-11-10). Retry briefly before giving up.
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        try {
          await fsp.rm(dir, { recursive: true, force: true });
          return;
        } catch (err) {
          const code = err && err.code;
          if (code !== 'ENOTEMPTY' && code !== 'EBUSY' && code !== 'EPERM') throw err;
          await new Promise((r) => setTimeout(r, 25 * attempt));
        }
      }
      await fsp.rm(dir, { recursive: true, force: true });
    },
  };
}

async function readJson(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

test('apply: writes discovery with token URL and spawns HUD via node launcher with a clean env', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: true }));
  try {
    const d = await waitFor(async () => {
      try { return await readJson(env.discovery); } catch { return null; }
    }, { label: 'discovery.json' });

    assert.equal(typeof d.port, 'number', 'P-15-2: discovery.port must be a number');
    assert.equal(d.port, 51234);
    assert.equal(d.url, 'http://127.0.0.1:51234/?token=T0K');
    assert.equal(d.pid, process.pid);
    assert.ok(!('origin' in d), 'origin is internal only and must not be persisted');
    assert.ok(Date.parse(d.updatedAt) > 0);
    assert.equal(d.protocolVersion, 1, 'payload carries the protocol version for P-02 compatibility');

    const spawn = await waitFor(() => h.spawns[0], { label: 'spawn' });
    assert.deepEqual(spawn.spec.argv, [NODE, LAUNCHER]);
    assert.equal(spawn.spec.cwd, APP_DIR);
    assert.deepEqual(spawn.spec.stdio, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    assert.equal(spawn.spec.graceMs, 3000);
    assert.ok(spawn.spec.signal instanceof AbortSignal);
    assert.equal(spawn.spec.env.DSH_HUD_DISCOVERY, env.discovery);
    assert.equal(spawn.spec.env.DSH_HUD_ELECTRON, ELECTRON);
    assert.equal(spawn.spec.env.DSH_HUD_APP_DIR, APP_DIR);
    assert.equal('ELECTRON_RUN_AS_NODE' in spawn.spec.env, false, 'ELECTRON_RUN_AS_NODE must be removed');
    assert.equal(h.commands.length, 1);
    assert.equal(h.commands[0].name, 'dsh-hud');
  } finally {
    dispose();
    await env.cleanup();
  }
});

test('defaults: no start path runs (HUD comes from login Startup / double-click)', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  // Both `spawnApp` and `shellLaunch` are opt-in. A default apply must publish
  // discovery + register the command and then stay out of the launch business:
  // a direct subprocess dies in this host, and Explorer delegation asks Windows
  // for a human approval click.
  const dispose = plugin.apply(h.ctx, { refreshMs: 10_000 });
  try {
    const d = await waitFor(async () => {
      try { return await readJson(env.discovery); } catch { return null; }
    }, { label: 'discovery.json' });
    assert.ok(d.url.includes('?token=T0K'));
    assert.equal(h.commands.length, 1);
    assert.equal(h.commands[0].name, 'dsh-hud');
    await sleep(80);
    assert.equal(h.spawns.length, 0, 'spawnApp defaults to false');
  } finally {
    dispose();
    await env.cleanup();
  }
});

test('spawnApp false opt-out: writes discovery + registers command but never spawns', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const dispose = plugin.apply(h.ctx, { spawnApp: false, refreshMs: 10_000 });
  try {
    const d = await waitFor(async () => {
      try { return await readJson(env.discovery); } catch { return null; }
    }, { label: 'discovery.json' });
    assert.ok(d.url.includes('?token=T0K'));
    assert.equal(h.commands.length, 1);
    assert.equal(h.commands[0].name, 'dsh-hud');
    await sleep(50);
    assert.equal(h.spawns.length, 0, 'spawnApp:false must not spawn');
  } finally {
    dispose();
    await env.cleanup();
  }
});

test('refresh: keeps the token fresh and emits reload + stdin only when the origin changes', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: false, refreshMs: 40 }));
  try {
    const first = await waitFor(async () => {
      try { return await readJson(env.discovery); } catch { return null; }
    }, { label: 'initial discovery' });
    assert.match(first.url, /token=T0K/);

    h.setOrigin('http://127.0.0.1:51235/', 'T1');
    await waitFor(async () => {
      try { return (await readJson(env.discovery)).url.includes('51235'); } catch { return false; }
    }, { label: 'refreshed discovery' });

    const d = await readJson(env.discovery);
    assert.match(d.url, /token=T1/);
    assert.equal(typeof d.port, 'number', 'P-15-2: discovery.port must be a number');
    assert.equal(d.port, 51235);

    const control = await waitFor(async () => {
      try { return await readJson(env.control); } catch { return null; }
    }, { label: 'control.json' });
    assert.equal(control.action, 'reload');
    assert.ok(control.seq >= 1);
    assert.equal(h.spawns.length, 0, 'spawnApp=false must not spawn');
  } finally {
    dispose();
    await env.cleanup();
  }
});

test('command: /dsh-hud toggle|show|hide|reload reuses one child and notifies control+stdin', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const errors = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args.join(' ')); };
  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: true, refreshMs: 10_000 }));
  try {
    await waitFor(() => h.commands[0], { label: 'command registration' });
    await waitFor(() => h.spawns[0], { label: 'spawn' });
    const handle = h.commands[0];

    const show = await handle.handler({ rawInput: 'show' });
    assert.equal(show.kind, 'success');
    assert.match(show.text, /打开/);
    assert.equal(h.spawns.length, 1, 'a command must not spawn a second HUD');

    const hide = await handle.handler({ rawInput: 'hide' });
    assert.match(hide.text, /隐藏/);

    const toggle1 = await handle.handler({ rawInput: '' });
    assert.match(toggle1.text, /打开/);
    const toggle2 = await handle.handler({ rawInput: 'toggle' });
    assert.match(toggle2.text, /隐藏/);

    const reload = await handle.handler({ rawInput: 'reload' });
    assert.match(reload.text, /重载/);

    // 扩展点 2（t30）：未知动作不再回退成 toggle，而是原样透传给 control.json，
    // 由 app 侧 registerControlAction 注册的 handler 处理。
    const unknown = await handle.handler({ rawInput: 'nonsense' });
    assert.equal(unknown.kind, 'success', 'unknown input is forwarded as a custom action');
    assert.match(unknown.text, /自定义动作/);

    const control = await waitFor(async () => {
      try { return await readJson(env.control); } catch { return null; }
    }, { label: 'control.json' });
    // Concurrent sendControl() calls now each use a unique tmp name (pid+seq),
    // so no write is lost and no rename throws ENOENT (t8 D2). The final file
    // holds the last completed action; exact ordering is covered by stdin below.
    assert.ok(['show', 'hide', 'toggle', 'reload', 'nonsense'].includes(control.action));
    assert.ok(control.seq >= 1);

    // Wait for all async writes to settle, then confirm none failed (D2).
    await sleep(40);
    assert.ok(
      !errors.some((l) => l.includes('control.json write failed')),
      `D2: concurrent control.json writes must not fail, got: ${errors.filter((l) => l.includes('write failed')).join(' | ')}`,
    );

    const lines = h.spawns[0].handle.stdin.written.map((s) => JSON.parse(s.trim()));
    // The HUD's ControlBridge reads `action` (app/src/control.js); `type` was the
    // old t8 field name and is no longer part of the contract.
    assert.deepEqual(lines.map((l) => l.action), ['show', 'hide', 'toggle', 'toggle', 'reload', 'nonsense']);
    assert.ok(lines.every((l) => Number.isInteger(l.seq)));
    void env;
  } finally {
    console.error = original;
    dispose();
    await env.cleanup();
  }
});

test('command: running HUD (fresh pre-existing discovery, no child) replies success', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  // Simulate a self-started HUD: discovery.json already on disk, fresh, owned by
  // a live process. spawnApp stays false, so `child` is null, but the plugin
  // must still report the command as sent (t22 #4).
  await fsp.mkdir(path.dirname(env.discovery), { recursive: true });
  await fsp.writeFile(
    env.discovery,
    JSON.stringify({
      pid: process.pid,
      port: '51234',
      url: 'http://127.0.0.1:51234/?token=PREV',
      updatedAt: new Date().toISOString(),
    }),
    'utf8',
  );

  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: false, refreshMs: 10_000 }));
  try {
    await waitFor(async () => {
      try { return (await readJson(env.discovery)).url.includes('T0K'); } catch { return false; }
    }, { label: 'discovery rewritten by apply' });
    const show = await h.commands[0].handler({ rawInput: 'show' });
    assert.equal(show.kind, 'success');
    assert.match(show.text, /打开/);
    assert.ok(!show.text.includes('未在运行'), `expected success text, got: ${show.text}`);
    assert.equal(h.spawns.length, 0, 'spawnApp=false must not spawn');
    await sleep(60); // let the control.json write settle before dispose
  } finally {
    dispose();
    await env.cleanup();
  }
});

test('command: absent HUD (no discovery, no child) replies not-running', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: false, refreshMs: 10_000 }));
  try {
    await waitFor(async () => {
      try { return (await readJson(env.discovery)).url.includes('T0K'); } catch { return false; }
    }, { label: 'discovery written' });
    const show = await h.commands[0].handler({ rawInput: 'show' });
    assert.equal(show.kind, 'success');
    assert.ok(show.text.includes('未在运行'), `expected not-running text, got: ${show.text}`);
    await sleep(60); // let the control.json write settle before dispose
  } finally {
    dispose();
    await env.cleanup();
  }
});

test('respawn: linear backoff, then stops at maxRespawns', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: true, respawnDelayMs: 20, maxRespawns: 2 }));
  try {
    const first = await waitFor(() => h.spawns[0], { label: 'first spawn' });
    first.handle._done.resolve({ code: 1 });
    const second = await waitFor(() => h.spawns[1], { label: 'second spawn' });
    second.handle._done.resolve({ code: 1 });
    const third = await waitFor(() => h.spawns[2], { label: 'third spawn' });
    third.handle._done.resolve({ code: 1 });
    await sleep(160);
    assert.equal(h.spawns.length, 3, 'after 2 respawns the plugin must give up');
  } finally {
    dispose();
    await env.cleanup();
  }
});

test('respawn: exit code 0 is intentional (no respawn)', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: true, respawnDelayMs: 20, maxRespawns: 3 }));
  try {
    const first = await waitFor(() => h.spawns[0], { label: 'first spawn' });
    first.handle._done.resolve({ code: 0 });
    await sleep(160);
    assert.equal(h.spawns.length, 1, 'exit 0 means single-instance handoff/user quit; do not respawn');
  } finally {
    dispose();
    await env.cleanup();
  }
});

test('dispose: terminates child, unregisters command, removes discovery/control and stops refresh', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: true, refreshMs: 30 }));
  const spawn = await waitFor(() => h.spawns[0], { label: 'spawn' });
  await waitFor(async () => {
    try { return Boolean(await readJson(env.discovery)); } catch { return false; }
  }, { label: 'discovery' });

  dispose();
  assert.equal(spawn.handle.terminateCalls, 1);
  assert.equal(h.commands[0]._unregistered, true);
  assert.equal(spawn.spec.signal.aborted, true);
  await waitFor(() => !fs.existsSync(env.discovery), { label: 'discovery removed' });
  await waitFor(() => !fs.existsSync(env.control), { label: 'control removed' });

  // A refresh written after dispose would recreate the file; wait two intervals.
  await sleep(120);
  assert.equal(fs.existsSync(env.discovery), false, 'dispose must stop the refresh interval');
  await env.cleanup();
});

test('degradation: missing subprocess service logs a skip message but apply does not throw', async () => {
  const env = await makeLocalAppData();
  const h = makeContext({ withSubprocess: false });
  const errors = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args.join(' ')); };
  let dispose;
  try {
    dispose = plugin.apply(h.ctx, h.config({ spawnApp: true }));
    await waitFor(async () => {
      try { return Boolean(await readJson(env.discovery)); } catch { return false; }
    }, { label: 'discovery despite no subprocess' });
    await sleep(30);
    assert.equal(h.spawns.length, 0);
    assert.ok(
      errors.some((l) => l.includes('subprocess service unavailable')),
      `expected subprocess-unavailable skip log, got: ${errors.join(' | ')}`,
    );
    assert.ok(
      !errors.some((l) => l.includes('spawn failed')),
      'a missing subprocess service must not be reported as spawn failed (t8 D5)',
    );
    assert.equal(fs.existsSync(env.discovery), true, 'token bridge must still work');
  } finally {
    if (dispose) dispose();
    console.error = original;
    await env.cleanup();
  }
});

test('startup sweep: deletes stale *.tmp only, never a fresh one, and still writes discovery', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  const dir = path.dirname(env.discovery);
  await fsp.mkdir(dir, { recursive: true });
  const freshTmp = path.join(dir, 'control.json.9999.1.tmp');
  const staleTmp = path.join(dir, 'discovery.json.crashed.tmp');
  await fsp.writeFile(freshTmp, '{"seq":1}', 'utf8');
  await fsp.writeFile(staleTmp, '{"seq":2}', 'utf8');
  const old = new Date(Date.now() - 120_000);
  await fsp.utimes(staleTmp, old, old);

  const errors = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args.join(' ')); };

  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: false, refreshMs: 10_000 }));
  try {
    await waitFor(async () => {
      try { return (await readJson(env.discovery)).url.includes('T0K'); } catch { return false; }
    }, { label: 'discovery written after sweep' });
    assert.equal(
      errors.filter((l) => l.includes('discovery write failed')).length, 0,
      `cleanup must not race the first discovery write (t16 B1): ${errors.join(' | ')}`,
    );
    assert.ok(await fsp.stat(freshTmp).then(() => true, () => false), 'fresh tmp must survive the sweep (t16 B1)');
    assert.equal(await fsp.stat(staleTmp).then(() => true, () => false), false, 'stale tmp must be removed');
  } finally {
    console.error = original;
    dispose();
    await env.cleanup();
  }
});

test('re-apply: fresh pre-existing discovery (live pid) skips duplicate spawn', async () => {
  const env = await makeLocalAppData();
  const h = makeContext();
  // Simulate a previous apply: discovery.json already on disk, fresh, owned by
  // a live process (the test process itself). The plugin must treat the HUD as
  // already running and skip spawning a duplicate (t15 #21 spawn storm).
  await fsp.mkdir(path.dirname(env.discovery), { recursive: true });
  await fsp.writeFile(
    env.discovery,
    JSON.stringify({
      pid: process.pid,
      port: '51234',
      url: 'http://127.0.0.1:51234/?token=PREV',
      updatedAt: new Date().toISOString(),
    }),
    'utf8',
  );

  const errors = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args.join(' ')); };

  const dispose = plugin.apply(h.ctx, h.config({ spawnApp: true, refreshMs: 10_000 }));
  try {
    await waitFor(async () => {
      try { return (await readJson(env.discovery)).url.includes('T0K'); } catch { return false; }
    }, { label: 'discovery rewritten by apply' });
    await sleep(50);
    assert.equal(h.spawns.length, 0, 'fresh pre-existing discovery must suppress duplicate spawn (t15 #21)');
    assert.ok(
      errors.some((l) => l.includes('HUD likely already running')),
      `expected skip log, got: ${errors.join(' | ')}`,
    );
  } finally {
    console.error = original;
    dispose();
    await env.cleanup();
  }
});

test('t36: resolveHud finds a packaged exe via hudDir (apply logs "found HUD")', async () => {
  const env = await makeLocalAppData();
  const hudDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-hud-exe-'));
  const exe = path.join(hudDir, 'DSH HUD.exe');
  await fsp.writeFile(exe, 'fake-exe', 'utf8');

  const errors = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args.join(' ')); };

  let dispose;
  try {
    const res = plugin.resolveHud({ hudDir });
    assert.equal(res.found, true);
    assert.equal(res.mode, 'exe');
    assert.equal(res.exe, exe);

    // Through apply: an explicit hudDir is picked up and reported as found.
    const h = makeContext();
    dispose = plugin.apply(h.ctx, { hudDir, refreshMs: 10_000 });
    await waitFor(async () => {
      try { return (await readJson(env.discovery)).url.includes('T0K'); } catch { return false; }
    }, { label: 'discovery written' });
    assert.ok(
      errors.some((l) => l.includes('found HUD') && l.includes(exe)),
      `expected found-HUD log, got: ${errors.join(' | ')}`,
    );
  } finally {
    console.error = original;
    if (dispose) dispose();
    await fsp.rm(hudDir, { recursive: true, force: true });
    await env.cleanup();
  }
});

test('t39: resolveHud prefers the new app/DSH HUD.exe layout over the old flat one', async () => {
  const env = await makeLocalAppData();
  const hudDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-hud-p06-'));
  const oldExe = path.join(hudDir, 'DSH HUD.exe');
  const newExe = path.join(hudDir, 'app', 'DSH HUD.exe');
  await fsp.mkdir(path.dirname(newExe), { recursive: true });
  await fsp.writeFile(oldExe, 'old-layout', 'utf8');
  await fsp.writeFile(newExe, 'new-layout', 'utf8');

  try {
    const res = plugin.resolveHud({ hudDir });
    assert.equal(res.found, true);
    assert.equal(res.mode, 'exe');
    assert.equal(res.exe, newExe);
    assert.equal(res.root, hudDir);
  } finally {
    await fsp.rm(hudDir, { recursive: true, force: true });
    await env.cleanup();
  }
});

test('t36: missing HUD degrades to a readable hint; apply and command do not throw', async () => {
  const env = await makeLocalAppData();
  const empty = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-hud-empty-'));

  const errors = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args.join(' ')); };

  let dispose;
  try {
    // Pure resolver: every probe misses → found:false + a readable reason.
    const res = plugin.resolveHud({
      localAppData: empty,
      repoRoot: empty,
      devElectron: path.join(empty, 'no-electron.exe'),
      devAppDir: path.join(empty, 'no-app'),
    });
    assert.equal(res.found, false);
    assert.match(res.reason, /未找到 HUD/);

    // apply with an explicit-but-empty hudDir must not throw, logs the hint,
    // and /dsh-hud returns a readable reason.
    const h = makeContext();
    dispose = plugin.apply(h.ctx, { hudDir: empty, refreshMs: 10_000 });
    await waitFor(async () => {
      try { return (await readJson(env.discovery)).url.includes('T0K'); } catch { return false; }
    }, { label: 'discovery written' });
    assert.ok(
      errors.some((l) => l.includes('未找到 HUD')),
      `expected missing-HUD log, got: ${errors.join(' | ')}`,
    );
    const show = await h.commands[0].handler({ rawInput: 'show' });
    assert.equal(show.kind, 'success');
    assert.ok(show.text.includes('未找到 HUD'), `expected not-found reason, got: ${show.text}`);
  } finally {
    console.error = original;
    if (dispose) dispose();
    await fsp.rm(empty, { recursive: true, force: true });
    await env.cleanup();
  }
});

// --- P-07: first-run autostart for a packaged install ---------------------

async function withPackagedHud(fn, { cookie } = {}) {
  const env = await makeLocalAppData();
  const prevAppData = process.env.APPDATA;
  const prevUserData = process.env.DSH_HUD_USER_DATA;
  const prevStartMenu = process.env.DSH_HUD_NO_STARTMENU;
  const prevAutoStart = process.env.DSH_HUD_AUTOSTART_WITH_DSH;
  const prevLaunchTask = process.env.DSH_HUD_NO_LAUNCH_TASK;
  // The Start-menu shortcut needs a real PowerShell + COM round-trip; tests
  // assert the decision logic instead of driving WScript.Shell.
  process.env.DSH_HUD_NO_STARTMENU = '1';
  // Never launch the real capsule from a unit test (auto-start uses a scheduled task).
  process.env.DSH_HUD_AUTOSTART_WITH_DSH = '0';
  // The launch task would be registered against the throwaway %TEMP% exe above;
  // a leftover task then pops "找不到文件" on every logon (2026-11-16 incident).
  process.env.DSH_HUD_NO_LAUNCH_TASK = '1';
  const roaming = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-hud-roaming-'));
  const isolatedUserData = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-hud-userdata-'));
  process.env.APPDATA = roaming;
  // The fixture exe lives under the temp dir; allow it for this scope only.
  process.env.DSH_HUD_ALLOW_TEMP_AUTOSTART = '1';
  process.env.DSH_HUD_USER_DATA = isolatedUserData;
  const hudRoot = path.join(env.dir, 'DSH HUD');
  const exeDir = path.join(hudRoot, 'app');
  await fsp.mkdir(exeDir, { recursive: true });
  await fsp.writeFile(path.join(exeDir, 'DSH HUD.exe'), '');
  if (cookie) {
    await fsp.mkdir(path.join(hudRoot, 'udd'), { recursive: true });
    await fsp.writeFile(path.join(hudRoot, 'udd', 'autostart.json'), JSON.stringify(cookie, null, 2) + '\n', 'utf8');
  }
  const startupCmd = path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'dsh-hud.cmd');
  const startupVbs = path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'dsh-hud.vbs');
  const startupLnk = path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'dsh-hud.lnk');
  try {
    return await fn({ env, hudRoot, startupCmd, startupVbs, startupLnk });
  } finally {
    delete process.env.DSH_HUD_ALLOW_TEMP_AUTOSTART;
    process.env.APPDATA = prevAppData;
    if (prevStartMenu === undefined) delete process.env.DSH_HUD_NO_STARTMENU;
    else process.env.DSH_HUD_NO_STARTMENU = prevStartMenu;
    if (prevAutoStart === undefined) delete process.env.DSH_HUD_AUTOSTART_WITH_DSH;
    else process.env.DSH_HUD_AUTOSTART_WITH_DSH = prevAutoStart;
    if (prevLaunchTask === undefined) delete process.env.DSH_HUD_NO_LAUNCH_TASK;
    else process.env.DSH_HUD_NO_LAUNCH_TASK = prevLaunchTask;
    if (prevUserData === undefined) delete process.env.DSH_HUD_USER_DATA;
    else process.env.DSH_HUD_USER_DATA = prevUserData;
    await fsp.rm(roaming, { recursive: true, force: true });
    await fsp.rm(isolatedUserData, { recursive: true, force: true });
    await env.cleanup();
  }
}

test('P-07: first run on a packaged install installs the logon entry and remembers it', async () => {
  await withPackagedHud(async ({ hudRoot, startupCmd, startupVbs, startupLnk }) => {
    const h = makeContext();
    const dispose = plugin.apply(h.ctx, { refreshMs: 10_000 });
    try {
      // Preferred: a .lnk shortcut (no console, no script host). Fallback: the
      // .vbs wrapper when shortcut creation is unavailable.
      const installed = await waitFor(async () => {
        if (fs.existsSync(startupLnk)) return 'lnk';
        if (fs.existsSync(startupVbs)) return 'vbs';
        return null;
      }, { label: 'Startup dsh-hud.lnk|vbs' });
      if (installed === 'vbs') {
        const body = await fsp.readFile(startupVbs, 'utf8');
        assert.ok(body.includes('app\\DSH HUD.exe') || body.includes('app/DSH HUD.exe'), body);
        assert.ok(body.includes('--user-data-dir='), body);
        assert.ok(body.includes('sh.Run'), body);
        assert.ok(body.includes(', 0, False'), body);
      } else {
        const link = await fsp.readFile(startupLnk);
        assert.ok(link.length > 0, 'shortcut must not be empty');
        const utf16 = link.toString('utf16le').toLowerCase();
        assert.ok(utf16.includes('dsh hud.exe'), 'shortcut must target DSH HUD.exe');
        assert.ok(utf16.includes('--no-sandbox'), 'shortcut must carry --no-sandbox');
        await assert.rejects(fsp.access(startupVbs), { code: 'ENOENT' });
      }
      await assert.rejects(fsp.access(startupCmd), { code: 'ENOENT' });

      const cookie = await waitFor(async () => {
        try { return await readJson(path.join(hudRoot, 'udd', 'autostart.json')); } catch { return null; }
      }, { label: 'autostart.json cookie' });
      assert.equal(cookie.enabled, true);
      assert.equal(cookie.by, 'plugin-first-run');
      assert.ok(Date.parse(cookie.at) > 0);
    } finally {
      dispose();
    }
  });
});

test('P-07: an explicit off is not overridden on later applies', async () => {
  await withPackagedHud(async ({ hudRoot, startupCmd, startupLnk }) => {
    const h = makeContext();
    const dispose = plugin.apply(h.ctx, { refreshMs: 10_000 });
    try {
      // Give the startup IIFE enough time to reconcile (it runs after the first
      // discovery write); a "removal" pass is a no-op here, so only absence of
      // the Startup file matters.
      await sleep(400);
      assert.equal(fs.existsSync(startupCmd), false, 'must not install while the cookie says off');
      assert.equal(fs.existsSync(startupLnk), false, 'must not install a shortcut while the cookie says off');

      const cookie = await readJson(path.join(hudRoot, 'udd', 'autostart.json'));
      assert.equal(cookie.enabled, false);
      assert.equal(cookie.by, 'user');
    } finally {
      dispose();
    }
  }, { cookie: { enabled: false, by: 'user' } });
});


// --- P-08: Start-menu shortcut (decision logic) ---------------------------

test('P-08: an existing Start-menu shortcut is never overwritten', async () => {
  await withPackagedHud(async ({ hudRoot }) => {
    const link = path.join(
      hudRoot,
      'Start Menu',
      'Programs',
      'DSH HUD.lnk',
    );
    // withPackagedHud points APPDATA at its temp roaming dir, so the plugin
    // computes exactly this path.
    const realLink = path.join(
      process.env.APPDATA,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'DSH HUD.lnk',
    );
    await fsp.mkdir(path.dirname(realLink), { recursive: true });
    await fsp.writeFile(realLink, 'already here', 'utf8');
    const h = makeContext();
    const dispose = plugin.apply(h.ctx, { refreshMs: 10_000 });
    try {
      await sleep(300);
      assert.equal(fs.readFileSync(realLink, 'utf8'), 'already here');
    } finally {
      dispose();
    }
  });
});

test('P-08: DSH_HUD_NO_STARTMENU=1 keeps the Start menu untouched', async () => {
  await withPackagedHud(async () => {
    const realLink = path.join(
      process.env.APPDATA,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'DSH HUD.lnk',
    );
    const h = makeContext();
    const dispose = plugin.apply(h.ctx, { refreshMs: 10_000 });
    try {
      await sleep(300);
      assert.equal(fs.existsSync(realLink), false);
    } finally {
      dispose();
    }
  });
});

test('P-15: a duplicate apply() in the same process skips the setup', async () => {
  const prevDiag = process.env.DSH_HUD_DIAG_FILE;
  const diag = path.join(os.tmpdir(), `dsh-hud-diag-${process.pid}-${Date.now()}.log`);
  process.env.DSH_HUD_DIAG_FILE = diag;
  try {
    await withPackagedHud(async () => {
      const h = makeContext();
      const dispose1 = plugin.apply(h.ctx, { refreshMs: 10_000 });
      const dispose2 = plugin.apply(h.ctx, { refreshMs: 10_000 });
      try {
        assert.equal(typeof dispose2, 'function');
        const body = await waitFor(async () => {
          try {
            const text = await fsp.readFile(diag, 'utf8');
            return text.includes('apply skipped (duplicate)') ? text : null;
          } catch {
            return null;
          }
        }, { label: 'duplicate apply log' });
        // One apply pid + one icacls pass: the duplicate returned before setup.
        assert.equal((body.match(/apply pid=/g) || []).length, 1, body);
        assert.equal((body.match(/ipc dir ready/g) || []).length, 1, body);
      } finally {
        dispose2();
        dispose1();
      }
    });
  } finally {
    if (prevDiag === undefined) delete process.env.DSH_HUD_DIAG_FILE;
    else process.env.DSH_HUD_DIAG_FILE = prevDiag;
  }
});

test('DSH 0.3 (Cordis 4): root symbol + signed entry-url event rebuild discovery', async () => {
  const env = await makeLocalAppData();
  const h = makeContext({ spawnApp: false });
  const rootEvents = new Map();
  const pluginEvents = new Map();
  const root = {
    on(name, handler) {
      if (!rootEvents.has(name)) rootEvents.set(name, []);
      rootEvents.get(name).push(handler);
      return () => {
        const list = rootEvents.get(name) || [];
        const i = list.indexOf(handler);
        if (i >= 0) list.splice(i, 1);
      };
    },
  };
  const baseGet = h.ctx.get.bind(h.ctx);
  const ctx = {
    get(name) {
      // DSH 0.3 removed connection.authenticatedUrl; the token provider
      // publishes the signed launch URL through webserver/entry-url instead.
      if (name === 'connection') return undefined;
      return baseGet(name);
    },
    on(name, handler) {
      if (!pluginEvents.has(name)) pluginEvents.set(name, []);
      pluginEvents.get(name).push(handler);
      return () => {
        const list = pluginEvents.get(name) || [];
        const i = list.indexOf(handler);
        if (i >= 0) list.splice(i, 1);
      };
    },
    emit(thisArg, name, baseUrl, entries) {
      // Simulate the token provider listener pushing a signed entry.
      if (name === 'webserver/entry-url' && Array.isArray(entries)) {
        entries.push({ label: 'dsh web', url: `${baseUrl}?token=CORDIS4`, open: true });
      }
    },
  };
  // Cordis 4 throws when a plugin reads `ctx.root` without inject.
  Object.defineProperty(ctx, 'root', {
    get() {
      throw new Error('cannot get property "root" without inject');
    },
  });
  ctx[Symbol.for('cordis.root')] = root;

  const dispose = plugin.apply(ctx, h.config({ spawnApp: false }));
  try {
    const d = await waitFor(async () => {
      try { return await readJson(env.discovery); } catch { return null; }
    }, { label: 'discovery.json via entry-url' });
    assert.equal(d.url, 'http://127.0.0.1:51234/?token=CORDIS4');
    assert.equal(d.port, 51234);
    assert.ok(rootEvents.get('agent/status')?.length, 'status watch listens on the symbol root');
    assert.ok(pluginEvents.get('webserver/entry-url')?.length, 'entry-url listener registered');
  } finally {
    dispose();
    await env.cleanup();
  }
});
