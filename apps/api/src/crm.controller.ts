// Franchise-scope M08 CRM API: interactions and tasks, complaints, KYC documents, groups, households, applications, service cases and expert bookings
// (UC-146, 149..152, 336, 340, 342..344, 348). Thin adapters over #customer; purchase facts come from #sales and #catalogue (M08 never reads their tables); every route declares
// a permission, every mutation requires an Idempotency-Key, and a record of another franchise answers 404.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, UUID_RE, dec, toFixed, withTenant } from '#kernel';
import type { Pool } from '#db';
import { customerPurchaseFacts, customerPurchases } from '#sales';
import { skuBasics } from '#catalogue';
import { customerOutstanding } from '#credit';
import {
  addContact,
  applicationsByBatch,
  assignComplaint,
  bookingsNeedingReminder,
  cancelBooking,
  cancelSlot,
  changeGroupMembers,
  commentComplaint,
  complaintPhoto,
  complaintTrends,
  completeBooking,
  completeTask,
  confirmBooking,
  createApplication,
  createBooking,
  createCase,
  createComplaint,
  createGroup,
  createHousehold,
  createInteraction,
  correctInteraction,
  voidInteraction,
  createServiceType,
  customerAliases,
  createSlots,
  dissolveGroup,
  downloadKyc,
  escalateBreachedComplaints,
  getApplication,
  getBooking,
  getComplaint,
  getGroup,
  getHousehold,
  getSlaPolicy,
  hasConsent,
  householdMemberIds,
  householdOf,
  interactionPhoto,
  kycAccessLog,
  listApplications,
  listBookings,
  listCases,
  listComplaints,
  listContacts,
  listGroups,
  listInteractions,
  listKyc,
  listServiceTypes,
  listSlots,
  listTasks,
  logKycAccess,
  markBookingsReminded,
  raiseSupplierClaim,
  rateComplaint,
  reassignTask,
  removeContact,
  removeFromHousehold,
  removeKyc,
  updateKyc,
  rescheduleBooking,
  setSlaPolicy,
  transitionComplaint,
  updateCase,
  voidCase,
  updateGroup,
  updateHousehold,
  updateServiceType,
  uploadKyc,
  verifyApplication,
} from '#customer';
import { allocateToMembers, getGroupShares, listGroupAllocations, setGroupShares } from '#customer';
import type { ApplicationFacts, KycCipher, PurchaseFacts } from '#customer';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { scopeOf } from './territory-scope.ts';
import { CrmBase } from './agri.controller.ts';
import { KYC_CIPHER, PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
type TxOf = Parameters<Parameters<typeof withTenant>[2]>[0];
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** A uuid field of a body, validated here because the purchase lookup runs before the module parses the body. */
function idField(b: Record<string, unknown>, k: string): string | null {
  const v = b[k];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw bad(k, 'must be an id (uuid)');
  return v.toLowerCase();
}

@Controller()
export class CrmController extends CrmBase {
  private readonly cipher: KycCipher | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(KYC_CIPHER) cipher: KycCipher | null) {
    super(pool);
    this.cipher = cipher;
  }
  /** The directory id of the caller (what assignments and follow-up tasks refer to). */
  private me(req: AuthedRequest): string | null {
    return req.subject!.directoryUserId ?? null;
  }
  private who(req: AuthedRequest): { userId: string | null } {
    return { userId: this.me(req) };
  }

  // ---- UC-149 interactions and follow-up tasks ------------------------------------------------------------------------------------------------------
  @Get('customers/:id/interactions') @RequirePermission('customer.view') interactions(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listInteractions(tx, id, { showGeo: this.has(req, 'customer.interaction') }) }));
  }
  @Post('customers/:id/interactions') @RequirePermission('customer.interaction') postInteraction(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.interaction.create', (tx) => createInteraction(tx, id, body, this.who(req)), { id });
  }
  @Patch('customers/:id/interactions/:iid') @RequirePermission('customer.interaction') patchInteraction(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('iid') iid: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.interaction.correct', (tx) => correctInteraction(tx, id, iid, body, this.who(req)), { id, iid });
  }
  @Post('customers/:id/interactions/:iid/void') @HttpCode(200) @RequirePermission('customer.interaction') voidInteractionRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('iid') iid: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.interaction.void', (tx) => voidInteraction(tx, id, iid, body, this.who(req)), { id, iid });
  }
  @Get('customers/:id/interactions/:iid/photos/:pid') @RequirePermission('customer.interaction') interactionPhotoContent(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('iid') iid: string,
    @Param('pid') pid: string,
  ) {
    return this.read(req, (tx) => interactionPhoto(tx, id, iid, pid));
  }
  /** Follow-up tasks. `assignee=me` lists the caller's own. */
  @Get('crm/tasks') @RequirePermission('customer.interaction') tasks(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ assignee?: string; status?: string; customerId?: string; dueBefore?: string }>(q, [
      'assignee',
      'status',
      'customerId',
      'dueBefore',
    ]);
    const assignee = f.assignee === 'me' ? (this.me(req) ?? undefined) : f.assignee;
    return this.read(req, async (tx) => ({
      items: await listTasks(tx, {
        ...(assignee ? { assigneeUserId: assignee } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(f.dueBefore ? { dueBefore: f.dueBefore } : {}),
        ...scopeOf(req.subject!),
      }),
    }));
  }
  @Post('crm/tasks/:id/done') @HttpCode(200) @RequirePermission('customer.interaction') taskDone(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.task.done', (tx) => completeTask(tx, id, body, 'DONE'), { id });
  }
  @Post('crm/tasks/:id/cancel') @HttpCode(200) @RequirePermission('customer.interaction') taskCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.task.cancel', (tx) => completeTask(tx, id, body, 'CANCELLED'), { id });
  }
  @Put('crm/tasks/:id/assignee') @RequirePermission('customer.interaction') taskAssign(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.task.assign', (tx) => reassignTask(tx, id, String(b.assigneeUserId ?? ''), v), { id, v });
  }

  // ---- UC-150 / 151 / 344 complaints ---------------------------------------------------------------------------------------------------------------------
  @Post('complaints') @RequirePermission('customer.complaint') postComplaint(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const customerId = idField(b, 'customerId');
    const refs = { invoiceId: idField(b, 'invoiceId'), skuId: idField(b, 'skuId'), batchId: idField(b, 'batchId'), batchNo: str(b.batchNo) };
    res.status(201);
    // the batch / invoice named must be among THIS customer's purchases (UC-150 rule); the lookup and the insert share one transaction
    return this.write(req, res, 'customer.complaint.create', async (tx) => {
      const named = refs.invoiceId || refs.skuId || refs.batchId || refs.batchNo;
      const found = named && customerId ? await customerPurchaseFacts(tx, await this.aliases(tx, customerId), refs) : null;
      const facts: PurchaseFacts | null = found
        ? { invoiceId: found.invoiceId, invoiceNumber: found.invoiceNumber, skuId: found.skuId, batchId: found.batchId, batchNo: found.batchNo }
        : null;
      return createComplaint(tx, body, facts);
    });
  }
  /** The customer ids whose purchases count as this customer's (the customer itself plus anything merged into it, UC-154). */
  protected aliases(tx: TxOf, customerId: string): Promise<string[]> {
    return customerAliases(tx, customerId);
  }
  @Get('complaints') @RequirePermission('customer.view') complaints(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{
      customerId?: string;
      status?: string;
      severity?: string;
      category?: string;
      assignee?: string;
      batch?: string;
      q?: string;
      overdue?: string;
      open?: string;
      limit?: string;
    }>(q, ['customerId', 'status', 'severity', 'category', 'assignee', 'batch', 'q', 'overdue', 'open', 'limit']);
    const assignee = f.assignee === 'me' ? (this.me(req) ?? undefined) : f.assignee;
    return this.read(req, async (tx) => ({
      items: await listComplaints(tx, {
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.severity ? { severity: f.severity } : {}),
        ...(f.category ? { category: f.category } : {}),
        ...(assignee ? { assigneeUserId: assignee } : {}),
        ...(f.batch ? { batch: f.batch } : {}),
        ...(f.q ? { q: f.q } : {}),
        ...(f.overdue === 'true' ? { overdue: true } : {}),
        ...(f.open === 'true' ? { open: true } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
        ...scopeOf(req.subject!),
      }),
    }));
  }
  @Get('complaints/:id') @RequirePermission('customer.view') complaint(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getComplaint(tx, id));
  }
  @Get('complaints/:id/photos/:pid') @RequirePermission('customer.view') complaintPhotoContent(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('pid') pid: string,
  ) {
    return this.read(req, (tx) => complaintPhoto(tx, id, pid));
  }
  @Post('complaints/:id/transition') @HttpCode(200) @RequirePermission('customer.complaint.resolve') complaintTransition(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const raw = req.headers['if-match'] ?? b.expectedVersion;
    const v = raw === undefined ? undefined : this.version(req, b);
    return this.write(req, res, 'customer.complaint.transition', (tx) => transitionComplaint(tx, id, this.clean(b), v), { id });
  }
  @Post('complaints/:id/comments') @RequirePermission('customer.complaint.resolve') complaintComment(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.complaint.comment', (tx) => commentComplaint(tx, id, body), { id });
  }
  @Post('complaints/:id/assign') @HttpCode(200) @RequirePermission('customer.complaint.resolve') complaintAssign(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.complaint.assign', (tx) => assignComplaint(tx, id, body), { id });
  }
  @Post('complaints/:id/claim') @HttpCode(200) @RequirePermission('customer.complaint.resolve') complaintClaim(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.complaint.claim', (tx) => raiseSupplierClaim(tx, id, body), { id });
  }
  @Post('complaints/:id/rating') @HttpCode(200) @RequirePermission('customer.complaint') complaintRating(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.complaint.rating', (tx) => rateComplaint(tx, id, body), { id });
  }
  @Get('crm/complaints/trends') @RequirePermission('customer.complaint.resolve') trends(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    for (const k of ['from', 'to'] as const) if (f[k] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(f[k]!)) throw bad(k, 'must be a date (YYYY-MM-DD)');
    return this.read(req, (tx) => complaintTrends(tx, f));
  }
  /** The SLA job (also run on a schedule by the worker): open complaints past their deadline are escalated to the owner once. */
  @Post('crm/complaints/sla-sweep') @HttpCode(200) @RequirePermission('customer.complaint.resolve') slaSweep(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.complaint.sla_sweep', (tx) => escalateBreachedComplaints(tx));
  }
  @Get('crm/sla-policy') @RequirePermission('customer.view') slaPolicy(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getSlaPolicy(tx));
  }
  @Put('crm/sla-policy') @RequirePermission('customer.category.manage') putSla(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.sla.update', (tx) => setSlaPolicy(tx, body));
  }

  // ---- UC-146 KYC documents --------------------------------------------------------------------------------------------------------------------------------
  /** A refused attempt is logged in its own transaction, because the one that refuses is rolled back. */
  private async deny(req: AuthedRequest, customerId: string): Promise<never> {
    if (UUID_RE.test(customerId)) await withTenant(this.pool, this.ctx(req), (tx) => logKycAccess(tx, customerId, null, 'DENIED')).catch(() => undefined);
    throw new DomainError('FORBIDDEN', 'viewing KYC documents needs customer.kyc.view');
  }
  @Get('customers/:id/documents') @RequirePermission('customer.view') async kyc(@Req() req: AuthedRequest, @Param('id') id: string) {
    if (!this.has(req, 'customer.kyc.view')) return this.deny(req, id);
    return this.read(req, async (tx) => ({ items: await listKyc(tx, id) }));
  }
  @Post('customers/:id/documents') @RequirePermission('customer.kyc') postKyc(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.kyc.upload', (tx) => uploadKyc(tx, id, body, this.cipher), { id });
  }
  @Get('customers/:id/documents/access-log') @RequirePermission('customer.privacy') kycLog(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await kycAccessLog(tx, id) }));
  }
  @Get('customers/:id/documents/:docId/content') @RequirePermission('customer.view') async kycContent(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('docId') docId: string,
  ) {
    if (!this.has(req, 'customer.kyc.view')) return this.deny(req, id);
    return this.read(req, (tx) => downloadKyc(tx, id, docId, this.cipher));
  }
  @Patch('customers/:id/documents/:docId') @RequirePermission('customer.kyc') patchKycDoc(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('docId') docId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.kyc.update', (tx) => updateKyc(tx, id, docId, body), { id, docId });
  }
  @Post('customers/:id/documents/:docId\\:remove') @HttpCode(200) @RequirePermission('customer.kyc') removeKycDoc(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('docId') docId: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.kyc.remove', async (tx) => (await removeKyc(tx, id, docId), { removed: true }), { id, docId });
  }

  // ---- UC-152 / 348 groups -----------------------------------------------------------------------------------------------------------------------------------
  @Get('customer-groups') @RequirePermission('customer.view') groups(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; status?: string; customerId?: string }>(q, ['q', 'status', 'customerId']);
    return this.read(req, async (tx) => ({
      items: await listGroups(tx, {
        ...(f.q ? { q: f.q } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...scopeOf(req.subject!),
      }),
    }));
  }
  @Post('customer-groups') @RequirePermission('customer.group') postGroup(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.group.create', (tx) => createGroup(tx, body));
  }
  // ---- UC-348 group shares and invoice allocation to members (by share percent) ----------------------------------------------------------------
  @Get('customer-groups/:id/shares') @RequirePermission('customer.view') groupShares(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query('asOn') asOn?: string,
  ) {
    return this.read(req, (tx) => getGroupShares(tx, id, asOn));
  }
  @Put('customer-groups/:id/shares') @RequirePermission('customer.group') putGroupShares(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.group.shares', (tx) => setGroupShares(tx, id, body), { id });
  }
  @Get('customer-groups/:id/allocations') @RequirePermission('customer.view') groupAllocations(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listGroupAllocations(tx, id) }));
  }
  @Post('customer-groups/:id/allocations') @HttpCode(200) @RequirePermission('customer.group') postGroupAllocation(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.group.allocate', (tx) => allocateToMembers(tx, id, body), { id });
  }
  @Get('customer-groups/:id') @RequirePermission('customer.view') group(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getGroup(tx, id));
  }
  @Patch('customer-groups/:id') @RequirePermission('customer.group') patchGroup(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.group.update', (tx) => updateGroup(tx, id, this.clean(b), v), { id, v });
  }
  @Post('customer-groups/:id/members') @HttpCode(200) @RequirePermission('customer.group') groupMembers(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.group.members', (tx) => changeGroupMembers(tx, id, body), { id });
  }
  @Post('customer-groups/:id\\:dissolve') @HttpCode(200) @RequirePermission('customer.group') groupDissolve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.group.dissolve', (tx) => dissolveGroup(tx, id, body), { id });
  }
  /** Group sales report (UC-152): what each member bought in the window, and the total. */
  @Get('customer-groups/:id/sales') @RequirePermission('customer.view') groupSales(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, async (tx) => {
      const g = await getGroup(tx, id);
      const ids = [...new Set([...g.members.map((m) => m.customerId), ...(g.accountCustomerId ? [g.accountCustomerId] : [])])];
      let total = 0n;
      const rows = [];
      for (const cid of ids) {
        const lines = (await customerPurchases(tx, cid, {
          ...(f.from ? { from: f.from } : {}),
          ...(f.to ? { to: f.to } : {}),
          limit: 500,
          scope: req.subject!.branchScope,
        })) as { invoice_id: string; status: string; line_total: string }[];
        let amount = 0n;
        for (const l of lines) if (l.status !== 'CANCELLED') amount += dec(l.line_total);
        total += amount;
        rows.push({
          customerId: cid,
          name: g.members.find((m) => m.customerId === cid)?.name ?? 'Group account',
          invoices: new Set(lines.filter((l) => l.status !== 'CANCELLED').map((l) => l.invoice_id)).size,
          amount: toFixed(amount, 2),
        });
      }
      return { group: { id: g.id, code: g.code, name: g.name }, from: f.from ?? null, to: f.to ?? null, total: toFixed(total, 2), members: rows };
    });
  }
  /** Group exposure (UC-348): what the members and the group account owe together against the group limit. Information only; the group credit rule is an open decision (UC-348-OD-01). */
  @Get('customer-groups/:id/exposure') @RequirePermission('customer.ledger.view') groupExposure(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      const g = await getGroup(tx, id);
      const ids = [...new Set([...g.members.map((m) => m.customerId), ...(g.accountCustomerId ? [g.accountCustomerId] : [])])];
      let total = 0n;
      const rows = [];
      for (const cid of ids) {
        const o = await customerOutstanding(tx, cid);
        total += dec(o);
        rows.push({ customerId: cid, outstanding: toFixed(dec(o), 2) });
      }
      const limit = g.exposureLimit;
      return {
        group: { id: g.id, code: g.code, name: g.name },
        total: toFixed(total, 2),
        limit,
        overLimit: limit !== null && total > dec(limit),
        members: rows,
      };
    });
  }
  /** Group messaging (UC-152 acceptance): the members a message of this purpose and channel may go to, and who is left out for lack of consent. */
  @Get('customer-groups/:id/recipients') @RequirePermission('customer.view') groupRecipients(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
  ) {
    const f = singleValued<{ purpose?: string; channel?: string }>(q, ['purpose', 'channel']);
    if (!f.purpose || !f.channel) throw bad('purpose', 'purpose and channel are required');
    return this.read(req, async (tx) => {
      const g = await getGroup(tx, id);
      const ok: { customerId: string; name: string }[] = [];
      const left: { customerId: string; name: string }[] = [];
      for (const m of g.members) ((await hasConsent(tx, m.customerId, f.purpose!, f.channel!)) ? ok : left).push({ customerId: m.customerId, name: m.name });
      return { recipients: ok, excluded: left };
    });
  }

  // ---- UC-336 households and contacts ----------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/household') @RequirePermission('customer.view') household(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ household: await householdOf(tx, id) }));
  }
  @Post('crm/households') @RequirePermission('crm.household.manage') postHousehold(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.household.create', (tx) => createHousehold(tx, body));
  }
  @Get('crm/households/:id') @RequirePermission('customer.view') householdById(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getHousehold(tx, id));
  }
  @Patch('crm/households/:id') @RequirePermission('crm.household.manage') patchHousehold(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.household.update', (tx) => updateHousehold(tx, id, this.clean(b), v), { id, v });
  }
  @Post('crm/households/:id/members/:cid\\:remove') @HttpCode(200) @RequirePermission('crm.household.manage') householdRemove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('cid') cid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.household.remove', (tx) => removeFromHousehold(tx, id, cid), { id, cid });
  }
  /** Combined history of a household (UC-336): the purchases of every member. Needs customer.view, the same permission as one customer's history. */
  @Get('crm/households/:id/history') @RequirePermission('customer.view') householdHistory(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      const rows: (Record<string, unknown> & { customerId: string })[] = [];
      for (const cid of await householdMemberIds(tx, id))
        rows.push(
          ...((await customerPurchases(tx, cid, { limit: 100, scope: req.subject!.branchScope })) as Record<string, unknown>[]).map((r) => ({
            ...r,
            customerId: cid,
          })),
        );
      return { items: rows.sort((a, b) => String(b.d).localeCompare(String(a.d))).slice(0, 200) };
    });
  }
  @Get('customers/:id/contacts') @RequirePermission('customer.view') contacts(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listContacts(tx, id) }));
  }
  @Post('customers/:id/contacts') @RequirePermission('crm.household.manage') postContact(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.contact.add', async (tx) => ({ items: await addContact(tx, id, body) }), { id });
  }
  @Post('customers/:id/contacts/:cid\\:remove') @HttpCode(200) @RequirePermission('crm.household.manage') removeContactRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('cid') cid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.contact.remove', async (tx) => ({ items: await removeContact(tx, id, cid) }), { id, cid });
  }

  // ---- UC-340 crop input applications ---------------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/applications') @RequirePermission('customer.view') applications(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ batchNo?: string }>(q, ['batchNo']);
    return this.read(req, async (tx) => ({ items: await listApplications(tx, id, f.batchNo ? { batchNo: f.batchNo } : {}) }));
  }
  @Post('customers/:id/applications') @RequirePermission('agri.application.record') postApplication(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const refs = { invoiceId: idField(b, 'invoiceId'), skuId: idField(b, 'skuId'), batchNo: str(b.batchNo) };
    res.status(201);
    return this.write(
      req,
      res,
      'customer.application.create',
      async (tx) => {
        let facts: ApplicationFacts | null = null;
        if (refs.invoiceId || refs.skuId) {
          // the invoice / product must be among this customer's purchases; the catalogue says whether the product is a regulated input (UC-340)
          const f = await customerPurchaseFacts(tx, await this.aliases(tx, id), { invoiceId: refs.invoiceId, skuId: refs.skuId, batchNo: refs.batchNo });
          const sku = f ? await skuBasics(tx, f.skuId) : null;
          facts =
            f && sku
              ? {
                  skuId: f.skuId,
                  productName: sku.name,
                  batchNo: f.batchNo ?? refs.batchNo,
                  invoiceId: f.invoiceId,
                  invoiceNumber: f.invoiceNumber,
                  regulated: sku.regulated,
                }
              : null;
        }
        const app = await createApplication(tx, id, body, facts);
        return { ...app, safety: app.skuId ? await skuBasics(tx, app.skuId) : null };
      },
      { id },
    );
  }
  @Post('customers/:id/applications/:aid\\:verify') @HttpCode(200) @RequirePermission('agri.application.record') verifyApp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('aid') aid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.application.verify', (tx) => verifyApplication(tx, id, aid), { id, aid });
  }
  @Get('customers/:id/applications/:aid') @RequirePermission('customer.view') application(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('aid') aid: string,
  ) {
    return this.read(req, async (tx) => {
      const a = await getApplication(tx, id, aid);
      return { ...a, safety: a.skuId ? await skuBasics(tx, a.skuId) : null };
    });
  }
  /** Trace a batch to the fields it went to (UC-340 acceptance). */
  @Get('crm/applications/by-batch') @RequirePermission('customer.view') byBatch(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ batchNo?: string }>(q, ['batchNo']);
    if (!f.batchNo) throw bad('batchNo', 'is required');
    return this.read(req, async (tx) => ({ items: await applicationsByBatch(tx, f.batchNo!, scopeOf(req.subject!).scope) }));
  }

  // ---- UC-342 service cases ------------------------------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/service-cases') @RequirePermission('customer.view') cases(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listCases(tx, id) }));
  }
  @Post('customers/:id/service-cases') @RequirePermission('crm.service.manage') postCase(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.service_case.create', (tx) => createCase(tx, id, body, this.who(req)), { id });
  }
  @Patch('customers/:id/service-cases/:cid') @RequirePermission('crm.service.manage') patchCase(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('cid') cid: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.service_case.update', (tx) => updateCase(tx, id, cid, this.clean(b), v), { id, cid, v });
  }
  @Post('customers/:id/service-cases/:cid/void') @HttpCode(200) @RequirePermission('crm.service.manage') voidCaseRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('cid') cid: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.service_case.void', (tx) => voidCase(tx, id, cid, this.clean(b), v), { id, cid, v });
  }

  // ---- UC-343 expert consultation booking ----------------------------------------------------------------------------------------------------------------
  @Get('crm/service-types') @RequirePermission('customer.view') serviceTypes(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listServiceTypes(tx) }));
  }
  @Post('crm/service-types') @RequirePermission('crm.booking.manage') postServiceType(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.service_type.create', (tx) => createServiceType(tx, body));
  }
  @Patch('crm/service-types/:id') @RequirePermission('crm.booking.manage') patchServiceType(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.service_type.update', (tx) => updateServiceType(tx, id, this.clean(b), v), { id, v });
  }
  @Get('crm/slots') @RequirePermission('customer.view') slots(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ expertUserId?: string; from?: string; to?: string; available?: string }>(q, ['expertUserId', 'from', 'to', 'available']);
    return this.read(req, async (tx) => ({
      items: await listSlots(tx, {
        ...(f.expertUserId ? { expertUserId: f.expertUserId } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.available === 'true' ? { onlyAvailable: true } : {}),
      }),
    }));
  }
  @Post('crm/slots') @RequirePermission('crm.booking.manage') postSlots(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.slot.create', async (tx) => ({ items: await createSlots(tx, body) }));
  }
  @Post('crm/slots/:id\\:cancel') @HttpCode(200) @RequirePermission('crm.booking.manage') slotCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.slot.cancel', async (tx) => (await cancelSlot(tx, id), { cancelled: true }), { id });
  }
  @Get('crm/bookings') @RequirePermission('customer.view') bookings(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ customerId?: string; expertUserId?: string; status?: string; from?: string }>(q, ['customerId', 'expertUserId', 'status', 'from']);
    const expert = f.expertUserId === 'me' ? (this.me(req) ?? undefined) : f.expertUserId;
    return this.read(req, async (tx) => ({
      items: await listBookings(tx, {
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(expert ? { expertUserId: expert } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...scopeOf(req.subject!),
      }),
    }));
  }
  @Post('crm/bookings') @RequirePermission('crm.booking.manage') postBooking(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.booking.create', (tx) => createBooking(tx, body));
  }
  @Get('crm/bookings/reminders') @RequirePermission('crm.booking.manage') reminders(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ hours?: string }>(q, ['hours']);
    const hours = f.hours ? Number(f.hours) : 24;
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw bad('hours', 'must be 1-168');
    return this.read(req, async (tx) => ({ items: await bookingsNeedingReminder(tx, hours) }));
  }
  @Post('crm/bookings/reminders/sent') @HttpCode(200) @RequirePermission('crm.booking.manage') remindersSent(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const ids = obj(body).ids;
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !UUID_RE.test(x))) throw bad('ids', 'must be a list of booking ids');
    return this.write(req, res, 'customer.booking.reminded', async (tx) => (await markBookingsReminded(tx, ids as string[]), { marked: ids.length }));
  }
  @Get('crm/bookings/:id') @RequirePermission('customer.view') booking(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getBooking(tx, id));
  }
  @Post('crm/bookings/:id\\:confirm') @HttpCode(200) @RequirePermission('crm.booking.manage') bookingConfirm(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.booking.confirm', (tx) => confirmBooking(tx, id), { id });
  }
  @Post('crm/bookings/:id\\:cancel') @HttpCode(200) @RequirePermission('crm.booking.manage') bookingCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.booking.cancel', (tx) => cancelBooking(tx, id, body), { id });
  }
  @Post('crm/bookings/:id\\:reschedule') @HttpCode(200) @RequirePermission('crm.booking.manage') bookingReschedule(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.booking.reschedule', (tx) => rescheduleBooking(tx, id, body), { id });
  }
  @Post('crm/bookings/:id\\:complete') @HttpCode(200) @RequirePermission('crm.booking.manage') bookingComplete(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.booking.complete', (tx) => completeBooking(tx, id, body, 'COMPLETED'), { id });
  }
  @Post('crm/bookings/:id\\:no-show') @HttpCode(200) @RequirePermission('crm.booking.manage') bookingNoShow(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.booking.no_show', (tx) => completeBooking(tx, id, {}, 'NO_SHOW'), { id });
  }
}
