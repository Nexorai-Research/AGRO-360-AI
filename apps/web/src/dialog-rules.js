// A dialog that only shows something needs one way out. With a Close button, nothing to fill in and nothing to save, a Cancel beside it would do exactly the same thing.
export const isViewOnly = ({ submitLabel, fields = [], submit, secondary }) => submitLabel === 'Close' && fields.length === 0 && !submit && !secondary;
