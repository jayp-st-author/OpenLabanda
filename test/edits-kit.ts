/**
 * Made-up imported songs, random edits to them, and what has to hold whatever was edited.
 *
 * "Their" song is ours with other sounds and settings, played by our own renderer. It gives the finished mix and the
 * renders of the tracks, and afterwards the truth: the same edits made to their song. Everything follows from a seed.
 */
import { AudioStore } from '../src/engine/audio-store.ts';
import { createGraph } from '../src/engine/graph.ts';
import { renderProject, type RenderOptions } from '../src/engine/offline.ts';
import { defaultParams, effectById } from '../src/effects/registry.ts';
import { instrumentById } from '../src/instruments/registry.ts';
import { encodeWav } from '../src/export/wav.ts';
import { finishImport } from '../src/import/finish.ts';
import { measureRest } from '../src/import/rest.ts';
import * as ops from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import { type AudioRegion, type Effect, type Id, lane, type MidiRegion, type Note, type ParamValue, type Project, type Region, type Track } from '../src/model/types.ts';
import { validateProject } from '../src/storage/validate.ts';
import { editChain, toEffect } from '../src/ui/dock/chain.ts';
import { putNotes } from '../src/ui/dock/noteEdits.ts';
import { copyRegions, dropEmptyGroups, dropTrack, groupTracks, pasteRegions, reverseRegion, setGroupVolume, trimTogether } from '../src/ui/edits.ts';
import { names } from '../src/engine/soft/context.ts';
import { audio, audioTrack, midiTrack, noise, song, SR } from './engine-kit.ts';
import { soft } from './soft-kit.ts';

/** Seconds in which clips begin, and how much of the song is looked at. */
export const SECONDS = 8;
export const END = SECONDS + 2;

export interface Dice { (): number; int(n: number): number; between(a: number, b: number): number; chance(p: number): boolean; pick<T>(list: readonly T[]): T }
export function dice(seed: number): Dice {
  let s = Math.imul(seed + 1, 0x9e3779b9) | 0;
  const roll = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return Object.assign(roll, {
    int: (n: number) => Math.floor(roll() * n),
    between: (a: number, b: number) => a + (b - a) * roll(),
    chance: (p: number) => roll() < p,
    pick: <T>(list: readonly T[]) => list[Math.floor(roll() * list.length)]!,
  });
}

/**
 * Runs everything on our own Web Audio, as the app's workers do. It is several times faster than the library of the
 * tests, but can't decode files, so it is taught to read the WAV files made here.
 */
export const fast = <T>(job: () => Promise<T>): Promise<T> => {
  Object.assign(names.OfflineAudioContext.prototype, { decodeAudioData: async (file: ArrayBuffer): Promise<AudioBuffer> => {
    const view = new DataView(file);
    let at = 12;
    for (; view.getUint32(at) !== 0x64617461; at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) % 2)) { /* The next chunk. */ }
    const [count, bytes] = [view.getUint16(22, true), view.getUint16(34, true) / 8];
    const frames = view.getUint32(at + 4, true) / bytes / count;
    return audio(...Array.from({ length: count }, (_, c) => new Float32Array(frames).map((_v, i) => {
      const from = at + 8 + (i * count + c) * bytes;
      return bytes === 4 ? view.getFloat32(from, true) : view.getInt16(from, true) / 32768;
    })));
  } });
  return soft(job);
};

// --- Songs ----------------------------------------------------------------------------------------

/** On whole samples in the end, but not on a grid of blocks. */
const round = (x: number): number => Math.round(x * 1000) / 1000;

/** A few seconds of plucked tones and hisses with silence between them, the first one at once. */
function sound(d: Dice, seconds: number, seed: number): AudioBuffer {
  const frames = Math.round(seconds * SR);
  const sides = [new Float32Array(frames), new Float32Array(frames)] as const;
  const hiss = noise(frames, seed);
  for (let at = 0; at < seconds; at += d.between(0.2, 0.7)) {
    const [hz, level, fall, wide, breath] = [d.between(80, 2500), d.between(0.05, 0.3), d.between(3, 14), d.between(-0.5, 0.5), d.between(0.2, 0.9)];
    const from = Math.round(at * SR);
    for (let i = from; i < Math.min(frames, from + SR); i++) {
      // Several tones and some hiss, because a single tone nearly vanishes in a chorus at one moment and not at another.
      const w = (2 * Math.PI * hz * i) / SR;
      const v = level * Math.exp((-fall * (i - from)) / SR) * ((1 - breath) * (Math.sin(w) + Math.sin(2.76 * w) + Math.sin(5.4 * w)) / 1.7 + breath * hiss[i]!);
      sides[0][i]! += v * (1 - wide);
      sides[1][i]! += v * (1 + wide);
    }
  }
  return audio(...sides);
}
/** Nearly the same sound, as after another app's encoder or processing. */
const disturbed = (x: AudioBuffer, amount: number, seed: number): AudioBuffer => audio(...Array.from({ length: x.numberOfChannels }, (_, c) => {
  const n = noise(x.length, seed + c);
  return x.getChannelData(c).map((v, i) => v * (1 + amount * n[i]!));
}));

const EFFECTS = ['three-band-eq', 'compressor', 'overdrive', 'studio-delay', 'quick-room', 'chorus', 'tremolo', 'gain', 'clean-limiter', 'pitch-shifter'];
const effect = (id: string, type: string): Effect => ({ id, type, bypass: false, params: defaultParams(effectById(type)!) });
/** The same settings, turned a little. */
function turned(d: Dice, params: Record<string, ParamValue>, defs: readonly { key: string; type: string; min?: number; max?: number }[]): Record<string, ParamValue> {
  return Object.fromEntries(Object.entries(params).map(([key, v]) => {
    const def = defs.find((x) => x.key === key);
    return [key, typeof v === 'number' && def?.type === 'number' ? ops.clamp(v * d.between(0.85, 1.15), def.min!, def.max!) : v];
  }));
}

function clipsOf(d: Dice, track: Id, assets: Id[], long: number): Partial<AudioRegion>[] {
  const out: Partial<AudioRegion>[] = [];
  for (let at = d.chance(0.5) ? 0 : round(d.between(0, 3)); at < SECONDS - 0.5; at += d.chance(0.5) ? 0 : round(d.between(0, 2.5))) {
    const [id, offset] = [`${track}c${out.length}`, d.chance(0.5) ? 0 : round(d.between(0, long / 2))];
    const duration = round(Math.min(d.between(0.6, long - offset), SECONDS - at));
    const r: Partial<AudioRegion> = { id, name: id, assetId: d.pick(assets), start: round(at), duration, offset, gain: d.chance(0.8) ? 1 : round(d.between(0.4, 1.6)) };
    if (d.chance(0.2)) [r.fadeIn, r.fadeOut] = [round(d.between(0, duration / 3)), round(d.between(0, duration / 3))];
    const special = d();
    if (special < 0.08) Object.assign(r, { loopLength: round(d.between(0.3, duration)), offset: 0 });
    else if (special < 0.16) r.reversed = true;
    else if (special < 0.22) Object.assign(r, { playbackRate: d.pick([0.8, 1.25]), offset: 0, duration: Math.min(duration, 2) });
    else if (special < 0.28) r.pitchShift = d.pick([-3, 2, 5]);
    else if (special < 0.32) r.muted = true;
    out.push(r);
    at += r.duration!;
  }
  return out;
}

function notesOf(d: Dice, pitches: readonly number[], drums: boolean): Note[] {
  const out: Note[] = [];
  for (let at = d.chance(0.6) ? 0 : 1; at < SECONDS - 0.5; at += d.pick([0.25, 0.5, 0.5, 1, 2])) {
    const chord = drums || d.chance(0.7) ? 1 : 3;
    const [first, velocity, duration] = [d.int(pitches.length), d.pick([0.5, 0.8, 0.8, 1]), d.pick([0.2, 0.45, 0.9])];
    for (let n = 0; n < chord; n++) out.push({ start: at, duration, pitch: pitches[(first + n * 2) % pitches.length]!, velocity });
  }
  return ops.sortNotes(out);
}
const KEYS = [48, 52, 55, 57, 60, 64, 67];
const PADS = [36, 38, 42, 46];

export interface Imported {
  seed: number;
  /** The song as it is once it is open. */
  p: Project;
  /** The same tracks as the other app plays them, without a finished mix. */
  theirs: Project;
  store: AudioStore;
  there: AudioStore;
  files: Map<Id, Blob>;
  mix: AudioBuffer;
}

export async function makeSong(seed: number): Promise<Imported> {
  const d = dice(seed * 7919);
  const ours = new Map<Id, AudioBuffer>(), other = new Map<Id, AudioBuffer>();
  const long = 4;
  for (const id of ['a', 'b', 'c']) {
    const x = sound(d, long, seed * 10 + ours.size);
    ours.set(id, x);
    other.set(id, d.chance(0.5) ? x : disturbed(x, d.between(0.05, 0.5), seed + 77));
  }
  for (const pitch of PADS) {
    const x = sound(d, 0.4, seed * 10 + pitch);
    ours.set(`pad${pitch}`, x);
    other.set(`pad${pitch}`, d.chance(0.5) ? x : disturbed(x, 0.3, seed + pitch));
  }
  const buses = d.chance(0.6) ? [{ id: 'aux', name: 'Aux', returnLevel: d.pick([1, 0.6]), effects: d.chance(0.85) ? [effect('auxfx', d.pick(['quick-room', 'studio-delay']))] : [] }] : [];
  const tracks = Array.from({ length: 3 + d.int(6) }, (_, i): Track => {
    const id = `t${i}`;
    const extra: Partial<Track> = {
      volume: d.pick([1, 0.8, 0.5, 0.3]), pan: d.chance(0.5) ? 0 : round(d.between(-0.9, 0.9)), muted: d.chance(0.1), solo: false,
      effects: Array.from({ length: d.pick([0, 0, 1, 1, 2]) }, (_, n) => ({ ...effect(`${id}fx${n}`, d.pick(EFFECTS)), bypass: d.chance(0.1) })),
      sends: buses.length && d.chance(0.5) ? [{ busId: 'aux', level: d.pick([1, 0.5, 0.2]) }] : [],
      automation: {
        ...(d.chance(0.2) && { [lane.volume]: [0, 2, 5].map((time) => ({ time: time + d(), value: d.between(0, 1.2) })) }),
        ...(d.chance(0.15) && { [lane.pan]: [0, 3, 6].map((time) => ({ time: time + d(), value: d.between(-1, 1) })) }),
      },
    };
    const kind = d.pick(['audio', 'audio', 'audio', 'keys', 'keys', 'drums', 'pads'] as const);
    if (kind === 'audio') return audioTrack(id, clipsOf(d, id, ['a', 'b', 'c'], long), extra);
    const two = d.chance(0.5);
    const notes = notesOf(d, kind === 'keys' ? KEYS : PADS, kind !== 'keys');
    const instrument = { id: kind === 'pads' ? 'sampler' : kind === 'drums' ? 'studio-kit' : d.pick(['tine-piano', 'warm-pad', 'saw-pluck', 'synth-bass']), params: {} as Record<string, ParamValue> };
    instrument.params = Object.fromEntries(instrumentById(instrument.id)!.params.map((x) => [x.key, x.default]));
    const t = midiTrack(id, two ? notes.filter((n) => n.start < 4) : notes, { id: `${id}n0`, duration: two ? 4 : SECONDS }, { ...extra, kind: kind === 'keys' ? 'instrument' : 'drums', instrument });
    if (kind === 'pads') t.instrument!.pads = PADS.map((pitch) => ({ pitch, name: '', assetId: `pad${pitch}`, gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true }));
    if (two) t.regions.push({ ...t.regions[0]!, id: `${id}n1`, start: 4, notes: d.chance(0.5) ? (t.regions[0] as MidiRegion).notes : notes.filter((n) => n.start >= 4).map((n) => ({ ...n, start: n.start - 4 })) } as MidiRegion);
    return t;
  });
  if (d.chance(0.12)) for (const t of tracks) t.solo = d.chance(0.6);
  // Something has to be heard.
  if (tracks.every((t) => t.muted || (tracks.some((x) => x.solo) && !t.solo))) for (const t of tracks) [t.muted, t.solo] = [false, false];
  const base: Project = { ...song(...tracks), id: `song${seed}`, buses, masterVolume: d.pick([1, 1, 0.7, 1.2]) };

  const mastered = d.chance(0.5);
  const retuned = (e: Effect): Effect => ({ ...e, params: turned(d, e.params, effectById(e.type)!.params) });
  const theirs: Project = {
    ...base, buses: buses.map((b) => ({ ...b, effects: b.effects.map(retuned) })),
    tracks: tracks.map((t) => ({ ...t, effects: t.effects.map(retuned) })),
    mastering: mastered ? ops.newMastering(d.pick(['punchy', 'loud', 'warm']), d.between(0.3, 0.7)) : null,
  };
  const there = new AudioStore();
  for (const [id, x] of other) there.put(id, x);

  const assets = new Map([...ours].map(([id, x]) => [id, encodeWav(x, 32)] as const));
  const imported: Track[] = [];
  for (const [i, t] of theirs.tracks.entries()) {
    if (d.chance(0.12) || !t.regions.length) { imported.push(tracks[i]!); continue; }
    const render = await renderProject(ops.alone(theirs, t), there, { includeMaster: false, tail: 1 });
    // The other app's own file of a track isn't quite what is in its mix.
    assets.set(`render${i}`, encodeWav(d.chance(0.5) ? render : disturbed(render, 0.03, seed + i), 32));
    imported.push({ ...tracks[i]!, playback: 'exact', exact: { assetId: `render${i}` } });
  }
  const heard = await renderProject(theirs, there, { tail: 2 });
  const late = d.chance(0.5) ? 0 : 1 + d.int(4000);
  const mix = audio(...[0, 1].map((c) => { const out = new Float32Array(heard.length + late); out.set(heard.getChannelData(c), late); return out; }));
  assets.set('mix', encodeWav(mix, 32));
  const project: Project = {
    ...base, tracks: imported, assets: Object.fromEntries([...assets].map(([id]) => [id, { id, name: id, kind: 'audio' as const, ext: 'wav', ...(id.startsWith('render') && { duration: END }) }])),
    mastering: mastered ? { ...ops.newMastering('balanced', 0.5), learned: { name: 'Theirs', intensity: 0.5, ceiling: 1, table: [] } } : null,
    origin: { app: 'bandlab', revisionId: 'r', importedAt: '', mixdownAssetId: 'mix', notes: [] },
  };
  const files = new Map<Id, Blob>(assets);
  for (const [id, blob] of files) if (id.startsWith('render')) project.assets[id]!.duration = (blob.size - 44) / 8 / SR;
  const store = new AudioStore(async (id) => files.get(id));
  const done = await finishImport({ project, assets: files });
  await store.loadProject(done);
  const measured = await measureRest(done, store, mix);
  if (!measured) throw new Error('The two mixes have too little in common.');
  files.set(measured.rest.assetId, measured.file);
  const p = ops.withOriginals({
    ...done, exactMix: { ...done.exactMix!, rest: measured.rest },
    assets: { ...done.assets, [measured.rest.assetId]: { id: measured.rest.assetId, name: '', kind: 'audio', ext: 'wav' } },
  });
  return { seed, p, theirs, store, there, files, mix };
}

// --- Edits ----------------------------------------------------------------------------------------

/** One song and the same edit in it. `d` rolls the same for ours and theirs, so it has to be asked the same things in both. */
type Change = (p: Project, d: Dice, song: Imported) => Project | Promise<Project>;

const anyTrack = (p: Project, d: Dice): Track | undefined => (p.tracks.length ? d.pick(p.tracks) : undefined);
const onTrack = (change: (p: Project, t: Track, d: Dice) => Project): Change => (p, d) => {
  const t = anyTrack(p, d);
  return t ? change(p, t, d) : p;
};
/** A track that has clips, and one of them. */
const onClip = (change: (p: Project, r: Region, t: Track, d: Dice) => Project, fits: (r: Region) => boolean = () => true): Change => (p, d) => {
  const all = p.tracks.flatMap((t) => t.regions.filter(fits).map((r) => [t, r] as const));
  if (!all.length) return p;
  const [t, r] = d.pick(all);
  return change(p, r, t, d);
};
const isAudio = (r: Region): boolean => r.type === 'audio';
const only = (r: Region) => new Set([r.id]);
const clip = (change: (r: Region, d: Dice) => Region, fits?: (r: Region) => boolean): Change => onClip((p, r, _, d) => {
  const next = change(r, d);
  return ops.mapRegions(p, only(r), () => next);
}, fits);
const notes = (change: (list: Note[], d: Dice, t: Track, r: MidiRegion) => Note[]): Change => onClip((p, r, t, d) => (
  r.type === 'midi' ? putNotes(p, r, change(r.notes, d, t, r), ops.barLength(p)) : p
), (r) => !isAudio(r));
/** Seconds of sound behind a clip; all recordings of these songs are as long. */
const LONG = 4;
const lengthOf = (r: Region): number | undefined => (r.type === 'audio' && /^[abc]$/.test(r.assetId) ? LONG : undefined);

/** What src/ui/Mixer.tsx does. */
const setSend = (p: Project, t: Track, busId: Id, level: number): Project => (
  ops.updateTrack(p, t.id, (x) => ({ ...x, sends: [...x.sends.filter((s) => s.busId !== busId), ...(level > 0 ? [{ busId, level }] : [])] }))
);
const removeBus = (p: Project, id: Id): Project => ({ ...p, buses: p.buses.filter((b) => b.id !== id), tracks: p.tracks.map((t) => ({ ...t, sends: t.sends.filter((s) => s.busId !== id) })) });
const onBus = (change: (p: Project, id: Id, d: Dice) => Project): Change => (p, d) => (p.buses.length ? change(p, d.pick(p.buses).id, d) : p);

/** What src/ui/freeze.ts does. To the other app's song it does nothing. */
const freeze: Change = async (p, d, { store, files }) => {
  const t = anyTrack(p, d);
  if (!p.exactMix || t?.playback !== 'editable' || !t.regions.some((r) => !r.muted && (r.type === 'audio' || r.notes.length))) return p;
  const part = ops.alone(p, t);
  await store.loadProject(part);
  const id = `frozen-${files.size}`;
  const frozen = await renderProject(part, store, { start: 0, end: Math.max(...t.regions.map(ops.regionEnd)), tail: 8, includeMaster: false });
  files.set(id, encodeWav(frozen, 32));
  return ops.updateTrack({ ...p, assets: { ...p.assets, [id]: { id, name: '', kind: 'audio', ext: 'wav', duration: frozen.duration } } }, t.id, (x) => (
    { ...x, playback: 'exact', exact: { ...x.exact, assetId: id, before: x.exact?.assetId ?? null, of: ops.fingerprint(p, t) } }
  ));
};

export const EDITS: Record<string, Change> = {
  mute: onTrack((p, t) => ops.updateTrack(p, t.id, { muted: !t.muted })),
  solo: onTrack((p, t) => ops.updateTrack(p, t.id, { solo: !t.solo })),
  volume: onTrack((p, t, d) => ops.updateTrack(p, t.id, { volume: d.pick([0, 0.2, 0.6, 1, 1.5, 2]) })),
  pan: onTrack((p, t, d) => ops.updateTrack(p, t.id, { pan: d.pick([-1, -0.5, 0, 0.3, 1]) })),
  send: onBus((p, id, d) => { const t = anyTrack(p, d); return t ? setSend(p, t, id, d.pick([0, 0.3, 1, 2])) : p; }),
  'return level': onBus((p, id, d) => { const returnLevel = d.pick([0, 0.3, 1, 1.5]); return { ...p, buses: p.buses.map((b) => (b.id === id ? { ...b, returnLevel } : b)) }; }),
  'bus effect': onBus((p, id, d) => {
    const [type, off] = [d.pick(['quick-room', 'studio-delay', 'chorus']), d.chance(0.5)];
    const has = p.buses.find((b) => b.id === id)!.effects[0];
    return editChain(p, id, (x) => (has && off ? ops.updateEffect(x, id, has.id, { bypass: !has.bypass }) : ops.addEffect(x, id, toEffect({ type, params: {} }))));
  }),
  'remove bus': onBus(removeBus),
  'new bus': (p, d) => {
    const t = anyTrack(p, d), id = `bus${p.buses.length}`;
    return t && !p.buses.some((b) => b.id === id) ? setSend({ ...p, buses: [...p.buses, { id, name: '', returnLevel: 1, effects: [effect(`${id}fx`, 'quick-room')] }] }, t, id, 0.5) : p;
  },
  'group volume': (p, d) => {
    const some = p.tracks.filter(() => d.chance(0.5));
    const grouped = groupTracks(p, some.map((t) => t.id), { id: `g${p.groups.length}`, name: '', color: '#fff', collapsed: false });
    return dropEmptyGroups(setGroupVolume(grouped, `g${p.groups.length}`, some, d.pick([0.3, 0.9, 1.5])));
  },
  'volume point': onTrack((p, t, d) => ops.setAutomation(p, t.id, lane.volume, [...(t.automation[lane.volume] ?? []), { time: round(d.between(0, SECONDS)), value: d.between(0, 1.5) }])),
  'pan lane': onTrack((p, t, d) => ops.setAutomation(p, t.id, lane.pan, t.automation[lane.pan]?.length ? [] : [{ time: 1, value: -0.8 }, { time: round(d.between(2, 7)), value: 0.8 }])),
  split: onClip((p, r, _, d) => ops.splitRegions(p, only(r), round(r.start + r.duration * d.between(0.1, 0.9)))),
  'split all': (p, d) => ops.splitRegions(p, new Set(p.tracks.flatMap((t) => t.regions.map((r) => r.id))), round(d.between(0.5, 7))),
  trim: onClip((p, r, _, d) => {
    const edge = d.pick(['left', 'right'] as const);
    return trimTogether(p, only(r), r.id, edge, round(r.start + r.duration * d.between(0, 1.2)), lengthOf);
  }),
  move: onClip((p, r, _, d) => ops.moveRegions(p, only(r), d.pick([0.001, 0.01, 0.125, -0.25, 0.5, 1, -2]))),
  'move to another track': onClip((p, r, _, d) => ops.moveRegions(p, only(r), d.pick([0, 0.5]), d.pick([1, -1, 2]))),
  'move many': (p, d) => ops.moveRegions(p, new Set(p.tracks.flatMap((t) => t.regions).filter(() => d.chance(0.4)).map((r) => r.id)), d.pick([0.5, -0.5, 1])),
  copy: onClip((p, r, _, d) => ops.duplicateRegions(p, only(r), d.pick([undefined, 1, 3])).project),
  paste: onClip((p, r, t, d) => pasteRegions(p, copyRegions(p, only(r)), round(d.between(0, SECONDS)), t.id).project),
  delete: onClip((p, r) => ops.removeRegions(p, only(r))),
  loop: clip((r, d) => ops.loopTo(r, round(r.start + r.duration * d.between(0.5, 2.5)))),
  stretch: clip((r, d) => ops.stretchTo(r, r.duration * d.pick([0.8, 1.25]))),
  // Less than 3 dB up: it can't make a note hit harder than it goes, but it can make the render louder.
  'clip gain': clip((r, d) => ({ ...r, gain: r.gain * d.pick([0.5, 1.4]) })),
  'mute clip': clip((r) => ({ ...r, muted: !r.muted })),
  fades: clip((r, d) => ({ ...r, fadeIn: round(r.duration * d.between(0, 0.4)), fadeOut: round(r.duration * d.between(0, 0.4)) })),
  reverse: clip((r) => reverseRegion(r, lengthOf(r) ?? LONG), isAudio),
  pitch: clip((r, d) => (r.type === 'audio' ? { ...r, pitchShift: ops.clamp(r.pitchShift + d.pick([-2, 3, 12]), -24, 24) } : r), isAudio),
  'change note': notes((list, d) => {
    const at = d.int(list.length), [up, soft, on] = [d.pick([0, 0, 1, 12]), d.pick([1, 1, 0.5]), d.pick([0, 0, 0.1])];
    return list.map((n, i) => (i === at ? { ...n, pitch: n.pitch + up, velocity: n.velocity * soft, start: n.start + on } : n));
  }),
  'add notes': notes((list, d, t, r) => [...list, ...Array.from({ length: 1 + d.int(4) }, () => (
    { start: round(r.offset + d.between(0, r.duration - 0.1)), duration: d.pick([0.2, 0.9]), pitch: d.pick(t.kind === 'drums' ? PADS : KEYS), velocity: d.pick([0.5, 0.8]) }
  ))]),
  'delete notes': notes((list, d) => list.filter(() => !d.chance(0.3))),
  transpose: notes((list, d) => ops.transpose(list, d.pick([-1, 12]))),
  quantize: notes((list) => ops.quantize(list, 0.5)),
  'add effect': onTrack((p, t, d) => ops.addEffect(p, t.id, toEffect({ type: d.pick(EFFECTS), params: {} }))),
  'turn an added effect': onTrack((p, t, d) => {
    // Those that were there at the import are somebody else's work.
    const e = t.effects.findLast((x) => !x.id.startsWith('t'));
    const [off, gone] = [d.chance(0.3), d.chance(0.3)];
    if (!e) return p;
    return gone ? ops.removeEffect(p, t.id, e.id) : ops.updateEffect(p, t.id, e.id, off ? { bypass: !e.bypass } : { params: turned(d, e.params, effectById(e.type)!.params) });
  }),
  'reorder tracks': (p, d) => { const t = anyTrack(p, d); return t ? dropTrack(p, t.id, d.chance(0.5) ? null : d.pick(p.tracks).id, null) : p; },
  'duplicate track': onTrack((p, t) => ops.duplicateTrack(p, t.id)),
  'delete track': onTrack((p, t) => dropEmptyGroups(ops.removeTracks(p, new Set([t.id])))),
  'master volume': (p, d) => ({ ...p, masterVolume: d.pick([0.3, 0.9, 1.4]) }),
  'mastering knob': (p, d) => {
    const change = d.pick([{ low: 3 }, { mid: -4 }, { high: 5 }, { input: 0.6 }, { input: 1.6 }]);
    return p.mastering ? { ...p, mastering: { ...p.mastering, ...change } } : p;
  },
  'tempo there and back': (p, d) => ops.setTempo(ops.setTempo(p, d.pick([90, 133, 97.3])), p.bpm),
  'another tempo': (p, d) => ops.setTempo(p, d.pick([100, 126, 150])),
  freeze,
  unfreeze: onTrack((p, t) => ops.thaw(p, (x) => x.id === t.id)),
};
export type EditName = keyof typeof EDITS;

/** Clips of their song that were only cut since, and the ones they were: that is no change to the sound. */
const uncut = new WeakMap<Region[], Region[]>();
function onlyCut(was: Project, now: Project, s: Imported): void {
  for (const t of now.tracks) {
    const old = was.tracks.find((x) => x.id === t.id)?.regions;
    // Our own instrument strikes a note again that is held across a cut. The render doesn't.
    const goesOn = t.kind === 'audio' || s.p.tracks.find((x) => x.id === t.id)?.playback === 'exact';
    if (old && old !== t.regions && goesOn) uncut.set(t.regions, uncut.get(old) ?? old);
  }
}

export interface Edited { p: Project; truth: Project; names: string[] }

/** `count` edits one after the other, made to both songs through the undo history of the interface. */
export async function editSong(s: Imported, seed: number, count: number, only?: readonly string[]): Promise<Edited> {
  const d = dice(seed);
  const names: string[] = [];
  // Settings that both sides have alike: theirs are copied over, because an edit sets the same value in both.
  let [p, truth] = [s.p, s.theirs];
  const history: [Project, Project][] = [];
  const { open, edit, undo } = useStudio.getState();
  open(p);
  for (let tries = 0; names.length < count && tries < count * 20; tries++) {
    if (history.length && d.chance(0.08) && !only) {
      [p, truth] = history.pop()!;
      undo();
      if (useStudio.getState().project !== p) throw new Error('Undo gave another song.');
      names.push('undo');
      continue;
    }
    const name = d.pick(only ?? Object.keys(EDITS)), roll = d.int(2 ** 30);
    const next = await EDITS[name]!(p, dice(roll), s);
    const real = await EDITS[name]!(truth, dice(roll), s);
    if (next === p) continue;
    if (name === 'split' || name === 'split all') onlyCut(truth, real, s);
    history.push([p, truth]);
    edit(name, () => next);
    [p, truth] = [next, name === 'freeze' || name === 'unfreeze' ? truth : real];
    names.push(name);
    // Saved and opened again.
    if (d.chance(0.1)) {
      open(p = ops.withOriginals(validateProject(JSON.parse(JSON.stringify(p)))));
      history.length = 0;
      names.push('reopen');
    }
  }
  return { p, truth, names };
}

// --- Checks ---------------------------------------------------------------------------------------

/** Frames in a stretch that is looked at, a quarter of a second. */
export const WINDOW = SR / 4;
const WINDOWS = END * 4;
type Sides = Float32Array[];
const sidesOf = (x: AudioBuffer): Sides => [0, 1].map((c) => x.getChannelData(c).slice());
export async function play(p: Project, store: AudioStore, options: RenderOptions = {}): Promise<Sides> {
  await store.loadProject(p);
  return sidesOf(await renderProject(p, store, { start: 0, end: END, tail: 0, groups: 1, workers: false, ...options }));
}
export const energy = (x: Sides, w: number, minus?: Sides, k = 1): number => {
  let sum = 0;
  x.forEach((data, c) => { for (let i = w * WINDOW; i < Math.min(data.length, (w + 1) * WINDOW); i++) sum += (data[i]! - (minus ? k * minus[c]![i]! : 0)) ** 2; });
  return sum / (2 * WINDOW);
};
export const db = (x: number): number => 10 * Math.log10(x + 1e-20);

/** Tracks that don't sound as they did, before and after. Names, colours and groups make no difference. */
function changedTracks(was: Project, now: Project): [before: Id[], after: Id[]] {
  const busesOf = (p: Project, t: Track) => t.sends.flatMap((s) => { const b = p.buses.find((x) => x.id === s.busId); return b && s.level > 0 ? [[s.level, b.returnLevel, b.effects]] : []; });
  const describe = (p: Project, t: Track) => (ops.isAudible(p, t) ? JSON.stringify([
    t.volume, t.pan, (uncut.get(t.regions) ?? t.regions).map(({ id: _i, name: _n, ...r }) => r), t.instrument, t.effects, t.fxMix, Object.entries(t.automation).filter(([, x]) => x.length), busesOf(p, t),
  ]) : '');
  const [a, b] = [was, now].map((p) => new Map(p.tracks.map((t) => [t.id, describe(p, t)]))) as [Map<Id, string>, Map<Id, string>];
  const odd = (x: Map<Id, string>, y: Map<Id, string>) => [...x].filter(([id, text]) => text && y.get(id) !== text).map(([id]) => id);
  return [odd(a, b), odd(b, a)];
}

export interface Finding { what: string; at: number; db: number }
export interface Result { findings: Finding[]; /** Finished mix, truth and ours. */ sounds: [Sides, Sides, Sides]; /** Worst of the stretches that no edited track sounds in, how many there are, and the worst against the truth in all others. */ still: number; quiet: number; truth: number }

export async function check(s: Imported, { p, truth }: Edited): Promise<Result> {
  const findings: Finding[] = [];
  const late = Math.round(s.p.exactMix!.delay * SR);
  const mix = [0, 1].map((c) => { const out = new Float32Array(END * SR); out.set(s.mix.getChannelData(c).slice(late, late + END * SR)); return out; });
  const out = await play(p, s.store);
  const real = await play(truth, s.there);
  const [before, after] = changedTracks(s.theirs, truth);
  const alone = async (x: Project, ids: Id[]) => (ids.length ? play(x, s.there, { onlyTracks: ids, includeMaster: false }) : null);
    const heard = (x: Sides | null, w: number) => !!x && energy(x, w) > 1e-11;
  const all = truth.bpm !== s.theirs.bpm || JSON.stringify(truth.mastering) !== JSON.stringify(s.theirs.mastering);
  const [old, now] = all ? [null, null] : [await alone(s.theirs, before), await alone(truth, after)];
  const loudest = Math.max(...Array.from({ length: WINDOWS }, (_, w) => energy(mix, w)));
  // Next to the loudest moments, nobody misses what is 40 dB below them.
  const floor = loudest * 1e-4;
  const k = truth.masterVolume / s.theirs.masterVolume;
  const result: Result = { findings, sounds: [mix, real, out], still: -200, quiet: 0, truth: -200 };
  for (let w = 0; w < WINDOWS; w++) {
    const [theirs, meant] = [energy(mix, w) * k * k, energy(real, w)];
    if (!all && ![w - 1, w, w + 1].some((x) => heard(old, x) || heard(now, x))) {
      const left = energy(out, w, mix, k);
      // The rest is a file of 16 bits, whose rounding nobody hears, not even where the mastering makes it louder: -84 dB.
      const off = left < 4e-9 ? -200 : db(left / Math.max(theirs, floor * k * k));
      result.quiet++;
      result.still = Math.max(result.still, off);
      if (off > -60) findings.push({ what: 'changed where nothing was edited', at: w / 4, db: off });
    } else result.truth = Math.max(result.truth, db(energy(out, w, real) / Math.max(meant, theirs, floor)));
  }
  // Where an edit is heard, only loudness can be judged: our effects and instruments have other settings than theirs, so
  // the waves differ however right they are, and the mastering turns everything by how loud the whole mix is by then.
  // 3 dB is what two sounds of the same loudness that have nothing in common add up to: more than that above both the
  // old mix and the truth means that something plays twice. It is judged by the second, a quarter further each time.
  for (let w = 0; w + 4 <= WINDOWS; w++) {
    const second = (x: Sides, gain = 1) => [0, 1, 2, 3].reduce((sum, i) => sum + energy(x, w + i), 0) / 4 * gain;
    const [theirs, meant, mine] = [second(mix, k * k), second(real), second(out)];
    const louder = db(mine / Math.max(theirs, meant, floor));
    if (louder > 3) findings.push({ what: 'louder than before and than it should be', at: w / 4, db: louder });
    const softer = db(Math.max(floor, mine) / Math.max(floor, Math.min(theirs, meant)));
    if (softer < -6) findings.push({ what: 'softer than before and than it should be', at: w / 4, db: softer });
  }
  let top = 0, broken = false;
  for (const data of out) for (const v of data) { if (!Number.isFinite(v)) broken = true; top = Math.max(top, Math.abs(v)); }
  if (broken) findings.push({ what: 'not a number', at: 0, db: 0 });
  const { mastering } = p;
  const ceiling = mastering && !mastering.bypass ? ops.clamp(mastering.learned?.ceiling ?? 0.98, 0.98, 8) * p.masterVolume : Infinity;
  if (top > ceiling * 1.001) findings.push({ what: 'above the ceiling', at: 0, db: 2 * db(top / ceiling) });
  return result;
}

/** The same song played in other ways: from the middle, its tracks in groups or in workers, and by a mixer that was open during the edit. In dB against the plain render. */
export async function checkWays(s: Imported, { p }: Edited, d: Dice, ways: readonly ('middle' | 'groups' | 'workers' | 'live')[]): Promise<Partial<Record<typeof ways[number], { db: number; at: number }>>> {
  const whole = await play(p, s.store);
  const floor = Math.max(...Array.from({ length: WINDOWS }, (_, w) => energy(whole, w))) * 1e-4;
  /** The worst quarter of a second. `late` is the frame of the song that `x` begins with. */
  const worst = (x: Sides, late = 0, skip = 0) => {
    const same = whole.map((data) => data.slice(late, late + x[0]!.length));
    if (skip) for (const data of [...x, ...same]) data.fill(0, 0, skip);
    let most = { db: -200, at: 0 };
    for (let w = 0; (w + 1) * WINDOW <= x[0]!.length; w++) {
      const off = energy(x, w, same), now = off < 1e-10 ? -200 : db(off / Math.max(floor, energy(same, w)));
      if (now > most.db) most = { db: now, at: late / SR + w / 4 };
    }
    return most;
  };
  const out: Awaited<ReturnType<typeof checkWays>> = {};
  for (const way of ways) {
    if (way === 'middle') {
      const from = Math.round(d.between(0.3, 6) * SR);
      // Echoes and held notes from before are missing at first, as in every DAW: ours are over after 1.25 s at most.
      const skip = ops.usableMix(p) ? 0.1 : 2;
      out.middle = worst(await play(p, s.store, { start: from / SR, end: END }), from, skip * SR);
    } else if (way === 'groups') out.groups = worst(await play(p, s.store, { groups: 3 }));
    else if (way === 'workers') out.workers = worst(await play(p, s.store, { workers: true, groups: undefined }));
    else {
      await s.store.loadProject({ ...p, tracks: [...s.p.tracks, ...p.tracks].map((t, i) => ({ ...t, id: `${i}` })) });
      const ctx = new OfflineAudioContext(2, (END + 1) * SR, SR);
      const graph = await createGraph(ctx, s.p, s.store);
      graph.update(p);
      await graph.prepare();
      // Moved faders glide there first, and what was measured of added effects has to be known. On a whole block, like the player.
      const at = (172 * 128) / SR;
      graph.schedule(0, at);
      const sound = sidesOf(await ctx.startRendering());
      const late = Math.round((at + graph.latency) * SR);
      graph.dispose();
      out.live = worst(sound.map((data) => data.slice(late, late + Math.floor((END - 0.5) * SR))), 0, 0.1 * SR);
    }
  }
  return out;
}
