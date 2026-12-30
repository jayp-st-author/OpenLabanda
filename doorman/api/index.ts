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
/**
 * `band`: this way in comes from that band, and counts only while the song and the person are both in it. `own`: what
 * they were invited to by name, which stays when the band is gone.
 */
interface Member { role: Role; name: string; band?: string; own?: Role }
/** `gone`: it is being deleted. `listen`: where it is published. `from`: what it is a copy of. */
interface Song { title: string; owner: string; by: string; created: number; gone?: boolean; retiring?: string; band?: string; listen?: string; from?: { name: string; by: string } }
/** `pictured`: when its picture was changed. The picture itself is kept apart, so that nobody gets it again with every look. */
interface Band { name: string; owner: string; created: number; pictured?: number; gone?: boolean }
interface Mate { role: 'owner' | 'member'; name: string }
/** To a song or to a band. `mail` or `person`: only for them. `handle` is how the sender called that person. */
interface Invite { song?: string; band?: string; title: string; role: Role; by: string; sender: string; mail?: string; person?: string; handle?: string; opens?: boolean; until: number }
/** One finished mix that others may hear. With `copy`, `master` is the song as it was then and `sounds` all it plays. `gone`: it is being taken down. */
interface Published { by: string; song: string; name: string; text?: string; people?: string[]; seconds: number; at: number; file: string; bytes: number; copy?: boolean; master?: string; sounds?: Record<string, { file: string; bytes: number }>; gone?: boolean }
/** What someone said about a published song. Only whoever runs the studio gets to see it. */
interface Report { reason: string; text?: string; name: string; at: number }
/** What a song knows of a sound. Its members may read this. Someone's own sounds stand under the person instead of a song, and nobody may read those. `hold`: only of an own sound, the name under which it keeps its file, a new one each time it is put there. `gone`: it is being taken away. */
interface Sound { file: string; bytes: number; ready: boolean; hold?: string; gone?: boolean }
/**
 * What someone wrote about a sound of their own. `gone`: deleted; this stays, so that their other devices delete it too.
 * `changedAt` is the time on the device that changed it, but never later than here. `sent`: when sending it was last begun.
 */
interface About { name: string; tags?: string[]; bpm?: number; key?: string; follows?: boolean; duration: number; ext: string; addedAt: number; changedAt: number; sent: number; gone?: undefined }
type Own = About | { gone: true; changedAt: number };
/** A stored file, in one or more parts. `packed`: true for gzip, 'flac' for FLAC in the app's envelope. `in`: the songs, published songs and own sounds that use it. `gone`: nobody does, so it is on its way out. */
interface Stored { key: string; by: string; bytes: number; sha: string; type: string; packed: boolean | 'flac'; song: string; asset: string; in?: Record<string, true>; ready?: boolean; gone?: boolean; versions?: string[] }
/**
 * How full the bucket is. `used` counts what is settled. A file is in `open` as long as a link to send it may still work,
 * and until its objects are deleted when nobody wants it any more. It counts all that time, with every version that was
 * seen of it. `by`: who is sending it, until
 * it is there; entries from before that was kept don't say. `done`: it has arrived. `day`: the bytes that everybody together asked room for on that day (UTC), also for
 * files that never came.
 */
interface Store { used?: number; day?: { on: string; bytes: number }; open?: Record<string, { bytes: number; until: number; by?: string; done?: boolean; gone?: boolean }> }
/**
 * `owner`: runs the studio. `since`: when they signed in. `gone`: they are deleting their account. `undo`: takes back what this
 * request made and what deleting the account might not find, should that have begun meanwhile.
 */
interface Person { undo: (() => Promise<unknown>)[]; id: string; mail: string; key: string; verified: boolean; pass: boolean; admin: boolean; owner: boolean; since: number; gone?: boolean; name: string | null; handle?: string }
interface Account { project_id: string; client_email: string; private_key: string }
interface World { fetch: typeof fetch; now(): number; /** Bytes in one part of a file. */ part: number; /** Bytes in the whole bucket. */ total: number; /** Bytes that may be reserved in a day before queued ones wait. */ day: number; /** Bytes of one person's own sounds. */ own: number }

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long a link to send or get a sound works. */
const LINK = 10 * MINUTE;
/** The store only looks at the time when an upload begins, so a slow one may arrive this long after its link ran out. */
const LATE = 60 * MINUTE;
/** In GB, unless STORE_GB says otherwise. The real stop is Backblaze's own cap at 10 GB. What a link used twice leaves behind has to fit in between. */
const TOTAL = 9.5;
/** In GB, unless DAY_GB says otherwise: songs that go online by themselves share this much a day, over everybody. */
const DAILY = 9;
/** How much of the whole they may fill. The rest is for sharing by hand, or one person's old library would take the room from everybody. */
const SHARE = 0.8;
/** Small, because that is what each use of a link can add. */
const PART = 16_000_000;
/** What one request does at most to clear up: so many versions looked at, so many deleted, and for so long. */
const LOOK = 3000;
const CLEAR = 200;
const SPAN = 3000;
/** The app never sends a larger sound. */
const LARGEST = 1_000_000_000;
/**
 * Of one person, begun and not all there. It takes room from everybody, so one account must not fill the whole with it. The
 * app sends two sounds at a time, so this is two of the largest and one that broke off before.
 */
const UNFINISHED = 3 * LARGEST;
const SONGS = 500;
const BAND_SONGS = 100;
/** Own sounds of one person: their bytes, and how many. As many deleted ones are remembered. */
const OWN = 500_000_000;
const OWN_SOUNDS = 500;
const INVITES = 50;
const BANDS = 20;
const MATES = 30;
/** Ten minutes and more, even as the largest MP3. */
const MIX = 40_000_000;
/** Reports of one person in a day. */
const REPORTS = 20;
/** Deleting an account needs a sign-in that is no older than this. */
const RECENT = 10 * MINUTE;
/** How the name of a mix on its way to being published begins. The rest is what its fingerprint begins with. */
const MIXED = 'published-mix-';
/** Of a picture as text. It keeps everyone's pictures together small enough for the free database. */
const PICTURE = 60_000;
/** The requests that may bring a picture along. */
const PICTURED = ['bandNew', 'bandEdit', 'describe', 'publish'];
/** The requests that write nothing about whoever asks. */
const READS = ['room', 'sent', 'waiting', 'profile', 'listen', 'play', 'link', 'reports'];
/** An empty object, whose name ends in the id that the database knows its bucket by. */
const MARK = 'studio/';
const RANK: Record<Role, number> = { listener: 0, editor: 1, owner: 2 };
const SETTINGS = ['FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_DATABASE_URL', 'B2_KEY_ID', 'B2_KEY', 'B2_BUCKET', 'B2_ENDPOINT', 'OWNER_EMAIL', 'ALLOWED_ORIGINS'];

/** Its text is for the person who asked. Any other error may hold a secret, so nobody gets to see it. */
class Refusal extends Error {
  readonly status: number;
  /** What else the answer says. */
  readonly more: Json;
  constructor(status: number, message: string, more: Json = {}) { super(message); this.status = status; this.more = more; }
}
const PRIVATE = () => new Refusal(403, 'This song is private.');
const CLOSED = () => new Refusal(403, 'This band is private.');
const LEAVING = () => new Refusal(403, 'This account is being deleted.');

/** The database rules this doorman was made for: SHA-256 of firebase/database.rules.json without its spaces. A test says when it has to change. */
export const RULES_HASH = 'e0b29f5e59431cb455c985c172ac77b045d7676841745595a76181542c7142a2';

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

/** Like `words`, but the lines stay. */
const lines = (x: unknown, most: number): string => (typeof x === 'string' ? x.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, most).trim() : '');
/** It goes into the pages of others as it is, so it can only be a picture. Null: none. */
function pictureOf(x: unknown): string | null {
  if (x === null) return null;
  if (typeof x !== 'string' || x.length > PICTURE || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(x)) throw new Refusal(400, 'This picture is too large, or not a picture.');
  return x;
}
const handleOf = (x: unknown): string => {
  if (typeof x !== 'string' || !/^\w{2,30}$/.test(x)) throw new Refusal(400, 'A username has 2 to 30 letters, digits or underscores.');
  return x.toLowerCase();
};
/** What someone is in a song by name, whatever a band adds. */
const named = (m: Member | null | undefined): Role | undefined => (m?.band ? m.own : m?.role);
const time = (x: unknown): number => { if (!Number.isSafeInteger(x) || (x as number) <= 0) throw new Refusal(400, 'This isn\'t a valid time.'); return x as number; };
/** What someone wrote about a sound of their own, checked. */
function aboutOf(ask: Json): Omit<About, 'changedAt' | 'sent'> {
  const { bpm, duration } = ask;
  const name = words(ask.name, 256);
  if (!name) throw new Refusal(400, 'Type a name for the sound.');
  if (bpm !== null && !(typeof bpm === 'number' && bpm > 0 && bpm <= 1000)) throw new Refusal(400, 'This isn\'t a valid tempo.');
  if (!(typeof duration === 'number' && duration > 0 && duration <= 86_400)) throw new Refusal(400, 'This sound has no length.');
  if (!Array.isArray(ask.tags)) throw new Refusal(400, 'These aren\'t valid words.');
  const tags = [...new Set(ask.tags.slice(0, 30).map((x) => words(x, 60)).filter(Boolean))];
  return {
    name, tags, duration, ext: text(ask.ext, /^[a-z0-9]{1,8}$/, 'sound'), addedAt: time(ask.addedAt), ...(bpm === null ? {} : { bpm }),
    ...(ask.key === null ? {} : { key: text(ask.key, /^[A-G][#b]?m?$/, 'key') }), ...(ask.follows === false ? { follows: false } : {}),
  };
}
/** A setting in GB, as bytes. Missing, or nothing that makes sense, it is `usual`. The largest sound has to fit. */
const gigabytes = (x: string | undefined, usual: number): number => { const n = Number(x?.trim() || usual); return Math.round((n >= 1 && n <= 1_000_000 ? n : usual) * 1e9); };
const inGb = (bytes: number): string => `${Math.round(bytes / 1e8) / 10} GB`;
/** Ten at a time. */
async function each<T>(list: T[], work: (x: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < list.length; i += 10) await Promise.all(list.slice(i, i + 10).map(work));
}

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
  const { fetch: ask, now, part: PART_SIZE, total: ROOM, day: DAY_ROOM, own: OWN_ROOM }: World = {
    fetch: (...a) => fetch(...a), now: Date.now, part: PART, total: gigabytes(env.STORE_GB, TOTAL), day: gigabytes(env.DAY_GB, DAILY), own: OWN, ...world,
  };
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
    const me: Person = { undo: [], id: token.sub, mail, key: keyOf(mail), verified: token.email_verified === true && MAIL.test(mail), pass: false, admin: false, owner: false, since: (token.auth_time as number) * 1000, name: null };
    if (!me.verified) return me;
    const [pass, known] = await Promise.all([read<{ admin?: boolean }>(`passes/${me.key}`), read<{ name?: string; mail?: string; handle?: string; gone?: number }>(`people/${me.id}`)]);
    // Their sign-in goes on working for up to an hour, but opens nothing any more.
    if (known?.gone) return { ...me, gone: true };
    const first = mail === mailOf(setting('OWNER_EMAIL'));
    if (first && !pass?.admin) await write({ [`passes/${me.key}`]: { admin: true, at: NOW } });
    // So that invitations to this address can be taken back when its owner is removed from a song.
    if (known?.name && known.mail !== mail) await change<{ gone?: number }>(`people/${me.id}`, (x) => (x && !x.gone ? { ...x, mail } : undefined));
    return { ...me, pass: first || !!pass, admin: first || pass?.admin === true, owner: first, name: known?.name ?? null, handle: known?.handle };
  }

  /** The sign-in itself, which Google keeps. Deleting it again is fine. */
  async function deleteSignIn(person: string): Promise<void> {
    const got = await ask(`https://identitytoolkit.googleapis.com/v1/projects/${service().project_id}/accounts:delete`, {
      method: 'POST', headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' }, body: JSON.stringify({ localId: person }),
    });
    if (!got.ok && !(await got.text()).includes('USER_NOT_FOUND')) throw new Error(`Google's accounts: ${got.status}`);
  }

  // --- The database ----------------------------------------------------------------------------

  let access: { token: string; until: number } | undefined;
  async function accessToken(): Promise<string> {
    if (access && access.until > now()) return access.token;
    const { client_email, private_key } = service();
    const at = Math.floor(now() / 1000);
    const claims = `${base64({ alg: 'RS256', typ: 'JWT' })}.${base64({
      iss: client_email, scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/identitytoolkit', aud: 'https://oauth2.googleapis.com/token', iat: at, exp: at + 3600,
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
  let looked = { at: 0, rules: 'unknown' };
  /** Whether the database has the rules of this version. Others are published by hand, so they can be forgotten. Asked once a minute at most. */
  async function rulesNow(): Promise<string> {
    if (now() - looked.at < 60_000) return looked.rules;
    looked = { at: now(), rules: 'unknown' };
    try { looked.rules = hash(JSON.stringify(await read('.settings/rules'))) === RULES_HASH ? 'current' : 'old: publish firebase/database.rules.json'; } catch (e) { console.error('Doorman, rules:', e instanceof Error ? e.message : ''); }
    return looked.rules;
  }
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

  /** What someone may do in a song at this moment. */
  async function roleIn(song: string, person: string): Promise<Role | undefined> {
    const m = await read<Member>(`members/${song}/${person}`);
    if (!m?.band) return m?.role;
    // The same question as in the database rules: a line that was left behind opens nothing.
    const [band, there] = await Promise.all([read<string>(`songs/${song}/band`), read<Mate>(`crew/${m.band}/${person}`)]);
    return band === m.band && there ? m.role : m.own;
  }
  /** Null also for a song that is being deleted. */
  const songAt = async (song: string): Promise<Song | null> => { const it = await read<Song>(`songs/${song}`); return it?.gone || it?.retiring ? null : it; };
  const everyone: Role[] = ['owner', 'editor', 'listener'];
  /** The song someone asks about, once it is certain what they are in it now. */
  async function songOf(me: Person, ask: Json, roles: Role[]): Promise<string> {
    const song = text(ask.song, UUID, 'song');
    const role = me.pass ? await roleIn(song, me.id) : undefined;
    if (!role) throw PRIVATE();
    if (!roles.includes(role)) throw new Refusal(403, roles.length === 1 ? 'Only the owner of the song can do this.' : 'You can only listen to this song.');
    return song;
  }

  // --- Bands -----------------------------------------------------------------------------------

  /** Null also for one that is being deleted. */
  const bandAt = async (band: string): Promise<Band | null> => { const it = await read<Band>(`bands/${band}`); return it?.gone ? null : it; };
  async function crewOf(me: Person, ask: Json, owner = false): Promise<string> {
    const band = text(ask.band, UUID, 'band');
    const role = me.pass ? (await read<Mate>(`crew/${band}/${me.id}`))?.role : undefined;
    if (!role) throw CLOSED();
    if (owner && role !== 'owner') throw new Refusal(403, 'Only the owner of the band can do this.');
    return band;
  }
  /**
   * Everyone in a band gets a line of their own in each of its songs, so that all else needn't know about bands. A line
   * that only comes from a band may be written without looking twice, because it counts only while the band does. One
   * with something in it that was given by name is changed in one go, or someone who was just removed would be back.
   */
  async function letIn(song: string, band: string, who: [string, string][]): Promise<void> {
    const members = await read<Record<string, Member>>(`members/${song}`) ?? {};
    const lines: Json = {};
    await each(who.filter(([id]) => members[id]?.role !== 'owner'), async ([id, name]) => {
      const both = named(members[id]) && await change<Member>(`members/${song}/${id}`, (m) => (m ? { ...m, own: named(m), role: 'editor', band } : undefined));
      if (!both) lines[`members/${song}/${id}`] = { role: 'editor', name, band };
      lines[`mine/${id}/${song}`] = 'editor';
    });
    if (Object.keys(lines).length) await write(lines);
    // Someone may have left, or the song may have been taken out just now.
    const [now, crew] = await Promise.all([read<string>(`songs/${song}/band`), read<Record<string, Mate>>(`crew/${band}`)]);
    const late = who.map(([id]) => id).filter((id) => now !== band || !crew?.[id]);
    if (late.length) await letOut(song, band, late);
  }
  /** Those who are in the song through this band only are out, and the others are what they were by name. */
  async function letOut(song: string, band: string, who?: string[]): Promise<void> {
    const lines: Json = {};
    await each(Object.entries(await read<Record<string, Member>>(`members/${song}`) ?? {}).filter(([id, m]) => m.band === band && (!who || who.includes(id))), async ([id, m]) => {
      if (m.own) await change<Member>(`members/${song}/${id}`, (x) => (x?.band === band ? x.own ? { role: x.own, name: x.name } : null : undefined));
      else Object.assign(lines, { [`members/${song}/${id}`]: null, [`here/${song}/${id}`]: null });
      lines[`mine/${id}/${song}`] = m.own ?? null;
    });
    if (Object.keys(lines).length) await write(lines);
  }
  /** Takes a song out of its band, or only if it is in `from`. */
  async function outOf(song: string, from?: string): Promise<void> {
    let was = from;
    await change<Song>(`songs/${song}`, (s) => {
      if (!s?.band || (from && s.band !== from)) return undefined;
      was = s.band;
      return { ...s, band: undefined };
    });
    if (!was) return;
    await write({ [`bandsongs/${was}/${song}`]: null });
    await letOut(song, was);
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
  /** Deletes what is stored of a file, except for `keep`, and looks again. `left` 0: nothing is. Otherwise the bytes that still are, at least 1. */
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
  /** What was reserved today. No two servers' clocks are the same, so a day that has begun on one doesn't end again on the next. */
  const dayOf = (s: Store | null): { on: string; bytes: number } => {
    const on = new Date(now()).toISOString().slice(0, 10);
    return s?.day && s.day.on >= on ? s.day : { on, bytes: 0 };
  };
  const nextDay = (on: string): number => Date.parse(on) + DAY;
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
      return used === (s?.used ?? 0) && Object.keys(open).length === Object.keys(s?.open ?? {}).length ? undefined : { ...s, used, open };
    });
  }

  /** What there really is of a file whose links still work. */
  const count = (file: string, bytes: number, done = false) => change<Store>('store', (s) => {
    const open = s?.open?.[file];
    return open && (open.bytes !== bytes || done) ? { ...s, open: { ...s!.open, [file]: { ...open, bytes, ...(done ? { done, by: undefined } : {}) } } } : undefined;
  });
  /**
   * Refuses `bytes` more when this person has begun too much that isn't all there. Each file counts for as long as it takes
   * room, so also one that was given up or deleted: otherwise beginning and deleting in turn would fill the space.
   */
  function mayBegin(s: Store | null, person: string, file: string, bytes: number): void {
    const begun = Object.entries(s?.open ?? {}).reduce((sum, [f, x]) => sum + (f !== file && x.by === person && !x.done && x.until + LATE > now() ? x.bytes : 0), 0);
    if (begun + bytes > UNFINISHED) throw new Refusal(429, `You have begun to send ${inGb(begun)} of sounds that aren't all there yet, and ${inGb(UNFINISHED)} is the most. Let them finish, or try again in an hour.`);
  }
  /** Its links work for another while. It is counted already, unless it broke off so long ago that it has to fit in again. */
  function renewed(s: Store, file: string): Store {
    const open = s.open![file]!;
    if (open.by && open.until + LATE <= now()) mayBegin(s, open.by, file, open.bytes);
    return { ...s, open: { ...s.open, [file]: { ...open, until: now() + LINK } } };
  }
  const QUEUE_ROOM = Math.floor(ROOM * SHARE);
  /** `queued`: it goes online by itself, so it gets only a part of the room, and waits for tomorrow when everybody together has sent enough today. */
  async function hold(file: string, bytes: number, by: string, mine: boolean, queued: boolean): Promise<void> {
    let full = false;
    const add = () => change<Store>('store', (s) => {
      mayBegin(s, by, file, bytes);
      full = taken(s) + bytes > ROOM;
      if (full || (queued && taken(s) + bytes > QUEUE_ROOM)) return undefined;
      const day = dayOf(s);
      if (queued && day.bytes + bytes > DAY_ROOM) throw new Refusal(429, `Everybody together sends at most ${inGb(DAY_ROOM)} a day by themselves. This goes on tomorrow.`, { again: nextDay(day.on) });
      return { ...s, day: { ...day, bytes: day.bytes + bytes }, open: { ...s?.open, [file]: { bytes, until: now() + LINK, by } } };
    });
    if (await add()) return;
    // Room is needed now, so this is the time to find some.
    await recount();
    // What broke off less than a day ago may still go on, and only makes way for whoever shares by hand.
    await sweep(200, !queued);
    if (await add()) return;
    if (!full) throw new Refusal(507, `Songs that go online by themselves may fill ${inGb(QUEUE_ROOM)} of the shared space, and that is full. Yours stay on this computer, and sharing one by hand still works.`);
    throw new Refusal(507, mine ? `The shared space is full (${inGb(ROOM)}). Your sounds stay on this device, but new ones can't reach your other devices until there is room again.` : `The shared space is full (${inGb(ROOM)}). The song goes on working on this computer, but its new sounds can't reach the others until an old song is taken offline.`);
  }
  /** So that the file stays as long as this song, or published song, does. False when it is on its way out. `coming`: also one that isn't all there. */
  const holds = (file: string, song: string, coming = false) => change<Stored>(`files/${file}`, (x) => (x && (x.ready || coming) && !x.gone ? { ...x, in: { ...x.in, [song]: true } } : undefined));
  /** The song, or published song, no longer uses these files. Those that nothing else uses go. */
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
      const next = { ...s, used: s?.used ?? 0, open: { ...s?.open } };
      for (const [file, bytes] of Object.entries(over)) {
        const open = next.open[file];
        if (!open) next.used -= bytes;
        // A link that still works could fill it again, so then it goes when the link has run out.
        next.open[file] = { ...open, bytes: Math.max(bytes, open?.bytes ?? 0), until: open?.until ?? 0, gone: true };
      }
      return next;
    });
  }
  /** The same for sounds that were just taken out of a song: another one in it may be the same file, which then stays. */
  async function releaseUnused(files: string[], song: string): Promise<void> {
    const left = new Set(Object.values(await read<Record<string, Sound>>(`sounds/${song}`) ?? {}).map((x) => x.file));
    await release([...new Set(files)].filter((x) => !left.has(x)), song);
  }

  // --- Someone's own sounds --------------------------------------------------------------------

  const needsOwner = (me: Person): void => { if (!me.owner) throw new Refusal(403, 'Only whoever runs this online studio can do this.'); };
  const needsPass = (me: Person): void => { if (!me.pass) throw new Refusal(403, 'You aren\'t invited to the online studio yet.'); };
  /**
   * Where a sound stands that is sent or fetched: in a song or, with `mine`, among the own ones of whoever asks.
   */
  interface Place { mine: boolean; in: string; asset: string; path: string }
  async function placeOf(me: Person, ask: Json, roles: Role[]): Promise<Place> {
    if (ask.mine === true) { needsPass(me); const asset = text(ask.asset, UUID, 'sound'); return { mine: true, in: me.id, asset, path: `sounds/${me.id}/${asset}` }; }
    const song = await songOf(me, ask, roles);
    const asset = keyOf(text(ask.asset, /^[\w.-]{1,256}$/, 'sound'));
    return { mine: false, in: song, asset, path: `sounds/${song}/${asset}` };
  }
  const sameSound = (a: Sound | null | undefined, b: Sound | null | undefined): boolean => a?.file === b?.file && a?.hold === b?.hold;
  /**
   * Takes away an own sound, exactly as it was seen: what another device put there since stays. It is marked first, so
   * that nobody goes on with it, and if this breaks off, the line that is left says what still has to go.
   */
  async function letGo(path: string, was: Sound | null | undefined): Promise<void> {
    if (!was || !await change<Sound>(path, (x) => (x && sameSound(x, was) ? { ...x, ready: false, gone: true } : undefined))) return;
    await release([was.file], was.hold!);
    await change<Sound>(path, (x) => (x && sameSound(x, was) ? null : undefined));
  }
  /** The list with this sound in it, if it fits. */
  function fitted(all: Record<string, Sound> | null, asset: string, sound: Sound): Record<string, Sound> {
    const others = without(all ?? undefined, asset);
    if (Object.values(others).reduce((sum, x) => sum + x.bytes, sound.bytes) > OWN_ROOM) throw new Refusal(507, `Your own sounds can take up to ${Math.round(OWN_ROOM / 1e6)} MB online, and there isn't enough left for this one. Delete some you don't need any more.`);
    return { ...others, [asset]: sound };
  }

  // --- What can be asked for -------------------------------------------------------------------

  const needsName = (me: Person): string => { if (!me.name) throw new Refusal(409, 'Tell us your name first.'); return me.name; };
  const waiting = async (me: Person) => (await Promise.all([find<Invite>('invites', 'mail', me.mail), find<Invite>('invites', 'person', me.id)])).flat().filter(([, i]) => i.until > now());
  /** The invitations to a song or band that this person could still accept: those to them, to be written as taken back, and the number of links. */
  const sentTo = async (to: 'song' | 'band', id: string, person: string) => {
    const [mail, sent] = await Promise.all([read<string>(`people/${person}/mail`), find<Invite>('invites', to, id)]);
    return { taken: Object.fromEntries(sent.filter(([, i]) => i.person === person || (i.mail && i.mail === mail)).map(([i]) => [`invites/${i}`, null])), links: sent.filter(([, i]) => !i.mail && !i.person && i.until > now()).length };
  };
  /** What an invitation is to, once it is certain that this is the owner. */
  const inviting = async (me: Person, ask: Json): Promise<['song' | 'band', string]> => (ask.band === undefined ? ['song', await songOf(me, ask, ['owner'])] : ['band', await crewOf(me, ask, true)]);
  /** The person with this username. */
  async function personCalled(handle: string): Promise<string> {
    const id = (await read<{ id: string }>(`names/${handle}`))?.id;
    if (!id || await read<string>(`people/${id}/handle`) !== handle) throw new Refusal(404, `Nobody has the username ${handle}.`);
    return id;
  }
  const throughBand = () => new Refusal(409, 'This person is in the song through a band. Remove them from the band, or take the song out of it.');
  const notAny = () => new Refusal(404, 'This invitation is no longer valid. Ask for a new one.');
  /** The same references as usedAssets in the app. Asset metadata alone doesn't keep a file: shared edits never remove it. */
  function uses(project: unknown, asset: string): boolean {
    const p = project as any;
    if (!p || typeof p !== 'object' || !Array.isArray(p.tracks)) return true;
    if ([p.exactMix?.assetId, p.exactMix?.rest?.assetId].includes(asset)) return true;
    if (p.exactMix?.untouched && uses(p.exactMix.untouched, asset)) return true;
    return p.tracks.some((t: any) => [t.exact?.assetId, t.exact?.before, ...(t.regions ?? []).map((r: any) => r.type === 'audio' ? r.assetId : null), ...(t.instrument?.pads ?? []).map((x: any) => x.assetId)].includes(asset));
  }


  /** A place on the list of one's songs, which only one request at a time can change. */
  // ponytail: if this ends right after it, one of the places stays taken.
  const placeFor = (me: Person, song: string) => change<Record<string, Role>>(`mine/${me.id}`, (all) => {
    if (Object.values(all ?? {}).filter((r) => r === 'owner').length >= SONGS) throw new Refusal(409, `You have ${SONGS} songs online, and that is the most. Take an old one offline first.`);
    return { ...all, [song]: 'owner' };
  });
  /** Accepts an invitation to a band. */
  async function join(me: Person, name: string, id: string, { band = '', by }: Invite): Promise<{ band: string }> {
    const full = () => new Refusal(409, `This band has ${MATES} people, and that is the most.`);
    if (by === me.id) return { band };
    if ((await bandAt(band))?.owner !== by) throw notAny();
    const crew = await read<Record<string, Mate>>(`crew/${band}`) ?? {};
    if (!crew[me.id] && Object.keys(crew).length >= MATES) throw full();
    // Whoever deletes it is the one who gets in.
    if (!await change<Invite>(`invites/${id}`, (i) => (i ? null : undefined))) throw notAny();
    if (crew[me.id]) return { band };
    me.undo.push(() => quitBand(me.id, band));
    await change<Record<string, Mate>>(`crew/${band}`, (all) => {
      if (!all) throw notAny();
      if (Object.keys(all).length >= MATES) throw full();
      return { ...all, [me.id]: { role: 'member', name } };
    });
    await write({ [`mybands/${me.id}/${band}`]: 'member', ...(me.pass ? {} : { [`passes/${me.key}`]: { at: NOW } }), [`talk/${band}/${randomUUID()}`]: { by: me.id, name, kind: 'joined', text: 'joined', at: NOW } });
    // The owner may have deleted the band just now.
    if (!await bandAt(band)) {
      await write({ [`crew/${band}/${me.id}`]: null, [`mybands/${me.id}/${band}`]: null, [`talk/${band}`]: null });
      throw notAny();
    }
    await each(Object.keys(await read<Json>(`bandsongs/${band}`) ?? {}), (song) => letIn(song, band, [[me.id, name]]));
    return { band };
  }

  // --- Publishing ------------------------------------------------------------------------------

  const notOut = () => new Refusal(404, 'This song isn\'t published any more.');
  async function publishedAt(me: Person, ask: Json): Promise<{ id: string; it: Published }> {
    needsPass(me);
    const id = text(ask.id, UUID, 'link');
    const it = await read<Published>(`published/${id}`);
    if (!it || it.gone) throw notOut();
    return { id, it };
  }
  const filesOf = (it: Published | null | undefined): string[] => (it ? [...new Set([it.file, ...Object.values(it.sounds ?? {}).map((x) => x.file)])] : []);
  /** Who worked on an imported song there, and what its import had to say, is nobody else's business. The app expects the other two. */
  const unsigned = <T extends { origin?: object }>(p: T): T => (p.origin ? { ...p, origin: { ...p.origin, people: undefined, revisionId: '', song: undefined, notes: [] } } : p);
  /**
   * The song as it is saved now, with only what it plays: others get neither old takes nor their names. An imported one
   * also keeps `untouched`, the song as it came, because its sound is measured from that. The app says so before.
   */
  async function masterOf(song: string): Promise<{ text: string; sounds: NonNullable<Published['sounds']> }> {
    const notYet = () => new Refusal(409, 'Not all of this song is online yet, so others couldn\'t open a copy. Wait until its sounds are sent and try again.');
    const [key, there] = await Promise.all([read<string>(`saves/${song}/base/key`), read<Record<string, Sound>>(`sounds/${song}`)]);
    let project: { tracks: unknown[]; assets: Record<string, { cleaned?: { assetId?: string } }>; origin?: object; exactMix?: { untouched?: { origin?: object } } | null };
    try { project = JSON.parse(await read<string>(`saves/${song}/songs/${key}`) ?? 'null'); } catch { throw notYet(); }
    if (!project || !Array.isArray(project.tracks) || !project.assets || typeof project.assets !== 'object') throw notYet();
    const played = Object.keys(project.assets).filter((x) => uses(project, x));
    const sounds: NonNullable<Published['sounds']> = {};
    for (const name of played) {
      const sound = there?.[keyOf(name)];
      if (!sound?.ready) throw notYet();
      sounds[keyOf(name)] = { file: sound.file, bytes: sound.bytes };
    }
    const assets = Object.fromEntries(played.map((x) => {
      const { cleaned, ...asset } = project.assets[x]!;
      return [x, cleaned && played.includes(String(cleaned.assetId)) ? { ...asset, cleaned } : asset];
    }));
    const { exactMix } = project;
    return { text: JSON.stringify({ ...unsigned(project), assets, ...(exactMix?.untouched ? { exactMix: { ...exactMix, untouched: unsigned(exactMix.untouched) } } : {}) }), sounds };
  }
  /** First the song forgets it, so that whoever publishes at the same moment finds out afterwards. */
  async function takeDown(id: string): Promise<void> {
    const it = await read<Published>(`published/${id}`);
    if (!it) return;
    await change<Song>(`songs/${it.song}`, (s) => (s?.listen === id ? { ...s, listen: undefined } : undefined));
    // Marked first, so that nobody gets it any more, and deleted last: if this breaks off, it can still be found.
    let last: Published | null = null;
    await change<Published>(`published/${id}`, (x) => { last = x; return x && !x.gone ? { ...x, gone: true } : undefined; });
    if (!last) return;
    await write({ [`pictures/${id}`]: null, [`masters/${id}`]: null, [`reports/${id}`]: null });
    await release(filesOf(last), id);
    await change<Published>(`published/${id}`, (x) => (x?.gone ? null : undefined));
  }
  /** One name belongs to one person. Each claim is written anew, so that letting go of it in another tab finds out. */
  async function claim(me: Person, handle: string): Promise<void> {
    interface Name { id: string; claim: string }
    const take = () => change<Name>(`names/${handle}`, (x) => {
      if (x && x.id !== me.id) throw new Refusal(409, 'Someone else has this username. Choose another one.');
      return { id: me.id, claim: randomUUID() };
    });
    await take();
    /** Free again, if it is mine and not the one I have now. */
    const giveBack = (name: string) => change<Name>(`names/${name}`, async (x) => (x?.id === me.id && await read<string>(`people/${me.id}/handle`) !== name ? null : undefined));
    let old: string | null = null;
    await change<string>(`people/${me.id}/handle`, (x) => { old = x; return handle; });
    if (old && old !== handle) await giveBack(old);
    // Another tab may have let go of it between the two.
    try { await take(); } catch (e) { await change<string>(`people/${me.id}/handle`, (x) => (x === handle ? null : undefined)); throw e; }
    // Or it chose another one, and gave this one back before it was taken again here.
    await giveBack(handle);
  }

  const freeName = (person: string, handle: string) => change<{ id: string }>(`names/${handle}`, (x) => (x?.id === person ? null : undefined));

  // --- Deleting --------------------------------------------------------------------------------

  async function deleteSong(owner: string, song: string, joined = false): Promise<void> {
    // From now on nothing can be added: whoever does looks for this mark afterwards. The title stays, for when this breaks off.
    let band: string | undefined;
    await change<Song>(`songs/${song}`, (s) => { band = s?.band; return s && !s.gone ? { ...s, gone: true } : undefined; });
    const [members, invites, out] = await Promise.all([read<Record<string, Member>>(`members/${song}`), find<Invite>('invites', 'song', song), find<Published>('published', 'by', owner)]);
    // First everyone else is out. The owner stays in to the end: if this breaks off, it can be asked for again.
    const others = Object.keys(members ?? {}).filter((x) => x !== owner);
    await write({
      ...(band ? { [`bandsongs/${band}/${song}`]: null } : {}), [`here/${song}`]: null, ...Object.fromEntries(others.flatMap((x) => [[`members/${song}/${x}`, null], [`mine/${x}/${song}`, null]])), ...Object.fromEntries(invites.map(([i]) => [`invites/${i}`, null])),
    });
    for (const [id] of out.filter(([, x]) => x.song === song)) await takeDown(id);
    await release([...new Set(Object.values(await read<Record<string, Sound>>(`sounds/${song}`) ?? {}).map((x) => x.file))], song);
    await change<Together>('together', (all) => {
      if (!all) return;
      const songs = all[owner]?.songs ?? {};
      for (const [key, value] of Object.entries(songs)) if (value === song) {
        if (joined) songs[key] = true; else delete songs[key];
      }
      for (const p of Object.values(all)) {
        if (p.left) delete p.left[song];
        for (const [key, join] of Object.entries(p.joined ?? {})) if (join.song === song) delete p.joined![key];
      }
      return all;
    });
    await write(Object.fromEntries([...['songs', 'members', 'edits', 'saves', 'here', 'messages', 'sounds'].map((x) => `${x}/${song}`), `mine/${owner}/${song}`].map((x) => [x, null])));
  }
  async function deleteBand(band: string): Promise<void> {
    await change<Band>(`bands/${band}`, (b) => (b && !b.gone ? { ...b, gone: true } : undefined));
    const [invites, songs] = await Promise.all([find<Invite>('invites', 'band', band), read<Json>(`bandsongs/${band}`)]);
    if (invites.length) await write(Object.fromEntries(invites.map(([i]) => [`invites/${i}`, null])));
    await each(Object.keys(songs ?? {}), (song) => outOf(song, band));
    // The owner's own line goes last: if this breaks off, it can be asked for again.
    const crew = Object.keys(await read<Json>(`crew/${band}`) ?? {});
    await write(Object.fromEntries([...['bands', 'crew', 'bandsongs', 'talk', 'pictures'].map((x) => `${x}/${band}`), ...crew.map((x) => `mybands/${x}/${band}`)].map((x) => [x, null])));
  }
  /** What someone wrote there, to be written as deleted. */
  const saidBy = async (person: string, place: string): Promise<Json> => (
    Object.fromEntries(Object.entries(await read<Record<string, { by?: string }>>(place) ?? {}).filter(([, m]) => m.by === person).map(([key]) => [`${place}/${key}`, null]))
  );
  /** Who has been in a band longest, of `crew`. Not someone who is out of the studio, or on the way out. */
  async function heirOf(band: string, crew: Record<string, Mate>): Promise<string | undefined> {
    // Only the chat says when someone came. Whoever came back counts from then on.
    const came: Record<string, number> = {};
    for (const { by, kind, at } of Object.values(await read<Record<string, { by: string; kind?: string; at: number }>>(`talk/${band}`) ?? {})) if (kind === 'joined') came[by] = Math.max(came[by] ?? 0, at);
    for (const x of Object.keys(crew).sort((a, b) => (came[a] ?? 0) - (came[b] ?? 0))) {
      const who = await read<{ mail?: string; gone?: number }>(`people/${x}`);
      if (who?.mail && !who.gone && await read(`passes/${keyOf(who.mail)}`)) return x;
    }
    return undefined;
  }
  /**
   * Someone is out of a band for good. One of their own goes to whoever has been in it longest, or is deleted if there is
   * nobody. The crew decides who owns it, and nobody leaves it without a look at that: so whoever just got the band either
   * can't leave, or hands it on here too. The line of the band follows the crew.
   */
  async function quitBand(person: string, band: string): Promise<void> {
    const it = await read<Band>(`bands/${band}`);
    let own = false;
    let next: string | undefined;
    await change<Record<string, Mate>>(`crew/${band}`, async (all) => {
      own = it?.owner === person || all?.[person]?.role === 'owner';
      if (!all) return undefined;
      const others = without(all, person);
      // Chosen already, if this broke off here before.
      next = own && !it?.gone ? Object.keys(others).find((x) => others[x]!.role === 'owner') ?? await heirOf(band, others) : undefined;
      if (own) return next ? { ...others, [next]: { ...others[next]!, role: 'owner' } } : undefined;
      return all[person] ? others : undefined;
    });
    if (own && !next) await deleteBand(band);
    if (next) {
      const ownerNow = async () => Object.entries(await read<Record<string, Mate>>(`crew/${band}`) ?? {}).find(([, x]) => x.role === 'owner')?.[0];
      // Before the band says so too: from then on it isn't known any more who handed it on, and this couldn't be made up for.
      await write({ [`mybands/${next}/${band}`]: 'owner', ...Object.fromEntries((await find<Invite>('invites', 'band', band)).filter(([, i]) => i.by === person).map(([i]) => [`invites/${i}`, null])) });
      // The crew is read after the band: if the band was handed on again since, that changes the band too, and this starts over.
      await change<Band>(`bands/${band}`, async (b) => { const owner = b && !b.gone ? await ownerNow() : undefined; return owner ? { ...b!, owner } : undefined; });
      // They left or deleted it just now.
      if (await ownerNow() !== next) await write({ [`mybands/${next}/${band}`]: null });
    }
    await write({ [`mybands/${person}/${band}`]: null, ...await saidBy(person, `talk/${band}`) });
  }
  /** Their own songs are deleted. In those of others only their name and what they wrote in the chat go. */
  async function quitSong(person: string, song: string): Promise<void> {
    if (await read(`songs/${song}/owner`) === person) { await deleteSong(person, song); return; }
    await write({ [`members/${song}/${person}`]: null, [`here/${song}/${person}`]: null, [`mine/${person}/${song}`]: null, ...await saidBy(person, `messages/${song}`) });
  }
  /** Everything of theirs except the sign-in. False: there is more to do than fits in one request. */
  async function erase({ id, mail, verified }: Person): Promise<boolean> {
    const end = now() + 2 * SPAN;
    const keysIn = async (place: string) => Object.keys(await read<Json>(`${place}/${id}`) ?? {});
    const [bands, songs, sounds, reported, invites] = await Promise.all([
      keysIn('mybands'), keysIn('mine'), read<Record<string, Sound>>(`sounds/${id}`), keysIn('reported'), Promise.all([find<Invite>('invites', 'person', id), verified ? find<Invite>('invites', 'mail', mail) : []]),
    ]);
    const own = Object.entries(sounds ?? {});
    const work = [
      // First out of the bands, or a song that is moved into one now would come along.
      ...bands.map((band) => () => quitBand(id, band)), ...songs.map((song) => () => quitSong(id, song)),
      ...Array.from({ length: Math.ceil(own.length / 10) }, (_, i) => () => each(own.slice(i * 10, i * 10 + 10), ([asset, sound]) => letGo(`sounds/${id}/${asset}`, sound))),
    ];
    for (const [i, step] of work.entries()) {
      if (i && now() > end) return false;
      await step();
    }
    await forgetMatches(id);
    const published = async () => (await find<Published>('published', 'by', id)).map(([x]) => x);
    for (const x of await published()) await takeDown(x);
    const handle = await read<string>(`people/${id}/handle`);
    if (handle) await freeName(id, handle);
    // What stays is a number and a time, so that a sign-in that still works somewhere can't bring anything back.
    await write({
      [`people/${id}`]: { gone: NOW }, [`own/${id}`]: null, [`pictures/${id}`]: null, [`reported/${id}`]: null,
      ...Object.fromEntries([...reported.map((x) => `reports/${x}/${id}`), ...invites.flat().map(([x]) => `invites/${x}`)].map((x) => [x, null])),
    });
    // A request that began before may have added something.
    return !(await Promise.all([...['mybands', 'mine', 'sounds'].map(keysIn), published()])).some((x) => x.length);
  }
  /** The account was deleted while this request was under way, so what it still wrote goes as well. */
  async function undoLate(me: Person): Promise<void> {
    if (!await read(`people/${me.id}/gone`)) return;
    for (const undo of me.undo) await undo();
    // Accepting an invitation may have been what let them in.
    if (me.verified && !me.pass) await write({ [`passes/${me.key}`]: null });
    for (let i = 0; i < 5 && !await erase(me); i++);
    throw LEAVING();
  }

  // --- Songs brought over by more than one person ---------------------------------------------

  interface Matches {
    songs?: Record<string, true | string>;
    answers?: Record<string, boolean>;
    left?: Record<string, true>;
    joined?: Record<string, { song: string; owner: string }>;
  }
  // shortcut: compare the private index in one read for the invited group, partition by song if the group grows.
  type Together = Record<string, Matches>;
  const workWith = async (id: string) => {
    const p = await read<{ name?: string; handle?: string; mail?: string; gone?: number }>(`people/${id}`);
    if (p?.name && p.mail && !p.gone && await read(`passes/${keyOf(p.mail)}`)) return { id, name: p.name, handle: p.handle };
    return null;
  };
  /** Only the owner can set the base. An editor can put any origin into an edit or a named version. */
  async function imported(owner: string, key: string, song: string): Promise<boolean> {
    if ((await songAt(song))?.owner !== owner) return false;
    return sameBase(key, song);
  }
  async function sameBase(key: string, song: string): Promise<boolean> {
    const base = await read<string>(`saves/${song}/base/key`);
    if (!base || !UUID.test(base)) return false;
    const value = await read<string>(`saves/${song}/songs/${base}`);
    try {
      const origin = JSON.parse(value ?? 'null')?.origin;
      return origin?.app === 'bandlab' && origin.song === key && origin.people?.length !== 1;
    } catch { return false; }
  }
  const agreed = (all: Together, a: string, b: string) => all[a]?.answers?.[b] === true && all[b]?.answers?.[a] === true;
  /** Never follow a chain of agreements. Only this person's own agreement with the owner counts. */
  async function destination(all: Together, id: string, key: string, others: string[]) {
    const mine = all[id];
    const joined = mine?.joined?.[key];
    const ownSong = mine?.songs?.[key];
    const hosting = Object.values(all).some((p) => p.joined?.[key]?.owner === id);
    const candidates = [id, ...others.filter((x) => !hosting && agreed(all, id, x) && !all[x]?.joined?.[key]
      && !(typeof ownSong === 'string' && all[x]?.left?.[ownSong]))];
    const found = await Promise.all(candidates.map(async (owner) => {
      const song = all[owner]?.songs?.[key];
      if (typeof song !== 'string' || mine?.left?.[song] || (joined && (joined.song !== song || joined.owner !== owner))) return null;
      const [it, members] = await Promise.all([songAt(song), read<Record<string, Member>>(`members/${song}`)]);
      if (it?.owner !== owner || members?.[owner]?.role !== 'owner' || (members[id] && named(members[id]) === 'listener')) return null;
      return { song, owner, created: it.created, count: Object.keys(members).length, members };
    }));
    const own = found[0];
    const best = found.filter((x) => x !== null).sort((a, b) => b.count - a.count || a.created - b.created || (a.song < b.song ? -1 : 1))[0];
    if (!best) return {};
    if (own && own.count > 1 && found.some((x) => x && x !== own && x.count > 1)) return { apart: true };
    if (best.owner === id) return { shared: others.filter((x) => best.members[x] && all[x]?.joined?.[key]?.song === best.song) };
    return await imported(best.owner, key, best.song) ? { song: best.song, owner: best.owner } : {};
  }

  async function forgetMatches(id: string): Promise<void> {
    await change<Together>('together', (all) => {
      if (!all) return;
      delete all[id];
      for (const p of Object.values(all)) {
        if (p.answers) delete p.answers[id];
        for (const [key, join] of Object.entries(p.joined ?? {})) if (join.owner === id) delete p.joined![key];
      }
      return all;
    });
  }

  const jobs: Record<string, (me: Person, ask: Json) => Promise<unknown>> = {
    async matches(me, ask) {
      needsPass(me);
      needsName(me);
      if (!ask.songs || typeof ask.songs !== 'object' || Array.isArray(ask.songs)) throw new Refusal(400, 'Send a list of songs.');
      const entries = Object.entries(ask.songs);
      if (entries.length > SONGS) throw new Refusal(400, 'Send at most 500 songs.');
      const checked = new Map<string, true | string>();
      const known = await read<Matches>(`together/${me.id}`);
      await each(entries, async ([key, value]) => {
        text(key, UUID, 'song');
        const song = value === true ? true : text(value, UUID, 'song');
        if (song !== true && known?.songs?.[key] !== song && !await imported(me.id, key, song)) throw PRIVATE();
        checked.set(key, song);
      });
      await change<Matches>(`together/${me.id}`, (old) => {
        const songs = { ...old?.songs };
        let changed = false;
        for (const [key, value] of checked) {
          if (songs[key] && (value === true || songs[key] === value)) continue;
          songs[key] = value;
          changed = true;
        }
        if (Object.keys(songs).length > SONGS) throw new Refusal(409, 'You can compare at most 500 songs.');
        if (changed) return { ...old, songs };
      });
      const all = await read<Together>('together') ?? {};
      const mine = all[me.id];
      const people: { id: string; name: string; handle?: string; same: string[]; answer?: boolean; agreed: boolean }[] = [];
      const keys = [...checked.keys()];
      for (const [id, p] of Object.entries(all)) {
        if (id === me.id) continue;
        const same = keys.filter((key) => p.songs?.[key] && mine?.songs?.[key]);
        if (!same.length) continue;
        const person = await workWith(id);
        if (person) people.push({ ...person, same, answer: mine?.answers?.[id], agreed: agreed(all, me.id, id) });
      }
      const plans: Json = {};
      await each(keys, async (key) => {
        const others = people.filter((p) => p.agreed && p.same.includes(key)).map((p) => p.id);
        if (others.length) plans[key] = await destination(all, me.id, key, others);
      });
      return { people, plans };
    },
    async together(me, ask) {
      needsPass(me);
      needsName(me);
      const id = text(ask.person, PERSON, 'person');
      const yes = ask.yes;
      if (typeof yes !== 'boolean' || id === me.id) throw PRIVATE();
      await change<Together>('together', async (all) => {
        const mine = all?.[me.id];
        if (!all || !mine || !Object.keys(mine.songs ?? {}).some((k) => all[id]?.songs?.[k]) || !await workWith(id)) throw PRIVATE();
        mine.answers = { ...mine.answers, [id]: yes };
        return all;
      });
      return {};
    },
    async joinSong(me, ask) {
      needsPass(me);
      const name = needsName(me);
      const song = text(ask.song, UUID, 'song');
      const key = text(ask.key, UUID, 'song');
      let owner = '';
      await change<Together>('together', async (all) => {
        const mine = all?.[me.id];
        if (!all || !mine?.songs?.[key]) throw PRIVATE();
        const others = Object.keys(all).filter((id) => all[id]?.songs?.[key] && agreed(all, me.id, id));
        const active = await Promise.all(others.map(workWith));
        const chosen = await destination(all, me.id, key, active.flatMap((p) => p ? [p.id] : []));
        if (chosen.song !== song || !chosen.owner || !await workWith(me.id)) throw PRIVATE();
        owner = chosen.owner;
        mine.joined = { ...mine.joined, [key]: { song, owner } };
        return all;
      });

      const message = hash(`joined ${song} ${me.id}`);
      let added = false;
      try {
        added = await change<Record<string, Member>>(`members/${song}`, (members) => {
          if (members?.[owner]?.role !== 'owner') throw PRIVATE();
          if (!members[me.id]) return { ...members, [me.id]: { role: 'editor', name } };
          if (named(members[me.id]) !== 'editor') throw PRIVATE();
          return;
        });
        await write({
          [`mine/${me.id}/${song}`]: 'editor',
          ...(added && { [`messages/${song}/${message}`]: { by: me.id, name, kind: 'joined', text: 'joined', at: NOW } }),
        });
        const [a, b, valid, role, all] = await Promise.all([
          workWith(me.id), workWith(owner), imported(owner, key, song), roleIn(song, me.id), read<Together>('together'),
        ]);
        const mine = all?.[me.id], join = mine?.joined?.[key];
        if (!a || !b || !valid || role !== 'editor' || !all || !agreed(all, me.id, owner) || !mine?.songs?.[key]
          || all[owner]?.songs?.[key] !== song || mine.left?.[song] || join?.owner !== owner || join.song !== song) throw PRIVATE();
        return { song };
      } catch (e) {
        if (added) await write({ [`mine/${me.id}/${song}`]: null, [`members/${song}/${me.id}`]: null, [`messages/${song}/${message}`]: null });
        await change<Matches>(`together/${me.id}`, (mine) => {
          if (mine?.joined?.[key]?.song !== song) return;
          delete mine.joined[key];
          return mine;
        });
        throw e;
      }
    },
    /** The rules close writes while the owner stays in. Only the holder of this mark may commit or undo it. */
    async retire(me, ask) {
      needsPass(me);
      const song = text(ask.song, UUID, 'song');
      const path = `songs/${song}`;
      const it = await read<Song>(path);
      if (!it) return {};
      if (it.owner !== me.id || (ask.resume !== true && it.created !== ask.created)) throw PRIVATE();
      // Once committed, cleanup no longer needs the shared song or access to it.
      if (it.gone && it.retiring) {
        await deleteSong(me.id, song, true);
        return {};
      }
      const unlock = (mark: string) => change<Song>(path, (s) => s?.retiring === mark && !s.gone ? { ...s, retiring: undefined } : undefined);
      if (ask.resume === true) {
        if (it.retiring) await unlock(it.retiring);
        return { kept: true };
      }
      const to = text(ask.to, UUID, 'song');
      const mark = randomUUID();
      if (it.gone || song === to) throw PRIVATE();
      if (it.band || it.listen || await rulesNow() !== 'current') return { kept: true };
      const check = async () => {
        const mine = await read<Matches>(`together/${me.id}`);
        const entry = Object.entries(mine?.joined ?? {}).find(([, join]) => join.song === to);
        if (!entry || mine?.songs?.[entry[0]] !== song || mine.left?.[to]) throw PRIVATE();
        const [key, { owner }] = entry;
        const [members, versions, messages, last, role, shared, own, pass] = await Promise.all([
          read<Record<string, Member>>(`members/${song}`), read<Record<string, { name?: string }>>(`saves/${song}/list`),
          read<Record<string, { by?: string; kind?: string }>>(`messages/${song}`), read<number>(`edits/${song}/last`),
          roleIn(to, me.id), imported(owner, key, to), sameBase(key, song), workWith(owner),
        ]);
        if (!own || !shared || !pass || role !== 'editor' || members?.[me.id]?.role !== 'owner' || Object.keys(members).length !== 1
          || Object.values(versions ?? {}).some((v) => v.name) || Object.values(messages ?? {}).some((m) => m.by && m.kind !== 'joined')
          || last === null || last !== ask.number) return false;
        if (ask.check === true || (!last && ask.changed === false)) return true;
        return typeof ask.client === 'string' && UUID.test(ask.client) && await read(`edits/${to}/clients/${ask.client}/uid`) === me.id;
      };
      if (ask.check === true) return { kept: !await check() };
      if (!await change<Song>(path, (s) => s?.owner === me.id && s.created === it.created && !s.gone && !s.band && !s.listen
        ? { ...s, retiring: mark } : undefined)) return { kept: true };
      let committed = false;
      try {
        if (await check()) committed = await change<Song>(path, (s) => s?.retiring === mark && !s.gone && !s.band && !s.listen
          ? { ...s, gone: true } : undefined);
      } finally {
        if (!committed) await unlock(mark);
      }
      if (!committed) {
        const current = await read<Song>(path);
        if (!current) return {};
        if (current.retiring) throw new Refusal(503, 'Another device is checking this song. Try again.');
        return { kept: true };
      }
      await deleteSong(me.id, song, true);
      return {};
    },

    /** Who I am here. With `name`, that is what others see from now on. */
    async who(me, ask) {
      if (me.gone) return { verified: me.verified, invited: false, admin: false, name: null, leaving: true };
      const invited = me.pass || (me.verified && (await waiting(me)).some(([, i]) => i.opens));
      let { name } = me;
      if (ask.name !== undefined) {
        if (!invited) needsPass(me);
        name = words(ask.name, 80);
        if (!name) throw new Refusal(400, 'Type a name.');
        const to = name;
        await write({ [`people/${me.id}/name`]: to });
        await each(Object.keys(await read<Json>(`mine/${me.id}`) ?? {}), (song) => change<Member>(`members/${song}/${me.id}`, (m) => (m ? { ...m, name: to } : undefined)));
        for (const band of Object.keys(await read<Json>(`mybands/${me.id}`) ?? {})) await change<Mate>(`crew/${band}/${me.id}`, (m) => (m ? { ...m, name: to } : undefined));
      }
      return { verified: me.verified, invited, admin: me.admin, ...(me.owner ? { owner: true } : {}), name, ...(me.handle ? { handle: me.handle } : {}) };
    },
    async room(me) {
      needsPass(me);
      const s = await read<Store>('store');
      const { on, bytes } = dayOf(s);
      return { used: taken(s), total: ROOM, queued: QUEUE_ROOM, day: { used: bytes, total: DAY_ROOM, again: nextDay(on) } };
    },

    /** With `key`, asking again with the same one gives the same song, for when the answer got lost or another device was first. `since`: when it was made then. */
    async create(me, ask) {
      needsPass(me);
      const name = needsName(me);
      await pair();
      let song: string = randomUUID();
      if (ask.key !== undefined) {
        // Made from who asks too, so that nobody can choose an id that is someone else's.
        const h = hash(`${me.id} ${text(ask.key, UUID, 'song')}`);
        song = [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join('-');
      }
      me.undo.push(() => deleteSong(me.id, song));
      const about = { title: words(ask.title, 256) || 'Untitled song', owner: me.id, by: name };
      const rest = { [`members/${song}/${me.id}`]: { role: 'owner', name }, [`edits/${song}`]: { last: 0, at: NOW } };
      /** It is there already. Without its owner in it, whoever made it was cut off right after that. */
      const known = async (there: Song) => {
        if (there.gone || there.retiring) throw new Refusal(503, 'This song is just being taken offline. Try again in a moment.');
        if (!await read(`members/${song}/${me.id}`)) await write(rest);
        return { song, since: there.created };
      };
      const old = ask.key === undefined ? null : await read<Song>(`songs/${song}`);
      if (old) return known(old);
      await placeFor(me, song);
      try {
        if (ask.key === undefined) await write({ [`songs/${song}`]: { ...about, created: NOW }, ...rest });
        else {
          // Two devices can ask in the same moment, and only one of them may fill it.
          const first: { there?: Song } = {};
          const made = await change<Song>(`songs/${song}`, (s) => { first.there = s ?? undefined; return s ? undefined : { ...about, created: now() }; });
          if (!made) return await known(first.there!);
          await write(rest);
        }
      } catch (e) {
        if (!await read(`songs/${song}`)) await write({ [`mine/${me.id}/${song}`]: null });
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
      await deleteSong(me.id, song);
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
      if (dropped) await releaseUnused([there.file], song);
      return { dropped };
    },

    /** To a song or a band: for an address, for a username, or as a link for one person. */
    async invite(me, ask) {
      const [to, id] = await inviting(me, ask);
      const role = to === 'band' ? 'editor' : text(ask.role, /^(editor|listener)$/, 'role') as Role;
      const handle = ask.handle === undefined ? undefined : handleOf(ask.handle);
      const mail = ask.mail === undefined ? undefined : text(mailOf(ask.mail), MAIL, 'email address');
      if (mail && mail.length > 254) throw new Refusal(400, 'This isn\'t a valid email address.');
      if (mail === me.mail) throw new Refusal(400, 'You can\'t invite yourself.');
      // Usernames are there to be seen, so it may say that there is no such person.
      const person = handle && !mail ? await personCalled(handle) : undefined;
      if (person === me.id) throw new Refusal(400, 'You can\'t invite yourself.');
      const sent = await find<Invite>('invites', to, id);
      // A new one for the same person takes the place of the old one.
      const old = sent.filter(([, i]) => i.until <= now() || (mail && i.mail === mail) || (person && i.person === person));
      if (sent.length - old.length >= INVITES) throw new Refusal(409, `${INVITES} invitations to this ${to} have no answer yet. Take some back first.`);
      const code = randomBytes(24).toString('base64url');
      const title = to === 'song' ? (await songAt(id))?.title : (await bandAt(id))?.name;
      if (!title) throw to === 'song' ? PRIVATE() : CLOSED();
      const made: Invite = {
        [to]: id, title, role, by: me.id, sender: needsName(me), until: now() + (mail || person ? 30 : 7) * DAY, ...(mail ? { mail, ...(me.admin ? { opens: true } : {}) } : person ? { person, handle } : {}),
      };
      // The same answer for every address: whether someone is in this studio is nobody's business.
      const takeBack = () => write({ [`invites/${hash(code)}`]: null });
      me.undo.push(takeBack);
      await write({ ...Object.fromEntries(old.map(([i]) => [`invites/${i}`, null])), [`invites/${hash(code)}`]: made });
      // The song or band was deleted or handed on, or that person is gone, just now.
      if ((await (to === 'song' ? songAt(id) : bandAt(id)))?.owner !== me.id) { await takeBack(); throw to === 'song' ? PRIVATE() : CLOSED(); }
      if (person && await read(`people/${person}/gone`)) { await takeBack(); throw new Refusal(404, `Nobody has the username ${handle}.`); }
      return { code };
    },
    /** The invitations to a song or band that have no answer yet. */
    async sent(me, ask) {
      return (await find<Invite>('invites', ...await inviting(me, ask))).filter(([, i]) => i.until > now()).map(([id, { mail, handle, role, until }]) => ({ id, mail: mail ?? null, ...(handle ? { handle } : {}), role, until })).sort((a, b) => b.until - a.until);
    },
    /** Those that wait for me. */
    async waiting(me) {
      return me.verified ? (await waiting(me)).map(([id, { song, band, title, role, sender, until }]) => ({ id, song, band, title, role, sender, until })) : [];
    },
    /** With the code from a link, or with the id of one that is for me. */
    async accept(me, ask) {
      const id = ask.id === undefined ? hash(text(ask.code, /^[\w-]{1,200}$/, 'invitation')) : text(ask.id, HASH, 'invitation');
      const it = await read<Invite>(`invites/${id}`);
      if (!it || it.until <= now() || (ask.id !== undefined && !it.mail && !it.person)) throw notAny();
      if (!me.verified) throw new Refusal(403, 'Open the link in the email we sent you first.');
      if (it.mail && it.mail !== me.mail) throw new Refusal(403, 'This invitation is for another email address. Sign in with the address it was sent to.');
      if (it.person && it.person !== me.id) throw new Refusal(403, 'This invitation is for someone else.');
      if (!me.pass && !it.opens) needsPass(me);
      const name = needsName(me);
      if (it.band) return join(me, name, id, it);
      const { song = '', role } = it;
      // Trying out one's own link doesn't use it up.
      if (it.by === me.id) return { song };
      if ((await songAt(song))?.owner !== it.by) throw notAny();
      const row = await read<Member>(`members/${song}/${me.id}`);
      const old = named(row);
      // Whoever deletes it is the one who gets in.
      if (!await change<Invite>(`invites/${id}`, (i) => (i ? null : undefined))) throw notAny();
      if (old) {
        // A link has no address, so whoever was given less could have kept one. Only what was sent to this person gives them more.
        const more = (m: Member | null) => (m && RANK[named(m) ?? 'listener'] < RANK[role] ? m.band ? { ...m, own: role } : { ...m, role } : undefined);
        if ((it.mail || it.person) && await change<Member>(`members/${song}/${me.id}`, more)) await write({ [`mine/${me.id}/${song}`]: role });
        return { song };
      }
      // In it through a band so far. From now on also by name, which stays when they leave the band.
      if (row && await change<Member>(`members/${song}/${me.id}`, (m) => (m?.band ? { ...m, own: role } : undefined))) return { song };
      const message = randomUUID();
      await write({
        [`members/${song}/${me.id}`]: { role, name }, [`mine/${me.id}/${song}`]: role, ...(me.pass ? {} : { [`passes/${me.key}`]: { at: NOW } }),
        [`messages/${song}/${message}`]: { by: me.id, name, kind: 'joined', text: 'joined', at: NOW },
      });
      // The owner may have deleted the song just now.
      if (!await songAt(song)) {
        await write({ [`members/${song}/${me.id}`]: null, [`messages/${song}/${message}`]: null, [`mine/${me.id}/${song}`]: null });
        throw notAny();
      }
      return { song };
    },
    /** Take back one I sent, or say no to one I got. */
    async end(me, ask) {
      const id = text(ask.id, HASH, 'invitation');
      const it = await read<Invite>(`invites/${id}`);
      if (!it || !me.verified || !(it.mail === me.mail || it.person === me.id || (me.pass && (it.band ? await read<string>(`crew/${it.band}/${me.id}/role`) : await roleIn(it.song!, me.id)) === 'owner'))) throw notAny();
      await write({ [`invites/${id}`]: null });
      return {};
    },
    /** The owner hears how many links are about: whoever is given less could leave and come back with one. */
    async role(me, ask) {
      const song = await songOf(me, ask, ['owner']);
      const person = text(ask.person, PERSON, 'person');
      const role = text(ask.role, /^(editor|listener)$/, 'role') as Role;
      if (!await change<Member>(`members/${song}/${person}`, (m) => { if (m?.band) throw throughBand(); return m && m.role !== 'owner' ? { ...m, role } : undefined; })) throw new Refusal(404, 'This person is no longer in the song.');
      const { taken: old, links } = await sentTo('song', song, person);
      await write({ [`mine/${person}/${song}`]: role, ...old });
      // They left just now.
      if (!await read(`members/${song}/${person}`)) await write({ [`mine/${person}/${song}`]: null });
      return { links };
    },
    /** The owner removes anyone else, and everyone else themselves. The owner hears how many links could still let them in again. */
    async remove(me, ask) {
      const person = text(ask.person, PERSON, 'person');
      const song = await songOf(me, ask, person === me.id ? ['editor', 'listener'] : ['owner']);
      const [{ taken: old, links }, row, band] = await Promise.all([sentTo('song', song, person), read<Member>(`members/${song}/${person}`), read<string>(`songs/${song}/band`)]);
      if (row && (!row.band || row.band !== band || row.own)) await change<Matches>(`together/${person}`, (mine) => {
        for (const [key, join] of Object.entries(mine?.joined ?? {})) if (join.song === song) delete mine!.joined![key];
        return { ...mine, left: { ...mine?.left, [song]: true } };
      });
      if (row?.band && row.band === band) {
        // Only what they were given by name can end here.
        if (!row.own) throw throughBand();
        await change<Member>(`members/${song}/${person}`, (m) => (m?.band ? { ...m, own: undefined } : m && null));
        await write(person === me.id ? {} : old);
        return person === me.id ? {} : { links };
      }
      await write({ [`members/${song}/${person}`]: null, [`mine/${person}/${song}`]: null, [`here/${song}/${person}`]: null, ...(person === me.id ? {} : old) });
      return person === me.id ? {} : { links };
    },

    // --- Bands

    async bandNew(me, ask) {
      needsPass(me);
      const name = needsName(me);
      const title = words(ask.name, 80);
      if (!title) throw new Refusal(400, 'Type a name for the band.');
      const picture = ask.picture === undefined ? null : pictureOf(ask.picture);
      const band = randomUUID();
      me.undo.push(async () => { await deleteBand(band); await write({ [`mybands/${me.id}/${band}`]: null }); });
      await change<Record<string, Mate['role']>>(`mybands/${me.id}`, (all) => {
        if (Object.values(all ?? {}).filter((r) => r === 'owner').length >= BANDS) throw new Refusal(409, `You have ${BANDS} bands, and that is the most. Delete an old one first.`);
        return { ...all, [band]: 'owner' };
      });
      try {
        await write({ [`bands/${band}`]: { name: title, owner: me.id, created: NOW, ...(picture ? { pictured: NOW } : {}) }, [`crew/${band}/${me.id}`]: { role: 'owner', name }, [`pictures/${band}`]: picture });
      } catch (e) {
        await write({ [`mybands/${me.id}/${band}`]: null });
        throw e;
      }
      return { band };
    },
    /** Another name or picture. */
    async bandEdit(me, ask) {
      const band = await crewOf(me, ask, true);
      const name = ask.name === undefined ? undefined : words(ask.name, 80);
      if (name === '') throw new Refusal(400, 'Type a name for the band.');
      const picture = ask.picture === undefined ? undefined : pictureOf(ask.picture);
      const done = await change<Band>(`bands/${band}`, (b) => (b && !b.gone ? { ...b, ...(name ? { name } : {}), ...(picture === undefined ? {} : { pictured: picture ? now() : undefined }) } : undefined));
      if (!done) throw CLOSED();
      if (picture !== undefined) await write({ [`pictures/${band}`]: picture });
      // Deleted just now.
      if (picture && !await bandAt(band)) await write({ [`pictures/${band}`]: null });
      return {};
    },
    /** The owner removes anyone else, and everyone else themselves. Their own songs go with them. */
    async bandOut(me, ask) {
      const person = text(ask.person, PERSON, 'person');
      const band = await crewOf(me, ask, person !== me.id);
      const owns = () => new Refusal(409, 'The owner can\'t leave the band. Delete it instead.');
      if ((await read<Band>(`bands/${band}`))?.owner === person) throw owns();
      const { taken: old, links } = await sentTo('band', band, person);
      const own = Object.entries(await read<Record<string, string>>(`bandsongs/${band}`) ?? {}).filter(([, owner]) => owner === person).map(([song]) => song);
      const out: Json = {};
      await each(own, async (song) => {
        out[`bandsongs/${band}/${song}`] = null;
        // ponytail: if its owner moves it to another band in this very moment, it is in none, and has to be moved again.
        if (await read<string>(`songs/${song}/band`) === band) out[`songs/${song}/band`] = null;
      });
      // With this one write their songs are closed to the band. If it breaks off here they are still in it, and it can be asked for again.
      await write({ ...out, ...(person === me.id ? {} : old) });
      // And with this one the band is closed to them, unless it was handed to them just now.
      await change<Record<string, Mate>>(`crew/${band}`, (all) => { if (all?.[person]?.role === 'owner') throw owns(); return all?.[person] ? without(all, person) : undefined; });
      await write({ [`mybands/${person}/${band}`]: null });
      await each(own, (song) => letOut(song, band));
      // Looked up again: one of theirs may have come in just before.
      await each(Object.entries(await read<Record<string, string>>(`bandsongs/${band}`) ?? {}), ([song, owner]) => (owner === person ? outOf(song, band) : letOut(song, band, [person])));
      return person === me.id ? {} : { links };
    },
    /** Every song goes back to who owns it. */
    async bandEnd(me, ask) {
      const band = await crewOf(me, ask, true);
      await deleteBand(band);
      return {};
    },
    /** The owner of a song moves it into a band they are in, or with null out of the one it is in. */
    async bandSong(me, ask) {
      const song = await songOf(me, ask, ['owner']);
      if (ask.band === null) { await outOf(song); return {}; }
      const band = await crewOf(me, ask);
      let was: string | undefined;
      if (!await change<Song>(`songs/${song}`, (s) => { was = s?.band; return s && !s.gone && !s.retiring ? { ...s, band } : undefined; })) throw PRIVATE();
      if (was && was !== band) { await write({ [`bandsongs/${was}/${song}`]: null }); await letOut(song, was); }
      try {
        // After the song itself: whoever joins now finds it here and may count on the rest.
        await change<Record<string, string>>(`bandsongs/${band}`, (all) => {
          if (!all?.[song] && Object.keys(all ?? {}).length >= BAND_SONGS) throw new Refusal(409, `This band has ${BAND_SONGS} songs, and that is the most.`);
          return { ...all, [song]: me.id };
        });
        const [crew, there] = await Promise.all([read<Record<string, Mate>>(`crew/${band}`), bandAt(band)]);
        if (!there || !crew?.[me.id]) throw CLOSED();
        await letIn(song, band, Object.entries(crew).filter(([id]) => id !== me.id).map(([id, { name }]) => [id, name]));
      } catch (e) { await outOf(song, band); throw e; }
      return {};
    },

    // --- Profiles and published songs

    /** What stands on my own profile, besides the name. */
    async describe(me, ask) {
      needsPass(me);
      needsName(me);
      const handle = ask.handle === undefined ? undefined : handleOf(ask.handle);
      const to: Json = {
        ...(ask.about === undefined ? {} : { [`people/${me.id}/about`]: lines(ask.about, 1000) || null }), ...(ask.picture === undefined ? {} : { [`pictures/${me.id}`]: pictureOf(ask.picture) }),
      };
      if (handle) { me.undo.push(() => freeName(me.id, handle)); await claim(me, handle); }
      if (Object.keys(to).length) await write(to);
      return {};
    },
    /** Someone's profile by their username, or my own without one. Never an address, and no way to look for people. */
    async profile(me, ask) {
      needsPass(me);
      const id = ask.handle === undefined ? me.id : await personCalled(handleOf(ask.handle));
      const [who, picture, out] = await Promise.all([read<{ name?: string; handle?: string; about?: string }>(`people/${id}`), read<string>(`pictures/${id}`), find<Published>('published', 'by', id)]);
      return {
        id, name: who?.name ?? '', handle: who?.handle ?? null, about: who?.about ?? '', picture,
        songs: out.filter(([, x]) => !x.gone).map(([x, { name, at, seconds, copy }]) => ({ id: x, name, at, seconds, copy: !!copy })).sort((a, b) => b.at - a.at),
      };
    },
    /**
     * Puts a mix that was sent like a sound of the song on the owner's profile, or a newer one in its place. Without
     * `asset` only the words and the permission change. With `copy` the song as it is saved now is kept with it.
     */
    async publish(me, ask) {
      const song = await songOf(me, ask, ['owner']);
      needsName(me);
      const name = words(ask.name, 256);
      if (!name) throw new Refusal(400, 'Type a name for the song.');
      const about = lines(ask.text, 1000);
      const picture = ask.picture === undefined ? undefined : pictureOf(ask.picture);
      const asset = ask.asset === undefined ? undefined : text(ask.asset, /^published-mix-[0-9a-f]{16}$/, 'mix');
      const { seconds } = ask;
      if (asset && !(typeof seconds === 'number' && seconds > 0 && seconds <= 86_400)) throw new Refusal(400, 'This mix has no length.');
      let mix: Sound | undefined;
      if (asset) {
        const there = await read<Sound>(`sounds/${song}/${asset}`);
        const file = there && await read<Stored>(`files/${there.file}`);
        // Editors can send sounds under any name, but only what the owner sent goes out as theirs.
        if (!there || !file?.ready || file.gone || file.by !== me.id || !asset.endsWith(file.sha.slice(0, 16))) throw new Refusal(409, 'The mix didn\'t arrive completely. Publish it again.');
        if (file.bytes > MIX || file.packed || !/^audio\/(mpeg|mp4)$/.test(file.type)) throw new Refusal(400, 'Only an MP3 or M4A file of up to 40 MB can be published.');
        mix = there;
      }
      const fresh = randomUUID();
      let id = '';
      if (!await change<Song>(`songs/${song}`, (s) => { id = s?.listen ?? fresh; return s && !s.gone && !s.retiring ? { ...s, listen: id } : undefined; })) throw PRIVATE();
      const old = await read<Published>(`published/${id}`);
      const file = mix?.file ?? old?.file;
      const nothing = async (e: unknown): Promise<never> => {
        if (!await read(`published/${id}`)) await change<Song>(`songs/${song}`, (s) => (s?.listen === id ? { ...s, listen: undefined } : undefined));
        throw e;
      };
      if (!file) return nothing(new Refusal(400, 'The mix is missing.'));
      const copy = ask.copy === true;
      const master = copy && (mix || !old?.copy) ? await masterOf(song).catch(nothing) : undefined;
      const key = master ? randomUUID() : copy ? old!.master! : undefined;
      const sounds = master ? master.sounds : copy ? old!.sounds : undefined;
      const wanted = [...new Set([file, ...Object.values(sounds ?? {}).map((x) => x.file)])];
      const held: string[] = [];
      /** Taken down, or the song deleted, just now. */
      const ended = async (): Promise<never> => {
        await takeDown(id);
        await release(held, id);
        await write({ [`pictures/${id}`]: null, [`masters/${id}`]: null });
        throw notOut();
      };
      let all = true;
      await each(wanted, async (x) => { if (await holds(x, id)) held.push(x); else all = false; });
      let last: Published | null = null;
      if (!all) {
        // What is out already keeps its files.
        const out = filesOf(await read<Published>(`published/${id}`));
        await release(held.filter((x) => !out.includes(x)), id);
        return nothing(new Refusal(409, 'Something in this song changed just now. Publish it again.'));
      }
      if (master) await write({ [`masters/${id}/${key}`]: master.text });
      const people = Object.values(await read<Record<string, Member>>(`members/${song}`) ?? {}).sort((a, b) => RANK[b.role] - RANK[a.role]).map((m) => m.name).slice(0, 50);
      const put = await change<Published>(`published/${id}`, async (x) => {
        last = x;
        // Taking it down makes the song forget it first, so a link that ended can't come back here.
        if ((await songAt(song))?.listen !== id) return undefined;
        const from = mix ? { file, bytes: mix.bytes, seconds: seconds as number, at: now() } : { file, bytes: (x ?? old)!.bytes, seconds: (x ?? old)!.seconds, at: (x ?? old)!.at };
        return { by: me.id, song, name, people, ...from, ...(about ? { text: about } : {}), ...(copy ? { copy, master: key, sounds } : {}) };
      });
      if (!put) return ended();
      const before = last as Published | null;
      await write({ ...(picture === undefined ? {} : { [`pictures/${id}`]: picture }), ...(before?.master && before.master !== key ? { [`masters/${id}/${before.master}`]: null } : {}) });
      await release(filesOf(before).filter((x) => !wanted.includes(x)), id);
      // From here on the mix belongs to what is published, not to the song. Older ones that never got this far go too.
      const mixes = Object.entries(await read<Record<string, Sound>>(`sounds/${song}`) ?? {}).filter(([x]) => x.startsWith(MIXED));
      if (mixes.length) {
        await write(Object.fromEntries(mixes.map(([x]) => [`sounds/${song}/${x}`, null])));
        await releaseUnused(mixes.map(([, x]) => x.file), song);
      }
      if ((await songAt(song))?.listen !== id) return ended();
      return { id };
    },
    async unpublish(me, ask) {
      needsPass(me);
      const id = text(ask.id, UUID, 'link');
      // Also one where this broke off before.
      if (await read<string>(`published/${id}/by`) !== me.id) throw notOut();
      await takeDown(id);
      return {};
    },
    /** What the page of a published song says. */
    async listen(me, ask) {
      const { id, it: { by, name, text: about = '', people = [], seconds, at, copy } } = await publishedAt(me, ask);
      const [picture, who] = await Promise.all([read<string>(`pictures/${id}`), read<{ name?: string; handle?: string }>(`people/${by}`)]);
      return { id, name, text: about, picture, people, seconds, at, copy: !!copy, mine: by === me.id, by: { name: who?.name ?? '', handle: who?.handle ?? null } };
    },
    /** Links to the mix, and to nothing else. */
    async play(me, ask) {
      const { file } = (await publishedAt(me, ask)).it;
      const it = await read<Stored>(`files/${file}`);
      if (!it?.ready || it.gone) throw notOut();
      return linksTo(it, file);
    },
    /** A new song of my own out of a published one. It shares the stored sounds, which stay as long as either needs them. */
    async copy(me, ask) {
      const { id, it } = await publishedAt(me, ask);
      const name = needsName(me);
      const refused = () => new Refusal(403, 'Whoever published this song doesn\'t allow copies of it.');
      if (!it.copy || !it.master) throw refused();
      const [doc, who] = await Promise.all([read<string>(`masters/${id}/${it.master}`), read<string>(`people/${it.by}/name`)]);
      if (!doc) throw notOut();
      const from = { name: it.name, by: who ?? 'someone' };
      const title = `Copy of ${from.name} by ${from.by}`.slice(0, 256);
      const project = JSON.stringify({ ...JSON.parse(doc) as Json, id: randomUUID(), name: title });
      const [song, key] = [randomUUID(), randomUUID()];
      me.undo.push(() => deleteSong(me.id, song));
      await placeFor(me, song);
      const held: string[] = [];
      try {
        let all = true;
        await each([...new Set(Object.values(it.sounds ?? {}).map((x) => x.file))], async (x) => { if (await holds(x, song)) held.push(x); else all = false; });
        // It may have been taken down or closed for copies since it was asked for.
        const still = await read<Published>(`published/${id}`);
        if (!still || still.gone) throw notOut();
        if (!still.copy) throw refused();
        if (!all) throw new Refusal(409, 'This song changed just now. Try again.');
        await write({
          [`songs/${song}`]: { title, owner: me.id, by: name, created: NOW, from }, [`members/${song}/${me.id}`]: { role: 'owner', name }, [`edits/${song}`]: { last: 0, at: NOW },
          [`sounds/${song}`]: Object.fromEntries(Object.entries(it.sounds ?? {}).map(([x, sound]) => [x, { ...sound, ready: true }])),
          [`saves/${song}`]: { base: { key, number: 0 }, list: { [key]: { number: 0, by: me.id, at: NOW } }, songs: { [key]: project } },
        });
      } catch (e) {
        await release(held, song);
        await write({ [`mine/${me.id}/${song}`]: null });
        throw e;
      }
      return { song };
    },

    // --- Reports, and the end of an account

    /** One for each song and person, also after it was looked at. */
    async report(me, ask) {
      const { id, it } = await publishedAt(me, ask);
      const name = needsName(me);
      if (it.by === me.id) throw new Refusal(400, 'This is your own song.');
      const reason = text(ask.reason, /^(rights|hurts|law|other)$/, 'reason');
      const said = lines(ask.text, 500);
      if (reason === 'other' && !said) throw new Refusal(400, 'Write what is wrong with the song.');
      const place = `reported/${me.id}`;
      me.undo.push(() => write({ [`reports/${id}/${me.id}`]: null }));
      await change<Record<string, number>>(place, (all) => {
        if (all?.[id]) throw new Refusal(409, 'You have already reported this song.');
        if (Object.values(all ?? {}).filter((at) => at > now() - DAY).length >= REPORTS) throw new Refusal(429, `You can report ${REPORTS} songs a day. Try again tomorrow.`);
        return { ...all, [id]: now() };
      });
      try { await write({ [`reports/${id}/${me.id}`]: { reason, ...(said ? { text: said } : {}), name, at: NOW } }); } catch (e) { await write({ [`${place}/${id}`]: null }); throw e; }
      // Taken down just now.
      if (!await read(`published/${id}/by`)) await write({ [`reports/${id}`]: null });
      return {};
    },
    /** The open ones, by song. */
    async reports(me) {
      needsOwner(me);
      const all = Object.entries(await read<Record<string, Record<string, Report>>>('reports') ?? {});
      const list = await Promise.all(all.map(async ([id, from]) => {
        const it = await read<Published>(`published/${id}`);
        const by = it && await read<string>(`people/${it.by}/name`);
        const said = Object.values(from).map(({ reason, text: words = '', name, at }) => ({ reason, text: words, name, at })).sort((a, b) => b.at - a.at);
        return it && !it.gone ? [{ id, name: it.name, by: by ?? '', at: said[0]!.at, reports: said }] : [];
      }));
      return list.flat().sort((a, b) => b.at - a.at);
    },
    /** With `down` the song is taken down. Otherwise the reports go, but not one that came after `at`, which nobody has read yet. */
    async reportEnd(me, ask) {
      needsOwner(me);
      const id = text(ask.id, UUID, 'link');
      if (ask.down === true) { await takeDown(id); return {}; }
      const at = time(ask.at);
      await change<Record<string, Report>>(`reports/${id}`, (all) => {
        const left = Object.entries(all ?? {}).filter(([, x]) => x.at > at);
        return all ? left.length ? Object.fromEntries(left) : null : undefined;
      });
      return {};
    },
    /**
     * Everything of mine, and the sign-in last. The first write closes all of it and can't be taken back, so what follows
     * may break off anywhere: asking again goes on, also when the sign-in is older by then. `done`: false when there is more
     * to do than fits in one request.
     */
    async deleteAccount(me) {
      const { id } = me;
      // The sign-in goes on working for up to an hour, and looking through everything again each time would cost a lot.
      if (await read(`people/${id}/done`)) return { done: true };
      if (!me.gone) {
        if (now() - me.since > RECENT) throw new Refusal(401, 'Sign in again first, so that it is certain that this is you.');
        // An address that isn't verified may be somebody else's, so its pass and invitations stay.
        await write({ [`people/${id}/gone`]: NOW, ...(me.verified ? { [`passes/${me.key}`]: null } : {}) });
      }
      if (!await erase(me)) return { done: false };
      // Whatever broke off before may have let go of files without the store hearing of it.
      if (me.gone) await recount();
      await sweep(1000).catch(tell('deleteAccount'));
      await deleteSignIn(id);
      // Only now, so that asking again goes on after whatever broke off before.
      await write({ [`people/${id}/done`]: true });
      return { done: true };
    },

    // --- Someone's own sounds

    /** All of mine, and when which was deleted. Nobody else can ask for them. */
    async own(me) {
      needsPass(me);
      // In this order: whatever has a file by now was written down before it.
      const files = await read<Record<string, Sound>>(`sounds/${me.id}`) ?? {};
      const all = await read<Record<string, Own>>(`own/${me.id}`) ?? {};
      // Deleting it broke off.
      await each(Object.keys(files).filter((x) => files[x]!.gone || !all[x] || all[x].gone), async (x) => { await letGo(`sounds/${me.id}/${x}`, files[x]); delete files[x]; });
      return {
        sounds: Object.entries(all).flatMap(([id, x]) => { if (x.gone) return []; const { sent: _, ...about } = x; return [{ tags: [], bpm: null, key: null, ...about, id, ready: files[id]?.ready === true }]; }),
        gone: Object.fromEntries(Object.entries(all).flatMap(([id, x]) => (x.gone ? [[id, x.changedAt]] : []))),
        used: Object.values(files).reduce((sum, x) => sum + x.bytes, 0), total: OWN_ROOM,
      };
    },
    /** What is written about one of mine, also before its file is sent. The last change wins, so an older one changes nothing. */
    async ownKeep(me, ask) {
      needsPass(me);
      const id = text(ask.id, UUID, 'sound');
      const about = aboutOf(ask);
      const changedAt = Math.min(time(ask.changedAt), now());
      const kept = await change<Record<string, Own>>(`own/${me.id}`, async (all) => {
        const old = all?.[id];
        if (old && old.changedAt >= changedAt) return undefined;
        const others = Object.entries(all ?? {}).filter(([x]) => x !== id);
        let there = others.filter(([, x]) => !x.gone);
        if ((!old || old.gone) && there.length >= OWN_SOUNDS) {
          // Those whose file never came make room after a day, like the file itself. A device that still has one sends it anew.
          const files = await read<Record<string, Sound>>(`sounds/${me.id}`) ?? {};
          there = there.filter(([x, a]) => files[x]?.ready || (a as About).sent > now() - DAY);
        }
        if ((!old || old.gone) && there.length >= OWN_SOUNDS) throw new Refusal(409, `You have ${OWN_SOUNDS} sounds online, and that is the most. Delete some you don't need any more.`);
        const gone = others.filter(([, x]) => x.gone).sort(([, a], [, b]) => b.changedAt - a.changedAt).slice(0, OWN_SOUNDS);
        return { ...Object.fromEntries([...there, ...gone]), [id]: { ...about, changedAt, sent: now() } };
      });
      return { kept, changedAt };
    },
    /** Deletes one of mine, unless it was changed since. Its file goes too if no song needs it. */
    async ownEnd(me, ask) {
      needsPass(me);
      const id = text(ask.id, UUID, 'sound');
      const changedAt = Math.min(time(ask.changedAt), now());
      const place = `sounds/${me.id}/${id}`;
      // Looked at before: what is put there after the deletion belongs to whoever wanted the sound back.
      const there = await read<Sound>(place);
      let gone = false;
      await change<Own>(`own/${me.id}/${id}`, (x) => {
        gone = !x || !!x.gone || x.changedAt <= changedAt;
        return x && !x.gone && gone ? { gone: true, changedAt } : undefined;
      });
      if (gone) await letGo(place, there);
      return { gone };
    },

    /** Room for a sound, and a link to send its next part. Asking again with the same sound goes on where it stopped. */
    async reserve(me, ask) {
      // Publishing clears these away again, so nothing else may go by such a name.
      const mixed = String(ask.asset).startsWith(MIXED);
      const { mine, in: song, asset, path: place } = await placeOf(me, ask, mixed ? ['owner'] : ['owner', 'editor']);
      const sha = text(ask.sha, HASH, 'sound');
      if (mixed && asset !== MIXED + sha.slice(0, 16)) throw new Refusal(400, 'This isn\'t a valid mix.');
      const type = text(ask.type, /^[\w/+.;= -]{0,100}$/, 'sound');
      const { packed } = ask;
      if (typeof packed !== 'boolean' && packed !== 'flac') throw new Refusal(400, 'This isn\'t a valid sound.');
      const bytes = Number.isSafeInteger(ask.bytes) ? ask.bytes as number : 0;
      if (bytes < 1 || bytes > LARGEST) throw new Refusal(400, 'This sound is too large for the online studio.');
      if (mine) await pair();
      await sweep(3).catch(tell('reserve'));
      await strays().catch(tell('strays'));

      /** What keeps the file. For own sounds a name of its own each time, so that letting go of an older one doesn't take it away. */
      const user = mine ? `${me.id} ${randomUUID()}` : song;
      const soundOf = (file: string, ready: boolean): Sound => ({ file, bytes, ready, ...(mine ? { hold: user } : {}) });
      /** False once the song, or the own sound, is deleted. An own one that is still sent is kept for another day. */
      const wanted = async () => (mine ? change<Own>(`own/${me.id}/${asset}`, (x) => (x && !x.gone ? { ...x, sent: now() } : undefined)) : !!await songAt(song));
      const over = () => (mine ? new Refusal(404, 'This sound was deleted.') : PRIVATE());
      let there = await read<Sound>(place);
      /** Puts it there if that is still as it was seen. False: another device was faster, and what it put there counts. */
      const add = async (sound: Sound): Promise<boolean> => {
        const undo = () => (mine ? release([sound.file], user) : releaseUnused([sound.file], song));
        let put: boolean;
        try {
          put = mine
            // In one go with the limit, or two at once could both take the last room.
            ? await change<Record<string, Sound>>(`sounds/${song}`, (all) => (sameSound(all?.[asset], there) ? fitted(all, asset, sound) : undefined))
            : await change<Sound>(place, (x) => (sameSound(x, there) ? sound : undefined));
        } catch (e) { await undo(); throw e; }
        if (!put) { await undo(); return false; }
        if (mine && there) await release([there.file], there.hold!);
        if (await wanted()) return true;
        // It was deleted meanwhile, perhaps after its files were looked up.
        if (mine) await letGo(place, sound);
        else { await release([sound.file], user); await write({ [place]: null }); }
        throw over();
      };
      const again = () => jobs.reserve!(me, ask);

      const old = there && await read<Stored>(`files/${there.file}`);
      const same = !!old && old.by === me.id && old.sha === sha && old.bytes === bytes;
      if (mine && there && old && !old.gone && (old.ready || same)) {
        // Taken anew: a deletion on another device may be about to take away what stood here before the sound came back.
        const mineNow = { ...soundOf(there.file, !!old.ready), bytes: there.bytes };
        if (!await holds(there.file, user, true) || !await add(mineNow)) return again();
        there = mineNow;
      }
      if (there && old?.ready && !old.gone) {
        if (!there.ready) await write({ [`${place}/ready`]: true });
        return { ready: true };
      }
      if (there && old && !old.gone) {
        const more = await change<Store>('store', (s) => {
          const open = s?.open?.[there.file];
          if (!open || open.gone) return undefined;
          if (!same) { if (old.by !== me.id && open.until > now()) throw new Refusal(409, 'Someone else is sending this sound.'); return undefined; }
          return renewed(s!, there.file);
        });
        if (more) {
          const list = await versionsOf(there.file);
          const parts = whole(there.file, bytes, list);
          await count(there.file, bytes + sizeIn(list.filter((v) => !parts.includes(v.id))));
          return next(there.file, bytes, parts);
        }
        await release([there.file], user);
      }

      const owner = mine ? await wanted() && me.id : (await songAt(song))?.owner;
      if (!owner) throw over();
      // Before room is taken for it, which would only be free again an hour later.
      if (mine) fitted(await read<Record<string, Sound>>(`sounds/${song}`), asset, { file: '', bytes, ready: false });
      // Only for whoever sent these bytes before: a fingerprint alone must not open a sound from a song someone isn't in.
      const key = `${owner} ${me.id} ${sha}`;
      for (const [file, it] of await find<Stored>('files', 'key', key)) {
        if (it.ready && it.bytes === bytes && it.packed === packed && it.type === type && await holds(file, user)) {
          return await add(soundOf(file, true)) ? { ready: true } : again();
        }
      }
      const file = randomUUID();
      await hold(file, bytes, me.id, mine, ask.queued === true);
      const made: Stored = { key, by: me.id, bytes, sha, type, packed, song, asset, in: { [user]: true } };
      await write({ [`files/${file}`]: made });
      return await add(soundOf(file, false)) ? next(file, bytes, []) : again();
    },
    /** All parts are sent. Only now others get to hear it. */
    async finish(me, ask) {
      const { path: place } = await placeOf(me, ask, ['owner', 'editor']);
      const there = await read<Sound>(place);
      const it = there && await read<Stored>(`files/${there.file}`);
      if (!it || it.gone || it.by !== me.id) throw new Refusal(404, 'This sound isn\'t being sent.');
      const { file } = there!;
      if (!it.ready) {
        // So that nobody clears it away while it is looked at.
        const held = await change<Store>('store', (s) => {
          const open = s?.open?.[file];
          return open && !open.gone ? renewed(s!, file) : undefined;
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
      await change<Sound>(place, (x) => (x?.file === file && !x.gone ? { ...x, ready: true } : undefined));
      return {};
    },
    /** Links to get a sound. They lead to exactly the versions that were there when it was finished. */
    async link(me, ask) {
      const there = await read<Sound>((await placeOf(me, ask, everyone)).path);
      const it = there && await read<Stored>(`files/${there.file}`);
      if (!it?.ready || it.gone) throw new Refusal(404, 'This sound is unavailable or still on its way.');
      return linksTo(it, there!.file);
    },
  };
  function linksTo({ bytes, type, packed, sha, versions }: Stored, file: string) {
    return { bytes, type, packed, sha, links: versions!.map((versionId, i) => bucket('GET', `${file}/${i}`, { query: { versionId }, ms: LINK })) };
  }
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
    if (request.method === 'GET') {
      const missing = SETTINGS.filter((x) => !env[x]?.trim());
      return reply(200, { doorman: 'here', missing, ...(missing.length ? {} : { rules: await rulesNow() }) });
    }
    if (request.method !== 'POST') return reply(405, { error: 'Only POST works here.' });
    let what = 'request';
    try {
      const me = await personOf(request);
      const body = await request.text();
      const tooMuch = () => new Refusal(413, 'This is too much at once.');
      if (body.length > PICTURE + 20_000) throw tooMuch();
      let ask: Json;
      try { ask = JSON.parse(body); } catch { throw new Refusal(400, 'This request can\'t be read.'); }
      const job = typeof ask?.do === 'string' && Object.hasOwn(jobs, ask.do) ? jobs[ask.do] : undefined;
      if (!job) throw new Refusal(400, 'This request can\'t be read.');
      what = ask.do as string;
      if (me.gone && what !== 'who' && what !== 'deleteAccount') throw LEAVING();
      if (body.length > 20_000 && what !== 'matches' && !PICTURED.includes(what)) throw tooMuch();
      try { return reply(200, await job(me, ask)); } finally {
        // Also when it failed: some of it may be written.
        if (!me.gone && what !== 'deleteAccount' && !READS.includes(what)) await undoLate(me);
      }
    } catch (e) {
      if (e instanceof Refusal) return reply(e.status, { error: e.message, ...e.more });
      tell(what)(e);
      return reply(500, { error: 'Something went wrong in the online studio. Try again in a moment.' });
    }
  };
}

let door: ReturnType<typeof doorman> | undefined;
export default { fetch: (request: Request): Promise<Response> => (door ??= doorman(process.env))(request) };
