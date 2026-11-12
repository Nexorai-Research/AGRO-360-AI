// The vision port of UC-266 / UC-G09 / UC-G10: reads a photo or PDF with the Anthropic Messages API (image and document blocks) using the key already configured for the assistant. Only the file and
// the extraction instruction are sent (no customer names or mobiles; an invoice or label holds supplier and product facts only). The answer is JSON that the pure validators in the ai module check;
// nothing from it is trusted as is. Tests use their own fake VisionProvider.
import { DomainError } from '#kernel';
import { VISION_PROMPTS, VISION_SYSTEM } from '#ai';
import type { VisionProvider } from '#ai';

export interface VisionConfig {
  provider: 'anthropic';
  apiKey: string;
  model: string;
  baseUrl: string;
  timeoutMs: number;
}

/** The first JSON object in the model's text (it may be wrapped in a code fence or a sentence). */
export function jsonFromText(text: string): unknown {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new DomainError('VISION_UNREADABLE', 'the vision service did not answer with the requested fields');
  try {
    return JSON.parse(text.slice(a, b + 1));
  } catch {
    throw new DomainError('VISION_UNREADABLE', 'the vision service did not answer with the requested fields');
  }
}

export function anthropicVisionProvider(cfg: VisionConfig, fetchFn: typeof fetch = fetch): VisionProvider {
  return {
    source: `anthropic:${cfg.model}`,
    async extract({ kind, mediaType, bytes }) {
      const data = Buffer.from(bytes).toString('base64');
      const block =
        mediaType === 'application/pdf'
          ? { type: 'document', source: { type: 'base64', media_type: mediaType, data } }
          : { type: 'image', source: { type: 'base64', media_type: mediaType, data } };
      let r: Response;
      try {
        r = await fetchFn(new URL('/v1/messages', cfg.baseUrl), {
          method: 'POST',
          signal: AbortSignal.timeout(cfg.timeoutMs),
          headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 4000,
            system: VISION_SYSTEM,
            messages: [{ role: 'user', content: [block, { type: 'text', text: VISION_PROMPTS[kind] }] }],
          }),
        });
      } catch {
        throw new DomainError('VISION_UNAVAILABLE', 'the vision service could not be reached');
      }
      if (!r.ok) throw new DomainError('VISION_UNAVAILABLE', `the vision service answered ${r.status}`);
      let body: { content?: { type: string; text?: string }[] };
      try {
        body = (await r.json()) as typeof body;
      } catch {
        throw new DomainError('VISION_UNREADABLE', 'the vision service answered in a form that cannot be read');
      }
      const text = (body.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('\n');
      return { raw: jsonFromText(text) };
    },
  };
}
