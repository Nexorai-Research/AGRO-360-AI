// One plain-text question to the configured assistant model (the same ASSISTANT_CONFIG as the chat), for the OPTIONAL wording step of a report draft (UC-379). No tools, no conversation: a system
// prompt and one user text, a text back. The caller checks the answer (every number must already be in the report) before anything is kept. The key stays on the server.
import { askClaudeCli } from './assistant.controller.ts';
import type { Cfg } from './assistant-core.ts';

export async function askModelText(cfg: Cfg, system: string, prompt: string): Promise<string> {
  if (cfg.provider === 'claude-cli') return askClaudeCli(cfg, system, prompt);
  const r = await fetch(`${cfg.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: cfg.model, max_tokens: 1024, system, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error(`model answered ${r.status}`);
  const data = (await r.json()) as { content?: { type: string; text?: string }[] };
  const text = (data.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n\n')
    .trim();
  if (!text) throw new Error('the model returned no text');
  return text;
}
