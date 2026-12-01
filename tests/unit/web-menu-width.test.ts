// The side menu's width can be changed by the person using it, and is remembered on the device.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// the app's settings read the page address when they load
(globalThis as any).location ??= { origin: 'http://localhost' };
const load = async (file: string): Promise<any> => import(`../../apps/web/src/${file}`);
const { MENU_WIDTH, widestMenu, fitMenuWidth, savedMenuWidth, saveMenuWidth } = await load('menu-width.js');
const src = (file: string) => readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', file), 'utf8');

test('the widest menu is what its longest name needs, and never more than 40% of the window', () => {
  assert.equal(widestMenu(214, 1536), 214);
  assert.equal(widestMenu(600, 901), 360);
  assert.equal(widestMenu(90, 1536), MENU_WIDTH.textFrom);
});

test('dragged narrow it becomes the icon rail; dragged wide it stops at the longest name', () => {
  assert.equal(fitMenuWidth(20, 214), MENU_WIDTH.icons);
  assert.equal(fitMenuWidth(MENU_WIDTH.textFrom - 1, 214), MENU_WIDTH.icons);
  assert.equal(fitMenuWidth(180.4, 214), 180);
  assert.equal(fitMenuWidth(900, 214), 214);
});

test('the icon rail keeps every name as a tooltip', () => {
  assert.match(src('shell.js'), /class: 'nav-top', title: t\(g\.name\)/);
  assert.match(src('shell.js'), /class: 'nav-label' \}, t\(g\.name\)/);
  assert.match(src('styles.css'), /\.sidemenu\.menu-icons \.topnav \.nav-label,/);
});

test('a chosen width is remembered; nonsense or blocked storage gives the usual one', () => {
  const kept = new Map<string, string>();
  const store = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  assert.equal(savedMenuWidth(store), MENU_WIDTH.usual);
  saveMenuWidth(320, store);
  assert.equal(savedMenuWidth(store), 320);
  kept.set([...kept.keys()][0]!, 'wide');
  assert.equal(savedMenuWidth(store), MENU_WIDTH.usual);
  const blocked = () => {
    throw new Error('blocked');
  };
  assert.equal(savedMenuWidth(blocked), MENU_WIDTH.usual);
  assert.doesNotThrow(() => saveMenuWidth(300, blocked));
});

test('the grid follows the width, and the strip shows only in the side menu', () => {
  const css = src('styles.css');
  assert.match(css, /grid-template-columns: var\(--side-w, 248px\) minmax\(0, 1fr\);/);
  assert.match(css, /\n\.nav-resize \{\s*display: none;/);
  assert.match(src('main.js'), /menuResizer\(shell, nav\),/);
});
