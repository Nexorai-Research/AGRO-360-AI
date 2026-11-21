// Shell translations. The text and the list of languages live in i18n-data.js: English plus the 22 scheduled languages of India. A missing key falls back to English,
// then to the key itself. The language is the account preference (/me/preferences); a choice made in the header is saved there and remembered on this device.
import { LANGS as ALL_LANGS, RTL, TRANSLATIONS } from './i18n-data.js';

export const LANGS = ALL_LANGS;
const KEY = 'agro360.lang';
let lang = 'en';
export const getLang = () => lang;
export const storedLang = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
export function setLang(l) {
  lang = LANGS.some(([v]) => v === l) ? l : 'en';
  document.documentElement.lang = lang;
  document.documentElement.dir = RTL.has(lang) ? 'rtl' : 'ltr';
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* not remembered */
  }
}
export const t = (s) => TRANSLATIONS[lang]?.[s] ?? s;
// Month and day names in the chosen language, only for the languages the browser has a calendar for (for the others it would print things like "M11 8", so the browser's own is used).
const DATE_LANGS = new Set(['hi', 'bn', 'te', 'mr', 'ta', 'ur', 'gu', 'kn', 'ml', 'or', 'pa', 'as', 'ne']);
export const dateLocales = () => (DATE_LANGS.has(lang) ? [`${lang}-IN-u-nu-latn`, 'en-IN'] : []);
