// Franchise-scope M08 API, slice 3: consent registry and preferences, event calendar and greetings, messages (the M14 outbox), customer import, duplicates and merge, segments,
// anonymisation, loyalty (UC-144, 147, 153..156, 160, 345..347, 350, G01). Thin adapters over #customer, #comms, #credit and #sales; every route declares a permission and every
// mutation requires an Idempotency-Key.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, UUID_RE, dec, toFixed } from '#kernel';
import type { Pool } from '#db';
import {
  assignDefaultTerm,
  customerOutstanding,
  customersOnCreditHold,
  customersOutstandingAbove,
  listTerms,
  postOpeningDue,
  reclassCustomerBalance,
  undoReclassCustomerBalance,
} from '#credit';
import { customerCohorts, customerPurchaseStats, customersWhoBought } from '#sales';
import { listBranches } from '#org';
import {
  adjustPoints,
  anonymizeCustomer,
  accruePurchasePoints,
  applyTier,
  commitCustomerImport,
  consentCoverage,
  escalateBreachedComplaints,
  createEvent,
  createGreetingRule,
  createSegment,
  createTier,
  customerImportReportCsv,
  customerImportSummary,
  dueGreetings,
  findDuplicateGroups,
  getLoyalty,
  getPreference,
  getSegment,
  importTemplateCsv,
  listCustomerImports,
  listEvents,
  listGreetingRules,
  listMerges,
  listPrivacyRequests,
  listPurposes,
  listSegments,
  listTiers,
  mergeCustomers,
  pointsLedger,
  previewSegment,
  publishWording,
  savePurpose,
  segmentMembers,
  setPreference,
  setPurposeStatus,
  tierMigration,
  undoMerge,
  updateEvent,
  updateGreetingRule,
  updateSegment,
  updateTier,
  validateCustomerImport,
  validateRules,
  wordingHistory,
  getCustomer,
  setConsents,
  createCustomer,
} from '#customer';
import type { SegmentFacts } from '#customer';
import {
  cancelMessage,
  createMessageDraft,
  createTemplate,
  deliverySummary,
  discardMessageDraft,
  dispatchQueued,
  getMessageDraft,
  handleInboundReply,
  listAttempts,
  listMessageDrafts,
  listMessages,
  listTemplates,
  optOutToken,
  processCrmEvents,
  publishTemplateVersion,
  queueMessageDraft,
  resolveUnknown,
  retireTemplate,
  runGreetingJob,
} from '#comms';
import type { TemplateVariable } from '#comms';
import type { MessageSender } from '#comms';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { COMMS_SECRET, MESSAGE_SENDER, PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
type TxOf = Parameters<Parameters<CrmBase['read']>[1]>[0];
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
function templateBodies(v: unknown): { en: string; hi?: string | null; mr?: string | null } {
  const b = obj(v);
  if (typeof b.en !== 'string') throw bad('bodies.en', 'the English text is required');
  for (const k of ['hi', 'mr'] as const) if (b[k] !== undefined && b[k] !== null && typeof b[k] !== 'string') throw bad(`bodies.${k}`, 'must be text');
  return { en: b.en, ...(b.hi !== undefined ? { hi: b.hi as string | null } : {}), ...(b.mr !== undefined ? { mr: b.mr as string | null } : {}) };
}
function templateVariables(v: unknown): TemplateVariable[] {
  if (!Array.isArray(v)) throw bad('variables', 'must be a list');
  return v.map((x) => {
    const o = obj(x);
    if (typeof o.name !== 'string' || typeof o.required !== 'boolean') throw bad('variables', 'each variable needs a name and required true/false');
    return { name: o.name, required: o.required };
  });
}
const todayOf = async (tx: TxOf): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

/** What the segment rules about purchases and dues are answered with: the figures of M07 and M09. */
export const segmentFacts: SegmentFacts = {
  purchased: (tx, p) => customersWhoBought(tx, p),
  async lastPurchaseOlderThan(tx, days) {
    const all = await customerPurchaseStats(tx, 3650);
    const cutoff = new Date(Date.now() + 5.5 * 3_600_000 - days * 86_400_000).toISOString().slice(0, 10);
    return new Set([...all].filter(([, v]) => v.lastDate !== null && v.lastDate < cutoff).map(([id]) => id));
  },
  async purchaseValueGt(tx, amount) {
    return new Set([...(await customerPurchaseStats(tx, 365))].filter(([, v]) => dec(v.spend) > dec(String(amount))).map(([id]) => id));
  },
  outstandingGt: (tx, amount) => customersOutstandingAbove(tx, amount),
  async creditHold(tx, hold) {
    const held = await customersOnCreditHold(tx);
    if (hold) return held;
    const all = (await tx.query<{ id: string }>(`SELECT id::text AS id FROM customer.customer WHERE status = 'ACTIVE'`)).rows.map((x) => x.id);
    return new Set(all.filter((id) => !held.has(id)));
  },
};

@Controller()
export class CrmAdminController extends CrmBase {
  private readonly secret: string | null;
  private readonly sender: MessageSender | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(COMMS_SECRET) secret: string | null, @Inject(MESSAGE_SENDER) sender: MessageSender | null) {
    super(pool);
    this.secret = secret;
    this.sender = sender;
  }

  // ---- UC-141 registration (with consents and a credit term) and UC-144 category defaults ---------------------------------------------------------------------
  /**
   * Registration form of UC-141: the customer, plus the consent flags and the credit term that the form carries. The category's default credit term is applied when none is given (UC-144:
   * "category defaults applied to a new customer"); the duplicate rules of UC-154 run first.
   */
  @Post('customers') @RequirePermission('customer.create') postCustomer(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const { consents, creditTermId, ...rest } = obj(body);
    res.status(201);
    return this.write(req, res, 'customer.create', async (tx) => {
      if (creditTermId !== undefined && creditTermId !== null && (typeof creditTermId !== 'string' || !UUID_RE.test(creditTermId)))
        throw bad('creditTermId', 'must be an id (uuid)');
      if (consents !== undefined && !this.has(req, 'customer.consent')) throw new DomainError('FORBIDDEN', 'recording consent needs customer.consent');
      const c = await createCustomer(tx, rest);
      const termId =
        (creditTermId as string | null | undefined) ??
        (c.categoryId
          ? ((await tx.query<{ t: string | null }>(`SELECT default_term_id AS t FROM customer.category WHERE id = $1`, [c.categoryId])).rows[0]?.t ?? null)
          : null);
      if (termId) {
        if (creditTermId && !(await listTerms(tx)).some((t) => t.id === termId && t.status === 'ACTIVE'))
          throw bad('creditTermId', 'is not an active credit term');
        await assignDefaultTerm(tx, c.id, termId);
      }
      if (consents) await setConsents(tx, c.id, { consents });
      return getCustomer(tx, c.id);
    });
  }

  // ---- UC-346 consent registry, UC-347 preferences --------------------------------------------------------------------------------------------------------
  @Get('crm/consent/purposes') @RequirePermission('customer.view') purposes(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listPurposes(tx) }));
  }
  @Post('crm/consent/purposes') @RequirePermission('privacy.consent.manage') postPurpose(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.consent_purpose.save', async (tx) => ({ items: await savePurpose(tx, body) }));
  }
  @Post('crm/consent/purposes/:code/status') @HttpCode(200) @RequirePermission('privacy.consent.manage') purposeStatus(
    @Req() req: AuthedRequest,
    @Param('code') code: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.consent_purpose.status', async (tx) => ({ items: await setPurposeStatus(tx, code, obj(body).status) }), { code });
  }
  @Get('crm/consent/purposes/:code/wording') @RequirePermission('customer.view') wording(@Req() req: AuthedRequest, @Param('code') code: string) {
    return this.read(req, async (tx) => ({ items: await wordingHistory(tx, code) }));
  }
  @Post('crm/consent/purposes/:code/wording') @RequirePermission('privacy.consent.manage') postWording(
    @Req() req: AuthedRequest,
    @Param('code') code: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.consent_wording.publish', async (tx) => ({ items: await publishWording(tx, code, body) }), { code });
  }
  @Get('crm/consent/coverage') @RequirePermission('privacy.consent.manage') coverage(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => consentCoverage(tx));
  }
  @Get('customers/:id/preferences') @RequirePermission('customer.view') preference(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getPreference(tx, id));
  }
  @Put('customers/:id/preferences') @RequirePermission('crm.preferences.manage') putPreference(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    // a customer has no preference row until the first save: version 0 is a valid "nothing yet"
    const raw = req.headers['if-match'] ?? b.expectedVersion;
    const v = /^\s*(W\/)?"?0"?\s*$/.test(String(Array.isArray(raw) ? raw[0] : raw)) ? 0 : this.version(req, b);
    return this.write(req, res, 'customer.preference.update', (tx) => setPreference(tx, id, this.clean(b), v), { id, v });
  }
  /** The opt-out link of a customer, for printing in a message footer (UC-147). */
  @Get('customers/:id/opt-out-link') @RequirePermission('crm.preferences.manage') optOutLink(@Req() req: AuthedRequest, @Param('id') id: string) {
    if (!this.secret) throw new DomainError('COMMS_NOT_CONFIGURED', 'opt-out links need COMMS_SECRET in this deployment');
    return this.read(req, async (tx) => {
      await getCustomer(tx, id);
      return { token: optOutToken(this.secret!, req.subject!.tenantId!, id) };
    });
  }

  // ---- UC-G01 calendar, UC-155 greetings, messages -------------------------------------------------------------------------------------------------------------
  @Get('crm/events') @RequirePermission('customer.view') events(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; kind?: string; includeCancelled?: string }>(q, ['from', 'to', 'kind', 'includeCancelled']);
    return this.read(req, async (tx) => ({
      items: await listEvents(tx, {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.kind ? { kind: f.kind } : {}),
        ...(f.includeCancelled === 'true' ? { includeCancelled: true } : {}),
      }),
    }));
  }
  @Post('crm/events') @RequirePermission('crm.calendar.manage') postEvent(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.event.create', (tx) => createEvent(tx, body));
  }
  @Patch('crm/events/:id') @RequirePermission('crm.calendar.manage') patchEvent(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.event.update', (tx) => updateEvent(tx, id, this.clean(b), v), { id, v });
  }
  @Get('crm/greetings') @RequirePermission('crm.greeting.manage') greetings(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listGreetingRules(tx) }));
  }
  @Post('crm/greetings') @RequirePermission('crm.greeting.manage') postGreeting(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.greeting.create', (tx) => createGreetingRule(tx, body));
  }
  @Patch('crm/greetings/:id') @RequirePermission('crm.greeting.manage') patchGreeting(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.greeting.update', (tx) => updateGreetingRule(tx, id, this.clean(b), v), { id, v });
  }
  /** Who would be greeted on a date, without sending anything. */
  @Get('crm/greetings/due') @RequirePermission('crm.greeting.manage') greetingsDue(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ date?: string }>(q, ['date']);
    if (f.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(f.date)) throw bad('date', 'must be a date (YYYY-MM-DD)');
    return this.read(req, (tx) => dueGreetings(tx, f.date));
  }
  @Get('crm/messages') @RequirePermission('crm.greeting.manage') messages(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ customerId?: string; status?: string; purpose?: string; limit?: string }>(q, ['customerId', 'status', 'purpose', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listMessages(tx, {
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.purpose ? { purpose: f.purpose } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
      summary: await deliverySummary(tx),
      providerConfigured: this.sender !== null,
    }));
  }
  /**
   * The scheduled pass (a worker calls this on a timer, an owner can run it by hand): escalate overdue complaints, turn CRM events and the day's greetings into messages, then send what is due.
   * With no sender wired, messages stay QUEUED and the answer says so.
   */
  @Post('crm/comms/process') @HttpCode(200) @RequirePermission('crm.greeting.manage') process(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'comms.process', async (tx) => ({
      complaints: await escalateBreachedComplaints(tx),
      events: await processCrmEvents(tx),
      greetings: await runGreetingJob(tx),
      dispatch: await dispatchQueued(tx, this.sender),
      providerConfigured: this.sender !== null,
    }));
  }
  // ---- delivery attempts, operator actions on a message, and versioned templates (Prompt 11) ---------------------------------------------------------------------------
  @Get('crm/comms/messages/:id/attempts') @RequirePermission('crm.greeting.manage') messageAttempts(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listAttempts(tx, id) }));
  }
  /** Stops a message that is still QUEUED. */
  @Post('crm/comms/messages/:id/cancel') @HttpCode(200) @RequirePermission('crm.greeting.manage') messageCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.message.cancel', async (tx) => {
      await cancelMessage(tx, id);
      return { id, status: 'CANCELLED' };
    });
  }
  /** Settles a message whose outcome is UNKNOWN: RETRY (accepts the risk of a duplicate), MARK_SENT or FAIL, with a note. */
  @Post('crm/comms/messages/:id/resolve') @HttpCode(200) @RequirePermission('crm.greeting.manage') messageResolve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    if (b.action !== 'RETRY' && b.action !== 'MARK_SENT' && b.action !== 'FAIL') throw bad('action', 'must be RETRY, MARK_SENT or FAIL');
    if (typeof b.note !== 'string') throw bad('note', 'is required');
    const action = b.action;
    const note = b.note;
    return this.write(req, res, 'comms.message.resolve', async (tx) => {
      await resolveUnknown(tx, id, action, note);
      return { id, action };
    });
  }
  @Get('crm/comms/templates') @RequirePermission('crm.greeting.manage') templates(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listTemplates(tx) }));
  }
  @Post('crm/comms/templates') @RequirePermission('crm.greeting.manage') templateNew(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const ch = b.channel;
    if (ch !== 'SMS' && ch !== 'WHATSAPP' && ch !== 'EMAIL' && ch !== 'CALL') throw bad('channel', 'must be SMS, WHATSAPP, EMAIL or CALL');
    if (typeof b.key !== 'string') throw bad('key', 'is required');
    if (typeof b.purpose !== 'string') throw bad('purpose', 'is required');
    const key = b.key;
    const purpose = b.purpose;
    const bodies = templateBodies(b.bodies);
    const variables = templateVariables(b.variables);
    res.status(201);
    return this.write(req, res, 'comms.template.create', (tx) => createTemplate(tx, { key, channel: ch, purpose, bodies, variables }));
  }
  @Post('crm/comms/templates/:id/versions') @RequirePermission('crm.greeting.manage') templatePublish(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const bodies = templateBodies(b.bodies);
    const variables = templateVariables(b.variables);
    res.status(201);
    return this.write(req, res, 'comms.template.publish', (tx) => publishTemplateVersion(tx, id, { bodies, variables }));
  }
  @Post('crm/comms/templates/:id/retire') @HttpCode(200) @RequirePermission('crm.greeting.manage') templateRetire(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.template.retire', async (tx) => {
      await retireTemplate(tx, id);
      return { id, status: 'RETIRED' };
    });
  }
  // ---- UC-267 / UC-269 message DRAFTS: nothing is queued by making one; a different person queues it and consent is checked per customer then ----------------------------------
  @Get('crm/comms/drafts') @RequirePermission('customer.view') messageDrafts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; limit?: string }>(q, ['status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listMessageDrafts(tx, { ...(f.status ? { status: f.status } : {}), ...(f.limit ? { limit: Number(f.limit) } : {}) }),
    }));
  }
  @Get('crm/comms/drafts/:id') @RequirePermission('customer.view') messageDraft(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getMessageDraft(tx, id));
  }
  @Post('crm/comms/drafts') @RequirePermission('crm.greeting.manage') messageDraftNew(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'comms.message_draft.create', (tx) => createMessageDraft(tx, body));
  }
  @Post('crm/comms/drafts/:id/queue') @HttpCode(200) @RequirePermission('crm.greeting.manage') messageDraftQueue(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.message_draft.queue', (tx) => queueMessageDraft(tx, id));
  }
  @Post('crm/comms/drafts/:id/discard') @HttpCode(200) @RequirePermission('crm.greeting.manage') messageDraftDiscard(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.message_draft.discard', (tx) => discardMessageDraft(tx, id, body));
  }
  /** A reply received from a customer's phone (the SMS / WhatsApp gateway posts it here): STOP withdraws promotional consent. */
  @Post('crm/comms/inbound') @HttpCode(200) @RequirePermission('crm.greeting.manage') inbound(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    if (typeof b.mobile !== 'string' || !/^[0-9]{10}$/.test(b.mobile)) throw bad('mobile', 'must be a 10-digit mobile number');
    if (typeof b.text !== 'string' || !b.text.trim()) throw bad('text', 'is required');
    return this.write(req, res, 'comms.inbound', (tx) => handleInboundReply(tx, b.mobile as string, b.text as string));
  }

  // ---- UC-153 bulk import ---------------------------------------------------------------------------------------------------------------------------------------
  @Get('customers/import/template') @RequirePermission('customer.import') importTemplate(@Res({ passthrough: true }) res: Res) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="customer-import-template.csv"');
    return importTemplateCsv();
  }
  @Get('customers/import-jobs') @RequirePermission('customer.import') importJobs(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listCustomerImports(tx) }));
  }
  @Post('customers/import') @RequirePermission('customer.import') postImport(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.import.validate', async (tx) => {
      const head = (await listBranches(tx)).find((b) => b.isHeadOffice) ?? (await listBranches(tx))[0];
      return validateCustomerImport(tx, body, head?.id ?? null);
    });
  }
  @Get('customers/import/:id') @RequirePermission('customer.import') importJob(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => customerImportSummary(tx, id));
  }
  @Get('customers/import/:id/report') @RequirePermission('customer.import') importReport(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="customer-import-report.csv"');
    return this.read(req, (tx) => customerImportReportCsv(tx, id));
  }
  @Post('customers/import/:id/commit') @HttpCode(200) @RequirePermission('customer.import') commitImport(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.import.commit', (tx) => commitCustomerImport(tx, id, body, { post: (t, p) => postOpeningDue(t, p) }), { id });
  }

  // ---- UC-154 duplicates and merge ---------------------------------------------------------------------------------------------------------------------------------
  @Get('customers/duplicates') @RequirePermission('customer.view') duplicates(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await findDuplicateGroups(tx) }));
  }
  @Post('customers/merge') @RequirePermission('customer.merge') merge(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'customer.merge', async (tx) =>
      mergeCustomers(tx, body, { reclass: (t, p) => reclassCustomerBalance(t, p), undo: (t, p) => undoReclassCustomerBalance(t, p) }, await todayOf(tx)),
    );
  }
  @Get('customers/merges') @RequirePermission('customer.merge') merges(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listMerges(tx) }));
  }
  @Post('customers/merges/:id\\:undo') @HttpCode(200) @RequirePermission('customer.merge') undo(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(
      req,
      res,
      'customer.merge.undo',
      async (tx) => undoMerge(tx, id, { reclass: (t, p) => reclassCustomerBalance(t, p), undo: (t, p) => undoReclassCustomerBalance(t, p) }, await todayOf(tx)),
      { id },
    );
  }

  // ---- UC-156 / 350 segments --------------------------------------------------------------------------------------------------------------------------------------
  /** UC-350: retention cohorts by month of first purchase. A cohort smaller than 5 customers is shown without its figures, because it could point at individuals. */
  @Get('customer-segments/cohorts') @RequirePermission('customer.segment') cohorts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ months?: string }>(q, ['months']);
    const months = f.months === undefined ? 6 : Number(f.months);
    if (!Number.isInteger(months) || months < 1 || months > 24) throw bad('months', 'must be a whole number from 1 to 24');
    return this.read(req, async (tx) => ({
      minimumCohort: 5,
      items: (await customerCohorts(tx, months)).map((c) =>
        (c.counts[0] ?? 0) < 5
          ? { cohort: c.cohort, hidden: true, counts: [] as number[] }
          : { cohort: c.cohort, hidden: false, size: c.counts[0] ?? 0, counts: c.counts },
      ),
    }));
  }
  @Get('customer-segments') @RequirePermission('customer.segment') segments(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listSegments(tx) }));
  }
  @Post('customer-segments') @RequirePermission('customer.segment') postSegment(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.segment.create', (tx) => createSegment(tx, body));
  }
  /** Count of a rule set that is not saved yet (the segment builder's live preview). */
  @Post('customer-segments/preview') @HttpCode(200) @RequirePermission('customer.segment') previewRules(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.read(req, async (tx) => previewSegment(tx, validateRules(body), segmentFacts));
  }
  @Get('customer-segments/:id') @RequirePermission('customer.segment') segment(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSegment(tx, id));
  }
  @Patch('customer-segments/:id') @RequirePermission('customer.segment') patchSegment(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.segment.update', (tx) => updateSegment(tx, id, this.clean(b), v), { id, v });
  }
  @Get('customer-segments/:id/preview') @RequirePermission('customer.segment') segmentPreview(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => previewSegment(tx, (await getSegment(tx, id)).rules, segmentFacts));
  }
  /** Members of a segment. With `consentPurpose` and `channel` only customers who agreed are listed (campaign use, UC-156 acceptance). */
  @Get('customer-segments/:id/members') @RequirePermission('customer.segment') segmentMembersRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
  ) {
    const f = singleValued<{ consentPurpose?: string; channel?: string }>(q, ['consentPurpose', 'channel']);
    if (!!f.consentPurpose !== !!f.channel) throw bad('channel', 'consentPurpose and channel go together');
    return this.read(req, (tx) =>
      segmentMembers(tx, id, segmentFacts, { ...(f.consentPurpose ? { consentPurpose: f.consentPurpose } : {}), ...(f.channel ? { channel: f.channel } : {}) }),
    );
  }

  // ---- UC-160 anonymisation ------------------------------------------------------------------------------------------------------------------------------------------
  @Post('customers/:id/anonymize') @HttpCode(200) @RequirePermission('customer.privacy') anonymize(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.anonymize', (tx) => anonymizeCustomer(tx, id, body, { outstanding: (t, cid) => customerOutstanding(t, cid) }), {
      id,
    });
  }
  @Get('crm/privacy-requests') @RequirePermission('customer.privacy') privacyRequests(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listPrivacyRequests(tx) }));
  }

  // ---- UC-345 loyalty -------------------------------------------------------------------------------------------------------------------------------------------------
  @Get('crm/loyalty/tiers') @RequirePermission('customer.view') tiers(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listTiers(tx) }));
  }
  @Post('crm/loyalty/tiers') @RequirePermission('crm.loyalty.manage') postTier(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.loyalty_tier.create', (tx) => createTier(tx, body));
  }
  @Patch('crm/loyalty/tiers/:id') @RequirePermission('crm.loyalty.manage') patchTier(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.loyalty_tier.update', (tx) => updateTier(tx, id, this.clean(b), v), { id, v });
  }
  /** Assigns every customer to the tier their last 12 months earn (upgrades at once, downgrades after the grace period). Safe to run again. */
  @Post('crm/loyalty/recompute') @HttpCode(200) @RequirePermission('crm.loyalty.manage') recompute(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.loyalty.recompute', async (tx) => {
      const stats = await customerPurchaseStats(tx, 365);
      const ids = (await tx.query<{ id: string }>(`SELECT id::text AS id FROM customer.customer WHERE status = 'ACTIVE'`)).rows.map((x) => x.id);
      const lifetime = await customerPurchaseStats(tx, 36500);
      let changed = 0;
      let pointsAdded = 0;
      for (const id of ids) {
        const s = stats.get(id);
        if ((await applyTier(tx, id, { spend: s?.spend ?? '0', invoices: s?.invoices ?? 0 })).changed) changed++;
        pointsAdded += await accruePurchasePoints(tx, id, lifetime.get(id)?.spend ?? '0'); // UC-345: 1 point per 100 rupees spent, once
      }
      return { customers: ids.length, changed, pointsAdded };
    });
  }
  @Get('crm/loyalty/migration') @RequirePermission('crm.loyalty.manage') migration(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    for (const k of ['from', 'to'] as const) if (f[k] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(f[k]!)) throw bad(k, 'must be a date (YYYY-MM-DD)');
    return this.read(req, async (tx) => ({ items: await tierMigration(tx, f) }));
  }
  @Get('customers/:id/loyalty') @RequirePermission('customer.view') loyalty(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getLoyalty(tx, id));
  }
  @Get('customers/:id/loyalty/ledger') @RequirePermission('customer.view') loyaltyLedger(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await pointsLedger(tx, id) }));
  }
  @Post('customers/:id/loyalty/points') @HttpCode(200) @RequirePermission('crm.loyalty.manage') points(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.loyalty.points', (tx) => adjustPoints(tx, id, body), { id });
  }
  /** The customers of a category with its loyalty switch and default term - a small report behind "Reports group by category" (UC-144). */
  @Get('reports/customers/by-category') @RequirePermission('customer.view') byCategory(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => {
      const rows = (
        await tx.query(
          `SELECT k.id, k.name, k.loyalty_eligible, k.default_term_id, count(c.id) FILTER (WHERE c.status = 'ACTIVE')::int AS customers FROM customer.category k LEFT JOIN customer.customer c ON c.tenant_id = k.tenant_id AND c.category_id = k.id GROUP BY k.id, k.name, k.loyalty_eligible, k.default_term_id ORDER BY k.name`,
        )
      ).rows;
      const stats = await customerPurchaseStats(tx, 365);
      const ids = new Map<string, string[]>();
      for (const c of (
        await tx.query<{ id: string; category_id: string | null }>(
          `SELECT id::text AS id, category_id::text AS category_id FROM customer.customer WHERE status = 'ACTIVE'`,
        )
      ).rows)
        ids.set(c.category_id ?? '', [...(ids.get(c.category_id ?? '') ?? []), c.id]);
      return {
        items: rows.map((r) => {
          let spend = 0n;
          for (const id of ids.get(r.id as string) ?? []) spend += dec(stats.get(id)?.spend ?? '0');
          return {
            categoryId: r.id,
            name: r.name,
            loyaltyEligible: r.loyalty_eligible,
            defaultTermId: r.default_term_id,
            customers: r.customers,
            spendLast12Months: toFixed(spend, 2),
          };
        }),
      };
    });
  }
}
