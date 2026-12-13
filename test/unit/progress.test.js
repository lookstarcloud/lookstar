import { test, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
const { getDb } = await import('../../server/lib/db.js');
getDb(':memory:');
const watch = await import('../../server/lib/watch.js');
const nodes = await import('../../server/lib/nodes.js');
const prog = await import('../../server/lib/progress.js');
watch.hooks.onDrop = () => {};
watch.hooks.onNew = () => {};

const enc = new TextEncoder();
const b64u = (b) => Buffer.from(b).toString('base64url');
async function mkNode() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, ['sign', 'verify']);
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  const sign = async (t) => b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-384' }, kp.privateKey, enc.encode(t)));
  return { pub, sign };
}
let ts = Date.now();
const nextTs = () => (ts += 1000);
const age = (id, ms) => getDb().prepare('UPDATE nodes SET last_seen = last_seen - ? WHERE id = ?').run(ms, id);
const pts = (id) => getDb().prepare('SELECT points FROM nodes WHERE id = ?').get(id).points;
const POOL = '0x' + 'ab'.repeat(32);

before(() => {
  watch.registerPool({ address: POOL, dex: 'uniswap-v4-robinhood', name: 'RUG / WETH', createdAt: new Date().toISOString(), liquidityUsd: 5000, base: { symbol: 'RUG' }, quote: { address: '0x0bd7d308f8e1639fab988df18a8011f41eacad73' } });
});

async function online(n, id, ip, times = 1) {
  let r;
  for (let i = 0; i < times; i++) {
    age(id, 61_000);
    const payload = JSON.stringify({ id, ts: nextTs(), rpc: [], reads: [] });
    r = nodes.report({ payload, sig: await n.sign(payload) }, ip);
    assert.equal(r.status, 200);
  }
  return r;
}

test('first report earns the first-watch badge once', async () => {
  const n = await mkNode();
  const { id } = nodes.hello({ pub: n.pub, tz: 'UTC' }, '10.0.0.1').body;
  const r1 = await online(n, id, '10.0.0.1');
  assert.deepEqual(r1.body.badges, ['first_watch']);
  const r2 = await online(n, id, '10.0.0.1');
  assert.deepEqual(r2.body.badges, []);
  const me = nodes.me(id).body;
  assert.ok(me.progress.badges.find((b) => b.id === 'first_watch').at);
  assert.equal(me.progress.badges.find((b) => b.id === 'eyewitness').at, null);
});

test('streak counts consecutive days with 30+ minutes and pays a once-a-day bonus', async () => {
  const n = await mkNode();
  const { id } = nodes.hello({ pub: n.pub, tz: 'UTC' }, '10.0.0.2').body;
  const d = getDb();
  const day = (k) => prog.dayOf(Date.now() - k * 86_400_000);
  d.prepare('INSERT INTO node_days (node, day, minutes, bonus) VALUES (?, ?, 45, 10), (?, ?, 40, 20)').run(id, day(2), id, day(1));
  assert.equal(prog.streakOf(id), 2, 'yesterday still counts before today qualifies');
  d.prepare('INSERT INTO node_days (node, day, minutes) VALUES (?, ?, 29)').run(id, day(0));
  const before = pts(id);
  const r = await online(n, id, '10.0.0.2'); // +1 minute -> 30 today
  assert.equal(r.body.streak, 3);
  assert.ok(r.body.badges.includes('streak_3'));
  assert.equal(pts(id) - before, 1 + 30 + 10 + 30, 'minute + day-3 bonus + first watch + streak_3');
  const again = await online(n, id, '10.0.0.2');
  assert.equal(again.body.bonus, 0, 'bonus paid once per day');
  d.prepare('DELETE FROM node_days WHERE node = ? AND day = ?').run(id, day(1));
  assert.equal(prog.streakOf(id), 1, 'a missed day breaks the streak');
});

test('invites pay 10% of the invitee minutes, only from another network', async () => {
  const a = await mkNode(); const b = await mkNode(); const c = await mkNode();
  const A = nodes.hello({ pub: a.pub, tz: 'UTC' }, '20.0.0.1').body.id;
  const code = nodes.me(A).body.refCode;
  assert.match(code, /^[0-9a-f]{12}$/);
  assert.equal(nodes.hello({ pub: b.pub, tz: 'UTC', ref: A }, '20.0.0.2').body.id && getDb().prepare('SELECT ref FROM nodes WHERE id = ?').get(nodes.hello({ pub: b.pub, tz: 'UTC' }, '20.0.0.2').body.id).ref, null, 'a raw node id is not an invite code');
  const B = nodes.hello({ pub: b.pub, tz: 'UTC', ref: code }, '20.0.0.2').body.id; // late invite, first day
  const C = nodes.hello({ pub: c.pub, tz: 'UTC', ref: code }, '20.0.0.1').body.id; // same network as inviter
  const row = (id) => getDb().prepare('SELECT ref FROM nodes WHERE id = ?').get(id).ref;
  assert.equal(row(B), A);
  assert.equal(row(C), null, 'self-invite from the same network is ignored');
  getDb().prepare('UPDATE nodes SET minutes = 25 WHERE id = ?').run(B);
  const before = pts(A);
  await online(b, B, '20.0.0.2'); // 26 minutes -> 2 owed
  assert.equal(pts(A) - before, 2);
  assert.equal(nodes.me(A).body.progress.invited, 1);
  assert.equal(nodes.me(A).body.progress.refPoints, 2);
});

test('extension nodes get the always-on badge, but only from the extension origin', async () => {
  const f = await mkNode();
  const fake = nodes.hello({ pub: f.pub, tz: 'UTC', agent: 'ext' }, '31.0.0.1').body.id;
  assert.equal(nodes.me(fake).body.agent, 'tab', 'a plain page cannot claim to be the extension');
  const n = await mkNode();
  const { id } = nodes.hello({ pub: n.pub, tz: 'UTC', agent: 'ext' }, '30.0.0.1', true).body;
  await online(n, id, '30.0.0.1');
  const r = await online(n, id, '30.0.0.1');
  const held = nodes.me(id).body.progress.badges.filter((b) => b.at).map((b) => b.id);
  assert.ok(held.includes('extension'), JSON.stringify(r.body));
  assert.equal(nodes.me(id).body.agent, 'ext');
});

test('nodes that read a pool before its pull become eyewitnesses', async () => {
  const n = await mkNode();
  const { id } = nodes.hello({ pub: n.pub, tz: 'UTC' }, '40.0.0.1').body;
  getDb().prepare("INSERT INTO readings (ts, pool, node, ipk, rpc, depth, data, ok) VALUES (?, ?, ?, '40.0.0.1', 'official', '1000', '{}', 1)").run(Date.now() - 600_000, POOL, id);
  const ev = getDb().prepare("INSERT INTO events (ts, pool, type, pct, tx, actor, seen_by, data) VALUES (?, ?, 'lp_pulled', 1, null, null, 0, '{}')").run(Date.now(), POOL);
  assert.equal(prog.recordWitnesses(Number(ev.lastInsertRowid), POOL), 1);
  const p = nodes.me(id).body.progress;
  assert.equal(p.witnessedCount, 1);
  assert.equal(p.witnessed[0].name, 'RUG / WETH');
  assert.ok(p.badges.find((b) => b.id === 'eyewitness').at);
});

test('watchlist alerts return events; they extend a live watch but never revive an ended pool', async () => {
  getDb().prepare("UPDATE pools SET watch_until = ?, status = 'ended' WHERE key = ?").run(Date.now() - 1000, POOL);
  watch.alertsFor([POOL], 0, true);
  assert.equal(watch.getPool(POOL).status, 'ended');
  getDb().prepare("UPDATE pools SET watch_until = ?, status = 'watching' WHERE key = ?").run(Date.now() + 60_000, POOL);
  watch.alertsFor([POOL], 0, false);
  assert.ok(watch.getPool(POOL).watchUntil < Date.now() + 120_000, 'a cross-site read does not extend');
  const out = watch.alertsFor([POOL.toUpperCase().replace('0X', '0x'), 'junk', POOL], 0, true);
  assert.equal(out.pools.length, 1);
  assert.ok(out.events.length >= 1);
  assert.equal(out.events[0].type, 'lp_pulled');
  const p = watch.getPool(POOL);
  assert.equal(p.status, 'watching');
  assert.ok(p.watchUntil > Date.now() + 5 * 3_600_000);
  assert.equal(watch.alertsFor([POOL], Date.now() + 1000).events.length, 0, 'since filters old events');
});
