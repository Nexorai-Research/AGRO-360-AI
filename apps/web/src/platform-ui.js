// The platform console has two designs, chosen with a button in its header and remembered on this device:
// "soft" (platform-soft.css, blue menu) and "nature" (theme-nature.css, with platform-nature.css for the console's own screens).
// Franchise screens have no choice here: for them theme-nature.css is always on and the console's sheets match nothing.
import { h } from './ui.js';

const KEY = 'agro360.platform.ui';
const LABEL = { soft: 'Design: Soft', nature: 'Design: Nature' };

/** Anything but a saved "nature" is the soft design. */
export const uiStyle = (saved) => (saved === 'nature' ? 'nature' : 'soft');

function saved() {
  try {
    return uiStyle(localStorage.getItem(KEY));
  } catch {
    return 'soft'; // blocked storage
  }
}

/** Which of the two sheets are on. Anyone who is not on the platform console gets the application's own theme. */
export const sheetsOn = (isPlatform, style) => ({ nature: !isPlatform || style === 'nature', soft: Boolean(isPlatform) && style === 'soft' });

export function applyPlatformUi(isPlatform, style = saved()) {
  const on = sheetsOn(isPlatform, style);
  const sheet = (name) => document.querySelector(`link[href="/src/${name}.css"]`);
  if (sheet('theme-nature')) sheet('theme-nature').disabled = !on.nature;
  if (sheet('platform-soft')) sheet('platform-soft').disabled = !on.soft;
  document.body.classList.toggle('ui-nature', Boolean(isPlatform) && style === 'nature');
}

export function uiStyleButton() {
  let style = saved();
  const button = h(
    'button',
    {
      type: 'button',
      class: 'btn small ui-switch',
      title: 'Change the design',
      onClick: () => {
        style = style === 'soft' ? 'nature' : 'soft';
        try {
          localStorage.setItem(KEY, style);
        } catch {
          /* not remembered */
        }
        applyPlatformUi(true, style);
        button.textContent = LABEL[style];
      },
    },
    LABEL[style],
  );
  return button;
}
