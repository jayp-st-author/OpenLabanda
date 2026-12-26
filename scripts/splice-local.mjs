// The server function for Splice on this computer, for trying out the search: node scripts/splice-local.mjs
// The studio finds it with VITE_SPLICE_URL=http://localhost:8790 npm run dev. ALLOWED_ORIGINS if that isn't on port 5173.
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { splice } from '../doorman/api/splice.ts';

const port = 8790;
const answer = splice({ ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173' });
createServer(async (req, res) => {
  const { method, headers } = req;
  const got = await answer(new Request(`http://localhost:${port}/`, { method, headers, ...(method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' } : {}) }));
  res.writeHead(got.status, Object.fromEntries(got.headers));
  if (got.body) Readable.fromWeb(got.body).on('error', () => res.destroy()).pipe(res); else res.end();
}).listen(port, '127.0.0.1', () => console.log(`Splice's server function is at http://localhost:${port}`));
