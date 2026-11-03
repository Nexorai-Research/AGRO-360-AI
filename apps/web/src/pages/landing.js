// Public landing page, shown before sign-in. Everything is built with the h() helper (text nodes only) and local SVG assets, so the strict CSP stays in force.
import { h } from '../ui.js';

const A = (name, alt = '', cls) => h('img', { src: `/src/assets/${name}`, alt, class: cls, loading: 'lazy', decoding: 'async' });
const arrow = () => h('span', { class: 'lp-arrow', 'aria-hidden': 'true' }, '➜');
const go = (id) =>
  document.getElementById(id)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });

const MODULES = [
  {
    img: 'card-stock.svg',
    tag: 'Stock & batches',
    title: 'Inventory that knows every batch',
    text: 'Batch and expiry on every bag, FEFO selling, quarantine for damaged goods, approved adjustments and live valuation.',
  },
  {
    img: 'card-purchase.svg',
    tag: 'Purchases',
    title: 'Suppliers, orders and three-way match',
    text: 'Approval-controlled orders, goods receipts with quality split, bill matching, returns with debit notes and a supplier ledger.',
  },
  {
    img: 'card-sales.svg',
    tag: 'Sales & GST',
    title: 'Counter billing with the books built in',
    text: 'Every invoice posts stock, cost and accounting in one transaction. Regulated products and licences are checked at the counter.',
  },
];
const STEPS = [
  ['01', 'Set up the franchise', 'Branches, warehouses, financial year, GST and number series are configured once and obeyed by every module.'],
  ['02', 'Buy and receive', 'Raise an order, receive goods by batch, match the supplier bill, and the stock and payables update together.'],
  ['03', 'Sell with confidence', 'Bill at the counter with FEFO batches, correct tax and licence checks; nothing half-posts.'],
  ['04', 'Know where you stand', 'Ledgers, ageing, stock valuation and registers that tie back to the books.'],
];
const FACTS = [
  ['16', 'modules planned across the agro-retail chain'],
  ['1', 'database transaction per sale or purchase posting'],
  ['0', 'editing of posted ledgers: corrections are reversals'],
  ['100%', 'tenant isolation enforced by the database'],
];

export function landing({ message, onSignIn }) {
  const signIn = () => onSignIn();
  const track = h('div', { class: 'lp-track', tabindex: '0', role: 'group', 'aria-label': 'Modules' }, MODULES.map(card));
  const scroll = (dir) => track.scrollBy({ left: dir * Math.min(380, track.clientWidth), behavior: 'smooth' });

  return h(
    'div',
    { class: 'landing' },
    // ---- hero ------------------------------------------------------------------------------------------------------------------
    h(
      'header',
      { class: 'lp-hero' },
      A('hero.svg', '', 'lp-hero-img'),
      h('div', { class: 'lp-hero-shade' }),
      h(
        'div',
        { class: 'lp-wrap' },
        h(
          'nav',
          { class: 'lp-nav', 'aria-label': 'Site' },
          h('a', { class: 'lp-logo', href: '/', 'aria-label': 'AGRO 360 AI home' }, A('logo.svg', ''), h('span', {}, 'AGRO 360 AI')),
          h(
            'div',
            { class: 'lp-links' },
            h('button', { type: 'button', onClick: () => go('lp-modules') }, 'Modules'),
            h('button', { type: 'button', onClick: () => go('lp-solutions') }, 'Solutions'),
            h('button', { type: 'button', onClick: () => go('lp-how') }, 'How it works'),
            h('button', { type: 'button', onClick: () => go('lp-why') }, 'Why AGRO 360'),
          ),
          h('button', { type: 'button', class: 'lp-btn lp-btn-green', onClick: signIn }, 'Sign in', arrow()),
        ),
        h(
          'div',
          { class: 'lp-hero-copy' },
          h('span', { class: 'lp-pill' }, 'Built for agro-retail franchises'),
          h('h1', {}, 'Run your agro business', h('br'), 'from seed to shelf'),
          h(
            'p',
            {},
            'One system for stock, purchases, sales and accounts — with batch and expiry on every bag, GST-ready billing and books that always balance.',
          ),
          message ? h('p', { class: 'lp-error', role: 'alert' }, message) : null,
          h(
            'div',
            { class: 'lp-cta' },
            h('button', { type: 'button', class: 'lp-btn lp-btn-green big', onClick: signIn }, 'Sign in to AGRO 360', arrow()),
            h('button', { type: 'button', class: 'lp-btn lp-btn-ghost big', onClick: () => go('lp-modules') }, 'Explore modules', arrow()),
          ),
        ),
        h(
          'ul',
          { class: 'lp-chips', 'aria-label': 'Highlights' },
          h('li', {}, 'GST-ready invoicing'),
          h('li', {}, 'Batch & expiry tracking'),
          h('li', {}, 'Three-way purchase match'),
        ),
      ),
    ),

    // ---- yellow strip --------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-strip', 'aria-label': 'At a glance' },
      h(
        'div',
        { class: 'lp-wrap lp-strip-in' },
        h(
          'div',
          { class: 'lp-strip-item' },
          h('span', { class: 'lp-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
          h('p', {}, 'Every sale and purchase', h('br'), 'posts balanced books'),
        ),
        A('badge.svg', 'Stock, purchase, sales and finance', 'lp-badge'),
        h(
          'div',
          { class: 'lp-strip-item right' },
          h('p', {}, 'Healthy margins with', h('br'), 'fresh, traceable stock'),
          h('span', { class: 'lp-mini' }, A('card-stock.svg', '')),
        ),
      ),
    ),

    // ---- modules -------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec', id: 'lp-modules' },
      h(
        'div',
        { class: 'lp-wrap' },
        h(
          'div',
          { class: 'lp-sec-head' },
          h('div', {}, h('span', { class: 'lp-tag' }, 'Our modules'), h('h2', {}, 'Everything a franchise needs,', h('br'), 'connected end to end')),
          h(
            'div',
            { class: 'lp-arrows' },
            h('button', { type: 'button', 'aria-label': 'Previous modules', onClick: () => scroll(-1) }, '‹'),
            h('button', { type: 'button', 'aria-label': 'Next modules', onClick: () => scroll(1) }, '›'),
          ),
        ),
        track,
      ),
    ),

    // ---- solutions -----------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec lp-solutions', id: 'lp-solutions' },
      h(
        'div',
        { class: 'lp-wrap' },
        h('span', { class: 'lp-mono-tag' }, 'OUR SOLUTIONS'),
        h('h2', { class: 'lp-big' }, 'Validating what the', h('br'), 'shop floor does daily'),
        h(
          'div',
          { class: 'lp-tiles' },
          tile(
            'card-stock.svg',
            '[ STOCK & EXPIRY ]',
            'FEFO batches, near-expiry alerts and quarantine, so old stock sells first and expired stock never does.',
          ),
          tile('card-purchase.svg', '[ SUPPLY CHAIN ]', 'From purchase order to supplier payment: approvals, receipts, matching, returns and ledgers.'),
        ),
      ),
    ),

    // ---- how it works --------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec lp-dark', id: 'lp-how' },
      h(
        'div',
        { class: 'lp-wrap' },
        h('span', { class: 'lp-tag lp-tag-y' }, 'How it works'),
        h('h2', { class: 'lp-light' }, 'Four steps from setup to insight'),
        h(
          'ol',
          { class: 'lp-steps' },
          STEPS.map(([n, t, d]) => h('li', {}, h('b', {}, n), h('h3', {}, t), h('p', {}, d))),
        ),
      ),
    ),

    // ---- why -----------------------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-sec', id: 'lp-why' },
      h(
        'div',
        { class: 'lp-wrap' },
        h('span', { class: 'lp-tag' }, 'Why AGRO 360 AI'),
        h('h2', {}, 'Built so the numbers can be trusted'),
        h(
          'div',
          { class: 'lp-facts' },
          FACTS.map(([n, t]) => h('div', {}, h('strong', {}, n), h('span', {}, t))),
        ),
      ),
    ),

    // ---- final CTA + footer --------------------------------------------------------------------------------------------------
    h(
      'section',
      { class: 'lp-final' },
      h(
        'div',
        { class: 'lp-wrap' },
        h('h2', {}, 'Ready to run your shop on one system?'),
        h('button', { type: 'button', class: 'lp-btn lp-btn-dark big', onClick: signIn }, 'Sign in', arrow()),
      ),
    ),
    h(
      'footer',
      { class: 'lp-foot' },
      h(
        'div',
        { class: 'lp-wrap lp-foot-in' },
        h('span', { class: 'lp-logo' }, A('logo.svg', ''), h('span', {}, 'AGRO 360 AI')),
        h('small', {}, 'Multi-tenant agro-retail ERP · Medhavya Systems'),
      ),
    ),
  );
}

function card(m) {
  return h(
    'article',
    { class: 'lp-card' },
    h('div', { class: 'lp-card-img' }, A(m.img, '')),
    h('span', { class: 'lp-card-tag' }, m.tag),
    h('h3', {}, m.title),
    h('p', {}, m.text),
  );
}
function tile(img, label, text) {
  return h(
    'article',
    { class: 'lp-tile' },
    A(img, ''),
    h('div', { class: 'lp-tile-shade' }),
    h('div', { class: 'lp-tile-copy' }, h('span', {}, label), h('p', {}, text)),
    h('span', { class: 'lp-tile-go', 'aria-hidden': 'true' }, '→'),
  );
}
