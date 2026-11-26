// Pure helpers of the customers screens (no browser globals), kept apart so they can be unit tested.

/** The territory choices for the list filter: every territory of the franchise (inactive ones are marked) with its customer count, then the customers no territory covers yet. */
export function territoryOptions(items) {
  const rows = [...items]
    .sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'ACTIVE' ? -1 : 1))
    .map((t) => ({
      value: t.id,
      label: `${t.name}${t.status === 'ACTIVE' ? '' : ' (inactive)'}${typeof t.customerCount === 'number' ? ` · ${t.customerCount}` : ''}`,
    }));
  return [...rows, { value: 'none', label: 'No territory (village not assigned)' }];
}

/**
 * Purchase-plan items typed one per line as `item | quantity | needed by (YYYY-MM-DD, optional)` -> API lines.
 * Throws an Error that names the offending line, so the dialog shows what to fix.
 */
export function parsePlanLines(text) {
  const out = [];
  String(text ?? '')
    .split('\n')
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      const [description, qty, neededBy] = line.split('|').map((x) => x.trim());
      if (!description) throw new Error(`Line ${i + 1}: the item is missing`);
      if (!qty || !/^\d+(\.\d{1,3})?$/.test(qty) || Number(qty) <= 0) throw new Error(`Line ${i + 1}: the quantity must be a number above 0`);
      if (neededBy && !/^\d{4}-\d{2}-\d{2}$/.test(neededBy)) throw new Error(`Line ${i + 1}: the date must look like 2026-11-30`);
      out.push({ description, qty, ...(neededBy ? { neededBy } : {}) });
    });
  if (!out.length) throw new Error('Add at least one item');
  return out;
}
/** The inverse of parsePlanLines, for the edit dialog. */
export const planLinesText = (lines) => lines.map((l) => [l.description, l.qty, l.neededBy ?? ''].join(' | ').replace(/ \| $/, '')).join('\n');

const pad = (x) => String(x).padStart(2, '0');
/** `date` (YYYY-MM-DD) plus `months`, keeping the day of month where the month has it (31 Jan + 1 month = 28/29 Feb). */
export function addMonthsIso(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${pad(month + 1)}-${pad(Math.min(d, last))}`;
}
/** Splits `total` (whole rupees) into `count` whole-rupee instalments `everyMonths` apart from `first`; the last one takes what is left over. */
export function splitInstallments(total, count, first, everyMonths = 1) {
  const rupees = Number(total);
  if (!Number.isFinite(rupees) || rupees <= 0) throw new Error('Enter the amount first');
  if (!Number.isInteger(rupees)) throw new Error('Amount must be a whole number. Decimal values are not allowed.');
  if (!Number.isInteger(count) || count < 2 || count > 12) throw new Error('Choose 2 to 12 instalments');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first)) throw new Error('Choose the first instalment date');
  const base = Math.floor(rupees / count);
  if (base < 1) throw new Error('The amount is too small to split into that many instalments');
  return Array.from({ length: count }, (_, i) => ({
    amount: String(i === count - 1 ? rupees - base * (count - 1) : base),
    promiseDate: addMonthsIso(first, i * everyMonths),
  }));
}
/** Quick-fill amounts for the promise dialog: a share of what is outstanding in whole rupees, never more than is owed; empty when that is under one rupee. */
export function shareOf(outstanding, percent) {
  const v = Math.floor((Number(outstanding) * percent) / 100 + 1e-9) || 0;
  return v >= 1 ? String(v) : '';
}
