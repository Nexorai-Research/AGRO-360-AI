// WP-T2b: the adapters of the reasoning port (modules/ai ReasoningPort). This is the ONLY place of the assistant that calls the external reasoning capability; the code was moved here unchanged from
// assistant.controller.ts. Two adapters exist because two modes are already configured (config.ts): the service with a key, and the Claude Code program of a developer's own machine.
// No provider is chosen by this file: it follows the configuration that exists. Fixed sentences only reach the browser; the capability's own error text, keys and account names never do.
import { DomainError } from '#kernel';
import { normaliseBlocks } from '#ai';
import type { ReasoningPort, ReasoningRequest, ReasoningResult, ReasoningStreamHandlers } from '#ai';
import { StreamAssembler, SseParser, cliPrompt, cliSystem, parseCliReply } from './assistant-core.ts';
import type { Block, Cfg } from './assistant-core.ts';
import { askClaudeCli } from './assistant-cli.ts';

const WHOLE_TIMEOUT_MS = 60_000;
const STREAM_TIMEOUT_MS = 90_000;
const unavailable = (m: string): DomainError => new DomainError('ASSISTANT_UNAVAILABLE', m);
const withTimeout = (signal: AbortSignal | undefined, ms: number): AbortSignal =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);

function postMessages(cfg: Cfg, req: ReasoningRequest, stream: boolean, signal: AbortSignal): Promise<Response> {
  return fetch(`${cfg.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: req.maxTokens,
      ...(stream ? { stream: true } : {}),
      system: req.system,
      tools: req.tools,
      messages: req.messages,
    }),
    signal,
  });
}

/** The service with a key (production configuration). */
export function createApiReasoning(cfg: Cfg): ReasoningPort {
  return {
    id: 'api',
    canStream: true,
    async complete(req, signal) {
      let r: Response;
      try {
        r = await postMessages(cfg, req, false, withTimeout(signal, WHOLE_TIMEOUT_MS));
      } catch {
        throw unavailable('the AI service could not be reached');
      }
      // The provider's error text can name the key or the account: only a fixed sentence goes on.
      if (!r.ok) throw unavailable(`the AI service answered ${r.status}`);
      const data = (await r.json()) as { content?: Block[]; stop_reason?: string };
      return { content: normaliseBlocks(data.content ?? []) as Block[], stopReason: data.stop_reason ?? 'end_turn' };
    },
    async stream(req, signal, h: ReasoningStreamHandlers): Promise<ReasoningResult> {
      let r: Response;
      try {
        r = await postMessages(cfg, req, true, withTimeout(signal, STREAM_TIMEOUT_MS));
      } catch {
        throw unavailable('the AI service could not be reached');
      }
      if (!r.ok || !r.body) throw unavailable(`the AI service answered ${r.status}`);
      h.onOpen?.();
      const asm = new StreamAssembler(h.onText);
      const parser = new SseParser();
      const dec = new TextDecoder();
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const ev of parser.feed(dec.decode(value, { stream: true }))) asm.push(ev);
      }
      for (const ev of [...parser.feed(dec.decode()), ...parser.flush()]) asm.push(ev);
      return asm.result();
    },
  };
}

/** The Claude Code program on a developer's machine (refused in production by config.ts). It cannot stream: the stream call answers whole, without onOpen and without text pieces. */
export function createCliReasoning(cfg: Cfg): ReasoningPort {
  const complete = async (req: ReasoningRequest): Promise<ReasoningResult> => {
    try {
      const content = parseCliReply(await askClaudeCli(cfg, cliSystem(req.system), cliPrompt(req.messages as never)));
      return { content, stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' };
    } catch (e) {
      if (e instanceof DomainError) throw e;
      throw unavailable('the local Claude Code program could not answer');
    }
  };
  return { id: 'claude-cli', canStream: false, complete, stream: (req) => complete(req) };
}

/** The adapter for the configured mode. */
export const createReasoning = (cfg: Cfg): ReasoningPort => (cfg.provider === 'claude-cli' ? createCliReasoning(cfg) : createApiReasoning(cfg));
