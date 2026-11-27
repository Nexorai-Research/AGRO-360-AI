import { ROLLBACK_0101, body0101 } from '../helpers/assistant-proposal-0101.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';

// Migration 0100, rollback and re-apply. The rollback is the manual note at the end of the file (it drops only the new objects); this test runs exactly those statements in a throw-away
// database and then runs the whole file again, so "the rollback leaves the database as it was and the migration can be applied again" is shown, not assumed.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const SQL = readFileSync(new URL('../../database/migrations/0100_m15_assistant_proposal.sql', import.meta.url), 'utf8');
const rollbackStatements = (): string[] => {
  const lines = SQL.split(String.fromCharCode(10));
  const at = lines.findIndex((l) => l.startsWith('-- ROLLBACK'));
  assert.ok(at > 0, 'the migration carries a rollback note');
  return lines
    .slice(at + 1)
    .filter((l) => l.startsWith('--   '))
    .map((l) => l.slice(5))
    .join(' ')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
};
const count = async (sql: string): Promise<number> => Number((await db.admin.query<{ n: string }>(sql)).rows[0]!.n);
const newObjects = () =>
  count(
    `SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'ai' AND c.relname LIKE 'assistant_write_proposal%')
          + (SELECT count(*) FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'ai' AND p.proname LIKE 'assistant_write_proposal%') AS n`,
  );
const otherAiObjects = () =>
  count(
    `SELECT count(*) AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'ai' AND c.relname NOT LIKE 'assistant_write_proposal%'`,
  );

test('the manual rollback drops exactly the new objects, touches no other ai object, and the migration applies again afterwards', async () => {
  const statements = rollbackStatements();
  assert.equal(statements.length, 9, 'two tables and seven functions');
  for (const s of statements) assert.match(s, /^DROP (TABLE|FUNCTION) ai\.assistant_write_proposal/, s);
  assert.equal(statements.filter((s) => s.startsWith('DROP TABLE')).length, 2);
  const others = await otherAiObjects();
  assert.ok((await newObjects()) > 0, 'the objects exist after the migrations');
  for (const s of ROLLBACK_0101) await db.admin.query(s); // 0101 sits on top of 0100: its three dependent objects go first
  for (const s of statements) await db.admin.query(s);
  assert.equal(await newObjects(), 0, 'all new objects are gone');
  assert.equal(await otherAiObjects(), others, 'no other ai object was touched');
  await db.admin.query(SQL.replace(/^-- ROLLBACK[\s\S]*$/m, ''));
  await db.admin.query(body0101());
  assert.ok((await newObjects()) > 0, 'the migration applies again after a rollback');
});
