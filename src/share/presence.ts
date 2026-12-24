/** Who else is in the song right now, and where. Never saved, and nothing depends on it arriving. */
import type { Id } from '../model/types.ts';

export interface Presence {
  /** Whose account it is. One person can have the song open twice. */
  person: Id;
  name: string;
  /** CSS hex colour. */
  color: string;
  /** The selected track. */
  trackId: Id | null;
  /** The selected clips. */
  regionIds: Id[];
  /** Seconds, at the moment this was told. While `playing`, it goes on from there. */
  playhead: number;
  playing: boolean;
  recording: boolean;
}

/** At most this often, however fast the playhead moves. */
const PACE_MS = 500;
/** Someone who sits still says so this often... */
const STILL_HERE_MS = 10_000;
/** ...and is gone after this long without a word. */
const GONE_MS = 25_000;
/** A playhead that runs on as expected isn't told again; one further off than this is. Seconds. */
const OFF = 0.25;

/** Where someone's playhead is now. */
export const playheadOf = ({ who, at }: Heard, now = Date.now()): number => who.playhead + (who.playing ? (now - at) / 1000 : 0);
export interface Heard { who: Presence; at: number }

export class People {
  private readonly heard = new Map<Id, Heard>();
  private mine: Presence | null = null;
  private told: Heard | null = null;
  private toldAt = -Infinity;

  /** `tell` is the transport's; `onChange` gets everyone else, by client id. */
  constructor(private readonly tell: (me: Presence | null) => void, private readonly onChange: (others: ReadonlyMap<Id, Heard>) => void) {}

  get others(): ReadonlyMap<Id, Heard> { return new Map(this.heard); }

  /** What I'm doing now. Call it as often as you like. */
  show(me: Presence): void { this.mine = me; }

  leave(): void {
    this.mine = this.told = null;
    this.tell(null);
  }
  /** The line was down: everyone may have to be told anew. */
  again(): void { this.told = null; }

  hear(client: Id, who: Presence | null, now = Date.now()): void {
    if (who) {
      // Someone new hasn't heard of me yet.
      if (!this.heard.has(client)) this.again();
      this.heard.set(client, { who, at: now });
    } else if (!this.heard.delete(client)) return;
    this.onChange(this.others);
  }

  /** Call this a few times a second. */
  tick(now = Date.now()): void {
    const { mine, told } = this;
    const since = now - this.toldAt;
    if (mine && since >= (told && this.expected(told, mine, now) ? STILL_HERE_MS : PACE_MS)) {
      this.told = { who: mine, at: now };
      this.toldAt = now;
      this.tell(mine);
    }
    const gone = [...this.heard].filter(([, { at }]) => now - at > GONE_MS);
    for (const [client] of gone) this.heard.delete(client);
    if (gone.length) this.onChange(this.others);
  }

  private expected(told: Heard, mine: Presence, now: number): boolean {
    return Math.abs(playheadOf(told, now) - mine.playhead) < OFF && JSON.stringify({ ...told.who, playhead: 0 }) === JSON.stringify({ ...mine, playhead: 0 });
  }
}
