import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireFreshAuth, requireStrictFreshAuth, strictFreshAuthOk } from '../src/http.ts';
import type { AuthedRequest } from '../src/http.ts';

// WP-T3b D-T3b-05: the strict step-up check. A missing, malformed or future `auth_time` never satisfies it; the old check is unchanged.
const NOW = Date.parse('2026-12-02T10:00:00Z');
const req = (authTime?: unknown) => ({ authTime }) as unknown as AuthedRequest;
const refused = (r: AuthedRequest, max?: number) => {
  try {
    requireStrictFreshAuth(r, max, NOW);
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return 'OK';
};

test('strict step-up: a recent sign-in passes; a stale one is refused', () => {
  assert.equal(refused(req(NOW / 1000 - 30)), 'OK');
  assert.equal(refused(req(NOW / 1000 - 900)), 'OK', 'exactly at the limit');
  assert.equal(refused(req(NOW / 1000 - 901)), 'FRESH_AUTH_REQUIRED');
  assert.equal(refused(req(NOW / 1000 - 3600)), 'FRESH_AUTH_REQUIRED');
  assert.equal(refused(req(NOW / 1000 - 100), 60), 'FRESH_AUTH_REQUIRED', 'a shorter limit is honoured');
});

test('strict step-up: a missing, malformed or future auth_time never satisfies it', () => {
  for (const bad of [undefined, null, NaN, Infinity, -Infinity, '1764669600', {}, [], true])
    assert.equal(refused(req(bad)), 'FRESH_AUTH_REQUIRED', `auth_time ${String(bad)}`);
  assert.equal(refused(req(NOW / 1000 + 3600)), 'FRESH_AUTH_REQUIRED', 'from the future');
  assert.equal(refused(req(NOW / 1000 + 30)), 'OK', 'a few seconds of clock skew are tolerated');
  assert.equal(strictFreshAuthOk(req(undefined), 900, NOW), false);
  assert.equal(strictFreshAuthOk(req(NOW / 1000 - 5), 900, NOW), true);
});

test('the existing requireFreshAuth is unchanged: a missing auth_time still passes there (its callers and the pinned test rely on it)', () => {
  assert.doesNotThrow(() => requireFreshAuth(req(undefined), 900, NOW));
  assert.throws(() => requireFreshAuth(req(NOW / 1000 - 3600), 900, NOW), { code: 'FRESH_AUTH_REQUIRED' });
});
