'use strict';

/**
 * 0.7.0 R-5: the palette balance line is fed by balance.json or DEEPSEEK_BALANCE.
 * These tests pin the formatting/parsing rules and the 60 s cache so a bad file
 * can only ever hide the line, never crash the palette.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const balance = require('../../../app/src/balance');

function withTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-hud-balance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('balance: formatMoney renders CNY and USD with two decimals', () => {
  assert.equal(balance.formatMoney('CNY', 12.3), '¥ 12.30');
  assert.equal(balance.formatMoney('USD', 4), '$ 4.00');
  assert.equal(balance.formatMoney('CNY', 'nope'), null);
});

test('balance: parseEnvBalance accepts the three shapes people actually write', () => {
  assert.deepEqual(balance.parseEnvBalance('12.34'), { currency: 'CNY', total: 12.34 });
  assert.deepEqual(balance.parseEnvBalance('¥12.34'), { currency: 'CNY', total: 12.34 });
  assert.deepEqual(balance.parseEnvBalance('USD 4.5'), { currency: 'USD', total: 4.5 });
  assert.equal(balance.parseEnvBalance('   '), null);
  assert.equal(balance.parseEnvBalance('no digits here'), null);
});

test('balance: readFileBalance tolerates a broken file', (t) => {
  const dir = withTempDir(t);
  const file = path.join(dir, 'balance.json');
  fs.writeFileSync(file, '{ not json');
  assert.equal(balance.readFileBalance(file), null);
  fs.writeFileSync(file, JSON.stringify({ total: 'x' }));
  assert.equal(balance.readFileBalance(file), null);
  fs.writeFileSync(file, JSON.stringify({ total: 7.5 }));
  assert.deepEqual(balance.readFileBalance(file), { currency: 'CNY', total: 7.5, fetchedAt: null });
});

test('balance: readBalance prefers balance.json over the environment', (t) => {
  const dir = withTempDir(t);
  const file = path.join(dir, 'dsh-hud', 'balance.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ currency: 'CNY', total: 20 }));
  assert.equal(balance.readBalance({ localAppData: dir, env: { DEEPSEEK_BALANCE: '9' } }).total, 20);
  fs.rmSync(file);
  assert.equal(balance.readBalance({ localAppData: dir, env: { DEEPSEEK_BALANCE: '9' } }).total, 9);
  assert.equal(balance.readBalance({ localAppData: dir, env: {} }), null);
});

test('balance: createBalanceCache reuses a value for 60 s and can be cleared', (t) => {
  const dir = withTempDir(t);
  const file = path.join(dir, 'dsh-hud', 'balance.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ total: 1 }));

  let now = 1000;
  const cache = balance.createBalanceCache({ localAppData: dir, env: {} });
  assert.equal(cache.get(now).total, 1);

  fs.writeFileSync(file, JSON.stringify({ total: 2 }));
  now += balance.CACHE_MS - 1;
  assert.equal(cache.get(now).total, 1, 'still cached just before the TTL');
  now += 2;
  assert.equal(cache.get(now).total, 2, 'refetched after the TTL');

  cache.clear();
  fs.writeFileSync(file, JSON.stringify({ total: 3 }));
  assert.equal(cache.get(now).total, 3);
});

test('balance: readPluginCaps parses capabilities and tolerates junk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caps-'));
  const file = path.join(dir, 'plugin-caps.json');
  assert.equal(balance.readPluginCaps(file), null);
  fs.writeFileSync(file, 'not json');
  assert.equal(balance.readPluginCaps(file), null);
  fs.writeFileSync(file, JSON.stringify({ version: '0.8.0', capabilities: ['balance'] }));
  const caps = balance.readPluginCaps(file);
  assert.equal(caps.version, '0.8.0');
  assert.deepEqual(caps.capabilities, ['balance']);
});
