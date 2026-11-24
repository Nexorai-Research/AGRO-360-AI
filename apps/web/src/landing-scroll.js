// Inertial ("buttery") page scroll for the landing page, in the spirit of Lenis: the mouse wheel moves a target position and the page glides to it with an exponential ease, so every
// scroll-driven effect on the page moves smoothly instead of in wheel-notch jumps. Touch, keyboard, scrollbar drags and anchor jumps stay native (the glide simply follows them).
// Nothing is intercepted for reduced-motion visitors, for touch screens, or for wheel events over something that scrolls on its own (a select list, a text area).
// Returns a stop function; the glide also ends by itself when the page is replaced.
export function smoothScroll(isAlive) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || matchMedia('(pointer: coarse)').matches) return () => {};
  let target = scrollY;
  let cur = scrollY;
  let raf = 0;
  let last = 0;

  const max = () => document.documentElement.scrollHeight - innerHeight;
  const frame = (now) => {
    raf = 0;
    if (!isAlive()) return stop();
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    cur += (target - cur) * (1 - Math.exp(-dt * 7.5));
    if (Math.abs(target - cur) < 0.4) cur = target;
    scrollTo({ top: cur, left: 0, behavior: 'instant' });
    if (cur !== target) raf = requestAnimationFrame(frame);
  };
  const onWheel = (e) => {
    if (!isAlive()) return stop();
    if (e.ctrlKey || e.defaultPrevented) return;
    // let controls that scroll themselves (lists, text areas) keep the wheel
    for (let n = e.target; n && n !== document.body; n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) return;
    }
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 34 : e.deltaMode === 2 ? innerHeight : 1;
    target = Math.min(max(), Math.max(0, target + e.deltaY * unit * 0.9));
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  };
  // anything else that moves the page (keys, scrollbar, #links, scrollIntoView) is followed, not fought. A scroll event that lands where the glide itself just put the page is ignored.
  const onScroll = () => {
    if (Math.abs(scrollY - cur) <= 2) return;
    target = cur = scrollY;
  };
  addEventListener('wheel', onWheel, { passive: false });
  addEventListener('scroll', onScroll, { passive: true });
  function stop() {
    removeEventListener('wheel', onWheel);
    removeEventListener('scroll', onScroll);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }
  return stop;
}
