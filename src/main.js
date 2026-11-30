import './style.css';
import { STOCKS, STOCK_COUNT } from './stocks.js';
import { fetchQuotes } from './api.js';

/* ------------------------------------------------------------------ *
 * Game setup
 * ------------------------------------------------------------------ */

const START_CASH = 500;
const SAVE_KEY = 'bullrun.save.v2';
const PREF_KEY = 'bullrun.prefs.v1';
const REFRESH_MS = 12000;
const QUOTE_TTL_MS = 11000;
const PER_PAGE_OPTIONS = [12, 24, 48];
const CARD_LABEL = '•••• 3381';

/** Affordable, well-known names shown before the player searches. */
const DEFAULT_SYMBOLS = [
  'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'TSLA', 'AMD', 'JPM',
  'KO', 'DIS', 'UBER', 'NKE', 'WMT', 'XOM', 'JNJ', 'PG',
  'PFE', 'F', 'T', 'INTC', 'CSCO', 'SBUX', 'GM', 'BA',
];

const BY_SYMBOL = new Map(STOCKS.map((stock) => [stock.symbol, stock]));

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

const $ = (selector, root = document) => root.querySelector(selector);

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const round2 = (n) => Math.round(n * 100) / 100;
const roundShares = (n) => Math.round(n * 1e6) / 1e6;
const fmtMoney = (n) => money.format(n);
const fmtSignedMoney = (n) => {
  const value = Math.abs(n) < 0.005 ? 0 : n;
  return `${value >= 0 ? '+' : '-'}${money.format(Math.abs(value))}`;
};
const fmtPct = (v) => {
  const value = Math.abs(v) < 0.00005 ? 0 : v;
  return `${value > 0 ? '+' : ''}${(value * 100).toFixed(2)}%`;
};
const fmtShares = (n) => {
  const value = Math.round(n * 10000) / 10000;
  return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
};
const toneOf = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function setTone(el, value) {
  el.classList.toggle('up', value > 0);
  el.classList.toggle('down', value < 0);
}

/* ------------------------------------------------------------------ *
 * Preferences (theme and list size)
 * ------------------------------------------------------------------ */

function loadPrefs() {
  const fallback = { theme: 'dark', perPage: 24, cookie: false };
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw);
    const perPage = Number(saved?.perPage);
    return {
      theme: saved?.theme === 'light' ? 'light' : 'dark',
      perPage: PER_PAGE_OPTIONS.includes(perPage) ? perPage : 24,
      cookie: Boolean(saved?.cookie),
    };
  } catch {
    return fallback;
  }
}

const prefs = loadPrefs();

function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

function applyTheme() {
  document.documentElement.dataset.theme = prefs.theme;
}
applyTheme();

/* ------------------------------------------------------------------ *
 * Saved game
 * ------------------------------------------------------------------ */

function freshState() {
  return { cash: START_CASH, deposited: 0, holdings: {} };
}

function loadState() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return freshState();
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return freshState();

    const loaded = {
      cash: Number.isFinite(saved.cash) && saved.cash >= 0 ? saved.cash : START_CASH,
      deposited: Number.isFinite(saved.deposited) && saved.deposited > 0 ? saved.deposited : 0,
      holdings: {},
    };

    for (const [symbol, holding] of Object.entries(saved.holdings || {})) {
      if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) continue;
      const shares = Number(holding?.shares);
      const cost = Number(holding?.cost);
      if (!Number.isFinite(shares) || shares <= 0) continue;
      if (!Number.isFinite(cost) || cost < 0) continue;
      loaded.holdings[symbol] = { shares: roundShares(shares), cost };
    }

    return loaded;
  } catch {
    return freshState();
  }
}

let state = loadState();

function save() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(state));
  } catch {
    /* storage blocked — the game still runs in memory */
  }
}

/** What total P/L is measured against: the starting cash plus any deposits. */
function cashBaseline() {
  return START_CASH + (state.deposited || 0);
}

/* ------------------------------------------------------------------ *
 * Live quotes
 * ------------------------------------------------------------------ */

const quotes = new Map();
let query = '';
let syncing = false;
let lastSync = 0;
let syncError = '';
let depositDraft = 100;

function quoteFor(symbol) {
  return quotes.get(symbol) || null;
}

function priceOf(symbol) {
  const quote = quotes.get(symbol);
  return quote && Number.isFinite(quote.price) ? quote.price : null;
}

function searchResults() {
  const text = query.trim().toLowerCase();
  const limit = prefs.perPage;

  if (!text) {
    const rows = [];
    for (const symbol of DEFAULT_SYMBOLS) {
      const stock = BY_SYMBOL.get(symbol);
      if (stock && rows.length < limit) rows.push(stock);
    }
    if (rows.length < limit) {
      for (const stock of STOCKS) {
        if (rows.length >= limit) break;
        if (!rows.some((row) => row.symbol === stock.symbol)) rows.push(stock);
      }
    }
    return { rows, total: STOCK_COUNT };
  }

  const scored = [];
  for (const stock of STOCKS) {
    const symbol = stock.symbol.toLowerCase();
    const name = stock.name.toLowerCase();
    let score = -1;
    if (symbol === text) score = 0;
    else if (symbol.startsWith(text)) score = 1;
    else if (name.startsWith(text)) score = 2;
    else if (symbol.includes(text)) score = 3;
    else if (name.includes(text)) score = 4;
    if (score >= 0) scored.push({ stock, score });
  }
  scored.sort((a, b) => a.score - b.score || a.stock.symbol.localeCompare(b.stock.symbol));
  return { rows: scored.slice(0, limit).map((entry) => entry.stock), total: scored.length };
}

function watchSymbols() {
  const symbols = [];
  for (const stock of searchResults().rows) symbols.push(stock.symbol);
  for (const symbol of Object.keys(state.holdings)) symbols.push(symbol);
  return [...new Set(symbols)];
}

async function syncQuotes({ force = false } = {}) {
  if (syncing) return;

  const symbols = watchSymbols().filter((symbol) => {
    if (force) return true;
    const quote = quotes.get(symbol);
    return !quote || Date.now() - quote.at > QUOTE_TTL_MS;
  });
  if (!symbols.length) {
    updateStatus();
    return;
  }

  syncing = true;
  updateStatus();

  try {
    const batch = await fetchQuotes(symbols);
    const at = Date.now();
    for (const quote of batch) {
      quotes.set(quote.symbol, { ...quote, at });
    }
    lastSync = at;
    syncError = '';
  } catch (error) {
    syncError = error?.message || 'Market data unavailable';
  } finally {
    syncing = false;
    renderAll();
  }
}

/* ------------------------------------------------------------------ *
 * Sparkline and chart
 * ------------------------------------------------------------------ */

/** Guard against bad prints in the feed (placeholder bars with price 0). */
function usableCandles(candles) {
  if (!Array.isArray(candles)) return [];
  return candles.filter(
    (candle) =>
      candle &&
      [candle.o, candle.h, candle.l, candle.c].every((value) => Number.isFinite(value) && value > 0) &&
      candle.h >= candle.l,
  );
}

function sparkline(candles) {
  const clean = usableCandles(candles);
  if (clean.length < 2) return '<span class="spark-empty"></span>';

  const series = clean.slice(-40).map((candle) => candle.c);
  const w = 84;
  const h = 26;
  const pad = 2;
  let min = Infinity;
  let max = -Infinity;
  for (const value of series) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = max - min || 1;
  const points = series
    .map((value, i) => {
      const x = pad + (i / (series.length - 1)) * (w - pad * 2);
      const y = pad + (1 - (value - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const rising = series[series.length - 1] >= series[0];

  return `<svg class="spark ${rising ? 'up' : 'down'}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">
    <polyline points="${points}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" />
  </svg>`;
}

const DATE_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/** "Nov 30, 2026 at 12:19 PM" for a Yahoo timestamp (seconds, sometimes ms). */
function stampOf(t) {
  if (!Number.isFinite(t)) return '';
  const date = new Date(t > 1e12 ? t : t * 1000);
  return `${DATE_FMT.format(date)} at ${TIME_FMT.format(date)}`;
}

let sheetChartGeom = null;
let indexChartGeom = null;

function hideChartHovers() {
  document.querySelectorAll('.chart-tip').forEach((tip) => {
    tip.hidden = true;
  });
  document.querySelectorAll('.hover-layer').forEach((layer) => layer.setAttribute('opacity', '0'));
}

/** Nearest sample to a time, for the multi-line index chart. */
function nearestSample(points, t) {
  let best = null;
  let bestGap = Infinity;
  for (const point of points) {
    const gap = Math.abs(point.t - t);
    if (gap < bestGap) {
      bestGap = gap;
      best = point;
    }
  }
  return best;
}

function showTip(container, leftPct, html) {
  const tip = container.querySelector('.chart-tip');
  if (!tip) return;
  tip.hidden = false;
  tip.innerHTML = html;
  tip.style.left = `${Math.min(88, Math.max(12, leftPct)).toFixed(2)}%`;
}

function updateSheetHover(event, container) {
  const geom = sheetChartGeom;
  if (!geom) return;
  const svg = container.querySelector('svg');
  if (!svg) return;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return;

  const x = ((event.clientX - rect.left) / rect.width) * geom.W;
  const index = Math.max(0, Math.min(geom.data.length - 1, Math.round((x - geom.padX) / geom.slot - 0.5)));
  const candle = geom.data[index];
  const cx = geom.padX + geom.slot * (index + 0.5);
  const cy = geom.yAt(candle.c);

  const layer = svg.querySelector('.hover-layer');
  if (!layer) return;
  layer.setAttribute('opacity', '1');
  const cross = layer.querySelector('.hover-cross');
  cross.setAttribute('x1', cx);
  cross.setAttribute('x2', cx);
  const rule = layer.querySelector('.hover-rule');
  rule.setAttribute('y1', cy);
  rule.setAttribute('y2', cy);
  const dot = layer.querySelector('.hover-dot');
  dot.setAttribute('cx', cx);
  dot.setAttribute('cy', cy);

  showTip(
    container,
    (cx / geom.W) * 100,
    `<span class="tip-time">${stampOf(candle.t)}</span><span class="tip-price">${fmtMoney(candle.c)}</span>`,
  );
}

function updateIndexHover(event, container) {
  const geom = indexChartGeom;
  if (!geom) return;
  const svg = container.querySelector('svg');
  if (!svg) return;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return;

  const x = ((event.clientX - rect.left) / rect.width) * geom.W;
  const cx = Math.min(geom.padX + geom.plotW, Math.max(geom.padX, x));
  const t = geom.minT + ((cx - geom.padX) / geom.plotW) * geom.spanT;

  const layer = svg.querySelector('.hover-layer');
  if (!layer) return;
  layer.setAttribute('opacity', '1');
  const cross = layer.querySelector('.hover-cross');
  cross.setAttribute('x1', cx);
  cross.setAttribute('x2', cx);

  geom.series.forEach((line, i) => {
    const dot = svg.querySelector(`.idx-dot[data-idx="${i}"]`);
    const point = nearestSample(line.points, t);
    if (!dot || !point) return;
    dot.setAttribute('cx', geom.xAt(point.t).toFixed(1));
    dot.setAttribute('cy', geom.yAt(point.v).toFixed(1));
  });

  showTip(
    container,
    (cx / geom.W) * 100,
    `<span class="tip-time">${stampOf(t)}</span><span class="tip-sub">${geom.series.length} stocks</span>`,
  );
}

function chartSvg(candles) {
  sheetChartGeom = null;
  const clean = usableCandles(candles);
  if (clean.length < 2) {
    return '<div class="chart-empty">Waiting for live data…</div>';
  }

  const data = clean.slice(-90);
  const W = 400;
  const H = 150;
  const padX = 10;
  const padTop = 16;
  const padBottom = 16;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBottom;

  let min = Infinity;
  let max = -Infinity;
  for (const candle of data) {
    if (candle.l < min) min = candle.l;
    if (candle.h > max) max = candle.h;
  }
  const span = max - min || 1;
  const slot = plotW / data.length;
  const xAt = (i) => padX + slot * (i + 0.5);
  const yAt = (price) => padTop + (1 - (price - min) / span) * plotH;
  sheetChartGeom = { data, W, padX, slot, yAt };

  const grid = [0, 0.5, 1]
    .map((fraction) => {
      const y = (padTop + plotH * fraction).toFixed(1);
      return `<line class="grid-line" x1="${padX}" x2="${W - padX}" y1="${y}" y2="${y}" />`;
    })
    .join('');

  const last = data[data.length - 1].c;
  const tone = last >= data[0].c ? 'up' : 'down';
  const lastY = yAt(last).toFixed(1);

  const labels = `
    <text class="axis-label" x="${padX + 2}" y="${padTop - 5}">${fmtMoney(max)}</text>
    <text class="axis-label" x="${padX + 2}" y="${H - 4}">${fmtMoney(min)}</text>`;

  let body = '';
  if (chartMode === 'candle') {
    const bodyW = Math.max(2, slot * 0.62);
    body = data
      .map((candle, i) => {
        const cls = candle.c >= candle.o ? 'cdl-up' : 'cdl-down';
        const cx = xAt(i);
        const top = Math.min(yAt(candle.o), yAt(candle.c));
        const height = Math.max(1.2, Math.abs(yAt(candle.c) - yAt(candle.o)));
        return `<line class="${cls}" x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${yAt(candle.h).toFixed(1)}" y2="${yAt(candle.l).toFixed(1)}" stroke-width="1" />
          <rect class="${cls}" x="${(cx - bodyW / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${height.toFixed(1)}" rx="0.8" />`;
      })
      .join('');
  } else {
    const coords = data.map((candle, i) => [xAt(i), yAt(candle.c)]);
    const line = coords
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`)
      .join(' ');
    const baseline = (padTop + plotH).toFixed(1);
    const area = `${line} L ${coords[coords.length - 1][0].toFixed(1)} ${baseline} L ${coords[0][0].toFixed(1)} ${baseline} Z`;
    body = `<path class="price-area" fill="currentColor" d="${area}" />
      <path class="price-line" stroke="currentColor" d="${line}" />`;
  }

  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Intraday price chart">
    ${grid}
    ${labels}
    <line class="last-line ${tone}" x1="${padX}" x2="${W - padX}" y1="${lastY}" y2="${lastY}" />
    <g class="${tone}">${body}</g>
    <g class="hover-layer" opacity="0">
      <line class="hover-rule" x1="${padX}" x2="${W - padX}" y1="0" y2="0" />
      <line class="hover-cross" x1="0" x2="0" y1="${padTop}" y2="${padTop + plotH}" />
      <circle class="hover-dot" cx="0" cy="0" r="3.4" />
    </g>
  </svg>
  <div class="chart-tip" hidden></div>`;
}

/* ------------------------------------------------------------------ *
 * Page markup
 * ------------------------------------------------------------------ */

function marketRowHtml(stock) {
  const owned = state.holdings[stock.symbol]?.shares || 0;
  return `
    <tr class="js-row" data-symbol="${stock.symbol}">
      <td class="stock-cell">
        <span class="sym">${escapeHtml(stock.symbol)}</span>
        <span class="name">${escapeHtml(stock.name)} · ${escapeHtml(stock.sector)}</span>
      </td>
      <td class="num" data-field="price">—</td>
      <td class="num" data-field="change">—</td>
      <td class="spark-cell col-spark" data-field="spark"><span class="spark-empty"></span></td>
      <td class="num" data-field="owned">${owned ? `${fmtShares(owned)} sh` : '—'}</td>
      <td class="num">
        <button class="btn ghost small" type="button" data-trade="${stock.symbol}">Trade</button>
      </td>
    </tr>`;
}

function portfolioRowHtml(holding) {
  const stock = BY_SYMBOL.get(holding.symbol);
  const name = stock ? stock.name : holding.symbol;
  return `
    <tr class="js-row" data-symbol="${holding.symbol}">
      <td class="stock-cell">
        <span class="sym">${escapeHtml(holding.symbol)}</span>
        <span class="name">${escapeHtml(name)}</span>
      </td>
      <td class="num" data-field="shares">${fmtShares(holding.shares)}</td>
      <td class="num" data-field="avg">${fmtMoney(holding.avg)}</td>
      <td class="num" data-field="price">—</td>
      <td class="num" data-field="value">—</td>
      <td class="num" data-field="pnl">—</td>
      <td class="num" data-field="pnlpct">—</td>
      <td class="num">
        <button class="btn ghost small" type="button" data-trade="${holding.symbol}">Trade</button>
      </td>
    </tr>`;
}

function marketHtml() {
  return `
    <section class="page">
      <div class="page-head">
        <div>
          <h1>Market <span class="live-dot" title="Quotes refresh automatically"></span></h1>
          <p>${STOCK_COUNT} S&amp;P 500 stocks · real Yahoo Finance quotes · refreshes every ${REFRESH_MS / 1000}s</p>
        </div>
        <button class="btn ghost" type="button" data-reset>Reset game</button>
      </div>

      <div class="search-row">
        <label class="search" for="search">
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" /><path d="M10.4 10.4 14 14" /></svg>
          <input id="search" type="search" placeholder="Search ${STOCK_COUNT} stocks by symbol or company" autocomplete="off" spellcheck="false" value="${escapeHtml(query)}" />
          <button type="button" class="search-clear" data-clear-search ${query ? '' : 'hidden'} aria-label="Clear search">✕</button>
        </label>
        <div class="quote-status" id="quote-status">
          <span class="status-dot"></span>
          <span id="quote-status-text">Connecting…</span>
        </div>
      </div>

      <p class="list-meta" id="search-count"></p>

      ${prefs.cookie ? cookieBoardHtml() : marketTableHtml()}

      <p class="fineprint">Quotes from Yahoo Finance and may be delayed by exchange rules. The money in this game is pretend.</p>
    </section>`;
}

function marketTableHtml() {
  return `
      <div class="card table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Stock</th>
              <th class="num">Price</th>
              <th class="num">Day</th>
              <th class="col-spark">Trend</th>
              <th class="num">You own</th>
              <th></th>
            </tr>
          </thead>
          <tbody id="market-body"></tbody>
        </table>
      </div>`;
}

function cookieBoardHtml() {
  return `
      <div class="ck-wall" id="cookie-wall"></div>

      <div class="card index-card">
        <div class="index-head">
          <span class="index-title">Doug-Jones Index</span>
          <span class="index-sub">Every stock on the wall · change since the previous close</span>
        </div>
        <div class="index-chart" id="index-chart"><div class="chart-empty">Waiting for live data…</div></div>
      </div>`;
}

const CK_COLORS = [
  '#3ddc84',
  '#6cc6ff',
  '#d8ff45',
  '#ffb347',
  '#b98cff',
  '#ff8fb1',
  '#4de2c0',
  '#ffa07a',
  '#9ae66e',
  '#f0d264',
  '#7aa2ff',
  '#ff7a5c',
];

function ckCardHtml(stock) {
  const symbol = escapeHtml(stock.symbol);
  const quick = (side, mode, label) =>
    `<button type="button" class="ck-btn${side === 'sell' ? ' sell' : ''}" data-ck-${side}="${symbol}" data-ck-qty="${mode}">${label}</button>`;
  return `
    <article class="ck-card js-row" data-symbol="${symbol}">
      <div class="ck-head">
        <button class="ck-sym" type="button" data-trade="${symbol}" title="Open the ${symbol} chart">${symbol}</button>
        <span class="ck-pct" data-field="change">—</span>
        <span class="ck-price" data-field="price">—</span>
      </div>
      <div class="ck-mid">
        <span class="ck-value">value: <b data-field="posvalue">$0.00</b></span>
        <span class="ck-spark" data-field="spark"><span class="spark-empty"></span></span>
      </div>
      <p class="ck-owned">stock: <b data-field="count">0</b></p>
      <div class="ck-actions">
        <div class="ck-row">
          <span class="ck-label">Buy</span>
          ${quick('buy', 1, '1')}${quick('buy', 10, '10')}${quick('buy', 100, '100')}${quick('buy', 'max', 'Max')}
        </div>
        <div class="ck-row">
          <span class="ck-label sell">Sell</span>
          ${quick('sell', 1, '1')}${quick('sell', 10, '10')}${quick('sell', 100, '100')}${quick('sell', 'all', 'All')}
        </div>
      </div>
    </article>`;
}

function renderCookieWall(rows) {
  const wall = $('#cookie-wall');
  if (!wall) return;
  wall.innerHTML = rows.length
    ? rows.map(ckCardHtml).join('')
    : `<p class="ck-empty">No stocks match “${escapeHtml(query.trim())}”. Try a symbol like AAPL.</p>`;
}

function renderIndexChart(rows) {
  const el = $('#index-chart');
  if (!el) return;

  const series = [];
  for (const stock of rows) {
    const quote = quoteFor(stock.symbol);
    const candles = usableCandles(quote?.candles);
    if (!quote || candles.length < 2) continue;
    const base = quote.prevClose > 0 ? quote.prevClose : candles[0].c;
    const step = Math.max(1, Math.floor(candles.length / 140));
    const points = [];
    for (let i = 0; i < candles.length; i += step) {
      const candle = candles[i];
      points.push({ t: candle.t, v: (candle.c - base) / base });
    }
    series.push({ symbol: stock.symbol, points });
  }

  if (!series.length) {
    indexChartGeom = null;
    el.innerHTML = '<div class="chart-empty">Waiting for live data…</div>';
    return;
  }

  const W = 1000;
  const H = 300;
  const padX = 6;
  const padTop = 14;
  const padBottom = 14;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBottom;

  let minT = Infinity;
  let maxT = -Infinity;
  let minV = 0;
  let maxV = 0;
  for (const line of series) {
    for (const point of line.points) {
      if (point.t < minT) minT = point.t;
      if (point.t > maxT) maxT = point.t;
      if (point.v < minV) minV = point.v;
      if (point.v > maxV) maxV = point.v;
    }
  }
  if (maxV - minV < 0.004) {
    const mid = (maxV + minV) / 2;
    minV = mid - 0.002;
    maxV = mid + 0.002;
  }
  const spanT = Math.max(1, maxT - minT);
  const spanV = maxV - minV || 1;
  const xAt = (t) => padX + ((t - minT) / spanT) * plotW;
  const yAt = (v) => padTop + (1 - (v - minV) / spanV) * plotH;

  const zeroY = yAt(0).toFixed(1);
  const paths = series
    .map((line, i) => {
      const d = line.points
        .map((point, j) => `${j === 0 ? 'M' : 'L'} ${xAt(point.t).toFixed(1)} ${yAt(point.v).toFixed(1)}`)
        .join(' ');
      return `<path class="idx-line" d="${d}" stroke="${CK_COLORS[i % CK_COLORS.length]}" />`;
    })
    .join('');

  const dots = series
    .map(
      (line, i) =>
        `<circle class="hover-dot idx-dot" data-idx="${i}" r="2.8" cx="0" cy="0" fill="${CK_COLORS[i % CK_COLORS.length]}" />`,
    )
    .join('');

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Doug-Jones Index">
    <line class="grid-line" x1="${padX}" x2="${W - padX}" y1="${zeroY}" y2="${zeroY}" stroke-dasharray="4 4" />
    <text class="axis-label" x="${padX + 4}" y="${padTop + 8}">${fmtPct(maxV)}</text>
    <text class="axis-label" x="${padX + 4}" y="${H - 4}">${fmtPct(minV)}</text>
    ${paths}
    <g class="hover-layer" opacity="0">
      <line class="hover-cross" x1="0" x2="0" y1="${padTop}" y2="${padTop + plotH}" />
      ${dots}
    </g>
  </svg>
  <div class="chart-tip" hidden></div>`;

  indexChartGeom = { series, W, padX, plotW, plotH, minT, spanT, xAt, yAt };
}

function portfolioHtml() {
  const holdings = Object.entries(state.holdings).map(([symbol, holding]) => ({
    symbol,
    shares: holding.shares,
    cost: holding.cost,
    avg: holding.cost / holding.shares,
  }));
  const deposited = state.deposited || 0;

  return `
    <section class="page">
      <div class="page-head">
        <div>
          <h1>Portfolio</h1>
          <p>Your positions at live prices, and how each one is doing.</p>
        </div>
        <button class="btn ghost" type="button" data-reset>Reset game</button>
      </div>

      <div class="stats">
        <div class="stat-card">
          <span class="label">Cash</span>
          <strong data-summary="cash">—</strong>
        </div>
        <div class="stat-card">
          <span class="label">Holdings</span>
          <strong data-summary="holdings">—</strong>
        </div>
        <div class="stat-card">
          <span class="label">Total equity</span>
          <strong data-summary="equity">—</strong>
        </div>
        <div class="stat-card">
          <span class="label">Total P/L</span>
          <strong data-summary="pnl">—</strong>
          <span class="sub" data-summary="pnlpct">—</span>
        </div>
      </div>

      ${
        holdings.length
          ? `<div class="card table-wrap">
               <table class="table" style="min-width: 800px">
                 <thead>
                   <tr>
                     <th>Stock</th>
                     <th class="num">Shares</th>
                     <th class="num">Avg cost</th>
                     <th class="num">Price</th>
                     <th class="num">Value</th>
                     <th class="num">P/L</th>
                     <th class="num">Up / down</th>
                     <th></th>
                   </tr>
                 </thead>
                 <tbody>${holdings.map(portfolioRowHtml).join('')}</tbody>
               </table>
             </div>`
          : `<div class="card empty">
               <h2>No positions yet</h2>
               <p>You have ${fmtMoney(state.cash)} in cash. Search the market and buy your first stock.</p>
               <a class="btn primary" href="#/market">Browse stocks</a>
             </div>`
      }

      <p class="fineprint">Total P/L compares cash plus holdings against the ${fmtMoney(START_CASH)} you started with${
        deposited ? ` plus ${fmtMoney(deposited)} in deposits` : ''
      }.</p>
    </section>`;
}

function settingsHtml() {
  const deposited = state.deposited || 0;

  return `
    <section class="page">
      <div class="page-head">
        <div>
          <h1>Settings</h1>
          <p>Appearance, list size and your demo funding.</p>
        </div>
      </div>

      <div class="settings-grid">
        <div class="card settings-card">
          <h2>Appearance</h2>
          <p>Switch the whole app between dark and light. Your choice is remembered.</p>
          <div class="segmented" role="group" aria-label="Theme">
            <button type="button" data-theme-choice="dark" class="${prefs.theme === 'dark' ? 'active' : ''}">Dark</button>
            <button type="button" data-theme-choice="light" class="${prefs.theme === 'light' ? 'active' : ''}">Light</button>
          </div>
        </div>

        <div class="card settings-card">
          <h2>Cookie Clicker Stocks</h2>
          <p>
            Turn the Market into a wall of clicker tiles — sparkline, your stock count and one-click Buy and Sell —
            with a big shared index chart underneath.
          </p>
          <label class="switch">
            <input type="checkbox" id="cookie-mode" ${prefs.cookie ? 'checked' : ''} />
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
            <span class="switch-label">Cookie Clicker Stocks</span>
          </label>
        </div>

        <div class="card settings-card">
          <h2>Stocks per tab</h2>
          <p>How many stocks appear in the Market list and in search results.</p>
          <div class="segmented" role="group" aria-label="Stocks per tab">
            ${PER_PAGE_OPTIONS.map(
              (count) =>
                `<button type="button" data-per-page="${count}" class="${prefs.perPage === count ? 'active' : ''}">${count}</button>`,
            ).join('')}
          </div>
        </div>

        <div class="card settings-card">
          <h2>Add cash</h2>
          <p>Top up your buying power from your saved card. This is a game — nothing is charged.</p>

          <div class="card-on-file">
            <span class="card-chip" aria-hidden="true">VISA</span>
            <span class="card-num">${CARD_LABEL}</span>
            <span class="card-meta">Expires 04/29</span>
          </div>

          <div class="chips">
            <button type="button" class="chip" data-deposit-chip="50">+$50</button>
            <button type="button" class="chip" data-deposit-chip="100">+$100</button>
            <button type="button" class="chip" data-deposit-chip="500">+$500</button>
          </div>

          <div class="deposit-row">
            <label class="field" for="deposit-amount">
              <span>$</span>
              <input id="deposit-amount" type="number" min="1" step="1" value="${depositDraft}" inputmode="decimal" />
            </label>
            <button type="button" class="btn primary" data-deposit>Deposit</button>
          </div>

          <p class="fineprint" style="margin: 0">Cash ${fmtMoney(state.cash)} · deposited so far ${fmtMoney(deposited)} from card ${CARD_LABEL}.</p>
        </div>
      </div>
    </section>`;
}

/* ------------------------------------------------------------------ *
 * Live updates
 * ------------------------------------------------------------------ */

function updateRow(row) {
  const symbol = row.dataset.symbol;
  const quote = quoteFor(symbol);
  const holding = state.holdings[symbol];
  const field = (name) => row.querySelector(`[data-field="${name}"]`);
  const price = quote ? quote.price : null;

  const priceEl = field('price');
  if (priceEl) priceEl.textContent = Number.isFinite(price) ? fmtMoney(price) : '—';

  const changeEl = field('change');
  if (changeEl) {
    changeEl.textContent = quote ? fmtPct(quote.changePct) : '—';
    setTone(changeEl, quote ? quote.changePct : 0);
  }

  const sparkEl = field('spark');
  if (sparkEl) sparkEl.innerHTML = quote ? sparkline(quote.candles) : '<span class="spark-empty"></span>';

  const ownedEl = field('owned');
  if (ownedEl) ownedEl.textContent = holding ? `${fmtShares(holding.shares)} sh` : '—';

  const countEl = field('count');
  if (countEl) countEl.textContent = holding ? fmtShares(holding.shares) : '0';

  const posEl = field('posvalue');
  if (posEl) posEl.textContent = fmtMoney(price !== null && holding ? price * holding.shares : 0);

  if (!holding) return;

  const sharesEl = field('shares');
  if (sharesEl) sharesEl.textContent = fmtShares(holding.shares);

  const avgEl = field('avg');
  if (avgEl) avgEl.textContent = fmtMoney(holding.cost / holding.shares);

  const value = Number.isFinite(price) ? price * holding.shares : null;
  const valueEl = field('value');
  if (valueEl) valueEl.textContent = value === null ? '—' : fmtMoney(value);

  const pnl = value === null ? null : value - holding.cost;
  const pnlEl = field('pnl');
  if (pnlEl) {
    pnlEl.textContent = pnl === null ? '—' : fmtSignedMoney(pnl);
    setTone(pnlEl, pnl === null ? 0 : pnl);
  }

  const pnlPctEl = field('pnlpct');
  if (pnlPctEl) {
    const pct = pnl === null || holding.cost <= 0 ? null : pnl / holding.cost;
    pnlPctEl.textContent = pct === null ? '—' : fmtPct(pct);
    setTone(pnlPctEl, pct === null ? 0 : pct);
  }
}

function totals() {
  let holdingsValue = 0;
  for (const [symbol, holding] of Object.entries(state.holdings)) {
    const price = priceOf(symbol);
    if (price !== null) holdingsValue += price * holding.shares;
  }
  const equity = state.cash + holdingsValue;
  const baseline = cashBaseline();
  const pnl = equity - baseline;
  return { holdingsValue, equity, pnl, pnlPct: baseline > 0 ? pnl / baseline : 0 };
}

function updateSummary() {
  const totalsNow = totals();
  const set = (key, text, tone) => {
    const el = document.querySelector(`[data-summary="${key}"]`);
    if (!el) return;
    el.textContent = text;
    if (tone !== undefined) setTone(el, tone);
  };
  set('cash', fmtMoney(state.cash));
  set('holdings', fmtMoney(totalsNow.holdingsValue));
  set('equity', fmtMoney(totalsNow.equity));
  set('pnl', fmtSignedMoney(totalsNow.pnl), totalsNow.pnl);
  set('pnlpct', fmtPct(totalsNow.pnlPct), totalsNow.pnlPct);
}

function updateHeader() {
  const now = totals();
  $('#hdr-cash').textContent = fmtMoney(state.cash);
  $('#hdr-equity').textContent = fmtMoney(now.equity);
  const pnlEl = $('#hdr-pnl');
  pnlEl.textContent = fmtSignedMoney(now.pnl);
  setTone(pnlEl, now.pnl);
}

function updateStatus() {
  const text = $('#quote-status-text');
  const dot = $('#quote-status .status-dot');
  if (!text || !dot) return;

  dot.classList.toggle('error', Boolean(syncError));

  if (syncError) {
    text.textContent = 'Live data unavailable — retrying';
    return;
  }
  if (!lastSync) {
    text.textContent = syncing ? 'Loading live quotes…' : 'Waiting for quotes…';
    return;
  }
  const seconds = Math.round((Date.now() - lastSync) / 1000);
  text.textContent = `Live · updated ${seconds < 1 ? 'just now' : `${seconds}s ago`}`;
}

function renderAll() {
  updateHeader();
  document.querySelectorAll('.js-row').forEach(updateRow);
  updateSummary();
  if (sheetSymbol) updateSheet();
  updateStatus();
  if (prefs.cookie && $('#cookie-wall')) renderIndexChart(searchResults().rows);
}

/* ------------------------------------------------------------------ *
 * Views
 * ------------------------------------------------------------------ */

function renderMarketRows() {
  const { rows, total } = searchResults();

  if (prefs.cookie) {
    renderCookieWall(rows);
  } else {
    const body = $('#market-body');
    if (!body) return;
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="6" class="no-results">No stocks match “${escapeHtml(query.trim())}”. Try a symbol like AAPL.</td></tr>`;
    } else {
      body.innerHTML = rows.map(marketRowHtml).join('');
    }
  }

  const count = $('#search-count');
  if (count) {
    const label = query.trim()
      ? `${total} match${total === 1 ? '' : 'es'} for “${query.trim()}” · showing ${rows.length}`
      : `Showing ${rows.length} of ${STOCK_COUNT} stocks · search to find any S&P 500 name`;
    count.textContent = label;
  }

  renderAll();
}

function currentRoute() {
  const hash = location.hash.replace(/^#\/?/, '');
  if (hash === 'portfolio') return 'portfolio';
  if (hash === 'settings') return 'settings';
  return 'market';
}

function render() {
  const route = currentRoute();
  document.querySelectorAll('#tabs a').forEach((link) => {
    link.classList.toggle('active', link.dataset.route === route);
  });

  const view = $('#view');
  if (route === 'portfolio') view.innerHTML = portfolioHtml();
  else if (route === 'settings') view.innerHTML = settingsHtml();
  else view.innerHTML = marketHtml();

  if (route === 'market') renderMarketRows();
  renderAll();
  if (route !== 'settings') syncQuotes();
}

/* ------------------------------------------------------------------ *
 * Trade sheet
 * ------------------------------------------------------------------ */

let sheetSymbol = null;
let chartMode = 'line';
let toastTimer = 0;

function message(text, ok = false) {
  const el = $('#sheet-msg');
  el.textContent = text;
  el.classList.toggle('ok', ok);
}

function quantity() {
  const value = Number($('#sheet-qty').value);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return roundShares(value);
}

function investAmount() {
  const value = Number($('#sheet-invest').value);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return round2(value);
}

function syncChartToggle() {
  document.querySelectorAll('[data-chart]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.chart === chartMode);
  });
}

function renderChart() {
  if (!sheetSymbol) return;
  const el = $('#sheet-chart');
  if (el) el.innerHTML = chartSvg(quoteFor(sheetSymbol)?.candles);
}

function setChartMode(mode) {
  chartMode = mode === 'candle' ? 'candle' : 'line';
  syncChartToggle();
  renderChart();
}

function openSheet(symbol) {
  const stock = BY_SYMBOL.get(symbol);
  sheetSymbol = symbol;
  $('#sheet-symbol').textContent = symbol;
  $('#sheet-name').textContent = stock ? `${stock.name} · ${stock.sector}` : symbol;
  $('#sheet-qty').value = '1';
  $('#sheet-invest').value = '';
  message('');
  syncChartToggle();
  updateSheet();
  $('#sheet').hidden = false;
  document.body.classList.add('sheet-open');
  $('#sheet-qty').focus();
  $('#sheet-qty').select();
}

function closeSheet() {
  sheetSymbol = null;
  $('#sheet').hidden = true;
  document.body.classList.remove('sheet-open');
}

function updateSheet() {
  if (!sheetSymbol) return;
  const symbol = sheetSymbol;
  const quote = quoteFor(symbol);
  const stock = BY_SYMBOL.get(symbol);
  const holding = state.holdings[symbol];
  const shares = holding?.shares || 0;
  const qty = quantity();
  const invest = investAmount();

  if (quote) {
    $('#sheet-name').textContent = `${quote.name} · ${stock ? stock.sector : quote.exchange}`;
    $('#sheet-price').textContent = fmtMoney(quote.price);
    const changeEl = $('#sheet-change');
    changeEl.textContent = fmtPct(quote.changePct);
    setTone(changeEl, quote.changePct);
    $('#sheet-range').textContent =
      `Prev close ${fmtMoney(quote.prevClose)} · Day ${fmtMoney(quote.dayLow ?? quote.price)} – ${fmtMoney(quote.dayHigh ?? quote.price)} · ${quote.exchange}`;
    $('#chart-title').textContent = `1-min bars · ${quote.exchange}`;
  } else {
    $('#sheet-price').textContent = '—';
    const changeEl = $('#sheet-change');
    changeEl.textContent = '—';
    setTone(changeEl, 0);
    $('#sheet-range').textContent = 'Waiting for a live quote…';
    $('#chart-title').textContent = 'Live chart';
  }

  if (shares > 0 && quote) {
    const avg = holding.cost / shares;
    const pnl = (quote.price - avg) * shares;
    $('#sheet-meta').innerHTML =
      `You own <strong>${fmtShares(shares)}</strong> share${shares === 1 ? '' : 's'} · avg ${fmtMoney(avg)} · ` +
      `<span class="${toneOf(pnl)}">${fmtSignedMoney(pnl)}</span>`;
  } else if (shares > 0) {
    $('#sheet-meta').innerHTML = `You own <strong>${fmtShares(shares)}</strong> share${shares === 1 ? '' : 's'} · avg ${fmtMoney(holding.cost / shares)}`;
  } else {
    $('#sheet-meta').textContent = 'You do not own this stock yet.';
  }

  if (!quote) {
    $('#sheet-preview').textContent = 'Waiting for a live price…';
    $('#invest-hint').textContent = 'Waiting for a live price…';
  } else {
    const cost = quote.price * qty;
    $('#sheet-preview').innerHTML = qty
      ? `Trade cost <strong>${fmtMoney(cost)}</strong> · cash after buying <strong>${fmtMoney(state.cash - cost)}</strong>`
      : 'Enter how many shares you want to trade.';

    $('#invest-hint').textContent = invest
      ? `≈ ${fmtShares(invest / quote.price)} shares at ${fmtMoney(quote.price)} a share`
      : `Buy any dollar amount at ${fmtMoney(quote.price)} a share`;
  }

  renderChart();
}

/** Sell some of a position at the live price. Returns what the trade realised. */
function sellShares(symbol, qty) {
  const price = priceOf(symbol);
  const holding = state.holdings[symbol];
  const sellQty = Math.min(qty, holding.shares);
  const proceeds = round2(price * sellQty);
  const costOut = round2((holding.cost / holding.shares) * sellQty);
  const realised = proceeds - costOut;

  state.cash = round2(state.cash + proceeds);
  holding.cost = Math.max(0, round2(holding.cost - costOut));
  holding.shares = roundShares(holding.shares - sellQty);
  if (holding.shares <= 0) delete state.holdings[symbol];

  return { shares: sellQty, price, proceeds, realised };
}

/** One-click trade from a cookie tile. */
function quickTrade(symbol, side, amount) {
  const price = priceOf(symbol);
  if (price === null) return toast('Live price unavailable — try again in a moment.');

  const owned = state.holdings[symbol]?.shares || 0;

  if (side === 'buy') {
    const shares = amount === 'max' ? Math.floor(state.cash / price) : Number(amount) || 0;
    if (shares <= 0) return toast(`Not enough cash to buy a share of ${symbol}.`);
    const cost = round2(price * shares);
    if (cost > state.cash + 0.001) {
      return toast(`That costs ${fmtMoney(cost)} and you only have ${fmtMoney(state.cash)}.`);
    }
    buyShares(symbol, shares, cost, `Bought ${shares} ${symbol} at ${fmtMoney(price)} for ${fmtMoney(cost)}.`);
    return;
  }

  if (owned <= 0) return toast(`You do not own any ${symbol} yet.`);
  const shares = amount === 'all' ? owned : Math.min(Number(amount) || 0, owned);
  if (shares <= 0) return toast(`Choose how many ${symbol} shares to sell.`);

  const sale = sellShares(symbol, shares);
  afterTrade(
    `Sold ${fmtShares(sale.shares)} ${symbol} at ${fmtMoney(sale.price)} for ${fmtMoney(sale.proceeds)} — ${fmtSignedMoney(sale.realised)} realised.`,
  );
}

function buyShares(symbol, shares, cost, note) {
  state.cash = round2(state.cash - cost);
  const holding = state.holdings[symbol] || { shares: 0, cost: 0 };
  holding.shares = roundShares(holding.shares + shares);
  holding.cost = round2(holding.cost + cost);
  state.holdings[symbol] = holding;
  afterTrade(note);
}

function doBuy() {
  if (!sheetSymbol) return;
  const price = priceOf(sheetSymbol);
  const qty = quantity();

  if (price === null) return message('Live price unavailable — try again in a moment.');
  if (qty <= 0) return message('Choose at least 0.0001 shares.');

  const cost = round2(price * qty);
  if (cost < 0.01) return message('That trade is too small.');
  if (cost > state.cash + 0.001) {
    return message(`That costs ${fmtMoney(cost)} and you only have ${fmtMoney(state.cash)}.`);
  }

  buyShares(
    sheetSymbol,
    qty,
    cost,
    `Bought ${fmtShares(qty)} ${sheetSymbol} at ${fmtMoney(price)} for ${fmtMoney(cost)}.`,
  );
}

function doInvest() {
  if (!sheetSymbol) return;
  const price = priceOf(sheetSymbol);
  const amount = investAmount();

  if (price === null) return message('Live price unavailable — try again in a moment.');
  if (amount < 0.01) return message('Enter a dollar amount to invest.');
  if (amount > state.cash + 0.001) {
    return message(`That is more than your ${fmtMoney(state.cash)} cash balance.`);
  }

  const shares = roundShares(amount / price);
  if (shares <= 0) return message('That amount is too small at this price.');

  buyShares(
    sheetSymbol,
    shares,
    amount,
    `Invested ${fmtMoney(amount)} in ${sheetSymbol} — ${fmtShares(shares)} shares at ${fmtMoney(price)}.`,
  );
}

function doSell() {
  if (!sheetSymbol) return;
  const symbol = sheetSymbol;
  const price = priceOf(symbol);
  const holding = state.holdings[symbol];
  const qty = quantity();

  if (!holding || holding.shares <= 0) return message('You do not own any shares of this stock.');
  if (price === null) return message('Live price unavailable — try again in a moment.');
  if (qty <= 0) return message('Choose at least 0.0001 shares.');
  if (qty > holding.shares + 1e-9) {
    return message(`You only own ${fmtShares(holding.shares)} shares.`);
  }

  const sale = sellShares(symbol, qty);
  afterTrade(
    `Sold ${fmtShares(sale.shares)} ${symbol} at ${fmtMoney(sale.price)} for ${fmtMoney(sale.proceeds)} — ${fmtSignedMoney(sale.realised)} realised.`,
  );
}

function afterTrade(text) {
  save();
  render();
  updateSheet();
  toast(text);
}

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function resetGame() {
  if (!window.confirm(`Start over with ${fmtMoney(START_CASH)}? Your portfolio and deposits will be erased.`)) return;
  state = freshState();
  save();
  closeSheet();
  render();
  toast(`New game — back to ${fmtMoney(START_CASH)}.`);
}

/* ------------------------------------------------------------------ *
 * Settings actions
 * ------------------------------------------------------------------ */

function setTheme(theme) {
  prefs.theme = theme === 'light' ? 'light' : 'dark';
  savePrefs();
  applyTheme();
  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === prefs.theme);
  });
}

function setCookieMode(on) {
  prefs.cookie = Boolean(on);
  savePrefs();
  if (currentRoute() === 'market') render();
  toast(prefs.cookie ? 'Cookie Clicker Stocks on — buy and sell straight from the wall.' : 'Cookie Clicker Stocks off.');
}

function setPerPage(value) {
  if (!PER_PAGE_OPTIONS.includes(value)) return;
  prefs.perPage = value;
  savePrefs();
  document.querySelectorAll('[data-per-page]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.perPage) === value);
  });
  if (currentRoute() === 'market') {
    renderMarketRows();
    syncQuotes();
  }
}

function deposit(amount) {
  const value = round2(Number(amount));
  if (!Number.isFinite(value) || value <= 0) {
    toast('Enter an amount to deposit.');
    return;
  }

  state.cash = round2(state.cash + value);
  state.deposited = round2((state.deposited || 0) + value);
  depositDraft = value;
  save();
  render();
  toast(`Deposited ${fmtMoney(value)} from card ${CARD_LABEL}.`);
}

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */

let searchTimer = 0;

document.addEventListener('input', (event) => {
  if (event.target.id === 'deposit-amount') {
    const value = Number(event.target.value);
    if (Number.isFinite(value) && value > 0) depositDraft = round2(value);
    return;
  }
  if (event.target.id !== 'search') return;

  query = event.target.value;
  const clearBtn = $('[data-clear-search]');
  if (clearBtn) clearBtn.hidden = !query;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    renderMarketRows();
    syncQuotes();
  }, 180);
});

document.addEventListener('change', (event) => {
  if (event.target.id === 'cookie-mode') setCookieMode(event.target.checked);
});

document.addEventListener(
  'pointermove',
  (event) => {
    const indexEl = event.target.closest?.('#index-chart');
    if (indexEl) {
      updateIndexHover(event, indexEl);
      return;
    }
    const sheetEl = event.target.closest?.('#sheet-chart');
    if (sheetEl) {
      updateSheetHover(event, sheetEl);
      return;
    }
    if (document.querySelector('.chart-tip:not([hidden])')) hideChartHovers();
  },
  { passive: true },
);

document.addEventListener(
  'pointerleave',
  (event) => {
    if (event.target.closest?.('#sheet-chart, #index-chart')) hideChartHovers();
  },
  true,
);

document.addEventListener('click', (event) => {
  const tradeBtn = event.target.closest('[data-trade]');
  if (tradeBtn) {
    openSheet(tradeBtn.dataset.trade);
    return;
  }

  const ckBuy = event.target.closest('[data-ck-buy]');
  if (ckBuy) {
    quickTrade(ckBuy.dataset.ckBuy, 'buy', ckBuy.dataset.ckQty);
    return;
  }

  const ckSell = event.target.closest('[data-ck-sell]');
  if (ckSell) {
    quickTrade(ckSell.dataset.ckSell, 'sell', ckSell.dataset.ckQty);
    return;
  }

  if (event.target.closest('[data-close]')) {
    closeSheet();
    return;
  }

  if (event.target.closest('[data-reset]')) {
    resetGame();
    return;
  }

  if (event.target.closest('[data-clear-search]')) {
    query = '';
    const input = $('#search');
    if (input) {
      input.value = '';
      input.focus();
    }
    renderMarketRows();
    syncQuotes();
    return;
  }

  const themeBtn = event.target.closest('[data-theme-choice]');
  if (themeBtn) {
    setTheme(themeBtn.dataset.themeChoice);
    return;
  }

  const perPageBtn = event.target.closest('[data-per-page]');
  if (perPageBtn) {
    setPerPage(Number(perPageBtn.dataset.perPage));
    return;
  }

  const chipBtn = event.target.closest('[data-deposit-chip]');
  if (chipBtn) {
    depositDraft = Number(chipBtn.dataset.depositChip) || 100;
    const input = $('#deposit-amount');
    if (input) input.value = String(depositDraft);
    return;
  }

  if (event.target.closest('[data-deposit]')) {
    deposit(depositDraft);
    return;
  }

  const chartBtn = event.target.closest('[data-chart]');
  if (chartBtn) {
    setChartMode(chartBtn.dataset.chart);
    return;
  }

  const quickBtn = event.target.closest('[data-qty]');
  if (quickBtn && sheetSymbol) {
    const mode = quickBtn.dataset.qty;
    const price = priceOf(sheetSymbol);
    const owned = state.holdings[sheetSymbol]?.shares || 0;
    let qty = 1;
    if (mode === 'all') qty = owned > 0 ? owned : 1;
    else if (mode === 'max') qty = price ? Math.max(1, Math.floor(state.cash / price)) : 1;
    else qty = Number(mode) || 1;

    $('#sheet-qty').value = String(roundShares(qty));
    updateSheet();
  }
});

$('#sheet-qty').addEventListener('input', updateSheet);
$('#sheet-invest').addEventListener('input', updateSheet);
$('#btn-invest').addEventListener('click', doInvest);

$('#trade-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (document.activeElement?.id === 'sheet-invest') doInvest();
  else doBuy();
});

$('#btn-sell').addEventListener('click', doSell);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && sheetSymbol) closeSheet();
});

window.addEventListener('hashchange', render);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && currentRoute() !== 'settings') syncQuotes();
});

/* ------------------------------------------------------------------ *
 * Start
 * ------------------------------------------------------------------ */

render();
setInterval(() => {
  if (!document.hidden && currentRoute() !== 'settings') syncQuotes();
}, REFRESH_MS);
setInterval(updateStatus, 1000);
