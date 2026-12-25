/**
 * The doorman: the only program that knows the keys to the online studio. It runs as one Vercel function.
 *
 * The browser writes edits, messages, presence and versions into the database by itself; firebase/database.rules.json
 * says what it may. Everything that decides WHO may do that goes through here, and so do links to sound files.
 *
 *   POST { do: 'invite', ... }  with  Authorization: Bearer <Firebase ID token>
 *
 * All of it is in this one file, without imports of its own: Vercel makes a function of every file in api/.
 */
import { createHash, createHmac, createPublicKey, createSign, randomBytes, randomUUID, verify } from 'node:crypto';

type Env = Record<string, string | undefined>;
type Role = 'owner' | 'editor' | 'listener';
type Json = Record<string, unknown>;
interface Member { role: Role; name: string }
/** `gone`: it is being deleted. */
interface Song { title: string; owner: string; by: string; created: number; gone?: boolean }
interface Invite { song: string; title: string; role: Role; by: string; sender: string; mail?: string; opens?: boolean; until: number }
/** What a song knows of a sound. Its members may read this. */
interface Sound { file: string; bytes: number; ready: boolean }
/** A stored file, in one or more parts. `in`: the songs that use it. `gone`: nobody does, so it is on its way out. */
interface Stored { key: string; by: string; bytes: number; sha: string; type: string; packed: boolean; song: string; asset: string; in?: Record<string, true>; ready?: boolean; gone?: boolean; versions?: string[] }
/**
 * How full the bucket is. `used` counts what is settled. A file is in `open` as long as a link to send it may still work,
 * and until its objects are deleted when nobody wants it any more. It counts all that time, with every version that was
 * seen of it. `done`: it has arrived.
 */
interface Store { used?: number; open?: Record<string, { bytes: number; until: number; done?: boolean; gone?: boolean }> }
interface Person { id: string; mail: string; key: string; verified: boolean; pass: boolean; admin: boolean; name: string | null }
interface Account { project_id: string; client_email: string; private_key: string }
interface World { fetch: typeof fetch; now(): number; /** Bytes in one part of a file. */ part: number; /** Bytes in the whole bucket. */ total: number }

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long a link to send or get a sound works. */
const LINK = 10 * MINUTE;
/** The store only looks at the time when an upload begins, so a slow one may arrive this long after its link ran out. */
const LATE = 60 * MINUTE;
/** The real stop is Backblaze's own cap at 10 GB. What a link used twice leaves behind has to fit in between. */
const TOTAL = 9_500_000_000;
/** Small, because that is what each use of a link can add. */
const PART = 16_000_000;
/** What one request does at most to clear up: so many versions looked at, so many deleted, and for so long. */
const LOOK = 3000;
const CLEAR = 200;
const SPAN = 3000;
/** The app never sends a larger sound. */
const LARGEST = 1_000_000_000;
const SONGS = 100;
const INVITES = 50;
/** An empty object, whose name ends in the id that the database knows its bucket by. */
const MARK = 'studio/';
const RANK: Record<Role, number> = { listener: 0, editor: 1, owner: 2 };
const SETTINGS = ['FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_DATABASE_URL', 'B2_KEY_ID', 'B2_KEY', 'B2_BUCKET', 'B2_ENDPOINT', 'OWNER_EMAIL', 'ALLOWED_ORIGINS'];

/** Its text is for the person who asked. Any other error may hold a secret, so nobody gets to see it. */
class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const PRIVATE = () => new Refusal(403, 'This song is private.');

// --- Small things ----------------------------------------------------------------------------

const hash = (x: string): string => createHash('sha256').update(x).digest('hex');
const base64 = (x: unknown): string => Buffer.from(JSON.stringify(x)).toString('base64url');
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const PERSON = /^[\w-]{1,128}$/;
// Without the characters that can't be in a name in the database, and without the comma that stands for a point there.
const MAIL = /^[^\s@,#$[\]/\x00-\x1f\x7f]+@[^\s@,#$[\]/\x00-\x1f\x7f]+$/;
/** Names in the database can't have points. */
const keyOf = (x: string): string => x.replaceAll('.', ',');
const mailOf = (x: unknown): string => String(x ?? '').trim().toLowerCase();

function text(x: unknown, test: RegExp, what: string): string {
  if (typeof x !== 'string' || !test.test(x)) throw new Refusal(400, `This isn't a valid ${what}.`);
  return x;
}
const words = (x: unknown, most: number): string => (typeof x === 'string' ? x.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim().slice(0, most).trim() : '');

/** Signs a request to an S3 store into its address (AWS Signature Version 4). `headers` have to be sent exactly like that. */
export function sign(method: string, address: URL, headers: Record<string, string>, seconds: number, { id, key, region }: { id: string; key: string; region: string }, now: number): string {
  const time = new Date(now).toISOString().replace(/[-:]|\.\d+/g, '');
  const scope = `${time.slice(0, 8)}/${region}/s3/aws4_request`;
  const url = new URL(address);
  const all = Object.entries({ ...headers, host: url.host }).map(([k, v]) => [k.toLowerCase(), v.trim()] as const).sort(([a], [b]) => (a < b ? -1 : 1));
  const names = all.map(([k]) => k).join(';');
  const strict = (x: string) => encodeURIComponent(x).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const query = [...url.searchParams, ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'], ['X-Amz-Credential', `${id}/${scope}`], ['X-Amz-Date', time], ['X-Amz-Expires', String(seconds)], ['X-Amz-SignedHeaders', names]]
    .map(([k, v]) => `${strict(k!)}=${strict(v!)}`).sort().join('&');
  const request = [method, url.pathname, query, ...all.map(([k, v]) => `${k}:${v}`), '', names, 'UNSIGNED-PAYLOAD'].join('\n');
  const secret = [time.slice(0, 8), region, 's3', 'aws4_request'].reduce<string | Buffer>((k, x) => createHmac('sha256', k).update(x).digest(), `AWS4${key}`);
  const signature = createHmac('sha256', secret).update(['AWS4-HMAC-SHA256', time, scope, hash(request)].join('\n')).digest('hex');
  url.search = `${query}&X-Amz-Signature=${signature}`;
  return url.href;
}

export function doorman(env: Env, world: Partial<World> = {}): (request: Request) => Promise<Response> {
  const { fetch: ask, now, part: PART_SIZE, total: ROOM }: World = { fetch: (...a) => fetch(...a), now: Date.now, part: PART, total: TOTAL, ...world };
  const setting = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Refusal(500, `The online studio isn't set up yet: ${name} is missing.`);
    return value;
  };
  let account: Account | undefined;
  const service = (): Account => {
    if (account) return account;
    const wrong = () => new Refusal(500, 'The online studio isn\'t set up yet: FIREBASE_SERVICE_ACCOUNT has to be the whole content of the key file.');
    // The message of a JSON error quotes what it couldn't read, and that would be the key.
    let read: Account | null;
    try { read = JSON.parse(setting('FIREBASE_SERVICE_ACCOUNT')) as Account | null; } catch (e) { throw e instanceof Refusal ? e : wrong(); }
    if (!read?.project_id || !read.client_email || !read.private_key) throw wrong();
    return account = read;
  };

  // --- Who is asking ---------------------------------------------------------------------------

  let keys: { by: Record<string, string>; until: number; asked: number } | undefined;
  /** Google's public keys. A key that isn't known may be a new one, but forged tokens must not make this ask all the time. */
  async function googleKey(id: string): Promise<string | undefined> {
    if (!keys || keys.until <= now() || (!Object.hasOwn(keys.by, id) && now() - keys.asked > MINUTE)) {
      const got = await ask('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
      if (!got.ok) throw new Error(`Google's keys: ${got.status}`);
      const age = Number(/max-age=(\d+)/.exec(got.headers.get('cache-control') ?? '')?.[1] ?? 0);
      keys = { by: await got.json() as Record<string, string>, until: now() + age * 1000, asked: now() };
    }
    return Object.hasOwn(keys.by, id) ? keys.by[id] : undefined;
  }

  /** Only for the emulator, whose tokens anyone can write. Never on Vercel, whatever the settings say. */
  const testing = env.ACCEPT_TEST_TOKENS === 'yes' && !env.VERCEL && !process.env.VERCEL;

  async function tokenOf(request: Request): Promise<Json & { sub: string }> {
    const signIn = () => new Refusal(401, 'Sign in again.');
    const [head = '', body = '', signature = '', ...more] = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1]?.split('.') ?? [];
    let header: Json;
    let claims: Json;
    try { [header, claims] = [head, body].map((x) => JSON.parse(Buffer.from(x, 'base64url').toString())) as [Json, Json]; } catch { throw signIn(); }
    if (!header || !claims || typeof header !== 'object' || typeof claims !== 'object' || more.length) throw signIn();
    if (!(testing && header.alg === 'none')) {
      const key = header.alg === 'RS256' && typeof header.kid === 'string' ? await googleKey(header.kid) : undefined;
      if (!key || !verify('RSA-SHA256', Buffer.from(`${head}.${body}`), createPublicKey(key), Buffer.from(signature, 'base64url'))) throw signIn();
    }
    const project = service().project_id;
    // A minute, because no two clocks are the same.
    const past = (x: unknown) => typeof x === 'number' && x * 1000 <= now() + MINUTE;
    const good = claims.iss === `https://securetoken.google.com/${project}` && claims.aud === project && typeof claims.exp === 'number' && claims.exp * 1000 > now()
      && past(claims.iat) && past(claims.auth_time) && typeof claims.sub === 'string' && PERSON.test(claims.sub);
    if (!good) throw signIn();
    return claims as Json & { sub: string };
  }

  async function personOf(request: Request): Promise<Person> {
    const token = await tokenOf(request);
    const mail = mailOf(token.email);
    const me: Person = { id: token.sub, mail, key: keyOf(mail), verified: token.email_verified === true && MAIL.test(mail), pass: false, admin: false, name: null };
    if (!me.verified) return me;
    const [pass, known] = await Promise.all([read<{ admin?: boolean }>(`passes/${me.key}`), read<{ name?: string; mail?: string }>(`people/${me.id}`)]);
    const first = mail === mailOf(setting('OWNER_EMAIL'));
    if (first && !pass?.admin) await write({ [`passes/${me.key}`]: { admin: true, at: NOW } });
    // So that invitations to this address can be taken back when its owner is removed from a song.
    if (known?.name && known.mail !== mail) await write({ [`people/${me.id}/mail`]: mail });
    return { ...me, pass: first || !!pass, admin: first || pass?.admin === true, name: known?.name ?? null };
  }

  // --- The database ----------------------------------------------------------------------------

  let access: { token: string; until: number } | undefined;
  async function accessToken(): Promise<string> {
    if (access && access.until > now()) return access.token;
    const { client_email, private_key } = service();
    const at = Math.floor(now() / 1000);
    const claims = `${base64({ alg: 'RS256', typ: 'JWT' })}.${base64({
      iss: client_email, scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/firebase.database', aud: 'https://oauth2.googleapis.com/token', iat: at, exp: at + 3600,
    })}`;
    const assertion = `${claims}.${createSign('RSA-SHA256').update(claims).sign(private_key, 'base64url')}`;
    const got = await ask('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    if (!got.ok) throw new Error(`Google's access token: ${got.status}`);
    const { access_token, expires_in } = await got.json() as { access_token: string; expires_in: number };
    access = { token: access_token, until: now() + (expires_in - 60) * 1000 };
    return access_token;
  }
  /** The server's own time. */
  const NOW = { '.sv': 'timestamp' };

  async function database(method: string, path: string, { body, query = {}, headers = {} }: { body?: unknown; query?: Record<string, string>; headers?: Record<string, string> } = {}): Promise<Response> {
    const url = new URL(setting('FIREBASE_DATABASE_URL'));
    url.pathname = `/${path.split('/').map(encodeURIComponent).join('/')}.json`;
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const got = await ask(url, { method, headers: { authorization: `Bearer ${await accessToken()}`, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!got.ok && got.status !== 412) throw new Error(`Database, ${method} ${path.split('/')[0]}: ${got.status}`);
    return got;
  }
  const read = async <T>(path: string, query?: Record<string, string>): Promise<T | null> => (await database('GET', path, { query })).json() as Promise<T | null>;
  const find = async <T>(path: string, child: string, value: string) => Object.entries(await read<Record<string, T>>(path, { orderBy: JSON.stringify(child), equalTo: JSON.stringify(value) }) ?? {});
  /** Several places at once, all or nothing. */
  const write = async (values: Json): Promise<void> => { await database('PATCH', '', { body: values, query: { print: 'silent' } }); };

  /**
   * Changes one place, only if nobody else did in between; otherwise `to` is asked again with what is there now.
   * `to` gives the new value, null to delete it, or undefined to leave everything as it is. Tells whether something was changed.
   */
  async function change<T>(path: string, to: (old: T | null) => T | null | undefined | Promise<T | null | undefined>): Promise<boolean> {
    let got = await database('GET', path, { headers: { 'x-firebase-etag': 'true' } });
    for (let tries = 0; tries < 40; tries++) {
      const etag = got.headers.get('etag');
      const next = await to(await got.json() as T | null);
      if (next === undefined) return false;
      if (!etag) throw new Error('Database: no ETag');
      got = await database(next === null ? 'DELETE' : 'PUT', path, { headers: { 'if-match': etag }, ...(next === null ? {} : { body: next }) });
      if (got.ok) return true;
      // The answer has what is there now, but by the time many have asked at once that is old too.
      if (tries > 2) {
        await new Promise((done) => { setTimeout(done, Math.random() * 100); });
        got = await database('GET', path, { headers: { 'x-firebase-etag': 'true' } });
      }
    }
    throw new Refusal(503, 'Too much is going on at once. Try again.');
  }

  const roleIn = async (song: string, person: string) => (await read<Member>(`members/${song}/${person}`))?.role;
  /** Null also for a song that is being deleted. */
  const songAt = async (song: string): Promise<Song | null> => { const it = await read<Song>(`songs/${song}`); return it?.gone ? null : it; };
  const everyone: Role[] = ['owner', 'editor', 'listener'];
  /** The song someone asks about, once it is certain what they are in it now. */
  async function songOf(me: Person, ask: Json, roles: Role[]): Promise<string> {
    const song = text(ask.song, UUID, 'song');
    const role = me.pass ? await roleIn(song, me.id) : undefined;
    if (!role) throw PRIVATE();
    if (!roles.includes(role)) throw new Refusal(403, roles.length === 1 ? 'Only the owner of the song can do this.' : 'You can only listen to this song.');
    return song;
  }

  // --- The bucket ------------------------------------------------------------------------------

  function bucket(method: string, path: string, { query = {}, headers = {}, ms = MINUTE }: { query?: Record<string, string>; headers?: Record<string, string>; ms?: number } = {}): string {
    const end = setting('B2_ENDPOINT');
    const url = new URL(end.includes('://') ? end : `https://${end}`);
    url.pathname = `/${setting('B2_BUCKET')}${path && '/'}${path}`;
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    return sign(method, url, headers, ms / 1000, { id: setting('B2_KEY_ID'), key: setting('B2_KEY'), region: /^s3\.([\w-]+)\./.exec(url.host)?.[1] ?? 'us-east-1' }, now());
  }
  interface Version { key: string; id: string; bytes: number; at: number }
  const inStore = (method: string, path: string, query: Record<string, string>) => ask(bucket(method, path, { query }), { method, signal: AbortSignal.timeout(20_000) });
  /** One page of what is stored, the newest version of each object first. The store keeps them all until each is deleted by its id. */
  async function page(prefix: string, from: Record<string, string> = {}): Promise<{ list: Version[]; more: Record<string, string> | null }> {
    const got = await inStore('GET', '', { versions: '', prefix, 'max-keys': '1000', ...from });
    if (!got.ok) throw new Error(`Sounds, list: ${got.status}`);
    const xml = await got.text();
    const tag = (from: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(from)?.[1] ?? '';
    return {
      list: Array.from(xml.matchAll(/<(?:Version|DeleteMarker)>([\s\S]*?)<\/(?:Version|DeleteMarker)>/g), ([, one = '']) => ({ key: tag(one, 'Key'), id: tag(one, 'VersionId'), bytes: Number(tag(one, 'Size')), at: Date.parse(tag(one, 'LastModified')) })),
      more: tag(xml, 'IsTruncated') === 'true' ? { 'key-marker': tag(xml, 'NextKeyMarker'), 'version-id-marker': tag(xml, 'NextVersionIdMarker') } : null,
    };
  }
  async function versionsOf(file: string): Promise<Version[]> {
    const all: Version[] = [];
    for (let from: Record<string, string> | null = {}; from && all.length < LOOK;) {
      const { list, more }: Awaited<ReturnType<typeof page>> = await page(`${file}/`, from);
      all.push(...list);
      from = more;
    }
    return all;
  }
  /** Deletes as many as one request may, and returns the rest. */
  async function deleteVersions(list: Version[]): Promise<Version[]> {
    const end = now() + SPAN;
    let i = 0;
    const work = async () => {
      while (i < Math.min(list.length, CLEAR) && now() < end) {
        const { key, id } = list[i++]!;
        const got = await inStore('DELETE', key, { versionId: id });
        if (!got.ok && got.status !== 404) throw new Error(`Sounds, delete: ${got.status}`);
      }
    };
    await Promise.all(Array.from({ length: 10 }, work));
    return list.slice(i);
  }
  const sizeIn = (list: Version[]) => list.reduce((sum, v) => sum + v.bytes, 0);
  /** Deletes what is stored of a file, except for `keep`, and looks again. 0: nothing is left. Otherwise the bytes that still are, at least 1. */
  async function clear(file: string, keep: string[]): Promise<number> {
    let left: Version[] = [];
    for (let round = 0; round < 2; round++) {
      const list = (await versionsOf(file)).filter((v) => !keep.includes(v.id));
      if (!list.length) return 0;
      left = await deleteVersions(list);
      if (left.length) break;
    }
    return Math.max(1, sizeIn(left));
  }

  const partsOf = (bytes: number) => Math.ceil(bytes / PART_SIZE);
  const sizeOf = (bytes: number, part: number) => Math.min(PART_SIZE, bytes - part * PART_SIZE);
  /** For each part, the newest version that is whole. */
  const whole = (file: string, bytes: number, list: Version[]) => Array.from({ length: partsOf(bytes) }, (_, i) => list.find((v) => v.key === `${file}/${i}` && v.bytes === sizeOf(bytes, i))?.id);

  const without = <T>(all: Record<string, T> | undefined, key: string): Record<string, T> => { const { [key]: _, ...rest } = all ?? {}; return rest; };
  const taken = (s: Store | null) => (s?.used ?? 0) + Object.values(s?.open ?? {}).reduce((sum, x) => sum + x.bytes, 0);

  /** Nothing can arrive for this file any more. Settle it when it is whole; otherwise delete what there is of it. */
  async function settle(file: string): Promise<void> {
    const it = await read<Stored>(`files/${file}`);
    const good = !!it?.ready && !it.gone;
    if (!good) {
      // From here on nobody can go on with it, so what is deleted now isn't sent at the same time.
      let mine = false;
      await change<Store>('store', (s) => {
        const open = s?.open?.[file];
        mine = !!open && open.until + LATE < now();
        return mine && !open!.gone ? { ...s, open: { ...s!.open, [file]: { ...open!, gone: true } } } : undefined;
      });
      if (!mine) return;
    }
    // Whoever used a link again after the file was whole left versions that nobody gets to hear but that take room.
    const left = await clear(file, good ? it.versions! : []);
    if (left) {
      await change<Store>('store', (s) => (s?.open?.[file] ? { ...s, open: { ...s.open, [file]: { ...s.open[file], bytes: (good ? it.bytes : 0) + left } } } : undefined));
      return;
    }
    if (!good && it) {
      await change<Sound>(`sounds/${it.song}/${it.asset}`, (x) => (x?.file === file ? null : undefined));
      await write({ [`files/${file}`]: null });
    }
    await change<Store>('store', (s) => {
      const open = s?.open?.[file];
      // Nobody wants it any more since a moment ago, so it goes the next time.
      if (!open || (good && open.gone)) return undefined;
      return { ...s, used: (s!.used ?? 0) + (good ? it.bytes : 0), open: without(s!.open, file) };
    });
  }
  /** Uploads that broke off stay for a day, so that they can go on, unless room is `needed`. */
  async function sweep(most: number, needed = false): Promise<void> {
    const end = now() + 2 * SPAN;
    const due = Object.entries((await read<Store>('store'))?.open ?? {}).filter(([, x]) => x.until + LATE < (needed || x.done || x.gone ? now() : now() - DAY))
      .sort(([, a], [, b]) => a.until - b.until).slice(0, most);
    for (let i = 0; i < due.length && now() < end; i += 5) await Promise.all(due.slice(i, i + 5).map(([file]) => settle(file)));
  }
  /** Before the first song, while both are empty, database and bucket are told that they belong together. */
  const pair = () => change<string>('bucket', async (old) => {
    if (old || await read('files', { shallow: 'true' }) || (await page('')).list.length) return undefined;
    const id = randomUUID();
    const got = await inStore('PUT', `${MARK}${id}`, {});
    if (!got.ok) throw new Error(`Sounds, mark: ${got.status}`);
    return id;
  });
  /**
   * Deletes what arrived even later than `LATE`: objects that no file knows of, and versions of a finished one that aren't
   * the ones it was finished with. One page now and then, and the next time the one after it.
   */
  async function strays(): Promise<void> {
    interface Look { at: number; next?: Record<string, string> }
    let from: Look | null = null;
    if (!await change<Look>('look', (x) => { from = x; return x && x.at > now() - 10 * MINUTE ? undefined : { ...x, at: now() }; })) return;
    // With the wrong database every sound would look like a leftover.
    const id = await read<string>('bucket');
    if (!id || !(await inStore('HEAD', `${MARK}${id}`, {})).ok) throw new Error('Sounds: this bucket isn\'t marked as the one of this database, so nothing in it is cleared up');
    const { list, more } = await page('', (from as Look | null)?.next);
    const parts = list.filter((v) => /^[0-9a-f-]{36}\/\d+$/.test(v.key));
    const fileOf = (v: Version) => v.key.slice(0, 36);
    // Asked for after the list, and a file is written down before its first link is given out.
    const known = parts.length ? await read<Record<string, Stored>>('files', { orderBy: '"$key"', startAt: JSON.stringify(fileOf(parts[0]!)), endAt: JSON.stringify(fileOf(parts.at(-1)!)) }) ?? {} : {};
    const left = await deleteVersions(parts.filter((v) => {
      if (!Object.hasOwn(known, fileOf(v))) return v.at < now() - DAY;
      const { ready, gone, versions } = known[fileOf(v)]!;
      return !!ready && !gone && !!versions && !versions.includes(v.id) && v.at < now() - LATE;
    }));
    if (!left.length) await change<Look>('look', (x) => ({ at: x?.at ?? now(), ...(more ? { next: more } : {}) }));
  }
  /** Counts again what is there, because an earlier request may have ended halfway. */
  async function recount(): Promise<void> {
    await change<Store>('store', async (s) => {
      const open = { ...s?.open };
      let used = 0;
      // Read after the store: whoever adds or settles a file meanwhile changes the store, and then this starts over.
      for (const [file, { bytes, gone }] of Object.entries(await read<Record<string, Stored>>('files') ?? {})) {
        if (open[file]) continue;
        if (gone) open[file] = { bytes, until: 0, gone }; else used += bytes;
      }
      return used === (s?.used ?? 0) && Object.keys(open).length === Object.keys(s?.open ?? {}).length ? undefined : { used, open };
    });
  }

  /** What there really is of a file whose links still work. */
  const count = (file: string, bytes: number, done = false) => change<Store>('store', (s) => {
    const open = s?.open?.[file];
    return open && (open.bytes !== bytes || done) ? { ...s, open: { ...s!.open, [file]: { ...open, bytes, ...(done ? { done } : {}) } } } : undefined;
  });
  async function hold(file: string, bytes: number): Promise<void> {
    const add = () => change<Store>('store', (s) => (taken(s) + bytes > ROOM ? undefined : { ...s, open: { ...s?.open, [file]: { bytes, until: now() + LINK } } }));
    if (await add()) return;
    // Room is needed now, so this is the time to find some.
    await recount();
    await sweep(200, true);
    if (!await add()) throw new Refusal(507, 'The shared space is full (9.5 GB). The song goes on working on this computer, but its new sounds can\'t reach the others until an old song is taken offline.');
  }
  /** The song no longer uses these files. Those that no other song uses go. */
  async function release(files: string[], song: string): Promise<void> {
    const over: Record<string, number> = {};
    for (let i = 0; i < files.length; i += 10) {
      await Promise.all(files.slice(i, i + 10).map(async (file) => {
        let bytes = 0;
        const last = await change<Stored>(`files/${file}`, (it) => {
          if (!it || it.gone || !it.in?.[song]) return undefined;
          const left = without(it.in, song);
          bytes = Object.keys(left).length ? 0 : it.bytes;
          return { ...it, in: left, ...(bytes ? { gone: true } : {}) };
        });
        if (last && bytes) over[file] = bytes;
      }));
    }
    if (!Object.keys(over).length) return;
    await change<Store>('store', (s) => {
      const next = { used: s?.used ?? 0, open: { ...s?.open } };
      for (const [file, bytes] of Object.entries(over)) {
        const open = next.open[file];
        if (!open) next.used -= bytes;
        // A link that still works could fill it again, so then it goes when the link has run out.
        next.open[file] = { bytes: Math.max(bytes, open?.bytes ?? 0), until: open?.until ?? 0, gone: true };
      }
      return next;
    });
  }

  // --- What can be asked for -------------------------------------------------------------------

  const needsPass = (me: Person): void => { if (!me.pass) throw new Refusal(403, 'You aren\'t invited to the online studio yet.'); };
  const needsName = (me: Person): string => { if (!me.name) throw new Refusal(409, 'Tell us your name first.'); return me.name; };
  const waiting = async (me: Person) => (await find<Invite>('invites', 'mail', me.mail)).filter(([, i]) => i.until > now());
  /** The invitations to a song that this person could still accept: those to their address, to be written as taken back, and the number of links. */
  const sentTo = async (song: string, person: string) => {
    const [mail, sent] = await Promise.all([read<string>(`people/${person}/mail`), find<Invite>('invites', 'song', song)]);
    return { taken: Object.fromEntries(sent.filter(([, i]) => i.mail && i.mail === mail).map(([i]) => [`invites/${i}`, null])), links: sent.filter(([, i]) => !i.mail && i.until > now()).length };
  };
  const notAny = () => new Refusal(404, 'This invitation is no longer valid. Ask for a new one.');
  /** The same references as usedAssets in the app. Asset metadata alone doesn't keep a file: shared edits never remove it. */
  function uses(project: unknown, asset: string): boolean {
    const p = project as any;
    if (!p || typeof p !== 'object' || !Array.isArray(p.tracks)) return true;
    if ([p.exactMix?.assetId, p.exactMix?.rest?.assetId].includes(asset)) return true;
    if (p.exactMix?.untouched && uses(p.exactMix.untouched, asset)) return true;
    return p.tracks.some((t: any) => [t.exact?.assetId, t.exact?.before, ...(t.regions ?? []).map((r: any) => r.type === 'audio' ? r.assetId : null), ...(t.instrument?.pads ?? []).map((x: any) => x.assetId)].includes(asset));
  }

  const jobs: Record<string, (me: Person, ask: Json) => Promise<unknown>> = {
    /** Who I am here. With `name`, that is what others see from now on. */
    async who(me, ask) {
      const invited = me.pass || (me.verified && (await waiting(me)).some(([, i]) => i.opens));
      let { name } = me;
      if (ask.name !== undefined) {
        if (!invited) needsPass(me);
        name = words(ask.name, 80);
        if (!name) throw new Refusal(400, 'Type a name.');
        const to = name;
        await write({ [`people/${me.id}/name`]: to });
        for (const song of Object.keys(await read<Json>(`mine/${me.id}`) ?? {})) await change<Member>(`members/${song}/${me.id}`, (m) => (m ? { ...m, name: to } : undefined));
      }
      return { verified: me.verified, invited, admin: me.admin, name };
    },
    async room(me) {
      needsPass(me);
      return { used: taken(await read<Store>('store')), total: ROOM };
    },

    async create(me, ask) {
      needsPass(me);
      const name = needsName(me);
      await pair();
      const song = randomUUID();
      const list = `mine/${me.id}`;
      // First its place on the list, which only one request at a time can change.
      // ponytail: if this ends right after it, one of the hundred places stays taken.
      await change<Record<string, Role>>(list, (all) => {
        if (Object.values(all ?? {}).filter((r) => r === 'owner').length >= SONGS) throw new Refusal(409, `You have ${SONGS} songs online, and that is the most. Take an old one offline first.`);
        return { ...all, [song]: 'owner' };
      });
      try {
        await write({
          [`songs/${song}`]: { title: words(ask.title, 256) || 'Untitled song', owner: me.id, by: name, created: NOW },
          [`members/${song}/${me.id}`]: { role: 'owner', name }, [`edits/${song}`]: { last: 0, at: NOW },
        });
      } catch (e) {
        await write({ [`${list}/${song}`]: null });
        throw e;
      }
      return { song };
    },
    async title(me, ask) {
      const song = await songOf(me, ask, ['owner', 'editor']);
      await change<Song>(`songs/${song}`, (s) => (s ? { ...s, title: words(ask.title, 256) || 'Untitled song' } : undefined));
      return {};
    },
    async delete(me, ask) {
      const song = await songOf(me, ask, ['owner']);
      // From now on nothing can be added: whoever does looks for this mark afterwards. The title stays, for when this breaks off.
      await change<Song>(`songs/${song}`, (s) => (s && !s.gone ? { ...s, gone: true } : undefined));
      const [members, invites] = await Promise.all([read<Record<string, Member>>(`members/${song}`), find<Invite>('invites', 'song', song)]);
      // First everyone else is out. The owner stays in to the end: if this breaks off, it can be asked for again.
      const others = Object.keys(members ?? {}).filter((x) => x !== me.id);
      await write({
        [`here/${song}`]: null, ...Object.fromEntries(others.flatMap((x) => [[`members/${song}/${x}`, null], [`mine/${x}/${song}`, null]])), ...Object.fromEntries(invites.map(([i]) => [`invites/${i}`, null])),
      });
      await release([...new Set(Object.values(await read<Record<string, Sound>>(`sounds/${song}`) ?? {}).map((x) => x.file))], song);
      await write(Object.fromEntries([...['songs', 'members', 'edits', 'saves', 'here', 'messages', 'sounds'].map((x) => `${x}/${song}`), `mine/${me.id}/${song}`].map((x) => [x, null])));
      // The song is gone. What is left of its files goes now if it can, or when room is needed.
      await sweep(50).catch(tell('delete'));
      return {};
    },
    /** A frozen render can go when the current song and every saved version have let it go. */
    async drop(me, ask) {
      const song = await songOf(me, ask, ['owner']);
      const name = text(ask.asset, /^[\w.-]{1,256}$/, 'sound');
      const asset = keyOf(name);
      const place = `sounds/${song}/${asset}`;
      const [there, saves] = await Promise.all([read<Sound>(place), read<{ base?: { key: string; number: number }; songs?: Record<string, string> }>(`saves/${song}`)]);
      if (!there || !saves?.base || !saves.songs?.[saves.base.key]) return { dropped: false };
      try {
        if (Object.values(saves.songs).some((p) => uses(JSON.parse(p), name))) return { dropped: false };
      } catch { return { dropped: false }; }
      const later = await read<Record<string, { changes: string } | null>>(`edits/${song}/list`, { orderBy: '"$key"', startAt: JSON.stringify(String(saves.base.number + 1)) });
      // An id anywhere in a later change is enough to keep it. A false positive only leaves a file for later.
      const needle = JSON.stringify(name);
      if (Object.values(later ?? {}).some((b) => b?.changes.includes(needle))) return { dropped: false };
      const dropped = await change<Sound>(place, (x) => (x?.file === there.file ? null : undefined));
      if (dropped) {
        // Another sound in this song may share the same stored file (deduplicated by content).
        const left = await read<Record<string, Sound>>(`sounds/${song}`);
        if (!Object.values(left ?? {}).some((x) => x.file === there.file)) await release([there.file], song);
      }
      return { dropped };
    },

    async invite(me, ask) {
      const song = await songOf(me, ask, ['owner']);
      const role = text(ask.role, /^(editor|listener)$/, 'role') as Role;
      const mail = ask.mail === undefined ? undefined : text(mailOf(ask.mail), MAIL, 'email address');
      if (mail && mail.length > 254) throw new Refusal(400, 'This isn\'t a valid email address.');
      if (mail === me.mail) throw new Refusal(400, 'You can\'t invite yourself.');
      const sent = await find<Invite>('invites', 'song', song);
      // A new one for the same address takes the place of the old one.
      const old = sent.filter(([, i]) => i.until <= now() || (mail && i.mail === mail));
      if (sent.length - old.length >= INVITES) throw new Refusal(409, `${INVITES} invitations to this song have no answer yet. Take some back first.`);
      const code = randomBytes(24).toString('base64url');
      const { title } = (await songAt(song)) ?? {};
      if (!title) throw PRIVATE();
      const made: Invite = { song, title, role, by: me.id, sender: needsName(me), until: now() + (mail ? 30 : 7) * DAY, ...(mail ? { mail, ...(me.admin ? { opens: true } : {}) } : {}) };
      // The same answer for every address: whether someone is in this studio is nobody's business.
      await write({ ...Object.fromEntries(old.map(([i]) => [`invites/${i}`, null])), [`invites/${hash(code)}`]: made });
      return { code };
    },
    /** The invitations to a song that have no answer yet. */
    async sent(me, ask) {
      const song = await songOf(me, ask, ['owner']);
      return (await find<Invite>('invites', 'song', song)).filter(([, i]) => i.until > now()).map(([id, { mail, role, until }]) => ({ id, mail: mail ?? null, role, until })).sort((a, b) => b.until - a.until);
    },
    /** Those that wait for me. */
    async waiting(me) {
      return me.verified ? (await waiting(me)).map(([id, { song, title, role, sender, until }]) => ({ id, song, title, role, sender, until })) : [];
    },
    /** With the code from a link, or with the id of one that is for my address. */
    async accept(me, ask) {
      const id = ask.id === undefined ? hash(text(ask.code, /^[\w-]{1,200}$/, 'invitation')) : text(ask.id, HASH, 'invitation');
      const it = await read<Invite>(`invites/${id}`);
      if (!it || it.until <= now() || (ask.id !== undefined && !it.mail)) throw notAny();
      if (!me.verified) throw new Refusal(403, 'Open the link in the email we sent you first.');
      if (it.mail && it.mail !== me.mail) throw new Refusal(403, 'This invitation is for another email address. Sign in with the address it was sent to.');
      if (!me.pass && !it.opens) needsPass(me);
      const name = needsName(me);
      const { song, role } = it;
      // Trying out one's own link doesn't use it up.
      if (it.by === me.id) return { song };
      if ((await songAt(song))?.owner !== it.by) throw notAny();
      const old = await roleIn(song, me.id);
      // Whoever deletes it is the one who gets in.
      if (!await change<Invite>(`invites/${id}`, (i) => (i ? null : undefined))) throw notAny();
      if (old) {
        // A link has no address, so whoever was given less could have kept one. Only what was sent to this person gives them more.
        if (it.mail && await change<Member>(`members/${song}/${me.id}`, (m) => (m && RANK[m.role] < RANK[role] ? { ...m, role } : undefined))) await write({ [`mine/${me.id}/${song}`]: role });
        return { song };
      }
      await write({
        [`members/${song}/${me.id}`]: { role, name }, [`mine/${me.id}/${song}`]: role, ...(me.pass ? {} : { [`passes/${me.key}`]: { at: NOW } }),
        [`messages/${song}/${randomUUID()}`]: { by: me.id, name, kind: 'joined', text: 'joined', at: NOW },
      });
      // The owner may have deleted the song just now.
      if (!await songAt(song)) {
        await write({ [`members/${song}/${me.id}`]: null, [`messages/${song}`]: null, [`mine/${me.id}/${song}`]: null });
        throw notAny();
      }
      return { song };
    },
    /** Take back one I sent, or say no to one I got. */
    async end(me, ask) {
      const id = text(ask.id, HASH, 'invitation');
      const it = await read<Invite>(`invites/${id}`);
      if (!it || !me.verified || !(it.mail === me.mail || (me.pass && await roleIn(it.song, me.id) === 'owner'))) throw notAny();
      await write({ [`invites/${id}`]: null });
      return {};
    },
    /** The owner hears how many links are about: whoever is given less could leave and come back with one. */
    async role(me, ask) {
      const song = await songOf(me, ask, ['owner']);
      const person = text(ask.person, PERSON, 'person');
      const role = text(ask.role, /^(editor|listener)$/, 'role') as Role;
      if (!await change<Member>(`members/${song}/${person}`, (m) => (m && m.role !== 'owner' ? { ...m, role } : undefined))) throw new Refusal(404, 'This person is no longer in the song.');
      const { taken: old, links } = await sentTo(song, person);
      await write({ [`mine/${person}/${song}`]: role, ...old });
      return { links };
    },
    /** The owner removes anyone else, and everyone else themselves. The owner hears how many links could still let them in again. */
    async remove(me, ask) {
      const person = text(ask.person, PERSON, 'person');
      const song = await songOf(me, ask, person === me.id ? ['editor', 'listener'] : ['owner']);
      const { taken: old, links } = await sentTo(song, person);
      await write({ [`members/${song}/${person}`]: null, [`mine/${person}/${song}`]: null, [`here/${song}/${person}`]: null, ...(person === me.id ? {} : old) });
      return person === me.id ? {} : { links };
    },

    /** Room for a sound, and a link to send its next part. Asking again with the same sound goes on where it stopped. */
    async reserve(me, ask) {
      const song = await songOf(me, ask, ['owner', 'editor']);
      const asset = keyOf(text(ask.asset, /^[\w.-]{1,256}$/, 'sound'));
      const sha = text(ask.sha, HASH, 'sound');
      const type = text(ask.type, /^[\w/+.;= -]{0,100}$/, 'sound');
      const packed = ask.packed === true;
      const bytes = Number.isSafeInteger(ask.bytes) ? ask.bytes as number : 0;
      if (bytes < 1 || bytes > LARGEST) throw new Refusal(400, 'This sound is too large for the online studio.');
      await sweep(3).catch(tell('reserve'));
      await strays().catch(tell('strays'));

      const place = `sounds/${song}/${asset}`;
      const there = await read<Sound>(place);
      const old = there && await read<Stored>(`files/${there.file}`);
      if (there && old?.ready && !old.gone) {
        if (!there.ready) await write({ [`${place}/ready`]: true });
        return { ready: true };
      }
      if (there && old && !old.gone) {
        const same = old.by === me.id && old.sha === sha && old.bytes === bytes;
        const more = await change<Store>('store', (s) => {
          const open = s?.open?.[there.file];
          if (!open || open.gone) return undefined;
          if (!same) { if (old.by !== me.id && open.until > now()) throw new Refusal(409, 'Someone else is sending this sound.'); return undefined; }
          return { ...s, open: { ...s!.open, [there.file]: { ...open, until: now() + LINK } } };
        });
        if (more) {
          const list = await versionsOf(there.file);
          const parts = whole(there.file, bytes, list);
          await count(there.file, bytes + sizeIn(list.filter((v) => !parts.includes(v.id))));
          return next(there.file, bytes, parts);
        }
        await release([there.file], song);
      }

      const owner = (await songAt(song))?.owner;
      if (!owner) throw PRIVATE();
      const add = async (sound: Sound, more: Json = {}): Promise<void> => {
        await write({ ...more, [place]: sound });
        if (await songAt(song)) return;
        // The song was deleted meanwhile, perhaps after its sounds were looked up.
        await release([sound.file], song);
        await write({ [place]: null });
        throw PRIVATE();
      };
      // Only for whoever sent these bytes before: a fingerprint alone must not open a sound from a song someone isn't in.
      const key = `${owner} ${me.id} ${sha}`;
      for (const [file, it] of await find<Stored>('files', 'key', key)) {
        if (it.ready && it.bytes === bytes && it.packed === packed && it.type === type && await change<Stored>(`files/${file}`, (x) => (x?.ready && !x.gone ? { ...x, in: { ...x.in, [song]: true } } : undefined))) {
          await add({ file, bytes, ready: true });
          return { ready: true };
        }
      }
      const file = randomUUID();
      await hold(file, bytes);
      const made: Stored = { key, by: me.id, bytes, sha, type, packed, song, asset, in: { [song]: true } };
      await add({ file, bytes, ready: false }, { [`files/${file}`]: made });
      return next(file, bytes, []);
    },
    /** All parts are sent. Only now others get to hear it. */
    async finish(me, ask) {
      const song = await songOf(me, ask, ['owner', 'editor']);
      const place = `sounds/${song}/${keyOf(text(ask.asset, /^[\w.-]{1,256}$/, 'sound'))}`;
      const there = await read<Sound>(place);
      const it = there && await read<Stored>(`files/${there.file}`);
      if (!it || it.gone || it.by !== me.id) throw new Refusal(404, 'This sound isn\'t being sent.');
      const { file } = there!;
      if (!it.ready) {
        // So that nobody clears it away while it is looked at.
        const held = await change<Store>('store', (s) => {
          const open = s?.open?.[file];
          return open && !open.gone ? { ...s, open: { ...s!.open, [file]: { ...open, until: now() + LINK } } } : undefined;
        });
        if (!held) throw new Refusal(409, 'Sending this sound took too long. It starts again.');
        const list = await versionsOf(file);
        const versions = whole(file, it.bytes, list);
        if (versions.some((x) => !x)) throw new Refusal(409, 'The sound didn\'t arrive completely.');
        // Another tab may be doing the same with another version. The first to write it down decides, and only then the rest is deleted.
        let kept: string[] | undefined;
        await change<Stored>(`files/${file}`, (x) => {
          kept = !x || x.gone ? undefined : x.ready ? x.versions : versions as string[];
          return kept && !x!.ready ? { ...x!, ready: true, versions: kept } : undefined;
        });
        if (!kept) throw PRIVATE();
        const left = await deleteVersions(list.filter((v) => !kept!.includes(v.id)));
        await count(file, it.bytes + sizeIn(left), true);
      }
      await change<Sound>(place, (x) => (x?.file === file ? { ...x, ready: true } : undefined));
      return {};
    },
    /** Links to get a sound. They lead to exactly the versions that were there when it was finished. */
    async link(me, ask) {
      const song = await songOf(me, ask, everyone);
      const there = await read<Sound>(`sounds/${song}/${keyOf(text(ask.asset, /^[\w.-]{1,256}$/, 'sound'))}`);
      const it = there && await read<Stored>(`files/${there.file}`);
      if (!it?.ready || it.gone) throw new Refusal(404, 'This sound is unavailable or still on its way.');
      const { bytes, type, packed, sha, versions } = it;
      const { file } = there!;
      return { bytes, type, packed, sha, links: versions!.map((versionId, i) => bucket('GET', `${file}/${i}`, { query: { versionId }, ms: LINK })) };
    },
  };
  function next(file: string, bytes: number, there: (string | undefined)[]) {
    const parts = partsOf(bytes);
    const part = Array.from({ length: parts }, (_, i) => i).find((i) => !there[i]);
    if (part === undefined) return { ready: false, left: 0 };
    const size = sizeOf(bytes, part);
    return { ready: false, left: parts - there.filter(Boolean).length, from: part * PART_SIZE, size, link: bucket('PUT', `${file}/${part}`, { headers: { 'content-length': String(size) }, ms: LINK }) };
  }

  /** Into Vercel's log goes only what this file says itself: messages of other errors can quote addresses and keys. */
  const tell = (what: string) => (e: unknown): void => {
    const own = e instanceof Error && /^(Google's|Database|Sounds)/.test(e.message);
    console.error(`Doorman, ${what}:`, own ? e.message : e instanceof Error ? e.name : 'unknown error');
  };

  return async (request) => {
    const origin = request.headers.get('origin');
    const from = (env.ALLOWED_ORIGINS ?? '').split(/[\s,]+/).filter(Boolean).map((x) => { try { return new URL(x).origin; } catch { return ''; } });
    const allowed = !!origin && from.includes(origin);
    const headers: Record<string, string> = {
      vary: 'origin', 'cache-control': 'no-store', ...(allowed ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST', 'access-control-max-age': '7200' } : {}),
    };
    const reply = (status: number, body?: unknown) => (body === undefined ? new Response(null, { status, headers }) : Response.json(body, { status, headers }));
    if (origin && !allowed) return reply(403, { error: 'This page may not use this online studio.' });
    if (request.method === 'OPTIONS') return reply(204);
    // For whoever sets it up and opens the address in a browser. Names only.
    if (request.method === 'GET') return reply(200, { doorman: 'here', missing: SETTINGS.filter((x) => !env[x]?.trim()) });
    if (request.method !== 'POST') return reply(405, { error: 'Only POST works here.' });
    let what = 'request';
    try {
      const me = await personOf(request);
      const body = await request.text();
      if (body.length > 20_000) throw new Refusal(413, 'This is too much at once.');
      let ask: Json;
      try { ask = JSON.parse(body); } catch { throw new Refusal(400, 'This request can\'t be read.'); }
      const job = typeof ask?.do === 'string' && Object.hasOwn(jobs, ask.do) ? jobs[ask.do] : undefined;
      if (!job) throw new Refusal(400, 'This request can\'t be read.');
      what = ask.do as string;
      return reply(200, await job(me, ask));
    } catch (e) {
      if (e instanceof Refusal) return reply(e.status, { error: e.message });
      tell(what)(e);
      return reply(500, { error: 'Something went wrong in the online studio. Try again in a moment.' });
    }
  };
}

let door: ReturnType<typeof doorman> | undefined;
export default { fetch: (request: Request): Promise<Response> => (door ??= doorman(process.env))(request) };
