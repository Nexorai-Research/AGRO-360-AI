// The assistant's face: a friendly farmer, 86 px tall, and nothing else. He WALKS the way the reference video shows (a side-on walk cycle taken from that video, a sprite sheet): when the assistant is
// called he steps out of the "Ask AI" button (bottom right) and walks along the bottom of the screen to the left corner, where he TURNS to face you (a hi-res front picture), listens, thinks and speaks
// with his mouth moving with the words. When the work is done he turns, walks back to the right and into the button. A caption above him shows what he hears and says.
// An optional camera view can run behind him ("AR mode").
//  - The overlay is `position: fixed; inset: 0; z-index: 50; pointer-events: none` (see flat.css): nothing underneath stops being clickable. Only the farmer's own tap target takes clicks.
//  - Plain DOM and CSS (no WebGL), so it works on every browser. The animation loop runs only while he is on screen; "reduce motion" stops all movement (he just appears and fades).
//  - Camera: asked only when the person switches AR mode on, never recorded or sent anywhere, and every track is stopped when AR mode goes off or the page is hidden.
// How he looks and moves is a set of pure functions, so it is unit-tested without a browser.

/** Tiny element builder (no import of ui.js, which needs a browser page to load). Attributes are set as attributes, `onClick` as a listener. */
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'onClick') e.addEventListener('click', v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, String(v));
  }
  e.append(...kids);
  return e;
}

const clamp01 = (n) => Math.max(0, Math.min(1, n));

/**
 * How the farmer's body looks for each status. `amp` is the speaking loudness 0..1 (voice state), `t` is seconds.
 * scale: size of the figure; tilt: lean in degrees; bob: vertical bounce in px (negative = up).
 */
export function avatarLook(status, amp = 0, t = 0) {
  const a = clamp01(amp);
  switch (status) {
    case 'listening':
      return { scale: 1 + 0.02 * Math.sin(t * 3), tilt: Math.sin(t * 1.6) * 3, bob: Math.sin(t * 2.2) * 2, tone: 'listening' };
    case 'thinking':
      return { scale: 1, tilt: Math.sin(t * 2.4) * 7, bob: Math.sin(t * 3) * 2, tone: 'thinking' };
    case 'speaking':
      return { scale: 1 + 0.04 * a, tilt: Math.sin(t * 5) * 2.5, bob: -a * 6 + Math.sin(t * 7) * 1, tone: 'speaking' };
    case 'error':
      return { scale: 0.96, tilt: -4, bob: 0, tone: 'error' };
    default:
      return { scale: 0.96 + 0.01 * Math.sin(t * 1.2), tilt: Math.sin(t * 0.8) * 1.5, bob: Math.sin(t * 1.3) * 2, tone: 'idle' };
  }
}

/** How far the mouth is open, 0..1 (0 = his own smile, nothing drawn). While speaking it flaps like syllables, as wide as the loudness of the words. */
export function mouthOpen(status, amp = 0, t = 0) {
  if (status !== 'speaking') return 0;
  const flap = Math.abs(Math.sin(t * 11 + Math.sin(t * 3) * 2)); // 0 (shut) .. 1 (open) about twice a syllable
  const open = clamp01(amp) * (0.2 + 0.8 * flap) * 1.2;
  return open < 0.05 ? 0 : Math.min(1, open);
}

/** The colour of the caption's label for each mood. */
export const PALETTES = {
  idle: ['#1fa463', '#19b6a0', '#8be0b5'],
  listening: ['#3b82f6', '#8b5cf6', '#22d3ee'],
  thinking: ['#f59e0b', '#ec4899', '#fb7185'],
  speaking: ['#10b981', '#06b6d4', '#6366f1'],
  error: ['#ef4444', '#f97316', '#fb7185'],
};

const LABELS = { listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', error: 'Something went wrong', idle: '' };
const CAPTION_MAX = 120;

/** What the caption above the farmer says: a short label for the mood and, when there is one, the words being heard or said (cut to a sensible length). */
export function captionFor(status, text = '') {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  const cut = clean.length > CAPTION_MAX ? `${clean.slice(0, CAPTION_MAX - 1).trimEnd()}…` : clean;
  return { label: LABELS[status] ?? '', text: cut };
}

const BOX = { w: 64, h: 86 }; // the box he stands in, px (see flat.css)

/** One step of walking in a straight line towards `target` at `speed` px/s for `dt` seconds. */
export function stepToward(pos, target, speed, dt) {
  const dx = target.x - pos.x;
  const dy = target.y - pos.y;
  const dist = Math.hypot(dx, dy);
  const move = Math.max(0, speed) * Math.max(0, dt);
  if (dist <= move || dist === 0) return { x: target.x, y: target.y, arrived: true, dx, dy };
  return { x: pos.x + (dx / dist) * move, y: pos.y + (dy / dist) * move, arrived: false, dx, dy };
}

/**
 * His walk, taken from the reference video: there he crosses the screen at 254.7 px/s and one full stride (two steps) takes 37 frames at 30 fps (1.233 s), at 168 px tall.
 * Shown 90 px tall (86 px of farmer) that is 132 px/s; played 1.5 times faster (a brisk walk) it is 198 px/s and a stride of 0.822 s, and his feet stay planted on the ground (no sliding).
 */
export const WALK = { speed: 198, cycle: 0.822 };

/** How visible he is while he steps out of (or into) the button: nothing at the button, fully there once he is `span` px away from it. */
export function emergeFade(x, buttonX, span = 70) {
  return Math.round(clamp01(Math.abs(x - buttonX) / span) * 1000) / 1000;
}

/**
 * Camera for AR mode. start() returns 'on', 'denied' (permission refused or no camera) or 'unsupported'. stop() releases every track.
 * Nothing is recorded: the stream only feeds a <video>.
 */
export function createCamera({ mediaDevices = globalThis.navigator?.mediaDevices, video }) {
  let stream = null;
  return {
    get on() {
      return Boolean(stream);
    },
    async start() {
      if (!mediaDevices?.getUserMedia) return 'unsupported';
      if (stream) return 'on';
      try {
        stream = await mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
      } catch {
        stream = null;
        return 'denied';
      }
      video.srcObject = stream;
      try {
        await video.play?.();
      } catch {
        // a muted camera feed may autoplay; if not, the picture just stays still
      }
      return 'on';
    },
    stop() {
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      video.srcObject = null;
    },
  };
}

const IDLE_BEFORE_LEAVING = 3.5; // seconds he waits after the work is done, then turns and walks off
const TURN_SECONDS = 0.45; // time for him to turn round (side-on <-> facing you)
let handle = null;

/**
 * Mounts the farmer overlay once. `voice` is the shared voice state (assistant-audio.js); `onTap()` runs when the farmer is tapped.
 * Returns { setAr(on) -> 'on'|'off'|'denied'|'unsupported', dispose() }.
 */
export async function mountAvatar({ voice, onTap = () => {} }) {
  if (handle) return handle;
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const video = h('video', { playsinline: true, 'aria-hidden': 'true' });
  video.muted = true;
  const capLabel = h('span', { class: 'agro-cap-label' });
  const capText = h('span', { class: 'agro-cap-text' });
  const cap = h('div', { class: 'agro-cap', 'aria-hidden': 'true' }, capLabel, capText);
  const mouth = h('i', { class: 'agro-mouth' });
  // an absolute path, like the logo in main.js: the web source is checked as plain scripts, where import.meta is not allowed
  const frontImg = h('img', { class: 'agro-front-img', src: '/src/assets/farmer-front.png', alt: '', draggable: 'false' });
  const front = h('div', { class: 'agro-front' }, frontImg, mouth); // facing you (hi-res): how he stands and talks
  const walker = h('div', { class: 'agro-walker' }); // side-on, the walk cycle from the reference video (a sprite sheet, see flat.css)
  const hit = h('button', { type: 'button', class: 'agro-orb-hit', 'aria-label': 'Assistant: tap to stop it talking, or to open it', onClick: () => onTap() });
  const fig = h('div', { class: 'agro-fig' }, h('i', { class: 'agro-shadow' }), walker, front, hit);
  const wrap = h('div', { class: 'agro-orb' }, cap, fig);
  const root = h('div', { class: 'agro-ar', 'data-assistant-ignore': '', 'data-pose': 'walk' }, video, wrap);
  document.body.append(root);

  const cam = createCamera({ video });
  let arOn = false;
  let raf = 0;
  let last = 0;
  let time = 0;
  let captionText = '';
  let hideTimer = 0;
  let button = { x: 0, y: 0 }; // where the "Ask AI" button is: he steps out of it and back into it
  // where he is: 'hidden' | 'entering' | 'standing' | 'exiting'
  let mode = 'hidden';
  let pos = { x: 0, y: 0 }; // viewport position of the top-left of his box
  let origin = { x: 0, y: 0 }; // his resting place (from the stylesheet)
  let target = { x: 0, y: 0 };
  let idleFor = 0;
  let turnWait = 0; // seconds left to finish turning before he walks
  let face = 1; // 1: walking left (as in the video), -1: walking right (mirrored)
  let walking = false;
  let pose = 'walk'; // 'walk' (side-on) or 'front' (facing you)

  const measure = () => {
    origin = { x: wrap.offsetLeft, y: wrap.offsetTop };
  };
  const active = () => voice.status !== 'idle' || arOn;
  /** The top-left of his box when he is standing in the "Ask AI" button (his feet on the ground line); at the right edge when the button is hidden (the panel is open). */
  const findButton = () => {
    const r = document.querySelector('.ai-fab')?.getBoundingClientRect();
    const cx = r && r.width > 0 ? r.left + r.width / 2 : innerWidth - 24 - BOX.w / 2;
    button = { x: Math.round(cx - BOX.w / 2), y: origin.y };
  };
  const paintCaption = () => {
    const c = captionFor(voice.status, captionText);
    capLabel.textContent = c.label;
    capText.textContent = c.text;
    cap.classList.toggle('on', mode === 'standing' && pose === 'front' && Boolean(c.label || c.text)); // not while he is walking or turning
    const name = voice.status in PALETTES ? voice.status : 'idle';
    capLabel.style.color = PALETTES[name][0];
  };
  const setWalking = (on) => {
    if (on === walking) return;
    walking = on;
    if (on) root.setAttribute('data-walk', '1');
    else root.removeAttribute('data-walk');
  };
  const setPose = (p) => {
    if (p === pose) return;
    pose = p;
    root.setAttribute('data-pose', p);
  };

  /** Writes his position, pose and mouth to the page. */
  const draw = () => {
    const standing = mode === 'standing' && pose === 'front';
    const look = standing ? avatarLook(voice.status, voice.amp.value, time) : { scale: 1, tilt: 0, bob: 0 };
    wrap.style.translate = `${Math.round(pos.x - origin.x)}px ${Math.round(pos.y - origin.y)}px`;
    fig.style.opacity = mode === 'entering' || mode === 'exiting' ? String(emergeFade(pos.x, button.x)) : '1';
    root.style.setProperty('--s', look.scale.toFixed(3));
    root.style.setProperty('--tilt', `${look.tilt.toFixed(2)}deg`);
    root.style.setProperty('--bob', `${look.bob.toFixed(1)}px`);
    root.style.setProperty('--flip', String(face));
    const open = standing ? mouthOpen(voice.status, voice.amp.value, time) : 0;
    root.style.setProperty('--open', open.toFixed(2));
    mouth.classList.toggle('on', open > 0);
  };

  const show = () => {
    clearTimeout(hideTimer);
    root.classList.add('show');
  };
  const hide = () => {
    mode = 'hidden';
    setWalking(false);
    root.classList.remove('show');
    captionText = '';
    paintCaption();
    cancelAnimationFrame(raf);
    raf = 0;
  };
  const startEntry = () => {
    measure();
    findButton();
    pos = { ...button };
    target = { ...origin };
    mode = 'entering';
    face = 1; // the walk in the video goes right to left, so he is not mirrored
    setPose('walk');
    turnWait = 0;
    idleFor = 0;
    show();
  };
  const startExit = () => {
    findButton();
    target = { ...button };
    mode = 'exiting';
    face = -1; // walking back to the right: mirrored
    setPose('walk'); // he turns away from you first...
    turnWait = TURN_SECONDS; // ...and only then sets off
    paintCaption();
  };

  /** Moves him on by `dt` seconds. */
  const tick = (dt) => {
    if (mode === 'hidden') return;
    if (mode === 'standing') {
      setWalking(false);
      if (active()) idleFor = 0;
      else {
        idleFor += dt;
        if (idleFor > IDLE_BEFORE_LEAVING) startExit();
      }
      return;
    }
    if (turnWait > 0) {
      turnWait -= dt;
      setWalking(false);
      return;
    }
    const r = stepToward(pos, target, WALK.speed, dt);
    pos = { x: r.x, y: r.y };
    setWalking(true);
    if (r.arrived) {
      setWalking(false);
      if (mode === 'exiting') return void hide();
      mode = 'standing'; // at the left corner: he turns to face you
      setPose('front');
      face = 1;
      paintCaption();
    }
  };
  const frame = (ts) => {
    const dt = Math.min(0.1, last ? (ts - last) / 1000 : 0.016);
    last = ts;
    time += dt;
    tick(dt);
    draw();
    raf = mode === 'hidden' ? 0 : requestAnimationFrame(frame);
    if (!raf) last = 0;
  };
  const wake = () => {
    if (!raf && mode !== 'hidden' && !document.hidden && !reduced()) raf = requestAnimationFrame(frame);
  };

  const onStatus = () => {
    if (reduced()) {
      // no walking: he just appears where he stands, facing you, and fades away a few seconds after the work is done
      clearTimeout(hideTimer);
      if (active()) {
        measure();
        pos = { ...origin };
        mode = 'standing';
        setPose('front');
        face = 1;
        show();
        draw();
      } else if (mode !== 'hidden') hideTimer = setTimeout(hide, IDLE_BEFORE_LEAVING * 1000);
      paintCaption();
      return;
    }
    if (active()) {
      if (mode === 'hidden') startEntry();
      else if (mode === 'exiting') {
        target = { ...origin }; // called again while leaving: turn round and walk back
        face = 1;
        turnWait = 0;
        mode = 'entering';
      }
      idleFor = 0;
    }
    paintCaption();
    wake();
  };
  const onCaption = (e) => {
    captionText = String(e.detail?.text ?? '');
    paintCaption();
  };
  const onHidden = () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
      if (arOn) {
        cam.stop(); // never keep the camera on in the background
        arOn = false;
        root.classList.remove('cam');
      }
    } else wake();
  };
  const onResize = () => {
    if (mode === 'standing') {
      measure();
      pos = { ...origin };
    }
  };
  document.addEventListener('agro360:assistant-status', onStatus);
  document.addEventListener('agro360:assistant-caption', onCaption);
  document.addEventListener('visibilitychange', onHidden);
  addEventListener('resize', onResize);
  measure();
  draw();
  onStatus(); // the status that made the person load this may already have changed

  const note = (text) => {
    const n = h('div', { class: 'agro-ar-note', role: 'status' }, text);
    root.append(n);
    setTimeout(() => n.remove(), 5000);
  };
  handle = {
    async setAr(on) {
      if (!on) {
        arOn = false;
        cam.stop();
        root.classList.remove('cam');
        onStatus();
        return 'off';
      }
      const r = await cam.start();
      if (r === 'on') {
        arOn = true;
        root.classList.add('cam');
        onStatus();
      } else {
        // graceful: the farmer keeps working over the page without the camera
        note(
          r === 'denied'
            ? 'Camera is blocked, so the assistant stays over the page without it. Allow the camera in the address bar to use AR mode.'
            : 'This browser has no camera access, so the assistant stays over the page without it.',
        );
      }
      return r;
    },
    dispose() {
      document.removeEventListener('agro360:assistant-status', onStatus);
      document.removeEventListener('agro360:assistant-caption', onCaption);
      document.removeEventListener('visibilitychange', onHidden);
      removeEventListener('resize', onResize);
      cancelAnimationFrame(raf);
      clearTimeout(hideTimer);
      cam.stop();
      root.remove();
      handle = null;
    },
  };
  return handle;
}
