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
import type { AutomationPoint, Mastering, MixRest, Project, Region, RestTrack, Track } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { automationAt, digest, newMastering, regionEnd } from '../model/ops.ts';
import { BANDS, type Kept, type Shares } from './mastering.ts';

const CHUNK = 'olsh';
/** Seconds that effects may go on sounding after what set them off. */
const RING = 3;
/** Later than any song ends. */
const FOREVER = 1e9;

/** Pan is a balance; see `balance` in graph.ts, which also rounds like the nodes do. */
const side = (pan: number, c: 0 | 1): number => Math.SQRT2 * (c ? Math.sin : Math.cos)(((pan + 1) * Math.PI) / 4);

/** Everything between a track's clips and its fader, or nothing when they reach it unchanged. */
function processing(t: Track, bpm: number): string {
  if (t.playback === 'exact' && t.exact) return '';
  const pitch = t.autoPitch?.bypass ? null : t.autoPitch;
  const effects = t.effects.filter((e) => !e.bypass);
  if (t.kind === 'audio' && !pitch && !effects.length) return '';
  const moved = Object.entries(t.automation).filter(([key, points]) => points.length && (key === lane.fxMix || key.startsWith('fx:')));
  return digest(JSON.stringify([bpm, pitch, effects, effects.length ? t.fxMix : 1, moved, t.kind === 'audio' ? null : t.instrument]));
}

/** What a clip plays and where, so that cutting it in two changes nothing. */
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
  return parts.filter((p) => p.to > p.from).map((p) => ({ from: p.from, to: after ? p.to + RING : p.to, what: p.what + after }));
}

/** What a track sounds like up to its sends, short enough to keep with the song. */
export function describeTrack(t: Track, bpm: number, rate: number): RestTrack {
  const after = processing(t, bpm);
  return {
    id: t.id, volume: t.volume, pan: t.pan, volumes: t.automation[lane.volume] ?? [], pans: t.automation[lane.pan] ?? [],
    sounds: t.playback === 'exact' && t.exact
      ? [{ from: 0, to: FOREVER, what: `${t.exact.assetId}@0*1` }]
      : t.regions.filter((r) => !r.muted).flatMap((r) => soundsOf(r, after, rate)),
  };
}

const at = (points: AutomationPoint[], time: number, still: number): number => automationAt(points, time) ?? still;
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** How loud a track still is against what it was, where it still plays the same. Left and right. */
function keptOf(was: RestTrack, now: RestTrack, blocks: number, seconds: number): Kept[number] {
  const ratio = (time: number, c: 0 | 1): number => {
    const before = at(was.volumes, time, was.volume) * side(at(was.pans, time, was.pan), c);
    const after = at(now.volumes, time, now.volume) * side(at(now.pans, time, now.pan), c);
    // Of a side that was silent there is nothing to turn up.
    return Math.abs(after - before) < 1e-9 ? 1 : before > 1e-6 ? after / before : 0;
  };
  const steady = same(was.volumes, now.volumes) && same(was.pans, now.pans)
    && ((was.volume === now.volume && was.pan === now.pan) || (!was.volumes.length && !was.pans.length));
  const unchanged = same(was.sounds, now.sounds);
  if (unchanged && steady) return [ratio(0, 0), ratio(0, 1)];
  const playing = (t: RestTrack, from: number, to: number) => t.sounds
    .filter((s) => s.from < to && s.to > from).map((s) => `${s.what} ${Math.max(from, s.from).toFixed(4)} ${Math.min(to, s.to).toFixed(4)}`).sort().join();
  const out = new Float32Array(blocks * 2);
  for (let b = 0; b < blocks; b++) {
    // The sound around a block matters as well, because blocks fade into each other.
    if (!unchanged && playing(was, (b - 0.5) * seconds, (b + 1.5) * seconds) !== playing(now, (b - 0.5) * seconds, (b + 1.5) * seconds)) continue;
    for (const c of [0, 1] as const) out[b * 2 + c] = ratio((b + 0.5) * seconds, c);
  }
  return out;
}

const described = new WeakMap<Track, { bpm: number; as: RestTrack }>();
const results = new WeakMap<RestTrack, { was: RestTrack; kept: Kept[number] }>();

/** Whether the mix goes through what the rest was measured behind: the learned mastering, or none at all. */
const sameMastering = (m: Mastering | null, rest: MixRest): boolean => (
  rest.mastered ? !!m && !m.bypass && m.preset === 'learned' && !!m.learned : !m || m.bypass
);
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
    if (known?.bpm !== p.bpm) described.set(t, known = { bpm: p.bpm, as: describeTrack(t, p.bpm, rate) });
    let result = results.get(known.as);
    if (result?.was !== was) results.set(known.as, result = { was, kept: keptOf(was, known.as, blocks, shares.block / rate) });
    return result.kept;
  });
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
