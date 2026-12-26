/** Decoded audio of the open project. Holds only what the current playback modes need. */
import type { Id, Project } from '../model/types.ts';
import { isWhole } from './kept.ts';
import type { Shares } from './mastering.ts';
import { encodeWav, type WavBits } from '../export/wav.ts';
import { mp3Trim } from '../export/mp3.ts';
import { encodeWav } from '../export/wav.ts';
import { readWav } from './files.ts';
import { inWords, isNoMemory, needRoom } from './memory.ts';
import { findPcm, listenFor, LONG_SILENCE } from './pcm.ts';
import { clipOf, stored, type AudioSource, type Clip } from './regions.ts';
import { readShares } from './rest.ts';

export type AudioBytes = Blob | ArrayBuffer | Uint8Array<ArrayBuffer>;
/** `done` of `total` files are ready. */
export type LoadProgress = (done: number, total: number) => void;

/** Assets that must be loaded for the project to sound right now. */
export function neededAssets(project: Project): Id[] {
  const ids = new Set<Id>();
  // Also while it isn't what you hear, because undoing an edit can bring it back.
  if (project.exactMix) ids.add(project.exactMix.assetId);
  if (project.exactMix?.rest) ids.add(project.exactMix.rest.assetId);
  for (const t of project.tracks) {
    if (t.playback === 'exact' && t.exact) ids.add(t.exact.assetId);
    if (!isWhole(t)) for (const r of t.regions) if (r.type === 'audio') ids.add(r.assetId);
    // Also next to an original render, because keys can be played by hand at any time.
    if (t.kind !== 'audio') for (const pad of t.instrument?.pads ?? []) ids.add(pad.assetId);
  }
  return [...ids];
}

/** Files decoded side by side. Each needs room for the file, the decoded audio and a copy, and phones have little. */
export const AT_ONCE = navigator.maxTouchPoints > 0 ? 2 : 4;

/** Leave out the long silences of a render. */
export function packSilence(clip: Clip): Clip {
  const { channels, length, sampleRate } = clip;
  const min = LONG_SILENCE * sampleRate;
  const { hear, end } = listenFor(min);
  const left = channels[0]!;
  const right = channels.at(-1)!;
  for (let i = 0; i < length; i++) if (left[i] !== 0 || right[i] !== 0) hear(i);
  const { segments, kept } = end();
  // Copying is only worth it when it frees something.
  if (length - kept < min) return clip;
  return {
    ...clip,
    segments,
    channels: channels.map((_, c) => {
      const packed = new Float32Array(kept);
      for (const s of segments) packed.set(stored(clip, c, s.at, s.at + s.frames), s.from);
      return packed;
    }),
  };
}

function unpack(clip: Clip): AudioBuffer {
  const buffer = new AudioBuffer({ length: clip.length, numberOfChannels: clip.channels.length, sampleRate: clip.sampleRate });
  clip.channels.forEach((_, c) => {
    for (const s of clip.segments) buffer.copyToChannel(stored(clip, c, s.from, s.from + s.frames), c, s.at);
  });
  return buffer;
}

export function part(buffer: AudioBuffer, channels: number, from: number, length: number): AudioBuffer {
  const out = new AudioBuffer({ length, numberOfChannels: channels, sampleRate: buffer.sampleRate });
  for (let c = 0; c < channels; c++) out.copyToChannel(buffer.getChannelData(c).slice(from, from + length), c);
  return out;
}

/** Many mono recordings are saved as stereo; one side is enough. */
export function dropTwin(buffer: AudioBuffer): AudioBuffer {
  if (buffer.numberOfChannels !== 2) return buffer;
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  // A plain loop, because this looks at millions of samples while the page waits.
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return buffer;
  return part(buffer, 1, 0, buffer.length);
}

/**
 * AAC files begin and end with padding. The iTunSMPB tag says how much; some decoders remove it and
 * others don't, which the decoded length tells apart. Returns the frames to keep.
 */
export function aacTrim(bytes: Uint8Array, decoded: number, sampleRate: number): { from: number; length: number } {
  const whole = { from: 0, length: decoded };
  const at = find(bytes, 'iTunSMPB');
  if (at < 0) return whole;
  const text = String.fromCharCode(...bytes.subarray(at, at + 400)).replace(/\0/g, '');
  const m = /[0-9a-f]{8} ([0-9a-f]{8}) ([0-9a-f]{8}) ([0-9a-f]{16})/i.exec(text);
  if (!m) return whole;
  const [delay, padding, real] = m.slice(1).map((x) => parseInt(x, 16)) as [number, number, number];
  // The tag counts samples of the file; decoding may have converted them to our rate.
  for (const rate of new Set([sampleRate, 44100, 48000, 32000, 24000, 22050, 88200, 96000])) {
    const k = sampleRate / rate;
    const near = (frames: number) => Math.abs(decoded - frames * k) <= 64;
    if (near(real)) return whole;
    if (near(delay + real + padding) || near(delay + real)) {
      const from = Math.round(delay * k);
      return { from, length: Math.min(Math.round(real * k), decoded - from) };
    }
    if (near(real + padding)) return { from: 0, length: Math.round(real * k) };
  }
  // Some decoders add or leave out a block at the end; the padding at the start is there all the same.
  const extra = decoded - real;
  return extra >= delay && extra <= delay + padding + 2048 ? { from: delay, length: real } : whole;
}

function find(bytes: Uint8Array, text: string): number {
  const first = text.charCodeAt(0);
  for (let i = bytes.indexOf(first); i >= 0; i = bytes.indexOf(first, i + 1)) {
    let n = 1;
    while (n < text.length && bytes[i + n] === text.charCodeAt(n)) n++;
    if (n === text.length) return i;
  }
  return -1;
}

/** What this browser's decoder makes of a WAV file with these values. */
async function decoded(decoder: BaseAudioContext, all: Float32Array<ArrayBuffer>, bits: WavBits): Promise<Float32Array> {
  const file = encodeWav({ length: all.length, numberOfChannels: 1, sampleRate: decoder.sampleRate, getChannelData: () => all } as unknown as AudioBuffer, bits);
  return (await decoder.decodeAudioData(await file.arrayBuffer())).getChannelData(0).slice();
}

const tables = new Map<number, Promise<Float32Array | null>>();
const every16 = () => Float32Array.from({ length: 65536 }, (_, i) => (i - 32768) / 32768);
/**
 * What this browser's decoder makes of each 16-bit value: not all divide by the same number. So a file read here plays
 * the same samples as a decoded one. Null when its answer makes no sense.
 */
function valuesOf(decoder: BaseAudioContext): Promise<Float32Array | null> {
  const { sampleRate } = decoder;
  let table = tables.get(sampleRate);
  if (!table) {
    const all = every16();
    table = decoded(decoder, all, 16).then((values) => {
      return values.length === all.length && values.every((v, i) => Math.abs(v - all[i]!) < 1e-4) && values[32768] === 0 ? values : null;
    }).catch(() => null);
    tables.set(sampleRate, table);
  }
  return table;
}

const exact = new Map<string, Promise<boolean>>();
/** Whether whole numbers of so many bits come back from a file exactly as they were. Not every browser divides them alike. */
function isExact(decoder: BaseAudioContext, bits: 16 | 24): Promise<boolean> {
  const key = `${bits} ${decoder.sampleRate}`;
  let known = exact.get(key);
  if (!known) {
    // Of the 24-bit ones, all the smallest and some of every size.
    const all = bits === 16 ? every16() : Float32Array.from({ length: 131072 }, (_, i) => (i < 65536 ? i - 32768 : (i - 98304) * 256 + (i * 167 & 255)) / 2 ** 23);
    known = (bits === 16 ? valuesOf(decoder) : decoded(decoder, all, 24))
      .then((values) => values?.length === all.length && values.every((v, i) => Object.is(v, all[i])), () => false);
    exact.set(key, known);
  }
  return known;
}

const toBuffer = async (bytes: AudioBytes): Promise<ArrayBuffer> => {
  if (bytes instanceof Blob) return bytes.arrayBuffer();
  // Decoding takes the memory away from its owner, so give it a copy.
  return bytes instanceof Uint8Array ? bytes.slice().buffer : bytes.slice(0);
};

export class AudioStore implements AudioSource {
  private readonly fetchBytes: (id: Id) => Promise<AudioBytes | undefined>;
  private readonly decoder: BaseAudioContext;
  private readonly loaded = new Map<Id, AudioBuffer | Clip>();
  private readonly loading = new Map<Id, Promise<void>>();
  /** Files put here that the project storage may not have yet. */
  private readonly own = new Map<Id, AudioBytes>();
  /** What files of a rest say besides their sound. */
  private readonly parts = new Map<Id, Shares>();
  /** Recordings with no file behind them. They can't be decoded again, so they stay. */
  private readonly keep = new Set<Id>();
  private wanted: ReadonlySet<Id> | null = null;
  /** What the open song has lost. Told once, and not tried again until it is put here or the song is opened anew. */
  private readonly lost = new Set<Id>();
  private song: Id | null = null;

  /** `fetchBytes` finds the file of an asset, normally in the project storage. */
  constructor(fetchBytes: (id: Id) => Promise<AudioBytes | undefined> = async () => undefined, sampleRate = 44100) {
    this.fetchBytes = fetchBytes;
    this.decoder = new OfflineAudioContext(1, 1, sampleRate);
  }

  /** The audio, if loaded. Builds a full copy when silences were left out, so don't hold on to it. */
  get(id: Id): AudioBuffer | undefined {
    const x = this.loaded.get(id);
    return x && 'segments' in x ? unpack(x) : x;
  }

  clip(id: Id): Clip | undefined {
    const x = this.loaded.get(id);
    return x && ('segments' in x ? x : clipOf(x));
  }

  /** Which track the rest of an imported song belongs to, when `id` is one. */
  shares = (id: Id): Shares | undefined => this.parts.get(id);
  has = (id: Id): boolean => this.loaded.has(id);
  needed = neededAssets;

  /** The sounds as they are loaded now, for work that goes on while the song changes. */
  hold(): AudioSource {
    const loaded = new Map(this.loaded);
    const parts = new Map(this.parts);
    const clip = (id: Id) => { const x = loaded.get(id); return x && ('segments' in x ? x : clipOf(x)); };
    return { clip, get: (id) => { const x = loaded.get(id); return x && 'segments' in x ? unpack(x) : x; }, shares: (id) => parts.get(id) };
  }

  async load(id: Id): Promise<AudioBuffer> {
    await this.ensure(id, false);
    return this.get(id)!;
  }

  /** Seconds of sound in a file that was put here. It stays loaded, for `adopt`. */
  async duration(id: Id): Promise<number> {
    await this.ensure(id, true);
    const { length, sampleRate } = this.clip(id)!;
    return length / sampleRate;
  }

  /** Take over what another store has loaded, so nothing is decoded twice. `names` pairs the names here with those there. */
  adopt(from: AudioStore, names: Iterable<readonly [Id, Id]>): void {
    for (const [id, name] of names) {
      const x = from.loaded.get(name);
      if (x) this.loaded.set(id, x);
    }
  }

  /** The fewest bits of a WAV file that gives back these very samples when it is read here. Most microphones have 16 or 24. */
  async bitsFor(audio: AudioBuffer): Promise<WavBits> {
    let bits: WavBits = 16;
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        const v = data[i]! * 2 ** 23;
        // Whole numbers have no -0.
        if ((v | 0) !== v || v >= 2 ** 23 || v < -(2 ** 23) || (v === 0 && Object.is(v, -0))) return 32;
        if (v & 255) bits = 24;
      }
    }
    if (bits === 16 && await isExact(this.decoder, 16)) return 16;
    return await isExact(this.decoder, 24) ? 24 : 32;
  }

  /** Add a file, or a finished recording. A file replaces the recording it was saved from. */
  put(id: Id, audio: AudioBytes | AudioBuffer): void {
    this.lost.delete(id);
    if (audio instanceof AudioBuffer) {
      this.loaded.set(id, dropTwin(audio));
      this.keep.add(id);
      return;
    }
    if (!this.keep.delete(id)) this.loaded.delete(id);
    this.own.set(id, audio);
  }

  /** Release what was loaded for something other than playing the project. */
  tidy(): void {
    for (const id of this.loaded.keys()) if (this.wanted && !this.wanted.has(id) && !this.keep.has(id)) {
      this.loaded.delete(id);
      this.parts.delete(id);
    }
  }

  /**
   * Load what the project needs and release everything else. Files that can't be read don't stop the
   * others; the error names them afterwards, once for as long as the song stays open.
   */
  async loadProject(project: Project, onProgress: LoadProgress = () => {}): Promise<void> {
    if (project.id !== this.song) this.lost.clear();
    this.song = project.id;
    const ids = neededAssets(project);
    this.wanted = new Set(ids);
    this.tidy();
    // Only whole renders can have silences left out; clips and pads need their audio in one piece.
    const whole = new Set(neededAssets({
      ...project, exactMix: null, tracks: project.tracks.map((t) => (t.playback === 'exact' && t.exact ? { ...t, exact: null, regions: isWhole(t) ? [] : t.regions } : t)),
    }));
    const queue = ids.filter((id) => {
      if (this.lost.has(id)) return false;
      const x = this.loaded.get(id);
      return !x || (whole.has(id) && 'segments' in x);
    });
    const failed: string[] = [];
    let done = ids.length - queue.length;
    onProgress(done, ids.length);
    const next = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        if (!this.wanted?.has(id)) continue;
        try {
          await this.ensure(id, !whole.has(id));
        } catch (error) {
          this.lost.add(id);
          if (isNoMemory(error)) {
            // The others would only fail as well, and again with every edit.
            for (const other of queue.splice(0)) this.lost.add(other);
            throw inWords(error, 'There isn\'t enough free memory for all sounds of this song, so some of its tracks are silent.');
          }
          failed.push(`"${project.assets[id]?.name ?? id}"`);
        }
        onProgress(++done, ids.length);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    if (failed.length) throw new Error(`This audio is missing or damaged: ${failed.join(', ')}. Its clips stay where they are, without sound; everything else plays. If you still have the files, add them again.`);
  }

  private async ensure(id: Id, pack: boolean): Promise<void> {
    await this.loading.get(id)?.catch(() => {});
    const x = this.loaded.get(id);
    if (x && (pack || !('segments' in x))) return;
    const work = this.decode(id, pack).finally(() => this.loading.delete(id));
    this.loading.set(id, work);
    await work;
  }

  private async decode(id: Id, pack: boolean): Promise<void> {
    const bytes = this.own.get(id) ?? await this.fetchBytes(id);
    if (!bytes) throw new Error('This audio is missing from the project. Import the file again.');
    if (pack) {
      const { sampleRate } = this.decoder;
      const blob = bytes instanceof Blob ? bytes : new Blob([bytes]);
      const pcm = await findPcm(blob, sampleRate);
      const values = pcm && await valuesOf(this.decoder);
      if (values) {
        const shares = readShares(await blob.slice(0, pcm.at).arrayBuffer());
        if (shares) this.parts.set(id, shares);
        // Rendering needs two mixes as long as the song next. Better to find out now than when there is no way back.
        needRoom(2 * 2 * 4 * pcm.frames);
        this.loaded.set(id, { ...await readWav(blob, pcm, sampleRate), values });
        return;
      }
    }
    const file = await toBuffer(bytes);
    // Tags are read first, because decoding takes the file's memory.
    const trim = tagged(file);
    const ours = mp3Trim(file);
    const shares = readShares(file);
    if (shares) this.parts.set(id, shares);
    let buffer: AudioBuffer;
    const size = file.byteLength;
    try {
      buffer = await this.decoder.decodeAudioData(file);
    } catch {
      // Browsers give the same answer when the memory is full. Compressed sound gets about 24 times as large.
      needRoom(size * 24);
      throw new Error('This audio file can\'t be read. Convert it to WAV or MP3 and import it again.');
    }
    if (trim || ours) {
      const { from, length } = ours ? ours(buffer.length, buffer.sampleRate) : aacTrim(trim!, buffer.length, buffer.sampleRate);
      if (length > 0 && length < buffer.length) buffer = part(buffer, buffer.numberOfChannels, from, length);
    }
    buffer = dropTwin(buffer);
    const clip = pack ? packSilence(clipOf(buffer)) : null;
    this.loaded.set(id, clip && clip !== clipOf(buffer) ? clip : buffer);
  }
}

/** The part of the file around its iTunSMPB tag, if it has one. */
function tagged(file: ArrayBuffer): Uint8Array | null {
  const bytes = new Uint8Array(file);
  // Uncompressed audio has no padding, and searching it would take a while.
  if (find(bytes.subarray(0, 4), 'RIFF') === 0) return null;
  const at = find(bytes, 'iTunSMPB');
  return at < 0 ? null : bytes.slice(at, at + 400);
}
