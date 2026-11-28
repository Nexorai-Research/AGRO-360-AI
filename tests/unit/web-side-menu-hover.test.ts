// In dark mode, pointing at a screen in the side menu painted the row nearly white while its words stayed white: the top menu's light hover colour was left in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('in dark mode the side menu keeps a dark, see-through highlight under the pointer', () => {
  const rule = css.match(/:root\[data-theme='dark'\] \.sidemenu \.topnav \.dd-menu a:hover\s*\{([^}]*)\}/)?.[1] ?? '';
  const alpha = rule.match(/background:\s*rgba\(\s*\d+,\s*\d+,\s*\d+,\s*([\d.]+)\)/)?.[1];
  assert.ok(alpha !== undefined, 'sets its own hover background');
  assert.ok(Number(alpha) <= 0.25, 'faint enough for the dark surface to show through under light words');
});
