/** The open song while it is also online: edits, sounds, messages and people going to and fro. */
import { hashed, songHash } from '../../import/bandlab/song.ts';
import { isAsImported, loopAt, newId } from '../../model/ops.ts';
import type { Id, Project } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { type Message, post } from '../../online/chat.ts';
import { ask, read, Refused } from '../../online/client.ts';
import { goLive, type Live, MESSAGES } from '../../online/live.ts';
import { deleteSong, dropOldVersions, newSong, openSong, removeMember, type Role, saveVersion, type SongPerson, songs, version } from '../../online/songs.ts';
import { download, dropSound, type OnlineSound, sounds, upload } from '../../online/sounds.ts';
import { diff } from '../../share/changes.ts';
import type { Kept } from '../../share/session.ts';
import { type Original, whileClosed } from '../../storage/db.ts';
import { usedAssets } from '../../storage/validate.ts';
import { edit, song } from '../actions.ts';
import { db, syncPlayer, toast, transport, useTransportState } from '../session.ts';
import { keepSong, onlyHere, openProject, openSaved, saveNow, sharing, useApp } from '../song.ts';
import { keepFile, unsavedSounds } from '../sounds.ts';
import { during, messageOf, toastError } from '../toast.ts';
import { choiceOf, choose, keep, type Link, type Outgoing } from './keep.ts';
import { colorsOf, type Me, setRoom, type Stuck, stuckText, useOnline } from './state.ts';

/** This tab's own place for unsent edits. While it is held, no other tab goes on with what is in it. */
interface Place { slot: string; free(): void }
interface Open {
  link: Link;
  place: Place;
  live: Live;
  /** The server has said, on this connection, that this person may only listen. */
  listening: boolean;
  /** What the server said last about messages. */
  heard: Message[];
  /** What the server has of the song's sounds, by asset. */
  files: Map<Id, OnlineSound>;
  /** Sounds that are neither here nor there, so nothing should wait for them. */
  lost: Set<Id>;
  /** Sounds the song let go of here, to release once the server has that edit too. */
  gone: Set<Id>;
  /** Sounds that didn't get through: how often in a row, when it may be tried again, and how much of it was there. */
  tried: Map<Id, { times: number; next: number; there: number }>;
  over: AbortController;
  off: (() => void)[];
  /** Messages are being sent. */
  sending: boolean;
  /** Mine that is on its way. The library shows it at once, but it hasn't been said before the server has it. */
  posting: string;
}
let now: Open | null = null;
/** Set just before a song opens, for `opened`. */
let next: { link: Link; state: Kept; place: Place; outbox: Outgoing[] } | null = null;

const my = () => useOnline.getState().me;
const quietly = (e: unknown): void => console.debug('Online:', e);
export const refused = { show: (_reason: string, _mine: Project, _listening: boolean): void => {} };

// --- Opening and closing ---------------------------------------------------------------------

export const fresh = (project: Project, number: number, shown = project): Kept => (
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

/** Every sound a song names in a way that could get it played or sent, whether or not it is on its list. */
function named(p: Project): Set<Id> {
  const ids = usedAssets(p);
  for (const [id, { takeAt, cleaned }] of Object.entries(p.assets)) {
    if (takeAt !== undefined) ids.add(id);
    if (cleaned) ids.add(cleaned.assetId);
  }
  return ids;
}
/** Notes whose the sounds are that this song names for the first time; see `brought` in `Link`. */
export function note(brought: Map<Id, boolean>, project: Project, own: boolean): void {
  for (const id of named(project)) if (!brought.has(id)) brought.set(id, own);
}
/** The song without sounds that nothing in it needs, such as those of deleted clips: others shouldn't even learn that they are there. */
export function onlyNeeded(p: Project): Project {
  // BandLab's mix is only compared with, and only here. Without its entry it would be deleted from this browser.
  const kept = new Set<Id | null | undefined>([...soundsOf(p), ...usedAssets(p), p.origin?.mixdownAssetId]);
  const pick = (assets: Project['assets']) => (Object.keys(assets).every((id) => kept.has(id)) ? assets : Object.fromEntries(Object.entries(assets).filter(([id]) => kept.has(id))));
  const assets = pick(p.assets);
  const mix = p.exactMix;
  // The song as it came gets the same list, because `isAsImported` compares the two.
  const old = mix?.untouched && pick(mix.untouched.assets);
  if (assets === p.assets && old === mix?.untouched?.assets) return p;
  return { ...p, assets, ...(mix?.untouched && old && { exactMix: { ...mix, untouched: { ...mix.untouched, assets: old } } }) };
}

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
  if (!place) return { place: await ownPlace(), state: fresh(state.project, state.number, { ...state.project, loop: loopAt(state.shown, state.project.bpm) }) };
  return { place, state: unsent(state) ? state : fresh(state.project, state.number, state.shown) };
}

export async function finishJoin(link: Link, signal?: AbortSignal): Promise<Link> {
  if (link.retire) {
    const { next, state, ...request } = link.retire;
    const old = link.song;
    const { kept } = await ask<{ kept?: boolean }>('retire', {
      ...request, song: old, to: next.song, client: next.install!.version,
    }, { as: link.person, signal }).catch((e: unknown) => {
      // Access may have ended since the edit. Opening offline must also leave the old song usable.
      if (!signal || (e instanceof Refused && e.status === 403)) return { kept: true };
      throw e;
    });
    if (kept) {
      delete link.retire;
      await keep.put(link);
      const name = (await db.load(link.id)).name;
      link.renamed = `${name} (my version)`;
      await db.rename(link.id, link.renamed, true);
      return link;
    }
    await keep.replace(next, state);
    useOnline.setState((s) => s.me?.id === link.person && s.songs ? { songs: s.songs.filter((x) => x.id !== old) } : {});
    link = next;
  }
  if (link.install) {
    const { slot, version, files } = link.install;
    const state = await keep.state(link.id, slot);
    if (!state) throw new Error('The shared song was not saved here.');
    await db.installJoined(state.project, version, files);
    delete link.install;
    await keep.put(link);
  }
  return link;
}

async function load(id: Id): Promise<Project | null> {
  dropNext();
  let link = (await keep.links()).find((l) => l.id === id);
  if (!link || !(await keep.slots(id)).length) return null;
  const me = my();
  if (link.install || link.retire) {
    const finish = async () => {
      const latest = (await keep.links()).find((l) => l.id === id)!;
      return latest.retire && me && me.id !== latest.person ? latest : finishJoin(latest);
    };
    link = navigator.locks ? await navigator.locks.request(`openlab-online-opening ${id}`, finish) : await finish();
  }
  if (me && me.id !== link.person) {
    // Editing someone else's copy here would get lost when they come back to it.
    toast({ text: 'This online song was opened with another account, so this is a copy of it.' });
    const copy = await db.duplicate(id);
    await db.belong([copy.id], '');
    return copy;
  }
  // One tab after the other, so that two tabs that come back together each find edits to take over.
  const taken = await (navigator.locks ? navigator.locks.request(`openlab-online-opening ${id}`, () => takeOver(id)) : takeOver(id));
  if (!taken) return null;
  const { place } = taken;
  let { state } = taken;
  const { renamed, unopened, queued, ...rest } = link;
  // Whatever was changed here since it went online is an edit now, like any other.
  if (unopened) state = fresh(state.project, state.number, onlyNeeded(await db.load(id).catch(() => state.shown)));
  // Online since before that was kept: what the song plays as this browser last had it. It can't tell any more who brought it.
  rest.brought ??= new Map(soundsOf(state.shown).map((sound) => [sound, true]));
  if (renamed) state.shown = { ...state.shown, name: renamed };
  next = { link: rest, state, place, outbox: await keep.outbox(id) };
  return state.shown;
}

function opened(project: Project): void {
  const from = next;
  next = null;
  if (from?.link.id === project.id) enter(from.link, from.state, from.place, from.outbox);
  else from?.place.free();
}

function enter(link: Link, state: Kept, place: Place, outbox: Outgoing[] = []): void {
  leaveRoom();
  const { role, messages: old, seen, song: s } = link;
  const brought = link.brought ??= new Map();
  // What the server has and isn't known to be from here came from others. What goes beyond that was changed here.
  note(brought, state.project, false);
  note(brought, state.shown, true);
  // From here on its sounds are sent by the open song. Whoever was at it, in any tab, hears of that and stops.
  navigator.locks?.request(sendingLock(s), { steal: true }, () => {}).catch(quietly);
  useOnline.setState({
    room: { song: s, role, line: 'reconnecting', waiting: 0, people: [], others: new Map(), messages: old, outbox, seen, upload: null, starting: false, problem: '', stuck: [] },
  });
  const over = new AbortController();
  const mine = { link, place, listening: false, heard: [], files: new Map(), lost: new Set(), gone: new Set(), tried: new Map(), over, off: [], sending: false, posting: '' } as unknown as Open;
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
    onChange: (change) => {
      useStudio.getState().receive((p) => {
        const next = change(p);
        // In every undo step too: a clip that others put on a track that was deleted here comes back with that track.
        if (next !== p) { const before = named(p); for (const id of named(next)) if (!before.has(id) && !brought.has(id)) brought.set(id, false); }
        return next;
      });
      if (mine.gone.size) syncSounds();
    },
    onRefused: (reason, had) => refused.show(reason, had, useOnline.getState().room?.role === 'listener'),
    onPeople: (others) => setRoom({ others }),
    lastMessage: () => useOnline.getState().room?.messages.at(-1)?.at ?? 0,
    onMessages: (list) => { mine.heard = list; talk(mine); },
    onMembers: (people) => meet(mine, people),
    onLine: (up) => {
      if (!up) { lineDown(); return; }
      clearTimeout(givingUp);
      setRoom({ line: 'online', waiting: 0 });
      if (role === 'owner') read(`songs/${s}/retiring`).then(async (mark) => {
        if (mark && here()) await ask('retire', { song: s, resume: true }, { as: link.person });
      }).catch(quietly);
      sendOutbox(mine).catch(quietly);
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
      // What others changed was noted before it got here, so whatever is new now was brought by this person.
      note(brought, n.project, true);
      live.song.edit(n.project);
      keepSoon();
      if (n.project.assets !== assets) {
        for (const id of Object.keys(assets)) {
          // Only what can be sent again from here, or undo would bring back a clip that others can't hear.
          if (!Object.hasOwn(n.project.assets, id) && brought.get(id)) mine.gone.add(id);
        }
        ({ assets } = n.project);
        syncSounds();
      }
    }),
    () => clearTimeout(givingUp),
  );
  const present = setInterval(() => {
    const me = my();
    if (!me?.name) return;
    const { selection } = useStudio.getState();
    const { playing, recording } = useTransportState.getState();
    live.people.show({
      person: me.id, name: me.name, color: colorsOf(useOnline.getState().room?.people ?? []).get(me.id) ?? '#f2b84b',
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
/** From now on it is an ordinary song in this browser. */
async function unlink(): Promise<void> {
  const id = now?.link.id;
  leaveRoom();
  if (!id) return;
  // Begun right now, so that no other tab's work is saved over in between.
  const alone = onlyHere();
  await db.belong([id], '');
  await keep.remove(id);
  await alone;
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
  if (room) Object.assign(link, { role: room.role, messages: room.messages.slice(-200), seen: room.seen, name: live.song.project.name });
  if (room && room.line !== 'online') setRoom({ waiting: live.song.waiting });
  await keep.put({ ...link }, place.slot, live.song.kept).catch(console.error);
}

// --- People and messages ---------------------------------------------------------------------

function meet(o: Open, people: SongPerson[]): void {
  if (now !== o) return;
  const role = people.find((p) => p.id === my()?.id)?.role;
  if (role) setRoom({ people, role });
  o.listening = role === 'listener';
}

function talk(o: Open): void {
  const { room, chat } = useOnline.getState();
  if (now !== o || !room) return;
  const known = new Set(room.messages.map((m) => m.key));
  const news = o.heard.filter((m) => !known.has(m.key) && m.key !== o.posting);
  if (!news.length) return;
  const all = [...room.messages, ...news].sort((a, b) => a.at - b.at).slice(-MESSAGES);
  const keys = new Set(all.map((m) => m.key));
  // What was said before you came isn't news.
  const seen = chat || (!room.messages.length && !o.link.seen) ? all.at(-1)!.at : room.seen;
  setRoom({ messages: all, seen });
  for (const m of room.outbox) if (keys.has(m.key)) said(o, m.key);
  keepSoon();
}

/** Another tab may have sent it. */
function said(o: Open, key: string): void {
  setRoom({ outbox: useOnline.getState().room!.outbox.filter((m) => m.key !== key) });
  keep.said(o.link.id, key).catch(quietly);
}
async function sendOutbox(o: Open): Promise<void> {
  if (o.sending) return;
  o.sending = true;
  try {
    for (;;) {
      const { room } = useOnline.getState();
      const message = now === o && o.live.connected ? room?.outbox[0] : undefined;
      if (!message) return;
      const me = my()!;
      o.posting = message.key;
      try { await post(o.link.song, { id: me.id, name: room?.people.find((p) => p.id === me.id)?.name ?? me.name ?? '' }, message.text, message.key); } finally { o.posting = ''; }
      if (now !== o) return;
      talk(o);
      said(o, message.key);
    }
  } catch (e) {
    // The answer got lost. The others wait in line behind it.
    setTimeout(() => { if (now === o) sendOutbox(o).catch(quietly); }, 15_000);
    throw e;
  } finally { o.sending = false; }
}
/** As long as a message may be. */
export const LONGEST = 2000;
export function say(text: string): void {
  const { room } = useOnline.getState();
  if (!now || !room || !text.trim()) return;
  const message = { key: crypto.randomUUID(), text: text.trim().slice(0, LONGEST), at: new Date().toISOString() };
  setRoom({ outbox: [...room.outbox, message] });
  keep.say(now.link.id, message).catch(console.error);
  sendOutbox(now).catch(quietly);
}
export function showChat(chat: boolean): void {
  useOnline.setState({ chat });
  if (chat) markRead();
}
export function markRead(): void {
  const { room } = useOnline.getState();
  const last = room?.messages.at(-1)?.at ?? 0;
  if (room && last > room.seen) { setRoom({ seen: last }); keepSoon(); }
}

// --- Sounds ----------------------------------------------------------------------------------

let stored: ((id: Id) => Promise<Blob | undefined>) | null = null;
export const localSound = async (id: Id): Promise<Blob | undefined> => unsavedSounds().get(id) ?? await stored?.(id);
const coming = new Map<Id, Promise<Blob | undefined>>();
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function look(o: Open): Promise<void> {
  const list = await sounds(o.link.song);
  o.files = new Map(list.map((f) => [f.asset, f]));
}

/**
 * A sound that doesn't get through is tried again after longer and longer, and then given up: each time costs from what
 * may be downloaded in a day. One that nobody has online yet costs nothing, so it is looked for once a minute. Tests set
 * the first wait shorter.
 */
export const retry = { first: 5000, times: 4 };
const waits = (o: Open, id: Id): number => { const t = o.tried.get(id); return !t ? 0 : t.times >= retry.times ? Infinity : Math.max(0, t.next - Date.now()); };
const stuckOf = (id: Id, way: Stuck['way'], over: boolean): Stuck => ({ id, way, name: song().assets[id]?.name ?? 'A sound', over });
let forgetToast = () => {};
function failed(o: Open, id: Id, way: Stuck['way'], e: unknown, there = 0): void {
  quietly(e);
  // When it was the line, it goes on once that is back.
  if (now !== o || !o.live.connected) return;
  const other = /Someone else is sending/.test(messageOf(e));
  const old = o.tried.get(id);
  // More of it got there than the last time, so it isn't stuck.
  const times = other ? 0 : /too large/.test(messageOf(e)) ? retry.times : old && there <= old.there ? old.times + 1 : 1;
  o.tried.set(id, { times, next: Date.now() + (other ? 30_000 : retry.first * 4 ** (times - 1)), there });
  const stuck = [...useOnline.getState().room!.stuck.filter((x) => x.id !== id), stuckOf(id, way, times >= retry.times)];
  setRoom({ stuck });
  if (times < retry.times) return;
  forgetToast();
  forgetToast = toast({ text: stuckText(stuck.filter((x) => x.over)), tone: 'error', actions: [{ label: 'Try again', run: tryAgain }] });
}
function through(o: Open, id: Id): void {
  o.tried.delete(id);
  setRoom({ stuck: useOnline.getState().room!.stuck.filter((x) => x.id !== id) });
}
export function tryAgain(): void {
  now?.tried.clear();
  setRoom({ stuck: [], problem: '' });
  syncSounds();
}

/** A sound someone else added. Whoever needs it, the player first of all, waits here until it has come. */
function fetchSound(id: Id): Promise<Blob | undefined> {
  const o = now;
  if (!o?.live.connected || !Object.hasOwn(song().assets, id)) return Promise.resolve(undefined);
  let job = coming.get(id);
  if (!job) {
    job = (async () => {
      // Someone may still be sending it.
      for (let tries = 0; now === o && tries < 5; tries++) {
        if (waits(o, id)) return undefined;
        try {
          if (!o.files.get(id)?.ready) await look(o);
        } catch (e) { quietly(e); }
        const file = o.files.get(id);
        if (!file) break;
        if (file.ready) {
          try {
            const blob = await download(o.link.song, id);
            if (now !== o) return undefined;
            keepFile(id, blob);
            through(o, id);
            return blob;
          } catch (e) { failed(o, id, 'get', e); return undefined; }
        }
        await pause(1500);
      }
      // A clip may have come back whose sound nobody has online. That is found out and said there.
      if (now === o && !useOnline.getState().room!.stuck.some((x) => x.id === id)) syncSounds();
      return undefined;
    })().finally(() => coming.delete(id));
    coming.set(id, job);
  }
  return job;
}

let syncing = false;
let syncAgain = false;
let syncLater: ReturnType<typeof setTimeout> | undefined;
/** Send what others don't have, and get what isn't here, until both have everything. */
function syncSounds(): void {
  const o = now;
  if (!o?.live.connected) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  syncAgain = false;
  clearTimeout(syncLater);
  exchange(o).catch((e) => { quietly(e); return 15_000; }).then((wait) => {
    syncing = false;
    if (now && (now !== o || syncAgain)) syncSounds();
    else if (now && wait < Infinity) syncLater = setTimeout(() => { if (now === o) syncSounds(); }, wait);
  });
}

/** Held by whoever sends the sounds of a song that isn't open. */
export const sendingLock = (s: string): string => `openlab-online-sending ${s}`;
/** What of a song's sounds goes online. What the song plays goes first, unused takes after that. */
export function soundsOf(project: Project): Id[] {
  const used = usedAssets(project);
  // Used sounds, takes, and originals kept behind denoised clips. Dropped frozen renders stay in `assets` on other tabs, so don't send or fetch them.
  const kept = new Set(used);
  for (const [id, asset] of Object.entries(project.assets)) {
    if (asset.takeAt !== undefined) kept.add(id);
    if (used.has(id) && asset.cleaned) kept.add(asset.cleaned.assetId);
  }
  return Object.keys(project.assets).filter((id) => kept.has(id)).sort((a, b) => Number(used.has(b)) - Number(used.has(a)));
}

/** Returns after how many ms there is something to try again; Infinity: nothing. */
async function exchange(o: Open): Promise<number> {
  await look(o);
  const project = song();
  const used = usedAssets(project);
  const assets = soundsOf(project);
  const { role } = useOnline.getState().room!;
  const missing: { id: Id; file?: Blob }[] = [];
  /** Neither here nor online, or not all of it. */
  const absent: Id[] = [];
  for (const id of assets) {
    const file = await localSound(id);
    if (now !== o) return Infinity;
    const ready = o.files.get(id)?.ready;
    const own = !!o.link.brought?.get(id);
    if (file ? !ready && own && role !== 'listener' : ready) missing.push({ id, file });
    // It plays here, but it isn't this person's to send, so no edit waits for it.
    else if (file && !own) o.lost.add(id);
    else if (!file) {
      if (!o.files.has(id)) o.lost.add(id);
      // An old take that no clip plays isn't missed.
      if (used.has(id)) absent.push(id);
    }
  }
  // What someone put right meanwhile, or took out of the song, isn't stuck any more.
  const open = new Set([...missing.map((x) => x.id), ...absent]);
  const stuck = useOnline.getState().room!.stuck.filter((x) => open.has(x.id));
  setRoom({ stuck: [...stuck, ...absent.filter((id) => !stuck.some((x) => x.id === id)).map((id) => stuckOf(id, 'get', false))] });
  const may = missing.filter((x) => !waits(o, x.id));
  const up = may.flatMap(({ id, file }) => (file ? [{ id, file }] : []));
  let full = false;
  if (up.length) {
    const total = up.reduce((sum, x) => sum + x.file.size, 0);
    const parts = new Map<Id, number>();
    const tell = () => setRoom({ upload: { done: [...parts.values()].reduce((a, b) => a + b, 0), total }, problem: '' });
    tell();
    const work = async (): Promise<void> => {
      for (let x = up.shift(); x && now === o && !full; x = up.shift()) {
        const { id, file } = x;
        let there = 0;
        try {
          await upload(o.link.song, id, file, (done, all, before) => { there = before; if (now === o) { parts.set(id, done / all * file.size); tell(); } }, o.over.signal);
          if (now !== o) return;
          o.files.set(id, { asset: id, bytes: file.size, ready: true });
          through(o, id);
        } catch (e) {
          if (now !== o) return;
          // Or too much of this person's broke off. Neither changes in a moment.
          if (/shared space is full/.test(messageOf(e)) || (e instanceof Refused && e.status === 429)) { full = true; setRoom({ problem: messageOf(e) }); return; }
          failed(o, id, 'send', e, there);
        }
        parts.set(id, file.size);
      }
    };
    // Two at a time: each may need a packed copy of the file in memory.
    await Promise.all([work(), work()]);
    if (now === o) setRoom({ upload: null });
  }
  const down = may.filter((x) => !x.file);
  for (const { id } of down) {
    if (now !== o) return Infinity;
    await fetchSound(id);
  }
  if (now !== o) return Infinity;
  if (down.length) { void saveNow(); void syncPlayer(); }
  if (role === 'owner' && o.gone.size && o.live.song.settled) {
    const usedNow = usedAssets(song());
    const gone = [...o.gone].filter((id) => !usedNow.has(id) && o.files.has(id));
    for (const id of o.gone) if (!gone.includes(id)) o.gone.delete(id);
    if (gone.length) {
      // A fresh base is what lets the doorman know that no edit since it uses the sound again.
      await saveVersion(o.link.song, o.live.song.confirmed);
      if (now !== o) return Infinity;
      await dropOldVersions(o.link.song);
      for (const id of gone) {
        if (now !== o) return Infinity;
        const { dropped } = await dropSound(o.link.song, id);
        o.gone.delete(id);
        if (dropped) o.files.delete(id);
      }
    }
  }
  const left = missing.filter((x) => (x.file ? !o.files.get(x.id)?.ready : !unsavedSounds().has(x.id)));
  if (!left.length) setRoom({ starting: false });
  // When the shared space is full, it won't have changed in a moment. What only the line stopped is tried when that is back.
  return Math.min(full ? 300_000 : Infinity, absent.length ? retry.first * 12 : Infinity, ...left.filter((x) => o.tried.has(x.id)).map((x) => waits(o, x.id)));
}

// --- What the screens ask for ----------------------------------------------------------------

/** How much would go online, in bytes. */
export async function sizeOf(project: Project): Promise<number> {
  const files = await Promise.all(Object.keys(project.assets).map(localSound));
  return files.reduce((sum, f) => sum + (f?.size ?? 0), 0);
}

/** Which song of BandLab's it is, the same on every computer. Songs from before the import kept that have it in their original. */
async function bandlabSong({ id, origin }: Project, original?: Original): Promise<string | undefined> {
  if (!origin) return undefined;
  return origin.song ?? (original && await songHash(JSON.parse(await original.revision.text()))) ?? hashed(origin.revisionId || id);
}
/** Whether nothing would be lost if what is online took the place of this one: nobody changed it here, and it isn't a newer one from BandLab. */
async function canGo(project: Project, there: Project, original?: Original): Promise<boolean> {
  if (Date.parse(project.origin?.modifiedAt ?? '') > Date.parse(there.origin?.modifiedAt ?? '')) return false;
  return isAsImported(project) || (!!original && await db.standing(original) === 'free');
}

/**
 * Puts a song online without its sounds and remembers that here, under `slot`. One at a time, so that a song that goes up
 * by itself and by hand at once isn't there twice. A song from BandLab that is online from another computer isn't put there
 * again: this one becomes that one, or stays a song of its own when it was changed here. By itself that is only written down
 * while no tab has the song open, or one tab would go on with it as a song that is only here. `there`: it was online before.
 * Null: nothing was done, because it already belongs to one online or stays here.
 */
export function begin(all: Project, me: Pick<Me, 'id'>, slot: string, byHand: boolean): Promise<{ link: Link; there: boolean } | null> {
  const project = onlyNeeded(all);
  const { id } = project;
  const put = async (song: string, more: Partial<Link>, state: Kept, there: boolean) => {
    const link: Link = { id, song, person: me.id, name: project.name, role: 'owner', messages: [], seen: 0, brought: new Map(soundsOf(project).map((sound) => [sound, true])), ...more };
    await keep.put(link, slot, state);
    return { link, there };
  };
  const mine = { unsent: true, unopened: true, ...(!byHand && { queued: true }) };
  const closed = <T>(work: () => Promise<T>): Promise<T> => (byHand ? work() : whileClosed(id, work));
  const once = async () => {
    if ((await keep.links()).some((l) => l.id === id) && (await keep.slots(id)).length) return null;
    const [list, originals] = await Promise.all([db.list(), db.originals()]);
    const here = list.find((p) => p.id === id);
    if (!here && !byHand) throw new Error('The song was deleted.');
    const original = originals.find((o) => o.project === id);
    // Those from before copies were marked are known by the original that belongs to another song.
    const copy = here?.copy || (!original && !!project.origin && originals.some((o) => o.revisionId === project.origin!.revisionId && list.some((p) => p.id === o.project)));
    if (copy && !byHand) { await db.belong([id], ''); return null; }
    const key = copy ? undefined : await bandlabSong(project, original);
    const begun = choiceOf(me.id).making === id;
    if (key) choose(me.id, { making: id });
    const asNew = async () => put((await newSong(project, me.id)).song, mine, fresh(project, 0), false);
    let made: Awaited<ReturnType<typeof newSong>>;
    try { made = await newSong(project, me.id, key, begun); } catch (e) {
      // It is still being taken offline.
      if (key && byHand && e instanceof Refused && e.status === 503) return asNew();
      throw e;
    }
    if (!made.there) {
      try { return await closed(() => put(made.song, mine, fresh(project, 0), false)); } catch (e) {
        // It was opened meanwhile. Its turn comes again when it is closed. Should this fail, the same key finds it then.
        if (!(await keep.links()).some((l) => l.song === made.song)) await deleteSong(made.song, me.id).catch(quietly);
        throw e;
      }
    }

    const at = await openSong(made.song);
    // Put there from here, but the answer got lost. What was changed since then becomes edits.
    if (at.number === 0 && at.project.id === id) return closed(() => put(made.song, mine, fresh(at.project, 0), true));
    const taken = (await keep.links()).some((l) => l.song === made.song && l.id !== id);
    const became = !taken && await closed(async () => (
      await canGo(song().id === id ? song() : await db.load(id), at.project, original) && put(made.song, { name: at.project.name }, fresh({ ...at.project, id }, at.number), true)
    ));
    if (became) return became;
    if (byHand) return asNew();
    await db.belong([id], '');
    return null;
  };
  return navigator.locks ? navigator.locks.request(`openlab-online-beginning ${project.id}`, once) : once();
}

/** Until it is decided, no other tab gets the song: it would go on with it as one that is only here. */
export const putOnline = (): Promise<void> => during(goOnline);
async function goOnline(): Promise<void> {
  const me = my();
  if (!me || now) return;
  await saveNow();
  const project = onlyNeeded(song());
  keepSong(project.id);
  for (const id of usedAssets(project)) {
    if (!await localSound(id)) throw new Error(`The sound "${project.assets[id]?.name ?? id}" is missing, so others couldn't hear the song. Add the file again or remove its clips.`);
  }
  const place = await ownPlace();
  const made = await begin(project, me, place.slot, true).catch((e: unknown) => { place.free(); throw e; });
  // Another song may have been opened meanwhile; this one is on the list online then.
  if (!made || made.there || song().id !== project.id) {
    place.free();
    // It went online by itself just before, or from another computer.
    if ((!made || made.there) && song().id === project.id) await openSaved(project.id);
    return;
  }
  // Every undo step keeps what it needs itself, so undo still brings a deleted clip back, and only then its sound is sent.
  useStudio.getState().receive(onlyNeeded);
  enter({ ...made.link, unopened: undefined }, fresh(project, 0, song()), place);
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
      // One bad sound mustn't keep the whole song shut. Once it is open, it is tried again, and named if that doesn't help.
      try { got.set(f.asset, await download(s, f.asset, (done) => busy('Bringing the sounds here', (before + done) / total))); } catch (e) { quietly(e); }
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
    next = { link: { id: project.id, song: s, person: me.id, name: project.name, role, messages: [], seen: 0, brought: new Map() }, state: fresh(project, state.number), place: await ownPlace(), outbox: [] };
    await openProject(project, got);
  } finally {
    dropNext();
    useApp.setState({ busy: null });
  }
}

/** The owner takes the song offline for everyone; others only leave it. */
export async function endSharing(s: string, role: Role): Promise<void> {
  if (role === 'owner') await deleteSong(s); else await removeMember(s, my()!.id);
  if (now?.link.song === s) await unlink();
  else for (const l of await keep.links()) if (l.song === s) { await db.belong([l.id], ''); await keep.remove(l.id); }
}

/** Their account is gone, so the songs that were online with it are ordinary ones in this browser. */
export async function unlinkAll(who: string): Promise<void> {
  if (now?.link.person === who) await unlink();
  for (const l of await keep.links()) if (l.person === who) await keep.remove(l.id);
}

async function keepVersion(title: string): Promise<void> {
  if (now?.live.connected && now.live.song.settled) await saveVersion(now.link.song, now.live.song.confirmed, title.slice(0, 256));
}
/** The song as everyone has it, saved for those who open a copy of what is published. */
export async function saveForCopies(): Promise<void> {
  if (!now?.live.connected || !now.live.song.settled) throw new Error('Your last changes aren\'t online yet. Wait a moment and try again.');
  const { song: s } = now.link;
  await saveVersion(s, now.live.song.confirmed);
  await dropOldVersions(s);
}
/** An older state becomes a new edit, for everyone. */
function goBack(old: Project): void {
  void keepVersion('Before going back').catch(quietly);
  edit('Go back to a version', (p) => ({ ...old, id: p.id, loop: loopAt(p, old.bpm), assets: { ...old.assets, ...p.assets } }));
  toast({ text: 'The song is back at that version, for everyone. Undo takes this back.' });
}
export const goBackOnline = async (id: string): Promise<void> => {
  const o = now;
  if (!o) return;
  const old = await version(o.link.song, id);
  if (now !== o) return;
  // Others can save versions too, with any sound in them. Those of this person are known, or online as long as a version has them.
  note(o.link.brought!, old, false);
  goBack(old);
};

/** Connects this file to the studio. */
export function watchRoom(): void {
  if (stored) return;
  db.person = () => my()?.id;
  const own = stored = db.asset.bind(db);
  // Everything that reads sounds comes through here: the player, exporting, copying.
  db.asset = async (id) => await own(id) ?? await fetchSound(id);
  // The Library knows nothing of the shared song. The name in the storage can't tell, because it may simply be older.
  const rename = db.rename.bind(db);
  db.rename = async (id, name, separate) => { await rename(id, name, separate); await keep.rename(id, name); };
  Object.assign(sharing, { load, opened, isOnline: () => !!now, flush, closing: leaveRoom, keepVersion: (title: string) => keepVersion(title).catch(toastError), goBack: (p: Project) => { if (!now) return false; goBack(p); return true; } } satisfies typeof sharing);
}
/** For the tests. */
export const liveSong = () => now?.live;
export const linkedPerson = () => now?.link.person;
