// Voice core of the assistant (Siri-like hands-free mode): pure functions, no DOM, no Web Speech calls, so every rule is unit-tested on its own.
// Safety rules baked in here (and tested): a spoken "yes" confirms only when it is a short, unambiguous answer to a pending question and the question is still fresh;
// anything unclear, mixed ("yes no"), long or late cancels or asks again - it never confirms. The assistant's own speech is never taken as input (echo guard).
// Nothing here grants permission: the server and the API still decide what may run; this only decides when the person's voice counts as a typed message or an answer.

const norm = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[.,!?;:"'()[\]{}।、。！？]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// ---- wake phrase ----------------------------------------------------------------------------------------------------------------------------------------------
/** Spoken forms of the wake phrase (what a speech recogniser typically writes). The bare name alone is accepted only when it starts the utterance. */
export const WAKE_PHRASES = [
  'hey agro',
  'hi agro',
  'ok agro',
  'okay agro',
  'hello agro',
  'hey agro 360',
  'hey agro three sixty',
  'हे एग्रो',
  'हे अग्रो',
  'हेय एग्रो',
  'ओके एग्रो',
  'ओके अग्रो',
  'हैलो एग्रो',
  'हे एग्रो 360',
  'ヘイ アグロ',
  'ヘイアグロ',
  'ねえ アグロ',
  'ねえアグロ',
  'オーケー アグロ',
];
const BARE_NAMES = ['agro', 'एग्रो', 'अग्रो', 'アグロ', 'エグロ'];

/** `{ hit, rest }`: whether the utterance starts with the wake phrase, and what follows it (the command said in the same breath, maybe empty). */
export function matchWake(transcript, phrases = WAKE_PHRASES) {
  const t = norm(transcript);
  if (!t) return { hit: false, rest: '' };
  const all = [...phrases.map(norm), ...BARE_NAMES.map(norm)].sort((a, b) => b.length - a.length);
  for (const p of all) {
    if (t === p) return { hit: true, rest: '' };
    if (t.startsWith(p + ' ')) return { hit: true, rest: t.slice(p.length).trim() };
    // Japanese has no spaces between words
    if (/[぀-ヿ]/.test(p) && t.startsWith(p)) return { hit: true, rest: t.slice(p.length).trim() };
  }
  return { hit: false, rest: '' };
}

// ---- spoken yes / no -------------------------------------------------------------------------------------------------------------------------------------------
const YES = {
  en: ['yes', 'yeah', 'yep', 'confirm', 'confirmed', 'do it', 'go ahead', 'proceed', 'sure', 'correct', 'that is right', 'yes please', 'yes confirm'],
  hi: ['हां', 'हाँ', 'हा', 'जी हां', 'जी हाँ', 'कर दो', 'करो', 'ठीक है', 'कन्फर्म', 'haan', 'han', 'ha', 'kar do', 'theek hai', 'confirm', 'yes'],
  mr: ['होय', 'हो', 'हो करा', 'करा', 'कर', 'ठीक आहे', 'कन्फर्म', 'hoy', 'ho', 'kara', 'yes'],
  ja: ['はい', 'お願いします', '実行して', '実行', 'そうです', 'ok', 'オーケー', 'yes'],
};
const NO = {
  en: ['no', 'nope', 'cancel', 'stop', 'do not', "don't", 'dont', 'never mind', 'nevermind', 'abort', 'wait', 'not now'],
  hi: ['नहीं', 'नही', 'मत करो', 'रुको', 'रुक जाओ', 'कैंसल', 'रद्द', 'nahi', 'nahin', 'mat karo', 'ruko', 'cancel', 'no'],
  mr: ['नाही', 'नको', 'थांबा', 'थांब', 'रद्द करा', 'कॅन्सल', 'nahi', 'nako', 'thamb', 'cancel', 'no'],
  ja: ['いいえ', 'やめて', 'やめます', 'キャンセル', 'ストップ', '違います', 'だめ', 'no'],
};
const LANGS = ['en', 'hi', 'mr', 'ja'];
const has = (t, w) => {
  const x = norm(w);
  if (/[぀-ヿ一-鿿]/.test(x)) return t.includes(x);
  return (' ' + t + ' ').includes(' ' + x + ' ');
};
const MAX_CONFIRM_WORDS = 6;
const NEGATION = /\b(not|never|isn t|aren t|wasn t|don t|do not|cannot|can t|mat|nahi|nahin|nako)\b|मत|नहीं|नही|नको|नाही|नका|ません|じゃない|ない/;

/**
 * 'yes' | 'no' | 'unclear'. Strict on purpose: every approved language is tried (a Marathi speaker may say "yes"), "no" wins over "yes", a long sentence is
 * 'unclear' (it is a new request, not an answer), and an utterance with neither word is 'unclear'.
 */
export function parseConfirm(text, lang = 'en') {
  const t = norm(text);
  if (!t) return 'unclear';
  const words = t.split(' ').length;
  const order = [lang, ...LANGS.filter((l) => l !== lang)].filter((l) => LANGS.includes(l));
  const yes = order.some((l) => YES[l].some((w) => has(t, w)));
  const no = order.some((l) => NO[l].some((w) => has(t, w)));
  // negations: "not sure", "not correct", "mat kar do" are never a yes (a doubtful answer is safer read as no)
  if (no || NEGATION.test(t)) return 'no';
  if (yes && words <= MAX_CONFIRM_WORDS && !/\b(but|and then|also)\b|लेकिन|पण|でも/.test(t)) return 'yes';
  return 'unclear';
}

// ---- echo guard ------------------------------------------------------------------------------------------------------------------------------------------------
/** True when what was "heard" is mostly what the assistant just said (its own voice picked up by the mic): such input is dropped, never sent. */
export function isEcho(heard, lastSpoken) {
  const h = norm(heard).split(' ').filter(Boolean);
  const s = new Set(norm(lastSpoken).split(' ').filter(Boolean));
  if (h.length < 2 || s.size === 0) return false;
  const overlap = h.filter((w) => s.has(w)).length / h.length;
  return overlap >= 0.7;
}

// ---- spoken read-back of a consequential action ----------------------------------------------------------------------------------------------------------------
const rupees = (n) => `${Number(n).toLocaleString('en-IN')} rupees`;
const ASK = {
  en: 'Say yes to confirm or no to cancel.',
  hi: 'पक्का करने के लिए हाँ बोलिए, रद्द करने के लिए नहीं।',
  mr: 'पक्के करण्यासाठी होय म्हणा, रद्द करण्यासाठी नाही.',
  ja: '実行するには「はい」、キャンセルするには「いいえ」と言ってください。',
};
/** The sentence read aloud before a command runs: the exact values that will be used, then the question. Unknown tools give null (nothing is read, nothing is confirmable by voice). */
export function readBack(tool, input, lang = 'en') {
  const l = LANGS.includes(lang) ? lang : 'en';
  const i = input && typeof input === 'object' ? input : {};
  let what = null;
  if (tool === 'record_payment' && Number.isFinite(Number(i.amount))) {
    const mode = String(i.mode ?? '')
      .replace(/_/g, ' ')
      .toLowerCase();
    what = `Record a payment of ${rupees(i.amount)}${mode ? ` by ${mode}` : ''}.`;
  } else if (tool === 'add_customer' && i.name) {
    what = `Add the customer ${String(i.name).slice(0, 60)}${i.mobile ? `, mobile ${String(i.mobile).split('').join(' ')}` : ''}.`;
  } else if (tool === 'sign_out') what = 'Sign out.';
  if (!what) return null;
  return `${what} ${ASK[l]}`;
}

// ---- the hands-free session ------------------------------------------------------------------------------------------------------------------------------------
export const STATES = ['off', 'waiting', 'listening', 'thinking', 'speaking', 'confirming'];
export const CONFIRM_TTL_MS = 10_000;
export const LISTEN_IDLE_MS = 12_000;
export const MAX_TURNS_WITHOUT_WAKE = 8;

/**
 * Pure transition: (session, event, now) -> { session, effects }. Effects are plain strings the browser layer carries out
 * ('listen', 'listen-wake', 'stop-listen', 'cancel-speech', 'send:<text>', 'say:<text>', 'confirm-run', 'confirm-cancel').
 * Events: start, stop, heard{text,lang}, wake-heard{text}, reply{spoken, needsConfirm?}, spoken-done, barge-in, tick.
 */
export function initialSession() {
  return { state: 'off', pending: null, askedAt: 0, listenAt: 0, turns: 0, lastSpoken: '' };
}
export function step(s, e, now = 0) {
  const out = (state, effects = [], patch = {}) => ({
    session: { ...s, ...patch, state, ...(state === 'listening' && s.state !== 'listening' ? { listenAt: now } : {}) },
    effects,
  });
  switch (e.type) {
    case 'start':
      return out('waiting', ['listen-wake']);
    case 'stop':
      return out('off', ['stop-listen', 'cancel-speech'], { pending: null, turns: 0 });
    case 'wake-heard': {
      if (s.state !== 'waiting') return out(s.state);
      if (isEcho(e.text, s.lastSpoken)) return out('waiting');
      const w = matchWake(e.text);
      if (!w.hit) return out('waiting');
      return w.rest
        ? out('thinking', ['stop-listen', `send:${w.rest}`], { turns: 1 })
        : out('listening', ['say:Yes?', 'listen'], { turns: 0, lastSpoken: 'Yes?' });
    }
    case 'heard': {
      if (isEcho(e.text, s.lastSpoken)) return out(s.state);
      if (s.state === 'confirming') {
        if (now - s.askedAt > CONFIRM_TTL_MS) return out('listening', ['confirm-cancel', 'say:Too late, I cancelled it.', 'listen'], { pending: null });
        const a = parseConfirm(e.text, e.lang);
        if (a === 'yes') return out('thinking', ['confirm-run'], { pending: null });
        if (a === 'no') return out('listening', ['confirm-cancel', 'say:Cancelled.', 'listen'], { pending: null });
        return out('confirming', ['say:Please say yes or no.', 'listen']);
      }
      if (s.state === 'listening' || s.state === 'speaking') {
        // the wake phrase said while already listening is not part of the request ("hey agro show stock" asks "show stock")
        const w = matchWake(e.text);
        const spokenText = w.hit ? w.rest : e.text;
        const text = norm(spokenText);
        if (!text) return out('listening', ['listen']);
        if (s.turns >= MAX_TURNS_WITHOUT_WAKE) return out('waiting', ['listen-wake', 'say:Say the wake phrase to continue.'], { turns: 0 });
        return out('thinking', ['cancel-speech', 'stop-listen', `send:${spokenText}`], { turns: s.turns + 1 });
      }
      return out(s.state);
    }
    case 'reply': {
      const spoken = String(e.spoken ?? '');
      if (e.needsConfirm) return out('confirming', [`say:${spoken}`, 'listen'], { pending: e.needsConfirm, askedAt: now, lastSpoken: spoken });
      return out(spoken ? 'speaking' : 'listening', spoken ? [`say:${spoken}`] : ['listen'], { lastSpoken: spoken });
    }
    case 'asked':
      // the question has been read out: the time to answer starts now, not while it was being spoken
      return s.state === 'confirming' ? out('confirming', [], { askedAt: now }) : out(s.state);
    case 'spoken-done':
      // a line spoken before any request (the daily-briefing offer) does not open the microphone for a conversation: the person has not woken it yet
      if (s.state === 'speaking' && s.turns === 0) return out('waiting', ['listen-wake']);
      if (s.state === 'speaking') return out('listening', ['listen']);
      return out(s.state);
    case 'barge-in':
      // the person starts talking while the assistant speaks: speech stops at once and the mic takes over
      return s.state === 'speaking' ? out('listening', ['cancel-speech', 'listen']) : out(s.state);
    case 'tick':
      if (s.state === 'listening' && s.listenAt && now - s.listenAt > LISTEN_IDLE_MS)
        return out('waiting', ['stop-listen', 'listen-wake'], { turns: 0, listenAt: 0 });
      if (s.state === 'confirming' && now - s.askedAt > CONFIRM_TTL_MS)
        return out('listening', ['confirm-cancel', 'say:Too late, I cancelled it.', 'listen'], { pending: null });
      return out(s.state);
    default:
      return out(s.state);
  }
}

// ---- speech in short pieces ------------------------------------------------------------------------------------------------------------------------------------
/** Chrome cuts a long utterance after about 15 seconds: the reply is spoken as short sentences (each at most `max` characters), queued one after the other. */
export function chunkSpeech(text, max = 140) {
  const clean = String(text ?? '')
    .replace(/₹\s?/g, 'rupees ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?।。！？]+[.!?।。！？]*/g) ?? [clean];
  const out = [];
  for (const raw of sentences) {
    let t = raw.trim();
    while (t.length > max) {
      let cut = t.lastIndexOf(' ', max);
      if (cut < max / 2) cut = max;
      out.push(t.slice(0, cut).trim());
      t = t.slice(cut).trim();
    }
    if (t) out.push(t);
  }
  return out;
}
