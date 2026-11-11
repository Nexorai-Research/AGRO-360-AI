import type { Tx } from '#kernel';
import { getCustomer } from './customers.ts';

// UC-145 Customer 360: the customer's open sales orders and open quotations. M08 may not import M07 (module DAG), so the documents come through a port the API layer wires from the
// sales public exports. Without the port the section is empty and says so (`available: false`) rather than showing a false zero.

export interface OpenDocument {
  id: string;
  kind: 'QUOTATION' | 'ORDER';
  number: string;
  status: string;
  total: string;
  validUntil: string | null;
  expectedDate: string | null;
  expired: boolean;
}
export interface OpenDocumentsPort {
  /** Documents of one customer in the caller's branch scope; the port may return any status, this module keeps only the open ones. */
  list(tx: Tx, kind: 'QUOTATION' | 'ORDER', customerId: string): Promise<OpenDocument[]>;
}
export interface OpenDocumentsView {
  available: boolean;
  orders: OpenDocument[];
  quotations: OpenDocument[];
  /** Sum of open orders (what the customer has booked and not yet taken), as text. */
  openOrderValue: string;
}
/** Open = an order not yet converted or cancelled, or a quotation still being decided (draft, sent, accepted) and not past its validity. */
const OPEN_ORDER = new Set(['OPEN']);
const OPEN_QUOTE = new Set(['DRAFT', 'SENT', 'ACCEPTED']);

export async function customerOpenDocuments(tx: Tx, customerId: string, port?: OpenDocumentsPort): Promise<OpenDocumentsView> {
  await getCustomer(tx, customerId); // 404 when the customer is not this franchise's
  if (!port) return { available: false, orders: [], quotations: [], openOrderValue: '0.00' };
  const orders = (await port.list(tx, 'ORDER', customerId)).filter((d) => OPEN_ORDER.has(d.status));
  const quotations = (await port.list(tx, 'QUOTATION', customerId)).filter((d) => OPEN_QUOTE.has(d.status) && !d.expired);
  let cents = 0n;
  for (const o of orders) {
    const [i, f = ''] = o.total.split('.');
    cents += BigInt(i!) * 100n + BigInt((f + '00').slice(0, 2));
  }
  const s = cents.toString().padStart(3, '0');
  return { available: true, orders, quotations, openOrderValue: `${s.slice(0, -2)}.${s.slice(-2)}` };
}
