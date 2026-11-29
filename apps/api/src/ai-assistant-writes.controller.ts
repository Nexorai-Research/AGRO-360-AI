// WP-T3b: the chat-write endpoints of the assistant. A business write asked for by the model or by a typed command is never done by the browser with the person's own token:
// the person PROPOSES it, APPROVES the exact hash they saw, and EXECUTES it here, where the server re-checks everything and calls the owning module's own function.
//   POST /assistant/proposals                    create (Idempotency-Key)          GET  /assistant/proposals/:id            read, the proposing person only
//   POST /assistant/proposals/:id/approval       approve the exact hash            POST /assistant/proposals/:id/execute    execute once (Idempotency-Key)
//   POST /assistant/proposals/:id/cancel         cancel
// Contract: docs/assistant/contracts/WP-T3B_CONTRACT_CHANGE_REQUESTS.md (ACR-011 to ACR-016, approved by the session user, NOT yet applied to the frozen catalogues).
// Authorization is the existing permission `ai.assistant.use` plus the tool's own permission (policy of 2026-11-25); no permission is created here. Tenant, person, permissions and branch
// scope come only from the verified token. The display rows are built HERE from the system of record, never taken from the request. The switch ASSISTANT_ALLOW_CHAT_WRITES is
// checked inside the application functions at propose, approve and execute (fail closed). This file is named ai-* on purpose: it calls the business modules through their public ports,
// which the assistant-* server files are forbidden to do (tests/unit/assistant-fitness.test.ts).
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { createReceipt, getReceipt } from '#credit';
import { createCustomer, getCustomer } from '#customer';
import { openShiftOf } from '#sales';
import {
  POLICY_VERSION,
  TOOL_VERSION,
  approveAssistantProposal,
  assertMayReadProposalResult,
  cancelAssistantProposal,
  executeAssistantProposal,
  getAssistantProposal,
  normalisePayload,
  proposeAssistantWrite,
} from '#ai';
import type { ProposalAction, ProposalCaller, ProposalOrigin, WritePort, WritePorts } from '#ai';
import { RequirePermission, strictFreshAuthOk } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import type { Cfg } from './assistant-core.ts';
import { ASSISTANT_CONFIG, PG_POOL } from './tokens.ts';
import { toRequestContext } from '#auth';

interface Res {
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
}
type Obj = Record<string, unknown>;

const bad = (m: string): DomainError => new DomainError('AI_ARGS_INVALID', m);
/** A closed object: unknown fields are refused (the contract says closed schema). */
function closed(raw: unknown, allowed: readonly string[], what: string): Obj {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw bad(`${what}: must be an object`);
  for (const k of Object.keys(raw)) if (!allowed.includes(k)) throw bad(`${what}.${k}: is not an allowed field`);
  return raw as Obj;
}
const ACTIONS: readonly ProposalAction[] = ['receipt.create', 'customer.create'];
const ORIGINS: readonly ProposalOrigin[] = ['model', 'typed'];

/** The server's own calendar day (India), so a receipt cannot be back-dated or post-dated by the request. */
const todayOf = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

const centsOf = (v: unknown): bigint | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(v).trim());
  if (!m) return null;
  const frac = (m[2] ?? '').padEnd(2, '0');
  if (/[1-9]/.test(frac.slice(2))) return null; // more precision than cents
  return BigInt(m[1]!) * 100n + BigInt(frac.slice(0, 2));
};

/** The rows the person confirms, read from the system of record and from the server-normalised payload; the request supplies none of them. */
async function buildDisplay(tx: Tx, action: ProposalAction, p: Obj): Promise<{ rows: Array<[string, string]> }> {
  if (action === 'customer.create') {
    const rows: Array<[string, string]> = [
      ['Action', 'Add customer'],
      ['Name', String(p.name)],
      ['Mobile', String(p.mobile)],
    ];
    if (p.village) rows.push(['Village', String(p.village)]);
    if (p.gstin) rows.push(['GSTIN', String(p.gstin)]);
    return { rows };
  }
  const c = await getCustomer(tx, String(p.customerId));
  const branch = (await tx.query<{ name: string }>(`SELECT name FROM org.branch WHERE id = $1`, [p.branchId])).rows[0];
  if (!branch) throw new DomainError('NOT_FOUND', 'branch not found');
  const rows: Array<[string, string]> = [
    ['Action', 'Record payment'],
    ['Customer', `${c.name}${c.mobile ? ` (${c.mobile})` : ''}`],
    ['Amount', `INR ${String(p.amount)}`],
    ['Mode', String(p.modeCode)],
    ['Branch', branch.name],
    ['Date', String(p.receiptDate)],
  ];
  if (p.reference) rows.push(['Reference', String(p.reference)]);
  return { rows };
}

/** The ports that reach the owning modules: the same functions the owner endpoints call, run in the execute transaction, each followed by a read-back. */
function writePorts(scope: readonly string[]): WritePorts {
  const customer: WritePort = {
    async run(tx, payload) {
      const c = await createCustomer(tx, payload);
      return { ref: c.id };
    },
    async verify(tx, ref, payload) {
      const c = await getCustomer(tx, ref);
      if (c.name.trim() !== String(payload.name).trim()) return { verified: false, reason: 'name differs' };
      if (c.mobile !== payload.mobile) return { verified: false, reason: 'mobile differs' };
      return { verified: true, record: { id: c.id, code: c.code, name: c.name, mobile: c.mobile } };
    },
  };
  const receipt: WritePort = {
    async run(tx, payload) {
      const shift = typeof payload.branchId === 'string' ? await openShiftOf(tx, tx.ctx.actorId, payload.branchId) : null;
      const r = await createReceipt(tx, payload, scope, shift);
      return { ref: r.id };
    },
    async verify(tx, ref, payload) {
      const r = await getReceipt(tx, ref, scope);
      if (r.customerId !== payload.customerId) return { verified: false, reason: 'customer differs' };
      if (r.branchId !== payload.branchId) return { verified: false, reason: 'branch differs' };
      if (r.modeCode !== payload.modeCode) return { verified: false, reason: 'mode differs' };
      if (centsOf(r.amount) === null || centsOf(r.amount) !== centsOf(payload.amount)) return { verified: false, reason: 'amount differs' };
      if (r.status !== 'ACTIVE') return { verified: false, reason: 'receipt is not active' };
      return { verified: true, record: { id: r.id, number: r.number, amount: r.amount, allocated: r.allocated, onAccount: r.onAccount } };
    },
  };
  return { 'customer.create': customer, 'receipt.create': receipt };
}

@Controller()
export class AiAssistantWritesController extends CrmBase {
  private readonly writesEnabled: boolean;
  private readonly receiptLimit: string | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(ASSISTANT_CONFIG) cfg: Cfg | null) {
    super(pool);
    this.writesEnabled = cfg?.allowWrites === true;
    this.receiptLimit = cfg?.chatReceiptLimit ?? null;
  }

  /**
   * The idempotency scope of a call. The kernel keys a stored answer by (franchise, scope, key) only, so without the person in the scope a colleague who repeated another person's key and
   * request would be handed that person's stored answer (a proposal id, its hash and the rows with a customer's name and mobile). With the person in the scope, the same key from another
   * person is a different record, and the actor-checked function refuses it. Found by the database review of 2026-11-25.
   */
  private scope(req: AuthedRequest, name: string): string {
    return `${name}:${req.subject!.userId}`;
  }

  /** What the server resolved for this person from the verified token; nothing here comes from the body or a header. */
  private caller(req: AuthedRequest): ProposalCaller {
    return { permissions: req.subject!.permissions ?? [], branchScope: req.subject!.branchScope };
  }

  @Post('assistant/proposals') @RequirePermission('ai.assistant.use') async propose(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = closed(body, ['action', 'origin', 'arguments'], 'body');
    if (!ACTIONS.includes(b.action as ProposalAction)) throw bad('action: must be receipt.create or customer.create');
    if (!ORIGINS.includes(b.origin as ProposalOrigin)) throw bad('origin: must be model or typed');
    const action = b.action as ProposalAction;
    res.status(201);
    return this.write(req, res, this.scope(req, 'ai.assistant.propose'), async (tx) => {
      // a receipt is always dated by the server; the request cannot choose the date
      const args =
        action === 'receipt.create'
          ? { ...closed(b.arguments, ['customerId', 'branchId', 'modeCode', 'amount', 'reference'], 'arguments'), receiptDate: await todayOf(tx) }
          : closed(b.arguments, ['name', 'mobile', 'village', 'gstin'], 'arguments');
      const payload = normalisePayload(action, args);
      const display = await buildDisplay(tx, action, payload);
      const v = await proposeAssistantWrite(tx, this.caller(req), {
        origin: b.origin as ProposalOrigin,
        action,
        payload,
        display,
        toolVersion: TOOL_VERSION,
        policyVersion: POLICY_VERSION,
        chatReceiptLimit: this.receiptLimit,
        writesEnabled: this.writesEnabled,
      });
      return {
        proposalId: v.id,
        display: v.display,
        payloadHash: v.payloadHash,
        expiresAt: v.expiresAt,
        tier: v.tier,
        // D-T3b-05: a receipt needs a recent sign-in at approval; the answer is computed on the server
        stepUp: action === 'receipt.create' ? { required: true, satisfied: strictFreshAuthOk(req) } : { required: false, satisfied: true },
      };
    });
  }

  @Get('assistant/proposals/:id') @RequirePermission('ai.assistant.use') get(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getAssistantProposal(tx, id));
  }

  /** ACR-011: the path is the contract's `/approval`; the body carries the hash the person saw. */
  @Post('assistant/proposals/:id/approval') @HttpCode(200) @RequirePermission('ai.assistant.use') async approval(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const confirmation = closed(closed(body, ['confirmation'], 'body').confirmation, ['payloadHash'], 'confirmation');
    const out = await this.write(req, res, this.scope(req, 'ai.assistant.approve'), (tx) =>
      approveAssistantProposal(tx, this.caller(req), id, {
        payloadHash: confirmation.payloadHash,
        stepUpSatisfied: strictFreshAuthOk(req),
        writesEnabled: this.writesEnabled,
      }),
    );
    // a wrong hash is recorded by the application and answered here, after the record was committed
    if (out.status === 'refused') throw new DomainError(out.code, out.message);
    return { approvalId: out.proposal.id, expiresAt: out.proposal.expiresAt };
  }

  /** ACR-012: executes once. Whatever the idempotency keys, one proposal has at most one business effect (row lock and state change in the same transaction as the write). */
  @Post('assistant/proposals/:id/execute') @HttpCode(200) @RequirePermission('ai.assistant.use') async execute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = closed(body ?? {}, ['proposalId', 'approvalId'], 'body');
    for (const k of ['proposalId', 'approvalId']) if (b[k] !== undefined && b[k] !== id) throw bad(`${k}: must equal the proposal in the path`);
    const caller = this.caller(req);
    // E4: a repeat with the same key is answered from the stored response without running the function below, so authorization is checked here first, every time
    await this.read(req, (tx) => assertMayReadProposalResult(tx, caller, id));
    const out = await this.write(req, res, this.scope(req, 'ai.assistant.execute'), (tx) =>
      executeAssistantProposal(tx, caller, id, {
        ports: writePorts(caller.branchScope),
        writesEnabled: this.writesEnabled,
        chatReceiptLimit: this.receiptLimit,
      }),
    );
    if (out.status === 'failed') throw new DomainError(out.code, out.message);
    return { result: out.result, verification: out.verification };
  }

  @Post('assistant/proposals/:id/cancel') @HttpCode(200) @RequirePermission('ai.assistant.use') async cancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
  ) {
    const out = await withTenant(this.pool, toRequestContext(req.subject!, req.correlationId ?? 'unknown'), (tx) =>
      cancelAssistantProposal(tx, this.caller(req), id),
    );
    return { state: out.proposal.state };
  }
}
