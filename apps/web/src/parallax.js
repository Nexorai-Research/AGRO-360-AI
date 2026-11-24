// Parallax scroll for the whole web app, in one place. Elements opt in with an attribute; every screen that uses the shared page() header gets it automatically.
//   data-px="k"       the element drifts against the page by k x the screen height, centred on the middle of the screen (k > 0 slower than the page, k < 0 faster). Use 0.03 .. 0.15.
//   data-px-top="k"   the element drifts by k x the distance scrolled (a band at the top of a page: the film behind the hero is 0.3, the words over it -0.15).
//   data-px-fade      with data-px-top: the element also fades out over the first 80 % of a screen of scrolling.
//   .page-head        the title block of every app screen: it drifts down by a quarter of the scroll (at most 40 px) and fades out, so it never meets the content below it.
// Only the `translate` and `opacity` properties are written, so no layout is touched and the hover / reveal transforms of the elements keep working. One scroll loop serves the
// page; it skips elements far outside the screen. Phones get half the distance. Nothing runs for visitors who ask for reduced motion.
const SELECTOR = '[data-px], [data-px-top], .page-head';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function startParallax() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let raf = 0;

  const apply = () => {
    raf = 0;
    const H = innerHeight;
    const sy = scrollY;
    const amp = innerWidth < 700 ? 0.5 : 1;
    for (const el of document.querySelectorAll(SELECTOR)) {
      const last = el._py ?? 0;
      let y;
      let fade = null;
      if (el.classList.contains('page-head')) {
        const s = clamp(sy, 0, 160);
        y = s * 0.25 * amp;
        fade = 1 - (s / 160) * 0.9;
      } else if (el.dataset.pxTop !== undefined) {
        const k = Number(el.dataset.pxTop) || 0;
        y = clamp(sy, 0, H * 1.5) * k * amp;
        if (el.dataset.pxFade !== undefined) fade = 1 - clamp(sy / (H * 0.8), 0, 1);
      } else {
        const r = el.getBoundingClientRect();
        if (r.bottom - last < -H || r.top - last > H * 2) continue; // far away: leave it where it is
        const k = Number(el.dataset.px) || 0;
        const centre = r.top - last + r.height / 2; // the layout position, without the shift applied before
        y = clamp(-((centre - H / 2) / H) * k * H * amp, -120, 120);
      }
      if (Math.abs(y - last) > 0.05) {
        el._py = y;
        el.style.translate = `0 ${y.toFixed(1)}px`;
      }
      if (fade !== null) el.style.opacity = fade.toFixed(3);
    }
  };
  const ask = () => {
    if (!raf) raf = requestAnimationFrame(apply);
  };
  addEventListener('scroll', ask, { passive: true });
  addEventListener('resize', ask);
  // screens appear after the page has loaded: place them as soon as they are on the page
  new MutationObserver(ask).observe(document.body, { childList: true, subtree: true });
  ask();
}
