// Which table columns hold money, how one cell of them reads, and which of them can be added up. Pure.

const MONEY_TITLE =
  /^(value|value at risk|total|amount|mrp|price|outstanding|balance.*|advance|credit|debit|taxable.*|tax|cgst|sgst|igst|cost|average cost|unit cost|paid|received|promised|opening( dr| cr)?|closing( dr| cr)?|expected|counted|difference|gross|net|net sales|allocated|spend|average bill|average rate|lifetime spend|purchases|stock value|receivables|overdue|collections|expenses|discount|margin|returned|collected|still owed|adjusted|due)$/i;
// columns that may be added: balances, rates, averages and prices are shown with ₹ but never summed
const TOTAL_TITLE =
  /^(value|value at risk|total|amount|outstanding|advance|credit|debit|taxable.*|tax|cgst|sgst|igst|paid|received|promised|gross|net|net sales|allocated|spend|purchases|receivables|overdue|collections|expenses|discount|margin|returned|collected|still owed|adjusted|due)$/i;
const AGE_BUCKET = /^(not due|\d+-\d+( days)?|\d+\+( days)?)$/i;
const PLAIN_MONEY = /^-?\d{1,3}(,\d{2,3})*\.\d{2}$|^-?\d+\.\d{2}$/;

export const isMoneyTitle = (t) => MONEY_TITLE.test(String(t ?? '').trim()) || AGE_BUCKET.test(String(t ?? '').trim());
export const canTotal = (t) => TOTAL_TITLE.test(String(t ?? '').trim()) || AGE_BUCKET.test(String(t ?? '').trim());

/** The number in a cell written as plain money ("1,234.50", "-80.00"), or null for anything else. */
export const plainAmount = (text) => {
  const s = String(text ?? '').trim();
  return PLAIN_MONEY.test(s) ? Number(s.replace(/,/g, '')) : null;
};

/** ₹1,234.50, −₹80.00. */
export const showAmount = (n) => `${n < 0 ? '−' : ''}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
