/** The open song while it is also online: edits, sounds, messages and people going to and fro. */
import { newId } from '../../model/ops.ts';
import type { Id, Project } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { messages, post } from '../../online/chat.ts';
import { goLive, type Live } from '../../online/live.ts';
import { profilesById } from '../../online/profiles.ts';
import { deleteSong, newSong, openSong, publish, removeMember, type Role, saveVersion, songPeople, songs, version } from '../../online/songs.ts';
import { cleanup, download, type OnlineSound, sounds, upload } from '../../online/sounds.ts';
import { diff } from '../../share/changes.ts';
import type { Kept } from '../../share/session.ts';
import { usedAssets } from '../../storage/validate.ts';
import { edit, song } from '../actions.ts';
import { exportSong } from '../exporting.ts';
import { db, syncPlayer, toast, transport, useTransportState } from '../session.ts';
import { openProject, openSaved, saveNow, sharing, useApp } from '../song.ts';
import { keepFile, unsavedSounds } from '../sounds.ts';
import { messageOf, toastError } from '../toast.ts';
import { keep, type Link } from './keep.ts';
import { colorsOf, setRoom, useOnline } from './state.ts';

/** This tab's own place for unsent edits. While it is held, no other tab goes on with what is in it. */
interface Place { slot: string; free(): void }
interface Open {
  link: Link;
  place: Place;
  live: Live;
  /** The server has said, on this connection, that this person may only listen. */
  listening: boolean;
  /** What the server has of the song's sounds, by asset. */
  files: Map<Id, OnlineSound>;
  /** Sounds that are neither here nor there, so nothing should wait for them. */
  lost: Set<Id>;
  over: AbortController;
  off: (() => void)[];
}
let now: Open | null = null;
/** Set just before a song opens, for `opened`. */
let next: { link: Link; state: Kept; place: Place } | null = null;

const my = () => useOnline.getState().me;
const quietly = (e: unknown): void => console.debug('Online:', e);
export const refused = { show: (_reason: string, _mine: Project, _listening: boolean): void => {} };

// --- Opening and closing ---------------------------------------------------------------------

const fresh = (project: Project, number: number, shown = project): Kept => (
  { project, number, shown, client: crypto.randomUUID(), n: 0, sent: null, rounded: shown.bpm !== project.bpm }
);

/** Null: another tab has it. */
function claim(slot: string): Promise<Place | null> {
  // Browsers without locks can't tell. There it is as if this were the only tab.
  if (!navigator.locks) return Promise.resolve({ slot, free() {} });
  return new Promise((resolve, reject) => {
    navigator.locks.request(`openlab-online-${slot}`, { ifAvailable: true }, (got) => {
      if (!got) { resolve(null); return undefined; }
      return new Promise<void>((free) => { resolve({ slot, free }); });
    }).catch(reject);
  });
}
const ownPlace = async (): Promise<Place> => (await claim(crypto.randomUUID()))!;
const dropNext = (): void => { next?.place.free(); next = null; };

const unsent = (s: Kept): boolean => !!s.sent || diff(s.project, s.shown, s.rounded).length > 0;

/**
 * What to begin with, and where to keep it. Unsent edits go on under the client id they were made with, because the
 * server may know some of them already, so only one tab may take them over. Everything else gets a new client id:
 * two tabs with the same one would each take the other's edits for their own.
 */
async function takeOver(id: Id): Promise<{ state: Kept; place: Place } | null> {
  const found: { state: Kept; place: Place | null }[] = [];
  for (const slot of await keep.slots(id)) {
    // First the lock, so that what is read is the last that was written there.
    const place = await claim(slot);
    const state = await keep.state(id, slot);
    if (state) found.push({ state, place }); else place?.free();
  }
  found.sort((a, b) => b.state.number - a.state.number);
  const from = found.find((x) => x.place && unsent(x.state)) ?? found.find((x) => x.place) ?? found[0];
  if (!from) return null;
  for (const { state, place } of found) {
    if (!place || place === from.place) continue;
    // ponytail: unsent edits of a third tab stay where they are until the song is opened again.
    if (!unsent(state)) await keep.drop(id, place.slot);
    place.free();
  }
  const { place, state } = from;
  if (!place) return { place: await ownPlace(), state: fresh(state.project, state.number, { ...state.project, loop: state.shown.loop }) };
  return { place, state: unsent(state) ? state : fresh(state.project, state.number, state.shown) };
}

async function load(id: Id): Promise<Project | null> {
  dropNext();
  const link = (await keep.links()).find((l) => l.id === id);
  if (!link || !(await keep.slots(id)).length) return null;
  const me = my();
  if (me && me.id !== link.person) {
    // Editing someone else's copy here would get lost when they come back to it.
    toast({ text: 'This online song was opened with another account, so this is a copy of it.' });
    return db.duplicate(id);
  }
  // One tab after the other, so that two tabs that come back together each find edits to take over.
  const taken = await (navigator.locks ? navigator.locks.request(`openlab-online-opening ${id}`, () => takeOver(id)) : takeOver(id));
  if (!taken) return null;
  const { state, place } = taken;
  const { renamed, ...rest } = link;
  if (renamed) state.shown = { ...state.shown, name: renamed };
  next = { link: rest, state, place };
  return state.shown;
}

function opened(project: Project): void {
  const from = next;
  next = null;
  if (from?.link.id === project.id) enter(from.link, from.state, from.place);
  else from?.place.free();
}

function enter(link: Link, state: Kept, place: Place): void {
  leaveRoom();
  const { role, messages: old, outbox, seen, song: s } = link;
  useOnline.setState({
    room: { song: s, role, line: 'reconnecting', waiting: 0, people: [], others: new Map(), messages: old, outbox, seen, names: {}, upload: null, starting: false, problem: '' },
  });
  const over = new AbortController();
  const mine = { link, place, listening: false, files: new Map(), lost: new Set(), over, off: [] } as unknown as Open;
  const here = () => now === mine;
  let givingUp: ReturnType<typeof setTimeout> | undefined;
  const lineDown = () => {
    mine.listening = false;
    setRoom({ line: navigator.onLine === false ? 'offline' : 'reconnecting' });
    clearTimeout(givingUp);
    givingUp = setTimeout(() => { if (here()) setRoom({ line: 'offline' }); }, 8000);
    keepSoon();
  };
  const live = mine.live = goLive(s, {
    start: state,
    uploaded: (id) => !!mine.files.get(id)?.ready || mine.lost.has(id),
    listening: () => mine.listening,
    onChange: (change) => useStudio.getState().receive(change),
    onRefused: (reason, had) => refused.show(reason, had, useOnline.getState().room?.role === 'listener'),
    onPeople: (others) => setRoom({ others }),
    onMessage: () => { void talk(mine); },
    onMembers: () => { void meet(mine); },
    onLine: (up) => {
      if (!up) { lineDown(); return; }
      clearTimeout(givingUp);
      setRoom({ line: 'online', waiting: 0 });
      void meet(mine);
      syncSounds();
    },
    onGone: () => {
      void unlink();
      toast({ text: 'You are no longer in this song, or it isn\'t online any more. What you have stays on this computer.', tone: 'error' });
    },
    onError: quietly,
  });
  now = mine;
  lineDown();
  let { assets } = live.song.project;
  mine.off.push(
    useStudio.subscribe((n, o) => {
      if (n.project === o.project || !here() || n.project.id !== link.id) return;
      live.song.edit(n.project);
      keepSoon();
      if (n.project.assets !== assets) { ({ assets } = n.project); syncSounds(); }
    }),
    () => clearTimeout(givingUp),
  );
  const present = setInterval(() => {
    const me = my();
    if (!me?.profile) return;
    const { selection } = useStudio.getState();
    const { playing, recording } = useTransportState.getState();
    live.people.show({
      person: me.id, name: me.profile.name, color: colorsOf(useOnline.getState().room?.people ?? []).get(me.id) ?? '#f2b84b',
      trackId: selection.trackId, regionIds: [...selection.regionIds].slice(0, 100), playhead: transport.position(), playing, recording,
    });
  }, 200);
  mine.off.push(() => clearInterval(present));
  const onHide = () => { if (document.visibilityState === 'hidden') void flush(); };
  if (typeof document === 'object') {
    document.addEventListener('visibilitychange', onHide);
    mine.off.push(() => document.removeEventListener('visibilitychange', onHide));
  }
  // At once, so the song is known as an online one even if the tab closes right away.
  void flush();
}

function leaveRoom(): void {
  const old = now;
  now = null;
  clearTimeout(keeping);
  keepAt = 0;
  old?.over.abort();
  old?.live.close();
  for (const stop of old?.off ?? []) stop();
  old?.place.free();
  useOnline.setState({ room: null, chat: false });
}
/** Another song comes, or none. What wasn't sent stays in the browser. */
async function closing(): Promise<void> {
  await flush();
  leaveRoom();
}
/** From now on it is an ordinary song in this browser. */
async function unlink(): Promise<void> {
  const id = now?.link.id;
  leaveRoom();
  if (id) await keep.remove(id);
}

// --- Keeping what isn't sent -----------------------------------------------------------------

let keeping: ReturnType<typeof setTimeout> | undefined;
let keepAt = 0;
function keepSoon(): void {
  const { room } = useOnline.getState();
  // Before the song's own autosave, which would otherwise be a step ahead of this.
  const wait = room?.line === 'online' ? 800 : 250;
  if (keepAt > Date.now()) return;
  keepAt = Date.now() + wait;
  keeping = setTimeout(() => { keepAt = 0; void flush(); }, wait);
}
async function flush(): Promise<void> {
  clearTimeout(keeping);
  keepAt = 0;
  if (!now) return;
  const { link, live, place } = now;
  const { room } = useOnline.getState();
  if (room) Object.assign(link, { role: room.role, messages: room.messages.slice(-200), outbox: room.outbox, seen: room.seen, name: live.song.project.name });
  if (room && room.line !== 'online') setRoom({ waiting: live.song.waiting });
  await keep.put({ ...link }, place.slot, live.song.kept).catch(console.error);
}

// --- People and messages ---------------------------------------------------------------------

async function meet(o: Open): Promise<void> {
  try {
    const people = await songPeople(o.link.song);
    if (now !== o) return;
    const role = people.find((p) => p.id === my()?.id)?.role;
    if (role) setRoom({ people, role });
  } catch (e) { quietly(e); }
  // When the answer got lost, what was known before counts.
  if (now === o) o.listening = o.live.connected && useOnline.getState().room?.role === 'listener';
}

async function talk(o: Open): Promise<void> {
  const room = () => useOnline.getState().room!;
  try {
    const first = !room().messages.length && !o.link.seen;
    const got = await messages(o.link.song, room().messages.at(-1)?.id ?? 0);
    if (now !== o) return;
    const last = room().messages.at(-1)?.id ?? 0;
    const all = [...room().messages, ...got.filter((m) => m.id > last)];
    const keys = new Set(all.map((m) => m.key));
    // What was said before you came isn't news.
    const seen = first || useOnline.getState().chat ? all.at(-1)?.id ?? 0 : room().seen;
    setRoom({ messages: all, seen, outbox: room().outbox.filter((m) => !keys.has(m.key)) });
    keepSoon();
    const known = new Set([...room().people.map((p) => p.id), ...Object.keys(room().names)]);
    const strangers = [...new Set(all.map((m) => m.author))].filter((id) => !known.has(id));
    if (strangers.length) {
      const names = Object.fromEntries((await profilesById(strangers)).map((p) => [p.id, p.name]));
      if (now === o) setRoom({ names: { ...room().names, ...names } });
    }
    await sendOutbox(o);
  } catch (e) { quietly(e); }
}

let sending = false;
async function sendOutbox(o: Open): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    for (;;) {
      const message = now === o && o.live.connected ? useOnline.getState().room?.outbox[0] : undefined;
      if (!message) return;
      await post(o.link.song, message.text, message.key);
      const got = await messages(o.link.song, useOnline.getState().room?.messages.at(-1)?.id ?? 0);
      if (now !== o) return;
      const { messages: old, outbox } = useOnline.getState().room!;
      const last = old.at(-1)?.id ?? 0;
      setRoom({ messages: [...old, ...got.filter((m) => m.id > last)], outbox: outbox.filter((m) => m.key !== message.key) });
      keepSoon();
    }
  } catch (e) {
    // Said too much in a minute, or the answer got lost. The others wait in line behind it.
    setTimeout(() => { if (now === o) sendOutbox(o).catch(quietly); }, 15_000);
    throw e;
  } finally { sending = false; }
}
/** As long as a message may be. */
export const LONGEST = 2000;
export function say(text: string): void {
  const { room } = useOnline.getState();
  if (!now || !room || !text.trim()) return;
  setRoom({ outbox: [...room.outbox, { key: crypto.randomUUID(), text: text.trim().slice(0, LONGEST), at: new Date().toISOString() }] });
  void flush();
  sendOutbox(now).catch(quietly);
}
export function showChat(chat: boolean): void {
  useOnline.setState({ chat });
  if (chat) markRead();
}
export function markRead(): void {
  const { room } = useOnline.getState();
  const last = room?.messages.at(-1)?.id ?? 0;
  if (room && last > room.seen) { setRoom({ seen: last }); keepSoon(); }
}

// --- Sounds ----------------------------------------------------------------------------------

let stored: ((id: Id) => Promise<Blob | undefined>) | null = null;
const localSound = async (id: Id): Promise<Blob | undefined> => unsavedSounds().get(id) ?? await stored?.(id);
const coming = new Map<Id, Promise<Blob | undefined>>();
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function look(o: Open): Promise<void> {
  const list = await sounds(o.link.song);
  o.files = new Map(list.map((f) => [f.asset, f]));
}

/** A sound someone else added. Whoever needs it, the player first of all, waits here until it has come. */
function fetchSound(id: Id): Promise<Blob | undefined> {
  const o = now;
  if (!o?.live.connected || !Object.hasOwn(song().assets, id)) return Promise.resolve(undefined);
  let job = coming.get(id);
  if (!job) {
    job = (async () => {
      for (let tries = 0; now === o && tries < 5; tries++) {
        try {
          if (!o.files.get(id)?.ready) await look(o);
          const file = o.files.get(id);
          if (!file) return undefined;
          if (file.ready) {
            const blob = await download(file.file);
            if (now !== o) return undefined;
            keepFile(id, blob);
            return blob;
          }
        } catch (e) { quietly(e); }
        await pause(1500);
      }
      return undefined;
    })().finally(() => coming.delete(id));
    coming.set(id, job);
  }
  return job;
}

let syncing = false;
let syncAgain = false;
/** Send what others don't have, and get what isn't here, until both have everything. */
function syncSounds(): void {
  const o = now;
  if (!o?.live.connected) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  syncAgain = false;
  exchange(o).then((done) => done, (e) => { quietly(e); return false; }).then((done) => {
    syncing = false;
    if (now && now !== o) syncSounds();
    else if (now === o && syncAgain) syncSounds();
    else if (now === o && !done) setTimeout(() => { if (now === o) syncSounds(); }, 5000);
  });
}

/** False: try again later. */
async function exchange(o: Open): Promise<boolean> {
  await look(o);
  const project = song();
  const used = usedAssets(project);
  // What the song plays goes first, unused takes after that.
  const assets = Object.keys(project.assets).sort((a, b) => Number(used.has(b)) - Number(used.has(a)));
  const up: { id: Id; file: Blob }[] = [];
  const down: Id[] = [];
  for (const id of assets) {
    const file = await localSound(id);
    const ready = o.files.get(id)?.ready;
    if (file && !ready) up.push({ id, file });
    else if (!file && ready) down.push(id);
    else if (!file && !o.files.has(id)) o.lost.add(id);
    if (now !== o) return true;
  }
  let whole = true;
  const { role } = useOnline.getState().room!;
  if (up.length && role !== 'listener') {
    const total = up.reduce((sum, x) => sum + x.file.size, 0);
    const parts = new Map<Id, number>();
    const tell = () => setRoom({ upload: { done: [...parts.values()].reduce((a, b) => a + b, 0), total }, problem: '' });
    tell();
    const work = async (): Promise<void> => {
      for (let x = up.shift(); x && now === o; x = up.shift()) {
        const { id, file } = x;
        try {
          const f = await upload(o.link.song, id, file, (done, all) => { if (now === o) { parts.set(id, done / all * file.size); tell(); } }, o.over.signal);
          if (now === o) o.files.set(id, { asset: id, file: f, bytes: file.size, ready: true });
        } catch (e) {
          if (now !== o) return;
          quietly(e);
          whole = false;
          if (/no room|too large|unfinished/.test(messageOf(e))) { setRoom({ problem: messageOf(e) }); return; }
        }
        parts.set(id, file.size);
      }
    };
    // Two at a time: each may need a packed copy of the file in memory.
    await Promise.all([work(), work()]);
    if (now === o) setRoom({ upload: null });
    // Parts of uploads that were given up take room until they are deleted.
    cleanup().catch(quietly);
  }
  for (const id of down) {
    if (now !== o) return true;
    if (!await fetchSound(id)) whole = false;
  }
  if (down.length && now === o) { void saveNow(); void syncPlayer(); }
  if (whole && now === o) setRoom({ starting: false });
  return whole;
}

// --- What the screens ask for ----------------------------------------------------------------

/** How much would go online, in bytes. */
export async function sizeOf(project: Project): Promise<number> {
  const files = await Promise.all(Object.keys(project.assets).map(localSound));
  return files.reduce((sum, f) => sum + (f?.size ?? 0), 0);
}

export async function putOnline(): Promise<void> {
  const me = my();
  if (!me || now) return;
  await saveNow();
  const project = song();
  for (const id of usedAssets(project)) {
    if (!await localSound(id)) throw new Error(`The sound "${project.assets[id]?.name ?? id}" is missing, so others couldn't hear the song. Add the file again or remove its clips.`);
  }
  const s = await newSong(project);
  const place = await ownPlace();
  // Another song may have been opened meanwhile; this one is on the list online then.
  if (song().id !== project.id) { place.free(); return; }
  const link: Link = { id: project.id, song: s, person: me.id, name: project.name, role: 'owner', messages: [], outbox: [], seen: 0 };
  enter(link, fresh(project, 0, song()), place);
  setRoom({ starting: true });
}

const busy = (text: string, fraction = 0) => useApp.setState({ busy: { text, fraction } });

/** Open one of my online songs. The first time, everything it plays is brought here, and then it works offline too. */
export async function openOnline(s: string): Promise<void> {
  const me = my();
  if (!me) return;
  if (now?.link.song === s) return;
  const known = (await keep.links()).find((l) => l.song === s && l.person === me.id);
  // It may lie among the deleted songs, with edits that were never sent.
  if (known && (await db.deleted()).songs.some((p) => p.id === known.id)) await db.unbin(known.id);
  if (known && (await db.list()).some((p) => p.id === known.id)) { await openSaved(known.id); return; }
  busy('Opening the song');
  try {
    const [state, list, all] = await Promise.all([openSong(s), sounds(s), songs()]);
    let { project } = state;
    const got = new Map<Id, Blob>();
    const used = usedAssets(project);
    const wanted: OnlineSound[] = [];
    for (const f of list) if (f.ready && used.has(f.asset) && !await localSound(f.asset)) wanted.push(f);
    const total = wanted.reduce((sum, f) => sum + f.bytes, 0);
    let before = 0;
    for (const f of wanted) {
      got.set(f.asset, await download(f.file, (done) => busy('Bringing the sounds here', (before + done) / total)));
      before += f.bytes;
    }
    // Never write over a song that happens to have the same id, such as one opened with another account. Whoever shares a
    // song can put any id in it. On this computer it may just as well have another one.
    if ([...await db.list(), ...(await db.deleted()).songs].some((p) => p.id === project.id)) {
      const old = await db.load(project.id);
      const other = (await keep.links()).some((l) => l.id === project.id && l.song !== s);
      if (other || JSON.stringify({ ...old, loop: null }) !== JSON.stringify({ ...project, loop: null })) project = { ...project, id: newId() };
      else await keep.remove(project.id);
    }
    const role = all.find((x) => x.id === s)?.role ?? 'listener';
    dropNext();
    next = { link: { id: project.id, song: s, person: me.id, name: project.name, role, messages: [], outbox: [], seen: 0 }, state: fresh(project, state.number), place: await ownPlace() };
    await openProject(project, got);
  } finally {
    dropNext();
    useApp.setState({ busy: null });
  }
}

/** The owner takes the song offline for everyone; others only leave it. */
export async function endSharing(s: string, role: Role): Promise<void> {
  if (role === 'owner') await deleteSong(s);
  else {
    const me = my()!.id;
    if ((await songPeople(s)).find((p) => p.id === me)?.in_band) throw new Error('You are in this song because its band is. To leave it, leave the band.');
    await removeMember(s, me);
  }
  if (now?.link.song === s) await unlink();
  else for (const l of await keep.links()) if (l.song === s) await keep.remove(l.id);
}

/** Make the mix, send it, and put it on my profile. */
export async function publishSong(copyable: boolean, tell: (fraction: number) => void, signal: AbortSignal): Promise<void> {
  const o = now!;
  const { blob } = await exportSong(song(), { kind: 'mp3', bits: 24, kbps: 192, range: 'song', normalise: false, fader: 'post' }, signal, (f) => tell(f * 0.7));
  await publish(o.link.song, new Blob([blob], { type: 'audio/mpeg' }), copyable, () => o.live.song.confirmed, (done, total) => tell(0.7 + 0.3 * done / total), signal);
}

export const currentPeople = (): void => { if (now) void meet(now); };

async function keepVersion(title: string): Promise<void> {
  if (now?.live.connected && now.live.song.settled) await saveVersion(now.link.song, now.live.song.confirmed, title.slice(0, 256));
}
/** An older state becomes a new edit, for everyone. */
function goBack(old: Project): void {
  void keepVersion('Before going back').catch(quietly);
  edit('Go back to a version', (p) => ({ ...old, id: p.id, loop: p.loop, assets: { ...old.assets, ...p.assets } }));
  toast({ text: 'The song is back at that version, for everyone. Undo takes this back.' });
}
export const goBackOnline = async (id: string): Promise<void> => goBack(await version(id));

/** Connects this file to the studio. */
export function watchRoom(): void {
  if (stored) return;
  const own = stored = db.asset.bind(db);
  // Everything that reads sounds comes through here: the player, exporting, copying.
  db.asset = async (id) => await own(id) ?? await fetchSound(id);
  // The start screen knows nothing of the shared song. The name in the storage can't tell, because it may simply be older.
  const rename = db.rename.bind(db);
  db.rename = async (id, name) => { await rename(id, name); await keep.rename(id, name); };
  Object.assign(sharing, { load, opened, closing, keepVersion: (title: string) => keepVersion(title).catch(toastError), goBack: (p: Project) => { if (!now) return false; goBack(p); return true; } } satisfies typeof sharing);
}
/** For the tests. */
export const liveSong = () => now?.live;
export const linkedPerson = () => now?.link.person;
