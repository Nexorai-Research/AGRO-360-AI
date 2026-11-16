// Assistant proposals and memory API (Prompt 13). A proposal records and binds the approval of a command card to the hash of its parameters (the tools still run in the browser with the
// person's own token: this does not replace API permissions). Memory is the person's own preferences. Both: the franchise is the session's, the owner check is in every query, so another
// person's id is "not found"; unknown body fields are refused. A refusal that must leave a record (expired, changed parameters) is answered with 409 after the transaction committed.
import { Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import { createProposal, decideProposal, forgetAllMemory, forgetMemory, listMemory, listProposals, recordProposalResult, setMemory } from '#ai';
import type { ProposalTransition } from '#ai';
import { RequirePermission } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { PG_POOL } from './tokens.ts';

const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const only = (b: unknown, allowed: string[]): Record<string, unknown> => {
  if (typeof b !== 'object' || b === null || Array.isArray(b)) throw bad('body', 'must be an object');
  for (const k of Object.keys(b)) if (!allowed.includes(k)) throw bad(k, 'not accepted');
  return b as Record<string, unknown>;
};
const one = (v: string | string[] | undefined, field: string): string | undefined => {
  if (Array.isArray(v)) throw bad(field, 'give it once');
  return v;
};
const STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'EXPIRED', 'INVALIDATED', 'EXECUTED', 'FAILED'] as const;

/** After the commit: 200 with the proposal, or 409 whose text starts with the code (PROPOSAL_CHANGED, PROPOSAL_EXPIRED, ...). */
const answer = (t: ProposalTransition): { id: string; status: string; late?: boolean } => {
  if (t.conflict) throw new ConflictException(`${t.conflict.code}: ${t.conflict.message}`);
  return { id: t.proposal.id, status: t.proposal.status, ...(t.proposal.outcome ? { late: t.proposal.late } : {}) };
};

@Controller()
export class AssistantProposalsController {
  private readonly pool: Pool;
  constructor(@Inject(PG_POOL) pool: Pool) {
    this.pool = pool;
  }
  private run<T>(req: AuthedRequest, fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
    return withTenant(this.pool, toRequestContext(req.subject!, req.correlationId ?? 'unknown'), fn);
  }

  @Post('assistant/proposals') @HttpCode(201) @RequirePermission('identity.session.view') async create(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = only(body, ['tool', 'args', 'conversationId']);
    if (typeof b.tool !== 'string') throw bad('tool', 'is required');
    if (b.args === undefined) throw bad('args', 'is required');
    if (b.conversationId !== undefined && typeof b.conversationId !== 'string') throw bad('conversationId', 'must be text');
    const p = await this.run(req, (tx) =>
      createProposal(tx, { tool: b.tool as string, args: b.args, ...(b.conversationId !== undefined ? { conversationId: b.conversationId as string } : {}) }),
    );
    return { id: p.id, status: p.status, expiresAt: p.expiresAt, paramsHash: p.paramsHash };
  }

  @Get('assistant/proposals') @RequirePermission('identity.session.view') list(
    @Req() req: AuthedRequest,
    @Query() q: Record<string, string | string[] | undefined>,
  ) {
    for (const k of Object.keys(q)) if (!['status', 'limit'].includes(k)) throw bad(k, 'not accepted');
    const status = one(q.status, 'status');
    if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) throw bad('status', `must be one of ${STATUSES.join(', ')}`);
    const l = one(q.limit, 'limit');
    if (l !== undefined && (!/^\d{1,3}$/.test(l) || Number(l) < 1 || Number(l) > 50)) throw bad('limit', 'must be a whole number from 1 to 50');
    return this.run(req, (tx) => listProposals(tx, { ...(status ? { status: status as (typeof STATUSES)[number] } : {}), ...(l ? { limit: Number(l) } : {}) }));
  }

  @Post('assistant/proposals/:id/decision') @HttpCode(200) @RequirePermission('identity.session.view') async decision(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const b = only(body, ['decision', 'args']);
    if (b.decision !== 'APPROVE' && b.decision !== 'REJECT') throw bad('decision', 'must be APPROVE or REJECT');
    if (b.args === undefined) throw bad('args', 'is required');
    const t = await this.run(req, (tx) => decideProposal(tx, id, b.decision as 'APPROVE' | 'REJECT', b.args));
    return answer(t);
  }

  @Post('assistant/proposals/:id/result') @HttpCode(200) @RequirePermission('identity.session.view') async result(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const b = only(body, ['outcome', 'ref']);
    if (b.outcome !== 'EXECUTED' && b.outcome !== 'FAILED') throw bad('outcome', 'must be EXECUTED or FAILED');
    if (b.ref !== undefined && typeof b.ref !== 'string') throw bad('ref', 'must be text');
    const t = await this.run(req, (tx) => recordProposalResult(tx, id, b.outcome as 'EXECUTED' | 'FAILED', b.ref as string | undefined));
    return answer(t);
  }

  // ---- memory: the person's own preferences ----
  @Get('assistant/memory') @RequirePermission('identity.session.view') memory(@Req() req: AuthedRequest) {
    return this.run(req, (tx) => listMemory(tx));
  }

  @Put('assistant/memory/:key') @HttpCode(200) @RequirePermission('identity.session.view') async setPref(
    @Req() req: AuthedRequest,
    @Param('key') key: string,
    @Body() body: unknown,
  ) {
    const b = only(body, ['value']);
    if (typeof b.value !== 'string') throw bad('value', 'is required');
    return this.run(req, (tx) => setMemory(tx, key, b.value as string));
  }

  @Delete('assistant/memory/:key') @HttpCode(204) @RequirePermission('identity.session.view') async forgetOne(
    @Req() req: AuthedRequest,
    @Param('key') key: string,
  ) {
    await this.run(req, (tx) => forgetMemory(tx, key));
  }

  @Delete('assistant/memory') @HttpCode(204) @RequirePermission('identity.session.view') async forgetAll(@Req() req: AuthedRequest) {
    await this.run(req, (tx) => forgetAllMemory(tx));
  }
}
