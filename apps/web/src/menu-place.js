// Where the menu sits: along the top (as it always has) or down the left side. The choice is remembered on this device.
const PLACE_KEY = 'agro360.menuPlace';

export function menuOnSide(store = () => localStorage) {
  try {
    return store().getItem(PLACE_KEY) === 'side';
  } catch {
    return false; // blocked storage: the top menu
  }
}

export function setMenuOnSide(on, store = () => localStorage) {
  try {
    store().setItem(PLACE_KEY, on ? 'side' : 'top');
  } catch {
    /* not remembered */
  }
}
