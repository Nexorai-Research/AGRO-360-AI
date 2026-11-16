// The hands of the AI assistant. The model (on the server) only decides WHICH tool to call and with what; the call itself is made here, in the browser, with the signed-in
// person's own token - so the API's permission checks, row-level security and audit trail apply as on any screen. Whatever changes data is first shown to the person
// (with the real customer name read back from the API, not the model's claim) and runs only after a Yes. Names and arguments from the model are validated before use.
import { api as realApi } from './api.js';
import { toast } from './ui.js';

const day = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const MAX_RESULT = 7000;
const MAX_ROWS = 25;

/** Reads the model may do: these areas only, never documents, printouts, photos, shares or file contents. */
const READ_OK =
  /^\/(reports|sales|inventory|alerts|customers|products|complaints|crm|receipts|procurement|branches|warehouses|users|credit|collections|catalogue|settings|agri|ai|context|me)(\/|\?|$)/;
const READ_NO = /(\/print|\/content|\/photos|\/documents|\/access-log|\/share|\.\.|\/\/|:|\\|#)/;
const MODES = new Set(['CASH', 'UPI', 'CARD', 'CHEQUE', 'BANK_TRANSFER']);

const CHANNELS = new Set(['WHATSAPP', 'SMS']);
const PURPOSES = new Set(['TRANSACTIONAL', 'PROMOTIONAL']);
const isId = (v) => /^[0-9a-f-]{36}$/i.test(String(v ?? ''));
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Checks the model's reminder arguments. Returns { error } (plain words) or { value } (cleaned). `now` is injectable for tests. */
export function checkReminder({ title, customerId, dueDate, note } = {}, now = new Date()) {
  const t = String(title ?? '').trim();
  if (!t) return { error: 'Not done: the reminder needs a title (what to do).' };
  if (t.length > 120) return { error: 'Not done: the title must be 120 characters or fewer.' };
  if (!isId(customerId)) return { error: 'Not done: a reminder is kept against one customer; look the customer up first and give the customer id.' };
  const d = String(dueDate ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const parsed = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  if (!parsed || day(parsed) !== d) return { error: 'Not done: a due date in the form YYYY-MM-DD is needed.' };
  if (d < day(now)) return { error: 'Not done: the due date cannot be in the past.' };
  if (d > day(addDays(now, 366))) return { error: 'Not done: the due date must be within one year from today.' };
  const n = String(note ?? '').trim();
  if (n.length > 300) return { error: 'Not done: the note must be 300 characters or fewer.' };
  return { value: { title: t, customerId: String(customerId), dueDate: d, note: n } };
}

/** Checks the model's draft-message arguments. */
export function checkDraft({ customerId, channel, text, purpose } = {}) {
  if (!isId(customerId)) return { error: 'Not done: look the customer up first and give the customer id.' };
  if (!CHANNELS.has(channel)) return { error: 'Not done: the channel must be WHATSAPP or SMS.' };
  const body = String(text ?? '').trim();
  if (!body) return { error: 'Not done: the message text is empty.' };
  if (body.length > 500) return { error: 'Not done: the message must be 500 characters or fewer.' };
  const p = purpose === undefined || purpose === null || purpose === '' ? 'PROMOTIONAL' : purpose;
  if (!PURPOSES.has(p)) return { error: 'Not done: the purpose must be TRANSACTIONAL or PROMOTIONAL.' };
  return { value: { customerId: String(customerId), channel, body, purpose: p } };
}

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

export const VOICE_CART_PREFILL_KEY = 'agro360.voiceCart.prefill';
const NOT_RECORDED = 'Not done: the approval could not be recorded. Nothing was changed.';

/**
 * The server-side approval record around one confirmed write. Order: proposal -> confirm card -> decision (same args) -> write -> result.
 * FAIL CLOSED: if the proposal or the APPROVE call fails for any reason, the write is not made. A failure to record the result never hides a write that was done.
 * `ask()` shows the card and resolves true/false; `write()` returns { text, ref?, after? } (`after` runs once the result is recorded).
 */
async function gate(api, tool, args, ask, write) {
  let id;
  try {
    const made = await api('POST', '/assistant/proposals', { body: { tool, args } });
    id = made?.id;
    if (!id) throw new Error('no proposal id');
  } catch {
    return NOT_RECORDED;
  }
  const base = `/assistant/proposals/${encodeURIComponent(id)}`;
  const reject = async () => {
    try {
      await api('POST', `${base}/decision`, { body: { decision: 'REJECT', args } });
    } catch {
      /* nothing was going to be changed anyway */
    }
  };
  let yes;
  try {
    yes = await ask();
  } catch (e) {
    await reject();
    throw e;
  }
  if (!yes) {
    await reject();
    return 'The person said no. Nothing was changed.';
  }
  try {
    await api('POST', `${base}/decision`, { body: { decision: 'APPROVE', args } });
  } catch {
    return NOT_RECORDED;
  }
  let done;
  try {
    done = await write();
  } catch (e) {
    try {
      await api('POST', `${base}/result`, { body: { outcome: 'FAILED' } });
    } catch {
      /* the original error is what matters */
    }
    throw e;
  }
  let text = done.text;
  try {
    await api('POST', `${base}/result`, { body: { outcome: 'EXECUTED', ...(done.ref ? { ref: String(done.ref) } : {}) } });
  } catch {
    text += ' Note: the change is done, but its audit record could not be saved.';
  }
  done.after?.();
  return text;
}

/**
 * The tools by name. `ctx` is the shell hooks (routes, go, applyTheme, ...); `confirm(text, rows)` shows a Yes/No card and resolves true or false.
 * Each tool returns a string for the model, or throws (the caller reports the error to the model so it can explain or retry).
 */
export function makeTools(ctx, confirm, deps = { api: realApi }) {
  const api = deps.api ?? realApi;
  const notify = deps.toast ?? toast;
  const customer = async (id) => {
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new Error('customerId is not a valid id; look the customer up first');
    return api('GET', `/customers/${id}`);
  };
  return {
    async get({ path }) {
      const p = String(path ?? '');
      if (!p.startsWith('/') || !READ_OK.test(p) || READ_NO.test(p)) throw new Error('that path cannot be read by the assistant');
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
      const rows = [
        ['Name', name],
        ['Mobile', mobile],
      ];
      if (village) rows.push(['Village', village]);
      if (gstin) rows.push(['GSTIN', gstin]);
      const body = { name: String(name), mobile: String(mobile), ...(village ? { village: String(village) } : {}), ...(gstin ? { gstin: String(gstin) } : {}) };
      return gate(
        api,
        'add_customer',
        body,
        async () => await confirm(`Add customer ${name}?`, rows),
        async () => {
          const made = await api('POST', '/customers', { body });
          notify(`Customer ${name} added.`);
          return { text: `Customer created${made?.id ? ` (id ${made.id})` : ''}.`, ref: made?.id };
        },
      );
    },
    async record_payment({ customerId, amount, mode, reference }) {
      if (!ctx.perms.includes('receipt.create')) return 'Refused: this role cannot record payments.';
      const amt = Number(amount);
      if (!(amt > 0) || amt > 1e8) return 'Not done: the amount must be more than 0.';
      if (!MODES.has(mode)) return `Not done: the payment mode must be one of ${[...MODES].join(', ')}.`;
      const c = await customer(customerId);
      const rows = [
        ['Customer', `${c.name}${c.mobile ? ` (${c.mobile})` : ''}`],
        ['Amount', inr(amt)],
        ['Mode', mode],
      ];
      if (reference) rows.push(['Reference', reference]);
      const args = { customerId: c.id, amount: amt, mode, ...(reference ? { reference: String(reference) } : {}) };
      return gate(
        api,
        'record_payment',
        args,
        async () => await confirm(`Record ${inr(amt)} ${mode} from ${c.name}?`, rows),
        async () => {
          const branches = ((await api('GET', '/branches')).items ?? []).filter((b) => b.status === 'ACTIVE');
          if (!branches.length) throw new Error('there is no active branch to record the payment against');
          const body = {
            customerId: c.id,
            branchId: branches[0].id,
            modeCode: mode,
            amount: amt,
            receiptDate: day(),
            ...(reference ? { reference: String(reference) } : {}),
          };
          const made = await api('POST', '/receipts', { body });
          notify('Receipt recorded.');
          return { text: `Receipt of ${inr(amt)} recorded for ${c.name}; it was applied to the oldest dues first.`, ref: made?.id };
        },
      );
    },
    async create_reminder(args) {
      if (!ctx.perms.includes('customer.interaction')) return 'Refused: this role cannot set follow-up reminders.';
      const v = checkReminder(args);
      if (v.error) return v.error;
      const { title, customerId, dueDate, note } = v.value;
      const c = await customer(customerId);
      const rows = [
        ['Customer', `${c.name}${c.mobile ? ` (${c.mobile})` : ''}`],
        ['Reminder', title],
        ['Due on', dueDate],
      ];
      if (note) rows.push(['Note', note]);
      return gate(
        api,
        'create_reminder',
        v.value,
        async () => await confirm(`Set a reminder for ${dueDate}: ${title}?`, rows),
        async () => {
          // The follow-up task is made by the customer interaction API (a follow-up date creates a task for the person who logs it).
          const body = { kind: 'CALL', notes: `Reminder (set by the assistant): ${title}${note ? ` - ${note}` : ''}`, followUpOn: dueDate };
          const made = await api('POST', `/customers/${c.id}/interactions`, { body });
          notify('Reminder set.');
          return { text: `Reminder set for ${dueDate}: ${title} (customer ${c.name}). It will show in the person's follow-up tasks.`, ref: made?.id };
        },
      );
    },
    async draft_customer_message(args) {
      if (!ctx.perms.includes('crm.greeting.manage')) return 'Refused: this role cannot prepare customer messages.';
      const v = checkDraft(args);
      if (v.error) return v.error;
      const { customerId, channel, body, purpose } = v.value;
      const c = await customer(customerId);
      const rows = [
        ['To', `${c.name}${c.mobile ? ` (${c.mobile})` : ''}`],
        ['Channel', channel],
        ['Message', body],
        ['Status', 'Draft only: nothing is sent until another staff member approves it'],
      ];
      return gate(
        api,
        'draft_customer_message',
        v.value,
        async () => await confirm(`Save a ${channel} message draft for ${c.name}?`, rows),
        async () => {
          const made = await api('POST', '/crm/comms/drafts', {
            body: { name: `Assistant draft for ${c.name}`.slice(0, 80), channel, purpose, body, customerIds: [c.id] },
          });
          notify('Message draft saved.');
          return {
            text: `Draft saved${made?.id ? ` (id ${made.id})` : ''} for ${c.name}. It is only a draft awaiting approval; it has NOT been sent. Another staff member must approve and queue it.`,
            ref: made?.id,
          };
        },
      );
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
    async open_voice_cart({ text }) {
      const route = ctx.routes.find((x) => x.path === 'ai');
      if (!route) return 'Refused: this role cannot open the voice cart.';
      const said = String(text ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim()
        .slice(0, 500);
      if (!said) return 'Not done: say what is to be ordered.';
      try {
        sessionStorage.setItem(VOICE_CART_PREFILL_KEY, said);
        sessionStorage.setItem('agro360.tab.ai', 'voice');
      } catch {
        return 'Not done: the voice cart could not be prepared in this browser.';
      }
      ctx.go(route);
      return 'Opened the voice cart with the order filled in. The person must read it, press the button to build the cart and confirm every line there; nothing was ordered or billed.';
    },
    async sign_out() {
      const none = {};
      return gate(
        api,
        'sign_out',
        none,
        async () => await confirm('Sign out now?', []),
        async () => ({ text: 'Signing out.', after: () => setTimeout(() => ctx.logout(), 700) }),
      );
    },
  };
}
