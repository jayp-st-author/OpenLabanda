/**
 * One person's side of a song that several people edit.
 *
 * The server puts everyone's batches in one numbered order. What you see is the server's song with your
 * own changes that aren't in that order yet on top:
 *
 *   server  --sent-->  base  --not sent yet-->  shown
 *
 * Only one batch is on its way at a time. Whatever happens until its answer goes into the next one, as
 * the difference between `base` and `shown`: a drag or a day offline becomes one small batch.
 */
import { reuse } from '../model/store.ts';
import type { Id, Project } from '../model/types.ts';
import { applyBatch, firstBatch } from './batch.ts';
import { safeColors } from '../storage/validate.ts';
import { apply, diff, stretches, type Change } from './changes.ts';
import type { Presence } from './presence.ts';

export interface Batch {
  /** One opened song in one tab. A new id each time, because `n` starts over. */
  client: Id;
  /** 1, 2, 3... for this client. */
  n: number;
  changes: Change[];
}
export interface Numbered extends Batch {
  /** Place in the order of the whole song: 1, 2, 3... */
  number: number;
}
export interface Snapshot {
  project: Project;
  /** The last batch that is in it; 0 for a song as it was first shared. */
  number: number;
}

/** Everything needed to go on after the tab was closed, with edits the server hasn't confirmed. Plain data. */
export interface Kept extends Snapshot {
  client: Id;
  n: number;
  sent: Batch | null;
  shown: Project;
  rounded: boolean;
}

export type FromServer =
  /** Sent to everyone, the sender too, when a batch gets its number, and as the answer to `ask`. */
  | { type: 'batches'; batches: Numbered[]; answer?: boolean }
  /** The other answer to `ask`. `done` is the `n` of this client's last batch that is in the song, or 0. */
  | ({ type: 'snapshot'; done: number } & Snapshot)
  | { type: 'refused'; n: number; reason: string }
  /** Nothing of this client is in the song, because someone else has used its id. */
  | { type: 'taken'; client: Id }
  /** Goes to `People`. Null: this person left. */
  | { type: 'presence'; tab: Id; who: Presence | null };

/**
 * The line to the server. Nothing here waits or fails: what gets lost is sent again.
 * Answers go to `SharedSong.hear`, in any order and as often as they like.
 */
export interface Transport {
  /**
   * The server gives a batch the next number, or refuses it. For an `n` it has seen from this client it
   * changes nothing and repeats its answer.
   */
  send(batch: Batch): void;
  /**
   * Everything after this number. When the server no longer has all of that, it answers with a snapshot,
   * and that is also how a newcomer gets the song: `ask(0)`.
   */
  ask(since: number): void;
  tell(me: Presence | null): void;
  /**
   * Whether the server has this sound. A change that uses a sound is only sent once it does, so uploading
   * starts when the sound is made. Others may still hear of a sound before they have downloaded it: they
   * then show the clip and play it when it is there.
   */
  uploaded(assetId: Id): boolean;
}

export interface Options {
  client: Id;
  /** With a `Kept` from the same client, its edits are sent again; the server knows the ones it already has. */
  start: Snapshot | Kept;
  transport: Transport;
  /** True while it is certain that this person may not edit. Then a change comes back at once, also one that would wait for its sound. */
  listening?(): boolean;
  /** Give this to the store's `receive`. It turns the song you see into the new one, and undo steps into theirs. */
  onChange(change: (p: Project) => Project): void;
  /**
   * The server took none of what wasn't confirmed yet, for instance because you may no longer edit. The song
   * is already back to the server's, without undo steps; `mine` is what you had, to offer as a copy.
   */
  onRefused(reason: string, mine: Project): void;
}

/** Ten batches a second at most. */
const PACE_MS = 100;
const RETRY_MS = 3000;

/** What others did, and what of my own at that moment came after it. */
interface Step { before: Project; after: Project; theirs: Change[]; mine: Change[]; check?: boolean }

export class SharedSong {
  private client: Id;
  private server: Project;
  private base: Project;
  private shown: Project;
  private number: number;
  private n = 0;
  private sent: Batch | null = null;
  private rounded = false;
  private sentAt = -Infinity;
  private online = false;
  private asking = false;
  private askedAt = -Infinity;
  /** Batches that came before the ones they follow. */
  private readonly early = new Map<number, Numbered>();

  constructor(private readonly options: Options) {
    const { start } = options;
    this.client = options.client;
    this.server = this.base = this.shown = start.project;
    this.number = start.number;
    if (!('sent' in start)) return;
    ({ sent: this.sent, shown: this.shown, n: this.n, rounded: this.rounded } = start);
    if (this.sent) this.base = apply(this.server, this.sent.changes);
  }

  get kept(): Kept {
    const { server, number, n, sent, shown, rounded, client } = this;
    return { project: server, number, client, n, sent, shown, rounded };
  }
  /** How many changes made here the server hasn't confirmed. */
  get waiting(): number { return (this.sent?.changes.length ?? 0) + this.pending().length; }

  get project(): Project { return this.shown; }
  get confirmed(): Snapshot { return { project: this.server, number: this.number }; }
  /** The server has everything you did. */
  get settled(): boolean { return !this.sent && !this.pending().length; }

  /** The song after an edit, undo or redo made here. */
  edit(project: Project): void {
    if (project.bpm !== this.shown.bpm) this.rounded = true;
    this.shown = project;
  }

  private pending(): Change[] { return diff(this.base, this.shown, this.rounded); }

  /** Call this when the line is up, the first time and each time after it was down. */
  connect(now = Date.now()): void {
    this.online = true;
    this.ask(now);
    if (this.sent) this.send(this.sent, now);
  }
  disconnect(): void { this.online = false; }

  /** Call this about 20 times a second. */
  tick(now = Date.now()): void {
    if (!this.online) return;
    if ((this.asking || this.early.size) && now - this.askedAt >= RETRY_MS) this.ask(now);
    if (this.sent) {
      if (now - this.sentAt >= RETRY_MS) this.send(this.sent, now);
      return;
    }
    if (this.shown === this.base || now - this.sentAt < PACE_MS) return;
    const all = this.pending();
    if (!all.length) { this.advance({ server: this.server }, [], []); return; }
    const { client, options: { transport, listening } } = this;
    if (listening?.()) { this.refuse('You can only listen to this song.'); return; }
    const missing = all.flatMap((c) => ('set' in c && c.at[0] === 'assets' ? Object.keys(c.set) : [])).filter((id) => !transport.uploaded(id));
    const changes = missing.length ? all.filter((c) => !missing.some((id) => JSON.stringify(c).includes(id))) : all;
    if (!changes.length) return;
    const batch = firstBatch(client, this.n + 1, changes);
    if (!batch) { this.refuse('This edit is too large to share in one piece.'); return; }
    const before = this.base;
    this.base = apply(before, batch.changes);
    this.sent = batch;
    this.n++;
    if (this.rounded) {
      const whole = batch.changes.length === all.length && batch.changes.every((c, i) => c === all[i]);
      this.prepare(whole ? this.base : apply(before, all), []).put();
    }
    this.send(this.sent, now);
  }

  hear(message: FromServer): void {
    if (message.type === 'batches') {
      if (message.answer) this.asking = false;
      for (const b of message.batches) if (b.number > this.number) this.early.set(b.number, b);
      this.takeBatches();
    } else if (message.type === 'snapshot') {
      this.asking = false;
      if (message.number > this.number) this.takeSnapshot(message);
    } else if (message.type === 'refused' && this.sent?.n === message.n) {
      this.refuse(message.reason);
    } else if (message.type === 'taken' && message.client === this.client) {
      // What was on its way isn't in the song, so it goes again, under a new name.
      this.client = crypto.randomUUID();
      this.n = 0;
      this.sent = null;
      this.base = this.server;
      this.rounded ||= this.shown.bpm !== this.server.bpm;
    }
  }

  private refuse(reason: string): void {
    const mine = this.shown;
    this.sent = null;
    this.rounded = false;
    this.base = this.server;
    this.shown = reuse(mine, { ...this.server, loop: mine.loop });
    const { shown } = this;
    this.options.onChange(() => shown);
    this.options.onRefused(reason, mine);
  }

  private send(batch: Batch, now: number): void {
    this.sentAt = now;
    this.options.transport.send(batch);
  }
  private ask(now: number): void {
    this.asking = true;
    this.askedAt = now;
    this.options.transport.ask(this.number);
  }

  private takeBatches(): void {
    const unsent = this.pending();
    const steps: Step[] = [];
    let { server, number, sent } = this;
    for (let b = this.early.get(number + 1); b; b = this.early.get(number + 1)) {
      number = b.number;
      const history = { theirs: [] as Change[] };
      const next = applyBatch(server, b.changes, history);
      const own = b.client === this.client;
      if (!next) {
        if (!own || b.n !== sent?.n) continue;
        this.server = server;
        this.reach(number);
        this.refuse('This edit was skipped because it would damage the song.');
        this.takeBatches();
        return;
      }
      const before = server;
      server = next;
      if (!own) steps.push({ before, after: next, ...history, mine: [...sent?.changes ?? [], ...unsent] });
      else if (b.n === sent?.n) sent = null;
    }
    if (number > this.number) this.advance({ server, number, sent }, unsent, steps);
  }

  private takeSnapshot({ project: theirs, number, done }: Snapshot & { done: number }): void {
    const unsent = this.pending();
    const arrived = !!this.sent && done >= this.sent.n;
    const sent = arrived ? null : this.sent;
    const from = arrived ? this.base : this.server;
    // Here the song may have another id, and the loop is everyone's own.
    const project = { ...theirs, id: from.id, loop: from.loop };
    this.advance({ server: reuse(from, project), number, sent }, unsent, [{ before: from, after: project, theirs: diff(from, project), mine: [...sent?.changes ?? [], ...unsent] }]);
    this.takeBatches();
  }

  private reach(number: number): void {
    this.number = number;
    for (const early of [...this.early.keys()]) if (early <= number) this.early.delete(early);
  }

  /** Put my own changes on top of a newer song from the server. */
  private advance({ server, number = this.number, sent = this.sent }: { server: Project; number?: number; sent?: Batch | null }, unsent: Change[], steps: Step[]): void {
    const base = sent ? apply(server, sent.changes) : server;
    const { next, put } = this.prepare(apply(base, unsent), steps);
    // Everything is worked out, so nothing can fail from here on: this and the store move together or not at all.
    this.reach(number);
    this.sent = sent;
    this.base = unsent.length ? base : next;
    this.server = sent ? server : this.base;
    put();
  }

  /** What to show next. Only `put` changes anything. */
  private prepare(project: Project, steps: Step[]): { next: Project; put(): void } {
    const { shown: before, rounded } = this;
    const next = reuse(before, { ...project, id: before.id, loop: before.loop });
    const older = forHistory(steps);
    const change = (p: Project): Project => {
      if (p === before) return next;
      try {
        const old = older(p);
        if (!rounded || old.bpm !== next.bpm) return old;
        // Later undo steps at the same tempo must use the very same rounded times too.
        return { ...apply(next, diff(next, old, true)), loop: old.loop };
      } catch (e) {
        // An undo step that can't take this in goes; the song itself must not stop here.
        console.error(e);
        return next;
      }
    };
    return {
      next,
      put: () => {
        this.rounded = false;
        this.shown = next;
        if (next !== before || steps.length) this.options.onChange(change);
      },
    };
  }
}

/** Each field or place a change decides, by name. Of two changes with the same name only the later one counts. */
function decisions(c: Change): [string, Change][] {
  if ('tempo' in c) return [['tempo', c]];
  if ('set' in c) return Object.entries(c.set).map(([k, v]) => [`${c.at} ${k}`, { at: c.at, set: { [k]: v } }]);
  if ('unset' in c) return c.unset.map((k) => [`${c.at} ${k}`, { at: c.at, unset: [k] }]);
  return 'move' in c ? [[`${c.at.at(-1)} ${c.move}`, c]] : [];
}

/**
 * Adds what others did to a song from the undo history. Where I decided the same thing after them, songs
 * from after my decision keep it; otherwise undoing something else later would undo that too.
 */
function forHistory(steps: Step[]): (p: Project) => Project {
  const parts = steps.map(({ before, after, theirs, mine, check }) => {
    const own = new Map(mine.flatMap(decisions));
    const decided = theirs.flatMap(decisions).flatMap(([name]) => own.get(name) ?? []);
    const timed = theirs.some((c) => 'cut' in c || 'put' in c || ('set' in c && (c.at[0] === 'regions' || c.at[0] === 'markers')));
    // Undoing tempo must also stretch anything added since that step.
    const atTempo = (song: Project) => {
      if (!timed || song.bpm === before.bpm || before.bpm !== after.bpm) return theirs;
      const tempo = [{ at: [], tempo: song.bpm, stretch: stretches(before, song) }];
      return diff(apply(before, tempo), apply(after, tempo));
    };
    return { atTempo, decided, check };
  });
  return (p) => safeColors(parts.reduce((song, { atTempo, decided, check }) => {
    const kept = decided.filter((c) => apply(song, [c]) === song);
    const changes = atTempo(song);
    const next = check ? applyBatch(song, changes) : apply(song, changes);
    return next ? apply(next, kept) : song;
  }, p));
}
