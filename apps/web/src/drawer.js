// A slide-over side window: the dashboard stays behind it, so a quick action can be finished without losing the page. Esc, the Close button or a click outside closes it.
// G2: a click outside or Esc is easy to do by mistake, so while the window holds work in progress (an element marked data-unsaved="true", such as a bill with
// items) the person is asked first. The Close and Back buttons close it at once.
import { confirmDialog, h } from './ui.js';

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
  let asking = false;
  const closeByAccident = async () => {
    if (asking) return;
    if (body.querySelector('[data-unsaved="true"]')) {
      asking = true;
      const leave = await confirmDialog(
        'Close this window?',
        'The bill you started is kept on the counter: open New bill again, or Sales > Counter, to finish it.',
        'Close',
      ).finally(() => (asking = false));
      if (!leave) return;
    }
    close();
  };
  const onKey = (e) => e.key === 'Escape' && !document.querySelector('dialog[open]') && closeByAccident();
  const scrim = h('div', { class: 'drawer-scrim', onClick: closeByAccident });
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
