'use strict';

// R-7 selection capture: pure logic, no real clipboard / keystrokes.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const { buildAskPrompt, captureSelection } = require(path.join(__dirname, '../../../app/src/selection.js'));

function fakeClip(initial = '') {
  let value = initial;
  return {
    readText: () => value,
    writeText: (t) => { value = String(t); },
    get value() { return value; },
  };
}

test('R-7: capture prefers UI Automation and leaves the clipboard alone', async () => {
  const clip = fakeClip('untouched');
  let copied = false;
  const res = await captureSelection({
    clip,
    sendCopy: async () => { copied = true; return { ok: true }; },
    readUia: async () => ({ ok: true, text: 'UIA 读到的选中文字' }),
    waitMs: 100,
    pollMs: 5,
  });
  assert.equal(res.ok, true);
  assert.equal(res.text, 'UIA 读到的选中文字');
  assert.equal(res.via, 'uia');
  assert.equal(copied, false, 'no Ctrl+C when UIA works');
  assert.equal(clip.value, 'untouched');
});

test('R-7: buildAskPrompt wraps the selection and rejects empty text', () => {
  const p = buildAskPrompt('  选中的文字  ');
  assert.match(p, /请解释下面这段内容/);
  assert.match(p, /选中的文字/);
  assert.equal(buildAskPrompt('   '), '');
  assert.equal(buildAskPrompt(null), '');
});

test('R-7: captureSelection reads the new clipboard text and restores the old one', async () => {
  const clip = fakeClip('原来的剪贴板');
  const sendCopy = async () => {
    clip.writeText('这段是选中的文字'); // 模拟 Ctrl+C 落进剪贴板
    return { ok: true };
  };
  const res = await captureSelection({ clip, sendCopy, readUia: async () => ({ ok: false }), waitMs: 200, pollMs: 5 });
  assert.equal(res.ok, true);
  assert.equal(res.text, '这段是选中的文字');
  assert.equal(clip.value, '原来的剪贴板', 'user clipboard restored');
});

test('R-7: capture succeeds even when the clipboard already held the same text', async () => {
  const clip = fakeClip('同一段文字');
  const sendCopy = async () => {
    clip.writeText('同一段文字'); // 复制结果与旧剪贴板相同，靠哨兵仍能判定成功
    return { ok: true };
  };
  const res = await captureSelection({ clip, sendCopy, readUia: async () => ({ ok: false }), waitMs: 200, pollMs: 5 });
  assert.equal(res.ok, true);
  assert.equal(res.text, '同一段文字');
  assert.equal(clip.value, '同一段文字');
});

test('R-7: works with an async clipboard API (Electron 44 returns Promises)', async () => {
  let value = 'same';
  const clip = {
    readText: async () => value,
    writeText: async (t) => { value = String(t); },
  };
  const sendCopy = async () => {
    value = '异步剪贴板里的选中文字';
    return { ok: true };
  };
  const res = await captureSelection({ clip, sendCopy, readUia: async () => ({ ok: false }), waitMs: 200, pollMs: 5 });
  assert.equal(res.ok, true);
  assert.equal(res.text, '异步剪贴板里的选中文字');
  assert.equal(value, 'same', 'async clipboard restored');
});

test('R-7: captureSelection reports failure when the copy key fails', async () => {
  const clip = fakeClip('x');
  const res = await captureSelection({ clip, sendCopy: async () => ({ ok: false, error: 'blocked' }), readUia: async () => ({ ok: false }), waitMs: 50, pollMs: 5 });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'blocked');
});

test('R-7: captureSelection times out when the clipboard never changes', async () => {
  const clip = fakeClip('same');
  const res = await captureSelection({ clip, sendCopy: async () => ({ ok: true }), readUia: async () => ({ ok: false }), waitMs: 40, pollMs: 5 });
  assert.equal(res.ok, false);
  assert.match(res.reason, /^clipboard unchanged/);
});
