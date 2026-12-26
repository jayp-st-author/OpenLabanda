/**
 * Standard MIDI files, in and out. Times are seconds, velocities 0..1, channels 0..15
 * as stored in the file, so drums ("channel 10") are 9.
 */
import { inRange } from '../model/ops.ts';
import type { Note } from '../model/types.ts';

export interface MidiTrack {
  name: string;
  channel: number;
  /** Sorted by start. */
  notes: Note[];
}

export interface MidiSong {
  /** The first tempo in the file, as far as a song can have it; null when it has none. */
  bpm: number | null;
  timeSignature: [number, number] | null;
  tracks: MidiTrack[];
}

const damaged = (why: string) => new Error(`This MIDI file is damaged: ${why}. Try exporting it again from the app it came from.`);

/** Reads forward through part of a file and refuses to leave it. */
class Reader {
  private view: DataView;
  private bytes: Uint8Array;
  at: number;
  readonly end: number;
  constructor(bytes: Uint8Array, at = 0, end = bytes.length) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = at;
    this.end = end;
  }
  take(size: number): Uint8Array {
    if (this.at + size > this.end) throw damaged('it stops in the middle of a track');
    this.at += size;
    return this.bytes.subarray(this.at - size, this.at);
  }
  u8(): number { return this.take(1)[0]!; }
  u16(): number { this.take(2); return this.view.getUint16(this.at - 2); }
  u32(): number { this.take(4); return this.view.getUint32(this.at - 4); }
  text(size: number): string { return String.fromCharCode(...this.take(size)); }
  /** Variable-length number: seven bits per byte, four bytes at most. */
  size(): number {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const b = this.u8();
      value = value * 128 + (b & 127);
      if (b < 128) return value;
    }
    throw damaged('it contains an impossible number');
  }
}

interface RawTrack {
  name: string;
  tempos: { tick: number; us: number }[];
  signature: [number, number] | null;
  events: { tick: number; status: number; a: number; b: number }[];
  end: number;
}

function readTrack(r: Reader): RawTrack {
  const track: RawTrack = { name: '', tempos: [], signature: null, events: [], end: 0 };
  let tick = 0, status = 0;
  while (r.at < r.end) {
    tick += r.size();
    track.end = tick;
    let first = r.u8();
    if (first === 0xff) {
      const type = r.u8(), data = r.take(r.size());
      if (type === 0x2f) break;
      if (type === 0x03 && !track.name) track.name = new TextDecoder().decode(data).replace(/\0/g, '').trim();
      if (type === 0x51 && data.length === 3) track.tempos.push({ tick, us: (data[0]! << 16) | (data[1]! << 8) | data[2]! });
      if (type === 0x58 && data.length >= 2 && data[0]! > 0 && data[1]! < 8) track.signature ??= [data[0]!, 2 ** data[1]!];
      continue;
    }
    if (first === 0xf0 || first === 0xf7) { r.take(r.size()); continue; }
    if (first >= 0xf0) throw damaged('it contains an unknown event');
    if (first >= 0x80) { status = first; first = r.u8(); } else if (!status) throw damaged('a track starts with half an event');
    const kind = status >> 4, second = kind === 0xc || kind === 0xd ? 0 : r.u8();
    if (first > 127 || second > 127) throw damaged('an event has impossible values');
    if (kind === 8 || kind === 9 || kind === 0xb) track.events.push({ tick, status, a: first, b: second });
  }
  return track;
}

/** Ticks to seconds, following tempo changes. */
function clock(tempos: { tick: number; us: number }[], division: number): (tick: number) => number {
  if (division & 0x8000) {
    const fps = 256 - (division >> 8), perFrame = division & 255;
    const rate = (fps === 29 ? 30000 / 1001 : fps) * perFrame;
    if (!rate) throw damaged('its time base is missing');
    return (tick) => tick / rate;
  }
  if (!division) throw damaged('its time base is missing');
  const steps = [{ tick: 0, time: 0, per: 500000 / 1e6 / division }];
  for (const { tick, us } of [...tempos].sort((a, b) => a.tick - b.tick)) {
    if (!us) continue;
    const last = steps.at(-1)!;
    steps.push({ tick, time: last.time + (tick - last.tick) * last.per, per: us / 1e6 / division });
  }
  return (tick) => {
    let lo = 0, hi = steps.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (steps[mid]!.tick <= tick) lo = mid; else hi = mid - 1; }
    const s = steps[lo]!;
    return s.time + (tick - s.tick) * s.per;
  };
}

/** Pairs note-ons with note-offs on one channel. The oldest open note of a pitch ends first. */
function pairNotes(events: RawTrack['events'], end: number, time: (tick: number) => number): Note[] {
  const notes: Note[] = [];
  type Open = { start: number; velocity: number };
  const held = new Map<number, Open[]>(), ringing = new Map<number, Open[]>();
  /** How many of a pitch have ended. They stay in the list, because taking the first out of a long one is slow. */
  const ended = new Map<number, number>();
  let pedal = false;
  const add = (map: Map<number, Open[]>, pitch: number, note: Open) => { const l = map.get(pitch); if (l) l.push(note); else map.set(pitch, [note]); };
  const finish = (pitch: number, { start, velocity }: Open, tick: number) => {
    const from = time(start);
    // Some drum hits last a single tick at 15,360 ticks per beat. Only simultaneous on/off needs a fallback.
    notes.push({ start: from, duration: time(tick) - from || 0.001, pitch, velocity });
  };
  const damp = (tick: number) => { for (const [pitch, list] of ringing) for (const n of list) finish(pitch, n, tick); ringing.clear(); };
  for (const { tick, status, a, b } of events) {
    const kind = status >> 4;
    if (kind === 9 && b > 0) {
      // Striking a string again ends what the pedal was holding of it.
      for (const n of ringing.get(a) ?? []) finish(a, n, tick);
      ringing.delete(a);
      add(held, a, { start: tick, velocity: b / 127 });
    } else if (kind === 0xb) {
      if (a === 64) { pedal = b >= 64; if (!pedal) damp(tick); }
    } else {
      const nr = ended.get(a) ?? 0, note = held.get(a)?.[nr];
      if (note) {
        ended.set(a, nr + 1);
        if (pedal) add(ringing, a, note); else finish(a, note, tick);
      }
    }
  }
  // Notes that never ended last until the track does.
  damp(end);
  for (const [pitch, list] of held) for (const n of list.slice(ended.get(pitch))) finish(pitch, n, end);
  return notes.sort((x, y) => x.start - y.start || x.pitch - y.pitch);
}

export function readMidi(bytes: Uint8Array): MidiSong {
  const r = new Reader(bytes);
  if (bytes.length < 14 || r.text(4) !== 'MThd') throw new Error('This is not a MIDI file.');
  const headerSize = r.u32(), headerStart = r.at;
  if (headerSize < 6) throw damaged('its header is too short');
  const format = r.u16(), count = r.u16(), division = r.u16();
  if (format > 2) throw damaged('its format is unknown');
  r.at = headerStart;
  r.take(headerSize);

  const raw: RawTrack[] = [];
  while (raw.length < count && r.end - r.at >= 8) {
    const id = r.text(4), size = r.u32(), start = r.at;
    r.take(size);
    if (id === 'MTrk') raw.push(readTrack(new Reader(bytes, start, start + size)));
  }
  if (raw.length < count) throw damaged(`${count - raw.length} of its ${count} tracks ${count - raw.length === 1 ? 'is' : 'are'} missing`);

  // Tempo lives in any track and applies to all, except in format 2, whose tracks are separate songs.
  const tempos = raw.flatMap((t) => t.tempos);
  const shared = format === 2 ? null : clock(tempos, division);
  const us = [...tempos].sort((a, b) => a.tick - b.tick).find((t) => t.us)?.us;
  const tracks = raw.flatMap((t) => {
    const time = shared ?? clock(t.tempos, division);
    const channels = [...new Set(t.events.filter((e) => e.status >> 4 === 9).map((e) => e.status & 15))].sort((a, b) => a - b);
    return channels.map((c) => ({
      name: t.name, channel: c, notes: pairNotes(t.events.filter((e) => (e.status & 15) === c), t.end, time),
    })).filter((x) => x.notes.length);
  });
  return {
    bpm: us ? inRange(Math.round((6e7 / us) * 1000) / 1000) : null,
    timeSignature: raw.find((t) => t.signature)?.signature ?? null,
    tracks,
  };
}

const PPQ = 960;

const vlq = (n: number): number[] => {
  const out = [n & 127];
  while ((n = Math.floor(n / 128))) out.unshift((n & 127) | 128);
  return out;
};
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** An MTrk chunk from events given in ticks. */
function chunk(name: string, events: { tick: number; data: number[] }[]): number[] {
  const text = [...new TextEncoder().encode(name)];
  const body = [0, 0xff, 3, ...vlq(text.length), ...text];
  let last = 0;
  for (const { tick, data } of events) {
    for (const b of vlq(tick - last)) body.push(b);
    for (const b of data) body.push(b);
    last = tick;
  }
  body.push(0, 0xff, 0x2f, 0);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length)].concat(body);
}

export function writeMidi(song: { bpm: number; timeSignature: [number, number]; tracks: { name: string; drums: boolean; notes: Note[] }[] }): Uint8Array<ArrayBuffer> {
  // Three bytes of microseconds per beat: slower than 3.6 bpm doesn't fit.
  const us = Math.min(0xffffff, Math.max(1, Math.round(6e7 / song.bpm)));
  const tick = (seconds: number) => Math.max(0, Math.round((seconds * 1e6 * PPQ) / us));
  const [beats, unit] = song.timeSignature;
  const chunks = [chunk('', [
    { tick: 0, data: [0xff, 0x51, 3, ...u32(us).slice(1)] },
    { tick: 0, data: [0xff, 0x58, 4, beats, Math.round(Math.log2(unit)), 24, 8] },
  ])];
  let melodic = 0;
  for (const { name, drums, notes } of song.tracks) {
    // Channels repeat after 15 melodic tracks; each still has a track of its own.
    const channel = drums ? 9 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][melodic++ % 15]!;
    const next = new Map<number, number>();
    const events = notes.map(({ start, duration, pitch, velocity }) => ({
      from: tick(start), to: tick(start + duration), key: Math.min(127, Math.max(0, Math.round(pitch))), velocity,
    })).sort((a, b) => b.from - a.from || b.to - a.to).flatMap(({ from, to, key, velocity }) => {
      // Last note first: a note-off names only a pitch, so each note ends where the next of its pitch begins.
      const end = Math.max(from + 1, Math.min(to, next.get(key) ?? Infinity));
      next.set(key, from);
      return [
        { tick: from, on: 1, data: [0x90 | channel, key, Math.min(127, Math.max(1, Math.round(velocity * 127)))] },
        { tick: end, on: 0, data: [0x80 | channel, key, 64] },
      ];
    });
    // At the same moment, notes end before new ones start.
    chunks.push(chunk(name, events.sort((a, b) => a.tick - b.tick || a.on - b.on)));
  }
  return Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, chunks.length >> 8, chunks.length & 255, PPQ >> 8, PPQ & 255].concat(...chunks));
}
