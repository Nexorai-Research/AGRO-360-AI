// AI assistant brain: POST /assistant/chat. The browser sends the conversation; this endpoint adds the system prompt and the tool list, asks the Claude model what to do
// next and returns its answer (text and/or tool calls). It never runs a tool itself: a tool call goes back to the browser, which performs it against the normal API
// with the signed-in person's own token - so every permission check, row-level security rule and audit entry applies exactly as for a person using the screens.
// Anything that changes data is confirmed by the person in the browser before it runs (the model cannot skip that step: it is not a server decision).
// The API key stays on the server (ANTHROPIC_API_KEY); without it the endpoint answers 503 and the web app falls back to its built-in rules.
//
// WP-T2b: this file is now only the HTTP edge (route, permission, injection of the configuration). The turn itself - limit, validation, guard, reasoning call, decision log - lives in
// assistant-orchestrator.ts, and the call to the external reasoning capability in assistant-reasoning.ts (the only place that makes it). Behaviour is unchanged.
import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { Pool } from '#db';
import type { Cfg } from './assistant-core.ts';
import { askClaudeCli } from './assistant-cli.ts';
import { AssistantOrchestrator } from './assistant-orchestrator.ts';
import type { SseRes } from './assistant-orchestrator.ts';
import type { AuthedRequest } from './http.ts';
import { RequirePermission } from './http.ts';
import { ASSISTANT_CONFIG, PG_POOL } from './tokens.ts';

// other controllers import these from here
export { askClaudeCli };
export { PROMPT_VERSION, modelVersionOf } from './assistant-orchestrator.ts';

@Controller()
export class AssistantController {
  private readonly turn: AssistantOrchestrator;
  constructor(@Inject(ASSISTANT_CONFIG) cfg: Cfg | null, @Inject(PG_POOL) pool: Pool) {
    this.turn = new AssistantOrchestrator(cfg, pool);
  }

  /** G22: what the assistant may do on this server. `chatWrites` is false unless the server allows business writes through the assistant (ASSISTANT_ALLOW_CHAT_WRITES); the browser consults it before it proposes a write, so the person-typed commands are blocked too. Fails closed. */
  @Get('assistant/capabilities') @RequirePermission('identity.session.view') capabilities() {
    return this.turn.capabilities();
  }

  /** The answer of the model to the conversation so far: { content: blocks, stopReason }. Every signed-in person may use it; what its tools can do is decided by the API. */
  @Post('assistant/chat') @HttpCode(200) @RequirePermission('identity.session.view') chat(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.turn.chat(req, body);
  }

  /** The same answer as POST /assistant/chat, streamed as server-sent events (UC-249); see the orchestrator for the event contract. */
  @Post('assistant/chat/stream') @HttpCode(200) @RequirePermission('identity.session.view') chatStream(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res() res: SseRes,
  ) {
    return this.turn.chatStream(req, body, res);
  }
}
