import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DomainError } from '#kernel';
import {
  ALL_KEYS,
  ALWAYS_ON_MODULES,
  canTransition,
  codeBase,
  evaluateEntitlements,
  firstFreeCode,
  maskEmail,
  maskMobile,
  maskName,
  parseCreateFranchise,
  parseEntitlementValue,
} from '#platform';
import type { StoredEntitlement, StoredOverride } from '#platform';

const PV = '0193aaaa-0000-7000-8000-000000000001';
const body = (over: Record<string, unknown> = {}) => ({
  legalName: 'Green Field Agro Pvt Ltd',
  displayName: 'Green Field',
  businessType: 'Agro input retailer',
  stateCode: '27',
  planVersionId: PV,
  contact: { fullName: 'Asha Owner', mobile: '9876543210', email: 'Asha@Example.test' },
  ...over,
});
const fields = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    return ((e as DomainError).details?.errors as { field: string }[]).map((x) => x.field);
  }
  return [];
};

// ---- UC-001 validation ------------------------------------------------------------------------------------------------------------------------
test('create: a valid body is normalised (email lower-cased, code and GSTIN upper-cased, text trimmed)', () => {
  const r = parseCreateFranchise(body({ code: 'green01', gstin: '27abcde1234f1z5', legalName: '  Green Field Agro Pvt Ltd  ' }));
  assert.equal(r.code, 'GREEN01');
  assert.equal(r.gstin, '27ABCDE1234F1Z5');
  assert.equal(r.legalName, 'Green Field Agro Pvt Ltd');
  assert.equal(r.contact.email, 'asha@example.test');
});
test('create: field-level errors for every bad field, nothing silently accepted', () => {
  const f = fields(() =>
    parseCreateFranchise(
      body({ code: 'ab', gstin: 'NOTAGSTIN', stateCode: '7', planVersionId: 'x', contact: { fullName: 'A', mobile: '12345', email: 'nope' }, displayName: '' }),
    ),
  );
  for (const want of ['code', 'gstin', 'stateCode', 'planVersionId', 'contact.fullName', 'contact.mobile', 'contact.email', 'displayName']) {
    assert.ok(f.includes(want), `expected an error for ${want}, got ${f.join(',')}`);
  }
});
test('create: GSTIN state prefix must match stateCode (UC-001 §7)', () => {
  assert.ok(fields(() => parseCreateFranchise(body({ gstin: '29ABCDE1234F1Z5', stateCode: '27' }))).includes('gstin'));
  assert.doesNotThrow(() => parseCreateFranchise(body({ gstin: '27ABCDE1234F1Z5', stateCode: '27' })));
});
test('create: franchise code must be 3-12 uppercase alphanumerics', () => {
  for (const bad of ['AB', 'ABCDEFGHIJKLM', 'AB-12', 'AB 12', 'ab_12'])
    assert.ok(fields(() => parseCreateFranchise(body({ code: bad }))).includes('code'), bad);
  for (const ok of ['ABC', 'abc123', 'ABCDEFGHIJKL']) assert.doesNotThrow(() => parseCreateFranchise(body({ code: ok })), ok);
});
test('create: mass assignment is refused - tenant id, status, version, franchiseId cannot be supplied (AB-11)', () => {
  for (const k of ['id', 'tenantId', 'status', 'version', 'franchiseId', 'createdBy']) {
    assert.ok(fields(() => parseCreateFranchise(body({ [k]: 'x' }))).includes(k), k);
  }
});
test('create: control characters are rejected (log/CSV injection hygiene)', () => {
  assert.ok(fields(() => parseCreateFranchise(body({ legalName: 'Evil\u0000Name Ltd' }))).includes('legalName'));
  assert.ok(fields(() => parseCreateFranchise(body({ displayName: 'Line\nBreak' }))).includes('displayName'));
});
test('create: non-object bodies are a validation error, not a crash', () => {
  for (const b of [null, 'x', 5, [], undefined]) assert.ok(fields(() => parseCreateFranchise(b)).includes('body'));
});

// ---- UC-002 code derivation --------------------------------------------------------------------------------------------------------------------
test('code derivation: display name + numeric suffix, total length <= 12, minimum 3 characters of base', () => {
  assert.equal(codeBase('Green Field Agro'), 'GREENFIE');
  assert.equal(codeBase('A1'), 'A1X');
  assert.equal(codeBase('  ज्ञान Agro '), 'AGRO'); // non-ASCII characters are dropped, never mangled into the code
  assert.equal(firstFreeCode('GREENFIE', new Set()), 'GREENFIE01');
  assert.ok(firstFreeCode('GREENFIE', new Set()).length <= 12);
});
test('code derivation: skips taken suffixes case-insensitively and stays within 12 characters up to the last candidate', () => {
  const taken = new Set(['greenfie01', 'greenfie02']);
  assert.equal(firstFreeCode('GREENFIE', taken), 'GREENFIE03');
  const many = new Set(Array.from({ length: 99 }, (_, i) => `greenfie${String(i + 1).padStart(2, '0')}`));
  assert.equal(firstFreeCode('GREENFIE', many), 'GREENFIE100');
  assert.throws(() => firstFreeCode('X', new Set(Array.from({ length: 9999 }, (_, i) => `x${String(i + 1).padStart(2, '0')}`))), /CODE_SPACE_EXHAUSTED/);
});

// ---- lifecycle / masking -----------------------------------------------------------------------------------------------------------------------
test('lifecycle: only the approved transitions are possible; TERMINATED is final; DRAFT cannot be suspended', () => {
  assert.ok(canTransition('DRAFT', 'ACTIVE'));
  assert.ok(canTransition('ACTIVE', 'SUSPENDED') && canTransition('SUSPENDED', 'ACTIVE'));
  assert.ok(canTransition('ACTIVE', 'TERMINATED') && canTransition('SUSPENDED', 'TERMINATED'));
  assert.ok(!canTransition('DRAFT', 'SUSPENDED'));
  assert.ok(!canTransition('ACTIVE', 'DRAFT'));
  for (const to of ['DRAFT', 'ACTIVE', 'SUSPENDED'] as const) assert.ok(!canTransition('TERMINATED', to));
});
test('masking never returns the raw value', () => {
  assert.equal(maskMobile('9876543210'), '********10');
  assert.equal(maskEmail('asha@example.test'), 'a***@example.test');
  assert.equal(maskName('Asha Owner'), 'A***');
  assert.equal(maskMobile(null), null);
  assert.equal(maskEmail('weird'), '***');
});

// ---- entitlements (UC-011 / UC-422) ------------------------------------------------------------------------------------------------------------
const planAll = (over: Record<string, boolean | number | null> = {}): StoredEntitlement[] =>
  ALL_KEYS.map((key) => {
    const v = key in over ? over[key] : key.startsWith('module.') ? true : 5;
    return key.startsWith('module.')
      ? { key, kind: 'BOOLEAN' as const, boolValue: v === true, limitValue: null }
      : { key, kind: 'LIMIT' as const, boolValue: null, limitValue: v === null || v === undefined ? null : String(v) };
  });
const t = (s: string) => new Date(s);
const ov = (id: string, key: string, value: boolean | number | null, from: string, until: string | null, created: string): StoredOverride => ({
  id,
  key,
  kind: key.startsWith('module.') ? 'BOOLEAN' : 'LIMIT',
  boolValue: typeof value === 'boolean' ? value : null,
  limitValue: typeof value === 'number' ? String(value) : null,
  effectiveFrom: t(from),
  effectiveUntil: until ? t(until) : null,
  createdAt: t(created),
});

test('entitlements: plan values apply; null limit means unlimited; core modules are always on', () => {
  const m = evaluateEntitlements(planAll({ 'module.hr': false, 'limit.users': null, 'limit.branches': 2 }), [], t('2026-11-01T00:00:00Z'));
  assert.equal(m.get('module.hr')?.enabled, false);
  assert.equal(m.get('module.sales')?.enabled, true);
  assert.equal(m.get('limit.users')?.limit, null);
  assert.equal(m.get('limit.branches')?.limit, 2);
  for (const c of ALWAYS_ON_MODULES) assert.equal(m.get(`module.${c}`)?.enabled, true);
});
test('entitlements: a key missing from the plan is DENIED (module off, limit 0) - never silently unlimited', () => {
  const m = evaluateEntitlements([], [], t('2026-11-01T00:00:00Z'));
  assert.equal(m.get('module.sales')?.enabled, false);
  assert.equal(m.get('module.sales')?.source, 'DEFAULT_DENY');
  assert.equal(m.get('limit.users')?.limit, 0);
});
test('entitlements: an override in its window beats the plan; before/after the window the plan applies again', () => {
  const o = ov('0193bbbb-0000-7000-8000-000000000001', 'limit.users', 50, '2026-11-10T00:00:00Z', '2026-11-20T00:00:00Z', '2026-11-01T00:00:00Z');
  const plan = planAll({ 'limit.users': 10 });
  assert.equal(evaluateEntitlements(plan, [o], t('2026-11-05T00:00:00Z')).get('limit.users')?.limit, 10);
  const inside = evaluateEntitlements(plan, [o], t('2026-11-15T00:00:00Z')).get('limit.users');
  assert.equal(inside?.limit, 50);
  assert.equal(inside?.source, 'OVERRIDE');
  assert.equal(evaluateEntitlements(plan, [o], t('2026-11-20T00:00:00Z')).get('limit.users')?.limit, 10, 'effectiveUntil is exclusive');
});
test('entitlements: among overlapping overrides the LAST created wins, deterministically (ties broken by id)', () => {
  const a = ov('0193bbbb-0000-7000-8000-000000000001', 'limit.users', 20, '2026-11-01T00:00:00Z', null, '2026-11-02T00:00:00Z');
  const b = ov('0193bbbb-0000-7000-8000-000000000002', 'limit.users', 30, '2026-11-01T00:00:00Z', null, '2026-11-03T00:00:00Z');
  const c = ov('0193bbbb-0000-7000-8000-000000000003', 'limit.users', 40, '2026-11-01T00:00:00Z', null, '2026-11-03T00:00:00Z');
  const at = t('2026-11-05T00:00:00Z');
  assert.equal(evaluateEntitlements(planAll(), [a, b], at).get('limit.users')?.limit, 30);
  assert.equal(evaluateEntitlements(planAll(), [b, a], at).get('limit.users')?.limit, 30, 'input order does not matter');
  assert.equal(evaluateEntitlements(planAll(), [b, c, a], at).get('limit.users')?.limit, 40, 'same createdAt: higher (later) id wins');
});
test('entitlements: the database-decided `active` flag takes precedence over millisecond JS date comparison (same-transaction assignments)', () => {
  // effectiveFrom is 0.4 ms after asOf in the database but both collapse to the same JS millisecond; the DB says it is active.
  const o = { ...ov('0193bbbb-0000-7000-8000-000000000001', 'limit.users', 77, '2026-11-02T00:00:00Z', null, '2026-11-02T00:00:00Z'), active: true };
  assert.equal(evaluateEntitlements(planAll(), [o], t('2026-11-02T00:00:00Z')).get('limit.users')?.limit, 77);
  assert.equal(
    evaluateEntitlements(planAll(), [{ ...o, active: false }], t('2026-12-01T00:00:00Z')).get('limit.users')?.limit,
    5,
    'inactive per the database => ignored',
  );
});
test('entitlements: an override can turn a module off for one franchise', () => {
  const o = ov('0193bbbb-0000-7000-8000-000000000001', 'module.sales', false, '2026-11-01T00:00:00Z', null, '2026-11-01T00:00:00Z');
  const e = evaluateEntitlements(planAll(), [o], t('2026-11-02T00:00:00Z')).get('module.sales');
  assert.equal(e?.enabled, false);
  assert.equal(e?.source, 'OVERRIDE');
});
test('entitlement values: negative, fractional, unsafe, wrong-typed and unknown keys are rejected; null = unlimited', () => {
  for (const bad of [-1, 1.5, 2 ** 60, '5', true, undefined]) assert.throws(() => parseEntitlementValue('limit.users', bad), /VALIDATION_FAILED/, String(bad));
  for (const bad of [1, 'yes', null, undefined]) assert.throws(() => parseEntitlementValue('module.sales', bad), /VALIDATION_FAILED/, String(bad));
  assert.throws(() => parseEntitlementValue('limit.nonsense', 1), /VALIDATION_FAILED/);
  assert.deepEqual(parseEntitlementValue('limit.users', null), { kind: 'LIMIT', limit: null });
  assert.deepEqual(parseEntitlementValue('limit.users', 0), { kind: 'LIMIT', limit: 0 });
  assert.deepEqual(parseEntitlementValue('module.sales', false), { kind: 'BOOLEAN', bool: false });
});
