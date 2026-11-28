// In dark mode the open language list of the landing page had near-black text on a dark surface. Its options set their own text and background in each theme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'landing.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The colour declarations of the rule with exactly this selector. */
const colours = (selector: string): { text: string; back: string } => {
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.trim() === selector)?.[2] ?? '';
  const value = (prop: string) => rule.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1] ?? '';
  return { text: value('color'), back: value('background-color') };
};

/** WCAG contrast ratio of two #rrggbb colours. */
const contrast = (a: string, b: string): number => {
  const light = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

for (const selector of [
  '.lp-lang option',
  '.lp-lang option:checked',
  "html[data-theme='light'] .lp-lang option",
  "html[data-theme='light'] .lp-lang option:checked",
]) {
  test(`${selector} is readable`, () => {
    const { text, back } = colours(selector);
    assert.ok(text && back, 'sets both its text colour and its background');
    assert.ok(contrast(text, back) >= 4.5, `contrast ${contrast(text, back).toFixed(2)} of ${text} on ${back}`);
  });
}
