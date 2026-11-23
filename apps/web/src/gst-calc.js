// Exact GST arithmetic for the GST calculator screen (plain module: no browser code, so unit tests can import it).
export const GST_RATES = ['0', '0.25', '3', '5', '12', '18', '28'];
export const MAX_AMOUNT = 999999999999.99; // 12 digits before the decimal point: far above any bill, and safe to compute exactly

const toPaise = (s) => {
  const [r, p = ''] = String(s).split('.');
  return BigInt(r) * 100n + BigInt((p + '00').slice(0, 2));
};
/** Integer division rounded half up (all amounts here are positive). */
const divRound = (a, b) => (2n * a + b) / (2n * b);

/**
 * Exact GST arithmetic in paise and hundredths of a percent, so 1000 at 5% is exactly 50.00 and never 49.99999.
 * mode 'add': the amount is before GST. mode 'remove': the amount already includes GST and the net (before-GST) amount is worked back from it.
 * Returns { gst, net, total } in rupees (numbers with at most two decimals), or an { error } message.
 */
export function calcGst(amountText, rateText, mode) {
  const a = String(amountText ?? '').trim();
  const r = String(rateText ?? '').trim();
  if (a === '' || r === '') return { empty: true };
  if (!/^\d+(\.\d{1,2})?$/.test(a)) return { error: 'amount', message: 'Enter the amount in rupees, with up to 2 decimals.' };
  if (Number(a) > MAX_AMOUNT) return { error: 'amount', message: 'The amount is too large.' };
  if (!/^\d+(\.\d{1,2})?$/.test(r)) return { error: 'rate', message: 'Enter a GST rate of 0 to 100 with up to 2 decimals.' };
  if (Number(r) > 100) return { error: 'rate', message: 'The GST rate cannot be more than 100%.' };
  const amt = toPaise(a);
  const bp = toPaise(r); // hundredths of a percent: 18 -> 1800
  let gst;
  let net;
  let total;
  if (mode === 'remove') {
    total = amt;
    net = divRound(amt * 10000n, 10000n + bp);
    gst = total - net;
  } else {
    net = amt;
    gst = divRound(amt * bp, 10000n);
    total = net + gst;
  }
  return { gst: Number(gst) / 100, net: Number(net) / 100, total: Number(total) / 100 };
}
