// Indian identifiers shared by every module that takes a mobile number, a GSTIN or a GST state code, so each module applies the same rule.

/** A mobile number as the user typed it -> 10 digits. Accepts spaces, dashes, a "+91"/"91" prefix and a trunk "0"; anything else is returned untouched so the pattern check rejects it. */
export function normalizeMobile(raw: string): string {
  let v = raw.replace(/[\s-]/g, '');
  if (/^\+91\d{10}$/.test(v)) v = v.slice(3);
  else if (/^91\d{10}$/.test(v)) v = v.slice(2);
  else if (/^0\d{10}$/.test(v)) v = v.slice(1);
  return v;
}
/** Indian mobiles start 6-9 and have 10 digits. */
export const MOBILE_PATTERN = /^[6-9][0-9]{9}$/;
export const MOBILE_MESSAGE = 'must be a 10-digit Indian mobile number starting with 6, 7, 8 or 9 (spaces and +91 are fine)';
/** True for a number that is a single repeated digit (9999999999): a placeholder, not a real phone. */
export const isRepeatedDigits = (v: string): boolean => /^(\d)\1+$/.test(v);

/** GST state / UT codes in use: 01-38 and 97 (other territory). 99 (centre jurisdiction) is not a place of supply. */
export function isGstStateCode(v: string): boolean {
  if (!/^\d{2}$/.test(v)) return false;
  const n = Number(v);
  return (n >= 1 && n <= 38) || n === 97;
}
export const GST_STATE_MESSAGE = 'must be a valid 2-digit GST state code (01 to 38, or 97)';

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** The 15th character of a GSTIN is a mod-36 check character over the first 14 (the standard GST algorithm). */
export function gstinChecksumOk(gstin: string): boolean {
  if (!/^[0-9A-Z]{15}$/.test(gstin)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(gstin[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}
export const GSTIN_CHECKSUM_MESSAGE = 'is not a valid GSTIN (the check character does not match)';
