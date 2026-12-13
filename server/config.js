// Loads .env (no dependency) and exposes every setting in one place.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const envFile = join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = (k, d) => process.env[k] ?? d;

export const config = {
  port: Number(env('PORT', 5891)),
  host: env('HOST', '127.0.0.1'),
  siteUrl: env('SITE_URL', 'http://localhost:5891'),
  brand: env('BRAND_NAME', 'Lookstar'),
  geckoBase: env('GECKO_BASE', 'https://api.geckoterminal.com/api/v2'),
  geckoNetwork: env('GECKO_NETWORK', 'robinhood'),
  dbPath: resolve(ROOT, env('DB_PATH', 'data/watch.sqlite')),
  explorer: 'https://robinhoodchain.blockscout.com',
  trustProxy: env('TRUST_PROXY', '0') === '1', // 1 only behind nginx on the same host
  newPoolsEvery: Number(env('NEW_POOLS_EVERY', 60)), // seconds between GeckoTerminal new_pools pulls
  watchHours: Number(env('WATCH_HOURS', 3)), // how long a fresh pool stays on watch
  minLiqUsd: Number(env('MIN_LIQ_USD', 300)), // ignore dust pools
  serverSweepEvery: Number(env('SERVER_SWEEP_EVERY', 120)), // the server's own backup sweep (seconds)
};

export const CHAIN_ID = 4663;

// Public RPC endpoints every node measures. All three answer CORS preflight (checked 2026-12-13).
export const RPCS = [
  { id: 'official', name: 'Robinhood (official)', url: 'https://rpc.mainnet.chain.robinhood.com' },
  { id: 'drpc', name: 'dRPC', url: 'https://robinhood.drpc.org' },
  { id: 'publicnode', name: 'PublicNode', url: 'https://robinhood-rpc.publicnode.com' },
];

// Uniswap v4 on Robinhood Chain (https://developers.uniswap.org/docs/protocols/v4/deployments)
export const V4 = {
  poolManager: '0x8366a39cc670b4001a1121b8f6a443a643e40951',
  stateView: '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b',
};
export const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
