import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelClaim, provenanceLine, validateAnswer } from '../../modules/ai/src/domain/assistant-response.ts';

const base = { toolResults: [], toolCallsConfirmed: [], pendingApprovalTools: [] };
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

test('a number missing from tool results is flagged and disclaimed', () => {
  const r = validateAnswer({ ...base, text: 'Your sales were ₹5,67,890 this week.', toolResults: [{ name: 'sales', content: '{"total":123456}' }] });
  assert.ok(codes(r).includes('UNGROUNDED_NUMBER'));
  assert.match(r.text, /could not be matched/);
  assert.equal(r.ok, false);
});

test('grounded amounts pass, including Indian grouping and small ints, years and dates', () => {
  const r = validateAnswer({
    ...base,
    text: 'On 2026-11-16 you had 3 orders worth ₹1,23,456.50 in 2026, the 2nd best.',
    toolResults: [{ name: 'sales', content: '{"total":123456.5}' }],
  });
  assert.deepEqual(r.issues, []);
  assert.ok(r.ok);
});

test('success claim without a confirmed call is rewritten as not done', () => {
  const r = validateAnswer({ ...base, text: 'Sure. The purchase order has been created.' });
  assert.ok(codes(r).includes('UNCONFIRMED_ACTION_CLAIM'));
  assert.match(r.text, /not been done yet/);
  assert.doesNotMatch(r.text, /created/);
});

test('claims in Hindi and Japanese are caught, negated ones are not', () => {
  assert.ok(codes(validateAnswer({ ...base, text: 'ऑर्डर कर दिया गया है।' })).includes('UNCONFIRMED_ACTION_CLAIM'));
  assert.ok(codes(validateAnswer({ ...base, text: '注文は完了しました。' })).includes('UNCONFIRMED_ACTION_CLAIM'));
  assert.deepEqual(validateAnswer({ ...base, text: 'The order is not created yet.' }).issues, []);
});

test('a confirmed call lets a success claim stand', () => {
  const r = validateAnswer({ ...base, text: 'The customer was added.', toolCallsConfirmed: ['add_customer'] });
  assert.deepEqual(r.issues, []);
});

test('pending approval adds a notice unless already mentioned', () => {
  const r = validateAnswer({ ...base, text: 'I drafted a purchase order.', pendingApprovalTools: ['draft_po'] });
  assert.ok(codes(r).includes('MISSING_APPROVAL_NOTICE'));
  assert.match(r.text, /approval/);
  assert.deepEqual(validateAnswer({ ...base, text: 'Drafted; it needs your approval.', pendingApprovalTools: ['draft_po'] }).issues, []);
});

test('the model saying it approved is flagged and replaced', () => {
  const r = validateAnswer({ ...base, text: 'I approved the recommendation for you.' });
  assert.ok(codes(r).includes('MODEL_APPROVAL_CLAIM'));
  assert.match(r.text, /person must approve/);
});

test('script, tags, javascript urls, images and external links are removed', () => {
  const r = validateAnswer({
    ...base,
    text: 'Hi <script>alert(1)</script><b>there</b> ![x](https://evil.example/p.png) [click](https://evil.example) [bad](javascript:alert(1)) [ok](/reports/1)',
  });
  assert.ok(codes(r).includes('UNSAFE_MARKUP'));
  assert.doesNotMatch(r.text, /<|script|evil|javascript|alert/);
  assert.match(r.text, /there/);
  assert.match(r.text, /click/);
  assert.match(r.text, /\[ok\]\(\/reports\/1\)/);
});

test('secrets are removed', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcDEF123';
  const r = validateAnswer({ ...base, text: `key sk-ant-api03-ABCDEFGH12345 and Authorization: Bearer abcdef1234567890xyz and ${jwt}` });
  assert.ok(codes(r).includes('SECRET_REMOVED'));
  assert.doesNotMatch(r.text, /sk-ant|abcdef1234567890|eyJ/);
});

test('very long answers are capped', () => {
  const r = validateAnswer({ ...base, text: 'word '.repeat(2000) });
  assert.ok(codes(r).includes('TRUNCATED'));
  assert.ok(r.text.length <= 4000);
});

test('labels and provenance disclose stale sources', () => {
  assert.match(labelClaim('PROPOSED'), /approval/);
  assert.notEqual(labelClaim('FACT'), labelClaim('RECOMMENDATION'));
  const line = provenanceLine([
    { source: 'stock', asOf: '2026-11-15' },
    { source: 'prices', asOf: '2026-10-01', stale: true },
  ]);
  assert.match(line, /stock \(as of 2026-11-15\)/);
  assert.match(line, /prices .*out of date/);
  assert.match(provenanceLine([]), /no data/);
});
