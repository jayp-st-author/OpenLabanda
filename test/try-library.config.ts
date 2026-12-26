/**
 * To try bringing a whole library over by hand, with made-up songs and nothing but this computer:
 *
 *   npx vite --config test/try-library.config.ts
 *
 * Then open the studio at http://localhost:5311 and choose "Bring my BandLab songs". The page it opens, http://localhost:5312,
 * stands in for bandlab.com, so they are two sites, as in real life. Opened by itself it shows the way without the studio. Only this studio takes the page for BandLab; a build
 * knows nothing of it.
 */
import { createServer } from 'node:http';
import type { Plugin } from 'vite';
import base from '../vite.config.ts';
import { madeUpAnswer, madeUpSongs } from './fixtures/made-up-bandlab.ts';

const PORT = 5311;
const STUDIO = `http://localhost:${PORT}/`;
const BANDLAB = `http://localhost:${PORT + 1}`;
const SWAPS: [file: string, from: string, to: string][] = [
  ['/exporter/core.js', '^https://www.bandlab.com/api', `^${BANDLAB}/api`],
  ['/src/import/receive.ts', '\'https://www.bandlab.com\'', `'${BANDLAB}'`],
  ['/exporter/panel.js', 'win.location.hostname !== \'www.bandlab.com\'', 'false'],
];

const page = `<!doctype html><meta charset="utf-8"><title>Made-up BandLab</title>
<body style="font: 16px/1.6 system-ui; max-width: 640px; margin: 48px auto; padding: 0 16px">
<h1>Made-up BandLab</h1>
<p><button id="bookmark">Press the bookmark</button> <label>with <input id="count" type="number" value="12" min="1" max="500" style="width: 5em"> songs</label></p>
<p>What BandLab answers from now on: <select id="trouble">
<option value="">Everything is fine</option><option value="0">No internet</option><option value="401">401, not signed in</option><option value="403">403, no access</option><option value="404">404, not found</option>
<option value="429:10">429, wait 10 seconds</option><option value="429:3600">429, wait an hour</option><option value="503">503, out of order</option></select>
<label>for <select id="song"><option value="">all songs</option><option value="2">song 2 only</option></select></label></p>
<script type="module">
import { openPanel } from '${STUDIO}exporter/panel.js';
const get = (id) => document.getElementById(id);
const answers = (url, init) => {
  const [status, after] = get('trouble').value.split(':');
  const only = get('song').value;
  const isMeant = status && (!only || new RegExp('made-up-' + only + '(?!\\\\d)').test(url));
  if (isMeant && status === '0') return Promise.reject(new TypeError('No internet'));
  if (isMeant) return Promise.resolve(new Response(null, { status: Number(status), headers: after ? { 'Retry-After': after } : {} }));
  return fetch(url.replace('https://cdn.test', '/files'), init);
};
// The window learns from this address whose songs to list.
get('bookmark').onclick = async () => { await fetch('/api/v1.3/users/made-up-me/songs?count=' + get('count').value); openPanel(window, {
  openlab: '${STUDIO}', base: '${BANDLAB}/api/v1.3', fetch: answers, getHeaders: async () => ({}),
}); };
</script>`;

const pretend: Plugin = {
  name: 'made-up-bandlab',
  enforce: 'pre',
  transform(code, id) {
    const swap = SWAPS.find(([file]) => id.split('?')[0]!.endsWith(file));
    if (!swap) return null;
    if (code.split(swap[1]).length !== 2) throw new Error(`${swap[0]} no longer has: ${swap[1]}`);
    return code.replace(swap[1], () => swap[2]);
  },
  configureServer(server) {
    const polls = new Map<string, number>();
    let count = 12;
    const site = createServer((req, res) => {
      const { pathname: path, searchParams } = new URL(req.url!, BANDLAB);
      if (path === '/') { res.writeHead(302, { Location: '/library' }); res.end(); return; }
      if (path.startsWith('/library')) { res.setHeader('Content-Type', 'text/html'); res.end(page); return; }
      if (/\/songs(\/|$)/.test(path)) {
        count = Number(searchParams.get('count')) || count;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(madeUpSongs(path, searchParams, count)));
        return;
      }
      const before = polls.get(path) ?? 0;
      if (req.method === 'GET') polls.set(path, before + 1);
      const answer = madeUpAnswer(path, req.method!, before, 8);
      res.writeHead(answer.status, { 'Content-Type': answer.headers.get('Content-Type') ?? 'application/octet-stream' });
      void answer.arrayBuffer().then((bytes) => res.end(new Uint8Array(bytes)));
    }).listen(PORT + 1, 'localhost', () => console.log(`\n  Made-up BandLab: ${BANDLAB}\n`));
    server.httpServer?.once('close', () => site.close());
  },
};

export default { ...base, plugins: [pretend, ...base.plugins!], server: { host: 'localhost', port: PORT, strictPort: true } };
