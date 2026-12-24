/**
 * A made-up BandLab export: complex, complete with sound, and the same every time.
 *
 * The renders are plain tones standing in for BandLab's: they follow the clips (offset, loop, rate,
 * pitch, gain, fades) and the notes, but not the effects. The mixdown is the sum of
 * render x volume(t) x pan, times the master volume, with the pan law of a browser's
 * StereoPannerNode; sends are not in it. As in real exports, renders end with their last clip, clip
 * where they are too loud, and the mastered mix runs 44 samples late.
 */
import { createZip } from '../../exporter/core.js';

export const RATE = 44100;
export const MIX_DELAY = 44;
type Json = Record<string, unknown>;
type Points = { position: number; value: number }[];
interface TestNote { beat: number; beats: number; pitch: number; velocity: number }

const bytes = (...parts: (string | number[])[]) =>
  parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p));
const be = (value: number, size: number) => Array.from({ length: size }, (_, i) => (value >>> (8 * (size - 1 - i))) & 255);
const varLength = (v: number): number[] => (v < 128 ? [v] : [...varLength(v >>> 7).map((b) => b | 128), v & 127]);

/** A standard MIDI file with one track. `bpm` null leaves the tempo out, as some writers do. */
export function midiFile(notes: TestNote[], bpm: number | null, channel = 0): Uint8Array {
  const events = notes.flatMap((n) => [
    { tick: Math.round(n.beat * 480), data: [0x90 | channel, n.pitch, Math.round(n.velocity * 127)] },
    { tick: Math.round((n.beat + n.beats) * 480), data: [0x80 | channel, n.pitch, 0] },
  ]).sort((a, b) => a.tick - b.tick || a.data[0]! - b.data[0]!);
  const body = bpm === null ? [] : [0, 0xff, 0x51, 3, ...be(Math.round(60e6 / bpm), 3)];
  let tick = 0;
  for (const e of events) {
    body.push(...varLength(e.tick - tick), ...e.data);
    tick = e.tick;
  }
  body.push(0, 0xff, 0x2f, 0);
  return Uint8Array.from(bytes('MThd', be(6, 4), be(0, 2), be(1, 2), be(480, 2), 'MTrk', be(body.length, 4), body));
}

/** A sound file with silence in front that only its iTunSMPB tag reveals, as in an M4A. The container is AIFF. */
export function paddedFile(sound: Float32Array, padding: number): Uint8Array {
  const hex = (n: number, digits = 8) => n.toString(16).toUpperCase().padStart(digits, '0');
  const tag = `iTunSMPB data ${hex(0)} ${hex(padding)} ${hex(0)} ${hex(sound.length, 16)} ${hex(0)}`;
  const total = padding + sound.length;
  const pcm = [...new Array<number>(padding).fill(0), ...sound].flatMap((v) => be(Math.round(v * 32767) & 0xffff, 2));
  const chunk = (name: string, body: number[]) => bytes(name, be(body.length, 4), body, body.length % 2 ? [0] : []);
  const body = bytes(
    'AIFF', chunk('COMM', bytes(be(1, 2), be(total, 4), be(16, 2), [0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0])),
    chunk('ANNO', bytes(tag)), chunk('SSND', [...be(0, 4), ...be(0, 4), ...pcm]),
  );
  return Uint8Array.from(bytes('FORM', be(body.length, 4), body));
}

/** 16-bit PCM. Channels share one length. */
export function wavFile(channels: Float32Array[]): Uint8Array {
  const frames = channels[0]!.length;
  const size = frames * channels.length * 2;
  const out = new DataView(new ArrayBuffer(44 + size));
  const text = (at: number, s: string) => bytes(s).forEach((b, i) => out.setUint8(at + i, b));
  text(0, 'RIFF'); out.setUint32(4, 36 + size, true); text(8, 'WAVEfmt '); out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); out.setUint16(22, channels.length, true); out.setUint32(24, RATE, true);
  out.setUint32(28, RATE * channels.length * 2, true); out.setUint16(32, channels.length * 2, true); out.setUint16(34, 16, true);
  text(36, 'data'); out.setUint32(40, size, true);
  const pcm = new Int16Array(out.buffer, 44);
  channels.forEach((c, n) => {
    for (let i = 0; i < frames; i++) pcm[i * channels.length + n] = Math.round(Math.max(-1, Math.min(1, c[i]!)) * 32767);
  });
  return new Uint8Array(out.buffer);
}

const trackPlan: [name: string, type: string, extra?: Json][] = [
  ['Lead Vox', 'voice', { autoPitch: { algorithm: 'v2', bypass: false, mix: 0.8, responseTime: 0.2, scale: 'scale_minor', slug: 'classic', targetNotes: [1, 2], tonic: 'tonic_CSharp', version: 3 } }],
  ['Backing Vox', 'voice', { autoPitch: { algorithm: 'v2', bypass: true, mix: 1, responseTime: 0, scale: 'scale_major', slug: 'classic', targetNotes: [], tonic: 'tonic_C', version: 3 } }],
  ['ボーカル', 'voice'],
  ['Гитара', 'guitar'],
  ['Rhythm "L"', 'guitars'],
  ['Rhythm / R', 'guitars'],
  ['Bass DI', 'bass'],
  ['Beat', 'drum-machine', { patterns: [{ id: 'p1', steps: 'x---x---' }], samplerKit: 'kit-1' }],
  ['Pad Kit', 'creators-kit', { samplerKit: { id: 'kit-2', name: 'Dusty' } }],
  ['Grand Piano', 'piano', { soundbank: 'studio-grand' }],
  ['Warm Pad', 'synth-pads', { soundbank: { name: 'Warm Pad 3' } }],
  ['Sub', 'synth-bass', { soundbank: 'sub-bass' }],
  ['Keys', 'synth-keys', { soundbank: 'ep-mark' }],
  ['Lead', 'synth-leads', { soundbank: 'saw-lead' }],
  ['فلوت', 'synth-leads', { soundbank: 'flute' }],
  ['Loop 1', 'voice'], ['Plain clips', 'guitar', { effects: [] }], ['Texture', 'voice'], ['FX Riser', 'voice'], ['Crowd', 'voice'],
  ['Muted idea', 'voice', { isMuted: true }],
  ['Not soloed', 'voice', { isSolo: false }],
  ['No render', 'guitar'],
  ['Empty', 'voice'],
];
const midiTypes = /piano|synth|drum|kit/;
/** Slug, settings, and which one moves on some tracks. */
const effectPlan: [slug: string, params: Json, moving: [key: string, from: number, to: number]][] = [
  ['compressor', { threshold: -20, ratio: 3, attack: 0.01, release: 0.2, makeupGain: 1.2 }, ['threshold', -30, -10]],
  ['visualEq', { filter0Active: true, filter0Type: 'highpass', filter0Freq: 80 }, ['filter0Freq', 80, 400]],
  ['simpleStudioReverb', { mix: 3, size: 4, color: 5 }, ['mix', 1, 4]],
  ['delay', { delayTime: 0.3, feedback: 0.3, dryWetMix: 0.2 }, ['dryWetMix', 0, 0.4]],
  ['chorus', { rate: 0.5, depth: 0.4 }, ['depth', 0.1, 0.6]],
  ['overdrive', { amount: 3, tone: 6000, outputGain: -3 }, ['amount', 1, 5]],
  ['cleanLimiter', { input: 2, threshold: -2 }, ['input', 0, 4]],
  ['phaser', { rate: 0.7 }, ['rate', 0.2, 2]],
  ['tremolo', { rate: 5, depth: 0.5 }, ['depth', 0, 0.8]],
  ['future-thing', { wobble: 0.4, curve: [1, 2] }, ['wobble', 0, 1]],
  ['threeBandEq', { lowGain: -3, midGain: 1, highGain: 2 }, ['highGain', 0, 4]],
  ['guitarAmp', { drive: 6, bass: 5, mid: 4, treble: 6, master: 5 }, ['drive', 3, 7]],
  ['autoPan', { rateHz: 0.5, spread: 0.6 }, ['spread', 0, 1]],
  ['deEsser', { frequency: 6000, threshold: -30 }, ['threshold', -40, -20]],
  ['lofi', { bitDepth: 10, downsample: 4, dryWetMix: 0.5 }, ['dryWetMix', 0, 1]],
  ['tubeScreamer', { drive: 4, tone: 6, level: 5, mode: 'classic' }, ['drive', 2, 6]],
  ['gain2', { gain: -2 }, ['gain', -6, 0]],
];

export interface Song {
  revision: Json;
  manifest: Json & { files: { samples: Record<string, string>; renders: Record<string, string>; mixdown: string } };
  /** Everything in the ZIP except the two JSON files, by path. */
  files: Map<string, Uint8Array>;
  /** The mix in time with the tracks, before it was rounded to 16 bits: [left, right]. */
  mix: [Float32Array, Float32Array];
  zip: Blob;
}

/** 24 tracks and 170-odd clips, squeezed or stretched into `seconds`. */
export async function makeSong({ seconds = 20 } = {}): Promise<Song> {
  let seed = 1;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const pick = (min: number, max: number) => min + (max - min) * random();
  const bpm = 87.5;
  const beat = 60 / bpm;
  const beatsInSong = seconds / beat;
  const frames = Math.round(seconds * RATE);
  const files = new Map<string, Uint8Array>();
  const samples: Json[] = [];
  const paths: Record<string, string> = {};
  const renders: Record<string, string> = {};
  const mix: Song['mix'] = [new Float32Array(frames), new Float32Array(frames)];
  const slot = seconds / 8;
  const masterVolume = 0.9;
  const sweep = (from: number, to: number): Points => [
    { position: 0, value: from }, { position: beatsInSong / 2, value: to }, { position: beatsInSong, value: from },
  ];
  const at = (points: Points, time: number, still: number) => {
    const p = time / beat;
    const i = points.findIndex((x) => x.position > p);
    if (!points.length) return still;
    if (i <= 0) return points.at(i)!.value;
    const [a, b] = [points[i - 1]!, points[i]!];
    return a.value + ((b.value - a.value) * (p - a.position)) / (b.position - a.position);
  };

  const tracks = trackPlan.map(([name, type, extra], n): Json => {
    const id = `track-${n}`;
    const isMidi = midiTypes.test(type);
    const isPlain = name === 'Plain clips';
    const frequency = 110 * 2 ** (((n * 5) % 36) / 12);
    const sound = new Float32Array(frames);
    const regions: Json[] = [];
    // Two recordings per track; clips take turns.
    const contents = name === 'Empty' ? [] : [0, 1].map((k) => {
      const sampleId = `sample-${n}-${k}`;
      const length = slot * 1.5;
      samples.push({ id: sampleId, name: `${name} take ${k + 1}`, status: 'Ready', isMidi, waveform: null });
      if (isMidi) {
        const notes = Array.from({ length: 6 }, (_, i): TestNote => ({
          beat: (i * length) / beat / 6, beats: length / beat / 8, pitch: /drum|kit/.test(type) ? 36 + i : 48 + ((n * 3 + i * 5 + k) % 24), velocity: 0.5 + i * 0.08,
        }));
        paths[sampleId] = `samples/${sampleId}.mid`;
        // One file has no tempo in it.
        files.set(paths[sampleId]!, midiFile(notes, n === 12 && k === 1 ? null : bpm));
        return { sampleId, length, notes };
      }
      const wave = Float32Array.from({ length: Math.round(length * RATE) }, (_, i) => 0.12 * Math.sin((2 * Math.PI * frequency * i) / RATE));
      if (!(name === 'Crowd' && k === 1)) {
        paths[sampleId] = `samples/${sampleId}.wav`;
        files.set(paths[sampleId]!, wavFile([wave]));
      }
      return { sampleId, length, notes: null };
    });

    for (let i = 0; i < 8 && contents.length; i++) {
      const { sampleId, notes, length } = contents[i % 2]!;
      const start = i * slot + pick(0, slot * 0.1);
      const duration = pick(slot * 0.5, slot * 0.85);
      const loop = i % 4 === 3 ? duration / 2.5 : 0;
      const rate = !isMidi && !isPlain && i % 4 === 2 ? 1.25 : 1;
      const offset = i === 5 ? -slot * 0.1 : i === 6 ? slot * 0.15 : i % 2 ? pick(0, slot * 0.2) : 0;
      const pitchShift = !isMidi && !isPlain && i % 3 === 1 ? 3 : 0;
      const corrected = i % 8 === 2;
      // One clip is boosted until its render clips.
      const gain = isPlain && i === 1 ? 9 : pick(0.6, 1.1);
      const fadeIn = i % 2 ? 0.02 : 0;
      const fadeOut = i % 3 ? 0.05 : 0;
      regions.push({
        id: `region-${n}-${i}`, key: `k${i}`, name: i % 3 ? `${name} ${i + 1}` : null, trackId: id, sampleId,
        startPosition: start, endPosition: start + duration, sampleOffset: offset, loopLength: loop, playbackRate: rate,
        pitchShift, pitchTimeCorrection: rate === 1 || corrected ? null : false, gain, fadeIn, fadeOut, somethingNew: { a: 1 },
      });
      const step = (2 * Math.PI * frequency * 2 ** (pitchShift / 12)) / (corrected ? rate : 1);
      const first = Math.round(start * RATE);
      const count = Math.min(frames - first, Math.round(duration * RATE));
      for (let f = 0; f < count; f++) {
        const t = f / RATE;
        const content = (offset + (loop ? t % loop : t)) * rate;
        if (content < 0 || content >= length) continue;
        let v = 0;
        if (!notes) v = 0.12 * Math.sin(step * content);
        else for (const note of notes) {
          const into = content - note.beat * beat;
          if (into < 0 || into >= note.beats * beat) continue;
          v += 0.12 * note.velocity * Math.exp(-4 * into) * Math.sin(2 * Math.PI * 440 * 2 ** ((note.pitch - 69) / 12) * into);
        }
        sound[first + f]! += v * gain * Math.min(1, fadeIn ? t / fadeIn : 1, fadeOut ? (duration - t) / fadeOut : 1);
      }
    }

    const volume = +pick(0.4, 1.2).toFixed(3);
    const pan = +pick(-0.9, 0.9).toFixed(3);
    const automation = {
      volume: n % 4 === 0 ? sweep(volume, volume / 2) : [], pan: n % 6 === 1 ? sweep(-0.5, 0.5) : [], fxMix: n % 8 === 2 ? sweep(1, 0.5) : [],
    };
    samples.push({ id: `regions-mix-${n}`, name: 'regions-mix', status: 'Empty', isMidi: false, file: null });
    const track: Json = {
      id, order: n, name, type, preset: 'none', soundbank: null, volume, pan, fxMix: n % 5 ? 1 : 0.7, isMuted: false, isSolo: true,
      isFrozen: n === 4, colorName: ['Red', 'Blue', 'Violet', 'Pink', 'Green', 'Yellow'][n % 6], trackGroupId: n < 3 ? 'group-vox' : null,
      samplerKit: null, patterns: [], regionsMix: null, sampleId: `regions-mix-${n}`, automation, autoPitch: null,
      effects: name === 'Empty' ? null : [n, n + 5].map((k, i) => {
        const [slug, params, [key, from, to]] = effectPlan[k % effectPlan.length]!;
        return { slug, bypass: i === 1 && n % 7 === 0, params, automation: { [key]: i === 0 && n % 3 === 0 ? sweep(from, to) : [], other: [] } };
      }),
      auxSends: [{ id: 'aux1', sendLevel: n % 3 ? 0 : 0.3, automation: n === 3 ? sweep(0, 0.6) : [] }], regions, unknownTrackField: null,
      ...extra,
    };
    if (name === 'Beat') {
      // Its notes live in patterns only, as far as the export shows.
      track.regions = [];
    }

    if (name !== 'No render' && name !== 'Empty') {
      renders[id] = `renders/${id}.wav`;
      const end = Math.max(1, ...regions.map((r) => Math.min(frames, Math.round((r.endPosition as number) * RATE))));
      const render = name === 'Beat' ? sound : sound.subarray(0, end);
      files.set(renders[id]!, wavFile([render, render]));
    }
    if (track.isSolo && !track.isMuted) {
      const moves = automation.volume.length + automation.pan.length > 0;
      let left = 0;
      let right = 0;
      for (let i = 0; i < frames; i++) {
        if (moves || i === 0) {
          const gain = at(automation.volume, i / RATE, volume) * masterVolume;
          const p = at(automation.pan, i / RATE, pan);
          // Stereo input: the far side fades into the near one. Both sides carry the same sound here.
          const x = ((p <= 0 ? p + 1 : p) * Math.PI) / 2;
          left = gain * (p <= 0 ? 1 + Math.cos(x) : Math.cos(x));
          right = gain * (p <= 0 ? Math.sin(x) : 1 + Math.sin(x));
        }
        mix[0][i]! += sound[i]! * left;
        mix[1][i]! += sound[i]! * right;
      }
    }
    return track;
  });
  // Shuffled, because `order` is what counts.
  tracks.push(tracks.shift()!);
  files.set('mixdown.wav', wavFile(mix.map((side) => { const late = new Float32Array(frames); late.set(side.subarray(0, -MIX_DELAY), MIX_DELAY); return late; })));

  const revision: Json = {
    id: 'rev-0001', parentId: null, songId: 'song-1', song: { name: 'Ночь / 夜 (demo)', slug: 'demo' }, description: 'Made up for tests',
    key: 'C# minor', volume: masterVolume, duration: seconds, lyrics: 'La la\nla', metronome: { bpm, signature: { notesCount: 6, noteValue: 8 } },
    mastering: { preset: 'cdMaster', intensity: 60, bypass: false, inputGain: 1.5, lowFreqGain: 0, midFreqGain: 0, highFreqGain: 1, eqBypass: false, drySampleId: null, previewId: null, version: 2 }, mixdown: { id: 'mix-1', status: 'Ready', file: null },
    samples, auxChannels: [{ id: 'aux1', preset: 'sharedReverb', returnLevel: 0.8, effects: null }],
    trackGroups: [{ id: 'group-vox', name: 'Vocals', colorName: 'Violet' }], samplerKits: [{ id: 'kit-1', what: 'unknown' }], tracks,
    aFieldFromTheFuture: { nested: [null, 1] },
  };
  const manifest: Song['manifest'] = {
    format: 'openlab-bandlab-export', version: 1, exportedAt: '2026-12-23T12:00:00.000Z', revisionId: 'rev-0001', title: 'Ночь / 夜 (demo)',
    files: { samples: paths, renders, mixdown: 'mixdown.wav' },
    problems: ['The track \'No render\' could not be saved: BandLab answered with error 500.'],
  };
  return { revision, manifest, files, mix, zip: await zipOf({ 'manifest.json': manifest, 'revision.json': revision }, files) };
}

/** Builds an export by hand. Objects are written as JSON, strings as they are. */
export async function zipOf(json: Record<string, unknown>, files: Iterable<[string, Uint8Array]> = []): Promise<Blob> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const zip = createZip((b) => parts.push(b as Uint8Array<ArrayBuffer>));
  for (const [path, value] of Object.entries(json)) {
    await zip.add(path, new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)));
  }
  for (const [path, data] of files) await zip.add(path, data);
  await zip.finish();
  return new Blob(parts, { type: 'application/zip' });
}
