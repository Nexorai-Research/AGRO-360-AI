// The AI assistant: a chat panel (bottom right, Ctrl+J) that does tasks from typed or spoken commands, in any language the person uses.
// - Thinking: the server (POST /assistant/chat) asks the Claude model what to do next; the model answers in text or asks for a tool. If no AI key is set up on the server,
//   or the service cannot be reached, the built-in rules (assistant-nlu.js) answer instead, so the panel always works.
// - Doing: the tools (assistant-tools.js) run here in the browser through the normal API with the person's own sign-in, so the server's permission checks and audit trail
//   apply exactly as on the screens. A task that changes data (a new customer, a payment, sign-out) is read back and only runs after a Yes (button, typed or spoken).
// - Voice: speech recognition for input, speech synthesis for the reply, in the language chosen for the screens (or the script of the reply) where the browser has a voice.
import { api, apiStream, qs } from './api.js';
import { h, toast } from './ui.js';
import { ico } from './icons.js';
import { getLang, t } from './i18n.js';
import { parseCommand, SPEECH_TAG, LANGUAGE_WORDS } from './assistant-nlu.js';
import { makeTools } from './assistant-tools.js';
import { createVoiceMode } from './voice-mode.js';
import { parseConfirm } from './voice-core.js';
import { createNativeWake, nativeWakePlugin } from './native-wake.js';
import { autoSendOk, takeLink } from './voice-link.js';
import { briefingPaths, buildBriefing } from './assistant-briefing.js';
import { SPEEDS, clampRate, loadVoicePrefs, saveVoicePrefs, pickVoice, voicesFor, VERBOSITY, verbosityFrom, verbosityBody } from './assistant-voice-prefs.js';
import { titleFrom, mergePages, rebuildHistory, nextCursor, whenLabel, newMsgId } from './assistant-history.js';

const HOLD_MS = 400; // a press on the mic held this long is push-to-talk; a shorter one is the normal click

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
  let heard = false; // the last command was spoken: then the reply is spoken too, and a yes/no question is listened for
  let pending = null; // { ask, run } waiting for Yes / No
  let nextViaLink = false; // the next submitted text came from an opened link (a phone shortcut), not from the person at the keyboard
  let fromLink = false; // the turn being answered came from a link: the server then refuses any command tool for it
  let rec = null;
  let listening = false;
  let lastState = 'off';

  // A short two-tone earcon when the microphone opens (rising) and closes (falling); WebAudio only (no audio files), silent when replies are muted, created on a person's gesture, failures ignored.
  let audio = null;
  const unlockAudio = () => {
    try {
      if (!audio) {
        const AC = window.AudioContext ?? window.webkitAudioContext;
        if (AC) audio = new AC();
      }
      if (audio?.state === 'suspended') audio.resume?.().catch?.(() => {});
    } catch {
      audio = null;
    }
  };
  const chime = (up) => {
    try {
      if (!speakOn || !audio || audio.state !== 'running') return;
      const [a, b] = up ? [660, 880] : [440, 330];
      const t0 = audio.currentTime;
      [a, b].forEach((f, i) => {
        const osc = audio.createOscillator();
        const g = audio.createGain();
        osc.type = 'sine';
        osc.frequency.value = f;
        const s = t0 + i * 0.11;
        g.gain.setValueAtTime(0.0001, s);
        g.gain.exponentialRampToValueAtTime(0.12, s + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, s + 0.1);
        osc.connect(g);
        g.connect(audio.destination);
        osc.start(s);
        osc.stop(s + 0.11);
      });
    } catch {
      /* a failed chime is not worth reporting */
    }
  };
  // Saved conversations: created on the first model turn; any unexpected answer from that API switches saving off for the session (the assistant then works as before).
  let convId = null;
  let persist = true;

  // The person's voice and speed (saved on this device). The voice list is read at each use: browsers fill it in late and tell us with `voiceschanged`.
  const chosenVoice = (tag) => {
    try {
      return pickVoice(synth?.getVoices?.() ?? [], tag, loadVoicePrefs().name);
    } catch {
      return null;
    }
  };
  const chosenRate = () => loadVoicePrefs().rate;
  const HF_KEY = 'agro360.voice.hf'; // sessionStorage: hands-free was on in this tab, so a repaint (language switch) switches it on again
  const hfFlag = (on) => {
    try {
      if (on) sessionStorage.setItem(HF_KEY, '1');
      else sessionStorage.removeItem(HF_KEY);
    } catch {
      /* blocked storage: no memory across a repaint */
    }
  };

  const voice = createVoiceMode({
    pickVoice: chosenVoice,
    rate: chosenRate,
    Recognition,
    synth,
    SpeechUtterance: window.SpeechSynthesisUtterance,
    getLang,
    tag: (l) => SPEECH_TAG[l] ?? 'en-IN',
    speechTag,
    onSubmit: (text) => {
      open(true);
      heard = true;
      submit(text);
    },
    onConfirm: (yes) => {
      heard = false; // the strict spoken check already happened in the voice mode; the card is answered like its button
      submit(yes ? 'yes' : 'no');
    },
    onActivity: () => window.dispatchEvent(new Event('pointerdown')), // speaking counts as activity: it must not be signed out after 30 quiet minutes
    onState: (state, info) => {
      const was = lastState;
      const changed = state !== was;
      lastState = state;
      if (state === 'listening' && was !== 'listening') chime(true);
      else if (was === 'listening' && state !== 'listening') chime(false);
      handsFree.setAttribute('aria-pressed', String(state !== 'off'));
      handsFree.classList.toggle('on', state !== 'off');
      handsFree.dataset.state = state;
      const label = {
        waiting: 'Waiting for "Hey Agro"...',
        listening: 'Listening...',
        thinking: 'Working...',
        speaking: 'Speaking... (Esc or the mic to interrupt)',
        confirming: 'Say yes or no...',
      }[state];
      if (info?.error) status.textContent = info.error;
      else if (label && changed) status.textContent = label;
      else if (state === 'off' && /Hey Agro|Listening|Speaking|Say yes/.test(status.textContent)) status.textContent = '';
    },
  });
  const mic = h(
    'button',
    {
      type: 'button',
      class: 'ai-mic ai-hf-hold',
      'aria-label': Recognition ? 'Speak a command (hold to talk, or hold Alt+V)' : 'Speak a command',
      title: Recognition ? 'Speak a command. Hold this button, or hold Alt+V, to talk and let go to send' : 'Voice input needs Chrome or Edge',
    },
    ico('mic'),
  );
  const speaker = h(
    'button',
    { type: 'button', class: 'ai-icon-btn', 'aria-label': 'Read replies aloud', 'aria-pressed': 'true', title: 'Read replies aloud' },
    ico('volume'),
  );
  const handsFree = h(
    'button',
    {
      type: 'button',
      class: 'ai-icon-btn ai-hf',
      'aria-label': 'Hands-free voice: say Hey Agro',
      'aria-pressed': 'false',
      title: Recognition ? 'Hands-free voice: say Hey Agro (needs this tab open)' : 'Hands-free voice needs Chrome or Edge',
    },
    ico('mic'),
  );
  const histBtn = h(
    'button',
    { type: 'button', class: 'ai-icon-btn', 'aria-label': 'Past conversations', 'aria-expanded': 'false', title: 'Past conversations' },
    ico('clipboard'),
  );
  const histBox = h('div', { class: 'ai-hist-box', hidden: true, role: 'region', 'aria-label': 'Past conversations' });
  const vpBtn = h(
    'button',
    {
      type: 'button',
      class: 'ai-icon-btn ai-vp-btn',
      'aria-label': 'Voice and reply settings',
      'aria-expanded': 'false',
      'aria-controls': 'ai-vp-box',
      title: 'Voice and reply settings',
    },
    ico('sliders'),
  );
  const vpBox = h('div', { class: 'ai-vp-box', id: 'ai-vp-box', hidden: true, role: 'group', 'aria-label': 'Voice and reply settings' });
  const close = h('button', { type: 'button', class: 'ai-icon-btn', 'aria-label': 'Close the assistant', title: 'Close' }, ico('x'));
  const send = h('button', { type: 'submit', class: 'ai-send', 'aria-label': 'Send', title: 'Send' }, ico('send'));
  const status = h('div', { class: 'ai-status', 'aria-live': 'polite' });
  const form = h('form', { class: 'ai-form' }, mic, input, send);
  const chips = h('div', { class: 'ai-chips' });
  // The suggestions follow the screen the person is on (same commands as before, most relevant first).
  const CHIPS = ["Today's sales", 'Low stock', 'Who owes me money', 'Expiring soon', 'Help'];
  const chipsFor = (hash) => {
    const first = /inventory|products|purchase/.test(hash)
      ? ['Low stock', 'Expiring soon']
      : /customers|collections|credit/.test(hash)
        ? ['Who owes me money']
        : /sales|reports|home/.test(hash)
          ? ["Today's sales"]
          : [];
    return [...new Set([...first, ...CHIPS])];
  };
  const paintChips = () =>
    chips.replaceChildren(...chipsFor(location.hash).map((c) => h('button', { type: 'button', class: 'ai-chip', onClick: () => submit(c) }, c)));
  paintChips();
  window.addEventListener('hashchange', paintChips);
  const panel = h(
    'section',
    { class: 'ai-panel', role: 'dialog', 'aria-label': 'AI assistant', hidden: true },
    h(
      'header',
      { class: 'ai-head' },
      h('span', { class: 'ai-title' }, ico('sparkle'), h('b', {}, 'AGRO 360 Assistant')),
      h('span', { class: 'ai-tools' }, histBtn, vpBtn, handsFree, speaker, close),
    ),
    histBox,
    vpBox,
    log,
    status,
    chips,
    form,
  );
  const fab = h(
    'button',
    { type: 'button', class: 'ai-fab', 'aria-label': 'Open the AI assistant (Ctrl+J)', title: 'AI assistant (Ctrl+J)' },
    ico('sparkle'),
    h('span', {}, 'Ask AI'),
  );
  document.body.append(fab, panel);

  // ---- messages ----
  const scroll = () => (log.scrollTop = log.scrollHeight);
  // Android shell: the WebView has no speechSynthesis, so the reply is spoken by the phone's own text-to-speech (AgroWake plugin).
  const nativeTts = (() => {
    const p = nativeWakePlugin(window);
    return p?.speak ? p : null;
  })();
  const say = (text) => {
    if (voice.state() !== 'off') return; // hands-free mode speaks (in short pieces, microphone closed meanwhile)
    if (nativeTts && speakOn && heard) {
      const t = String(text).replace(/₹/g, 'rupees ').replace(/\s+/g, ' ');
      nativeTts.speak({ text: t, lang: speechTag(String(text)) }).catch(() => {});
      return;
    }
    if (!synth || !speakOn || !heard) return;
    synth.cancel();
    const viaVoice = heard;
    const u = new SpeechSynthesisUtterance(String(text).replace(/₹/g, 'rupees ').replace(/\s+/g, ' '));
    u.lang = speechTag(String(text));
    const v = chosenVoice(u.lang);
    if (v) u.voice = v;
    u.rate = chosenRate();
    u.onend = () => {
      if (pending && viaVoice) listen(); // a yes/no question asked by voice is answered by voice
    };
    synth.speak(u);
  };
  const user = (text) => {
    log.append(h('div', { class: 'ai-msg me' }, text));
    scroll();
  };
  /** A reply: `text` (also spoken), optional `rows` ([label, value] pairs), optional `link` ({label, run}). */
  const bot = ({ text, rows, link, kind, spoken }) => {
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
    say(spoken ?? text);
    voice.reply(spoken ?? text);
  };
  const ask = (text, run, rows, no) => {
    pending?.no?.(); // a second question replaces the first: the first is answered No, so nothing waits forever
    pending = { run, no, at: Date.now() };
    const box = h('div', { class: 'ai-msg bot ask' }, h('div', {}, text));
    if (rows?.length)
      box.append(
        h(
          'dl',
          { class: 'ai-rows' },
          rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
        ),
      );
    const yes = h('button', { type: 'button', class: 'btn primary small', onClick: () => submit('yes') }, 'Yes, do it');
    const noBtn = h('button', { type: 'button', class: 'btn small', onClick: () => submit('no') }, 'No');
    box.append(h('div', { class: 'ai-actions' }, yes, noBtn));
    log.append(box);
    scroll();
    say(`${text} Say yes or no.`);
    // what is read aloud includes the values that will be used, then the question
    voice.reply(`${text} ${(rows ?? []).map(([k, v]) => `${k}: ${v}.`).join(' ')} Say yes or no.`, true);
  };

  /** A Yes/No card for the AI's tools: resolves true on Yes, false on No (or when the person types something else). */
  const confirmAsk = (text, rows) =>
    new Promise((resolve) => {
      ask(
        text,
        () => resolve(true),
        rows,
        () => resolve(false),
      );
    });
  const tools = makeTools(ctx, confirmAsk);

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
    confirm: async () => {
      if (!pending) return bot({ text: 'There is nothing waiting for a yes.' });
      const p = pending;
      pending = null;
      await p.run();
    },
    cancel: () => {
      if (!pending) return bot({ text: 'Okay.' });
      const p = pending;
      pending = null;
      if (p.no) p.no();
      else bot({ text: 'Cancelled. Nothing was changed.' });
    },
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
      ask('Sign out now?', async () => {
        bot({ text: 'Signing you out.' });
        setTimeout(() => ctx.logout(), 500);
      }),

    briefing: async () => {
      const today = day(new Date());
      const results = {};
      await Promise.all(
        briefingPaths(today).map(async (b) => {
          if (!can(b.permission)) {
            results[b.key] = { error: { status: 403 } };
            return;
          }
          try {
            results[b.key] = await api('GET', b.path);
          } catch (e) {
            results[b.key] = { error: { status: e.status ?? 0 } };
          }
        }),
      );
      const b = buildBriefing(results, { today, name: ctx.who, lang: getLang(), hour: new Date().getHours() });
      bot({ text: b.text, spoken: b.spoken ?? b.text, rows: b.rows });
      if (b.missing?.length) bot({ text: `I could not get: ${b.missing.join(', ')}.`, kind: 'warn' });
    },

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
      const rows = r.rows ?? [];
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
      ask(
        `Add customer ${c.name}, mobile ${c.mobile}${c.village ? `, village ${c.village}` : ''}?`,
        async () => {
          const body = { name: c.name, mobile: c.mobile, ...(c.village ? { village: c.village } : {}) };
          const made = await api('POST', '/customers', { body });
          bot({ text: `Done. ${c.name} is added as a customer.`, link: made?.id ? { label: `Open ${c.name}`, run: () => ctx.openCustomer(made.id) } : null });
          toast(`Customer ${c.name} added.`);
        },
        [
          ['Name', c.name],
          ['Mobile', c.mobile],
          ['Village', c.village ?? '-'],
        ],
      );
    },

    receive_payment: async (c) => {
      if (!need('receipt.create', 'recording payments')) return;
      if (!c.customer) return bot({ text: 'Whose payment? Try: "received 500 from Ramesh in cash".', kind: 'warn' });
      const cust = await oneCustomer(c.customer);
      if (!cust) return;
      ask(
        `Record ${inr(c.amount)} ${c.mode} received from ${cust.name}?`,
        async () => {
          const branches = (await api('GET', '/branches')).items?.filter((b) => b.status === 'ACTIVE') ?? [];
          if (!branches.length) return bot({ text: 'There is no active branch to record the payment against.', kind: 'warn' });
          const body = { customerId: cust.id, branchId: branches[0].id, modeCode: c.mode, amount: c.amount, receiptDate: day(new Date()) };
          await api('POST', '/receipts', { body });
          bot({ text: `Done. ${inr(c.amount)} from ${cust.name} is recorded and applied to the oldest dues first.` });
          toast('Receipt recorded.');
        },
        [
          ['Customer', cust.name],
          ['Amount', inr(c.amount)],
          ['Mode', c.mode],
          ['Branch', 'the first active branch'],
        ],
      );
    },
  };

  // ---- the AI model ----
  let ai = null; // null = not tried yet, true = the model answers, false = no AI key on the server (the built-in rules answer)
  let noted = false;
  let history = []; // the conversation in the model's format (text, tool calls, tool results)
  let busy = false;
  const queue = [];
  const trim = () => {
    if (history.length <= 30) return;
    let i = history.length - 30;
    while (i < history.length && !(history[i].role === 'user' && typeof history[i].content === 'string')) i++;
    history = history.slice(i);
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
        onEvent(name, data) {
          if (name === 'text' && typeof data.text === 'string') {
            said += data.text;
            if (!preview) {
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
  /** The conversation this chat is saved in: made on the first model turn. Any refusal switches saving off for the session. */
  async function ensureConversation(first) {
    if (!persist) return null;
    if (convId) return convId;
    try {
      const c = await api('POST', '/assistant/conversations', { body: { title: titleFrom(first), language: getLang() } });
      if (typeof c?.id !== 'string') throw new Error('unexpected answer');
      convId = c.id;
      return convId;
    } catch {
      persist = false;
      return null;
    }
  }
  /** askModel with saving: if the server does not accept the conversation (not yours, not allowed), saving is dropped and the same turn is asked again without it. */
  async function askWithSave(body) {
    try {
      return await askModel(body);
    } catch (e) {
      if (!body.conversationId || (e.status !== 403 && e.status !== 404 && e.status !== 409)) throw e;
      persist = false;
      convId = null;
      const { conversationId: _c, clientMsgId: _m, ...plain } = body;
      return askModel(plain);
    }
  }
  /** One question to the model, following its tool calls until it has an answer. Throws when the service is not available (the caller then uses the rules). */
  async function think(q) {
    const mark = history.length;
    // text that arrived through an opened link is marked: the server never treats it as something the person typed (voice-link.js)
    history.push({ role: 'user', content: fromLink ? `[via link] ${q}` : q });
    try {
      for (let step = 0; step < 8; step++) {
        const id = await ensureConversation(q);
        const r = await askWithSave({
          messages: history,
          today: day(new Date()),
          lang: getLang(),
          ...(fromLink ? { origin: 'link' } : {}),
          ...(id ? { conversationId: id, clientMsgId: newMsgId() } : {}),
        });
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
    status.textContent = 'Working...';
    try {
      // The daily briefing is built from the data itself by assistant-briefing.js (figures, what is missing, how old): it never goes through the model, so nothing in it is invented.
      if (parseCommand(q, ctx.routes).intent === 'briefing') {
        await skills.briefing();
        return;
      }
      if (ai !== false) {
        try {
          await think(q);
          ai = true;
          return;
        } catch (e) {
          if (e.status === 429) throw e;
          if (e.status === 503) ai = false;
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
      bot({ text: `That did not work: ${e.message}`, kind: 'err' });
    } finally {
      busy = false;
      status.textContent = '';
      heard = false;
      if (queue.length) handle(queue.shift());
    }
  }

  async function submit(text) {
    const q = String(text ?? input.value).trim();
    if (!q) return;
    input.value = '';
    fromLink = nextViaLink;
    nextViaLink = false;
    user(q);
    // An answer to a question the assistant asked.
    if (pending) {
      let intent = parseCommand(q, ctx.routes).intent;
      if (heard) {
        // a spoken answer must be a short, clear yes or no and not too late; anything else asks again, a late one cancels (the buttons and typing are unchanged)
        const a = Date.now() - (pending.at ?? 0) > 60_000 ? 'no' : parseConfirm(q, getLang());
        if (a === 'unclear') return void bot({ text: 'Please say yes or no.' });
        intent = a === 'yes' ? 'confirm' : 'cancel';
      }
      if (intent === 'confirm' || intent === 'cancel') {
        try {
          await skills[intent]();
        } catch (e) {
          bot({ text: `That did not work: ${e.message}`, kind: 'err' });
        }
        return;
      }
      const p = pending; // anything else drops the question (counts as No) and is handled as a new request
      pending = null;
      p.no?.();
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
      chime(true);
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
      if (finalText) {
        heard = true;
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
      if (listening) chime(false);
      listening = false;
      mic.classList.remove('on');
      if (status.textContent === 'Listening...') status.textContent = '';
    };
    try {
      synth?.cancel();
      rec.start();
    } catch {
      listening = false;
    }
  }
  // Press and hold on the mic: talk while held, send on release. A press shorter than HOLD_MS is the ordinary click (toggle) below.
  let holdTimer = null;
  let holding = false;
  let swallowClick = false;
  const endHold = () => {
    clearTimeout(holdTimer);
    holdTimer = null;
    if (!holding) return;
    holding = false;
    swallowClick = true;
    rec?.stop();
  };
  mic.addEventListener('pointerdown', (e) => {
    unlockAudio();
    if (e.button !== undefined && e.button !== 0) return;
    if (!Recognition || voice.state() !== 'off' || listening) return;
    holdTimer = setTimeout(() => {
      holdTimer = null;
      holding = true;
      listen();
    }, HOLD_MS);
  });
  mic.addEventListener('pointerup', endHold);
  mic.addEventListener('pointercancel', endHold);
  mic.addEventListener('contextmenu', (e) => {
    if (holdTimer || holding) e.preventDefault();
  });
  mic.addEventListener('click', () => {
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    unlockAudio();
    if (voice.state() === 'speaking') return voice.bargeIn();
    if (listening) rec?.stop();
    else listen();
  });
  // Once a day, when hands-free is switched on, a short spoken hint about the briefing.
  const offerBriefing = () => {
    try {
      const k = 'agro360.voice.briefed';
      const today = day(new Date());
      if (localStorage.getItem(k) === today) return;
      localStorage.setItem(k, today);
      bot({ text: "Say briefing for today's summary." });
    } catch {
      /* storage may be blocked: no offer */
    }
  };
  // Android shell: the native "Hey Agro" wake word (a foreground service) replaces the browser recogniser, which a WebView does not have. Same submit path as typing.
  const NATIVE_ERRORS = {
    'no-speech': 'I did not hear anything.',
    network: 'Speech needs a connection right now.',
    busy: 'The microphone is busy. Try again.',
    'mic-failed': 'The microphone could not be opened.',
    'permission-denied': 'Allow the microphone for this app to use Hey Agro.',
    'not-allowed': 'Open the app on screen, then switch Hey Agro on.',
    'speech-unavailable': 'This phone has no speech service (install or enable Google).',
  };
  const nativeWake = createNativeWake({
    plugin: nativeWakePlugin(window),
    getTag: () => SPEECH_TAG[getLang()] ?? 'en-IN',
    onWake: () => {
      open(true);
      chime(true);
      status.textContent = 'Listening...';
    },
    onPartial: (text) => {
      input.value = text;
    },
    onText: (text) => {
      heard = true;
      submit(text);
    },
    onState: (state, info) => {
      handsFree.setAttribute('aria-pressed', String(state !== 'off'));
      handsFree.classList.toggle('on', state !== 'off');
      handsFree.dataset.state = state === 'error' ? 'waiting' : state;
      if (info?.error) status.textContent = NATIVE_ERRORS[info.error] ?? `Hey Agro: ${info.error}`;
      else if (state === 'waiting') status.textContent = 'Waiting for "Hey Agro"...';
      else if (state === 'off' && /Hey Agro|Listening/.test(status.textContent)) status.textContent = '';
    },
  });
  if (nativeWake) handsFree.title = 'Hands-free: say Hey Agro (works with the screen on)';
  handsFree.addEventListener('click', () => {
    unlockAudio();
    if (nativeWake) {
      if (nativeWake.isOn()) return void nativeWake.stop().catch(() => {});
      nativeWake.start().catch(() => {}); // the failure reason is shown through onState
      return;
    }
    if (!voice.supported) return void (status.textContent = 'Hands-free voice needs Chrome or Edge.');
    if (voice.state() !== 'off') {
      hfFlag(false); // only the person switching it off clears the memory (a repaint does not)
      return voice.stop();
    }
    // the click is the person's choice and the gesture the browser needs for the microphone
    window.dispatchEvent(new Event('agro360:mic-request'));
    voice.start();
    hfFlag(true);
    offerBriefing();
    log.append(
      h(
        'div',
        { class: 'ai-msg bot warn' },
        'Hands-free is on: listening for "Hey Agro" while this tab is open. Chrome sends the audio to its speech service.',
      ),
    );
    scroll();
  });
  speaker.addEventListener('click', () => {
    speakOn = !speakOn;
    speaker.setAttribute('aria-pressed', String(speakOn));
    speaker.replaceChildren(ico(speakOn ? 'volume' : 'volume-off'));
    if (!speakOn) {
      synth?.cancel();
      nativeTts?.stopSpeaking?.().catch(() => {});
    }
  });

  // ---- saved conversations ----
  const plainBubble = (role, text) => {
    log.append(role === 'user' ? h('div', { class: 'ai-msg me' }, text) : h('div', { class: 'ai-msg bot' }, h('div', {}, text)));
  };
  const hideHist = () => {
    histBox.hidden = true;
    histBtn.setAttribute('aria-expanded', 'false');
  };
  const resetChat = () => {
    pending?.no?.();
    pending = null;
    queue.length = 0;
    history = [];
    log.replaceChildren();
  };
  const newChat = () => {
    if (busy) return void (status.textContent = 'Please wait for the answer first.');
    resetChat();
    convId = null;
    hideHist();
    plainBubble('bot', 'A new chat. What would you like to do?');
    input.focus();
  };
  const openSaved = async (c) => {
    if (busy) return void (status.textContent = 'Please wait for the answer first.');
    status.textContent = 'Opening...';
    try {
      let pages = [];
      let after = 0;
      for (let i = 0; i < 20; i++) {
        const page = await api('GET', `/assistant/conversations/${encodeURIComponent(c.id)}/messages${qs({ afterSeq: after || undefined, limit: 100 })}`);
        pages = mergePages(pages, page?.items ?? []);
        const nx = nextCursor(page);
        if (nx === null || nx <= after) break;
        after = nx;
      }
      resetChat();
      for (const m of pages) if (m.role === 'user' || m.role === 'assistant') plainBubble(m.role, m.content);
      if (!pages.length) plainBubble('bot', 'This chat has no messages yet.');
      history = rebuildHistory(pages);
      convId = c.id;
      hideHist();
      scroll();
      status.textContent = '';
    } catch (e) {
      status.textContent = `Could not open it: ${e.message}`;
    }
  };
  const renderHist = (items) => {
    const list = items.length
      ? h(
          'ul',
          { class: 'ai-hist-list' },
          items.map((c) =>
            h(
              'li',
              { class: 'ai-hist-item' },
              h(
                'button',
                { type: 'button', class: 'ai-hist-open', onClick: () => openSaved(c), title: c.title },
                h('span', { class: 'ai-hist-name' }, c.title),
                h('span', { class: 'ai-hist-when' }, whenLabel(c.updatedAt)),
              ),
              h(
                'button',
                { type: 'button', class: 'btn small', 'aria-label': `Archive ${c.title}`, title: 'Archive', onClick: () => archiveSaved(c) },
                'Archive',
              ),
              h('button', { type: 'button', class: 'btn small', 'aria-label': `Delete ${c.title}`, title: 'Delete', onClick: () => deleteSaved(c) }, 'Delete'),
            ),
          ),
        )
      : h('p', { class: 'ai-hist-empty' }, persist ? 'No saved chats yet.' : 'Saving chats is not available here.');
    histBox.replaceChildren(
      h(
        'div',
        { class: 'ai-hist-bar' },
        h('b', {}, 'Past conversations'),
        h(
          'span',
          {},
          h('button', { type: 'button', class: 'btn small primary', onClick: newChat }, 'New chat'),
          ' ',
          h('button', { type: 'button', class: 'btn small', onClick: hideHist }, 'Close'),
        ),
      ),
      list,
    );
  };
  const showHist = async () => {
    if (!histBox.hidden) return void hideHist();
    histBox.hidden = false;
    histBtn.setAttribute('aria-expanded', 'true');
    histBox.replaceChildren(h('p', { class: 'ai-hist-empty' }, 'Loading...'));
    try {
      const r = await api('GET', `/assistant/conversations${qs({ limit: 30 })}`);
      renderHist((r?.items ?? []).filter((c) => c && typeof c.id === 'string'));
    } catch {
      persist = false;
      renderHist([]);
    }
  };
  const forget = (c) => {
    if (c.id === convId) convId = null; // the next turn starts a fresh saved chat
  };
  const archiveSaved = async (c) => {
    try {
      await api('PATCH', `/assistant/conversations/${encodeURIComponent(c.id)}`, { body: { status: 'ARCHIVED' } });
      forget(c);
      toast('Chat archived.');
    } catch (e) {
      toast(`Could not archive: ${e.message}`);
    }
    hideHist();
    showHist();
  };
  const deleteSaved = (c) => {
    hideHist();
    ask(
      `Delete the chat "${c.title}" for good?`,
      async () => {
        try {
          await api('DELETE', `/assistant/conversations/${encodeURIComponent(c.id)}`);
          forget(c);
          bot({ text: 'Deleted.' });
        } catch (e) {
          bot({ text: `Could not delete it: ${e.message}`, kind: 'err' });
        }
      },
      [['Chat', c.title]],
    );
  };
  histBtn.addEventListener('click', showHist);

  // ---- voice, speed and reply length (the settings popover) ----
  const speechLangTag = () => SPEECH_TAG[getLang()] ?? 'en-IN';
  const SPEED_NAMES = { 0.8: 'Slow', 1: 'Normal', 1.2: 'Fast', 1.4: 'Very fast' };
  const voiceSel = h('select', { class: 'ai-vp-select', id: 'ai-vp-voice' });
  const speedSel = h(
    'select',
    { class: 'ai-vp-select', id: 'ai-vp-speed' },
    SPEEDS.map((x) => h('option', { value: String(x) }, SPEED_NAMES[x] ?? String(x))),
  );
  const testBtn = h('button', { type: 'button', class: 'btn small' }, 'Test');
  const verbSel = h(
    'select',
    { class: 'ai-vp-select', id: 'ai-vp-replies' },
    VERBOSITY.map(([k, label]) => h('option', { value: k }, label)),
  );
  const voiceRows = h(
    'div',
    { class: 'ai-vp-rows' },
    h('label', { class: 'ai-vp-row', for: 'ai-vp-voice' }, h('span', {}, 'Voice'), voiceSel),
    h('label', { class: 'ai-vp-row', for: 'ai-vp-speed' }, h('span', {}, 'Speed'), speedSel),
    h('div', { class: 'ai-vp-row' }, testBtn),
  );
  const repliesRow = h('label', { class: 'ai-vp-row', for: 'ai-vp-replies', hidden: true }, h('span', {}, 'Replies'), verbSel);
  vpBox.append(voiceRows, repliesRow);
  const paintVoices = () => {
    if (!synth) return void (voiceRows.hidden = true);
    const prefs = loadVoicePrefs();
    const list = voicesFor(synth.getVoices?.() ?? [], speechLangTag());
    voiceSel.replaceChildren(h('option', { value: '' }, 'Automatic'), ...list.map((v) => h('option', { value: v.name }, v.name)));
    voiceSel.value = list.some((v) => v.name === prefs.name) ? prefs.name : '';
    const near = SPEEDS.reduce((a, b) => (Math.abs(b - prefs.rate) < Math.abs(a - prefs.rate) ? b : a), SPEEDS[0]);
    speedSel.value = String(near);
  };
  const showVp = (on) => {
    vpBox.hidden = !on;
    vpBtn.setAttribute('aria-expanded', String(on));
    if (on) {
      paintVoices();
      (voiceRows.hidden ? verbSel : voiceSel).focus();
    }
  };
  vpBtn.addEventListener('click', () => showVp(vpBox.hidden));
  voiceSel.addEventListener('change', () => saveVoicePrefs({ name: voiceSel.value }));
  speedSel.addEventListener('change', () => saveVoicePrefs({ rate: clampRate(speedSel.value) }));
  testBtn.addEventListener('click', () => {
    if (!synth) return;
    const text = t('This is how I will sound.');
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = speechTag(text);
    const v = chosenVoice(u.lang);
    if (v) u.voice = v;
    u.rate = chosenRate();
    synth.speak(u);
  });
  const onVoices = () => {
    if (!vpBox.hidden) paintVoices();
  };
  synth?.addEventListener?.('voiceschanged', onVoices);
  const onOutside = (e) => {
    if (!vpBox.hidden && !vpBox.contains(e.target) && !vpBtn.contains(e.target)) showVp(false);
  };
  document.addEventListener('pointerdown', onOutside);
  // The reply length is kept on the server. Any failure (no right, no such endpoint, offline) leaves the control hidden and changes nothing else.
  let verbosity = 'normal';
  api('GET', '/assistant/memory')
    .then((m) => {
      const v = verbosityFrom(m);
      if (v === null || !panel.isConnected) return;
      verbosity = v;
      verbSel.value = v;
      repliesRow.hidden = false;
    })
    .catch(() => {});
  verbSel.addEventListener('change', async () => {
    const want = verbSel.value;
    const body = verbosityBody(want);
    if (!body) return void (verbSel.value = verbosity);
    try {
      await api('PUT', '/assistant/memory/verbosity', { body });
      verbosity = want;
    } catch {
      verbSel.value = verbosity;
      status.textContent = 'Could not save the reply length.';
    }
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
      }
      input.focus();
    } else {
      showVp(false);
      rec?.stop();
      synth?.cancel();
      const p = pending;
      pending = null;
      p?.no?.(); // a question left open when the panel is closed is answered No
    }
  };
  fab.addEventListener('click', () => open(true));
  close.addEventListener('click', () => open(false));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      open(panel.hidden);
    } else if (e.key === 'Escape' && !vpBox.hidden) {
      showVp(false);
      vpBtn.focus();
    } else if (e.key === 'Escape' && voice.state() === 'speaking') voice.bargeIn();
    else if (e.key === 'Escape' && !panel.hidden && document.activeElement === input) open(false);
  };
  // Push-to-talk: hold Alt+V to talk and let go to send (ignored while typing elsewhere; only with the panel open or hands-free on).
  let keyHeld = false;
  const typingElsewhere = () => {
    const a = document.activeElement;
    return Boolean(a) && a !== input && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  };
  const pttKeyDown = (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== 'KeyV') return;
    if (e.repeat || keyHeld) return void e.preventDefault();
    if (panel.hidden && voice.state() === 'off') return;
    if (typingElsewhere()) return;
    e.preventDefault();
    unlockAudio();
    if (voice.state() === 'speaking') return void voice.bargeIn();
    if (voice.state() !== 'off' || listening || !Recognition) return; // hands-free is already listening
    keyHeld = true;
    listen();
  };
  const pttKeyUp = (e) => {
    if (e.code !== 'KeyV' && e.key !== 'Alt') return;
    if (!keyHeld) return;
    keyHeld = false;
    rec?.stop();
  };
  document.addEventListener('keydown', pttKeyDown);
  document.addEventListener('keyup', pttKeyUp);
  document.addEventListener('keydown', onKey);
  // Another screen (the voice cart) asks for the microphone: only one recogniser may run on a page.
  const onMic = () => {
    voice.stop();
    rec?.stop();
  };
  window.addEventListener('agro360:mic-request', onMic);
  /** Removes everything this mount added to the page (a repaint mounts a fresh assistant; without this every repaint would add one more Ctrl+J handler). */
  let gone = false;
  const dispose = () => {
    gone = true;
    nativeWake?.dispose();
    voice.stop();
    rec?.abort?.();
    synth?.cancel();
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('keydown', pttKeyDown);
    document.removeEventListener('keyup', pttKeyUp);
    clearTimeout(holdTimer);
    audio?.close?.().catch?.(() => {});
    window.removeEventListener('hashchange', paintChips);
    window.removeEventListener('agro360:mic-request', onMic);
    window.removeEventListener('agro360:voice-link', takePending);
    document.removeEventListener('pointerdown', onOutside);
    synth?.removeEventListener?.('voiceschanged', onVoices);
    fab.remove();
    panel.remove();
  };
  // A phone shortcut or an icon shortcut opened the app with a request (voice-link.js): data-changing commands are only placed in the box for the person to send.
  // The link is taken only when this mount is still the live one a moment later: a repaint right after sign-in disposes the first mount, and the request must survive for the next one.
  const takePending = () => {
    if (gone) return;
    const link = takeLink(sessionStorage);
    if (!link) return;
    open(true);
    if (link.ask) {
      if (autoSendOk(parseCommand(link.ask, ctx.routes).intent)) {
        heard = true; // it was spoken to a phone assistant: the reply is spoken back
        nextViaLink = true;
        submit(link.ask);
      } else {
        input.value = link.ask;
        status.textContent = 'Check this request, then press Send.';
      }
    } else if (link.listen) listen();
  };
  if (sessionStorage.getItem('agro360.voice.link')) setTimeout(takePending, 400);
  // The native shell delivers a link while the app is already open (native-links.js stores it, then fires this event).
  window.addEventListener('agro360:voice-link', takePending);
  // Hands-free was on in this tab before a repaint (a language switch mounts a fresh assistant): switch it on again. A fresh tab has no flag, so nothing starts by itself.
  try {
    if (voice.supported && sessionStorage.getItem(HF_KEY) === '1') voice.start();
  } catch {
    /* a failed restart is not worth reporting */
  }
  return { open, dispose };
}
