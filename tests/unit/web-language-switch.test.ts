// Switching the language must bring back the English that was on the page before another language replaced it (it stayed in Hindi after choosing English).
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { useLanguage } from '../../apps/web/src/i18n-dom.js';
// @ts-expect-error plain browser module without types
import { D as hindi } from '../../apps/web/src/i18n/hi.js';

// just enough of a page: one element with a label attribute and one text node
const textNode: any = { nodeType: 3, nodeValue: 'Sign in', parentElement: null };
const attrs: Record<string, string> = { 'aria-label': 'Language' };
const element: any = {
  nodeType: 1,
  tagName: 'DIV',
  closest: () => null,
  getAttribute: (a: string) => attrs[a] ?? null,
  setAttribute: (a: string, v: string) => void (attrs[a] = v),
};
textNode.parentElement = element;
const g = globalThis as any;
g.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1 };
g.MutationObserver = class {
  observe() {}
  disconnect() {}
};
g.document = {
  body: element,
  createTreeWalker: () => {
    const left = [textNode];
    return { nextNode: () => left.shift() ?? null };
  },
};

const page = () => [textNode.nodeValue, attrs['aria-label']];
const inHindi = [(hindi as Record<string, string>)['Sign in'], (hindi as Record<string, string>)['Language']];

test('English to Hindi and back leaves the page as it was', async () => {
  assert.ok(inHindi.every(Boolean), 'the Hindi dictionary has both phrases');
  await useLanguage('hi');
  assert.deepEqual(page(), inHindi);
  await useLanguage('en');
  assert.deepEqual(page(), ['Sign in', 'Language']);
});

test('a second Hindi round still works', async () => {
  await useLanguage('hi');
  assert.deepEqual(page(), inHindi);
  await useLanguage('en');
  assert.deepEqual(page(), ['Sign in', 'Language']);
});

test('the last choice wins when an earlier one is still loading', async () => {
  const slow = useLanguage('ta');
  const last = useLanguage('en');
  await Promise.all([slow, last]);
  assert.deepEqual(page(), ['Sign in', 'Language']);
});

test('text the screen has since replaced is not put back to the old words', async () => {
  await useLanguage('hi');
  textNode.nodeValue = 'Updated by the screen';
  await useLanguage('en');
  assert.equal(textNode.nodeValue, 'Updated by the screen');
});
