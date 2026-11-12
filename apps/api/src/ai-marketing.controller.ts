// M15 UC-267 marketing message drafts. POST /ai/marketing/preview makes the text of a message from a fixed, reviewed template (English, Hindi, Marathi) with safe placeholders filled from data, and
// may ask the configured model to reword it (the wording is refused if it adds a figure, an offer, a claim, or drops the shop, product, price or the opt-out line). Nothing is stored here: the
// text is stored as a message DRAFT through POST /ai/recommendations/campaign-message, approved by a person, and a different person queues it in communications.
import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import {
  CHANNEL_LIMIT,
  LANGUAGES,
  OPT_OUT,
  TEMPLATES,
  TEMPLATE_CODES,
  acceptPolish,
  assertAiAllowed,
  checkMarketingText,
  logInvocation,
  polishMarketingPrompt,
} from '#ai';
import type { MarketingChannel } from '#ai';
import { RequirePermission } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { ASSISTANT_CONFIG, PG_POOL } from './tokens.ts';
import type { Cfg } from './assistant-core.ts';
import { modelVersionOf } from './assistant.controller.ts';
import { askModelText } from './ai-model.ts';
import { bad, marketingFacts } from './ai-marketing.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const CHANNELS: readonly MarketingChannel[] = ['SMS', 'WHATSAPP'];

@Controller()
export class AiMarketingController extends CrmBase {
  private readonly cfg: Cfg | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(ASSISTANT_CONFIG) cfg: Cfg | null) {
    super(pool);
    this.cfg = cfg;
  }
  private need(req: AuthedRequest): void {
    for (const c of ['customer.view', 'crm.greeting.manage']) if (!this.has(req, c)) throw new DomainError('FORBIDDEN', `this needs the permission ${c}`);
  }

  /** The templates, languages, channel limits and the opt-out lines, for the screen. */
  @Get('ai/marketing/templates')
  @RequirePermission('ai.assistant.use')
  templates(@Req() req: AuthedRequest) {
    this.need(req);
    return {
      languages: LANGUAGES,
      channels: CHANNELS.map((c) => ({ channel: c, limit: CHANNEL_LIMIT[c] })),
      optOut: OPT_OUT,
      templates: TEMPLATE_CODES.map((code) => ({ code, label: TEMPLATES[code].label, needs: TEMPLATES[code].needs })),
      sending: 'Sending is done in communications by a person other than the author; no SMS or WhatsApp provider is connected yet.',
    };
  }

  /** Fills a template (and, if asked and a model is configured, rewords it). The branch must be inside the person's access. */
  @Post('ai/marketing/preview')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  async preview(@Req() req: AuthedRequest, @Body() body: unknown) {
    this.need(req);
    const b = obj(body);
    for (const k of Object.keys(b))
      if (!['template', 'language', 'channel', 'branch', 'product', 'shop', 'polish'].includes(k)) throw bad(k, 'is not a known field');
    if (typeof b.branch !== 'string' || !UUID.test(b.branch)) throw bad('branch', 'is required (an id)');
    const channel = (b.channel === undefined ? 'SMS' : b.channel) as MarketingChannel;
    if (!CHANNELS.includes(channel)) throw bad('channel', 'SMS or WHATSAPP');
    if (b.polish !== undefined && typeof b.polish !== 'boolean') throw bad('polish', 'true or false');
    const branchId = b.branch;
    const facts = await this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.marketing');
      const f = await marketingFacts(tx, {
        template: b.template,
        language: b.language,
        product: b.product,
        shop: b.shop,
        channel,
        branchId,
        branchScope: req.subject!.branchScope,
      });
      await logInvocation(tx, {
        tool: 'ai.marketing',
        outcome: 'OK',
        input: { template: f.template, language: f.language, channel, product: f.product?.id ?? null },
        output: { length: f.composed.length, variant: f.composed.variant },
        summary: 'message text made from a template',
      });
      return f;
    });
    const c = facts.composed;
    let text = c.text;
    let polish: { state: string; message: string; problems?: unknown[] } = { state: 'NOT_ASKED', message: 'The template wording stands.' };
    if (b.polish === true) {
      if (!this.cfg) polish = { state: 'NOT_CONFIGURED', message: 'No assistant model is configured, so the template wording stands.' };
      else {
        const { system, prompt } = polishMarketingPrompt(c.text, { language: facts.language, limit: c.limit });
        const started = Date.now();
        const model = modelVersionOf(this.cfg);
        let reply: string | null = null;
        try {
          reply = await askModelText(this.cfg, system, prompt);
        } catch {
          polish = { state: 'MODEL_FAILED', message: 'The model could not be reached; the template wording stands.' };
        }
        if (reply !== null) {
          const r = acceptPolish(reply, c, channel);
          polish = r.ok
            ? {
                state: 'POLISHED',
                message: 'Reworded by the model. The shop, product, price and the opt-out line are unchanged and no claim or offer was added.',
              }
            : { state: 'REFUSED', message: 'The model wording broke a rule, so the template wording stands.', problems: r.problems };
          if (r.ok) text = r.text;
        }
        await this.read(req, (tx) =>
          logInvocation(tx, {
            tool: 'ai.marketing',
            outcome: polish.state === 'POLISHED' ? 'OK' : polish.state === 'REFUSED' ? 'DENIED' : 'ERROR',
            input: { chars: prompt.length },
            output: { state: polish.state },
            summary: `polish: ${polish.state}`,
            modelVersion: model,
            durationMs: Date.now() - started,
          }),
        );
      }
    }
    const problems = checkMarketingText(text, { channel, allowedNumbers: c.allowedNumbers, mustContain: c.mustContain });
    return {
      text,
      template: facts.template,
      language: facts.language,
      channel,
      shop: facts.shop,
      product: facts.product ? { id: facts.product.id, name: facts.product.name } : null,
      price: facts.price,
      variant: c.variant,
      length: text.length,
      limit: c.limit,
      problems,
      polish,
      notes: facts.notes,
    };
  }
}
