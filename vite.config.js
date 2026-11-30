import { defineConfig } from 'vite';
import { handleQuotes } from './server/market.js';

export default defineConfig({
  // Relative asset paths so the build works at a subpath, e.g. GitHub Pages /ballrun/.
  base: './',
  plugins: [
    {
      name: 'market-data-api',
      configureServer(server) {
        server.middlewares.use('/api/quotes', async (req, res) => {
          const url = new URL(req.url || '/', 'http://localhost');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');

          try {
            const data = await handleQuotes(url.searchParams.get('symbols'));
            res.statusCode = 200;
            res.end(JSON.stringify(data));
          } catch {
            res.statusCode = 502;
            res.end(JSON.stringify({ error: 'market data unavailable' }));
          }
        });
      },
    },
  ],
});
