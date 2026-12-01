// Which table cells are one unbreakable value. A table that is short of room scrolls sideways; it never cuts an amount, a code or a date in two.
const MONEY = /^[-−]?\s?₹\s?[-−]?[\d,]+(\.\d+)?$/;
const DATE = /^(\d{1,2}[ -][A-Za-z]{3,9}[ -,]*\d{4}|[A-Za-z]{3,9} \d{1,2}, \d{4})$/;
const TOKEN = /^\S{1,24}$/; // one short word: a code, a number, a date written with - or /, "CGST+SGST"

/** Figures joined by hyphens inside a longer name (a fertilizer grade such as 10-26-26): split() on this keeps them as parts of their own. */
export const JOINED_FIGURES = /(\d+(?:[-/]\d+)+)/;

export function isAtom(text) {
  const s = String(text ?? '').trim();
  return TOKEN.test(s) || MONEY.test(s) || DATE.test(s);
}
