import { DomainError, UUID_RE } from '#kernel';

export type FieldErrors = { field: string; message: string }[];
export const invalid = (errors: FieldErrors): DomainError =>
  new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
export const assertId = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw invalid([{ field, message: 'must be an id' }]);
  return v;
};
export const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string).toISOString());
export const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** The secret store the API hands in (the same AES-GCM key as KYC documents). Without it a provider credential cannot be stored. */
export interface SecretCipher {
  encrypt(plain: Uint8Array): Buffer;
  decrypt(blob: Buffer): Buffer;
}
export const cipherMissing = (): DomainError =>
  new DomainError('CHANNEL_SECRETS_NOT_CONFIGURED', 'Secure storage for provider credentials is not set up yet. Please contact support.');
