/**
 * Unit tests for the approval ("waiting for a human") source in plugin/index.js.
 *
 * Contract: the Host's approval subsystem emits `approval/asked` when a tool
 * call parks for a decision and `approval/decided` once the outcome lands. The
 * plugin turns those into `control.json {action: "pending"}`:
 *
 *   asked   → { active: true,  count: n }
 *   decided → { active: n>0,   count: n }
 *
 * A `turn/start` clears any leftover wait as a safety net. No real DSH and no
 * real control.json here — the listeners are registered through
 * installApprovalWatch() with a fake ctx, a fake sendControl and its own log.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT = '1';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PLUGIN = path.resolve(ROOT, 'plugin', 'index.js');

const { installApprovalWatch } = await import(pathToFileURL(PLUGIN).href);

function harness() {
  const handlers = new Map();
  const sent = [];
  const logs = [];
  const ctx = {
    on(name, fn) {
      handlers.set(name, fn);
      return () => handlers.delete(name);
    },
  };
  const dispose = installApprovalWatch({
    ctx,
    sendControl: (action, data) => sent.push({ action, data }),
    log: (...args) => logs.push(args.join(' ')),
  });
  return { handlers, sent, logs, dispose };
}

test('approval: an ask opens the wait and a decision closes it', () => {
  const h = harness();
  const asked = h.handlers.get('approval/asked');
  const decided = h.handlers.get('approval/decided');
  asked({ id: 'a1', toolName: 'shell' });
  assert.deepEqual(h.sent, [{ action: 'pending', data: { active: true, count: 1, detail: '工具 shell 等待确认', at: h.sent[0].data.at } }]);
  decided({ id: 'a1', outcome: 'allow' });
  assert.deepEqual(h.sent[1], { action: 'pending', data: { active: false, count: 0, detail: '', at: h.sent[1].data.at } });
  assert.equal(h.logs[0], 'approval asked: shell');
});

test('approval: two open requests keep the wait until both decide', () => {
  const h = harness();
  const asked = h.handlers.get('approval/asked');
  const decided = h.handlers.get('approval/decided');
  asked({ id: 'a1', toolName: 'shell' });
  asked({ id: 'a2', toolName: 'edit' });
  decided({ id: 'a1', outcome: 'allow' });
  decided({ id: 'a2', outcome: 'deny' });
  assert.deepEqual(
    h.sent.map((c) => c.data.active),
    [true, true, true, false],
  );
});

test('approval: an unknown decision is harmless', () => {
  const h = harness();
  h.handlers.get('approval/decided')({ id: 'nope', outcome: 'deny' });
  // A decision for a request we never saw must not clear somebody else's wait.
  assert.deepEqual(h.sent, []);
});

test('approval: a resumed turn clears a stuck wait', () => {
  const h = harness();
  h.handlers.get('approval/asked')({ id: 'a1', toolName: 'shell' });
  h.handlers.get('session/event')({ id: 's1' }, { type: 'turn/start' });
  assert.deepEqual(
    h.sent.map((c) => c.data.active),
    [true, false],
  );
});

test('approval: dispose unsubscribes everything', () => {
  const h = harness();
  h.dispose();
  assert.equal(h.handlers.size, 0);
});

test('approval: the question tool opens the wait until its result lands', () => {
  const h = harness();
  const handler = h.handlers.get('session/event');
  handler(
    { id: 's1' },
    { type: 'tool/call', data: { callId: 'c1', name: 'ask_user_question', arguments: '{}' } },
  );
  handler(
    { id: 's1' },
    { type: 'tool/result', data: { message: { callId: 'c1', name: 'ask_user_question' } } },
  );
  assert.deepEqual(
    h.sent.map((c) => c.data.active),
    [true, false],
  );
  assert.equal(h.logs[0], 'question asked: ask_user_question');
});

test('approval: other tools never touch the wait', () => {
  const h = harness();
  h.handlers.get('session/event')({ id: 's1' }, { type: 'tool/call', data: { callId: 'x', name: 'shell' } });
  assert.deepEqual(h.sent, []);
});

test('approval: session events are the real source for tool prompts', () => {
  const h = harness();
  const sessionEvent = h.handlers.get('session/event');
  sessionEvent({ header: { id: 's1' } }, { type: 'approval/asked', data: { id: 'a9', toolName: 'shell' } });
  assert.equal(h.sent[0].data.active, true);
  assert.equal(h.sent[0].data.count, 1);
  assert.equal(h.logs[0], 'approval asked: shell');
  sessionEvent({ header: { id: 's1' } }, { type: 'approval/decided', data: { id: 'a9' } });
  assert.equal(h.sent[1].data.active, false);
  assert.equal(h.sent[1].data.count, 0);
});

test('approval: the same request appended twice counts once', () => {
  const h = harness();
  const sessionEvent = h.handlers.get('session/event');
  const asked = { type: 'approval/asked', data: { id: 'a9', toolName: 'shell' } };
  sessionEvent({ header: { id: 's1' } }, asked);
  sessionEvent({ header: { id: 's1' } }, asked);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].data.count, 1);
});

test('approval: a decision for an unseen request stays quiet', () => {
  const h = harness();
  h.handlers.get('session/event')({ header: { id: 's1' } }, { type: 'approval/decided', data: { id: 'zz' } });
  assert.deepEqual(h.sent, []);
});

test('approval: an auto-allowed waterfall request does not open the wait', () => {
  const h = harness();
  let passed = 0;
  const answer = h.handlers.get('approval/request')(
    { agent: 'a', callId: 'c1', toolName: 'read_file' },
    () => { passed += 1; return 'allowed-once'; },
  );
  assert.equal(passed, 1);
  assert.equal(answer, 'allowed-once', 'the waterfall result must pass through unchanged');
  assert.deepEqual(h.sent, [], 'auto-allowed calls must not light the amber band');
  assert.equal(h.logs[0], 'approval requested: read_file');
});

test('approval: waterfall and durable record of one call count once', () => {
  const h = harness();
  h.handlers.get('approval/request')({ callId: 'c1', toolName: 'shell' }, () => {});
  h.handlers.get('session/event')(
    { header: { id: 's1' } },
    { type: 'approval/asked', data: { id: 'a1', callId: 'c1', toolName: 'shell' } },
  );
  assert.equal(h.sent[0].data.count, 1);
  h.handlers.get('session/event')({ header: { id: 's1' } }, { type: 'approval/decided', data: { id: 'a1' } });
  assert.equal(h.sent[1].data.active, false);
  assert.equal(h.sent[1].data.count, 0);
});

test('approval: the waterfall question source is pass-through only', () => {
  const h = harness();
  let passed = 0;
  const answer = h.handlers.get('user-questions/request')(
    { questions: [] },
    () => { passed += 1; return 'answered'; },
  );
  assert.equal(passed, 1);
  assert.equal(answer, 'answered', 'the question waterfall result must pass through unchanged');
  assert.deepEqual(h.sent, []);
});

test('approval: session events from the root context are observed too', () => {
  const rootHandlers = new Map();
  const ctxHandlers = new Map();
  const sent = [];
  const logs = [];
  const ctx = {
    root: { on: (name, fn) => { rootHandlers.set(name, fn); return () => rootHandlers.delete(name); } },
    on: (name, fn) => { ctxHandlers.set(name, fn); return () => ctxHandlers.delete(name); },
  };
  installApprovalWatch({ ctx, sendControl: (action, data) => sent.push({ action, data }), log: (...a) => logs.push(a.join(' ')) });
  rootHandlers.get('session/event')({ header: { id: 'other' } }, { type: 'approval/asked', data: { id: 'x1', toolName: 'shell' } });
  assert.equal(sent[0].data.active, true);
  assert.equal(sent[0].data.count, 1);
  assert.equal(logs[0], 'approval asked: shell');
});
