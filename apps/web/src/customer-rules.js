// What the customer forms accept, said next to the box while typing. The server checks the same rules again.

/** The extra field settings of a whole-number box: no decimal point can be typed, a pasted one is explained, and the form cannot be saved with it. */
export const wholeField = (label, min = 1) => ({
  type: 'number',
  attrs: { min: String(min), step: '1', inputmode: 'numeric', 'data-whole': '' },
  validate: (v) => {
    if (v === '') return '';
    if (!/^\d+$/.test(v)) return `${label} must be a whole number. Decimal values are not allowed.`;
    return Number(v) < min ? `${label} must be ${min} or more.` : '';
  },
  refuseKeys: { keys: ['.', ',', 'e', 'E', '-', '+'], message: `${label} must be a whole number. Decimal values are not allowed.` },
});

export const CONTACT_RELATIONS = ['Father', 'Mother', 'Brother', 'Sister', 'Son', 'Daughter', 'Spouse', 'Relative', 'Friend', 'Business Partner', 'Other'];
export const personNameProblem = (v) => (v === '' || /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u.test(v.trim()) ? '' : 'Name can contain letters only.');
/** A customer's name: letters only and at least 3 of them, so a stray "as" is not saved as a farmer (AUX-163). */
export const customerNameProblem = (v) => {
  const t = String(v ?? '').trim();
  if (t === '') return '';
  if (t.replace(/[^\p{L}]/gu, '').length < 3) return 'Enter the full name (at least 3 letters).';
  return personNameProblem(t);
};
export const contactMobileProblem = (v) => (v === '' || /^[6-9][0-9]{9}$/.test(v) ? '' : 'Enter a valid 10-digit mobile number starting with 6, 7, 8, or 9.');
