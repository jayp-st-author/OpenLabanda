/** The way to Splice, with a pretend Splice: whom it lets through, what it asks, and that nothing leaks. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addressIn, splice } from '../doorman/api/splice.ts';

const HOME = 'https://studio.test';
const ID = 'c0ffee00-1111-4222-8333-444455556666';
const SECRET = 'token-nobody-may-see';
type Made = { result?: unknown; error?: unknown };
/** What the pretend Splice does. */
let does: { stream: boolean; status: Record<string, number>; tool(name: string, args: unknown): Made; file(url: string): Response; oauth(url: string, body: string): Response };
let asked: { url: string; body: string; headers: Headers }[];
const world = { fetch: (async (to: string, init: RequestInit = {}) => {
  const url = String(to), body = String(init.body ?? ''), headers = new Headers(init.headers);
  asked.push({ url, body, headers });
  if (url.includes('/oauth/')) return does.oauth(url, body);
  if (url !== 'https://mcp.splice.com/mcp') return does.file(url);
  const { id, method, params } = JSON.parse(body);
  if (does.status[method]) return new Response(`upstream says ${SECRET}`, { status: does.status[method] });
  if (method !== 'initialize' && (headers.get('mcp-session-id') !== 'session-1' || headers.get('mcp-protocol-version') !== '2025-03-26')) return new Response('no session', { status: 400 });
  if (!id) return new Response(null, { status: 202 });
  const message = { jsonrpc: '2.0', id, ...(method === 'initialize' ? { result: { protocolVersion: '2025-03-26' } } : does.tool(params.name, params.arguments)) };
  const extra: Record<string, string> = method === 'initialize' ? { 'mcp-session-id': 'session-1' } : {};
  if (!does.stream) return Response.json(message, { headers: extra });
  // Cut in odd places, with something else before it, and never closed.
  const text = `: hello\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\nid: 7\r\ndata: ${JSON.stringify(message)}\r\n\r\n`;
  const pieces = text.match(/[^]{1,17}/g)!;
  return new Response(new ReadableStream({ start(c) { for (const p of pieces) c.enqueue(new TextEncoder().encode(p)); } }), { headers: { 'content-type': 'text/event-stream', ...extra } });
}) as typeof fetch };
const door = splice({ ALLOWED_ORIGINS: `${HOME}, http://localhost:5173` }, world);
const post = (about: unknown, headers: Record<string, string> = {}, method = 'POST') => door(new Request('https://doorman.test/api/splice', {
  method, headers: { origin: HOME, authorization: `Bearer ${SECRET}`, ...headers }, ...(method === 'POST' ? { body: typeof about === 'string' ? about : JSON.stringify(about) } : {}),
}));
const call = (tool = 'describe_a_sound', args: unknown = { query: 'rain' }) => post({ do: 'call', tool, args });
const get = () => post({ do: 'get', asset_uuid: ID });
const link = (url: string) => () => ({ result: { structuredContent: { download_url: url } } });
const FILE = `https://files.example.com/a/warm%20loop.wav?X-Amz-Signature=${SECRET}`;

const logs = ['log', 'warn', 'error', 'debug', 'info'] as const;
beforeEach(() => {
  asked = [];
  for (const l of logs) vi.spyOn(console, l).mockImplementation(() => {});
  does = {
    stream: false, status: {}, tool: () => ({ result: { content: [{ type: 'text', text: 'hi' }] } }),
    file: () => new Response('sound', { headers: { 'content-type': 'audio/wav', 'content-length': '5' } }), oauth: () => Response.json({}),
  };
});
afterEach(() => { for (const l of logs) expect(console[l]).not.toHaveBeenCalled(); vi.restoreAllMocks(); });
/** Refused with this status, in a sentence of our own. */
async function refused(got: Response, status: number, says?: string) {
  const text = await got.text();
  expect([got.status, text]).toEqual([status, expect.stringContaining(says ?? '"error"')]);
  expect(text).not.toMatch(/token-nobody|upstream|https?:/);
}

it('answers only the studio\'s own pages', async () => {
  expect((await post('', {}, 'OPTIONS')).status).toBe(204);
  const ok = await call();
  expect([ok.status, ok.headers.get('access-control-allow-origin'), ok.headers.get('cache-control')]).toEqual([200, HOME, 'no-store']);
  asked = [];
  for (const origin of ['https://evil.test', 'null', '']) {
    const got = await post({ do: 'call', tool: 'describe_a_sound', args: {} }, { origin });
    expect(got.headers.get('access-control-allow-origin')).toBeNull();
    await refused(got, 403);
  }
  expect(asked).toEqual([]);
});

it('registers only addresses of the studio itself', async () => {
  does.oauth = () => Response.json({ client_id: 'c1', client_secret: SECRET }, { status: 201 });
  const got = await post({ do: 'register', redirect: `${HOME}/splice.html` });
  expect(await got.json()).toEqual({ client: 'c1' });
  expect(JSON.parse(asked[0]!.body)).toMatchObject({ client_name: 'OpenLabanda.Studio', redirect_uris: [`${HOME}/splice.html`], token_endpoint_auth_method: 'none' });
  asked = [];
  for (const redirect of ['https://evil.test/splice.html', `${HOME}/other.html`, `${HOME}/splice.html?x`, `${HOME}@evil.test/splice.html`, null]) await refused(await post({ do: 'register', redirect }), 400);
  expect(asked).toEqual([]);
});

it('exchanges a code and a refresh token, and tells a sign-in that is over from trouble that passes', async () => {
  does.oauth = () => Response.json({ access_token: 'a', refresh_token: 'r', id_token: SECRET });
  expect(await (await post({ do: 'token', code: 'c', verifier: 'v', client: 'c1', redirect: `${HOME}/splice.html` })).json()).toEqual({ access: 'a', refresh: 'r' });
  expect(Object.fromEntries(new URLSearchParams(asked[0]!.body))).toEqual({ grant_type: 'authorization_code', code: 'c', code_verifier: 'v', client_id: 'c1', redirect_uri: `${HOME}/splice.html`, resource: 'https://mcp.splice.com/mcp' });
  await post({ do: 'token', refresh: 'r', client: 'c1' });
  expect(Object.fromEntries(new URLSearchParams(asked[1]!.body))).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'r' });
  await refused(await post({ do: 'token', code: 'c', verifier: 'v', client: 'c1', redirect: 'https://evil.test/splice.html' }), 400);
  does.oauth = () => Response.json({ error: 'invalid_grant', error_description: `upstream ${SECRET}` }, { status: 400 });
  await refused(await post({ do: 'token', refresh: 'r', client: 'c1' }), 401);
  does.oauth = () => new Response('upstream', { status: 503 });
  await refused(await post({ do: 'token', refresh: 'r', client: 'c1' }), 502);
});

it('calls the three free tools and nothing else', async () => {
  for (const stream of [false, true]) {
    does.stream = stream;
    does.tool = (name, args) => ({ result: { content: [], structuredContent: { name, args } } });
    for (const tool of ['describe_a_sound', 'find_similar_sounds', 'find_compatible_sounds']) {
      expect(await (await call(tool)).json()).toEqual({ content: [], structuredContent: { name: tool, args: { query: 'rain' } } });
    }
  }
  expect(asked.every((a) => a.headers.get('authorization') === `Bearer ${SECRET}`)).toBe(true);
  asked = [];
  for (const [tool, args] of [['download_asset', { asset_uuid: ID }], ['toString', {}], ['describe_a_sound', { query: 'x'.repeat(5000) }], ['describe_a_sound', []], ['describe_a_sound', null]] as const) await refused(await call(tool, args), 400);
  await refused(await post('x'.repeat(20_000)), 413);
  await refused(await post('{'), 400);
  await refused(await post({ do: 'get', asset_uuid: '../x' }), 400);
  await refused(await post({ do: 'call', tool: 'describe_a_sound', args: {} }, { authorization: '' }), 401);
  expect(asked).toEqual([]);
});

it('passes on that a sign-in is over or that it is too much, without Splice\'s own words', async () => {
  for (const method of ['initialize', 'tools/call']) {
    for (const [from, to] of [[401, 401], [429, 429], [403, 403], [500, 502], [302, 502]] as const) {
      does.status = { [method]: from };
      await refused(await call(), to);
      await refused(await get(), to);
    }
  }
  does.status = {};
  const error = (text: string) => { does.tool = () => ({ result: { isError: true, content: [{ type: 'text', text: `${text} upstream ${SECRET}` }] } }); };
  error('You have no credits left.');
  await refused(await get(), 402, 'no credits left');
  error('Limit of 100 downloads per day reached.');
  await refused(await get(), 429, '100 sounds a day');
  error('Boom.');
  await refused(await get(), 502);
  does.tool = () => ({ error: { code: -1, message: `upstream ${SECRET}` } });
  await refused(await call(), 502);
  does.tool = () => ({});
  await refused(await call(), 502, 'doesn\'t understand yet');
});

it('fetches the sound itself, without the token, and gives it back with its name', async () => {
  does.tool = link(FILE);
  const got = await get();
  expect([got.status, await got.text(), got.headers.get('content-type'), got.headers.get('content-disposition'), got.headers.get('access-control-expose-headers')])
    .toEqual([200, 'sound', 'audio/wav', 'attachment; filename*=UTF-8\'\'warm%20loop.wav', 'content-disposition']);
  expect([asked.at(-1)!.url, asked.at(-1)!.headers.get('authorization')]).toEqual([FILE, null]);
  expect(asked.filter((a) => a.body.includes('download_asset'))).toHaveLength(1);
  expect([...got.headers.values()].join()).not.toContain(SECRET);
});

it('goes only to ordinary https addresses, also after a redirect', async () => {
  for (const url of ['http://files.example.com/a.wav', 'https://127.0.0.1/a.wav', 'https://[::1]/a.wav', 'https://localhost/a.wav', 'https://x.internal/a.wav', 'https://files.example.com:8443/a.wav']) {
    does.tool = link(url);
    asked = [];
    await refused(await get(), 502);
    expect(asked.filter((a) => a.url !== 'https://mcp.splice.com/mcp')).toEqual([]);
  }
  does.tool = link(FILE);
  does.file = (url) => (url === FILE ? new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }) : new Response('inside'));
  await refused(await get(), 502);
});

it('takes no more than 100 MB, and no page in place of a sound', async () => {
  does.tool = link(FILE);
  does.file = () => new Response('x', { headers: { 'content-type': 'audio/wav', 'content-length': '100000001' } });
  await refused(await get(), 502, 'larger than 100 MB');
  // One that doesn't say how large it is breaks off.
  const piece = new Uint8Array(20_000_000);
  let sent = 0;
  does.file = () => new Response(new ReadableStream({ pull(c) { if (sent++ < 6) c.enqueue(piece); else c.close(); } }), { headers: { 'content-type': 'audio/wav' } });
  await expect((await get()).arrayBuffer()).rejects.toThrow();
  does.file = () => new Response(`upstream ${SECRET}`, { headers: { 'content-type': 'text/html' } });
  await refused(await get(), 502);
  // An address that ran out isn't a sign-in that ran out: the page would ask for the sound again.
  does.file = () => new Response('upstream', { status: 401 });
  await refused(await get(), 502);
});

it('finds the address in each form it may have', () => {
  const text = (t: string) => ({ content: [{ type: 'text', text: t }] });
  expect(addressIn({ structuredContent: { preview_url: 'https://a.example.com/p.mp3', data: { url: FILE } } })).toBe(FILE);
  expect(addressIn(text(JSON.stringify({ downloadUrl: FILE, page: 'https://splice.com/x' })))).toBe(FILE);
  expect(addressIn(text(`See https://splice.com/sounds/x. Download: [here](${FILE}).`))).toBe(FILE);
  expect(addressIn({ content: [{ type: 'resource_link', uri: FILE }] })).toBe(FILE);
  expect(addressIn(text('Nothing here.'))).toBeNull();
});
