// Field configuration (M03): a franchise can hide, rename, reorder or require optional form fields. Read once per screen and remembered for the page's life.
// This only shapes the form - the API validates the values itself, and fields the registry marks locked can never be hidden or made optional.
import { api } from './api.js';
import { getLang } from './i18n.js';

const cache = new Map();

/** The configuration of a screen, or null if it cannot be loaded (the form then simply shows its defaults). */
export async function loadFieldConfig(screen) {
  if (!cache.has(screen))
    cache.set(
      screen,
      api('GET', `/config/fields/${screen}`).catch(() => null),
    );
  return cache.get(screen);
}
/** Call after the configuration is saved so the next form shows it. */
export const forgetFieldConfig = () => cache.clear();

/** Returns the field list with the franchise's overrides applied. Fields not in the registry are left exactly as given. */
export async function applyFieldConfig(screen, fields) {
  const cfg = await loadFieldConfig(screen);
  if (!cfg) return fields;
  const by = new Map(cfg.fields.map((f) => [f.field, f]));
  const lang = getLang();
  const out = [];
  fields.forEach((f, i) => {
    const c = by.get(f.name);
    if (!c) return out.push({ f, i });
    if (c.visible === false) return;
    const label = c.labels?.[lang] || c.labels?.en || f.label;
    out.push({ f: { ...f, label, required: c.required === null ? f.required : c.required }, i: c.sortOrder ?? i });
  });
  return out.sort((a, b) => a.i - b.i).map((x) => x.f);
}
