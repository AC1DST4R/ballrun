/**
 * Quote loading for the browser.
 *
 * On a server (local dev, Cloudflare Worker) `/api/quotes` proxies Yahoo and
 * returns normalised quotes. On a static host such as GitHub Pages that route
 * does not exist, so we fall back to calling Yahoo's chart endpoint through the
 * public cors.dev proxy, which adds the CORS headers the browser needs.
 */

const PROXY_BASE = 'https://proxy.cors.dev/';
const YAHOO_BASE = 'https://query1.finance.yahoo.com';
const API_CHUNK = 30;
const PROXY_CONCURRENCY = 4;
const CANDLE_LIMIT = 240;

let localApiAvailable = null;

/** Static hosts (GitHub Pages) have no /api route, so skip the probe there. */
const staticHost = /\.github\.io$/i.test(location.hostname) || location.protocol === 'file:';

function sanitizeCandles(candles) {
  const valid = candles.filter(
    ({ o, h, l, c }) => [o, h, l, c].every((value) => Number.isFinite(value) && value > 0) && h >= l,
  );
  if (valid.length < 3) return valid;

  const closes = valid.map((candle) => candle.c).sort((a, b) => a - b);
  const median = closes[Math.floor(closes.length / 2)];
  const floor = median * 0.5;
  const ceiling = median * 1.5;

  return valid
    .filter(({ o, h, l, c }) => [o, h, l, c].every((value) => value >= floor && value <= ceiling))
    .map(({ t, o, h, l, c }) => ({ t, o, h: Math.max(o, h, c), l: Math.min(o, l, c), c }));
}

function normalizeQuote(symbol, payload) {
  const result = payload?.chart?.result?.[0];
  if (!result) throw new Error(payload?.chart?.error?.description || 'no data');

  const meta = result.meta || {};
  const price = Number(meta.regularMarketPrice);
  const prevClose = Number(meta.chartPreviousClose ?? meta.previousClose);
  if (!Number.isFinite(price) || price <= 0) throw new Error('no price');

  const previous = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price;

  const stamps = result.timestamp || [];
  const bars = result.indicators?.quote?.[0] || {};
  const candles = [];
  for (let i = 0; i < stamps.length; i += 1) {
    const open = Number(bars.open?.[i]);
    const high = Number(bars.high?.[i]);
    const low = Number(bars.low?.[i]);
    const close = Number(bars.close?.[i]);
    if ([open, high, low, close].every(Number.isFinite)) {
      candles.push({ t: stamps[i], o: open, h: high, l: low, c: close });
    }
  }

  return {
    symbol,
    name: meta.longName || meta.shortName || symbol,
    price,
    prevClose: previous,
    change: price - previous,
    changePct: (price - previous) / previous,
    dayHigh: Number(meta.regularMarketDayHigh) || null,
    dayLow: Number(meta.regularMarketDayLow) || null,
    currency: meta.currency || 'USD',
    exchange: meta.fullExchangeName || meta.exchangeName || 'US market',
    marketTime: meta.regularMarketTime || null,
    candles: sanitizeCandles(candles).slice(-CANDLE_LIMIT),
  };
}

async function proxyQuote(symbol) {
  const upstream =
    `${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(symbol.replace(/\./g, '-'))}` +
    '?interval=1m&range=1d&includePrePost=false';

  const response = await fetch(PROXY_BASE + upstream, { credentials: 'omit' });
  if (!response.ok) throw new Error(`${symbol}: ${response.headers.get('X-Cors-Error') ?? response.status}`);

  return normalizeQuote(symbol, await response.json());
}

async function proxyQuotes(symbols) {
  const queue = [...symbols];
  const results = [];
  const workers = Array.from({ length: Math.min(PROXY_CONCURRENCY, queue.length) }, async () => {
    while (queue.length) {
      const symbol = queue.shift();
      try {
        results.push(await proxyQuote(symbol));
      } catch {
        /* skip symbols that fail — the rest still render */
      }
    }
  });

  await Promise.all(workers);
  if (!results.length) throw new Error('Market data unavailable');
  return results;
}

async function localQuotes(symbols) {
  const quotes = [];
  for (let i = 0; i < symbols.length; i += API_CHUNK) {
    const chunk = symbols.slice(i, i + API_CHUNK);
    const response = await fetch(`/api/quotes?symbols=${encodeURIComponent(chunk.join(','))}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const type = response.headers.get('content-type') || '';
    if (!response.ok || !type.includes('json')) throw new Error('no local quote API');
    const payload = await response.json();
    quotes.push(...(payload.quotes || []));
  }
  return quotes;
}

export async function fetchQuotes(symbols) {
  if (!symbols.length) return [];

  if (!staticHost && localApiAvailable !== false) {
    try {
      const quotes = await localQuotes(symbols);
      localApiAvailable = true;
      return quotes;
    } catch {
      localApiAvailable = false;
    }
  }

  return proxyQuotes(symbols);
}
