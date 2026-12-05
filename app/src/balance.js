'use strict';

/**
 * Balance shown under the command palette (0.7.0, R-5).
 *
 * Two sources, no credentials required for either:
 *   1. %LOCALAPPDATA%\dsh-hud\balance.json  { "currency": "CNY", "total": 12.34, "fetchedAt": "..." }
 *   2. DEEPSEEK_BALANCE environment variable ("12.34" or "CNY 12.34")
 *
 * The plugin can also refresh balance.json when DEEPSEEK_API_KEY is present;
 * the HUD itself never talks to the network, so a missing/stale file simply
 * hides the line instead of showing an error.
 */

const fs = require('node:fs');
const path = require('node:path');

const CACHE_MS = 60_000;

function balanceFilePath(localAppData) {
  const la = localAppData || process.env.LOCALAPPDATA || '';
  return la ? path.join(la, 'dsh-hud', 'balance.json') : null;
}

function formatMoney(currency, total) {
  const n = Number(total);
  if (!Number.isFinite(n)) return null;
  const symbol = currency === 'USD' ? '$' : '¥';
  return `${symbol} ${n.toFixed(2)}`;
}

/** Accepts "12.34", "¥12.34", "CNY 12.34". */
function parseEnvBalance(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = s.match(/(-?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const total = Number(m[1]);
  if (!Number.isFinite(total)) return null;
  const currency = /usd|\$/i.test(s) ? 'USD' : 'CNY';
  return { currency, total };
}

function readFileBalance(file) {
  if (!file) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.unconfigured && typeof parsed.text === 'string' && parsed.text.trim()) {
      return { hint: parsed.text.trim(), fetchedAt: parsed.fetchedAt || null };
    }
    const total = Number(parsed && parsed.total);
    if (!Number.isFinite(total)) return null;
    const detail = [];
    if (parsed && parsed.granted !== undefined && parsed.granted !== '') detail.push('赠送 ¥' + parsed.granted);
    if (parsed && parsed.topped !== undefined && parsed.topped !== '') detail.push('充值 ¥' + parsed.topped);
    return {
      currency: typeof parsed.currency === 'string' && parsed.currency ? parsed.currency : 'CNY',
      total,
      ...(detail.length ? { detail } : {}),
      fetchedAt: typeof parsed.fetchedAt === 'string' ? parsed.fetchedAt : null,
    };
  } catch {
    return null;
  }
}

function readBalance(options = {}) {
  const file = options.file === undefined ? balanceFilePath(options.localAppData) : options.file;
  // Accept both a raw string and a process.env-shaped object so callers
  // (and tests) can pass either without surprising nulls.
  const envRaw = options.env === undefined ? process.env.DEEPSEEK_BALANCE : options.env;
  const envValue = envRaw && typeof envRaw === 'object' ? envRaw.DEEPSEEK_BALANCE : envRaw;

  const fromFile = readFileBalance(file);
  if (fromFile) return { ...fromFile, source: 'file' };

  const fromEnv = parseEnvBalance(envValue);
  if (fromEnv) return { ...fromEnv, fetchedAt: null, source: 'env' };

  return null;
}

function createBalanceCache(options = {}) {
  const ttl = Number.isFinite(options.ttlMs) ? options.ttlMs : CACHE_MS;
  // Must start undefined: a cached null would be served for the first ttl.
  let cached;
  let at = 0;
  return {
    /** Returns the latest balance (or null); re-reads at most once per ttl. */
    get(now = Date.now(), force = false) {
      if (!force && cached !== undefined && now - at < ttl) return cached;
      cached = readBalance(options);
      at = now;
      return cached;
    },
    clear() {
      cached = undefined;
      at = 0;
    },
  };
}

module.exports = {
  readPluginCaps,
  CACHE_MS,
  balanceFilePath,
  createBalanceCache,
  formatMoney,
  parseEnvBalance,
  readBalance,
  readFileBalance,
};

// 0.8.0: capabilities advertised by the running plugin. The HUD must not send
// an IPC action that the installed plugin lacks (an old plugin treats unknown
// actions as "focus the DSH window").
function readPluginCaps(file) {
  try {
    const caps = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (caps && Array.isArray(caps.capabilities)) return caps;
  } catch {
    /* no caps file yet */
  }
  return null;
}
