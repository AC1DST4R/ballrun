/**
 * Market data proxy.
 *
 * Shared by the Vite dev server and the Cloudflare Worker so the browser never
 * talks to the quote provider directly (and no key or upstream host is exposed).
 * Source: Yahoo Finance public chart endpoint — no API key required.
 */

const CACHE_TTL_MS = 10000;
const MAX_SYMBOLS = 30;
const CANDLE_LIMIT = 240;
const CONCURRENCY = 6;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const cache = new Map();
const pending = new Map();

/** Yahoo uses dashes for class shares (BRK.B -> BRK-B). */
const upstreamSymbol = (symbol) => symbol.replace(/\./g, '-');

export function normalizeSymbols(raw) {
  const list = String(raw || '')
    .split(',')
    .map((symbol) => symbol.trim().toUpperCase())
    .filter((symbol) => /^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol));
  return [...new Set(list)].slice(0, MAX_SYMBOLS);
}

/**
 * The upstream feed includes placeholder bars (OHLC all zero) and the odd
 * split-glitched print. One of those sets the chart's minimum to 0 and
 * flattens the whole series, so drop anything that is not a plausible price.
 */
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

async function fetchQuote(symbol) {
  const url =
    'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(upstreamSymbol(symbol)) +
    '?interval=1m&range=1d&includePrePost=false';

  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`upstream ${response.status}`);

  const payload = await response.json();
  const result = payload?.chart?.result?.[0];
  if (!result) throw new Error(payload?.chart?.error?.description || 'no data');

  const meta = result.meta || {};
  const price = Number(meta.regularMarketPrice);
  const prevClose = Number(meta.chartPreviousClose ?? meta.previousClose);
  if (!Number.isFinite(price) || price <= 0) throw new Error('no price');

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
  const cleanCandles = sanitizeCandles(candles);

  const previous = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price;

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
    candles: cleanCandles.slice(-CANDLE_LIMIT),
  };
}

export async function getQuote(symbol) {
  const symbolKey = String(symbol).toUpperCase();

  const cached = cache.get(symbolKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.quote;

  const inFlight = pending.get(symbolKey);
  if (inFlight) return inFlight;

  const request = fetchQuote(symbolKey)
    .then((quote) => {
      cache.set(symbolKey, { at: Date.now(), quote });
      return quote;
    })
    .finally(() => pending.delete(symbolKey));

  pending.set(symbolKey, request);
  return request;
}

export async function handleQuotes(rawSymbols) {
  const symbols = normalizeSymbols(rawSymbols);
  const quotes = [];
  const missing = [];

  for (let i = 0; i < symbols.length; i += CONCURRENCY) {
    const batch = symbols.slice(i, i + CONCURRENCY);
    const results = await Promise.allSettled(batch.map(getQuote));
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') quotes.push(result.value);
      else missing.push(batch[index]);
    });
  }

  return { quotes, missing, at: Date.now() };
}
