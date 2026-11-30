# Bullrun

**A live paper-trading game on real market quotes.**

Start with **$500**, search 503 real S&P 500 stocks, and buy or sell at actual
live prices — by share count or by any dollar amount you like. Everything is
pretend money, but every number on the screen comes from a real market feed.

**Play it: <https://ac1dst4r.github.io/ballrun/>**

---

## What's in it

### Market

- All 503 S&P 500 constituents with company name and GICS sector.
- Live price, day change (colour-coded) and an intraday sparkline per stock.
- Quotes refresh every 12 seconds.
- Search by symbol or company name — exact match first, then prefix, then
  anything containing your text.
- A "Stocks per tab" setting controls how many rows appear (12, 24 or 48).

### Portfolio

- Cash, holdings value, total equity and P/L against your starting balance.
- One row per position: shares, average cost, live price, market value, P/L and
  percent up or down — all updating with the quotes.
- Deposits raise your P/L baseline, so adding cash never looks like profit.

### Trade sheet

Open it from a stock's **Trade** button (or by clicking a symbol on the cookie
wall):

- Live intraday chart of 1-minute bars with a **Line / Candles** toggle.
- Previous close, day range and exchange.
- Hover the chart for a crosshair readout: a vertical line, a dot on the curve,
  a dashed rule at that price, and the exact timestamp and price of the bar
  you're pointing at.
- Buy or sell whole or fractional shares, quick amounts (1 / 5 / 10 / All /
  Max), and **Custom Invest** — type a dollar amount and it buys the equivalent
  fractional shares at the live price.

### Cookie Clicker Stocks

A settings toggle that turns the Market into a wall of clicker-style tiles:

- Gold symbol (click it to open that stock's chart), day change, live price.
- Mini sparkline plus `value:` (your position) and `stock:` (your share count).
- One-click **Buy 1 / 10 / 100 / Max** and **Sell 1 / 10 / 100 / All** rows.
- A **Doug-Jones Index** underneath: every tile on the wall plotted as percent
  change since the previous close, with the same hover crosshair.

### Settings

- **Dark / Light** theme, remembered across visits.
- **Stocks per tab** (12 / 24 / 48).
- **Cookie Clicker Stocks** on or off.
- **Add cash** from the saved demo card `VISA •••• 3381` — +$50, +$100, +$500
  or any amount. Nothing is charged; it only adds pretend buying power.

Game state lives in `localStorage` (`bullrun.save.v2` for cash, deposits and
holdings, `bullrun.prefs.v1` for theme, list size and the cookie mode), so a
reload picks up where you left off.

---

## How the quotes work

The browser never talks to Yahoo directly.

```
src/api.js ──► /api/quotes ──► server/market.js ──► Yahoo Finance chart API
     │                             (local dev + Worker)
     └──► proxy.cors.dev ─────────────────────────► Yahoo Finance chart API
              (static hosting such as GitHub Pages)
```

- **`server/market.js`** fetches `query1.finance.yahoo.com/v8/finance/chart/{SYMBOL}`,
  normalises it (price, previous close, day high/low, exchange, 1-minute
  candles), caches responses for about 10 seconds, and drops the placeholder
  all-zero bar Yahoo sometimes emits.
- **`vite.config.js`** serves that handler as `/api/quotes` during development.
- **`worker/index.js`** serves the same route on Cloudflare, falling back to
  static assets (`deploy.json` describes the Worker build).
- **`src/api.js`** is the browser client. It uses `/api/quotes` when a server is
  available and falls back to the public `proxy.cors.dev` proxy on static hosts,
  which is what GitHub Pages uses.

Quotes come from Yahoo Finance's unofficial chart endpoint: no API key, data may
be delayed by exchange rules, and the endpoint can change or rate limit without
notice. When it does, the header shows "Live data unavailable — retrying" and
the app keeps your portfolio intact.

---

## Tech stack

Vanilla JavaScript and CSS on top of Vite 8 — no framework, no UI library. The
only dependencies are Vite itself (dev) and the optional Cloudflare Worker used
for server-side quoting.

---

## Run locally

```sh
bun install
bun run dev
```

Then open the URL Vite prints (by default <http://localhost:5173>). The dev
server also exposes `/api/quotes`, so local development uses the server-side
path rather than the public proxy.

## Build

```sh
bun run build
```

The static site is written to `dist/`.

## Deploy

- **GitHub Pages** — build, then publish the contents of `dist/` to the
  `gh-pages` branch; Pages serves it from the branch root at
  <https://ac1dst4r.github.io/ballrun/>. Assets use relative paths (`base: './'`),
  so the app also works from any subdirectory.
- **Cloudflare Workers / Freebuff Sites** — `deploy.json` points at
  `worker/index.js` plus `server/market.js`, serving `dist/` as assets, so the
  same build runs with quotes proxied server-side.

---

## Project structure

```
index.html            App shell: tabs, trade sheet, chart container
src/main.js           Game state, routing, rendering, trading, settings, charts
src/api.js            Quote client: /api/quotes with a static-host fallback
src/stocks.js         Generated list of 503 S&P 500 symbols, names and sectors
src/style.css         Dark and light themes, layout, cookie wall, chart styles
server/market.js      Yahoo fetch, normalisation, caching, /api/quotes handler
worker/index.js       Cloudflare Worker entry: /api/quotes then static assets
vite.config.js        Dev server, /api/quotes middleware, relative base
deploy.json           Worker deployment manifest (entry, modules, assets)
```

---

## Notes and limitations

- Fractional shares are tracked to six decimal places.
- The 1-minute chart covers the current trading day only (Yahoo keeps intraday
  bars for a limited window).
- The public proxy has a per-IP rate limit (roughly 600 requests a minute), which
  is far more than the app's 12-second refresh needs.
- Prices are US-market quotes; the game assumes everything trades in USD.
- This is a toy. It is not investment advice, there is no real money, and the
  numbers are not a brokerage feed.

---

Built by [AC1DST4R](https://github.com/AC1DST4R). Market data © Yahoo Finance.
