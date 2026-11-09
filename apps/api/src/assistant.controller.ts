// AI assistant brain: POST /assistant/chat. The browser sends the conversation; this endpoint adds the system prompt and the tool list, asks the Claude model what to do
// next and returns its answer (text and/or tool calls). It never runs a tool itself: a tool call goes back to the browser, which performs it against the normal API
// with the signed-in person's own token - so every permission check, row-level security rule and audit entry applies exactly as for a person using the screens.
// Anything that changes data is confirmed by the person in the browser before it runs (the model cannot skip that step: it is not a server decision).
// The API key stays on the server (ANTHROPIC_API_KEY); without it the endpoint answers 503 and the web app falls back to its built-in rules.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { DomainError } from '#kernel';
import { SYSTEM, TOOLS, cliPrompt, cliSystem, parseCliReply, validateConversation } from './assistant-core.ts';
import type { Block, Cfg } from './assistant-core.ts';
import type { AuthedRequest } from './http.ts';
import { RequirePermission } from './http.ts';
import { ASSISTANT_CONFIG } from './tokens.ts';

/** Asks the Claude Code program (no tools, no project files, a fresh empty folder) and returns the text it printed. */
function askClaudeCli(cfg: Cfg, system: string, prompt: string): Promise<string> {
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

@Controller()
export class AssistantController {
  private readonly cfg: Cfg | null;
  private readonly hits = new Map<string, number[]>();
  constructor(@Inject(ASSISTANT_CONFIG) cfg: Cfg | null) {
    this.cfg = cfg;
  }

  /** The answer of the model to the conversation so far: { content: blocks, stopReason }. Every signed-in person may use it; what its tools can do is decided by the API. */
  @Post('assistant/chat') @HttpCode(200) @RequirePermission('identity.session.view') async chat(@Req() req: AuthedRequest, @Body() body: unknown) {
    if (!this.cfg) throw new DomainError('ASSISTANT_NOT_CONFIGURED', 'the AI assistant needs ANTHROPIC_API_KEY on the server');
    const user = req.subject!.userId;
    const now = Date.now();
    const recent = (this.hits.get(user) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 30) throw new DomainError('RATE_LIMITED', 'too many assistant requests; wait a minute');
    recent.push(now);
    this.hits.set(user, recent);

    const { messages, today, lang } = validateConversation(body);
    if (this.cfg.provider === 'claude-cli') {
      try {
        const raw = await askClaudeCli(this.cfg, cliSystem(SYSTEM(today, 'the signed-in user', lang)), cliPrompt(messages));
        const content = parseCliReply(raw);
        return { content, stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' };
      } catch {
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
      throw new DomainError('ASSISTANT_UNAVAILABLE', 'the AI service could not be reached');
    }
    if (!r.ok) {
      // The provider's error text can name the key or the account; it is logged by the caller's tracing, never echoed to the browser.
      throw new DomainError('ASSISTANT_UNAVAILABLE', `the AI service answered ${r.status}`);
    }
    const data = (await r.json()) as { content?: Block[]; stop_reason?: string };
    // Only plain text and tool calls go back: other block kinds would be refused when the conversation is sent again, and an empty text block is refused by the model.
    const content = (data.content ?? []).filter((b) => b.type === 'tool_use' || (b.type === 'text' && typeof b.text === 'string' && b.text.trim() !== ''));
    return { content, stopReason: data.stop_reason ?? 'end_turn' };
  }
}
