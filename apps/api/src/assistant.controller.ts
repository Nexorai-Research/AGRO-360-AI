// AI assistant brain: POST /assistant/chat. The browser sends the conversation; this endpoint adds the system prompt and the tool list, asks the Claude model what to do
// next and returns its answer (text and/or tool calls). It never runs a tool itself: a tool call goes back to the browser, which performs it against the normal API
// with the signed-in person's own token - so every permission check, row-level security rule and audit entry applies exactly as for a person using the screens.
// Anything that changes data is confirmed by the person in the browser before it runs (the model cannot skip that step: it is not a server decision).
// The API key stays on the server (ANTHROPIC_API_KEY); without it the endpoint answers 503 and the web app falls back to its built-in rules.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Body, Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  CircuitBreaker,
  UsageMeter,
  FragmentStreamer,
  appendMessage,
  assertRequestSize,
  checkSharedLimits,
  getAssistantPreferences,
  getConversation,
  logInvocation,
  assertAiAllowed,
  mayRetry,
  normalizeProviderError,
  parseProviderResponse,
  payloadHash,
  recordUsage,
  redactSecrets,
  retryDelayMs,
  selectModel,
} from '#ai';
import { SYSTEM, SseParser, StreamAssembler, TOOLS, cliPrompt, cliSystem, parseCliReply, validateConversation } from './assistant-core.ts';
import type { Block, Cfg, StreamResult } from './assistant-core.ts';
import { isContinuation, lastTypedText, policyNote, prepareConversation, screenReply } from './assistant-harden.ts';
import type { Prepared, Screened } from './assistant-harden.ts';
import type { AuthedRequest } from './http.ts';
import { RequirePermission } from './http.ts';
import { ASSISTANT_CONFIG, PG_POOL } from './tokens.ts';

/** Asks the Claude Code program (no tools, no project files, a fresh empty folder) and returns the text it printed. */
export function askClaudeCli(cfg: Cfg, system: string, prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [
      '-p',
      '--output-format',
      'json',
      '--no-session-persistence',
      '--tools',
      '',
      '--disable-slash-commands',
      '--strict-mcp-config',
      '--system-prompt',
      system,
    ];
    if (cfg.model) args.push('--model', cfg.model);
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // use the signed-in Claude Code account, not a key that may be in the environment
    const child = spawn(cfg.cliPath, args, { cwd: mkdtempSync(join(tmpdir(), 'agro-assistant-')), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => child.kill(), 120_000);
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.on('error', () => (clearTimeout(timer), reject(new Error('claude program not found'))));
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out) as { result?: unknown; is_error?: boolean };
        if (code === 0 && !j.is_error && typeof j.result === 'string') return resolve(j.result);
      } catch {
        /* fall through */
      }
      reject(new Error(`claude program failed (${code})`));
    });
    child.stdin.end(prompt);
  });
}

/** The fixed sentence for a person who is cooled down (never includes what they sent). The signals age out by themselves after 5 minutes. */
export const ABUSE_MESSAGE = 'too many refused or unsafe requests from you; the assistant is paused for you for a few minutes';

/** Which system prompt and tool list answered: a hash of both, so a change to either shows in the decision log (UC-390). */
export const PROMPT_VERSION = payloadHash({ system: SYSTEM('', '', ''), tools: TOOLS }).slice(0, 16);
/** The model name recorded in the decision log and returned with every answer (UC-249). */
export const modelVersionOf = (cfg: Cfg | null): string => (cfg?.provider === 'claude-cli' ? 'claude-cli' : (cfg?.model ?? 'unknown'));

/** The part of the HTTP response the stream needs (an Express response). */
interface SseRes {
  status(n: number): unknown;
  setHeader(k: string, v: string): unknown;
  flushHeaders?(): void;
  write(chunk: string): unknown;
  end(): unknown;
  on(event: 'close', fn: () => void): unknown;
}

@Controller()
export class AssistantController {
  private readonly cfg: Cfg | null;
  private readonly hits = new Map<string, number[]>();
  private readonly pool: Pool;
  private readonly meter = new UsageMeter(() => Date.now());
  private readonly breaker = new CircuitBreaker(() => Date.now());
  constructor(@Inject(ASSISTANT_CONFIG) cfg: Cfg | null, @Inject(PG_POOL) pool: Pool) {
    this.cfg = cfg;
    this.pool = pool;
  }

  /** The meter key: one person in one franchise, so a bad actor never blocks the franchise. */
  private who(req: AuthedRequest): string {
    return `${req.subject!.tenantId!}:${req.subject!.userId}`;
  }
  private ctx(req: AuthedRequest) {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  /** M15 control (UC-270): the franchise switch, the tool switch and the monthly quota apply to the assistant like to every AI call. Fails closed. */
  private guard(req: AuthedRequest): Promise<void> {
    return withTenant(this.pool, this.ctx(req), (tx) => assertAiAllowed(tx, 'ai.assistant_chat'));
  }

  /** At most 30 assistant requests a minute for one person, whether they ask for a whole answer or a streamed one. */
  private admit(req: AuthedRequest): void {
    const user = req.subject!.userId;
    const now = Date.now();
    const recent = (this.hits.get(user) ?? []).filter((t) => now - t < 60_000);
    // forget people who have gone quiet, so the map holds only the last minute's users instead of everyone ever seen
    if (this.hits.size > 500) for (const [k, v] of this.hits) if (v.length === 0 || now - v[v.length - 1]! >= 60_000) this.hits.delete(k);
    if (recent.length >= 30) throw new DomainError('RATE_LIMITED', 'too many assistant requests; wait a minute');
    recent.push(now);
    this.hits.set(user, recent);
  }

  /** Everything decided before the model is asked: the conversation, the franchise limits, the size, the intent, the window and the system prompt. */
  private async prepare(req: AuthedRequest, body: unknown) {
    this.admit(req);
    const { messages, today, lang } = validateConversation(body);
    const b = (body ?? {}) as Record<string, unknown>;
    const conversationId = typeof b.conversationId === 'string' ? b.conversationId : null;
    const clientMsgId = typeof b.clientMsgId === 'string' ? b.clientMsgId : undefined;
    await this.guard(req);
    // a conversation id must be the caller's own: another person's or franchise's is "not found" (checked before any model call)
    if (conversationId) {
      const c = await withTenant(this.pool, this.ctx(req), (tx) => getConversation(tx, conversationId));
      // an archived conversation takes no new turn: refused before any model call (same code as appendMessage)
      if (c.status !== 'ACTIVE') throw new DomainError('CONVERSATION_ARCHIVED', 'this conversation is archived');
    }
    // a person who keeps probing (denied tools, injection attempts) is cooled down on their own; the rest of the franchise is not affected
    const who = this.who(req);
    const abuse = this.meter.abuseSignals(who);
    if (abuse.flag) {
      await withTenant(this.pool, this.ctx(req), (tx) =>
        recordUsage(tx, {
          conversationId,
          model: this.modelName(),
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: 0,
          costMicros: null,
          outcome: 'BLOCKED',
          securityFlags: ['abuse'],
        }),
      ).catch(() => undefined);
      throw new DomainError('RATE_LIMITED', ABUSE_MESSAGE);
    }
    // the franchise ceilings are counted from the usage rows, so every API instance sees the same numbers
    const lim = await withTenant(this.pool, this.ctx(req), (tx) => checkSharedLimits(tx));
    if (!lim.ok) throw new DomainError('RATE_LIMITED', 'the AI assistant is busy for this franchise; try again shortly');
    // the person's saved preferences (their own); a failure never blocks the chat
    const prefs = await withTenant(this.pool, this.ctx(req), (tx) => getAssistantPreferences(tx)).catch(
      () => ({}) as { language?: string; verbosity?: string },
    );
    const prep = prepareConversation(messages, lang, prefs.language);
    // a turn that started from an opened link (a phone shortcut) may be answered and may read data, but the model may not propose a command tool for it
    if (b.origin === 'link') prep.actionRequested = false;
    // abuse is what the PERSON typed: an injection phrase found in retrieved data is logged but does not count against them
    if (prep.flags.some((f) => f.startsWith('injection:') && f !== 'injection:tool_result')) this.meter.noteInjectionHit(who);
    const system = SYSTEM(today, 'the signed-in user', lang) + policyNote(prep.lang, prefs.verbosity);
    assertRequestSize({ messages: prep.messages, system }, { maxInputTokens: 60_000 });
    return { messages, prep, system, conversationId, clientMsgId };
  }

  private modelName(): string {
    const cfg = this.cfg!;
    if (cfg.provider === 'claude-cli') return 'claude-cli';
    // only the configured model is approved; a fallback model would have to be added to this list by a decision (none is configured)
    return selectModel({ primary: cfg.model, allowed: [cfg.model] }, false);
  }

  /** One call to the model service with the circuit breaker, a bounded retry for outages (the call changes nothing, so a retry cannot repeat an action) and a strict check of the reply. */
  private async callApi(
    cfg: Cfg,
    system: string,
    messages: Prepared['messages'],
  ): Promise<{ content: Block[]; stopReason: string; usage: { inputTokens: number; outputTokens: number } }> {
    if (!this.breaker.allow()) throw new DomainError('ASSISTANT_UNAVAILABLE', 'the AI service is temporarily unavailable');
    for (let attempt = 0; ; attempt++) {
      let category: ReturnType<typeof normalizeProviderError>;
      try {
        const r = await fetch(`${cfg.baseUrl}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: this.modelName(), max_tokens: 1024, system, tools: TOOLS, messages }),
          signal: AbortSignal.timeout(60_000),
        });
        if (r.ok) {
          const parsed = parseProviderResponse(await r.json());
          this.breaker.success();
          return parsed;
        }
        category = normalizeProviderError(r.status);
      } catch (e) {
        category = normalizeProviderError(undefined, e);
      }
      // the provider's own error text can name the key or the account: only the fixed sentence goes to the browser
      // AUTH and BAD_REQUEST mean the provider answered (our key or request is wrong): that is not an outage, and a half-open probe must be released, never left pending
      if (category.category !== 'AUTH' && category.category !== 'BAD_REQUEST') this.breaker.failure();
      else this.breaker.success();
      if (!mayRetry({ category: category.category, attempt, hadConsequentialCall: false }))
        throw new DomainError('ASSISTANT_UNAVAILABLE', category.publicMessage, { category: category.category });
      await new Promise((r) => setTimeout(r, retryDelayMs(attempt, Math.random)));
      if (!this.breaker.allow()) throw new DomainError('ASSISTANT_UNAVAILABLE', 'the AI service is temporarily unavailable');
    }
  }

  /** UC-390 + Prompt 13: one decision-log row (hashes and counts) and one usage row (tokens, latency, outcome class, intent, security flags); never the text of the conversation. */
  private async record(
    req: AuthedRequest,
    r: {
      outcome: 'OK' | 'ERROR';
      messages: number;
      content: Block[];
      ms: number;
      prep?: Prepared;
      screened?: Screened;
      usage?: { inputTokens: number; outputTokens: number };
      category?: string;
      conversationId?: string | null;
    },
  ): Promise<void> {
    const tools = r.content.filter((b) => b.type === 'tool_use').map((b) => String(b.name));
    const blocked = r.screened?.blocked.map((x) => `${x.name}:${x.why}`) ?? [];
    const flags = [...(r.prep?.flags ?? []), ...(r.screened?.issues ?? []).map((i) => `answer:${i}`), ...blocked.map((x) => `blocked:${x}`)];
    const usage = r.usage ?? { inputTokens: 0, outputTokens: 0 };
    const tenant = this.who(req);
    this.meter.record(tenant, { ...usage, latencyMs: r.ms, ok: r.outcome === 'OK', ...(r.category ? { category: r.category } : {}) });
    if (blocked.length) this.meter.noteDeniedTool(tenant);
    await withTenant(this.pool, this.ctx(req), async (tx) => {
      await logInvocation(tx, {
        tool: 'ai.assistant_chat',
        modelVersion: modelVersionOf(this.cfg),
        promptVersion: PROMPT_VERSION,
        outcome: r.outcome,
        input: { messages: r.messages, intent: r.prep?.intent ?? null },
        output: { tools, blocks: r.content.length, blocked: blocked.length },
        summary: (blocked.length ? 'refused ' + blocked.length + ' tool call(s); ' : '') + (tools.length ? 'asked for ' + tools.join(', ') : 'answered'),
        durationMs: r.ms,
      });
      await recordUsage(tx, {
        conversationId: r.conversationId ?? null,
        model: this.modelName(),
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        latencyMs: r.ms,
        costMicros: null, // no price is configured: a cost is never invented
        outcome: r.outcome === 'ERROR' ? 'ERROR' : blocked.length ? 'BLOCKED' : 'OK',
        ...(r.category ? { errorCategory: r.category } : {}),
        ...(r.prep ? { intent: r.prep.intent } : {}),
        securityFlags: flags.slice(0, 10).map((f) => f.slice(0, 60)),
      });
    });
  }

  /** Stores the person's message and the assistant's answer text in the conversation (redacted); a repeated clientMsgId stores nothing twice. */
  private async persist(
    req: AuthedRequest,
    conversationId: string | null,
    clientMsgId: string | undefined,
    userText: string,
    content: Block[],
    screened: Screened,
    continuation = false,
  ): Promise<void> {
    if (!conversationId || (!continuation && !userText.trim())) return;
    const answer = content
      .filter((b) => b.type === 'text')
      .map((b) => String(b.text))
      .join('\n')
      .trim();
    await withTenant(this.pool, this.ctx(req), async (tx) => {
      // a continuation round (the last message is a tool result) belongs to a question already stored: only the answer text is added, the question is not stored again
      if (!continuation) {
        const u = await appendMessage(tx, conversationId, { role: 'user', content: userText, ...(clientMsgId ? { clientMsgId } : {}) }, redactSecrets);
        if (u.duplicate) return;
      }
      if (!answer) return;
      const kind = screened.blocked.length ? 'REFUSAL' : screened.toolPolicy.some((t) => t.needsApproval) ? 'PROPOSAL' : 'TEXT';
      await appendMessage(tx, conversationId, { role: 'assistant', content: answer, kind }, redactSecrets);
    });
  }

  private answer(screened: Screened, stopReason: string, prep: Prepared) {
    return {
      content: screened.content,
      stopReason: screened.content.some((b) => b.type === 'tool_use') ? 'tool_use' : stopReason === 'tool_use' ? 'end_turn' : stopReason,
      modelVersion: modelVersionOf(this.cfg),
      promptVersion: PROMPT_VERSION,
      toolPolicy: screened.toolPolicy,
      language: prep.lang,
      intent: prep.intent,
      needsClarification: prep.route.needsClarification,
    };
  }

  /** The answer of the model to the conversation so far. Every signed-in person may use it; what its tools can do is decided by the API, and every tool call the model asks for is checked here first. */
  @Post('assistant/chat') @HttpCode(200) @RequirePermission('identity.session.view') async chat(@Req() req: AuthedRequest, @Body() body: unknown) {
    if (!this.cfg) throw new DomainError('ASSISTANT_NOT_CONFIGURED', 'the AI assistant needs ANTHROPIC_API_KEY on the server');
    const cfg = this.cfg;
    const { messages, prep, system, conversationId, clientMsgId } = await this.prepare(req, body);
    const started = Date.now();
    const fail = async (e: unknown): Promise<never> => {
      const category = e instanceof DomainError && typeof e.details?.category === 'string' ? e.details.category : 'UNAVAILABLE';
      await this.record(req, { outcome: 'ERROR', messages: messages.length, content: [], ms: Date.now() - started, prep, category, conversationId }).catch(
        () => undefined,
      );
      if (e instanceof DomainError) throw e;
      throw new DomainError('ASSISTANT_UNAVAILABLE', 'the AI assistant could not answer');
    };
    let raw: { content: Block[]; stopReason: string; usage: { inputTokens: number; outputTokens: number } };
    try {
      if (cfg.provider === 'claude-cli') {
        const content = parseCliReply(await askClaudeCli(cfg, cliSystem(system), cliPrompt(prep.messages)));
        raw = { content, stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } };
      } else raw = await this.callApi(cfg, system, prep.messages);
    } catch (e) {
      return fail(e);
    }
    const screened = screenReply(raw.content, messages, prep);
    await this.record(req, {
      outcome: 'OK',
      messages: messages.length,
      content: screened.content,
      ms: Date.now() - started,
      prep,
      screened,
      usage: raw.usage,
      conversationId,
    });
    await this.persist(req, conversationId, clientMsgId, lastTypedText(messages), screened.content, screened, isContinuation(messages));
    return this.answer(screened, raw.stopReason, prep);
  }

  /**
   * The same answer as POST /assistant/chat, streamed (UC-249) as server-sent events: `text` events carry the words a sentence at a time (cleaned of secrets and markup), and one final `done` event carries the whole
   * answer (blocks, stop reason, versions, tool policy); that last event is the answer, the `text` events are only a cleaned preview of it: the `done` event is fully checked
   * (tool calls screened, figures and success claims validated) and replaces the preview. Everything before the first event is an ordinary JSON error with its status; once the stream
   * has begun a failure is an `error` event. The Claude Code (CLI) provider cannot stream and answers with the `done` event alone.
   */
  @Post('assistant/chat/stream') @HttpCode(200) @RequirePermission('identity.session.view') async chatStream(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res() res: SseRes,
  ) {
    if (!this.cfg) throw new DomainError('ASSISTANT_NOT_CONFIGURED', 'the AI assistant needs ANTHROPIC_API_KEY on the server');
    const cfg = this.cfg;
    const { messages, prep, system, conversationId, clientMsgId } = await this.prepare(req, body);
    const started = Date.now();
    let open = false;
    const begin = (): void => {
      if (open) return;
      open = true;
      res.status(200);
      res.setHeader('content-type', 'text/event-stream; charset=utf-8');
      res.setHeader('cache-control', 'no-store, no-transform');
      res.setHeader('x-accel-buffering', 'no'); // a proxy must not hold the words back
      res.flushHeaders?.();
    };
    const send = (event: string, data: unknown): void => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        /* the person closed the page */
      }
    };
    const failRecord = (category: string): Promise<void> =>
      this.record(req, { outcome: 'ERROR', messages: messages.length, content: [], ms: Date.now() - started, prep, category, conversationId }).catch(
        () => undefined,
      );
    const finish = async (raw: { content: Block[]; stopReason: string; usage: { inputTokens: number; outputTokens: number } }): Promise<void> => {
      const screened = screenReply(raw.content, messages, prep);
      await this.record(req, {
        outcome: 'OK',
        messages: messages.length,
        content: screened.content,
        ms: Date.now() - started,
        prep,
        screened,
        usage: raw.usage,
        conversationId,
      });
      await this.persist(req, conversationId, clientMsgId, lastTypedText(messages), screened.content, screened, isContinuation(messages));
      send('done', this.answer(screened, raw.stopReason, prep));
    };
    if (cfg.provider === 'claude-cli') {
      let content: Block[];
      try {
        content = parseCliReply(await askClaudeCli(cfg, cliSystem(system), cliPrompt(prep.messages)));
      } catch (e) {
        await failRecord('UNAVAILABLE');
        if (e instanceof DomainError) throw e;
        throw new DomainError('ASSISTANT_UNAVAILABLE', 'the local Claude Code program could not answer');
      }
      begin();
      await finish({ content, stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } });
      res.end();
      return;
    }
    if (!this.breaker.allow()) throw new DomainError('ASSISTANT_UNAVAILABLE', 'the AI service is temporarily unavailable');
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    let r: Response;
    try {
      r = await fetch(`${cfg.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: this.modelName(), max_tokens: 1024, stream: true, system, tools: TOOLS, messages: prep.messages }),
        signal: AbortSignal.any([gone.signal, AbortSignal.timeout(90_000)]),
      });
    } catch (e) {
      if (!gone.signal.aborted) this.breaker.failure(); // a person closing the tab is not a provider failure
      const n = normalizeProviderError(undefined, e);
      await failRecord(n.category);
      throw new DomainError('ASSISTANT_UNAVAILABLE', n.publicMessage);
    }
    if (!r.ok || !r.body) {
      const n = normalizeProviderError(r.status);
      if (n.category !== 'AUTH' && n.category !== 'BAD_REQUEST') this.breaker.failure();
      else this.breaker.success();
      await failRecord(n.category);
      throw new DomainError('ASSISTANT_UNAVAILABLE', n.publicMessage);
    }
    begin();
    // the preview is released a sentence at a time and cleaned first (secrets, markup); the `done` event stays the authoritative answer
    const frag = new FragmentStreamer((text) => send('text', { text }));
    const asm = new StreamAssembler((text) => frag.push(text));
    const parser = new SseParser();
    const dec = new TextDecoder();
    let out: StreamResult;
    try {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const ev of parser.feed(dec.decode(value, { stream: true }))) asm.push(ev);
      }
      for (const ev of [...parser.feed(dec.decode()), ...parser.flush()]) asm.push(ev);
      out = asm.result();
      frag.flush();
      this.breaker.success();
    } catch (e) {
      // only a failure of the provider stream counts against the breaker: not a person closing the tab
      const closed = gone.signal.aborted;
      if (!closed) this.breaker.failure();
      await failRecord(closed ? 'CLIENT_CLOSED' : 'INVALID_RESPONSE');
      // the provider's own error text can name the key or the account: only a fixed sentence goes to the browser
      send('error', { code: 'ASSISTANT_UNAVAILABLE', message: e instanceof DomainError ? e.message : 'the AI service stopped answering' });
      res.end();
      return;
    }
    // our own bookkeeping (usage row, stored turn) is outside the provider try: a database problem is not a provider failure and never hides a good answer
    try {
      await finish(out);
    } catch {
      await failRecord('INTERNAL');
      send('error', { code: 'ASSISTANT_UNAVAILABLE', message: 'the answer could not be recorded; please try again' });
    } finally {
      res.end();
    }
  }
}
