/**
 * Songs from BandLab go online into the person's own account by themselves, one after the other. What waits is looked up
 * each time and never written down: every song from BandLab in this browser that isn't online, or not all of it, except copies. Only one
 * tab sends. A song that somebody opens is left to the open song (`room.ts`), which goes on where this stopped. One that is
 * only halfway there comes down again when it is deleted here or this is turned off.
 */
import { create } from 'zustand';
import type { Id } from '../../model/types.ts';
import { ask, client, holdLine, read, Refused } from '../../online/client.ts';
import { onlineAvailable } from '../../online/config.ts';
import { deleteSong } from '../../online/songs.ts';
import { room, sounds, upload } from '../../online/sounds.ts';
import { openAnywhere, whileClosed } from '../../storage/db.ts';
import { usedAssets } from '../../storage/validate.ts';
import { db } from '../session.ts';
import { useApp } from '../song.ts';
import { messageOf } from '../toast.ts';
import { bring, type Match, type Matches } from './join.ts';
import { type Choice, choiceOf, choose, isChoice, keep, type Link } from './keep.ts';
import { begin, finishJoin, localSound, sendingLock, soundsOf } from './room.ts';
import { type Me, useOnline } from './state.ts';

/**
 * Why nothing is sent for now, and until when it isn't tried. `day`: everybody together has sent enough, until `again`.
 * `full`: there is no room, or the online studio said no, in the words of `text`. `line`: it can't be reached.
 */
export interface Rest { why: 'day' | 'full' | 'line'; until: number; again?: number; total?: number; text?: string }
interface Queue {
  choice: Choice;
  people: Match[];
  results: Result[];
  /** Songs from BandLab that are this person's, and those that aren't all online. */
  all: number;
  waiting: ReadonlySet<Id>;
  /** Songs from BandLab that came while nobody was signed in. They go up only when somebody says that they are theirs. */
  free: readonly Id[];
  sending: Id | null;
  /** How many didn't get through and are tried again later. */
  failed: number;
  rest: Rest | null;
}
const nothing = { people: [], results: [], all: 0, waiting: new Set<Id>(), free: [], sending: null, failed: 0, rest: null };
export const useQueue = create<Queue>(() => ({ choice: choiceOf(useOnline.getState().me?.id), ...nothing }));

const HOUR = 3_600_000;
/** In ms: how soon a change is looked at, the shortest wait after something went wrong, and the longest without a look. Tests set them shorter. */
export const pace = { look: 2000, wait: 60_000, idle: 10 * 60_000, compare: 5 * 60_000 };
const quietly = (e: unknown): void => console.debug('Songs from BandLab:', e);

/** Whoever can have songs online here. */
export const who = (): Me | null => { const { me } = useOnline.getState(); return onlineAvailable && me?.invited && me.name ? me : null; };

// --- What waits ------------------------------------------------------------------------------

interface Waiting { id: Id; link?: Link; coming: boolean; at: number }
const tried = new Map<Id, { times: number; next: number }>();

/** Begun ones first, then the one changed last. */
async function look(compare?: Map<string, Local>): Promise<Waiting[]> {
  const { me } = useOnline.getState();
  if (!me) return [];
  const [songs, originals, links] = await Promise.all([db.list(), db.originals(), keep.links()]);
  if (useOnline.getState().me?.id !== me.id) return [];
  // Kept by src/ui/library.tsx: the songs of a transfer that hasn't got to its end.
  const unfinished = JSON.parse(localStorage.getItem('openlab:library') ?? '[]') as string[];
  const coming = new Set(originals.filter((o) => o.due || (o.done !== 'all' && unfinished.includes(o.revisionId))).map((o) => o.project));
  const linked = new Map(links.map((l) => [l.id, l]));
  // Copies that somebody made stay here. One that was put online by hand is still sent to its end.
  const bandlab = songs.filter((s) => s.about?.isImport && (!s.copy || linked.has(s.id)));
  const mine = bandlab.filter(({ id, whose }) => { const l = linked.get(id); return l ? l.person === me.id && l.role === 'owner' : whose === me.id; });
  if (compare) for (const { id, name, whose, copy, about, savedAt } of bandlab) {
    const link = linked.get(id);
    if (copy || link?.install || coming.has(id) || about?.people.length === 1 || (link ? link.person !== me.id || (link.role !== 'owner' && !link.joined) : whose !== me.id)) continue;
    const key = about?.song ?? (await db.load(id)).origin?.song;
    if (key && /^[0-9a-f-]{36}$/.test(key) && compare.size < 500 && (!compare.has(key) || link?.role === 'owner')) compare.set(key, { id, name, link, savedAt });
  }
  const free = bandlab.filter(({ id, whose }) => whose === undefined && !linked.has(id)).map((s) => s.id);
  const waiting = mine.map(({ id, about, savedAt }): Waiting => ({ id, link: linked.get(id), coming: coming.has(id), at: about?.cameAt ?? savedAt }))
    .filter((w) => !w.link || w.link.unsent).sort((a, b) => Number(!!b.link) - Number(!!a.link) || b.at - a.at);
  useQueue.setState({ all: mine.length, waiting: new Set(waiting.map((w) => w.id)), free });
  return waiting;
}

let stirred = false;
let wake = (): void => {};
let soon: ReturnType<typeof setTimeout> | undefined;
/** Something may have changed: look again in a moment. */
export function stir(): void {
  soon ??= setTimeout(lookNow, pace.look);
}

function lookNow() {
  clearTimeout(soon);
  soon = undefined;
  stirred = true;
  look().catch(quietly);
  wake();
}

interface Local { id: string; name: string; link?: Link; savedAt: number }
interface Result { id: string; name: string; joined: string[]; separate: string[]; unsafe: string[]; apart: string[]; keys: string[] }
interface Notice { id: string; name: string; title: string; kind: 'joined' | 'separate' | 'unsafe' | 'apart' }
const notices = (person: string) => `openlab:joined:${person}`;

/** Closed results keep only their key. A later song with the same person gets its own notice. */
function remember(person: string, add: Record<string, Notice> = {}, close: string[] = []) {
  if (who()?.id !== person) return;
  const key = notices(person);
  const saved: Record<string, Notice | null> = JSON.parse(localStorage.getItem(key) ?? '{}');
  let changed = false;
  for (const [id, notice] of Object.entries(add)) if (!Object.hasOwn(saved, id)) { saved[id] = notice; changed = true; }
  for (const id of close) { saved[id] = null; changed = true; }
  if (changed) localStorage.setItem(key, JSON.stringify(saved));
  const groups = new Map<string, Result>();
  for (const [key, n] of Object.entries(saved)) if (n) {
    const group: Result = groups.get(n.id) ?? { id: n.id, name: n.name, keys: [], joined: [], separate: [], unsafe: [], apart: [] };
    group.keys.push(key);
    group[n.kind].push(n.title);
    groups.set(n.id, group);
  }
  const results = [...groups.values()];
  if (JSON.stringify(results) !== JSON.stringify(useQueue.getState().results)) tell({ results });
}

export function closeResult(keys: string[]) {
  const me = who();
  if (me) remember(me.id, {}, keys);
}

export async function answerMatch(person: string, yes: boolean) {
  const me = who();
  if (!me) return;
  const { agreed } = await ask<{ agreed: boolean }>('together', { person, yes }, { as: me.id });
  if (who()?.id !== me.id) return;
  useQueue.setState((s) => ({ people: s.people.map((p) => p.id === person ? { ...p, answer: yes, agreed } : p) }));
  compared = '';
  channel?.postMessage({ person: me.id, answered: true });
  lookNow();
}

let compared = '', lastCheck = 0;

function returned() {
  if (Date.now() - lastCheck < 30_000) return;
  compared = '';
  lookNow();
}

export function libraryShown() {
  const me = who();
  if (!me || document.visibilityState === 'hidden') return;
  channel?.postMessage({ person: me.id, library: true });
  returned();
}
/** Once per wake-up, before sending even the first sound. Also look at songs that finished long ago. */
async function checkSongs(me: Me, signal: AbortSignal) {
  const songs = new Map<string, Local>();
  for (const link of await keep.links()) if (link.person === me.id && link.install) {
    try { await whileClosed(link.id, () => finishJoin(link)); } catch (e) { quietly(e); }
  }
  await look(songs);
  signal.throwIfAborted();
  if (!songs.size) { compared = ''; tell({ people: [] }); return; }
  const key = me.id + JSON.stringify([...songs].map(([k, s]) => [k, s.id, s.savedAt, s.name, s.link?.song, s.link?.role, s.link?.renamed, s.link?.joined]));
  if (key === compared && Date.now() - lastCheck < pace.compare) return;
  compared = key;
  lastCheck = Date.now();
  await compare(me, signal, songs);
}

async function compare(me: Me, signal: AbortSignal, songs: Map<string, Local>) {
  const report = Object.fromEntries([...songs].map(([key, { link }]) => [key, link?.role === 'owner' ? link.song : true]));
  const { people, plans } = await ask<Matches>('matches', { songs: report }, { as: me.id, signal });
  signal.throwIfAborted();
  tell({ people: people.map((p) => ({ ...p, same: p.same.map((k) => songs.get(k)!.name) })) });
  const results: Record<string, Notice> = {};
  for (const [key, plan] of Object.entries(plans)) {
    const { id, name, link } = songs.get(key)!;
    for (const p of people.filter((x) => x.agreed && x.same.includes(key))) {
      if (plan.apart || plan.shared?.includes(p.id) || link?.joined === p.id) {
        results[`${p.id} ${key} ${plan.apart ? 'apart' : 'joined'}`] = { id: p.id, name: p.name, title: name, kind: plan.apart ? 'apart' : 'joined' };
      }
    }
    if (link && link.role !== 'owner') continue;
    const other = people.find((x) => x.id === plan.owner);
    if (!plan.song || !other) continue;
    try {
      const kind = await bring(id, key, plan.song, me.id, other, signal, plan.joined);
      if (kind !== undefined) results[`${other.id} ${key} joined`] = { id: other.id, name: other.name, title: name, kind };
    } catch (e) { quietly(e); }
  }
  remember(me.id, results);
}

// --- Sending ---------------------------------------------------------------------------------

class Pause extends Error {
  constructor(readonly rest: Rest) { super(rest.text ?? rest.why); }
}
/** They may fill only a part of the space, and the rest is for sharing by hand. */
const SHARE = 'Songs that go online by themselves have filled their part of the shared space. Sharing one by hand still works.';
const inAnHour = (why: Rest['why'], text?: string): Pause => new Pause({ why, text, until: Date.now() + HOUR });
/** Looked at every hour, because no clock is certain, and somebody may give room back. */
const tomorrow = (again: number, total: number): Pause => new Pause({ why: 'day', again, total, until: Date.now() + Math.min(Math.max(again - Date.now(), pace.wait), HOUR) });

/** Asked anew each time: another tab may have turned it off or deleted the song a moment ago. */
const wanted = async (id: Id, me: Me): Promise<boolean> => who()?.id === me.id && choiceOf(me.id).on && (await db.list()).some((p) => p.id === id);

/** What went online only halfway comes down again when the switch is off or the song was deleted. One that somebody opened since is theirs to end. */
async function tidy(me: Me, signal: AbortSignal): Promise<void> {
  for (const link of await keep.links()) {
    const { id, song, person, queued, unsent } = link;
    if (signal.aborted) return;
    if (person !== me.id || !queued || !unsent || await wanted(id, me)) continue;
    try {
      const removed = await whileClosed(id, async () => {
        // Whoever opens it waits for this, so not for long.
        try { await deleteSong(song, { as: me.id, signal: AbortSignal.timeout(15_000) }); }
        catch (e) {
          if (!(e instanceof Refused && (e.status === 403 || e.status === 409))) throw e;
          // A marked copy stays online. Leave its unsent work for the open song.
          if (e.status === 409 || await read(`songs/${song}/into`).catch((error) => {
            if (error instanceof Refused && error.status === 403) return null;
            throw error;
          })) {
            await keep.put({ ...link, queued: false });
            return false;
          }
        }
        await keep.remove(id);
        return true;
      });
      if (!removed) continue;
      useOnline.setState((s) => ({ songs: s.songs && s.songs.filter((x) => x.id !== song) }));
    } catch (e) { quietly(e); }
  }
}

async function send({ id, link }: Waiting, me: Me, signal: AbortSignal): Promise<void> {
  const project = await db.load(id);
  let there = new Set<Id>();
  if (link) {
    try { there = new Set((await sounds(link.song)).filter((f) => f.ready).map((f) => f.asset)); } catch (e) {
      // Taken offline on another device. The song itself finds that out when it is opened.
      if (e instanceof Refused && e.status === 403) { await keep.sent(id); return; }
      throw e;
    }
  }
  const used = usedAssets(project);
  const left: { asset: Id; file: Blob }[] = [];
  for (const asset of soundsOf(project)) {
    // Somebody may have opened it since, and then others may have added sounds that aren't this person's to send.
    if (there.has(asset) || (link?.brought && !link.brought.get(asset))) continue;
    const file = await localSound(asset);
    if (file) left.push({ asset, file }); else if (used.has(asset)) throw new Error('One of its sounds is missing here.');
  }
  const { day } = await room();
  // An older doorman doesn't know the limits, so nothing goes to it.
  if (!day) throw inAnHour('line');
  signal.throwIfAborted();
  const at = link ?? await putThere(project, me);
  // Put online by hand in this very moment, or it was there from another computer, which sends the sounds.
  if (!at?.unsent) return;

  const own = new AbortController();
  const both = AbortSignal.any([signal, own.signal]);
  const goOn = async () => {
    both.throwIfAborted();
    if (!await wanted(id, me)) throw new DOMException('The song isn\'t wanted online any more.', 'AbortError');
  };
  const work = async () => {
    // Opened since it was chosen.
    if ((await openAnywhere()).has(id)) throw new DOMException('The song was opened.', 'AbortError');
    const one = async () => {
      for (let x = left.shift(); x; x = left.shift()) {
        await goOn();
        await upload(at.song, x.asset, x.file, undefined, both, true);
      }
    };
    // Two at a time: each may need a packed copy of the file in memory.
    await Promise.all([one(), one()]);
    await goOn();
  };
  try {
    // Opening the song takes this lock away, and that ends the wait here.
    await navigator.locks.request(sendingLock(at.song), () => { const job = work(); job.catch(() => {}); return job; });
  } catch (e) {
    own.abort(e);
    if (e instanceof Refused && e.status === 429 && e.again) throw tomorrow(e.again, day.total);
    // Too much of this person's that broke off. It would be the same for the next song.
    if (e instanceof Refused && e.status === 429) throw inAnHour('full', e.message);
    if (e instanceof Refused && e.status === 507) throw inAnHour('full', /by themselves/.test(e.message) ? SHARE : undefined);
    throw e;
  }
  await keep.sent(id);
}

async function putThere(project: Parameters<typeof begin>[0], me: Me): Promise<Link | null> {
  // Or the line to the database would stay open for as long as the studio does.
  const free = holdLine(await client());
  try {
    const link = (await begin(project, me, crypto.randomUUID(), false))?.link;
    if (!link) return null;
    // One that was there may be on the list already. The list is new either way, so that the Library finds the two are one.
    useOnline.setState((s) => (s.me?.id === me.id ? { songs: s.songs && [...(s.songs.some((x) => x.id === link.song) ? [] : [{ id: link.song, name: link.name, owner: me.name!, role: 'owner' as const, at: Date.now() }]), ...s.songs] } : s));
    return link;
  } catch (e) {
    // As many songs as one may have, or not invited any more. It would be the same for the next one.
    throw e instanceof Refused && e.status < 500 && e.status !== 401 ? inAnHour('full', e.message) : e;
  } finally { free(); }
}

/** Songs that failed one after the other, and how often in a row it rested because of that. */
let misses = 0;
let rests = 0;
/** One song after the other, until none is left that can go now. */
async function round(me: Me, signal: AbortSignal): Promise<Waiting[]> {
  await checkSongs(me, signal).catch(quietly);
  if (useQueue.getState().rest) return [];
  for (;;) {
    await tidy(me, signal);
    const waiting = await look();
    const open = await openAnywhere();
    const next = waiting.find((w) => !w.coming && !open.has(w.id) && (tried.get(w.id)?.next ?? 0) <= Date.now());
    if (signal.aborted || stirred || !next) return waiting;
    tell({ sending: next.id, rest: null });
    try {
      await send(next, me, signal);
      tried.delete(next.id);
      misses = rests = 0;
    } catch (e) {
      if (signal.aborted) return waiting;
      quietly(e);
      if (e instanceof Pause) { tell({ rest: e.rest }); return waiting; }
      const opened = e instanceof DOMException && e.name === 'AbortError';
      const times = opened ? 0 : (tried.get(next.id)?.times ?? 0) + 1;
      tried.set(next.id, { times, next: Date.now() + Math.min(pace.wait * 4 ** Math.max(0, times - 1), HOUR) });
      // Its turn comes later either way, so one that never gets through can't hold up the others.
      if (!opened && (e instanceof TypeError || (e instanceof Refused && e.status === 401) || /failed to fetch/i.test(messageOf(e)) || ++misses >= 3)) {
        misses = 0;
        tell({ rest: { why: 'line', until: Date.now() + Math.min(pace.wait * 2 ** rests++, HOUR) } });
        return waiting;
      }
    } finally {
      if (!signal.aborted) tell({ sending: null, failed: [...useQueue.getState().waiting].filter((id) => tried.get(id)?.times).length });
    }
  }
}

/** Without `sends` it only takes down what isn't wanted any more. */
async function run(me: Me, sends: boolean, signal: AbortSignal): Promise<void> {
  tell({ sending: null });
  while (!signal.aborted) {
    if ((useQueue.getState().rest?.until ?? 0) <= Date.now() && useQueue.getState().rest) tell({ rest: null });
    stirred = false;
    const waiting = await (sends ? round(me, signal) : tidy(me, signal).then(() => [])).catch((e: unknown): Waiting[] => { quietly(e); return []; });
    const { rest } = useQueue.getState();
    const until = Math.min(Date.now() + pace.idle, rest?.until ?? Math.min(...waiting.flatMap((w) => tried.get(w.id)?.next ?? [])));
    if (signal.aborted || stirred) continue;
    await new Promise<void>((done) => {
      const end = () => { clearTimeout(timer); signal.removeEventListener('abort', end); done(); };
      const deadline = sends && compared ? Math.max(0, lastCheck + pace.compare - Date.now()) : Infinity;
      const timer = setTimeout(end, Math.min(deadline, Math.max(until - Date.now(), rest ? 0 : pace.wait)));
      wake = end;
      signal.addEventListener('abort', end);
    });
  }
}

// --- When it runs ----------------------------------------------------------------------------

let channel: BroadcastChannel | null = null;
/** Only the tab that sends knows these, so it tells the others. */
function tell(news: Partial<Pick<Queue, 'sending' | 'failed' | 'rest' | 'people' | 'results'>>): void {
  useQueue.setState(news);
  channel?.postMessage({ person: useOnline.getState().me?.id, news });
}

let watching = false;
let going = '';
let over = new AbortController();
/** Goes on or stops, when who is signed in or what they chose has changed. */
function restart(): void {
  const { me } = useOnline.getState();
  const choice = choiceOf(me?.id);
  useQueue.setState({ choice });
  const sends = choice.on && choice.told && !choice.paused;
  const to = watching && who() ? `${me!.id} ${sends}` : '';
  if (to === going) return;
  if (!to) compared = '';
  going = to;
  over.abort(new Error('Cancelled.'));
  over = new AbortController();
  const { signal } = over;
  tried.clear();
  misses = rests = 0;
  useQueue.setState({ sending: null, failed: 0, rest: null });
  if (to) remember(me!.id);
  // Browsers without locks can't tell whether another tab is at it or a song is open, so there nothing goes by itself.
  if (to) navigator.locks?.request('openlab-bandlab-online', { signal }, () => run(me!, sends, signal)).catch((e: unknown) => { if (!signal.aborted) quietly(e); });
}

export function choice(change: Partial<Omit<Choice, 'making'>>): void {
  const { me } = useOnline.getState();
  if (!me) return;
  choose(me.id, change);
  restart();
  stir();
}

/** The answer to whether the songs that nobody was signed in for go online too. */
export async function answerFree(yes: boolean): Promise<void> {
  const me = who();
  if (!me) return;
  await db.belong([...useQueue.getState().free], yes ? me.id : '', true);
  choice(yes ? { told: true, paused: false } : {});
}

export function watchQueue(): () => void {
  watching = true;
  const onLine = () => {
    if (useQueue.getState().rest?.why === 'line') { tried.clear(); rests = 0; useQueue.setState({ rest: null }); }
    stir();
  };
  const onChoice = (e: StorageEvent) => {
    const me = who();
    if (me && e.key === notices(me.id)) remember(me.id);
    if (isChoice(e.key)) { restart(); stir(); }
  };
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('openlab-bandlab-online');
    channel.onmessage = ({ data }: MessageEvent<{ person?: string; news?: Partial<Queue>; answered?: boolean; library?: boolean }>) => {
      if (data.person !== useOnline.getState().me?.id) return;
      if (data.library) return returned();
      if (data.answered) { compared = ''; lookNow(); return; }
      if (data.news) useQueue.setState(data.news);
      stir();
    };
  }
  const off = [
    useOnline.subscribe((s, old) => {
      if (s.me !== old.me) {
        if (s.me?.id !== old.me?.id) useQueue.setState(nothing);
        restart();
        stir();
      } else if (!s.room && old.room) stir();
    }),
    // A library that comes over in this tab, and a song that is closed.
    useApp.subscribe((s, old) => {
      if (s.library?.isOver && !old.library?.isOver) lookNow();
      else if (s.screen !== old.screen || (!s.library !== !old.library)) stir();
    }),
    db.watch(stir),
    () => window.removeEventListener('online', onLine), () => window.removeEventListener('storage', onChoice),
  ];
  window.addEventListener('online', onLine);
  window.addEventListener('storage', onChoice);
  restart();
  stir();
  return () => {
    watching = false;
    restart();
    clearTimeout(soon);
    soon = undefined;
    channel?.close();
    channel = null;
    for (const stop of off) stop();
  };
}
