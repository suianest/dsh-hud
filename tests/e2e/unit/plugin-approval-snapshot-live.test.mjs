/**
 * Live polling test for the approval snapshot backstop.
 *
 * The pure scanner has its own unit tests; this one installs the real
 * installApprovalWatch() with polling enabled (30 ms) against a temporary
 * DSH_HOME, so a broken wiring between the timer and the scanner (e.g. the
 * block landing in another function) fails here instead of only in the field.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PLUGIN = path.resolve(ROOT, 'plugin', 'index.js');
const { installApprovalWatch } = await import(pathToFileURL(PLUGIN).href);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (obj) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(obj) + '\n', 'utf8'));

test('approval snapshot polling surfaces and clears a waiting approval', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-snap-live-'));
  const home = path.join(base, 'home');
  const dir = path.join(home, 'sessions', 'ws1', 'sess1');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');

  const prev = {
    home: process.env.DSH_HOME,
    interval: process.env.DSH_HUD_SNAP_INTERVAL_MS,
    off: process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT,
  };
  process.env.DSH_HOME = home;
  process.env.DSH_HUD_SNAP_INTERVAL_MS = '30';
  delete process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT;

  const sent = [];
  const logs = [];
  const ctx = { on: () => () => {} };
  const dispose = installApprovalWatch({
    ctx,
    sendControl: (action, data) => sent.push({ action, data }),
    log: (...args) => logs.push(args.join(' ')),
  });

  t.after(() => {
    try { dispose(); } catch { /* ignore */ }
    if (prev.home === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev.home;
    if (prev.interval === undefined) delete process.env.DSH_HUD_SNAP_INTERVAL_MS; else process.env.DSH_HUD_SNAP_INTERVAL_MS = prev.interval;
    if (prev.off === undefined) delete process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT; else process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT = prev.off;
    fs.rmSync(base, { recursive: true, force: true });
  });

  fs.writeFileSync(file, frame({ type: 'approval/asked', id: 'ap_live', toolName: 'shell' }));
  await wait(300);
  const opens = sent.filter((s) => s.action === 'pending' && s.data && s.data.active === true);
  assert.ok(opens.length > 0, `no pending=true emitted; logs: ${logs.join(' | ')}`);

  fs.appendFileSync(file, frame({ type: 'approval/decided', id: 'ap_live', outcome: 'allow-once' }));
  await wait(300);
  const closes = sent.filter((s) => s.action === 'pending' && s.data && s.data.active === false);
  assert.ok(closes.length > 0, `no pending=false emitted; logs: ${logs.join(' | ')}`);
});
