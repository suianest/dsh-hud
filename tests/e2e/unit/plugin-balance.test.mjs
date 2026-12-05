import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { installBalanceWatch, pluginCapsPayload } from '../../../plugin/index.js';

async function tmpLocalAppData(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-hud-balance-'));
  const prev = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  t.after(async () => {
    if (prev === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prev;
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test('balance: prefers CNY and records the granted/topped breakdown', async (t) => {
  const dir = await tmpLocalAppData(t);
  const calls = [];
  const sent = [];
  const watch = installBalanceWatch({
    ctx: { get: () => ({ resolve: async () => ({ value: 'sk-from-store' }) }) },
    env: {}, // no DEEPSEEK_API_KEY
    sendControl: (action, data) => sent.push({ action, data }),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        is_available: true,
        balance_infos: [
          { currency: 'USD', total_balance: '1.00', granted_balance: '0.00', topped_up_balance: '1.00' },
          { currency: 'CNY', total_balance: '88.50', granted_balance: '10.00', topped_up_balance: '78.50' },
        ],
      });
    },
  });
  t.after(() => watch.dispose());

  const res = await watch.refresh();
  assert.equal(res.ok, true);
  assert.equal(res.out, 'CNY 88.50');
  assert.ok(calls.length >= 1, 'the watch fetched the balance');
  const last = calls[calls.length - 1];
  assert.equal(last.url, 'https://api.deepseek.com/user/balance');
  assert.equal(last.init.headers.Authorization, 'Bearer sk-from-store');

  const file = path.join(dir, 'dsh-hud', 'balance.json');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(saved.currency, 'CNY');
  assert.equal(saved.total, 88.5);
  assert.equal(saved.granted, '10.00');
  assert.equal(saved.topped, '78.50');

  const pushed = sent[sent.length - 1];
  assert.equal(pushed.action, 'balance');
  assert.equal(pushed.data.total, 88.5);
  assert.equal(pushed.data.granted, '10.00');
});

test('balance: without any key writes the unconfigured hint instead of failing', async (t) => {
  const dir = await tmpLocalAppData(t);
  const watch = installBalanceWatch({
    ctx: { get: () => null },
    env: {},
    fetchImpl: async () => {
      throw new Error('must not fetch without a key');
    },
  });
  t.after(() => watch.dispose());

  const res = await watch.refresh();
  assert.equal(res.ok, false);
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'dsh-hud', 'balance.json'), 'utf8'));
  assert.equal(saved.unconfigured, true);
  assert.match(String(saved.text), /余额未配置/);
});

test('balance: dispose stops further refreshes', async () => {
  const watch = installBalanceWatch({ env: {}, ctx: null, fetchImpl: async () => jsonResponse({}) });
  watch.dispose();
  const res = await watch.refresh();
  assert.equal(res.ok, false);
  assert.equal(res.out, 'disposed');
});

test('plugin-balance: advertises the balance capability to the HUD', () => {
  const caps = pluginCapsPayload(0);
  assert.equal(caps.version, '0.8.0');
  assert.ok(caps.capabilities.includes('balance'), 'HUD checks this before sending an IPC action');
  assert.ok(caps.capabilities.includes('pending'));
  assert.equal(caps.updatedAt, new Date(0).toISOString());
});
