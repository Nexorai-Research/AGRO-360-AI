// Translates what the screens draw, as they draw it. The English text in the source stays the key: each language has a dictionary (src/i18n/<code>.js, English phrase ->
// translation, loaded only when that language is chosen). Text nodes and the attributes people read (placeholder, title, aria-label, alt) are swapped for the translation,
// including text drawn later by a dialog or a refresh. A phrase with no translation stays English. What people typed (names, notes, numbers) is never in a dictionary.
// A phrase with a hole ("Invoice {0} - total {1}") matches any text of that shape and keeps the values. API errors such as "Mobile: must be 10-10 characters; Name: is required"
// are translated part by part.

/** The platform console has words of its own (src/i18n/platform/<code>.js); the shops' dictionaries stay as they are. */
const onPlatform = () => typeof document !== 'undefined' && Boolean(document.body?.classList?.contains('platform-console'));

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT']);
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-label'];
const escapeRe = (s) => s.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&');

/** Builds the lookup from a dictionary. Pure (no DOM), so it can be tested on its own. */
export function makeTranslator(dict) {
  const exact = new Map();
  const loose = new Map(); // lower-case, underscores as spaces: "PENDING_INVITE" finds "Pending invite"
  const patterns = [];
  for (const [en, tr] of Object.entries(dict)) {
    if (/\{\d+\}/.test(en)) {
      const parts = en.split(/\{(\d+)\}/); // text, index, text, index, ... text
      let src = '^';
      const order = [];
      parts.forEach((p, i) => {
        if (i % 2 === 0) src += escapeRe(p);
        else {
          src += '(.+?)';
          order.push(Number(p));
        }
      });
      patterns.push({ re: new RegExp(`${src}$`), order, tr, weight: en.replace(/\{\d+\}/g, '').length });
    } else {
      exact.set(en, tr);
      loose.set(en.toLowerCase(), tr);
    }
  }
  patterns.sort((a, b) => b.weight - a.weight); // the most specific shape wins

  // A value that fills a hole is a name, a number or a short word - never part of a sentence. Without this check a short pattern such as "{0} from {1}" would match (and
  // scramble) any long sentence that happens to contain the word "from".
  // A value is not a sentence: a phrase such as "{0} for {1}" must never take a whole English sentence apart. A value that starts with a small letter and has three words or more is a
  // sentence fragment, and a short pattern (little text around its holes) only takes values that look like data: a number, a capitalised name, or a phrase that has its own translation.
  const plausible = (v) => v.length <= 48 && !/[.!?;:]\s/.test(v) && v.split(/\s+/).length <= 6 && !(/^[a-z]/.test(v) && v.split(/\s+/).length >= 3);
  const dataLike = (v) => /\d/.test(v) || /^[A-Z]/.test(v) || v.charCodeAt(0) > 127 || exact.has(v) || v.split(/\s+/).length === 1;

  const lookup = (core) => {
    const hit = exact.get(core);
    if (hit !== undefined) return hit;
    {
      const l = loose.get(core.toLowerCase().replace(/_/g, ' '));
      if (l !== undefined) return l;
    }
    for (const p of patterns) {
      const m = p.re.exec(core);
      if (m && m.slice(1).every(plausible) && (p.weight >= 8 || (core.length <= 40 && m.slice(1).every(dataLike))))
        return p.tr.replace(/\{(\d+)\}/g, (_, n) => {
          const i = p.order.indexOf(Number(n));
          const v = i >= 0 ? m[i + 1] : '';
          return exact.get(v) ?? v;
        });
    }
    return undefined;
  };

  // A text made of parts with no phrase of its own is translated part by part: sentences ("... due out. 0% of ..."), "code - name" / "a - b" / "a · b", and "1010 Cash in hand" (a code, then a name).
  const pieces = (core) => {
    let changed = false;
    const one = (s) => {
      const hit = lookup(s.trim());
      if (hit !== undefined) changed = true;
      return hit ?? s;
    };
    let out;
    const sentences = core.split(/(?<=[.!?])\s+(?=[A-Z0-9])/);
    if (sentences.length > 1) out = sentences.map((s) => lookup(s) ?? pieces(s) ?? s).join(' ');
    else {
      const sep = (onPlatform() ? [' - ', ' · ', ' › '] : [' - ', ' · ']).find((x) => core.includes(x));
      const code = /^([A-Z]*[0-9][A-Z0-9-/]*)\s+([A-Z].*)$/.exec(core);
      if (sep) out = core.split(sep).map(one).join(sep);
      else if (code) out = `${code[1]} ${one(code[2])}`;
    }
    return changed || (out !== undefined && out !== core) ? out : undefined;
  };

  /** The translation of `text`, or null when there is none. Spaces around the text are kept. */
  const tr = (text) => {
    const core = text.trim();
    if (!core || !/[A-Za-z]/.test(core)) return null;
    const lead = text.slice(0, text.indexOf(core));
    const trail = text.slice(lead.length + core.length);
    let out = lookup(core);
    if (out === undefined && (core.includes('; ') || core.includes(': '))) {
      let changed = false;
      const piece = (s) => {
        const hit = lookup(s);
        if (hit !== undefined) changed = true;
        return hit ?? s;
      };
      out = core
        .split('; ')
        .map((seg) => {
          const i = seg.indexOf(': ');
          return i > 0 ? `${piece(seg.slice(0, i))}: ${piece(seg.slice(i + 2))}` : piece(seg);
        })
        .join('; ');
      if (!changed) out = undefined;
    }
    if (out === undefined) out = pieces(core);
    return out === undefined || out === core ? null : lead + out + trail;
  };
  return { tr, size: exact.size + patterns.length };
}

let translator = null;
let observer = null;
const seen = new WeakMap(); // text node -> { src, out }; element -> { attr: { src, out } }

function doText(node) {
  const parent = node.parentElement;
  if (!parent || SKIP_TAGS.has(parent.tagName) || parent.closest('[translate="no"]')) return;
  const rec = seen.get(node);
  const cur = node.nodeValue;
  if (rec && cur === rec.out) return; // our own change coming back through the observer
  const out = translator.tr(cur);
  if (out !== null) {
    seen.set(node, { src: cur, out });
    node.nodeValue = out;
  }
}
function doAttrs(el) {
  if (el.closest?.('[translate="no"]')) return;
  for (const a of ATTRS) {
    const cur = el.getAttribute?.(a);
    if (!cur) continue;
    const rec = seen.get(el)?.[a];
    if (rec && cur === rec.out) continue;
    const out = translator.tr(cur);
    if (out !== null) {
      const m = seen.get(el) ?? {};
      m[a] = { src: cur, out };
      seen.set(el, m);
      el.setAttribute(a, out);
    }
  }
}
function walk(root) {
  if (root.nodeType === 3) return doText(root);
  if (root.nodeType !== 1 || SKIP_TAGS.has(root.tagName)) return;
  doAttrs(root);
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.nodeType === 3) doText(n);
    else if (!SKIP_TAGS.has(n.tagName)) doAttrs(n);
  }
}

/** Puts back the English that a translation replaced. Text the screen has changed since is left as it is now. */
function restore(root) {
  const back = (node) => {
    const rec = seen.get(node);
    if (!rec) return;
    if (node.nodeType === 3) {
      if (node.nodeValue === rec.out) node.nodeValue = rec.src;
    } else {
      for (const [a, was] of Object.entries(rec)) if (node.getAttribute(a) === was.out) node.setAttribute(a, was.src);
    }
    seen.delete(node);
  };
  back(root);
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) back(n);
}

let turn = 0; // only the newest choice may translate: an earlier dictionary can still be loading when the person picks again

/** Loads the dictionary of `lang` and translates the page now and from here on. English (or a language with no dictionary yet) switches it off. */
export async function useLanguage(lang) {
  const mine = ++turn;
  translator = null;
  // back to English first, so the next language reads the English words and not the last translation of them
  observer?.disconnect();
  restore(document.body);
  if (lang && lang !== 'en' && /^[a-z]{2,3}$/.test(lang)) {
    try {
      const mod = await import(`./i18n/${lang}.js`);
      if (mine !== turn) return false;
      const extra = await import(`./i18n/platform/${lang}.js`).catch(() => null);
      if (mine !== turn) return false;
      const t = makeTranslator(mod.D ?? {});
      const own = extra ? makeTranslator({ ...mod.D, ...extra.D }) : null;
      if (t.size) translator = own ? { size: t.size, tr: (text) => (onPlatform() ? own : t).tr(text) } : t;
    } catch {
      if (mine !== turn) return false;
      translator = null; // no dictionary for this language: the screens stay English
    }
  }
  if (!translator) {
    observer = null;
    return false;
  }
  if (!observer) {
    observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'childList') for (const n of r.addedNodes) walk(n);
        else if (r.type === 'characterData') doText(r.target);
        else if (r.type === 'attributes') doAttrs(r.target);
      }
    });
  }
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  walk(document.body);
  return true;
}
