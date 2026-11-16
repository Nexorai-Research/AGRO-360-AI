// Pure parts of the optional voice routes (POST /assistant/stt and /assistant/tts): the request checks, the per-person rate limit and the fixed answers for a failing speech service.
// Nothing here touches the network or the database, so it is unit-tested. The text of the service's own answer is never passed on: only the fixed sentences below reach the browser.
import { DomainError } from '#kernel';

export const VOICE_LANGS = ['hi', 'mr', 'en', 'ja'] as const;
export type VoiceLang = (typeof VOICE_LANGS)[number];
/** 30 s of 16 kHz mono 16-bit audio is 960 000 bytes plus a WAV header. */
export const MAX_AUDIO_BYTES = 1_000_000;
export const MAX_TTS_CHARS = 600;
/** The synthesised answer (a few hundred characters of speech) is far below this; a larger reply from the service is refused instead of buffered. */
export const MAX_REPLY_BYTES = 8_000_000;
export const VOICE_PER_MINUTE = 20;

const lang = (v: unknown): VoiceLang => {
  if (typeof v === 'string' && (VOICE_LANGS as readonly string[]).includes(v)) return v as VoiceLang;
  throw new DomainError('VALIDATION_FAILED', `lang: must be one of ${VOICE_LANGS.join(', ')}`);
};

/** The browser sends { audio: <base64 of a 16 kHz mono 16-bit WAV or raw PCM>, lang }. Returns the bytes and the content type to forward. */
export function parseSttBody(body: unknown): { lang: VoiceLang; bytes: Buffer; contentType: 'audio/wav' | 'audio/pcm' } {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const l = lang(b.lang);
  if (typeof b.audio !== 'string' || b.audio === '') throw new DomainError('VALIDATION_FAILED', 'audio: required (base64)');
  if (b.audio.length > Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 4) throw new DomainError('VALIDATION_FAILED', 'audio: too large');
  if (b.audio.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.audio)) throw new DomainError('VALIDATION_FAILED', 'audio: not valid base64');
  const bytes = Buffer.from(b.audio, 'base64');
  if (bytes.length > MAX_AUDIO_BYTES) throw new DomainError('VALIDATION_FAILED', 'audio: too large');
  if (bytes.length < 3200) throw new DomainError('VALIDATION_FAILED', 'audio: too short');
  const wav = bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WAVE';
  return { lang: l, bytes, contentType: wav ? 'audio/wav' : 'audio/pcm' };
}

/** The browser sends { text, lang }; the text is trimmed and capped. */
export function parseTtsBody(body: unknown): { lang: VoiceLang; text: string } {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const l = lang(b.lang);
  if (typeof b.text !== 'string' || b.text.trim() === '') throw new DomainError('VALIDATION_FAILED', 'text: required');
  const text = b.text.trim();
  if (text.length > MAX_TTS_CHARS) throw new DomainError('VALIDATION_FAILED', `text: at most ${MAX_TTS_CHARS} characters`);
  return { lang: l, text };
}

/** What the browser is told when the speech service answers with an error status (never the service's own text). */
export function upstreamError(status: number): DomainError {
  if (status === 501)
    return new DomainError('VOICE_MODEL_NOT_INSTALLED', 'this language is not installed on the speech service; use the built-in browser voice');
  if (status === 400 || status === 413 || status === 415) return new DomainError('VALIDATION_FAILED', 'the speech service did not accept this audio or text');
  return new DomainError('VOICE_UNAVAILABLE', 'the speech service is not available right now');
}

/** At most `max` calls a minute for one key (a person and a route); old keys are forgotten so the map stays small. */
export class MinuteLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly max: number;
  constructor(max: number = VOICE_PER_MINUTE) {
    this.max = max;
  }
  admit(key: string, now: number = Date.now()): void {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 60_000);
    if (this.hits.size > 500) for (const [k, v] of this.hits) if (v.length === 0 || now - v[v.length - 1]! >= 60_000) this.hits.delete(k);
    if (recent.length >= this.max) throw new DomainError('RATE_LIMITED', 'too many voice requests; wait a minute');
    recent.push(now);
    this.hits.set(key, recent);
  }
}

/** Reads a response body but stops (and refuses) once it passes `max` bytes. */
export async function readCapped(res: { headers: { get(n: string): string | null }; body: ReadableStream<Uint8Array> | null }, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new DomainError('VOICE_UNAVAILABLE', 'the speech service is not available right now');
  if (!res.body) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new DomainError('VOICE_UNAVAILABLE', 'the speech service is not available right now');
    }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}
