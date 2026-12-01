'use strict';

// ---------------------------------------------------------------------------
// P-16 notification centre — pure reducer + tiny JSON store.
//
// The host plugin pushes `action: "notify"` through control.json whenever a
// chat turn finishes ("turn/end" with reason "completed", never for subagent
// sessions). The HUD keeps three visual phases on the capsule:
//
//   glow  — the turn just finished: the whale outline pulses red for GLOW_MS
//   dot   — after the glow: a small red badge with the unread count
//   idle  — nothing pending
//
// The glow deadline is stored as an absolute timestamp (`glowUntil`) instead of
// being driven by a long-lived timer: after a HUD restart the state file tells
// us whether we are still inside the glow window, and an expired glow with
// unread > 0 goes straight to the dot (never replays an old glow).
//
// Errors are logged by the caller but never light the capsule (user 2026-11-29
// decision): only `kind === 'done'` counts.
// ---------------------------------------------------------------------------

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GLOW_MS = 15_000;
const MAX_UNREAD = 99;
const STATE_FILE = 'notify-state.json';

function clampInt(value, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(max, n);
}

function normalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    unread: clampInt(src.unread, MAX_UNREAD),
    glowUntil: Number.isFinite(src.glowUntil) ? src.glowUntil : 0,
    lastEventAt: Number.isFinite(src.lastEventAt) ? src.lastEventAt : 0,
    lastSeenAt: Number.isFinite(src.lastSeenAt) ? src.lastSeenAt : 0,
  };
}

// 'glow' | 'dot' | 'idle'
function phaseOf(state, now = Date.now()) {
  const s = normalize(state);
  if (s.unread > 0 && s.glowUntil > now) return 'glow';
  if (s.unread > 0) return 'dot';
  return 'idle';
}

// Fold one host event into the state. v1 only understands `done`; anything
// else (error/blocked/interrupted) is ignored on purpose.
function applyNotify(state, event, now = Date.now(), options = {}) {
  const s = normalize(state);
  const kind = event && event.kind;
  if (kind !== 'done') return { state: s, changed: false };
  const count = Math.max(1, clampInt(event.count, MAX_UNREAD) || 1);
  // silent: record the unread count without lighting the capsule (user 2026-12-01,
  // option B). Used when the completion is already on screen — the badge is still
  // useful as a record, but a glow would be noise.
  const silent = !!(options && options.silent);
  const next = {
    unread: Math.min(MAX_UNREAD, s.unread + count),
    glowUntil: silent ? 0 : now + GLOW_MS,
    lastEventAt: now,
    lastSeenAt: s.lastSeenAt,
  };
  return { state: next, changed: true };
}

function clearNotify(state, now = Date.now()) {
  const s = normalize(state);
  return { ...s, unread: 0, glowUntil: 0, lastSeenAt: now };
}

// The HUD is a per-user app; LOCALAPPDATA is the same folder the plugin uses
// for discovery.json/control.json, which keeps everything findable in one place.
function stateFilePath() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'dsh-hud', STATE_FILE);
}

function loadNotifyFile(file) {
  try {
    return normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return normalize(null);
  }
}

function saveNotifyFile(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(normalize(state)));
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  GLOW_MS,
  MAX_UNREAD,
  STATE_FILE,
  normalize,
  phaseOf,
  applyNotify,
  clearNotify,
  stateFilePath,
  loadNotifyFile,
  saveNotifyFile,
};
