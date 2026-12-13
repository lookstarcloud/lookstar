// Live: real Robinhood Chain RPCs + GeckoTerminal. Starts the app on a random port, runs a real node round
// with the exact browser node code, and checks known rugged pools are classified as pulled.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.DB_PATH = ':memory:';
const { getDb } = await import('../../server/lib/db.js');
getDb(':memory:');
const { createApp } = await import('../../server/index.js');
const watch = await import('../../server/lib/watch.js');
const nodes = await import('../../server/lib/nodes.js');

// the browser node imports './probe.js' (served from server/lib): mirror that layout in a temp dir
const dir = mkdtempSync(join(tmpdir(), 'lookout-'));
copyFileSync(new URL('../../web/js/lookout.js', import.meta.url), join(dir, 'lookout.js'));
copyFileSync(new URL('../../server/lib/probe.js', import.meta.url), join(dir, 'probe.js'));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
const { Lookout } = await import(pathToFileURL(join(dir, 'lookout.js')).href);

let server, base;
before(async () => {
  server = createApp();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('known rugs: Debtdog v2 + v4 pools show the LP pulled on-chain', async () => {
  const v2 = await watch.lookup('0x3e5091c720f6308b598a8beb26304448466af6b1');
  assert.ok(!v2.error, v2.error);
  const h2 = v2.pools[0].history;
  assert.equal(h2.kind, 'v2');
  assert.ok(h2.ratio >= 0.99, 'ratio ' + h2.ratio);
  assert.match(h2.biggestTx, /^0x[0-9a-f]{64}$/);
  const v4 = await watch.lookup('0x8317b264bd707113f033cbc510a1a6c8d649fdfe0752213eda6bb84a9778c672');
  const h4 = v4.pools[0].history;
  assert.equal(h4.kind, 'v4');
  assert.equal(h4.ratio, 1);
  // confirm() writes the event to the public feed
  await watch.confirm('0x8317b264bd707113f033cbc510a1a6c8d649fdfe0752213eda6bb84a9778c672');
  const ev = watch.feed().find((e) => e.pool === '0x8317b264bd707113f033cbc510a1a6c8d649fdfe0752213eda6bb84a9778c672');
  assert.equal(ev?.type, 'lp_pulled');
  assert.match(ev.actor, /^0x[0-9a-f]{40}$/);
});

test('a real node round: signed report, RPC samples from 3 endpoints, pool reads accepted', async () => {
  watch.hooks.onNew = () => {}; // keep this test about the node round
  const n = await watch.pullNewPools();
  assert.ok(n >= 0);
  await nodes.serverRpcSample(); // server head = reference for RPC samples
  await watch.serverSweep(); // server reads = reference for pool reads
  const mem = new Map();
  const events = [];
  const node = new Lookout({ base, store: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, v) }, tz: 'Asia/Jakarta', onEvent: (e) => events.push(e) });
  await node.init();
  const { out } = await node.round();
  assert.equal(out.ok, true);
  const rpc = events.find((e) => e.type === 'rpc').rpc;
  assert.equal(rpc.length, 3);
  assert.ok(rpc.filter((r) => r.ok).length >= 2, JSON.stringify(rpc));
  const map = await (await fetch(base + '/api/status')).json();
  assert.ok(map.samples >= 3);
  assert.equal(map.regions[0].region, 'Asia/Jakarta');
  const me = await (await fetch(base + '/api/node/me?id=' + node.id)).json();
  assert.ok(me.points >= 2, JSON.stringify(me));
  console.log('node', node.id, 'points', me.points, 'reads', out.reads, 'rpc', rpc.map((r) => `${r.rpc}:${r.ok ? r.ms + 'ms' : r.code}`).join(' '));
});

test('open API endpoints answer', async () => {
  for (const p of ['/api/health', '/api/stats', '/api/feed', '/api/watch', '/api/leaderboard', '/api/config']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, p);
  }
  const s = await (await fetch(base + '/api/stats')).json();
  console.log('stats', JSON.stringify(s));
  const bad = await fetch(base + '/api/pool?q=hello');
  assert.equal(bad.status, 400);
  const probe = await fetch(base + '/js/probe.js');
  assert.match(await probe.text(), /export function plan/);
  await nodes.serverRpcSample();
});
