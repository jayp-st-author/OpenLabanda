/**
 * The way to Splice's own server for people who have an account there. Splice answers no web page directly, so the
 * studio asks here and this asks Splice, with the token that the person's browser sends along each time.
 *
 *   POST { do: 'call', tool, args }  with  Authorization: Bearer <the person's Splice token>
 *
 * It keeps nothing and writes nothing into the log: no tokens, no addresses, no answers. It needs no keys of ours. Like
 * index.ts it is one file without imports, because Vercel makes a function of every file in api/.
 */
type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;

const MCP = 'https://mcp.splice.com/mcp';
const TOKEN = 'https://mcp.splice.com/oauth/token';
const REGISTER = 'https://mcp.splice.com/oauth/register';
const VERSION = '2025-06-18';
/** Free ones only. What spends a credit has a request of its own, `get`. */
const TOOLS = ['describe_a_sound', 'find_similar_sounds', 'find_compatible_sounds'];
/** Bytes of one sound. */
const LARGEST = 100_000_000;
/** Characters of a request to here, and of an answer from Splice that isn't a sound. */
const ASKED = 12_000;
const ANSWER = 2_000_000;
const SECOND = 1000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Its text is for the person who asked. Any other error may hold a token or an address, so nobody gets to see it.
 * Below 500 it is certain that no credit was spent.
 */
class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const BAD = () => new Refusal(400, 'This request can\'t be read.');
const DOWN = () => new Refusal(502, 'Splice doesn\'t answer right now. Try again in a moment.');
const ODD = () => new Refusal(502, 'Splice answered in a way this version doesn\'t understand yet.');
const OUT = () => new Refusal(401, 'Splice signed you out. Sign in again.');
const BUSY = () => new Refusal(429, 'Splice wants fewer requests at a time. Try again in a minute.');

const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
function text(x: unknown, most: number): string {
  if (typeof x !== 'string' || !x || x.length > most || /[^\x21-\x7e]/.test(x)) throw BAD();
  return x;
}
function parsed(x: string): unknown { try { return JSON.parse(x); } catch { return undefined; } }

/** A request to one of the addresses above. An error of the network can quote what was sent, so it goes no further. */
async function send(world: World, to: string, init: RequestInit, ms: number): Promise<Response> {
  try { return await world.fetch(to, { ...init, redirect: 'manual', signal: AbortSignal.timeout(ms) }); } catch { throw DOWN(); }
}

/** The text of an answer, piece by piece, for as long as `more` wants it. */
async function readText(from: Response, more: (all: string) => boolean = () => true): Promise<string> {
  const reader = from.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let all = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      all += decoder.decode(value, { stream: !done });
      if (all.length > ANSWER) throw ODD();
      if (done || !more(all)) return all;
    }
  } catch (e) { throw e instanceof Refusal ? e : DOWN(); } finally { reader.cancel().catch(() => {}); }
}

// --- Splice's tools ----------------------------------------------------------------------------

function fine(got: Response): Response {
  if (got.ok) return got;
  got.body?.cancel().catch(() => {});
  if (got.status === 401) throw OUT();
  if (got.status === 403) throw new Refusal(403, 'Splice doesn\'t allow this for your account.');
  throw got.status === 429 ? BUSY() : DOWN();
}

/** The answer to request `id`: the body itself, or one event in a stream that may bring others before it. */
async function answerTo(id: number, got: Response): Promise<Json> {
  const find = (x: unknown): Json | undefined => (Array.isArray(x) ? x : [x]).find((m) => isObject(m) && m.id === id && ('result' in m || 'error' in m)) as Json | undefined;
  let found: Json | undefined;
  if (/^text\/event-stream/i.test(got.headers.get('content-type') ?? '')) {
    const look = (all: string, over: boolean) => {
      const events = all.replace(/\r\n?/g, '\n').split('\n\n');
      // The last one may still be on its way.
      for (const event of over ? events : events.slice(0, -1)) {
        found ??= find(parsed(event.split('\n').flatMap((l) => (l.startsWith('data:') ? [l.slice(5)] : [])).join('\n')));
      }
      return !found;
    };
    look(await readText(got, (all) => look(all, false)), true);
  } else found = find(parsed(await readText(got)));
  if (!found) throw ODD();
  return found;
}

const wordsIn = (result: Json): string => (Array.isArray(result.content) ? result.content : []).map((x) => (isObject(x) && typeof x.text === 'string' ? x.text : '')).join('\n');
/** Splice says in words why something didn't work. Which words is assumed. They only choose one of our own sentences. */
function whyNot(words: string, otherwise: Refusal): Refusal {
  if (/\b(per day|a day|daily|24 hours)\b/i.test(words)) return new Refusal(429, 'Splice hands out at most 100 sounds a day, and you have reached that. Try again tomorrow.');
  if (/rate.?limit|too many requests/i.test(words)) return BUSY();
  if (/\b(no|not enough|insufficient|out of|0|needs?|requires?|without)\b.{0,40}\b(credits?|plan|subscription)\b|\b(upgrade|subscribe)\b/i.test(words)) {
    return new Refusal(402, 'Your Splice plan has no credits left, or doesn\'t include getting sounds.');
  }
  return otherwise;
}

/** One tool, in a session of its own, as the protocol wants it. */
// ponytail: the session is left to run out at Splice, and each call begins a new one. Keep its id in the browser should that be too slow.
async function useTool(world: World, token: string, tool: string, args: Json): Promise<Json> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const post = async (message: Json, ms: number) => fine(await send(world, MCP, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...message }) }, ms));
  const first = await post({ id: 1, method: 'initialize', params: { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'OpenLabanda.Studio', version: '1' } } }, 15 * SECOND);
  const session = first.headers.get('mcp-session-id');
  const { result: hello } = await answerTo(1, first);
  if (!isObject(hello)) throw ODD();
  if (session) headers['mcp-session-id'] = session;
  headers['mcp-protocol-version'] = typeof hello.protocolVersion === 'string' && /^[\w.-]{1,40}$/.test(hello.protocolVersion) ? hello.protocolVersion : VERSION;
  (await post({ method: 'notifications/initialized' }, 15 * SECOND)).body?.cancel().catch(() => {});
  const { result, error } = await answerTo(2, await post({ id: 2, method: 'tools/call', params: { name: tool, arguments: args } }, 45 * SECOND));
  const no = () => new Refusal(502, 'Splice couldn\'t do this.');
  if (isObject(error)) throw whyNot(String(error.message), no());
  if (!isObject(result)) throw ODD();
  if (result.isError) throw whyNot(wordsIn(result), no());
  return result;
}

// --- Getting a sound ---------------------------------------------------------------------------

/**
 * Where the sound is, in the answer of `download_asset`. ASSUMED, because nobody has seen one yet: an address under a
 * name such as `download_url`, in the structured part, in JSON in the text, as a link, or plainly in the text.
 */
export function addressIn(result: Json): string | null {
  const found: { name: string; url: string }[] = [];
  const walk = (x: unknown, name: string): void => {
    if (typeof x === 'string') {
      const inside = /^\s*[[{]/.test(x) ? parsed(x) : undefined;
      if (inside !== undefined) walk(inside, name);
      else for (const [url] of x.matchAll(/https?:\/\/[^\s"'<>()[\]`]+/g)) found.push({ name, url: url.replace(/[.,;]+$/, '') });
    } else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, Array.isArray(x) ? name : k);
  };
  walk(result.structuredContent, '');
  walk(result.content, '');
  const sure = ({ name, url }: { name: string; url: string }) => (/download|presign|signed/i.test(name) ? 2 : 0) + (/[?&](x-amz-|signature|expires|token)/i.test(url) ? 1 : 0);
  // Its own pages, pictures and previews may be named beside it.
  return found.filter(({ name, url }) => !/^https?:\/\/(www\.)?splice\.com\//i.test(url) && !/preview|image|cover|wave|page/i.test(name))
    .sort((a, b) => sure(b) - sure(a))[0]?.url ?? null;
}
const FAILED = () => new Refusal(502, 'The sound couldn\'t be fetched from Splice.');
/** Only an ordinary place on the internet, never one inside a network. */
function safe(address: string, base?: string): URL {
  let to: URL;
  try { to = new URL(address, base); } catch { throw FAILED(); }
  if (to.protocol !== 'https:' || to.port || to.username || to.password || !/^([\w-]+\.)+[a-z]{2,}$/i.test(to.hostname) || /\.(local|internal|localhost)$/i.test(to.hostname)) throw FAILED();
  return to;
}
function nameOf(got: Response, from: URL): string {
  const said = got.headers.get('content-disposition') ?? '';
  const raw = /filename\*=(?:UTF-8)?''([^;]+)/i.exec(said)?.[1] ?? /filename="?([^";]+)/i.exec(said)?.[1] ?? from.pathname;
  let name = raw;
  try { name = decodeURIComponent(raw); } catch { /* It has a % of its own. */ }
  return name.split(/[/\\]/).at(-1)!.replace(/[\x00-\x1f\x7f]/g, '').slice(-150).replace(/\p{Surrogate}/gu, '') || 'sound';
}

async function fetchSound(world: World, address: string): Promise<{ body: ReadableStream<Uint8Array>; headers: Record<string, string> }> {
  let at = safe(address), got: Response;
  for (let hops = 0; ; hops++) {
    // Without the token: this isn't Splice's own server any more. The time is for the whole sound.
    got = await send(world, at.href, {}, 240 * SECOND);
    const next = got.status >= 300 && got.status < 400 ? got.headers.get('location') : null;
    if (!next) break;
    got.body?.cancel().catch(() => {});
    if (hops === 3) throw FAILED();
    at = safe(next, at.href);
  }
  const said = (got.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  const size = got.headers.get('content-encoding') ? 0 : Number(got.headers.get('content-length') ?? 0);
  const large = size > LARGEST;
  if (!got.ok || !got.body || large || /^text\/|json|xml|html/.test(said)) {
    got.body?.cancel().catch(() => {});
    throw large ? new Refusal(502, 'This sound is larger than 100 MB, which is too large for the studio.') : FAILED();
  }
  let bytes = 0;
  const body = got.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    // Nothing of what went wrong is told: the browser only sees that it broke off.
    transform(piece, to) { bytes += piece.length; if (bytes > LARGEST) to.error(new Error('Too large.')); else to.enqueue(piece); },
  }));
  return {
    body,
    headers: {
      'content-type': /^(audio|video)\/[\w.+-]+$/.test(said) ? said : 'application/octet-stream', 'x-content-type-options': 'nosniff',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(nameOf(got, at)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      ...(size ? { 'content-length': String(size) } : {}),
    },
  };
}

// --- Signing in --------------------------------------------------------------------------------

async function register(world: World, ask: Json, origins: string[]): Promise<Json> {
  // Whoever could name another address would be sent the codes of people who trust this studio.
  const redirect = origins.map((x) => `${x}/splice.html`).find((x) => x === ask.redirect);
  if (!redirect) throw new Refusal(400, 'Signing in to Splice isn\'t set up for this address.');
  const got = await send(world, REGISTER, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    client_name: 'OpenLabanda.Studio', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
  }) }, 15 * SECOND);
  const made = parsed(await readText(got));
  if (!got.ok) throw got.status === 429 ? BUSY() : DOWN();
  if (!isObject(made) || typeof made.client_id !== 'string') throw ODD();
  return { client: made.client_id };
}

async function token(world: World, ask: Json, origins: string[]): Promise<Json> {
  const form = new URLSearchParams({ client_id: text(ask.client, 500), resource: MCP });
  if (ask.refresh !== undefined) { form.set('grant_type', 'refresh_token'); form.set('refresh_token', text(ask.refresh, 8000)); } else {
    if (!origins.some((x) => `${x}/splice.html` === ask.redirect)) throw BAD();
    form.set('grant_type', 'authorization_code');
    form.set('code', text(ask.code, 4000));
    form.set('code_verifier', text(ask.verifier, 128));
    form.set('redirect_uri', ask.redirect as string);
  }
  const got = await send(world, TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() }, 15 * SECOND);
  const made = parsed(await readText(got));
  if (!got.ok) {
    // Any other trouble passes, and must not cost anybody their sign-in.
    if (got.status === 401 || (got.status === 400 && isObject(made) && /^(invalid_grant|invalid_client|unauthorized_client)$/.test(String(made.error)))) throw OUT();
    throw got.status === 429 ? BUSY() : DOWN();
  }
  if (!isObject(made) || typeof made.access_token !== 'string') throw ODD();
  return { access: made.access_token, ...(typeof made.refresh_token === 'string' ? { refresh: made.refresh_token } : {}) };
}

// --- The door ----------------------------------------------------------------------------------

interface World { fetch: typeof fetch }
/** `world` is what a test puts in place of the network. */
export function splice(env: Env, world: World = { fetch: (...a) => fetch(...a) }): (request: Request) => Promise<Response> {
  const origins = (env.ALLOWED_ORIGINS ?? '').split(/[\s,]+/).filter(Boolean).flatMap((x) => { try { return [new URL(x).origin]; } catch { return []; } });
  return async (request) => {
    const origin = request.headers.get('origin');
    const allowed = !!origin && origins.includes(origin);
    const headers: Record<string, string> = {
      vary: 'origin', 'cache-control': 'no-store', ...(allowed ? {
        'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST',
        'access-control-expose-headers': 'content-disposition', 'access-control-max-age': '7200',
      } : {}),
    };
    const reply = (status: number, body?: unknown) => (body === undefined ? new Response(null, { status, headers }) : Response.json(body, { status, headers }));
    // Nobody signs in to our own studio here, so unlike index.ts this also turns away whoever doesn't say where they come from.
    if (!allowed) return reply(403, { error: 'This page may not use this way to Splice.' });
    if (request.method === 'OPTIONS') return reply(204);
    if (request.method !== 'POST') return reply(405, { error: 'Only POST works here.' });
    try {
      const body = await request.text();
      if (body.length > ASKED) throw new Refusal(413, 'This is too much at once.');
      const ask = parsed(body);
      if (!isObject(ask)) throw BAD();
      if (ask.do === 'register') return reply(200, await register(world, ask, origins));
      if (ask.do === 'token') return reply(200, await token(world, ask, origins));
      if (ask.do !== 'call' && ask.do !== 'get') throw BAD();
      const access = /^Bearer ([\x21-\x7e]{1,8000})$/i.exec(request.headers.get('authorization') ?? '')?.[1];
      if (!access) throw OUT();
      if (ask.do === 'call') {
        if (!TOOLS.includes(ask.tool as string) || !isObject(ask.args) || JSON.stringify(ask.args).length > 4000) throw BAD();
        const { content, structuredContent } = await useTool(world, access, ask.tool as string, ask.args);
        return reply(200, { content, structuredContent });
      }
      if (typeof ask.asset_uuid !== 'string' || !UUID.test(ask.asset_uuid)) throw BAD();
      const result = await useTool(world, access, 'download_asset', { asset_uuid: ask.asset_uuid });
      const address = addressIn(result);
      if (!address) throw whyNot(wordsIn(result), ODD());
      const sound = await fetchSound(world, address);
      return new Response(sound.body, { headers: { ...headers, ...sound.headers } });
    } catch (e) {
      return e instanceof Refusal ? reply(e.status, { error: e.message }) : reply(500, { error: 'Something went wrong on the way to Splice. Try again in a moment.' });
    }
  };
}

let door: ReturnType<typeof splice> | undefined;
export default { fetch: (request: Request): Promise<Response> => (door ??= splice(process.env))(request) };
