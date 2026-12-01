'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const macros = require('../../../app/src/macros');

test('macros: built-ins ship with unique ids and paste-ready text', () => {
  assert.ok(macros.BUILTIN.length >= 5, 'a few built-ins are always available');
  const ids = new Set();
  for (const m of macros.BUILTIN) {
    assert.ok(m.label && m.label.trim(), 'label required');
    assert.ok(m.text && m.text.trim(), 'text required');
    assert.equal(ids.has(m.id), false, `duplicate id ${m.id}`);
    ids.add(m.id);
  }
});

test('macros: user file extends the list without shadowing built-ins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-macros-'));
  const file = path.join(dir, 'macros.json');
  fs.writeFileSync(
    file,
    JSON.stringify([
      { id: 'mine', label: '我的宏', text: '自定义内容' },
      { id: 'review-diff', label: '改名', text: '不该覆盖内置' },
      { label: '没有 id 也能用', text: 'ok' },
      { label: '缺 text', text: '   ' },
    ])
  );

  const list = macros.loadMacros(file);
  const builtinIds = macros.BUILTIN.map((m) => m.id);
  assert.deepEqual(list.slice(0, builtinIds.length).map((m) => m.id), builtinIds, 'built-ins stay first');

  const mine = list.find((m) => m.id === 'mine');
  assert.ok(mine, 'user macro present');
  assert.equal(mine.builtin, false);
  assert.equal(mine.text, '自定义内容');

  const reviewDup = list.filter((m) => m.label === '改名');
  assert.equal(reviewDup.length, 0, 'built-in ids cannot be shadowed');

  const noId = list.find((m) => m.label === '没有 id 也能用');
  assert.ok(noId, 'id falls back to the label');
  assert.equal(noId.id, '没有 id 也能用');

  assert.equal(list.some((m) => m.label === '缺 text'), false, 'text-less entries are skipped');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('macros: a broken or missing user file never throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-macros-'));
  const file = path.join(dir, 'macros.json');
  fs.writeFileSync(file, '{ not json');
  assert.equal(macros.loadMacros(file).length, macros.BUILTIN.length);
  assert.equal(macros.loadMacros(path.join(dir, 'missing.json')).length, macros.BUILTIN.length);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('macros: matching is case-insensitive over label, hint and id', () => {
  const all = macros.loadMacros(null);
  assert.equal(macros.matchMacros('', all).length, all.length, 'empty query lists everything');
  const commit = macros.matchMacros('COMMIT', all);
  assert.ok(commit.some((m) => m.id === 'commit-message'));
  const zh = macros.matchMacros('周报', all);
  assert.ok(zh.some((m) => m.id === 'weekly-report'));
  assert.equal(macros.matchMacros('zzz-nope', all).length, 0);
});

test('macros: the file path lives under LOCALAPPDATA\\dsh-hud', () => {
  const p = macros.macroFilePath('C:\\Users\\x\\AppData\\Local');
  assert.equal(p, path.join('C:\\Users\\x\\AppData\\Local', 'dsh-hud', 'macros.json'));

  const saved = process.env.LOCALAPPDATA;
  delete process.env.LOCALAPPDATA;
  assert.equal(macros.macroFilePath(), null, 'no LOCALAPPDATA means no user file');
  if (saved === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = saved;
});
