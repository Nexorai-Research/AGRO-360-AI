// What is wrong with a box of a form, in words, so that every form says it the same way: red text under the box, not the browser's own bubble.

/** The sentence for a control that fails its own rules (`validity` as the browser reports it); '' when it passes. */
export function invalidMessage(label, el) {
  const v = el.validity;
  if (!v || v.valid) return '';
  if (v.customError) return el.validationMessage;
  if (v.valueMissing) return el.type === 'checkbox' ? `Tick "${label}" to continue` : `${label} is required`;
  if (v.rangeUnderflow) return `${label} cannot be less than ${el.min}`;
  if (v.rangeOverflow) return `${label} cannot be more than ${el.max}`;
  if (v.tooShort) return `${label} needs at least ${el.minLength} characters`;
  return `${label}: ${el.title || el.validationMessage || 'check what is typed'}`;
}

/** The first control of the form, in screen order, that fails its rules. */
export const firstInvalid = (form) => [...form.elements].find((el) => el.willValidate && !el.validity.valid) ?? null;
