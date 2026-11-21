import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateIp, locateIp, withLocations } from '../../apps/api/src/geo.ts';

// Where an IP address is: local addresses are answered without any lookup; any other address is looked up only when GEO_LOOKUP_URL is set.
afterEach(() => delete process.env.GEO_LOOKUP_URL);
const reply = (body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body))) as typeof fetch;

test('private and local addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.9', '172.20.1.1', '::1', 'fe80::1', '::ffff:10.0.0.1']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['47.11.5.6', '172.32.0.1', '8.8.8.8']) assert.ok(!isPrivateIp(ip), ip);
});

test('a local address needs no service; a public one has no place until a service is set up', async () => {
  const never = (async () => assert.fail('no lookup expected')) as unknown as typeof fetch;
  assert.equal(await locateIp('127.0.0.1', never), 'This computer or local network');
  assert.equal(await locateIp('47.11.5.6', never), null);
  assert.equal(await locateIp(null, never), null);
});

test('a configured service gives "city, region, country"; a failure or a refusal leaves the place out', async () => {
  process.env.GEO_LOOKUP_URL = 'https://geo.test/{ip}';
  assert.equal(await locateIp('47.11.1.1', reply({ success: true, city: 'Solapur', region: 'Maharashtra', country: 'India' })), 'Solapur, Maharashtra, India');
  assert.equal(
    await locateIp('47.11.1.2', reply({ status: 'success', city: 'Pune', regionName: 'Maharashtra', country: 'India' })),
    'Pune, Maharashtra, India',
  );
  assert.equal(await locateIp('47.11.1.3', reply({ success: false })), null);
  assert.equal(await locateIp('47.11.1.4', (async () => Promise.reject(new Error('down'))) as unknown as typeof fetch), null);
  const rows = await withLocations([{ ip: '47.11.1.1' }, { ip: null }, { ip: '10.0.0.1' }]);
  assert.deepEqual(
    rows.map((r) => r.location),
    ['Solapur, Maharashtra, India', null, 'This computer or local network'],
    'an address already looked up is answered from memory',
  );
});
