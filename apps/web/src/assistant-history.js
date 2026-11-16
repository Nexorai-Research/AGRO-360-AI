// Pure helpers for the assistant's saved conversations (no DOM, no network): rebuilding the model's history from stored messages, titles, merging pages.

export const TITLE_MAX = 60;
const MAX_HISTORY = 30;

/** A short title from the first message: one line, at most 60 characters (an ellipsis marks a cut). */
export function titleFrom(text) {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return 'New conversation';
  if (s.length <= TITLE_MAX) return s;
  return `${s.slice(0, TITLE_MAX - 3).trimEnd()}...`;
}

/** Stored messages ({seq, role, content}) in order, keeping the first of any repeated seq. */
export function mergePages(...pages) {
  const seen = new Map();
  for (const page of pages) for (const m of page ?? []) if (m && Number.isInteger(m.seq) && !seen.has(m.seq)) seen.set(m.seq, m);
  return [...seen.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * The model's history from stored messages: plain text user/assistant turns only (no tool calls or results), starting with a user turn,
 * consecutive turns of one role joined, and capped to the last MAX_HISTORY.
 */
export function rebuildHistory(messages, cap = MAX_HISTORY) {
  const out = [];
  for (const m of mergePages(messages)) {
    if ((m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
    const content = m.content.trim();
    if (!content) continue;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content += `\n${content}`;
    else if (last || m.role === 'user') out.push({ role: m.role, content });
  }
  let rest = out.length > cap ? out.slice(out.length - cap) : out;
  while (rest.length && rest[0].role !== 'user') rest = rest.slice(1);
  return rest;
}

/** The next page cursor from a messages answer, or null when that was the last page. */
export function nextCursor(page) {
  return Number.isInteger(page?.nextAfterSeq) ? page.nextAfterSeq : null;
}

/** A readable one-line time for the list ("16 Nov, 10:30"), tolerant of bad input. */
export function whenLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** A fresh id for one model turn (the server stores the turn once per id). At least 8 characters. */
export function newMsgId(cryptoObj = globalThis.crypto) {
  const id = cryptoObj?.randomUUID?.();
  return typeof id === 'string' && id.length >= 8 ? id : `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}
