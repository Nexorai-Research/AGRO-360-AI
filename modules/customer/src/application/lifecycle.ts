import { DomainError, dec, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parseAnonymize } from '../domain/privacy.ts';
import { assertId, audit, emit, notFound } from './common.ts';
import { customerAliases } from './merge.ts';

// UC-160 customer data deletion and anonymisation. The personal data goes and cannot come back; the financial and tax records stay, so totals do not change: invoices, receivables,
// receipts and journals are not touched, and the record keeps its code, GSTIN and state (a tax invoice has to keep them). Typed confirmation, a reason, no open dues.

export interface AnonymizeDeps {
  /** What the customer (and anything merged into it) still owes; a customer with dues cannot be anonymised until they are settled. */
  outstanding(tx: Tx, customerId: string): Promise<string>;
}
export interface PrivacySummary {
  requestId: string;
  customerId: string;
  customerCode: string;
  removed: Record<string, number>;
  completedAt: string;
}

export async function anonymizeCustomer(tx: Tx, customerId: string, body: unknown, deps: AnonymizeDeps): Promise<PrivacySummary> {
  assertId(customerId, 'customer');
  const cur = (await tx.query(`SELECT id, code, status FROM customer.customer WHERE id = $1 FOR UPDATE`, [customerId])).rows[0];
  if (!cur) throw notFound('customer');
  const input = parseAnonymize(body, cur.code as string);
  if (cur.status === 'ANONYMIZED') throw new DomainError('INVALID_TRANSITION', 'the customer is already anonymised');
  if (cur.status === 'MERGED') throw new DomainError('INVALID_TRANSITION', 'this record was merged into another customer; anonymise that customer instead');
  const owed = await deps.outstanding(tx, customerId);
  if (dec(owed) > 0n) throw new DomainError('CUSTOMER_HAS_DUES', `the customer still owes ${owed}; anonymise after the dues are settled`);
  const ids = await customerAliases(tx, customerId);
  const removed: Record<string, number> = {};
  const n = (k: string, c: number | null): void => {
    if (c) removed[k] = c;
  };
  // the history that is personal text goes; the guard trigger on interactions only lets this one transaction through
  await tx.query(`SET LOCAL customer.anonymizing = 'on'`);
  n(
    'interactions',
    (
      await tx.query(
        `UPDATE customer.interaction SET notes = NULL, crop_issue = NULL, advice = NULL, geo_lat = NULL, geo_lng = NULL WHERE customer_id = ANY($1::uuid[])`,
        [ids],
      )
    ).rowCount,
  );
  n(
    'interaction corrections',
    (await tx.query(`UPDATE customer.interaction_correction SET notes = NULL, crop_issue = NULL, advice = NULL WHERE customer_id = ANY($1::uuid[])`, [ids]))
      .rowCount,
  );
  n(
    'photos',
    (
      await tx.query(
        `DELETE FROM customer.attachment WHERE (owner_type = 'INTERACTION' AND owner_id IN (SELECT id FROM customer.interaction WHERE customer_id = ANY($1::uuid[])))
            OR (owner_type = 'COMPLAINT' AND owner_id IN (SELECT id FROM customer.complaint WHERE customer_id = ANY($1::uuid[])))
            OR (owner_type = 'SERVICE_CASE' AND owner_id IN (SELECT id FROM customer.service_case WHERE customer_id = ANY($1::uuid[])))`,
        [ids],
      )
    ).rowCount,
  );
  n(
    'kycDocuments',
    (
      await tx.query(
        `UPDATE customer.kyc_document SET status = 'REMOVED', content_enc = ''::bytea, number_masked = NULL WHERE customer_id = ANY($1::uuid[]) AND status = 'ACTIVE'`,
        [ids],
      )
    ).rowCount,
  );
  n(
    'contacts',
    (
      await tx.query(
        `UPDATE customer.contact SET status = 'REMOVED', name = 'removed', phone = '0000000000', relation = NULL WHERE customer_id = ANY($1::uuid[]) AND status = 'ACTIVE'`,
        [ids],
      )
    ).rowCount,
  );
  n(
    'plotLocations',
    (
      await tx.query(
        `UPDATE customer.plot SET geo_lat = NULL, geo_lng = NULL, geo_consent = false, survey_no_masked = NULL WHERE customer_id = ANY($1::uuid[]) AND (geo_lat IS NOT NULL OR survey_no_masked IS NOT NULL)`,
        [ids],
      )
    ).rowCount,
  );
  n(
    'serviceCaseTexts',
    (
      await tx.query(
        `UPDATE customer.service_case SET query_text = '[removed]', advice_text = NULL, advice_source = NULL, advice_reference = NULL, outcome = NULL WHERE customer_id = ANY($1::uuid[])`,
        [ids],
      )
    ).rowCount,
  );
  n('householdLinks', (await tx.query(`DELETE FROM customer.household_member WHERE customer_id = ANY($1::uuid[])`, [ids])).rowCount);
  n(
    'groupMemberships',
    (await tx.query(`UPDATE customer.customer_group_member SET left_on = current_date WHERE customer_id = ANY($1::uuid[]) AND left_on IS NULL`, [ids]))
      .rowCount,
  );
  n(
    'preferences',
    (
      await tx.query(
        `UPDATE customer.communication_preference SET preferred_channel = NULL, quiet_start = NULL, quiet_end = NULL, max_per_week = NULL WHERE customer_id = ANY($1::uuid[])`,
        [ids],
      )
    ).rowCount,
  );
  n(
    'portalSessions',
    (await tx.query(`UPDATE customer.portal_session SET revoked_at = now() WHERE customer_id = ANY($1::uuid[]) AND revoked_at IS NULL`, [ids])).rowCount,
  );
  n(
    'messages',
    (await tx.query(`UPDATE comms.message SET body = '[removed]', recipient = NULL WHERE customer_id = ANY($1::uuid[]) AND body <> '[removed]'`, [ids]))
      .rowCount,
  );
  // the record itself: the name becomes the code, the mobile, address and birth date go; the GSTIN and state stay for tax
  await tx.query(
    `UPDATE customer.customer SET name = 'Anonymised ' || code, name_norm = lower(code), mobile = NULL, alt_mobile = NULL, village = NULL, taluka = NULL, district = NULL, pin = NULL, village_id = NULL, birth_date = NULL,
        status = 'ANONYMIZED', anonymized_at = now(), version = version + 1, updated_at = now() WHERE id = $1`,
    [customerId],
  );
  // anything that had been merged into this customer is the same person: it is anonymised with it
  await tx.query(
    `UPDATE customer.customer SET name = 'Anonymised ' || code, name_norm = lower(code), mobile = NULL, alt_mobile = NULL, village = NULL, taluka = NULL, district = NULL, pin = NULL, village_id = NULL, birth_date = NULL, anonymized_at = now(), version = version + 1
      WHERE id = ANY($1::uuid[]) AND id <> $2 AND anonymized_at IS NULL`,
    [ids, customerId],
  );
  const requestId = uuidv7();
  await tx.query(
    `INSERT INTO customer.privacy_request (tenant_id, id, customer_id, customer_code, reason, summary, requested_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::jsonb,$6)`,
    [requestId, customerId, cur.code, input.reason, JSON.stringify(removed), tx.ctx.actorId],
  );
  await audit(tx, 'customer.anonymize', 'customer.customer', customerId, { code: cur.code, removed });
  await emit(tx, 'Customer', customerId, 'CustomerAnonymized', { customerId, code: cur.code as string });
  return { requestId, customerId, customerCode: cur.code as string, removed, completedAt: new Date().toISOString() };
}
export async function listPrivacyRequests(
  tx: Tx,
  limit = 100,
): Promise<{ id: string; customerId: string; customerCode: string; reason: string; summary: unknown; completedAt: string }[]> {
  const r = await tx.query(
    `SELECT id, customer_id, customer_code, reason, summary, completed_at FROM customer.privacy_request ORDER BY completed_at DESC LIMIT $1`,
    [Math.min(Math.max(limit, 1), 500)],
  );
  return r.rows.map((x) => ({
    id: x.id,
    customerId: x.customer_id,
    customerCode: x.customer_code,
    reason: x.reason,
    summary: x.summary,
    completedAt: new Date(x.completed_at).toISOString(),
  }));
}
