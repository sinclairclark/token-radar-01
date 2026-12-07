# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/sinclairclark/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/sinclairclark/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

SignalScope is a token launch radar: it reads one sealed DefiLlama snapshot (758 protocols), learns what the market pays per TVL dollar in each category from the protocols whose token already trades (median market-cap/TVL peer multiples), and ranks every rankable pre-token protocol — all 40 watchlist protocols plus 158 early ones the same exclusion rule admits — by the implied value that model earns it. Momentum (7-day TVL change, clamped and dampened), maturity (log age with no token) and chain reach adjust the base value; no protocol name is ever special-cased. Every row carries a concrete six-step farm plan with costs and times, and the offline dashboard is sortable, filterable (search, category, chain, minimum TVL, watchlist-only) and opens a detail view per protocol showing the model's full breakdown. Protocols whose token already trades are never ranked: they are shown separately at the market's own value.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Needs Node.js 22.18 or later; standard library only, no install step, no network. The program writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`, deterministically — two runs write identical bytes.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
