/**
 * Songs from BandLab go online into the person's own account by themselves, one after the other. What waits is looked up
 * each time and never written down: every song from BandLab in this browser that isn't online, or not all of it, except copies. Only one
 * tab sends. A song that somebody opens is left to the open song (`room.ts`), which goes on where this stopped.
 */
import { create } from 'zustand';
import type { Id } from '../../model/types.ts';
import { client, holdLine, Refused } from '../../online/client.ts';
import { onlineAvailable } from '../../online/config.ts';
import { room, sounds, upload } from '../../online/sounds.ts';
import { openAnywhere } from '../../storage/db.ts';
import { usedAssets } from '../../storage/validate.ts';
import { db } from '../session.ts';
import { useApp } from '../song.ts';
import { messageOf } from '../toast.ts';
import { type Choice, choiceOf, choose, claim, isChoice, keep, type Link } from './keep.ts';
import { begin, localSound, sendingLock, soundsOf } from './room.ts';
import { type Me, useOnline } from './state.ts';

/**
 * Why nothing is sent for now, and until when it isn't tried. `day`: everybody together has sent enough, until `again`.
 * `full`: there is no room, or the online studio said no, in the words of `text`. `line`: it can't be reached.
 */
export interface Rest { why: 'day' | 'full' | 'line'; until: number; again?: number; total?: number; text?: string }
interface Queue {
  choice: Choice;
  /** Songs from BandLab that are this person's, and those that aren't all online. */
  all: number;
  waiting: ReadonlySet<Id>;
  sending: Id | null;
  /** How many didn't get through and are tried again later. */
  failed: number;
  rest: Rest | null;
}
const nothing = { all: 0, waiting: new Set<Id>(), sending: null, failed: 0, rest: null };
export const useQueue = create<Queue>(() => ({ choice: choiceOf(useOnline.getState().me?.id), ...nothing }));

const HOUR = 3_600_000;
/** In ms: how soon a change is looked at, the shortest wait after something went wrong, and the longest without a look. Tests set them shorter. */
export const pace = { look: 2000, wait: 60_000, idle: 10 * 60_000 };
const quietly = (e: unknown): void => console.debug('Songs from BandLab:', e);

/** Whoever can have songs online here. */
export const who = (): Me | null => { const { me } = useOnline.getState(); return onlineAvailable && me?.invited && me.name ? me : null; };

// --- What waits ------------------------------------------------------------------------------

interface Waiting { id: Id; link?: Link; coming: boolean; at: number }
const tried = new Map<Id, { times: number; next: number }>();

/** Begun ones first, then the one changed last. */
async function look(): Promise<Waiting[]> {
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
  const whose = claim(bandlab.filter((s) => !linked.has(s.id)).map((s) => s.id), me.id);
  const mine = bandlab.filter(({ id }) => { const l = linked.get(id); return l ? l.person === me.id && l.role === 'owner' : whose[id] === me.id; });
  const waiting = mine.map(({ id, about, savedAt }): Waiting => ({ id, link: linked.get(id), coming: coming.has(id), at: about?.cameAt ?? savedAt }))
    .filter((w) => !w.link || w.link.unsent).sort((a, b) => Number(!!b.link) - Number(!!a.link) || b.at - a.at);
  useQueue.setState({ all: mine.length, waiting: new Set(waiting.map((w) => w.id)) });
  return waiting;
}

let stirred = false;
let wake = (): void => {};
let soon: ReturnType<typeof setTimeout> | undefined;
/** Something may have changed: look again in a moment. */
export function stir(): void {
  soon ??= setTimeout(() => {
    soon = undefined;
    stirred = true;
    look().catch(quietly);
    wake();
  }, pace.look);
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

/** How much was stored when there was no room. Before some of that has gone, asking for room again is useless, and costs the doorman a long look. */
let fullAt = Infinity;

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
    if (there.has(asset)) continue;
    const file = await localSound(asset);
    if (file) left.push({ asset, file }); else if (used.has(asset)) throw new Error('One of its sounds is missing here.');
  }
  const size = left.reduce((sum, x) => sum + x.file.size, 0);
  const full = (stored: number, total: number): Pause => inAnHour('full', stored + size <= total ? SHARE : undefined);
  let limit = 0;
  if (left.length || !link) {
    const { used: stored, total, queued = total, day } = await room();
    // An older doorman doesn't know the limit, so nothing goes to it.
    if (!day) throw inAnHour('line');
    limit = day.total;
    if (stored >= fullAt || (!link && stored + size > queued)) throw full(stored, total);
    fullAt = Infinity;
    // Packed they are smaller, so the doorman has the last word. A song that is more than half a day's worth begins when half is left.
    if (!link && day.used + Math.min(size, day.total / 2) > day.total) throw tomorrow(day.again, day.total);
  }
  signal.throwIfAborted();
  const at = link ?? await putThere(project, me);
  // Put online by hand in this very moment, or it was there from another computer, which sends the sounds.
  if (!at?.unsent) return;

  const own = new AbortController();
  const both = AbortSignal.any([signal, own.signal]);
  const work = async () => {
    // Opened since it was chosen.
    if ((await openAnywhere()).has(id)) throw new DOMException('The song was opened.', 'AbortError');
    const one = async () => { 
      for (let x = left.shift(); x && !both.aborted; x = left.shift()) {
        if (!(await db.list()).some((p) => p.id === id)) throw new Error('The song was deleted.');
        await upload(at.song, x.asset, x.file, undefined, both, true);
      }
    };
    // Two at a time: each may need a packed copy of the file in memory.
    await Promise.all([one(), one()]);
    both.throwIfAborted();
  };
  try {
    // Opening the song takes this lock away, and that ends the wait here.
    await navigator.locks.request(sendingLock(at.song), () => { const job = work(); job.catch(() => {}); return job; });
  } catch (e) {
    own.abort(e);
    if (e instanceof Refused && e.status === 429 && e.again) throw tomorrow(e.again, limit);
    if (e instanceof Refused && e.status === 507) {
      const now = await room().catch(() => null);
      fullAt = now?.used ?? Infinity;
      throw now ? full(now.used, now.total) : inAnHour('full');
    }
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
    throw e instanceof Refused && e.status < 500 ? inAnHour('full', e.message) : e;
  } finally { free(); }
}

/** Songs that failed one after the other, and how often in a row it rested because of that. */
let misses = 0;
let rests = 0;
/** One song after the other, until none is left that can go now. */
async function round(me: Me, signal: AbortSignal): Promise<Waiting[]> {
  for (;;) {
    stirred = false;
    const waiting = await look();
    const open = await openAnywhere();
    const next = waiting.find((w) => !w.coming && !open.has(w.id) && (tried.get(w.id)?.next ?? 0) <= Date.now());
    if (signal.aborted || !next) return waiting;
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
      if (!opened && (e instanceof TypeError || /failed to fetch/i.test(messageOf(e)) || ++misses >= 3)) {
        misses = 0;
        tell({ rest: { why: 'line', until: Date.now() + Math.min(pace.wait * 2 ** rests++, HOUR) } });
        return waiting;
      }
    } finally {
      if (!signal.aborted) tell({ sending: null, failed: [...useQueue.getState().waiting].filter((id) => tried.get(id)?.times).length });
    }
  }
}

async function run(me: Me, signal: AbortSignal): Promise<void> {
  tell({ sending: null });
  while (!signal.aborted) {
    if ((useQueue.getState().rest?.until ?? 0) <= Date.now() && useQueue.getState().rest) tell({ rest: null });
    const waiting = useQueue.getState().rest ? [] : await round(me, signal).catch((e: unknown) => { quietly(e); return []; });
    const { rest } = useQueue.getState();
    const until = rest?.until ?? Math.min(Date.now() + pace.idle, ...waiting.flatMap((w) => tried.get(w.id)?.next ?? []));
    // What is stirred up while it rests only changes what is shown.
    if (signal.aborted || (stirred && !rest)) continue;
    await new Promise<void>((done) => {
      const end = () => { clearTimeout(timer); signal.removeEventListener('abort', end); done(); };
      const timer = setTimeout(end, Math.max(until - Date.now(), rest ? 0 : pace.wait));
      wake = end;
      signal.addEventListener('abort', end);
    });
  }
}

// --- When it runs ----------------------------------------------------------------------------

let channel: BroadcastChannel | null = null;
/** Only the tab that sends knows these, so it tells the others. */
function tell(news: Partial<Pick<Queue, 'sending' | 'failed' | 'rest'>>): void {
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
  const to = watching && who() && choice.on && choice.told && !choice.paused ? me!.id : '';
  if (to === going) return;
  going = to;
  over.abort(new Error('Cancelled.'));
  over = new AbortController();
  const { signal } = over;
  tried.clear();
  misses = rests = 0;
  fullAt = Infinity;
  useQueue.setState({ sending: null, failed: 0, rest: null });
  // Browsers without locks can't tell whether another tab is at it or a song is open, so there nothing goes by itself.
  if (to) navigator.locks?.request('openlab-bandlab-online', { signal }, () => run(me!, signal)).catch((e: unknown) => { if (!signal.aborted) quietly(e); });
}

export function choice(change: Partial<Omit<Choice, 'making'>>): void {
  const { me } = useOnline.getState();
  if (!me) return;
  choose(me.id, change);
  restart();
  stir();
}

export function watchQueue(): () => void {
  watching = true;
  const onLine = () => {
    if (useQueue.getState().rest?.why === 'line') { tried.clear(); rests = 0; useQueue.setState({ rest: null }); }
    stir();
  };
  const onChoice = (e: StorageEvent) => { if (isChoice(e.key)) { restart(); stir(); } };
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('openlab-bandlab-online');
    channel.onmessage = ({ data }: MessageEvent<{ person?: string; news: Partial<Queue> }>) => { if (data.person === useOnline.getState().me?.id) { useQueue.setState(data.news); stir(); } };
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
    useApp.subscribe((s, old) => { if (s.screen !== old.screen || (!s.library !== !old.library) || s.library?.isOver !== old.library?.isOver) stir(); }),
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
