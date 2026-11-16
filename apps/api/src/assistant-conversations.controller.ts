// Assistant conversations API (Prompt 13, WP-13-02). A person's own conversations only: the franchise is the session's (never a request value) and the owner check is in every query, so
// another person's conversation, another franchise's and a missing one all answer "not found". Only the text of a turn is stored (redacted); the usage summary is for governance.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  appendMessage,
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  listMessages,
  redactSecrets,
  renameConversation,
  setConversationStatus,
  usageSummary,
} from '#ai';
import { RequirePermission } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { PG_POOL } from './tokens.ts';

const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const whole = (v: string | undefined, field: string, max: number): number | undefined => {
  if (v === undefined) return undefined;
  if (!/^\d{1,9}$/.test(v) || Number(v) > max) throw bad(field, 'must be a whole number in range');
  return Number(v);
};
const one = (v: string | string[] | undefined, field: string): string | undefined => {
  if (Array.isArray(v)) throw bad(field, 'give it once');
  return v;
};
const only = (b: unknown, allowed: string[]): Record<string, unknown> => {
  if (typeof b !== 'object' || b === null || Array.isArray(b)) throw bad('body', 'must be an object');
  for (const k of Object.keys(b)) if (!allowed.includes(k)) throw bad(k, 'not accepted');
  return b as Record<string, unknown>;
};
const str = (v: unknown, field: string): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw bad(field, 'must be text');
  return v;
};

@Controller()
export class AssistantConversationsController {
  private readonly pool: Pool;
  constructor(@Inject(PG_POOL) pool: Pool) {
    this.pool = pool;
  }
  private run<T>(req: AuthedRequest, fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
    return withTenant(this.pool, toRequestContext(req.subject!, req.correlationId ?? 'unknown'), fn);
  }

  @Post('assistant/conversations') @HttpCode(201) @RequirePermission('ai.assistant.use') create(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = only(body ?? {}, ['title', 'language']);
    const title = str(b.title, 'title');
    const language = str(b.language, 'language');
    return this.run(req, (tx) =>
      createConversation(tx, { ...(title !== undefined ? { title } : {}), ...(language !== undefined ? { language } : {}) }, redactSecrets),
    );
  }

  @Get('assistant/conversations') @RequirePermission('ai.assistant.use') list(
    @Req() req: AuthedRequest,
    @Query() q: Record<string, string | string[] | undefined>,
  ) {
    for (const k of Object.keys(q)) if (!['status', 'limit', 'before'].includes(k)) throw bad(k, 'not accepted');
    const status = one(q.status, 'status');
    if (status !== undefined && status !== 'ACTIVE' && status !== 'ARCHIVED') throw bad('status', 'must be ACTIVE or ARCHIVED');
    const before = one(q.before, 'before');
    if (before !== undefined && Number.isNaN(Date.parse(before))) throw bad('before', 'must be a timestamp');
    const limit = whole(one(q.limit, 'limit'), 'limit', 100);
    return this.run(req, (tx) =>
      listConversations(tx, { ...(status ? { status } : {}), ...(limit !== undefined ? { limit } : {}), ...(before ? { before } : {}) }),
    );
  }

  /** Governance: the franchise's assistant usage (tokens, latency percentiles, outcomes). Counts only. */
  @Get('assistant/usage') @RequirePermission('ai.governance.manage') usage(
    @Req() req: AuthedRequest,
    @Query() q: Record<string, string | string[] | undefined>,
  ) {
    for (const k of Object.keys(q)) if (k !== 'days') throw bad(k, 'not accepted');
    const days = whole(one(q.days, 'days'), 'days', 365);
    return this.run(req, (tx) => usageSummary(tx, days ?? 30));
  }

  @Get('assistant/conversations/:id') @RequirePermission('ai.assistant.use') get(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.run(req, (tx) => getConversation(tx, id));
  }

  @Patch('assistant/conversations/:id') @RequirePermission('ai.assistant.use') async patch(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const b = only(body, ['title', 'status']);
    const title = str(b.title, 'title');
    const status = b.status;
    if (title === undefined && status === undefined) throw bad('body', 'nothing to change');
    if (status !== undefined && status !== 'ACTIVE' && status !== 'ARCHIVED') throw bad('status', 'must be ACTIVE or ARCHIVED');
    return this.run(req, async (tx) => {
      let c = await getConversation(tx, id);
      if (title !== undefined) c = await renameConversation(tx, id, title, redactSecrets);
      if (status !== undefined) c = await setConversationStatus(tx, id, status);
      return c;
    });
  }

  @Delete('assistant/conversations/:id') @HttpCode(204) @RequirePermission('ai.assistant.use') async remove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
  ) {
    await this.run(req, (tx) => deleteConversation(tx, id));
  }

  @Get('assistant/conversations/:id/messages') @RequirePermission('ai.assistant.use') messages(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: Record<string, string | string[] | undefined>,
  ) {
    for (const k of Object.keys(q)) if (!['afterSeq', 'limit'].includes(k)) throw bad(k, 'not accepted');
    const afterSeq = whole(one(q.afterSeq, 'afterSeq'), 'afterSeq', 1_000_000);
    const limit = whole(one(q.limit, 'limit'), 'limit', 100);
    return this.run(req, (tx) => listMessages(tx, id, { ...(afterSeq !== undefined ? { afterSeq } : {}), ...(limit !== undefined ? { limit } : {}) }));
  }

  /** Stores a person's own message (a note or a pending question). The assistant's answers are stored by the chat endpoint, never accepted from a client. */
  @Post('assistant/conversations/:id/messages') @HttpCode(201) @RequirePermission('ai.assistant.use') async post(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const b = only(body, ['content', 'clientMsgId']);
    const content = str(b.content, 'content');
    if (content === undefined) throw bad('content', 'is required');
    const clientMsgId = str(b.clientMsgId, 'clientMsgId');
    const r = await this.run(req, (tx) =>
      appendMessage(tx, id, { role: 'user', content, ...(clientMsgId !== undefined ? { clientMsgId } : {}) }, redactSecrets),
    );
    return { ...r.message, duplicate: r.duplicate };
  }
}
