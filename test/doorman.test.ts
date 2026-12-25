/** The doorman without a network: who it lets do what, what it signs, and how it keeps the bucket from filling up. */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { doorman, sign } from '../doorman/api/index.ts';
import { asker, claimsOf, encode, network, PROJECT, SECRETS, settings, studio, tokenOf, type Who } from './online/stand-ins.ts';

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
    for (let i = 0; i < 3; i++) expect(await ask(google.token, who)).toEqual({ status: 200, body: { verified: true, invited: true, admin: true, name: null } });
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

  test('a hundred songs are the most, also when many are made at once', async () => {
    const { ask, database } = await people();
    await Promise.all(Array.from({ length: 9 }, () => ask(olga, { do: 'create', title: 'x' })));
    Object.assign(database.at('mine/olga0') as object, Object.fromEntries(Array.from({ length: 88 }, () => [randomUUID(), 'owner'])));
    const got = await Promise.all(Array.from({ length: 6 }, () => ask(olga, { do: 'create', title: 'x' })));
    expect(got.map((x) => x.status).sort()).toEqual([200, 200, 409, 409, 409, 409]);
    expect(Object.keys(database.at('mine/olga0') as object)).toHaveLength(100);
    expect(Object.keys(database.at('songs') as object)).toHaveLength(12);
  });
});

describe('sounds', () => {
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
    expect(got.find((x) => x.status === 507)!.body.error).toContain('The shared space is full (9.5 GB).');
    // Exactly full is fine, one byte more isn't.
    expect((await reserve(s, ed, song, 'b', bytes(401))).status).toBe(507);
    expect((await reserve(s, ed, song, 'c', bytes(400))).status).toBe(200);
    expect((await s.ask(stan, { do: 'room' })).body).toEqual({ used: 1000, total: 1000 });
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
        const body = r.method === 'PATCH' ? await r.clone().text() : '';
        if (body.includes(`sounds/${second}/${asset}`)) { spy.mockRestore(); expect((await ask(olga, { do: 'delete', song: second })).status).toBe(200); }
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

test('the stand-ins never let a request out', async () => {
  await expect(network({ database: async () => new Response(), bucket: async () => new Response() })('https://example.com')).rejects.toThrow('Nothing may go');
  expect(PROJECT).toMatch(/^demo-/);
  expect(randomUUID()).toHaveLength(36);
});
