// A slide-over side window: the dashboard stays behind it, so a quick action can be finished without losing the page. Esc, the Close button or a click outside closes it.
import { h } from './ui.js';

let open = null;

/**
 * @param {{ title: string, run: (body: HTMLElement) => Promise<void> | void }} cfg run() fills the body (it may be async); a failure is shown inside the window.
 */
export function openDrawer({ title, run }) {
  open?.close();
  const body = h('div', { class: 'drawer-body' }, h('p', { class: 'muted' }, 'Loading...'));
  const returnTo = document.activeElement;
  const close = () => {
    panel.classList.remove('in');
    scrim.classList.remove('in');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => (panel.remove(), scrim.remove()), 200);
    open = null;
    returnTo?.focus?.();
  };
  const onKey = (e) => e.key === 'Escape' && !document.querySelector('dialog[open]') && close();
  const scrim = h('div', { class: 'drawer-scrim', onClick: close });
  const panel = h(
    'aside',
    { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h(
      'div',
      { class: 'drawer-head' },
      h('button', { type: 'button', class: 'btn small', onClick: close, 'aria-label': 'Back to the dashboard' }, '\u2190 Back'),
      h('h2', {}, title),
      h('button', { type: 'button', class: 'btn small', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ),
    body,
  );
  document.body.append(scrim, panel);
  requestAnimationFrame(() => (panel.classList.add('in'), scrim.classList.add('in')));
  document.addEventListener('keydown', onKey);
  Promise.resolve()
    .then(() => run(body))
    .catch((e) => body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message)));
  open = { close };
  return open;
}
