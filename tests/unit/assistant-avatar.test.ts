import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as avatarModule from '../../apps/web/src/assistant-avatar.js';
const { avatarLook, mouthOpen, createCamera, stepToward, emergeFade, WALK, captionFor, PALETTES } = avatarModule;

test('the farmer bounces up and grows a little with the speaking level, and is calm when idle', () => {
  const quiet = avatarLook('speaking', 0, 0);
  const loud = avatarLook('speaking', 1, 0);
  assert.ok(loud.scale > quiet.scale);
  assert.ok(loud.bob < quiet.bob, 'loud speech lifts him (negative = up)');
  assert.ok(avatarLook('idle', 1, 0).scale < 1, 'loudness is ignored unless speaking');
  assert.ok(avatarLook('speaking', 5, 0).scale <= 1.04 + 1e-9, 'level is clamped to 0..1');
  assert.equal(avatarLook('error', 0, 0).tone, 'error');
});

test('he leans more while thinking than while listening', () => {
  const peak = (status: string) => Math.max(...Array.from({ length: 200 }, (_, i) => Math.abs(avatarLook(status, 0, i / 20).tilt)));
  assert.ok(peak('thinking') > peak('listening') && peak('listening') > peak('idle'));
});

test('his mouth moves only while he speaks, opens wider for louder words and closes between them', () => {
  assert.equal(mouthOpen('idle', 1, 0.3), 0);
  assert.equal(mouthOpen('thinking', 1, 0.3), 0);
  assert.equal(mouthOpen('speaking', 0, 0.3), 0, 'a pause between words: closed');
  const widest = (amp: number) => Math.max(...Array.from({ length: 300 }, (_, i) => mouthOpen('speaking', amp, i / 30)));
  assert.ok(widest(1) > widest(0.4) && widest(0.4) > 0);
  assert.ok(widest(5) <= 1, 'never more than fully open');
  const samples = Array.from({ length: 300 }, (_, i) => mouthOpen('speaking', 1, i / 30));
  assert.ok(samples.some((v: number) => v > 0.7) && samples.some((v: number) => v < 0.45), 'it opens and shuts like syllables, not a held pose');
});

test('walking moves him in a straight line at his speed and stops exactly on the spot', () => {
  const a = stepToward({ x: 0, y: 0 }, { x: 300, y: 400 }, 100, 1);
  assert.equal(a.arrived, false);
  assert.ok(Math.abs(Math.hypot(a.x, a.y) - 100) < 1e-9, 'one second at 100 px/s is 100 px');
  assert.ok(Math.abs(a.x / a.y - 0.75) < 1e-9, 'along the line to the target');
  const b = stepToward({ x: 290, y: 390 }, { x: 300, y: 400 }, 100, 1);
  assert.deepEqual([b.x, b.y, b.arrived], [300, 400, true]);
  assert.equal(stepToward({ x: 5, y: 5 }, { x: 5, y: 5 }, 100, 0.1).arrived, true);
  assert.equal(stepToward({ x: 0, y: 0 }, { x: 10, y: 0 }, 100, 0).arrived, false, 'no time passed: no step');
});

test('he fades in as he steps out of the button and out as he goes back in, the same on either side', () => {
  assert.equal(emergeFade(1400, 1400), 0);
  assert.equal(emergeFade(1330, 1400), 1);
  assert.equal(emergeFade(200, 1400), 1);
  assert.ok(emergeFade(1380, 1400) > 0 && emergeFade(1380, 1400) < 1);
  assert.equal(emergeFade(1420, 1400), emergeFade(1380, 1400));
});

test('he walks from the button along the ground to the left corner at the speed of the reference video, and back', () => {
  const button = { x: 1700, y: 384 };
  const rest = { x: 44, y: 384 };
  let p = { ...button };
  let last: { x: number; y: number; arrived: boolean; dx: number; dy: number } = { x: 0, y: 0, arrived: false, dx: 0, dy: 0 };
  let steps = 0;
  while (!last.arrived && steps < 3000) {
    last = stepToward(p, rest, WALK.speed, 1 / 60);
    p = { x: last.x, y: last.y };
    assert.equal(p.y, 384, 'he stays on the ground line');
    steps++;
  }
  assert.deepEqual(p, rest);
  assert.ok(last.dx < 0, 'he moves left on the way out of the button');
  const seconds = steps / 60;
  assert.ok(seconds > 6 && seconds < 11, `about eight seconds across the screen, got ${seconds}`);
});

test('his feet stay planted: the distance covered in one stride is what the reference video shows, scaled to his size', () => {
  // the video: 254.7 px/s, one stride = 37 frames at 30 fps, 174 px frames; here the frames are shown 90 px tall and play 1.5x faster
  const scale = 90 / 174;
  const videoStride = (254.7 * 37) / 30; // px per stride in the video
  const strideHere = WALK.speed * WALK.cycle; // px per stride on screen
  assert.ok(Math.abs(strideHere - videoStride * scale) < 3, `stride ${strideHere} vs ${videoStride * scale}`);
  assert.equal(Math.round((37 / 30 / WALK.cycle) * 10) / 10, 1.5, 'played 1.5 times faster than the video');
});

test('the stylesheet plays the walk cycle in the same time as WALK.cycle, over all 37 frames', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../apps/web/src/flat.css', import.meta.url), 'utf8');
  assert.ok(css.includes(`animation: agro-walk ${WALK.cycle}s steps(37) infinite`), 'cycle time and frame count');
  assert.ok(css.includes('background-position: -1591px 0'), '37 frames of 43 px');
});

function track() {
  let stopped = 0;
  return { stream: { getTracks: () => [{ stop: () => stopped++ }, { stop: () => stopped++ }] }, stopped: () => stopped };
}

test('camera: unsupported, denied, on, and every track stopped on off', async () => {
  const video: { srcObject: unknown; play?: () => Promise<void> } = { srcObject: null, play: async () => {} };
  assert.equal(await createCamera({ mediaDevices: undefined, video }).start(), 'unsupported');
  const denied = createCamera({
    mediaDevices: { getUserMedia: async () => Promise.reject(new Error('NotAllowedError')) },
    video,
  });
  assert.equal(await denied.start(), 'denied');
  assert.equal(denied.on, false);
  const t = track();
  let asked: unknown;
  const cam = createCamera({
    mediaDevices: {
      getUserMedia: async (c: unknown) => {
        asked = c;
        return t.stream;
      },
    },
    video,
  });
  assert.equal(await cam.start(), 'on');
  assert.deepEqual(asked, { video: { facingMode: 'user' }, audio: false }, 'video only: the microphone is never opened here');
  assert.equal(video.srcObject, t.stream);
  assert.equal(await cam.start(), 'on', 'a second start does not open another stream');
  cam.stop();
  assert.equal(t.stopped(), 2);
  assert.equal(video.srcObject, null);
  assert.equal(cam.on, false);
});

test('captions: a label for the mood, the words cut to length, and every mood has three colours', () => {
  assert.deepEqual(captionFor('listening', 'show   low stock'), { label: 'Listening', text: 'show low stock' });
  assert.equal(captionFor('idle', '').label, '');
  const long = captionFor('speaking', 'x'.repeat(400));
  assert.ok(long.text.length <= 120 && long.text.endsWith('…'));
  for (const [mood, cols] of Object.entries(PALETTES) as Array<[string, string[]]>) {
    assert.equal(cols.length, 3, mood);
    assert.ok(
      cols.every((c) => /^#[0-9a-f]{6}$/i.test(c)),
      mood,
    );
  }
});
