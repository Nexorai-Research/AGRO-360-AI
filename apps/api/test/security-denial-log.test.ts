import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArgumentsHost } from '@nestjs/common';
import { DomainError } from '#kernel';
import { ProblemFilter } from '../src/http.ts';

// Security monitoring: authentication failures, authorization denials and rate-limit refusals each leave exactly one structured log line, without secrets and without the reason
// a token was refused; the HTTP answer itself is unchanged. Runs the real ProblemFilter with a stand-in request/response (no network, no database).
interface FakeReq {
  method: string;
  url: string;
  headers: Record<string, string>;
  correlationId: string;
  subject?: { tenantId: string | null; userId: string };
}
function run(err: unknown, req: FakeReq): { lines: Record<string, unknown>[]; status: number; body: Record<string, unknown> } {
  let status = 0;
  let body: Record<string, unknown> = {};
  const host = {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({
        status(n: number) {
          status = n;
          return {
            json(b: unknown) {
              body = b as Record<string, unknown>;
            },
          };
        },
      }),
    }),
  } as unknown as ArgumentsHost;
  const original = process.stdout.write.bind(process.stdout);
  const out: string[] = [];
  process.stdout.write = ((chunk: string | Uint8Array) => (out.push(String(chunk)), true)) as typeof process.stdout.write;
  try {
    new ProblemFilter().catch(err, host);
  } finally {
    process.stdout.write = original;
  }
  const lines = out
    .join('')
    .split('\n')
    .filter((l) => l.trim().startsWith('{'))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { lines, status, body };
}
const TENANT = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const req = (over: Partial<FakeReq> = {}): FakeReq => ({
  method: 'GET',
  url: '/products?q=9876543210&token=abc',
  headers: { authorization: 'Bearer SECRET-TOKEN-VALUE' },
  correlationId: 'corr-12345678',
  ...over,
});

test('an authentication failure is logged once, without secrets, query string or reason, and the answer is unchanged', () => {
  const r = run(new DomainError('UNAUTHENTICATED', 'invalid or expired token'), req());
  assert.equal(r.status, 401);
  assert.equal(r.body.title, 'UNAUTHENTICATED');
  assert.equal(r.lines.length, 1);
  const l = r.lines[0]!;
  assert.deepEqual(
    [l.msg, l.level, l.status, l.code, l.method, l.route, l.correlationId],
    ['security.denied', 'warn', 401, 'UNAUTHENTICATED', 'GET', '/products', 'corr-12345678'],
  );
  assert.equal(l.tenantId, null, 'nothing is attributed before the token is verified');
  assert.equal(l.userId, null);
  const raw = JSON.stringify(l);
  for (const secret of ['SECRET-TOKEN-VALUE', '9876543210', 'token=abc', 'Bearer'])
    assert.equal(raw.includes(secret), false, `the log line must not contain ${secret}`);
});

test('an authorization denial carries the verified tenant and user; other 4xx and the 5xx path are not security events', () => {
  const denied = run(new DomainError('FORBIDDEN', 'not permitted'), req({ method: 'POST', url: '/roles/assign', subject: { tenantId: TENANT, userId: USER } }));
  assert.equal(denied.status, 403);
  assert.deepEqual([denied.lines.length, denied.lines[0]?.tenantId, denied.lines[0]?.userId, denied.lines[0]?.route], [1, TENANT, USER, '/roles/assign']);
  // every other 403 kind counts too (deactivated user, MFA, self approval)
  for (const code of ['USER_DEACTIVATED', 'MFA_REQUIRED', 'SELF_APPROVAL_FORBIDDEN'] as const) {
    const r = run(new DomainError(code, 'x'), req({ subject: { tenantId: TENANT, userId: USER } }));
    assert.equal(r.status, 403, code);
    assert.equal(r.lines.filter((x) => x.msg === 'security.denied').length, 1, code);
  }
  // rate limiting is its own event
  const limited = run(new DomainError('RATE_LIMITED', 'slow down'), req());
  assert.deepEqual([limited.status, limited.lines[0]?.msg], [429, 'security.rate_limited']);
  // ordinary validation / not-found answers are not security events
  for (const code of ['VALIDATION_FAILED', 'NOT_FOUND'] as const)
    assert.equal(run(new DomainError(code, 'x'), req()).lines.filter((x) => String(x.msg).startsWith('security.')).length, 0, code);
  // an internal error is reported as before and is not a security denial
  const boom = run(new Error('database exploded: password=hunter2'), req());
  assert.equal(boom.status, 500);
  assert.equal(boom.lines.filter((x) => String(x.msg).startsWith('security.')).length, 0);
  assert.equal(String(boom.body.detail), 'internal error');
});

test('an over-long route is cut and a hostile route cannot inject a second log line', () => {
  const r = run(new DomainError('FORBIDDEN', 'x'), req({ url: `/a/${'b'.repeat(500)}\n{"msg":"forged"}?x=1` }));
  assert.equal(r.lines.length, 1, 'one JSON line only');
  assert.ok(String(r.lines[0]!.route).length <= 200);
  assert.equal(r.lines[0]!.msg, 'security.denied');
});
