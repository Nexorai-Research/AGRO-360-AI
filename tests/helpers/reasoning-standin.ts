// WP-T2a: a scripted stand-in for the reasoning capability, and a fake provider over HTTP for the real adapter. No provider, no model, no network beyond loopback. The scenario is chosen by a marker
// (MODE:text, MODE:toolUse, ...) in the text of the last user message, never by anything else, so one conformance suite can run against the stand-in and against the adapter.
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import { DomainError } from '#kernel';
import { normaliseBlocks } from '#ai';
import type { ReasoningBlock, ReasoningPort, ReasoningRequest, ReasoningResult } from '#ai';

export const SCENARIOS = [
  'text',
  'toolUse',
  'emptyBlock',
  'unknownTool',
  'badArgs',
  'payment',
  'badMode',
  'refused',
  'unreachable',
  'cutoff',
  'midfail',
] as const;
export type Scenario = (typeof SCENARIOS)[number];
export const SECRET_PROVIDER_TEXT = 'secret-provider-detail sk-ant-123';

export const ask = (s: Scenario): ReasoningRequest => ({ system: 'test', messages: [{ role: 'user', content: `MODE:${s}` }], tools: [], maxTokens: 64 });
export const scenarioOf = (req: { messages: readonly { content: unknown }[] }): Scenario => {
  const text = JSON.stringify(req.messages[req.messages.length - 1]?.content ?? '');
  return SCENARIOS.find((s) => text.includes(`MODE:${s}`)) ?? 'text';
};

export const PIECES = ['Stock looks low. ', 'Reorder soon.'];
type RawKey = 'text' | 'toolUse' | 'emptyBlock' | 'unknownTool' | 'badArgs' | 'payment' | 'badMode';
export const PAY = { customerId: '01a1f009-56fc-7600-9b3a-6f3c2d1e0a11', amount: 500, mode: 'UPI' };
const call = (input: unknown, name = 'record_payment'): ReasoningBlock[] => [
  { type: 'text', text: 'Recording.' },
  { type: 'tool_use', id: 'toolu_9', name, input },
];
const RAW: Record<RawKey, { blocks: ReasoningBlock[]; stop: string }> = {
  text: { blocks: [{ type: 'text', text: PIECES.join('') }], stop: 'end_turn' },
  toolUse: {
    blocks: [
      { type: 'text', text: 'Checking.' },
      { type: 'tool_use', id: 'toolu_1', name: 'get', input: { path: '/ai/stock/expiry-risk' } },
    ],
    stop: 'tool_use',
  },
  emptyBlock: {
    blocks: [
      { type: 'text', text: PIECES.join('') },
      { type: 'text', text: '   ' },
    ],
    stop: 'end_turn',
  },
  // requests the platform must review: a tool that does not exist, a call without a required argument, a valid payment request, a payment mode that is not allowed
  unknownTool: { blocks: call({ confirm: true }, 'delete_everything'), stop: 'tool_use' },
  badArgs: { blocks: call({ customerId: PAY.customerId }), stop: 'tool_use' },
  payment: { blocks: call(PAY), stop: 'tool_use' },
  badMode: { blocks: call({ ...PAY, mode: 'BITCOIN' }), stop: 'tool_use' },
};
const rawOf = (s: Scenario) => (s in RAW ? RAW[s as RawKey] : RAW.text);
const unavailable = (m: string): DomainError => new DomainError('ASSISTANT_UNAVAILABLE', m);

/** The stand-in: answers by scenario, fails with the same fixed sentences the real adapter uses, and honours a cancelled signal. */
export function createScriptedReasoning(): ReasoningPort & { calls: ReasoningRequest[] } {
  const calls: ReasoningRequest[] = [];
  const run = async (
    req: ReasoningRequest,
    signal: AbortSignal | undefined,
    h?: { onOpen?: () => void; onText: (s: string) => void },
  ): Promise<ReasoningResult> => {
    calls.push(req);
    if (signal?.aborted) throw unavailable('the AI service could not be reached');
    const s = scenarioOf(req);
    if (s === 'unreachable') throw unavailable('the AI service could not be reached');
    if (s === 'refused') throw unavailable('the AI service answered 500');
    if (s === 'cutoff' || s === 'midfail') {
      h?.onOpen?.();
      h?.onText('Half an ans');
      throw unavailable(s === 'cutoff' ? 'the AI service ended the answer early' : 'the AI service stopped the answer');
    }
    const r = rawOf(s);
    if (h) {
      h.onOpen?.();
      if (s === 'text') for (const p of PIECES) h.onText(p);
      else for (const b of r.blocks) if (b.type === 'text' && String(b.text).trim()) h.onText(String(b.text));
    }
    return { content: normaliseBlocks(r.blocks), stopReason: r.stop };
  };
  return { id: 'scripted', canStream: true, calls, complete: (req, signal) => run(req, signal), stream: (req, signal, h) => run(req, signal, h) };
}

// ---- the same scenarios over HTTP, in the shape the real adapter reads (loopback only)
const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const delta = (index: number, text: string): string => sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
const startText = (index: number): string => sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
function streamBody(s: Scenario): string {
  const head = sse('message_start', { type: 'message_start', message: { id: 'm1', role: 'assistant' } }) + sse('ping', { type: 'ping' });
  if (s === 'midfail')
    return head + startText(0) + delta(0, 'Half an ans') + sse('error', { type: 'error', error: { type: 'overloaded_error', message: SECRET_PROVIDER_TEXT } });
  if (s === 'cutoff') return head + startText(0) + delta(0, 'Half an ans'); // no message_stop
  let out = head + startText(0) + PIECES.map((p) => delta(0, p)).join('') + sse('content_block_stop', { type: 'content_block_stop', index: 0 });
  if (s === 'emptyBlock') out += startText(1) + sse('content_block_stop', { type: 'content_block_stop', index: 1 });
  const tool = rawOf(s).blocks.find((b) => b.type === 'tool_use');
  if (tool) {
    out += sse('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: tool.id, name: tool.name, input: {} } });
    out += sse('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) } });
    out += sse('content_block_stop', { type: 'content_block_stop', index: 1 });
  }
  return out + sse('message_delta', { type: 'message_delta', delta: { stop_reason: rawOf(s).stop } }) + sse('message_stop', { type: 'message_stop' });
}
function respond(s: Scenario, wantStream: boolean, rs: ServerResponse): void {
  if (s === 'refused') {
    rs.statusCode = 500;
    rs.end(JSON.stringify({ error: { message: SECRET_PROVIDER_TEXT } }));
    return;
  }
  if (wantStream) {
    rs.setHeader('content-type', 'text/event-stream');
    rs.end(streamBody(s));
    return;
  }
  const raw = rawOf(s);
  rs.setHeader('content-type', 'application/json');
  rs.end(JSON.stringify({ content: raw.blocks, stop_reason: raw.stop }));
}

/** A fake provider on a loopback port. `requests` records what the adapter sent (model, stream flag, key header) for assertions. */
export async function startFakeProvider(): Promise<{
  url: string;
  server: Server;
  requests: { stream: boolean; model: string; key: string | undefined; keys: string[] }[];
  close(): Promise<void>;
}> {
  const requests: { stream: boolean; model: string; key: string | undefined; keys: string[] }[] = [];
  const server = createServer((rq, rs) => {
    let raw = '';
    rq.on('data', (d: Buffer) => (raw += d.toString('utf8')));
    rq.on('end', () => {
      const b = JSON.parse(raw) as { stream?: boolean; model: string; messages: { content: unknown }[] };
      requests.push({ stream: b.stream === true, model: b.model, key: rq.headers['x-api-key'] as string | undefined, keys: Object.keys(b) });
      respond(scenarioOf(b), b.stream === true, rs);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url, server, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}
