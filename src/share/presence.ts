/** Who else is in the song right now, and where. Never saved, and nothing depends on it arriving. */
import type { Id } from '../model/types.ts';

export interface Presence {
  name: string;
  /** CSS hex colour. */
  color: string;
  /** The selected track. */
  trackId: Id | null;
  /** Seconds. */
  playhead: number;
  recording: boolean;
}

/** At most this often, however fast the playhead moves. */
const PACE_MS = 500;
/** Someone who sits still says so this often... */
const STILL_HERE_MS = 10_000;
/** ...and is gone after this long without a word. */
const GONE_MS = 25_000;

export class People {
  private readonly heard = new Map<Id, { who: Presence; at: number }>();
  private mine: Presence | null = null;
  private told = '';
  private toldAt = -Infinity;

  /** `tell` is the transport's; `onChange` gets everyone else, by client id. */
  constructor(private readonly tell: (me: Presence | null) => void, private readonly onChange: (others: ReadonlyMap<Id, Presence>) => void) {}

  get others(): ReadonlyMap<Id, Presence> {
    return new Map([...this.heard].map(([client, { who }]) => [client, who]));
  }

  /** What I'm doing now. Call it as often as you like. */
  show(me: Presence): void { this.mine = me; }

  leave(): void {
    this.mine = null;
    this.told = '';
    this.tell(null);
  }

  hear(client: Id, who: Presence | null, now = Date.now()): void {
    if (who) this.heard.set(client, { who, at: now });
    else if (!this.heard.delete(client)) return;
    this.onChange(this.others);
  }

  /** Call this a few times a second. */
  tick(now = Date.now()): void {
    const text = JSON.stringify(this.mine);
    const since = now - this.toldAt;
    if (this.mine && (text === this.told ? since >= STILL_HERE_MS : since >= PACE_MS)) {
      this.told = text;
      this.toldAt = now;
      this.tell(this.mine);
    }
    const gone = [...this.heard].filter(([, { at }]) => now - at > GONE_MS);
    for (const [client] of gone) this.heard.delete(client);
    if (gone.length) this.onChange(this.others);
  }
}
