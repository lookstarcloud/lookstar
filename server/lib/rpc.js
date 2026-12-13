// Minimal JSON-RPC client over the public endpoints (server side). Tries endpoints in turn on failure.
import { RPCS } from '../config.js';

let rr = 0;
export async function rpcAt(url, method, params, timeoutMs = 10_000) {
  const t0 = performance.now();
  const r = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs),
  });
  const ms = Math.round(performance.now() - t0);
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { code: String(r.status), ms });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message || 'rpc error'), { code: String(j.error.code ?? 'err'), ms });
  return { result: j.result, ms };
}

/** Call with failover across all public endpoints. */
export async function rpc(method, params) {
  let last;
  for (let i = 0; i < RPCS.length; i++) {
    const ep = RPCS[(rr + i) % RPCS.length];
    try { const { result } = await rpcAt(ep.url, method, params); rr = (rr + i + 1) % RPCS.length; return result; } catch (e) { last = e; }
  }
  throw last;
}

export const blockNumber = async () => Number(BigInt(await rpc('eth_blockNumber', [])));
export const getBlock = (n) => rpc('eth_getBlockByNumber', ['0x' + n.toString(16), false]);

// eth_getLogs over history only works on the official endpoint: dRPC's free plan allows 100-block ranges and
// PublicNode wants a token for archive reads. The official one rate-limits bursts, so calls are paced
// (one slot every LOG_GAP ms across the whole process) and a 429 waits instead of splitting into more calls.
const LOG_URL = (RPCS.find((e) => e.id === 'official') || RPCS[0]).url;
const LOG_GAP = 300;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nextSlot = 0;
async function logsCall(params, deadline) {
  for (let tries = 0; ; tries++) {
    const slot = Math.max(Date.now(), nextSlot);
    nextSlot = slot + LOG_GAP;
    if (slot > deadline) throw new Error('slow');
    await sleep(slot - Date.now());
    try { return (await rpcAt(LOG_URL, 'eth_getLogs', params, 15_000)).result; } catch (e) {
      const back = 1000 * 2 ** tries;
      if (e.code === '429' && tries < 5 && Date.now() + back < deadline) { await sleep(back); continue; }
      throw e;
    }
  }
}

/** getLogs split into chunks if the endpoint complains about range/size. */
export async function getLogs({ address, topics, fromBlock, toBlock, deadline = Infinity }) {
  const out = [];
  let from = fromBlock;
  let step = Math.min(1_500_000, Math.max(1, toBlock - fromBlock + 1));
  while (from <= toBlock) {
    if (Date.now() > deadline) throw new Error('slow'); // a deadline really stops the replay, not just the wait
    const to = Math.min(toBlock, from + step - 1);
    try {
      out.push(...await logsCall([{ address, topics, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }], deadline));
      from = to + 1;
    } catch (e) {
      if (e.code === '429' || e.message === 'slow' || step <= 2000) throw e; // only a too-big answer is fixed by a smaller range
      step = Math.floor(step / 4);
    }
  }
  return out;
}

// Block time estimate (L2 blocks per second), refreshed hourly; used to find a pool's start block from its age.
let bps = null;
export async function blocksPerSecond() {
  if (bps && bps.at > Date.now() - 3_600_000) return bps.v;
  const head = await blockNumber();
  const back = 200_000;
  const [a, b] = await Promise.all([getBlock(head), getBlock(head - back)]);
  const dt = Number(BigInt(a.timestamp) - BigInt(b.timestamp));
  const v = dt > 0 ? back / dt : 4;
  bps = { at: Date.now(), v };
  return v;
}
