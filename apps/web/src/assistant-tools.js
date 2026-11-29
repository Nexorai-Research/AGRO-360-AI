// The hands of the AI assistant. The model (on the server) only decides WHICH tool to call and with what; the call itself is made here, in the browser, with the signed-in
// person's own token - so the API's permission checks, row-level security and audit trail apply as on any screen. Whatever changes data is first shown to the person
// (with the real customer name read back from the API, not the model's claim) and runs only after a Yes. Names and arguments from the model are validated before use.
import { api } from './api.js';
import { toast } from './ui.js';
import { scanPage, fillField, searchPage, highlight } from './assistant-page.js';
import { findScreens } from './assistant-help.js';
import { readAllowed } from './assistant-paths.js';
import { pickBranchForModel, SIGN_IN_MESSAGE } from './assistant-write-flow.js';

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const MAX_RESULT = 7000;
const MAX_ROWS = 25;

const MODES = new Set(['CASH', 'UPI', 'CARD', 'CHEQUE', 'BANK_TRANSFER']);

/** Keeps a tool answer small enough for the model: long lists are cut and the cut is said. */
export function shrink(data) {
  const cut = (v) => {
    if (Array.isArray(v) && v.length > MAX_ROWS) return [...v.slice(0, MAX_ROWS), { note: `${v.length - MAX_ROWS} more rows not shown` }];
    return v;
  };
  const d = data && typeof data === 'object' ? Object.fromEntries(Object.entries(data).map(([k, v]) => [k, cut(v)])) : data;
  const s = JSON.stringify(d ?? null);
  return s.length > MAX_RESULT ? `${s.slice(0, MAX_RESULT)} ...(cut: ask a narrower question)` : s;
}

/**
 * The tools by name. `ctx` is the shell hooks (routes, go, applyTheme, ...).
 * `writes` = { addCustomer(args, card), recordPayment(args, card) }: the only ways to write a business record, through the server's proposal and approval (assistant-write-flow.js).
 * `writes.words()` is what the person typed or said in this request. This file never writes one itself; without `writes` those tools refuse.
 * `confirmSession(text, rows, label)` shows the card for sign-out and resolves true ONLY for its confirm control; without it, sign-out is refused.
 * `prepareWrite()` ties a write that reads before it can show its card to the turn that asked: `ended()` is the reason once the person cancelled or the turn was stopped; `settle()` when the reading is over.
 * Each tool returns a string for the model, or throws (the caller reports the error to the model so it can explain or retry).
 */
/** What the model is told when the person did not confirm. */
const notDone = (why) =>
  why === 'replaced'
    ? 'Not done: a newer request replaced this one. Nothing was changed.'
    : why === 'blocked'
      ? 'Not done: recording payments and adding customers through the assistant is switched off on this server. Nothing was changed.'
      : why === 'closed' || why === 'aborted' || why === 'expired'
        ? 'Not done: the request is no longer waiting. Nothing was changed.'
        : 'The person said no. Nothing was changed.';

export function makeTools(ctx, writes, confirmSession, prepareWrite) {
  const customer = async (id) => {
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new Error('customerId is not a valid id; look the customer up first');
    return api('GET', `/customers/${id}`);
  };
  return {
    async get({ path }) {
      const p = String(path ?? '');
      if (!readAllowed(p)) throw new Error('that path cannot be read by the assistant');
      return shrink(await api('GET', p));
    },
    async navigate({ screen }) {
      const r = ctx.routes.find((x) => x.path === screen);
      if (!r) return `The person does not have a "${screen}" screen.`;
      ctx.go(r);
      return `Opened ${r.label}.`;
    },
    async open_customer({ customerId }) {
      const c = await customer(customerId);
      ctx.openCustomer(c.id);
      return `Opened ${c.name}.`;
    },
    async add_customer({ name, mobile, village, gstin }) {
      if (!ctx.perms.includes('customer.create')) return 'Refused: this role cannot add customers.';
      if (!name || !/^[6-9]\d{9}$/.test(String(mobile ?? ''))) return 'Not done: a name and a 10-digit mobile starting 6-9 are needed.';
      if (!writes?.addCustomer) return notDone('blocked');
      const args = { name: String(name), mobile: String(mobile), ...(village ? { village: String(village) } : {}), ...(gstin ? { gstin: String(gstin) } : {}) };
      const out = await writes.addCustomer(args, { title: `Add customer ${name}?`, label: 'Add customer' });
      if (out.status === 'done') {
        toast(`Customer ${name} added.`);
        return `Customer created (id ${out.ref}).`; // the id only: no more personal data goes back to the model
      }
      if (out.status === 'failed') return `Not done: ${out.message} Nothing was changed.`;
      if (out.status === 'unknown') return `Unknown: ${out.message} Do not try again.`;
      return notDone(out.status);
    },
    async record_payment({ customerId, amount, mode, reference, branch }) {
      if (!ctx.perms.includes('receipt.create')) return 'Refused: this role cannot record payments.';
      const amt = Number(amount);
      if (!(amt > 0) || amt > 1e8) return 'Not done: the amount must be more than 0.';
      if (!MODES.has(mode)) return `Not done: the payment mode must be one of ${[...MODES].join(', ')}.`;
      const write = prepareWrite?.(); // before the first read: "cancel" or a stopped turn ends the preparation here too
      let c;
      let branches;
      try {
        c = await customer(customerId);
        if (write?.ended()) return notDone(write.ended());
        // The branch is resolved BEFORE the card so the card shows exactly what will be sent (it used to be chosen after the confirmation).
        branches = ((await api('GET', '/branches')).items ?? []).filter((b) => b.status === 'ACTIVE');
        if (write?.ended()) return notDone(write.ended());
      } finally {
        write?.settle(); // confirm() takes over at once, with no wait in between
      }
      if (!branches.length) throw new Error('there is no active branch to record the payment against');
      // with several branches the model's choice needs the person's own words (never the model's, a record's or an earlier request's)
      const picked = pickBranchForModel(branches, branch, writes?.words?.() ?? '').branch;
      if (!picked) {
        const names = branches.map((b) => (b.code ? `${b.name} (${b.code})` : b.name)).join(', ');
        return `Not done: which branch? Ask the person to choose one of: ${names}. Never choose for them.`;
      }
      if (!writes?.recordPayment) return notDone('blocked');
      const args = { customerId: c.id, branchId: picked.id, modeCode: mode, amount: amt, ...(reference ? { reference: String(reference) } : {}) };
      const out = await writes.recordPayment(args, { title: `Record ${inr(amt)} ${mode} from ${c.name}?`, label: `Record ${inr(amt)}` });
      if (out.status === 'done') {
        toast('Receipt recorded.');
        return `Receipt recorded (id ${out.ref}); it was applied to the oldest dues first.`;
      }
      if (out.status === 'signin') return `Not done: ${SIGN_IN_MESSAGE}`;
      if (out.status === 'failed') return `Not done: ${out.message} Nothing was changed.`;
      if (out.status === 'unknown') return `Unknown: ${out.message} Do not try again.`;
      return notDone(out.status);
    },
    async find_screen({ query }) {
      const found = findScreens(ctx.routes, query);
      return found.length ? JSON.stringify(found) : 'No screen matches that for this person. Say so, or ask what they are trying to do.';
    },
    async see_screen() {
      return JSON.stringify(scanPage(document, { route: location.hash.replace(/^#/, '') }));
    },
    async fill_field({ targetId, value }) {
      return fillField(document, { targetId, value });
    },
    async search_page({ query }) {
      return searchPage(document, { query });
    },
    async highlight({ targetId, tooltipText }) {
      return highlight(document, { targetId, tooltipText });
    },
    async set_theme({ mode }) {
      if (mode !== 'dark' && mode !== 'light') return 'Mode must be light or dark.';
      ctx.applyTheme(mode);
      return `${mode} mode is on.`;
    },
    async set_language({ code }) {
      if (!/^[a-z]{2,3}$/.test(String(code))) return 'Unknown language code.';
      setTimeout(() => ctx.setLanguage(code), 600); // after the reply is shown: switching repaints the whole shell
      return `Switching the screens to "${code}".`;
    },
    async toggle_header({ hidden }) {
      ctx.toggleHeader(!!hidden);
      return hidden ? 'Header hidden.' : 'Header shown.';
    },
    async sign_out() {
      // Only the boolean true signs out. A reason such as 'cancelled' or 'blocked' is a non-empty string, so a truthiness test would treat a refusal as consent.
      const said = await confirmSession?.('Sign out now?', []);
      if (said !== true) return 'Not done: sign-out was not confirmed. Staying signed in.';
      setTimeout(() => ctx.logout(), 700);
      return 'Signing out.';
    },
  };
}
