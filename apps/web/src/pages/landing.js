// Public landing page, shown before sign-in: a cinematic misty hero that recedes as you scroll into a clean white "solutions" surface. Built with the h() helper
// (text nodes only) and local SVG assets, so the strict CSP stays in force.
import { h } from '../ui.js';

const img = (name, alt = '', cls) => h('img', { src: `/src/assets/${name}`, alt, class: cls, decoding: 'async' });
const arrow = (cls = 'lp-go') => h('span', { class: cls, 'aria-hidden': 'true' }, '→');
const go = (id) =>
  document.getElementById(id)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });

const MODULES = [
  [
    '01',
    'INVENTORY',
    'Every batch, every expiry',
    'Batch and expiry on every bag, FEFO selling, quarantine for damaged stock, approved adjustments and live valuation.',
  ],
  [
    '02',
    'PURCHASES',
    'Order, receive, match, pay',
    'Approval-controlled orders, goods receipts with a quality split, three-way bill matching, returns and a supplier ledger.',
  ],
  [
    '03',
    'SALES & GST',
    'Counter billing, books included',
    'An invoice posts stock, cost and accounting in one transaction. Licences for regulated products are checked at the counter.',
  ],
  ['04', 'FINANCE', 'Books that always balance', 'Balanced, immutable journals, period locks and sub-ledgers; corrections are reversals, never edits.'],
  ['05', 'CATALOGUE', 'One master for every product', 'Categories, units and conversions, HSN and GST, price lists, barcodes and bulk import and export.'],
  ['06', 'ACCESS', 'Roles, branches, approvals', 'Role-based access with branch scope, maker-checker approvals and an audit trail on every sensitive change.'],
];
const STEPS = [
  ['01', 'Set up the franchise', 'Branches, warehouses, financial year, GST and number series are configured once and obeyed by every module.'],
  ['02', 'Buy and receive', 'Raise an order, receive goods by batch, match the supplier bill; stock and payables update together.'],
  ['03', 'Sell with confidence', 'Bill with FEFO batches, correct tax and licence checks. Nothing is ever half-posted.'],
  ['04', 'Know where you stand', 'Ledgers, ageing, stock valuation and registers that tie back to the books.'],
];
const FACTS = [
  ['16', 'modules planned across the agro-retail chain'],
  ['1', 'database transaction for every sale or purchase posting'],
  ['0', 'edits to posted ledgers; corrections are reversals'],
  ['100%', 'tenant isolation, enforced by the database'],
];

export function landing({ message, onSignIn }) {
  const signIn = () => onSignIn();
  return h(
    'div',
    { class: 'landing' },

    // ---- hero ---------------------------------------------------------------------------------------------------------------------
    h(
      'header',
      { class: 'lp-hero' },
      img('hero-mist.svg', '', 'lp-hero-img'),
      h(
        'div',
        { class: 'lp-wrap lp-hero-in' },
        h(
          'nav',
          { class: 'lp-nav', 'aria-label': 'Site' },
          h('a', { class: 'lp-logo', href: '/', 'aria-label': 'AGRO 360 AI home' }, img('logo.svg', ''), h('span', {}, 'AGRO 360 AI')),
          h(
            'div',
            { class: 'lp-links' },
            h('button', { type: 'button', onClick: () => go('lp-solutions') }, 'Solutions'),
            h('button', { type: 'button', onClick: () => go('lp-modules') }, 'Modules'),
            h('button', { type: 'button', onClick: () => go('lp-how') }, 'How it works'),
            h('button', { type: 'button', onClick: () => go('lp-why') }, 'Why us'),
          ),
          h('button', { type: 'button', class: 'lp-pillbtn', onClick: signIn }, 'Sign in'),
        ),
        h(
          'div',
          { class: 'lp-hero-copy' },
          h('span', { class: 'lp-mono-tag' }, 'AGRO-RETAIL ERP'),
          h('h1', {}, 'Run your agro business, from seed to shelf.'),
          h(
            'p',
            {},
            'Stock, purchases, sales and accounts in one calm system — batch and expiry on every bag, GST-ready billing and books that always balance.',
          ),
          message ? h('p', { class: 'lp-error', role: 'alert' }, message) : null,
          h(
            'div',
            { class: 'lp-cta' },
            h('button', { type: 'button', class: 'lp-pillbtn lp-pillbtn-lime', onClick: signIn }, 'Sign in to AGRO 360', arrow('lp-go dark')),
            h('button', { type: 'button', class: 'lp-link', onClick: () => go('lp-solutions') }, 'Explore the platform ↓'),
          ),
        ),
        h(
          'ul',
          { class: 'lp-specs', 'aria-label': 'Highlights' },
          h('li', {}, 'GST-READY INVOICING', h('i', {}, '+')),
          h('li', {}, 'BATCH & EXPIRY TRACKING', h('i', {}, '+')),
          h('li', {}, 'THREE-WAY PURCHASE MATCH', h('i', {}, '+')),
        ),
        h('div', { class: 'lp-scroll', 'aria-hidden': 'true' }, 'SCROLL'),
      ),
    ),

    // everything after the hero slides over it
    h(
      'div',
      { class: 'lp-after' },

      h(
        'section',
        { class: 'lp-sec', id: 'lp-solutions' },
        h(
          'div',
          { class: 'lp-wrap' },
          h('span', { class: 'lp-mono-tag lime' }, 'OUR SOLUTIONS'),
          h('h2', { class: 'lp-big' }, 'Validating what the', h('br'), 'shop floor does daily'),
          h(
            'div',
            { class: 'lp-tiles' },
            tile(
              'tile-leaf.svg',
              '[ STOCK & EXPIRY ]',
              'FEFO batches, near-expiry alerts and quarantine — old stock sells first and expired stock never does.',
            ),
            tile('tile-terrace.svg', '[ SUPPLY CHAIN ]', 'From purchase order to supplier payment: approvals, receipts, matching, returns and ledgers.'),
          ),
        ),
      ),

      h(
        'section',
        { class: 'lp-sec lp-soft', id: 'lp-modules' },
        h(
          'div',
          { class: 'lp-wrap' },
          h('span', { class: 'lp-mono-tag lime' }, 'MODULES'),
          h('h2', { class: 'lp-big' }, 'Everything a franchise needs,', h('br'), 'connected end to end'),
          h(
            'div',
            { class: 'lp-mods' },
            MODULES.map(([n, tag, title, text]) => h('article', {}, h('small', {}, `${n} / ${tag}`), h('h3', {}, title), h('p', {}, text))),
          ),
        ),
      ),

      h(
        'section',
        { class: 'lp-sec lp-dark', id: 'lp-how' },
        h(
          'div',
          { class: 'lp-wrap' },
          h('span', { class: 'lp-mono-tag lime' }, 'HOW IT WORKS'),
          h('h2', { class: 'lp-big light' }, 'Four steps from setup to insight'),
          h(
            'ol',
            { class: 'lp-steps' },
            STEPS.map(([n, t, d]) => h('li', {}, h('b', {}, n), h('h3', {}, t), h('p', {}, d))),
          ),
        ),
      ),

      h(
        'section',
        { class: 'lp-sec', id: 'lp-why' },
        h(
          'div',
          { class: 'lp-wrap' },
          h('span', { class: 'lp-mono-tag lime' }, 'WHY AGRO 360 AI'),
          h('h2', { class: 'lp-big' }, 'Built so the numbers', h('br'), 'can be trusted'),
          h(
            'div',
            { class: 'lp-facts' },
            FACTS.map(([n, t]) => h('div', {}, h('strong', {}, n), h('span', {}, t))),
          ),
        ),
      ),

      h(
        'section',
        { class: 'lp-final' },
        h(
          'div',
          { class: 'lp-wrap' },
          h('h2', {}, 'Ready to run your shop on one system?'),
          h('button', { type: 'button', class: 'lp-pillbtn lp-pillbtn-lime', onClick: signIn }, 'Sign in', arrow('lp-go dark')),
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
    ),
  );
}

function tile(src, label, text) {
  return h(
    'article',
    { class: 'lp-tile' },
    img(src, ''),
    h('div', { class: 'lp-tile-shade' }),
    h('div', { class: 'lp-tile-copy' }, h('span', {}, label), h('p', {}, text)),
    arrow('lp-tile-go'),
  );
}
