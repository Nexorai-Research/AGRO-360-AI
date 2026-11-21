// The landing page's product tour: a small player that "films" five moments of a shop's day with the real shapes of the application (a bill, a batch list, dues, a purchase match, the books),
// drawn from plain DOM and timed with timers, so it needs no video file, works offline and stays inside the strict CSP. A real recording can replace it: drop tour.mp4 (and tour.webm) into
// apps/web/src/assets and the page uses the video instead.
import { h } from './ui.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** Counts a number up inside `el` over `ms` (at once when asked for the final picture). */
function countTo(el, to, ms, fmt = inr, instant = false) {
  if (instant || ms <= 0) {
    el.textContent = fmt(to);
    return;
  }
  const t0 = performance.now();
  const tick = (now) => {
    const k = Math.min(1, (now - t0) / ms);
    el.textContent = fmt(to * (1 - (1 - k) ** 3));
    if (k < 1 && el.isConnected) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Each scene builds its picture into `stage` and says what happens when: at(ms, fn). `fast` draws the final picture at once. */
const SCENES = [
  {
    id: 'bill',
    chapter: 'Bill',
    title: 'Bill a customer in seconds',
    caption: 'Batch and expiry chosen for you (first-expiry-first-out), GST worked out, stock and books updated in one go.',
    ms: 8200,
    build(stage, at, fast) {
      const lines = [
        ['Urea 46% 45 kg', '2 × ₹890', 1780, 'B-0412 · exp 03/27'],
        ['Paddy seed PR-126 1 kg', '3 × ₹210', 630, 'B-0377 · exp 08/27'],
        ['Mancozeb 75% WP 500 g', '1 × ₹340', 340, 'B-0291 · exp 01/28'],
      ];
      const list = h('ul', { class: 'rl-lines' });
      const total = h('strong', { class: 'rl-total' }, inr(0));
      const gst = h('span', { class: 'rl-gst' }, 'GST ₹0');
      const pay = h('button', { type: 'button', class: 'rl-pay', tabindex: '-1', 'aria-hidden': 'true' }, 'Pay · UPI');
      const stamp = h('div', { class: 'rl-stamp', 'aria-hidden': 'true' }, 'PAID');
      const toast = h('div', { class: 'rl-toast' }, h('i', {}, '✓'), h('span', {}, 'Invoice INV/2627/000214 posted: stock, cost and books updated.'));
      stage.append(
        h(
          'div',
          { class: 'rl-pos' },
          h('div', { class: 'rl-pane' }, h('small', {}, 'COUNTER 1 · WALK-IN'), list),
          h('div', { class: 'rl-pane rl-sum' }, h('small', {}, 'TOTAL'), total, gst, pay, stamp),
        ),
        toast,
      );
      let sum = 0;
      lines.forEach(([name, qty, amt, batch], i) => {
        const li = h('li', {}, h('div', {}, h('b', {}, name), h('em', {}, batch)), h('span', {}, qty), h('strong', {}, inr(amt)));
        list.append(li);
        at(700 + i * 1100, () => {
          li.classList.add('in');
          sum += amt;
          countTo(total, sum, fast ? 0 : 700, inr, fast);
          gst.textContent = `GST ${inr(sum * 0.05)}`;
        });
      });
      at(4600, () => pay.classList.add('hit'));
      at(5200, () => stamp.classList.add('in'));
      at(5700, () => toast.classList.add('in'));
    },
  },
  {
    id: 'stock',
    chapter: 'Stock',
    title: 'Expiry never surprises you',
    caption: 'Every bag has a batch and an expiry. The oldest sells first, and anything near expiry is flagged before it costs you.',
    ms: 8000,
    build(stage, at) {
      const rows = [
        ['Urea 46% 45 kg', 'B-0412', 88, ''],
        ['Paddy seed PR-126', 'B-0377', 61, ''],
        ['Imidacloprid 17.8% SL', 'B-0188', 22, 'warn'],
        ['Mancozeb 75% WP', 'B-0291', 9, 'bad'],
      ];
      const list = h('ul', { class: 'rl-batches' });
      const flag = h(
        'div',
        { class: 'rl-banner' },
        h('b', {}, 'Near expiry · 9 days'),
        h('span', {}, 'Sell first: 12 packs, ₹9,840 at risk'),
        h('em', {}, 'Move to Branch 2 →'),
      );
      stage.append(h('div', { class: 'rl-pane rl-wide' }, h('small', {}, 'STOCK · BY BATCH AND EXPIRY'), list), flag);
      rows.forEach(([name, batch, days, tone], i) => {
        const bar = h('i', { class: `rl-bar ${tone}`, 'data-days': String(days) });
        const li = h('li', {}, h('div', {}, h('b', {}, name), h('em', {}, batch)), h('span', { class: 'rl-track' }, bar), h('strong', {}, `${days} d`));
        list.append(li);
        at(400 + i * 500, () => {
          li.classList.add('in');
          bar.style.width = `${Math.max(6, days)}%`;
        });
      });
      at(3800, () => list.children[3].classList.add('flash'));
      at(4300, () => flag.classList.add('in'));
    },
  },
  {
    id: 'dues',
    chapter: 'Dues',
    title: 'Collect what you are owed',
    caption: 'See who owes the most and for how long, and send a reminder from the same screen.',
    ms: 8000,
    build(stage, at, fast) {
      const people = [
        ['Ravi Patil', 4250, 92],
        ['Sunita More', 3150, 68],
        ['Anil Kale', 2900, 61],
        ['Meena Jadhav', 1500, 33],
      ];
      const total = h('strong', { class: 'rl-total' }, inr(0));
      const list = h('ul', { class: 'rl-dues' });
      const sent = h('div', { class: 'rl-toast' }, h('i', {}, '✓'), h('span', {}, 'Reminder sent to Ravi Patil on WhatsApp · promise to pay by Friday'));
      stage.append(h('div', { class: 'rl-pane rl-wide' }, h('div', { class: 'rl-head' }, h('small', {}, 'COLLECT FROM'), total), list), sent);
      let sum = 0;
      people.forEach(([name, due, pct], i) => {
        const bar = h('i', { class: 'rl-bar warm' });
        const li = h(
          'li',
          {},
          h('b', {}, name),
          h('span', { class: 'rl-track' }, bar),
          h('strong', {}, inr(due)),
          i === 0 ? h('button', { type: 'button', class: 'rl-remind', tabindex: '-1', 'aria-hidden': 'true' }, 'Remind') : null,
        );
        list.append(li);
        at(500 + i * 600, () => {
          li.classList.add('in');
          bar.style.width = `${pct}%`;
          sum += due;
          countTo(total, sum, fast ? 0 : 500, inr, fast);
        });
      });
      at(4200, () => list.querySelector('.rl-remind')?.classList.add('hit'));
      at(4900, () => sent.classList.add('in'));
    },
  },
  {
    id: 'match',
    chapter: 'Purchase',
    title: 'Pay only for what you received',
    caption: 'Order, goods receipt and supplier bill are matched line by line before a single rupee is paid.',
    ms: 8000,
    build(stage, at) {
      const cards = [
        ['PURCHASE ORDER', 'PO/2627/0042', '200 bags · ₹1,78,000'],
        ['GOODS RECEIPT', 'GRN/2627/0038', '196 accepted · 4 damaged'],
        ['SUPPLIER BILL', 'BILL-7781', '196 bags · ₹1,74,440'],
      ];
      const row = h('div', { class: 'rl-flow' });
      const ok = h(
        'div',
        { class: 'rl-banner ok' },
        h('b', {}, 'Three-way match'),
        h('span', {}, 'Quantity and rate agree · 4 damaged bags returned to supplier'),
        h('em', {}, 'Ready to pay ₹1,74,440'),
      );
      stage.append(h('div', { class: 'rl-pane rl-wide' }, h('small', {}, 'PURCHASES'), row), ok);
      cards.forEach(([tag, no, line], i) => {
        const c = h('div', { class: 'rl-card' }, h('small', {}, tag), h('b', {}, no), h('span', {}, line), h('i', { class: 'rl-tick' }, '✓'));
        row.append(c);
        if (i < 2) row.append(h('span', { class: 'rl-link' }));
        at(500 + i * 1100, () => {
          c.classList.add('in');
          if (i > 0) row.children[i * 2 - 1].classList.add('in');
        });
        at(2900 + i * 450, () => c.classList.add('ok'));
      });
      at(4600, () => ok.classList.add('in'));
    },
  },
  {
    id: 'books',
    chapter: 'Books',
    title: 'Books that always balance',
    caption: 'Every sale and purchase posts balanced entries. Posted books are never edited; a mistake is a reversal.',
    ms: 7800,
    build(stage, at, fast) {
      const dr = h('strong', { class: 'rl-total' }, inr(0));
      const cr = h('strong', { class: 'rl-total' }, inr(0));
      const badge = h('div', { class: 'rl-balance' }, h('i', {}, '='), h('span', {}, 'Balanced'));
      const lock = h(
        'div',
        { class: 'rl-banner ok' },
        h('b', {}, 'October is locked'),
        h('span', {}, 'No posting into a closed month. Corrections are reversals with a reason.'),
        h('em', {}, 'Audit trail on every change'),
      );
      stage.append(
        h(
          'div',
          { class: 'rl-pane rl-wide rl-tb' },
          h('small', {}, 'TRIAL BALANCE'),
          h('div', { class: 'rl-sides' }, h('div', {}, h('span', {}, 'Debit'), dr), badge, h('div', {}, h('span', {}, 'Credit'), cr)),
        ),
        lock,
      );
      at(600, () => {
        countTo(dr, 1248560, fast ? 0 : 2200, inr, fast);
        countTo(cr, 1248560, fast ? 0 : 2200, inr, fast);
      });
      at(3200, () => badge.classList.add('in'));
      at(4300, () => lock.classList.add('in'));
    },
  },
];

/** The player. Returns { el, play(i), pause, resume }. */
export function reel() {
  const stage = h('div', { class: 'rl-stage' });
  const title = h('h3', {}, '');
  const caption = h('p', {}, '');
  const fill = h('i', { class: 'rl-fill' });
  const playBtn = h('button', { type: 'button', class: 'rl-play', 'aria-label': 'Pause the tour' }, '❚❚');
  const timers = [];
  let idx = 0;
  let paused = false;
  let visible = false;
  let next = null;

  const clear = () => {
    timers.splice(0).forEach(clearTimeout);
    clearTimeout(next);
  };
  const chapters = SCENES.map((s, i) =>
    h('button', { type: 'button', class: 'rl-chap', onClick: () => show(i, true) }, h('span', {}, String(i + 1).padStart(2, '0')), s.chapter),
  );

  function show(i, byHand = false) {
    clear();
    idx = (i + SCENES.length) % SCENES.length;
    const s = SCENES[idx];
    stage.replaceChildren();
    chapters.forEach((c, k) => {
      c.classList.toggle('on', k === idx);
      c.setAttribute('aria-current', k === idx ? 'true' : 'false');
    });
    title.textContent = s.title;
    caption.textContent = s.caption;
    const fast = reduced();
    s.build(stage, (ms, fn) => (fast ? fn() : timers.push(setTimeout(fn, ms))), fast);
    fill.style.transition = 'none';
    fill.style.width = '0%';
    // a reduced-motion visitor sees the finished picture and moves on by hand
    if (fast) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        fill.style.transition = `width ${s.ms}ms linear`;
        fill.style.width = '100%';
      }),
    );
    if (byHand) paused = false;
    syncButton();
    schedule(s.ms);
  }
  function schedule(ms) {
    clearTimeout(next);
    if (!paused && visible) next = setTimeout(() => show(idx + 1), ms);
  }
  function syncButton() {
    playBtn.textContent = paused ? '▶' : '❚❚';
    playBtn.setAttribute('aria-label', paused ? 'Play the tour' : 'Pause the tour');
  }
  function pause() {
    if (paused) return;
    paused = true;
    clearTimeout(next);
    timers.splice(0).forEach(clearTimeout); // the scene freezes where it is
    const w = getComputedStyle(fill).width;
    fill.style.transition = 'none';
    fill.style.width = w;
    stage.classList.add('rl-paused');
    syncButton();
  }
  function resume() {
    if (!paused) return;
    paused = false;
    stage.classList.remove('rl-paused');
    show(idx); // simplest honest behaviour: the scene plays again from its start
  }
  playBtn.addEventListener('click', () => (paused ? resume() : pause()));

  const el = h(
    'div',
    { class: 'rl', role: 'region', 'aria-label': 'Product tour' },
    h('div', { class: 'rl-bar-top' }, h('i', {}), h('i', {}), h('i', {}), h('span', {}, 'AGRO 360 AI · live tour')),
    stage,
    h('div', { class: 'rl-meta' }, title, caption),
    h('div', { class: 'rl-progress' }, fill),
    h('div', { class: 'rl-foot' }, playBtn, h('nav', { class: 'rl-chaps', 'aria-label': 'Tour chapters' }, chapters)),
  );

  // plays only while it is on screen
  new IntersectionObserver(
    ([e]) => {
      visible = e.isIntersecting;
      if (visible && !reduced() && !stage.children.length) show(0);
      else if (visible && !paused) schedule(1500);
      else clearTimeout(next);
    },
    { threshold: 0.35 },
  ).observe(el);
  if (reduced()) show(0);
  return { el, play: (i = 0) => ((paused = false), show(i, true)), pause, resume };
}
