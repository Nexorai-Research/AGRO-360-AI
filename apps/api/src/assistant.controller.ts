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
import { assertAiAllowed, logInvocation, payloadHash } from '#ai';
import { SYSTEM, SseParser, StreamAssembler, TOOLS, cliPrompt, cliSystem, parseCliReply, validateConversation } from './assistant-core.ts';
import type { Block, Cfg } from './assistant-core.ts';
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
  constructor(@Inject(ASSISTANT_CONFIG) cfg: Cfg | null, @Inject(PG_POOL) pool: Pool) {
    this.cfg = cfg;
    this.pool = pool;
  }

  /** M15 control (UC-270): the franchise switch, the tool switch and the monthly quota apply to the assistant like to every AI call. Fails closed. */
  private guard(req: AuthedRequest): Promise<void> {
    return withTenant(this.pool, toRequestContext(req.subject!, req.correlationId ?? 'unknown'), (tx) => assertAiAllowed(tx, 'ai.assistant_chat'));
  }
  /** UC-390: one row per turn with the size of the conversation and the tools the model asked for; never the text of the conversation. */
  private async record(req: AuthedRequest, outcome: 'OK' | 'ERROR', messages: number, content: Block[], ms: number): Promise<void> {
    const tools = content.filter((b) => b.type === 'tool_use').map((b) => String(b.name));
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
    if (recent.length >= 30) throw new DomainError('RATE_LIMITED', 'too many assistant requests; wait a minute');
    recent.push(now);
    this.hits.set(user, recent);
  }

  /** The answer of the model to the conversation so far: { content: blocks, stopReason }. Every signed-in person may use it; what its tools can do is decided by the API. */
  @Post('assistant/chat') @HttpCode(200) @RequirePermission('identity.session.view') async chat(@Req() req: AuthedRequest, @Body() body: unknown) {
    if (!this.cfg) throw new DomainError('ASSISTANT_NOT_CONFIGURED', 'the AI assistant needs ANTHROPIC_API_KEY on the server');
    this.admit(req);

    const { messages, today, lang } = validateConversation(body);
    await this.guard(req);
    const started = Date.now();
    if (this.cfg.provider === 'claude-cli') {
      try {
        const raw = await askClaudeCli(this.cfg, cliSystem(SYSTEM(today, 'the signed-in user', lang)), cliPrompt(messages));
        const content = parseCliReply(raw);
        await this.record(req, 'OK', messages.length, content, Date.now() - started);
        return {
          content,
          stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
          modelVersion: modelVersionOf(this.cfg),
          promptVersion: PROMPT_VERSION,
        };
      } catch (e) {
        if (e instanceof DomainError) throw e;
        await this.record(req, 'ERROR', messages.length, [], Date.now() - started);
        throw new DomainError('ASSISTANT_UNAVAILABLE', 'the local Claude Code program could not answer');
      }
    }
    let r: Response;
    try {
      r = await fetch(`${this.cfg.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.cfg.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: this.cfg.model,
          max_tokens: 1024,
          system: SYSTEM(today, 'the signed-in user', lang),
          tools: TOOLS,
          messages,
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      await this.record(req, 'ERROR', messages.length, [], Date.now() - started);
      throw new DomainError('ASSISTANT_UNAVAILABLE', 'the AI service could not be reached');
    }
    if (!r.ok) {
      await this.record(req, 'ERROR', messages.length, [], Date.now() - started);
      // The provider's error text can name the key or the account; it is logged by the caller's tracing, never echoed to the browser.
      throw new DomainError('ASSISTANT_UNAVAILABLE', `the AI service answered ${r.status}`);
    }
    const data = (await r.json()) as { content?: Block[]; stop_reason?: string };
    // Only plain text and tool calls go back: other block kinds would be refused when the conversation is sent again, and an empty text block is refused by the model.
    const content = (data.content ?? []).filter((b) => b.type === 'tool_use' || (b.type === 'text' && typeof b.text === 'string' && b.text.trim() !== ''));
    await this.record(req, 'OK', messages.length, content, Date.now() - started);
    return { content, stopReason: data.stop_reason ?? 'end_turn', modelVersion: modelVersionOf(this.cfg), promptVersion: PROMPT_VERSION };
  }
  /**
   * The same answer as POST /assistant/chat, streamed (UC-249) as server-sent events: `text` events carry the words as the model writes them, and one final `done` event carries the whole
   * answer (blocks, stop reason, versions); that last event is the answer, the `text` events are only a preview of it. With the API provider the model's own stream is passed on. The Claude
   * Code (CLI) provider cannot stream and replies in a fixed JSON format, so it answers with the `done` event alone. Everything before the first event (the key, the rate limit, the kill switch,
   * the quota, a bad conversation, a refusal by the model's service) is an ordinary JSON error with its status; once the stream has begun a failure is an `error` event.
   */
  @Post('assistant/chat/stream') @HttpCode(200) @RequirePermission('identity.session.view') async chatStream(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res() res: SseRes,
  ) {
    if (!this.cfg) throw new DomainError('ASSISTANT_NOT_CONFIGURED', 'the AI assistant needs ANTHROPIC_API_KEY on the server');
    const cfg = this.cfg;
    this.admit(req);
    const { messages, today, lang } = validateConversation(body);
    await this.guard(req);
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
    if (cfg.provider === 'claude-cli') {
      let content: Block[];
      try {
        content = parseCliReply(await askClaudeCli(cfg, cliSystem(SYSTEM(today, 'the signed-in user', lang)), cliPrompt(messages)));
      } catch (e) {
        if (e instanceof DomainError) throw e;
        await this.record(req, 'ERROR', messages.length, [], Date.now() - started);
        throw new DomainError('ASSISTANT_UNAVAILABLE', 'the local Claude Code program could not answer');
      }
      await this.record(req, 'OK', messages.length, content, Date.now() - started);
      begin();
      send('done', { content, stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', ...meta });
      res.end();
      return;
    }
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    let r: Response;
    try {
      r = await fetch(`${cfg.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: cfg.model, max_tokens: 1024, stream: true, system: SYSTEM(today, 'the signed-in user', lang), tools: TOOLS, messages }),
        signal: AbortSignal.any([gone.signal, AbortSignal.timeout(90_000)]),
      });
    } catch {
      await this.record(req, 'ERROR', messages.length, [], Date.now() - started);
      throw new DomainError('ASSISTANT_UNAVAILABLE', 'the AI service could not be reached');
    }
    if (!r.ok || !r.body) {
      await this.record(req, 'ERROR', messages.length, [], Date.now() - started);
      throw new DomainError('ASSISTANT_UNAVAILABLE', `the AI service answered ${r.status}`);
    }
    begin();
    const asm = new StreamAssembler((text) => send('text', { text }));
    const parser = new SseParser();
    const dec = new TextDecoder();
    try {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const ev of parser.feed(dec.decode(value, { stream: true }))) asm.push(ev);
      }
      for (const ev of [...parser.feed(dec.decode()), ...parser.flush()]) asm.push(ev);
      const out = asm.result();
      await this.record(req, 'OK', messages.length, out.content, Date.now() - started);
      send('done', { content: out.content, stopReason: out.stopReason, ...meta });
    } catch (e) {
      await this.record(req, 'ERROR', messages.length, [], Date.now() - started).catch(() => undefined);
      // the provider's own error text can name the key or the account: only a fixed sentence goes to the browser
      send('error', { code: 'ASSISTANT_UNAVAILABLE', message: e instanceof DomainError ? e.message : 'the AI service stopped answering' });
    } finally {
      res.end();
    }
  }
}
