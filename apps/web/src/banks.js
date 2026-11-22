// Banks an employee's salary can go to: a fixed list, so the name is never mistyped and reports group by bank. Searchable in the form.
export const BANKS = [
  'Allahabad Bank (now Indian Bank)',
  'Andhra Bank (now Union Bank of India)',
  'Axis Bank',
  'Bandhan Bank',
  'Bank of Baroda',
  'Bank of India',
  'Bank of Maharashtra',
  'Canara Bank',
  'Central Bank of India',
  'City Union Bank',
  'CSB Bank',
  'DCB Bank',
  'Dhanlaxmi Bank',
  'Equitas Small Finance Bank',
  'ESAF Small Finance Bank',
  'Federal Bank',
  'HDFC Bank',
  'ICICI Bank',
  'IDBI Bank',
  'IDFC FIRST Bank',
  'India Post Payments Bank',
  'Indian Bank',
  'Indian Overseas Bank',
  'IndusInd Bank',
  'Jammu & Kashmir Bank',
  'Jana Small Finance Bank',
  'Karnataka Bank',
  'Karur Vysya Bank',
  'Kotak Mahindra Bank',
  'Maharashtra Gramin Bank',
  'Nainital Bank',
  'Paytm Payments Bank',
  'Punjab & Sind Bank',
  'Punjab National Bank',
  'RBL Bank',
  'South Indian Bank',
  'State Bank of India',
  'Suryoday Small Finance Bank',
  'Tamilnad Mercantile Bank',
  'UCO Bank',
  'Ujjivan Small Finance Bank',
  'Union Bank of India',
  'Yes Bank',
  'Other cooperative or regional rural bank',
];

/** The options for a searchable list; a bank already on the record that is not in the list is kept, so editing never loses it. */
export function bankOptions(current) {
  const list = current && !BANKS.includes(current) ? [current, ...BANKS] : BANKS;
  return [{ value: '', label: '(none)' }, ...list.map((b) => ({ value: b, label: b }))];
}

/** A message a person can act on, or null when the IFSC is fine. */
export function ifscProblem(raw) {
  const v = String(raw ?? '')
    .trim()
    .toUpperCase();
  if (v === '') return null;
  if (v.length !== 11) return `Please enter a valid 11-character IFSC code. You have entered ${v.length}.`;
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v))
    return 'IFSC code format is invalid. It is 4 letters, then the digit 0, then 6 letters or digits. Example: SBIN0001234.';
  return null;
}
