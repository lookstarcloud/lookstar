# Lookstar

**Every open tab is a lookout for Robinhood Chain.** Lookstar watches every fresh pool on Robinhood Chain (chain id 4663), catches liquidity pulls the moment they happen, and names the wallet that did it, with the transaction to prove it.

Live at **https://lookstar.cloud**

## What it does

- **Rug watch.** New pools arrive from GeckoTerminal every minute and stay on watch for 3 hours. When liquidity drops, the server replays the pool's LP events on chain (v2 LP burns, v3 `Burn`, v4 `ModifyLiquidity`). If at least half of all liquidity ever added was removed, it's an `lp_pulled` event with the tx and the wallet.
- **Check a token.** Paste any token, pool or v4 pool id and get its full liquidity history: who added, who removed, and how much is left.
- **Browser nodes.** Any visitor can turn their tab into a node. It reads assigned pools and times the 3 public RPCs, then signs a report with a P-384 key it made itself (non-extractable, stored in IndexedDB). The server only trusts its own reads for pool state. A node reading counts only if it matches the server or two other networks.
- **Browser extension.** The same node code, running in the background with the tab closed. It also sends desktop alerts when a pool on your watchlist loses its LP. Optionally it alerts on every new pull ("rug radar").
- **RPC map.** Median, p95, errors, blocks behind and 429s for each public Robinhood Chain RPC, measured by every node and grouped by browser time zone.
- **Points, streaks and badges.** Points come from online minutes and from reads that match. There's a daily streak bonus, 10 badges, and "eyewitness" credit when a pool your node was reading gets pulled. Invites earn 10% of the invitee's minutes.

Points are a scoreboard. There is no token and no promise that there will be one.

## Run it locally

Requires Node.js 22.13 or later.

```sh
npm install
cp .env.example .env
npm run local        # http://localhost:5891
npm test             # unit tests
npm run test:live    # live chain tests (real RPC calls)
npm run build:ext    # browser extension -> build/extension + web/downloads/*.zip
```

After you change any file in `web/`, run `npm run bump` so browsers pick up the new version.

## Command line

```sh
npx lookstar check <token|pool>   # LP history and who pulled it
npx lookstar feed 20              # latest pulls with tx and wallet
npx lookstar watch <pool>         # alert in the terminal when a pool loses its LP
npx lookstar rpc                  # public RPC health
```

The CLI lives in [`cli/`](cli/) and only reads the open API below.

## Open data

No key needed:

| Endpoint | What |
| --- | --- |
| `GET /api/feed` | Confirmed pulls and drains, with tx and wallet |
| `GET /api/watch` | Pools on watch and their state |
| `GET /api/pool?q=0x…` | Liquidity history of a token or pool |
| `GET /api/status?hours=24` | RPC map: p50, p95, lag, errors, regions |
| `GET /api/stats` | Network counters |
| `GET /api/alerts?pools=…&since=…` | Events for up to 20 pools |

## Layout

- `server/`: HTTP server and API
  - `lib/watch.js`: pool watch and on-chain confirmation
  - `lib/nodes.js`: node registry, signed reports, points
  - `lib/progress.js`: streaks, badges, invites
  - `lib/probe.js`: pool and RPC reading, shared by the server and every browser node
- `web/`: the site. `js/lookout.js` and `js/node-worker.js` are the tab node.
- `extension/`: Chrome MV3 extension. `tools/build-ext.mjs` copies the node engine into it unchanged.

## Credits

Pool data comes from GeckoTerminal and the public Robinhood Chain RPCs. Display type is Big Shoulders Display (SIL OFL) and body type is Geist (SIL OFL).

Not financial advice. A pool that still holds its liquidity can be pulled later. Some pools hold stock tokens, which are not available to US persons.

## License

MIT
