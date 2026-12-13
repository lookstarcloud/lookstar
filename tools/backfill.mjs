// Backfill: find LP pulls that happened before the watch started, with the same on-chain check the live server uses
// (lpHistory: v2 LP burns, v3 Burn, v4 ModifyLiquidity; removed >= 50% of all added = lp_pulled).
// Pools come from GeckoTerminal (new pools + all pools, newest pages first). Each event is stored at the
// time of the pull transaction's block and marked { backfill: true } so the site says "found in history", not "caught".
//   DB_PATH=build/seed/backfill.sqlite node tools/backfill.mjs [pages=10] [maxAgeDays=7]
import { getDb } from '../server/lib/db.js';
import { gecko, normalizePool } from '../server/lib/gecko.js';
import { registerPool, lpHistory, getPool } from '../server/lib/watch.js';
import { rpc } from '../server/lib/rpc.js';

const pages = Number(process.argv[2] || 10);
const maxAgeMs = Number(process.argv[3] || 7) * 86_400_000;
const d = getDb();

const seen = new Map();
for (const path of ['/new_pools', '/pools?sort=h24_tx_count_desc']) {
  for (let page = 1; page <= pages; page++) {
    const sep = path.includes('?') ? '&' : '?';
    let j;
    try { j = await gecko(`${path}${sep}include=base_token,quote_token,dex&page=${page}`, 600_000); } catch (e) { console.log('gecko', path, page, e.message); break; }
    const list = (j.data || []).map((p) => normalizePool(p, j.included));
    if (!list.length) break;
    for (const gp of list) if (gp?.address && !seen.has(gp.address.toLowerCase())) seen.set(gp.address.toLowerCase(), gp);
  }
}
const fresh = [...seen.values()].filter((gp) => Date.now() - (Date.parse(gp.createdAt) || 0) < maxAgeMs);
console.log(`pools from GeckoTerminal: ${seen.size}, created in the last ${maxAgeMs / 86_400_000} days: ${fresh.length}`);

const blockTime = new Map();
async function tsOf(block) {
  if (!blockTime.has(block)) blockTime.set(block, Number(BigInt((await rpc('eth_getBlockByNumber', ['0x' + block.toString(16), false])).timestamp)) * 1000);
  return blockTime.get(block);
}
const txFrom = async (hash) => { try { return (await rpc('eth_getTransactionByHash', [hash]))?.from?.toLowerCase() ?? null; } catch { return null; } };

let checked = 0, found = 0, skipped = 0;
for (const gp of fresh) {
  const p = registerPool(gp, 'backfill', 0);
  if (!p || p.kind === 'curve') { skipped++; continue; }
  try {
    const h = await lpHistory(getPool(p.key));
    checked++;
    if (h.ratio >= 0.5 && BigInt(h.removed) > 0n && h.biggestTx && !d.prepare('SELECT 1 FROM events WHERE pool = ? AND tx = ?').get(p.key, h.biggestTx)) {
      const actor = h.actor ?? (await txFrom(h.biggestTx));
      const ts = h.biggestBlock ? await tsOf(h.biggestBlock) : Date.now();
      d.prepare("INSERT INTO events (ts, pool, type, pct, tx, actor, seen_by, data) VALUES (?, ?, 'lp_pulled', ?, ?, ?, 0, ?)")
        .run(ts, p.key, h.ratio, h.biggestTx, actor, JSON.stringify({ added: h.added, removed: h.removed, block: h.biggestBlock, backfill: true }));
      d.prepare("UPDATE pools SET status = 'pulled' WHERE key = ?").run(p.key);
      found++;
      console.log(`pulled ${Math.round(h.ratio * 100)}%  ${gp.name}  by ${actor}  ${new Date(ts).toISOString()}`);
    } else {
      d.prepare("UPDATE pools SET status = 'ended' WHERE key = ? AND status = 'watching'").run(p.key);
    }
  } catch (e) { console.log('skip', gp.name, e.message); skipped++; }
}
console.log(`checked ${checked}, pulls found ${found}, skipped ${skipped}`);
