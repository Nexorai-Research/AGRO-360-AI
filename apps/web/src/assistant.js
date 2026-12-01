// The AI assistant: a chat panel (bottom right, Ctrl+J) that does tasks from typed or spoken commands, in any language the person uses.
// - Thinking: the server (POST /assistant/chat) asks the Claude model what to do next; the model answers in text or asks for a tool. If no AI key is set up on the server,
//   or the service cannot be reached, the built-in rules (assistant-nlu.js) answer instead, so the panel always works.
// - Doing: the tools (assistant-tools.js) run here in the browser through the normal API with the person's own sign-in, so the server's permission checks and audit trail
//   apply exactly as on the screens. A new customer, a payment or sign-out is read back on a card and runs only when its confirm button is pressed; typed or spoken words never confirm.
// - Voice: speech recognition for input, speech synthesis for the reply, in the language chosen for the screens (or the script of the reply) where the browser has a voice.
import { api, apiStream, qs } from './api.js';
import { h, toast } from './ui.js';
import { ico } from './icons.js';
import { getLang } from './i18n.js';
import { parseCommand, SPEECH_TAG, LANGUAGE_WORDS } from './assistant-nlu.js';
import { createConfirmations, classifyReply } from './assistant-confirm.js';
import { makeTools } from './assistant-tools.js';
import { createProposalClient } from './assistant-proposals.js';
import { writeByProposal, pickBranch, SIGN_IN_MESSAGE, UNKNOWN_MESSAGE } from './assistant-write-flow.js';
import { login } from './auth.js';
import { voiceState, bargeIn, unlockAudio, cycleTimer } from './assistant-audio.js';
import { keepTurns } from './assistant-memory.js';
import { readiness, browserFacts, permissionNotice, permissionState } from './assistant-env.js';
import { makeDraggable } from './drag-fab.js';

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const num = (v) => Number(v ?? 0);
const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ago = (n) => new Date(Date.now() - n * 864e5);
// The language of a reply, from its script, so a Hindi answer is read by a Hindi voice whatever the screens are set to.
const SCRIPTS = [
  [/[\u0900-\u097F]/, null],
  [/[\u0980-\u09FF]/, 'bn-IN'],
  [/[\u0A00-\u0A7F]/, 'pa-IN'],
  [/[\u0A80-\u0AFF]/, 'gu-IN'],
  [/[\u0B00-\u0B7F]/, 'or-IN'],
  [/[\u0B80-\u0BFF]/, 'ta-IN'],
  [/[\u0C00-\u0C7F]/, 'te-IN'],
  [/[\u0C80-\u0CFF]/, 'kn-IN'],
  [/[\u0D00-\u0D7F]/, 'ml-IN'],
  [/[\u0600-\u06FF]/, 'ur-IN'],
];
const speechTag = (text) => {
  const hit = SCRIPTS.find(([re]) => re.test(text));
  if (!hit) return 'en-IN';
  return hit[1] ?? (['mr', 'kok'].includes(getLang()) ? 'mr-IN' : 'hi-IN');
};
const LANG_NAME = Object.fromEntries(
  Object.entries(LANGUAGE_WORDS)
    .filter(([k]) => /^[a-z]+$/.test(k))
    .map(([k, v]) => [v, k[0].toUpperCase() + k.slice(1)]),
);

const HELP = [
  'Open screens: "open sales", "customers kholo"',
  'Sales: "today\'s sales", "aaj ki bikri", "sales this week"',
  'Stock: "stock of urea", "low stock", "expiring in 30 days"',
  'Dues: "who owes me money", "Ramesh ka baki"',
  'Add: "add customer Ramesh Patil mobile 9876543210 village Wadgaon"',
  'Payment: "received 500 from Ramesh in UPI", "Ramesh se 1200 liye"',
  'Find: "find customer Suresh"',
  'Settings: "dark mode", "switch to Marathi", "hide header", "sign out"',
];

/**
 * Mounts the assistant button and panel on the page.
 * `ctx`: { routes, perms, go(route), applyTheme(mode), setLanguage(code), toggleHeader(hidden), openCustomer(id), logout() }
 */
export function mountAssistant(ctx) {
  const can = (p) => !p || ctx.perms.includes(p);
  const log = h('div', { class: 'ai-log', role: 'log', 'aria-live': 'polite' });
  const input = h('input', {
    type: 'text',
    class: 'ai-input',
    placeholder: 'Ask or tell me anything - type or tap the mic',
    'aria-label': 'Ask the assistant',
    autocomplete: 'off',
  });
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
  const synth = 'speechSynthesis' in window ? window.speechSynthesis : null;
  let speakOn = true;
  let heard = false; // the last command was spoken: then the reply is spoken too
  // WP-I17: confirmations. One proposal at a time; only its Confirm control can start the action (assistant-confirm.js). Words, typed or spoken, never confirm.
  const confirmations = createConfirmations();
  const cards = new Map(); // proposal id -> { run, no, box, buttons }
  let preparing = null; // WP-T3b C1: the business write that is being checked and has no card yet
  const cancelledTurns = new WeakSet(); // turns in which the person typed "cancel" while a write was being prepared: they make no more write cards
  let rec = null;
  let listening = false;

  const mic = h(
    'button',
    { type: 'button', class: 'ai-mic', 'aria-label': 'Speak a command', title: Recognition ? 'Speak a command' : 'Voice input needs Chrome or Edge' },
    ico('mic'),
  );
  const speaker = h(
    'button',
    { type: 'button', class: 'ai-icon-btn', 'aria-label': 'Read replies aloud', 'aria-pressed': 'true', title: 'Read replies aloud' },
    ico('volume'),
  );
  const close = h('button', { type: 'button', class: 'ai-icon-btn', 'aria-label': 'Close the assistant', title: 'Close' }, ico('x'));
  const arBtn = h(
    'button',
    { type: 'button', class: 'ai-icon-btn', 'aria-label': 'AR mode: show the camera behind the assistant', 'aria-pressed': 'false', title: 'AR mode (camera)' },
    ico('camera'),
  );
  const send = h('button', { type: 'submit', class: 'ai-send', 'aria-label': 'Send', title: 'Send' }, ico('send'));
  const status = h('div', { class: 'ai-status', 'aria-live': 'polite' });
  const STATE_TEXT = { listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', error: 'Error', idle: '' };
  const aiState = h('span', { class: 'ai-state', 'data-s': 'idle', 'aria-hidden': 'true' });
  document.addEventListener('agro360:assistant-status', (e) => {
    const st = e.detail?.status ?? 'idle';
    aiState.dataset.s = st;
    aiState.textContent = STATE_TEXT[st] ?? '';
  });
  const form = h('form', { class: 'ai-form' }, mic, input, send);
  const chips = h(
    'div',
    { class: 'ai-chips' },
    ["Today's sales", 'Low stock', 'Who owes me money', 'Expiring soon', 'Help'].map((c) =>
      h('button', { type: 'button', class: 'ai-chip', onClick: () => submit(c) }, c),
    ),
  );
  const panel = h(
    'section',
    { class: 'ai-panel', role: 'dialog', 'aria-label': 'AI assistant', hidden: true, 'data-assistant-ignore': '' },
    h(
      'header',
      { class: 'ai-head' },
      h('span', { class: 'ai-title' }, ico('sparkle'), h('b', {}, 'AGRO 360 Assistant'), aiState),
      h('span', { class: 'ai-tools' }, arBtn, speaker, close),
    ),
    log,
    status,
    chips,
    form,
  );
  const fab = h(
    'button',
    {
      type: 'button',
      class: 'ai-fab',
      'aria-label': 'Open the AI assistant (Ctrl+J)',
      title: 'AI assistant (Ctrl+J). Drag it anywhere on the screen.',
      'data-assistant-ignore': '',
    },
    ico('sparkle'),
    h('span', {}, 'Ask AI'),
  );
  document.body.append(fab, panel);
  makeDraggable(fab); // it can be moved off whatever it covers

  // ---- messages ----
  const scroll = () => (log.scrollTop = log.scrollHeight);
  const say = (text) => {
    if (!synth || !speakOn || !heard) return void cycleTimer.cancel();
    synth.cancel();
    const u = new SpeechSynthesisUtterance(String(text).replace(/₹/g, 'rupees ').replace(/\s+/g, ' '));
    u.lang = speechTag(String(text));
    u.rate = 1;
    u.onstart = () => {
      voiceState.set('speaking');
      const ms = cycleTimer.speaking();
      if (ms !== null) document.documentElement.dataset.assistantCycleMs = String(ms);
    };
    u.onboundary = () => voiceState.bump(0.8);
    u.onerror = () => {
      if (voiceState.status === 'speaking') voiceState.set('idle');
    };
    u.onend = () => {
      if (voiceState.status === 'speaking') voiceState.set('idle');
    };
    synth.speak(u);
  };
  const caption = (text) => document.dispatchEvent(new CustomEvent('agro360:assistant-caption', { detail: { text } })); // shown above the orb
  const user = (text) => {
    caption(text);
    log.append(h('div', { class: 'ai-msg me' }, text));
    scroll();
  };
  /** A reply: `text` (also spoken), optional `rows` ([label, value] pairs), optional `link` ({label, run}). */
  const bot = ({ text, rows, link, kind }) => {
    const box = h('div', { class: `ai-msg bot${kind ? ` ${kind}` : ''}` }, h('div', {}, text));
    if (rows?.length)
      box.append(
        h(
          'dl',
          { class: 'ai-rows' },
          rows.slice(0, 8).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
        ),
      );
    if (link) box.append(h('button', { type: 'button', class: 'ai-link', onClick: link.run }, link.label));
    log.append(box);
    scroll();
    caption(text);
    say(text);
  };
  const SWITCHED_OFF =
    'Recording payments and adding customers through the assistant is switched off on this server. Please use the Receipts or Customers screen.';
  /** The card is finished (confirmed, cancelled, replaced, closed, aborted or expired): its controls stop working and it says why. */
  const closeCard = (id, note) => {
    const c = cards.get(id);
    if (!c) return;
    for (const b of c.buttons) b.disabled = true;
    c.box.classList.add('done');
    if (note) c.box.append(h('div', { class: 'ai-note' }, note));
  };
  const END_NOTE = {
    cancelled: 'Cancelled. Nothing was changed.',
    replaced: 'Replaced by a newer request. Nothing was changed.',
    closed: 'Closed. Nothing was changed.',
    aborted: 'Stopped. Nothing was changed.',
    expired: 'Expired. Nothing was changed.',
  };
  /** A proposal ends without running: tell its owner (the tool or the rule) the reason. */
  const retire = (id, why) => {
    const c = cards.get(id);
    closeCard(id, END_NOTE[why] ?? END_NOTE.cancelled);
    cards.delete(id);
    if (c?.no) c.no(why);
    else if (why === 'cancelled') bot({ text: 'Cancelled. Nothing was changed.' });
  };
  /** The Confirm control of a card: the ONLY way an action starts. */
  const activateCard = async (id) => {
    const r = confirmations.activate(id);
    if (!r.ok) return void bot({ text: 'That request is no longer waiting. Nothing was done.', kind: 'warn' });
    const c = cards.get(id);
    closeCard(id);
    cards.delete(id);
    try {
      await c.run();
      confirmations.complete(id, 'EXECUTED');
    } catch (e) {
      confirmations.complete(id, 'FAILED');
      bot({ text: `That did not work: ${e.message}`, kind: 'err' });
    }
  };
  const cancelCard = (id) => {
    if (!confirmations.cancel(id).ok) return void bot({ text: 'That request is no longer waiting.', kind: 'warn' });
    retire(id, 'cancelled');
  };
  const ask = (text, run, rows, no, label = 'Confirm') => {
    const { id, supersededId } = confirmations.propose({ text, rows: rows ?? [], label }); // a pending proposal is superseded here, before this one can be confirmed
    if (supersededId) retire(supersededId, 'replaced');
    const box = h('div', { class: 'ai-msg bot ask' }, h('div', {}, text));
    if (rows?.length)
      box.append(
        h(
          'dl',
          { class: 'ai-rows' },
          rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
        ),
      );
    const yes = h('button', { type: 'button', class: 'btn primary small', 'data-confirm-for': id, onClick: () => void activateCard(id) }, label);
    const noBtn = h('button', { type: 'button', class: 'btn small', onClick: () => cancelCard(id) }, 'Cancel');
    box.append(h('div', { class: 'ai-actions' }, yes, noBtn));
    cards.set(id, { run, no, box, buttons: [yes, noBtn] });
    turn?.signal.addEventListener('abort', () => confirmations.invalidate('aborted', id).forEach((x) => retire(x, 'aborted')), { once: true });
    log.append(box);
    scroll();
    say(text); // the values are read aloud when voice is on; nothing invites a spoken yes
  };

  /**
   * WP-T3b C1: ties a business write to the turn that asked for it, from BEFORE the first wait until its card exists (ask() then ends the card with its turn). Call it before asking the
   * server anything. `ended()` is null while the card may still be shown, else why it may not: the person typed "cancel", or the turn was stopped, closed or is no longer the current one.
   */
  const prepareWrite = () => {
    const own = turn;
    const write = {
      cancel: () => {
        if (own) cancelledTurns.add(own);
      },
      ended: () => (cancelledTurns.has(own) ? 'cancelled' : !own || own !== turn || own.signal.aborted ? 'aborted' : null),
      settle: () => {
        if (preparing === write) preparing = null;
      },
    };
    preparing = write;
    return write;
  };

  /** The card for sign-out: not a business write, so no server switch. A turn that was already stopped gets no card (nothing would be left to end it). */
  const confirmSession = (text, rows, label) =>
    new Promise((resolve) => {
      if (turn?.signal.aborted) return resolve('aborted');
      ask(
        text,
        () => resolve(true),
        rows,
        (why) => resolve(why ?? 'cancelled'),
        label,
      );
    });
  // ---- WP-T3b C3/C4: a customer or a payment is written only through the server's proposal and approval ----
  const proposals = createProposalClient();
  const MAX_CARD_LIFE = 10 * 60_000; // the server's proposal lifetime; the server's clock decides, this only ends the card
  /** G22: chat writes are on AND the server says they go through approval. Asked every time; any doubt, or any failure, is no. */
  const approvalAllowed = async () => {
    try {
      const c = await api('GET', '/assistant/capabilities');
      return c?.chatWrites === true && c?.approvalRequired === true;
    } catch {
      return false;
    }
  };
  /** The card of a server proposal: the server's rows, and it ends when the proposal's time does. */
  const confirmProposal = (text, rows, label, expiresAt) => {
    const before = confirmations.pendingId();
    const said = confirmSession(text, rows, label); // makes the card at once, unless the turn was stopped
    const id = confirmations.pendingId();
    if (!id || id === before) return said;
    // For display only: the server decides expiry. It has only just made this proposal, so a time already past means this browser's clock is ahead.
    const left = Date.parse(expiresAt) - Date.now();
    const life = left > 0 ? Math.min(left, MAX_CARD_LIFE) : MAX_CARD_LIFE;
    const timer = setTimeout(() => confirmations.invalidate('expired', id).forEach((x) => retire(x, 'expired')), life);
    return said.finally(() => clearTimeout(timer));
  };
  // WP-T3b C5: the state of writes in this panel
  let saving = false; // a write was confirmed and its result is not in yet: it cannot be cancelled, and no other is started meanwhile
  const writeTurns = new WeakSet(); // turns that asked for a write: they are never run again by the typed rules
  const unknownTurns = new WeakSet(); // turns whose write ended unknown: they make no further proposal
  // Best effort only: while a confirmed write has no result yet, ask the browser to warn before the page is left. It cannot stop a crash or a forced close, and it recovers nothing.
  const warnLeave = (e) => {
    e.preventDefault();
    e.returnValue = '';
  };
  const SAID = {
    'customer.create': { done: 'Saved: the customer was added.', failed: 'The customer was not added.' },
    'receipt.create': { done: 'Saved: the payment was recorded.', failed: 'The payment was not recorded.' },
  };
  /** Both ways of asking for a write (the model's tool and the typed command) end up here. `shown` is told when the card is on screen. */
  const propose = async (action, origin, args, card, shown) => {
    const own = turn;
    if (own) writeTurns.add(own);
    if (own && unknownTurns.has(own)) return { status: 'unknown', message: UNKNOWN_MESSAGE[action] };
    if (saving) return { status: 'failed', message: 'The last one is still being saved. Wait for its result, then ask again.' };
    let confirmed = false;
    let out;
    try {
      out = await writeByProposal({
        client: proposals,
        action,
        origin,
        args,
        write: prepareWrite(), // before the first wait
        allowed: approvalAllowed,
        confirm: (rows, expiresAt) => {
          const said = confirmProposal(card.title, rows, card.label, expiresAt);
          void said.then((v) => {
            if (v !== true) return;
            confirmed = saving = true;
            globalThis.addEventListener?.('beforeunload', warnLeave);
          });
          shown?.();
          return said;
        },
      });
    } finally {
      if (confirmed) {
        saving = false;
        globalThis.removeEventListener?.('beforeunload', warnLeave);
      }
    }
    // said by the panel itself, not left to the model's wording: it may be stopped, fail or say something else
    if (confirmed && origin === 'model' && out.status === 'done') bot({ text: SAID[action].done });
    if (confirmed && origin === 'model' && out.status === 'failed') bot({ text: `${SAID[action].failed} ${out.message}`, kind: 'warn' });
    if (out.status === 'unknown') {
      if (own) unknownTurns.add(own);
      bot({ text: out.message, kind: 'warn' });
    }
    if (out.status === 'signin') bot({ text: SIGN_IN_MESSAGE, kind: 'warn', link: { label: 'Sign in again', run: () => void login({ fresh: true }) } });
    return out;
  };
  /** A typed command: its turn is over once the card is on screen (or there will be none); the decision is reported when it is made. */
  const typedWrite = (action, args, card, report) =>
    new Promise((shown) => {
      propose(action, 'typed', args, card, shown)
        .then(report)
        .catch((e) => bot({ text: `That did not work: ${e.message}`, kind: 'err' }))
        .finally(shown);
    });
  let personWords = ''; // what the person typed or said in the request being answered (not the model's text, not tool results)
  const writes = {
    words: () => personWords,
    addCustomer: (args, card) => propose('customer.create', 'model', args, card),
    recordPayment: (args, card) => propose('receipt.create', 'model', args, card),
  };
  const tools = makeTools(ctx, writes, confirmSession, prepareWrite);

  // ---- tasks ----
  const need = (perm, what) => {
    if (can(perm)) return true;
    bot({ text: `Your role does not allow ${what}.`, kind: 'warn' });
    return false;
  };
  const route = (path) => ctx.routes.find((r) => r.path === path);
  const customerByName = async (name) => {
    const r = await api('GET', `/customers${qs({ q: name, status: 'ACTIVE', limit: 6 })}`);
    return r.items ?? [];
  };
  /** Exactly one customer for a spoken name, or null after telling the person what to do. */
  const oneCustomer = async (name) => {
    const found = await customerByName(name);
    if (!found.length) {
      bot({ text: `I could not find a customer named "${name}".`, kind: 'warn' });
      return null;
    }
    const exact = found.filter((c) => c.name.toLowerCase() === name.toLowerCase());
    const pick = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : null;
    if (!pick) {
      bot({
        text: `${found.length} customers match "${name}". Say the full name or the mobile number.`,
        rows: found.map((c) => [c.name, `${c.mobile ?? ''} ${c.village ?? ''}`.trim()]),
        kind: 'warn',
      });
      return null;
    }
    return pick;
  };

  const skills = {
    help: () => bot({ text: 'I can do these. Type or speak them.', rows: HELP.map((x) => [x, '']) }),
    greet: () => bot({ text: 'Hello! Tell me what to do - for example "today\'s sales" or "add customer". Say "help" for the list.' }),
    unknown: (c) => bot({ text: `I did not understand "${c.text}". Say "help" to see what I can do.`, kind: 'warn' }),
    // Words never confirm (WP-I17). A reply-like message reaches here only when nothing is waiting; while something waits, submit() answers it with a hint.
    reply: () => bot({ text: 'There is nothing waiting for a yes.' }),
    cancel: () => bot({ text: 'Okay.' }),
    navigate: (c) => {
      const r = route(c.path);
      if (!r) return bot({ text: `You do not have the ${c.path.replace('-', ' ')} screen.`, kind: 'warn' });
      ctx.go(r);
      bot({ text: `Opening ${r.label}.` });
    },
    theme: (c) => {
      ctx.applyTheme(c.theme);
      bot({ text: `${c.theme === 'dark' ? 'Dark' : 'Light'} mode is on.` });
    },
    language: (c) => {
      bot({ text: `Switching the screens to ${LANG_NAME[c.lang] ?? c.lang}.` });
      setTimeout(() => ctx.setLanguage(c.lang), 400);
    },
    hide_header: () => (ctx.toggleHeader(true), bot({ text: 'The header is hidden. Say "show header" to bring it back.' })),
    show_header: () => (ctx.toggleHeader(false), bot({ text: 'The header is back.' })),
    logout: () =>
      ask(
        'Sign out now?',
        async () => {
          bot({ text: 'Signing you out.' });
          setTimeout(() => ctx.logout(), 500);
        },
        [],
        undefined,
        'Sign out',
      ),

    sales: async (c) => {
      if (!need('sales.view', 'viewing sales')) return;
      const spans = { today: [0, 0, 'Today'], yesterday: [1, 1, 'Yesterday'], week: [6, 0, 'In the last 7 days'], month: [29, 0, 'In the last 30 days'] };
      const [from, to, label] = spans[c.range];
      const r = await api('GET', `/reports/sales-register?from=${day(ago(from))}&to=${day(ago(to))}`);
      const rows = (r.rows ?? []).filter((x) => !x.status || x.status === 'FINALIZED');
      const total = rows.reduce((a, x) => a + num(x.total), 0);
      const credit = rows.reduce((a, x) => a + Math.min(num(x.creditAmount), num(x.total)), 0);
      bot({
        text: rows.length ? `${label}: ${rows.length} bill${rows.length === 1 ? '' : 's'}, total ${inr(total)}.` : `${label}: no sales yet.`,
        rows: rows.length
          ? [
              ['Bills', String(rows.length)],
              ['Total sales', inr(total)],
              ['On credit', inr(credit)],
              ['Average bill', inr(total / rows.length)],
            ]
          : [],
        link: route('sales') ? { label: 'Open sales', run: () => ctx.go(route('sales')) } : null,
      });
    },

    stock: async (c) => {
      if (!need('inventory.view', 'viewing stock')) return;
      let r = await api('GET', `/inventory/stock${qs({ q: c.product, limit: 200 })}`);
      let items = r.items ?? [];
      if (!items.length && c.product.includes(' ')) {
        r = await api('GET', `/inventory/stock${qs({ q: c.product.split(' ')[0], limit: 200 })}`);
        items = r.items ?? [];
      }
      if (!items.length) return bot({ text: `No product matches "${c.product}".`, kind: 'warn' });
      const by = new Map();
      for (const x of items) {
        const k = x.skuCode;
        const e = by.get(k) ?? { name: x.skuName, onHand: 0, available: 0 };
        e.onHand += num(x.onHand);
        e.available += num(x.available);
        by.set(k, e);
      }
      const list = [...by.values()];
      bot({
        text:
          list.length === 1 ? `${list[0].name}: ${list[0].available} available (${list[0].onHand} on hand).` : `${list.length} products match "${c.product}".`,
        rows: list.map((e) => [e.name, `${e.available} available / ${e.onHand} on hand`]),
        link: route('inventory') ? { label: 'Open stock', run: () => ctx.go(route('inventory')) } : null,
      });
    },

    low_stock: async () => {
      if (!need('inventory.view', 'viewing stock')) return;
      const r = await api('GET', '/alerts?type=LOW_STOCK&status=OPEN&limit=100');
      const items = r.items ?? [];
      bot({
        text: items.length
          ? `${r.total ?? items.length} product${items.length === 1 ? ' is' : 's are'} below the reorder level.`
          : 'No product is below its reorder level.',
        rows: items.map((a) => [a.skuName ?? a.skuCode ?? 'Product', `${num(a.qty)} left (reorder at ${num(a.threshold)})`]),
        link: items.length && route('inventory') ? { label: 'Open stock', run: () => ctx.go(route('inventory')) } : null,
      });
    },

    expiring: async (c) => {
      if (!need('inventory.view', 'viewing stock')) return;
      const r = await api('GET', `/inventory/batches?expiringWithinDays=${c.days}&limit=200`);
      const items = (r.items ?? []).filter((b) => num(b.onHand) > 0);
      const risk = items.reduce((a, b) => a + num(b.valueAtRisk), 0);
      bot({
        text: items.length
          ? `${items.length} batch${items.length === 1 ? '' : 'es'} expire within ${c.days} days. ${inr(risk)} of stock is at risk.`
          : `Nothing expires within ${c.days} days.`,
        rows: items.slice(0, 8).map((b) => [`${b.skuName ?? b.skuCode} (${b.batchNo ?? '-'})`, `${num(b.onHand)} left, ${b.daysToExpiry ?? '?'} days`]),
        link: items.length && route('inventory') ? { label: 'Open stock', run: () => ctx.go(route('inventory')) } : null,
      });
    },

    dues: async () => {
      if (!need('reports.receivables', 'viewing customer dues')) return;
      const r = await api('GET', `/reports/receivables/aging?asOn=${day(new Date())}`);
      // a row with only an advance on account owes nothing (the same count as Home and Collections)
      const rows = (r.rows ?? []).filter((x) => num(x.total) > 0);
      const total = Object.values(r.totals ?? {}).reduce((a, v) => a + num(v), 0);
      const top = [...rows].sort((a, b) => num(b.total) - num(a.total)).slice(0, 6);
      bot({
        text: rows.length ? `Customers owe ${inr(total)} in all, across ${rows.length} customer${rows.length === 1 ? '' : 's'}.` : 'No customer owes anything.',
        rows: top.map((x) => [x.customerName, inr(x.total)]),
        link: route('collections') ? { label: 'Open collections', run: () => ctx.go(route('collections')) } : null,
      });
    },

    customer_dues: async (c) => {
      if (!need('customer.view', 'viewing customers')) return;
      const cust = await oneCustomer(c.customer);
      if (!cust) return;
      const r = await api('GET', `/reports/receivables/aging?asOn=${day(new Date())}`);
      const row = (r.rows ?? []).find((x) => x.customerId === cust.id || x.customerName === cust.name);
      bot({
        text: row ? `${cust.name} owes ${inr(row.total)}.` : `${cust.name} has no dues.`,
        rows: row
          ? Object.entries(row.buckets ?? {})
              .filter(([, v]) => num(v))
              .map(([k, v]) => [k.replace('_', ' '), inr(v)])
          : [],
        link: { label: `Open ${cust.name}`, run: () => ctx.openCustomer(cust.id) },
      });
    },

    find_customer: async (c) => {
      if (!need('customer.view', 'viewing customers')) return;
      const found = await customerByName(c.customer);
      if (!found.length) return bot({ text: `No customer matches "${c.customer}".`, kind: 'warn' });
      if (found.length === 1) {
        ctx.openCustomer(found[0].id);
        return bot({ text: `Opening ${found[0].name}.` });
      }
      bot({
        text: `${found.length} customers match "${c.customer}".`,
        rows: found.map((x) => [x.name, `${x.mobile ?? ''} ${x.village ?? ''}`.trim()]),
        link: { label: 'Open the list', run: () => ctx.go(route('customers')) },
      });
    },

    add_customer: async (c) => {
      if (!need('customer.create', 'adding customers')) return;
      const miss = [];
      if (!c.name) miss.push('the name');
      if (!c.mobile) miss.push('a 10-digit mobile number starting 6-9');
      if (miss.length)
        return bot({
          text: `To add a customer I also need ${miss.join(' and ')}. Try: "add customer Ramesh Patil mobile 9876543210 village Wadgaon".`,
          kind: 'warn',
        });
      const args = { name: c.name, mobile: c.mobile, ...(c.village ? { village: c.village } : {}) };
      await typedWrite('customer.create', args, { title: `Add customer ${c.name}?`, label: 'Add customer' }, (out) => {
        if (out.status === 'blocked') return bot({ text: SWITCHED_OFF, kind: 'warn' });
        if (out.status === 'failed') return bot({ text: `The customer was not added. ${out.message}`, kind: 'warn' });
        if (out.status !== 'done') return; // the card says why it ended; an unknown outcome was already said
        bot({ text: `Done. ${c.name} is added as a customer.`, link: { label: `Open ${c.name}`, run: () => ctx.openCustomer(out.ref) } });
        toast(`Customer ${c.name} added.`);
      });
    },

    receive_payment: async (c) => {
      if (!need('receipt.create', 'recording payments')) return;
      const write = prepareWrite(); // covers the reads below too: the card comes only after all of them
      const on = await approvalAllowed();
      if (write.ended()) return;
      if (!on) return bot({ text: SWITCHED_OFF, kind: 'warn' });
      if (!c.customer) return bot({ text: 'Whose payment? Try: "received 500 from Ramesh in cash".', kind: 'warn' });
      const cust = await oneCustomer(c.customer);
      if (write.ended() || !cust) return;
      // The branch is resolved BEFORE the card so the card shows exactly what will be sent.
      const branches = (await api('GET', '/branches')).items?.filter((b) => b.status === 'ACTIVE') ?? [];
      if (write.ended()) return;
      write.settle();
      if (!branches.length) return bot({ text: 'There is no active branch to record the payment against.', kind: 'warn' });
      const { branch } = pickBranch(branches, c.branch);
      if (!branch)
        return bot({
          text: `${c.branch ? `"${c.branch}" does not match one branch. ` : ''}Which branch? Say it again with the branch at the end, for example: "received ${c.amount} from ${cust.name} in cash branch ${branches[0].name}".`,
          rows: branches.map((b) => [b.name, b.code ?? '']),
          kind: 'warn',
        });
      const args = { customerId: cust.id, branchId: branch.id, modeCode: c.mode, amount: c.amount };
      const card = { title: `Record ${inr(c.amount)} ${c.mode} received from ${cust.name}?`, label: `Record ${inr(c.amount)}` };
      await typedWrite('receipt.create', args, card, (out) => {
        if (out.status === 'blocked') return bot({ text: SWITCHED_OFF, kind: 'warn' });
        if (out.status === 'failed') return bot({ text: `The payment was not recorded. ${out.message}`, kind: 'warn' });
        if (out.status !== 'done') return; // the card says why it ended; sign-in and unknown outcomes were already said
        bot({ text: `Done. ${inr(c.amount)} from ${cust.name} is recorded and applied to the oldest dues first.` });
        toast('Receipt recorded.');
      });
    },
  };

  // ---- the AI model ----
  let ai = null; // null = not tried yet, true = the model answers, false = no AI key on the server (the built-in rules answer)
  let noted = false;
  let history = []; // the conversation in the model's format (text, tool calls, tool results)
  let busy = false;
  let typing = null; // the three-dots bubble shown while the answer is awaited
  let turn = null; // AbortController of the question being answered: barge-in aborts it
  const queue = [];
  const trim = () => {
    history = keepTurns(history); // the last 8 requests, each with its tool calls: enough for "now only those under 2000"
  };
  /**
   * One turn with the model. The answer is streamed: the words appear in a preview bubble as they are written (UC-249), and the final `done` event is the answer that is kept. The preview is
   * hidden from screen readers (the log would read out every few letters) and is replaced by the normal reply when the turn ends; a turn that ends in a tool call shows no preview text.
   * If the server cannot stream (an older server, a proxy that holds the stream back), the same turn is asked again the old way.
   */
  async function askModel(body) {
    let preview = null;
    let said = '';
    let answer = null;
    const drop = () => {
      preview?.remove();
      preview = null;
    };
    try {
      await apiStream('/assistant/chat/stream', {
        body,
        signal: turn?.signal,
        onEvent(name, data) {
          if (name === 'text' && typeof data.text === 'string') {
            said += data.text;
            if (!preview) {
              typing?.remove();
              preview = h('div', { class: 'ai-msg bot live', 'aria-hidden': 'true' }, h('div', {}, ''));
              log.append(preview);
            }
            preview.firstChild.textContent = said;
            scroll();
          } else if (name === 'done') answer = data;
        },
      });
    } catch (e) {
      drop();
      if (answer === null && !said && !e.streamed && (e.status === 404 || e.status === 405 || e.notStream)) return api('POST', '/assistant/chat', { body });
      throw e;
    }
    drop();
    if (answer === null) throw new Error('the answer was cut short');
    return answer;
  }
  /** One question to the model, following its tool calls until it has an answer. Throws when the service is not available (the caller then uses the rules). */
  async function think(q) {
    const mark = history.length;
    history.push({ role: 'user', content: q });
    try {
      for (let step = 0; step < 8; step++) {
        if (turn?.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
        const r = await askModel({ messages: history, today: day(new Date()), lang: getLang() });
        if (!r.content.length) {
          bot({ text: 'I have nothing to add. Please ask again.', kind: 'warn' });
          return;
        }
        history.push({ role: 'assistant', content: r.content });
        const text = r.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
          .trim();
        const uses = r.content.filter((b) => b.type === 'tool_use');
        if (!uses.length) {
          bot({ text: text || 'Done.' });
          trim();
          return;
        }
        const results = [];
        for (const u of uses) {
          try {
            results.push({ type: 'tool_result', tool_use_id: u.id, content: String(await tools[u.name](u.input ?? {})) });
          } catch (e) {
            results.push({ type: 'tool_result', tool_use_id: u.id, content: `Error: ${e.message}`, is_error: true });
          }
        }
        history.push({ role: 'user', content: results });
      }
      history.length = mark;
      bot({ text: 'That needed too many steps. Please ask in a simpler way.', kind: 'warn' });
    } catch (e) {
      history.length = mark;
      throw e;
    }
  }

  async function handle(q) {
    busy = true;
    personWords = q;
    turn = new AbortController();
    voiceState.set('thinking');
    status.textContent = 'Working...';
    typing = h('div', { class: 'ai-msg bot typing', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
    log.append(typing);
    scroll();
    try {
      if (ai !== false) {
        try {
          await think(q);
          ai = true;
          return;
        } catch (e) {
          if (e.status === 429 || e?.name === 'AbortError' || turn?.signal.aborted) throw e; // rate limit, or the person spoke over it
          if (e.status === 503) ai = false;
          // WP-T3b C5: running the same sentence through the typed rules would make a second proposal for a write already asked for
          if (writeTurns.has(turn)) return void bot({ text: 'The AI service stopped answering. I have not run your request again.', kind: 'warn' });
          if (!noted) {
            noted = true;
            bot({
              text:
                e.status === 503
                  ? 'The AI brain is not switched on for this server (it needs ANTHROPIC_API_KEY), so I understand only the basic commands. Say "help" to see them.'
                  : 'The AI service is not reachable right now, so I will use the basic commands.',
              kind: 'warn',
            });
          }
        }
      }
      const cmd = parseCommand(q, ctx.routes);
      await (skills[cmd.intent] ?? skills.unknown)(cmd);
    } catch (e) {
      if (e?.name === 'AbortError' || turn?.signal.aborted) return void cycleTimer.cancel(); // the person spoke over it: nothing to report
      bot({ text: `That did not work: ${e.message}`, kind: 'err' });
    } finally {
      busy = false;
      typing?.remove();
      typing = null;
      turn = null;
      voiceState.settle();
      status.textContent = '';
      heard = false;
      if (queue.length) handle(queue.shift());
    }
  }

  async function submit(text) {
    const q = String(text ?? input.value).trim();
    if (!q) return;
    input.value = '';
    user(q);
    // While a confirmation is waiting (WP-I17): words never confirm. An exact negative cancels it; a message that only sounds like a yes or no is answered with a hint and does nothing; anything
    // else is a normal request and the confirmation stays waiting (it is never confirmed, cancelled or replaced by it).
    const waiting = confirmations.pendingId();
    // WP-T3b C5: after Confirm the write is on its way: "cancel" must not seem to have stopped it
    if (saving && classifyReply(q) === 'negative') {
      bot({ text: 'That was already confirmed and sent, so I cannot cancel it. I will tell you the result.', kind: 'warn' });
      if (!waiting) return;
    }
    // WP-T3b C1: the same exact negative also cancels a write that is still being checked, so its card never appears.
    if (preparing && !preparing.ended() && classifyReply(q) === 'negative') {
      preparing.cancel();
      preparing = null;
      if (!waiting) return void bot({ text: END_NOTE.cancelled });
    }
    if (waiting) {
      const kind = classifyReply(q);
      if (kind === 'negative') return void cancelCard(waiting);
      if (kind === 'reply')
        return void bot({ text: 'To confirm, use the Confirm button on the card. To cancel, say cancel or use the Cancel button.', kind: 'warn' });
      if (busy) bot({ text: 'A request is waiting for your decision. I will answer after you confirm or cancel it.' });
    }
    if (busy) return void queue.push(q);
    await handle(q);
  }

  // ---- voice ----
  function listen() {
    if (!Recognition || listening) return;
    rec = new Recognition();
    rec.lang = SPEECH_TAG[getLang()] ?? 'en-IN';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onstart = () => {
      listening = true;
      voiceState.set('listening');
      mic.classList.add('on');
      status.textContent = 'Listening...';
    };
    rec.onresult = (e) => {
      let finalText = '';
      let interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      input.value = (finalText || interim).trim();
      caption(input.value); // live words above the orb while the person is still speaking
      if (finalText) {
        heard = true;
        cycleTimer.heard();
        submit(finalText);
      }
    };
    rec.onerror = (e) => {
      const why = {
        'not-allowed': 'Microphone access was blocked. Allow it in the browser address bar.',
        'no-speech': 'I did not hear anything.',
        'audio-capture': 'No microphone was found.',
        network: 'Voice input needs an internet connection.',
      };
      status.textContent = why[e.error] ?? `Voice input stopped (${e.error}).`;
    };
    rec.onend = () => {
      listening = false;
      if (voiceState.status === 'listening') voiceState.set('idle');
      mic.classList.remove('on');
      if (status.textContent === 'Listening...') status.textContent = '';
    };
    try {
      bargeIn({ synth, turn, state: voiceState }); // speaking over the assistant stops it and drops the answer being fetched
      rec.start();
    } catch {
      listening = false;
    }
  }
  mic.addEventListener('click', () => {
    unlockAudio({ synth, Utterance: window.SpeechSynthesisUtterance, AudioContextCtor: window.AudioContext ?? window.webkitAudioContext }); // must happen inside the tap (iOS)
    if (listening) rec?.stop();
    else listen();
  });
  speaker.addEventListener('click', () => {
    speakOn = !speakOn;
    speaker.setAttribute('aria-pressed', String(speakOn));
    speaker.replaceChildren(ico(speakOn ? 'volume' : 'volume-off'));
    if (!speakOn) bargeIn({ synth, state: voiceState, toListening: false });
  });

  // ---- the farmer avatar and AR mode: loaded only when the assistant first does something, or AR mode is switched on ----
  let orbReady = null;
  const loadOrb = () =>
    (orbReady ??= import('./assistant-avatar.js')
      .then((m) =>
        m.mountAvatar({
          voice: voiceState,
          onTap: () => (voiceState.status === 'speaking' || voiceState.status === 'thinking' ? bargeIn({ synth, turn, state: voiceState }) : open(true)),
        }),
      )
      .catch(() => null));
  document.addEventListener('agro360:assistant-status', () => void loadOrb(), { once: true });
  arBtn.addEventListener('click', async () => {
    const orb = await loadOrb();
    if (!orb) {
      status.textContent = 'The assistant view could not start in this browser.';
      return;
    }
    const r = await orb.setAr(arBtn.getAttribute('aria-pressed') !== 'true');
    arBtn.setAttribute('aria-pressed', String(r === 'on'));
    if (r === 'denied')
      status.textContent =
        permissionNotice('camera', await permissionState(navigator, 'camera')) ?? 'The camera could not be opened. Allow it in the address bar to use AR mode.';
    else if (r === 'unsupported') status.textContent = 'This browser cannot use the camera.';
  });

  // ---- open / close ----
  let greeted = false;
  const open = (on = true) => {
    panel.hidden = !on;
    fab.classList.toggle('hidden', on);
    if (on) {
      if (!greeted) {
        greeted = true;
        bot({ text: `Hi ${ctx.who}! Tell me what to do, by typing or with the mic. Say "help" to see what I can do.` });
        for (const n of readiness(browserFacts(window)))
          log.append(h('div', { class: `ai-msg bot ${n.level === 'warn' ? 'warn' : ''}` }, h('div', {}, n.text)));
      }
      input.focus();
    } else {
      confirmations.invalidate('closed').forEach((id) => retire(id, 'closed')); // closing the panel cancels a waiting confirmation
      rec?.stop();
      bargeIn({ synth, turn, state: voiceState, toListening: false });
    }
  };
  fab.addEventListener('click', () => open(true));
  close.addEventListener('click', () => open(false));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      open(panel.hidden);
    } else if (e.key === 'Escape' && !panel.hidden && document.activeElement === input) open(false);
  });
  return { open };
}
