// Franchise-scope M11 slice A API: GST return data (GSTR-1, GSTR-3B, HSN summary, snapshots), input credit and the GSTR-2B match, reverse charge and TDS / TCS. Thin adapters over #compliance: the tenant
// comes ONLY from the verified token, every route declares a permission, every mutation requires an Idempotency-Key. Return data is read through the M07 / M06 ports and passed in here, because M11 may
// not import them; the reverse-charge journal is posted here for the same reason (M11 cannot import M10).
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, UUID_RE } from '#kernel';
import type { Pool } from '#db';
import type { Tx } from '#kernel';
import { gstInwardData } from '#procurement';
import { gstOutwardData } from '#sales';
import { getCompanyProfile } from '#org';
import { taxFor } from '#catalogue';
import { ensureAccount, postJournal, reverseJournal } from '#finance';
import {
  addItcBlock,
  createRcmEntry,
  createRcmRule,
  createTdsSection,
  decideBill,
  freezeGstr1,
  freezeGstr3b,
  getRcmEntry,
  getSettings,
  getSnapshot,
  gstr1Csv,
  gstr1For,
  gstr1OfflineJson,
  gstr3bCsv,
  gstr3bFor,
  hsnFor,
  importGstr2b,
  itcRegister,
  listImports,
  listItcBlocks,
  listRcmEntries,
  listRcmRules,
  listSnapshots,
  listTdsEntries,
  listTdsSections,
  markRcmPosted,
  markRcmReversed,
  periodRange,
  previewRcm,
  reconcileGstr2b,
  removeItcBlock,
  requirePeriod,
  runTds,
  setRcmRuleActive,
  tdsReport,
  updateSettings,
  toCsv,
} from '#compliance';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const badDate = (f: string): DomainError =>
  new DomainError('VALIDATION_FAILED', `${f}: must be a date (YYYY-MM-DD)`, { errors: [{ field: f, message: 'must be a date (YYYY-MM-DD)' }] });
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const addMonths = (period: string, n: number): string => {
  const d = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

@Controller()
export class ComplianceController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private async gstin(tx: Tx): Promise<string | null> {
    try {
      return (await getCompanyProfile(tx)).gstin ?? null;
    } catch {
      return null;
    }
  }
  private async outward(tx: Tx, req: AuthedRequest, from: string, to: string) {
    return gstOutwardData(tx, { from, to, scope: this.scope(req) });
  }
  private async inward(tx: Tx, req: AuthedRequest, from: string, to: string) {
    return gstInwardData(tx, { from, to, scope: this.scope(req) });
  }
  private range(q: { from?: string | undefined; to?: string | undefined }): { from: string; to: string } {
    if (!isDate(q.from)) throw badDate('from');
    if (!isDate(q.to)) throw badDate('to');
    return { from: q.from, to: q.to };
  }
  private whole(req: AuthedRequest, what: string): void {
    if (this.scope(req).length > 0) throw new DomainError('FORBIDDEN', `${what} covers every branch; ask a user without a branch restriction`);
  }

  // ---- settings ----------------------------------------------------------------------------------------------------------------------------------
  @Get('compliance/settings') @RequirePermission('compliance.gst.view') settings(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getSettings(tx));
  }
  @Put('compliance/settings') @RequirePermission('compliance.settings.manage') putSettings(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.settings.update', (tx) => updateSettings(tx, this.clean(b), v, req.subject!.userId), { v });
  }

  // ---- UC-201 GSTR-1 ---------------------------------------------------------------------------------------------------------------------------
  @Get('gst/gstr1') @RequirePermission('compliance.gst.view') gstr1(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string }>(q, ['period']);
    return this.read(req, async (tx) => {
      const period = requirePeriod(f.period);
      const r = periodRange(period);
      return gstr1For(tx, await this.outward(tx, req, r.from, r.to), period, await this.gstin(tx));
    });
  }
  @Get('gst/gstr1/export') @RequirePermission('compliance.gst.view') gstr1Export(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string; format?: string }>(q, ['period', 'format']);
    return this.read(req, async (tx) => {
      const period = requirePeriod(f.period);
      const r = periodRange(period);
      const gstin = await this.gstin(tx);
      const g = await gstr1For(tx, await this.outward(tx, req, r.from, r.to), period, gstin);
      if (f.format === 'json')
        return {
          fileName: `GSTR1-${period}.json`,
          mimeType: 'application/json',
          content: JSON.stringify(gstr1OfflineJson(g, gstin ?? '', period), null, 2),
          warnings: g.warnings,
        };
      if (f.format !== undefined && f.format !== 'csv')
        throw new DomainError('VALIDATION_FAILED', 'format: must be csv or json', { errors: [{ field: 'format', message: 'must be csv or json' }] });
      return { fileName: `GSTR1-${period}.csv`, mimeType: 'text/csv', content: gstr1Csv(g, period), warnings: g.warnings };
    });
  }
  @Post('gst/gstr1/snapshot') @HttpCode(201) @RequirePermission('compliance.gst.snapshot') snapGstr1(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.gstr1.snapshot', async (tx) => {
      const b = obj(body);
      const period = requirePeriod(b.period);
      const r = periodRange(period);
      return freezeGstr1(tx, await this.outward(tx, req, r.from, r.to), period, {
        gstin: await this.gstin(tx),
        note: typeof b.note === 'string' ? b.note : null,
        acknowledgeWarnings: b.acknowledgeWarnings === true,
        ...(req.subject!.userId ? { userId: req.subject!.userId } : {}),
      });
    });
  }

  // ---- UC-202 GSTR-3B ---------------------------------------------------------------------------------------------------------------------------
  @Get('gst/gstr3b') @RequirePermission('compliance.gst.view') gstr3b(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string; format?: string }>(q, ['period', 'format']);
    return this.read(req, async (tx) => {
      const period = requirePeriod(f.period);
      const r = periodRange(period);
      const g = await gstr3bFor(tx, await this.outward(tx, req, r.from, r.to), await this.inward(tx, req, r.from, r.to), period, await this.gstin(tx));
      if (f.format === 'csv') return { fileName: `GSTR3B-${period}.csv`, mimeType: 'text/csv', content: gstr3bCsv(g, period) };
      return g;
    });
  }
  @Post('gst/gstr3b/snapshot') @RequirePermission('compliance.gst.snapshot') snapGstr3b(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.gstr3b.snapshot', async (tx) => {
      const b = obj(body);
      const period = requirePeriod(b.period);
      const r = periodRange(period);
      return freezeGstr3b(tx, await this.outward(tx, req, r.from, r.to), await this.inward(tx, req, r.from, r.to), period, {
        gstin: await this.gstin(tx),
        note: typeof b.note === 'string' ? b.note : null,
        ...(req.subject!.userId ? { userId: req.subject!.userId } : {}),
      });
    });
  }
  @Get('gst/snapshots') @RequirePermission('compliance.gst.view') snapshots(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ returnType?: string; period?: string }>(q, ['returnType', 'period']);
    return this.read(req, async (tx) => ({
      items: await listSnapshots(tx, { ...(f.returnType ? { returnType: f.returnType.toUpperCase() } : {}), ...(f.period ? { period: f.period } : {}) }),
    }));
  }
  @Get('gst/snapshots/:id') @RequirePermission('compliance.gst.view') snapshot(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSnapshot(tx, id));
  }

  // ---- UC-203 HSN summary -------------------------------------------------------------------------------------------------------------------
  @Get('gst/hsn-summary') @RequirePermission('compliance.gst.view') hsn(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; format?: string }>(q, ['from', 'to', 'format']);
    return this.read(req, async (tx) => {
      const r = this.range(f);
      const h = await hsnFor(tx, await this.outward(tx, req, r.from, r.to));
      if (f.format === 'csv')
        return {
          fileName: `HSN-${r.from}-${r.to}.csv`,
          mimeType: 'text/csv',
          content: toCsv([
            ['HSN', 'UQC', 'Description', 'Rate', 'Quantity', 'Taxable', 'IGST', 'CGST', 'SGST', 'Value'],
            ...h.rows.map((x) => [x.hsn, x.uqc, x.description, x.rate, x.qty, x.taxable, x.igst, x.cgst, x.sgst, x.value]),
          ]),
        };
      return h;
    });
  }

  // ---- UC-204 ITC ----------------------------------------------------------------------------------------------------------------------------------
  @Get('gst/itc-register') @RequirePermission('compliance.gst.view') itc(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string }>(q, ['period']);
    return this.read(req, async (tx) => {
      const period = requirePeriod(f.period);
      const r = periodRange(period);
      return { period, ...(await itcRegister(tx, (await this.inward(tx, req, r.from, r.to)).bills)) };
    });
  }
  @Post('gst/gstr2b/import') @RequirePermission('compliance.itc.manage') import2b(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.gstr2b.import', (tx) => importGstr2b(tx, body, req.subject!.userId));
  }
  @Get('gst/gstr2b/imports') @RequirePermission('compliance.gst.view') imports(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listImports(tx) }));
  }
  @Get('gst/itc-reconciliation') @RequirePermission('compliance.gst.view') itcRec(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string }>(q, ['period']);
    return this.read(req, async (tx) => {
      const period = requirePeriod(f.period);
      const r = periodRange(period);
      // bills of the month and the two months before it, so a late-reported invoice still matches
      const win = await this.inward(tx, req, `${addMonths(period, -2)}-01`, r.to);
      const inMonth = new Set(win.bills.filter((b) => b.date >= r.from).map((b) => b.id));
      return reconcileGstr2b(tx, period, win.bills, inMonth);
    });
  }
  @Get('gst/itc-blocks') @RequirePermission('compliance.gst.view') blocks(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listItcBlocks(tx) }));
  }
  @Post('gst/itc-blocks') @RequirePermission('compliance.itc.manage') postBlock(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.itc_block.add', (tx) => addItcBlock(tx, body, req.subject!.userId));
  }
  @Post('gst/itc-blocks/:id/remove') @HttpCode(200) @RequirePermission('compliance.itc.manage') delBlock(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.itc_block.remove', (tx) => removeItcBlock(tx, id), { id });
  }
  @Post('gst/bills/:id/itc-decision') @HttpCode(200) @RequirePermission('compliance.itc.manage') decision(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.itc_decision.set', (tx) => decideBill(tx, id, body, req.subject!.userId), { id });
  }

  // ---- UC-205 reverse charge --------------------------------------------------------------------------------------------------------------------
  @Get('rcm/rules') @RequirePermission('compliance.gst.view') rules(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listRcmRules(tx) }));
  }
  @Post('rcm/rules') @RequirePermission('compliance.rcm.manage') postRule(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.rcm_rule.create', (tx) => createRcmRule(tx, body, req.subject!.userId));
  }
  @Patch('rcm/rules/:id') @RequirePermission('compliance.rcm.manage') patchRule(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(
      req,
      res,
      'compliance.rcm_rule.toggle',
      (tx) => {
        const b = obj(body);
        if (typeof b.active !== 'boolean')
          throw new DomainError('VALIDATION_FAILED', 'active: must be true or false', { errors: [{ field: 'active', message: 'must be true or false' }] });
        return setRcmRuleActive(tx, id, b.active);
      },
      { id },
    );
  }
  @Get('rcm/entries') @RequirePermission('compliance.gst.view') entries(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; status?: string }>(q, ['from', 'to', 'status']);
    return this.read(req, async (tx) => ({
      items: await listRcmEntries(tx, {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
      }),
    }));
  }
  /** One bill by id, through the M06 port (the bill's own date narrows the read). */
  private async billById(tx: Tx, req: AuthedRequest, billId: string) {
    if (!UUID_RE.test(billId)) throw new DomainError('NOT_FOUND', 'purchase bill not found');
    const d = await tx.query<{ d: string }>(
      `SELECT to_char(invoice_date,'YYYY-MM-DD') AS d FROM procurement.purchase_bill WHERE id = $1 AND status = 'POSTED'`,
      [billId],
    );
    if (!d.rows[0]) throw new DomainError('NOT_FOUND', 'purchase bill not found');
    const bill = (await this.inward(tx, req, d.rows[0].d, d.rows[0].d)).bills.find((b) => b.id === billId);
    if (!bill) throw new DomainError('NOT_FOUND', 'purchase bill not found');
    return bill;
  }
  private async rates(tx: Tx, bill: { date: string; lines: { skuId: string }[] }): Promise<Map<string, string>> {
    const m = new Map<string, string>();
    for (const l of bill.lines)
      if (!m.has(l.skuId)) {
        try {
          m.set(l.skuId, (await taxFor(tx, l.skuId, bill.date)).ratePct);
        } catch {
          /* no rate: previewRcm reports it */
        }
      }
    return m;
  }
  @Get('rcm/bills/:billId/preview') @RequirePermission('compliance.gst.view') rcmPreview(@Req() req: AuthedRequest, @Param('billId') billId: string) {
    return this.read(req, async (tx) => {
      const bill = await this.billById(tx, req, billId);
      return previewRcm(tx, bill, await this.rates(tx, bill));
    });
  }
  @Post('rcm/bills/:billId') @RequirePermission('compliance.rcm.manage') postRcm(
    @Req() req: AuthedRequest,
    @Param('billId') billId: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(
      req,
      res,
      'compliance.rcm.create',
      async (tx) => {
        const bill = await this.billById(tx, req, billId);
        const e = await createRcmEntry(tx, bill, await this.rates(tx, bill), req.subject!.userId);
        const tax = Number(e.cgst) + Number(e.sgst) + Number(e.igst);
        let journalId: string | null = null;
        if (e.itcClaimable && tax > 0) {
          const input = await ensureAccount(tx, '1300');
          const payable = await ensureAccount(tx, '2250');
          const amt = (Number(e.cgst) + Number(e.sgst) + Number(e.igst)).toFixed(2);
          journalId = (
            await postJournal(tx, {
              journalDate: e.entryDate,
              sourceType: 'compliance.rcm',
              sourceId: e.id,
              purpose: 'RCM',
              narration: `Reverse charge ${e.selfInvoiceNo}`,
              lines: [
                { accountId: input, debit: amt, branchId: bill.branchId },
                { accountId: payable, credit: amt, branchId: bill.branchId },
              ],
            })
          ).journalId;
        }
        return markRcmPosted(tx, e.id, journalId);
      },
      { billId },
    );
  }
  @Post('rcm/entries/:id/reverse') @HttpCode(200) @RequirePermission('compliance.rcm.manage') reverseRcm(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(
      req,
      res,
      'compliance.rcm.reverse',
      async (tx) => {
        const e = await getRcmEntry(tx, id);
        if (e.journalId)
          await reverseJournal(tx, { sourceType: 'compliance.rcm', sourceId: e.id, purpose: 'RCM', reversePurpose: 'RCM_REVERSE', journalDate: e.entryDate });
        return markRcmReversed(tx, id);
      },
      { id },
    );
  }

  // ---- UC-206 TDS / TCS -------------------------------------------------------------------------------------------------------------------------
  @Get('tax/tds-config') @RequirePermission('compliance.gst.view') tdsConfig(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listTdsSections(tx) }));
  }
  @Put('tax/tds-config') @RequirePermission('compliance.tds.manage') putTds(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.tds_section.create', (tx) => createTdsSection(tx, body, req.subject!.userId));
  }
  @Post('tax/tds/run') @HttpCode(200) @RequirePermission('compliance.tds.manage') tdsRun(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.tds.run', async (tx) => {
      this.whole(req, 'TDS / TCS');
      const b = obj(body);
      const r = this.range({ from: b.from as string | undefined, to: b.to as string | undefined });
      return runTds(tx, await this.inward(tx, req, r.from, r.to), await this.outward(tx, req, r.from, r.to), req.subject!.userId);
    });
  }
  @Get('tax/tds/entries') @RequirePermission('compliance.gst.view') tdsEntries(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; partyId?: string }>(q, ['from', 'to', 'partyId']);
    return this.read(req, async (tx) => ({
      items: await listTdsEntries(tx, {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.partyId && UUID_RE.test(f.partyId) ? { partyId: f.partyId } : {}),
      }),
    }));
  }
  @Get('reports/tds') @RequirePermission('compliance.gst.view') tdsRep(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; kind?: string }>(q, ['from', 'to', 'kind']);
    return this.read(req, (tx) => {
      const r = this.range(f);
      return tdsReport(tx, { ...r, ...(f.kind ? { kind: f.kind.toUpperCase() } : {}) });
    });
  }
}

// SLICE B controller (restricted ingredients, registrations, documents, rules, recalls, ...) is registered next to this one in app.ts.
