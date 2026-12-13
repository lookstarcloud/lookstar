import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';

process.env.DB_PATH = ':memory:';
const { getDb } = await import('../../server/lib/db.js');
getDb(':memory:');
const push = await import('../../server/lib/push.js');

const sent = [];
globalThis.fetch = async (url, opts) => { sent.push({ url, opts }); return { ok: true, status: 201 }; };
const POOL = '0x' + 'ab'.repeat(20);
const EP = 'https://fcm.googleapis.com/fcm/send/abc123';

test('only real push services are accepted as endpoints', async () => {
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'https://fcm.googleapis.com.evil.io/x', 42])
    assert.equal((await push.subscribe({ sub: { endpoint: bad }, pools: [POOL] })).status, 400, String(bad));
  assert.equal((await push.subscribe({ sub: { endpoint: EP }, pools: [POOL, 'junk'] })).body.pools, 1);
  assert.equal(push.takePending(push.subId(EP)).items[0].kind, 'hello'); // the first push says alerts are on
  sent.length = 0;
});

test('a pull is queued for holders, pushed once, and kept for re-shows until it is old', async () => {
  push.notifyPull({ id: 7, ts: Date.now(), pool: POOL, type: 'lp_pulled', pct: 1, actor: '0x' + '11'.repeat(20) }, 'TEST / WETH');
  push.notifyPull({ id: 8, ts: Date.now(), pool: '0x' + 'cd'.repeat(20), type: 'lp_pulled', pct: 1 }, 'OTHER');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, EP);
  const id = push.subId(EP);
  const first = push.takePending(id);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].name, 'TEST / WETH');
  assert.equal(push.takePending(id).items.length, 1); // a second wake-up shows the same pull (same tag), not a blank notice
  push.notifyPull({ id: 10, ts: Date.now() - 7 * 3_600_000, pool: POOL, type: 'lp_pulled', pct: 1 }, 'OLD');
  assert.ok(!push.takePending(id).items.some((x) => x.id === 10)); // older than the push TTL: never shown as new
  assert.equal(push.takePending('nope').items.length, 0);
});

test('the VAPID header is a valid ES256 JWT for the endpoint origin', () => {
  const h = sent[0].opts.headers.authorization;
  const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h);
  const [hd, cl, sig] = t.split('.');
  const claims = JSON.parse(Buffer.from(cl, 'base64url'));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  const raw = Buffer.from(k, 'base64url');
  const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(hd + '.' + cl), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('one network cannot fill the list', async () => {
  let last;
  for (let i = 0; i < 12; i++) last = await push.subscribe({ sub: { endpoint: EP + '/spam' + i }, pools: [] }, '9.9.9.9');
  assert.equal(last.status, 429);
});

test('a subscription the push service refuses is not stored', async () => {
  const keep = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 400 });
  const r = await push.subscribe({ sub: { endpoint: EP + '/fake' }, pools: [POOL] }, '1.2.3.4');
  globalThis.fetch = keep;
  assert.equal(r.status, 400);
  assert.equal(push.takePending(push.subId(EP + '/fake')).items.length, 0);
});

test('a gone subscription is removed', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 410 });
  push.notifyPull({ id: 9, ts: 1, pool: POOL, type: 'lp_pulled', pct: 1 }, 'TEST');
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!push.heldPools().includes(POOL));
});
