import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles, SYSTEM_ROLES } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { customerProvisioner } from '#customer';
import { financeProvisioner, financeStructureProvisioner } from '#finance';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the M10 accounting API: permissions per role, validation (400 with field errors), isolation (404), idempotency, maker-checker, period lock / reopen, bank accounts and the
// report exports.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ALL_PERMS = new Set(SYSTEM_ROLES.flatMap((r) => r.permissions));

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  admin: string;
  cashier: string;
  manager: string;
  acct: string;
  auditor: string;
  branchId: string;
}
let A: F;
let B: F;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
interface Resp {
  status: number;
  headers: Headers;
  body: any;
}
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });
const D = '2026-06-15';

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `FIN${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry()
    .register(identityProvisioner)
    .register(orgProvisioner)
    .register(catalogueProvisioner)
    .register(financeProvisioner)
    .register(financeStructureProvisioner)
    .register(customerProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const mk = async (username: string, mobile: string, role: string) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    return token({ tid: id, roles: [role] }, sub);
  };
  const f: F = {
    id,
    admin: await mk('owner1', '9000000001', 'franchise_admin'),
    cashier: await mk('cash1', '9000000002', 'cashier'),
    manager: await mk('mgr1', '9000000005', 'branch_manager'),
    acct: await mk('acct1', '9000000006', 'accountant'),
    auditor: await mk('aud1', '9000000008', 'auditor'),
    branchId: '',
  };
  f.branchId = (await call('GET', '/branches', f.admin)).body.items[0].id;
  return f;
}

before(async () => {
  db = await createTestDb();
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
    kycKey: Buffer.alloc(32, 9).toString('base64'),
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  A = await franchise();
  B = await franchise();
});
after(async () => {
  await app.close();
  await db.drop();
});

const accounts = async (f: F): Promise<Map<string, any>> =>
  new Map<string, any>(((await call('GET', '/finance/accounts', f.admin)).body.items as any[]).map((a) => [a.code, a]));

test('permissions: the cashier sees no books, the auditor only reads, the accountant works but cannot approve or reopen', async () => {
  assert.equal((await call('GET', '/finance/accounts', null)).status, 401);
  assert.equal((await call('GET', '/finance/accounts', A.cashier)).status, 403);
  assert.equal((await call('GET', '/reports/trial-balance', A.cashier)).status, 403);
  assert.equal((await call('GET', '/finance/accounts', A.auditor)).status, 200);
  assert.equal((await call('GET', '/reports/trial-balance', A.auditor)).status, 200);
  assert.equal(
    (await call('POST', '/finance/accounts', A.auditor, { code: '6010', name: 'Rent', type: 'EXPENSE' }, key())).status,
    403,
    'the auditor is read-only',
  );
  assert.equal((await call('POST', '/finance/vouchers/journal', A.auditor, {}, key())).status, 403);
  const acc = await call('POST', '/finance/accounts', A.acct, { code: '6150', name: 'Fuel', type: 'EXPENSE' }, key());
  assert.equal(acc.status, 201, JSON.stringify(acc.body));
  assert.equal(acc.body.groupName, 'Operating expenses');
  assert.equal((await call('PUT', '/finance/settings', A.acct, { journalApprovalAmount: '100' }, { ...key(), 'If-Match': '"1"' })).status, 403);
  assert.equal((await call('POST', `/finance/vouchers/${uuidv7()}/approve`, A.acct, {}, key())).status, 403);
  assert.equal((await call('POST', `/finance/periods/${uuidv7()}/unlock`, A.acct, { reason: 'long enough reason' }, key())).status, 403);
  assert.equal((await call('GET', '/finance/accounts', A.manager)).status, 200, 'a branch manager sees the chart');
});

test('validation answers 400 with the field; unknown fields are refused; a mutation needs an Idempotency-Key', async () => {
  const bad = await call('POST', '/finance/accounts', A.admin, { code: 'a b', name: 'x', type: 'NOPE', extra: 1 }, key());
  assert.equal(bad.status, 400);
  const fields = (bad.body.errors as { field: string }[]).map((e) => e.field);
  for (const f of ['code', 'name', 'type', 'extra']) assert.ok(fields.includes(f), `${f} reported`);
  const noKey = await call('POST', '/finance/accounts', A.admin, { code: '6020', name: 'Salaries', type: 'EXPENSE' });
  assert.ok(noKey.status >= 400 && noKey.status < 500, 'no key, no write');
  const dup = await call('POST', '/finance/accounts', A.admin, { code: '1010', name: 'Another cash', type: 'ASSET' }, key());
  assert.equal(dup.status, 409);
  assert.equal((await call('GET', '/finance/vouchers/not-an-id', A.admin)).status, 404);
  assert.equal((await call('POST', '/finance/vouchers/strange', A.admin, {}, key())).status, 404);
  assert.equal((await call('GET', '/reports/general-ledger', A.admin)).status, 400, 'a ledger needs an account');
  assert.equal((await call('GET', '/reports/trial-balance?asOn=31-12-2026', A.admin)).status, 400);
  assert.equal((await call('GET', '/reports/trial-balance?unknown=1', A.admin)).status, 400);
});

test('system accounts are protected over HTTP; another franchise cannot see or touch them', async () => {
  const mine = await accounts(A);
  const cash = mine.get('1010');
  const r = await call('PATCH', `/finance/accounts/${cash.id}`, A.admin, { type: 'EXPENSE' }, { ...key(), 'If-Match': `"${cash.version}"` });
  assert.equal(r.status, 409);
  assert.equal((await call('GET', `/finance/accounts/${cash.id}`, B.admin)).status, 404, 'cross-franchise reads answer 404');
  assert.equal((await call('PATCH', `/finance/accounts/${cash.id}`, B.admin, { name: 'hijack' }, { ...key(), 'If-Match': `"${cash.version}"` })).status, 404);
  const ok = await call('PATCH', `/finance/accounts/${cash.id}`, A.admin, { description: 'Till and safe' }, { ...key(), 'If-Match': `"${cash.version}"` });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.description, 'Till and safe');
  assert.equal(
    (await call('PATCH', `/finance/accounts/${cash.id}`, A.admin, { name: 'stale' }, { ...key(), 'If-Match': `"${cash.version}"` })).status,
    409,
    'stale version',
  );
});

test('voucher flow: payment posted at once, replay returns the same voucher, reversal, reports and CSV tie to it', async () => {
  const acc = await accounts(A);
  const rent = acc.get('6010');
  const k = key();
  const body = {
    voucherDate: D,
    narration: 'Shop rent for June',
    branchId: A.branchId,
    paidFromAccountId: acc.get('1010').id,
    items: [{ accountId: rent.id, amount: '1200' }],
    postNow: true,
  };
  const v = await call('POST', '/finance/vouchers/payment', A.acct, body, k);
  assert.equal(v.status, 201, JSON.stringify(v.body));
  assert.equal(v.body.status, 'POSTED');
  assert.match(v.body.voucherNo, /^PV-\d{6}$/);
  const again = await call('POST', '/finance/vouchers/payment', A.acct, body, k);
  assert.equal(again.headers.get('Idempotent-Replay'), 'true');
  assert.equal(again.body.voucherNo, v.body.voucherNo, 'the same key never posts twice');
  assert.equal(
    (await call('POST', '/finance/vouchers/payment', A.acct, { ...body, narration: 'different body' }, k)).status,
    422,
    'a key cannot be reused for another request',
  );

  const j = await call('GET', `/finance/journals?sourceType=finance.voucher&sourceId=${v.body.id}`, A.auditor);
  assert.equal(j.body.items.length, 1, '"view accounting entries" of a document');
  assert.equal(j.body.items[0].debit, j.body.items[0].credit);
  const detail = await call('GET', `/finance/journals/${j.body.items[0].id}`, A.auditor);
  assert.equal(detail.body.lines.length, 2);

  const tb = await call('GET', '/reports/trial-balance?asOn=2026-06-30', A.auditor);
  assert.equal(tb.body.balanced, true);
  const rentRow = tb.body.rows.find((r: any) => r.code === '6010');
  assert.equal(rentRow.closingDr, '1200.00');
  const bs = await call('GET', '/reports/balance-sheet?asOn=2026-06-30', A.auditor);
  assert.equal(bs.body.balanced, true);
  const csv = await fetch(`${base}/api/v1/reports/trial-balance.csv?asOn=2026-06-30`, { headers: { Authorization: `Bearer ${A.auditor}` } });
  assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
  const xlsx = await fetch(`${base}/api/v1/reports/trial-balance.xlsx?asOn=2026-06-30`, { headers: { Authorization: `Bearer ${A.auditor}` } });
  assert.match(xlsx.headers.get('content-type') ?? '', /spreadsheetml/);
  assert.equal(
    Buffer.from(await xlsx.arrayBuffer())
      .subarray(0, 2)
      .toString(),
    'PK',
    'an Excel file is a zip',
  );
  const pdf = await fetch(`${base}/api/v1/reports/trial-balance.pdf?asOn=2026-06-30`, { headers: { Authorization: `Bearer ${A.auditor}` } });
  assert.match(pdf.headers.get('content-type') ?? '', /application\/pdf/);
  assert.match(Buffer.from(await pdf.arrayBuffer()).toString('latin1'), /^%PDF-1\.4/);
  assert.equal((await fetch(`${base}/api/v1/reports/trial-balance.pdf`, { headers: { Authorization: `Bearer ${A.cashier}` } })).status, 403);
  const text = await csv.text();
  assert.match(text, /^Code,Account,Group,Opening Dr/);
  assert.ok(text.includes('6010,Rent'));

  const rev = await call('POST', `/finance/vouchers/${v.body.id}/reverse`, A.acct, { reason: 'paid to the wrong landlord', date: '2026-06-20' }, key());
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  assert.equal(rev.body.status, 'REVERSED');
  assert.equal((await call('POST', `/finance/vouchers/${v.body.id}/reverse`, A.acct, { reason: 'twice is not allowed' }, key())).status, 409);
  const after = await call('GET', '/reports/trial-balance?asOn=2026-06-30', A.auditor);
  assert.equal(after.body.rows.find((r: any) => r.code === '6010')?.closingDr ?? '0.00', '0.00', 'net effect of a voucher and its reversal is zero');
});

test('maker-checker over HTTP: the accountant submits, the owner approves, an own voucher is never approved by its maker', async () => {
  const acc = await accounts(A);
  const rent = acc.get('6010');
  const get = await call('GET', '/finance/settings', A.admin);
  const set = await call('PUT', '/finance/settings', A.admin, { journalApprovalAmount: '1000' }, { ...key(), 'If-Match': `"${get.body.version}"` });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const v = await call(
    'POST',
    '/finance/vouchers/journal',
    A.acct,
    {
      voucherDate: D,
      narration: 'Annual rent provision',
      lines: [
        { accountId: rent.id, debit: '5000' },
        { accountId: acc.get('1010').id, credit: '5000' },
      ],
    },
    key(),
  );
  assert.equal(v.status, 201);
  assert.equal(v.body.needsApproval, true);
  assert.equal((await call('POST', `/finance/vouchers/${v.body.id}/post`, A.acct, {}, key())).status, 403, 'above the amount it cannot be posted directly');
  assert.equal((await call('POST', `/finance/vouchers/${v.body.id}/submit`, A.acct, {}, key())).status, 200);
  const done = await call('POST', `/finance/vouchers/${v.body.id}/approve`, A.admin, {}, key());
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, 'POSTED');
  // the owner as maker cannot approve their own voucher
  const own = await call(
    'POST',
    '/finance/vouchers/journal',
    A.admin,
    {
      voucherDate: D,
      narration: 'Owner entry above the limit',
      lines: [
        { accountId: rent.id, debit: '2000' },
        { accountId: acc.get('1010').id, credit: '2000' },
      ],
    },
    key(),
  );
  await call('POST', `/finance/vouchers/${own.body.id}/submit`, A.admin, {}, key());
  assert.equal((await call('POST', `/finance/vouchers/${own.body.id}/approve`, A.admin, {}, key())).status, 403, 'two-person rule');
  const rej = await call('POST', `/finance/vouchers/${own.body.id}/reject`, A.acct, { note: 'not approved by the accountant' }, key());
  assert.equal(rej.status, 403, 'the accountant does not hold the approval right');
  // the franchise can switch the rule off again (a null amount means no approval is needed)
  const cur = await call('GET', '/finance/settings', A.admin);
  assert.equal(
    (await call('PUT', '/finance/settings', A.admin, { journalApprovalAmount: null }, { ...key(), 'If-Match': `"${cur.body.version}"` })).status,
    200,
  );
});

test('opening balances, bank accounts (masked) and cash book over HTTP', async () => {
  const acc = await accounts(A);
  const capital = acc.get('3010');
  const open = await call(
    'POST',
    '/finance/opening-balances',
    A.acct,
    {
      asOn: '2026-04-01',
      lines: [
        { accountId: acc.get('1010').id, debit: '8000' },
        { accountId: capital.id, credit: '3000' },
      ],
    },
    key(),
  );
  assert.equal(open.status, 201, JSON.stringify(open.body));
  assert.equal(open.body.lines.find((l: any) => l.accountCode === '3020').credit, '5000.0000');
  assert.equal(
    (await call('POST', '/finance/opening-balances', A.acct, { asOn: '2026-04-01', lines: [{ accountId: acc.get('1010').id, debit: '1' }] }, key())).status,
    409,
  );

  const bank = await call(
    'POST',
    '/finance/bank-accounts',
    A.acct,
    { bankName: 'HDFC Bank', ifsc: 'hdfc0000123', holderName: 'Demo Agro', accountNumber: '50100234567890', upiVpa: 'demo@hdfcbank' },
    key(),
  );
  assert.equal(bank.status, 201, JSON.stringify(bank.body));
  assert.equal(bank.body.accountNumberMasked, 'XXXXXX7890');
  assert.equal(JSON.stringify(bank.body).includes('50100234567890'), false);
  assert.equal(bank.body.ifsc, 'HDFC0000123', 'IFSC is upper-cased');
  const list = await call('GET', '/finance/bank-accounts', A.auditor);
  assert.equal(list.body.items.length, 1);
  assert.equal(JSON.stringify(list.body).includes('50100234567890'), false);
  assert.equal((await call('POST', '/finance/bank-accounts', A.manager, {}, key())).status, 403, 'the branch manager cannot add banks');
  assert.equal((await call('GET', `/finance/bank-accounts/${bank.body.id}`, B.admin)).status, 404);

  const contra = await call(
    'POST',
    '/finance/vouchers/contra',
    A.manager,
    {
      voucherDate: D,
      narration: 'Cash deposit',
      branchId: A.branchId,
      fromAccountId: acc.get('1010').id,
      toAccountId: bank.body.accountId,
      amount: '2500',
      postNow: true,
    },
    key(),
  );
  assert.equal(contra.status, 201, JSON.stringify(contra.body));
  const book = await call('GET', `/reports/bank-book?from=2026-06-01&to=2026-06-30&accountId=${bank.body.accountId}`, A.auditor);
  assert.equal(book.body.accounts[0].closing, '2500.00', 'bank book closing = the ledger');
  const cash = await call('GET', '/reports/cash-book?from=2026-06-01&to=2026-06-30', A.auditor);
  assert.equal(cash.body.accounts.find((a: any) => a.code === '1010').negative, false);
});

test('periods: the accountant locks, only the owner reopens the latest locked period, with a reason', async () => {
  const list = (await call('GET', '/finance/periods', A.acct)).body.items[0].periods as any[];
  const jul = list.find((p) => p.label === '2026-07');
  const aug = list.find((p) => p.label === '2026-08');
  assert.equal((await call('POST', `/finance/periods/${jul.id}/lock`, A.acct, { reason: 'short' }, key())).status, 400);
  assert.equal((await call('POST', `/finance/periods/${jul.id}/lock`, A.acct, { reason: 'July closed after the GST return' }, key())).status, 200);
  assert.equal((await call('POST', `/finance/periods/${aug.id}/lock`, A.acct, { reason: 'August closed after the GST return' }, key())).status, 200);
  const acc = await accounts(A);
  const locked = await call(
    'POST',
    '/finance/vouchers/journal',
    A.acct,
    {
      voucherDate: '2026-08-10',
      narration: 'Into a locked month',
      lines: [
        { accountId: acc.get('6010').id, debit: '1' },
        { accountId: acc.get('1010').id, credit: '1' },
      ],
      postNow: true,
    },
    key(),
  );
  assert.equal(locked.status, 422);
  assert.match(JSON.stringify(locked.body), /PERIOD_LOCKED/);
  assert.equal(
    (await call('POST', `/finance/periods/${jul.id}/unlock`, A.admin, { reason: 'July needs a correcting entry' }, key())).status,
    409,
    'only the latest locked period',
  );
  const un = await call('POST', `/finance/periods/${aug.id}/unlock`, A.admin, { reason: 'August needs a correcting entry' }, key());
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal(un.body.status, 'OPEN');
});

// ---- slice B over HTTP ---------------------------------------------------------------------------------------------------------------------------------------------------------
test('slice B permissions: the manager records expenses but cannot approve or pay, the accountant pays but cannot approve, the cashier and auditor see nothing to change', async () => {
  const acc = await accounts(A);
  const body = { expenseDate: D, accountId: acc.get('6010').id, payee: 'Landlord', amount: '1500', documentNo: 'H-1' };
  assert.equal((await call('GET', '/finance/expenses', A.cashier)).status, 403);
  assert.equal((await call('POST', '/finance/expenses', A.auditor, body, key())).status, 403, 'the auditor is read-only');
  const made = await call('POST', '/finance/expenses', A.manager, body, key());
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.expenseNo, /^EX-/);
  assert.equal((await call('POST', `/finance/expenses/${made.body.id}/approve`, A.manager, {}, key())).status, 403);
  assert.equal(
    (await call('POST', `/finance/expenses/${made.body.id}/approve`, A.acct, {}, key())).status,
    403,
    'the accountant does not hold the approval right',
  );
  assert.equal((await call('POST', `/finance/expenses/${made.body.id}/pay`, A.manager, { paymentAccountId: acc.get('1010').id }, key())).status, 403);
  assert.equal((await call('POST', '/finance/expenses', A.manager, body, key())).status, 409, 'the same payee, amount, date and bill is a duplicate warning');
  const sub = await call('POST', `/finance/expenses/${made.body.id}/submit`, A.manager, {}, key());
  assert.equal(sub.body.status, 'APPROVED', 'no approval amount is set, so the rule approves');
  const paid = await call('POST', `/finance/expenses/${made.body.id}/pay`, A.acct, { paymentAccountId: acc.get('1010').id, paidOn: D }, key());
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.status, 'PAID');
  const rep = await call('GET', '/reports/expenses?from=2026-06-01&to=2026-06-30', A.auditor);
  assert.equal(rep.body.rows.find((r: any) => r.code === '6010').amount, '1500.00');
  assert.equal((await call('GET', '/finance/year-end/not-an-id', A.admin)).status, 404);
});

test('statements, budgets, export and analysis over HTTP', async () => {
  const acc = await accounts(A);
  const bank = (await call('GET', '/finance/bank-accounts', A.admin)).body.items[0];
  const csv = 'Date,Narration,Amount\n2026-06-15,Rent paid,-1500.00\n2026-06-20,Mystery credit,200.00\n';
  const mapping = { date: 'Date', narration: 'Narration', amount: 'Amount' };
  const imp = await call('POST', '/finance/bank-statements/import', A.acct, { bankAccountId: bank.id, fileName: 'june.csv', csv, mapping }, key());
  assert.equal(imp.status, 201, JSON.stringify(imp.body));
  assert.equal(imp.body.imported, 2);
  assert.equal(
    (await call('POST', '/finance/bank-statements/import', A.acct, { bankAccountId: bank.id, fileName: 'again.csv', csv, mapping }, key())).status,
    409,
  );
  assert.equal(
    (await call('POST', '/finance/bank-statements/import', A.manager, { bankAccountId: bank.id, fileName: 'x.csv', csv, mapping }, key())).status,
    403,
  );
  const lines = await call('GET', `/finance/bank-statements/lines?bankAccountId=${bank.id}`, A.auditor);
  assert.equal(lines.body.items.length, 2);
  const sign = await call('POST', `/finance/bank-reconciliation/${bank.id}/sign`, A.acct, { asOn: '2026-06-30', statementBalance: '777.00' }, key());
  assert.equal(sign.status, 200);
  assert.equal(sign.body.signed, null);
  assert.match(sign.body.refused, /differs/);
  const run1 = await call('POST', '/finance/exceptions/run-checks', A.acct, {}, key());
  assert.equal(run1.status, 200, JSON.stringify(run1.body));
  const list = await call('GET', '/finance/exceptions?status=OPEN', A.auditor);
  assert.ok(
    list.body.items.some((x: any) => x.code === 'EX-12'),
    'the unsigned bank difference is in the queue',
  );
  const item = list.body.items[0];
  assert.equal((await call('POST', `/finance/exceptions/${item.id}/resolve`, A.acct, { resolution: 'x' }, key())).status, 400);
  assert.equal((await call('POST', `/finance/exceptions/${item.id}/acknowledge`, A.cashier, {}, key())).status, 403);
  const fy = (await call('GET', '/finance/periods', A.admin)).body.items[0];
  const b = await call(
    'POST',
    '/finance/budgets',
    A.acct,
    { name: 'Budget', fyLabel: fy.label, lines: [{ accountId: acc.get('6010').id, month: '2026-06-01', amount: '1000' }] },
    key(),
  );
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal((await call('POST', `/finance/budgets/${b.body.id}/submit`, A.acct, {}, key())).status, 200);
  assert.equal((await call('POST', `/finance/budgets/${b.body.id}/approve`, A.acct, {}, key())).status, 403);
  assert.equal((await call('POST', `/finance/budgets/${b.body.id}/approve`, A.admin, {}, key())).status, 200);
  const v = await call('GET', `/reports/budget-variance?fyLabel=${fy.label}&from=2026-06-01&to=2026-06-30`, A.auditor);
  const rentRow = v.body.rows.find((r: any) => r.code === '6010');
  assert.equal(rentRow.budget, '1000.00');
  assert.equal(Number(rentRow.variance), 1000 - Number(rentRow.actual), 'expense above budget is unfavourable (negative)');
  const body = { format: 'GENERIC', from: '2026-06-01', to: '2026-06-30' };
  assert.equal((await call('POST', '/finance/export', A.manager, body, key())).status, 403);
  const e1 = await call('POST', '/finance/export', A.acct, body, key());
  assert.equal(e1.status, 200, JSON.stringify(e1.body));
  assert.match(e1.body.content, /^Date,Voucher,Type,Ledger/);
  const e2 = await call('POST', '/finance/export', A.acct, body, key());
  assert.deepEqual([e2.body.replay, e2.body.id], [true, e1.body.id]);
  const fc = await call('GET', '/reports/cash-flow/forecast?days=90', A.auditor);
  assert.equal(fc.status, 200, JSON.stringify(fc.body));
  assert.ok(fc.body.lines.every((l: any) => l.source && l.assumption));
  assert.equal((await call('GET', '/reports/cash-flow?from=2026-06-01&to=2026-06-30', A.auditor)).status, 200);
  const wc = await call('GET', '/reports/working-capital', A.auditor);
  assert.equal(wc.status, 200);
  assert.ok('seasonal' in wc.body);
  assert.equal((await call('GET', '/reports/consolidation?asOn=2026-06-30', A.auditor)).body.eliminated, true);
  const tax = await call('GET', '/reports/tax-reconciliation?from=2026-06-01&to=2026-06-30', A.auditor);
  assert.equal(tax.status, 200, JSON.stringify(tax.body));
  assert.match(tax.body.note, /not a return/);
  assert.equal((await call('GET', '/reports/cash-flow', A.cashier)).status, 403);
});
