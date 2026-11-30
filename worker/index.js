import { handleQuotes } from './server/market.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/quotes') {
      try {
        return json(await handleQuotes(url.searchParams.get('symbols')));
      } catch {
        return json({ error: 'market data unavailable' }, 502);
      }
    }

    return env.ASSETS.fetch(request);
  },
};
