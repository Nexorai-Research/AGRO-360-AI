// WP-T3b C3: adding a customer from the assistant, through the server's proposal, approval and execution (assistant-proposals.js). The model's tool and the typed command both come here.
// The browser never writes the customer itself. The card shows the rows the SERVER built; only its confirm control leads to approval; every other end of the card cancels the proposal
// on the server; and "added" is said only when the server says it was. Nothing here falls back to a direct write.
import { newProposalKeys } from './assistant-proposals.js';

export const UNKNOWN_MESSAGE = 'I could not confirm whether the customer was added. Please check the Customers screen before trying again.';

/**
 * @typedef {{status: 'done', ref: string} | {status: 'failed', message: string} | {status: 'unknown', message: string} |
 *   {status: 'blocked'|'cancelled'|'replaced'|'closed'|'aborted'|'expired'}} CustomerOutcome
 *   'failed' and every other status but 'done' and 'unknown' mean that nothing was added.
 */

const reason = (e) => (e?.fields?.length ? e.fields.map((f) => `${f.field}: ${f.message}`).join('; ') : e?.detail || 'The server did not accept it.');

/**
 * @param {object} d
 * @param {ReturnType<import('./assistant-proposals.js').createProposalClient>} d.client
 * @param {'model'|'typed'} d.origin
 * @param {{name: string, mobile: string, village?: string, gstin?: string}} d.args
 * @param {{ended: () => string|null, settle: () => void}} d.write  ties the preparation to the turn that asked (WP-T3b C1)
 * @param {() => Promise<boolean>} d.allowed  the server's yes to chat writes through approval; any doubt is no
 * @param {(rows: ReadonlyArray<readonly [string, string]>, expiresAt: string) => Promise<true|string>} d.confirm  shows the card; true ONLY for its confirm control
 * @returns {Promise<CustomerOutcome>}
 */
export async function addCustomerByProposal({ client, origin, args, write, allowed, confirm }) {
  let proposal;
  const keys = newProposalKeys();
  try {
    const on = await allowed();
    if (write.ended()) return { status: write.ended() };
    if (!on) return { status: 'blocked' };
    proposal = await client.propose({ action: 'customer.create', origin, args, idempotencyKey: keys.propose });
  } catch (e) {
    // proposing writes no customer, so whatever happened, nothing was added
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
  const said = await confirm(proposal.display, proposal.expiresAt);
  if (said !== true) {
    drop();
    return { status: typeof said === 'string' ? said : 'cancelled' };
  }
  try {
    await client.approve(id, { payloadHash: proposal.payloadHash, idempotencyKey: keys.approve });
    const done = await client.execute(id, { idempotencyKey: keys.execute });
    return { status: 'done', ref: done.ref };
  } catch (e) {
    return settleByState(client, id, e);
  }
}

/** Approval or execution did not clearly succeed: only the server's state says what happened. */
async function settleByState(client, id, error) {
  const unknown = { status: 'unknown', message: UNKNOWN_MESSAGE };
  let state;
  try {
    const view = await client.get(id);
    if (view.state === 'EXECUTED') return { status: 'done', ref: view.domainRef };
    state = view.state;
  } catch {
    return unknown;
  }
  if (state === 'PENDING' || state === 'APPROVED') {
    // an execution may still be running: only a cancel the server accepts proves that nothing was, and nothing will be, added
    try {
      await client.cancel(id);
    } catch {
      return unknown;
    }
  }
  return { status: 'failed', message: reason(error) };
}
