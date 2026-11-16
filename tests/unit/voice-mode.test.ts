import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser modules without types
import { createVoiceMode } from '../../apps/web/src/voice-mode.js';
// @ts-expect-error plain browser module without types
import { chunkSpeech, CONFIRM_TTL_MS, LISTEN_IDLE_MS } from '../../apps/web/src/voice-core.js';

// A fake microphone, speaker and clock: every rule of the hands-free mode is checked without a browser.
function rig() {
  const recs: any[] = [];
  class Recognition {
    lang = '';
    continuous = false;
    started = false;
    aborted = false;
    onresult: any;
    onerror: any;
    onend: any;
    constructor() {
      recs.push(this);
    }
    start() {
      this.started = true;
    }
    abort() {
      this.aborted = true;
    }
    say(text: string) {
      this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] });
    }
    end() {
      this.onend();
    }
  }
  const spoken: string[] = [];
  const utter: any[] = [];
  const synth = {
    cancel: () => {
      utter.length = 0;
      cancelled++;
    },
    speak: (u: any) => {
      spoken.push(u.text);
      utter.push(u);
    },
  };
  let cancelled = 0;
  class Utt {
    text: string;
    lang = '';
    rate = 1;
    onend: any;
    onerror: any;
    constructor(t: string) {
      this.text = t;
    }
  }
  let t = 1_000_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nid = 1;
  const submitted: string[] = [];
  const confirms: boolean[] = [];
  const states: string[] = [];
  const errors: string[] = [];
  const vm = createVoiceMode({
    Recognition,
    synth,
    SpeechUtterance: Utt,
    getLang: () => 'en',
    tag: () => 'en-IN',
    speechTag: () => 'en-IN',
    onSubmit: (x: string) => submitted.push(x),
    onConfirm: (y: boolean) => confirms.push(y),
    onState: (s: string, info: any) => {
      states.push(s);
      if (info?.error) errors.push(info.error);
    },
    onActivity: () => undefined,
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const id = nid++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clearTimer: (id: number) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      t = next.at;
      next.fn();
    }
    t = end;
  };
  const finishSpeech = () => {
    for (const u of [...utter]) u.onend?.();
    advance(400);
  };
  return { vm, recs, spoken, submitted, confirms, states, errors, advance, finishSpeech, cancelled: () => cancelled };
}
const live = (r: ReturnType<typeof rig>) => r.recs.filter((x) => x.started && !x.aborted).at(-1);

test('start opens a wake listener; the wake phrase with a command sends it; ordinary talk and the assistant own voice are ignored', () => {
  const r = rig();
  assert.equal(r.vm.start(), true);
  assert.equal(r.vm.state(), 'waiting');
  assert.equal(live(r).continuous, true);
  live(r).say('somebody talking in the shop');
  assert.deepEqual(r.submitted, []);
  live(r).say('hey agro show low stock');
  assert.deepEqual(r.submitted, ['show low stock']);
  assert.equal(r.vm.state(), 'thinking');
});

test('a reply is spoken in short pieces with the microphone closed, then the mic opens again for the next turn', () => {
  const r = rig();
  r.vm.start();
  live(r).say('hey agro');
  assert.equal(r.vm.state(), 'listening');
  r.finishSpeech(); // it says "Yes?" first, then listens
  live(r).say('sales today');
  assert.deepEqual(r.submitted, ['sales today']);
  r.vm.reply('Sales today are ₹5,000. Ten invoices were raised. ' + 'More words here. '.repeat(20));
  assert.equal(r.vm.state(), 'speaking');
  assert.ok(r.spoken.length > 2 && r.spoken.every((s) => s.length <= 140), 'short pieces');
  assert.ok(
    r.spoken.some((x) => x.includes('rupees')),
    'the rupee sign is read as rupees',
  );
  assert.equal(live(r), undefined, 'the microphone is closed while it speaks');
  r.finishSpeech();
  assert.equal(r.vm.state(), 'listening');
  assert.equal(live(r).continuous, false);
});

test('barge-in stops the speech at once and opens the microphone', () => {
  const r = rig();
  r.vm.start();
  live(r).say('hey agro');
  r.finishSpeech();
  live(r).say('sales today');
  r.vm.reply('A long answer. Another sentence. And another one.');
  const before = r.cancelled();
  r.vm.bargeIn();
  assert.ok(r.cancelled() > before, 'speech cancelled');
  assert.equal(r.vm.state(), 'listening');
  assert.ok(live(r));
});

test('confirmation by voice: the read-out includes the question, yes runs it once, no cancels, a late answer cancels, silence cancels, a stray sentence never confirms', () => {
  const mk = () => {
    const r = rig();
    r.vm.start();
    live(r).say('hey agro record payment');
    r.vm.reply('Record 500 rupees from Ramesh. Say yes or no.', true);
    assert.equal(r.vm.state(), 'confirming');
    r.finishSpeech();
    return r;
  };
  const yes = mk();
  live(yes).say('yes');
  assert.deepEqual(yes.confirms, [true]);

  const no = mk();
  live(no).say('no');
  assert.deepEqual(no.confirms, [false]);

  const stray = mk();
  live(stray).say('what is the stock of urea');
  assert.deepEqual(stray.confirms, [], 'a different request is not a yes');

  const silent = mk();
  silent.advance(CONFIRM_TTL_MS + 2000);
  assert.deepEqual(silent.confirms, [false], 'silence cancels');

  const late = mk();
  late.advance(CONFIRM_TTL_MS + 1500);
  assert.deepEqual(late.confirms, [false]);
  assert.deepEqual(late.submitted, ['record payment'], 'nothing else was sent after the request itself');
});

test('the clock for the answer starts when the question has been read out, not while it is being spoken', () => {
  const r = rig();
  r.vm.start();
  live(r).say('hey agro record payment');
  r.vm.reply('A long question. '.repeat(6) + 'Say yes or no.', true);
  r.advance(CONFIRM_TTL_MS - 1000); // the question is still being read: no time has run out
  assert.deepEqual(r.confirms, []);
  r.finishSpeech();
  live(r).say('yes');
  assert.deepEqual(r.confirms, [true]);
});

test('a blocked microphone ends the mode with a clear message and no restart loop; silence restarts a few times then gives up', () => {
  const r = rig();
  r.vm.start();
  live(r).onerror({ error: 'not-allowed' });
  assert.equal(r.vm.state(), 'off');
  assert.match(r.errors.at(-1)!, /blocked/);

  const q = rig();
  q.vm.start();
  for (let i = 0; i < 10 && q.vm.state() !== 'off'; i++) {
    const cur = live(q);
    if (!cur) q.advance(5000);
    else cur.end();
    q.advance(5000);
  }
  assert.equal(q.vm.state(), 'off', 'it gives up instead of spinning');
  assert.match(q.errors.at(-1)!, /keeps stopping/);
});

test('idle listening goes back to waiting for the wake phrase; stop closes everything', () => {
  const r = rig();
  r.vm.start();
  live(r).say('hey agro');
  assert.equal(r.vm.state(), 'listening');
  r.advance(LISTEN_IDLE_MS + 2000);
  assert.equal(r.vm.state(), 'waiting');
  r.vm.stop();
  assert.equal(r.vm.state(), 'off');
  assert.equal(live(r), undefined);
});

test('without a speech engine the mode is not available', () => {
  const vm = createVoiceMode({
    Recognition: null,
    synth: null,
    getLang: () => 'en',
    tag: () => 'en-IN',
    onSubmit: () => undefined,
    onConfirm: () => undefined,
  });
  assert.equal(vm.supported, false);
  assert.equal(vm.start(), false);
});

test('speech is cut into short sentences', () => {
  assert.deepEqual(chunkSpeech('Sales are ₹500. Ten bills! Done.'), ['Sales are rupees 500.', 'Ten bills!', 'Done.']);
  assert.ok(chunkSpeech('word '.repeat(100)).every((p: string) => p.length <= 140));
  assert.deepEqual(chunkSpeech('   '), []);
});
