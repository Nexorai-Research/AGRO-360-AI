// WP-T3b C3 and C4: a business write asked of the assistant (a new customer, a payment received) goes through the server's proposal, approval and execution (assistant-proposals.js).
// The model's tools and the typed commands both come here. The browser never writes the record itself. The card shows the rows the SERVER built; only its confirm control leads to
// approval; every other end of the card cancels the proposal on the server; and "done" is said only when the server says it was. Nothing here falls back to a direct write.
import { newProposalKeys } from './assistant-proposals.js';
import { normalize } from './assistant-nlu.js';

export const UNKNOWN_MESSAGE = Object.freeze({
  'customer.create': 'I could not confirm whether the customer was added. Please check the Customers screen before trying again.',
  'receipt.create':
    'I could not confirm whether the payment was recorded. Please check the Receipts screen before trying again, so that it is not recorded twice.',
});
export const SIGN_IN_MESSAGE = 'Recording a payment needs a recent sign-in. Sign in again, then ask me once more.';

const branchKey = (v) =>
  String(v ?? '')
    .toLowerCase()
    .replace(/\b(branch|shakha)\b|शाखा/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The branch of a payment is never chosen for the person. With nothing said, the only active branch is the one; with a name or code said, it must match exactly one active branch.
 * Otherwise there is no branch, and the person must be asked.
 * @returns {{branch: object|null, active: object[]}}
 */
export function pickBranch(branches, said) {
  const active = (branches ?? []).filter((b) => b.status === 'ACTIVE');
  if (!String(said ?? '').trim()) return { branch: active.length === 1 ? active[0] : null, active };
  const key = branchKey(said);
  const hits = key ? active.filter((b) => b.id === said || branchKey(b.name) === key || branchKey(b.code) === key) : [];
  return { branch: hits.length === 1 ? hits[0] : null, active };
}

/** The active branches whose name or code stands, as whole words, in what the person typed or said. */
export function branchesNamedIn(branches, words) {
  const said = ` ${normalize(words)} `;
  return (branches ?? []).filter(
    (b) => b.status === 'ACTIVE' && [b.name, b.code].map((v) => branchKey(normalize(v))).some((key) => key && said.includes(` ${key} `)),
  );
}

/**
 * The branch of a payment asked through the MODEL. The model's choice is not the person's: with several active branches it counts only if the person's own words in this request
 * name that one branch and no other. The server cannot check this (it never sees what the person meant), so it is checked here and does not depend on the prompt.
 */
export function pickBranchForModel(branches, modelSaid, personWords) {
  const { branch, active } = pickBranch(branches, modelSaid);
  if (!branch || active.length === 1) return { branch, active };
  const named = branchesNamedIn(active, personWords);
  return { branch: named.length === 1 && named[0] === branch ? branch : null, active };
}

/**
 * @typedef {{status: 'done', ref: string} | {status: 'failed', message: string} | {status: 'unknown', message: string} |
 *   {status: 'signin'|'blocked'|'cancelled'|'replaced'|'closed'|'aborted'|'expired'}} WriteOutcome
 *   'failed' and every other status but 'done' and 'unknown' mean that nothing was written.
 */

const reason = (e) => (e?.fields?.length ? e.fields.map((f) => `${f.field}: ${f.message}`).join('; ') : e?.detail || 'The server did not accept it.');

/**
 * MD-03, PROVISIONAL: how long one approval, execution, or call that settles them is waited for. Not measured. 60 seconds is the value this repository uses for its own outbound calls
 * and the documented default of common gateways (nginx proxy_read_timeout, AWS load balancer idle timeout). To be reviewed against real measurements.
 */
export const WRITE_TIME_LIMIT_MS = 60_000;
/** Waits for one call no longer than the limit. The call is NOT stopped: it may still reach the server and succeed, so running out of time is only a reason to read the state. */
function within(call, ms) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('time limit'), { detail: 'The server did not answer in time.' })), ms);
  });
  return Promise.race([call, late]).finally(() => clearTimeout(timer));
}

/**
 * @param {object} d
 * @param {ReturnType<import('./assistant-proposals.js').createProposalClient>} d.client
 * @param {'customer.create'|'receipt.create'} d.action
 * @param {'model'|'typed'} d.origin
 * @param {object} d.args  exactly the arguments the server accepts for the action
 * @param {{ended: () => string|null, settle: () => void}} d.write  ties the preparation to the turn that asked (WP-T3b C1)
 * @param {() => Promise<boolean>} d.allowed  the server's yes to chat writes through approval; any doubt is no
 * @param {(rows: ReadonlyArray<readonly [string, string]>, expiresAt: string) => Promise<true|string>} d.confirm  shows the card; true ONLY for its confirm control
 * @param {number} [d.timeLimitMs]  how long each call after Confirm is waited for (MD-03)
 * @returns {Promise<WriteOutcome>}
 */
export async function writeByProposal({ client, action, origin, args, write, allowed, confirm, timeLimitMs = WRITE_TIME_LIMIT_MS }) {
  let proposal;
  const keys = newProposalKeys();
  try {
    const on = await allowed();
    if (write.ended()) return { status: write.ended() };
    if (!on) return { status: 'blocked' };
    proposal = await client.propose({ action, origin, args, idempotencyKey: keys.propose });
  } catch (e) {
    // proposing writes no business record, so whatever happened, nothing was written
    return write.ended() ? { status: write.ended() } : { status: 'failed', message: reason(e) };
  } finally {
    if (!proposal) write.settle();
  }
  const id = proposal.proposalId;
  // best effort: if it cannot be sent, the server's own 10-minute lifetime ends the proposal
  const drop = () => void client.cancel(id).catch(() => {});
  const ended = write.ended();
  write.settle(); // from here the card ends with its turn
  if (ended) {
    drop();
    return { status: ended };
  }
  // the server would refuse the approval: say so now instead of showing a card that cannot succeed
  if (proposal.stepUp.required && !proposal.stepUp.satisfied) {
    drop();
    return { status: 'signin' };
  }
  const said = await confirm(proposal.display, proposal.expiresAt);
  if (said !== true) {
    if (said !== 'expired') drop(); // an expiry is the server's to decide: the browser's clock only ends the card
    return { status: typeof said === 'string' ? said : 'cancelled' };
  }
  try {
    await within(client.approve(id, { payloadHash: proposal.payloadHash, idempotencyKey: keys.approve }), timeLimitMs);
    const done = await within(client.execute(id, { idempotencyKey: keys.execute }), timeLimitMs);
    return { status: 'done', ref: done.ref };
  } catch (e) {
    return settleByState(client, action, id, e, timeLimitMs);
  }
}

/** Approval or execution did not clearly succeed: only the server's state says what happened. */
async function settleByState(client, action, id, error, ms) {
  const unknown = { status: 'unknown', message: UNKNOWN_MESSAGE[action] };
  let state;
  try {
    const view = await within(client.get(id), ms);
    if (view.state === 'EXECUTED') return { status: 'done', ref: view.domainRef };
    state = view.state;
  } catch {
    return unknown;
  }
  if (state === 'PENDING' || state === 'APPROVED') {
    // an execution may still be running: only a cancel the server accepts proves that nothing was, and nothing will be, written
    try {
      await within(client.cancel(id), ms);
    } catch {
      // the server would not cancel: the state moved under us (an execution finished), or it cannot be reached. Read once more; never run anything again.
      try {
        const view = await within(client.get(id), ms);
        if (view.state === 'EXECUTED') return { status: 'done', ref: view.domainRef };
        if (view.state === 'PENDING' || view.state === 'APPROVED') return unknown;
      } catch {
        return unknown;
      }
    }
  }
  return { status: 'failed', message: reason(error) };
}
