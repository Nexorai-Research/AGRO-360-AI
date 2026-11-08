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
  /^(Bearer|Idempotency|Content-Type|If-Match|application\/|SHA-|S256|M\d|[MLHVCSQTAZmlhvcsqtaz][ \d.,-]+)|^[A-Z][a-z]+(-[A-Z][a-z]+)+$|[{};=<>]|=>|\bfunction\b|^\{\d+\}[/?:]|https?:|\.(js|css|json|html)\b/;
const keepWeb = (s) => /^[A-Z0-9{]/.test(s) && /[A-Za-z]{2}/.test(s) && s.length <= 240 && !NOISE.test(s.replace(/\{\d+\}/g, ''));
const keepServer = (s) =>
  /[A-Za-z]{3}/.test(s) &&
  /\s/.test(s) &&
  s.length <= 300 &&
  !/[;=<>]|=>|\bfunction\b|\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bFROM\b|https?:|\$\d/.test(s.replace(/\{\d+\}/g, ''));

function literalsOf(file, keep, onlyIn) {
  const src = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const found = [];
  const add = (node) => {
    let text = null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
    else if (ts.isTemplateExpression(node)) {
      let i = 0;
      text = node.head.text + node.templateSpans.map((s) => `{${i++}}${s.literal.text}`).join('');
    }
    if (text === null) return;
    const t = text.replace(/\s+/g, ' ').trim();
    if (t && keep(t)) found.push(t);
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
        const t = j.replace(/s+/g, ' ').trim();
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
for (const f of listFiles(path.join(ROOT, 'apps', 'web', 'src'), ['.js'], (p) => /[\\/]i18n[\\/]|i18n-data|icons\.js$/.test(p)))
  for (const s of literalsOf(f, keepWeb)) phrases.add(s);

// Words that the screens show in capitals or build at run time from API enums (statuses, kinds, payment modes ...): added by hand so they get a translation too.
const WORDS = [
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

const list = [...phrases].sort((a, b) => a.localeCompare(b));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(list, null, 1) + '\n');
const chars = list.reduce((a, s) => a + s.length, 0);
console.log(`${list.length} phrases (${server} from API messages), ${chars} characters -> ${path.relative(ROOT, out)}`);
