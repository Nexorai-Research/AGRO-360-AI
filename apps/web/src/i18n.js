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
