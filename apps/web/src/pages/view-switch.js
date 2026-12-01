// The "screen | Dashboard" tabs of a screen that had no tabs of its own, and the box the dashboard is drawn into. The screen opens as before.
import { h } from '../ui.js';

export function viewSwitch(label, redraw, summary = 'Dashboard') {
  let shown = 'screen';
  const go = (key) => {
    shown = key;
    return redraw();
  };
  return {
    get on() {
      return shown === 'dashboard';
    },
    /** Back to the screen itself, where the records are. */
    back: () => go('screen'),
    tabs: () =>
      h(
        'div',
        { class: 'tabs', role: 'tablist' },
        [
          ['screen', label],
          ['dashboard', summary],
        ].map(([key, text]) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: `tab${key === shown ? ' on' : ''}`,
              'aria-selected': key === shown ? 'true' : 'false',
              onClick: () => go(key),
            },
            text,
          ),
        ),
      ),
    body(build) {
      const host = h('div', {}, h('p', { class: 'muted' }, 'Loading...'));
      build().then(
        (node) => host.replaceChildren(node),
        (e) => host.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message)),
      );
      return host;
    },
  };
}
