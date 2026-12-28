/**
 * Unit tests for the turn-done notification source in plugin/index.js.
 *
 * Contract: the Host emits `session/event` with `(session, event)`; a `turn/end`
 * whose `data.reason.kind === 'completed'` on a top-level (non-subagent) session
 * becomes `action: "notify"` in control.json. Bursts fuse into ONE write per 5 s
 * window (`count` says how many turns), and one session is announced at most once
 * per minute.
 *
 * No real DSH and no real control.json here: the listener is registered through
 * installTurnNotify() with a fake ctx, a fake sendControl and fake timers, so the
 * suite is synchronous and cannot leak into other files (the suite runs with
 * --test-isolation=none; this file never touches process.env).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT = '1';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PLUGIN = path.resolve(ROOT, 'plugin', 'index.js');

const { NOTIFY_DEDUPE_MS, NOTIFY_FLUSH_MS, shouldNotifyTurn, installTurnNotify } = await import(
  pathToFileURL(PLUGIN).href
);

const T0 = Date.parse('2026-11-29T15:00:00.000Z');

const session = (id, origin) => ({ id, header: { origin } });
const turnEnd = (kind) => ({ type: 'turn/end', data: { reason: { kind } } });
const turnStart = () => ({ type: 'turn/start', data: { reason: { kind: 'completed' } } });

function harness({ env = {}, sendControl, startAt = T0 } = {}) {
  const onCalls = [];
  const handlers = new Map();
  const sent = [];
  const logs = [];
  const timers = new Map();
  let nextTimer = 1;
  let clock = startAt;

  const ctx = {
    on(name, fn) {
      onCalls.push(name);
      handlers.set(name, fn);
      return () => {
        handlers.delete(name);
      };
    },
  };

  const dispose = installTurnNotify({
    ctx,
    sendControl: sendControl ?? ((action, data) => sent.push({ action, data })),
    log: (...args) => logs.push(args.join(' ')),
    env,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextTimer;
      nextTimer += 1;
      const handle = {
        id,
        fn,
        ms,
        unrefed: false,
        unref() {
          this.unrefed = true;
          return this;
        },
      };
      timers.set(id, handle);
      return handle;
    },
    clearTimer: (handle) => {
      if (handle) timers.delete(handle.id);
    },
  });

  return {
    onCalls,
    handlers,
    sent,
    logs,
    timers,
    dispose,
    advance(ms) {
      clock += ms;
    },
    emit(sessionValue, event) {
      const fn = handlers.get('session/event');
      if (!fn) throw new Error('no session/event handler registered');
      fn(sessionValue, event);
    },
    flush() {
      const due = [...timers.entries()];
      timers.clear();
      for (const [, timer] of due) timer.fn();
    },
  };
}

test('notify: a normally completed turn is announced once, 5 s later', () => {
  const h = harness();
  assert.deepEqual(h.onCalls, ['session/event'], 'exactly one listener is registered');

  h.emit(session('s1', 'top'), turnEnd('completed'));
  assert.equal(h.sent.length, 0, 'nothing is written until the coalescing timer fires');
  assert.equal(h.timers.size, 1, 'one flush timer is armed');

  const [timer] = [...h.timers.values()];
  assert.equal(NOTIFY_FLUSH_MS, 5_000);
  assert.equal(timer.ms, NOTIFY_FLUSH_MS);
  assert.equal(timer.unrefed, true, 'the flush timer must not keep the host process alive');

  h.flush();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].action, 'notify');
  assert.equal(h.sent[0].data.kind, 'done');
  assert.equal(h.sent[0].data.count, 1);
  assert.equal(h.sent[0].data.sessionId, 's1');
  assert.equal(typeof h.sent[0].data.at, 'number');
  assert.equal(h.logs[0], 'notify: turn done session=s1 queued=1');
  assert.equal(h.timers.size, 0, 'flush clears the timer slot');
});

test('notify: only a normally completed turn counts', () => {
  const s = session('s1', 'top');
  for (const kind of ['error', 'interrupted', 'aborted', 'blocked', 'max-tokens', 'forked']) {
    assert.equal(shouldNotifyTurn(turnEnd(kind), s), false, kind + ' must not notify');
  }
  assert.equal(shouldNotifyTurn(turnEnd('completed'), s), true);

  // Unrelated or malformed payloads never pass either.
  assert.equal(shouldNotifyTurn(null, s), false);
  assert.equal(shouldNotifyTurn(undefined, s), false);
  assert.equal(shouldNotifyTurn(turnStart(), s), false);
  assert.equal(shouldNotifyTurn({ type: 'turn/end' }, s), false);
  assert.equal(shouldNotifyTurn({ type: 'turn/end', data: {} }, s), false);
  assert.equal(shouldNotifyTurn({ type: 'turn/end', data: { reason: {} } }, s), false);
});

test('notify: a subagent turn is internal noise and never notifies', () => {
  assert.equal(shouldNotifyTurn(turnEnd('completed'), session('sub1', 'subagent')), false);

  const h = harness();
  h.emit(session('sub1', 'subagent'), turnEnd('completed'));
  assert.equal(h.timers.size, 0, 'no batch is opened for a subagent session');
  assert.equal(h.sent.length, 0);

  h.emit(session('top1', undefined), turnEnd('completed'));
  assert.equal(h.timers.size, 1, 'a top-level session still counts');
});

test('notify: the same session is counted at most once per 60 s', () => {
  assert.equal(NOTIFY_DEDUPE_MS, 60_000);
  const h = harness();

  h.emit(session('s1', 'top'), turnEnd('completed'));
  h.flush();
  assert.equal(h.sent.length, 1);

  h.advance(NOTIFY_DEDUPE_MS - 1);
  h.emit(session('s1', 'top'), turnEnd('completed'));
  assert.equal(h.timers.size, 0, '59 999 ms later the same session is still deduped');

  h.advance(1); // exactly 60 s after the first announcement
  h.emit(session('s1', 'top'), turnEnd('completed'));
  assert.equal(h.timers.size, 1, 'the dedupe window expires at exactly 60 s');

  // Another session is unaffected by the first one's window.
  h.emit(session('s2', 'top'), turnEnd('completed'));
  h.flush();
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1].data.count, 2);
  assert.equal(h.sent[1].data.sessionId, 's2');
});

test('notify: turns inside one 5 s window fuse into a single write with a count', () => {
  const h = harness();
  for (const id of ['a', 'b', 'c']) h.emit(session(id, 'top'), turnEnd('completed'));
  assert.equal(h.timers.size, 1, 'only one flush timer exists for the window');

  // A repeat inside the dedupe window is not counted again.
  h.emit(session('a', 'top'), turnEnd('completed'));

  h.flush();
  assert.equal(h.sent.length, 1, 'three turns produce one control write');
  assert.equal(h.sent[0].action, 'notify');
  assert.equal(h.sent[0].data.kind, 'done');
  assert.equal(h.sent[0].data.count, 3);
  assert.equal(h.sent[0].data.sessionId, 'c');
  assert.equal(h.logs[0], 'notify: turn done session=c queued=3');

  // The next window starts from scratch.
  h.emit(session('d', 'top'), turnEnd('completed'));
  assert.equal(h.timers.size, 1, 'a new window arms a new timer');
  h.flush();
  assert.equal(h.sent[1].data.count, 1);
});

test('notify: DSH_HUD_NO_NOTIFY=1 registers no listener at all', () => {
  const h = harness({ env: { DSH_HUD_NO_NOTIFY: '1' } });
  assert.deepEqual(h.onCalls, [], 'ctx.on must never be called when notifications are off');
  assert.equal(h.handlers.size, 0);
  assert.equal(typeof h.dispose, 'function');
  assert.doesNotThrow(() => h.dispose());
});

test('notify: dispose unregisters the listener and drops the pending batch', () => {
  const h = harness();
  h.emit(session('s1', 'top'), turnEnd('completed'));
  assert.equal(h.timers.size, 1);

  h.dispose();
  assert.equal(h.handlers.size, 0, 'the session/event listener is removed');
  assert.equal(h.timers.size, 0, 'the 5 s flush timer is cleared');
  h.flush();
  assert.equal(h.sent.length, 0, 'an unflushed batch is dropped, not written after dispose');
});

test('notify: a failing write is logged and never escapes the handler', () => {
  const h = harness({
    sendControl: () => {
      throw new Error('disk full');
    },
  });
  h.emit(session('s1', 'top'), turnEnd('completed'));
  assert.doesNotThrow(() => h.flush(), 'the flush timer callback must swallow its own errors');
  assert.deepEqual(h.logs, ['notify handler failed: disk full']);
});

test('notify: a malformed session cannot throw out of the handler', () => {
  const h = harness();
  const evil = {
    get header() {
      throw new Error('header exploded');
    },
  };
  assert.doesNotThrow(() => h.emit(evil, turnEnd('completed')));
  assert.deepEqual(h.logs, ['notify handler failed: header exploded']);
  assert.equal(h.timers.size, 0, 'the failed event did not open a batch');
});

test('notify: reports how many top-level tasks were running at completion', () => {
  const h = harness();

  // One task on its own.
  h.emit(session('a', 'top'), turnStart());
  h.emit(session('a', 'top'), turnEnd('completed'));
  h.flush();
  assert.equal(h.sent[0].data.running, 1, 'a lone task reports running=1');

  // Two tasks in flight; the first one to finish still sees both.
  h.emit(session('b', 'top'), turnStart());
  h.emit(session('c', 'top'), turnStart());
  h.emit(session('b', 'top'), turnEnd('completed'));
  h.emit(session('c', 'top'), turnEnd('completed'));
  h.flush();
  assert.equal(h.sent[1].data.running, 2, 'the batch remembers the peak concurrency');
  assert.equal(h.sent[1].data.count, 2);
});

test('notify: subagent turns do not inflate the task count', () => {
  const h = harness();
  h.emit(session('sub1', 'subagent'), turnStart());
  h.emit(session('a', 'top'), turnStart());
  h.emit(session('a', 'top'), turnEnd('completed'));
  h.flush();
  assert.equal(h.sent[0].data.running, 1, 'only top-level tasks count');
});
