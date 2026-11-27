// WP-T2b: the assistant's one turn, in one place. POST /assistant/chat and /assistant/chat/stream (assistant.controller.ts, now a thin edge) hand the request here. The order of a turn, unchanged:
// admit (per-person limit) -> validate the conversation -> guard (franchise switch, tool switch, quota; fails closed) -> ask the reasoning port -> record one decision-log row -> answer.
// The orchestrator never runs a tool: a tool call goes back to the browser, which performs it with the person's own token, so every permission check, row-level security rule and audit entry applies
// as for a person using the screens. It never reads or writes business data itself (a fitness test forbids it), and it records the size of the conversation and the tools asked for, never its text.
import { DomainError, withTenant } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import { assertAiAllowed, logInvocation, payloadHash } from '#ai';
import type { ReasoningPort, ReasoningResult } from '#ai';
import { withSpan } from '#observability';
import { SYSTEM, TOOLS, TOOL_NAMES, validateConversation } from './assistant-core.ts';
import type { Block, Cfg } from './assistant-core.ts';
import { ADMIT_PER_MINUTE, MAX_ANSWER_TOKENS } from './assistant-contract.ts';
import type { AssistantAnswer } from './assistant-contract.ts';
import { reviewToolRequests } from './assistant-catalogue.ts';
import { createReasoning } from './assistant-reasoning.ts';
import type { AuthedRequest } from './http.ts';
import { inc } from './metrics.ts';

/** Which system prompt and tool list answered: a hash of both, so a change to either shows in the decision log (UC-390). */
export const PROMPT_VERSION = payloadHash({ system: SYSTEM('', '', ''), tools: TOOLS }).slice(0, 16);
/** The model name recorded in the decision log and returned with every answer (UC-249). */
export const modelVersionOf = (cfg: Cfg | null): string => (cfg?.provider === 'claude-cli' ? 'claude-cli' : (cfg?.model ?? 'unknown'));

/** The part of the HTTP response the stream needs (an Express response). */
export interface SseRes {
  status(n: number): unknown;
  setHeader(k: string, v: string): unknown;
  flushHeaders?(): void;
  write(chunk: string): unknown;
  end(): unknown;
  on(event: 'close', fn: () => void): unknown;
}

type Mode = 'whole' | 'stream';
/** Labels of the turn counters are a fixed small set (metrics.ts rule): the mode and the outcome, never an id or a path. */
const countTurn = (mode: Mode, outcome: 'ok' | 'error' | 'refused'): void => inc('agro360_assistant_turns_total', { mode, outcome });

export class AssistantOrchestrator {
  private readonly cfg: Cfg | null;
  private readonly pool: Pool;
  private readonly port: ReasoningPort | null;
  private readonly hits = new Map<string, number[]>();
  /** `port` is injectable so tests can use a scripted stand-in; production passes none and the configured adapter is used. */
  constructor(cfg: Cfg | null, pool: Pool, port?: ReasoningPort) {
    this.cfg = cfg;
    this.pool = pool;
    this.port = port ?? (cfg ? createReasoning(cfg) : null);
  }

  /** M15 control (UC-270): the franchise switch, the tool switch and the monthly quota apply to the assistant like to every AI call. Fails closed. */
  private guard(req: AuthedRequest): Promise<void> {
    return withTenant(this.pool, toRequestContext(req.subject!, req.correlationId ?? 'unknown'), (tx) => assertAiAllowed(tx, 'ai.assistant_chat'));
  }
  /** WP-T3d: what the model asked for is only a request; unknown tools, malformed arguments and tools the person's role does not allow never reach the browser (counted by reason, never by text). */
  private review(req: AuthedRequest, out: ReasoningResult): { content: Block[]; stopReason: string } {
    const r = reviewToolRequests(out.content as Block[], out.stopReason, req.subject!.permissions, this.cfg?.allowWrites === true);
    for (const f of r.refusals) inc('agro360_assistant_tool_refusals_total', { reason: f.reason });
    return r;
  }

  /** UC-390: one row per turn with the size of the conversation and the tools the model asked for; never the text of the conversation. */
  private async record(req: AuthedRequest, outcome: 'OK' | 'ERROR', messages: number, content: Block[], ms: number): Promise<void> {
    const tools = content.filter((b) => b.type === 'tool_use').map((b) => String(b.name));
    for (const t of tools) if (TOOL_NAMES.has(t)) inc('agro360_assistant_tool_requests_total', { tool: t });
    await withTenant(this.pool, toRequestContext(req.subject!, req.correlationId ?? 'unknown'), (tx) =>
      logInvocation(tx, {
        tool: 'ai.assistant_chat',
        modelVersion: modelVersionOf(this.cfg),
        promptVersion: PROMPT_VERSION,
        outcome,
        input: { messages },
        output: { tools, blocks: content.length },
        summary: tools.length ? 'asked for ' + tools.join(', ') : 'answered',
        durationMs: ms,
      }),
    );
  }

  /** At most 30 assistant requests a minute for one person, whether they ask for a whole answer or a streamed one. */
  private admit(req: AuthedRequest): void {
    const user = req.subject!.userId;
    const now = Date.now();
    const recent = (this.hits.get(user) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= ADMIT_PER_MINUTE) throw new DomainError('RATE_LIMITED', 'too many assistant requests; wait a minute');
    recent.push(now);
    this.hits.set(user, recent);
  }

  /** Everything before the reasoning call. Any refusal here is counted once and rethrown unchanged. */
  private async prepare(req: AuthedRequest, body: unknown, mode: Mode) {
    try {
      if (!this.cfg || !this.port) throw new DomainError('ASSISTANT_NOT_CONFIGURED', 'the AI assistant needs ANTHROPIC_API_KEY on the server');
      this.admit(req);
      const conv = validateConversation(body);
      await withSpan('assistant.guard', { mode }, () => this.guard(req));
      return { conv, port: this.port, cfg: this.cfg };
    } catch (e) {
      countTurn(mode, 'refused');
      throw e;
    }
  }

  /** G22: business writes through the assistant (class C tools, and the browser's own typed write commands) are allowed only when the server says so; anything else is blocked. */
  capabilities(): { chatWrites: boolean; approvalRequired: boolean } {
    const on = this.cfg?.allowWrites === true;
    // ACR-015: when chat writes are on, every one of them goes through the server-side proposal, approval and execution; with them off there is nothing to approve
    return { chatWrites: on, approvalRequired: on };
  }

  /** The answer of the model to the conversation so far: { content: blocks, stopReason, versions }. Every signed-in person may use it; what its tools can do is decided by the API. */
  async chat(req: AuthedRequest, body: unknown): Promise<AssistantAnswer> {
    const { conv, port } = await this.prepare(req, body, 'whole');
    const { messages, today, lang } = conv;
    const started = Date.now();
    let out: ReasoningResult;
    try {
      out = await withSpan('assistant.reasoning', { mode: 'whole' }, () =>
        port.complete({ system: SYSTEM(today, 'the signed-in user', lang), messages, tools: TOOLS, maxTokens: MAX_ANSWER_TOKENS }),
      );
    } catch (e) {
      countTurn('whole', 'error');
      await this.record(req, 'ERROR', messages.length, [], Date.now() - started);
      throw e;
    }
    const rev = this.review(req, out);
    await withSpan('assistant.record', { mode: 'whole' }, () => this.record(req, 'OK', messages.length, rev.content, Date.now() - started));
    countTurn('whole', 'ok');
    return { content: rev.content, stopReason: rev.stopReason, modelVersion: modelVersionOf(this.cfg), promptVersion: PROMPT_VERSION };
  }

  /**
   * The same answer, streamed (UC-249) as server-sent events: `text` events carry the words as the model writes them, and one final `done` event carries the whole answer (blocks, stop reason,
   * versions); that last event is the answer, the `text` events are only a preview of it. Everything before the first event (the key, the rate limit, the kill switch, the quota, a bad conversation,
   * a refusal by the model's service) is an ordinary JSON error with its status; once the stream has begun a failure is an `error` event with a fixed sentence.
   */
  async chatStream(req: AuthedRequest, body: unknown, res: SseRes): Promise<void> {
    const { conv, port, cfg } = await this.prepare(req, body, 'stream');
    const { messages, today, lang } = conv;
    const started = Date.now();
    const meta = { modelVersion: modelVersionOf(cfg), promptVersion: PROMPT_VERSION };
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
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
      const out = await withSpan('assistant.reasoning', { mode: 'stream' }, () =>
        port.stream({ system: SYSTEM(today, 'the signed-in user', lang), messages, tools: TOOLS, maxTokens: MAX_ANSWER_TOKENS }, gone.signal, {
          onOpen: begin,
          onText: (text) => send('text', { text }),
        }),
      );
      const rev = this.review(req, out);
      await withSpan('assistant.record', { mode: 'stream' }, () => this.record(req, 'OK', messages.length, rev.content, Date.now() - started));
      begin(); // a capability that answers whole (the development program) opens the stream here, with the done event alone
      send('done', { content: rev.content, stopReason: rev.stopReason, ...meta });
      countTurn('stream', 'ok');
    } catch (e) {
      countTurn('stream', 'error');
      if (!open) {
        // before the first byte: an ordinary JSON error with its status (the decision log still gets its row)
        await this.record(req, 'ERROR', messages.length, [], Date.now() - started);
        throw e;
      }
      await this.record(req, 'ERROR', messages.length, [], Date.now() - started).catch(() => undefined);
      // the provider's own error text can name the key or the account: only a fixed sentence goes to the browser
      send('error', { code: 'ASSISTANT_UNAVAILABLE', message: e instanceof DomainError ? e.message : 'the AI service stopped answering' });
    } finally {
      if (open) res.end();
    }
  }
}
