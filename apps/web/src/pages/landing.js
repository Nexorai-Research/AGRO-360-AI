// Public landing page, shown before sign-in. A dark, cinematic page with a self-playing product tour (landing-reel.js), live counters, a scroll-driven "day in your shop", a band of
// greetings in the 22 scheduled languages (click one and the whole page speaks it), and cards that light up under the pointer. Built with the h() helper (text nodes only), local
// assets and plain CSS animation, so the strict CSP stays in force. Every motion stops for visitors who ask for reduced motion.
import { h } from '../ui.js';
import { LANGS, getLang, setLang } from '../i18n.js';
import { useLanguage } from '../i18n-dom.js';
import { reel } from '../landing-reel.js';
import { heroScene } from '../landing-scene.js';
import { smoothScroll } from '../landing-scroll.js';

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
// the photograph (and for one card a film) that colours in a module card under the pointer, in the same order as MODULES
const MOD_MEDIA = [
  { image: 'p-seedlings.jpg', pos: '50% 60%' },
  { image: 'p-fertiliser.jpg', pos: '50% 45%' },
  { image: 'p-harvest.jpg', pos: '50% 55%' },
  { image: 'p-sunset-tractor.jpg', pos: '50% 60%' },
  { image: 'p-planting.jpg', film: 'planting.mp4', pos: '50% 50%' },
  { image: 'p-sprinkler.jpg', pos: '50% 50%' },
];
// the picture behind "a day in your shop" changes with the hour
const DAY_IMAGES = ['p-paddy.jpg', 'p-farmer-spray.jpg', 'p-pivot.jpg', 'p-sprinkler-field.jpg'];
const STRIP = ['Seeds', 'Fertilisers', 'Pesticides', 'Cattle feed', 'Farm tools', 'Irrigation', 'Batch & expiry', 'GST billing', 'Credit ledger'];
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
  if (reduced()) {
    el.classList.add('in');
    return el; // the element itself: with reduced motion it must still be placed on the page
  }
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

/** A module card: a dim black-and-white photograph rests behind it; under the pointer the colour of the photograph spreads out from the pointer until it fills the whole card. */
function modCard(tag, title, text, path, media, drift = 0) {
  const bw = h('img', { class: 'lp-mod-bw', src: `/src/assets/${media.image}`, alt: '', decoding: 'async', loading: 'lazy', draggable: 'false' });
  let clr;
  if (media.film) {
    clr = h('video', {
      class: 'lp-mod-clr',
      muted: true,
      loop: true,
      playsinline: true,
      preload: 'none',
      poster: `/src/assets/${media.image}`,
      'aria-hidden': 'true',
      tabindex: '-1',
    });
    clr.muted = true;
    clr.src = `/src/assets/video/${media.film}`;
  } else clr = h('img', { class: 'lp-mod-clr', src: `/src/assets/${media.image}`, alt: '', decoding: 'async', loading: 'lazy', draggable: 'false' });
  bw.style.objectPosition = clr.style.objectPosition = media.pos;
  const card = h(
    'article',
    { class: 'lp-mod', 'data-px': String(drift) },
    bw,
    clr,
    h('i', { class: 'lp-mod-scrim', 'aria-hidden': 'true' }),
    h('div', { class: 'lp-mod-in' }, svgIcon(path), h('small', {}, tag), h('h3', {}, title), h('p', {}, text)),
  );
  const at = (e) => {
    const r = card.getBoundingClientRect();
    card.style.setProperty('--x', `${e.clientX - r.left}px`);
    card.style.setProperty('--y', `${e.clientY - r.top}px`);
  };
  const on = (e) => {
    at(e);
    card.classList.add('on');
    if (media.film && !reduced()) clr.play().catch(() => {});
  };
  const off = () => {
    card.classList.remove('on');
    if (media.film) clr.pause();
  };
  card.addEventListener('pointerenter', on);
  card.addEventListener('pointerdown', on); // touch screens have no hover: a touch colours the card
  card.addEventListener('pointermove', at);
  card.addEventListener('pointerleave', off);
  card.addEventListener('pointercancel', off);
  document.addEventListener('pointerdown', (e) => card.isConnected && !card.contains(e.target) && off());
  return card;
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

/** The light / dark switch: both pictures are in the button, the stylesheet shows the one for the other theme. */
function themeButton(onTheme) {
  const ns = 'http://www.w3.org/2000/svg';
  const icon = (cls, d) => {
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 20 20');
    s.setAttribute('class', `lp-theme-ico ${cls}`);
    s.setAttribute('aria-hidden', 'true');
    for (const part of d) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', part);
      s.append(p);
    }
    return s;
  };
  return h(
    'button',
    {
      type: 'button',
      class: 'lp-pill lp-theme',
      'aria-label': 'Switch between light and dark theme',
      title: 'Light / dark theme',
      onClick: () => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        onTheme?.(next);
        // the switch must work even when the page was handed no handler (an older cached main.js): then it sets and remembers the theme itself
        if (document.documentElement.dataset.theme !== next) {
          try {
            localStorage.setItem('agro360.theme', next);
          } catch {
            /* not remembered */
          }
          document.documentElement.dataset.theme = next;
          document.documentElement.dataset.themeChoice = next;
        }
      },
    },
    icon('sun', [
      'M10 6.2 A3.8 3.8 0 1 0 10 13.8 A3.8 3.8 0 1 0 10 6.2',
      'M10 1.5 V3.4 M10 16.6 V18.5 M1.5 10 H3.4 M16.6 10 H18.5 M4 4 L5.4 5.4 M14.6 14.6 L16 16 M16 4 L14.6 5.4 M5.4 14.6 L4 16',
    ]),
    icon('moon', ['M16.5 11.6 A6.8 6.8 0 1 1 8.4 3.5 A5.4 5.4 0 0 0 16.5 11.6 Z']),
  );
}

export function landing({ message, onSignIn, onTheme }) {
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
    // read the choice again: the person may have picked another language while this one was loading
    select.value = getLang();
    band.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.code === getLang()));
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

  // the photograph behind this section changes with the hour of the day
  const dayBg = h(
    'div',
    { class: 'lp-day-bg', 'aria-hidden': 'true' },
    DAY_IMAGES.map((f, i) =>
      h('img', { src: `/src/assets/${f}`, alt: '', class: i === 0 ? 'on' : '', decoding: 'async', loading: 'lazy', draggable: 'false' }),
    ),
    h('i', {}),
  );
  const dayLine = h('i', { class: 'lp-day-line' });
  const day = h(
    'ol',
    { class: 'lp-day', 'data-px': '0.05' },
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
  // the picture is the one of the step nearest the middle of the screen
  const dayImgs = [...dayBg.querySelectorAll('img')];
  let dayRaf = 0;
  const pickDay = () => {
    dayRaf = 0;
    if (!day.isConnected) return;
    const mid = innerHeight / 2;
    let best = 0;
    let gap = Infinity;
    [...day.children]
      .filter((n) => n.tagName === 'LI')
      .forEach((li, i) => {
        const r = li.getBoundingClientRect();
        const d = Math.abs(r.top + r.height / 2 - mid);
        if (d < gap) [best, gap] = [i, d];
      });
    dayImgs.forEach((im, k) => im.classList.toggle('on', k === best));
  };
  addEventListener(
    'scroll',
    () => {
      if (!dayRaf) dayRaf = requestAnimationFrame(pickDay);
    },
    { passive: true },
  );

  // a thin line under the header shows how far down the page the visitor is; the header gets an outline once the page has moved
  const progressBar = h('i', { class: 'lp-progress', 'aria-hidden': 'true' });
  let barRaf = 0;
  const paintBar = () => {
    barRaf = 0;
    const max = document.documentElement.scrollHeight - innerHeight;
    progressBar.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max).toFixed(4) : 0})`;
    root.querySelector('.lp-top')?.classList.toggle('moved', scrollY > 8);
  };
  addEventListener(
    'scroll',
    () => {
      if (root.isConnected && !barRaf) barRaf = requestAnimationFrame(paintBar);
    },
    { passive: true },
  );

  const root = h(
    'div',
    { class: 'landing' },

    // ---- navigation -------------------------------------------------------------------------------------------------------------------------------
    h(
      'header',
      { class: 'lp-top' },
      progressBar,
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
        h('div', { class: 'lp-right' }, select, themeButton(onTheme), h('button', { type: 'button', class: 'lp-pill', onClick: () => onSignIn() }, 'Sign in')),
      ),
    ),

    // ---- cinematic hero: a drone flight over the field, driven by scroll ----------------------------------------------------------------------------
    heroScene([
      h('span', { class: 'lp-tag' }, h('i', {}), 'AGRO-RETAIL ERP · MADE FOR INDIA'),
      h('h1', {}, 'Run your agro shop, from seed to shelf.'),
      h('p', { class: 'lp-sub' }, 'One calm system for agro retail: batch and expiry on every bag, GST-ready billing and books that always balance.'),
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
    ]).el,

    // ---- product tour ---------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-hero', id: 'lp-tour' },
      h(
        'div',
        { class: 'lp-wrap lp-hero-grid' },
        h(
          'div',
          { class: 'lp-hero-copy', 'data-px': '0.04' },
          h('span', { class: 'lp-tag' }, h('i', {}), 'SEE IT WORK'),
          h('h2', {}, 'Every counter, every bag, every rupee in step.'),
          h('p', { class: 'lp-for' }, h('span', {}, 'Built for'), h('span', { class: 'lp-rotwrap' }, rot)),
          message ? h('p', { class: 'lp-error', role: 'alert' }, message) : null,
          h(
            'ul',
            { class: 'lp-chips', 'aria-label': 'Highlights' },
            h('li', {}, 'GST-ready invoicing'),
            h('li', {}, 'Batch & expiry tracking'),
            h('li', {}, 'Three-way purchase match'),
          ),
        ),
        h('div', { class: 'lp-hero-reel', 'data-px': '0.12' }, h('div', { class: 'lp-frame' }, tour.el)),
      ),
    ),

    // ---- numbers ----------------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec lp-facts-sec' },
      h(
        'div',
        { class: 'lp-wrap lp-facts' },
        FACTS.map(([n, s, t], i) => reveal(h('div', { 'data-px': String(0.04 + (i % 2) * 0.04) }, counter(n, s), h('span', {}, t)), i * 90)),
      ),
    ),

    // ---- a moving strip of what the shop sells ---------------------------------------------------------------------------------------------------
    h(
      'div',
      { class: 'lp-strip', 'aria-hidden': 'true' },
      h(
        'div',
        { class: 'lp-strip-track' },
        [0, 1].flatMap(() => STRIP.map((w) => h('span', {}, w, h('i', {})))),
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
            { class: 'lp-head', 'data-px': '0.1' },
            h('span', { class: 'lp-tag' }, h('i', {}), 'MODULES'),
            h('h2', {}, 'Everything a franchise needs, connected end to end'),
          ),
        ),
        h(
          'div',
          { class: 'lp-mods' },
          MODULES.map(([tag, t, d, path], i) => reveal(modCard(tag, t, d, path, MOD_MEDIA[i], 0.03), (i % 3) * 90)),
        ),
      ),
    ),

    // ---- a day in the shop ------------------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec lp-daysec', id: 'lp-day' },
      dayBg,
      h(
        'div',
        { class: 'lp-wrap lp-day-grid' },
        reveal(
          h(
            'div',
            { class: 'lp-head left', 'data-px': '0.12' },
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
            { class: 'lp-head', 'data-px': '0.1' },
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
      h('video', {
        class: 'lp-final-film',
        poster: '/src/assets/p-old-tractor.jpg',
        muted: true,
        loop: true,
        playsinline: true,
        preload: 'none',
        'aria-hidden': 'true',
        tabindex: '-1',
      }),
      h('i', { class: 'lp-final-shade', 'aria-hidden': 'true' }),
      h(
        'div',
        { class: 'lp-wrap' },
        reveal(
          h(
            'div',
            { class: 'lp-final-in', 'data-px': '0.06' },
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
  // the closing film downloads and plays only when the visitor gets near it (it is 5 MB; the hero film is the only one loaded up front)
  const finalFilm = root.querySelector('.lp-final-film');
  finalFilm.muted = true;
  if (!reduced()) {
    new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting && !finalFilm.getAttribute('src')) finalFilm.src = '/src/assets/video/tractor.mp4';
        (e.isIntersecting ? finalFilm.play() : Promise.resolve(finalFilm.pause())).catch(() => {});
      },
      { rootMargin: '300px 0px' },
    ).observe(finalFilm);
  }
  // gentle parallax on the two photographic bands: the picture drifts a little slower than the page (the hero film stays still). Transform-only, one scroll loop, off for reduced motion.
  if (!reduced()) {
    const bands = [...root.querySelectorAll('.lp-daysec .lp-day-bg, .lp-final')].map((el) => ({ el, on: false }));
    let pRaf = 0;
    const drift = () => {
      pRaf = 0;
      for (const b of bands) {
        if (!b.on) continue;
        const r = b.el.getBoundingClientRect();
        const t = (r.top + r.height / 2 - innerHeight / 2) / innerHeight; // -1 .. 1 around the middle of the screen
        b.el.style.setProperty('--py', `${(-t * 7).toFixed(2)}%`);
      }
    };
    const io = new IntersectionObserver((es) => {
      for (const e of es) bands.find((b) => b.el === e.target).on = e.isIntersecting;
      if (!pRaf) pRaf = requestAnimationFrame(drift);
    });
    bands.forEach((b) => io.observe(b.el));
    addEventListener(
      'scroll',
      () => {
        if (!pRaf && root.isConnected) pRaf = requestAnimationFrame(drift);
      },
      { passive: true },
    );
  }
  // buttery inertial scrolling for as long as this page is on screen
  requestAnimationFrame(() => smoothScroll(() => root.isConnected));
  return root;
}
