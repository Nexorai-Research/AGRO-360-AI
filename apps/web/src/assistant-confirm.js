// WP-I17: the confirmation of the assistant's business writes, as a small pure model (no DOM, no clock of its own, no storage). It states the approved policy (ACR-010, decisions OA-01 to OA-08):
// only a deliberate activation of the confirmation control of the CURRENT proposal can start an action; words, typed or spoken, never confirm; an exact negative may cancel; anything that
// merely sounds like a reply leaves the proposal pending; a new proposal supersedes the old one before it can be confirmed; closing the panel, cancelling, aborting the turn and expiry make a
// proposal terminal; one activation runs at most once. The state model is documented in docs/assistant/interaction/16 (section 1).

/** The only words that cancel a pending proposal: the WHOLE message must equal one of them. The final list per language is approved by the owner. */
export const NEGATIVE_EXACT = Object.freeze(
  new Set(['no', 'nope', 'nahi', 'nahin', 'cancel', 'stop', 'ruko', 'mat', 'नहीं', 'रुको', 'रद्द', 'नाही', 'नको', 'मत']),
);

// Words that make a short message look like an answer to the question (affirmative or negative). Such a message never confirms, and unless it is an exact negative it never cancels either.
const REPLY_WORDS = new Set([
  'yes',
  'yeah',
  'yep',
  'confirm',
  'ok',
  'okay',
  'proceed',
  'haan',
  'han',
  'ha',
  'haa',
  'kar',
  'karo',
  'theek',
  'thik',
  'हाँ',
  'हां',
  'ठीक',
  'करो',
  'हो',
  'no',
  'nope',
  'cancel',
  'stop',
  'nahi',
  'nahin',
  'mat',
  'ruko',
  'नहीं',
  'रुको',
  'रद्द',
  'नाही',
  'नको',
  'मत',
]);

const norm = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** 'negative' (an exact cancel word), 'reply' (looks like an answer: up to four words with a yes or no word; never acts) or 'unrelated' (anything else). */
export function classifyReply(text) {
  const t = norm(text);
  if (!t) return 'unrelated';
  if (NEGATIVE_EXACT.has(t)) return 'negative';
  const words = t.split(' ');
  return words.length <= 4 && words.some((w) => REPLY_WORDS.has(w)) ? 'reply' : 'unrelated';
}

/** One idempotency key per proposal (16 to 128 characters, as the API requires). */
export function newIdempotencyKey() {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
}

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

/**
 * The controller. States: PENDING, EXECUTING, EXECUTED, FAILED, CANCELLED, SUPERSEDED, EXPIRED, INVALIDATED. Only PENDING can become EXECUTING, and only through activate(id) of that same id.
 * At most one proposal is PENDING at any time; every other state is final except EXECUTING, which ends in EXECUTED or FAILED.
 */
export function createConfirmations({ newId, now = () => Date.now() } = {}) {
  let seq = 0;
  const makeId = newId ?? (() => `p${++seq}-${Math.floor(now()).toString(36)}`);
  const items = new Map();
  let current = null;

  const pendingItem = () => (current && items.get(current)?.state === 'PENDING' ? items.get(current) : null);

  return {
    /** A new proposal. Any pending proposal is SUPERSEDED first (returned as supersededId) so the old control can never confirm the new one. The snapshot is copied and frozen. */
    propose(snapshot, meta = {}) {
      let supersededId = null;
      const old = pendingItem();
      if (old) {
        old.state = 'SUPERSEDED';
        supersededId = old.id;
      }
      const id = makeId();
      const item = { id, state: 'PENDING', snapshot: deepFreeze(JSON.parse(JSON.stringify(snapshot ?? {}))), createdAt: now(), meta: { ...meta } };
      items.set(id, item);
      current = id;
      return { id, supersededId };
    },
    /** The ONLY way to start an action: the control of this proposal, while it is PENDING. Returns the frozen snapshot to run, or the reason it cannot run. */
    activate(id) {
      const item = items.get(id);
      if (!item) return { ok: false, reason: 'unknown' };
      if (item.state !== 'PENDING') return { ok: false, reason: item.state.toLowerCase() };
      item.state = 'EXECUTING';
      return { ok: true, snapshot: item.snapshot };
    },
    /** The result of the run: EXECUTED or FAILED. */
    complete(id, outcome) {
      const item = items.get(id);
      if (!item || item.state !== 'EXECUTING') return false;
      item.state = outcome === 'EXECUTED' ? 'EXECUTED' : 'FAILED';
      return true;
    },
    /** The person cancelled (the Cancel control, or an exact negative word). A call already sent cannot be cancelled. */
    cancel(id = current) {
      const item = items.get(id);
      if (!item) return { ok: false, reason: 'unknown' };
      if (item.state !== 'PENDING') return { ok: false, reason: item.state.toLowerCase() };
      item.state = 'CANCELLED';
      return { ok: true };
    },
    /** Panel closed, turn aborted, sign-out, change of person: the pending proposal (or the one named) becomes INVALIDATED. Returns the ids changed. */
    invalidate(reason = 'closed', id = null) {
      const item = id ? items.get(id) : pendingItem();
      if (!item || item.state !== 'PENDING') return [];
      item.state = 'INVALIDATED';
      item.reason = reason;
      return [item.id];
    },
    /** The session idle limit passed (the caller decides when; 30 minutes by D-I03 once the session model is wired): the pending proposal becomes EXPIRED. */
    expire() {
      const item = pendingItem();
      if (!item) return [];
      item.state = 'EXPIRED';
      return [item.id];
    },
    pendingId: () => pendingItem()?.id ?? null,
    state: (id) => items.get(id)?.state ?? null,
    snapshot: (id) => items.get(id)?.snapshot ?? null,
    pendingCount: () => [...items.values()].filter((i) => i.state === 'PENDING').length,
  };
}
