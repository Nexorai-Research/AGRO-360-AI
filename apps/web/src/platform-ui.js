// The platform console has two designs, chosen with a button in its header and remembered on this device:
// "soft" (platform-soft.css, blue menu) and "nature" (theme-nature.css, with platform-nature.css for the console's own screens).
// A franchise user has the same choice for their own screens, on My account > Preferences, in everyday words: "Green look" (theme-nature.css, as
// before) or "Blue look" (shop-soft.css). It has no button in the header. Both choices are remembered on this device.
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
  document.body.classList.remove('shop-soft'); // a franchise person's own choice is put on after this (applyShopLook)
}

// ---- the franchise user's choice ---------------------------------------------------------------------------------------------------------
/** Only when the platform administrator has given the franchise this (Access control); without it the screens stay in the green look. */
export const LOOK_PERMISSION = 'org.screen_look.choose';

export const SHOP_LOOKS = [
  ['green', 'Green look'],
  ['blue', 'Blue look'],
];
const lookKey = (userId) => `agro360.look.${userId ?? 'me'}`; // per person: two people may share a counter computer

/** Anything but a saved "blue" is the green look the screens already had. */
export const shopLook = (saved) => (saved === 'blue' ? 'blue' : 'green');

export function savedShopLook(userId) {
  try {
    return shopLook(localStorage.getItem(lookKey(userId)));
  } catch {
    return 'green';
  }
}

export function applyShopLook(userId, look = savedShopLook(userId)) {
  document.body.classList.toggle('shop-soft', look === 'blue');
}

/** The two buttons on My account > Preferences. The change is seen at once; there is nothing to save. */
export function shopLookPicker(userId) {
  const buttons = SHOP_LOOKS.map(([value, label]) =>
    h(
      'button',
      {
        type: 'button',
        class: 'btn',
        onClick: () => {
          try {
            localStorage.setItem(lookKey(userId), value);
          } catch {
            /* not remembered */
          }
          applyShopLook(userId, value);
          mark(value);
        },
      },
      label,
    ),
  );
  const mark = (chosen) =>
    buttons.forEach((b, i) => {
      const on = SHOP_LOOKS[i][0] === chosen;
      b.classList.toggle('primary', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  mark(savedShopLook(userId));
  return h(
    'div',
    { class: 'field look-field', role: 'group', 'aria-label': 'Screen look' },
    h('span', {}, 'Screen look'),
    h('div', { class: 'row-actions' }, buttons),
    h('p', { class: 'muted small' }, 'Changes the colours and style of your screens on this device.'),
  );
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
