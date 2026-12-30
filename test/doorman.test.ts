/** The doorman without a network: who it lets do what, what it signs, and how it keeps the bucket from filling up. */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { doorman, sign } from '../doorman/api/index.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { validateProject } from '../src/storage/validate.ts';
import { asker, claimsOf, encode, network, PROJECT, RULES, SECRETS, settings, studio, tokenOf, type Who } from './online/stand-ins.ts';

const google = JSON.parse(readFileSync(new URL('./online/google-token.json', import.meta.url), 'utf8')) as { certificate: string; token: string };
const NEW_YEAR = Date.UTC(2026, 0, 1);
const [olga, ed, lisa, stan, nina, mallory] = ['olga', 'ed', 'lisa', 'stan', 'nina', 'mallory'].map((x) => ({ uid: `${x}0`, mail: `${x}@example.test` })) as [Who, Who, Who, Who, Who, Who];
const sha = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex');
const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);
type Studio = ReturnType<typeof studio>;

/** Olga runs the studio and owns a song. Ed edits it, Lisa listens, Stan is only in the studio, Nina isn't at all. */
async function people(options?: Parameters<typeof studio>[0]) {
  const s = studio(options);
  const { ask } = s;
  for (const [who, name] of [[olga, 'Olga'], [ed, 'Ed'], [lisa, 'Lisa'], [stan, 'Stan']] as const) {
    if (who !== olga) await s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify({ [`passes/${who.mail.replaceAll('.', ',')}`]: { at: 1 } }) });
    expect((await ask(who, { do: 'who', name })).body).toMatchObject({ invited: true, name });
  }
  const { body: { song } } = await ask(olga, { do: 'create', title: 'Ours' });
  for (const [who, role] of [[ed, 'editor'], [lisa, 'listener']] as const) {
    const { body: { code } } = await ask(olga, { do: 'invite', song, role, mail: who.mail });
    expect(await ask(who, { do: 'accept', code })).toMatchObject({ status: 200, body: { song } });
  }
  return { ...s, song: song as string };
}
const reserve = (s: Studio, who: Who, song: string, asset: string, data: Uint8Array, more = {}) => s.ask(who, { do: 'reserve', song, asset, bytes: data.length, sha: sha(data), type: 'audio/wav', packed: false, ...more });
const put = (s: Studio, link: string, data: Uint8Array<ArrayBuffer>) => s.net(link, { method: 'PUT', body: data });
async function send(s: Studio, who: Who, song: string, asset: string, data: Uint8Array<ArrayBuffer>) {
  for (;;) {
    const { status, body } = await reserve(s, who, song, asset, data);
    if (status !== 200 || body.ready) return { status, body };
    if (body.left) expect((await put(s, body.link, data.slice(body.from, body.from + body.size))).status).toBe(200);
    if (body.left <= 1) return s.ask(who, { do: 'finish', song, asset });
  }
}
/** Lets `then` happen once, just before the database gets its request number `n` from now. Tells whether it came to that. */
function meanwhile(s: Studio, n: number, then: () => Promise<unknown>): () => boolean {
  const { handle } = s.database;
  let left = n, happened = false;
  const spy = vi.spyOn(s.database, 'handle').mockImplementation(async (r) => {
    if (!left--) { happened = true; spy.mockRestore(); await then(); }
    return handle.call(s.database, r);
  });
  return () => { spy.mockRestore(); return happened; };
}
const store = (s: Studio) => (s.database.at('store') ?? {}) as { used?: number; open?: Record<string, { bytes: number; gone?: boolean }> };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test('signs like the example in Amazon\'s documentation', () => {
  const link = sign('GET', new URL('https://examplebucket.s3.amazonaws.com/test.txt'), {}, 86400, { id: 'AKIAIOSFODNN7EXAMPLE', key: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' }, Date.UTC(2013, 4, 24));
  expect(new URL(link).searchParams.get('X-Amz-Signature')).toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
});

describe('tokens', () => {
  const at = (now: number, env: Record<string, string> = {}) => {
    const s = studio();
    let asked = 0;
    const world = { now: () => now, fetch: (async (to: string, init?: RequestInit) => {
      if (!String(to).startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) return s.net(to, init);
      asked++;
      return Response.json({ fixture: google.certificate }, { headers: { 'cache-control': 'public, max-age=20000, must-revalidate' } });
    }) as typeof fetch };
    return { ask: asker(doorman(settings({ ACCEPT_TEST_TOKENS: '', ...env }), world)), asked: () => asked, clock: (x: number) => { now = x; } };
  };
  const who = { do: 'who' };

  test('takes a token signed by Google, and asks for the keys once', async () => {
    const { ask, asked } = at(NEW_YEAR + 60_000);
    for (let i = 0; i < 3; i++) expect(await ask(google.token, who)).toEqual({ status: 200, body: { verified: true, invited: true, admin: true, owner: true, name: null } });
    expect(asked()).toBe(1);
  });

  test('refuses expired, early, foreign, changed and unsigned ones', async () => {
    const [head, , signature] = google.token.split('.');
    const claims = claimsOf(olga, NEW_YEAR);
    const now = NEW_YEAR + 60_000;
    const secretOfNobody = (x: string) => createHmac('sha256', google.certificate).update(x).digest('base64url');
    const hs = `${encode({ alg: 'HS256', kid: 'fixture' })}.${encode(claims)}`;
    for (const token of [
      null, 'x', 'a.b.c', `${google.token}.more`, tokenOf(olga, {}, now), `${head}.${encode({ ...claims, sub: 'someone' })}.${signature}`, `${head}.${encode(claims)}.`, `${hs}.${secretOfNobody(hs)}`,
      `${encode({ alg: 'RS256', kid: 'constructor' })}.${encode(claims)}.${signature}`,
    ]) expect((await at(now).ask(token, who)).status, String(token)).toBe(401);
    expect((await at(NEW_YEAR + 3_600_000).ask(google.token, who)).status).toBe(401);
    expect((await at(NEW_YEAR - 120_000).ask(google.token, who)).status).toBe(401);
    const elsewhere = JSON.stringify({ ...JSON.parse(SECRETS.FIREBASE_SERVICE_ACCOUNT) as object, project_id: 'another-project' });
    expect((await at(now, { FIREBASE_SERVICE_ACCOUNT: elsewhere }).ask(google.token, who)).status).toBe(401);
  });

  test('forged key names don\'t make it ask Google again and again, but a new key is found', async () => {
    const { ask, asked, clock } = at(NEW_YEAR + 60_000);
    const forged = `${encode({ alg: 'RS256', kid: 'new' })}.${google.token.split('.').slice(1).join('.')}`;
    for (let i = 0; i < 5; i++) expect((await ask(forged, who)).status).toBe(401);
    expect(asked()).toBe(1);
    clock(NEW_YEAR + 180_000);
    await ask(forged, who);
    expect(asked()).toBe(2);
  });

  test('takes the emulator\'s unsigned tokens only when told to, and never on Vercel', async () => {
    const status = async (env: Record<string, string>) => (await asker(doorman(settings(env), { fetch: studio().net }))(olga, who).catch(() => ({ status: 500 }))).status;
    expect(await status({})).toBe(200);
    expect(await status({ ACCEPT_TEST_TOKENS: '' })).toBe(401);
    expect(await status({ ACCEPT_TEST_TOKENS: 'true' })).toBe(401);
    expect(await status({ VERCEL: '1' })).toBe(401);
    vi.stubEnv('VERCEL', '1');
    expect(await status({})).toBe(401);
    vi.unstubAllEnvs();
    // Unsigned, but still for this project and still in time.
    const { ask } = studio();
    for (const change of [{ aud: 'other' }, { iss: 'https://securetoken.google.com/other' }, { exp: 1 }, { sub: '' }, { sub: 'a/b' }, { sub: 7 }, { iat: 4e9 }, { auth_time: 4e9 }]) expect((await ask(tokenOf(olga, change), who)).status, JSON.stringify(change)).toBe(401);
  });
});

test('answers only pages from the addresses it was told', async () => {
  const { door } = studio();
  const from = (method: string, origin?: string) => door(new Request('http://doorman.test/', { method, headers: origin ? { origin } : {} }));
  for (const origin of ['http://localhost:5181', 'https://studio.test']) {
    const got = await from('OPTIONS', origin);
    expect([got.status, got.headers.get('access-control-allow-origin'), got.headers.get('access-control-allow-headers')]).toEqual([204, origin, 'authorization, content-type']);
  }
  for (const origin of ['https://evil.test', 'https://studio.test.evil.test', 'null']) for (const method of ['OPTIONS', 'POST', 'GET']) {
    const got = await from(method, origin);
    expect([got.status, got.headers.get('access-control-allow-origin')]).toEqual([403, null]);
  }
  expect((await from('PUT')).status).toBe(405);
});

test('keeps its secrets, whatever goes wrong, and says which setting is missing', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const secret = JSON.parse(SECRETS.FIREBASE_SERVICE_ACCOUNT).private_key.split('\n')[3] as string;
  const heard: string[] = [];
  const broken = studio();
  for (const [env, net] of [
    [{ FIREBASE_SERVICE_ACCOUNT: SECRETS.FIREBASE_SERVICE_ACCOUNT.slice(0, -5) }, broken.net], [{ FIREBASE_SERVICE_ACCOUNT: `"${secret}"` }, broken.net], [{ FIREBASE_DATABASE_URL: `not an address ${secret}` }, broken.net],
    [{}, async (to: unknown) => { throw new TypeError(`fetch failed for ${String(to)} ${secret} ${SECRETS.B2_KEY}`); }], [{}, async () => new Response(secret, { status: 500 })], [{}, async () => new Response(secret)],
  ] as [Record<string, string>, typeof fetch][]) {
    const { status, body } = await asker(doorman(settings(env), { fetch: net }))(olga, { do: 'who' });
    expect(status).toBe(500);
    heard.push(JSON.stringify(body));
  }
  const said = `${heard.join()} ${log.mock.calls.flat().map(String).join()}`;
  for (const x of [secret, secret.slice(0, 12), SECRETS.B2_KEY, 'owner']) expect(said).not.toContain(x);
  expect(log).toHaveBeenCalled();

  expect(await asker(doorman(settings({ OWNER_EMAIL: '' }), { fetch: broken.net }))(olga, { do: 'who' })).toEqual({ status: 500, body: { error: 'The online studio isn\'t set up yet: OWNER_EMAIL is missing.' } });
  const look = await doorman(settings({ B2_KEY: ' ' }))(new Request('http://doorman.test/'));
  expect(await look.json()).toEqual({ doorman: 'here', missing: ['B2_KEY'] });
});

test('says whether the database has the rules it was made for', async () => {
  const s = studio();
  const look = async () => (await (await s.door(new Request('http://doorman.test/'))).json() as { rules: string }).rules;
  // Fails after a change to firebase/database.rules.json? Then RULES_HASH in the doorman needs the new value, and the rules have to be published.
  expect(await look()).toBe('current');
  s.database.rules = { rules: { '.read': false, '.write': false } };
  expect(await look()).toBe('current');
  s.clock.ahead = 61_000;
  expect(await look()).toMatch(/^old/);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const down = doorman(settings(), { fetch: (async () => new Response('', { status: 500 })) as typeof fetch });
  expect(await (await down(new Request('http://doorman.test/'))).json()).toEqual({ doorman: 'here', missing: [], rules: 'unknown' });
});

test('requests that make no sense are refused', async () => {
  const { ask, door } = studio();
  for (const body of [{}, { do: 'constructor' }, { do: '__proto__' }, { do: 'nothing' }, { do: ['who'] }]) expect((await ask(olga, body)).status).toBe(400);
  const raw = (body: string) => door(new Request('http://doorman.test/', { method: 'POST', body, headers: { authorization: `Bearer ${tokenOf(olga)}` } }));
  expect((await raw('{')).status).toBe(400);
  expect((await raw('null')).status).toBe(400);
  expect((await raw(JSON.stringify({ do: 'who', x: 'x'.repeat(20_000) }))).status).toBe(413);
});

describe('who may do what', () => {
  test('only the owner manages a song, and nobody else can even see that it is there', async () => {
    const s = await people();
    const { ask, song } = s;
    const unverified = { ...olga, verified: false };
    await ask(olga, { do: 'invite', song, role: 'editor' });
    const invitation = Object.keys(s.database.at('invites') as object)[0];
    // Their address is noted with the first thing they do under a name.
    await ask(stan, { do: 'who' });
    const before = structuredClone(s.database.root);
    const owners = [{ do: 'delete', song }, { do: 'invite', song, role: 'editor' }, { do: 'sent', song }, { do: 'role', song, person: 'lisa0', role: 'editor' }, { do: 'remove', song, person: 'lisa0' }];
    const editors = [{ do: 'title', song, title: 'Mine' }, { do: 'reserve', song, asset: 'a', bytes: 4, sha: sha('a'), type: '', packed: false }, { do: 'finish', song, asset: 'a' }];
    const members = [{ do: 'link', song, asset: 'a' }];
    for (const body of owners) expect(await ask(ed, body), JSON.stringify(body)).toEqual({ status: 403, body: { error: 'Only the owner of the song can do this.' } });
    for (const body of owners.filter((x) => x.person !== 'lisa0' || x.do !== 'remove')) expect((await ask(lisa, body)).status, JSON.stringify(body)).toBe(403);
    for (const body of editors) expect((await ask(lisa, body)).body.error).toBe('You can only listen to this song.');
    for (const who of [stan, nina, mallory, unverified]) {
      for (const body of [...owners, ...editors, ...members]) expect(await ask(who, body), `${who.uid} ${body.do}`).toEqual({ status: 403, body: { error: 'This song is private.' } });
      expect((await ask(who, { do: 'end', id: invitation })).status).toBe(404);
    }
    // The way to someone else's song through a name that leads there.
    for (const bad of [`${song}/../${song}`, `../songs/${song}`, '', '.', 7, null, [song]]) expect((await ask(olga, { do: 'title', song: bad, title: 'x' })).status).toBe(400);
    for (const bad of ['../lisa0', 'a/b', '']) expect((await ask(olga, { do: 'remove', song, person: bad })).status).toBe(400);
    for (const bad of ['../a', 'a/b', '', 'a b', 'x'.repeat(257)]) expect((await ask(olga, { do: 'link', song, asset: bad })).status).toBe(400);
    expect(s.database.root).toEqual(before);
  });

  test('without an invitation there is nothing to do but to leave', async () => {
    const { ask } = await people();
    expect((await ask(nina, { do: 'who' })).body).toEqual({ verified: true, invited: false, admin: false, name: null });
    for (const body of [{ do: 'who', name: 'Nina' }, { do: 'create', title: 'x' }, { do: 'room' }]) expect((await ask(nina, body)).status).toBe(403);
    expect((await ask({ ...olga, verified: false }, { do: 'who' })).body).toEqual({ verified: false, invited: false, admin: false, name: null });
    expect((await ask({ ...olga, verified: false }, { do: 'create' })).status).toBe(403);
  });

  test('roles change, people go, and a token that still works opens nothing any more', async () => {
    const { ask, song, database } = await people();
    expect((await ask(olga, { do: 'role', song, person: 'lisa0', role: 'editor' })).status).toBe(200);
    expect([database.at(`members/${song}/lisa0/role`), database.at(`mine/lisa0/${song}`)]).toEqual(['editor', 'editor']);
    for (const role of ['owner', 'admin', '']) expect((await ask(olga, { do: 'role', song, person: 'lisa0', role })).status).toBe(400);
    for (const person of ['olga0', 'stan0']) expect((await ask(olga, { do: 'role', song, person, role: 'editor' })).status).toBe(404);
    expect((await ask(olga, { do: 'remove', song, person: 'olga0' })).status).toBe(403);
    await ask(olga, { do: 'remove', song, person: 'ed0' });
    await ask(lisa, { do: 'remove', song, person: 'lisa0' });
    for (const who of [ed, lisa]) for (const body of [{ do: 'title', song, title: 'x' }, { do: 'link', song, asset: 'a' }]) expect((await ask(who, body)).body.error).toBe('This song is private.');
    expect(Object.keys(database.at(`members/${song}`) as object)).toEqual(['olga0']);
    // Whoever loses the pass is out of every song at once.
    await ask(stan, { do: 'create', title: 'Stan\'s' });
    const [theirs] = Object.keys(database.at('mine/stan0') as object);
    delete (database.root.passes as Record<string, unknown>)['stan@example,test'];
    expect((await ask(stan, { do: 'title', song: theirs, title: 'x' })).body.error).toBe('This song is private.');
  });

  test('a new name shows in every song', async () => {
    const { ask, song, database } = await people();
    await ask(ed, { do: 'who', name: `  Eddie\n ${'x'.repeat(100)}` });
    expect(database.at(`members/${song}/ed0`)).toEqual({ role: 'editor', name: `Eddie ${'x'.repeat(74)}` });
    expect((await ask(ed, { do: 'who', name: ' \t' })).status).toBe(400);
  });
});

describe('invitations', () => {
  test('one for an address works only there, and lets someone new in when an admin sent it', async () => {
    const { ask, song, database, clock } = await people();
    const mail = { do: 'invite', song, role: 'editor', mail: ' Nina@Example.TEST ' };
    const { body: { code: first } } = await ask(olga, mail);
    const { body: { code } } = await ask(olga, mail);
    expect((await ask(olga, { do: 'sent', song })).body).toMatchObject([{ mail: 'nina@example.test', role: 'editor' }]);
    expect(JSON.stringify(database.root)).not.toContain(code);
    const [{ id }] = (await ask(nina, { do: 'waiting' })).body;
    for (const ask_ of [{ code }, { id }]) {
      expect((await ask(stan, { do: 'accept', ...ask_ })).body.error).toContain('another email address');
      expect((await ask({ ...nina, verified: false }, { do: 'accept', ...ask_ })).status).toBe(403);
    }
    expect((await ask(nina, { do: 'accept', code: first })).status).toBe(404);
    expect((await ask(nina, { do: 'who' })).body).toMatchObject({ invited: true, name: null });
    expect((await ask(nina, { do: 'accept', code })).body.error).toContain('name');
    // Invited, but not in yet.
    expect((await ask(nina, { do: 'create', title: 'x' })).status).toBe(403);
    await ask(nina, { do: 'who', name: 'Nina' });
    expect((await ask(nina, { do: 'accept', id })).body).toEqual({ song });
    expect([database.at(`members/${song}/nina0`), !!database.at('passes/nina@example,test')]).toEqual([{ role: 'editor', name: 'Nina' }, true]);
    expect((await ask(nina, { do: 'create', title: 'x' })).status).toBe(200);

    await ask(olga, { ...mail, mail: 'late@example.test' });
    const late = { uid: 'late0', mail: 'late@example.test' };
    clock.ahead = 31 * 86_400_000;
    expect((await ask(late, { do: 'who' })).body.invited).toBe(false);
    expect((await ask(late, { do: 'waiting' })).body).toEqual([]);
  });

  test('others can invite any address, but let nobody new in, and don\'t learn who is in', async () => {
    const { ask } = await people();
    const { body: { song } } = await ask(stan, { do: 'create', title: 'Stan\'s' });
    const [known, unknown] = [await ask(stan, { do: 'invite', song, role: 'editor', mail: ed.mail }), await ask(stan, { do: 'invite', song, role: 'editor', mail: nina.mail })];
    expect([known, unknown]).toEqual(Array(2).fill({ status: 200, body: { code: expect.stringMatching(/^[\w-]{32}$/) } }));
    expect((await ask(stan, { do: 'sent', song })).body.map((x: object) => Object.keys(x))).toEqual(Array(2).fill(['id', 'mail', 'role', 'until']));
    expect((await ask(nina, { do: 'who' })).body.invited).toBe(false);
    expect((await ask(nina, { do: 'accept', code: unknown.body.code })).body.error).toContain('aren\'t invited');
    expect((await ask(stan, { do: 'invite', song, role: 'editor', mail: stan.mail })).body.error).toContain('yourself');
    for (const mail of ['x', 'a@b c', 'a/b@example.test', 'a#b@example.test', 'a,b@example.test', '']) expect((await ask(stan, { do: 'invite', song, role: 'editor', mail })).status, mail).toBe(400);
    const { body: { code } } = await ask(stan, { do: 'invite', song, role: 'listener', mail: ed.mail });
    expect((await ask(ed, { do: 'accept', code })).status).toBe(200);
    // Not even when the invitation is there: Stan's link isn't an admin's.
    const { body: { code: link } } = await ask(stan, { do: 'invite', song, role: 'editor' });
    expect((await ask(nina, { do: 'accept', code: link })).body.error).toContain('invited');
  });

  test('a link lets in one person, once, and can\'t be used by its number', async () => {
    const { ask, song, database, clock } = await people();
    const { body: { code } } = await ask(olga, { do: 'invite', song, role: 'editor' });
    const [{ id }] = (await ask(olga, { do: 'sent', song })).body;
    expect((await ask(stan, { do: 'accept', id })).status).toBe(404);
    for (const x of ['no', '../x', `${code}x`]) expect((await ask(stan, { do: 'accept', code: x })).status).toBeGreaterThanOrEqual(400);
    const more: Who[] = Array.from({ length: 5 }, (_, i) => ({ uid: `more${i}`, mail: `more${i}@example.test` }));
    for (const { mail, uid } of more) Object.assign(database.root.passes as object, { [mail.replaceAll('.', ',')]: { at: 1 } }) && Object.assign(database.root.people as object, { [uid]: { name: uid } });
    const got = await Promise.all(more.map((who) => ask(who, { do: 'accept', code })));
    expect(got.map((x) => x.status).sort()).toEqual([200, 404, 404, 404, 404]);
    expect(Object.keys(database.at(`members/${song}`) as object)).toHaveLength(4);
    const { body: { code: old } } = await ask(olga, { do: 'invite', song, role: 'editor' });
    clock.ahead = 8 * 86_400_000;
    expect((await ask(stan, { do: 'accept', code: old })).status).toBe(404);
  });

  test('taken back or declined, it is gone, and someone who is in already uses it up', async () => {
    const { ask, song, database } = await people();
    const { body: { code } } = await ask(olga, { do: 'invite', song, role: 'editor', mail: stan.mail });
    const [{ id }] = (await ask(stan, { do: 'waiting' })).body;
    expect((await ask(ed, { do: 'end', id })).status).toBe(404);
    expect((await ask(stan, { do: 'end', id })).status).toBe(200);
    expect((await ask(stan, { do: 'accept', code })).status).toBe(404);
    const { body: { code: up } } = await ask(olga, { do: 'invite', song, role: 'editor', mail: lisa.mail });
    expect((await ask(lisa, { do: 'accept', code: up })).body).toEqual({ song });
    expect([database.at(`members/${song}/lisa0/role`), database.at(`mine/lisa0/${song}`)]).toEqual(['editor', 'editor']);
    expect((await ask(olga, { do: 'sent', song })).body).toEqual([]);
    // One for less changes nothing, and is used up too.
    const { body: { code: less } } = await ask(olga, { do: 'invite', song, role: 'listener', mail: lisa.mail });
    expect((await ask(lisa, { do: 'accept', code: less })).body).toEqual({ song });
    expect((await ask(olga, { do: 'sent', song })).body).toEqual([]);
    expect(database.at(`members/${song}/lisa0/role`)).toBe('editor');
  });

  test('a link only lets someone in: it changes nothing for whoever is in already', async () => {
    const { ask, song, database } = await people();
    const link = async (role: string): Promise<string> => (await ask(olga, { do: 'invite', song, role })).body.code;
    const [up, own] = [await link('editor'), await link('editor')];
    // Olga makes Ed a listener, and hears that links are still about.
    expect((await ask(olga, { do: 'role', song, person: 'ed0', role: 'listener' })).body).toEqual({ links: 2 });
    for (const who of [ed, lisa]) {
      const code = who === ed ? up : await link('editor');
      expect((await ask(who, { do: 'accept', code })).body).toEqual({ song });
      expect([database.at(`members/${song}/${who.uid}/role`), database.at(`mine/${who.uid}/${song}`)]).toEqual(['listener', 'listener']);
      // It is used up all the same, so that it can't be kept for later.
      expect((await ask(stan, { do: 'accept', code })).status).toBe(404);
    }
    // The owner's own link stays good for whoever it is for.
    expect((await ask(olga, { do: 'accept', code: own })).body).toEqual({ song });
    expect((await ask(stan, { do: 'accept', code: own })).body).toEqual({ song });
    expect(database.at(`members/${song}/stan0/role`)).toBe('editor');
    expect((await ask(olga, { do: 'role', song, person: 'stan0', role: 'listener' })).body).toEqual({ links: 0 });
  });

  test('whoever is removed or gets another role can\'t undo that with an older invitation', async () => {
    const { ask, song, database } = await people();
    const mail = { do: 'invite', song, role: 'editor', mail: lisa.mail };
    const { body: { code: first } } = await ask(olga, mail);
    expect((await ask(olga, { do: 'role', song, person: 'lisa0', role: 'listener' })).body).toEqual({ links: 0 });
    expect((await ask(lisa, { do: 'accept', code: first })).status).toBe(404);
    const { body: { code: second } } = await ask(olga, mail);
    await ask(olga, { do: 'invite', song, role: 'editor', mail: stan.mail });
    await ask(olga, { do: 'invite', song, role: 'editor' });
    expect((await ask(olga, { do: 'remove', song, person: 'lisa0' })).body).toEqual({ links: 1 });
    expect((await ask(lisa, { do: 'accept', code: second })).status).toBe(404);
    expect((await ask(olga, { do: 'sent', song })).body.map((x: { mail: string }) => x.mail).sort()).toEqual([null, stan.mail].sort());
    expect(database.at(`members/${song}/lisa0`)).toBeNull();
    // Who leaves by themselves doesn't hear how many links there are.
    expect((await ask(ed, { do: 'remove', song, person: 'ed0' })).body).toEqual({});
  });

  test('five hundred songs are the most, also when many are made at once', async () => {
    const { ask, database } = await people();
    await Promise.all(Array.from({ length: 9 }, () => ask(olga, { do: 'create', title: 'x' })));
    Object.assign(database.at('mine/olga0') as object, Object.fromEntries(Array.from({ length: 488 }, () => [randomUUID(), 'owner'])));
    const got = await Promise.all(Array.from({ length: 6 }, () => ask(olga, { do: 'create', title: 'x' })));
    expect(got.map((x) => x.status).sort()).toEqual([200, 200, 409, 409, 409, 409]);
    expect(Object.keys(database.at('mine/olga0') as object)).toHaveLength(500);
    expect(Object.keys(database.at('songs') as object)).toHaveLength(12);
  });
});

describe('sounds', () => {
  test('say how they are packed, in one of three ways', async () => {
    const s = await people();
    for (const [i, packed] of [true, false, 'flac'].entries()) {
      const data = bytes(100, i + 1);
      const { body } = await reserve(s, ed, s.song, `p${i}`, data, { packed });
      expect((await put(s, body.link, data)).status).toBe(200);
      expect((await s.ask(ed, { do: 'finish', song: s.song, asset: `p${i}` })).status).toBe(200);
      expect((await s.ask(lisa, { do: 'link', song: s.song, asset: `p${i}` })).body.packed).toBe(packed);
    }
    for (const packed of ['gzip', 'FLAC', '', 1, null, undefined, {}, ['flac']]) expect((await reserve(s, ed, s.song, 'bad', bytes(100, 9), { packed })).status, String(packed)).toBe(400);
  });

  test('go up through a signed link, are there once they are finished, and only for people in the song', async () => {
    const s = await people();
    const { ask, song, bucket, database } = s;
    const data = bytes(1000);
    const { body } = await reserve(s, ed, song, 'take.1', data);
    expect(body).toMatchObject({ ready: false, left: 1, from: 0, size: 1000 });
    expect((await ask(olga, { do: 'link', song, asset: 'take.1' })).status).toBe(404);
    expect((await ask(ed, { do: 'finish', song, asset: 'take.1' })).body.error).toContain('didn\'t arrive completely');
    // Another size, another place or another way than what was signed.
    expect((await put(s, body.link, bytes(1001))).status).toBe(403);
    expect((await put(s, body.link.replace('/0?', '/1?'), data)).status).toBe(403);
    expect((await s.net(body.link)).status).toBe(403);
    expect((await put(s, body.link, data)).status).toBe(200);
    expect((await ask(olga, { do: 'finish', song, asset: 'take.1' })).status).toBe(404);
    expect((await ask(ed, { do: 'finish', song, asset: 'take.1' })).status).toBe(200);
    expect((await ask(ed, { do: 'finish', song, asset: 'take.1' })).status).toBe(200);
    expect(Object.values(database.at(`sounds/${song}`) as object)).toEqual([{ file: expect.any(String), bytes: 1000, ready: true }]);
    for (const who of [olga, ed, lisa]) {
      const { body: { links, ...info } } = await ask(who, { do: 'link', song, asset: 'take.1' });
      expect(info).toEqual({ bytes: 1000, type: 'audio/wav', packed: false, sha: sha(data) });
      expect(new Uint8Array(await (await s.net(links[0])).arrayBuffer())).toEqual(data);
    }
    const { body: { links } } = await ask(lisa, { do: 'link', song, asset: 'take.1' });
    s.clock.ahead = 11 * 60_000;
    expect((await s.net(links[0])).status).toBe(403);
    expect(bucket.bytes).toBe(1000);
  });

  test('a link that is used again neither changes the sound nor keeps its room', async () => {
    const s = await people();
    const { ask, song, bucket } = s;
    const data = bytes(1000);
    const { body: { link } } = await reserve(s, ed, song, 'a', data);
    for (let i = 0; i < 4; i++) await put(s, link, data);
    expect(bucket.bytes).toBe(4000);
    await ask(ed, { do: 'finish', song, asset: 'a' });
    expect(bucket.bytes).toBe(1000);
    // After it was finished, with other sound in it.
    await put(s, link, bytes(1000, 9));
    await put(s, link, bytes(1000, 9));
    const { body: { links } } = await ask(olga, { do: 'link', song, asset: 'a' });
    expect(new Uint8Array(await (await s.net(links[0])).arrayBuffer())).toEqual(data);
    expect(store(s)).toMatchObject({ open: { [Object.keys(store(s).open!)[0]!]: { bytes: 1000 } } });
    s.clock.ahead = 81 * 60_000;
    expect((await put(s, link, data)).status).toBe(403);
    // The next sound that anyone sends clears that away.
    await send(s, olga, song, 'b', bytes(10));
    expect(bucket.bytes).toBe(1010);
    expect(store(s).used).toBe(1000);
  });

  test('large ones go in parts, and an upload that broke off goes on at the next one', async () => {
    const s = await people({ part: 400 });
    const { ask, song, bucket } = s;
    const data = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
    const first = (await reserve(s, ed, song, 'a', data)).body;
    expect(first).toMatchObject({ left: 3, from: 0, size: 400 });
    await put(s, first.link, data.slice(0, 400));
    // Hours later, and nobody needed the room.
    s.clock.ahead = 5 * 3_600_000;
    await send(s, olga, song, 'other', bytes(5));
    const second = (await reserve(s, ed, song, 'a', data)).body;
    expect(second).toMatchObject({ left: 2, from: 400, size: 400 });
    expect((await send(s, ed, song, 'a', data)).status).toBe(200);
    const { body: { links } } = await ask(lisa, { do: 'link', song, asset: 'a' });
    const parts = await Promise.all(links.map(async (l: string) => Buffer.from(await (await s.net(l)).arrayBuffer())));
    expect(Buffer.concat(parts).equals(Buffer.from(data))).toBe(true);
    expect(bucket.asked.filter((x) => x.startsWith('PUT') && x.endsWith('/0'))).toHaveLength(2);
    // Another file in the same place starts anew, and nobody pushes in while someone else sends.
    const fresh = bytes(1000, 7);
    const start = (await reserve(s, ed, song, 'c', fresh)).body;
    await put(s, start.link, fresh.slice(0, 400));
    expect((await reserve(s, olga, song, 'c', fresh)).body.error).toBe('Someone else is sending this sound.');
    expect((await reserve(s, ed, song, 'c', bytes(900))).body).toMatchObject({ left: 3, from: 0 });
  });

  test('two who want the last bytes: one gets them', async () => {
    const s = await people({ total: 1000 });
    const { song } = s;
    const got = await Promise.all(Array.from({ length: 6 }, (_, i) => reserve(s, i % 2 ? olga : ed, song, `a${i}`, bytes(600, i + 1))));
    expect(got.map((x) => x.status).sort()).toEqual([200, 507, 507, 507, 507, 507]);
    expect(got.find((x) => x.status === 507)!.body.error).toContain('The shared space is full');
    // Exactly full is fine, one byte more isn't.
    expect((await reserve(s, ed, song, 'b', bytes(401))).status).toBe(507);
    expect((await reserve(s, ed, song, 'c', bytes(400))).status).toBe(200);
    expect((await s.ask(stan, { do: 'room' })).body).toMatchObject({ used: 1000, total: 1000 });
  });

  describe('what everybody together sends in a day', () => {
    const NOON = Date.UTC(2027, 0, 5, 12), MIDNIGHT = Date.UTC(2027, 0, 6);
    const queued = { queued: true };
    /** At noon, with room for 1000 bytes a day. */
    const noon = async (options: Parameters<typeof studio>[0] = {}) => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOON });
      const s = await people({ day: 1000, ...options });
      return { ...s, day: async () => (await s.ask(stan, { do: 'room' })).body.day };
    };
    afterEach(() => { vi.useRealTimers(); });

    test('songs in the queue share a limit that several at once can\'t pass, and hear when they may go on', async () => {
      const s = await noon();
      const got = await Promise.all(Array.from({ length: 6 }, (_, i) => reserve(s, i % 2 ? olga : ed, s.song, `a${i}`, bytes(400, i + 1), queued)));
      expect(got.map((x) => x.status).sort()).toEqual([200, 200, 429, 429, 429, 429]);
      expect(got.find((x) => x.status === 429)!.body).toEqual({ error: expect.stringContaining('tomorrow'), again: MIDNIGHT });
      expect(await s.day()).toEqual({ used: 800, total: 1000, again: MIDNIGHT });
      // Exactly full is fine.
      expect((await reserve(s, ed, s.song, 'b', bytes(201), queued)).status).toBe(429);
      expect((await reserve(s, ed, s.song, 'c', bytes(200), queued)).status).toBe(200);
      // Only the word itself puts one in the queue, and nothing of those that wait is left behind.
      expect((await reserve(s, ed, s.song, 'd', bytes(5), { queued: 'true' })).status).toBe(200);
      expect(Object.keys(s.database.at('files') as object)).toHaveLength(4);
    });

    test('what is shared by hand always passes, and counts', async () => {
      const s = await noon();
      expect((await send(s, ed, s.song, 'a', bytes(900))).status).toBe(200);
      expect((await reserve(s, olga, s.song, 'b', bytes(200, 2), queued)).status).toBe(429);
      expect((await send(s, olga, s.song, 'b', bytes(200, 2))).status).toBe(200);
      expect((await s.day()).used).toBe(1100);
    });

    test('the next day in UTC begins at nothing, and a clock that is a little behind doesn\'t bring the old one back', async () => {
      const s = await noon();
      await send(s, ed, s.song, 'a', bytes(1000));
      s.clock.ahead = MIDNIGHT - 1 - NOON;
      expect((await reserve(s, ed, s.song, 'b', bytes(700, 2), queued)).status).toBe(429);
      s.clock.ahead += 1;
      expect(await s.day()).toEqual({ used: 0, total: 1000, again: MIDNIGHT + 86_400_000 });
      expect((await reserve(s, ed, s.song, 'b', bytes(700, 2), queued)).status).toBe(200);
      s.clock.ahead -= 1000;
      expect((await reserve(s, ed, s.song, 'c', bytes(700, 3), queued)).body.again).toBe(MIDNIGHT + 86_400_000);
    });

    test('going on with a sound, or one that is already there, isn\'t counted again', async () => {
      const s = await noon({ part: 300 });
      const data = bytes(900);
      const first = (await reserve(s, olga, s.song, 'a', data, queued)).body;
      await put(s, first.link, data.slice(0, 300));
      for (let i = 0; i < 3; i++) expect((await reserve(s, olga, s.song, 'a', data, queued)).body).toMatchObject({ from: 300 });
      expect((await send(s, olga, s.song, 'a', data)).status).toBe(200);
      expect((await reserve(s, olga, s.song, 'a', data, queued)).body).toEqual({ ready: true });
      const { body: { song: other } } = await s.ask(olga, { do: 'create', title: 'Other' });
      expect((await reserve(s, olga, other, 'a', data, queued)).body).toEqual({ ready: true });
      expect((await s.day()).used).toBe(900);
      // Neither tidying up nor counting anew forgets the day.
      await s.ask(olga, { do: 'delete', song: other });
      s.clock.ahead = 80 * 60_000;
      await reserve(s, olga, s.song, 'b', bytes(1, 2));
      expect((await s.day()).used).toBe(901);
    });

    test('what was reserved stays counted until the day ends, also when it was given up', async () => {
      const s = await noon();
      const { body: { song } } = await s.ask(olga, { do: 'create', title: 'Given up' });
      await reserve(s, olga, song, 'never', bytes(500), queued);
      const { body: { link } } = await reserve(s, olga, song, 'came', bytes(300, 2), queued);
      await put(s, link, bytes(300, 2));
      await s.ask(olga, { do: 'delete', song });
      s.clock.ahead = 80 * 60_000;
      // This one tidies up behind it.
      await reserve(s, olga, s.song, 'x', bytes(1, 3));
      expect((await s.ask(stan, { do: 'room' })).body).toMatchObject({ used: 1, day: { used: 801 } });
      s.clock.ahead = 86_400_000;
      expect((await s.day()).used).toBe(0);
    });

    test('both limits can be set, and nonsense changes nothing', async () => {
      const limits = async (env: Record<string, string>) => { const { body } = await studio({ env }).ask(olga, { do: 'room' }); return [body.total, body.day.total]; };
      expect(await limits({ STORE_GB: '250', DAY_GB: ' 1.5 ' })).toEqual([250e9, 1.5e9]);
      for (const x of ['', ' ', '0', '-5', 'ten', '9,5', 'Infinity', '0.2']) expect(await limits({ STORE_GB: x, DAY_GB: x }), x).toEqual([9.5e9, 9e9]);
    });
  });

  test('a song that is asked for twice with the same key is made once, and a key opens nobody else\'s', async () => {
    const { ask, database } = await people();
    const make = { do: 'create', title: 'Once', key: randomUUID() };
    const [{ body: { song } }, again] = [await ask(olga, make), await ask(olga, make)];
    expect(again.body).toEqual({ song, since: database.at(`songs/${song}/created`) });
    const { body: { song: theirs } } = await ask(stan, make);
    expect(theirs).not.toBe(song);
    expect(database.at(`songs/${song}/owner`)).toBe('olga0');
    for (const key of ['x', '', 7, null, `${song}/x`]) expect((await ask(olga, { ...make, key })).status).toBe(400);
    await ask(olga, { do: 'delete', song });
    expect((await ask(olga, make)).body).toEqual({ song });
  });

  test('two devices that ask with the same key in one moment: one made it, and one that was cut off is put right', async () => {
    const { ask, database } = await people();
    const make = { do: 'create', title: 'Once', key: randomUUID() };
    const got = await Promise.all(Array.from({ length: 4 }, () => ask(olga, make)));
    expect(new Set(got.map((x) => x.body.song)).size).toBe(1);
    expect(got.filter((x) => x.body.since === undefined)).toHaveLength(1);
    const { song } = got[0]!.body;
    delete (database.root.members as Record<string, unknown>)[song];
    expect((await ask(olga, make)).body.since).toBeGreaterThan(0);
    expect(database.at(`members/${song}`)).toEqual({ olga0: { role: 'owner', name: 'Olga' } });
    (database.root.songs as Record<string, Record<string, unknown>>)[song]!.gone = true;
    expect((await ask(olga, make)).status).toBe(503);
  });

  test('songs in the queue fill at most 80 % of the space, and sharing by hand gets the rest', async () => {
    const s = await people({ total: 1000 });
    const queued = { queued: true };
    expect((await s.ask(stan, { do: 'room' })).body).toMatchObject({ total: 1000, queued: 800 });
    // Several at once can't pass it either.
    const got = await Promise.all(Array.from({ length: 5 }, (_, i) => reserve(s, i % 2 ? olga : ed, s.song, `a${i}`, bytes(400, i + 1), queued)));
    expect(got.map((x) => x.status).sort()).toEqual([200, 200, 507, 507, 507]);
    const no = await reserve(s, ed, s.song, 'b', bytes(1), queued);
    expect([no.status, no.body.error]).toEqual([507, expect.stringContaining('sharing one by hand still works')]);
    expect((await reserve(s, ed, s.song, 'c', bytes(200))).status).toBe(200);
    // Now it really is full, and nothing else is said.
    expect((await reserve(s, ed, s.song, 'd', bytes(1), queued)).body.error).toContain('The shared space is full');
  });

  test('many at once are all counted', async () => {
    const s = await people();
    const got = await Promise.all(Array.from({ length: 25 }, (_, i) => send(s, i % 2 ? olga : ed, s.song, `a${i}`, bytes(100, i + 1))));
    expect(got.every((x) => x.status === 200)).toBe(true);
    expect((await s.ask(olga, { do: 'room' })).body.used).toBe(2500);
    s.clock.ahead = 2 * 3_600_000;
    for (let i = 0; i < 9; i++) await reserve(s, ed, s.song, 'a0', bytes(100, 1));
    expect([store(s).used, store(s).open]).toEqual([2500, undefined]);
  });

  test('one person can\'t fill the space with sounds that never come, whatever becomes of them', async () => {
    const s = await people();
    const { song, clock } = s;
    const GB = 1_000_000_000;
    const claim = (who: Who, name: string, size = GB, to = song) => s.ask(who, { do: 'reserve', song: to, asset: name, bytes: size, sha: sha(name), type: 'audio/wav', packed: false });
    // What was begun before it was kept who did is nobody's.
    await s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify({ 'store/open/old': { bytes: GB, until: s.now() + 60_000 } }) });
    for (const name of ['a', 'b', 'c']) expect((await claim(ed, name)).status).toBe(200);
    const no = await claim(ed, 'd', 1);
    expect([no.status, no.body]).toEqual([429, { error: 'You have begun to send 3 GB of sounds that aren\'t all there yet, and 3 GB is the most. Let them finish, or try again in an hour.' }]);
    // Going on with one counts it once, and others aren't held up.
    for (let i = 0; i < 3; i++) expect((await claim(ed, 'a')).status).toBe(200);
    expect((await claim(olga, 'hers')).status).toBe(200);
    // A link that ran out still takes room, and so does a sound whose song was deleted.
    clock.ahead += 15 * 60_000;
    expect((await claim(ed, 'd', 1)).status).toBe(429);
    const { body: { song: other } } = await s.ask(stan, { do: 'create', title: 'Short' });
    for (const name of ['x', 'y', 'z']) expect((await claim(stan, name, GB, other)).status).toBe(200);
    expect((await s.ask(stan, { do: 'delete', song: other })).status).toBe(200);
    const { body: { song: next } } = await s.ask(stan, { do: 'create', title: 'Next' });
    expect((await claim(stan, 'w', GB, next)).status).toBe(429);
    // Later there is room again, but then the old ones have to fit in anew.
    clock.ahead += 70 * 60_000;
    for (const name of ['d', 'e', 'f']) expect((await claim(ed, name)).status, name).toBe(200);
    expect((await claim(ed, 'a')).status).toBe(429);
    expect((await s.ask(ed, { do: 'finish', song, asset: 'a' })).status).toBe(429);
  });

  test('what has arrived doesn\'t count as begun', async () => {
    const s = await people();
    for (const name of ['a', 'b']) expect((await s.ask(ed, { do: 'reserve', song: s.song, asset: name, bytes: 1_000_000_000, sha: sha(name), type: 'audio/wav', packed: false })).status).toBe(200);
    expect((await send(s, ed, s.song, 'small', bytes(100))).status).toBe(200);
    expect((await s.ask(ed, { do: 'reserve', song: s.song, asset: 'c', bytes: 1_000_000_000, sha: sha('c'), type: 'audio/wav', packed: false })).status).toBe(200);
  });

  test('when room is needed, uploads that broke off give theirs back, objects first', async () => {
    const s = await people({ total: 1000 });
    const { song, bucket, database } = s;
    const { body: { link } } = await reserve(s, ed, song, 'a', bytes(800));
    await put(s, link, bytes(800));
    expect((await reserve(s, olga, song, 'b', bytes(800, 2))).status).toBe(507);
    s.clock.ahead = 71 * 60_000;
    expect((await send(s, olga, song, 'b', bytes(800, 2))).status).toBe(200);
    expect([bucket.bytes, Object.keys(database.at('files') as object).length, database.at(`sounds/${song}/a`)]).toEqual([800, 1, null]);
    expect((await s.ask(ed, { do: 'finish', song, asset: 'a' })).status).toBe(404);
    // If the objects can't be deleted, the room stays taken.
    const other = await people({ total: 1000 });
    const { body: { link: old } } = await reserve(other, ed, other.song, 'a', bytes(800));
    await put(other, old, bytes(800));
    other.clock.ahead = 71 * 60_000;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(other.bucket, 'handle').mockImplementation(async () => new Response('', { status: 503 }));
    expect((await reserve(other, olga, other.song, 'b', bytes(800, 2))).status).toBe(500);
    expect((await other.ask(olga, { do: 'room' })).body.used).toBe(800);
  });

  test('the same sound in two songs of one owner is stored once, but only for whoever sent it', async () => {
    const s = await people();
    const { ask, song, bucket } = s;
    const data = bytes(1000);
    await send(s, olga, song, 'a', data);
    const { body: { song: second } } = await ask(olga, { do: 'create', title: 'Second' });
    expect((await reserve(s, olga, second, 'b', data)).body).toEqual({ ready: true });
    expect(bucket.bytes).toBe(1000);
    // Mallory edits one of Olga's songs and knows the fingerprint of a sound in another one. That isn't enough to get it.
    const { body: { code } } = await ask(olga, { do: 'invite', song: second, role: 'editor', mail: mallory.mail });
    await ask(mallory, { do: 'who', name: 'Mallory' });
    await ask(mallory, { do: 'accept', code });
    expect((await reserve(s, mallory, second, 'c', data)).body).toMatchObject({ ready: false, left: 1 });
    expect((await ask(mallory, { do: 'link', song: second, asset: 'c' })).status).toBe(404);
    // The first song goes, and the sound stays for the second one.
    await ask(olga, { do: 'delete', song });
    expect(bucket.bytes).toBe(1000);
    expect((await ask(olga, { do: 'link', song: second, asset: 'b' })).status).toBe(200);
    s.clock.ahead = 71 * 60_000;
    await ask(olga, { do: 'delete', song: second });
    expect([bucket.bytes, (await ask(olga, { do: 'room' })).body.used, s.database.at('files')]).toEqual([0, 0, null]);
  });

  test('only the owner releases a sound, and only when no version or later edit uses it', async () => {
    const s = await people();
    const { ask, song, database } = s;
    await send(s, ed, song, 'frozen', bytes(100));
    const save = (project: unknown) => s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify({
      [`saves/${song}/base`]: { key: 'base', number: 0 }, [`saves/${song}/songs/base`]: JSON.stringify(project),
    }) });
    await save({ tracks: [] });
    expect((await ask(ed, { do: 'drop', song, asset: 'frozen' })).status).toBe(403);
    expect((await ask(olga, { do: 'drop', song, asset: 'frozen' })).body).toEqual({ dropped: true });
    expect(database.at(`sounds/${song}/frozen`)).toBeNull();
    expect(database.at(`files/${Object.keys(database.at('files') as object)[0]}`)).toMatchObject({ gone: true });

    await send(s, ed, song, 'kept', bytes(200));
    await save({ tracks: [{ regions: [{ type: 'audio', assetId: 'kept' }] }] });
    expect((await ask(olga, { do: 'drop', song, asset: 'kept' })).body).toEqual({ dropped: false });
    await save({ tracks: [] });
    await s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify({
      [`edits/${song}/list/1`]: { changes: JSON.stringify([{ at: ['regions'], put: { type: 'audio', assetId: 'kept' } }]) },
    }) });
    expect((await ask(olga, { do: 'drop', song, asset: 'kept' })).body).toEqual({ dropped: false });
    expect(database.at(`sounds/${song}/kept`)).toMatchObject({ ready: true });

    // Dropping one of two sounds that share a stored file leaves the file alive for the other.
    const dup = bytes(120);
    await send(s, olga, song, 'first', dup);
    await send(s, olga, song, 'second', dup);
    const sharedFile = (database.at(`sounds/${song}/first`) as { file: string }).file;
    expect((database.at(`sounds/${song}/second`) as { file: string }).file).toBe(sharedFile);
    await save({ tracks: [{ regions: [{ type: 'audio', assetId: 'first' }] }] });
    expect((await ask(olga, { do: 'drop', song, asset: 'second' })).body).toEqual({ dropped: true });
    expect(database.at(`sounds/${song}/second`)).toBeNull();
    expect(database.at(`files/${sharedFile}`)).not.toMatchObject({ gone: true });
  });

  test('a deleted song leaves nothing behind, also when deleting it breaks off', async () => {
    const s = await people();
    const { ask, song, bucket, database } = s;
    for (const [asset, n] of [['a', 100], ['b', 200], ['c', 300]] as const) await send(s, ed, song, asset, bytes(n));
    await ask(olga, { do: 'invite', song, role: 'editor' });
    s.clock.ahead = 2 * 3_600_000;
    const { handle } = database;
    let left = 14;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const cut = vi.spyOn(database, 'handle').mockImplementation(async function (this: typeof database, r) { return left-- > 0 ? handle.call(database, r) : new Response('', { status: 500 }); });
    expect((await ask(olga, { do: 'delete', song })).status).toBe(500);
    cut.mockRestore();
    // Everyone else is out already, and the owner can ask again.
    expect((await ask(ed, { do: 'title', song, title: 'x' })).body.error).toBe('This song is private.');
    expect((await ask(olga, { do: 'delete', song })).status).toBe(200);
    await ask(olga, { do: 'create', title: 'Next' });
    const next = Object.keys(database.at('mine/olga0') as object)[0]!;
    // Whatever was counted wrong by breaking off is counted again when it matters.
    const full = doorman(settings(), { fetch: s.net, now: s.now, total: 300 });
    const { status } = await asker(full)(tokenOf(olga, {}, s.now()), { do: 'reserve', song: next, asset: 'z', bytes: 300, sha: sha('z'), type: '', packed: false });
    expect([status, bucket.bytes]).toEqual([200, 0]);
    expect(Object.keys(database.root).sort()).toEqual(['bucket', 'edits', 'files', 'look', 'members', 'mine', 'passes', 'people', 'songs', 'sounds', 'store']);
    for (const place of ['songs', 'members', 'edits', 'sounds']) expect(Object.keys(database.at(place) as object), place).toEqual([next]);
  });

  test('parts are small and the limit leaves room below Backblaze\'s own', async () => {
    const s = await people();
    expect((await reserve(s, ed, s.song, 'a', bytes(16_000_001))).body).toMatchObject({ left: 2, size: 16_000_000 });
    expect((await s.ask(ed, { do: 'room' })).body.total).toBe(9_500_000_000);
  });

  test('a link used a thousand times is counted and cleared bit by bit, while others go on sending', async () => {
    const s = await people();
    const { song, bucket } = s;
    bucket.page = 1000;
    const flood = async (link: string, times: number) => { for (let i = 0; i < times; i++) await put(s, link, bytes(1)); };
    const { body: { link } } = await reserve(s, ed, song, 'a', bytes(1));
    await flood(link, 1000);
    const requests = async (work: () => Promise<unknown>) => { const before = bucket.asked.length; await work(); return bucket.asked.length - before; };
    expect(await requests(async () => expect((await s.ask(ed, { do: 'finish', song, asset: 'a' })).status).toBe(200))).toBeLessThan(250);
    // What is left still counts.
    expect([bucket.bytes > 500, (await s.ask(ed, { do: 'room' })).body.used]).toEqual([true, bucket.bytes]);
    await flood(link, 200);
    s.clock.ahead = 71 * 60_000;
    const { body: { used } } = await s.ask(ed, { do: 'room' });
    let most = 0;
    for (let i = 0; i < 12; i++) most = Math.max(most, await requests(async () => expect((await send(s, olga, song, `b${i}`, bytes(10, i))).status).toBe(200)));
    expect(most).toBeLessThan(500);
    expect(used).toBeGreaterThan(500);
    expect([bucket.bytes, (await s.ask(ed, { do: 'room' })).body.used]).toEqual([121, 121]);
    // Somebody who goes on with a sound without ever finishing it is counted too.
    const again = (await reserve(s, ed, song, 'c', bytes(20))).body.link as string;
    for (let i = 0; i < 5; i++) await put(s, again, bytes(20));
    await reserve(s, ed, song, 'c', bytes(20));
    expect((await s.ask(ed, { do: 'room' })).body.used).toBe(121 + 100);
  });

  /** An upload that starts now and is through only when `end` is called. */
  const slowly = (s: Studio, link: string, data: Uint8Array<ArrayBuffer>) => {
    let end = () => {};
    const body = new ReadableStream({ start: (c) => { end = () => { c.enqueue(data); c.close(); }; } });
    const done = s.net(link, { method: 'PUT', body, duplex: 'half' } as RequestInit);
    return { end: async () => { end(); expect((await done).status).toBe(200); } };
  };
  test('an upload that arrives long after its sound was removed is counted and cleared all the same', async () => {
    const s = await people();
    const { ask, song, bucket, database } = s;
    const { body: { link } } = await reserve(s, ed, song, 'a', bytes(500));
    s.clock.ahead = 9 * 60_000;
    const slow = slowly(s, link, bytes(500));
    await ask(olga, { do: 'delete', song });
    s.clock.ahead = 40 * 60_000;
    const { body: { song: next } } = await ask(olga, { do: 'create', title: 'Next' });
    await send(s, olga, next, 'b', bytes(10));
    // The link ran out half an hour ago, but something may still be on its way.
    expect((await ask(olga, { do: 'room' })).body.used).toBe(510);
    await slow.end();
    expect(bucket.bytes).toBe(510);
    s.clock.ahead = 80 * 60_000;
    await send(s, olga, next, 'c', bytes(10, 2));
    expect([bucket.bytes, (await ask(olga, { do: 'room' })).body.used, Object.keys(database.at('files') as object).length]).toEqual([20, 20, 2]);
  });

  test('what no file knows of goes after a day, and nothing else does', async () => {
    const s = await people();
    const { ask, song, bucket } = s;
    const add = (key: string, age: number) => bucket.objects.set(key, [{ id: randomUUID(), at: s.now() - age, body: bytes(7) }]);
    await send(s, ed, song, 'a', bytes(1000));
    const [old, fresh] = [`${randomUUID()}/0`, `${randomUUID()}/0`];
    for (let i = 0; i < 5; i++) add(`${randomUUID()}/${i}`, 25 * 3_600_000);
    add(old, 25 * 3_600_000);
    add(fresh, 20 * 3_600_000);
    // Not one of ours.
    add('notes.txt', 99 * 3_600_000);
    // A page now and then is enough, and it goes on where it stopped.
    for (let i = 0; i < 8; i++) { s.clock.ahead += 11 * 60_000; await reserve(s, ed, song, 'a', bytes(1000)); }
    expect(bucket.objects.has(old)).toBe(false);
    expect([[...bucket.objects.keys()].filter((x) => !x.startsWith('studio/')).length, bucket.objects.has(fresh), bucket.objects.has('notes.txt')]).toEqual([3, true, true]);
    expect((await ask(lisa, { do: 'link', song, asset: 'a' })).status).toBe(200);
  });

  test('extra versions of a finished sound go, however late they came, and never the one that counts', async () => {
    const s = await people({ part: 400 });
    const { ask, song, bucket, database } = s;
    const data = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
    await send(s, ed, song, 'a', data);
    await send(s, ed, song, 'b', bytes(5));
    // One that is still being sent isn't looked at.
    const { link } = (await reserve(s, ed, song, 'c', bytes(700))).body;
    await put(s, link, bytes(400));
    const visit = async (times: number) => { for (let i = 0; i < times; i++) { s.clock.ahead += 11 * 60_000; await reserve(s, olga, song, 'b', bytes(5)); } };
    // Everything is settled.
    await visit(12);
    const { file } = database.at(`sounds/${song}/a`) as { file: string };
    const late = (i: number, age: number, body: Uint8Array<ArrayBuffer>) => { const key = `${file}/${i}`; bucket.objects.set(key, [{ id: `late-${randomUUID()}`, at: s.now() - age, body }, ...bucket.objects.get(key)!]); };
    for (const i of [0, 0, 0, 1, 2]) late(i, 61 * 60_000, bytes(300, 9));
    expect(bucket.bytes).toBe(1000 + 5 + 400 + 5 * 300);
    await visit(12);
    expect(bucket.bytes).toBe(1000 + 5 + 400);
    const got = async () => Buffer.concat(await Promise.all((await ask(lisa, { do: 'link', song, asset: 'a' })).body.links.map(async (l: string) => Buffer.from(await (await s.net(l)).arrayBuffer()))));
    expect((await got()).equals(Buffer.from(data))).toBe(true);
    // What came a moment ago may be on its way to being the one that counts.
    late(1, 0, bytes(300, 9));
    const before = bucket.objects.get(`${file}/1`)!.length;
    await visit(1);
    expect([before, bucket.objects.get(`${file}/1`)!.length]).toEqual([2, 2]);
    await visit(16);
    expect([bucket.objects.get(`${file}/1`)!.length, (await got()).equals(Buffer.from(data))]).toEqual([1, true]);
  });

  test('leftovers are only looked for when database and bucket belong together', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = await people();
    const { song, bucket, database } = s;
    const marks = () => [...bucket.objects.keys()].filter((x) => x.startsWith('studio/'));
    // Made before the first song, while both were empty, and only once.
    const id = database.at('bucket');
    expect(marks()).toEqual([`studio/${id}`]);
    await s.ask(olga, { do: 'create', title: 'Another' });
    expect([marks(), database.at('bucket')]).toEqual([[`studio/${id}`], id]);
    await send(s, ed, song, 'a', bytes(10));
    const old = `${randomUUID()}/0`;
    const add = () => bucket.objects.set(old, [{ id: randomUUID(), at: s.now() - 25 * 3_600_000, body: bytes(7) }]);
    const visit = async () => { for (let i = 0; i < 6; i++) { s.clock.ahead += 11 * 60_000; expect((await reserve(s, ed, song, 'a', bytes(10))).status).toBe(200); } return bucket.objects.has(old); };
    add();
    database.root.bucket = randomUUID();
    expect(await visit()).toBe(true);
    delete database.root.bucket;
    expect(await visit()).toBe(true);
    // Nor is it marked now, because there are files.
    await s.ask(olga, { do: 'create', title: 'One more' });
    expect([await visit(), database.at('bucket')]).toEqual([true, null]);
    database.root.bucket = id;
    bucket.objects.delete(`studio/${id}`);
    expect(await visit()).toBe(true);
    bucket.objects.set(`studio/${id}`, [{ id: 'x', at: s.now(), body: bytes(0) }]);
    expect(await visit()).toBe(false);

    // A new database with the bucket of an old one: its sounds stay.
    const other = studio();
    other.bucket.objects.set(old, [{ id: randomUUID(), at: 0, body: bytes(7) }]);
    await other.ask(olga, { do: 'who', name: 'Olga' });
    const { body: { song: first } } = await other.ask(olga, { do: 'create', title: 'x' });
    await send(other, olga, first, 'a', bytes(10));
    for (let i = 0; i < 4; i++) { other.clock.ahead += 11 * 60_000; await reserve(other, olga, first, 'a', bytes(10)); }
    expect([[...other.bucket.objects.keys()].includes(old), other.database.at('bucket')]).toEqual([true, null]);
  });

  test('a sound that is added while its song is deleted doesn\'t stay', async () => {
    const s = await people();
    const { ask, song, database, bucket } = s;
    const data = bytes(1000);
    await send(s, olga, song, 'a', data);
    s.clock.ahead = 3 * 3_600_000;
    for (const [asset, sound] of [['known', data], ['new', bytes(300, 5)]] as const) {
      const { body: { song: second } } = await ask(olga, { do: 'create', title: 'Second' });
      // The song goes at the moment its new sound is written down.
      const { handle } = database;
      const spy = vi.spyOn(database, 'handle').mockImplementation(async function (this: typeof database, r) {
        if (r.method === 'PUT' && new URL(r.url).pathname === `/sounds/${second}/${asset}.json`) { spy.mockRestore(); expect((await ask(olga, { do: 'delete', song: second })).status).toBe(200); }
        return handle.call(database, r);
      });
      expect((await reserve(s, olga, second, asset, sound)).status, asset).toBe(403);
      expect(database.at(`sounds/${second}`)).toBeNull();
      const files = Object.values(database.at('files') as Record<string, { gone?: boolean; in?: object }>).filter((x) => !x.gone);
      expect(files.map((x) => Object.keys(x.in ?? {}))).toEqual([[song]]);
    }
    s.clock.ahead += 2 * 3_600_000;
    await send(s, olga, song, 'z', bytes(1));
    expect([bucket.bytes, (await ask(olga, { do: 'room' })).body.used]).toEqual([1001, 1001]);
  });

  test('two tabs that finish the same sound at once don\'t delete it from under each other', async () => {
    const s = await people();
    const { ask, song, bucket } = s;
    const { body: { link } } = await reserve(s, ed, song, 'a', bytes(100));
    await put(s, link, bytes(100));
    // While the first has looked and not yet written, one more arrives and the second does all of it.
    const { handle } = bucket;
    const spy = vi.spyOn(bucket, 'handle').mockImplementation(async function (this: typeof bucket, r) {
      const got = await handle.call(bucket, r);
      if (r.url.includes('versions')) {
        spy.mockRestore();
        await put(s, link, bytes(100));
        expect((await ask(ed, { do: 'finish', song, asset: 'a' })).status).toBe(200);
      }
      return got;
    });
    expect((await ask(ed, { do: 'finish', song, asset: 'a' })).status).toBe(200);
    const { body: { links } } = await ask(lisa, { do: 'link', song, asset: 'a' });
    expect((await s.net(links[0])).status).toBe(200);
  });

  test('sizes that can\'t be are refused', async () => {
    const s = await people();
    for (const n of [0, -1, 1.5, 1_000_000_001, '5', null, Number.NaN]) expect((await s.ask(ed, { do: 'reserve', song: s.song, asset: 'a', bytes: n, sha: sha('a'), type: '', packed: false })).status, String(n)).toBe(400);
    for (const more of [{ sha: 'x' }, { type: 'a\nb' }, { type: 7 }]) expect((await reserve(s, ed, s.song, 'a', bytes(5), more)).status).toBe(400);
    expect(store(s)).toEqual({});
  });
});

// --- Bands, profiles, publishing and copies ----------------------------------------------------

const PICTURE = `data:image/jpeg;base64,${'A'.repeat(400)}`;
const server = (s: Studio, values: Record<string, unknown>) => s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify(values) });
/** Olga's band with Ed in it. Stan is only in the studio, and Lisa only in the song. */
async function band(options?: Parameters<typeof studio>[0]) {
  const s = await people(options);
  const { ask } = s;
  const { body: { band: id } } = await ask(olga, { do: 'bandNew', name: ' The  Band ', picture: PICTURE });
  const join = async (who: Who) => {
    const { body: { code } } = await ask(olga, { do: 'invite', band: id, mail: who.mail });
    expect(await ask(who, { do: 'accept', code })).toEqual({ status: 200, body: { band: id } });
  };
  await join(ed);
  return { ...s, band: id as string, join };
}
const may = async (s: Studio, who: Who, song: string) => (await s.ask(who, { do: 'title', song, title: 'x' })).status === 200;

describe('matching BandLab songs', () => {
  async function pair() {
    const s = await people();
    const key = crypto.randomUUID();
    const base = crypto.randomUUID();
    const origin = { app: 'bandlab', song: key, people: ['Owner', 'Other'] };
    await server(s, { [`saves/${s.song}`]: { base: { key: base, number: 0 }, songs: { [base]: JSON.stringify({ origin }) } } });
    const report = (p: Who, song: true | string = true) => s.ask(p, { do: 'matches', songs: { [key]: song } });
    const answer = (p: Who, other: Who, yes = true) => s.ask(p, { do: 'together', person: other.uid, yes });
    const join = (p = stan) => s.ask(p, { do: 'joinSong', key, song: s.song });
    expect((await report(olga, s.song)).status).toBe(200);
    return { ...s, report, answer, join, key };
  }

  async function copies() {
    const s = await pair();
    const song = crypto.randomUUID(), base = crypto.randomUUID();
    await server(s, {
      [`songs/${song}`]: { owner: stan.uid, created: 1 }, [`members/${song}/stan0`]: { role: 'owner', name: 'Stan' },
      [`saves/${song}`]: { base: { key: base }, songs: { [base]: JSON.stringify({ origin: { app: 'bandlab', song: s.key } }) } },
      [`edits/${song}/last`]: 0, [`mine/stan0/${song}`]: 'owner',
    });
    await s.report(stan, song);
    await s.answer(olga, stan);
    await s.answer(stan, olga);
    return { ...s, copy: song };
  }

  function during(s: Studio, when: (r: Request) => boolean, work: () => Promise<unknown>) {
    const { handle } = s.database;
    const spy = vi.spyOn(s.database, 'handle').mockImplementation(async (r) => {
      if (when(r)) { spy.mockRestore(); await work(); }
      return handle.call(s.database, r);
    });
  }

  test('crossing joins cannot make each person an editor in the other copy', async () => {
    const s = await copies();
    let reverse = 0;
    during(s, (r) => r.method === 'PUT' && r.url.includes('/members/'), async () => {
      await server(s, { [`members/${s.song}/ed0`]: null, [`members/${s.song}/lisa0`]: null });
      reverse = (await s.ask(olga, { do: 'joinSong', song: s.copy, key: s.key })).status;
    });
    await s.join();
    expect(reverse).toBe(403);
    expect(s.database.at(`members/${s.copy}/olga0`)).toBeNull();
  });

  test.each(['keep apart', 'lost pass'])('%s during a join rolls back access', async (reason) => {
    const s = await copies();
    during(s, (r) => r.method === 'PUT' && r.url.includes('/members/'), async () => {
      if (reason === 'keep apart') await s.answer(olga, stan, false);
      else await server(s, { 'passes/olga@example,test': null });
    });
    expect((await s.join()).status).toBe(403);
    expect(s.database.at(`members/${s.song}/stan0`)).toBeNull();
    expect(s.database.at(`mine/stan0/${s.song}`)).toBeNull();
    expect(s.database.at(`together/stan0/joined/${s.key}`)).toBeNull();
  });

  test('a stale hash cannot grant access at join time', async () => {
    const s = await copies();
    await server(s, { [`saves/${s.song}/base`]: null });
    expect((await s.join()).status).toBe(403);
    expect(s.database.at(`members/${s.song}/stan0`)).toBeNull();
  });

  test('only explicit deletion or account deletion can remove a marked copy', async () => {
    const s = await copies();
    await server(s, { [`songs/${s.copy}/into`]: { song: s.song, number: 0 } });
    const remove = { do: 'delete', song: s.copy };
    expect((await s.ask(stan, remove)).status).toBe(403);
    expect((await s.ask(stan, { ...remove, copy: 'true' })).status).toBe(403);
    expect((await s.ask(stan, { ...remove, copy: true })).status).toBe(200);
    expect(s.database.at(`songs/${s.copy}`)).toBeNull();
    await server(s, { [`songs/${s.song}/into`]: { song: s.copy, number: 0 } });
    expect((await s.ask(olga, { do: 'deleteAccount' })).status).toBe(200);
    expect(s.database.at(`songs/${s.song}`)).toBeNull();
  });

  test('only the second yes confirms an agreement', async () => {
    const s = await pair();
    await s.report(stan);
    expect((await s.answer(stan, olga)).body.agreed).toBe(false);
    expect((await s.answer(olga, stan)).body.agreed).toBe(true);
  });

  test('a repair racing removal cannot put the song back in the Library', async () => {
    const s = await copies();
    await s.join();
    await server(s, { [`mine/stan0/${s.song}`]: null });
    during(s, (r) => r.method === 'PATCH', () => s.ask(olga, { do: 'remove', song: s.song, person: stan.uid }));
    expect((await s.report(stan)).body.plans[s.key]?.joined).toBeFalsy();
    expect(s.database.at(`mine/stan0/${s.song}`)).toBeNull();
  });

  test('a completed join repairs a missing Library row', async () => {
    const s = await copies();
    await s.join();
    await server(s, { [`mine/stan0/${s.song}`]: null });
    expect((await s.report(stan)).body.plans[s.key].joined).toBe(true);
    expect(s.database.at(`mine/stan0/${s.song}`)).toBe('editor');
  });

  test('a marked copy cannot host a join or win as our own song', async () => {
    const s = await copies();
    await server(s, { [`songs/${s.song}/into`]: { song: crypto.randomUUID(), number: 0 } });
    expect((await s.report(stan)).body.plans[s.key]?.song).toBeUndefined();
    expect((await s.join()).status).toBe(403);
    expect((await s.report(olga)).body.plans[s.key]?.song).toBe(s.copy);
  });

  test('another upload cannot replace a destination someone has joined', async () => {
    const s = await copies();
    await s.join();
    const other = crypto.randomUUID();
    await server(s, { [`songs/${other}`]: { owner: olga.uid }, [`saves/${other}`]: s.database.at(`saves/${s.song}`) });
    expect((await s.report(olga, other)).status).toBe(200);
    expect(s.database.at(`together/olga0/songs/${s.key}`)).toBe(s.song);
    await server(s, { [`songs/${s.song}/into`]: { song: other, number: 0 } });
    await s.report(olga, other);
    expect(s.database.at(`together/olga0/songs/${s.key}`)).toBe(other);
  });

  test('a second report of 50 joined songs reads no saved projects', async () => {
    const s = await copies();
    const songs: Record<string, true> = {};
    const rows: Record<string, unknown> = {};
    for (let i = 0; i < 50; i++) {
      const key = crypto.randomUUID(), song = crypto.randomUUID(), base = crypto.randomUUID();
      songs[key] = true;
      rows[`songs/${song}`] = { owner: olga.uid };
      rows[`members/${song}/stan0`] = { role: 'editor' };
      rows[`saves/${song}`] = { base: { key: base }, songs: { [base]: JSON.stringify({ origin: { app: 'bandlab', song: key } }) } };
      rows[`together/olga0/songs/${key}`] = song;
      rows[`together/stan0/joined/${key}`] = { song, owner: olga.uid };
    }
    await server(s, rows);
    const report = () => s.ask(stan, { do: 'matches', songs });
    await report();
    const requests = vi.spyOn(s.database, 'handle');
    expect(Object.keys((await report()).body.plans)).toHaveLength(50);
    expect(requests.mock.calls.filter(([r]) => /\/saves\/[^/]+\/songs\//.test(r.url)).length).toBe(0);
  });

  test('a completed join survives a change of answer, and only the owner can mark the copy', async () => {
    const s = await copies();
    const mark = { do: 'into', song: s.copy, to: s.song, number: 0 };
    expect((await s.ask(stan, mark)).status).toBe(403);
    await s.join();
    await s.answer(stan, olga, false);
    expect((await s.report(stan)).body.plans[s.key]).toMatchObject({ song: s.song, owner: olga.uid, joined: true });
    expect((await s.ask(olga, mark)).status).toBe(403);
    expect((await s.ask(stan, mark)).status).toBe(200);
    expect(s.database.at(`songs/${s.copy}/into`)).toEqual({ song: s.song, number: 0 });
    expect(await may(s, stan, s.copy)).toBe(true);
  });

  test.each(['membership', 'song'])('a report clears a reservation missing its %s', async (missing) => {
    const s = await copies();
    await s.join();
    await server(s, { [missing === 'membership' ? `members/${s.song}/stan0` : `songs/${s.song}`]: null });
    await s.report(stan);
    expect(s.database.at(`together/stan0/joined/${s.key}`)).toBeNull();
  });

  test('a hash alone, a forged id and one yes open nothing, and no is private', async () => {
    const s = await pair();
    expect((await s.answer(stan, olga)).status).toBe(403);
    expect((await s.report(stan, s.song)).status).toBe(403);
    expect((await s.ask(olga, { do: 'matches', songs: { [crypto.randomUUID()]: s.song } })).status).toBe(403);
    expect((await s.report(stan)).body.people).toEqual([{ id: olga.uid, name: 'Olga', same: [s.key], agreed: false }]);
    expect((await s.join()).status).toBe(403);
    await s.answer(stan, olga);
    const waiting = await s.report(stan);
    expect((await s.join()).status).toBe(403);
    await s.answer(olga, stan, false);
    expect(await s.report(stan)).toEqual(waiting);
    expect((await s.join()).status).toBe(403);
    expect((await s.ask(stan, { do: 'matches', songs: Object.fromEntries(Array.from({ length: 501 }, () => [crypto.randomUUID(), true])) })).status).toBe(400);
  });

  test('two joins at once make one editor and one message. Removal, departure and losing a pass win', async () => {
    const s = await pair();
    await s.report(stan);
    await Promise.all([s.answer(stan, olga), s.answer(olga, stan)]);
    await s.report(lisa);
    await s.answer(lisa, stan);
    await s.answer(stan, lisa);
    expect((await s.join(lisa)).status).toBe(403);
    const joined = await Promise.all([s.join(), s.join()]);
    expect(joined.map((x) => x.status)).toEqual([200, 200]);
    expect(s.database.at(`members/${s.song}/stan0/role`)).toBe('editor');
    expect(Object.values(s.database.at(`messages/${s.song}`) as object).filter((x) => x.by === stan.uid)).toHaveLength(1);
    await s.ask(olga, { do: 'remove', song: s.song, person: stan.uid });
    expect((await s.join()).status).toBe(403);
    await s.report(ed);
    await s.answer(ed, olga);
    await s.answer(olga, ed);
    await s.ask(ed, { do: 'remove', song: s.song, person: ed.uid });
    expect((await s.join(ed)).status).toBe(403);
    await server(s, { 'passes/olga@example,test': null });
    expect((await s.report(stan)).body.people.map((p: { id: string }) => p.id)).not.toContain(olga.uid);
  });

  test('a request still in flight cannot restore a deleted account or its access', async () => {
    const s = await pair();
    await s.report(stan);
    await s.answer(stan, olga);
    await s.answer(olga, stan);
    const happened = meanwhile(s, 5, () => s.ask(stan, { do: 'deleteAccount' }));
    expect((await s.join()).status).toBe(403);
    expect(happened()).toBe(true);
    expect(s.database.at(`members/${s.song}/stan0`)).toBeNull();
    expect(s.database.at('together/stan0')).toBeNull();
  });

  test('an older song with fewer people cannot replace a shared song, and two shared songs stay apart', async () => {
    const s = await copies(), song = s.copy;
    expect((await s.report(stan, song)).body.plans[s.key]).toMatchObject({ song: s.song });
    await server(s, { [`members/${song}/ed0`]: { role: 'editor', name: 'Ed' } });
    expect((await s.report(stan, song)).body.plans[s.key]).toEqual({ apart: true });
    expect((await s.join()).status).toBe(403);
    expect(s.database.at(`songs/${song}/owner`)).toBe(stan.uid);
  });

  test('a deleted account cannot use an earlier match and takes both answers along', async () => {
    const s = await pair();
    await s.report(stan);
    await s.answer(olga, stan);
    await s.answer(stan, olga);
    expect((await s.ask(stan, { do: 'deleteAccount' })).status).toBe(200);
    expect((await s.join()).status).toBe(403);
    expect(s.database.at('together/stan0')).toBeNull();
    expect(s.database.at('together/olga0/answers')).toBeNull();
  });
});

describe('bands', () => {
  test('strangers, former members and members who aren\'t the owner are refused, and change nothing', async () => {
    const s = await band();
    const { ask, database, song, band: id, join } = s;
    await join(stan);
    await ask(olga, { do: 'invite', band: id });
    const [invitation] = (await ask(olga, { do: 'sent', band: id })).body;
    expect((await ask(olga, { do: 'bandOut', band: id, person: 'stan0' })).body).toEqual({ links: 1 });
    await ask(stan, { do: 'who' });
    const { body: { song: eds } } = await ask(ed, { do: 'create', title: 'Ed\'s' });
    const { body: { song: stans } } = await ask(stan, { do: 'create', title: 'Stan\'s' });
    const before = structuredClone(database.root);
    const owners = [{ do: 'bandEdit', band: id, name: 'Mine' }, { do: 'bandEnd', band: id }, { do: 'invite', band: id, mail: 'x@example.test' }, { do: 'sent', band: id }, { do: 'bandOut', band: id, person: 'olga0' }];
    for (const body of owners) {
      expect(await ask(ed, body), body.do).toEqual({ status: 403, body: { error: 'Only the owner of the band can do this.' } });
      for (const who of [stan, lisa, nina, mallory, { ...olga, verified: false }]) expect(await ask(who, body), `${who.uid} ${body.do}`).toEqual({ status: 403, body: { error: 'This band is private.' } });
    }
    expect((await ask(ed, { do: 'end', id: invitation.id })).status).toBe(404);
    // Someone's own song into a band they aren't in, and a song that isn't theirs into one they are in.
    expect((await ask(stan, { do: 'bandSong', band: id, song: stans })).body.error).toBe('This band is private.');
    expect((await ask(ed, { do: 'bandSong', band: id, song })).body.error).toBe('Only the owner of the song can do this.');
    for (const forged of [randomUUID(), stans, id]) expect((await ask(ed, { do: 'bandSong', band: id, song: forged })).body.error).toBe('This song is private.');
    // Neither is a band a song, nor a song a band.
    expect((await ask(olga, { do: 'title', song: id, title: 'x' })).status).toBe(403);
    expect((await ask(ed, { do: 'bandSong', band: song, song: eds })).body.error).toBe('This band is private.');
    for (const bad of ['../x', '', 7, null]) expect((await ask(olga, { do: 'bandEdit', band: bad, name: 'x' })).status).toBe(400);
    expect((await ask(olga, { do: 'bandOut', band: id, person: 'olga0' })).status).toBe(409);
    expect(database.root).toEqual(before);
  });

  test('its songs open for everyone in it, for new people too, and for nobody who is out', async () => {
    const s = await band();
    const { ask, database, song, band: id, join } = s;
    // Lisa is in the song by name, only to listen.
    await join(lisa);
    expect((await ask(olga, { do: 'bandSong', band: id, song })).status).toBe(200);
    expect(database.at(`members/${song}`)).toEqual({
      olga0: { role: 'owner', name: 'Olga' }, ed0: { role: 'editor', name: 'Ed', own: 'editor', band: id }, lisa0: { role: 'editor', name: 'Lisa', own: 'listener', band: id },
    });
    await join(stan);
    expect(database.at(`members/${song}/stan0`)).toEqual({ role: 'editor', name: 'Stan', band: id });
    expect([await may(s, stan, song), await may(s, lisa, song), database.at(`mine/stan0/${song}`)]).toEqual([true, true, 'editor']);
    // Who is in through the band can't be taken out of one song only.
    expect((await ask(olga, { do: 'remove', song, person: 'stan0' })).status).toBe(409);
    expect((await ask(stan, { do: 'remove', song, person: 'stan0' })).status).toBe(409);
    expect((await ask(olga, { do: 'role', song, person: 'stan0', role: 'listener' })).status).toBe(409);

    await ask(olga, { do: 'bandOut', band: id, person: 'stan0' });
    expect([await may(s, stan, song), database.at(`members/${song}/stan0`), database.at(`mine/stan0/${song}`), database.at('mybands/stan0')]).toEqual([false, null, null, null]);
    // Lisa leaves by herself, and is what she was before.
    expect((await ask(lisa, { do: 'bandOut', band: id, person: 'lisa0' })).body).toEqual({});
    expect([database.at(`members/${song}/lisa0`), database.at(`mine/lisa0/${song}`), await may(s, lisa, song)]).toEqual([{ role: 'listener', name: 'Lisa' }, 'listener', false]);

    await join(stan);
    await ask(olga, { do: 'bandSong', band: null, song });
    expect(database.at(`members/${song}`)).toEqual({ olga0: { role: 'owner', name: 'Olga' }, ed0: { role: 'editor', name: 'Ed' }, lisa0: { role: 'listener', name: 'Lisa' } });
    expect([await may(s, stan, song), await may(s, ed, song), database.at('bandsongs')]).toEqual([false, true, null]);
  });

  test('what is left behind by a request that broke off opens nothing', async () => {
    const s = await band();
    const { ask, database, song, band: id, join } = s;
    await join(stan);
    await ask(olga, { do: 'bandSong', band: id, song });
    const row = database.at(`members/${song}/stan0`);
    await server(s, { [`crew/${id}/stan0`]: null });
    expect(await may(s, stan, song)).toBe(false);
    await server(s, { [`crew/${id}/stan0`]: { role: 'member', name: 'Stan' }, [`songs/${song}/band`]: null, [`members/${song}/stan0`]: row });
    expect(await may(s, stan, song)).toBe(false);
    // Lisa's own way in counts even then.
    await server(s, { [`members/${song}/lisa0`]: { role: 'editor', name: 'Lisa', own: 'listener', band: id } });
    expect([(await ask(lisa, { do: 'title', song, title: 'x' })).body.error, (await ask(lisa, { do: 'link', song, asset: 'a' })).status]).toEqual(['You can only listen to this song.', 404]);
  });

  test('a song that comes in while someone joins or goes ends up right', async () => {
    for (let i = 0; i < 5; i++) {
      const s = await band();
      const { ask, song, band: id, join, database } = s;
      await Promise.all([ask(olga, { do: 'bandSong', band: id, song }), join(stan)]);
      expect(await may(s, stan, song)).toBe(true);
      await ask(olga, { do: 'bandSong', band: null, song });
      await Promise.all([ask(olga, { do: 'bandSong', band: id, song }), ask(olga, { do: 'bandOut', band: id, person: 'stan0' })]);
      expect([await may(s, stan, song), database.at(`crew/${id}/stan0`)]).toEqual([false, null]);
    }
  });

  test('leaving takes one\'s own songs along, and deleting it gives every song back', async () => {
    const s = await band();
    const { ask, song, band: id, join, database } = s;
    await join(stan);
    const { body: { song: eds } } = await ask(ed, { do: 'create', title: 'Ed\'s' });
    for (const [who, x] of [[olga, song], [ed, eds]] as const) expect((await ask(who, { do: 'bandSong', band: id, song: x })).status).toBe(200);
    expect([await may(s, stan, eds), await may(s, olga, eds)]).toEqual([true, true]);
    await ask(ed, { do: 'bandOut', band: id, person: 'ed0' });
    expect([await may(s, stan, eds), await may(s, ed, eds), database.at(`songs/${eds}/band`)]).toEqual([false, true, null]);
    await ask(olga, { do: 'invite', band: id, mail: 'late@example.test' });
    expect((await ask(olga, { do: 'bandEnd', band: id })).status).toBe(200);
    expect([await may(s, stan, song), await may(s, olga, song), await may(s, ed, song)]).toEqual([false, true, true]);
    expect(JSON.stringify(database.root)).not.toContain(id);
  });

  test('leaving takes all of one\'s songs out at once, also when the rest breaks off', async () => {
    const s = await band();
    const { ask, band: id, join, database } = s;
    await join(stan);
    const songs: string[] = [];
    for (const title of ['One', 'Two', 'Three']) {
      const { body: { song: x } } = await ask(ed, { do: 'create', title });
      expect((await ask(ed, { do: 'bandSong', band: id, song: x })).status).toBe(200);
      songs.push(x);
    }
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = false;
    const fetch = (async (to: string, init?: RequestInit) => {
      if (broken) return new Response(null, { status: 500 });
      broken = init?.method === 'PATCH' && String(init.body).includes(`"bandsongs/${id}/`);
      return s.net(to, init);
    }) as typeof globalThis.fetch;
    expect((await asker(doorman(settings(), { fetch }))(ed, { do: 'bandOut', band: id, person: 'ed0' })).status).toBe(500);
    expect([broken, database.at('bandsongs')]).toEqual([true, null]);
    for (const x of songs) expect([database.at(`songs/${x}/band`), await may(s, ed, x), await may(s, stan, x), await may(s, olga, x)]).toEqual([null, true, false, false]);
    // He is still in it, so he can ask again.
    expect((await ask(ed, { do: 'bandOut', band: id, person: 'ed0' })).status).toBe(200);
    expect([database.at(`crew/${id}/ed0`), database.at('mybands/ed0')]).toEqual([null, null]);
  });

  test('links work once, names and pictures have limits, and only so many bands and people fit', async () => {
    const s = await band();
    const { ask, band: id, database } = s;
    const { body: { code } } = await ask(olga, { do: 'invite', band: id });
    expect((await ask(nina, { do: 'accept', code })).status).toBe(403);
    expect((await Promise.all([ask(stan, { do: 'accept', code }), ask(lisa, { do: 'accept', code })])).map((x) => x.status).sort()).toEqual([200, 404]);
    await ask(olga, { do: 'bandEdit', band: id, name: `New\n${'x'.repeat(100)}` });
    expect(database.at(`bands/${id}`)).toMatchObject({ name: `New ${'x'.repeat(76)}`, owner: 'olga0', pictured: expect.any(Number) });
    for (const picture of ['https://evil.test/a.jpg', 'data:image/svg+xml;base64,AAAA', `data:image/jpeg;base64,${'A'.repeat(60_001)}`, 7]) expect((await ask(olga, { do: 'bandEdit', band: id, picture })).status).toBe(400);
    expect((await ask(olga, { do: 'bandNew', name: ' ' })).status).toBe(400);
    await ask(olga, { do: 'bandEdit', band: id, picture: null });
    expect([database.at(`pictures/${id}`), database.at(`bands/${id}/pictured`)]).toEqual([null, null]);
    await server(s, Object.fromEntries(Array.from({ length: 18 }, () => [`mybands/olga0/${randomUUID()}`, 'owner'])));
    expect((await Promise.all([1, 2, 3].map(() => ask(olga, { do: 'bandNew', name: 'x' })))).map((x) => x.status).sort()).toEqual([200, 409, 409]);
    const crew = database.at(`crew/${id}`) as object;
    await server(s, Object.fromEntries(Array.from({ length: 30 - Object.keys(crew).length }, (_, i) => [`crew/${id}/p${i}`, { role: 'member', name: 'P' }])));
    const { body: { code: full } } = await ask(olga, { do: 'invite', band: id, mail: mallory.mail });
    await ask(mallory, { do: 'who', name: 'Mallory' });
    expect((await ask(mallory, { do: 'accept', code: full })).status).toBe(409);
    expect(database.at(`crew/${id}/mallory0`)).toBeNull();
    // A place gets free, and the same invitation still works.
    await server(s, { [`crew/${id}/p0`]: null });
    expect((await ask(mallory, { do: 'accept', code: full })).status).toBe(200);
  });
});

describe('usernames and profiles', () => {
  test('a username belongs to one person, also when two want it at once', async () => {
    const s = await people();
    const { ask, database } = s;
    for (let i = 0; i < 5; i++) {
      const got = await Promise.all([olga, ed, lisa].map((who) => ask(who, { do: 'describe', handle: `Same_${i}` })));
      expect(got.map((x) => x.status).sort()).toEqual([200, 409, 409]);
    }
    await ask(olga, { do: 'describe', handle: 'olga' });
    expect((await ask(ed, { do: 'describe', handle: 'OLGA' })).body.error).toBe('Someone else has this username. Choose another one.');
    // The old one is free again.
    await ask(olga, { do: 'describe', handle: 'olga_2' });
    expect((await ask(ed, { do: 'describe', handle: 'olga' })).status).toBe(200);
    // Going to and fro in two tabs leaves each person exactly the one they have.
    await Promise.all(['one', 'two', 'one', 'two', 'one'].map((handle) => ask(ed, { do: 'describe', handle })));
    const names = database.at('names') as Record<string, { id: string }>;
    expect(Object.entries(names).filter(([, x]) => x.id === 'ed0').map(([x]) => x)).toEqual([database.at('people/ed0/handle')]);
    for (const handle of ['a', 'x'.repeat(31), 'a b', 'a.b', 'a/b', 'ä12', '__proto__/x', '', null, 7]) expect((await ask(ed, { do: 'describe', handle })).status, String(handle)).toBe(400);
  });

  test('two tabs that choose different usernames leave the person only the last one', async () => {
    const s = await people();
    let arrived = () => {};
    let go = () => {};
    const waits = new Promise<void>((done) => { arrived = done; });
    const gate = new Promise<void>((done) => { go = done; });
    let looks = 0;
    // The first tab stops right before it makes sure of its name, and the second one is done by then.
    const fetch = (async (to: string | URL, init?: RequestInit) => {
      if (new URL(to).pathname === '/names/one.json' && init?.method === 'GET' && ++looks === 2) { arrived(); await gate; }
      return s.net(to, init);
    }) as typeof globalThis.fetch;
    const first = asker(doorman(settings(), { fetch }))(ed, { do: 'describe', handle: 'one' });
    await waits;
    expect((await s.ask(ed, { do: 'describe', handle: 'two' })).status).toBe(200);
    go();
    await first;
    expect([s.database.at('people/ed0/handle'), Object.keys(s.database.at('names') as object)]).toEqual(['two', ['two']]);
    expect((await s.ask(lisa, { do: 'describe', handle: 'one' })).status).toBe(200);
  });

  test('a profile shows no address, and only invited people see one', async () => {
    const s = await people();
    const { ask } = s;
    await ask(ed, { do: 'describe', handle: 'ed', about: ` Drums\n\nand more${'x'.repeat(2000)}`, picture: PICTURE });
    const { body } = await ask(stan, { do: 'profile', handle: 'ED' });
    expect(body).toEqual({ id: 'ed0', name: 'Ed', handle: 'ed', about: expect.stringMatching(/^Drums\n\nand more/), picture: PICTURE, songs: [] });
    expect(body.about).toHaveLength(1000);
    expect(JSON.stringify(body)).not.toContain('@');
    for (const who of [nina, mallory, { ...stan, verified: false }]) expect((await ask(who, { do: 'profile', handle: 'ed' })).status).toBe(403);
    expect((await ask(null, { do: 'profile', handle: 'ed' })).status).toBe(401);
    expect((await ask(stan, { do: 'profile', handle: 'nobody' })).status).toBe(404);
    expect((await ask(nina, { do: 'describe', handle: 'nina' })).status).toBe(403);
    expect((await ask(ed, { do: 'who' })).body.handle).toBe('ed');
  });

  test('an invitation to a username works for that person only, and shows the owner no address', async () => {
    const s = await people();
    const { ask, song, database } = s;
    await ask(stan, { do: 'describe', handle: 'stan' });
    expect((await ask(olga, { do: 'invite', song, role: 'editor', handle: 'nobody' })).status).toBe(404);
    const { body: { code } } = await ask(olga, { do: 'invite', song, role: 'editor', handle: 'Stan' });
    const { body: sent } = await ask(olga, { do: 'sent', song });
    expect(sent).toMatchObject([{ mail: null, handle: 'stan' }]);
    expect(JSON.stringify(sent)).not.toContain('example');
    await ask(mallory, { do: 'who' });
    for (const x of [{ code }, { id: sent[0].id }]) expect((await ask(lisa, { do: 'accept', ...x })).status).toBe(403);
    expect((await ask(stan, { do: 'waiting' })).body).toMatchObject([{ song, sender: 'Olga' }]);
    expect((await ask(stan, { do: 'accept', id: sent[0].id })).body).toEqual({ song });
    // Removing someone ends what was sent to their name, too.
    await ask(olga, { do: 'invite', song, role: 'editor', handle: 'stan' });
    await ask(olga, { do: 'remove', song, person: 'stan0' });
    expect([(await ask(stan, { do: 'waiting' })).body, database.at(`members/${song}/stan0`)]).toEqual([[], null]);
  });
});

/** Olga's song has a saved state that plays `voice`, and `spare`, a take that nothing plays. */
async function ready(options?: Parameters<typeof studio>[0]) {
  const s = await people(options);
  const { song } = s;
  await send(s, ed, song, 'voice.1', bytes(100));
  await send(s, ed, song, 'spare', bytes(200, 2));
  const asset = (id: string, more = {}) => ({ id, name: id, kind: 'audio', ext: 'wav', ...more });
  const project = { id: 'local', name: 'Ours', tracks: [{ regions: [{ type: 'audio', assetId: 'voice.1' }] }], assets: { 'voice.1': asset('voice.1', { cleaned: { assetId: 'spare', at: 0 } }), spare: asset('spare') } };
  const save = (p: unknown, key: string = randomUUID()) => server(s, { [`saves/${song}/base`]: { key, number: 0 }, [`saves/${song}/list/${key}`]: { number: 0, by: 'olga0', at: 1 }, [`saves/${song}/songs/${key}`]: JSON.stringify(p) });
  await save(project);
  const mix = async (data: Uint8Array<ArrayBuffer>, who = olga, type = 'audio/mpeg') => {
    const name = `published-mix-${sha(data).slice(0, 16)}`;
    const { body } = await reserve(s, who, song, name, data, { type });
    if (!body.ready) { await put(s, body.link, data); await s.ask(who, { do: 'finish', song, asset: name }); }
    return name;
  };
  const publish = async (more: Record<string, unknown> = {}, data = bytes(50, 7)) => s.ask(olga, { do: 'publish', song, asset: await mix(data), seconds: 61.5, name: 'Ours', text: 'Listen', picture: PICTURE, copy: false, ...more });
  return { ...s, project, save, mix, publish };
}

describe('publishing', () => {
  test('nothing is out before its owner publishes it, and then only the mix is', async () => {
    const s = await ready();
    const { ask, song, database, publish, mix } = s;
    const asset = await mix(bytes(50, 7));
    const before = structuredClone(database.root);
    for (const [who, error] of [[ed, 'Only the owner of the song can do this.'], [lisa, 'Only the owner of the song can do this.'], [stan, 'This song is private.'], [nina, 'This song is private.']] as const) {
      expect((await ask(who, { do: 'publish', song, asset, seconds: 1, name: 'x' })).body.error).toBe(error);
    }
    expect((await ask(olga, { do: 'publish', song: randomUUID(), asset, seconds: 1, name: 'x' })).body.error).toBe('This song is private.');
    for (const id of [song, randomUUID()]) for (const what of ['listen', 'play', 'copy', 'unpublish']) expect((await ask(stan, { do: what, id })).status, what).toBe(404);
    for (const place of ['published', 'pictures', 'songs', 'files', 'sounds']) expect(database.at(place), place).toEqual(before[place] ?? null);

    const { status, body: { id } } = await publish();
    expect(status).toBe(200);
    const { body } = await ask(stan, { do: 'listen', id });
    expect(body).toEqual({ id, name: 'Ours', text: 'Listen', picture: PICTURE, seconds: 61.5, at: expect.any(Number), copy: false, mine: false, by: { name: 'Olga', handle: null }, people: ['Olga', 'Ed', 'Lisa'] });
    const { body: got } = await ask(stan, { do: 'play', id });
    expect(new Uint8Array(await (await s.net(got.links[0])).arrayBuffer())).toEqual(bytes(50, 7));
    expect(got).toMatchObject({ bytes: 50, type: 'audio/mpeg', packed: false });
    // The song itself stays as private as it was.
    for (const what of [{ do: 'link', song, asset: 'voice.1' }, { do: 'link', song, asset }, { do: 'title', song, title: 'x' }]) expect((await ask(stan, what)).body.error).toBe('This song is private.');
    // Without an account, an open link or a pass there is nothing to hear.
    for (const what of ['listen', 'play', 'copy']) {
      expect((await ask(null, { do: what, id })).status).toBe(401);
      for (const who of [nina, { ...stan, verified: false }]) expect((await ask(who, { do: what, id })).status).toBe(403);
    }
    expect((await ask(ed, { do: 'who' })).body.name).toBe('Ed');
    await ask(olga, { do: 'describe', handle: 'olga' });
    expect((await ask(stan, { do: 'profile', handle: 'olga' })).body.songs).toEqual([{ id, name: 'Ours', at: expect.any(Number), seconds: 61.5, copy: false }]);
  });

  test('only a mix the owner sent can go out, and what is said about it has limits', async () => {
    const s = await ready();
    const { publish, mix } = s;
    for (const more of [{ name: ' ' }, { seconds: 0 }, { seconds: '5' }, { seconds: 1e9 }, { picture: 'https://evil.test/x' }, { asset: 'voice.1' }, { asset: '../x' }]) expect((await publish(more)).status, JSON.stringify(more)).toBe(400);
    expect((await publish({ asset: `published-mix-${'0'.repeat(16)}` })).status).toBe(409);
    const [eds, named] = [bytes(9, 9), `published-mix-${sha(bytes(9, 9)).slice(0, 16)}`];
    expect((await reserve(s, ed, s.song, named, eds, { type: 'audio/mpeg' })).status).toBe(403);
    expect((await publish({ asset: named })).status).toBe(409);
    // Its name says what is in it, so no other sound can go by it.
    for (const name of ['published-mix-x', `published-mix-${'0'.repeat(16)}`]) expect((await reserve(s, olga, s.song, name, eds)).status).toBe(400);
    expect((await publish({ asset: await mix(bytes(8, 8), olga, 'text/html') })).status).toBe(400);
    expect((await s.ask(olga, { do: 'publish', song: s.song, name: 'x' })).status).toBe(400);
    const { body: { id } } = await publish({ text: `a\n${'x'.repeat(3000)}` });
    expect((await s.ask(stan, { do: 'listen', id })).body.text).toHaveLength(1000);
  });

  test('publishing deletes no sound that the song still has', async () => {
    const s = await ready();
    const { ask, song, database, publish } = s;
    const voice = bytes(100);
    // Ed sent the voice, so for him it would be there at once under another name.
    for (const name of ['published-mix-x', `published-mix-${sha(voice).slice(0, 16)}`]) {
      expect((await reserve(s, ed, song, name, voice)).status).toBe(403);
      await server(s, { [`sounds/${song}/${name}`]: database.at(`sounds/${song}/voice,1`) });
    }
    // Olga has the very mix in the song as a sound, too.
    const mixed = bytes(50, 7);
    const { body: { link } } = await reserve(s, olga, song, 'bounce', mixed, { type: 'audio/mpeg' });
    await put(s, link, mixed);
    await ask(olga, { do: 'finish', song, asset: 'bounce' });

    expect((await publish()).status).toBe(200);
    expect(Object.keys(database.at(`sounds/${song}`) as object).sort()).toEqual(['bounce', 'spare', 'voice,1']);
    s.clock.ahead = 3 * 3_600_000;
    await send(s, olga, song, 'z', bytes(1));
    for (const [asset, data] of [['voice.1', voice], ['bounce', mixed]] as const) {
      const { status, body } = await ask(ed, { do: 'link', song, asset });
      expect([status, new Uint8Array(await (await s.net(body.links[0])).arrayBuffer())]).toEqual([200, data]);
    }
  });

  test('a newer version keeps the link, taking it down ends it, and nothing of it stays stored', async () => {
    const s = await ready();
    const { ask, song, bucket, publish, database } = s;
    const { body: { id } } = await publish({ copy: true });
    expect(bucket.bytes).toBe(350);
    s.clock.ahead = 2 * 3_600_000;
    expect((await publish({ name: 'Ours, louder', copy: true }, bytes(60, 8))).body).toEqual({ id });
    expect((await ask(stan, { do: 'listen', id })).body.name).toBe('Ours, louder');
    // Only the words, with the mix as it is.
    expect((await ask(olga, { do: 'publish', song, name: 'Quiet', copy: false })).body).toEqual({ id });
    expect((await ask(stan, { do: 'listen', id })).body).toMatchObject({ name: 'Quiet', seconds: 61.5, picture: PICTURE, copy: false });
    expect(database.at('masters')).toBeNull();
    for (const who of [ed, stan]) expect((await ask(who, { do: 'unpublish', id })).status).toBe(404);
    expect((await ask(olga, { do: 'unpublish', id })).status).toBe(200);
    for (const what of ['listen', 'play', 'copy']) expect((await ask(stan, { do: what, id })).status).toBe(404);
    expect([database.at('published'), database.at('pictures'), database.at(`songs/${song}/listen`)]).toEqual([null, null, null]);
    s.clock.ahead += 3 * 3_600_000;
    await send(s, olga, song, 'z', bytes(1));
    expect([bucket.bytes, (await ask(olga, { do: 'room' })).body.used]).toEqual([301, 301]);
    // Deleting the song takes it down as well.
    const { body: { id: again } } = await publish({ copy: true });
    await ask(olga, { do: 'delete', song });
    expect((await ask(stan, { do: 'play', id: again })).status).toBe(404);
    expect(['published', 'pictures', 'masters'].map((x) => database.at(x))).toEqual([null, null, null]);
    s.clock.ahead += 3 * 3_600_000;
    const { body: { song: next } } = await ask(olga, { do: 'create', title: 'Next' });
    await send(s, olga, next, 'z', bytes(1));
    expect(bucket.bytes).toBe(1);
  });
});

test('a link that is taken down while a newer version is published stays down, also when publishing breaks off', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const breaks of [false, true]) {
    for (let n = 0, more = true; more; n++) {
      const s = await ready();
      const { ask, song, database, publish } = s;
      const { body: { id } } = await publish({ copy: true });
      const asset = await s.mix(bytes(60, 8));
      let taken = false;
      const came = meanwhile(s, n, async () => {
        expect((await ask(olga, { do: 'reportEnd', id, down: true })).status).toBe(200);
        taken = database.at(`published/${id}`) === null;
        // The very next change of what is published is the last thing that still arrives.
        if (breaks) {
          let over = false;
          const { handle } = s.database;
          vi.spyOn(s.database, 'handle').mockImplementation(async (r) => {
            if (over) return new Response('', { status: 500 });
            over = r.method === 'PUT' && r.url.includes(`/published/${id}`);
            return handle.call(s.database, r);
          });
        }
      });
      const { status, body } = await ask(olga, { do: 'publish', song, asset, seconds: 2, name: 'Louder', picture: PICTURE, copy: true });
      more = came();
      if (!more) break;
      expect([n, taken, database.at(`published/${id}`)]).toEqual([n, true, null]);
      if (breaks) continue;
      // Either nothing is out, or a new link, when the song had forgotten the old one before publishing began. With the old one it was taken down after publishing was done.
      const out = Object.keys((database.at('published') ?? {}) as object);
      expect(out, `${n}`).toEqual(status === 200 && body.id !== id ? [body.id] : []);
      expect([Object.keys((database.at('pictures') ?? {}) as object), Object.keys((database.at('masters') ?? {}) as object)], `${n}`).toEqual([out, out]);
      expect(JSON.stringify(database.at('files')), `${n}`).not.toContain(id);
    }
  }
}, 120_000);

describe('copies', () => {
  test('without the permission the server refuses, and it can be taken back', async () => {
    const s = await ready();
    const { ask, song, publish, database } = s;
    const { body: { id } } = await publish();
    const no = { status: 403, body: { error: 'Whoever published this song doesn\'t allow copies of it.' } };
    const songs = Object.keys(database.at('songs') as object).length;
    expect(await ask(stan, { do: 'copy', id })).toEqual(no);
    expect((await publish({ copy: 'yes' })).status).toBe(200);
    expect(await ask(stan, { do: 'copy', id })).toEqual(no);
    await ask(olga, { do: 'publish', song, name: 'Ours', copy: true });
    expect((await ask(stan, { do: 'copy', id })).status).toBe(200);
    await ask(olga, { do: 'publish', song, name: 'Ours', copy: false });
    expect(await ask(stan, { do: 'copy', id })).toEqual(no);
    expect(Object.keys(database.at('songs') as object)).toHaveLength(songs + 1);
  });

  test('a copy is a private song of its own, without what nobody hears, and lives on alone', async () => {
    const s = await ready();
    const { ask, song, bucket, publish, database, save, project } = s;
    const { body: { id } } = await publish({ copy: true });
    // What the owner does after publishing isn't in it.
    await save({ ...project, name: 'Secret', notes: 'Not for others' });
    const { body: { song: copy } } = await ask(stan, { do: 'copy', id });
    const name = 'Copy of Ours by Olga';
    expect(database.at(`songs/${copy}`)).toEqual({ title: name, owner: 'stan0', by: 'Stan', created: expect.any(Number), from: { name: 'Ours', by: 'Olga' } });
    expect([database.at(`members/${copy}`), database.at(`mine/stan0/${copy}`), database.at(`edits/${copy}/last`)]).toEqual([{ stan0: { role: 'owner', name: 'Stan' } }, 'owner', 0]);
    const { base, songs, list } = database.at(`saves/${copy}`) as { base: { key: string; number: number }; songs: Record<string, string>; list: object };
    expect([base.number, Object.keys(list)]).toEqual([0, [base.key]]);
    const doc = JSON.parse(songs[base.key]!);
    expect(doc).toMatchObject({ name, tracks: project.tracks });
    expect([doc.id === 'local', doc.notes, Object.keys(doc.assets), doc.assets['voice.1'].cleaned]).toEqual([false, undefined, ['voice.1'], undefined]);
    expect(Object.keys(database.at(`sounds/${copy}`) as object)).toEqual(['voice,1']);
    expect(bucket.bytes).toBe(350);
    for (const who of [olga, ed]) expect((await ask(who, { do: 'title', song: copy, title: 'x' })).body.error).toBe('This song is private.');

    s.clock.ahead = 2 * 3_600_000;
    await ask(olga, { do: 'delete', song });
    s.clock.ahead += 3 * 3_600_000;
    await send(s, stan, copy, 'z', bytes(1));
    const { status, body } = await ask(stan, { do: 'link', song: copy, asset: 'voice.1' });
    expect([status, new Uint8Array(await (await s.net(body.links[0])).arrayBuffer())]).toEqual([200, bytes(100)]);
    expect([bucket.bytes, (await ask(stan, { do: 'room' })).body.used]).toEqual([101, 101]);
  });

  test('a copy of a song from BandLab says nothing of who worked on it there, and still opens', async () => {
    const s = await ready();
    const { ask, publish, database, save } = s;
    const voice = newTrack('audio', 'Voice');
    const plain = addRegion(addTrack({ ...newProject('Ours'), assets: { 'voice.1': { id: 'voice.1', name: 'Voice', kind: 'audio', ext: 'wav' } } }, voice), voice.id, newAudioRegion('voice.1', 0, 1, 'Voice'));
    const p = { ...plain, origin: { app: 'bandlab' as const, revisionId: 'secret-revision', song: 'secret-song', importedAt: '2026-01-01', mixdownAssetId: null, notes: [{ level: 'info' as const, trackId: null, text: 'Secret note' }], people: ['Secret Person'] } };
    await save({ ...p, exactMix: { assetId: 'voice.1', delay: 0, signature: '', masterVolume: 1, untouched: p } });
    const { body: { id } } = await publish({ copy: true });
    expect(JSON.stringify(database.at('masters'))).not.toMatch(/secret/i);
    const { body: { song: copy } } = await ask(stan, { do: 'copy', id });
    const [text] = Object.values(database.at(`saves/${copy}/songs`) as Record<string, string>);
    expect(text).not.toMatch(/secret/i);
    const doc = validateProject(JSON.parse(text!));
    // The sound depends on the song as it came, so that stays.
    for (const x of [doc, doc.exactMix!.untouched!]) expect([x.origin, x.tracks.length]).toEqual([{ app: 'bandlab', revisionId: '', importedAt: '2026-01-01', mixdownAssetId: null, notes: [] }, 1]);
  });

  test('a song with a sound that isn\'t online can\'t be offered for copies, and copies count as songs', async () => {
    const s = await ready();
    const { ask, publish, save, project, database } = s;
    await save({ ...project, tracks: [{ regions: [{ type: 'audio', assetId: 'ghost' }] }], assets: { ghost: { id: 'ghost' } } });
    expect((await publish({ copy: true })).status).toBe(409);
    for (const bad of ['x', null, [], { tracks: 5 }]) { await save(bad); expect((await publish({ copy: true })).status, JSON.stringify(bad)).toBe(409); }
    expect(database.at('published')).toBeNull();
    await save(project);
    const { body: { id } } = await publish({ copy: true });
    await server(s, Object.fromEntries(Array.from({ length: 500 }, () => [`mine/stan0/${randomUUID()}`, 'owner'])));
    expect((await ask(stan, { do: 'copy', id })).status).toBe(409);
    expect(Object.keys(database.at('songs') as object)).toHaveLength(1);
  });

  test('taken down at the same moment, a copy is whole or isn\'t there', async () => {
    for (let i = 0; i < 6; i++) {
      const s = await ready();
      const { ask, publish, database, song } = s;
      const { body: { id } } = await publish({ copy: true });
      const [{ status, body }] = await Promise.all([ask(stan, { do: 'copy', id }), (async () => { await new Promise((r) => { setTimeout(r, i); }); await ask(olga, { do: 'unpublish', id }); await ask(olga, { do: 'delete', song }); })()]);
      if (status === 200) expect((await ask(stan, { do: 'link', song: body.song, asset: 'voice.1' })).status).toBe(200);
      else expect([[403, 404, 409].includes(status), database.at('songs'), database.at('mine/stan0')]).toEqual([true, null, null]);
    }
  });
});

describe('own sounds', () => {
  const about = { name: 'Tin roof', tags: ['rain', 'metal'], bpm: 92.5, key: 'F#m', follows: false, duration: 2.5, ext: 'wav', addedAt: 1000 };
  const keepIt = (s: Studio, who: Who, id: string, more = {}) => s.ask(who, { do: 'ownKeep', id, ...about, changedAt: 1000, ...more });
  const sendIt = async (s: Studio, who: Who, id: string, data: Uint8Array<ArrayBuffer>) => {
    const mine = { mine: true, asset: id };
    for (;;) {
      const { status, body } = await s.ask(who, { do: 'reserve', ...mine, bytes: data.length, sha: sha(data), type: 'audio/wav', packed: false });
      if (status !== 200 || body.ready) return { status, body };
      if (body.left) expect((await put(s, body.link, data.slice(body.from, body.from + body.size))).status).toBe(200);
      if (body.left <= 1) return s.ask(who, { do: 'finish', ...mine });
    }
  };
  const both = async (s: Studio, who: Who, id: string, data: Uint8Array<ArrayBuffer>) => { expect((await keepIt(s, who, id)).body.kept).toBe(true); return sendIt(s, who, id, data); };
  const list = async (s: Studio, who: Who) => (await s.ask(who, { do: 'own' })).body;
  const HOURS = 2 * 3_600_000;

  test('are there on every device of the person and for nobody else', async () => {
    const s = await people({ part: 400 });
    const { ask, database } = s;
    const id = randomUUID(), data = bytes(1000);
    expect((await sendIt(s, stan, id, data)).body.error).toBe('This sound was deleted.');
    await both(s, stan, id, data);
    expect(await list(s, stan)).toEqual({ sounds: [{ ...about, id, changedAt: 1000, ready: true }], gone: {}, used: 1000, total: 500_000_000 });
    const { body } = await ask(stan, { do: 'link', mine: true, asset: id });
    const got = await Promise.all((body.links as string[]).map(async (x) => new Uint8Array(await (await s.net(x)).arrayBuffer())));
    expect(Buffer.concat(got).equals(data)).toBe(true);
    // Olga runs the studio, and still sees none of it. Neither does anyone who says it is in a song.
    expect(await list(s, olga)).toMatchObject({ sounds: [], used: 0 });
    for (const who of [olga, ed]) for (const what of ['link', 'finish']) expect((await ask(who, { do: what, mine: true, asset: id })).status).toBe(404);
    expect((await ask(olga, { do: 'link', song: 'stan0', asset: id })).status).toBe(400);
    expect((await ask(olga, { do: 'link', song: s.song, asset: id })).status).toBe(404);
    expect((await ask(olga, { do: 'ownEnd', id, changedAt: Date.now() })).status).toBe(200);
    expect(await list(s, stan)).toMatchObject({ sounds: [{ id, ready: true }] });
    const before = structuredClone(database.root);
    const all = [{ do: 'own' }, { do: 'ownKeep', id, ...about, changedAt: 2000 }, { do: 'ownEnd', id, changedAt: 2000 }, { do: 'reserve', mine: true, asset: id, bytes: 4, sha: sha('a'), type: '', packed: false }, { do: 'finish', mine: true, asset: id }, { do: 'link', mine: true, asset: id }];
    for (const who of [nina, mallory, { ...stan, verified: false }]) for (const x of all) expect((await ask(who, x)).status, `${who.uid} ${x.do}`).toBe(403);
    for (const x of all) expect((await ask(null, x)).status, x.do).toBe(401);
    expect(database.root).toEqual(before);
  });

  test('what makes no sense is refused', async () => {
    const s = await people();
    const id = randomUUID();
    for (const bad of [
      { id: '../x' }, { id: 7 }, { id: 'x' }, { name: ' ' }, { name: 5 }, { tags: 'rain' }, { bpm: 0 }, { bpm: '90' }, { bpm: 1e9 }, { key: 'H' }, { key: {} }, { duration: 0 }, { duration: null }, { ext: '../wav' }, { addedAt: 'now' }, { changedAt: -1 }, { changedAt: 1.5 }, { changedAt: undefined },
    ]) expect((await keepIt(s, stan, id, bad)).status, JSON.stringify(bad)).toBe(400);
    for (const asset of ['a', '../a', `${id}/x`]) for (const what of ['reserve', 'finish', 'link']) expect((await s.ask(stan, { do: what, mine: true, asset })).status).toBe(400);
    for (const bad of [0, -1, 1.5, '9', 1_000_000_001]) expect((await s.ask(stan, { do: 'reserve', mine: true, asset: id, bytes: bad, sha: sha('a'), type: '', packed: false })).status).toBe(400);
    expect((await keepIt(s, stan, id, { name: `a\n${'x'.repeat(400)}`, tags: [' a ', 'a', 5, '', 'b'.repeat(99)], bpm: null, key: null, more: 1 })).status).toBe(200);
    const [kept] = (await list(s, stan)).sounds;
    expect(kept).toMatchObject({ tags: ['a', 'b'.repeat(60)], bpm: null, key: null, ready: false });
    expect([kept.name.length, 'more' in kept]).toEqual([256, false]);
  });

  test('the last change wins, a deletion is remembered, and no clock gets ahead', async () => {
    const s = await people();
    const { ask } = s;
    const id = randomUUID();
    await both(s, stan, id, bytes(10));
    expect((await keepIt(s, stan, id, { name: 'Newer', changedAt: 3000 })).body).toEqual({ kept: true, changedAt: 3000 });
    for (const changedAt of [2000, 3000]) expect((await keepIt(s, stan, id, { name: 'Older', changedAt })).body.kept).toBe(false);
    expect((await ask(stan, { do: 'ownEnd', id, changedAt: 2000 })).body).toEqual({ gone: false });
    expect((await list(s, stan)).sounds).toMatchObject([{ name: 'Newer', ready: true }]);
    expect((await ask(stan, { do: 'ownEnd', id, changedAt: 4000 })).body).toEqual({ gone: true });
    expect(await list(s, stan)).toMatchObject({ sounds: [], gone: { [id]: 4000 }, used: 0 });
    expect((await keepIt(s, stan, id, { changedAt: 3500 })).body.kept).toBe(false);
    const { body } = await keepIt(s, stan, id, { changedAt: 9e15 });
    expect(body.kept).toBe(true);
    expect(body.changedAt).toBeLessThanOrEqual(s.now());
  });

  test('are limited for each person, also when two are sent at once, and count for everybody together', async () => {
    const s = await people({ own: 1000, total: 1500 });
    const { ask } = s;
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    await both(s, stan, a, bytes(600));
    const used = async () => (await ask(olga, { do: 'room' })).body.used;
    expect(await used()).toBe(600);
    await keepIt(s, stan, b);
    const refused = await sendIt(s, stan, b, bytes(401, 2));
    expect([refused.status, refused.body.error]).toEqual([507, expect.stringContaining('Your own sounds can take up to')]);
    // Trying in vain takes no room from the others.
    expect(await used()).toBe(600);
    await keepIt(s, stan, c);
    const at = (id: string, fill: number) => ask(stan, { do: 'reserve', mine: true, asset: id, bytes: 300, sha: sha(bytes(300, fill)), type: '', packed: false });
    expect((await Promise.all([at(b, 3), at(c, 4)])).map((x) => x.status).sort()).toEqual([200, 507]);
    // The same 1500 bytes are there for songs and for own sounds. What was just refused halfway counts until its link has run out.
    s.clock.ahead = HOURS;
    const full = await send(s, olga, s.song, 'big', bytes(950, 5));
    expect(full.status).toBe(507);
    await keepIt(s, olga, a);
    expect(await sendIt(s, olga, a, bytes(950, 5))).toMatchObject({ status: 507, body: { error: expect.stringContaining('shared space is full') } });
  });

  test('five hundred are the most, and as many deleted ones are remembered', async () => {
    const s = await people();
    const many = (gone: boolean) => Object.fromEntries(Array.from({ length: 500 }, (_, i) => [randomUUID(), gone ? { gone: true, changedAt: i + 1 } : { ...about, changedAt: 1, sent: s.now() }]));
    const live = many(false);
    await s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify({ 'own/stan0': { ...live, ...many(true) } }) });
    expect((await keepIt(s, stan, randomUUID())).status).toBe(409);
    const [first] = Object.keys(live);
    expect((await keepIt(s, stan, first!)).status).toBe(200);
    await s.ask(stan, { do: 'ownEnd', id: first, changedAt: 5000 });
    const next = randomUUID();
    expect((await keepIt(s, stan, next)).status).toBe(200);
    const all = await list(s, stan);
    expect([all.sounds.length, Object.keys(all.gone).length, all.gone[first!], Math.min(...Object.values(all.gone) as number[])]).toEqual([500, 500, 5000, 2]);
  });

  test('share their file with songs, which keep it when the sound is deleted, and the other way round', async () => {
    const s = await people();
    const { ask, song, bucket } = s;
    const data = bytes(1000), [a, b] = [randomUUID(), randomUUID()];
    await both(s, olga, a, data);
    expect((await reserve(s, olga, song, 'x', data)).body).toEqual({ ready: true });
    await keepIt(s, olga, b);
    expect((await sendIt(s, olga, b, data)).body).toEqual({ ready: true });
    expect([bucket.bytes, (await ask(olga, { do: 'room' })).body.used]).toEqual([1000, 1000]);
    s.clock.ahead = HOURS;
    const end = (id: string) => ask(olga, { do: 'ownEnd', id, changedAt: s.now() });
    await end(a);
    // The other of the two that are the same file is still there.
    expect((await ask(olga, { do: 'link', mine: true, asset: b })).status).toBe(200);
    await end(b);
    await send(s, ed, song, 'y', bytes(10, 7));
    const { body: { links } } = await ask(lisa, { do: 'link', song, asset: 'x' });
    expect(new Uint8Array(await (await s.net(links[0])).arrayBuffer())).toEqual(data);

    const { body: { song: second } } = await ask(olga, { do: 'create', title: 'Second' });
    await both(s, olga, randomUUID(), data);
    s.clock.ahead += HOURS;
    await ask(olga, { do: 'delete', song });
    expect((await ask(olga, { do: 'own' })).body.sounds).toMatchObject([{ ready: true }]);
    expect(bucket.bytes).toBe(1000);
    // With the last one that needs it, it goes for good.
    await end((await list(s, olga)).sounds[0].id);
    await send(s, olga, second, 'z', bytes(5, 9));
    expect([bucket.bytes, (await ask(olga, { do: 'room' })).body.used]).toEqual([5, 5]);
  });

  test('a deletion that breaks off is finished the next time somebody looks', async () => {
    const s = await people();
    const { ask, database, bucket } = s;
    const id = randomUUID();
    await both(s, stan, id, bytes(100));
    s.clock.ahead = HOURS;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { handle } = database;
    const cut = vi.spyOn(database, 'handle').mockImplementation(async function (this: typeof database, r) { return new URL(r.url).pathname.startsWith('/files') ? new Response('', { status: 500 }) : handle.call(database, r); });
    expect((await ask(stan, { do: 'ownEnd', id, changedAt: s.now() })).status).toBe(500);
    cut.mockRestore();
    expect(await list(s, stan)).toMatchObject({ sounds: [], used: 0 });
    await send(s, ed, s.song, 'next', bytes(5));
    expect([bucket.bytes, database.at('sounds/stan0')]).toEqual([5, null]);
  });

  /** Runs `then` once, right before or after the database gets the first request like this. */
  const meanwhile = ({ database }: Studio, when: 'before' | 'after', method: string, path: string, then: () => Promise<unknown>) => {
    const { handle } = database;
    let done = false;
    vi.spyOn(database, 'handle').mockImplementation(async (r) => {
      const hit = !done && r.method === method && decodeURIComponent(new URL(r.url).pathname) === `/${path}.json`;
      if (hit) done = true;
      if (hit && when === 'before') await then();
      const got = await handle.call(database, r);
      if (hit && when === 'after') await then();
      return got;
    });
    return () => done;
  };

  test('a sound that came back while its deletion was still tidying up keeps its file', async () => {
    const s = await people();
    const { ask, bucket } = s;
    const id = randomUUID(), data = bytes(100);
    await both(s, stan, id, data);
    s.clock.ahead = HOURS;
    const met = meanwhile(s, 'after', 'PUT', `own/stan0/${id}`, async () => {
      expect((await keepIt(s, stan, id, { changedAt: 5000 })).body.kept).toBe(true);
      expect((await sendIt(s, stan, id, data)).body).toEqual({ ready: true });
    });
    await ask(stan, { do: 'ownEnd', id, changedAt: 4000 });
    expect(met()).toBe(true);
    s.clock.ahead += HOURS;
    await send(s, ed, s.song, 'next', bytes(5));
    expect(await list(s, stan)).toMatchObject({ sounds: [{ id, ready: true }], used: 100 });
    expect((await ask(stan, { do: 'link', mine: true, asset: id })).status).toBe(200);
    // Nothing of the earlier one is left to keep it when it is deleted for good.
    await ask(stan, { do: 'ownEnd', id, changedAt: 6000 });
    s.clock.ahead += HOURS;
    await send(s, ed, s.song, 'last', bytes(5, 2));
    expect([bucket.bytes, (await ask(olga, { do: 'room' })).body.used]).toEqual([10, 10]);
  });

  test('of two devices that send the same sound at once the first one counts, and nothing of the other stays', async () => {
    for (const own of [true, false]) {
      const s = await people();
      const { ask, bucket } = s;
      const id = randomUUID(), data = bytes(100);
      await keepIt(s, olga, id);
      const one = () => (own ? sendIt(s, olga, id, data) : send(s, olga, s.song, id, data));
      const met = meanwhile(s, 'before', 'PUT', own ? 'sounds/olga0' : `sounds/${s.song}/${id}`, async () => { expect((await one()).status).toBe(200); });
      expect(await one()).toEqual({ status: 200, body: { ready: true } });
      expect(met()).toBe(true);
      s.clock.ahead = 2 * HOURS;
      await send(s, ed, s.song, 'next', bytes(5));
      expect([bucket.bytes, (await ask(olga, { do: 'room' })).body.used, Object.keys(s.database.at('files') as object).length]).toEqual([105, 105, 2]);
      expect((await ask(olga, { do: 'link', asset: id, ...(own ? { mine: true } : { song: s.song }) })).status).toBe(200);
      vi.restoreAllMocks();
    }
  });

  test('uploads that nobody went on with make room for new sounds after a day', async () => {
    const s = await people();
    const at = s.now();
    const waiting = Object.fromEntries(Array.from({ length: 498 }, () => [randomUUID(), { ...about, changedAt: 1, sent: at }]));
    await s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify({ 'own/stan0': waiting }) });
    const [there, slow, next] = [randomUUID(), randomUUID(), randomUUID()];
    await both(s, stan, there, bytes(10));
    await keepIt(s, stan, slow);
    expect((await keepIt(s, stan, next)).status).toBe(409);
    s.clock.ahead = 12 * HOURS;
    // This one is still being sent.
    const again = () => s.ask(stan, { do: 'reserve', mine: true, asset: slow, bytes: 20, sha: sha(bytes(20, 2)), type: '', packed: false });
    expect((await again()).status).toBe(200);
    s.clock.ahead = 13 * HOURS;
    expect((await keepIt(s, stan, next)).status).toBe(200);
    expect((await list(s, stan)).sounds.map((x: { id: string }) => x.id).sort()).toEqual([there, slow, next].sort());
  });

  test('a studio whose first sound is an own one still knows its bucket', async () => {
    const s = studio();
    await both(s, olga, randomUUID(), bytes(10));
    expect(s.database.at('bucket')).toEqual(expect.any(String));
  });
});

describe('deleting an account', () => {
  const MINUTES = 60_000;
  /** Olga's song and band, and Ed, who has something of every kind. Everything of his has `ed0`, `Ed` or a word below in it. */
  async function full() {
    const s = await ready();
    const { ask, song } = s;
    const make = async (who: Who, name: string, ...crew: Who[]) => {
      const { body: { band: id } } = await ask(who, { do: 'bandNew', name, picture: PICTURE });
      for (const x of crew) {
        s.clock.ahead += 1000;
        const { body: { code } } = await ask(who, { do: 'invite', band: id, mail: x.mail });
        expect((await ask(x, { do: 'accept', code })).status).toBe(200);
      }
      return id as string;
    };
    const [olgas, handed, alone] = [await make(olga, 'Olga\'s', ed), await make(ed, 'Handed on', stan, lisa), await make(ed, 'Alone')];
    const { body: { song: eds } } = await ask(ed, { do: 'create', title: 'Eds song' });
    const { body: { song: stans } } = await ask(stan, { do: 'create', title: 'Stans song' });
    await send(s, ed, eds, 'only-his', bytes(300, 9));
    await ask(ed, { do: 'invite', song: eds, role: 'editor', mail: 'later@example.test' });
    await ask(ed, { do: 'accept', code: (await ask(stan, { do: 'invite', song: stans, role: 'editor', mail: ed.mail })).body.code });
    await ask(stan, { do: 'accept', code: (await ask(ed, { do: 'invite', song: eds, role: 'editor', mail: stan.mail })).body.code });
    await ask(ed, { do: 'bandSong', band: olgas, song: eds });
    await ask(olga, { do: 'bandSong', band: olgas, song });
    // One more invitation to him, and one from him to his band.
    await ask(stan, { do: 'invite', song: stans, role: 'editor', mail: ed.mail });
    await ask(ed, { do: 'invite', band: handed, mail: 'later@example.test' });
    // Published, with a copy that Stan has.
    const data = bytes(40, 5), asset = `published-mix-${sha(data).slice(0, 16)}`;
    const key = randomUUID();
    const project = { id: 'x', name: 'Eds song', tracks: [{ regions: [{ type: 'audio', assetId: 'only-his' }] }], assets: { 'only-his': { id: 'only-his', name: 'x', kind: 'audio', ext: 'wav' } } };
    await server(s, { [`saves/${eds}/base`]: { key, number: 0 }, [`saves/${eds}/list/${key}`]: { number: 0, by: 'ed0', at: 1 }, [`saves/${eds}/songs/${key}`]: JSON.stringify(project) });
    const { body: { link } } = await reserve(s, ed, eds, asset, data, { type: 'audio/mpeg' });
    await put(s, link, data);
    await ask(ed, { do: 'finish', song: eds, asset });
    const { body: { id: out } } = await ask(ed, { do: 'publish', song: eds, asset, seconds: 1, name: 'Eds song', picture: PICTURE, copy: true });
    expect((await ask(stan, { do: 'report', id: out, reason: 'rights' })).status).toBe(200);
    const { body: { id: ours } } = await s.publish();
    expect((await ask(ed, { do: 'report', id: ours, reason: 'other', text: 'Too loud' })).status).toBe(200);
    await ask(ed, { do: 'describe', handle: 'eddy', about: 'About Eddy', picture: PICTURE });
    // An own sound, and what was said.
    const sound = randomUUID(), rain = bytes(70, 6);
    await ask(ed, { do: 'ownKeep', id: sound, name: 'Tin roof', tags: [], bpm: null, key: null, duration: 1, ext: 'wav', addedAt: 1, changedAt: 1 });
    const { body: mine } = await ask(ed, { do: 'reserve', mine: true, asset: sound, bytes: 70, sha: sha(rain), type: 'audio/wav', packed: false });
    await put(s, mine.link, rain);
    await ask(ed, { do: 'finish', mine: true, asset: sound });
    const say = (by: string, name: string, words: string) => ({ by, name, text: words, at: s.now() });
    await server(s, {
      [`messages/${song}/m1`]: say('ed0', 'Ed', 'Said by him'), [`messages/${song}/m2`]: say('lisa0', 'Lisa', 'Said by her'), [`talk/${olgas}/m1`]: say('ed0', 'Ed', 'Said by him'), [`talk/${handed}/m2`]: say('stan0', 'Stan', 'Said by Stan'),
      [`here/${song}/ed0/a`]: { who: '{}', at: 1 }, [`edits/${song}/list/1`]: { client: 'c', n: 1, by: 'ed0', changes: '[]' },
    });
    // Long enough for no link to work any more.
    s.clock.ahead += 120 * MINUTES;
    return { ...s, olgas, handed, alone, eds, stans, out, ours, sound };
  }
  type Full = Awaited<ReturnType<typeof full>>;
  /** Files that weren't reached any more go when somebody next sends or deletes something. */
  const next = async (s: Full) => s.ask(stan, { do: 'delete', song: (await s.ask(stan, { do: 'create', title: 'x' })).body.song });
  /** All that is left of him, and that the others have what they had. */
  async function check(s: Full) {
    const { database, song, handed, alone, olgas, eds, stans, out, ours, ask, bucket } = s;
    expect(database.at('people/ed0')).toEqual({ gone: expect.any(Number), done: true });
    const rest = structuredClone(database.root) as Record<string, any>;
    delete rest.people.ed0;
    // Whoever reported something of his can't do it twice, which says only a number.
    delete rest.reported;
    // What he did in the songs of others is part of them, and says no more than his number.
    delete rest.edits[song].list;
    for (const x of Object.values(rest.files) as { by: string; key: string }[]) { x.by = ''; x.key = ''; }
    // Credits on what Olga published are hers.
    delete rest.published[ours].people;
    const text = JSON.stringify(rest);
    // Not where three letters of a random id happen to be the same.
    expect(text).not.toMatch(/(?<![0-9a-f])ed0(?![0-9a-f])/);
    for (const x of ['"Ed"', 'ed@example', 'eddy', 'Eddy', 'Eds song', 'Tin roof', 'Said by him', 'Too loud', 'later@', eds, alone, out]) expect(text, x).not.toContain(x);
    expect(s.ended).toEqual(['ed0']);
    // His band is Stan's, who came before Lisa.
    expect(database.at(`bands/${handed}`)).toMatchObject({ name: 'Handed on', owner: 'stan0' });
    expect(database.at(`crew/${handed}`)).toEqual({ stan0: { role: 'owner', name: 'Stan' }, lisa0: { role: 'member', name: 'Lisa' } });
    expect([database.at(`mybands/stan0/${handed}`), Object.keys(database.at(`crew/${olgas}`) as object)]).toEqual(['owner', ['olga0']]);
    expect(Object.values(database.at(`talk/${handed}`) as object).map((m: { text: string }) => m.text).sort()).toEqual(['Said by Stan', 'joined', 'joined']);
    expect(Object.values(database.at(`messages/${song}`) as object).map((m: { text: string }) => m.text)).toEqual(['joined', 'Said by her']);
    expect(Object.keys(database.at(`members/${song}`) as object).sort()).toEqual(['lisa0', 'olga0']);
    expect(Object.keys(database.at('mine/stan0') as object)).toEqual([stans]);
    expect((await ask(stan, { do: 'title', song: stans, title: 'Still mine' })).status).toBe(200);
    // What he recorded for Olga's song stays there, and what she published still plays. Of the files only those are left.
    for (const asset of ['voice,1', 'spare']) expect((await ask(olga, { do: 'link', song, asset: asset.replace(',', '.') })).status).toBe(200);
    expect((await ask(stan, { do: 'play', id: ours })).status).toBe(200);
    expect(bucket.bytes).toBe(100 + 200 + 50);
    expect(store(s)).toEqual({ used: 350, day: expect.anything() });
  }

  test('takes everything of that person along and nothing of the others', async () => {
    const s = await full();
    expect((await s.ask(ed, { do: 'deleteAccount' }))).toEqual({ status: 200, body: { done: true } });
    await check(s);
    // The sign-in still works for a while, but opens nothing and brings nothing back.
    const before = structuredClone(s.database.root);
    expect((await s.ask(ed, { do: 'who', name: 'Ed' })).body).toEqual({ verified: true, invited: false, admin: false, name: null, leaving: true });
    for (const what of ['create', 'own', 'describe', 'waiting', 'accept', 'room']) expect((await s.ask(ed, { do: what })).body.error, what).toBe('This account is being deleted.');
    expect(s.database.root).toEqual(before);
    // Pressed again in another tab.
    expect((await s.ask(ed, { do: 'deleteAccount' })).body).toEqual({ done: true });
    // That costs next to nothing, however often it is asked.
    const asked = vi.spyOn(s.database, 'handle');
    expect((await s.ask(ed, { do: 'deleteAccount' })).body).toEqual({ done: true });
    expect(asked.mock.calls.length).toBeLessThan(4);
    asked.mockRestore();
    // The username is free.
    expect((await s.ask(stan, { do: 'describe', handle: 'eddy' })).status).toBe(200);
  });

  test('goes on wherever it broke off, also with an older sign-in', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let whole = false;
    // Each place it can break off at.
    for (let after = 4; !whole; after++) {
      const s = await full();
      const { handle } = s.database;
      const token = tokenOf(ed, {}, s.now());
      let left = after;
      const cut = vi.spyOn(s.database, 'handle').mockImplementation(async function (this: typeof s.database, r) { return left-- > 0 ? handle.call(s.database, r) : new Response('', { status: 500 }); });
      whole = (await s.ask(token, { do: 'deleteAccount' })).status === 200;
      cut.mockRestore();
      s.clock.ahead += 30 * MINUTES;
      if (!whole) {
        // Only noting that it is done may come after the sign-in is gone.
        if (s.ended.length) expect(s.database.at('people/ed0')).toEqual({ gone: expect.any(Number) });
        // From the first write on he is out.
        if (s.database.at('people/ed0/gone')) expect((await s.ask(ed, { do: 'title', song: s.song, title: 'x' })).status).toBe(403);
        expect((await s.ask(s.database.at('people/ed0/gone') ? token : ed, { do: 'deleteAccount' })).body, `after ${after}`).toEqual({ done: true });
      }
      await next(s);
      await check(s);
    }
  }, 240_000);

  test('says when there is more to do than fits in one request', async () => {
    const s = await full();
    const { handle } = s.database;
    vi.spyOn(s.database, 'handle').mockImplementation(async function (this: typeof s.database, r) { s.clock.ahead += 500; return handle.call(s.database, r); });
    let times = 1;
    while (!(await s.ask(ed, { do: 'deleteAccount' })).body.done) expect(++times).toBeLessThan(40);
    expect(times).toBeGreaterThan(2);
    vi.restoreAllMocks();
    await next(s);
    await check(s);
  });

  test('takes along what a request that was already under way still writes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    interface Base { s: Awaited<ReturnType<typeof ready>>; song: string; band: string; out: string; codes: string[]; sound: string }
    const all: Record<string, (b: Base) => Record<string, unknown>> = {
      create: () => ({ do: 'create', title: 'Eds new' }),
      copy: ({ out }) => ({ do: 'copy', id: out }),
      bandNew: () => ({ do: 'bandNew', name: 'Eds band', picture: PICTURE }),
      describe: () => ({ do: 'describe', handle: 'eddy', about: 'About Eddy', picture: PICTURE }),
      who: () => ({ do: 'who', name: 'Eddy' }),
      report: ({ out }) => ({ do: 'report', id: out, reason: 'law', text: 'Eddy says' }),
      song: ({ codes }) => ({ do: 'accept', code: codes[0] }),
      band: ({ codes }) => ({ do: 'accept', code: codes[1] }),
      invite: ({ song }) => ({ do: 'invite', song, role: 'editor', mail: 'later@example.test' }),
      call: ({ song }) => ({ do: 'invite', song, role: 'editor', handle: 'stan' }),
      ownKeep: () => ({ do: 'ownKeep', id: randomUUID(), name: 'Eddy hum', tags: [], bpm: null, key: null, duration: 1, ext: 'wav', addedAt: 1, changedAt: 1 }),
      reserve: ({ sound }) => ({ do: 'reserve', mine: true, asset: sound, bytes: 70, sha: sha(bytes(70, 6)), type: 'audio/wav', packed: false }),
      bandSong: ({ song, band }) => ({ do: 'bandSong', song, band }),
      publish: ({ song }) => ({ do: 'publish', song, asset: `published-mix-${sha(bytes(40, 5)).slice(0, 16)}`, seconds: 1, name: 'Eds mix', picture: PICTURE, copy: false }),
    };
    for (const [what, body] of Object.entries(all)) {
      for (let n = 0, more = true; more; n++) {
        const s = await ready();
        const { ask, database } = s;
        const { body: { id: out } } = await s.publish({ copy: true });
        await ask(stan, { do: 'describe', handle: 'stan' });
        const { body: { band } } = await ask(olga, { do: 'bandNew', name: 'Olgas' });
        const { body: { band: second } } = await ask(olga, { do: 'bandNew', name: 'Second' });
        const { body: { song: hers } } = await ask(olga, { do: 'create', title: 'Second' });
        const { body: { song } } = await ask(ed, { do: 'create', title: 'Eds song' });
        await ask(ed, { do: 'accept', code: (await ask(olga, { do: 'invite', band, mail: ed.mail })).body.code });
        const codes = [(await ask(olga, { do: 'invite', song: hers, role: 'editor', mail: ed.mail })).body.code, (await ask(olga, { do: 'invite', band: second, mail: ed.mail })).body.code];
        const sound = randomUUID(), data = bytes(40, 5), asset = `published-mix-${sha(data).slice(0, 16)}`;
        await ask(ed, { do: 'ownKeep', id: sound, name: 'Eddy rain', tags: [], bpm: null, key: null, duration: 1, ext: 'wav', addedAt: 1, changedAt: 1 });
        const { body: { link } } = await reserve(s, ed, song, asset, data, { type: 'audio/mpeg' });
        await put(s, link, data);
        await ask(ed, { do: 'finish', song, asset });
        const request = body({ s, song, band, out, codes, sound });
        // The sign-in is looked at first, so what comes before that isn't under way yet.
        const came = meanwhile(s, n + 2, async () => { let done = false; while (!done) ({ body: { done } } = await ask(ed, { do: 'deleteAccount' })); });
        await ask(ed, request);
        more = came();
        if (!more) { expect(n, what).toBeGreaterThan(1); break; }
        const rest = structuredClone(database.root) as Record<string, any>;
        expect(rest.people.ed0, `${what} ${n}`).toMatchObject({ gone: expect.any(Number) });
        delete rest.people.ed0;
        for (const x of Object.values(rest.files) as { by: string; key: string; song: string }[]) { x.by = ''; x.key = ''; x.song = ''; }
        // One that never came keeps his number as long as its file does.
        for (const x of Object.values(rest.store.open ?? {}) as { by?: string; done?: boolean }[]) if (!x.done) delete x.by;
        for (const x of Object.values(rest.published) as { people?: string[] }[]) delete x.people;
        const text = JSON.stringify(rest);
        expect(text, `${what} ${n}`).not.toMatch(/(?<![0-9a-f])ed0(?![0-9a-f])|"Ed"|ed@example|[Ee]ddy|Eds|later@/);
        expect(text, `${what} ${n}`).not.toContain(song);
        // Every song and band that is left has its owner in it.
        for (const [place, crew] of [['songs', 'members'], ['bands', 'crew']] as const) for (const [id, x] of Object.entries(rest[place]) as [string, { owner: string }][]) expect(rest[crew][id]?.[x.owner]?.role, `${what} ${n} ${place}`).toBe('owner');
        expect(Object.keys(rest.members).length).toBe(Object.keys(rest.songs).length);
      }
    }
  }, 240_000);

  test('never leaves a band without a working owner, also when whoever gets it leaves at that moment', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const how of ['bandOut', 'deleteAccount', 'bandEnd']) {
      for (const [first, second] of [['heir', 'owner'], ['owner', 'heir']] as const) {
        for (let n = 0, more = true; more; n++) {
          const s = await people();
          const { ask, database } = s;
          const { body: { band: id } } = await ask(ed, { do: 'bandNew', name: 'Handed on' });
          for (const x of [stan, lisa]) {
            s.clock.ahead += 1000;
            await ask(x, { do: 'accept', code: (await ask(ed, { do: 'invite', band: id, mail: x.mail })).body.code });
          }
          const act = { owner: () => ask(ed, { do: 'deleteAccount' }), heir: () => ask(stan, { do: how, band: id, person: 'stan0' }) };
          const came = meanwhile(s, n, act[second]);
          await act[first]();
          more = came();
          if (!more) break;
          const at = `${how}, ${second} at ${n}`;
          const [it, crew] = [database.at(`bands/${id}`), database.at(`crew/${id}`)] as [{ owner: string; name: string } | null, Record<string, { role: string; name: string }> | null];
          const mates = Object.entries((database.at('mybands') ?? {}) as Record<string, Record<string, string>>).filter(([, x]) => x[id]).map(([who, x]) => [who, x[id]]);
          expect(mates, at).toEqual(Object.entries(crew ?? {}).map(([who, x]) => [who, x.role]).sort());
          if (how !== 'bandEnd') expect(it?.name, at).toBe('Handed on');
          if (!it) { expect(crew, at).toBeNull(); continue; }
          expect(Object.entries(crew!).filter(([, x]) => x.role === 'owner').map(([who]) => who), at).toEqual([it.owner]);
          expect(crew!.ed0, at).toBeUndefined();
          expect((await ask({ stan0: stan, lisa0: lisa }[it.owner]!, { do: 'bandEdit', band: id, name: 'Works' })).status, at).toBe(200);
        }
      }
    }
  }, 120_000);

  test('is refused with an old sign-in and without one, and changes nothing then', async () => {
    const s = await people();
    const before = structuredClone(s.database.root);
    const signedIn = (ago: number) => tokenOf(ed, { auth_time: Math.floor((s.now() - ago) / 1000) }, s.now());
    for (const token of [signedIn(11 * MINUTES), signedIn(86_400_000), null, 'a.b.c']) expect((await s.ask(token, { do: 'deleteAccount' })).status).toBe(401);
    expect([s.database.root, s.ended]).toEqual([before, []]);
    expect((await s.ask(signedIn(9 * MINUTES), { do: 'deleteAccount' })).body).toEqual({ done: true });
  });

  test('of an unverified address takes nothing from whoever really has it', async () => {
    const s = await people();
    const { ask, song, database } = s;
    await ask(olga, { do: 'invite', song, role: 'editor', mail: stan.mail });
    const before = structuredClone(database.root) as Record<string, any>;
    const forger: Who = { uid: 'forger0', mail: stan.mail, verified: false };
    expect((await ask(forger, { do: 'deleteAccount' })).body).toEqual({ done: true });
    before.people.forger0 = { gone: expect.any(Number), done: true };
    expect([database.root, s.ended]).toEqual([before, ['forger0']]);
  });

  test('a band goes only to someone who can still use it', async () => {
    const s = await full();
    delete (s.database.root.passes as Record<string, unknown>)['stan@example,test'];
    await s.ask(ed, { do: 'deleteAccount' });
    expect(s.database.at(`bands/${s.handed}/owner`)).toBe('lisa0');
    await s.ask(lisa, { do: 'deleteAccount' });
    expect([s.database.at(`bands/${s.handed}`), s.database.at(`crew/${s.handed}`), s.database.at('mybands/stan0')]).toEqual([null, null, null]);
  });
});

describe('reports', () => {
  test('of a published song are for whoever runs the studio, and for nobody else', async () => {
    const s = await ready();
    const { ask, database } = s;
    const { body: { id } } = await s.publish();
    expect((await ask(olga, { do: 'report', id, reason: 'rights' })).body.error).toBe('This is your own song.');
    for (const who of [nina, { ...stan, verified: false }]) expect((await ask(who, { do: 'report', id, reason: 'rights' })).status).toBe(403);
    expect((await ask(stan, { do: 'report', id: randomUUID(), reason: 'rights' })).status).toBe(404);
    for (const bad of [{ reason: 'constructor' }, {}, { reason: 'other' }, { reason: 'other', text: ' \n' }]) expect((await ask(stan, { do: 'report', id, ...bad })).status).toBe(400);
    expect(database.at('reported')).toBeNull();
    expect((await ask(stan, { do: 'report', id, reason: 'other', text: 'x'.repeat(600) })).status).toBe(200);
    expect((await ask(stan, { do: 'report', id, reason: 'law' })).status).toBe(409);
    s.clock.ahead += 1000;
    expect((await ask(ed, { do: 'report', id, reason: 'rights', name: 'Someone else' })).status).toBe(200);

    // Another admin may let people in, and still doesn't read them.
    await server(s, { 'passes/lisa@example,test': { admin: true } });
    for (const who of [ed, stan, lisa, nina]) for (const what of [{ do: 'reports' }, { do: 'reportEnd', id, down: true }, { do: 'reportEnd', id, at: 1 }]) expect((await ask(who, what)).status).toBe(403);
    expect((await ask(lisa, { do: 'who' })).body).toEqual({ verified: true, invited: true, admin: true, name: 'Lisa' });
    // The rules open neither place to a browser, and what they don't name is closed.
    const { rules } = RULES as { rules: Record<string, unknown> };
    expect([rules['.read'], rules['.write'], rules.reports, rules.reported]).toEqual([false, false, undefined, undefined]);

    const { body } = await ask(olga, { do: 'reports' });
    expect(body).toEqual([{ id, name: 'Ours', by: 'Olga', at: expect.any(Number), reports: [{ reason: 'rights', text: '', name: 'Ed', at: expect.any(Number) }, { reason: 'other', text: 'x'.repeat(500), name: 'Stan', at: expect.any(Number) }] }]);
    // One that came after the list was looked at stays.
    s.clock.ahead += 1000;
    await ask(lisa, { do: 'report', id, reason: 'hurts' });
    await ask(olga, { do: 'reportEnd', id, at: body[0].at });
    expect((await ask(olga, { do: 'reports' })).body[0].reports).toMatchObject([{ name: 'Lisa' }]);
    // What was dismissed can't be sent again and again.
    expect((await ask(stan, { do: 'report', id, reason: 'law' })).status).toBe(409);
    expect((await ask(olga, { do: 'reportEnd', id, down: true })).status).toBe(200);
    expect([database.at('reports'), database.at('published'), (await ask(olga, { do: 'reports' })).body, (await ask(stan, { do: 'play', id })).status]).toEqual([null, null, [], 404]);
  });

  test('are twenty a day for each person, also when many are sent at once', async () => {
    const s = await people();
    const ids = Array.from({ length: 24 }, () => randomUUID());
    await server(s, Object.fromEntries(ids.map((id) => [`published/${id}`, { by: 'olga0', song: s.song, name: 'x', seconds: 1, at: 1, file: 'f', bytes: 1 }])));
    const report = (id: string) => s.ask(stan, { do: 'report', id, reason: 'law' });
    const got = await Promise.all(ids.slice(0, 22).map(report));
    expect(got.map((x) => x.status).filter((x) => x === 200)).toHaveLength(20);
    expect(got.map((x) => x.status).filter((x) => x === 429)).toHaveLength(2);
    expect((await s.ask(ed, { do: 'report', id: ids[23], reason: 'law' })).status).toBe(200);
    s.clock.ahead += 25 * 3_600_000;
    expect((await report(ids[23]!)).status).toBe(200);
  });
});

test('the stand-ins never let a request out', async () => {
  await expect(network({ database: async () => new Response(), bucket: async () => new Response() })('https://example.com')).rejects.toThrow('Nothing may go');
  expect(PROJECT).toMatch(/^demo-/);
  expect(randomUUID()).toHaveLength(36);
});
