// The "Ask AI" button can be dragged anywhere on the screen (mouse or finger), so it never sits on top of what someone wants to click. Its place is kept on this
// device and it always stays fully on screen. A press that does not move is still a click and opens the assistant; Alt + arrow keys move it from the keyboard.

const KEY = 'agro360.aiFabPlace';
const MOVE = 6; // pixels of movement before a press becomes a drag
const STEP = 24; // pixels per Alt + arrow key

/** Keeps a w x h box fully on a W x H screen, `m` pixels from every edge. Pure. */
export function clampPlace({ x, y }, { w, h }, { W, H }, m = 8) {
  return {
    x: Math.round(Math.min(Math.max(m, x), Math.max(m, W - w - m))),
    y: Math.round(Math.min(Math.max(m, y), Math.max(m, H - h - m))),
  };
}

const KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export function makeDraggable(btn) {
  let place = null;
  const put = (p) => {
    place = clampPlace(p, { w: btn.offsetWidth, h: btn.offsetHeight }, { W: innerWidth, H: innerHeight });
    Object.assign(btn.style, { left: `${place.x}px`, top: `${place.y}px`, right: 'auto', bottom: 'auto' });
  };
  const save = () => {
    try {
      if (place) localStorage.setItem(KEY, JSON.stringify(place));
    } catch {
      /* blocked storage: the place lasts until the page is reloaded */
    }
  };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) requestAnimationFrame(() => put(saved));
  } catch {
    /* no saved place: the corner the styles give it */
  }

  let start = null;
  let dragged = false;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = btn.getBoundingClientRect();
    start = { px: e.clientX, py: e.clientY, x: r.left, y: r.top, id: e.pointerId };
    dragged = false;
    btn.setPointerCapture?.(e.pointerId); // a quick drag that leaves the button at once still moves it
  });
  btn.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.px;
    const dy = e.clientY - start.py;
    if (!dragged && Math.hypot(dx, dy) < MOVE) return;
    if (!dragged) {
      dragged = true;
      btn.classList.add('dragging');
    }
    put({ x: start.x + dx, y: start.y + dy });
  });
  const end = (e) => {
    if (!start || e.pointerId !== start.id) return;
    start = null;
    btn.classList.remove('dragging');
    if (dragged) save();
  };
  btn.addEventListener('pointerup', end);
  btn.addEventListener('pointercancel', end);
  btn.addEventListener('lostpointercapture', end); // a release the button did not see still ends the drag
  // a drag is not a click: the assistant opens only on a press that did not move
  btn.addEventListener(
    'click',
    (e) => {
      if (!dragged) return;
      dragged = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  btn.addEventListener('keydown', (e) => {
    const d = KEYS[e.key];
    if (!e.altKey || !d) return;
    e.preventDefault();
    const r = btn.getBoundingClientRect();
    put({ x: r.left + d[0] * STEP, y: r.top + d[1] * STEP });
    save();
  });
  // a smaller window keeps the button on screen
  globalThis.addEventListener?.('resize', () => place && put(place));
}
