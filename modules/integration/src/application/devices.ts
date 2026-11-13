// Devices (UC-G15 weighing scale, UC-G18 electronic shelf labels, D3404). A reading becomes a record a billing line may use; it never changes stock or money. A shelf label shows what the price
// list says, and a label that does not confirm the price is a task for a person, not a silent difference.
import { DomainError, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { checkReading, convert, isUnit, labelState } from '../domain/devices.ts';
import type { WeightUnit } from '../domain/devices.ts';
import { assertId, bad, iso, isoDate, notFound, obj, optText, text } from './common.ts';

export interface DeviceView {
  id: string;
  branchId: string;
  kind: string;
  name: string;
  model: string | null;
  connectionType: string | null;
  counter: string | null;
  status: string;
  legalForTrade: boolean;
  calibrationCert: string | null;
  calibrationDue: string | null;
  lastHeartbeatAt: string | null;
  health: 'OK' | 'OFFLINE' | 'CALIBRATION_DUE' | 'DISABLED';
}
const COLS = `id, branch_id, kind, name, model, connection_type, counter, status, legal_for_trade, calibration_cert, calibration_due::text, last_heartbeat_at`;
const KINDS = ['SCALE', 'ESL_GATEWAY', 'LABEL_PRINTER', 'RECEIPT_PRINTER', 'BARCODE_SCANNER', 'RFID_READER', 'SENSOR'];
const CONN = ['USB', 'SERIAL', 'BLUETOOTH', 'NETWORK', 'BROWSER'];
function dview(r: Record<string, unknown>, today: string): DeviceView {
  const hb = r.last_heartbeat_at as Date | null;
  const due = (r.calibration_due as string | null) ?? null;
  const health =
    r.status === 'DISABLED'
      ? 'DISABLED'
      : r.legal_for_trade && (!due || due < today)
        ? 'CALIBRATION_DUE'
        : !hb || Date.now() - hb.getTime() > 10 * 60_000
          ? 'OFFLINE'
          : 'OK';
  return {
    id: r.id as string,
    branchId: r.branch_id as string,
    kind: r.kind as string,
    name: r.name as string,
    model: (r.model as string | null) ?? null,
    connectionType: (r.connection_type as string | null) ?? null,
    counter: (r.counter as string | null) ?? null,
    status: r.status as string,
    legalForTrade: r.legal_for_trade as boolean,
    calibrationCert: (r.calibration_cert as string | null) ?? null,
    calibrationDue: due,
    lastHeartbeatAt: iso(hb),
    health,
  };
}
const todayOf = async (tx: Tx): Promise<string> => (await tx.query<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`)).rows[0]!.d;
const hashKey = (k: string): string => createHash('sha256').update(k).digest('hex');

/** Registers a device and returns its key once (the device sends it with each reading; only the hash is kept). */
export async function registerDevice(tx: Tx, body: unknown): Promise<DeviceView & { deviceKey: string }> {
  const b = obj(body);
  if (!KINDS.includes(String(b.kind))) throw bad('kind', `must be one of ${KINDS.join(', ')}`);
  assertId(b.branchId, 'branch');
  const conn = b.connectionType === undefined || b.connectionType === null ? null : String(b.connectionType);
  if (conn && !CONN.includes(conn)) throw bad('connectionType', `must be one of ${CONN.join(', ')}`);
  const legal = b.legalForTrade === true;
  const cert = optText(b.calibrationCert, 'calibrationCert', 100);
  const due = b.calibrationDue ? isoDate(b.calibrationDue, 'calibrationDue') : null;
  if (legal && (!cert || !due)) throw bad('legalForTrade', 'a scale used to sell by weight needs its calibration certificate and the date it is due');
  if (legal && b.kind !== 'SCALE') throw bad('legalForTrade', 'only a scale can be legal for trade');
  const key = `dk_${randomBytes(24).toString('base64url')}`;
  const r = await tx.query(
    `INSERT INTO integration.device_adapter (tenant_id, id, branch_id, kind, name, model, connection_type, counter, legal_for_trade, calibration_cert, calibration_due, key_hash, created_by)
     VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${COLS}`,
    [
      b.branchId,
      b.kind,
      text(b.name, 'name', 2, 80),
      optText(b.model, 'model', 80),
      conn,
      optText(b.counter, 'counter', 40),
      legal,
      cert,
      due,
      hashKey(key),
      tx.ctx.actorId,
    ],
  );
  await writeAudit(tx, {
    action: 'integration.device.register',
    targetType: 'device_adapter',
    targetId: r.rows[0]!.id as string,
    detail: { kind: b.kind, legalForTrade: legal },
  });
  return { ...dview(r.rows[0]!, await todayOf(tx)), deviceKey: key };
}
export async function listDevices(tx: Tx, branchId?: string): Promise<DeviceView[]> {
  if (branchId) assertId(branchId, 'branch');
  const today = await todayOf(tx);
  return (
    await tx.query(`SELECT ${COLS} FROM integration.device_adapter WHERE ($1::uuid IS NULL OR branch_id = $1) ORDER BY kind, name`, [branchId ?? null])
  ).rows.map((r) => dview(r, today));
}
/** Records a calibration (certificate and next due date). Past records are kept in the audit trail. */
export async function recordCalibration(tx: Tx, id: string, body: unknown): Promise<DeviceView> {
  assertId(id, 'device');
  const b = obj(body);
  const due = isoDate(b.calibrationDue, 'calibrationDue');
  const today = await todayOf(tx);
  if (due <= today) throw bad('calibrationDue', 'must be a future date');
  const r = await tx.query(
    `UPDATE integration.device_adapter SET calibration_cert = $2, calibration_due = $3 WHERE id = $1 AND kind = 'SCALE' RETURNING ${COLS}`,
    [id, text(b.calibrationCert, 'calibrationCert', 3, 100), due],
  );
  if (!r.rows[0]) throw notFound('scale');
  await writeAudit(tx, { action: 'integration.device.calibrate', targetType: 'device_adapter', targetId: id, detail: { cert: b.calibrationCert, due } });
  return dview(r.rows[0], today);
}
export async function setDeviceStatus(tx: Tx, id: string, to: 'ACTIVE' | 'DISABLED'): Promise<DeviceView> {
  assertId(id, 'device');
  const r = await tx.query(`UPDATE integration.device_adapter SET status = $2 WHERE id = $1 RETURNING ${COLS}`, [id, to]);
  if (!r.rows[0]) throw notFound('device');
  await writeAudit(tx, { action: `integration.device.${to.toLowerCase()}`, targetType: 'device_adapter', targetId: id });
  return dview(r.rows[0], await todayOf(tx));
}
/** The device proves itself with its key (timing-safe); the heartbeat time is kept for the health view. */
export async function authenticateDevice(tx: Tx, id: string, presentedKey: string | undefined): Promise<void> {
  assertId(id, 'device');
  const r = (await tx.query<{ key_hash: string | null; status: string }>(`SELECT key_hash, status FROM integration.device_adapter WHERE id = $1`, [id]))
    .rows[0];
  const invalid = new DomainError('DEVICE_INVALID', 'the device key is missing or wrong');
  if (!r || !r.key_hash || !presentedKey) throw invalid;
  const a = Buffer.from(r.key_hash, 'hex');
  const b = Buffer.from(hashKey(presentedKey), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw invalid;
  if (r.status !== 'ACTIVE') throw new DomainError('DEVICE_REVOKED', 'this device is switched off');
  await tx.query(`UPDATE integration.device_adapter SET last_heartbeat_at = now() WHERE id = $1`, [id]);
}

// ---- scale readings ------------------------------------------------------------------------------------------------------------------------------------------------------------
export interface ReadingView {
  id: string;
  deviceId: string;
  skuId: string | null;
  gross: string;
  tare: string;
  net: string;
  unit: string;
  qtyBase: string | null;
  stable: boolean;
  manual: boolean;
  reason: string | null;
  capturedAt: string | null;
}
export interface SkuUnitPort {
  /** The product's base unit code (KG, L, ...) lower-cased to a weight unit when it has one. */
  baseUnit(tx: Tx, skuId: string): Promise<string | null>;
}
const RCOLS = `id, device_id, sku_id, gross::text, tare::text, net::text, unit, qty_base::text, stable, manual, reason, captured_at`;
const rview = (r: Record<string, unknown>): ReadingView => ({
  id: r.id as string,
  deviceId: r.device_id as string,
  skuId: (r.sku_id as string | null) ?? null,
  gross: r.gross as string,
  tare: r.tare as string,
  net: r.net as string,
  unit: r.unit as string,
  qtyBase: (r.qty_base as string | null) ?? null,
  stable: r.stable as boolean,
  manual: r.manual as boolean,
  reason: (r.reason as string | null) ?? null,
  capturedAt: iso(r.captured_at),
});

/**
 * Takes a reading from a scale. Stable only (unless typed by hand with a reason, which needs `integration.device.manage` and is audited); a legal-for-trade scale past its calibration date
 * cannot be used; the weight is converted to the product's base unit when a product is named. The reading is a record: the billing line that uses it goes through the sales command.
 */
export async function captureWeight(tx: Tx, units: SkuUnitPort, deviceId: string, body: unknown, canOverride: boolean): Promise<ReadingView> {
  assertId(deviceId, 'device');
  const b = obj(body);
  const dev = (
    await tx.query<{ kind: string; status: string; legal_for_trade: boolean; calibration_due: string | null }>(
      `SELECT kind, status, legal_for_trade, calibration_due::text FROM integration.device_adapter WHERE id = $1`,
      [deviceId],
    )
  ).rows[0];
  if (!dev || dev.kind !== 'SCALE') throw notFound('scale');
  if (dev.status !== 'ACTIVE') throw new DomainError('DEVICE_REVOKED', 'this scale is switched off');
  if (!isUnit(b.unit)) throw bad('unit', 'must be one of mg, g, kg, t, ml, l');
  const num = (k: string, d?: string): string => {
    const v = b[k] === undefined ? d : String(b[k]);
    if (v === undefined || !/^\d{1,9}(\.\d{1,6})?$/.test(v)) throw bad(k, 'must be a number with at most six decimals');
    return v;
  };
  const manual = b.manual === true;
  if (manual && !canOverride) throw new DomainError('FORBIDDEN', 'typing a weight by hand needs integration.device.manage');
  const verdict = checkReading(
    { gross: num('gross'), tare: num('tare', '0'), unit: b.unit, stable: b.stable === true, manual, reason: typeof b.reason === 'string' ? b.reason : null },
    { legalForTrade: dev.legal_for_trade, due: dev.calibration_due },
    await todayOf(tx),
  );
  if (!verdict.ok) throw new DomainError(verdict.code, verdict.message);
  let skuId: string | null = null;
  let qtyBase: string | null = null;
  if (b.skuId !== undefined && b.skuId !== null) {
    assertId(b.skuId, 'product');
    skuId = b.skuId as string;
    const base = await units.baseUnit(tx, skuId);
    if (base === null) throw new DomainError('NOT_FOUND', 'product not found');
    const target = base.toLowerCase();
    if (!isUnit(target)) throw new DomainError('UNIT_NOT_WEIGHT', `the product is counted in ${base}, not by weight`);
    qtyBase = convert(verdict.net, b.unit as WeightUnit, target);
    if (qtyBase === null) throw new DomainError('UNIT_NOT_WEIGHT', `a weight in ${b.unit} cannot be converted to ${base}`);
  }
  const r = await tx.query(
    `INSERT INTO integration.scale_reading (tenant_id, id, device_id, sku_id, gross, tare, net, unit, qty_base, stable, manual, reason, captured_by) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${RCOLS}`,
    [
      deviceId,
      skuId,
      num('gross'),
      num('tare', '0'),
      verdict.net,
      b.unit,
      qtyBase,
      b.stable === true,
      manual,
      manual ? String(b.reason) : null,
      tx.ctx.actorId,
    ],
  );
  if (manual)
    await writeAudit(tx, {
      action: 'integration.scale.manual',
      targetType: 'scale_reading',
      targetId: r.rows[0]!.id as string,
      detail: { reason: b.reason, net: verdict.net, unit: b.unit },
    });
  return rview(r.rows[0]!);
}
export async function listReadings(tx: Tx, deviceId: string, limit = 50): Promise<ReadingView[]> {
  assertId(deviceId, 'device');
  return (
    await tx.query(`SELECT ${RCOLS} FROM integration.scale_reading WHERE device_id = $1 ORDER BY captured_at DESC, id LIMIT $2`, [
      deviceId,
      Math.min(Math.max(limit, 1), 200),
    ])
  ).rows.map(rview);
}

// ---- electronic shelf labels -------------------------------------------------------------------------------------------------------------------------------------------------
export interface LabelView {
  id: string;
  deviceId: string;
  labelCode: string;
  skuId: string;
  branchId: string;
  shownPrice: string | null;
  wantedPrice: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
}
const LCOLS = `id, device_id, label_code, sku_id, branch_id, shown_price::text, wanted_price::text, status, attempts, last_error`;
const lview = (r: Record<string, unknown>): LabelView => ({
  id: r.id as string,
  deviceId: r.device_id as string,
  labelCode: r.label_code as string,
  skuId: r.sku_id as string,
  branchId: r.branch_id as string,
  shownPrice: (r.shown_price as string | null) ?? null,
  wantedPrice: (r.wanted_price as string | null) ?? null,
  status: r.status as string,
  attempts: r.attempts as number,
  lastError: (r.last_error as string | null) ?? null,
});

export async function assignLabel(tx: Tx, deviceId: string, body: unknown): Promise<LabelView> {
  assertId(deviceId, 'device');
  const b = obj(body);
  assertId(b.skuId, 'product');
  const dev = (await tx.query<{ kind: string; branch_id: string }>(`SELECT kind, branch_id FROM integration.device_adapter WHERE id = $1`, [deviceId])).rows[0];
  if (!dev || dev.kind !== 'ESL_GATEWAY') throw notFound('label gateway');
  const r = await tx.query(
    `INSERT INTO integration.esl_label (tenant_id, id, device_id, label_code, sku_id, branch_id) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4)
     ON CONFLICT (tenant_id, device_id, label_code) DO UPDATE SET sku_id = $3, status = 'PENDING', updated_at = now() RETURNING ${LCOLS}`,
    [deviceId, text(b.labelCode, 'labelCode', 2, 60), b.skuId, dev.branch_id],
  );
  return lview(r.rows[0]!);
}
export interface PricePort {
  /** The selling price in force today for a product at a branch (M04 price resolution), or null when there is none. */
  priceOf(tx: Tx, skuId: string, branchId: string): Promise<string | null>;
}
export interface LabelPusher {
  /** Sends a price to a label and returns the price the label confirms it shows. Throws when the gateway cannot be reached or the label does not answer. */
  push(tx: Tx, label: { labelCode: string; skuId: string; deviceId: string; attempt: number }, price: string): Promise<{ confirmedPrice: string }>;
}
/**
 * One pass over a gateway's labels: read the price list, and for each label that does not already show it, push it and compare what the label confirms. A label that confirms another price
 * is MISMATCH; one that cannot be reached is FAILED (tried again next pass, up to 5 times), and both are listed for a person. Idempotent: a label already in sync is not touched.
 */
export async function syncLabels(
  tx: Tx,
  port: PricePort,
  pusher: LabelPusher,
  deviceId: string,
): Promise<{ checked: number; pushed: number; synced: number; failed: number; mismatched: number }> {
  assertId(deviceId, 'device');
  const out = { checked: 0, pushed: 0, synced: 0, failed: 0, mismatched: 0 };
  const labels = (
    await tx.query(`SELECT ${LCOLS} FROM integration.esl_label WHERE device_id = $1 AND (status <> 'SYNCED' OR true) ORDER BY label_code`, [deviceId])
  ).rows.map(lview);
  for (const l of labels) {
    out.checked++;
    const wanted = await port.priceOf(tx, l.skuId, l.branchId);
    if (wanted === null) {
      await tx.query(
        `UPDATE integration.esl_label SET status = 'FAILED', last_error = 'the product has no price in force', wanted_price = NULL, updated_at = now() WHERE id = $1`,
        [l.id],
      );
      out.failed++;
      continue;
    }
    if (labelState(l.shownPrice, wanted) === 'SYNCED') {
      if (l.status !== 'SYNCED')
        await tx.query(`UPDATE integration.esl_label SET status = 'SYNCED', wanted_price = $2, last_error = NULL, updated_at = now() WHERE id = $1`, [
          l.id,
          wanted,
        ]);
      out.synced++;
      continue;
    }
    if (l.attempts >= 5 && l.status === 'FAILED') continue; // given up until a person resets it by assigning the label again
    try {
      const c = await pusher.push(tx, { labelCode: l.labelCode, skuId: l.skuId, deviceId, attempt: l.attempts + 1 }, wanted);
      out.pushed++;
      const ok = labelState(c.confirmedPrice, wanted) === 'SYNCED';
      await tx.query(
        `UPDATE integration.esl_label SET shown_price = $2, wanted_price = $3, status = $4, attempts = $5, last_error = $6, updated_at = now() WHERE id = $1`,
        [
          l.id,
          c.confirmedPrice,
          wanted,
          ok ? 'SYNCED' : 'MISMATCH',
          ok ? 0 : l.attempts + 1,
          ok ? null : `the label shows ${c.confirmedPrice}, the price list says ${wanted}`,
        ],
      );
      if (ok) out.synced++;
      else out.mismatched++;
    } catch (e) {
      out.failed++;
      await tx.query(
        `UPDATE integration.esl_label SET wanted_price = $2, status = 'FAILED', attempts = attempts + 1, last_error = $3, updated_at = now() WHERE id = $1`,
        [l.id, wanted, (e instanceof Error ? e.message : String(e)).slice(0, 200)],
      );
    }
  }
  return out;
}
export async function listLabels(tx: Tx, f: { deviceId?: string; status?: string }): Promise<LabelView[]> {
  if (f.deviceId) assertId(f.deviceId, 'device');
  return (
    await tx.query(
      `SELECT ${LCOLS} FROM integration.esl_label WHERE ($1::uuid IS NULL OR device_id = $1) AND ($2::text IS NULL OR status = $2) ORDER BY status = 'SYNCED', label_code LIMIT 500`,
      [f.deviceId ?? null, f.status ?? null],
    )
  ).rows.map(lview);
}
