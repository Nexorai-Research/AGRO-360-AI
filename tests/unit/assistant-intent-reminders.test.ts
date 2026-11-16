import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyIntent, routeIntent } from '../../modules/ai/src/domain/assistant-intent.ts';

const draft = [
  'Remind me to call Ramesh about dues on Friday',
  'set a reminder for tomorrow',
  'please follow up with Sita next week',
  'call back the farmer from Pune',
  'Draft a message to Ramesh about his dues',
  'prepare a reminder to this customer',
  'mujhe kal yaad dilao ki Ramesh ko call karna hai',
  'Ramesh ke liye reminder lagao',
  'Ramesh ko message likho',
  'मुझे शुक्रवार को याद दिला देना',
  'रमेश को रिमाइंडर लगाओ',
  'मला उद्या आठवण करून दे',
  'रमेशला संदेश तयार करा',
  'リマインドしてください',
  'ラメッシュに折り返しの電話をリマインダーで',
  'お客様へのメッセージを下書きして',
];

test('reminder and customer-message requests are draft_action in every supported language', () => {
  for (const t of draft) {
    const r = classifyIntent(t);
    assert.equal(r.intent, 'draft_action', `${t} -> ${r.intent} (${r.reasons.join('; ')})`);
    assert.equal(r.ambiguous, false, `${t} is ambiguous`);
    const d = routeIntent(r);
    assert.equal(d.allowToolExecution, true, t);
    assert.equal(d.maxTier, 'T2');
  }
});

test('plain questions are not turned into reminders', () => {
  for (const t of ['What is the stock of urea?', 'how much dues does Ramesh have', 'show sales this month', 'बिक्री बताओ']) {
    assert.notEqual(classifyIntent(t).intent, 'draft_action', t);
  }
});
