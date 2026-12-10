# Trading sample data (synthetic)

This folder contains a **synthetic** sample data set for the optional
trading dashboard. Every value is invented for demonstration; nothing here
comes from a real account or a real trading bot.

## Try it

In `.env`:

```ini
TRADING_ENABLED=1
TRADING_DIR=./examples/trading-sample
```

Then open the Trading pages. Positions, Decisions, History, Equity,
Sentiment and Logic are populated from `state/` below; Backtest uses live
public candles.

## Files

| File | Used by |
| --- | --- |
| `state/heartbeat.json` | Status strip (freshness, equity, halt state) |
| `state/open_positions.json` | Positions page, holdings classification |
| `state/account_snapshot.json` | Balances on the Positions page |
| `state/market_snapshot.json` | Sentiment page, KPIs, risk limits |
| `state/daily_strategy.json` | Decisions page |
| `state/scan.json` | Decisions watchlist |
| `state/trade_ledger.json` | History page, equity reconstruction |
| `state/equity_baseline.json` | Equity reconstruction anchor |
| `state/equity_history.json` | Equity curve (the portal appends new snapshots here at runtime) |
| `state/effective-config.json` | Logic page configuration viewer |
| `state/config-history.jsonl` | Logic page change history (one `{wib, config}` snapshot per line) |
| `state/analysis_notes.json` | Analyst notes on Positions/Decisions |

Timestamps use `*_wib` fields in `YYYY-MM-DD HH:MM:SS WIB` form. To use
your own bot, write the same files under `state/` in your own
`TRADING_DIR`; every file is optional.
