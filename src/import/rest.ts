/** Measure the rest of an imported song and whose it is; see src/engine/rest.ts for what that means. */
import type { Id, MixRest, Project, Track } from '../model/types.ts';
import { digest, isAudible } from '../model/ops.ts';
import { createGraph, isPlain, openSends, type GraphDeps } from '../engine/graph.ts';
import type { Shares } from '../engine/mastering.ts';
import { renderProject } from '../engine/offline.ts';
import { pacer } from '../engine/pacer.ts';
import { copyPieces, type Piece } from '../engine/plain.ts';
import type { AudioSource } from '../engine/regions.ts';
import { addShares, describeTrack, MIXER } from '../engine/rest.ts';
import { withoutOff } from './dry.ts';
import { dryMixes } from './finish.ts';
import { type Lane, openLanes } from './lanes.ts';
import { BLOCK, CHECK, type Fader, PART, type Sound, STRIDE } from './rest-parts.ts';

/** What even a track that sounds the same adds to the rest, because mastering and compression aren't exact. */
const ALWAYS = 0.02;

/** One WAV file out of several of the same kind. The size in its first line is left to `addShares`. */
function joined(files: Blob[]): Blob {
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, files.reduce((sum, f) => sum + f.size - 44, 0), true);
  return new Blob([files[0]!.slice(0, 40), size.buffer as ArrayBuffer, ...files.map((f) => f.slice(44))]);
}

/** Holds on to the buffer as well, because the audio library of the tests frees the memory of both together. */
const sidesOf = (of: AudioBuffer) => ({ of, data: Array.from({ length: Math.min(2, of.numberOfChannels) }, (_, c) => of.getChannelData(c)) });
/** A copy to give away. */
const cut = ({ data }: ReturnType<typeof sidesOf>, from: number, to: number): Sound => data.map((x) => x.slice(from, to));

/** How loud a track is in each block and band, times how little of that is in the finished mix. Writes over `level`. */
function weighed({ level, power, both }: { level: Float32Array; power: Float64Array; both: Float64Array }, gains: Float32Array, masterVolume: number): Float32Array {
  const [there, meant] = [new Float64Array(STRIDE), new Float64Array(STRIDE)];
  for (let i = 0; i < gains.length; i++) {
    const g = gains[i]! * masterVolume;
    there[i % STRIDE]! += both[i]! * g;
    meant[i % STRIDE]! += power[i]! * g * g;
  }
  // Sound that isn't in the finished mix the way we play it leaves twice its power in the rest: theirs and ours.
  const unlike = there.map((v, i) => ALWAYS + 2 * (1 - Math.min(1, Math.max(0, v / Math.max(1e-12, meant[i]!)))));
  for (let i = 0; i < level.length; i++) level[i]! *= unlike[i % STRIDE]!;
  return level;
}

/** Split one block between the tracks. In `last` is whose each band was before, and stays that where there is only silence. */
function split(levels: Float32Array[], block: number, last: Uint8Array): void {
  const tracks = levels.length;
  const near = new Float64Array(tracks);
  for (let i = 0; i < STRIDE; i++) {
    const p = block * STRIDE + i;
    let sum = 0;
    for (let t = 0; t < tracks; t++) {
      const x = levels[t]!;
      // Blocks fade into each other, so a little of the neighbours counts as well.
      const v = x[p]! + 0.25 * ((p >= STRIDE ? x[p - STRIDE]! : 0) + (p + STRIDE < x.length ? x[p + STRIDE]! : 0));
      near[t] = v;
      sum += v;
    }
    // Below about -115 dB there is nothing to go by.
    if (sum > 1e-6) for (let t = 0; t < tracks; t++) last[i * tracks + t] = Math.round((255 * near[t]!) / sum);
  }
}

export interface RestOptions {
  deps?: GraphDeps;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/** Songs that have nothing to do with each other stay below this. The original app can play a loud track quite differently in its mix than in its own file, which leaves less than 0.4. */
const SAME_SONG = 0.1;

/**
 * `project` is the song as it was imported, with all its sounds loaded; `mix` the finished mix. Null when the
 * two have too little in common.
 */
export async function measureRest(project: Project, audio: AudioSource, mix: AudioBuffer, options: RestOptions = {}): Promise<{ rest: MixRest; file: Blob } | null> {
  options.signal?.throwIfAborted();
  const { deps, onProgress = () => {} } = options;
  const { sampleRate } = mix;
  const { delay, masterVolume, untouched } = project.exactMix!;
  const finished = sidesOf(mix);
  const learned = project.mastering?.preset === 'learned' && !project.mastering.bypass ? project.mastering : null;
  const shift = Math.round(delay * sampleRate);
  const length = mix.length - shift;
  const blocks = Math.ceil(length / BLOCK);
  const parts = Math.ceil(blocks / PART);
  const heard = project.tracks.filter((t) => isAudible(project, t) && (t.playback === 'exact' || t.regions.length));

  // Whatever happens, nothing goes on in the background afterwards.
  const control = new AbortController();
  const { signal } = control;
  const stop = () => control.abort(options.signal!.reason);
  options.signal?.addEventListener('abort', stop, { once: true });
  const breathe = pacer();
  const rest = async () => { await breathe(); signal.throwIfAborted(); };
  const only = { includeMaster: false, tail: 0, sampleRate, deps, signal };
  let done = 0;
  try {
    const lanes = openLanes([sampleRate, masterVolume, learned], control);
    /** Go through the song in parts, each always in the same lane. */
    const each = (work: (part: number, from: number, to: number, lane: Lane) => Promise<void>) => Promise.all(lanes.map(async (lane, n) => {
      for (let part = n; part < parts; part += lanes.length) {
        await rest();
        await work(part, part * PART * BLOCK, (part + 1) * PART * BLOCK, lane);
        onProgress(++done / (parts * (heard.length + 3)));
      }
    }));
    /** Every other job of a part needs this one done first. */
    const begun = each((part, from, to, lane) => lane('mix', part, cut(finished, from + shift, to + shift)));

    /** The rest itself. Without a file when the mixes have too little in common. */
    const subtract = async () => {
      // As long as the finished mix: what our effects let ring after the last clip would otherwise count as missing, and play twice.
      const dry = sidesOf((untouched && dryMixes.get(untouched)) ?? await renderProject(project, audio, { ...only, start: 0, end: length / sampleRate }));
      if (untouched) dryMixes.delete(untouched);
      const gains = new Float32Array((parts * PART * STRIDE) / CHECK);
      const sums = { peak: 1e-9, mine: 1e-12, theirs: 1e-12, product: 0 };
      await each(async (part, from, to, lane) => {
        const lead = Math.min(from, BLOCK);
        const x = await lane('subtract', part, Math.min(to, length) - from, cut(finished, from + shift, to + shift), cut(dry, from - lead, to + BLOCK), lead);
        gains.set(x.gains, (part * PART * STRIDE) / CHECK);
        sums.peak = Math.max(sums.peak, x.peak);
        sums.mine += x.mineSquared;
        sums.theirs += x.theirsSquared;
        sums.product += x.product;
      });
      const files: Blob[] = [];
      const alike = sums.product / Math.sqrt(sums.mine * sums.theirs) >= SAME_SONG;
      if (alike) await each(async (part, _from, _to, lane) => { files[part] = await lane('file', part, sums.peak); });
      return { files, gains, peak: sums.peak };
    };

    const measured = new Map<Track, { level: Float32Array; power: Float64Array; both: Float64Array }>();
    const measure = async (t: Track, sound: (from: number, to: number) => Piece[], fader?: Fader, values?: Float32Array) => {
      await begun;
      const size = parts * PART * STRIDE;
      const all = { level: new Float32Array(size), power: new Float64Array(size / CHECK), both: new Float64Array(size / CHECK) };
      await each(async (part, from, to, lane) => {
        const end = Math.min(to, length);
        const pieces = sound(from, end);
        if (!pieces.length) return;
        const x = await lane('track', part, pieces, end - from, fader, values?.slice());
        all.level.set(x.level, part * PART * STRIDE);
        all.power.set(x.power, (part * PART * STRIDE) / CHECK);
        all.both.set(x.both, (part * PART * STRIDE) / CHECK);
      });
      measured.set(t, all);
    };
    // Recordings that only go through their fader need no render. The mixer still finds and stretches what they play.
    const isDirect = (t: Track) => isPlain(withoutOff(t)) && !openSends(t).some((s) => project.buses.some((b) => b.id === s.busId));
    const phone = navigator.maxTouchPoints > 0;
    /** Two tracks at once, so that no worker waits for the last one to finish a track. */
    const twice = (work: () => Promise<void>) => Promise.all(Array.from({ length: phone ? 1 : 2 }, work));
    const plain = heard.filter(isDirect);
    const direct = (async () => {
      const ctx = new OfflineAudioContext(2, 128, sampleRate);
      await twice(async () => {
        for (let t = plain.shift(); t; t = plain.shift()) {
          const bare = withoutOff(t);
          const graph = await createGraph(ctx, { ...project, tracks: [bare], buses: [], exactMix: null }, audio, { deps, includeMaster: false, render: true });
          const { volume, pan, volumes, pans } = describeTrack(t, project, sampleRate);
          await measure(t, (from, to) => copyPieces(graph.pieces(bare, from, to)), { volume, pan, volumes, pans }, graph.values);
          graph.dispose();
          if (graph.starved.size) throw new Error(`Some audio of "${t.name}" isn't loaded.`);
        }
      });
    })();
    // Never more than two at once, because each render takes as much memory as two finished mixes.
    const others = heard.filter((t) => !isDirect(t));
    const renders = () => twice(async () => {
      for (let t = others.shift(); t; t = others.shift()) {
        const alone = sidesOf(await renderProject(project, audio, { ...only, end: length / sampleRate, onlyTracks: [t.id] }));
        await measure(t, (from, to) => [{ at: 0, channels: cut(alone, from, to) }]);
      }
    });
    // On a phone, and when our own mix takes a render as well, they wait until that mix is gone.
    const early = untouched && dryMixes.has(untouched) && !phone ? renders() : null;
    // Waited for below. Until then, a failure in here is no accident nobody knows of.
    for (const work of [direct, early]) work?.catch(() => {});
    await begun;
    const { files, gains, peak } = await subtract();
    if (!files.length) return null;
    await direct;
    await (early ?? renders());

    const levels = heard.map((t) => weighed(measured.get(t)!, gains, masterVolume));
    const tracks = levels.length;
    const data = new Uint8Array(blocks * STRIDE * tracks);
    /** Whose each band was last. What rings on there after our own tracks are silent is theirs as well. */
    const last = new Uint8Array(STRIDE * tracks);
    for (let b = 0; b < blocks; b++) {
      await rest();
      split(levels, b, last);
      data.set(last, b * STRIDE * tracks);
    }
    const shares: Shares = { tracks, block: BLOCK, data };
    const assetId: Id = `rest-${digest(`${project.id} ${project.exactMix!.assetId} ${project.exactMix!.signature} ${MIXER}`)}`;
    return {
      file: addShares(joined(files), shares),
      rest: { assetId, mixer: MIXER, gain: peak, mastered: !!learned, tracks: heard.map((t) => describeTrack(t, project, sampleRate)) },
    };
  } finally {
    options.signal?.removeEventListener('abort', stop);
    control.abort();
  }
}
