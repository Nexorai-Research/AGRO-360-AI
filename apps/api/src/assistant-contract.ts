// WP-F1: the shapes of the assistant's chat contract as they exist today (API-A2), stated once as types. Behaviour is unchanged: `validateConversation` in assistant-core.ts enforces them.
// Nothing here adds a field to a response (an optional `contractVersion` needs an approved non-breaking change request first, VF-06). Types only: no runtime code.

/** One block of a message: plain text, a tool call the model asked for (assistant only), or a tool result (person's side only). */
export type Block = { type: string; [k: string]: unknown };
export type Msg = { role: 'user' | 'assistant'; content: string | Block[] };

/** The validated request: 1 to 40 messages, the last one from the person; `today` is YYYY-MM-DD and `lang` a 2 to 3 letter code, both defaulted when malformed. */
export interface ConversationRequest {
  messages: Msg[];
  today: string;
  lang: string;
}

/** The answer of the whole-answer route and the data of the final `done` event of the stream. */
export interface AssistantAnswer {
  content: Block[];
  stopReason: string;
  modelVersion: string;
  promptVersion: string;
}

/** The server-sent events of the stream route: `text` pieces, one final `done` (the authoritative answer) or an `error` after the stream began. */
export type AssistantStreamEvent =
  { event: 'text'; data: { text: string } } | { event: 'done'; data: AssistantAnswer } | { event: 'error'; data: { code: string; message: string } };

/** Limits of the conversation the endpoint accepts (existing values). */
export const MAX_MESSAGES = 40;
export const MAX_BODY_CHARS = 120_000;
/** Requests one person may make to the assistant in one minute, counted per API process. */
export const ADMIT_PER_MINUTE = 30;
/** The existing answer length limit passed to the reasoning capability (a numeric decision for owners is open, MD-03: the value is unchanged). */
export const MAX_ANSWER_TOKENS = 1024;
