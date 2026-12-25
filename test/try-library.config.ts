/**
 * To try bringing a whole library over by hand, with made-up songs and nothing but this computer:
 *
 *   npx vite --config test/try-library.config.ts
 *
 * Then open http://localhost:5312. That page stands in for bandlab.com. The studio is at http://localhost:5311, so they
 * are two sites, as in real life. Only this studio has the library switched on and takes the page for BandLab; a build
 * knows nothing of it.
 */
import { createServer } from 'node:http';
import type { Plugin } from 'vite';
import base from '../vite.config.ts';
import { madeUpAnswer } from './fixtures/made-up-bandlab.ts';

const PORT = 5311;
const STUDIO = `http://localhost:${PORT}/`;
const BANDLAB = `http://localhost:${PORT + 1}`;
const SWAPS: [file: string, from: string, to: string][] = [
  ['/src/ui/library.tsx', 'LIBRARY_READY: boolean = false', 'LIBRARY_READY: boolean = true'],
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
get('bookmark').onclick = () => openPanel(window, {
  openlab: '${STUDIO}', base: '${BANDLAB}/api', fetch: answers, getHeaders: async () => ({}),
  listSongs: () => Array.from({ length: Number(get('count').value) }, (_, i) => ({ revisionId: 'made-up-' + (i + 1), title: i % 10 === 4 ? 'A tune with a very long name '.repeat(8) + (i + 1) : i % 10 === 7 ? '' : 'Tune ' + (i + 1) })),
});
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
    const site = createServer((req, res) => {
      const path = req.url!.split('?')[0]!;
      if (path === '/') { res.setHeader('Content-Type', 'text/html'); res.end(page); return; }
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
