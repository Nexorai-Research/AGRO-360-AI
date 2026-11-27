// Collects every piece of English text a user can see, so it can be translated: the web app's own literals and the messages the API sends back (validation and
// business-rule errors). Writes apps/web/i18n/source.json - a sorted list of phrases; a `{0}`, `{1}` ... marks a value that is filled in at run time
// (template literals become "Invoice {0} - total {1}"). Run again whenever screens or messages change, then run translate.mjs: it only translates what is new.
// Usage: node scripts/i18n/extract.mjs
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const out = path.join(ROOT, 'apps', 'web', 'i18n', 'source.json');

const listFiles = (dir, ext, skip = () => false) => {
  const found = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== 'test') walk(p);
      } else if (ext.some((x) => p.endsWith(x)) && !skip(p)) found.push(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return found;
};

/** Things that are not for people to read: header names, content types, SVG path data, URL fragments, code-ish tokens. */
const NOISE =
  /^(Bearer|Idempotency|Content-Type|If-Match|application\/|SHA-|S256|M\d|[MLHVCSQTAZmlhvcsqtaz][ ]?-?\d[ \d.,-]*$)|^[A-Z][a-z]+(-[A-Z][a-z]+)+$|[{}]|=>|<\/?[a-z][^>]*>|\w=\S|==|;\s*$|\bfunction\b|^\{\d+\}[/?:]|https?:|\.(js|css|json|html)\b/;
// Text that starts with a small letter ("something broke", "took over 2 seconds") is text too, unless every word of it is a CSS class or an HTML tag ("btn small", "button, a, input").
const CSS_WORDS = new Set();
for (const f of listFiles(path.join(ROOT, 'apps', 'web', 'src'), ['.css']))
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/[.#]([a-z][\w-]*)/g)) CSS_WORDS.add(m[1]);
const TAGS = new Set(
  'a abbr b body button code details dialog div em fieldset form h1 h2 h3 h4 header i img input label legend li main nav ol option p path pre section select small span strong summary svg table tbody td textarea th thead tr ul'.split(
    ' ',
  ),
);
const codeWords = (s) =>
  s
    .split(/[\s,>+~]+/)
    .filter(Boolean)
    .every((w) => CSS_WORDS.has(w.replace(/[^a-z0-9_-]/g, '')) || TAGS.has(w) || /^[a-z]$/.test(w));
const keepWeb = (s) => {
  const bare = s.replace(/\{\d+\}/g, '');
  if (!/[A-Za-z]{2}/.test(s) || s.length > 240 || NOISE.test(bare)) return false;
  if (/^[A-Z0-9{‹›«»]/.test(s)) return true;
  return /\s/.test(s) && /[a-z]{3}/.test(s) && !codeWords(bare) && !/[.#][a-z]/.test(s.replace(/^e\.g\. /, '')) && !/(^|\s)[a-z]+-[a-z-]+(\s|$)/.test(bare);
};
const keepServer = (s) =>
  /[A-Za-z]{3}/.test(s) &&
  /\s/.test(s) &&
  s.length <= 300 &&
  !/[;=<>]|=>|\bfunction\b|\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bFROM\b|https?:|\$\d/.test(s.replace(/\{\d+\}/g, ''));

function literalsOf(file, keep, onlyIn) {
  const src = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const found = [];
  /** The text choices of `${cond ? 'a' : 'b'}` when every branch is plain text (so "{0} user${n === 1 ? '' : 's'}" becomes "{0} user" and "{0} users"); null when any branch is a value. */
  const choices = (e) => {
    if (ts.isParenthesizedExpression(e)) return choices(e.expression);
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isConditionalExpression(e)) {
      const a = choices(e.whenTrue);
      const b = choices(e.whenFalse);
      return a && b ? [...a, ...b] : null;
    }
    return null;
  };
  const add = (node) => {
    let texts = null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) texts = [node.text];
    else if (ts.isTemplateExpression(node)) {
      // each ${...} is a value ({0}, {1}, ...) unless it only picks between fixed words: then every combination is a phrase of its own (at most 8)
      let variants = [{ text: node.head.text, i: 0 }];
      for (const sp of node.templateSpans) {
        const ch = choices(sp.expression);
        const next = [];
        for (const v of variants)
          if (ch && ch.length <= 4 && variants.length * ch.length <= 8) for (const c of ch) next.push({ text: v.text + c + sp.literal.text, i: v.i });
          else next.push({ text: `${v.text}{${v.i}}${sp.literal.text}`, i: v.i + 1 });
        variants = next;
      }
      texts = variants.map((v) => v.text);
    }
    if (texts === null) return;
    for (const text of texts) {
      const t = text.replace(/\s+/g, ' ').trim();
      if (t && keep(t)) found.push(t);
    }
  };
  /** "first part " + "second part" written over several lines is one sentence for the reader. */
  const joined = (node) => {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return joined(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = joined(node.left);
      const r = l === null ? null : joined(node.right);
      return l === null || r === null ? null : l + r;
    }
    return null;
  };
  const visit = (node) => {
    if (!onlyIn && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const j = joined(node);
      if (j !== null) {
        const t = j.replace(/\s+/g, ' ').trim();
        if (t && keep(t)) found.push(t);
      }
    }
    if (!onlyIn) add(node);
    else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      // only the message arguments of the calls that become user-visible errors
      const name = ts.isIdentifier(node.expression) ? node.expression.text : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : '';
      if (onlyIn.has(name)) for (const a of node.arguments ?? []) if (ts.isStringLiteralLike(a) || ts.isTemplateExpression(a)) add(a);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const phrases = new Set();
for (const f of listFiles(path.join(ROOT, 'apps', 'web', 'src'), ['.js'], (p) => /[\\/]i18n[\\/]|[\\/]vendor[\\/]|i18n-data|icons\.js$/.test(p)))
  for (const s of literalsOf(f, keepWeb)) phrases.add(s);

// Words that the screens show in capitals or build at run time from API enums (statuses, kinds, payment modes ...): added by hand so they get a translation too.
const WORDS = [
  'modules across the agro-retail chain',
  'Fertilisers',
  'Pesticides',
  'Cattle feed',
  'Farm tools',
  'Quarantine in',
  'Quarantine out',
  'In app',
  'No tax',
  'Advisory and analytics',
  'Offers and greetings',
  'structural category provisioned at franchise setup',
  'standard GST slab provisioned at franchise setup (owner go-ahead, M03-OD-12)',
  'Open lines',
  'Not available',
  'Show only this day',
  'Active',
  'Inactive',
  'Pending',
  'Draft',
  'Submitted',
  'Approved',
  'Rejected',
  'Cancelled',
  'Received',
  'Posted',
  'Finalized',
  'Closed',
  'Open',
  'Resolved',
  'Blocked',
  'Locked',
  'Archived',
  'Pending invite',
  'Credit',
  'Cash',
  'Cheque',
  'Card',
  'Bank transfer',
  'Wallet',
  'Yes',
  'No',
  'None',
  'All',
  'Low',
  'Medium',
  'High',
  'Critical',
  'Seeds',
  'Fertilizer',
  'Pesticide',
  'Bill of supply',
  'Tax invoice',
  'Sellable',
  'Quarantine',
  'Damaged',
  'Store shelf',
  'Main branch',
  'Head office',
  'Owner',
  'Manager',
  'Cashier',
  'Accountant',
  'Auditor',
  // codes the dashboards turn into words
  'Login success',
  'Login failed',
  'Account locked',
  'Token reuse',
  'Password reset',
  'Mfa changed',
  'Permission denied',
  'Credit extension',
  'Transaction',
  'Stock out',
  'Slow stock',
  'Delivered',
  'Product quality',
  'Insecticide',
  'Escalated supplier',
];
for (const w of WORDS) phrases.add(w);

const SERVER_CALLS = new Set(['DomainError', 'fail', 'validationError', 'err', 'HttpError', 'badRequest']);
const serverFiles = [
  ...listFiles(path.join(ROOT, 'modules'), ['.ts']),
  ...listFiles(path.join(ROOT, 'packages'), ['.ts']),
  ...listFiles(path.join(ROOT, 'apps', 'api', 'src'), ['.ts']),
];
let server = 0;
for (const f of serverFiles)
  for (const s of literalsOf(f, keepServer, SERVER_CALLS)) {
    if (!phrases.has(s)) server++;
    phrases.add(s);
  }

// Text the screens show that lives in the database or in role definitions rather than in a screen: what each permission allows (migrations), and the names of the built-in roles.
let data = 0;
for (const f of listFiles(path.join(ROOT, 'database', 'migrations'), ['.sql'])) {
  const sql = fs.readFileSync(f, 'utf8');
  if (!sql.includes('identity.permission')) continue;
  for (const m of sql.matchAll(/\(\s*'[a-z0-9_.]+'\s*,\s*'[a-z0-9_]+'\s*,\s*'((?:[^']|'')+)'\s*\)/g)) {
    const t = m[1].replace(/''/g, "'").replace(/\s+/g, ' ').trim();
    if (t.length >= 6 && t.length <= 300) {
      if (!phrases.has(t)) data++;
      phrases.add(t);
    }
  }
}
for (const m of fs.readFileSync(path.join(ROOT, 'modules', 'identity', 'src', 'domain', 'identity.ts'), 'utf8').matchAll(/^\s{4}name: '([^']+)',/gm))
  phrases.add(m[1]);
console.log(`${data} permission descriptions added from the database migrations`);

// What a new franchise starts with (chart of accounts, categories, units, ...) is stored as data but read as text.
let seeded = 0;
for (const f of serverFiles.filter((p) => /provision|[\\/]domain[\\/]catalogue\.ts$/.test(p)))
  for (const s of literalsOf(
    f,
    (x) => /^[A-Z][A-Za-z]/.test(x) && /[a-z]{2}/.test(x) && x.length <= 80 && !/[_{}=<>;:/\]|^[A-Z][A-Za-z]+\.[a-z]|^[A-Z_]+$/.test(x),
  )) {
    if (!phrases.has(s)) seeded++;
    phrases.add(s);
  }
console.log(`${seeded} starting-data names added (accounts, categories, units ...)`);

// Sentences the server puts into answers (labels, notes, hints, defaults): at least three words, starting with a capital, no code in them.
let sentences = 0;
const SENTENCE = (x) =>
  (/^[A-Za-z]/.test(x) ? x.split(' ').length >= 3 : /^{\d+}\s+[a-z]{3}/.test(x)) &&
  x.length <= 300 &&
  /[a-z]{3}/.test(x) &&
  !/[$`<>|_\\]|=>|\w=[^ ]|;\s*$|SAVEPOINT|IS (NOT )?NULL|::|\b[a-z]+, [a-z]+, [a-z]+|\b(SELECT|INSERT|UPDATE|DELETE|FROM|WHERE|JOIN|ORDER BY|GROUP BY|CREATE|ALTER)\b|\.[a-z]+\.[a-z]|https?:|^[A-Z][a-z]+(-[A-Z][a-z]+)+$/.test(
    x.replace(/\{\d+\}/g, ''),
  );
for (const f of serverFiles.filter((p) => /[\\/]src[\\/](domain|application)[\\/]/.test(p)))
  for (const s of literalsOf(f, SENTENCE)) {
    if (!phrases.has(s)) sentences++;
    phrases.add(s);
  }
console.log(`${sentences} sentences from the API's own answers added`);

const list = [...phrases].sort((a, b) => a.localeCompare(b));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(list, null, 1) + '\n');
const chars = list.reduce((a, s) => a + s.length, 0);
console.log(`${list.length} phrases (${server} from API messages), ${chars} characters -> ${path.relative(ROOT, out)}`);
