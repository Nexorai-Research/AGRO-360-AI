import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import { MAX_AUDIO_BYTES, MinuteLimiter, parseSttBody, parseTtsBody, readCapped, upstreamError } from '../../apps/api/src/assistant-voice.ts';
import { isPrivateHost, voiceConfigFromEnv } from '../../apps/api/src/voice-config.ts';

// The pure parts of the optional voice routes: where the speech service may be, what a request may contain, the per-person limit, and what the browser is told when the service fails. No network, no database.
const refused = (fn: () => unknown, code = 'VALIDATION_FAILED') => assert.throws(fn, (e: unknown) => e instanceof DomainError && e.code === code, code);
const wav = (bytes: number) => {
  const b = Buffer.alloc(bytes);
  b.write('RIFF', 0, 'latin1');
  b.write('WAVE', 8, 'latin1');
  return b;
};

test('off when VOICE_SERVICE_URL is not set', () => {
  assert.equal(voiceConfigFromEnv({}), null);
  assert.equal(voiceConfigFromEnv({ VOICE_SERVICE_URL: '   ' }), null);
});

test('only localhost and private-network addresses are accepted by default', () => {
  for (const ok of [
    'http://LocalHost',
    'http://127.0.0.1:8765/',
    'http://10.1.2.3',
    'http://172.16.0.5:9000',
    'http://172.31.255.255',
    'http://192.168.1.20:8765',
    'http://[::1]:8765',
    'http://[fd12:3456::1]:8765',
  ])
    assert.ok(voiceConfigFromEnv({ VOICE_SERVICE_URL: ok }), ok);
  for (const bad of [
    'http://169.254.169.254', // cloud metadata
    'http://8.8.8.8',
    'http://172.32.0.1',
    'http://172.15.0.1',
    'http://0.0.0.0',
    'https://example.com',
    'http://voice.internal',
    'http://[::ffff:8.8.8.8]',
    'http://127.0.0.1.evil.com',
    'http://localhost.evil.com',
  ])
    assert.throws(() => voiceConfigFromEnv({ VOICE_SERVICE_URL: bad }), /private-network/, bad);
});

test('a bad address is refused at start-up with a clear message', () => {
  assert.throws(() => voiceConfigFromEnv({ VOICE_SERVICE_URL: 'not a url' }), /valid address/);
  assert.throws(() => voiceConfigFromEnv({ VOICE_SERVICE_URL: 'ftp://127.0.0.1' }), /http/);
  assert.throws(() => voiceConfigFromEnv({ VOICE_SERVICE_URL: 'http://user:pw@127.0.0.1' }), /user name/);
  assert.throws(() => voiceConfigFromEnv({ VOICE_SERVICE_URL: 'http://127.0.0.1/?x=1' }), /query/);
});

test('a name or a public host works only when it is listed explicitly; the trailing slash and the token are handled', () => {
  assert.deepEqual(voiceConfigFromEnv({ VOICE_SERVICE_URL: 'http://voice:8765/', VOICE_SERVICE_ALLOW_HOSTS: 'Voice, other' }), {
    baseUrl: 'http://voice:8765',
    token: null,
  });
  assert.equal(
    voiceConfigFromEnv({ VOICE_SERVICE_URL: 'https://speech.example.org/v1/', VOICE_SERVICE_ALLOW_HOSTS: 'speech.example.org', VOICE_SERVICE_TOKEN: ' t ' })!
      .baseUrl,
    'https://speech.example.org/v1',
  );
  assert.equal(voiceConfigFromEnv({ VOICE_SERVICE_URL: 'http://127.0.0.1:1', VOICE_SERVICE_TOKEN: ' t ' })!.token, 't');
  assert.throws(() => voiceConfigFromEnv({ VOICE_SERVICE_URL: 'http://voice:8765', VOICE_SERVICE_ALLOW_HOSTS: 'other' }), /private-network/);
  assert.equal(isPrivateHost('LOCALHOST'), true);
});

test('speech-to-text request: language list, base64, size limit and WAV versus raw PCM', () => {
  const ok = parseSttBody({ lang: 'mr', audio: wav(40_000).toString('base64') });
  assert.equal(ok.lang, 'mr');
  assert.equal(ok.contentType, 'audio/wav');
  assert.equal(parseSttBody({ lang: 'ja', audio: Buffer.alloc(40_000).toString('base64') }).contentType, 'audio/pcm');
  refused(() => parseSttBody({ lang: 'fr', audio: 'AAAA' }));
  refused(() => parseSttBody({ lang: 'en' }));
  refused(() => parseSttBody({ lang: 'en', audio: 'not base64!' }));
  refused(() => parseSttBody({ lang: 'en', audio: Buffer.alloc(100).toString('base64') }), 'VALIDATION_FAILED'); // too short
  refused(() => parseSttBody({ lang: 'en', audio: Buffer.alloc(MAX_AUDIO_BYTES + 1).toString('base64') }));
  refused(() => parseSttBody(null));
  assert.equal(parseSttBody({ lang: 'en', audio: Buffer.alloc(MAX_AUDIO_BYTES).toString('base64') }).bytes.length, MAX_AUDIO_BYTES);
});

test('text-to-speech request: trimmed, 600 characters at most, known language', () => {
  assert.deepEqual(parseTtsBody({ lang: 'hi', text: '  नमस्ते  ' }), { lang: 'hi', text: 'नमस्ते' });
  assert.equal(parseTtsBody({ lang: 'en', text: 'x'.repeat(600) }).text.length, 600);
  refused(() => parseTtsBody({ lang: 'en', text: 'x'.repeat(601) }));
  refused(() => parseTtsBody({ lang: 'en', text: '  ' }));
  refused(() => parseTtsBody({ lang: 'zz', text: 'a' }));
  refused(() => parseTtsBody({ lang: 'en', text: 5 }));
});

test('the service error status becomes a fixed sentence for the browser', () => {
  assert.equal(upstreamError(501).code, 'VOICE_MODEL_NOT_INSTALLED');
  assert.equal(upstreamError(413).code, 'VALIDATION_FAILED');
  for (const s of [401, 500, 502, 503]) assert.equal(upstreamError(s).code, 'VOICE_UNAVAILABLE');
});

test('per-person rate limit: the 21st call in a minute is refused, another key is not, and the window moves on', () => {
  const l = new MinuteLimiter(20);
  for (let i = 0; i < 20; i++) l.admit('a', 1000 + i);
  refused(() => l.admit('a', 1100), 'RATE_LIMITED');
  l.admit('b', 1100);
  l.admit('a', 62_000);
});

test('a reply from the speech service larger than the cap is refused while it is read', async () => {
  const stream = (n: number) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < n; i++) c.enqueue(new Uint8Array(100));
        c.close();
      },
    });
  const res = (n: number, len?: string) => ({ headers: { get: (k: string) => (k === 'content-length' ? (len ?? null) : null) }, body: stream(n) });
  assert.equal((await readCapped(res(5), 1000)).length, 500);
  await assert.rejects(readCapped(res(20), 1000), (e: unknown) => e instanceof DomainError && e.code === 'VOICE_UNAVAILABLE');
  await assert.rejects(readCapped(res(1, '5000'), 1000), (e: unknown) => e instanceof DomainError);
});
