import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { createLicence, licenceRenewalSweep, updateLicence } from '#org';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M03 remaining buildable pieces: licence renewal reminders (UC-037) and a guard that every business setting (UC-045) is either read by a module or listed as not yet wired.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, w.ctx as RequestContext, fn);
const day = (offset: number): string => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const lic = (w: World, over: Record<string, unknown>) => ({
  branchId: w.branchId,
  licenceType: 'PESTICIDE',
  number: `LIC-${uuidv7().slice(-6)}`,
  issuingAuthority: 'District Agriculture Office',
  validFrom: day(-400),
  validTo: day(300),
  categories: ['PESTICIDE'],
  ...over,
});
const events = async (w: World) =>
  (
    await db.admin.query(
      `SELECT event_type, payload FROM shared.outbox_message WHERE tenant_id = $1 AND event_type IN ('LicenceExpiring','LicenceExpired') ORDER BY event_type`,
      [w.tenantId],
    )
  ).rows;

test('the renewal sweep raises one reminder per licence and validity date, for expiring and expired licences only, and a renewal starts a new cycle', async () => {
  const w = await seedWorld(db, { code: 'lr1' });
  await run(w, (tx) => createLicence(tx, lic(w, {}))); // valid for long: no reminder
  const soon = await run(w, (tx) => createLicence(tx, lic(w, { validTo: day(10) })));
  await run(w, (tx) => createLicence(tx, lic(w, { validFrom: day(-800), validTo: day(-40) })));
  const first = await run(w, (tx) => licenceRenewalSweep(tx));
  assert.deepEqual([first.raised, first.expiring, first.expired], [2, 1, 1]);
  const ev = await events(w);
  assert.deepEqual(
    ev.map((e) => e.event_type),
    ['LicenceExpired', 'LicenceExpiring'],
  );
  assert.ok(!JSON.stringify(ev).includes('LIC-'), 'the event carries ids and dates, not the licence number');
  assert.equal((await run(w, (tx) => licenceRenewalSweep(tx))).raised, 0, 'a second sweep is silent');
  // renewing the licence changes the end date; it is valid for a year, then the next cycle can remind again
  await run(w, (tx) => updateLicence(tx, soon.id, { validTo: day(400) }, soon.version));
  assert.equal((await run(w, (tx) => licenceRenewalSweep(tx))).raised, 0, 'a renewed licence is no longer due');
  await db.admin.query(`UPDATE org.licence SET valid_to = $2::date WHERE id = $1`, [soon.id, day(5)]);
  assert.equal((await run(w, (tx) => licenceRenewalSweep(tx))).expiring, 1, 'a new end date gets its own reminder');
});

test('a revoked licence is not reminded, a branch scope limits the sweep, and another franchise is untouched', async () => {
  const w = await seedWorld(db, { code: 'lr2' });
  const o = await seedWorld(db, { code: 'lr3' });
  const l = await run(w, (tx) => createLicence(tx, lic(w, { validTo: day(5) })));
  await run(o, (tx) => createLicence(tx, lic(o, { validTo: day(5) })));
  await run(w, (tx) => updateLicence(tx, l.id, { status: 'REVOKED' }, l.version));
  assert.equal((await run(w, (tx) => licenceRenewalSweep(tx))).raised, 0, 'revoked: nothing to renew');
  assert.equal((await run(w, (tx) => licenceRenewalSweep(tx, [uuidv7()]))).raised, 0, 'outside the branch scope');
  assert.equal((await run(o, (tx) => licenceRenewalSweep(tx))).expiring, 1, 'the other franchise has its own');
  assert.equal((await events(w)).length, 0);
  await assert.rejects(
    run(w, (tx) => createLicence(tx, lic(w, { validFrom: day(5), validTo: day(1) }))),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
});

// UC-045: "business rules must read the settings". Every setting key must be read by a module outside M03's own definition, or be listed here as NOT yet wired - so a new setting
// can never be added and silently ignored. Not wired today: negative stock is an open owner decision (M05-OD-06); the invoice edit window needs invoice editing (M07); the low-stock
// channel and business hours need the M14 delivery rules.
const NOT_WIRED = new Set([
  'inventory.allow_negative_stock',
  'sales.invoice_edit_window_hours',
  'alerts.low_stock_channel',
  'business.opening_time',
  'business.closing_time',
]);
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === 'node_modules' ? [] : sources(p);
    return p.endsWith('.ts') && !p.endsWith('/modules/org/src/domain/org.ts') ? [readFileSync(p, 'utf8')] : [];
  });
}
test('every business setting is read by a module or is listed as not yet wired', async () => {
  const { SETTINGS } = await import('#org');
  const code = [...sources('modules'), ...sources('apps/api/src')].join('\n');
  for (const key of Object.keys(SETTINGS)) {
    const used = code.includes(`'${key}'`) || code.includes(`"${key}"`) || code.includes(`\`${key}\``);
    assert.ok(used || NOT_WIRED.has(key), `setting ${key} is defined but no module reads it: wire it or list it in NOT_WIRED with the reason`);
  }
});
