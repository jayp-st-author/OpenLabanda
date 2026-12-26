/**
 * The user's own sounds on all their devices. Each device compares its own with the list online when "Your sounds" opens
 * and after a change; nothing asks in between. It is off until somebody turns it on, for each account and device by itself,
 * because it sends their files.
 */
import { create } from 'zustand';
import { Refused } from '../../online/client.ts';
import { onlineAvailable } from '../../online/config.ts';
import { type AboutSound, endMine, keepMine, type MyList, myList, type SoundOnline } from '../../online/mine.ts';
import { download, upload } from '../../online/sounds.ts';
import type { MySound } from '../../storage/db.ts';
import { useOnline } from '../online/state.ts';
import { db, toastError } from '../session.ts';
import { messageOf } from '../toast.ts';
import { readMine, showThere, useMine } from './mine.ts';

// --- What this browser remembers -------------------------------------------------------------

const KEY = 'openlab:own-sounds';
/** `gone`: sounds deleted here, and when, until that is known online. */
interface Kept { on: boolean; gone: Record<string, number> }
const all = (): Record<string, Kept> => { try { return JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}') ?? {}; } catch { return {}; } };
export const who = (): string | null => { const { me } = useOnline.getState(); return onlineAvailable && me?.invited ? me.id : null; };
function kept(): Kept { const id = who(); return (id ? all()[id] : undefined) ?? { on: false, gone: {} }; }
function keep(change: Partial<Kept>): void {
  const id = who();
  if (id) localStorage.setItem(KEY, JSON.stringify({ ...all(), [id]: { ...kept(), ...change } }));
}
export const isOn = (): boolean => kept().on;

export function noteGone(id: string, at: number): void { if (isOn()) keep({ gone: { ...kept().gone, [id]: at } }); }
export function forgetGone(id: string): void { const { [id]: at, ...gone } = kept().gone; if (at !== undefined) keep({ gone }); }

// --- Comparing -------------------------------------------------------------------------------

export const changedAt = (s: AboutSound): number => s.changedAt ?? s.addedAt;
/** One of another account that used this browser stays here, and is never sent under this one. */
export const mayGoUp = (s: Pick<MySound, 'account'>, me: string | null): boolean => (s.account ?? me) === me;
/** When a change made now happened. Later than the one it changes, also where the clock is slow. */
export const later = (s: AboutSound): number => Math.max(Date.now(), changedAt(s) + 1);

export interface Plan<S extends AboutSound> {
  /** Changed there since: written here. */
  take: SoundOnline[];
  /** Deleted there since. */
  drop: string[];
  /** Deleted here since. */
  end: [id: string, at: number][];
  /** What is written about it, its file, or both. */
  send: { sound: S; about: boolean; file: boolean }[];
  /** Not on this device yet. */
  there: SoundOnline[];
}
/** The last change of a sound wins, and deleting it is a change too. */
export function merge<S extends AboutSound>(here: readonly S[], gone: Readonly<Record<string, number>>, online: Pick<MyList, 'sounds' | 'gone'>): Plan<S> {
  const plan: Plan<S> = { take: [], drop: [], end: [], send: [], there: [] };
  const others = new Map(online.sounds.map((s) => [s.id, s]));
  for (const sound of here) {
    const { id } = sound, at = changedAt(sound), other = others.get(id);
    if ((gone[id] ?? 0) >= at) continue;
    others.delete(id);
    if ((online.gone[id] ?? 0) >= at) { plan.drop.push(id); continue; }
    if (other && other.changedAt > at) plan.take.push(other);
    const about = !other || other.changedAt < at, file = !other?.ready;
    if (about || file) plan.send.push({ sound, about, file });
  }
  for (const other of others.values()) {
    const at = gone[other.id] ?? 0;
    if (at >= other.changedAt) plan.end.push([other.id, at]); else if (other.ready) plan.there.push(other);
  }
  return plan;
}

// --- Doing it --------------------------------------------------------------------------------

interface Sync {
  on: boolean;
  /** Being compared, which takes a moment. */
  looking: boolean;
  /** On its way up; `left`: how many come after it. */
  sending: { name: string; part: number; left: number } | null;
  /** Names of sounds that didn't get there. */
  failed: string[];
  problem: string;
  /** What is online, once that is known. */
  online: { sounds: number; used: number; total: number } | null;
}
const nothing = { looking: false, sending: null, failed: [], problem: '', online: null };
export const useSync = create<Sync>(() => ({ on: isOn(), ...nothing }));

const inWords = (e: unknown): string => (e instanceof TypeError || /failed to fetch/i.test(messageOf(e)) ? 'The online studio can\'t be reached.' : messageOf(e));
let over = new AbortController();
let running: Promise<void> | null = null;
let again = false;

function startAnew(): void {
  over.abort(new Error('Cancelled.'));
  over = new AbortController();
  useSync.setState({ on: isOn(), ...nothing });
  showThere([]);
}
useOnline.subscribe((s, old) => { if (s.me?.id !== old.me?.id || s.me?.invited !== old.me?.invited) startAnew(); });

export function setOn(on: boolean): void {
  keep({ on });
  startAnew();
  void syncMine();
}

/** An account that is gone. Its sounds in this browser belong to nobody online, so another account may take them. */
export async function forgetAccount(id: string): Promise<void> {
  const { [id]: _, ...others } = all();
  localStorage.setItem(KEY, JSON.stringify(others));
  for (const s of await db.sounds()) if (s.account === id) await db.changeSound(s.id, (now) => (now?.account === id ? { ...now, account: undefined } : undefined));
}

/** Compares and sends. While it is at it, another call makes it look again afterwards. Never fails: `useSync` says what went wrong. */
export function syncMine(): Promise<void> {
  if (!isOn()) return Promise.resolve();
  again = true;
  let { signal } = over;
  const work = async () => { while (again && isOn()) { again = false; ({ signal } = over); await once(who()!, signal); } };
  // One tab after the other, or two would send the same file.
  return running ??= (async () => { await (navigator.locks ? navigator.locks.request('openlab-own-sounds', work) : work()); })().catch((e: unknown) => {
    // Turned off, or the account changed. Whoever asked since then still gets an answer.
    if (signal.aborted) return;
    again = false;
    console.debug('Own sounds:', e);
    if (isOn()) useSync.setState({ looking: false, sending: null, problem: inWords(e) });
  }).finally(() => {
    running = null;
    if (again) void syncMine();
  });
}

async function once(me: string, signal: AbortSignal): Promise<void> {
  useSync.setState({ looking: true, problem: '' });
  const online = await myList(me, signal);
  // Read after the answer, so that nothing changed here meanwhile is overlooked. The account may be another one by now.
  const here = (await db.sounds()).filter((s) => mayGoUp(s, me));
  if (signal.aborted) return;
  const { gone } = kept();
  const plan = merge(here, gone, online);
  const count = { sounds: online.sounds.filter((s) => s.ready).length, used: online.used, total: online.total };
  const seen = new Map(here.map((s) => [s.id, changedAt(s)]));
  const asSeen = (now?: MySound): now is MySound => !signal.aborted && !!now && changedAt(now) === seen.get(now.id);
  let differs = false;
  for (const { ready: _, ...about } of plan.take) if (!await db.changeSound(about.id, (now) => (asSeen(now) ? { ...now, ...about, follows: about.follows ?? true, account: me } : undefined))) differs = true;
  for (const id of plan.drop) if (!await db.changeSound(id, (now) => (asSeen(now) ? null : undefined))) differs = true;
  if (plan.take.length + plan.drop.length) await readMine();
  if (signal.aborted) return;
  // Changed here meanwhile, so the plan is an old one.
  if (differs) { again = true; return; }
  showThere(plan.there);
  useSync.setState({ looking: false, online: count, failed: [] });
  for (const [id, at] of Object.entries(gone)) {
    if (plan.end.some(([x]) => x === id)) await endMine(id, at, me, signal);
    if (signal.aborted) return;
    if (kept().gone[id] === at) forgetGone(id);
  }
  if (plan.end.length) again = true;
  // The small ones first: when the room runs out, as many as possible are there.
  await send(plan.send.sort((a, b) => a.sound.file.size - b.sound.file.size), me, signal);
}

/** Refused for a reason that is the same for the next one. */
const HOPELESS = [401, 403, 429, 507];
async function send(list: Plan<MySound>['send'], me: string, signal: AbortSignal): Promise<void> {
  const failed: string[] = [];
  try {
    for (const [i, { sound, about, file }] of list.entries()) {
      // What changed meanwhile is looked at first.
      if (again || signal.aborted) return;
      const tell = (part: number) => { if (!signal.aborted) useSync.setState({ sending: { name: sound.name, part, left: list.length - i - 1 } }); };
      tell(0);
      try {
        // Before anything of it is sent, so that it can't go to a second account when this breaks off.
        if (!sound.account && !await db.changeSound(sound.id, (now) => (now && !signal.aborted && mayGoUp(now, me) ? { ...now, account: me } : undefined))) {
          if (!signal.aborted) again = true;
          return;
        }
        if (about) {
          const answer = await keepMine(sound, me, signal);
          if (signal.aborted) return;
          if (!answer.kept) { again = true; return; }
          await adopt(sound, answer.changedAt, signal);
        }
        if (!file) continue;
        let bytes = 0;
        await upload({ as: me }, sound.id, sound.file, (done, total) => { bytes = total; tell(done / total); }, signal);
        if (signal.aborted) return;
        useSync.setState((s) => ({ online: s.online && { ...s.online, sounds: s.online.sounds + 1, used: s.online.used + bytes } }));
      } catch (e) {
        if (signal.aborted) return;
        console.debug('Own sounds:', e);
        failed.push(sound.name);
        const stop = failed.length >= 3 || (e instanceof Refused && HOPELESS.includes(e.status));
        if (stop) failed.push(...list.slice(i + 1).map((x) => x.sound.name));
        useSync.setState({ failed: [...failed], problem: inWords(e) });
        if (stop) return;
      }
    }
  } finally { if (!signal.aborted) useSync.setState({ sending: null }); }
}
/** The time that counts online, which is another one when the clock here is fast. */
async function adopt(sound: MySound, at: number, signal: AbortSignal): Promise<void> {
  if (changedAt(sound) === at) return;
  if (await db.changeSound(sound.id, (now) => (now && !signal.aborted && changedAt(now) === changedAt(sound) ? { ...now, changedAt: at } : undefined))) await readMine();
}

const getting = new Map<string, Promise<Blob>>();
/** The file of a sound that isn't on this device yet. From then on it is. */
export function fetchMine(id: string, name: string): Promise<Blob> {
  let file = getting.get(id);
  if (!file) {
    const { signal } = over, me = who();
    file = (async () => {
      const got = await download({ as: me }, id, undefined, signal).catch((e: unknown) => { throw new Error(`“${name}” is kept online and couldn't be fetched. ${inWords(e)}`, { cause: e }); });
      const about = useMine.getState().there.find((s) => s.id === id);
      // Without room for it here it can still be used now.
      if (about && me) {
        const { ready: _, ...rest } = about;
        await db.changeSound(id, (now) => (now || signal.aborted ? undefined : { ...rest, account: me, file: got })).then(readMine).catch(toastError);
      }
      return got;
    })().finally(() => getting.delete(id));
    getting.set(id, file);
  }
  return file;
}
