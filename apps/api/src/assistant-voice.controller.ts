// Optional speech for the assistant: POST /assistant/stt (audio -> text) and POST /assistant/tts (text -> audio), forwarded to the self-hosted speech service (services/voice).
// Off unless the server has VOICE_SERVICE_URL (then both answer 404 VOICE_DISABLED and the web app keeps using the browser's own voice). Same sign-in, permission, franchise AI switch and
// quota as the chat; a per-person rate limit; nothing is stored (no audio, no text): the decision log gets a hash and counts only. The service address and token never reach the browser,
// and neither does the text of the service's own errors.
import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import { assertAiAllowed, logInvocation } from '#ai';
import { MAX_REPLY_BYTES, MinuteLimiter, parseSttBody, parseTtsBody, readCapped, upstreamError } from './assistant-voice.ts';
import type { AuthedRequest } from './http.ts';
import { RequirePermission } from './http.ts';
import { PG_POOL, VOICE_CONFIG } from './tokens.ts';
import type { VoiceConfig } from './voice-config.ts';

const TOOL = 'ai.assistant_voice';

@Controller()
export class AssistantVoiceController {
  private readonly limiter = new MinuteLimiter();
  constructor(
    @Inject(VOICE_CONFIG) private readonly cfg: VoiceConfig | null,
    @Inject(PG_POOL) private readonly pool: Pool,
  ) {}

  private ctx(req: AuthedRequest) {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }

  /** Everything decided before the service is called: it is switched on, the person is not over their rate, and the franchise AI switch and quota allow it. */
  private async admit(req: AuthedRequest, route: 'stt' | 'tts'): Promise<VoiceConfig> {
    if (!this.cfg) throw new DomainError('VOICE_DISABLED', 'the speech service is not switched on');
    this.limiter.admit(`${req.subject!.tenantId!}:${req.subject!.userId}:${route}`);
    await withTenant(this.pool, this.ctx(req), (tx) => assertAiAllowed(tx, TOOL));
    return this.cfg;
  }

  private async record(
    req: AuthedRequest,
    route: 'stt' | 'tts',
    outcome: 'OK' | 'ERROR',
    input: unknown,
    output: unknown,
    started: number,
    summary: string,
  ): Promise<void> {
    await withTenant(this.pool, this.ctx(req), (tx) =>
      logInvocation(tx, { tool: TOOL, modelVersion: `voice-${route}`, outcome, input, output, summary, durationMs: Date.now() - started }),
    ).catch(() => undefined); // a bookkeeping problem never hides a good answer
  }

  private async call(
    cfg: VoiceConfig,
    path: string,
    init: { headers: Record<string, string>; body: Buffer | string },
  ): Promise<{ type: string; bytes: Buffer }> {
    let r: Response;
    try {
      r = await fetch(`${cfg.baseUrl}${path}`, {
        method: 'POST',
        headers: { ...init.headers, ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
        body: init.body,
        redirect: 'error', // a redirect could lead somewhere the allow-list never approved
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new DomainError('VOICE_UNAVAILABLE', 'the speech service is not available right now');
    }
    if (!r.ok) {
      await r.body?.cancel().catch(() => undefined);
      throw upstreamError(r.status);
    }
    return { type: r.headers.get('content-type') ?? '', bytes: await readCapped(r, MAX_REPLY_BYTES) };
  }

  /** The words in a short recording. The body is { audio: base64 of 16 kHz mono 16-bit WAV (or raw PCM), lang: hi | mr | en | ja }; the answer is { text, lang }. */
  @Post('assistant/stt') @HttpCode(200) @RequirePermission('identity.session.view') async stt(@Req() req: AuthedRequest, @Body() body: unknown) {
    const cfg = await this.admit(req, 'stt');
    const { lang, bytes, contentType } = parseSttBody(body);
    const started = Date.now();
    const input = { route: 'stt', lang, bytes: bytes.length };
    try {
      const r = await this.call(cfg, `/stt?lang=${lang}`, { headers: { 'content-type': contentType }, body: bytes });
      const parsed = JSON.parse(r.bytes.toString('utf8')) as { text?: unknown };
      if (typeof parsed.text !== 'string') throw new DomainError('VOICE_UNAVAILABLE', 'the speech service is not available right now');
      const text = parsed.text.slice(0, 2000);
      await this.record(req, 'stt', 'OK', input, { chars: text.length }, started, 'transcribed');
      return { text, lang };
    } catch (e) {
      await this.record(req, 'stt', 'ERROR', input, { chars: 0 }, started, e instanceof DomainError ? `failed: ${e.code}` : 'failed');
      if (e instanceof DomainError) throw e;
      throw new DomainError('VOICE_UNAVAILABLE', 'the speech service is not available right now');
    }
  }

  /** Speech for a short text. The body is { text (at most 600 characters), lang }; the answer is { audio: base64 WAV, mime, lang }. 501 for a language without an installed voice (the browser voice is used). */
  @Post('assistant/tts') @HttpCode(200) @RequirePermission('identity.session.view') async tts(@Req() req: AuthedRequest, @Body() body: unknown) {
    const cfg = await this.admit(req, 'tts');
    const { lang, text } = parseTtsBody(body);
    const started = Date.now();
    const input = { route: 'tts', lang, chars: text.length };
    try {
      const r = await this.call(cfg, '/tts', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, lang }) });
      if (r.bytes.length < 44 || r.bytes.subarray(0, 4).toString('latin1') !== 'RIFF')
        throw new DomainError('VOICE_UNAVAILABLE', 'the speech service is not available right now');
      await this.record(req, 'tts', 'OK', input, { bytes: r.bytes.length }, started, 'synthesised');
      return { audio: r.bytes.toString('base64'), mime: 'audio/wav', lang };
    } catch (e) {
      await this.record(req, 'tts', 'ERROR', input, { bytes: 0 }, started, e instanceof DomainError ? `failed: ${e.code}` : 'failed');
      if (e instanceof DomainError) throw e;
      throw new DomainError('VOICE_UNAVAILABLE', 'the speech service is not available right now');
    }
  }
}
