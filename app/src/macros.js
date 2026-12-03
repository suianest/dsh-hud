'use strict';

/**
 * Quick macros for the capsule command palette (0.6.0).
 *
 * A macro is a short label plus the text that gets copied to the clipboard.
 * Selecting one from the palette never talks to DSH directly: it copies the
 * text and opens the panel so the user can paste (and edit) it. That keeps the
 * feature safe when DSH is offline and avoids guessing at the composer API.
 *
 * Users can extend the list with
 *   %LOCALAPPDATA%\dsh-hud\macros.json
 * in either of these shapes:
 *   [{ "id": "...", "label": "...", "text": "..." }]
 *   { "macros": [ ... ] }
 * Unknown fields are ignored; a macro without `text` is skipped.
 */

const path = require('node:path');
const fs = require('node:fs');

const BUILTIN = Object.freeze([
  {
    id: 'review-diff',
    label: '审查改动',
    hint: '把当前分支的改动交给 DSH 审查',
    text: '请审查当前分支未提交的改动：先列出改了哪些文件，再指出可能的问题（边界、错误处理、并发、性能），最后给最小修复建议。',
  },
  {
    id: 'explain-error',
    label: '解释报错',
    hint: '贴上报错后让 DSH 定位',
    text: '下面是一段报错，请先解释直接原因，再给出最可能的根因和验证命令（不要直接改代码）：\n\n```\n<把报错粘贴到这里>\n```',
  },
  {
    id: 'summarize-thread',
    label: '总结这段对话',
    hint: '压缩上下文，方便换会话继续',
    text: '把当前对话总结成：目标、已确认的事实、做过的尝试与结论、仍未解决的问题。用要点列出，不要复述过程。',
  },
  {
    id: 'commit-message',
    label: '写提交信息',
    hint: '根据改动生成 commit message',
    text: '根据当前工作区的改动，写一条符合 Conventional Commits 的提交信息（标题 + 必要的正文），只用中文描述影响，不要包含代码块。',
  },
  {
    id: 'write-tests',
    label: '补测试',
    hint: '为改动补最小回归测试',
    text: '为这次改动补最小必要的回归测试：先说明要覆盖哪些行为，再写测试代码，最后说明如何运行这些测试。',
  },
  {
    id: 'weekly-report',
    label: '写周报',
    hint: '把本周工作整理成周报',
    text: '把本周完成的工作整理成周报：按项目分组，每条写「做了什么 / 结果 / 风险」，最后列出下周计划。语气克制，不要形容词堆砌。',
  },
]);

function normalize(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const text = typeof entry.text === 'string' ? entry.text : '';
  if (!text.trim()) return null;
  const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : null;
  if (!label) return null;
  const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : label;
  return {
    id,
    label,
    text,
    hint: typeof entry.hint === 'string' ? entry.hint : '',
    builtin: false,
  };
}

function readUserMacros(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.macros) ? parsed.macros : [];
    return list.map(normalize).filter(Boolean);
  } catch {
    return [];
  }
}

/** Built-ins first, then user macros that do not reuse a built-in id. */
function loadMacros(file) {
  const builtins = BUILTIN.map((m) => ({ ...m, builtin: true }));
  const seen = new Set(builtins.map((m) => m.id));
  const user = [];
  for (const m of readUserMacros(file)) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    user.push(m);
  }
  return builtins.concat(user);
}

function macroFilePath(localAppData) {
  const la = localAppData || process.env.LOCALAPPDATA || '';
  return la ? path.join(la, 'dsh-hud', 'macros.json') : null;
}

/** Case-insensitive substring match over label / hint / id. Empty query = all. */
function matchMacros(query, macros) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return macros.slice();
  return macros.filter((m) => {
    const hay = `${m.label} ${m.hint} ${m.id}`.toLowerCase();
    return hay.includes(q);
  });
}

/** Validate one edit-form payload. Returns { ok, macro } or { ok:false, error }. */
function validateMacro(input, builtinIds) {
  const label = typeof (input && input.label) === 'string' ? input.label.trim() : '';
  const text = typeof (input && input.text) === 'string' ? input.text : '';
  if (!label) return { ok: false, error: '标签不能为空' };
  if (label.length > 40) return { ok: false, error: '标签最多 40 个字' };
  if (!text.trim()) return { ok: false, error: '正文不能为空' };
  if (text.length > 4000) return { ok: false, error: '正文最多 4000 个字' };

  const rawId = typeof (input && input.id) === 'string' ? input.id.trim() : '';
  if (rawId && builtinIds && builtinIds.has(rawId)) {
    return { ok: false, error: '内置宏不能修改' };
  }
  const id = rawId || `user-${Date.now().toString(36)}`;
  return {
    ok: true,
    macro: {
      id,
      label,
      text,
      hint: typeof (input && input.hint) === 'string' ? input.hint.trim() : '',
      builtin: false,
    },
  };
}

/** Writes the user macros list as { macros: [...] }; creates the folder. */
function writeUserMacros(file, list) {
  if (!file) throw new Error('macros file path unavailable');
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const macros = (Array.isArray(list) ? list : [])
    .map((m) => (m ? { id: m.id, label: m.label, text: m.text, hint: m.hint || '' } : null))
    .filter(Boolean);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ macros }, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return macros;
}

module.exports = {
  BUILTIN,
  loadMacros,
  macroFilePath,
  matchMacros,
  normalize,
  readUserMacros,
  validateMacro,
  writeUserMacros,
};
