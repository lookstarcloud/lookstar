# lookstar

Robinhood Chain rug watch from your terminal. Check a token's LP history, see which wallet pulled the liquidity, wait for a pull on pools you hold, and compare the public RPCs.

```sh
npx lookstar check 0x3e5091c720f6308b598a8beb26304448466af6b1
npx lookstar feed 20
npx lookstar watch <pool> [pool…]
npx lookstar rpc
npx lookstar stats
```

Add `--json` to any command for raw output.

Data comes from the open Lookstar API at [lookstar.cloud](https://lookstar.cloud): LP history is replayed from on-chain events (v2 LP burns, v3 Burn, v4 ModifyLiquidity), and a pull means at least half of all liquidity ever added was removed. No keys, no wallet, no dependencies. Needs Node 18 or newer.

`watch` checks each pool first, which puts a fresh pool on Lookstar's watch list, then asks every 30 seconds whether it lost its liquidity. Set `LOOKSTAR_API` to point the CLI at your own server.

Not financial advice. A pool that still has its LP can still be a bad buy.

Source: [github.com/lookstarcloud/lookstar](https://github.com/lookstarcloud/lookstar) · MIT
