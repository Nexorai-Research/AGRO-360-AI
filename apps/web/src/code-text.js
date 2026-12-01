// A value written as a stored code ("PART_RECEIVED", "cash flow", "manual") shown as words in a list (AUX-010). Pure.
import { words } from './area-models.js';

// columns that hold identifiers or names: their text is never rewritten
const IDENTIFIERS = /code|number|no\.|sku|key|prefix|\bid\b|batch|reference|gstin|hsn|checksum|document|username|product|name|entry|account|address|email/i;
const LOWER_COLUMNS = /^(type|kind|method|category|outcome|severity|subject|status|paid|on|certified|channel|surface)$/i;

/** The text to show for a list cell under `title`; the same text when it is not a code. */
export function codeToWords(title, text) {
  const t = String(text ?? '').trim();
  if (!t || IDENTIFIERS.test(String(title ?? ''))) return text;
  if (/^[A-Z]{2,}(_[A-Z0-9]+)+$/.test(t) || /^(COMPLETED|PENDING|SUBMITTED|CANCELLED|APPROVED|REJECTED|INTERNAL|EXTERNAL|MANUAL|AUTO|GENERIC)$/.test(t))
    return words(t);
  if (LOWER_COLUMNS.test(String(title ?? '').trim()) && /^[a-z][a-z _]{1,40}$/.test(t)) return words(t);
  return text;
}
