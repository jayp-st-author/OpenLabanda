/** What the doorman talks to, in memory: Google, the database and the bucket. And the doorman set up to use them. */
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { doorman, sign } from '../../doorman/api/index.ts';

type Json = Record<string, unknown>;
type Fetch = typeof fetch;
export const PROJECT = 'demo-openlabanda';
export const RULES = JSON.parse(readFileSync(new URL('../../firebase/database.rules.json', import.meta.url), 'utf8')) as { rules: Json };
const KEY = { id: 'test-key-id', key: 'test-key-that-stays-secret', region: 'eu-test-001' };

/** Like Backblaze: checks signature, time and signed length, keeps every version, and deletes only the version it is told. */
export class Bucket {
  readonly objects = new Map<string, { id: string; at: number; body: Uint8Array<ArrayBuffer> }[]>();
  /** Versions on one page of a list. Two, so that reading on is tried too. */
  page = 2;
  stored = 0;
  /** Something is wrong with it: sounds come back changed, or none are taken. */
  bad: 'changes' | 'refuses' | null = null;
  downloaded = 0;
  readonly asked: string[] = [];
  constructor(private readonly now: () => number = Date.now, private readonly region = KEY.region) {}
  /** What is in it now, all versions together. */
  get bytes(): number { return [...this.objects.values()].flat().reduce((sum, v) => sum + v.body.length, 0); }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const q = Object.fromEntries(url.searchParams);
    const cors = { 'access-control-allow-origin': '*' };
    const no = (status: number, why: string) => new Response(why, { status, headers: cors });
    const time = q['X-Amz-Date'] ?? '';
    const at = Date.parse(time.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z'));
    if (!(this.now() < at + Number(q['X-Amz-Expires']) * 1000 && at <= this.now() + 60_000)) return no(403, 'Request has expired');
    const body = request.method === 'PUT' ? new Uint8Array(await request.arrayBuffer()) : new Uint8Array();
    const plain = new URL(url);
    for (const k of Object.keys(q)) if (k.startsWith('X-Amz-')) plain.searchParams.delete(k);
    // The length is the one that really came, whatever the sender said.
    const signed = (q['X-Amz-SignedHeaders'] ?? '').split(';').filter((k) => k !== 'host').map((k) => [k, k === 'content-length' ? String(body.length) : request.headers.get(k) ?? '']);
    const right = new URL(sign(request.method, plain, Object.fromEntries(signed), Number(q['X-Amz-Expires']), { ...KEY, region: this.region }, at));
    if (right.searchParams.get('X-Amz-Signature') !== q['X-Amz-Signature']) return no(403, 'SignatureDoesNotMatch');

    const [, bucket, ...rest] = url.pathname.split('/');
    if (bucket !== 'sounds') return no(404, 'NoSuchBucket');
    const key = rest.join('/');
    this.asked.push(`${request.method} ${key}`);
    if (request.method === 'PUT') {
      if (this.bad === 'refuses') return no(503, 'SlowDown');
      const id = `4_z${randomUUID()}`;
      this.objects.set(key, [{ id, at: this.now(), body }, ...this.objects.get(key) ?? []]);
      this.stored += body.length;
      return new Response(null, { headers: { ...cors, 'x-amz-version-id': id } });
    }
    if (request.method === 'DELETE') {
      // Without a version Backblaze would only hide the file, and it would go on taking room.
      if (!q.versionId) return no(400, 'A version is needed');
      const left = (this.objects.get(key) ?? []).filter((v) => v.id !== q.versionId);
      if (left.length) this.objects.set(key, left); else this.objects.delete(key);
      return new Response(null, { status: 204 });
    }
    if (!key && 'versions' in q) {
      const all = [...this.objects].filter(([k]) => k.startsWith(q.prefix ?? '')).sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([k, list]) => list.map((v) => ({ k, ...v })));
      const from = q['key-marker'] ? all.findIndex((v) => v.k === q['key-marker'] && v.id === q['version-id-marker']) + 1 : 0;
      const page = all.slice(from, from + this.page);
      const more = all.length > from + this.page;
      const last = page.at(-1);
      return new Response(`<?xml version="1.0"?><ListVersionsResult>${page.map((v) => `<Version><ETag>x</ETag><Key>${v.k}</Key><LastModified>${new Date(v.at).toISOString()}</LastModified><Size>${v.body.length}</Size><VersionId>${v.id}</VersionId></Version>`).join('')}<IsTruncated>${more}</IsTruncated>${more ? `<NextKeyMarker>${last!.k}</NextKeyMarker><NextVersionIdMarker>${last!.id}</NextVersionIdMarker>` : ''}</ListVersionsResult>`);
    }
    const found = this.objects.get(key)?.find((v) => !q.versionId || v.id === q.versionId);
    if (!found) return no(404, 'NoSuchKey');
    this.downloaded += found.body.length;
    return new Response(this.bad === 'changes' ? found.body.map((x, i) => (i ? x : x ^ 1)) : found.body, { headers: cors });
  }
}

/** The part of the Realtime Database's REST interface that the doorman uses. */
export class Database {
  root: Json = {};
  rules: unknown = RULES;
  constructor(private readonly now: () => number = Date.now) {}
  at(path: string): unknown { return path.split('/').filter(Boolean).reduce<unknown>((x, k) => (x as Json | undefined)?.[k], this.root) ?? null; }
  private put(path: string, value: unknown): void {
    const clean = (x: unknown): unknown => {
      if (typeof x !== 'object' || x === null) return x ?? undefined;
      if ('.sv' in x) return this.now();
      if (Array.isArray(x)) return x.length ? x.map(clean) : undefined;
      const all = Object.entries(x).map(([k, v]) => { if (/[.#$/[\]]/.test(k) || !k) throw new Error(`Bad key ${k}`); return [k, clean(v)]; }).filter(([, v]) => v !== undefined);
      return all.length ? Object.fromEntries(all) as Json : undefined;
    };
    const set = (x: Json | undefined, [k, ...rest]: string[]): Json | undefined => {
      const { [k!]: old, ...others } = x ?? {};
      const next = rest.length ? set(old as Json | undefined, rest) : clean(value);
      const all = next === undefined ? others : { ...others, [k!]: next };
      return Object.keys(all).length ? all : undefined;
    };
    this.root = set(this.root, path.split('/').filter(Boolean)) ?? {};
  }
  async handle(request: Request): Promise<Response> {
    if (request.headers.get('authorization') !== 'Bearer owner') return Response.json({ error: 'Permission denied' }, { status: 401 });
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname).replace(/\.json$/, '');
    if (path === '/.settings/rules') return Response.json(this.rules);
    const value = this.at(path);
    const etag = createHash('sha256').update(JSON.stringify(value)).digest('base64');
    const reply = (x: unknown, status = 200) => Response.json(x, { status, headers: { etag } });
    if (request.method === 'GET') {
      if (url.searchParams.get('shallow') === 'true') return reply(value && Object.fromEntries(Object.keys(value).map((k) => [k, true])));
      const by = url.searchParams.get('orderBy');
      if (!by) return reply(value);
      if (by === '"$key"') {
        const [from, to] = ['startAt', 'endAt'].map((x) => (url.searchParams.has(x) ? JSON.parse(url.searchParams.get(x)!) as string : null));
        const cmp = (a: string, b: string) => (/^\d+$/.test(a) && /^\d+$/.test(b) ? Number(a) - Number(b) : a < b ? -1 : a > b ? 1 : 0);
        return reply(Object.fromEntries(Object.entries(value ?? {}).filter(([k]) => (from == null || cmp(k, from) >= 0) && (to == null || cmp(k, to) <= 0))));
      }
      const index = (RULES.rules[path.slice(1)] as { '.indexOn'?: string[] } | undefined)?.['.indexOn'];
      if (!index?.includes(JSON.parse(by) as string)) return Response.json({ error: 'Index not defined' }, { status: 400 });
      const wanted = JSON.parse(url.searchParams.get('equalTo')!) as unknown;
      return reply(Object.fromEntries(Object.entries(value ?? {}).filter(([, x]) => (x as Json)[JSON.parse(by) as string] === wanted)));
    }
    const body = request.method === 'DELETE' ? null : await request.json() as unknown;
    const condition = request.headers.get('if-match');
    if (condition && condition !== createHash('sha256').update(JSON.stringify(this.at(path))).digest('base64')) {
      return Response.json(this.at(path), { status: 412, headers: { etag: createHash('sha256').update(JSON.stringify(this.at(path))).digest('base64') } });
    }
    if (request.method === 'PATCH') for (const [k, v] of Object.entries(body as Json)) this.put(`${path}/${k}`, v);
    else this.put(path, body);
    return reply(body);
  }
}

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
export const SECRETS = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: PROJECT, client_email: 'doorman@demo.test', private_key: privateKey }), B2_KEY_ID: KEY.id, B2_KEY: KEY.key };
export const settings = (change: Record<string, string> = {}): Record<string, string> => ({
  ...SECRETS, FIREBASE_DATABASE_URL: 'http://database.test', B2_BUCKET: 'sounds', B2_ENDPOINT: 's3.eu-test-001.bucket.test', OWNER_EMAIL: 'Olga@Example.test', ALLOWED_ORIGINS: 'http://localhost:5181, https://studio.test/app/',
  ACCEPT_TEST_TOKENS: 'yes', ...change,
});

export interface Who { uid: string; mail: string; verified?: boolean }
export const claimsOf = ({ uid, mail, verified = true }: Who, now = Date.now()) => {
  const at = Math.floor(now / 1000);
  return { iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid, iat: at, auth_time: at, exp: at + 3600, email: mail, email_verified: verified, firebase: { sign_in_provider: 'password', identities: {} } };
};
export const encode = (x: unknown): string => Buffer.from(JSON.stringify(x)).toString('base64url');
/** A token as the emulator makes it: without a signature. */
export const tokenOf = (who: Who, change: Json = {}, now?: number): string => `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ ...claimsOf(who, now), ...change })}.`;

export const jsonOf = async (r: Response): Promise<{ status: number; body: any }> => ({ status: r.status, body: await r.json() });
/** Sends requests to where they belong; anything else is an error, so no test ever leaves this computer. */
export const network = ({ database, bucket, accounts }: { database: (r: Request) => Promise<Response>; bucket: (r: Request) => Promise<Response>; accounts?: (r: Request) => Promise<Response> }): Fetch => (async (to: string | URL | Request, init?: RequestInit) => {
  const request = new Request(to, init);
  const { host } = new URL(request.url);
  if (host === 'oauth2.googleapis.com') {
    const [, claims] = new URLSearchParams(await request.text()).get('assertion')!.split('.');
    if (!JSON.parse(Buffer.from(claims!, 'base64url').toString()).scope.includes('firebase.database')) return new Response('', { status: 400 });
    return Response.json({ access_token: 'owner', expires_in: 3600 });
  }
  if (host === 'identitytoolkit.googleapis.com' && accounts) return accounts(request);
  if (host === 'database.test' || host === process.env.FIREBASE_DATABASE_EMULATOR_HOST) return database(request);
  if (host.endsWith('bucket.test') || host.startsWith('127.0.0.1')) return bucket(request);
  throw new Error(`Nothing may go to ${host}`);
}) as Fetch;

/** `ask(who, what)` as the browser does it, through the doorman's front door. */
export const asker = (door: (r: Request) => Promise<Response>) => (who: Who | string | null, body: Json, headers: Record<string, string> = {}) => door(new Request('http://doorman.test/api', {
  method: 'POST', body: JSON.stringify(body), headers: { ...(who ? { authorization: `Bearer ${typeof who === 'string' ? who : tokenOf(who)}` } : {}), ...headers },
})).then(jsonOf);

export const listen = async (handle: (r: Request) => Promise<Response>): Promise<{ url: string; close(): void }> => {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const got = await handle(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));
    res.writeHead(got.status, Object.fromEntries(got.headers));
    res.end(Buffer.from(await got.arrayBuffer()));
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => { server.close(); server.closeAllConnections(); } };
};

/** Doorman, database and bucket, with a clock that can be moved. */
export function studio({ env, part, total, day, own }: { env?: Record<string, string>; part?: number; total?: number; day?: number; own?: number } = {}) {
  const clock = { ahead: 0 };
  const now = () => Date.now() + clock.ahead;
  const database = new Database(now);
  const bucket = new Bucket(now);
  /** Whose sign-ins were deleted at Google. */
  const ended: string[] = [];
  const accounts = async (r: Request) => {
    const { localId } = await r.json() as { localId: string };
    if (r.url !== `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:delete` || r.headers.get('authorization') !== 'Bearer owner') return Response.json({}, { status: 403 });
    if (ended.includes(localId)) return Response.json({ error: { message: 'USER_NOT_FOUND' } }, { status: 400 });
    ended.push(localId);
    return Response.json({});
  };
  const net = network({ database: (r) => database.handle(r), bucket: (r) => bucket.handle(r), accounts });
  const door = doorman(settings(env), { fetch: net, now, ...(part ? { part } : {}), ...(total ? { total } : {}), ...(day ? { day } : {}), ...(own ? { own } : {}) });
  const ask = asker(door);
  return { clock, now, ended, database, bucket, net, door, ask: (who: Who | string | null, body: Json) => ask(who && typeof who === 'object' ? tokenOf(who, {}, now()) : who, body) };
}
