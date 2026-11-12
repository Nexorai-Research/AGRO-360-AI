import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANNEL_LIMIT, LANGUAGES, OPT_OUT, TEMPLATES, TEMPLATE_CODES, acceptPolish, checkMarketingText, composeMessage } from '#ai';
import type { ComposeInput } from '#ai';

// UC-267: templates, placeholders, opt-out line, channel length and the promotional rules.
const base: ComposeInput = { template: 'SEASON_STOCK', language: 'en', channel: 'SMS', shop: 'Patil Agro Centre', product: 'Maize Hybrid Seed' };

test('every template in every language fills, carries the opt-out line and passes the rules on SMS and WhatsApp', () => {
  for (const template of TEMPLATE_CODES)
    for (const language of LANGUAGES)
      for (const channel of ['SMS', 'WHATSAPP'] as const) {
        const c = composeMessage({ ...base, template, language, channel, price: '425.5' });
        assert.ok(c.text.endsWith(OPT_OUT[language]), `${template}/${language}: ends with the opt-out line`);
        assert.ok(c.length <= CHANNEL_LIMIT[channel]);
        assert.deepEqual(
          checkMarketingText(c.text, { channel, allowedNumbers: c.allowedNumbers, mustContain: c.mustContain }),
          [],
          `${template}/${language}/${channel}`,
        );
      }
});

test('placeholders are filled from data; the price is quoted only when it is given', () => {
  const c = composeMessage({ ...base, template: 'PRICE_LISTED', price: '425.50' });
  assert.match(c.text, /Patil Agro Centre: Maize Hybrid Seed is available at Rs 425.50 \(current price list\)/);
  assert.deepEqual(c.allowedNumbers.includes('425.50'), true);
  assert.throws(() => composeMessage({ ...base, template: 'PRICE_LISTED' }), /price/);
  assert.throws(() => composeMessage({ ...base, template: 'SEASON_STOCK', product: '' }), /product/);
  assert.equal(composeMessage({ ...base, template: 'WIN_BACK', product: null }).text.includes('{'), false);
});

test('unsafe or broken inputs are refused with the field name', () => {
  const field = (i: Partial<ComposeInput>): string | undefined => {
    try {
      composeMessage({ ...base, ...i });
    } catch (e) {
      return (e as { field?: string }).field;
    }
    return undefined;
  };
  assert.equal(field({ shop: '<b>x</b>' }), 'shop');
  assert.equal(field({ shop: 'A' }), 'shop');
  assert.equal(field({ product: 'Seed {price}' }), 'product');
  assert.equal(field({ template: 'PRICE_LISTED', price: '12abc' }), 'price');
  assert.equal(field({ template: 'PRICE_LISTED', price: '1e9' }), 'price');
  assert.equal(field({ language: 'fr' as never }), 'language');
  assert.equal(field({ template: 'NOPE' as never }), 'template');
  assert.equal(field({ channel: 'FAX' as never }), 'channel');
});

test('the SMS limit is 160: the short wording is used when the full one does not fit, and a text that never fits is refused', () => {
  const long = 'Patil Agro Seeds and Fertilizer Centre Satara';
  const full = composeMessage({ ...base, template: 'WIN_BACK', shop: long, channel: 'WHATSAPP' });
  assert.equal(full.variant, 'full');
  const sms = composeMessage({ ...base, template: 'WIN_BACK', shop: long, channel: 'SMS' });
  assert.ok(sms.length <= 160);
  assert.throws(
    () => composeMessage({ ...base, template: 'PRICE_LISTED', price: '1234567.89', shop: 'S'.repeat(60), product: 'P'.repeat(60), channel: 'SMS' }),
    /fit/,
  );
});

test('rules: the opt-out line, the length, claims, offers and figures that are not from the price list', () => {
  const codes = (t: string, o: Partial<Parameters<typeof checkMarketingText>[1]> = {}): string[] =>
    checkMarketingText(t, { channel: 'SMS', ...o })
      .map((p) => p.code)
      .sort();
  assert.deepEqual(codes('Visit us. Reply STOP to stop.'), []);
  assert.deepEqual(codes('Visit us.'), ['NO_OPT_OUT']);
  assert.deepEqual(codes(''), ['EMPTY']);
  assert.ok(codes('x'.repeat(170) + ' STOP').includes('TOO_LONG'));
  assert.deepEqual(codes('x'.repeat(170) + ' STOP', {}).filter((c) => c === 'TOO_LONG').length, 1);
  assert.deepEqual(checkMarketingText('x'.repeat(170) + ' STOP', { channel: 'WHATSAPP' }), []);
  assert.deepEqual(codes('This kills all pests, guaranteed. STOP'), ['CLAIM']);
  assert.deepEqual(codes('100% yield increase. STOP'), ['CLAIM', 'FIGURE']);
  assert.deepEqual(codes('Flat 20% off, free delivery. STOP'), ['FIGURE', 'OFFER']);
  assert.deepEqual(codes('Special discount this week. STOP'), ['OFFER']);
  assert.deepEqual(codes('Seed is Rs 300. STOP'), ['FIGURE']);
  assert.deepEqual(codes('Seed is Rs 300. STOP', { allowedNumbers: ['300'] }), []);
  assert.deepEqual(codes('बीज Rs ३०० में। STOP', { allowedNumbers: ['300'] }), [], 'Devanagari digits are read as numbers');
  assert.deepEqual(codes('इसकी गारंटी है। STOP'), ['CLAIM']);
  assert.deepEqual(codes('Hello {shop}. STOP'), ['PLACEHOLDER']);
  assert.deepEqual(codes('Hello. STOP', { mustContain: ['Patil Agro'] }), ['MISSING_FACT']);
  assert.deepEqual(codes('Rs 1,200 only. STOP', { allowedNumbers: ['1200'] }), [], 'thousands separators');
});

test('the model wording is accepted only when it keeps the shop, product, price and the opt-out line and adds no claim, offer or figure', () => {
  const c = composeMessage({ ...base, template: 'PRICE_LISTED', price: '425' });
  const ok = acceptPolish('Patil Agro Centre: Maize Hybrid Seed now at Rs 425 per the price list. Come by. Reply STOP to stop messages.', c, 'SMS');
  assert.equal(ok.ok, true, JSON.stringify(ok.problems));
  assert.equal(
    acceptPolish('"Patil Agro Centre: Maize Hybrid Seed Rs 425. Reply STOP."', c, 'SMS').text.startsWith('Patil'),
    true,
    'quotes around the answer are stripped',
  );
  const cases: [string, string][] = [
    ['Patil Agro Centre: Maize Hybrid Seed Rs 399. Reply STOP.', 'FIGURE'],
    ['Patil Agro Centre: Maize Hybrid Seed Rs 425, guaranteed best yield. Reply STOP.', 'CLAIM'],
    ['Patil Agro Centre: Maize Hybrid Seed Rs 425 with a free gift. Reply STOP.', 'OFFER'],
    ['Patil Agro Centre: Maize Hybrid Seed Rs 425.', 'NO_OPT_OUT'],
    ['Our shop: Maize Hybrid Seed Rs 425. Reply STOP.', 'MISSING_FACT'],
    ['', 'EMPTY'],
  ];
  for (const [t, code] of cases) {
    const r = acceptPolish(t, c, 'SMS');
    assert.equal(r.ok, false, t);
    assert.ok(
      r.problems.some((p) => p.code === code),
      `${t} -> ${code}`,
    );
  }
  assert.ok(Object.keys(TEMPLATES).length === TEMPLATE_CODES.length);
});
