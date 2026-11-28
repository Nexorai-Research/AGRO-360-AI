import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startAssistantHarness } from './assistant-harness.ts';
import type { Harness } from './assistant-harness.ts';
import { render } from '../src/metrics.ts';

// G22 / ACR-010: until server-side approval exists (WP-T3b), the model may not ask for BUSINESS WRITES unless the server is explicitly set to allow it (ASSISTANT_ALLOW_CHAT_WRITES). A client-side
// confirmation is not server-side approval. With the setting off, record_payment and add_customer never reach the browser, whatever role the person has; reads and navigation are unaffected.
let off: Harness;
let on: Harness;
before(async () => {
  off = await startAssistantHarness({ allowWrites: false });
  on = await startAssistantHarness({ allowWrites: true });
});
after(async () => {
  await off.close();
  await on.close();
});

const ask = async (h: Harness, tok: string, mode: string) => {
  const r = await fetch(`${h.base}/api/v1/assistant/chat`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'Idempotency-Key': `k-${Math.random().toString(16).slice(2)}-padding` },
    body: JSON.stringify({ messages: [{ role: 'user', content: `MODE:${mode}` }] }),
  });
  assert.equal(r.status, 200);
  return (await r.json()) as { content: { type: string; name?: string; text?: string }[]; stopReason: string };
};
const count = (reason: string): number => {
  const series = `agro360_assistant_tool_refusals_total{reason="${reason}"}`;
  const line = render()
    .split(String.fromCharCode(10))
    .find((l) => l.startsWith(`${series} `));
  return Number(line?.slice(series.length + 1) ?? 0);
};

test('with chat writes off a payment request never reaches the browser, even for a role that holds receipt.create, and the person is told it is switched off', async () => {
  const admin = await off.person(0, 'franchise_admin');
  const before = count('BLOCKED');
  const a = await ask(off, admin.token, 'payment');
  assert.equal(
    a.content.some((b) => b.type === 'tool_use'),
    false,
  );
  assert.match(a.content[a.content.length - 1]!.text ?? '', /switched off on this server/);
  assert.equal(a.stopReason, 'end_turn');
  assert.equal(count('BLOCKED') - before, 1, 'counted by reason');
});

test('with chat writes off, reads still reach the browser', async () => {
  const admin = await off.person(0, 'franchise_admin');
  const a = await ask(off, admin.token, 'toolUse');
  assert.equal(a.content.filter((b) => b.type === 'tool_use').length, 1);
  assert.equal(a.stopReason, 'tool_use');
});

test('with chat writes on (development and test) the same payment request passes for a permitted role', async () => {
  const admin = await on.person(0, 'franchise_admin');
  const a = await ask(on, admin.token, 'payment');
  assert.equal(a.content.filter((b) => b.type === 'tool_use').length, 1);
});

// The capability the browser asks before it proposes a write (so the person-typed rule commands, which never reach the model, are blocked too).
test('GET /assistant/capabilities tells the browser whether business writes are allowed; it needs a sign-in and fails closed', async () => {
  const get = (h: Harness, tok: string | null) => fetch(`${h.base}/api/v1/assistant/capabilities`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
  const a = await off.person(0, 'cashier');
  const b = await on.person(0, 'cashier');
  const r1 = await get(off, a.token);
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), { chatWrites: false, approvalRequired: false });
  const r2 = await get(on, b.token);
  assert.deepEqual(await r2.json(), { chatWrites: true, approvalRequired: true });
  assert.equal((await get(off, null)).status, 401);
  const none = await startAssistantHarness({ assistant: 'none' });
  try {
    const c = await none.person(0, 'cashier');
    assert.deepEqual(
      await (await get(none, c.token)).json(),
      { chatWrites: false, approvalRequired: false },
      'no assistant configured: writes are not allowed',
    );
  } finally {
    await none.close();
  }
});
