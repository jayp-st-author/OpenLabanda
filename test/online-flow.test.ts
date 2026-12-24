/**
 * The whole story against a real Supabase server on this computer. Skipped without one:
 *   SUPABASE_LOCAL=1 SUPABASE_URL=... SUPABASE_KEY=... SUPABASE_SECRET=... npx vitest run test/online-flow.test.ts
 * `npx supabase status -o env` shows the values. The secret key only makes the accounts.
 */
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { encodeWav } from '../src/export/wav.ts';
import { addRegion, addTrack, newAudioRegion, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { Note, Project } from '../src/model/types.ts';
import { browser, Computer, Tab } from './online-kit.ts';

const { SUPABASE_LOCAL, SUPABASE_URL = '', SUPABASE_KEY = '', SUPABASE_SECRET = '' } = process.env;
const run = Date.now().toString(36);
const person = (handle: string) => ({ handle: `${handle}_${run}`, email: `${handle}-${run}@example.test`, name: `${handle[0]!.toUpperCase()}${handle.slice(1)}`, password: 'only-for-this-test' });
const [anna, ben, cleo, dan] = ['anna', 'ben', 'cleo', 'dan'].map(person) as [Who, Who, Who, Who];
type Who = ReturnType<typeof person>;

const noise = (seconds: number, rate = 44100): Blob => {
  const buffer = new AudioBuffer({ length: seconds * rate, numberOfChannels: 2, sampleRate: rate });
  for (const c of [0, 1]) buffer.copyToChannel(Float32Array.from({ length: buffer.length }, () => Math.random() * 0.4 - 0.2), c);
  return encodeWav(buffer, 24);
};
/** What everyone shares: all but the loop, which each person sets for themselves. */
const shared = (t: Tab): Omit<Project, 'loop'> => { const { loop: _, ...rest } = t.run((a) => a.store.useStudio.getState().project); return rest; };
const edit = (t: Tab, label: string, change: (p: Project) => Project) => t.run((a) => a.store.useStudio.getState().edit(label, change));
const track = (name: string, change: Partial<Project['tracks'][number]>) => (p: Project): Project => ({ ...p, tracks: p.tracks.map((t) => (t.id === names[name] ? { ...t, ...change } : t)) });
const addNote = (start: number, pitch: number) => (p: Project): Project => ({
  ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => (r.type === 'midi' ? { ...r, notes: [...r.notes, { ...r.notes[0]!, id: crypto.randomUUID(), start, pitch } as Note] } : r)) })),
});
const names: Record<string, string> = {};
const room = (t: Tab) => t.run((a) => a.online.useOnline.getState().room);
const me = (t: Tab) => t.run((a) => a.online.useOnline.getState().me);
const wait = { timeout: 15_000, interval: 25 };
const settled = async (...all: Tab[]) => {
  for (const t of all) await expect.poll(() => t.run((a) => a.room.liveSong()?.song.settled), wait).toBe(true);
  const number = () => all.map((t) => t.run((a) => a.room.liveSong()!.song.confirmed.number));
  await expect.poll(() => new Set(number()).size, wait).toBe(1);
};
const bytes = async (b: Blob | undefined) => Buffer.from(await b!.arrayBuffer());

/** What a computer keeps of the open song, one for each tab. */
const kept = (t: Tab) => t.run(async ({ keep: { keep } }) => { const { id } = shared(t); return (await Promise.all((await keep.slots(id)).map((slot) => keep.state(id, slot)))).map((x) => x!); });

async function signIn(t: Tab, who: Who): Promise<void> {
  await t.run((a) => a.auth.signIn(who.email, who.password));
  await expect.poll(() => me(t)?.email, wait).toBe(who.email);
}
async function arrive(t: Tab, who: Who): Promise<void> {
  await signIn(t, who);
  await t.run(async (a) => { await a.profiles.saveProfile(who.handle, who.name, ''); await a.session.refreshMe(me(t)!.id, who.email); await a.session.refreshLists(); });
}

describe.skipIf(SUPABASE_LOCAL !== '1')('two people, two computers', () => {
  const open: Tab[] = [];
  const at = async (c: Computer) => { const t = await c.tab(); open.push(t); return t; };
  const computer = () => new Computer(SUPABASE_URL, SUPABASE_KEY);
  const files = new Map([['voice', noise(36)], ['guitar', noise(1, 48000)]]);
  const bens = computer();
  let a: Tab;
  let b: Tab;
  let c: Tab;
  let id = '';
  const admin = createClient(SUPABASE_URL || 'http://127.0.0.1', SUPABASE_SECRET || 'none', { auth: { persistSession: false, storageKey: 'admin' } });

  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost'].includes(new URL(SUPABASE_URL).hostname)) throw new Error('This test is only for a server on this computer.');
    browser();
    for (const { email, password } of [anna, ben, cleo, dan]) {
      const { error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw error;
    }
    // Ben isn't invited to the studio: an invitation to a song has to be enough when it comes from an admin.
    const { error } = await admin.from('passes').insert([anna, cleo, dan].map(({ email }) => ({ email })));
    if (error) throw error;
    a = await at(computer());
    b = await at(bens);
    c = await at(computer());
  }, 60_000);
  afterAll(() => { for (const t of open) if (!t.dead) t.kill(); });

  test('one puts a song online, the other is invited by email and gets all of it', async () => {
    await Promise.all([arrive(a, anna), signIn(b, ben), arrive(c, cleo)]);
    expect(me(b)).toMatchObject({ invited: false, profile: null });
    expect((await admin.from('profiles').update({ admin: true }).eq('handle', anna.handle)).error).toBeNull();

    let p = newProject('Two of us');
    for (const [name, kind] of [['Voice', 'audio'], ['Guitar', 'audio'], ['Keys', 'instrument']] as const) { const t = newTrack(kind, name); names[name] = t.id; p = addTrack(p, t); }
    p = { ...p, assets: Object.fromEntries([['voice', 36], ['guitar', 1]].map(([x, duration]) => [x, { id: String(x), name: String(x), kind: 'audio' as const, ext: 'wav', duration: Number(duration) }])) };
    p = addRegion(p, names.Voice!, newAudioRegion('voice', 0, 8, 'Verse'));
    p = addRegion(p, names.Guitar!, newAudioRegion('guitar', 2, 1, 'Riff'));
    p = addRegion(p, names.Keys!, newMidiRegion(0, 4, [{ start: 0, duration: 1, pitch: 60, velocity: 0.8 }]));
    await a.run(async (x) => { await x.song.openProject(p, files); await x.room.putOnline(); });
    await expect.poll(() => room(a)?.line, wait).toBe('online');
    await expect.poll(() => room(a)?.starting, { ...wait, timeout: 30_000 }).toBe(false);
    id = room(a)!.song;

    const code = await a.run((x) => x.invites.invite({ song: id }, 'editor', { mail: ben.email }));
    await arrive(b, ben);
    expect(b.run((x) => x.online.useOnline.getState().invites)).toMatchObject([{ id: code, title: 'Two of us', role: 'editor', sender: 'Anna' }]);
    await b.run((x) => x.session.answer(code));
    await expect.poll(() => room(b)?.line, wait).toBe('online');
    expect(shared(b)).toEqual(shared(a));
    for (const [asset, file] of files) expect((await bytes(await b.run((x) => x.studio.db.asset(asset)))).equals(await bytes(file)), asset).toBe(true);
    await expect.poll(() => room(a)?.people.map((x) => [x.name, x.role]), wait).toEqual([['Anna', 'owner'], ['Ben', 'editor']]);
  }, 60_000);

  test('both work on it at the same time and see each other', async () => {
    for (let i = 0; i < 12; i++) {
      edit(a, 'Move clip', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === names.Voice ? { ...t, regions: t.regions.map((r) => ({ ...r, start: i / 4 })) } : t)) }));
      edit(b, 'Change volume', track('Voice', { volume: 1 + i / 20 }));
      if (i === 4) edit(b, 'Rename track', track('Voice', { name: 'Lead' }));
      if (i === 6) edit(a, 'Add notes', addNote(1, 64));
      if (i === 6) edit(b, 'Add notes', addNote(2, 67));
      await new Promise((r) => { setTimeout(r, 30); });
    }
    await settled(a, b);
    expect(shared(b)).toEqual(shared(a));
    const [voice, , keys] = shared(a).tracks;
    expect(voice).toMatchObject({ name: 'Lead', volume: 1.55, regions: [{ start: 2.75 }] });
    expect(keys!.regions[0]).toMatchObject({ notes: expect.objectContaining({ length: 3 }) });
    // Undo takes back my own step and leaves what the other did since.
    a.run((x) => { x.store.useStudio.getState().undo(); });
    await settled(a, b);
    expect(shared(b).tracks[0]).toMatchObject({ name: 'Lead', volume: 1.55 });
    expect(shared(b)).toEqual(shared(a));

    b.run((x) => x.store.useStudio.getState().selectTrack(names.Guitar!));
    await expect.poll(() => [...room(a)!.others.values()].map(({ who }) => [who.name, who.trackId]), wait).toEqual([['Ben', names.Guitar]]);
  }, 40_000);

  test('an edit shows on the other side in under 300 ms', async () => {
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      const pan = (i + 1) / 100;
      const [from, to] = i % 2 ? [a, b] : [b, a];
      const seen = new Promise<number>((done) => {
        const off = to.run((x) => x.store.useStudio.subscribe((s) => { if (s.project.tracks[1]!.pan === pan) { off(); done(performance.now()); } }));
      });
      const start = performance.now();
      edit(from, 'Change pan', track('Guitar', { pan }));
      times.push(await seen - start);
      await new Promise((r) => { setTimeout(r, 40 + 17 * (i % 7)); });
    }
    times.sort((x, y) => x - y);
    console.log(`From an edit to the other screen: median ${times[15]!.toFixed(0)} ms, 90 % within ${times[26]!.toFixed(0)} ms, longest ${times[29]!.toFixed(0)} ms.`);
    expect(times[15]).toBeLessThan(300);
  }, 40_000);

  test('a lost connection and a closed tab lose nothing', async () => {
    a.run((x) => x.room.say('Listen at 0:12'));
    await expect.poll(() => room(b)!.messages.at(-1)?.text, wait).toBe('Listen at 0:12');

    b.line.cut();
    await expect.poll(() => room(b)?.line, wait).not.toBe('online');
    edit(b, 'Rename track', track('Guitar', { name: 'Strings' }));
    edit(a, 'Change volume', track('Guitar', { volume: 0.5 }));
    edit(a, 'Add notes', addNote(3, 72));
    b.run((x) => x.room.say('From the train'));
    await expect.poll(() => room(b)?.waiting, wait).toBeGreaterThan(0);
    b.line.join();
    await expect.poll(() => room(b)?.line, { ...wait, timeout: 30_000 }).toBe('online');
    await settled(a, b);
    expect(shared(b)).toEqual(shared(a));
    expect(shared(a).tracks[1]).toMatchObject({ name: 'Strings', volume: 0.5 });

    // Again without a line, and this time the browser is ended with everything still waiting.
    b.line.cut();
    await expect.poll(() => room(b)?.line, wait).not.toBe('online');
    edit(b, 'Change tempo', (p) => ({ ...p, notes: 'Written offline' }));
    b.run((x) => x.room.say('Second try'));
    await expect.poll(async () => (await kept(b)).map((x) => x.shown.notes), wait).toEqual(['Written offline']);
    b.kill();
    edit(a, 'Rename song', (p) => ({ ...p, name: 'Two of us, again' }));

    // Opened again while still away: signed in, with the unsent words in place.
    b = await at(bens);
    b.line.cut();
    await b.run((x) => x.song.reopenLast());
    expect(shared(b).notes).toBe('Written offline');
    await new Promise((r) => { setTimeout(r, 2500); });
    expect(me(b)?.profile?.name).toBe('Ben');
    b.line.join();
    await expect.poll(() => room(b)?.line, { ...wait, timeout: 30_000 }).toBe('online');
    await settled(a, b);
    await expect.poll(() => shared(a), wait).toEqual(shared(b));
    expect(shared(a)).toMatchObject({ name: 'Two of us, again', notes: 'Written offline' });
    const said = (t: Tab) => room(t)!.messages.map((m) => [m.kind, m.text]);
    await expect.poll(() => said(a), wait).toEqual([['joined', 'joined'], ['text', 'Listen at 0:12'], ['text', 'From the train'], ['text', 'Second try']]);
    await expect.poll(() => said(b), wait).toEqual(said(a));
    expect(room(b)!.outbox).toEqual([]);
  }, 90_000);

  test('the same song in two tabs of one browser', async () => {
    let two = await at(bens);
    await two.run((x) => x.song.reopenLast());
    await expect.poll(() => room(two)?.line, wait).toBe('online');
    const notes = (t: Tab) => shared(t).tracks[2]!.regions.flatMap((r) => (r.type === 'midi' ? r.notes.map((n) => n.start) : []));
    const before = notes(a);
    // Each with an id of its own, or each would take the other's edits for its own and leave them out.
    for (const i of [0, 1, 2]) { edit(b, 'Add notes', addNote(10 + i, 50)); edit(two, 'Add notes', addNote(20 + i, 51)); }
    await settled(a, b, two);
    expect(notes(a).slice().sort()).toEqual([...before, 10, 11, 12, 20, 21, 22].sort());
    for (const t of [b, two]) expect(shared(t)).toEqual(shared(a));

    // Both have edits that never went out when the browser ends. Each of the next two tabs takes over those of one.
    for (const t of [b, two]) t.line.cut();
    for (const t of [b, two]) await expect.poll(() => room(t)?.line, wait).not.toBe('online');
    edit(b, 'Add notes', addNote(30, 50));
    edit(two, 'Add notes', addNote(31, 51));
    await expect.poll(async () => (await kept(b)).map((x) => JSON.stringify(x.shown).match(/"start":3[01]\b/g)?.length), wait).toEqual([1, 1]);
    b.kill();
    two.kill();
    [b, two] = [await at(bens), await at(bens)];
    await Promise.all([b, two].map((t) => t.run((x) => x.song.reopenLast())));
    for (const t of [b, two]) await expect.poll(() => room(t)?.line, wait).toBe('online');
    await settled(a, b, two);
    expect(notes(a).slice().sort()).toEqual([...before, 10, 11, 12, 20, 21, 22, 30, 31].sort());
    for (const t of [b, two]) expect(shared(t)).toEqual(shared(a));
    two.kill();
  }, 60_000);

  test('a sign-in the server no longer takes counts as signed out', async () => {
    const old = computer();
    old.kept.set('openlab:me', JSON.stringify({ ...me(c), id: 'gone' }));
    const t = await at(old);
    expect(me(t)).not.toBeNull();
    await expect.poll(() => me(t), wait).toBeNull();
  });

  test('a new recording reaches the other side by itself', async () => {
    const take = noise(1);
    a.run((x) => { x.sounds.keepFile('take-1', take); });
    edit(a, 'Record', (p) => addRegion({ ...p, assets: { ...p.assets, 'take-1': { id: 'take-1', name: 'Take', kind: 'audio', ext: 'wav', duration: 1 } } }, names.Voice!, newAudioRegion('take-1', 12, 1, 'Take')));
    await expect.poll(() => shared(b).tracks[0]!.regions.length, wait).toBe(2);
    await expect.poll(async () => !!await b.run((x) => x.sounds.soundFile('take-1')), wait).toBe(true);
    expect((await bytes(await b.run((x) => x.sounds.soundFile('take-1')))).equals(await bytes(take))).toBe(true);
  }, 40_000);

  test('a listener can\'t edit, a stranger sees nothing, and removing someone ends their access', async () => {
    await a.run((x) => x.invites.invite({ song: id }, 'listener', { handle: cleo.handle }));
    await c.run(async (x) => { await x.session.refreshLists(); await x.session.answer(x.online.useOnline.getState().invites[0]!.id); });
    await expect.poll(() => room(c)?.line, wait).toBe('online');
    expect(room(c)!.role).toBe('listener');
    const before = shared(a);
    const refusals: [string, string, boolean][] = [];
    c.run((x) => { x.room.refused.show = (reason, mine, listening) => { refusals.push([reason, mine.name, listening]); }; });
    edit(c, 'Rename song', (p) => ({ ...p, name: 'Mine now' }));
    await expect.poll(() => refusals, wait).toEqual([['You can only listen to this song.', 'Mine now', true]]);
    expect([shared(c), shared(a)]).toEqual([before, before]);
    // A recording would wait for its sound to go up, which it never may.
    c.run((x) => { x.sounds.keepFile('take-c', noise(1)); });
    edit(c, 'Record', (p) => addRegion({ ...p, name: 'With my take', assets: { ...p.assets, 'take-c': { id: 'take-c', name: 'Take', kind: 'audio', ext: 'wav', duration: 1 } } }, names.Voice!, newAudioRegion('take-c', 20, 1, 'Take')));
    await expect.poll(() => refusals[1], wait).toEqual(['You can only listen to this song.', 'With my take', true]);
    expect(shared(c)).toEqual(before);

    const d = await at(computer());
    await arrive(d, dan);
    await d.run(async (x) => {
      const db = await x.api.client();
      expect(await x.songs.songs()).toEqual([]);
      for (const table of ['songs', 'members', 'batches', 'versions', 'messages', 'sounds', 'invites']) expect((await db.from(table).select('*')).data ?? [], table).toEqual([]);
      await expect(x.songs.openSong(id)).rejects.toThrow('This song is private.');
      expect((await db.storage.from('sounds').list('')).data ?? []).toEqual([]);
    });

    // Someone's own song with the same id inside stays as it is when they open this one.
    const own = { ...newProject('My own'), id: before.id };
    await d.run((x) => x.studio.db.save(own));
    await a.run((x) => x.invites.invite({ song: id }, 'listener', { handle: dan.handle }));
    await d.run(async (x) => { await x.session.refreshLists(); await x.session.answer(x.online.useOnline.getState().invites[0]!.id); });
    await expect.poll(() => room(d)?.line, wait).toBe('online');
    expect(shared(d)).toEqual({ ...before, id: shared(d).id });
    expect(shared(d).id).not.toBe(before.id);
    expect(await d.run((x) => x.studio.db.load(before.id))).toEqual(own);
    await d.run((x) => x.room.endSharing(id, 'listener'));

    const cleos = room(a)!.people.find((x) => x.name === 'Cleo')!.id;
    await a.run((x) => x.songs.removeMember(id, cleos));
    await expect.poll(() => room(c), wait).toBeNull();
    // Hers now, and only here.
    expect(shared(c)).toEqual(before);
    await expect(c.run((x) => x.songs.openSong(id))).rejects.toThrow('This song is private.');
    expect(await c.run((x) => x.keep.keep.links())).toEqual([]);
  }, 40_000);

  test('an online version comes back as one edit for everyone', async () => {
    await b.run((x) => x.song.keepVersion('Before the chorus'));
    const [first] = await b.run((x) => x.songs.versions(id));
    expect(first).toMatchObject({ name: 'Before the chorus', author: me(b)!.id });
    edit(a, 'Rename song', (p) => ({ ...p, name: 'Too far' }));
    await settled(a, b);
    await a.run((x) => x.room.goBackOnline(first!.id));
    await settled(a, b);
    expect(shared(b).name).toBe('Two of us, again');
    expect(shared(b)).toEqual(shared(a));
    a.run((x) => { x.store.useStudio.getState().undo(); });
    await settled(a, b);
    expect(shared(b).name).toBe('Too far');
  }, 40_000);

  test('a published mix is there for anyone, and a copy for whoever may have one', async () => {
    const steps: number[] = [];
    const publish = (copyable: boolean) => a.run((x) => x.room.publishSong(copyable, (f) => steps.push(f), new AbortController().signal));
    await publish(false);
    expect(steps.at(-1)).toBeCloseTo(1);
    const visitor = await at(computer());
    const mix = await visitor.run(async (x) => {
      const who = await x.profiles.profileOf(anna.handle);
      const [song] = await x.songs.published(who!.id);
      expect(song).toMatchObject({ id, name: 'Too far', allow_copy: false });
      expect((await x.files.download(song!.listen)).size).toBeGreaterThan(10_000);
      return song!.listen;
    });
    await expect(c.run((x) => x.songs.copySong(id))).rejects.toThrow('has not allowed copies');
    await publish(true);
    await expect(visitor.run((x) => x.files.download(mix))).rejects.toThrow('unavailable');

    await c.run(async (x) => { await x.room.openOnline(await x.songs.copySong(id)); });
    await expect.poll(() => room(c)?.line, wait).toBe('online');
    expect(room(c)).toMatchObject({ role: 'owner' });
    expect(shared(c)).toEqual({ ...shared(a), id: shared(c).id });
    expect(shared(c).id).not.toBe(shared(a).id);
    expect((await bytes(await c.run((x) => x.sounds.soundFile('voice')))).equals(await bytes(files.get('voice')))).toBe(true);
    await c.run((x) => x.room.endSharing(room(c)!.song, 'owner'));
    await a.run((x) => x.songs.unpublish(id));
    expect(await visitor.run(async (x) => x.songs.published(me(a)!.id))).toEqual([]);
  }, 60_000);

  test('bands, leaving, and deleting an account with everything in it', async () => {
    const band = await a.run((x) => x.bands.makeBand('The Two'));
    await a.run(async (x) => { await x.invites.invite({ band }, 'editor', { handle: cleo.handle }); await x.songs.setBand(id, band); });
    await c.run(async (x) => { await x.session.refreshLists(); await x.session.answer(x.online.useOnline.getState().invites[0]!.id); await x.session.refreshLists(); });
    expect(c.run((x) => x.online.useOnline.getState().songs)).toMatchObject([{ id, role: 'editor', band_name: 'The Two' }]);
    await expect(c.run((x) => x.room.endSharing(id, 'editor'))).rejects.toThrow('its band is');

    await b.run((x) => x.room.endSharing(id, 'editor'));
    expect(room(b)).toBeNull();
    expect(await b.run((x) => x.songs.songs())).toEqual([]);

    await a.run(async (x) => {
      const pictures = (await x.api.client()).storage.from('pictures');
      const picture = new Blob([new Uint8Array(200)], { type: 'image/jpeg' });
      expect((await pictures.upload(me(a)!.id, picture)).error).toBeNull();
      expect((await pictures.upload(me(b)!.id, picture)).error).not.toBeNull();
      await expect(x.profiles.deleteAccount(anna.handle)).rejects.toThrow('still there');
      await x.profiles.savePicture(null);
      await x.room.endSharing(id, 'owner');
      await x.profiles.deleteAccount(anna.handle);
    });
    expect(await b.run((x) => x.profiles.profileOf(anna.handle))).toBeNull();
    expect(await c.run((x) => x.bands.bands())).toMatchObject([{ name: 'The Two', people: [{ name: 'Cleo', admin: true }] }]);
    await expect(a.run((x) => x.auth.signIn(anna.email, anna.password))).rejects.toThrow('Invalid login credentials');
  }, 40_000);
});
