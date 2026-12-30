/**
 * The whole story: people on computers of their own, the real app without its screens, the real doorman behind a
 * real address, the Firebase emulators, and a bucket that checks every signature. At the end it prints what that took.
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { doorman } from '../../doorman/api/index.ts';
import { encodeWav } from '../../src/export/wav.ts';
import { addRegion, addTrack, fingerprint, newAudioRegion, newMidiRegion, newProject, newTrack, soundSignature, thaw, updateTrack, usableMix } from '../../src/model/ops.ts';
import { restFits } from '../../src/engine/rest.ts';
import type { Note, Project } from '../../src/model/types.ts';
import { browser, Computer, type Studio, type Tab } from '../online-kit.ts';
import { asker, Bucket, listen, network, PROJECT, settings } from './stand-ins.ts';

const { FIREBASE_DATABASE_EMULATOR_HOST: DATABASE, FIREBASE_AUTH_EMULATOR_HOST: AUTH } = process.env;
const run = Date.now().toString(36);
const person = (name: string) => ({ name, email: `${name.toLowerCase()}-${run}@example.test`, password: 'only-for-this-test' });
const [anna, ben, cleo, dan] = ['Anna', 'Ben', 'Cleo', 'Dan'].map(person) as [Who, Who, Who, Who];
type Who = ReturnType<typeof person>;

const noise = (seconds: number, rate = 44100): Blob => {
  const buffer = new AudioBuffer({ length: seconds * rate, numberOfChannels: 2, sampleRate: rate });
  for (const c of [0, 1]) buffer.copyToChannel(Float32Array.from({ length: buffer.length }, () => Math.random() * 0.4 - 0.2), c);
  return encodeWav(buffer, 24);
};
/** What everyone shares: all but the loop, which each person sets for themselves. */
const shared = (t: Tab): Omit<Project, 'loop'> => { const { loop: _, ...rest } = t.run((a) => a.store.useStudio.getState().project); return rest; };
const edit = (t: Tab, label: string, change: (p: Project) => Project) => t.run((a) => a.store.useStudio.getState().edit(label, change));
const names: Record<string, string> = {};
const track = (name: string, change: Partial<Project['tracks'][number]>) => (p: Project): Project => ({ ...p, tracks: p.tracks.map((t) => (t.id === names[name] ? { ...t, ...change } : t)) });
const addNote = (start: number, pitch: number) => (p: Project): Project => ({
  ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => (r.type === 'midi' ? { ...r, notes: [...r.notes, { ...r.notes[0]!, id: crypto.randomUUID(), start, pitch } as Note] } : r)) })),
});
const room = (t: Tab) => t.run((a) => a.online.useOnline.getState().room);
const me = (t: Tab) => t.run((a) => a.online.useOnline.getState().me);
const number = (t: Tab) => t.run((a) => a.room.liveSong()!.song.confirmed.number);
/** The one song on Ben's computer. */
const reopen = (t: Tab) => t.run(async (x) => { await x.song.openSaved((await x.studio.db.list())[0]!.id); });
const wait = { timeout: 15_000, interval: 20 };
const settled = async (...all: Tab[]) => {
  for (const t of all) await expect.poll(() => t.run((a) => a.room.liveSong()?.song.settled), wait).toBe(true);
  await expect.poll(() => new Set(all.map(number)).size, wait).toBe(1);
};
const bytes = async (b: Blob | undefined) => Buffer.from(await b!.arrayBuffer());
/** What a computer keeps of the open song, one for each tab. */
const kept = (t: Tab) => t.run(async ({ keep: { keep } }) => { const { id } = shared(t); return (await Promise.all((await keep.slots(id)).map((slot) => keep.state(id, slot)))).map((x) => x!); });

const mails = async (to: string) => ((await (await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT}/oobCodes`)).json()) as { oobCodes: { email: string; requestType: string; oobLink: string }[] }).oobCodes.filter((x) => x.email === to);
async function arrive(t: Tab, who: Who): Promise<void> {
  await t.run(async (a) => { await a.auth.register(who.email, who.password); await a.auth.verifyMail(); });
  await expect.poll(() => me(t), wait).toMatchObject({ email: who.email, verified: false, invited: false });
  const [mail] = await mails(who.email);
  // It leads back to the app, which isn't at that address in this test.
  expect((await fetch(mail!.oobLink, { redirect: 'manual' })).status).toBeLessThan(400);
  await t.run((a) => a.session.refreshMe(me(t)!.id, who.email));
  expect(me(t)!.verified).toBe(true);
}
const named = (t: Tab, who: Who) => t.run((a) => a.session.refreshMe(me(t)!.id, who.email, who.name));
const invited = async (from: Tab, song: string, role: 'editor' | 'listener', to: Who) => from.run((x) => x.invites.invite({ song }, role, { mail: to.email }));

/** As the server itself, for what would take too long to get to by hand. */
const server = async (values: Record<string, unknown>) => { expect((await fetch(`http://${DATABASE}/.json?ns=${PROJECT}-default-rtdb`, { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify(values) })).ok).toBe(true); };
/** Small enough that the sounds here go up in several. */
const PART = 1_000_000;
const open: Tab[] = [];
const bucket = new Bucket(Date.now, 'us-east-1');
const files = new Map([['voice', noise(12)], ['guitar', noise(1, 48000)]]);
const off: (() => void)[] = [];
let studio: Studio;
let a: Tab;
let b: Tab;
let c: Tab;
let id = '';
let bens: Computer;
const at = async (computer: Computer) => { const t = await computer.tab(); open.push(t); return t; };

beforeAll(async () => {
  await fetch(`http://${DATABASE}/.json?ns=${PROJECT}-default-rtdb`, { method: 'PUT', headers: { authorization: 'Bearer owner' }, body: 'null' });
  const sounds = await listen((r) => bucket.handle(r));
  const net = network({ database: (r) => fetch(r), bucket: (r) => fetch(r) });
  const door = await listen(doorman(settings({ FIREBASE_DATABASE_URL: `http://${DATABASE}/?ns=${PROJECT}-default-rtdb`, B2_ENDPOINT: sounds.url, OWNER_EMAIL: anna.email }), { fetch: net, part: PART }));
  off.push(sounds.close, door.close);
  browser();
  studio = { project: PROJECT, database: `http://${DATABASE}/?ns=${PROJECT}-default-rtdb`, auth: `http://${AUTH}`, doorman: door.url };
  bens = new Computer(studio);
  a = await at(new Computer(studio));
  b = await at(bens);
  c = await at(new Computer(studio));
}, 60_000);
afterAll(() => { for (const t of open) if (!t.dead) t.kill(); for (const close of off) close(); });

test('one puts a song with sounds online, the other registers, is invited by email and gets all of it', async () => {
  await Promise.all([arrive(a, anna), arrive(b, ben), arrive(c, cleo)]);
  expect([me(a), me(b)]).toMatchObject([{ invited: true, admin: true, name: null }, { invited: false }]);
  await named(a, anna);
  await expect(named(b, ben)).rejects.toThrow('aren\'t invited');

  let p = newProject('Two of us');
  for (const [name, kind] of [['Voice', 'audio'], ['Guitar', 'audio'], ['Keys', 'instrument']] as const) { const t = newTrack(kind, name); names[name] = t.id; p = addTrack(p, t); }
  p = { ...p, assets: Object.fromEntries([['voice', 12], ['guitar', 1]].map(([x, duration]) => [x, { id: String(x), name: String(x), kind: 'audio' as const, ext: 'wav', duration: Number(duration) }])) };
  p = addRegion(p, names.Voice!, newAudioRegion('voice', 0, 8, 'Verse'));
  p = addRegion(p, names.Guitar!, newAudioRegion('guitar', 2, 1, 'Riff'));
  p = addRegion(p, names.Keys!, newMidiRegion(0, 4, [{ start: 0, duration: 1, pitch: 60, velocity: 0.8 }]));
  await a.run(async (x) => { await x.song.openProject(p, files); await x.room.putOnline(); });
  await expect.poll(() => room(a)?.line, wait).toBe('online');
  await expect.poll(() => room(a)?.starting, { ...wait, timeout: 30_000 }).toBe(false);
  id = room(a)!.song;

  const code = await invited(a, id, 'editor', ben);
  await b.run((x) => x.session.refreshMe(me(b)!.id, ben.email));
  expect(me(b)).toMatchObject({ invited: true, name: null });
  await named(b, ben);
  await b.run((x) => x.session.refreshLists());
  expect(b.run((x) => x.online.useOnline.getState().invites)).toMatchObject([{ title: 'Two of us', role: 'editor', sender: 'Anna' }]);
  await b.run((x) => x.session.answer({ code }));
  await expect.poll(() => room(b)?.line, wait).toBe('online');
  expect(shared(b)).toEqual(shared(a));
  for (const [asset, file] of files) expect((await bytes(await b.run((x) => x.studio.db.asset(asset)))).equals(await bytes(file)), asset).toBe(true);
  await expect.poll(() => room(a)?.people.map((x) => [x.name, x.role]), wait).toEqual([['Anna', 'owner'], ['Ben', 'editor']]);
  await expect.poll(() => b.run((x) => x.online.useOnline.getState().songs), wait).toMatchObject([{ id, name: 'Two of us', owner: 'Anna', role: 'editor' }]);
}, 60_000);

test('both work on it at the same time, end up with the same song, and see each other', async () => {
  for (let i = 0; i < 12; i++) {
    edit(a, 'Move clip', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === names.Voice ? { ...t, regions: t.regions.map((r) => ({ ...r, start: i / 4 })) } : t)) }));
    edit(b, 'Change volume', track('Voice', { volume: 1 + i / 20 }));
    if (i === 4) edit(b, 'Rename track', track('Voice', { name: 'Lead' }));
    if (i === 6) edit(a, 'Add notes', addNote(1, 64));
    if (i === 6) edit(b, 'Add notes', addNote(2, 67));
    await new Promise((r) => { setTimeout(r, 110); });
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
  await expect.poll(() => [...room(b)!.others.values()].map(({ who }) => who.name), wait).toEqual(['Anna']);
  // However much someone selects, there is only so much room to say so.
  const many = Array.from({ length: 40 }, () => crypto.randomUUID());
  const select = (regionIds: string[]) => b.run((x) => x.store.useStudio.setState((s) => ({ selection: { ...s.selection, regionIds: new Set(regionIds) } })));
  select(many);
  await expect.poll(() => [...room(a)!.others.values()][0]!.who.regionIds.length, wait).toBeGreaterThan(3);
  expect(many).toEqual(expect.arrayContaining([...room(a)!.others.values()][0]!.who.regionIds));
  select([]);
}, 40_000);

test('an edit is on the other side in a moment', async () => {
  const times: number[] = [];
  for (let i = 0; i < 30; i++) {
    const pan = (i + 1) / 100;
    const [from, to] = i % 2 ? [a, b] : [b, a];
    const seen = new Promise<number>((done) => {
      const stop = to.run((x) => x.store.useStudio.subscribe((s) => { if (s.project.tracks[1]!.pan === pan) { stop(); done(performance.now()); } }));
    });
    const start = performance.now();
    edit(from, 'Change pan', track('Guitar', { pan }));
    times.push(await seen - start);
    await new Promise((r) => { setTimeout(r, 40 + 17 * (i % 7)); });
  }
  times.sort((x, y) => x - y);
  console.log(`From an edit to the other side: median ${times[15]!.toFixed(0)} ms, 90 % within ${times[26]!.toFixed(0)} ms, longest ${times[29]!.toFixed(0)} ms.`);
  expect(times[15]).toBeLessThan(300);
}, 40_000);

test('a lost connection and a closed tab lose nothing', async () => {
  a.run((x) => x.room.say('Listen at 0:12'));
  await expect.poll(() => room(b)!.messages.at(-1)?.text, wait).toBe('Listen at 0:12');

  b.line.cut();
  await expect.poll(() => room(b)?.line, wait).not.toBe('online');
  // The database itself takes them out of the song.
  await expect.poll(() => room(a)!.others.size, wait).toBe(0);
  edit(b, 'Rename track', track('Guitar', { name: 'Strings' }));
  edit(a, 'Change volume', track('Guitar', { volume: 0.5 }));
  edit(a, 'Add notes', addNote(3, 72));
  b.run((x) => x.room.say('From the train'));
  await expect.poll(() => room(b)?.waiting, wait).toBeGreaterThan(0);
  b.line.join();
  await expect.poll(() => room(b)?.line, { ...wait, timeout: 40_000 }).toBe('online');
  await settled(a, b);
  expect(shared(b)).toEqual(shared(a));
  expect(shared(a).tracks[1]).toMatchObject({ name: 'Strings', volume: 0.5 });

  // Again without a line, and this time the browser is ended with everything still waiting.
  b.line.cut();
  await expect.poll(() => room(b)?.line, wait).not.toBe('online');
  edit(b, 'Write a note', (p) => ({ ...p, notes: 'Written offline' }));
  b.run((x) => x.room.say('Second try'));
  await expect.poll(async () => (await kept(b)).map((x) => x.shown.notes), wait).toEqual(['Written offline']);
  b.kill();
  edit(a, 'Rename song', (p) => ({ ...p, name: 'Two of us, again' }));

  // Opened again while still away: signed in, with the unsent words in place.
  b = await at(bens);
  b.line.cut();
  await reopen(b);
  expect(shared(b).notes).toBe('Written offline');
  await new Promise((r) => { setTimeout(r, 1500); });
  expect(me(b)?.name).toBe('Ben');
  b.line.join();
  await expect.poll(() => room(b)?.line, { ...wait, timeout: 40_000 }).toBe('online');
  await settled(a, b);
  await expect.poll(() => shared(a), wait).toEqual(shared(b));
  expect(shared(a)).toMatchObject({ name: 'Two of us, again', notes: 'Written offline' });
  const said = (t: Tab) => room(t)!.messages.map((m) => [m.name, m.kind, m.text]);
  await expect.poll(() => said(a), wait).toEqual([['Ben', 'joined', 'joined'], ['Anna', 'text', 'Listen at 0:12'], ['Ben', 'text', 'From the train'], ['Ben', 'text', 'Second try']]);
  await expect.poll(() => said(b), wait).toEqual(said(a));
  expect(room(b)!.outbox).toEqual([]);
  // The list of songs has the new name too.
  await expect.poll(async () => { await b.run((x) => x.session.refreshLists()); return b.run((x) => x.online.useOnline.getState().songs![0]!.name); }, wait).toBe('Two of us, again');
}, 120_000);

test('an edit whose answer got lost is in the song once', async () => {
  const before = number(a);
  // The line goes down between sending and hearing back, again and again.
  for (let i = 0; i < 4; i++) {
    edit(b, 'Add notes', addNote(40 + i, 40));
    await new Promise((r) => { setTimeout(r, 55 + 3 * i); });
    b.line.cut();
    b.line.join();
    await expect.poll(() => room(b)?.line, { ...wait, timeout: 40_000 }).toBe('online');
    await settled(a, b);
  }
  const notes = shared(a).tracks[2]!.regions.flatMap((r) => (r.type === 'midi' ? r.notes.map((n) => n.start) : [])).filter((x) => x >= 40);
  expect(notes).toEqual([40, 41, 42, 43]);
  expect([shared(b), number(a) - before]).toEqual([shared(a), 4]);
}, 90_000);

test('the same song in two tabs of one browser', async () => {
  const two = await at(bens);
  await reopen(two);
  await expect.poll(() => room(two)?.line, wait).toBe('online');
  const notes = (t: Tab) => shared(t).tracks[2]!.regions.flatMap((r) => (r.type === 'midi' ? r.notes.map((n) => n.start) : []));
  const before = notes(a);
  for (const i of [0, 1, 2]) { edit(b, 'Add notes', addNote(10 + i, 50)); edit(two, 'Add notes', addNote(20 + i, 51)); edit(a, 'Add notes', addNote(30 + i, 52)); }
  await settled(a, b, two);
  expect(notes(a).slice().sort()).toEqual([...before, 10, 11, 12, 20, 21, 22, 30, 31, 32].sort());
  for (const t of [b, two]) expect(shared(t)).toEqual(shared(a));
  // Each has a place of its own, under names that can't become more.
  await expect.poll(() => [...room(a)!.others].map(([key, { who }]) => [key.split(' ')[1], who.name]).sort(), wait).toEqual([['a', 'Ben'], ['b', 'Ben']]);

  // Both write something without a line, and then the browser is ended.
  const tabs = [b, two];
  for (const t of tabs) t.line.cut();
  for (const t of tabs) await expect.poll(() => room(t)?.line, wait).not.toBe('online');
  b.run((x) => x.room.say('From the first tab'));
  await new Promise((r) => { setTimeout(r, 400); });
  two.run((x) => x.room.say('From the second tab'));
  await new Promise((r) => { setTimeout(r, 800); });
  for (const t of tabs) t.kill();
  b = await at(bens);
  await reopen(b);
  await expect.poll(() => room(a)!.messages.slice(-2).map((m) => m.text), wait).toEqual(['From the first tab', 'From the second tab']);
  await expect.poll(() => room(b)?.outbox, wait).toEqual([]);
  await settled(a, b);
}, 60_000);

const record = (t: Tab, name: string, start: number, file: Blob) => {
  t.run((x) => { x.sounds.keepFile(name, file); });
  edit(t, 'Record', (p) => addRegion({ ...p, assets: { ...p.assets, [name]: { id: name, name, kind: 'audio', ext: 'wav', duration: 1 } } }, names.Voice!, newAudioRegion(name, start, 1, name)));
};
const arrives = async (t: Tab, name: string, file: Blob) => {
  await expect.poll(async () => !!await t.run((x) => x.sounds.soundFile(name)), { ...wait, timeout: 30_000 }).toBe(true);
  expect((await bytes(await t.run((x) => x.sounds.soundFile(name)))).equals(await bytes(file))).toBe(true);
};

test('a frozen render reaches the other side, and unfreezing releases it when no version needs it', async () => {
  const buffer = new AudioBuffer({ length: 44100, numberOfChannels: 2, sampleRate: 44100 });
  for (let c = 0; c < 2; c++) buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, i) => Math.sin(i / 20) / 4), c);
  const file = encodeWav(buffer, 32);
  await a.run(async (x) => {
    const asset = await x.sounds.storeSound('frozen', 'Guitar (frozen)', buffer);
    edit(a, 'Freeze track', (p) => updateTrack({ ...p, assets: { ...p.assets, [asset.id]: asset } }, names.Guitar!, (t) => (
      { ...t, playback: 'exact', exact: { assetId: asset.id, before: t.exact?.assetId ?? null, of: fingerprint(p, t) } }
    )));
  });
  await arrives(b, 'frozen', file);
  await settled(a, b);
  expect(shared(b).tracks[1]).toMatchObject({ playback: 'exact', exact: { assetId: 'frozen', before: null } });
  expect(shared(b)).toEqual(shared(a));
  const there = await a.run((x) => x.api.read<{ file: string }>(`sounds/${id}/frozen`));
  expect(there?.file).toBeTruthy();

  edit(a, 'Unfreeze track', (p) => thaw(p, (t) => t.id === names.Guitar));
  await settled(a, b);
  expect(shared(a).tracks[1]).toMatchObject({ playback: 'editable', exact: null });
  expect(shared(b)).toEqual(shared(a));
  await expect.poll(async () => a.run((x) => x.api.read(`sounds/${id}/frozen`)), wait).toBeNull();
  // The file goes a moment after the line about it.
  await expect.poll(async () => (await fetch(`http://${DATABASE}/files/${there!.file}.json?ns=${PROJECT}-default-rtdb`, { headers: { authorization: 'Bearer owner' } })).json(), wait).toMatchObject({ gone: true });
}, 60_000);

test('an imported song shares its untouched tracks and rest, so both sides choose the same sound after an edit', async () => {
  const rest = noise(1);
  await a.run(async (x) => {
    x.sounds.keepFile('rest', rest);
    edit(a, 'Keep the imported mix', (p) => ({
      ...p, assets: { ...p.assets, rest: { id: 'rest', name: 'Imported rest', kind: 'audio', ext: 'wav', duration: 1 } },
      exactMix: {
        assetId: 'voice', delay: 0, signature: soundSignature(p), masterVolume: p.masterVolume,
        rest: { assetId: 'rest', mixer: 1, gain: 1, mastered: false, tracks: [] }, untouched: { ...p, exactMix: null },
      },
    }));
  });
  await arrives(b, 'rest', rest);
  await settled(a, b);
  expect(shared(b).exactMix).toEqual(shared(a).exactMix);
  expect(shared(b).exactMix?.untouched).toEqual(shared(a).exactMix?.untouched);
  for (const t of [a, b]) expect(t.run((x) => usableMix(x.store.useStudio.getState().project))?.assetId).toBe('voice');

  edit(b, 'Change the imported song', track('Voice', { volume: 1.23 }));
  await settled(a, b);
  expect(shared(b)).toEqual(shared(a));
  // Neither plays the old whole mix now; both complete their own tracks with the same rest file.
  for (const t of [a, b]) expect(t.run((x) => {
    const p = x.store.useStudio.getState().project;
    return [usableMix(p), restFits(p), p.exactMix?.rest?.assetId, p.exactMix?.untouched?.tracks.length];
  })).toEqual([null, true, 'rest', 3]);
}, 60_000);

test('a new recording reaches the other side by itself, and goes on where it stopped when the line breaks', async () => {
  // Long enough for three parts, also as FLAC.
  const [take, before] = [noise(9), bucket.stored];
  record(a, 'take-1', 12, take);
  await expect.poll(() => bucket.stored, { timeout: 15_000, interval: 1 }).toBeGreaterThan(before);
  a.line.cut();
  const sent = bucket.stored - before;
  await expect.poll(() => room(a)?.line, wait).not.toBe('online');
  a.line.join();
  await arrives(b, 'take-1', take);
  const all = (await a.run((x) => x.files.sounds(id))).find((x) => x.asset === 'take-1')!.bytes;
  expect(all).toBeGreaterThan(2 * PART);
  expect(sent).toBeLessThan(all);
  // Nothing went twice.
  expect(bucket.stored - before).toBe(all);
  await expect.poll(() => room(a)?.line, wait).toBe('online');
}, 60_000);

test('a sound that doesn\'t get through is given up after a few tries, by name, until someone presses "Try again"', async () => {
  for (const t of [a, b]) t.run((x) => { x.room.retry.first = 50; });
  // Lists are asked for with GET too, but without a name.
  const asked = (method: string) => bucket.asked.filter((x) => x.startsWith(method) && x.length > 4).length;
  const line = (t: Tab) => t.run((x) => x.online.lineText(room(t)));
  const said = (t: Tab) => t.run((x) => x.toast.useToasts.getState().toasts.at(-1)?.text);
  /** Nor does anything else that wants the sound ask for it again. */
  const quiet = async (method: string, before: number, name: string) => {
    for (let i = 0; i < 3; i++) { await b.run((x) => x.studio.db.asset(name)); await new Promise((r) => { setTimeout(r, 700); }); }
    expect(asked(method) - before).toBe(4);
  };

  const [first, gets] = [noise(1), asked('GET')];
  bucket.bad = 'changes';
  record(a, 'take-a', 16, first);
  await expect.poll(() => room(b)?.stuck, wait).toEqual([{ id: 'take-a', name: 'take-a', way: 'get', over: true }]);
  await quiet('GET', gets, 'take-a');
  expect([line(b), said(b)]).toEqual(['Sounds missing', '"take-a" couldn\'t be fetched, so it stays silent here.']);
  bucket.bad = null;
  b.run((x) => x.room.tryAgain());
  await arrives(b, 'take-a', first);
  await expect.poll(() => line(b), wait).toBe('Online');

  const [second, puts] = [noise(1), asked('PUT')];
  bucket.bad = 'refuses';
  record(a, 'take-b', 17, second);
  await expect.poll(() => room(a)?.stuck, wait).toEqual([{ id: 'take-b', name: 'take-b', way: 'send', over: true }]);
  await quiet('PUT', puts, 'take-b');
  expect([line(a), said(a)]).toEqual(['Sounds not sent', '"take-b" couldn\'t be sent, so the others don\'t hear it yet.']);
  bucket.bad = null;
  a.run((x) => x.room.tryAgain());
  await arrives(b, 'take-b', second);
  await expect.poll(() => line(a), wait).toBe('Online');
}, 60_000);

test('a sound that nobody has online is named on both sides, and comes by itself once it is there', async () => {
  const line = (t: Tab) => t.run((x) => x.online.lineText(room(t)));
  edit(a, 'Add clip', (p) => addRegion({ ...p, assets: { ...p.assets, ghost: { id: 'ghost', name: 'Ghost', kind: 'audio', ext: 'wav', duration: 1 } } }, names.Voice!, newAudioRegion('ghost', 20, 1, 'Ghost')));
  for (const t of [a, b]) await expect.poll(() => [line(t), room(t)?.stuck], wait).toEqual(['Sounds missing', [{ id: 'ghost', name: 'Ghost', way: 'get', over: false }]]);
  const there = await (await fetch(`http://${DATABASE}/sounds/${id}/guitar.json?ns=${PROJECT}-default-rtdb`, { headers: { authorization: 'Bearer owner' } })).json() as object;
  // Someone began to send it, and then all of it is there.
  await server({ [`sounds/${id}/ghost`]: { ...there, ready: false } });
  await new Promise((r) => { setTimeout(r, 1500); });
  expect([line(a), line(b)]).toEqual(['Sounds missing', 'Sounds missing']);
  await server({ [`sounds/${id}/ghost`]: there });
  for (const t of [a, b]) { await arrives(t, 'ghost', files.get('guitar')!); await expect.poll(() => line(t), wait).toBe('Online'); }
  a.run((x) => { x.store.useStudio.getState().undo(); });
  await settled(a, b);
}, 40_000);

test('with the shared space full the song goes on, and says why a sound doesn\'t', async () => {
  const ref = `http://${DATABASE}/store/used.json?ns=${PROJECT}-default-rtdb`;
  const used = await (await fetch(ref, { headers: { authorization: 'Bearer owner' } })).json() as number;
  // Someone else's file, so that counting again doesn't help either.
  const rest = 9_500_000_000 - used;
  await server({ 'store/used': used + rest, 'files/huge': { key: 'k', by: 'x', bytes: rest, ready: true, in: { x: true } } });
  const [take, before] = [noise(1), bucket.stored];
  record(b, 'take-2', 14, take);
  await expect.poll(() => room(b)?.problem, wait).toContain('The shared space is full (9.5 GB)');
  edit(b, 'Write a note', (p) => ({ ...p, notes: 'Full, but we go on' }));
  // Only the clip waits for its sound; everything else gets through.
  await expect.poll(() => shared(a).notes, wait).toBe('Full, but we go on');
  expect([shared(b), shared(a)].map((p) => p.tracks[0]!.regions.length)).toEqual([5, 4]);
  expect(bucket.stored).toBe(before);
  // Room again. It would look by itself in a few minutes, and does so at once with a new line.
  await server({ 'store/used': used, 'files/huge': null });
  b.line.cut();
  await expect.poll(() => room(b)?.line, wait).not.toBe('online');
  b.line.join();
  await arrives(a, 'take-2', take);
  await expect.poll(() => [room(b)?.line, room(b)?.problem, room(b)?.upload], wait).toEqual(['online', '', null]);
}, 60_000);

test('the owner\'s app saves the song after many edits, and a name that is taken is given up for a new one', async () => {
  await settled(a, b);
  const [from, client, by] = [number(a), crypto.randomUUID(), me(b)!.id];
  // He had it open for a very long time, so there are many versions that saved themselves.
  const old = Array.from({ length: 25 }, () => crypto.randomUUID());
  const project = JSON.stringify(shared(a));
  await server(Object.fromEntries(old.flatMap((key, i) => [[`saves/${id}/list/${key}`, { number: 0, by: me(a)!.id, at: 1000 + i, ...(i ? {} : { name: 'Keep me' }) }], [`saves/${id}/songs/${key}`, project]])));
  // Two hundred edits of Ben's, as his app writes them, only all at once.
  await server({
    [`edits/${id}/last`]: from + 200, [`edits/${id}/clients/${client}`]: { uid: by, n: 200 },
    ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`edits/${id}/list/${from + 1 + i}`, { client, n: i + 1, by, changes: JSON.stringify([{ at: [], set: { notes: `Note ${i}` } }]) }])),
  });
  await expect.poll(() => a.run((x) => x.songs.savedNumber(id)), wait).toBe(from + 200);
  await settled(a, b);
  expect(shared(b).notes).toBe('Note 199');
  // The newest twenty stay, and every one with a name.
  await expect.poll(async () => (await a.run((x) => x.songs.versions(id))).filter((v) => !v.name).length, wait).toBe(20);
  const left = await a.run((x) => x.songs.versions(id));
  expect([left[0]!.base, left.filter((v) => v.name).map((v) => v.name), left.some((v) => v.id === old[24]), left.some((v) => v.id === old[1])]).toEqual([true, ['Keep me'], true, false]);
  expect((await b.run((x) => x.songs.openSong(id))).number).toBe(from + 200);

  const mine = a.run((x) => x.room.liveSong()!.song.kept.client);
  await server({ [`edits/${id}/clients/${mine}`]: { uid: by, n: 9999 } });
  edit(a, 'Write a note', (p) => ({ ...p, notes: 'Under a new name' }));
  await expect.poll(() => shared(b).notes, wait).toBe('Under a new name');
  await settled(a, b);
  expect([number(a), a.run((x) => x.room.liveSong()!.song.kept.client) === mine]).toEqual([from + 201, false]);
}, 40_000);

test('an online version comes back as one edit for everyone, and only the owner deletes one', async () => {
  await b.run((x) => x.song.keepVersion('Before the chorus'));
  const first = (await b.run((x) => x.songs.versions(id))).find((v) => v.name === 'Before the chorus');
  expect(first).toMatchObject({ name: 'Before the chorus', author: me(b)!.id, base: false });
  edit(a, 'Rename song', (p) => ({ ...p, name: 'Too far' }));
  await settled(a, b);
  await a.run((x) => x.room.goBackOnline(first!.id));
  await settled(a, b);
  expect(shared(b).name).toBe('Two of us, again');
  expect(shared(b)).toEqual(shared(a));
  a.run((x) => { x.store.useStudio.getState().undo(); });
  await settled(a, b);
  expect(shared(b).name).toBe('Too far');
  await expect(b.run((x) => x.songs.deleteVersion(id, first!.id))).rejects.toThrow(/permission.denied/i);
  await a.run((x) => x.songs.deleteVersion(id, first!.id));
  expect((await b.run((x) => x.songs.versions(id))).flatMap((v) => v.name ?? [])).toEqual(['Before going back', 'Keep me']);
}, 40_000);

test('a listener can\'t edit, a stranger sees nothing, and whoever is removed is out at once', async () => {
  const strangers = async (t: Tab) => t.run(async (x) => {
    for (const place of ['songs', 'members', 'edits', 'saves', 'messages', 'sounds', 'here']) await expect(x.api.read(`${place}/${id}`), place).rejects.toThrow('This song is private.');
    await expect(x.songs.openSong(id)).rejects.toThrow('This song is private.');
    await expect(x.files.download(id, 'voice')).rejects.toThrow('This song is private.');
    await expect(x.files.upload(id, 'mine', new Blob(['x']))).rejects.toThrow('This song is private.');
    await expect(x.chat.post(id, { id: me(t)!.id, name: 'X' }, 'Hello', crypto.randomUUID())).rejects.toThrow();
    await expect(x.songs.saveVersion(id, { project: newProject('x'), number: 1 }, 'Mine')).rejects.toThrow(/permission.denied/i);
  });
  // Cleo has a verified address, but nobody has invited her.
  await strangers(c);
  await expect(c.run((x) => x.invites.accept({ code: 'guess' }))).rejects.toThrow('no longer valid');

  const code = await invited(a, id, 'listener', cleo);
  await c.run((x) => x.session.refreshMe(me(c)!.id, cleo.email));
  await named(c, cleo);
  await c.run((x) => x.session.answer({ code }));
  await expect.poll(() => room(c)?.line, wait).toBe('online');
  await expect.poll(() => room(c)?.role, wait).toBe('listener');
  const before = shared(a);
  const refusals: [string, string, boolean][] = [];
  c.run((x) => { x.room.refused.show = (reason, mine, listening) => { refusals.push([reason, mine.name, listening]); }; });
  edit(c, 'Rename song', (p) => ({ ...p, name: 'Mine now' }));
  await expect.poll(() => refusals, wait).toEqual([['You can only listen to this song.', 'Mine now', true]]);
  expect([shared(c), shared(a)]).toEqual([before, before]);

  // A link that lets in editors changes nothing for her, and is used up.
  const link = await a.run((x) => x.invites.invite({ song: id }, 'editor'));
  await c.run((x) => x.session.answer({ code: link }));
  await expect(c.run((x) => x.invites.accept({ code: link }))).rejects.toThrow('no longer valid');
  expect((await a.run((x) => x.songs.songPeople(id))).find((x) => x.name === 'Cleo')?.role).toBe('listener');

  // Now she may, and then she may no longer.
  const cleos = me(c)!.id;
  await a.run((x) => x.songs.setRole(id, cleos, 'editor'));
  await expect.poll(() => room(c)?.role, wait).toBe('editor');
  edit(c, 'Write a note', (p) => ({ ...p, notes: 'From Cleo' }));
  await expect.poll(() => shared(a).notes, wait).toBe('From Cleo');
  await settled(a, b, c);
  // An edit is on its way when she may only listen again, and is refused. After that she may again, and what she does counts.
  c.line.hold();
  edit(c, 'Write a note', (p) => ({ ...p, notes: 'Too late' }));
  await expect.poll(() => c.run((x) => x.room.liveSong()!.song.kept.sent), { timeout: 5000, interval: 5 }).not.toBeNull();
  await server({ [`members/${id}/${cleos}/role`]: 'listener' });
  c.line.let();
  await expect.poll(() => refusals.slice(1), wait).toEqual([['You can only listen to this song.', 'Too far', expect.any(Boolean)]]);
  expect([shared(c).notes, shared(a).notes]).toEqual(['From Cleo', 'From Cleo']);
  await a.run((x) => x.songs.setRole(id, cleos, 'editor'));
  await expect.poll(() => room(c)?.role, wait).toBe('editor');
  for (const notes of ['Back again', 'And once more']) {
    edit(c, 'Write a note', (p) => ({ ...p, notes }));
    await expect.poll(() => shared(a).notes, wait).toBe(notes);
  }
  await settled(a, b, c);
  expect(refusals).toHaveLength(2);

  const last = number(a);
  const token = await c.run(async (x) => (await x.api.person()).getIdToken());
  const start = performance.now();
  await a.run((x) => x.songs.removeMember(id, cleos));
  await expect.poll(() => room(c), wait).toBeNull();
  console.log(`From being removed to being out: ${(performance.now() - start).toFixed(0)} ms.`);
  // Hers now, and only here.
  expect(shared(c)).toEqual(shared(a));
  // It is written down a moment after the room is gone.
  await expect.poll(() => c.run((x) => x.keep.keep.links()), wait).toEqual([]);
  await strangers(c);
  // With the very same sign-in as before, straight at the database and at the doorman.
  const direct = await fetch(`http://${DATABASE}/.json?ns=${PROJECT}-default-rtdb&auth=${token}`, { method: 'PATCH', body: JSON.stringify({ [`edits/${id}/last`]: last + 1 }) });
  expect(direct.status).toBe(401);
  const ask = asker((r) => fetch(studio.doorman, { method: 'POST', headers: r.headers, body: r.body, duplex: 'half' } as RequestInit));
  for (const what of [{ do: 'link', song: id, asset: 'voice' }, { do: 'reserve', song: id, asset: 'x', bytes: 1, sha: 'a'.repeat(64), type: '', packed: false }]) expect((await ask(token, what)).status).toBe(403);
  expect(number(a)).toBe(last);
}, 60_000);

test('a link lets in someone who has a pass, someone leaves, and the owner takes the song offline', async () => {
  const d = await at(new Computer(studio));
  await arrive(d, dan);
  const link = await a.run((x) => x.invites.invite({ song: id }, 'editor'));
  await expect(d.run((x) => x.session.answer({ code: link }))).rejects.toThrow('aren\'t invited');
  // Cleo has one from before.
  await c.run((x) => x.session.answer({ code: link }));
  await expect.poll(() => room(c)?.role, wait).toBe('editor');
  await c.run((x) => x.room.endSharing(id, 'editor'));
  expect(room(c)).toBeNull();
  await expect.poll(() => room(a)?.people.map((x) => x.name), wait).toEqual(['Anna', 'Ben']);

  // Someone's own song with the same id inside stays as it is when they open this one.
  const before = shared(a);
  const own = { ...newProject('My own'), id: before.id };
  await d.run((x) => x.studio.db.save(own));
  const code = await invited(a, id, 'listener', dan);
  await named(d, dan);
  await d.run((x) => x.session.answer({ code }));
  await expect.poll(() => room(d)?.line, wait).toBe('online');
  expect(shared(d)).toEqual({ ...before, id: shared(d).id });
  expect(shared(d).id).not.toBe(before.id);
  expect(await d.run((x) => x.studio.db.load(before.id))).toEqual(own);

  await settled(a, b);
  const edits = number(a);
  const down = Object.entries({ Anna: a, Ben: b }).map(([name, t]) => `${name} ${(t.line.down / 1000).toFixed(0)} kB`).join(', ');
  console.log(`${edits - 200} edits, and 200 of the test's own. Sounds: ${bucket.stored} bytes sent, ${bucket.bytes} stored, ${bucket.downloaded} downloaded. Came down the line from the database, in the last tab of each: ${down}.`);
  await a.run((x) => x.room.endSharing(id, 'owner'));
  for (const t of [b, d]) await expect.poll(() => room(t), wait).toBeNull();
  expect(room(a)).toBeNull();
  // Everyone keeps the copy on their computer.
  expect(shared(b)).toEqual({ ...before, id: shared(b).id });
  await expect(b.run((x) => x.songs.openSong(id))).rejects.toThrow('This song is private.');
  expect(await a.run((x) => x.songs.songs())).toEqual([]);
  const { files: gone, store, ...left } = await (await fetch(`http://${DATABASE}/.json?ns=${PROJECT}-default-rtdb`, { headers: { authorization: 'Bearer owner' } })).json() as Record<string, Record<string, any>>;
  expect(JSON.stringify(left)).not.toContain(id);
  // The files wait only for the last links to them to run out, and don't count any more.
  const waiting = Object.values(gone!).filter((x) => x.song === id);
  expect([waiting.length, waiting.every((x) => x.gone), store!.used]).toEqual([8, true, 0]);
}, 60_000);

test('a band shares a song, its chat and its people, and whoever is taken out is out of all of it at once', async () => {
  const band = await a.run((x) => x.bands.makeBand('The Band', null));
  await a.run((x) => x.room.putOnline());
  await expect.poll(() => [room(a)?.line, room(a)?.starting], { ...wait, timeout: 30_000 }).toEqual(['online', false]);
  id = room(a)!.song;
  await a.run((x) => x.bands.moveToBand(id, band));
  await expect(b.run((x) => x.songs.openSong(id))).rejects.toThrow('This song is private.');

  // One comes by username, the other by link. Neither was ever invited to the song.
  await b.run((x) => x.people.describe({ handle: 'ben_oh' }));
  await expect(c.run((x) => x.people.describe({ handle: 'BEN_OH' }))).rejects.toThrow();
  await a.run((x) => x.invites.invite({ band }, 'editor', { handle: 'ben_oh' }));
  await expect.poll(async () => { await b.run((x) => x.session.refreshLists()); return b.run((x) => x.online.useOnline.getState().invites); }, wait).toMatchObject([{ band, title: 'The Band' }]);
  const [waiting] = b.run((x) => x.online.useOnline.getState().invites);
  await b.run((x) => x.session.answer({ id: waiting!.id }));
  const code = await a.run((x) => x.invites.invite({ band }, 'editor'));
  await c.run((x) => x.session.answer({ code }));
  const heard: string[][] = [[], []];
  const crews: string[][] = [[], []];
  const gone = [false, false];
  const stop = [b, c].map((t, i) => t.run((x) => x.bands.watchBand(band, { people: (all) => { crews[i] = all.map((p) => p.name); }, messages: (all) => { heard[i] = all.map((m) => `${m.name}: ${m.text}`); }, gone: () => { gone[i] = true; } })));
  await expect.poll(() => crews, wait).toEqual([['Anna', 'Ben', 'Cleo'], ['Anna', 'Ben', 'Cleo']]);
  await b.run((x) => x.chat.post(band, { id: me(b)!.id, name: 'Ben' }, 'Tuesday at eight', crypto.randomUUID(), 'talk'));
  await expect.poll(() => heard[1], wait).toEqual(['Ben: joined', 'Cleo: joined', 'Ben: Tuesday at eight']);

  for (const t of [b, c]) { await t.run((x) => x.room.openOnline(id)); await expect.poll(() => room(t)?.line, wait).toBe('online'); }
  edit(b, 'Rename track', track('Voice', { name: 'From Ben' }));
  edit(c, 'Rename track', track('Guitar', { name: 'From Cleo' }));
  await settled(a, b, c);
  expect(shared(a).tracks.slice(0, 2).map((t) => t.name)).toEqual(['From Ben', 'From Cleo']);

  await a.run((x) => x.bands.leaveBand(band, me(c)!.id));
  await expect.poll(() => [room(c), gone], wait).toEqual([null, [false, true]]);
  await expect(c.run((x) => x.songs.openSong(id))).rejects.toThrow('This song is private.');
  await expect(c.run((x) => x.chat.post(band, { id: me(c)!.id, name: 'Cleo' }, 'Still here', crypto.randomUUID(), 'talk'))).rejects.toThrow();
  expect(room(b)?.line).toBe('online');

  await a.run((x) => x.bands.deleteBand(band));
  await expect.poll(() => [room(b), gone[0]], wait).toEqual([null, true]);
  for (const end of stop) end();
  edit(a, 'Rename track', track('Voice', { name: 'Hers again' }));
  await settled(a);
  expect(room(a)?.people.map((p) => p.name)).toEqual(['Anna']);
}, 90_000);

test('a published mix can be heard by who has an account here, and a copy outlives the original', async () => {
  const mix = new Blob([noise(2).slice(44)], { type: 'audio/mpeg' });
  const about = { name: 'Out now', text: 'Loud', copy: false };
  const page = await a.run((x) => x.published.publish(id, about, { file: mix, seconds: 2 }));
  expect(await b.run((x) => x.published.listen(page))).toMatchObject({ name: 'Out now', copy: false, mine: false, by: { name: 'Anna' } });
  const before = bucket.downloaded;
  expect((await bytes(await b.run((x) => x.published.mixOf(page)))).equals(await bytes(mix))).toBe(true);
  // One play is one download of the mix and nothing else.
  expect(bucket.downloaded - before).toBe(mix.size);
  await expect(b.run((x) => x.songs.openSong(id))).rejects.toThrow('This song is private.');
  await expect(b.run((x) => x.published.copySong(page))).rejects.toThrow();

  await a.run((x) => x.room.saveForCopies());
  expect(await a.run((x) => x.published.publish(id, { ...about, copy: true }))).toBe(page);
  const original = shared(a);
  const stored = bucket.stored;
  const copy = await b.run((x) => x.published.copySong(page));
  expect(bucket.stored).toBe(stored);
  await a.run((x) => x.room.endSharing(id, 'owner'));
  await expect(b.run((x) => x.published.listen(page))).rejects.toThrow();

  // Someone else's computer, with none of the sounds on it.
  const fresh = await at(new Computer(studio));
  await fresh.run((x) => x.auth.signIn(ben.email, ben.password));
  await expect.poll(() => me(fresh)?.name, wait).toBe('Ben');
  await fresh.run((x) => x.room.openOnline(copy));
  await expect.poll(() => room(fresh)?.role, wait).toBe('owner');
  expect(shared(fresh).tracks).toEqual(original.tracks);
  for (const [asset, file] of files) expect((await bytes(await fresh.run((x) => x.studio.db.asset(asset)))).equals(await bytes(file)), asset).toBe(true);
  expect(await b.run((x) => x.songs.songs())).toMatchObject([{ id: copy, role: 'owner', from: { name: 'Out now', by: 'Anna' } }]);
  await expect(a.run((x) => x.songs.openSong(copy))).rejects.toThrow('This song is private.');
}, 90_000);

test('two imports with different ids join as one song with both changes, without opening either', async () => {
  const key = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const start = async (who: Who, change: Partial<Project['tracks'][number]>) => {
    const tab = await at(new Computer(studio));
    await tab.run((x) => x.auth.signIn(who.email, who.password));
    await expect.poll(() => me(tab)?.name, wait).toBe(who.name);
    const asset = crypto.randomUUID();
    const p: Project = {
      ...addTrack(newProject('In common'), newTrack('audio', 'Voice')),
      assets: { [asset]: { id: asset, name: 'Mix', kind: 'audio', ext: 'wav', duration: 1 } },
      origin: { app: 'bandlab', song: key, importedAt: new Date().toISOString(), revisionId, mixdownAssetId: asset, notes: [] },
    };
    const mine = { ...p, exactMix: { assetId: asset, delay: 0, masterVolume: 1, signature: soundSignature(p), untouched: p }, tracks: [{ ...p.tracks[0]!, ...change }] };
    await tab.run(async (x) => {
      Object.assign(x.queue.pace, { look: 25, wait: 100, idle: 1000, compare: 500 });
      await x.studio.db.save(mine, new Map([[asset, files.get('guitar')!]]));
      x.queue.choice({ told: true });
      x.queue.stir();
    });
    await expect.poll(() => tab.run(async (x) => (await x.keep.keep.links()).some((l) => l.id === p.id && !l.unsent)), wait).toBe(true);
    return tab;
  };
  const first = await start(anna, { volume: 0.4 });
  const second = await start(ben, { pan: 0.3 });
  // Anna's other computer already has her online song open when Ben joins.
  const third = await start(anna, {});
  await reopen(third);
  await settled(third);
  const fourth = await start(ben, {});
  fourth.run((x) => x.queue.choice({ paused: true }));
  const agree = async (t: Tab, other: Tab) => {
    const person = me(other)!.id;
    await expect.poll(() => t.run((x) => x.queue.useQueue.getState().people.map((p) => p.id)), wait).toContain(person);
    await t.run((x) => x.queue.answerMatch(person, true));
  };
  const away = await at(new Computer(studio));
  await away.run((x) => x.auth.signIn(ben.email, ben.password));
  await expect.poll(() => me(away)?.name, wait).toBe(ben.name);
  const privateSong = await second.run(async (x) => (await x.keep.keep.links())[0]!.song);
  await away.run((x) => x.room.openOnline(privateSong));
  await expect.poll(() => room(away)?.line, wait).toBe('online');
  away.line.cut();
  await expect.poll(() => room(away)?.line, wait).not.toBe('online');
  away.run((x) => x.room.say('Private message'));
  edit(away, 'Write offline', (p) => ({ ...p, notes: 'Only here' }));
  await expect.poll(async () => (await kept(away))[0]?.shown.notes, wait).toBe('Only here');
  await agree(first, second);
  const before = bucket.downloaded;
  await agree(second, first);
  const link = (t: Tab) => t.run(async (x) => (await x.keep.keep.links())[0]!);
  const song = (await link(first)).song;
  await expect.poll(async () => (await link(second)).song, wait).toBe(song);
  const copy = (t: Tab) => t.run(async (x) => (await x.songs.songs()).find((s) => s.id === privateSong));
  expect(await copy(second)).toMatchObject({ folded: true, role: 'owner' });
  await second.run((x) => x.queue.answerMatch(me(first)!.id, false));
  fourth.run((x) => x.queue.choice({ paused: false }));
  await expect.poll(async () => (await link(fourth)).song, wait).toBe(song);
  expect(await copy(fourth)).toMatchObject({ folded: true });
  const read = (t: Tab) => t.run((x) => x.songs.openSong(song));
  expect((await read(first)).project.tracks[0]).toMatchObject({ volume: 0.4, pan: 0.3 });
  expect(await read(second)).toEqual(await read(first));
  const devices = [first, second, third, fourth];
  await Promise.all([first, second, fourth].map(reopen));
  await settled(...devices);
  for (const t of devices) expect(shared(t).tracks).toEqual(shared(first).tracks);
  expect(number(first)).toBe(1);
  expect(bucket.downloaded).toBe(before);
  expect((await first.run((x) => x.songs.versions(song))).filter((v) => v.name).map((v) => v.name)).toEqual(["Before Ben's changes were joined"]);
  away.line.join();
  await expect.poll(() => away.run(async (x) => (await x.songs.openSong(privateSong)).project.notes), wait).toBe('Only here');
  await expect.poll(() => room(away)?.messages.at(-1)?.text, wait).toBe('Private message');
  expect(await copy(second)).toMatchObject({ folded: false, name: 'In common (my version)' });
  expect((await read(first)).project.notes).not.toBe('Only here');
  away.kill();
  third.kill();
  fourth.kill();
  first.kill();
  second.kill();
}, 90_000);

test('own sounds follow a person to another computer, and nobody else gets them', async () => {
  const id = crypto.randomUUID(), file = noise(1);
  const list = (t: Tab) => t.run((x) => x.mine.useMine.getState().sounds.map((s) => [s.name, s.pack]));
  await b.run(async (x) => {
    await x.studio.db.saveSound({ id, name: 'Rain', tags: ['roof'], bpm: 90, key: 'Am', duration: 1, ext: 'wav', addedAt: Date.now(), file });
    await x.mine.readMine();
    x.sync.setOn(true);
    await x.sync.syncMine();
  });
  expect(b.run((x) => x.sync.useSync.getState())).toMatchObject({ problem: '', failed: [], online: { sounds: 1 } });
  await a.run(async (x) => { x.sync.setOn(true); await x.sync.syncMine(); });
  expect(list(a)).toEqual([]);

  const other = await at(new Computer(studio));
  await other.run((x) => x.auth.signIn(ben.email, ben.password));
  await expect.poll(() => me(other)?.name, wait).toBe('Ben');
  await other.run(async (x) => { x.sync.setOn(true); await x.sync.syncMine(); });
  expect(list(other)).toEqual([['Rain', 'Your sounds, not on this device yet']]);
  const got = await other.run((x) => x.mine.useMine.getState().sounds[0]!.file());
  expect((await bytes(got)).equals(await bytes(file))).toBe(true);
  await other.run(async (x) => { await x.mine.changeSound(id, { name: 'Tin roof' }); await x.sync.syncMine(); });
  await b.run((x) => x.sync.syncMine());
  expect(list(b)).toEqual([['Tin roof', 'Your sounds']]);
  await b.run(async (x) => { await x.mine.deleteSound(id); await x.sync.syncMine(); });
  await other.run((x) => x.sync.syncMine());
  expect([list(other), await other.run((x) => x.studio.db.sounds())]).toEqual([[], []]);
}, 60_000);
