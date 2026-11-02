import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertWithinLimit } from '#platform';
import { parseBranch, parseReason } from '../domain/org.ts';
import type { BranchInput } from '../domain/org.ts';
import { audit, emit, inScope, notFound, staleVersion } from './common.ts';
import type { UserDirectory } from './common.ts';
import { ensureSeriesForBranch } from './series.ts';

/** True only if every id is a branch of the CURRENT franchise (RLS). Provided to M02 (BranchDirectory port) without M02 touching org tables (INV-08). */
export async function allBranchesExist(tx: Tx, ids: readonly string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return true;
  const r = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM org.branch WHERE id = ANY($1::uuid[])`, [unique]);
  return Number(r.rows[0]!.n) === unique.length;
}

// UC-038 Branch (store) management. Branches are never deleted (stock and documents reference them); they are deactivated. Each branch gets a default
// warehouse and its own number series. The plan limit `limit.branches` counts ACTIVE branches (PROPOSED, M01-OD-07 / M03-OD-11).

export interface BranchView {
  id: string;
  code: string;
  name: string;
  address: string | null;
  stateCode: string | null;
  gstin: string | null;
  phone: string | null;
  managerUserId: string | null;
  openingDate: string | null;
  timezone: string;
  isHeadOffice: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  version: number;
}
export interface BranchDeps {
  users: UserDirectory;
}
const COLS = `id, code, name, address, state_code, gstin, phone, manager_user_id, to_char(opening_date, 'YYYY-MM-DD') AS opening_date, timezone, is_head_office, status, version`;
const view = (r: Record<string, unknown>): BranchView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  address: r.address as string | null,
  stateCode: r.state_code as string | null,
  gstin: r.gstin as string | null,
  phone: r.phone as string | null,
  managerUserId: r.manager_user_id as string | null,
  openingDate: r.opening_date as string | null,
  timezone: r.timezone as string,
  isHeadOffice: r.is_head_office as boolean,
  status: r.status as 'ACTIVE' | 'INACTIVE',
  version: r.version as number,
});

export async function listBranches(tx: Tx, f: { status?: string; scope?: readonly string[] } = {}): Promise<BranchView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.status) {
    if (f.status !== 'ACTIVE' && f.status !== 'INACTIVE')
      throw new DomainError('VALIDATION_FAILED', 'status: must be ACTIVE or INACTIVE', {
        errors: [{ field: 'status', message: 'must be ACTIVE or INACTIVE' }],
      });
    p.push(f.status);
    where.push(`status = $${p.length}`);
  }
  if (f.scope && f.scope.length > 0) {
    p.push([...f.scope]);
    where.push(`id = ANY($${p.length}::uuid[])`);
  }
  const r = await tx.query(`SELECT ${COLS} FROM org.branch ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY is_head_office DESC, seq`, p);
  return r.rows.map(view);
}
export async function getBranch(tx: Tx, id: string, scope?: readonly string[]): Promise<BranchView> {
  const r = await tx.query(`SELECT ${COLS} FROM org.branch WHERE id = $1`, [id]);
  if (!r.rows[0] || !inScope(scope, id)) throw notFound('branch');
  return view(r.rows[0]);
}

async function assertManager(tx: Tx, deps: BranchDeps, userId: string | null | undefined): Promise<void> {
  if (userId && !(await deps.users.isActiveUser(tx, userId)))
    throw new DomainError('VALIDATION_FAILED', 'managerUserId: must be an active user of this franchise', {
      errors: [{ field: 'managerUserId', message: 'must be an active user of this franchise' }],
    });
}
/** A separately registered branch is the same legal entity: its GSTIN must carry the company PAN when the company PAN is known (GST registrations share the PAN). */
async function assertGstinMatchesCompany(tx: Tx, gstin: string | null | undefined): Promise<void> {
  if (!gstin) return;
  const r = await tx.query<{ pan: string | null }>(`SELECT pan FROM org.franchise_profile`);
  const pan = r.rows[0]?.pan;
  if (pan && gstin.slice(2, 12) !== pan)
    throw new DomainError('VALIDATION_FAILED', 'gstin: does not belong to the company PAN', {
      errors: [{ field: 'gstin', message: 'does not belong to the company PAN' }],
    });
}
const lockBranches = (tx: Tx): Promise<unknown> =>
  tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('org.branch:' || shared.current_tenant()::text, 0))`);

export async function createBranch(tx: Tx, deps: BranchDeps, body: unknown): Promise<BranchView> {
  const input: BranchInput = parseBranch(body, 'create');
  await assertManager(tx, deps, input.managerUserId);
  await assertGstinMatchesCompany(tx, input.gstin);
  // One creator at a time per franchise: the limit check, the ordinal and the insert must see the same state.
  await lockBranches(tx);
  const n = await tx.query<{ n: string; seq: string }>(
    `SELECT count(*) FILTER (WHERE status = 'ACTIVE')::text AS n, coalesce(max(seq), 0)::text AS seq FROM org.branch`,
  );
  await assertWithinLimit(tx, 'limit.branches', Number(n.rows[0]!.n));
  const id = uuidv7();
  await tx.query('SAVEPOINT branch_create');
  try {
    await tx.query(
      `INSERT INTO org.branch (tenant_id, id, code, name, address, state_code, gstin, phone, manager_user_id, opening_date, timezone, seq)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10, 'Asia/Kolkata'), $11)`,
      [
        id,
        input.code,
        input.name,
        input.address ?? null,
        input.stateCode ?? null,
        input.gstin ?? null,
        input.phone ?? null,
        input.managerUserId ?? null,
        input.openingDate ?? null,
        input.timezone ?? null,
        Number(n.rows[0]!.seq) + 1,
      ],
    );
    await tx.query('RELEASE SAVEPOINT branch_create');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT branch_create');
    if ((e as { code?: string }).code === '23505') throw new DomainError('DUPLICATE', 'branch code is already used in this franchise', { field: 'code' });
    throw e;
  }
  // UC-038 step 2: a default (sellable) warehouse, so a new branch can hold stock immediately and "each branch has at least one sellable warehouse" holds from day one.
  await tx.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES (shared.current_tenant(), $1, $2, $3, $4, 'SELLABLE')`, [
    uuidv7(),
    id,
    `${input.code}-WH1`,
    `${input.name} - main`,
  ]);
  await ensureSeriesForBranch(tx, id);
  await audit(tx, 'org.branch.create', 'org.branch', id, { code: input.code });
  await emit(tx, 'org.branch', id, 'BranchCreated', { branchId: id, code: input.code });
  return getBranch(tx, id);
}

export async function updateBranch(
  tx: Tx,
  deps: BranchDeps,
  id: string,
  body: unknown,
  expectedVersion: number,
  scope?: readonly string[],
): Promise<BranchView> {
  const patch = parseBranch(body, 'patch');
  const cur = await getBranch(tx, id, scope);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status === 'INACTIVE') throw new DomainError('INVALID_STATE', 'reactivate the branch before editing it');
  await assertManager(tx, deps, patch.managerUserId);
  await assertGstinMatchesCompany(tx, patch.gstin);
  const merged = { ...cur, ...patch };
  if (merged.gstin && merged.stateCode && merged.gstin.slice(0, 2) !== merged.stateCode)
    throw new DomainError('VALIDATION_FAILED', 'gstin: does not match the state code', {
      errors: [{ field: 'gstin', message: 'does not match the state code' }],
    });
  const map: Record<string, string> = {
    name: 'name',
    address: 'address',
    stateCode: 'state_code',
    gstin: 'gstin',
    phone: 'phone',
    managerUserId: 'manager_user_id',
    openingDate: 'opening_date',
    timezone: 'timezone',
  };
  const sets: string[] = [];
  const vals: unknown[] = [id];
  const changed: string[] = [];
  for (const [k, col] of Object.entries(map)) {
    const v = (patch as Record<string, unknown>)[k];
    if (v === undefined || v === (cur as unknown as Record<string, unknown>)[k]) continue;
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
    changed.push(k);
  }
  if (!changed.length) return cur;
  await tx.query(`UPDATE org.branch SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1`, vals);
  await audit(tx, 'org.branch.update', 'org.branch', id, { fields: changed });
  await emit(tx, 'org.branch', id, 'BranchChanged', { branchId: id, fields: changed }, cur.version + 1);
  return getBranch(tx, id);
}

export async function deactivateBranch(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<BranchView> {
  const reason = parseReason(body);
  const cur = await getBranch(tx, id, scope);
  if (cur.status === 'INACTIVE') return cur;
  if (cur.isHeadOffice) throw new DomainError('INVALID_STATE', 'the head office cannot be deactivated');
  await lockBranches(tx);
  const others = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM org.branch WHERE status = 'ACTIVE' AND id <> $1`, [id]);
  if (Number(others.rows[0]!.n) === 0) throw new DomainError('INVALID_STATE', 'the last active branch cannot be deactivated');
  await tx.query(`UPDATE org.branch SET status = 'INACTIVE', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await audit(tx, 'org.branch.deactivate', 'org.branch', id, { reason });
  await emit(tx, 'org.branch', id, 'BranchDeactivated', { branchId: id }, cur.version + 1);
  return getBranch(tx, id);
}

export async function reactivateBranch(tx: Tx, id: string, scope?: readonly string[]): Promise<BranchView> {
  const cur = await getBranch(tx, id, scope);
  if (cur.status === 'ACTIVE') return cur;
  await lockBranches(tx);
  const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM org.branch WHERE status = 'ACTIVE'`);
  await assertWithinLimit(tx, 'limit.branches', Number(n.rows[0]!.n));
  await tx.query(`UPDATE org.branch SET status = 'ACTIVE', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await ensureSeriesForBranch(tx, id);
  await audit(tx, 'org.branch.reactivate', 'org.branch', id);
  await emit(tx, 'org.branch', id, 'BranchReactivated', { branchId: id }, cur.version + 1);
  return getBranch(tx, id);
}
