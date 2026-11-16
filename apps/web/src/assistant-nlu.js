// Understands what a person types or says to the assistant, in English, Hinglish (Hindi in Latin letters) and Hindi/Marathi (Devanagari).
// Pure functions only (no DOM, no network), so the same rules run in the browser and in the unit tests. The result is an intent plus the things found in the sentence
// (names, amounts, numbers, a screen, a date range). The assistant screen turns an intent into real calls; the API still checks every permission itself.

/** Words a person says that mean "go to this screen" -> route path. */
export const SCREEN_WORDS = {
  home: ['home', 'dashboard', 'ghar', 'mukhya', 'होम', 'डैशबोर्ड'],
  sales: ['sales', 'sale', 'billing', 'bill', 'pos', 'invoice', 'bikri', 'bikree', 'बिक्री', 'बिल'],
  products: ['products', 'product', 'items', 'item', 'maal', 'saman', 'उत्पाद', 'माल'],
  inventory: ['inventory', 'stock', 'godown', 'warehouse', 'bhandar', 'स्टॉक', 'गोदाम'],
  purchase: ['purchase', 'purchases', 'buying', 'supplier', 'suppliers', 'kharid', 'kharidi', 'खरीद'],
  customers: ['customers', 'customer', 'farmers', 'farmer', 'grahak', 'kisan', 'ग्राहक', 'किसान'],
  collections: ['collections', 'collection', 'recovery', 'vasooli', 'vasuli', 'वसूली'],
  complaints: ['complaints', 'complaint', 'shikayat', 'shikayaten', 'शिकायत'],
  'customer-tools': ['customer tools', 'tools'],
  engagement: ['engagement', 'campaign', 'campaigns', 'greetings'],
  territories: ['territories', 'territory', 'area', 'areas', 'kshetra', 'क्षेत्र'],
  users: ['users', 'user', 'staff', 'employees', 'karmchari', 'कर्मचारी'],
  roles: ['roles', 'role', 'permissions', 'access', 'bhumika', 'भूमिका'],
  security: ['security', 'suraksha', 'सुरक्षा'],
  'audit-log': ['audit', 'audit log', 'log', 'history'],
  documents: ['documents', 'document', 'dastavez', 'दस्तावेज'],
  'import-history': ['import', 'imports', 'import history'],
  settings: ['settings', 'setting', 'saitings', 'सेटिंग'],
  configuration: ['configuration', 'config', 'setup'],
  account: ['account', 'profile', 'my account', 'khata', 'प्रोफाइल'],
};

/** Languages the assistant can switch the screens to: spoken or typed name -> code. */
export const LANGUAGE_WORDS = {
  english: 'en',
  angrezi: 'en',
  अंग्रेज़ी: 'en',
  अंग्रेजी: 'en',
  hindi: 'hi',
  हिंदी: 'hi',
  हिन्दी: 'hi',
  bengali: 'bn',
  bangla: 'bn',
  बंगाली: 'bn',
  telugu: 'te',
  तेलुगु: 'te',
  marathi: 'mr',
  मराठी: 'mr',
  tamil: 'ta',
  तमिल: 'ta',
  urdu: 'ur',
  उर्दू: 'ur',
  gujarati: 'gu',
  gujrati: 'gu',
  गुजराती: 'gu',
  kannada: 'kn',
  कन्नड़: 'kn',
  malayalam: 'ml',
  मलयालम: 'ml',
  odia: 'or',
  oriya: 'or',
  ओड़िया: 'or',
  punjabi: 'pa',
  panjabi: 'pa',
  पंजाबी: 'pa',
  assamese: 'as',
  असमिया: 'as',
  maithili: 'mai',
  मैथिली: 'mai',
  santali: 'sat',
  santhali: 'sat',
  kashmiri: 'ks',
  nepali: 'ne',
  नेपाली: 'ne',
  sindhi: 'sd',
  konkani: 'kok',
  dogri: 'doi',
  manipuri: 'mni',
  meitei: 'mni',
  bodo: 'brx',
  sanskrit: 'sa',
  संस्कृत: 'sa',
};

/** The speech-recognition / speech-synthesis tag for each screen language (the browser falls back to the nearest voice it has). */
export const SPEECH_TAG = {
  en: 'en-IN',
  hi: 'hi-IN',
  bn: 'bn-IN',
  te: 'te-IN',
  mr: 'mr-IN',
  ta: 'ta-IN',
  ur: 'ur-IN',
  gu: 'gu-IN',
  kn: 'kn-IN',
  ml: 'ml-IN',
  or: 'or-IN',
  pa: 'pa-IN',
  as: 'as-IN',
  ne: 'ne-NP',
  sa: 'hi-IN',
  mai: 'hi-IN',
  kok: 'mr-IN',
  doi: 'hi-IN',
  sat: 'hi-IN',
  ks: 'ur-IN',
  sd: 'ur-IN',
  mni: 'bn-IN',
  brx: 'hi-IN',
};

const DIGITS = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };
const NUMBER_WORDS = {
  one: 1,
  ek: 1,
  एक: 1,
  two: 2,
  do: 2,
  दो: 2,
  three: 3,
  teen: 3,
  तीन: 3,
  four: 4,
  char: 4,
  chaar: 4,
  चार: 4,
  five: 5,
  paanch: 5,
  panch: 5,
  पांच: 5,
  पाँच: 5,
  six: 6,
  chhe: 6,
  che: 6,
  छह: 6,
  seven: 7,
  saat: 7,
  सात: 7,
  eight: 8,
  aath: 8,
  आठ: 8,
  nine: 9,
  nau: 9,
  नौ: 9,
  ten: 10,
  das: 10,
  दस: 10,
};
const MULTIPLIERS = {
  hundred: 100,
  sau: 100,
  सौ: 100,
  thousand: 1000,
  hazar: 1000,
  hazaar: 1000,
  हज़ार: 1000,
  हजार: 1000,
  lakh: 100000,
  lac: 100000,
  लाख: 100000,
};

/** Lower-case, Devanagari digits to Latin, punctuation to spaces (keeps letters of every script, digits and the characters of a mobile or amount). */
export function normalize(text) {
  return String(text ?? '')
    .replace(/[०-९]/g, (d) => DIGITS[d])
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}.\s@-]/gu, ' ')
    .replace(/(?<![\p{N}])[.-]|[.-](?![\p{N}])/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BRIEFING_PHRASES = [
  'good morning',
  'daily briefing',
  'morning briefing',
  'brief me',
  'what happened today',
  'summary of today',
  'today summary',
  'daily summary',
  'aaj ka summary',
  'aaj ka saransh',
  'aaj ki jaankari',
  'subah ki jaankari',
  'subah ka summary',
  'suprabhat',
  'सुप्रभात',
  'आज का सारांश',
  'आज का समरी',
  'आज का समरि',
  'सुबह की जानकारी',
  'आजचा सारांश',
];
const has = (words, list) => list.some((w) => (w.includes(' ') ? words.join(' ').includes(w) : words.includes(w)));
const FILLER = new Set(
  (
    'please pls kindly can you could would will tell me show give get the a an of for to is are what whats how much many my our all about now do does did that this ' +
    'in by via through using on with paid pay as at i we us me ' +
    'mujhe mujhko muze batao bata dikhao dikha do de dena kya kitna kitni kitne hai hain hua hui hue ka ki ke ko se me mein par pe aur aap tum ' +
    'कृपया मुझे बताओ दिखाओ क्या कितना कितनी कितने है हैं का की के को से में पर और'
  ).split(' '),
);

/** An amount in a sentence: "500", "1,200", "5 hazar", "2 lakh", "five hundred". Returns a number or null. */
export function findAmount(text) {
  const t = normalize(text.replace(/(\d),(\d)/g, '$1$2'));
  const words = t.split(' ');
  for (let i = 0; i < words.length; i++) {
    let n = /^\d+(\.\d+)?$/.test(words[i]) ? Number(words[i]) : (NUMBER_WORDS[words[i]] ?? null);
    if (n === null) continue;
    if (/^\d{10}$/.test(words[i])) continue; // a mobile number is not an amount
    const m = MULTIPLIERS[words[i + 1]];
    if (m) n *= m;
    return n;
  }
  const only = Object.keys(MULTIPLIERS).find((k) => words.includes(k));
  return only ? MULTIPLIERS[only] : null;
}

/** An Indian mobile number (10 digits starting 6-9), spoken digits with spaces allowed. */
export function findMobile(text) {
  const t = String(text).replace(/[०-९]/g, (d) => DIGITS[d]);
  const m = t.replace(/(?<=\d)[\s-](?=\d)/g, '').match(/(?<!\d)[6-9]\d{9}(?!\d)/);
  return m ? m[0] : null;
}

const MODES = {
  cash: 'CASH',
  नकद: 'CASH',
  upi: 'UPI',
  gpay: 'UPI',
  phonepe: 'UPI',
  paytm: 'UPI',
  card: 'CARD',
  cheque: 'CHEQUE',
  check: 'CHEQUE',
  online: 'UPI',
};

/** The words left once filler and recognised keywords are removed - usually a product or a person's name. */
function leftover(words, drop = []) {
  const out = words.filter((w) => !FILLER.has(w) && !drop.includes(w) && !/^\d+(\.\d+)?$/.test(w) && !NUMBER_WORDS[w] && !MULTIPLIERS[w] && !(w in MODES));
  return out.join(' ').trim();
}

const cap = (s) => s.replace(/(^|\s)(\p{L})/gu, (_, a, b) => a + b.toUpperCase());

/**
 * Turns a sentence into { intent, ...details }. Intents: help, greet, briefing, navigate, sales, stock, low_stock, expiring, dues, customer_dues, find_customer,
 * add_customer, receive_payment, theme, language, logout, hide_header, show_header, confirm, cancel, unknown.
 * `screens` is the list of routes the person may open ({ path, label }) so a custom menu name also works.
 */
export function parseCommand(text, screens = []) {
  const raw = String(text ?? '').trim();
  const t = normalize(raw);
  if (!t) return { intent: 'unknown', text: raw };
  const words = t.split(' ');
  const joined = ` ${t} `;

  // Answers to a question the assistant asked.
  if (
    has(words, [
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
    ]) &&
    words.length <= 4
  )
    return { intent: 'confirm', text: raw };
  if (has(words, ['no', 'nope', 'cancel', 'stop', 'nahi', 'nahin', 'mat', 'ruko', 'नहीं', 'रुको', 'रद्द']) && words.length <= 4)
    return { intent: 'cancel', text: raw };

  if (has(words, ['help', 'madad', 'kya kar sakte', 'what can you do', 'मदद']) || t === '?') return { intent: 'help', text: raw };
  // The daily briefing: greetings of the day and "summary of today" in English, Hinglish, Hindi, Marathi and Japanese ("hello" alone stays a greeting).
  if (
    (words.length <= 6 && BRIEFING_PHRASES.some((ph) => joined.includes(` ${ph} `))) ||
    (has(words, ['briefing', 'brief']) && words.length <= 5 && !has(words, ['customer', 'product', 'invoice'])) ||
    ['今日のまとめ', '今日のサマリー', 'おはよう', 'おはようございます'].some((ph) => raw.includes(ph))
  )
    return { intent: 'briefing', text: raw };
  if (words.length <= 3 && has(words, ['hi', 'hello', 'hey', 'namaste', 'namaskar', 'नमस्ते', 'हेलो'])) return { intent: 'greet', text: raw };

  if (has(words, ['logout', 'signout', 'sign out', 'log out', 'लॉगआउट']) || joined.includes(' sign out ') || joined.includes(' log out '))
    return { intent: 'logout', text: raw };
  if (has(words, ['hide', 'chhupao', 'chupao', 'छुपाओ']) && has(words, ['header', 'menu', 'navbar', 'nav', 'bar'])) return { intent: 'hide_header', text: raw };
  if (has(words, ['show', 'unhide', 'dikhao']) && has(words, ['header', 'navbar', 'nav']) && !has(words, ['sales']))
    return { intent: 'show_header', text: raw };

  if (has(words, ['dark', 'andhera', 'अंधेरा', 'डार्क'])) return { intent: 'theme', theme: 'dark', text: raw };
  if (has(words, ['light', 'bright', 'ujala', 'लाइट']) && has(words, ['mode', 'theme', 'on', 'karo', 'kar', 'switch', 'change']))
    return { intent: 'theme', theme: 'light', text: raw };

  // "switch to Hindi", "bhasha Marathi karo", "हिंदी में बदलो"
  const lang = words.map((w) => LANGUAGE_WORDS[w]).find(Boolean);
  if (lang && (has(words, ['language', 'bhasha', 'switch', 'change', 'set', 'badlo', 'badal', 'me', 'mein', 'में', 'भाषा', 'बदलो', 'to']) || words.length <= 2))
    return { intent: 'language', lang, text: raw };

  // ---- adding things ----
  const addVerb = has(words, ['add', 'new', 'create', 'register', 'naya', 'nayi', 'jodo', 'banao', 'नया', 'नई', 'जोड़ो', 'बनाओ']);
  if (addVerb && has(words, ['customer', 'farmer', 'grahak', 'kisan', 'ग्राहक', 'किसान'])) {
    const mobile = findMobile(raw);
    const village = (() => {
      const m = t.match(/\b(?:village|gaon|gav|gaav|गाँव|गांव|गाव)\s+([\p{L}]+(?:\s[\p{L}]+)?)/u);
      return m ? cap(m[1]) : null;
    })();
    const nameSrc = t
      .replace(/\b(?:village|gaon|gav|gaav|गाँव|गांव|गाव)\s+[\p{L}]+(?:\s[\p{L}]+)?/u, ' ')
      .replace(/\b(?:mobile|phone|number|no|mob|मोबाइल|फोन|नंबर)\b/gu, ' ')
      .replace(/[6-9]\d{9}/g, ' ');
    const name = leftover(nameSrc.split(' '), [
      'add',
      'new',
      'create',
      'register',
      'customer',
      'farmer',
      'grahak',
      'kisan',
      'naya',
      'nayi',
      'jodo',
      'banao',
      'named',
      'name',
      'called',
      'नया',
      'नई',
      'जोड़ो',
      'बनाओ',
      'ग्राहक',
      'किसान',
      'with',
    ]);
    return { intent: 'add_customer', name: cap(name), mobile, village, text: raw };
  }

  // "received 500 from Ramesh in cash", "Ramesh se 500 liye", "Ramesh ne 500 diye"
  if (
    has(words, ['received', 'receive', 'collect', 'collected', 'payment', 'liye', 'liya', 'mile', 'mila', 'jama', 'diye', 'diya', 'वसूल', 'लिए', 'जमा']) &&
    findAmount(raw) !== null &&
    !has(words, ['dues', 'baki', 'pending'])
  ) {
    const mode = words.map((w) => MODES[w]).find(Boolean) ?? 'CASH';
    const who = leftover(words, [
      'received',
      'receive',
      'collect',
      'collected',
      'payment',
      'liye',
      'liya',
      'mile',
      'mila',
      'jama',
      'diye',
      'diya',
      'rs',
      'rupees',
      'rupaye',
      'rupay',
      'inr',
      'ne',
      'cash',
      'from',
      'customer',
      'वसूल',
      'लिए',
      'जमा',
      'रुपये',
    ]);
    return { intent: 'receive_payment', customer: cap(who), amount: findAmount(raw), mode, text: raw };
  }

  // ---- questions about the business ----
  const askLow =
    has(words, ['low', 'reorder', 'shortage', 'kam', 'khatam', 'khatm', 'out of stock', 'कम']) &&
    has(words, ['stock', 'products', 'items', 'maal', 'स्टॉक', 'माल']);
  if (askLow || has(words, ['reorder', 'low stock', 'लो स्टॉक'])) return { intent: 'low_stock', text: raw };
  if (has(words, ['expiring', 'expiry', 'expire', 'expired', 'expires', 'kharab', 'एक्सपायरी', 'एक्सपायर']))
    return { intent: 'expiring', days: findAmount(raw) && findAmount(raw) <= 365 ? findAmount(raw) : 60, text: raw };

  const duesWord = has(words, [
    'dues',
    'due',
    'baki',
    'baaki',
    'bakaya',
    'outstanding',
    'pending',
    'udhaar',
    'udhar',
    'owes',
    'owe',
    'receivable',
    'receivables',
    'credit',
    'बकाया',
    'बाकी',
    'उधार',
  ]);
  if (duesWord && !has(words, ['payable', 'supplier', 'suppliers'])) {
    const who = leftover(words, [
      'dues',
      'due',
      'baki',
      'baaki',
      'bakaya',
      'outstanding',
      'pending',
      'udhaar',
      'udhar',
      'owes',
      'owe',
      'receivable',
      'receivables',
      'credit',
      'customers',
      'customer',
      'total',
      'who',
      'whom',
      'amount',
      'money',
      'paisa',
      'rs',
      'बकाया',
      'बाकी',
      'उधार',
      'ग्राहक',
    ]);
    return who ? { intent: 'customer_dues', customer: cap(who), text: raw } : { intent: 'dues', text: raw };
  }

  const salesWord = has(words, ['sales', 'sale', 'sold', 'bikri', 'bikree', 'revenue', 'turnover', 'kamai', 'bika', 'bikta', 'बिक्री', 'कमाई']);
  if (salesWord && !has(words, ['open', 'go', 'kholo', 'खोलो']) && !(words.length <= 2 && !has(words, ['today', 'aaj', 'week', 'month']))) {
    const range = has(words, ['week', 'hafte', 'saptah', '7', 'seven', 'सप्ताह', 'हफ्ते'])
      ? 'week'
      : has(words, ['month', 'mahine', 'mahina', 'महीने', 'महीना'])
        ? 'month'
        : has(words, ['yesterday', 'kal', 'कल']) && !has(words, ['aaj'])
          ? 'yesterday'
          : 'today';
    return { intent: 'sales', range, text: raw };
  }

  // ---- stock of one product ----
  const stockWord = has(words, ['stock', 'quantity', 'qty', 'available', 'availability', 'inventory', 'bacha', 'bachi', 'bache', 'स्टॉक', 'बचा']);
  const openWord = has(words, ['open', 'go', 'goto', 'kholo', 'kholein', 'chalo', 'jao', 'navigate', 'show', 'खोलो', 'चलो', 'जाओ']);
  if (stockWord) {
    const product = leftover(words, [
      'stock',
      'quantity',
      'qty',
      'available',
      'availability',
      'inventory',
      'bacha',
      'bachi',
      'bache',
      'check',
      'open',
      'go',
      'kholo',
      'left',
      'remaining',
      'स्टॉक',
      'बचा',
      'product',
      'item',
    ]);
    if (product && !openWord) return { intent: 'stock', product, text: raw };
  }

  // ---- find a customer ----
  if (
    has(words, ['find', 'search', 'look', 'lookup', 'khojo', 'dhundo', 'dhoondo', 'खोजो', 'ढूंढो']) ||
    (has(words, ['customer', 'farmer', 'grahak', 'ग्राहक']) && has(words, ['details', 'detail', 'profile', 'info', '360', 'jankari']))
  ) {
    const who = leftover(words, [
      'find',
      'search',
      'look',
      'lookup',
      'khojo',
      'dhundo',
      'dhoondo',
      'customer',
      'farmer',
      'grahak',
      'kisan',
      'details',
      'detail',
      'profile',
      'info',
      'jankari',
      '360',
      'named',
      'name',
      'खोजो',
      'ढूंढो',
      'ग्राहक',
    ]);
    if (who) return { intent: 'find_customer', customer: cap(who), text: raw };
  }

  // ---- go to a screen ----
  const labelHit = screens.find((s) => s.label && t.includes(normalize(s.label)) && normalize(s.label).length > 2);
  const wordHit = Object.entries(SCREEN_WORDS).find(([, list]) => has(words, list) || list.some((w) => w.includes(' ') && joined.includes(` ${w} `)));
  const path = wordHit?.[0] ?? labelHit?.path;
  if (path && (openWord || words.length <= 3)) return { intent: 'navigate', path, text: raw };

  return { intent: 'unknown', text: raw };
}
