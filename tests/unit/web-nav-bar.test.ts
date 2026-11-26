// The blue navigation bar's text size and spacing have one source of truth: the --nav-* tokens and one block in styles.css.
// It kept regressing because later rules re-declared size and padding for single screens or widths (P1: undersized menu text).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '..', '..', 'apps', 'web', 'src');
const sheets = ['styles.css', 'landing.css', 'flat.css'].map((file) => ({
  file,
  css: readFileSync(join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
}));

/** Every innermost rule (rules inside @media included) as one entry per selector. */
const rules = sheets.flatMap(({ file, css }) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => {
    const decls = m[2]!
      .split(';')
      .map((d) => d.split(':'))
      .filter((d) => d.length > 1)
      .map(([prop, ...value]) => ({ prop: prop!.trim(), value: value.join(':').trim() }));
    return m[1]!.split(',').map((selector) => ({ file, selector: selector.trim().replace(/\s+/g, ' '), decls }));
  }),
);

/** A text control of the bar or of its menus: a link or button under .topnav, or the Hide / Show menu buttons. Icons and carets are not text. */
const isNavText = (selector: string): boolean => {
  const last = selector.split(/[ >]+/).pop()!;
  if (/^\.(nav-ico|caret|ico|caret-ico)\b/.test(last)) return false;
  return /^\.nav-(hide|show|home|top)\b/.test(last) || (/\.topnav\b/.test(selector) && /^a\b/.test(last));
};
const TYPE_PROPS = /^(font|font-size|line-height|letter-spacing|white-space|padding(-\w+)?)$/;

test('the navigation tokens are fixed sizes, at least as large as the page body text', () => {
  const root = rules.filter((r) => r.selector === ':root').flatMap((r) => r.decls);
  const token = (name: string): string => root.find((d) => d.prop === name)?.value ?? '';
  assert.equal(token('--nav-font-size'), '0.9375rem', 'the nav text is 15px, the same as the body text, at every screen width');
  assert.ok(Number(token('--nav-line-height')) >= 1.4, 'a comfortable line height');
  for (const name of ['--nav-pad-x', '--nav-pad-y']) assert.match(token(name), /^\d+px$/, `${name} is a fixed length`);
});

test('no rule gives navigation text its own size or spacing: only the --nav-* tokens', () => {
  const offenders = rules
    .filter((r) => isNavText(r.selector))
    .flatMap((r) =>
      r.decls
        .filter((d) => TYPE_PROPS.test(d.prop))
        .filter((d) => !(d.value.includes('var(--nav-') || (d.prop === 'font' && d.value === 'inherit') || (d.prop === 'white-space' && d.value === 'nowrap')))
        .map((d) => `${r.file}: ${r.selector} { ${d.prop}: ${d.value} }`),
    );
  assert.deepEqual(offenders, []);
});

test('labels never break inside a word group; a full bar moves whole items to a second row', () => {
  const declared = (selector: string, prop: string): string[] =>
    rules.filter((r) => r.selector === selector).flatMap((r) => r.decls.filter((d) => d.prop === prop).map((d) => d.value));
  // .topnav > .nav-top is needed for the plain links: `.topnav .nav-top { font: inherit }` outranks `.topnav > a` and would silently undo the tokens
  for (const selector of ['.topnav > a', '.topnav > .nav-top', '.topnav > .dd > .nav-top', '.nav-hide', '.nav-show']) {
    assert.deepEqual(declared(selector, 'white-space'), ['nowrap'], `${selector} white-space`);
    assert.deepEqual(declared(selector, 'font-size'), ['var(--nav-font-size)'], `${selector} font-size`);
    assert.deepEqual(declared(selector, 'line-height'), ['var(--nav-line-height)'], `${selector} line-height`);
  }
  assert.ok(!declared('.topnav', 'flex-wrap').includes('nowrap'), 'a one-row bar clips or overflows when the labels do not fit');
});
