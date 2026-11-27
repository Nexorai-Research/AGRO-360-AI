import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as place from '../../apps/web/src/menu-place.js';

const P = place as Record<'menuOnSide' | 'setMenuOnSide', (...a: any[]) => any>;

test('the menu is along the top until the side is chosen, and the choice is remembered', () => {
  const saved = new Map<string, string>();
  const store = () => ({ getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) });
  assert.equal(P.menuOnSide(store), false);
  P.setMenuOnSide(true, store);
  assert.equal(P.menuOnSide(store), true);
  P.setMenuOnSide(false, store);
  assert.equal(P.menuOnSide(store), false);
});

test('blocked storage means the top menu, not an error', () => {
  const blocked = () => {
    throw new Error('SecurityError');
  };
  assert.equal(P.menuOnSide(blocked), false);
  assert.doesNotThrow(() => P.setMenuOnSide(true, blocked));
});
