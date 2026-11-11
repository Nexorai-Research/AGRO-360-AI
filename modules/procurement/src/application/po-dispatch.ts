import type { Tx } from '#kernel';
import { audit } from './common.ts';

// UC-097 delivery. `sendOrder` records a QUEUED send (EMAIL / WHATSAPP). This job hands each one to the messaging provider through a function the composition root passes in
// (M06 may not import M14), then records the outcome on the send log: SENT with the provider's reference and delivery state, or FAILED with the reason (no contact, provider refused).
export type PoSend = (m: { channel: 'EMAIL' | 'WHATSAPP'; recipient: string; subject: string; body: string }) => Promise<{
  providerRef: string | null;
  delivery?: 'DELIVERED' | 'UNDELIVERED' | 'PENDING';
}>;

export async function dispatchQueuedPoSends(tx: Tx, send: PoSend | null, limit = 50): Promise<{ sent: number; failed: number; waiting: number }> {
  const out = { sent: 0, failed: 0, waiting: 0 };
  const rows = (
    await tx.query<{ id: string; channel: 'EMAIL' | 'WHATSAPP'; number: string | null; supplier_id: string; supplier_name: string; total: string }>(
      `SELECT l.id, l.channel, po.number, po.supplier_id, s.name AS supplier_name, po.total::text
         FROM procurement.po_send_log l JOIN procurement.purchase_order po ON po.tenant_id = l.tenant_id AND po.id = l.po_id
         JOIN procurement.supplier s ON s.tenant_id = po.tenant_id AND s.id = po.supplier_id
        WHERE l.status = 'QUEUED' AND l.channel IN ('EMAIL','WHATSAPP') ORDER BY l.sent_at, l.id LIMIT $1 FOR UPDATE OF l SKIP LOCKED`,
      [limit],
    )
  ).rows;
  if (!send) {
    out.waiting = rows.length;
    return out;
  }
  for (const r of rows) {
    const c = (
      await tx.query<{ phone: string | null; email: string | null }>(
        `SELECT phone, email FROM procurement.supplier_contact WHERE supplier_id = $1 ORDER BY is_primary DESC, created_at LIMIT 1`,
        [r.supplier_id],
      )
    ).rows[0];
    const recipient = r.channel === 'EMAIL' ? c?.email : c?.phone;
    if (!recipient) {
      await tx.query(`UPDATE procurement.po_send_log SET status = 'FAILED', detail = left(coalesce(detail || ' | ', '') || $2, 500) WHERE id = $1`, [
        r.id,
        r.channel === 'EMAIL' ? 'supplier has no e-mail address' : 'supplier has no phone number',
      ]);
      out.failed++;
      continue;
    }
    try {
      const res = await send({
        channel: r.channel,
        recipient,
        subject: `Purchase order ${r.number ?? ''}`.trim(),
        body: `Purchase order ${r.number ?? ''} for ${r.supplier_name}, total ${r.total}. Please confirm.`,
      });
      await tx.query(`UPDATE procurement.po_send_log SET status = 'SENT', provider_ref = $2, delivery_status = $3 WHERE id = $1`, [
        r.id,
        res.providerRef,
        res.delivery ?? null,
      ]);
      out.sent++;
    } catch (e) {
      await tx.query(`UPDATE procurement.po_send_log SET status = 'FAILED', detail = left(coalesce(detail || ' | ', '') || $2, 500) WHERE id = $1`, [
        r.id,
        String((e as Error).message ?? e).slice(0, 200),
      ]);
      out.failed++;
    }
  }
  if (out.sent + out.failed > 0) await audit(tx, 'procurement.order.dispatch', 'procurement.po_send_log', undefined, out);
  return out;
}
