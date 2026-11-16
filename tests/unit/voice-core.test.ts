import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as v from '../../apps/web/src/voice-core.js';

test('the wake phrase is recognised in English, Hindi and Japanese, with or without a command after it, and ordinary speech is not a wake', () => {
  assert.deepEqual(v.matchWake('Hey Agro'), { hit: true, rest: '' });
  assert.deepEqual(v.matchWake('hey agro, show today sales'), { hit: true, rest: 'show today sales' });
  assert.deepEqual(v.matchWake('हे एग्रो आज की बिक्री दिखाओ'), { hit: true, rest: 'आज की बिक्री दिखाओ' });
  assert.deepEqual(v.matchWake('ヘイ アグロ 在庫を見せて'), { hit: true, rest: '在庫を見せて' });
  assert.equal(v.matchWake('the agro shop is closed today').hit, false, 'the name inside a sentence is not a wake');
  assert.equal(v.matchWake('hey siri what is the weather').hit, false);
  assert.equal(v.matchWake('').hit, false);
});

test('spoken confirmation is strict: a short clear yes confirms; no always wins; long, mixed or unrelated speech never confirms', () => {
  assert.equal(v.parseConfirm('yes', 'en'), 'yes');
  assert.equal(v.parseConfirm('Yes, confirm.', 'en'), 'yes');
  assert.equal(v.parseConfirm('हाँ कर दो', 'hi'), 'yes');
  assert.equal(v.parseConfirm('haan', 'hi'), 'yes');
  assert.equal(v.parseConfirm('होय', 'mr'), 'yes');
  assert.equal(v.parseConfirm('はい', 'ja'), 'yes');
  assert.equal(v.parseConfirm('no', 'en'), 'no');
  assert.equal(v.parseConfirm('नहीं', 'hi'), 'no');
  assert.equal(v.parseConfirm('नाही', 'mr'), 'no');
  assert.equal(v.parseConfirm('いいえ', 'ja'), 'no');
  assert.equal(v.parseConfirm('yes no', 'en'), 'no', 'a mixed answer is a no');
  assert.equal(v.parseConfirm('yes but make it five thousand instead of five hundred', 'en'), 'unclear', 'a change is not a confirmation');
  assert.equal(v.parseConfirm('what is the stock of urea', 'en'), 'unclear');
  assert.equal(v.parseConfirm('', 'en'), 'unclear');
  assert.equal(v.parseConfirm('yes yes yes yes yes yes yes', 'en'), 'unclear', 'rambling is not an answer');
});

test('the assistant own voice is not taken as input', () => {
  const said = 'Record a payment of 500 rupees by cash. Say yes to confirm or no to cancel.';
  assert.equal(v.isEcho('record a payment of 500 rupees by cash', said), true);
  assert.equal(v.isEcho('say yes to confirm or no to cancel', said), true);
  assert.equal(v.isEcho('yes', said), false, 'a one-word answer is the person');
  assert.equal(v.isEcho('show me the stock of urea', said), false);
});

test('read-back states the exact values and the question; unknown tools are not confirmable by voice', () => {
  assert.equal(
    v.readBack('record_payment', { amount: 1250, mode: 'UPI' }, 'en'),
    'Record a payment of 1,250 rupees by upi. Say yes to confirm or no to cancel.',
  );
  assert.match(v.readBack('add_customer', { name: 'Ramesh', mobile: '9876543210' }, 'en'), /Ramesh, mobile 9 8 7 6 5 4 3 2 1 0/);
  assert.match(v.readBack('sign_out', {}, 'hi'), /^Sign out\. .*हाँ/);
  assert.equal(v.readBack('run_sql', { q: 'x' }, 'en'), null);
  assert.equal(v.readBack('record_payment', { amount: 'abc' }, 'en'), null);
});

const run = (s: any, e: any, now = 0) => v.step(s, e, now);

test('hands-free session: wake, speak, answer, listen again; barge-in stops speech; stop turns everything off', () => {
  let r = run(v.initialSession(), { type: 'start' });
  assert.equal(r.session.state, 'waiting');
  assert.deepEqual(r.effects, ['listen-wake']);
  r = run(r.session, { type: 'wake-heard', text: 'Hey Agro' });
  assert.equal(r.session.state, 'listening');
  r = run(r.session, { type: 'heard', text: 'show sales', lang: 'en' });
  assert.equal(r.session.state, 'thinking');
  assert.ok(r.effects.includes('send:show sales'));
  r = run(r.session, { type: 'reply', spoken: 'Sales today are 5000 rupees.' });
  assert.equal(r.session.state, 'speaking');
  r = run(r.session, { type: 'barge-in' });
  assert.equal(r.session.state, 'listening');
  assert.ok(r.effects.includes('cancel-speech'));
  const off = run(r.session, { type: 'stop' });
  assert.equal(off.session.state, 'off');
  assert.ok(off.effects.includes('stop-listen') && off.effects.includes('cancel-speech'));
});

test('a wake phrase said with a command sends it at once; speech that is not the wake phrase is ignored while waiting; the assistant echo is ignored', () => {
  const w = run(v.initialSession(), { type: 'start' }).session;
  const cmd = run(w, { type: 'wake-heard', text: 'hey agro low stock products' });
  assert.deepEqual(cmd.effects, ['stop-listen', 'send:low stock products']);
  assert.equal(run(w, { type: 'wake-heard', text: 'customer talking about the weather' }).session.state, 'waiting');
  const spoke = { ...w, lastSpoken: 'hey agro your stock is low today' };
  assert.equal(run(spoke, { type: 'wake-heard', text: 'hey agro your stock is low today' }).session.state, 'waiting', 'its own voice never wakes it');
});

test('confirming: yes runs, no cancels, unclear asks again, late cancels; the pending action is cleared on every outcome', () => {
  const s = run(
    { ...v.initialSession(), state: 'thinking' },
    { type: 'reply', spoken: 'Record a payment of 500 rupees. Say yes to confirm or no to cancel.', needsConfirm: { id: 't1' } },
    1000,
  ).session;
  assert.equal(s.state, 'confirming');
  assert.deepEqual(run(s, { type: 'heard', text: 'maybe later', lang: 'en' }, 2000).effects.slice(0, 1), ['say:Please say yes or no.']);
  const yes = run(s, { type: 'heard', text: 'yes', lang: 'en' }, 2000);
  assert.deepEqual(yes.effects, ['confirm-run']);
  assert.equal(yes.session.pending, null);
  const no = run(s, { type: 'heard', text: 'no', lang: 'en' }, 2000);
  assert.ok(no.effects.includes('confirm-cancel') && no.session.pending === null);
  const late = run(s, { type: 'heard', text: 'yes', lang: 'en' }, 1000 + v.CONFIRM_TTL_MS + 1);
  assert.ok(late.effects.includes('confirm-cancel'), 'a late yes does not confirm');
  assert.ok(!late.effects.includes('confirm-run'));
  assert.ok(run(s, { type: 'tick' }, 1000 + v.CONFIRM_TTL_MS + 1).effects.includes('confirm-cancel'), 'silence cancels');
  const echo = run(s, { type: 'heard', text: 'say yes to confirm or no to cancel', lang: 'en' }, 2000);
  assert.equal(echo.session.state, 'confirming');
  assert.deepEqual(echo.effects, [], 'the assistant own read-back is not an answer');
});

test('after eight turns without the wake phrase the session goes back to waiting for it', () => {
  const s = { ...v.initialSession(), state: 'listening', turns: v.MAX_TURNS_WITHOUT_WAKE };
  const r = run(s, { type: 'heard', text: 'and the next one', lang: 'en' });
  assert.equal(r.session.state, 'waiting');
});

test('a line spoken before any request (the briefing offer) returns to waiting for the wake phrase; the wake phrase said while listening is not part of the request', () => {
  const waiting = run(v.initialSession(), { type: 'start' }).session;
  const offered = run(waiting, { type: 'reply', spoken: "Say briefing for today's summary." });
  assert.equal(offered.session.state, 'speaking');
  const done = run(offered.session, { type: 'spoken-done' });
  assert.equal(done.session.state, 'waiting', 'it must not start listening to the room by itself');
  assert.deepEqual(done.effects, ['listen-wake']);

  const listening = { ...v.initialSession(), state: 'listening', turns: 0 };
  const r = run(listening, { type: 'heard', text: 'hey agro show low stock', lang: 'en' });
  assert.ok(r.effects.includes('send:show low stock'), r.effects.join());
  const bare = run(listening, { type: 'heard', text: 'hey agro', lang: 'en' });
  assert.equal(bare.session.state, 'listening', 'the wake phrase alone is not a request');
  assert.ok(!bare.effects.some((x: string) => x.startsWith('send:')));
});

test('doubtful or negated answers are never a yes', () => {
  for (const t of ['not sure', 'not correct', 'I am not sure', 'never mind yes', 'mat kar do', 'मत कर दो', 'नहीं करो', 'नको करा', 'はいじゃない'])
    assert.notEqual(v.parseConfirm(t, 'en'), 'yes', t);
  assert.equal(v.parseConfirm('yes', 'en'), 'yes');
  assert.equal(v.parseConfirm('haan kar do', 'hi'), 'yes');
  assert.equal(v.parseConfirm('हाँ कर दो', 'hi'), 'yes');
});
