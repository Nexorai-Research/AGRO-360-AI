// Stable machine-readable error codes (D2709 §2). Domain code throws DomainError; the API layer maps code -> HTTP status.
export class DomainError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(`${code}: ${message}`);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

// Database-enforced invariants surface as exceptions whose message starts with a known code (see database/migrations).
const DB_MESSAGE_CODES = [
  'PERIOD_LOCKED',
  'NO_PERIOD',
  'PERIOD_MISMATCH',
  'JOURNAL_UNBALANCED',
  'JOURNAL_TOO_FEW_LINES',
  'IMMUTABLE_RECORD',
  'IMMUTABLE_IDENTIFIER',
  'INVALID_TRANSITION',
  'FY_OVERLAP',
  'FY_IN_USE',
  'PRICE_ABOVE_MRP',
  'CATEGORY_TREE_INVALID',
  'ALLOCATION_EXCEEDS_BALANCE',
  'UNALLOCATE_EXCEEDS_ALLOCATION',
  'SYSTEM_ACCOUNT_PROTECTED',
  'ACCOUNT_IN_USE',
] as const;

export function mapDbError(e: unknown): unknown {
  if (e instanceof DomainError) return e;
  const err = e as { message?: string; code?: string; constraint?: string } | null;
  if (!err || typeof err.message !== 'string') return e;
  for (const c of DB_MESSAGE_CODES) {
    if (err.message.startsWith(c)) return new DomainError(c, err.message);
  }
  if (err.code === '23514' && err.constraint === 'stock_non_negative') return new DomainError('STOCK_INSUFFICIENT', 'stock would become negative');
  // A malformed value reached the database: an id that is not a UUID is simply "no such record"; other bad text, numbers or dates are the caller's mistake (400), never a crash (500).
  if (err.code === '22P02') {
    if (/type uuid/.test(err.message)) return new DomainError('NOT_FOUND', 'not found');
    return new DomainError('VALIDATION_FAILED', 'a value has the wrong format');
  }
  if (err.code === '22003' || err.code === '22007' || err.code === '22008')
    return new DomainError('VALIDATION_FAILED', 'a number or date is out of range or has the wrong format');
  if (err.code === '23505')
    return new DomainError('DUPLICATE', `unique violation${err.constraint ? ` on ${err.constraint}` : ''}`, { constraint: err.constraint });
  if (err.code === '23503')
    return new DomainError('REFERENCE_NOT_FOUND', `referenced record not found in this tenant${err.constraint ? ` (${err.constraint})` : ''}`, {
      constraint: err.constraint,
    });
  return e;
}
