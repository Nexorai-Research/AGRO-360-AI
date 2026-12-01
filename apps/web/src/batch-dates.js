// The batch, manufacturing date and expiry date of a purchased line: what is required for the product and what is wrong with the dates, in words. Pure.
// The rules are the server's (procurement receipts.ts, catalogue computeExpiry): a batch-tracked product needs a batch; an expiring one needs an expiry date,
// or a manufacturing date when the product has a shelf life (the expiry is then worked out); the manufacturing date is never in the future, and the expiry
// is after the manufacturing date and not before the day the goods are received.

/** Expiry from a manufacturing date and a shelf life in months, the server's way: the same day that many months later, or the last day of a shorter month. */
export function expiryFrom(mfgDate, shelfLifeMonths) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(mfgDate ?? '')) || !(Number.isInteger(shelfLifeMonths) && shelfLifeMonths >= 1)) return '';
  const y = Number(mfgDate.slice(0, 4));
  const m = Number(mfgDate.slice(5, 7)) - 1;
  const d = Number(mfgDate.slice(8, 10));
  const total = m + shelfLifeMonths;
  const ty = y + Math.floor(total / 12);
  const tm = total % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** Whole months from one date to a later one (31 Jan -> 28 Feb counts as 0). */
const monthsBetween = (from, to) => {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
};

/** What a line needs for this product: { batch, expiry, shelfLifeMonths, any }. No product (not chosen yet, or not known): nothing is required. */
export function lineTracking(product) {
  const batch = Boolean(product?.batchTracked);
  const expiry = Boolean(product?.expiryTracked);
  const shelf = Number.isInteger(product?.shelfLifeMonths) && product.shelfLifeMonths > 0 ? product.shelfLifeMonths : null;
  return { batch: batch || expiry, expiry, shelfLifeMonths: shelf, any: batch || expiry };
}

/**
 * The problem with a line's batch and dates, or '' when there is none, and a short note to show under them.
 * { batchNo, mfgDate, expiryDate } as typed; `today` and `receivedOn` as YYYY-MM-DD; `tracking` from lineTracking().
 */
export function checkBatchDates({ batchNo = '', mfgDate = '', expiryDate = '' }, { today, receivedOn = today, tracking = lineTracking(null) } = {}) {
  const worked = !expiryDate && mfgDate && tracking.shelfLifeMonths ? expiryFrom(mfgDate, tracking.shelfLifeMonths) : '';
  const expiry = expiryDate || worked;
  if (tracking.batch && !String(batchNo).trim()) return { problem: 'Enter the batch number printed on the pack.', note: '' };
  if (mfgDate && today && mfgDate > today) return { problem: 'The manufacturing date cannot be in the future.', note: '' };
  if (tracking.expiry && !expiry)
    return {
      problem: tracking.shelfLifeMonths ? 'Enter the expiry date, or the manufacturing date to work it out.' : 'Enter the expiry date printed on the pack.',
      note: '',
    };
  if (mfgDate && expiry && expiry <= mfgDate) return { problem: 'The expiry date must be after the manufacturing date.', note: '' };
  if (expiry && receivedOn && expiry < receivedOn)
    return { problem: 'These goods have already expired: the expiry date is before the receiving date.', note: '' };
  if (!expiry) return { problem: '', note: '' };
  const left = receivedOn ? monthsBetween(receivedOn, expiry) : null;
  const parts = [];
  if (worked) parts.push(`Expiry worked out from the shelf life: ${worked}.`);
  if (left !== null) parts.push(left < 1 ? 'Less than 1 month of life left.' : `${left} month${left === 1 ? '' : 's'} of life left.`);
  return { problem: '', note: parts.join(' '), workedExpiry: worked };
}
