'use strict';

// P-16 notification centre: the reducer is pure, so the interesting cases are
// phase transitions, clamping and "only `done` counts".

const test = require('node:test');
const assert = require('node:assert/strict');

const notify = require('../../../app/src/notify');

const NOW = 1_700_000_000_000;

test('P-16: an idle state renders nothing', () => {
  assert.equal(notify.phaseOf(notify.normalize(null), NOW), 'idle');
});

test('P-16: a finished turn starts the 15 s glow with one unread', () => {
  const { state, changed } = notify.applyNotify(notify.normalize(null), { kind: 'done' }, NOW);
  assert.equal(changed, true);
  assert.equal(state.unread, 1);
  assert.equal(state.glowUntil, NOW + notify.GLOW_MS);
  assert.equal(notify.phaseOf(state, NOW), 'glow');
});

test('P-16: the glow expires into the dot and never replays', () => {
  const { state } = notify.applyNotify(notify.normalize(null), { kind: 'done' }, NOW);
  assert.equal(notify.phaseOf(state, NOW + notify.GLOW_MS - 1), 'glow');
  assert.equal(notify.phaseOf(state, NOW + notify.GLOW_MS), 'dot');
  assert.equal(notify.phaseOf(state, NOW + 86_400_000), 'dot', 'a restart hours later still shows the dot');
});

test('P-16: silent mode counts the event but never arms a glow', () => {
  const NOW = 1_700_000_000_000;
  const { state, changed } = notify.applyNotify(
    notify.normalize(null), { kind: 'done', count: 2 }, NOW, { silent: true },
  );
  assert.equal(changed, true);
  assert.equal(state.unread, 2);
  assert.equal(state.glowUntil, 0);
  assert.equal(notify.phaseOf(state, NOW), 'dot');
});

test('P-16: non-done outcomes are ignored on purpose (errors only reach the log)', () => {
  for (const kind of ['error', 'blocked', 'interrupted', 'aborted', '', undefined]) {
    const res = notify.applyNotify(notify.normalize(null), { kind }, NOW);
    assert.equal(res.changed, false, `${kind} must not light the capsule`);
    assert.equal(notify.phaseOf(res.state, NOW), 'idle');
  }
});

test('P-16: unread accumulates across turns and clamps at the cap', () => {
  let state = notify.normalize(null);
  state = notify.applyNotify(state, { kind: 'done', count: 3 }, NOW).state;
  assert.equal(state.unread, 3);
  state = notify.applyNotify(state, { kind: 'done', count: 99 }, NOW + 1).state;
  assert.equal(state.unread, notify.MAX_UNREAD);
});

test('P-16: clicking clears the badge and the glow', () => {
  const { state } = notify.applyNotify(notify.normalize(null), { kind: 'done' }, NOW);
  const cleared = notify.clearNotify(state, NOW + 1000);
  assert.equal(cleared.unread, 0);
  assert.equal(cleared.glowUntil, 0);
  assert.equal(cleared.lastSeenAt, NOW + 1000);
  assert.equal(notify.phaseOf(cleared, NOW + 1000), 'idle');
  assert.equal(notify.phaseOf(cleared, NOW + 10_000), 'idle');
});

test('P-16: a corrupted or legacy state file degrades to idle', () => {
  const dir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'hud-notify-'));
  const file = require('path').join(dir, 'notify-state.json');
  require('fs').writeFileSync(file, '{not json');
  assert.equal(notify.phaseOf(notify.loadNotifyFile(file), NOW), 'idle');

  require('fs').writeFileSync(file, JSON.stringify({ unread: 2, glowUntil: 'nope' }));
  const legacy = notify.loadNotifyFile(file);
  assert.equal(legacy.unread, 2);
  assert.equal(legacy.glowUntil, 0);
  assert.equal(notify.phaseOf(legacy, NOW), 'dot');

  assert.equal(notify.saveNotifyFile(file, { unread: 5, glowUntil: NOW + 1 }), true);
  assert.deepEqual(JSON.parse(require('fs').readFileSync(file, 'utf8')).unread, 5);
});
