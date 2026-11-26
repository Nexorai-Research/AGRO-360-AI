// A language change rebuilds the shell. It used to add another screen-change listener each time, so after three changes every screen loaded four times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// @ts-expect-error plain browser module without types
const { replaceable } = (await import('../../apps/web/src/replaceable.js')) as { replaceable: (name: string, start: () => () => void) => void };
const read = (f: string): string => readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', f), 'utf8');

test('starting the same name again stops the earlier one, so only one listener answers', () => {
  const target = new EventTarget();
  let runs = 0;
  for (let rebuild = 0; rebuild < 4; rebuild++) {
    replaceable('test-route', () => {
      const listen = () => void runs++;
      target.addEventListener('go', listen);
      return () => target.removeEventListener('go', listen);
    });
  }
  target.dispatchEvent(new Event('go'));
  assert.equal(runs, 1);
});

test('everything the shell attaches to the page on each build goes through replaceable', () => {
  const main = read('main.js');
  const start = main.slice(main.indexOf('async function start()'));
  assert.match(start, /replaceable\('shell-route'/);
  assert.match(start, /replaceable\('shell-field-rules'/);
  assert.match(read('shell.js'), /replaceable\('shell-clock'/);
});
