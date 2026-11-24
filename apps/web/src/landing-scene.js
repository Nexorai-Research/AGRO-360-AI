// Hero for the landing page: one full screen of a film of crop fields with the headline over it. No scroll effect: the page simply scrolls on to the next section.
// The film plays only while it is on screen; reduced motion shows the still poster. Local files only, so the strict CSP stays in force.
import { h } from './ui.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const src = (n) => `/src/assets/${n}`;

export function heroScene(copy) {
  const video = h('video', {
    class: 'sc-video',
    'data-px-top': '0.32',
    muted: true,
    loop: true,
    playsinline: true,
    preload: 'auto',
    'aria-hidden': 'true',
    tabindex: '-1',
  });
  video.muted = true;
  video.src = src('video/hero-aerial.mp4');
  const hint = h('div', { class: 'sc-hint', 'aria-hidden': 'true' }, h('i', {}), h('span', {}, 'Scroll'));
  const text = h('div', { class: 'sc-copy', 'data-px-top': '-0.16', 'data-px-fade': 'true' }, copy);
  const stage = h(
    'div',
    { class: 'sc-stage' },
    video,
    h('div', { class: 'sc-grade', 'aria-hidden': 'true' }),
    h('div', { class: 'sc-vig', 'aria-hidden': 'true' }),
    text,
    hint,
  );
  const el = h('section', { class: 'sc', id: 'lp-top' }, stage);

  // the film plays only while the hero is on screen
  new IntersectionObserver(([e]) => {
    if (reduced()) return;
    (e.isIntersecting ? video.play() : Promise.resolve(video.pause())).catch(() => {});
  }).observe(el);
  return { el };
}
