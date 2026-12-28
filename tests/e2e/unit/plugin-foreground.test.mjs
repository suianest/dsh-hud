import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
process.env.DSH_HUD_NO_APPROVAL_SNAPSHOT = '1';

process.env.DSH_HUD_NO_FOCUS_WATCH = '0';

const { installForegroundWatch } = await import('../../..//plugin/index.js');

function fakeSpawn() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  return { child, spawn: () => child };
}

const line = (child, name) => child.stdout.emit('data', `${name}\r\n`);

test('P-19: two consecutive DSH samples push a foreground message', () => {
  const { child, spawn } = fakeSpawn();
  const sent = [];
  const logs = [];
  const stop = installForegroundWatch({
    spawn,
    sendControl: (action, data) => sent.push({ action, data }),
    log: (msg) => logs.push(msg),
  });

  line(child, 'chrome');
  assert.equal(sent.length, 0, 'other apps never notify');

  line(child, 'DeepSeek Harness');
  assert.equal(sent.length, 0, 'one sample is noise');
  line(child, 'DeepSeek Harness');
  assert.equal(sent.length, 1, 'two samples in a row mean DSH is in front');
  assert.equal(sent[0].action, 'foreground');
  assert.equal(sent[0].data.app, 'dsh');
  assert.ok(logs.some((m) => m.includes('foreground: dsh')));

  line(child, 'DeepSeek Harness');
  assert.equal(sent.length, 1, 'the same focus session is not re-sent in a burst');
  stop();
  assert.equal(child.killed, true, 'dispose kills the watcher');
});

test('P-19: the env kill-switch starts nothing', () => {
  process.env.DSH_HUD_NO_FOCUS_WATCH = '1';
  let spawned = 0;
  const stop = installForegroundWatch({
    spawn: () => { spawned += 1; return { stdout: new EventEmitter(), kill() {}, on() {} }; },
    sendControl: () => {},
    log: () => {},
  });
  assert.equal(spawned, 0);
  stop();
  process.env.DSH_HUD_NO_FOCUS_WATCH = '0';
});

test('window probe: DSH counts as foreground only while its window is open on the desktop', () => {
  let script = '';
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  const stop = installForegroundWatch({
    spawn: (_cmd, args) => { script = args[args.length - 1]; return child; },
    sendControl: () => {},
    log: () => {},
  });
  assert.match(script, /IsWindowVisible/);
  assert.match(script, /IsIconic/);
  assert.match(script, /GetProcessesByName\('DeepSeek Harness'\)/);
  assert.doesNotMatch(script, /GetForegroundWindow/);
  stop();
});

test('P-19: leaving DSH reports other and returning reports dsh immediately', () => {
  const { child, spawn } = fakeSpawn();
  const sent = [];
  const stop = installForegroundWatch({
    spawn,
    sendControl: (action, data) => sent.push({ action, data }),
    log: () => {},
  });

  line(child, 'DeepSeek Harness');
  line(child, 'DeepSeek Harness');
  assert.equal(sent.length, 1, 'DSH focus is reported');
  assert.equal(sent[0].data.app, 'dsh');

  line(child, 'chrome');
  assert.equal(sent.length, 1, 'one non-DSH sample is ignored');
  line(child, 'chrome');
  assert.equal(sent.length, 2, 'two samples in a row report leaving DSH');
  assert.equal(sent[1].data.app, 'other');
  line(child, 'chrome');
  assert.equal(sent.length, 2, 'staying away does not repeat the message');

  line(child, 'DeepSeek Harness');
  line(child, 'DeepSeek Harness');
  assert.equal(sent.length, 3, 'returning to DSH is reported right away');
  assert.equal(sent[2].data.app, 'dsh');
  stop();
});
