// 0.6.0: the plugin turns agent/status transitions into a single HUD control write.
import test from 'node:test';
import assert from 'node:assert';

import { installStatusWatch } from '../../../plugin/index.js';
process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT = '1';

function harness(env = {}) {
  const writes = [];
  const logs = [];
  const listeners = new Map();
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const ctx = {
    on(name, handler) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(handler);
      return () => {
        const list = listeners.get(name) || [];
        const i = list.indexOf(handler);
        if (i >= 0) list.splice(i, 1);
      };
    },
  };
  const sendControl = (action, data) => writes.push({ action, data });
  const log = (...parts) => logs.push(parts.join(' '));
  return {
    writes,
    logs,
    restore() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
    fire(name, payload) {
      for (const handler of (listeners.get(name) || []).slice()) handler(payload);
    },
    dispose(name) {
      // helper: the disposer is returned by installStatusWatch, tests keep it
      return listeners.get(name) || [];
    },
    install: () => installStatusWatch({ ctx, sendControl, log }),
    count: (name) => (listeners.get(name) || []).length,
  };
}

const tick = (ms = 300) => new Promise((r) => setTimeout(r, ms));

test('status: running/idle flips collapse into one control write', async () => {
  const h = harness();
  const dispose = h.install();
  assert.equal(h.count('agent/status'), 1, 'one listener is registered');

  h.fire('agent/status', { agent: { id: 'a1' }, status: 'running' });
  h.fire('agent/status', { agent: { id: 'a2' }, status: 'running' });
  h.fire('agent/status', { agent: { id: 'a1' }, status: 'idle' });
  assert.equal(h.writes.length, 0, 'nothing is written before the 250 ms debounce');

  await tick();
  assert.equal(h.writes.length, 1, 'a burst becomes one write');
  assert.equal(h.writes[0].action, 'status');
  assert.equal(h.writes[0].data.active, 1);

  h.fire('agent/status', { agent: { id: 'a2' }, status: 'idle' });
  await tick();
  assert.equal(h.writes.length, 2);
  assert.equal(h.writes[1].data.active, 0, 'idle removes the agent');
  assert.ok(h.logs.some((l) => l.includes('status: active=')));
  dispose();
  h.restore();
});

test('status: malformed payloads are ignored instead of throwing', async () => {
  const h = harness();
  const dispose = h.install();
  h.fire('agent/status', null);
  h.fire('agent/status', { status: 'running' });
  h.fire('agent/status', { agent: {}, status: 'running' });
  await tick();
  assert.equal(h.writes.length, 0);
  dispose();
  h.restore();
});

test('status: DSH_HUD_NO_STATUS=1 registers no listener', () => {
  const h = harness({ DSH_HUD_NO_STATUS: '1' });
  const dispose = h.install();
  assert.equal(h.count('agent/status'), 0);
  dispose();
  h.restore();
});

test('status: dispose drops the listener and any pending flush', async () => {
  const h = harness();
  const dispose = h.install();
  h.fire('agent/status', { agent: { id: 'a1' }, status: 'running' });
  dispose();
  await tick();
  assert.equal(h.writes.length, 0, 'pending flush is cancelled');
  assert.equal(h.count('agent/status'), 0, 'listener removed');
  h.restore();
});

test('status: tolerates alternate payload shapes (agent string / agentId / state.status)', async () => {
  const h = harness();
  const dispose = h.install();
  h.fire('agent/status', { agent: 'a1', status: 'running' });
  h.fire('agent/status', { agentId: 'a2', state: { status: 'running' } });
  h.fire('agent/status', { id: 'a3', status: { kind: 'running' } });
  await tick();
  const last = h.writes[h.writes.length - 1];
  assert.equal(last.action, 'status');
  assert.equal(last.data.active, 3);
  dispose();
  h.restore();
});

test('status: disposed agents and sessions leave the running count', async () => {
  const h = harness();
  const dispose = h.install();
  h.fire('agent/status', { agent: { id: 'a1' }, status: 'running' });
  h.fire('agent/status', { agent: { id: 'a2' }, status: 'running' });
  await tick();
  assert.equal(h.writes[h.writes.length - 1].data.active, 2);

  h.fire('agent/disposed', { agent: { id: 'a1' } });
  await tick();
  assert.equal(h.writes[h.writes.length - 1].data.active, 1, 'agent/disposed removes that agent');

  h.fire('session/disposed', { id: 'a2' });
  await tick();
  assert.equal(h.writes[h.writes.length - 1].data.active, 0, 'session/disposed removes that session');
  dispose();
  h.restore();
});

test('status: subagent sessions do not inflate the badge count', async () => {
  const h = harness();
  const dispose = h.install();
  h.fire('agent/status', {
    agent: { id: 'sub1', session: { header: { origin: 'subagent' } } },
    status: 'running',
  });
  await tick();
  assert.equal(h.writes.length, 0, 'a subagent-only run stays silent');

  h.fire('agent/status', { agent: { id: 'main1' }, status: 'running' });
  await tick();
  assert.equal(h.writes[h.writes.length - 1].data.active, 1, 'only the top-level conversation counts');
  dispose();
  h.restore();
});

test('status: a second watcher in the same host stops the stale one', async () => {
  const first = harness();
  const firstDispose = first.install();
  first.fire('agent/status', { agent: { id: 'old-agent' }, status: 'running' });
  await tick();
  assert.equal(first.writes[first.writes.length - 1].data.active, 1);

  const second = harness();
  const secondDispose = second.install();
  assert.equal(first.count('agent/status'), 0, 'old watcher listeners are removed');
  await tick();
  assert.equal(first.writes.length, 1, 'old watcher no longer writes');
  second.fire('agent/status', { agent: { id: 'new-agent' }, status: 'running' });
  await tick();
  assert.equal(second.writes[second.writes.length - 1].data.active, 1);
  secondDispose();
  firstDispose();
  first.restore();
  second.restore();
});
