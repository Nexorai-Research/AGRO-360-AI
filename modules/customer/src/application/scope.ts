// UC-158 territory scope: which customers a scoped user (a role holding customer.scope.territory) may see. A customer is visible when its village is in a territory
// the user is assigned to NOW, or when the user registered it. Everything that names a customer goes through here (see apps/api/src/territory-scope.interceptor.ts).
import type { Tx } from '#kernel';
import { UUID_RE } from '#kernel';
import { officerCustomersSql } from './territory.ts';

export interface ScopeWho {
  /** the directory user (territory assignments refer to it) */
  officerId: string;
  /** every id the user's own registrations may carry in created_by (token subject and directory id) */
  actorIds: string[];
}

/** SQL fragment for `alias` (a customer row): visible to the scoped user. `officerP` / `actorsP` are placeholders for the officer id (uuid) and the actor id array (uuid[]). */
export const scopedCustomersSql = (alias: string, officerP: string, actorsP: string): string =>
  `(${officerCustomersSql(alias, officerP)} OR ${alias}.created_by = ANY(${actorsP}::uuid[]))`;

/** Of the given ids, those that EXIST and are visible / those that exist but are not. Ids that do not exist are in neither (the caller's own 404 handles them). */
export async function partitionVisible(tx: Tx, who: ScopeWho, ids: string[]): Promise<{ visible: Set<string>; hidden: Set<string> }> {
  const clean = [...new Set(ids.filter((x) => UUID_RE.test(x)))];
  const visible = new Set<string>();
  const hidden = new Set<string>();
  if (clean.length === 0 || !UUID_RE.test(who.officerId)) return { visible, hidden: new Set(clean) };
  const actors = who.actorIds.filter((x) => UUID_RE.test(x));
  const r = await tx.query(`SELECT c.id, ${scopedCustomersSql('c', '$2', '$3')} AS ok FROM customer.customer c WHERE c.id = ANY($1::uuid[])`, [
    clean,
    who.officerId,
    actors,
  ]);
  for (const row of r.rows) (row.ok ? visible : hidden).add(row.id as string);
  return { visible, hidden };
}

/** WHERE fragment limiting `col` (a customer id column) to the customers a scoped user may see. Pushes its own parameters onto `p`. */
export function scopeFilter(who: ScopeWho, p: unknown[], col: string): string {
  p.push(who.officerId, who.actorIds);
  return `${col} IN (SELECT x.id FROM customer.customer x WHERE ${scopedCustomersSql('x', `$${p.length - 1}`, `$${p.length}`)})`;
}
