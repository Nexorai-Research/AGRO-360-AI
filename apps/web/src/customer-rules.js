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

/**
 * A new customer refused as a duplicate, in plain words, with the field that gets the person out of it: the shared-phone box sits under the mobile,
 * and a second person with the same name in the same village is confirmed with its own box. `match` is who already has it, when it could be found.
 */
export function duplicateProblem(code, match) {
  const who = match ? `${match.name} (${match.code})` : '';
  const e = new Error(
    code === 'DUPLICATE_MOBILE'
      ? `${who ? `This mobile already belongs to ${who}.` : 'This mobile number is already registered.'} Use another number, open that customer, or tick "This phone is shared by family members".`
      : `${who ? `${who} has the same name in this village.` : 'A customer with the same name is already in this village.'} Open that customer, or tick "This is a different person with the same name" and continue.`,
  );
  e.code = code;
  e.field = code === 'DUPLICATE_MOBILE' ? 'mobile' : 'confirmDuplicate';
  return e;
}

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
