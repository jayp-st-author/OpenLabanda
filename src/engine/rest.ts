/**
 * The rest of an imported song: the original app's finished mix minus our own mix of the untouched tracks.
 *
 * No mixer repeats another one exactly. Its effects may sound a little different each time, its mastering has
 * details of its own, and its file is compressed. The rest holds all of that, so tracks and rest together are
 * the finished mix, sample for sample. After an edit the rest keeps playing, and everything that wasn't edited
 * keeps its sound. Only the part of the rest that belongs to the edited track has to follow the edit.
 *
 * Which part that is can't be known, but estimated: for each block of time and each band, a track owns as much
 * of the rest as its loudness and its unlikeness to the finished mix suggest. `src/import/rest.ts` measures
 * these shares. They travel inside the WAV file of the rest, as a chunk `olsh`: the number of tracks and the
 * frames per block (32 bits each), then a byte for every block, band, side (left, right) and track.
 */
import type { AutomationPoint, Bus, Mastering, MixRest, Project, Region, RestTrack, Track } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { automationAt, digest, newMastering, regionEnd, straightPoints, thawed } from '../model/ops.ts';
import { BANDS, type Kept, type Shares } from './mastering.ts';

/**
 * Raise this when anything of ours sounds different than before: the mixer, an effect, an instrument, tuning or
 * stretching. A rest only completes the mixer it was measured with, so songs then measure theirs again.
 */
export const MIXER = 2;
/** Whether the rest was measured with the mixer of now, or a newer one. */
export const isCurrent = (rest: MixRest): boolean => (rest.mixer ?? 0) >= MIXER;

const CHUNK = 'olsh';
/** Seconds that effects may go on sounding after what set them off. */
const RING = 3;
/** Later than any song ends. */
const FOREVER = 1e9;
/** A part of the rest never gets louder than this many times, because a trace of the other tracks comes with it. */
const LOUDER = 4;

/** Pan is a balance; see `balance` in graph.ts, which also rounds like the nodes do. */
export const side = (pan: number, c: 0 | 1): number => Math.SQRT2 * (c ? Math.sin : Math.cos)(((pan + 1) * Math.PI) / 4);

/** Everything between a track's clips and its fader, or nothing when they reach it unchanged. */
function processing(t: Track, bpm: number): string {
  if (t.playback === 'exact' && t.exact) return '';
  const pitch = t.autoPitch?.bypass ? null : t.autoPitch;
  const effects = t.effects.filter((e) => !e.bypass);
  if (t.kind === 'audio' && !pitch && !effects.length) return '';
  const moved = Object.entries(t.automation).filter(([key, points]) => points.length && (key === lane.fxMix || key.startsWith('fx:')));
  return digest(JSON.stringify([bpm, pitch, effects, effects.length ? t.fxMix : 1, moved, t.kind === 'audio' ? null : t.instrument]));
}

/** Where a track goes besides its fader. What comes back from there is in the rest as well. */
function sending(t: Track, buses: Bus[]): string {
  const open = t.sends.flatMap((s) => {
    const moved = t.automation[lane.send(s.busId)];
    const bus = buses.find((b) => b.id === s.busId);
    return bus && (s.level > 0 || moved?.length) ? [[s.level, moved, bus.returnLevel, bus.effects.filter((e) => !e.bypass)]] : [];
  });
  return open.length ? digest(JSON.stringify(open)) : '';
}

/** What a clip plays and where. */
function soundsOf(r: Region, after: string, rate: number): RestTrack['sounds'] {
  const end = regionEnd(r);
  const { id: _id, name: _name, start, duration, fadeIn, fadeOut, muted: _muted, ...rest } = r;
  let what: string;
  if (r.type === 'audio' && r.playbackRate === 1 && !r.loopLength && !r.pitchShift && !r.reversed && !r.pitchEdits?.length) {
    what = `${r.assetId}@${Math.round((start - r.offset) * rate)}*${r.gain}`;
  } else {
    // Anything more special only counts as the same while the whole clip is.
    what = digest(JSON.stringify([rest, start, duration]));
  }
  const parts = [
    { from: start, to: start + fadeIn, what: `${what}/${start}+${fadeIn}` },
    { from: start + fadeIn, to: end - fadeOut, what },
    { from: end - fadeOut, to: end, what: `${what}\\${end}-${fadeOut}` },
  ];
  return parts.filter((p) => p.to > p.from).map((p) => ({ ...p, what: p.what + after }));
}

/** What a track sounds like, short enough to keep with the song. A frozen one sounds like what it was made from. */
export function describeTrack(track: Track, { bpm, buses }: Pick<Project, 'bpm' | 'buses'>, rate: number): RestTrack {
  const t = thawed(track);
  const after = processing(t, bpm) + sending(t, buses);
  return {
    id: t.id, volume: t.volume, pan: t.pan, volumes: t.automation[lane.volume] ?? [], pans: t.automation[lane.pan] ?? [],
    ring: after ? RING : 0,
    sounds: t.playback === 'exact' && t.exact
      ? [{ from: 0, to: FOREVER, what: `${t.exact.assetId}@0*1${after}` }]
      : t.regions.filter((r) => !r.muted).flatMap((r) => soundsOf(r, after, rate)),
  };
}

const at = (points: AutomationPoint[], time: number, still: number): number => automationAt(points, time) ?? still;
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The stretches of time in which two tracks don't play the same. Where cuts are makes no difference. */
function changes(was: RestTrack, now: RestTrack): { from: number; to: number }[] {
  const edges = [[was, 1], [now, -1]].flatMap(([t, n]) => (t as RestTrack).sounds.flatMap((s) => [
    { at: s.from, what: s.what, n: n as number }, { at: s.to, what: s.what, n: -(n as number) },
  ])).sort((a, b) => a.at - b.at);
  /** What only one of the two plays at the moment. */
  const odd = new Map<string, number>();
  const out: { from: number; to: number }[] = [];
  edges.forEach(({ at: to, what, n }, i) => {
    const from = edges[i - 1]?.at ?? to;
    // Times are rounded a little differently before and after a cut.
    if (odd.size && to - from > 1e-4) out.push({ from, to });
    const count = (odd.get(what) ?? 0) + n;
    if (count) odd.set(what, count);
    else odd.delete(what);
  });
  return out;
}

/** How loud a track still is against what it was, where it still plays the same. Left and right. */
function keptOf(was: RestTrack, now: RestTrack, blocks: number, seconds: number): Kept[number] {
  const [wasLoud, nowLoud] = [was, now].map((t) => straightPoints(lane.volume, t.volumes)) as [AutomationPoint[], AutomationPoint[]];
  const ratio = (time: number, c: 0 | 1): number => {
    const before = at(wasLoud, time, was.volume) * side(at(was.pans, time, was.pan), c);
    const after = at(nowLoud, time, now.volume) * side(at(now.pans, time, now.pan), c);
    // Of a side that was silent there is nothing to turn up.
    return Math.abs(after - before) < 1e-9 ? 1 : before > 1e-6 ? Math.min(LOUDER, after / before) : 0;
  };
  const steady = same(was.volumes, now.volumes) && same(was.pans, now.pans)
    && ((was.volume === now.volume && was.pan === now.pan) || (!was.volumes.length && !was.pans.length));
  const changed = changes(was, now);
  const still = [ratio(0, 0), ratio(0, 1)] as const;
  if (!changed.length && steady) return [...still];
  const out = new Float32Array(blocks * 2);
  for (let b = 0; b < blocks; b++) for (const c of [0, 1] as const) out[b * 2 + c] = steady ? still[c] : ratio((b + 0.5) * seconds, c);
  const ring = Math.max(was.ring, now.ring);
  const sounds = was.sounds.toSorted((a, b) => a.from - b.from);
  let next = 0;
  for (const { from, to } of changed) {
    // What rings on in the finished mix goes with the sound before it, up to the track's next one.
    while (next < sounds.length && sounds[next]!.to <= to + 1e-3) next++;
    const after = sounds[next]?.from ?? Infinity;
    // The sound around a block matters as well, because blocks fade into each other.
    out.fill(0, 2 * Math.max(0, Math.floor(from / seconds - 0.5)), 2 * Math.max(0, Math.ceil(Math.max(to + ring, after) / seconds + 0.5)));
  }
  return out;
}

const described = new WeakMap<Track, { bpm: number; buses: Bus[]; as: RestTrack }>();
const results = new WeakMap<RestTrack, { was: RestTrack; kept: Kept[number] }>();

/** Whether the mix goes through what the rest was measured behind: the learned mastering, or none at all. */
const sameMastering = (m: Mastering | null, rest: MixRest): boolean => (
  rest.mastered ? !!m && !m.bypass && m.preset === 'learned' && !!m.learned : !m || m.bypass
);
/** Whether anything of the finished mix still sounds along with the tracks. */
export const restFits = (p: Project): boolean => !!p.exactMix?.rest && sameMastering(p.mastering, p.exactMix.rest);
/** A song without mastering still needs its step to join tracks and rest. */
export const UNMASTERED: Mastering = { ...newMastering('balanced'), bypass: true };

/** How much of each track's part of the rest belongs to the song as it is now. Null when none of it fits any more. */
export function keptParts(p: Project, rest: MixRest, shares: Shares, rate: number): Kept | null {
  if (!sameMastering(p.mastering, rest) || shares.tracks !== rest.tracks.length) return null;
  const blocks = shares.data.length / (shares.tracks * BANDS * 2);
  const solo = p.tracks.some((t) => t.solo);
  return rest.tracks.map((was) => {
    const t = p.tracks.find((x) => x.id === was.id);
    if (!t || t.muted || (solo && !t.solo)) return [0, 0];
    let known = described.get(t);
    if (known?.bpm !== p.bpm || known.buses !== p.buses) described.set(t, known = { bpm: p.bpm, buses: p.buses, as: describeTrack(t, p, rate) });
    let result = results.get(known.as);
    if (result?.was !== was) results.set(known.as, result = { was, kept: keptOf(was, known.as, blocks, shares.block / rate) });
    return result.kept;
  });
}

/** Seconds into the song until which any of the rest is still heard. It ends with the clips when a song was cut short. */
export function restEnd(kept: Kept | null, shares: Shares, { length, sampleRate }: { length: number; sampleRate: number }): number {
  if (!kept) return 0;
  const { tracks, block, data } = shares;
  const row = BANDS * 2 * tracks;
  for (let b = data.length / row - 1; b >= 0; b--) {
    for (let t = 0; t < tracks; t++) {
      const k = kept[t]!;
      const i = k.length > 2 ? b * 2 : 0;
      if (!k[i] && !k[i + 1]) continue;
      // Left and right take turns.
      for (let n = 0; n < BANDS * 2; n++) if (k[i + (n % 2)] && data[b * row + n * tracks + t]) return Math.min(length, (b + 1) * block) / sampleRate;
    }
  }
  return 0;
}

// --- The file -------------------------------------------------------------------------------------

/** Put the shares into a 16-bit WAV file made by `encodeWav`. Other programs skip the chunk. */
export function addShares(wav: Blob, { tracks, block, data }: Shares): Blob {
  const pad = data.length % 2;
  const size = 8 + data.length;
  const head = new DataView(new ArrayBuffer(16));
  [...CHUNK].forEach((c, i) => head.setUint8(i, c.charCodeAt(0)));
  head.setUint32(4, size, true);
  head.setUint32(8, tracks, true);
  head.setUint32(12, block, true);
  const riff = new DataView(new ArrayBuffer(4));
  riff.setUint32(0, wav.size - 8 + 16 + data.length + pad, true);
  return new Blob([
    wav.slice(0, 4), riff.buffer as ArrayBuffer, wav.slice(8, 36), head.buffer as ArrayBuffer, data as Uint8Array<ArrayBuffer>, new Uint8Array(pad), wav.slice(36),
  ], { type: 'audio/wav' });
}

export function readShares(file: ArrayBuffer): Shares | null {
  const view = new DataView(file);
  const name = (i: number) => String.fromCharCode(view.getUint8(i), view.getUint8(i + 1), view.getUint8(i + 2), view.getUint8(i + 3));
  if (file.byteLength < 44 || name(0) !== 'RIFF') return null;
  for (let i = 12; i + 16 <= file.byteLength;) {
    const [id, size] = [name(i), view.getUint32(i + 4, true)];
    if (id === CHUNK && i + 8 + size <= file.byteLength) {
      const [tracks, block] = [view.getUint32(i + 8, true), view.getUint32(i + 12, true)];
      const data = new Uint8Array(file.slice(i + 16, i + 8 + size));
      return tracks > 0 && block > 0 && data.length % (tracks * BANDS * 2) === 0 ? { tracks, block, data } : null;
    }
    // It comes before the sound, so there is no need to look past that.
    if (id === 'data') return null;
    i += 8 + size + (size % 2);
  }
  return null;
}
