# Bullrun

A paper-trading game on real market quotes. You start with $500, search 503
S&P 500 stocks, and buy or sell at live prices — by share count or by any
dollar amount. Progress and settings are saved in the browser.

## Features

- **Market** — searchable database of 503 real S&P 500 constituents, live
  prices and day change, sparklines, and a quote refresh every 12 seconds.
- **Portfolio** — every position with shares, average cost, value, P/L and
  percent up or down, plus totals measured against your starting cash.
- **Trade sheet** — live intraday chart (1-minute bars) with a line or
  candlestick view, previous close and day range, share trading and a
  **Custom Invest** dollar amount that buys fractional shares.
- **Settings** — dark and light themes, how many stocks appear per list, a
  **Cookie Clicker Stocks** mode, and demo deposits from the saved card
  `VISA •••• 3381` (no money is charged).
- **Cookie Clicker Stocks** — turns the Market into a wall of clicker tiles:
  sparkline, price, stock count and one-click Buy/Sell (1, 10, 100, Max/All),
  plus a Doug-Jones Index chart of every tile. Hover any chart for a crosshair
  readout of the price and time.

## Run locally

```sh
bun install
bun run dev
```

The dev server also exposes `/api/quotes`, which proxies Yahoo Finance and
normalises quotes (prices, previous close, day range, 1-minute candles).

## Build

```sh
bun run build
```

The build produces `dist/`.

## Live data and static hosting

The browser never calls Yahoo directly. On a server the app uses
`/api/quotes` (see `server/market.js`, used by both the Vite dev server and
`worker/index.js` for Freebuff Sites). On a purely static host such as GitHub
Pages that route does not exist, so `src/api.js` falls back to requesting the
same Yahoo chart endpoint through the public `proxy.cors.dev` proxy.

Quotes come from Yahoo Finance's unofficial chart endpoint: no key is needed,
data may be delayed by exchange rules, and the endpoint can change or rate
limit without notice. All money in the game is pretend.
