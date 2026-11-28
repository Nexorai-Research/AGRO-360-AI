// In dark mode the "Goal ₹" box on Home had dark text on a dark box: the text colour was fixed while the box's background followed the theme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('the goal box takes its text and its background from the theme together', () => {
  const rule = css.match(/\.pd-goal-label input\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /(?:^|;)\s*color:\s*var\(--ink\)/);
  assert.match(rule, /background:\s*var\(--glass-solid\)/);
});
