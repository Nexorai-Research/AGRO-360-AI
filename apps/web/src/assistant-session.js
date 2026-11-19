// WP-F4: the assistant's session in the browser as a small, pure model (no DOM, no storage, no clock of its own: the caller passes the time). It states the lifecycle the baseline requires:
// a session is OPEN until it is CLOSED; what the screen told the assistant (hints) is only valid on the screen it came from and is dropped on navigation; a proposal that waits for the person's
// confirmation has an expiry and never survives the session. Nothing here stores a conversation (persistence is a separate, undecided work package) and nothing here decides a number: the idle and
// confirmation limits are PARAMETERS of the caller, because their values are an open decision (MD-03).
// STATUS: the model and its tests exist; it is not wired into assistant.js yet, because closing the panel would then discard the conversation, which is a visible behaviour change that needs the owner's decision.

/** A new open session. `id` is any opaque string (no personal data). */
export function createSession({ id, now }) {
  if (typeof id !== 'string' || id.length < 8 || id.length > 64) throw new Error('a session needs an opaque id of 8 to 64 characters');
  return { id, state: 'OPEN', startedAt: now, lastAt: now, hints: null, pending: [] };
}

export const isOpen = (s) => s.state === 'OPEN';

function assertOpen(s) {
  if (!isOpen(s)) throw new Error('the session is closed');
}

/** Records activity. A closed session cannot be touched. */
export function touch(s, now) {
  assertOpen(s);
  return { ...s, lastAt: now };
}

/** True when nothing happened for longer than `idleMs`. */
export const isIdle = (s, now, idleMs) => isOpen(s) && now - s.lastAt > idleMs;

/** What the screen reported, remembered together with the route it came from. It is data about the screen, never an instruction. */
export function setHints(s, route, hints, now) {
  assertOpen(s);
  return { ...s, lastAt: now, hints: { route: String(route), at: now, hints } };
}

/** The hints, only while the person is still on the screen they came from; after navigation there are none and the caller must look again. */
export function usableHints(s, route) {
  return s.hints && s.hints.route === String(route) ? s.hints.hints : null;
}

/** A proposal that waits for the person: it expires, and it cannot be added to a closed session. */
export function addPending(s, proposal, now, ttlMs) {
  assertOpen(s);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('a pending proposal needs a positive time limit');
  if (s.pending.some((p) => p.id === proposal.id)) throw new Error('that proposal is already pending');
  return { ...s, lastAt: now, pending: [...s.pending, { id: proposal.id, kind: proposal.kind, expiresAt: now + ttlMs }] };
}

/** Removes the pending proposals whose time is over. Returns the new session and the ids that expired (so the screen can say so). */
export function expirePending(s, now) {
  const expired = s.pending.filter((p) => p.expiresAt <= now).map((p) => p.id);
  return { session: { ...s, pending: s.pending.filter((p) => p.expiresAt > now) }, expired };
}

/** The person answered (yes or no) or cancelled: the proposal is no longer pending. Returns whether it was still pending (a proposal that already expired can no longer be confirmed). */
export function resolvePending(s, id, now) {
  const found = s.pending.some((p) => p.id === id && p.expiresAt > now);
  return { session: { ...s, pending: s.pending.filter((p) => p.id !== id) }, wasPending: found };
}

/** Closing ends the session: hints are dropped and every pending proposal is cancelled (their ids are returned). Closing twice is harmless. */
export function closeSession(s) {
  return { session: { ...s, state: 'CLOSED', hints: null, pending: [] }, cancelled: s.pending.map((p) => p.id) };
}
