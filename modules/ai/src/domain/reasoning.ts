// WP-T2a: the capability-level port to whatever external reasoning capability the platform is configured to use (ADR-AR-03). PURE types and one helper: no network, no vendor, no model name.
// The assistant orchestrator (apps/api) depends on this interface; adapters live in the API layer (modules never import vendor SDKs, README rule 5) and a scripted stand-in lives in tests/helpers,
// so the whole assistant can be built and tested without choosing a provider. Blocks are the shapes the assistant already uses end to end: text and tool_use (the model's tool calls are only REQUESTS).

/** One block of a message: plain text, a tool call requested by the model, or a tool result sent back. Other kinds are never passed on. */
export type ReasoningBlock = { type: string; [k: string]: unknown };

export interface ReasoningMessage {
  role: 'user' | 'assistant';
  content: string | ReasoningBlock[];
}

export interface ReasoningRequest {
  /** The instructions. Data (records, tool results, screen text) is never part of it. */
  system: string;
  messages: readonly ReasoningMessage[];
  /** The tools the model may ASK for; the platform decides whether any call runs. */
  tools: readonly unknown[];
  maxTokens: number;
}

export interface ReasoningResult {
  /** Only text and tool_use blocks, no empty text block. */
  content: ReasoningBlock[];
  /** 'tool_use' when the model asked for a tool, otherwise the capability's own stop reason ('end_turn' by default). */
  stopReason: string;
}

export interface ReasoningStreamHandlers {
  /** Called once, when the capability has accepted the request and its answer begins; a failure before this is an ordinary refusal. A capability that cannot stream never calls it. */
  onOpen?: () => void;
  /** Called with each piece of text as it arrives; the final result is authoritative, the pieces are only a preview of it. */
  onText: (piece: string) => void;
}

export interface ReasoningPort {
  readonly id: string;
  /** false when the capability only answers whole (the stream call then answers in one piece, without onOpen and without text pieces). */
  readonly canStream: boolean;
  /**
   * The answer to the conversation. Failures are DomainError('ASSISTANT_UNAVAILABLE', fixed sentence): the capability's own error text, keys and account names never leave the adapter.
   * A cancelled signal rejects; an answer that ended early is refused, never returned as an answer.
   */
  complete(req: ReasoningRequest, signal?: AbortSignal): Promise<ReasoningResult>;
  stream(req: ReasoningRequest, signal: AbortSignal | undefined, handlers: ReasoningStreamHandlers): Promise<ReasoningResult>;
}

/** Only plain text and tool calls go back to the person: other block kinds would be refused when the conversation is sent again, and an empty text block is refused by the capability. */
export function normaliseBlocks(blocks: readonly ReasoningBlock[]): ReasoningBlock[] {
  return blocks.filter((b) => b.type === 'tool_use' || (b.type === 'text' && typeof b.text === 'string' && b.text.trim() !== ''));
}
