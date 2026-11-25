// AGRO 360 AI sign-in: two small enhancements, both optional. The page is complete without this file.
//  1. The short film on the story panel loads and plays only on a wide screen, for a visitor who has not asked for reduced motion or data saving, and is removed again if it cannot play.
//  2. On a pointer device the picture and the words drift a few pixels against each other as the pointer moves (a little depth); never on touch, never with reduced motion.
document.addEventListener('DOMContentLoaded', () => {
  const panel = document.querySelector('.agro-story');
  if (!panel) return;
  const wide = matchMedia('(min-width: 901px)').matches;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const net = navigator.connection;
  const saver = !!net && (net.saveData || /(^|-)2g$/.test(net.effectiveType || ''));

  const film = panel.querySelector('.agro-story-video');
  if (film) {
    if (!wide || calm || saver) film.remove();
    else {
      film.muted = true;
      film.src = film.dataset.src;
      film.addEventListener('canplay', () => film.classList.add('on'), { once: true });
      film.addEventListener('error', () => film.remove(), { once: true });
      film.play().catch(() => film.remove());
    }
  }

  if (wide && !calm && matchMedia('(hover: hover)').matches) {
    let raf = 0;
    panel.addEventListener('pointermove', (e) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const r = panel.getBoundingClientRect();
        panel.style.setProperty('--px', ((e.clientX - r.left) / r.width - 0.5).toFixed(3));
        panel.style.setProperty('--py', ((e.clientY - r.top) / r.height - 0.5).toFixed(3));
      });
    });
  }
});
