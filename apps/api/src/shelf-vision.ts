// The photo reader of UC-G16 (camera-assisted shelf stock estimation): a small port with a deterministic fake for tests and an adapter that asks the Anthropic Messages API (image block) with the key
// already set for the assistant. Only the photo and the product NAMES of the warehouse are sent: no customer, supplier, price or franchise name. The answer is checked by parseShelfReply.
import { DomainError } from '#kernel';
import { parseShelfReply } from '#ai';
import type { ShelfCandidate, ShelfEstimate } from '#ai';
import type { Cfg } from './assistant-core.ts';

export interface ShelfVision {
  readonly model: string;
  estimate(input: { imageBase64: string; mediaType: string; candidates: readonly ShelfCandidate[] }): Promise<{ estimates: ShelfEstimate[]; dropped: number }>;
}

const SYSTEM =
  'You count products on a photo of a shelf or rack in an agri-input shop. You are given the list of products the shop stocks (id and name). ' +
  'Reply with ONLY a JSON array: [{"id": "<id from the list or null>", "name": "<what you see>", "count": <whole number of units visible>, "confidence": <0 to 1>}]. ' +
  'Count only what you can see; if you are unsure, lower the confidence; never guess a product that is not in the list (use id null). No other text.';

export function anthropicShelfVision(cfg: Cfg, fetchFn: typeof fetch = fetch): ShelfVision | null {
  if (cfg.provider !== 'api') return null; // the Claude Code CLI provider cannot take an image
  return {
    model: cfg.model,
    async estimate({ imageBase64, mediaType, candidates }) {
      let r: Response;
      try {
        r = await fetchFn(`${cfg.baseUrl}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 1500,
            system: SYSTEM,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image', source: { type: 'base64', media_type: mediaType, data: imageBase64 } },
                  { type: 'text', text: `Products: ${JSON.stringify(candidates.map((c) => ({ id: c.id, name: c.name })))}` },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch {
        throw new DomainError('SHELF_VISION_UNAVAILABLE', 'the photo reader could not be reached');
      }
      if (!r.ok) throw new DomainError('SHELF_VISION_UNAVAILABLE', `the photo reader answered ${r.status}`);
      const data = (await r.json().catch(() => null)) as { content?: { type: string; text?: string }[] } | null;
      const text = (data?.content ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n');
      const out = parseShelfReply(text, candidates);
      if (out.estimates.length === 0 && out.dropped === 0 && !/\[\s*\]/.test(text))
        throw new DomainError('SHELF_VISION_UNREADABLE', 'the photo reader answered in a form that cannot be read');
      return out;
    },
  };
}

/** A fake that answers with fixed counts per product name (case-insensitive), for tests. */
export function fakeShelfVision(
  counts: Record<string, { count: number; confidence: number }>,
): ShelfVision & { calls: number; lastCandidates: ShelfCandidate[] } {
  const f = {
    model: 'fake-shelf-vision',
    calls: 0,
    lastCandidates: [] as ShelfCandidate[],
    async estimate({ candidates }: { imageBase64: string; mediaType: string; candidates: readonly ShelfCandidate[] }) {
      f.calls++;
      f.lastCandidates = [...candidates];
      const estimates: ShelfEstimate[] = [];
      for (const c of candidates) {
        const k = counts[c.name.toLowerCase()];
        if (k) estimates.push({ skuId: c.id, label: c.name, count: k.count, confidence: k.confidence });
      }
      return { estimates, dropped: 0 };
    },
  };
  return f;
}
