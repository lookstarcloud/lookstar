import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';

process.env.DB_PATH = ':memory:';
const { getDb } = await import('../../server/lib/db.js');
getDb(':memory:');
const watch = await import('../../server/lib/watch.js');
const nodes = await import('../../server/lib/nodes.js');
const drops = [];
watch.hooks.onDrop = (k) => drops.push(k);
watch.hooks.onNew = () => {};

const enc = new TextEncoder();
const b64u = (b) => Buffer.from(b).toString('base64url');
async function mkNode() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, ['sign', 'verify']);
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  const sign = async (t) => b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-384' }, kp.privateKey, enc.encode(t)));
  return { kp, pub, sign };
}
const w = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const POOL = '0x' + 'cd'.repeat(32);
let ts = Date.now();
const nextTs = () => (ts += 1000);
const age = (id, ms) => getDb().prepare('UPDATE nodes SET last_seen = last_seen - ? WHERE id = ?').run(ms, id);

before(() => {
  watch.registerPool({ address: POOL, dex: 'uniswap-v4-robinhood', name: 'TEST / WETH', createdAt: new Date().toISOString(), liquidityUsd: 5000, base: { symbol: 'TEST' }, quote: { address: '0x0bd7d308f8e1639fab988df18a8011f41eacad73' } });
});

test('hello registers a node and rejects bad keys', async () => {
  const n = await mkNode();
  const r = nodes.hello({ pub: n.pub, tz: 'Asia/Jakarta' }, '1.2.3.4');
  assert.equal(r.status, 200);
  assert.equal(r.body.id, nodes.nodeIdOf(n.pub));
  assert.equal(nodes.hello({ pub: 'abc', tz: 'x' }, '1.2.3.4').status, 400);
  const row = getDb().prepare('SELECT region FROM nodes WHERE id = ?').get(r.body.id);
  assert.equal(row.region, 'Asia/Jakarta');
  assert.equal(nodes.regionOf('Mars/Base'), 'Unknown');
});

test('signed report is accepted; tampered, replayed and too-fast reports are not', async () => {
  const n = await mkNode();
  const id = nodes.hello({ pub: n.pub, tz: 'Europe/Berlin' }, '5.5.5.5').body.id;
  nodes.work(id);
  const payload = JSON.stringify({ id, ts: nextTs(), rpc: [{ rpc: 'official', ok: true, ms: 120, head: 100 }, { rpc: 'drpc', ok: true, ms: 90, head: 103 }], reads: [{ pool: POOL, rpc: 'drpc', results: [w(1000), w(0)] }] });
  const sig = await n.sign(payload);
  const ok = nodes.report({ payload, sig }, '5.5.5.5');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.reads, 0, 'no reference yet: the read is stored, but only matched reads count');
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM readings WHERE node = ? AND ok = 0').get(id).n, 1);
  // tampered payload with the old signature
  assert.equal(nodes.report({ payload: payload.replace('"ms":120', '"ms":1'), sig }, '5.5.5.5').status, 401);
  // exact replay
  age(id, 20_000);
  assert.equal(nodes.report({ payload, sig }, '5.5.5.5').status, 409);
  // fresh ts but too soon after the last one
  getDb().prepare('UPDATE nodes SET last_seen = ? WHERE id = ?').run(Date.now(), id);
  const p2 = JSON.stringify({ id, ts: nextTs(), rpc: [], reads: [] });
  assert.equal(nodes.report({ payload: p2, sig: await n.sign(p2) }, '5.5.5.5').status, 429);
  // stale clock
  age(id, 20_000);
  const p3 = JSON.stringify({ id, ts: Date.now() - 600_000, rpc: [], reads: [] });
  assert.equal(nodes.report({ payload: p3, sig: await n.sign(p3) }, '5.5.5.5').status, 400);
  // lag computed from the highest head in the same report
  const lags = getDb().prepare("SELECT rpc, lag FROM rpc_samples WHERE node = ? ORDER BY rpc").all(id);
  assert.deepEqual(lags.map((x) => [x.rpc, x.lag]), [['drpc', 0], ['official', 3]]);
});

test('agreeing readings earn points, a lying node earns a strike, and a big drop triggers a chain check', async () => {
  const a = await mkNode(), b = await mkNode(), c = await mkNode();
  const ida = nodes.hello({ pub: a.pub, tz: 'UTC' }, '9.9.9.1').body.id;
  const idb = nodes.hello({ pub: b.pub, tz: 'UTC' }, '9.9.9.2').body.id;
  const idc = nodes.hello({ pub: c.pub, tz: 'UTC' }, '9.9.9.3').body.id;
  watch.recordReading(POOL, { node: 'server', reading: { liq: '1000', tick: 0 } }); // the server's own read is the reference
  for (const id of [ida, idb, idc]) nodes.work(id);
  const send = async (n, id, ip, liq) => { const payload = JSON.stringify({ id, ts: nextTs(), rpc: [], reads: [{ pool: POOL, rpc: 'official', results: [w(liq), w(0)] }] }); return nodes.report({ payload, sig: await n.sign(payload) }, ip); };
  const ra = await send(a, ida, '9.9.9.1', 1000);
  const rb = await send(b, idb, '9.9.9.2', 1001);
  assert.equal(rb.body.points >= 2, true);
  const rc = await send(c, idc, '9.9.9.3', 50); // disagrees with everyone
  assert.equal(ra.status, 200);
  const strikes = getDb().prepare('SELECT strikes FROM nodes WHERE id = ?').get(idc).strikes;
  assert.equal(strikes, 1);
  assert.ok(drops.includes(POOL), 'a 95% drop must queue a server-side confirmation');
  const pool = watch.getPool(POOL);
  assert.equal(pool.peak, '1000', 'only server reads set the peak');
  assert.equal(ra.body.points >= 2, true);
  assert.equal(rc.status, 200);
});

test('a node cannot inflate the peak, and fake RPC heads are dropped', async () => {
  const n = await mkNode();
  const id = nodes.hello({ pub: n.pub, tz: 'UTC' }, '3.3.3.3').body.id;
  nodes.work(id);
  nodes.setServerHead({ head: 1_000_000, at: Date.now() });
  const payload = JSON.stringify({ id, ts: nextTs(), rpc: [{ rpc: 'official', ok: true, ms: 1, head: 9_999_999 }, { rpc: 'drpc', ok: true, ms: 50, head: 1_000_002 }],
    reads: [{ pool: POOL, rpc: 'official', results: [w(10n ** 30n), w(0)] }] });
  const r = nodes.report({ payload, sig: await n.sign(payload) }, '3.3.3.3');
  assert.equal(r.status, 200);
  assert.equal(watch.getPool(POOL).peak, '1000');
  const rows = getDb().prepare('SELECT rpc FROM rpc_samples WHERE node = ?').all(id).map((x) => x.rpc);
  assert.deepEqual(rows, ['drpc']);
  nodes.setServerHead(null);
});

test('duplicate and unassigned reads earn nothing', async () => {
  const n = await mkNode();
  const id = nodes.hello({ pub: n.pub, tz: 'UTC' }, '2.2.2.2').body.id;
  const rd = { pool: POOL, rpc: 'official', results: [w(1000), w(0)] };
  let payload = JSON.stringify({ id, ts: nextTs(), rpc: [], reads: [rd] });
  assert.equal(nodes.report({ payload, sig: await n.sign(payload) }, '2.2.2.2').body.reads, 0, 'not assigned');
  nodes.work(id); age(id, 20_000);
  payload = JSON.stringify({ id, ts: nextTs(), rpc: [], reads: [rd, rd, rd, rd] });
  const r = nodes.report({ payload, sig: await n.sign(payload) }, '2.2.2.2');
  assert.equal(r.body.reads, 1);
  assert.equal(r.body.points, 2);
});

test('work hands out watched pools and spreads them', async () => {
  const n = await mkNode();
  const id = nodes.hello({ pub: n.pub, tz: 'UTC' }, '7.7.7.7').body.id;
  const r = nodes.work(id);
  assert.equal(r.status, 200);
  assert.equal(r.body.rpcs.length, 3);
  assert.equal(r.body.pools[0].key, POOL);
  assert.equal(nodes.work('nope').status, 404);
});

test('linking needs both the node signature and the wallet signature', async () => {
  const n = await mkNode();
  const id = nodes.hello({ pub: n.pub, tz: 'UTC' }, '8.8.8.8').body.id;
  const acct = privateKeyToAccount(generatePrivateKey());
  const other = privateKeyToAccount(generatePrivateKey());
  const ts = Date.now();
  const msg = nodes.linkMessage(id, acct.address, ts);
  const good = await nodes.link({ id, wallet: acct.address, ts, nodeSig: await n.sign(msg), walletSig: await acct.signMessage({ message: msg }) });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  // someone who only knows the node id cannot claim it: no node signature
  const thief = await nodes.link({ id, wallet: other.address, ts, nodeSig: 'AAAA', walletSig: await other.signMessage({ message: nodes.linkMessage(id, other.address, ts) }) });
  assert.equal(thief.status, 401);
  // wallet signature from a different wallet
  const wrong = await nodes.link({ id, wallet: acct.address, ts, nodeSig: await n.sign(msg), walletSig: await other.signMessage({ message: msg }) });
  assert.equal(wrong.status, 401);
  assert.equal(nodes.me(id).body.wallet, acct.address.toLowerCase());
});

test('one counted node per network for online minutes', async () => {
  const a = await mkNode(), b = await mkNode();
  const ida = nodes.hello({ pub: a.pub, tz: 'UTC' }, '6.6.6.6').body.id;
  const idb = nodes.hello({ pub: b.pub, tz: 'UTC' }, '6.6.6.6').body.id;
  const go = async (n, id) => { age(id, 61_000); const payload = JSON.stringify({ id, ts: nextTs(), rpc: [], reads: [] }); return nodes.report({ payload, sig: await n.sign(payload) }, '6.6.6.6'); };
  assert.equal((await go(a, ida)).body.counted, true);
  assert.equal((await go(b, idb)).body.counted, false);
  const lb = nodes.leaderboard();
  assert.ok(lb.length >= 1);
  const st = nodes.networkStats();
  assert.ok(st.nodesTotal >= 2);
});

test('new-node flood from one network is limited', async () => {
  let last;
  for (let i = 0; i < 8; i++) { const n = await mkNode(); last = nodes.hello({ pub: n.pub, tz: 'UTC' }, '4.4.4.4'); }
  assert.equal(last.status, 429);
});
