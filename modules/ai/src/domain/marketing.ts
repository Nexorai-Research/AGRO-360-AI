// UC-267 marketing message drafts: pure rules. The text comes from FIXED, reviewed templates (English, Hindi, Marathi) with a few safe placeholders filled from data (the shop name, a catalogue
// product, a price from the price list). Nothing is invented: no offers, no discounts, no prices that are not on the price list, no claim that a product works. Every message ends with the
// opt-out line. An optional model polish may only reword; its text is checked by the same rules and refused if it breaks one (see acceptPolish).

export type Lang = 'en' | 'hi' | 'mr';
export const LANGUAGES: readonly Lang[] = ['en', 'hi', 'mr'];
export type MarketingChannel = 'SMS' | 'WHATSAPP' | 'EMAIL' | 'CALL';
/** SMS 160 characters, WhatsApp 600 (the longest a message draft may be). */
export const CHANNEL_LIMIT: Record<MarketingChannel, number> = { SMS: 160, WHATSAPP: 600, EMAIL: 600, CALL: 600 };

/** The opt-out line every promotional message carries (the word STOP stays in Latin letters so a reply can be read by the provider). */
export const OPT_OUT: Record<Lang, string> = {
  en: 'Reply STOP to stop messages.',
  hi: 'रोकने के लिए STOP भेजें।',
  mr: 'थांबवण्यासाठी STOP पाठवा.',
};

export type TemplateCode = 'WIN_BACK' | 'SEASON_STOCK' | 'PRICE_LISTED' | 'GREETING';
export const TEMPLATE_CODES: readonly TemplateCode[] = ['WIN_BACK', 'SEASON_STOCK', 'PRICE_LISTED', 'GREETING'];

interface Tpl {
  needs: readonly ('product' | 'price')[];
  label: string;
  /** full wording and a shorter one for when the full one does not fit the channel */
  text: Record<Lang, { full: string; short: string }>;
}
export const TEMPLATES: Record<TemplateCode, Tpl> = {
  WIN_BACK: {
    needs: [],
    label: 'We have not seen you for a while',
    text: {
      en: {
        full: 'Namaste from {shop}. We have not seen you for a while. Visit us for your crop needs, we are happy to help.',
        short: '{shop}: we miss you! Visit us for your crop needs.',
      },
      hi: {
        full: '{shop} की ओर से नमस्ते। आपको काफ़ी समय से नहीं देखा। खेती की ज़रूरतों के लिए पधारें, हमें सेवा का अवसर दें।',
        short: '{shop}: खेती की ज़रूरतों के लिए पधारें।',
      },
      mr: { full: '{shop} कडून नमस्कार. आपण बऱ्याच दिवसांत आला नाही. शेतीच्या गरजांसाठी जरूर भेट द्या.', short: '{shop}: शेतीच्या गरजांसाठी भेट द्या.' },
    },
  },
  SEASON_STOCK: {
    needs: ['product'],
    label: 'A product is in stock',
    text: {
      en: { full: '{shop}: {product} is now in stock. Visit us to know more.', short: '{shop}: {product} in stock.' },
      hi: { full: '{shop}: {product} अब उपलब्ध है। अधिक जानकारी के लिए पधारें।', short: '{shop}: {product} उपलब्ध है।' },
      mr: { full: '{shop}: {product} आता उपलब्ध आहे. अधिक माहितीसाठी भेट द्या.', short: '{shop}: {product} उपलब्ध आहे.' },
    },
  },
  PRICE_LISTED: {
    needs: ['product', 'price'],
    label: 'A product at its price-list price',
    text: {
      en: { full: '{shop}: {product} is available at Rs {price} (current price list). Visit us.', short: '{shop}: {product} Rs {price}.' },
      hi: { full: '{shop}: {product} उपलब्ध है, मूल्य Rs {price} (वर्तमान मूल्य सूची)। पधारें।', short: '{shop}: {product} Rs {price}।' },
      mr: { full: '{shop}: {product} उपलब्ध आहे, किंमत Rs {price} (सध्याची किंमत यादी). भेट द्या.', short: '{shop}: {product} Rs {price}.' },
    },
  },
  GREETING: {
    needs: [],
    label: 'A season greeting',
    text: {
      en: { full: 'Greetings from {shop}. Wishing you a good season.', short: '{shop}: wishing you a good season.' },
      hi: { full: '{shop} की ओर से शुभकामनाएँ। आपका मौसम अच्छा रहे।', short: '{shop}: शुभकामनाएँ।' },
      mr: { full: '{shop} कडून शुभेच्छा. आपला हंगाम चांगला जावो.', short: '{shop}: शुभेच्छा.' },
    },
  },
};

export interface Problem {
  code: 'EMPTY' | 'TOO_LONG' | 'NO_OPT_OUT' | 'CLAIM' | 'OFFER' | 'FIGURE' | 'PLACEHOLDER' | 'MISSING_FACT';
  message: string;
}

// Words that make a promise about what a product does, or an offer nobody entered. Efficacy claims on pesticides and fertilisers are not ours to make (label claims only); offers and
// discounts are decided by the franchise in the price list, never by this text.
const CLAIM_RE =
  /100\s*%|\b(guarantee[ds]?|cures?|cured|kills?|killer|best|no\.?\s?1|assured|doubles?|doubled|triples?|miracle|risk[- ]free|pest[- ]free|disease[- ]free|higher yields?|more yields?|increase[sd]? (the )?yields?|yield (increase|boost)|effective|proven|certified)\b|गारंटी|हमी|इलाज|उपचार|सर्वोत्तम|सबसे बेहतर|पैदावार बढ़|उत्पादन बढ़|उत्पादन वाढ|कीट खत्म|कीड़े मर|किडे मर|रामबाण/i;
const OFFER_RE = /\b(discount|offers?|sale|free|cheapest|lowest price|% ?off|cashback|scheme)\b|छूट|सूट|मुफ्त|मुफ़्त|मोफत|ऑफर|सस्ता|स्वस्त|योजना/i;
const DEV_DIGIT = '०१२३४५६७८९';
const numbersOf = (t: string): string[] =>
  [
    ...t
      .replace(/[०-९]/g, (c) => String(DEV_DIGIT.indexOf(c)))
      .replace(/(\d),(\d)/g, '$1$2')
      .matchAll(/\d+(?:\.\d+)?/g),
  ].map((m) => String(Number(m[0])));

/** The rules every marketing text must pass, whoever wrote it (a template, the model, a person). `allowedNumbers` are the figures that come from data (the price-list price). */
export function checkMarketingText(
  text: string,
  o: { channel: MarketingChannel; allowedNumbers?: readonly string[]; mustContain?: readonly string[] },
): Problem[] {
  const out: Problem[] = [];
  const t = text.trim();
  if (!t) return [{ code: 'EMPTY', message: 'the message is empty' }];
  if (t.length > CHANNEL_LIMIT[o.channel]) out.push({ code: 'TOO_LONG', message: `${t.length} characters; ${o.channel} allows ${CHANNEL_LIMIT[o.channel]}` });
  if (!/\bSTOP\b/.test(t)) out.push({ code: 'NO_OPT_OUT', message: 'the opt-out line (Reply STOP) is required in every promotional message' });
  if (/[{}<>]/.test(t)) out.push({ code: 'PLACEHOLDER', message: 'the text contains an unfilled placeholder or markup' });
  if (CLAIM_RE.test(t)) out.push({ code: 'CLAIM', message: 'the text promises what a product does; only the label claim in the shop may say that' });
  if (OFFER_RE.test(t)) out.push({ code: 'OFFER', message: 'the text names an offer or discount; offers belong in the price list, not in a draft' });
  const allowed = new Set((o.allowedNumbers ?? []).flatMap((n) => numbersOf(n)));
  const bad = numbersOf(t).filter((n) => !allowed.has(n));
  if (bad.length) out.push({ code: 'FIGURE', message: `figures that are not from the price list: ${[...new Set(bad)].join(', ')}` });
  for (const m of o.mustContain ?? []) if (!t.includes(m)) out.push({ code: 'MISSING_FACT', message: `"${m}" must stay in the text` });
  return out;
}

const SAFE_NAME = /^[\p{L}\p{M}\p{N} .,&'()/-]{2,60}$/u;
const PRICE_RE = /^\d{1,7}(\.\d{1,2})?$/;
export interface ComposeInput {
  template: TemplateCode;
  language: Lang;
  channel: MarketingChannel;
  shop: string;
  product?: string | null;
  /** From the price list only (the caller reads it); never typed by the model. */
  price?: string | null;
}
export interface Composed {
  text: string;
  /** The wording used: the shorter one when the full one does not fit the channel. */
  variant: 'full' | 'short';
  length: number;
  limit: number;
  allowedNumbers: string[];
  mustContain: string[];
}
/** Fills a template. Throws `{field, message}` for the first bad input (the API turns it into a 400). */
export function composeMessage(i: ComposeInput): Composed {
  const tpl = TEMPLATES[i.template];
  const fail = (field: string, message: string): never => {
    throw Object.assign(new Error(`${field}: ${message}`), { field, fieldMessage: message });
  };
  if (!tpl) return fail('template', `one of ${TEMPLATE_CODES.join(', ')}`);
  if (!LANGUAGES.includes(i.language)) return fail('language', 'one of en, hi, mr');
  if (!(i.channel in CHANNEL_LIMIT)) return fail('channel', 'SMS, WHATSAPP, EMAIL or CALL');
  const shop = (i.shop ?? '').trim();
  if (!SAFE_NAME.test(shop)) return fail('shop', "2 to 60 letters, digits and . , & ' ( ) / -");
  const product = (i.product ?? '').trim();
  if (tpl.needs.includes('product') && !SAFE_NAME.test(product)) return fail('product', 'a catalogue product is required for this template');
  const price = (i.price ?? '').trim();
  if (tpl.needs.includes('price') && !PRICE_RE.test(price)) return fail('price', 'this template needs the price-list price');
  const fill = (s: string): string => s.replaceAll('{shop}', shop).replaceAll('{product}', product).replaceAll('{price}', price);
  const limit = CHANNEL_LIMIT[i.channel];
  const optOut = OPT_OUT[i.language];
  const attempt = (v: 'full' | 'short'): string => `${fill(tpl.text[i.language][v])} ${optOut}`;
  let variant: 'full' | 'short' = 'full';
  let text = attempt('full');
  if (text.length > limit) {
    variant = 'short';
    text = attempt('short');
  }
  if (text.length > limit) return fail('shop', `the text does not fit ${limit} characters even in the short wording; use a shorter shop or product name`);
  return {
    text,
    variant,
    length: text.length,
    limit,
    // figures that are part of a name ("Agro 360") or the price-list price
    allowedNumbers: [shop, ...(tpl.needs.includes('product') ? [product] : []), ...(tpl.needs.includes('price') ? [price] : [])],
    mustContain: [shop, ...(tpl.needs.includes('product') ? [product] : []), ...(tpl.needs.includes('price') ? [price] : [])],
  };
}

/** The instruction for the optional polish. The model sees the template text only (no customer data) and may reword, never add. */
export function polishMarketingPrompt(text: string, o: { language: Lang; limit: number }): { system: string; prompt: string } {
  const lang = { en: 'English', hi: 'Hindi', mr: 'Marathi' }[o.language];
  return {
    system:
      `You reword short shop messages for farmers. Keep the meaning, the language (${lang}), the shop name, the product name and every figure exactly as given. ` +
      `Do not add offers, discounts, prices, promises or claims about what a product does. Keep the opt-out line "STOP" in the message. ` +
      `Use at most ${o.limit} characters. Answer with the message text only.`,
    prompt: text,
  };
}
/** Whether the model's wording may replace the template text: the same rules, and the shop, product and price must stay. */
export function acceptPolish(polished: string, c: Composed, channel: MarketingChannel): { ok: boolean; text: string; problems: Problem[] } {
  const text = polished.trim().replace(/^["'`]+|["'`]+$/g, '');
  const problems = checkMarketingText(text, { channel, allowedNumbers: c.allowedNumbers, mustContain: c.mustContain });
  return { ok: problems.length === 0, text, problems };
}
