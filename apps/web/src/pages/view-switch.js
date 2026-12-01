// The "Dashboard | screen" tabs of a screen that had no tabs of its own, and the box the dashboard is drawn into. Dashboard is the first tab and the one
// the screen opens on; the screen's own tab (Roles, Users, ...) is beside it.
import { h } from '../ui.js';

// a screen that names its summary tab (the platform console) lists its records first and opens on them
export function viewSwitch(label, redraw, summary) {
  let shown = summary ? 'screen' : 'dashboard';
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
          ...(summary
            ? [
                ['screen', label],
                ['dashboard', summary],
              ]
            : [
                ['dashboard', 'Dashboard'],
                ['screen', label],
              ]),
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
