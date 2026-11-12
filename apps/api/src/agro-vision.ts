// The vision port of UC-254 (crop doctor). The real adapter asks the Anthropic Messages API (the key already configured for the assistant) to NAME what it sees, in a fixed JSON shape; it is never
// asked for advice, controls or doses. Whatever it names is then matched against the approved knowledge only. Only the photo (location data already removed), the crop and the stage and the
// typed symptoms are sent: no customer, branch or franchise name. Without a configured key the feature answers 503 and invents nothing.
import { DomainError } from '#kernel';
import type { AgroVisionPort, AgroVisionResult } from '#ai';
import type { Cfg } from './assistant-core.ts';

const SYSTEM =
  'You help identify crop problems from a photo. Answer ONLY with one JSON object: {"poorImage":boolean,"notCrop":boolean,"candidates":[{"name":string,"confidence":number}]}. ' +
  'poorImage is true when the photo is too dark, blurred or small to judge. notCrop is true when the photo does not show a plant or crop. candidates are at most 3 likely pest, disease, nutrient ' +
  'deficiency or weed names (common English names), each with a confidence from 0 to 1 that reflects how sure you are. Name problems only; give no advice, no treatment and no dose.';

/** Reads the model's JSON answer; anything that is not the expected shape is rejected, never repaired. */
export function parseVisionAnswer(text: string): AgroVisionResult {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let j: any;
  try {
    j = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new DomainError('AGRO_VISION_UNREADABLE', 'the photo service answered in a form that cannot be read');
  }
  if (typeof j?.poorImage !== 'boolean' || typeof j?.notCrop !== 'boolean' || !Array.isArray(j?.candidates))
    throw new DomainError('AGRO_VISION_UNREADABLE', 'the photo service answered in a form that cannot be read');
  const candidates = j.candidates
    .filter(
      (c: any) =>
        c &&
        typeof c.name === 'string' &&
        c.name.trim().length > 0 &&
        c.name.length <= 120 &&
        typeof c.confidence === 'number' &&
        c.confidence >= 0 &&
        c.confidence <= 1,
    )
    .slice(0, 5)
    .map((c: any) => ({ name: c.name.trim(), confidence: c.confidence }));
  return { poorImage: j.poorImage, notCrop: j.notCrop, candidates };
}

export function anthropicVision(cfg: Cfg, fetchFn: typeof fetch = fetch): AgroVisionPort {
  return {
    source: `anthropic:${cfg.model}`,
    async identify(i) {
      const ctx = [`Crop: ${i.crop}`, i.stage ? `Stage: ${i.stage}` : null, i.symptoms ? `Notes from the user: ${i.symptoms}` : null]
        .filter(Boolean)
        .join('\n');
      let r: Response;
      try {
        r = await fetchFn(`${cfg.baseUrl}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 400,
            system: SYSTEM,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image', source: { type: 'base64', media_type: i.mediaType, data: Buffer.from(i.image).toString('base64') } },
                  { type: 'text', text: ctx },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch {
        throw new DomainError('AGRO_VISION_UNAVAILABLE', 'the photo service could not be reached');
      }
      if (!r.ok) throw new DomainError('AGRO_VISION_UNAVAILABLE', `the photo service answered ${r.status}`);
      const data = (await r.json().catch(() => null)) as { content?: { type: string; text?: string }[] } | null;
      const text = (data?.content ?? [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('\n');
      return parseVisionAnswer(text);
    },
  };
}
