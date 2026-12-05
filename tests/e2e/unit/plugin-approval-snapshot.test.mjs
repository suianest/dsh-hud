import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, test } from 'node:test';

import { scanSessionApprovals } from '../../../plugin/index.js';

const roots = [];
const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-hud-snap-'));
roots.push(tmp);
after(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

let seq = 0;
function newRoot() {
  const dir = path.join(tmp, 'root-' + (seq += 1));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeFrames(file, events) {
  const body = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.appendFileSync(file, zlib.zstdCompressSync(Buffer.from(body, 'utf8')));
}

function sessionFile(root, ws, id) {
  const dir = path.join(root, ws, id);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'session.v4.jsonl.zstd');
}

test('snapshot: an open approval lights the pending set', () => {
  const root = newRoot();
  const file = sessionFile(root, 'ws-a', 'session-1');
  writeFrames(file, [
    { type: 'turn/start', data: {} },
    { type: 'approval/asked', data: { id: 'a1', toolName: 'shell' } },
  ]);
  const open = scanSessionApprovals({ roots: [root], state: new Map() });
  assert.deepEqual([...open], ['a1']);
});

test('snapshot: decided on the next append clears it', () => {
  const root = newRoot();
  const file = sessionFile(root, 'ws-b', 'session-2');
  writeFrames(file, [{ type: 'approval/asked', data: { id: 'b1' } }]);
  const state = new Map();
  assert.deepEqual([...scanSessionApprovals({ roots: [root], state })], ['b1']);
  writeFrames(file, [{ type: 'approval/decided', data: { id: 'b1' } }]);
  assert.deepEqual([...scanSessionApprovals({ roots: [root], state })], []);
});

test('snapshot: turn/end clears that session', () => {
  const root = newRoot();
  const file = sessionFile(root, 'ws-c', 'session-3');
  writeFrames(file, [{ type: 'approval/asked', data: { id: 'c1' } }]);
  const state = new Map();
  scanSessionApprovals({ roots: [root], state });
  writeFrames(file, [{ type: 'turn/end', data: {} }]);
  assert.equal(scanSessionApprovals({ roots: [root], state }).has('c1'), false);
});

test('snapshot: stale session files are skipped', () => {
  const root = newRoot();
  const file = sessionFile(root, 'ws-old', 'session-4');
  writeFrames(file, [{ type: 'approval/asked', data: { id: 'old1' } }]);
  const past = new Date(Date.now() - 3 * 60 * 60 * 1000);
  fs.utimesSync(file, past, past);
  assert.equal(scanSessionApprovals({ roots: [root], state: new Map() }).has('old1'), false);
});

test('snapshot: unchanged files are not re-read', () => {
  const root = newRoot();
  const file = sessionFile(root, 'ws-d', 'session-5');
  writeFrames(file, [{ type: 'approval/asked', data: { id: 'd1' } }]);
  const state = new Map();
  scanSessionApprovals({ roots: [root], state });
  const cached = [...state.values()].find((v) => v.scanned);
  assert.ok(cached, 'state entry exists');
  const before = cached.offset;
  scanSessionApprovals({ roots: [root], state });
  assert.equal(cached.offset, before);
});
