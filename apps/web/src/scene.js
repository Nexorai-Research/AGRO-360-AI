// Flat-design three.js scenes. Two things live here:
//  1. mountScene(): the calm background behind every screen (layered flat hills and slowly drifting flat shapes) on one fixed, click-through canvas;
//  2. skyline(): a small isometric "usage skyline" chart for the observability screens, with an SVG bar chart as the fallback.
// Everything is flat: unlit solid colours, no lighting, no textures, no shadows. Both degrade safely: without WebGL (or when the vendor bundle cannot load) the page simply shows its
// plain flat background / the SVG chart, and with "reduce motion" nothing animates (one still frame is drawn). The canvases never take clicks or focus, and the data in a chart is always
// available as a table next to it.
import { h } from './ui.js';

let THREE = null;
async function three() {
  if (THREE) return THREE;
  try {
    THREE = await import('./vendor/three.min.js');
  } catch {
    THREE = false;
  }
  return THREE;
}
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const isDark = () => document.documentElement.dataset.theme === 'dark';

function webglOk() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

/** Seeded pseudo-random numbers, so the same window size always gives the same picture (no flicker on resize). */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

let sceneHandle = null;

/** Mounts the flat background once. Returns a stop function (or null when it cannot run). */
export async function mountScene() {
  if (sceneHandle) return sceneHandle;
  if (!webglOk()) return null;
  const T = await three();
  if (!T) return null;
  const canvas = h('canvas', { class: 'flat-scene', 'aria-hidden': 'true' });
  let renderer;
  try {
    renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch {
    return null;
  }
  renderer.setClearColor(0x000000, 0);
  document.body.prepend(canvas);

  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(0, 1, 1, 0, -100, 100); // one world unit = one CSS pixel, y up, origin bottom-left
  let W = 0;
  let H = 0;
  let hills = [];
  let bits = [];
  let pointer = { x: 0, y: 0 };
  let raf = 0;
  let last = 0;

  const palette = () => {
    const dark = isDark();
    return {
      hills: [cssVar('--brand', '#1b7a45'), cssVar('--brand-2', '#0e8f7a'), cssVar('--brand', '#1b7a45')],
      bits: [cssVar('--brand', '#1b7a45'), cssVar('--brand-2', '#0e8f7a'), dark ? '#f0c070' : '#e0a22a', cssVar('--info', '#1f5fa6')],
      hillOpacity: dark ? [0.1, 0.14, 0.2] : [0.1, 0.15, 0.22],
      bitOpacity: dark ? 0.2 : 0.16,
    };
  };

  function hillShape(baseY, amp, phase, wave) {
    const s = new T.Shape();
    s.moveTo(0, 0);
    s.lineTo(0, baseY);
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
      const x = (W * i) / steps;
      s.lineTo(
        x,
        baseY + Math.sin((i / steps) * Math.PI * 2 * wave + phase) * amp + Math.sin((i / steps) * Math.PI * 2 * wave * 2.3 + phase * 1.7) * amp * 0.35,
      );
    }
    s.lineTo(W, 0);
    s.closePath();
    return new T.ShapeGeometry(s);
  }
  function leafShape(size) {
    const s = new T.Shape();
    s.moveTo(0, -size);
    s.quadraticCurveTo(size * 0.9, -size * 0.2, 0, size);
    s.quadraticCurveTo(-size * 0.9, -size * 0.2, 0, -size);
    return new T.ShapeGeometry(s);
  }
  function geometryFor(kind, size) {
    switch (kind) {
      case 0:
        return new T.CircleGeometry(size, 6); // hexagon
      case 1:
        return new T.CircleGeometry(size, 3); // triangle
      case 2:
        return new T.CircleGeometry(size * 0.8, 32); // dot
      case 3:
        return new T.RingGeometry(size * 0.55, size, 32); // ring
      case 4:
        return leafShape(size);
      default:
        return new T.PlaneGeometry(size * 1.4, size * 1.4); // square (turned into a diamond by its rotation)
    }
  }

  function dispose(list) {
    for (const o of list) {
      scene.remove(o.mesh);
      o.mesh.geometry.dispose();
      o.mesh.material.dispose();
    }
  }

  function build() {
    dispose(hills);
    dispose(bits);
    hills = [];
    bits = [];
    const p = palette();
    const rand = rng(7919);
    // layered hills at the foot of the page, back to front
    [
      { base: H * 0.2, amp: H * 0.035, wave: 1.1, phase: 0.4, par: 6 },
      { base: H * 0.13, amp: H * 0.03, wave: 1.6, phase: 2.1, par: 12 },
      { base: H * 0.06, amp: H * 0.025, wave: 2.2, phase: 4.2, par: 20 },
    ].forEach((l, i) => {
      const mesh = new T.Mesh(
        hillShape(l.base, l.amp, l.phase, l.wave),
        new T.MeshBasicMaterial({ color: new T.Color(p.hills[i]), transparent: true, opacity: p.hillOpacity[i] }),
      );
      mesh.position.z = -50 + i;
      scene.add(mesh);
      hills.push({ mesh, par: l.par });
    });
    // drifting flat shapes: more on a large screen, never more than 28
    const count = Math.max(10, Math.min(28, Math.round((W * H) / 52000)));
    for (let i = 0; i < count; i++) {
      const kind = Math.floor(rand() * 6);
      const size = 14 + rand() * 40;
      const colour = p.bits[Math.floor(rand() * p.bits.length)];
      const mesh = new T.Mesh(
        geometryFor(kind, size),
        new T.MeshBasicMaterial({ color: new T.Color(colour), transparent: true, opacity: p.bitOpacity * (0.6 + rand() * 0.6), side: T.DoubleSide }),
      );
      mesh.position.set(rand() * W, H * 0.18 + rand() * H * 0.82, -10 + rand() * 8);
      mesh.rotation.z = rand() * Math.PI * 2;
      scene.add(mesh);
      bits.push({ mesh, rise: 3 + rand() * 7, spin: (rand() - 0.5) * 0.25, par: 4 + rand() * 18, size, x0: mesh.position.x });
    }
  }

  function recolour() {
    const p = palette();
    hills.forEach((o, i) => {
      o.mesh.material.color.set(p.hills[i]);
      o.mesh.material.opacity = p.hillOpacity[i];
    });
    const rand = rng(31);
    bits.forEach((o) => {
      o.mesh.material.color.set(p.bits[Math.floor(rand() * p.bits.length)]);
      o.mesh.material.opacity = p.bitOpacity * (0.6 + rand() * 0.6);
    });
    draw();
  }

  function size() {
    W = Math.max(1, window.innerWidth);
    H = Math.max(1, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(W, H, false);
    canvas.width = Math.round(W * Math.min(window.devicePixelRatio || 1, 1.5));
    canvas.height = Math.round(H * Math.min(window.devicePixelRatio || 1, 1.5));
    camera.left = 0;
    camera.right = W;
    camera.bottom = 0;
    camera.top = H;
    camera.updateProjectionMatrix();
    build();
    draw();
  }

  function draw() {
    renderer.render(scene, camera);
  }

  function frame(now) {
    raf = 0;
    if (document.hidden || reduced()) return;
    const dt = Math.min(0.1, (now - last) / 1000 || 0);
    if (now - last < 30) {
      raf = requestAnimationFrame(frame); // ~30 frames a second is plenty for a background
      return;
    }
    last = now;
    for (const o of bits) {
      o.mesh.position.y += o.rise * dt;
      o.mesh.rotation.z += o.spin * dt;
      if (o.mesh.position.y > H + o.size) {
        o.mesh.position.y = -o.size;
        o.x0 = Math.random() * W;
      }
      o.mesh.position.x = o.x0 + pointer.x * o.par;
    }
    for (const o of hills) o.mesh.position.x = pointer.x * o.par * -1;
    draw();
    raf = requestAnimationFrame(frame);
  }
  const kick = () => {
    if (!raf && !document.hidden && !reduced()) raf = requestAnimationFrame(frame);
  };

  let resizeTimer = 0;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(size, 120);
  };
  const onMove = (e) => {
    pointer = { x: (e.clientX / Math.max(1, W) - 0.5) * 2, y: (e.clientY / Math.max(1, H) - 0.5) * 2 };
  };
  const onContextLost = (e) => {
    e.preventDefault();
    stop(); // a lost graphics context just means the plain flat background stays
  };
  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointermove', onMove);
    document.removeEventListener('visibilitychange', kick);
    themeWatch.disconnect();
    canvas.remove();
    dispose(hills);
    dispose(bits);
    renderer.dispose();
    sceneHandle = null;
  }

  const themeWatch = new MutationObserver(recolour);
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  canvas.addEventListener('webglcontextlost', onContextLost);
  window.addEventListener('resize', onResize);
  window.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('visibilitychange', kick);
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', kick);
  size();
  kick();
  sceneHandle = stop;
  return stop;
}

// ---- the usage skyline -------------------------------------------------------------------------------------------------------------------------------------

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

/** The same figures as plain SVG columns: the fallback when WebGL is missing, and what a print shows. `days` = [{ day, events, errors }]. */
export function columnChart(days, { height = 190 } = {}) {
  const W = 640;
  const pad = { l: 8, r: 8, t: 14, b: 26 };
  const max = Math.max(1, ...days.map((d) => d.events));
  const slot = (W - pad.l - pad.r) / Math.max(1, days.length);
  const bw = Math.max(2, Math.min(28, slot * 0.7));
  const svg = el('svg', { viewBox: `0 0 ${W} ${height}`, class: 'obs-columns', role: 'img', 'aria-label': 'Daily activity' });
  svg.append(el('line', { x1: pad.l, x2: W - pad.r, y1: height - pad.b, y2: height - pad.b, class: 'obs-axis' }));
  days.forEach((d, i) => {
    const bh = Math.max(d.events > 0 ? 2 : 0, (d.events / max) * (height - pad.t - pad.b));
    const x = pad.l + slot * i + (slot - bw) / 2;
    const col = el('rect', { x, y: height - pad.b - bh, width: bw, height: bh, class: 'obs-col' });
    const title = el('title');
    title.textContent = `${d.day}: ${d.events} events, ${d.errors} errors`;
    col.append(title);
    svg.append(col);
    if (d.errors > 0) {
      const eh = Math.max(2, (d.errors / max) * (height - pad.t - pad.b));
      svg.append(el('rect', { x, y: height - pad.b - eh, width: bw, height: eh, class: 'obs-col err' }));
    }
    if (days.length <= 16 || i % Math.ceil(days.length / 8) === 0) {
      const tx = el('text', { x: x + bw / 2, y: height - 8, 'text-anchor': 'middle', class: 'obs-lbl' });
      tx.textContent = String(d.day).slice(5);
      svg.append(tx);
    }
  });
  return svg;
}

/**
 * An isometric flat-colour skyline of daily activity drawn with three.js: one block per day, as tall as the day's events, with a red cap sized by that day's errors.
 * Returns a host element at once (with the SVG chart in it) and swaps the 3D canvas in when it is ready; if it cannot be drawn the SVG stays.
 * `days` = [{ day, events, errors }]. Call the returned `host.cleanup()` when the screen is replaced.
 */
export function skyline(days, { height = 230 } = {}) {
  const host = h('div', { class: 'obs-skyline' });
  host.append(columnChart(days, { height }));
  host.cleanup = () => {};
  if (!webglOk() || days.length === 0) return host;
  // the caller attaches the host to the page after this function returns, so wait (a few frames at most) until it is on screen before drawing into it
  const attached = () =>
    new Promise((resolve) => {
      let tries = 0;
      const look = () => (host.isConnected ? resolve(true) : ++tries > 60 ? resolve(false) : requestAnimationFrame(look));
      look();
    });
  Promise.all([three(), attached()]).then(([T, ok]) => {
    if (!T || !ok) return;
    let renderer;
    const canvas = h('canvas', { class: 'obs-skyline-canvas', 'aria-hidden': 'true' });
    try {
      renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch {
      return;
    }
    renderer.setClearColor(0x000000, 0);
    const scene = new T.Scene();
    const group = new T.Group();
    scene.add(group);
    const max = Math.max(1, ...days.map((d) => d.events));
    const step = 1.15;
    const dark = isDark();
    const base = new T.Color(cssVar('--brand', '#1b7a45'));
    const top = base.clone().offsetHSL(0, 0, dark ? 0.16 : 0.2);
    const side = base.clone().offsetHSL(0, 0, -0.05);
    const danger = new T.Color(cssVar('--danger', '#b4232a'));
    const mats = (c1, c2, c3) => [
      new T.MeshBasicMaterial({ color: c3 }), // +x right face
      new T.MeshBasicMaterial({ color: c3 }),
      new T.MeshBasicMaterial({ color: c1 }), // +y top
      new T.MeshBasicMaterial({ color: c3 }),
      new T.MeshBasicMaterial({ color: c2 }), // +z front
      new T.MeshBasicMaterial({ color: c2 }),
    ];
    const geos = [];
    days.forEach((d, i) => {
      const hgt = Math.max(0.12, (d.events / max) * 7);
      const g = new T.BoxGeometry(0.85, hgt, 0.85);
      geos.push(g);
      const m = new T.Mesh(g, mats(top, base, side));
      m.position.set(i * step, hgt / 2, 0);
      group.add(m);
      if (d.errors > 0) {
        const eh = Math.max(0.12, Math.min(hgt, (d.errors / max) * 7));
        const eg = new T.BoxGeometry(0.88, eh, 0.88);
        geos.push(eg);
        const em = new T.Mesh(eg, mats(danger.clone().offsetHSL(0, 0, 0.1), danger, danger.clone().offsetHSL(0, 0, -0.05)));
        em.position.set(i * step, hgt + eh / 2, 0);
        group.add(em);
      }
    });
    const span = (days.length - 1) * step;
    group.position.x = -span / 2;
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    camera.position.set(4, 7, 10);
    camera.lookAt(0, 2.6, 0);
    const resize = () => {
      const w = Math.max(10, host.clientWidth);
      const hh = height;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(w, hh, false);
      const halfW = Math.max(4.5, span / 2 + 1.6);
      const halfH = (halfW * hh) / w;
      camera.left = -halfW;
      camera.right = halfW;
      camera.top = halfH * 1.05;
      camera.bottom = -halfH * 0.95;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    };
    host.replaceChildren(canvas);
    host.classList.add('is-3d');
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    host.cleanup = () => {
      ro.disconnect();
      geos.forEach((g) => g.dispose());
      group.children.forEach((m) => (Array.isArray(m.material) ? m.material.forEach((x) => x.dispose()) : m.material.dispose()));
      renderer.dispose();
    };
  });
  return host;
}
