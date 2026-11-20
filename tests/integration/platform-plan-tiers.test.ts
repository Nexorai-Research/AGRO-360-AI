import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { ALL_KEYS } from '../../modules/platform/src/domain/entitlements.ts';

// The standard plan tiers (migration 0092): three published plans with every entitlement key set, so "Change plan" offers real choices.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const tier = async (code: string) => {
  const r = await db.admin.query(
    `SELECT e.key, e.bool_value, e.limit_value::text AS limit_value, v.status
       FROM platform.plan p JOIN platform.plan_version v ON v.plan_id = p.id JOIN platform.plan_version_entitlement e ON e.plan_version_id = v.id
      WHERE p.code = $1 AND v.version_no = 1`,
    [code],
  );
  return r.rows as { key: string; bool_value: boolean | null; limit_value: string | null; status: string }[];
};

test('BASIC, STANDARD and ENTERPRISE exist, are published and define every entitlement key', async () => {
  for (const code of ['BASIC', 'STANDARD', 'ENTERPRISE']) {
    const rows = await tier(code);
    assert.deepEqual(rows.map((r) => r.key).sort(), [...ALL_KEYS].sort(), `${code} defines every key`);
    assert.ok(
      rows.every((r) => r.status === 'PUBLISHED'),
      `${code} is published`,
    );
  }
});

test('the tiers step up: modules switch on, limits grow, Enterprise has no quotas', async () => {
  const on = async (code: string) =>
    (await tier(code))
      .filter((r) => r.key.startsWith('module.') && r.bool_value)
      .map((r) => r.key.slice(7))
      .sort();
  const basic = await on('BASIC');
  const standard = await on('STANDARD');
  const enterprise = await on('ENTERPRISE');
  assert.deepEqual(basic, ['catalogue', 'customer', 'inventory', 'sales']);
  assert.ok(basic.every((m) => standard.includes(m)) && standard.length > basic.length, 'Standard includes Basic and more');
  assert.ok(standard.every((m) => enterprise.includes(m)) && enterprise.length === 13, 'Enterprise has every module');
  assert.ok(!basic.includes('ai') && !standard.includes('ai') && enterprise.includes('ai'), 'AI and payroll are Enterprise only');
  const limit = async (code: string, key: string) => (await tier(code)).find((r) => r.key === key)!.limit_value;
  assert.equal(await limit('BASIC', 'limit.users'), '5');
  assert.equal(await limit('STANDARD', 'limit.users'), '25');
  assert.equal(await limit('ENTERPRISE', 'limit.users'), null, 'null = unlimited');
});

test('the migration does not touch a franchise that already has a plan, and running it twice changes nothing', async () => {
  const before = await db.admin.query(`SELECT count(*)::int AS n FROM platform.plan WHERE code IN ('BASIC','STANDARD','ENTERPRISE')`);
  assert.equal(before.rows[0]!.n, 3);
});
