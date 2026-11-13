// The adapters and ports of M16 slice 3 that need other modules. Decorator-free so tests can use them. Each adapter is a thin wrapper over the owning module's own function; none of them
// holds a secret or talks to the outside world unless its manifest says so (only the sandbox payment gateway and label gateway do, and they are in-process simulators).
import { withTenant } from '#kernel';
import type { Pool, Tx } from '#kernel';
import { NO_EXTRA_ACCESS, draftPriceChange, listAllProducts, priceFor, updateProduct } from '#catalogue';
import type { CatalogueDeps } from '#catalogue';
import { runExport } from '#finance';
import { getCompanyProfile, listPaymentModes } from '#org';
import { commitCustomerImport, validateCustomerImport } from '#customer';
import { commitImport as commitProductImport, validateImport as validateProductImport } from '#catalogue';
import { createReceipt } from '#credit';
import { createTask, executeWithPolicy, sandboxProvider, stageFeed } from '#integration';
import type {
  AdapterRegistry,
  CataloguePort,
  ConnectorAdapter,
  FeedApplier,
  ImportEntity,
  LabelPusher,
  PaymentDeps,
  PricePort,
  SkuUnitPort,
} from '#integration';

/** One sandbox provider per process: it plays both the payment gateway and the label gateway, and remembers what it processed by reference, like a real idempotent provider. */
export function buildAdapters(pool: Pool, catalogue: CataloguePort): { registry: AdapterRegistry; sandbox: ReturnType<typeof sandboxProvider> } {
  const sandbox = sandboxProvider();
  const ctxOf = (tenantId: string) => ({ tenantId, actorId: null, correlationId: 'connector' });
  const tally: ConnectorAdapter = {
    async call(_op, input, ctx) {
      const r = await withTenant(pool, ctxOf(ctx.tenantId), (tx) => runExport(tx, { ...input, format: 'TALLY' }));
      return r;
    },
  };
  const csv: ConnectorAdapter = {
    async call(_op, input, ctx) {
      return withTenant(pool, ctxOf(ctx.tenantId), (tx) => runExport(tx, { ...input, format: 'GENERIC' }));
    },
  };
  // a GST hand-off and a government portal both become a task for a person with a checklist; the file itself is the existing GSTR-1 / GSTR-3B export
  const task = (portal: string, checklist: (i: Record<string, unknown>) => string[], title: (i: Record<string, unknown>) => string): ConnectorAdapter => ({
    async call(_op, input, ctx) {
      const t = await withTenant(pool, ctxOf(ctx.tenantId), (tx) =>
        createTask(tx, {
          portal,
          title: title(input),
          payload: input,
          checklist: checklist(input),
          dueOn: typeof input.dueOn === 'string' ? input.dueOn : undefined,
        }),
      );
      return { taskId: t.id, status: t.status };
    },
  });
  const gst = (form: 'GSTR-1' | 'GSTR-3B'): ConnectorAdapter =>
    task(
      'GST',
      (i) => [
        `Download the ${form} file for ${String(i.period)} from the GST export (Reports > GST)`,
        'Import it into the GST offline tool or your GST software',
        'Check the totals against the books and file',
        'Enter the acknowledgement number as evidence',
      ],
      (i) => `File ${form} for ${String(i.period)}`,
    );
  const feed: ConnectorAdapter = {
    async call(_op, input, ctx) {
      return withTenant(pool, ctxOf(ctx.tenantId), (tx) => stageFeed(tx, catalogue, input));
    },
  };
  const registry = new Map<string, ConnectorAdapter>([
    ['sandbox-pay', sandbox.adapter],
    ['esl-sandbox', sandbox.adapter],
    ['tally-export', tally],
    ['csv-export', csv],
    ['gst-offline-json', { call: (op, input, ctx) => (op === 'buildGstr3b' ? gst('GSTR-3B') : gst('GSTR-1')).call(op, input, ctx) }],
    [
      'gov-assisted',
      task(
        String('Government portal'),
        (i) =>
          Array.isArray(i.checklist) ? i.checklist.map(String) : ['Complete the submission on the portal', 'Enter the acknowledgement number as evidence'],
        (i) => String(i.title ?? 'Portal submission'),
      ),
    ],
    ['catalogue-feed', feed],
  ]);
  return { registry, sandbox };
}

/** What the feed staging reads from the catalogue (M04). */
export const cataloguePort: CataloguePort = {
  async products(tx: Tx) {
    const r = await listAllProducts(tx, { status: 'ALL' }, NO_EXTRA_ACCESS, 20_000);
    return r.map((p) => ({ id: p.id, code: p.code, name: p.name, localName: p.localName, barcodes: p.primaryBarcode ? [p.primaryBarcode] : [] }));
  },
  async current(tx: Tx, skuId: string) {
    const r = await priceFor(tx, { skuId }).catch(() => null);
    return { mrp: r?.mrp ?? null, hsn: null };
  },
};

/** Applies an approved feed line: a name change goes through the normal product update; a price becomes a draft price list line; everything else is left for a person. */
export function feedApplier(deps: CatalogueDeps): FeedApplier {
  return {
    async apply(tx, item) {
      const applied: string[] = [];
      const manual: string[] = [];
      if (!item.skuId) return { applied, manual: ['new product: create it from the catalogue screen'] };
      const patch: Record<string, unknown> = {};
      if (item.diff.name) patch.name = String(item.diff.name.to);
      if (item.diff.localName) patch.localName = String(item.diff.localName.to);
      if (Object.keys(patch).length) {
        const v = (await tx.query<{ version: number }>(`SELECT version FROM catalogue.sku WHERE id = $1`, [item.skuId])).rows[0]!.version;
        await updateProduct(tx, deps, item.skuId, patch, v, NO_EXTRA_ACCESS);
        applied.push(...Object.keys(patch));
      }
      if (item.kind === 'PRICE' && item.payload.price) {
        await draftPriceChange(tx, {
          skuId: item.skuId,
          price: item.payload.price,
          categoryId: null,
          sourceListId: null,
          kind: 'RETAIL',
          name: `Feed ${item.payload.externalRef}`,
          note: 'proposed by a catalogue feed',
          key: `feed-${item.id}`,
        });
        applied.push('price (draft price list)');
      }
      for (const f of ['hsn', 'ingredient', 'registrationNo', 'mrp'])
        if (item.diff[f]) manual.push(`${f}: apply it from the product or tax screen after review`);
      return { applied, manual };
    },
  };
}

export const unitPort: SkuUnitPort = {
  async baseUnit(tx, skuId) {
    const r = await tx.query<{ code: string }>(
      `SELECT u.code FROM catalogue.sku s JOIN catalogue.uom u ON u.tenant_id = s.tenant_id AND u.id = s.base_uom_id WHERE s.id = $1`,
      [skuId],
    );
    return r.rows[0]?.code ?? null;
  },
};
export const pricePort: PricePort = {
  async priceOf(tx, skuId, branchId) {
    try {
      return (await priceFor(tx, { skuId, branchId })).price;
    } catch {
      return null;
    }
  },
};
/** The label gateway in this build is the sandbox one: it confirms the price it was sent (or a different one, when told to misbehave). */
export function labelPusher(sandbox: ReturnType<typeof sandboxProvider>): LabelPusher {
  return {
    async push(_tx, label, price) {
      const out = await executeWithPolicy(
        sandbox.adapter,
        'pushPrice',
        { price },
        {
          providerRef: `esl-${label.deviceId}-${label.labelCode}-${price}`,
          config: {},
          credentialRef: null,
          environment: 'SANDBOX',
          timeoutMs: 5000,
          tenantId: 'sandbox',
        },
        { maxAttempts: 3, sleep: async () => undefined },
      );
      if (out.status !== 'SUCCEEDED') throw new Error(out.message);
      return { confirmedPrice: String((out.result as { shownPrice?: unknown }).shownPrice ?? '') };
    },
  };
}

export function paymentDeps(onCaptured?: PaymentDeps['onCaptured']): PaymentDeps {
  return {
    async upi(tx) {
      const modes = await listPaymentModes(tx);
      const m = modes.find((x) => x.code === 'UPI' && x.enabled && x.upiVpa);
      if (!m) return null;
      const c = await getCompanyProfile(tx).catch(() => null);
      return {
        vpa: m.upiVpa!,
        payeeName: (c as { tradeName?: string; legalName?: string } | null)?.tradeName ?? (c as { legalName?: string } | null)?.legalName ?? 'Merchant',
      };
    },
    ...(onCaptured ? { onCaptured } : {}),
  };
}

/** The importers the wizard can drive: each is the owning module's own validate and commit. */
export function importEntities(deps: CatalogueDeps): ImportEntity[] {
  return [
    {
      key: 'products',
      title: 'Products',
      after: [],
      permission: 'product.import',
      async validate(tx, body) {
        const s = await validateProductImport(tx, body, NO_EXTRA_ACCESS);
        return {
          jobRef: s.jobId,
          summary: { total: (s as unknown as { total?: number }).total ?? null },
          errors: (s as unknown as { errors?: number }).errors ?? 0,
        };
      },
      async commit(tx, jobRef, body) {
        return commitProductImport(tx, deps, jobRef, body, NO_EXTRA_ACCESS) as unknown as Record<string, unknown>;
      },
    },
    {
      key: 'customers',
      title: 'Customers and farmers',
      after: [],
      permission: 'customer.import',
      async validate(tx, body) {
        const s = await validateCustomerImport(tx, body, null);
        return {
          jobRef: s.jobId,
          summary: { total: (s as unknown as { total?: number }).total ?? null },
          errors: (s as unknown as { errors?: number }).errors ?? 0,
        };
      },
      async commit(tx, jobRef, body) {
        return commitCustomerImport(tx, jobRef, body, {
          post: async () => {
            throw new Error('opening dues are not imported through the wizard');
          },
        }) as unknown as Record<string, unknown>;
      },
    },
  ];
}

/**
 * A captured payment of customer dues becomes a receipt in the customer's account (M09), in the same transaction, with the payment reference on it. If the receipt cannot be posted (the UPI
 * mode is not enabled, the day is closed) the capture still stands, because the money has arrived: the reason is written on the payment for a person, who posts the receipt by hand.
 * A payment for an invoice (INVOICE) or an advance is not turned into a receipt here: the sale's own tender or the advance flow records it.
 */
export const receiptOnCapture: NonNullable<PaymentDeps['onCaptured']> = async (tx, i) => {
  if (i.purpose !== 'CUSTOMER_DUES' || !i.customerId || !i.branchId || !i.capturedAmount) return;
  await tx.query('SAVEPOINT receipt_on_capture');
  try {
    const today = (await tx.query<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`)).rows[0]!.d;
    await createReceipt(tx, {
      customerId: i.customerId,
      branchId: i.branchId,
      receiptDate: today,
      modeCode: i.method === 'UPI_QR_MANUAL' || i.method === 'UPI' ? 'UPI' : i.method === 'NETBANKING' ? 'BANK_TRANSFER' : i.method,
      amount: i.capturedAmount,
      reference: i.reference,
    });
    await tx.query('RELEASE SAVEPOINT receipt_on_capture');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT receipt_on_capture');
    await tx.query(`UPDATE integration.payment_intent SET failure_reason = $2 WHERE id = $1`, [
      i.id,
      `receipt not posted: ${(e instanceof Error ? e.message : String(e)).replace(/^[A-Z_]+: /, '').slice(0, 150)}`,
    ]);
  }
};
