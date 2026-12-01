import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { clampPlace } from '../../apps/web/src/drag-fab.js';

const box = { w: 120, h: 44 };
const screen = { W: 1280, H: 720 };

test('clampPlace: a place on screen is kept, rounded to whole pixels', () => {
  assert.deepEqual(clampPlace({ x: 300.4, y: 200.6 }, box, screen), { x: 300, y: 201 });
});

test('clampPlace: the button never leaves the screen, 8 px from each edge', () => {
  assert.deepEqual(clampPlace({ x: -50, y: -10 }, box, screen), { x: 8, y: 8 });
  assert.deepEqual(clampPlace({ x: 5000, y: 5000 }, box, screen), { x: 1280 - 120 - 8, y: 720 - 44 - 8 });
});

test('clampPlace: a screen smaller than the button keeps it at the top-left margin', () => {
  assert.deepEqual(clampPlace({ x: 40, y: 40 }, box, { W: 100, H: 30 }), { x: 8, y: 8 });
});
