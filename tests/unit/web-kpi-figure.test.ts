// A long amount such as ₹-10,00,03,510.00 ran out of the Cash in hand card. The tile hands the figure's length to the stylesheet, which sizes it to the room the card has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '..', '..', 'apps', 'web', 'src');
const read = (file: string) => readFileSync(join(src, file), 'utf8');

test('a dashboard tile tells the stylesheet how long its figure is', () => {
  const kit = read('pages/dashboard-kit.js');
  assert.match(kit, /pd-kpi-body fit/);
  assert.match(kit, /setProperty\('--figure-chars'/);
});

test('the figure is sized from the room in the card and breaks rather than leaves it', () => {
  const css = read('flat.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/\.pd-kpi-body\.fit strong\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /font-size:[^;]*100cqi[^;]*--figure-chars/);
  assert.match(rule, /overflow-wrap:\s*anywhere/);
  assert.match(css, /\.pd-kpi-body\.fit\s*\{[^}]*container-type:\s*inline-size/);
});
