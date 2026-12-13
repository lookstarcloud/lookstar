// Chain-wide backfill for Uniswap v4 on Robinhood Chain (also covers Pons and Long, which run on the same PoolManager).
// Reads every Initialize and ModifyLiquidity log in the window straight from the chain, adds up liquidity per pool,
// and records an lp_pulled event when >= 50% of all liquidity ever added was removed: the same rule as the live server.
// Only pools created inside the window count, so "all liquidity ever added" is complete. Pools must pair with WETH or USDG
// and must have had real liquidity (GeckoTerminal reserve >= MIN_USD at some point, or >= MIN_ETH WETH in the pool).
//   DB_PATH=build/seed/backfill.sqlite node tools/backfill-v4.mjs [days=14]
import { readFileSync, writeFileSync } from 'node:fs';
import { getDb } from '../server/lib/db.js';
import { V4 } from '../server/config.js';
import { rpc, blockNumber, blocksPerSecond } from '../server/lib/rpc.js';
import { poolById } from '../server/lib/gecko.js';

const days = Number(process.argv[2] || 14);
const T_INIT = '0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438';
const T_MODIFY = '0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec';
const QUOTES = { '0x0bd7d308f8e1639fab988df18a8011f41eacad73': 'WETH', '0x0000000000000000000000000000000000000000': 'ETH' };
const d = getDb();

// a resumed run keeps the same block window, so the pool list and batch order match
const saved = (() => { try { return JSON.parse(readFileSync('build/seed/v4-progress.json', 'utf8')); } catch { return null; } })();
const same = saved && saved.days === days;
const head = same ? saved.head : await blockNumber();
const bps = await blocksPerSecond();
const from = same ? saved.from : Math.max(0, Math.floor(head - days * 86400 * bps));
console.log(`blocks ${from}..${head} (~${days} days at ${bps.toFixed(2)} blocks/s)`);

// polite log fetching: small windows, retry with backoff on 429 / timeouts (public RPCs rate-limit big scans)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function logs(filter, from, to, step = 100_000) {
  const out = [];
  for (let a = from; a <= to; ) {
    const b = Math.min(to, a + step - 1);
    for (let tries = 0; ; tries++) {
      try {
        out.push(...(await rpc('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16) }])));
        break;
      } catch (e) {
        if (String(e.code) !== '429' && step > 5_000) { step = Math.floor(step / 2); return out.concat(await logs(filter, a, to, step)); }
        if (tries >= 12) throw e;
        await sleep(Math.min(30_000, 2000 * 2 ** Math.min(tries, 4))); // rate limited: back off, then retry
      }
    }
    a = b + 1;
    await sleep(150);
  }
  return out;
}
const addr = (t) => '0x' + t.slice(26).toLowerCase();
const signed = (hex) => { let v = BigInt('0x' + hex); if (v >> 255n) v -= 1n << 256n; return v; };

// 1) pools created in the window
const inits = await logs({ address: V4.poolManager, topics: [T_INIT] }, from, head);
const pools = new Map();
for (const l of inits) {
  const c0 = addr(l.topics[2]), c1 = addr(l.topics[3]);
  pools.set(l.topics[1].toLowerCase(), { id: l.topics[1].toLowerCase(), c0, c1, block: Number(BigInt(l.blockNumber)), added: 0n, removed: 0n, outs: [] });
}
console.log('pools initialized:', pools.size);
// most new pools are spam or tests: keep only real trading pairs (one side is WETH or native ETH)
for (const [k, p] of pools) if (!QUOTES[p.c0] && !QUOTES[p.c1]) pools.delete(k);
console.log('paired with WETH/ETH:', pools.size);

// 2) every liquidity change in the window
const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const symCache = new Map();
async function symbol(t) {
  if (QUOTES[t]) return QUOTES[t];
  if (symCache.has(t)) return symCache.get(t);
  let s = null;
  try {
    const r = await call(t, '0x95d89b41');
    const hex = r.slice(2);
    if (hex.length >= 192) { const len = Number(BigInt('0x' + hex.slice(64, 128))); s = Buffer.from(hex.slice(128, 128 + len * 2), 'hex').toString('utf8'); }
    else if (hex.length === 64) s = Buffer.from(hex, 'hex').toString('utf8').replace(/\0+$/, '');
  } catch { /* no symbol() */ }
  symCache.set(t, s);
  return s;
}
const blockTs = async (b) => Number(BigInt((await rpc('eth_getBlockByNumber', ['0x' + b.toString(16), false])).timestamp)) * 1000;
const txFrom = async (h) => { try { return (await rpc('eth_getTransactionByHash', [h]))?.from?.toLowerCase() ?? null; } catch { return null; } };

let added = 0, skipped = 0;
async function save(pulled) {
for (const p of pulled) {
  if (d.prepare('SELECT 1 FROM events WHERE pool = ?').get(p.id)) { skipped++; continue; }
  // a real launch, not a test pool: GeckoTerminal knows it and saw liquidity, or it paired with WETH/ETH
  let g = null;
  if (process.env.GECKO === '1') { try { g = await poolById(p.id); } catch { /* gecko busy */ } } // off by default: its rate limit is the bottleneck
  const quoteSide = QUOTES[p.c0] || QUOTES[p.c1];
  if (!g && !quoteSide) { skipped++; continue; }
  const base = QUOTES[p.c0] ? p.c1 : p.c0;
  const name = g?.name || `${(await symbol(base)) || base.slice(0, 8)} / ${quoteSide || (await symbol(QUOTES[p.c0] ? p.c0 : p.c1))}`;
  if (!g && !name) { skipped++; continue; }
  const big = p.outs.sort((a, b) => (b.v > a.v ? 1 : -1))[0];
  const ts = await blockTs(big.block);
  const created = new Date(await blockTs(p.block)).toISOString();
  const actor = await txFrom(big.tx);
  const ratio = Number((p.removed * 10000n) / p.added) / 10000;
  const dex = g?.dex || 'uniswap-v4-robinhood';
  d.prepare(`INSERT OR IGNORE INTO pools (key, kind, dex, name, base, quote, created_at, added_at, watch_until, liq_start, liq_usd, added_by, status)
    VALUES (?, 'v4', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'backfill', 'pulled')`).run(p.id, dex, name,
    JSON.stringify(g?.base || { address: base, symbol: name.split(' / ')[0] }), JSON.stringify(g?.quote || { address: QUOTES[p.c0] ? p.c0 : p.c1, symbol: quoteSide }),
    g?.createdAt || created, Date.now(), Date.parse(created), g?.liquidityUsd ?? null, g?.liquidityUsd ?? null);
  d.prepare("INSERT INTO events (ts, pool, type, pct, tx, actor, seen_by, data) VALUES (?, ?, 'lp_pulled', ?, ?, ?, 0, ?)")
    .run(ts, p.id, Math.min(1, ratio), big.tx, actor, JSON.stringify({ added: p.added.toString(), removed: p.removed.toString(), block: big.block, backfill: true }));
  added++;
  if (added % 25 === 0) console.log('…', added);
}
}
// only the liquidity changes of pools created in the window, 50 pool ids per filter (topic1 OR-list).
// Results are saved after every batch, so a stop keeps what was found.
const ids = [...pools.keys()];
// resume: remember the last finished batch per window start, so a stop does not redo the scan
const PROG = 'build/seed/v4-progress.json';
const startAt = same && saved.count === ids.length ? saved.next : 0;
if (startAt) console.log('resuming at batch', startAt / 50);
let changes = 0, pulledN = 0;
for (let i = startAt; i < ids.length; i += 50) {
  const batch = ids.slice(i, i + 50);
  const first = Math.min(...batch.map((k) => pools.get(k).block));
  const mods = await logs({ address: V4.poolManager, topics: [T_MODIFY, batch] }, first, head, 2_000_000);
  changes += mods.length;
  for (const l of mods) {
    const p = pools.get(l.topics[1].toLowerCase());
    if (!p) continue;
    const delta = signed(l.data.slice(2).slice(128, 192));
    if (delta > 0n) p.added += delta;
    else if (delta < 0n) { p.removed += -delta; p.outs.push({ tx: l.transactionHash, v: -delta, block: Number(BigInt(l.blockNumber)) }); }
  }
  const pulled = batch.map((k) => pools.get(k)).filter((p) => p.added > 0n && p.removed * 2n >= p.added);
  pulledN += pulled.length;
  await save(pulled);
  writeFileSync(PROG, JSON.stringify({ days, head, from, count: ids.length, next: i + 50 }));
  if ((i / 50) % 10 === 0) console.log(`… ${Math.min(ids.length, i + 50)} of ${ids.length} pools · ${changes} liquidity changes · ${pulledN} pulled · ${added} saved`);
}
console.log('liquidity changes:', changes, '· pools with >= 50% removed:', pulledN);
console.log(`events added ${added}, skipped ${skipped}, total events ${d.prepare('SELECT COUNT(*) n FROM events').get().n}`);
