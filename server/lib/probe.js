// Shared, dependency-free probe logic. The SAME file runs on the server and inside every browser node
// (served at /js/probe.js), so anyone can read exactly what a node reads.
//
// Pool kinds:
//   v2    — Uniswap v2 style pair (42-char address): LP token supply + quote token held by the pair
//   v3    — Uniswap v3 style pool (42-char address): active liquidity + tick from the pool itself
//   v4    — Uniswap v4 pool id (66 chars, incl. Pons v3): active liquidity + tick from StateView
//   curve — Pons v2 bonding curve (42 chars): quote held by the curve — native ETH for WETH curves,
//           the quote token balance otherwise (no LP exists to pull)

export const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
export const STATE_VIEW = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b';
const SEL = {
  totalSupply: '0x18160ddd',
  balanceOf: '0x70a08231',
  getLiquidity: '0xfa6793d5', // getLiquidity(bytes32)
  getSlot0: '0xc815641c', // getSlot0(bytes32)
  liquidity: '0x1a686502', // v3 liquidity()
  slot0: '0x3850c7bd', // v3 slot0()
};
const pad = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');

export const isAddr = (s) => typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(s);
export const isPoolId = (s) => typeof s === 'string' && /^0x[0-9a-fA-F]{64}$/.test(s);

/** JSON-RPC calls a node makes for one pool. Each entry is [method, params]. */
export function plan(pool) {
  const { kind, target, quote } = pool;
  if (kind === 'v2') {
    if (!isAddr(target) || !isAddr(quote)) throw new Error('bad v2 pool');
    return [
      ['eth_call', [{ to: target, data: SEL.totalSupply }, 'latest']],
      ['eth_call', [{ to: quote, data: SEL.balanceOf + pad(target) }, 'latest']],
    ];
  }
  if (kind === 'v3') {
    if (!isAddr(target)) throw new Error('bad v3 pool');
    return [
      ['eth_call', [{ to: target, data: SEL.liquidity }, 'latest']],
      ['eth_call', [{ to: target, data: SEL.slot0 }, 'latest']],
    ];
  }
  if (kind === 'v4') {
    if (!isPoolId(target)) throw new Error('bad v4 pool');
    return [
      ['eth_call', [{ to: STATE_VIEW, data: SEL.getLiquidity + pad(target) }, 'latest']],
      ['eth_call', [{ to: STATE_VIEW, data: SEL.getSlot0 + pad(target) }, 'latest']],
    ];
  }
  if (kind === 'curve') {
    if (!isAddr(target)) throw new Error('bad curve pool');
    if (isAddr(quote) && quote.toLowerCase() !== WETH) return [['eth_call', [{ to: quote, data: SEL.balanceOf + pad(target) }, 'latest']]];
    return [['eth_getBalance', [target, 'latest']]];
  }
  throw new Error('unknown pool kind');
}

const word = (hex, i) => '0x' + (hex.replace(/^0x/, '').slice(i * 64, i * 64 + 64) || '0');
const toBig = (hex) => BigInt(hex && hex !== '0x' ? hex : '0x0');
function int24(hex) {
  let v = toBig(hex) & 0xffffffn;
  if (v & 0x800000n) v -= 0x1000000n;
  return Number(v);
}

/** Turn the raw results (same order as plan()) into a reading. Values are decimal strings. */
export function parse(kind, results) {
  if (!Array.isArray(results) || results.some((r) => typeof r !== 'string' || !/^0x[0-9a-fA-F]*$/.test(r))) throw new Error('bad results');
  if (kind === 'v2') return { lp: toBig(word(results[0], 0)).toString(), quote: toBig(word(results[1], 0)).toString() };
  if (kind === 'v4' || kind === 'v3') return { liq: toBig(word(results[0], 0)).toString(), tick: int24(word(results[1], 1)) };
  if (kind === 'curve') return { held: toBig(word(results[0], 0)).toString() };
  throw new Error('unknown pool kind');
}

/** The single number we track for drops: LP supply (v2), active liquidity (v3/v4), quote held (curve). */
export function depth(kind, r) {
  if (!r) return null;
  const v = kind === 'v2' ? r.lp : kind === 'v4' || kind === 'v3' ? r.liq : r.held;
  try { return BigInt(v); } catch { return null; }
}

/** Fraction lost from the peak, 0..1 (BigInt-safe). */
export function dropFrom(peak, now) {
  if (peak === null || now === null || peak <= 0n) return 0;
  if (now >= peak) return 0;
  return Number(((peak - now) * 10000n) / peak) / 10000;
}

/** True when two readings of the same pool agree (used for consensus points). */
export function agree(kind, a, b) {
  const x = depth(kind, a), y = depth(kind, b);
  if (x === null || y === null) return false;
  if (x === y) return true;
  const hi = x > y ? x : y, lo = x > y ? y : x;
  return hi > 0n && ((hi - lo) * 1000n) / hi <= 20n; // within 2% (blocks move between reads)
}

/** Kind from a GeckoTerminal dex id + address length. */
export function kindOf(dex, address) {
  if (isPoolId(address)) return 'v4';
  if (!isAddr(address)) return null;
  if (dex === 'pons-v2') return 'curve';
  if (/v3/.test(dex || '')) return 'v3';
  if (/v2/.test(dex || '')) return 'v2';
  return null; // unknown pool design: not guessed
}
