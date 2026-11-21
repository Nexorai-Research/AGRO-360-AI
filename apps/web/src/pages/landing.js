// Public landing page, shown before sign-in. A dark, cinematic page with a self-playing product tour (landing-reel.js), live counters, a scroll-driven "day in your shop", a band of
// greetings in the 22 scheduled languages (click one and the whole page speaks it), and cards that light up under the pointer. Built with the h() helper (text nodes only), local
// assets and plain CSS animation, so the strict CSP stays in force. Every motion stops for visitors who ask for reduced motion.
import { h } from '../ui.js';
import { LANGS, getLang, setLang } from '../i18n.js';
import { useLanguage } from '../i18n-dom.js';
import { reel } from '../landing-reel.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const img = (name, alt = '', cls) => h('img', { src: `/src/assets/${name}`, alt, class: cls, decoding: 'async' });
const go = (id) => document.getElementById(id)?.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' });

// ---- content -------------------------------------------------------------------------------------------------------------------------------------------
const WORDS = ['seeds', 'fertilisers', 'pesticides', 'cattle feed', 'farm tools'];
const MODULES = [
  [
    'STOCK',
    'Every batch, every expiry',
    'Batch and expiry on every bag, first-expiry-first-out selling, quarantine for damaged stock and live valuation.',
    'M1 9 L9 5 L17 9 L9 13 Z M1 9 V15 L9 19 L17 15 V9',
  ],
  [
    'BILLING',
    'Counter billing, GST included',
    'An invoice posts stock, cost and accounts in one transaction. Licences for regulated products are checked at the counter.',
    'M4 2 H14 V18 L11 16 L9 18 L7 16 L4 18 Z M7 6 H11 M7 10 H11',
  ],
  [
    'PURCHASES',
    'Order, receive, match, pay',
    'Approval-controlled orders, goods receipts with a quality split, three-way bill matching and a supplier ledger.',
    'M2 6 H16 V16 H2 Z M2 6 L9 2 L16 6 M6 11 H12',
  ],
  [
    'ACCOUNTS',
    'Books that always balance',
    'Balanced, immutable journals, period locks and sub-ledgers. Corrections are reversals, never edits.',
    'M3 3 H15 V17 H3 Z M6 7 H12 M6 10 H12 M6 13 H10',
  ],
  [
    'CUSTOMERS',
    'Know every farmer',
    'Farms, plots and crop plans, credit limits and dues, reminders and a ledger you can trust.',
    'M9 8 A3 3 0 1 0 9 2 A3 3 0 1 0 9 8 M3 17 C3 12 15 12 15 17',
  ],
  [
    'AI',
    'Answers from your own data',
    'Ask about sales, stock or dues in plain words; forecasts and advice show where each figure comes from.',
    'M9 2 L11 7 L16 9 L11 11 L9 16 L7 11 L2 9 L7 7 Z',
  ],
];
const DAY = [
  ['7:30', 'Open the shop', 'Check stock and near-expiry batches. The oldest bags move to the front.'],
  ['11:00', 'Busy counter', 'Bill farmers fast. Batch, tax and licence checks happen on their own.'],
  ['17:30', 'Collect and pay', 'Send reminders for dues, match supplier bills and pay what was really received.'],
  ['22:00', 'Close the day', 'Day-end is closed, cash is counted and the books balance by themselves.'],
];
const FACTS = [
  [16, '', 'modules across the agro-retail chain'],
  [22, '', 'languages of India, ready to use'],
  [0, '', 'edits to posted books; corrections are reversals'],
  [100, '%', 'franchise isolation, enforced by the database'],
];
// a greeting in each language, in its own script (names stay untranslated)
const HELLO = {
  en: 'Welcome',
  hi: 'नमस्कार',
  mr: 'नमस्कार',
  bn: 'নমস্কার',
  ta: 'வணக்கம்',
  te: 'నమస్కారం',
  gu: 'નમસ્તે',
  kn: 'ನಮಸ್ಕಾರ',
  ml: 'നമസ്കാരം',
  pa: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ',
  or: 'ନମସ୍କାର',
  as: 'নমস্কাৰ',
  ur: 'آداب',
  ne: 'नमस्ते',
  sd: 'سلام',
  ks: 'آداب',
  kok: 'नमस्कार',
  doi: 'नमस्ते',
  mai: 'प्रणाम',
  mni: 'খুরুমজরি',
  sa: 'नमो नमः',
  sat: 'ᱥᱟᱹᱜᱩᱱ',
  brx: 'नमस्कार',
};

/** Counts up when it scrolls into view. */
function counter(to, suffix) {
  const n = h('strong', {}, reduced() ? String(to) : '0');
  const unit = h('b', {}, suffix);
  const box = h('div', { class: 'lp-fact-n' }, n, unit);
  if (!reduced())
    new IntersectionObserver((es, o) => {
      if (!es[0].isIntersecting) return;
      o.disconnect();
      const t0 = performance.now();
      const tick = (now) => {
        const k = Math.min(1, (now - t0) / 1400);
        n.textContent = String(Math.round(to * (1 - (1 - k) ** 3)));
        if (k < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }).observe(box);
  return box;
}

/** Reveals an element the first time it scrolls into view (CSS does the motion). */
function reveal(el, delay = 0) {
  el.classList.add('lp-rv');
  if (delay) el.style.transitionDelay = `${delay}ms`;
  if (reduced()) return el.classList.add('in');
  new IntersectionObserver(
    (es, o) => {
      if (es[0].isIntersecting) {
        el.classList.add('in');
        o.disconnect();
      }
    },
    { threshold: 0.15 },
  ).observe(el);
  return el;
}

/** A card whose glow follows the pointer. */
function glow(el) {
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    el.style.setProperty('--x', `${e.clientX - r.left}px`);
    el.style.setProperty('--y', `${e.clientY - r.top}px`);
  });
  return el;
}

// h() makes HTML elements; an SVG needs its own namespace
function svgIcon(d) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 18 20');
  s.setAttribute('class', 'lp-ico');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}

export function landing({ message, onSignIn }) {
  const tour = reel();
  const rot = h('span', { class: 'lp-rot' }, WORDS[0]);
  if (!reduced()) {
    let i = 0;
    setInterval(() => {
      if (!rot.isConnected) return;
      rot.classList.add('out');
      setTimeout(() => {
        i = (i + 1) % WORDS.length;
        rot.textContent = WORDS[i];
        rot.classList.remove('out');
      }, 350);
    }, 2400);
  }

  // the language of the page: a list in the header and the band of greetings both use this
  const lang = async (code) => {
    setLang(code);
    await useLanguage(code);
    select.value = code;
    band.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.code === code));
  };
  const select = h(
    'select',
    { class: 'lp-lang', 'aria-label': 'Language', onChange: (e) => lang(e.target.value) },
    LANGS.map(([c, name]) => h('option', { value: c, selected: c === getLang() || null }, name)),
  );
  const band = h(
    'div',
    { class: 'lp-hello', translate: 'no' },
    h(
      'div',
      { class: 'lp-hello-track' },
      // the list twice, so the belt can loop without a seam
      [0, 1].flatMap(() =>
        LANGS.map(([c, name]) =>
          h(
            'button',
            { type: 'button', 'data-code': c, class: c === getLang() ? 'on' : '', onClick: () => lang(c), 'aria-label': name },
            h('b', {}, HELLO[c] ?? 'Welcome'),
            h('small', {}, name),
          ),
        ),
      ),
    ),
  );

  const dayLine = h('i', { class: 'lp-day-line' });
  const day = h(
    'ol',
    { class: 'lp-day' },
    dayLine,
    DAY.map(([time, t, d]) => {
      const li = h('li', {}, h('time', {}, time), h('div', {}, h('h3', {}, t), h('p', {}, d)));
      if (!reduced())
        new IntersectionObserver(
          ([e]) => {
            li.classList.toggle('on', e.isIntersecting || e.boundingClientRect.top < 0);
            const on = day.querySelectorAll('li.on').length;
            dayLine.style.height = `${(on / DAY.length) * 100}%`;
          },
          { rootMargin: '-35% 0px -35% 0px' },
        ).observe(li);
      else li.classList.add('on');
      return li;
    }),
  );
  if (reduced()) dayLine.style.height = '100%';

  const root = h(
    'div',
    { class: 'landing' },
    h('div', { class: 'lp-aurora', 'aria-hidden': 'true' }, h('i', {}), h('i', {}), h('i', {}), h('span', { class: 'lp-grid' })),

    // ---- navigation -------------------------------------------------------------------------------------------------------------------------------
    h(
      'header',
      { class: 'lp-top' },
      h(
        'div',
        { class: 'lp-wrap lp-nav' },
        h('a', { class: 'lp-logo', href: '/', 'aria-label': 'AGRO 360 AI home' }, img('logo.svg', ''), h('span', {}, 'AGRO 360 AI')),
        h(
          'nav',
          { class: 'lp-links', 'aria-label': 'Site' },
          h('button', { type: 'button', onClick: () => go('lp-tour') }, 'Tour'),
          h('button', { type: 'button', onClick: () => go('lp-modules') }, 'Modules'),
          h('button', { type: 'button', onClick: () => go('lp-day') }, 'A day in your shop'),
          h('button', { type: 'button', onClick: () => go('lp-lang') }, 'Languages'),
        ),
        h('div', { class: 'lp-right' }, select, h('button', { type: 'button', class: 'lp-pill', onClick: () => onSignIn() }, 'Sign in')),
      ),
    ),

    // ---- hero -------------------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-hero', id: 'lp-tour' },
      h(
        'div',
        { class: 'lp-wrap lp-hero-grid' },
        h(
          'div',
          { class: 'lp-hero-copy' },
          h('span', { class: 'lp-tag' }, h('i', {}), 'AGRO-RETAIL ERP · MADE FOR INDIA'),
          h('h1', {}, 'Run your agro shop, from seed to shelf.'),
          h('p', { class: 'lp-sub' }, 'One calm system for agro retail: batch and expiry on every bag, GST-ready billing and books that always balance.'),
          h('p', { class: 'lp-for' }, h('span', {}, 'Built for'), h('span', { class: 'lp-rotwrap' }, rot)),
          message ? h('p', { class: 'lp-error', role: 'alert' }, message) : null,
          h(
            'div',
            { class: 'lp-cta' },
            h(
              'button',
              { type: 'button', class: 'lp-pill lime big', onClick: () => onSignIn() },
              'Sign in to AGRO 360',
              h('span', { class: 'lp-go', 'aria-hidden': 'true' }, '→'),
            ),
            h('button', { type: 'button', class: 'lp-ghost', onClick: () => (go('lp-tour'), tour.play(0)) }, '▶ Watch the tour'),
          ),
          h(
            'ul',
            { class: 'lp-chips', 'aria-label': 'Highlights' },
            h('li', {}, 'GST-ready invoicing'),
            h('li', {}, 'Batch & expiry tracking'),
            h('li', {}, 'Three-way purchase match'),
          ),
        ),
        h('div', { class: 'lp-hero-reel' }, h('div', { class: 'lp-frame' }, tour.el)),
      ),
    ),

    // ---- numbers ----------------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec lp-facts-sec' },
      h(
        'div',
        { class: 'lp-wrap lp-facts' },
        FACTS.map(([n, s, t], i) => reveal(h('div', {}, counter(n, s), h('span', {}, t)), i * 90)),
      ),
    ),

    // ---- modules ----------------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec', id: 'lp-modules' },
      h(
        'div',
        { class: 'lp-wrap' },
        reveal(
          h(
            'div',
            { class: 'lp-head' },
            h('span', { class: 'lp-tag' }, h('i', {}), 'MODULES'),
            h('h2', {}, 'Everything a franchise needs, connected end to end'),
          ),
        ),
        h(
          'div',
          { class: 'lp-mods' },
          MODULES.map(([tag, t, d, path], i) =>
            reveal(glow(h('article', { class: 'lp-mod' }, svgIcon(path), h('small', {}, tag), h('h3', {}, t), h('p', {}, d))), (i % 3) * 90),
          ),
        ),
      ),
    ),

    // ---- a day in the shop ------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec lp-daysec', id: 'lp-day' },
      h(
        'div',
        { class: 'lp-wrap lp-day-grid' },
        reveal(
          h(
            'div',
            { class: 'lp-head left' },
            h('span', { class: 'lp-tag' }, h('i', {}), 'A DAY IN YOUR SHOP'),
            h('h2', {}, 'It works as hard as you do'),
            h('p', {}, 'From the first bag in the morning to the last entry at night, the shop and the books stay in step.'),
          ),
        ),
        day,
      ),
    ),

    // ---- languages --------------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec lp-langsec', id: 'lp-lang' },
      h(
        'div',
        { class: 'lp-wrap' },
        reveal(
          h(
            'div',
            { class: 'lp-head' },
            h('span', { class: 'lp-tag' }, h('i', {}), 'YOUR LANGUAGE'),
            h('h2', {}, 'Speaks the way your people do'),
            h('p', {}, 'English and all 22 scheduled languages of India. Pick one and this page changes at once.'),
          ),
        ),
      ),
      band,
    ),

    // ---- final ------------------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-final' },
      h(
        'div',
        { class: 'lp-wrap' },
        reveal(
          h(
            'div',
            { class: 'lp-final-in' },
            h('h2', {}, 'Ready to run your shop on one system?'),
            h(
              'button',
              { type: 'button', class: 'lp-pill lime big', onClick: () => onSignIn() },
              'Sign in',
              h('span', { class: 'lp-go', 'aria-hidden': 'true' }, '→'),
            ),
          ),
        ),
      ),
    ),
    h(
      'footer',
      { class: 'lp-foot' },
      h(
        'div',
        { class: 'lp-wrap lp-foot-in' },
        h('span', { class: 'lp-logo' }, img('logo.svg', ''), h('span', {}, 'AGRO 360 AI')),
        h('small', {}, 'Multi-tenant agro-retail ERP · Medhavya Systems'),
      ),
    ),
  );

  // a real recording, when one has been put next to the other assets (tour.mp4), takes the place of the drawn tour
  fetch('/src/assets/tour.mp4', { method: 'HEAD' })
    .then((r) => {
      if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('video')) return;
      const video = h('video', {
        class: 'lp-video',
        src: '/src/assets/tour.mp4',
        muted: true,
        autoplay: true,
        loop: true,
        playsinline: true,
        controls: true,
        'aria-label': 'Product tour',
      });
      root.querySelector('.lp-frame')?.replaceChildren(video);
    })
    .catch(() => {});

  // the hero reel leans toward the pointer
  const frame = root.querySelector('.lp-frame');
  if (!reduced() && matchMedia('(hover: hover)').matches)
    root.querySelector('.lp-hero').addEventListener('pointermove', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      frame.style.setProperty('--mx', String(((e.clientX - r.left) / r.width - 0.5).toFixed(3)));
      frame.style.setProperty('--my', String(((e.clientY - r.top) / Math.max(r.height, 1) - 0.5).toFixed(3)));
    });
  return root;
}
