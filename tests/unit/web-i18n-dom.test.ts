import { test } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain browser module without types
const mod = (await import('../../apps/web/src/i18n-dom.js')) as {
  makeTranslator: (d: Record<string, string>) => { tr: (s: string) => string | null; size: number };
};
const { tr } = mod.makeTranslator({
  Save: 'सहेजें',
  Mobile: 'मोबाइल',
  'is required': 'आवश्यक है',
  'must be {0}-{1} characters': '{0} से {1} अक्षर होने चाहिए',
  'Invoice {0} - total {1}': 'बिल {0} - कुल {1}',
  'Invoice {0}': 'बिल {0}',
  'Pending invite': 'आमंत्रण लंबित',
  Active: 'सक्रिय',
  'Limit ({0}). Total: {1} [max]': 'सीमा ({0})। कुल: {1} [अधिकतम]',
});

test('an English phrase is swapped for its translation and the spaces around it are kept', () => {
  assert.equal(tr('Save'), 'सहेजें');
  assert.equal(tr('  Save '), '  सहेजें ');
});

test('text that has no translation, text typed by people and text without letters are left alone', () => {
  assert.equal(tr('Ramesh Patil'), null);
  assert.equal(tr('9876543210'), null);
  assert.equal(tr('₹ 1,200'), null);
  assert.equal(tr(''), null);
});

test('a phrase with holes matches any values and keeps them; the most specific shape wins', () => {
  assert.equal(tr('Invoice BOS1/26/000094 - total ₹500'), 'बिल BOS1/26/000094 - कुल ₹500');
  assert.equal(tr('Invoice BOS1/26/000094'), 'बिल BOS1/26/000094');
  assert.equal(tr('must be 10-10 characters'), '10 से 10 अक्षर होने चाहिए');
});

test('characters that mean something in a pattern (brackets, dots, parentheses) are matched literally', () => {
  assert.equal(tr('Limit (50). Total: 7 [max]'), 'सीमा (50)। कुल: 7 [अधिकतम]');
  assert.equal(tr('Limit x50x. Total: 7 [max]'), null, 'the dot and brackets are not wildcards');
});

test('statuses written in capitals or with underscores find their phrase', () => {
  assert.equal(tr('ACTIVE'), 'सक्रिय');
  assert.equal(tr('PENDING_INVITE'), 'आमंत्रण लंबित');
});

test('an API error with several parts is translated part by part', () => {
  assert.equal(tr('Mobile: must be 10-10 characters; Mobile: is required'), 'मोबाइल: 10 से 10 अक्षर होने चाहिए; मोबाइल: आवश्यक है');
  assert.equal(tr('Mobile: something we have no words for'), 'मोबाइल: something we have no words for');
  assert.equal(tr('nothing: here'), null);
});

test('a short pattern never rewrites a long sentence that merely contains its words', () => {
  const t = mod.makeTranslator({ '{0} from {1}': '{1} कडल्यान {0}' });
  assert.equal(t.tr('Here is how the shop is doing. Everything below is live from your own data.'), null);
  assert.equal(t.tr('Rice from Punjab'), 'Punjab कडल्यान Rice', 'a real "X from Y" still matches');
});

test('a short pattern does not take a lower-case sentence fragment as its value', () => {
  const t = mod.makeTranslator({ '{0} for {1}': '{1} साठी {0}' });
  assert.equal(t.tr('See AI recommendations for the branches you may see'), null, 'a sentence is left for its own phrase');
  assert.equal(t.tr('Invoice for Ravi Patil'), 'Ravi Patil साठी Invoice', 'names and numbers still fill the holes');
});

test('a text made of parts is translated part by part when the whole has no phrase', () => {
  const t = mod.makeTranslator({
    'Cash in hand': 'हातातील रोख',
    'Projected {0} after {1} in.': 'अंदाज {0}, {1} येण्यानंतर.',
    'Almost done.': 'जवळजवळ झाले.',
    'Bill of supply': 'पुरवठा बिल',
  });
  assert.equal(t.tr('1010 - Cash in hand'), '1010 - हातातील रोख');
  assert.equal(t.tr('5010 Cash in hand'), '5010 हातातील रोख');
  assert.equal(t.tr('Projected -5 after 3 in. Almost done.'), 'अंदाज -5, 3 येण्यानंतर. जवळजवळ झाले.');
  assert.equal(t.tr('Bill Of Supply'), 'पुरवठा बिल', 'capital letters do not matter');
  assert.equal(t.tr('Something unknown - Nothing here'), null);
});
