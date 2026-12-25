import { automationAt, barLength, clamp, MIN_LOOP, newAudioRegion, newId, newMastering, newMidiRegion, newProject, newTrack, sliceRegion, sortNotes, TRACK_COLORS } from '../../model/ops.ts';
import { lane } from '../../model/types.ts';
import type {
  Asset, AutomationPoint, AutoPitch, Bus, Effect, Id, ImportNote, InstrumentRef, Mastering, ParamValue, Project,
  Region, SamplerPad, Track, TrackGroup, TrackKind,
} from '../../model/types.ts';
import type { EffectDef } from '../../effects/types.ts';
import { frameAt } from '../../engine/regions.ts';
import type { ImportDeps, MidiFile } from '../types.ts';

export interface ManifestFiles {
  samples: Record<string, string>;
  renders: Record<string, string>;
  mixdown: string | null;
}

export type ParseDeps = Pick<ImportDeps, 'effectForBandlab' | 'resolveParams' | 'matchImported'> & {
  /** Contents of the .mid files, by path in the ZIP. */
  midi?: Map<string, MidiFile>;
  /** Seconds of audio, by path in the ZIP. */
  durations?: Map<string, number>;
  /** The asset id of a file that is stored already. */
  assetId?: (path: string) => Id | undefined;
};

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const written = (v: unknown): string => (typeof v === 'string' && v.trim() ? v : str(v));
const maybe = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const num = (v: unknown, fallback: number, min = -Infinity, max = Infinity) =>
  clamp(maybe(v) ?? fallback, min, max);

/**
 * A lane put through `f`. Where `f` isn't a straight line, points in between keep it right on the way from one to the next.
 */
function translate(points: AutomationPoint[], f: (value: number) => number, tolerance: number): AutomationPoint[] {
  const way = (a: AutomationPoint, b: AutomationPoint, depth: number): AutomationPoint[] => {
    const from = f(a.value), to = f(b.value);
    const isStraight = [0.25, 0.5, 0.75].every((u) => Math.abs(f(a.value + (b.value - a.value) * u) - from - (to - from) * u) <= tolerance);
    if (isStraight || !depth || b.time - a.time < 0.01) return [{ time: b.time, value: to }];
    const middle = { time: (a.time + b.time) / 2, value: (a.value + b.value) / 2 };
    return [...way(a, middle, depth - 1), ...way(middle, b, depth - 1)];
  };
  return points.flatMap((p, i) => (i ? way(points[i - 1]!, p, 6) : [{ time: p.time, value: f(p.value) }]));
}

/** Lane `a` minus lane `b`, at the points of both. */
function difference(a: AutomationPoint[], b: AutomationPoint[]): AutomationPoint[] {
  const mirrored = (points: AutomationPoint[]) => points.map((p) => ({ time: -p.time, value: p.value })).reverse();
  const [backA, backB] = [mirrored(a), mirrored(b)];
  return [...new Set([...a, ...b].map((p) => p.time))].sort((x, y) => x - y).flatMap((time) => {
    const before = automationAt(backA, -time)! - automationAt(backB, -time)!;
    const value = automationAt(a, time)! - automationAt(b, time)!;
    // A jump is two points at the same time.
    return Math.abs(before - value) > 1e-9 ? [{ time, value: before }, { time, value }] : [{ time, value }];
  });
}

/**
 * What some kinds of vocal tuning do besides tuning, as effects at the start of the chain. Measured. 'natural' evens out
 * a little; 'modernRap' puts a copy one octave lower under the voice and evens out a lot.
 */
const TUNING_KINDS: Record<string, Json[]> = {
  classic: [],
  natural: [{ slug: 'backCompr', params: { threshold: 4, ratio: 4, attack: 0.005, release: 0.08, makeupGain: 2.3 } }],
  modernRap: [{ slug: 'modernRap' }, { slug: 'compr1176', params: { gain: 14, makeup: -1, attack: 4, release: 7.5, ratio: '4' } }],
};

/** For keys that come from the file: finds only what was put there, not what every object inherits. */
const own = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);
/** Seconds. No song is longer, and numbers up to here stay finite in every sum we make. */
const DAY = 86_400;
/** More repeats of one clip than this can't be drawn or saved. */
const MOST_REPEATS = 100_000;
/** Samples per second of BandLab's songs. */
const RATE = 44100;
/** Samples in a packet of an M4A file. BandLab's encoder fills the last one with silence, which browsers cut off. */
const PACKET = 1024;
const and = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

/** BandLab's own name for a mastering preset where we know it, else its id made readable. */
const masteringName = (id: string) => (id === 'cdMaster' ? 'Universal'
  : id.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[-_\s]+/g, ' ').trim().replace(/^./u, (c) => c.toUpperCase()) || id);

const [amber, teal, red, green, pink, blue, tan, violet] = TRACK_COLORS;
const colors: Record<string, string> = {
  red, blue, violet, purple: violet, pink, green, yellow: amber, orange: amber, teal, cyan: teal, brown: tan,
};

const major = [0, 2, 4, 5, 7, 9, 11];
const minor = [0, 2, 3, 5, 7, 8, 10];
const scales: Record<string, number[]> = {
  major, ionian: major, minor, naturalminor: minor, aeolian: minor,
  harmonicminor: [0, 2, 3, 5, 7, 8, 11], melodicminor: [0, 2, 3, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10], lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10], locrian: [0, 1, 3, 5, 6, 8, 10],
  majorpentatonic: [0, 2, 4, 7, 9], pentatonicmajor: [0, 2, 4, 7, 9],
  minorpentatonic: [0, 3, 5, 7, 10], pentatonicminor: [0, 3, 5, 7, 10], blues: [0, 3, 5, 6, 7, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

/**
 * Fields that are read, or say nothing about the sound. BandLab can add others at any time, so a song that uses
 * one says so in the report instead of losing it silently.
 */
const known = {
  song: words(`audioVisualizer auxChannels canEdit canEditSettings canMaster canPublish clientId counters createdOn creator description duration
    genres id isFork isLiked isPublic key latestRevisionId lyrics mastering metronome mixdown modifiedOn name parentId place post postId samplerKits
    samples saveType song stamp trackGroups tracks volume`),
  track: words(`autoPitch automation auxSends canEdit color colorName effects effectsData fxMix id isFrozen isMuted isSolo name order pan
    patterns preset protected regions regionsMix revisionId sampleId samplerKit soundbank trackGroupId type volume`),
  lanes: words('fxMix id pan volume'),
  effect: words('automation bypass id params slug'),
  group: words('color colorName id name order'),
  shared: words('automation effects id name preset returnLevel'),
  clip: words(`endPosition fadeIn fadeOut gain id key loopLength name pitchShift pitchTimeCorrection playbackRate sampleId sampleOffset
    startPosition trackId`),
  tuning: words('algorithm bypass mix responseTime scale slug targetNotes tonic version'),
};
function words(text: string): Set<string> { return new Set(text.split(/\s+/)); }
const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === false || v === '' || (typeof v === 'object' && !Object.keys(v).length);
const unknownIn = (o: Json, fields: Set<string>): string[] => Object.keys(o).filter((k) => !fields.has(k) && !isEmpty(o[k]));

function readNoteName(text: string): { tonic: number; rest: string } | undefined {
  // BandLab also writes G sharp as tonic_Gs_Ab.
  const m = /^(?:tonic_)?([A-G])[\s_-]*(sharp|flat|#|♯|♭|b(?!l)|s(?=_))?/i.exec(text);
  if (!m) return undefined;
  const step = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]!.toUpperCase()]!;
  const shift = !m[2] ? 0 : /flat|b|♭/i.test(m[2]) ? -1 : 1;
  return { tonic: (step + shift + 12) % 12, rest: text.slice(m[0].length).trim() };
}

function readKey(text: string): string | null {
  const found = readNoteName(text);
  const mode = /^[\s_-]*(m|min|minor|maj|major)?$/i.exec(found?.rest ?? '?');
  if (!found || !mode) return null;
  // Alone, a small m is minor and a capital one major.
  const isMinor = mode[1] === 'm' || /^min/i.test(mode[1] ?? '');
  return ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][found.tonic]! + (isMinor ? 'm' : '');
}

function readColor(source: Json, index: number): string {
  const hex = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(str(source.color) || str(source.colorName));
  if (hex) return `#${hex[1]!.toLowerCase()}`;
  return own(colors, (str(source.colorName) || str(source.color)).toLowerCase()) ?? TRACK_COLORS[index % TRACK_COLORS.length]!;
}

/**
 * Turns a BandLab revision into a project. Every field is optional: BandLab doesn't document the
 * format, so anything missing falls back to neutral and anything unknown is ignored or noted.
 */
export function parseRevision(
  revision: unknown, files: ManifestFiles, deps: ParseDeps,
): { project: Project; assetPaths: Map<Id, string> } {
  const rev = obj(revision);
  const notes: ImportNote[] = [];
  const note = (level: ImportNote['level'], trackId: Id | null, text: string) => {
    if (!notes.some((n) => n.trackId === trackId && n.text === text)) notes.push({ level, trackId, text });
  };

  const assets: Record<Id, Asset> = {};
  const assetPaths = new Map<Id, string>();
  const byPath = new Map<string, Id>();
  const assetFor = (path: string, name: string): Id => {
    const known = byPath.get(path);
    if (known) return known;
    const id = deps.assetId?.(path) ?? newId();
    const duration = deps.durations?.get(path);
    const ext = /\.([a-z\d]{1,8})$/i.exec(path)?.[1]?.toLowerCase() ?? 'wav';
    assets[id] = { id, name, kind: 'audio', ext, ...(duration ? { duration } : {}) };
    assetPaths.set(id, path);
    byPath.set(path, id);
    return id;
  };

  const metronome = obj(rev.metronome);
  const signature = obj(metronome.signature);
  const givenBpm = maybe(metronome.bpm);
  // What the tempo field in the app takes.
  const bpm = givenBpm && givenBpm > 0 ? clamp(givenBpm, 20, 400) : 120;
  /** Clips keep their seconds when the song can't have its own tempo, so its notes have to keep theirs. */
  const played = givenBpm && givenBpm > 0 ? clamp(givenBpm, 1, 1e4) : bpm;
  if (bpm !== givenBpm) {
    note('approximate', null, givenBpm && givenBpm > 0
      ? `OpenLabanda.Studio can't play at the song's own tempo, so it is set to ${bpm} BPM.` : 'The export has no tempo, so the song is set to 120 BPM.');
  }
  const beatsPerBar = Math.round(num(signature.notesCount, 4, 1, 32));
  const givenUnit = num(signature.noteValue, 4);
  const beatUnit = [1, 2, 4, 8, 16, 32].includes(givenUnit) ? givenUnit : 4;
  if (beatUnit !== givenUnit || beatsPerBar !== (maybe(signature.notesCount) ?? 4)) {
    note('approximate', null, `OpenLabanda.Studio doesn't have the song's own time signature, so it is set to ${beatsPerBar}/${beatUnit}. Nothing moves, only the bar lines differ.`);
  }

  const points = (v: unknown, fix: (value: number) => number): AutomationPoint[] =>
    list(v).flatMap((p) => {
      const time = maybe(p.position);
      const value = maybe(p.value);
      return time === undefined || value === undefined ? [] : [{ time: clamp(time, 0, DAY), value: fix(value) }];
    }).sort((a, b) => a.time - b.time);
  /** `num` for a control whose name goes into `cut` when the value is out of our reach. */
  const reach = (cut: Set<string>, what: string, min: number, max: number) => (v: unknown, fallback = 0) => {
    const given = maybe(v) ?? fallback;
    const kept = clamp(given, min, max);
    if (kept !== given) cut.add(what);
    return kept;
  };

  const samples = new Map(list(rev.samples).map((s) => [str(s.id), s]));

  /**
   * `where` finishes the sentence "... on ___"; `when` limits it to Editable if there is a render.
   * Effects without a track are shared ones, whose settings can't move here.
   */
  function readEffects(source: unknown, trackId: Id | null, where: string, when: string) {
    const automation: Track['automation'] = {};
    const similar = new Set<string>();
    const changed = new Set<string>();
    const effects = list(Array.isArray(source) ? source : obj(source).effects).map((raw): Effect => {
      const named = str(raw.slug) || 'unknown';
      // Some names end in a version, like gater2. An older or newer one is closer to ours than no effect at all.
      const base = named.replace(/\d+$/, '');
      const slug = [named, base, `${base}2`].find((s) => deps.effectForBandlab(s)) ?? named;
      const given: Record<string, ParamValue> = Object.create(null);
      for (const [key, value] of Object.entries(obj(raw.params))) {
        if (typeof value === 'string' || typeof value === 'boolean' || maybe(value) !== undefined) given[key] = value as ParamValue;
      }
      const id = newId();
      const bypass = raw.bypass === true;
      const match = deps.effectForBandlab(slug);
      if (!match) {
        if (!bypass) note('missing', trackId, `OpenLabanda.Studio doesn't have the effect '${slug}' yet. It is kept on ${where} but changes nothing${when}.`);
      } else if ((match.def.match === 'similar' || slug !== named) && !bypass) similar.add(match.def.name);

      // Settings that mean something else here. The numbers without another reason were measured.
      const convert = (key: string, v: number) => {
        switch (`${slug}.${key}`) {
          // The octaver has four 0–10 knobs. Here they run from 0 to 1.
          case 'octaver.dry': case 'octaver.oct1': case 'octaver.oct2': case 'octaver.tone': return v / 10;
          case 'la2aCompr.threshold': return Math.abs(v);
          // Set to 9, the sound gets 15 dB louder.
          case 'bossGE7.level': return (v * 5) / 3;
          // Set to 0.018 s it sounds after 0.106 s, so there seems to be a shortest time.
          case 'ddelay.time': return Math.max(0.1057, v);
          // Half way up, its dry sound is already at full level. The echoes are much quieter than the number says.
          case 'ddelay.dry': return Math.min(100, 2 * v);
          case 'ddelay.wet': return v ** 2 / 100;
          case 'ddelay.level': return 0.4 * v;
          // Three songs agree: twice the number in dB.
          case 'tapeSimulator.level': return 2 * v;
          // 1 lets the dry sound through about 3 dB quieter.
          case 'ddelayPlus.dry': case 'ddelayPlus2.dry': return v * Math.SQRT1_2;
          // Its tails last 0.5 s at 2, 0.92 s at 6.2 and 2 s at 8.8: a straight line in 1/time.
          case 'reverbHybrid.roomSize': return Math.min(12, 1 / Math.max(0.083, 2.435 - 0.2205 * v));
          default: return v;
        }
      };
      const lanes = new Map(Object.entries(obj(raw.automation)).filter(([, v]) => list(v).length).map(([key, v]) => [key, points(v, (x) => x)]));
      // What this one's threshold takes away comes back at the end, so the loudest peaks reach full scale. Here that is
      // a higher input under a ceiling that stays at 0, and either of the two may move.
      const isLimiter = slug === 'cleanLimiter';
      const limiter = { input: num(given.input, 0), threshold: num(given.threshold, 0, -60, 0) };
      const [input, threshold] = [lanes.get('input'), lanes.get('threshold')];
      const first = threshold?.[0] ?? input?.[0];
      if (isLimiter && first) {
        const still = (value: number) => [{ time: first.time, value }];
        lanes.set('input', difference(input?.length ? input : still(limiter.input), threshold?.length ? threshold : still(limiter.threshold)));
        lanes.delete('threshold');
      }
      for (const [key, given] of lanes) {
        const def = match?.def.params.find((p) => p.key === key);
        let isCut = false;
        const found = def?.type !== 'number' ? given : translate(given, (v) => {
          const converted = convert(key, v);
          const kept = clamp(converted, def.min, def.max);
          isCut ||= kept !== converted;
          return kept;
        }, (def.max - def.min) / 1000);
        // Moving choices hold names instead of numbers, so nothing is found in them.
        if (match && (!trackId || !def || def.type === 'choice' || !found.length)) {
          if (!bypass) note('missing', trackId, `One moving setting of ${match.def.name} on ${where} has no equivalent here and stays still${when}.`);
        } else if (found.length) {
          automation[lane.effect(id, key)] = found;
          if (match && isCut && !bypass) changed.add(match.def.name);
        }
      }
      if (!match) return { id, type: `bandlab:${slug}`, bypass, params: given };
      const mapped = { ...given };
      for (const [key, v] of Object.entries(given)) if (typeof v === 'number') mapped[key] = convert(key, v);
      if (isLimiter) Object.assign(mapped, { input: limiter.input - limiter.threshold, threshold: 0 }, given.type === 'none' && { type: 'neutral' });
      if (slug === 'tubeScreamer' && given.mode === 'overdrive') mapped.mode = 'classic';
      if (!bypass && !fits(match.def, { ...obj(raw.params), ...mapped })) changed.add(match.def.name);
      const params = deps.resolveParams(match.def, { ...match.defaults, ...mapped });
      const original = Object.entries(given).filter(([key, value]) => own(params, key) !== value);
      return { id, type: match.def.id, bypass, params, ...(original.length && { importedParams: Object.fromEntries(original) }) };
    });
    if (changed.size) {
      note('approximate', trackId, `Some settings of ${and([...changed])} on ${where} don't exist here or go further than ours, so it may sound different${when}.`);
    }
    if (similar.size) {
      note('approximate', trackId,
        `${and([...similar])} on ${where} ${similar.size > 1 ? 'are our own versions' : 'is our own version'} and may sound a little different${when}.`);
    }
    return { effects, automation };
  }

  /** Whether every given setting is used at its own value, or one that means the same, like "8" for 8. */
  function fits(def: EffectDef, given: Json): boolean {
    // With a default that can't be a real value, a setting that falls back to it shows.
    const unread = '\0';
    const strict = { ...def, params: def.params.map((p) => ({ ...p, default: unread })) } as unknown as EffectDef;
    return Object.entries(given).every(([key, value]) => {
      if (value === null || value === undefined) return true;
      if (typeof value === 'object') return false;
      const used = own(deps.resolveParams(strict, { [key]: value as ParamValue }), key);
      return used !== undefined && used !== unread && (typeof used !== 'number' || used === Number(value));
    });
  }

  const rawTracks = list(rev.tracks).map((t, i) => ({ t, order: num(t.order, i) }))
    .sort((a, b) => a.order - b.order).map(({ t }) => t);

  // Buses: BandLab has one, a shared reverb. A send to a bus that isn't described still needs one.
  const buses: Bus[] = [];
  const busIds = new Map<string, Id>();
  const usedSends = new Set(rawTracks.flatMap((t) => list(t.auxSends))
    .filter((s) => num(s.sendLevel, 0) > 0 || list(s.automation).length).map((s) => str(s.id)));
  const channels = list(rev.auxChannels);
  for (const id of usedSends) if (id && !channels.some((c) => str(c.id) === id)) channels.push({ id });
  for (const channel of channels) {
    const key = str(channel.id);
    if (!key || busIds.has(key)) continue;
    const preset = str(channel.preset) || 'sharedReverb';
    const isReverb = /reverb/i.test(preset);
    const name = str(channel.name) || (isReverb ? 'Shared reverb' : preset);
    let { effects } = readEffects(channel.effects, null, `'${name}'`, '');
    let returnLevel = num(channel.returnLevel, 1, 0, 2);
    if (!effects.length) {
      if (isReverb) returnLevel = 0;
      // Two songs that send tracks to it have no trace of it in BandLab's own mix, not even in quiet places. So it
      // starts all the way down. On a send only the echo belongs in the return, so our reverb runs fully wet.
      const stock = isReverb ? deps.effectForBandlab('reverbHybrid') : undefined;
      effects = [{
        id: newId(), type: stock?.def.id ?? `bandlab:${preset}`, bypass: false,
        params: stock ? deps.resolveParams(stock.def, { ...stock.defaults, dryWetMix: 1 }) : {},
      }];
      if (usedSends.has(key)) {
        note(isReverb ? 'approximate' : 'missing', null, isReverb
          ? `BandLab's finished mix has nothing of its shared reverb in it, so it starts turned down here. Turn up '${name}' in the mixer to hear ours.`
          : `OpenLabanda.Studio doesn't have the shared effect '${preset}' yet, so tracks sent to it get no extra effect.`);
      }
    }
    const moves = Array.isArray(channel.automation) ? [channel.automation] : Object.values(obj(channel.automation));
    if (usedSends.has(key) && moves.some((v) => points(v, (x) => x).length)) {
      note('missing', null, `The level of the shared effect '${name}' moves in BandLab. Here it stays the same through the song.`);
    }
    const id = newId();
    busIds.set(key, id);
    buses.push({ id, name, returnLevel, effects });
  }

  const groupIds = new Map<string, Id>();
  const groups = list(rev.trackGroups).map((g, i): TrackGroup => {
    const id = newId();
    groupIds.set(str(g.id), id);
    return { id, name: str(g.name) || `Group ${i + 1}`, color: readColor(g, i), collapsed: false };
  });

  const songEnd = num(rev.duration, 0, 0, DAY)
    || Math.max(0, ...rawTracks.flatMap((t) => list(t.regions).map((r) => num(r.endPosition, 0, 0, DAY))));

  const rendered = new Set<string>();
  function readTrack(t: Json, index: number): Track {
    const track = newTrack('audio', written(t.name) || `Track ${index + 1}`, readColor(t, index));
    const { id, name } = track;
    const quoted = `'${name}'`;
    const type = str(t.type).toLowerCase();
    // Two tracks with one id share one file, which can only be the sound of one of them.
    const file = own(files.renders, str(t.id));
    const renderPath = file && !rendered.has(file) ? file : undefined;
    if (renderPath) rendered.add(renderPath);
    const when = renderPath ? ' when the track is set to Editable' : '';

    const isDrumType = /drum|creators-kit|sampler/.test(type);
    const cut = new Set<string>();
    // A pattern points at a MIDI file. Only regions place it on the timeline.
    const patterns = (typeof t.patterns === 'string' ? [t.patterns] : Object.values(t.patterns ?? {}))
      .filter((p) => (typeof p === 'string' ? p.trim() : p && typeof p === 'object' && Object.keys(p).length));
    const readable = list(patterns).filter((p) => str(p.sampleId) && maybe(p.endPosition) !== undefined);
    let clips = [...list(t.regions), ...readable];
    const placed = new Set(clips.map((r) => str(r.sampleId)));
    const sparePatterns: Track['sparePatterns'] = [];
    let hasUnread = false;
    patterns.forEach((pattern, i) => {
      const p = obj(pattern);
      const sampleId = str(p.sampleId);
      if (sampleId && (placed.has(sampleId) || maybe(p.endPosition) !== undefined)) return;
      const path = own(files.samples, sampleId);
      const midi = path && deps.midi?.get(path);
      if (!midi || !isDrumType) { hasUnread = true; return; }
      const notes = sortNotes(notesOf(midi, 1, 0));
      const bar = (beatsPerBar * 4 / beatUnit) * 60 / bpm;
      const last = notes.reduce((end, n) => Math.max(end, n.start + n.duration), 0);
      // shortcut: a pattern without a clip has no loop length, use whole bars until the export gives one.
      const duration = Math.max(1, Math.ceil(last / bar - 1e-5)) * bar;
      sparePatterns.push({ name: `BandLab pattern ${i + 1}`, notes, duration });
    });
    let lost = 0;
    let empty = 0;
    const wholeId = str(t.sampleId);
    const whole = samples.get(wholeId);
    if (!clips.length && wholeId && whole?.status !== 'Empty' && whole?.name !== 'regions-mix') {
      const path = own(files.samples, wholeId);
      const end = path === undefined ? 0 : deps.durations?.get(path) ?? songEnd;
      if (end > 0) clips = [{ sampleId: wholeId, startPosition: 0, endPosition: end }];
      else lost++;
    }

    const regions = clips.flatMap((r): Region[] => {
      const sampleId = str(r.sampleId);
      const sample = samples.get(sampleId) ?? {};
      const path = own(files.samples, sampleId);
      const start = num(r.startPosition, 0, -DAY, DAY);
      // A negative speed plays the clip backwards.
      const speed = num(r.playbackRate, 1) || 1;
      const rate = reach(cut, 'speed', 0.05, 20)(Math.abs(speed));
      // Without an end, a clip lasts as long as its sound.
      const duration = num(r.endPosition, start + num(sample.duration, 0, 0, DAY) / rate, -DAY, DAY) - start;
      if (duration <= 0 || start + duration <= 0) {
        empty++;
        return [];
      }
      const midi = path === undefined ? undefined : deps.midi?.get(path);
      if (path === undefined || (!midi && (sample.isMidi === true || /\.midi?$/i.test(path)))) {
        lost++;
        return [];
      }
      const pitchShift = reach(cut, 'pitch', -48, 48)(r.pitchShift);
      const clip = written(r.name) || written(sample.name) || name;
      // BandLab counts the offset in timeline seconds; we count it in the sound's own, and both from the end
      // of a sound played backwards. Notes are already on the timeline by the time they are placed.
      let offset = num(r.sampleOffset, 0, -DAY, DAY) * (midi ? 1 : rate);
      // That end is the one of the file, silence and all. Without it, the clip would begin up to 23 ms too early.
      const heard = speed < 0 && !midi ? Math.round((deps.durations?.get(path) ?? 0) * RATE) : 0;
      offset -= (Math.ceil(heard / PACKET) * PACKET - heard) / RATE;
      // It rounds the start and the offset to samples one by one. We round their difference, which can come
      // out one sample off, enough to dull the treble against its own mix.
      const origin = Math.round(start * RATE) - Math.round(offset * RATE);
      if (!midi && speed === 1 && origin !== frameAt(start - offset, RATE)) offset = start - origin / RATE;
      const givenLoop = num(r.loopLength, 0, 0, DAY);
      const loopLength = givenLoop >= MIN_LOOP && duration / givenLoop < MOST_REPEATS ? givenLoop : 0;
      if (loopLength !== givenLoop && givenLoop < duration) note('approximate', id, `Some repeats on ${quoted} are too short for OpenLabanda.Studio, so those clips play without repeating${when}.`);
      const preservePitch = r.pitchTimeCorrection !== false;
      const placing = {
        offset, loopLength, gain: reach(cut, 'clip gain', 0, 100)(r.gain, 1),
        fadeIn: num(r.fadeIn, 0, 0, duration), fadeOut: num(r.fadeOut, 0, 0, duration),
      };
      const region: Region = midi ? { ...newMidiRegion(start, duration, notesOf(midi, rate, pitchShift), clip), ...placing } : {
        ...newAudioRegion(assetFor(path, str(sample.name) || clip), start, duration, clip), ...placing,
        playbackRate: rate, pitchShift, preservePitch, reversed: speed < 0,
        ...(preservePitch && (rate !== 1 || pitchShift !== 0) && { stretch: { start, offset, loopLength, into: 0 } }),
      };
      if (start >= 0) return [region];
      // Our timeline has nothing before zero. What sounds after it stays where it is.
      const after = sliceRegion(region, 0, DAY);
      if (!after.length) empty++;
      return after;
    });
    if (empty) note('info', id, `${empty} ${empty > 1 ? 'clips' : 'clip'} on ${quoted} had no length or ended before the song begins, so nothing of ${empty > 1 ? 'them' : 'it'} was brought over.`);

    function notesOf(midi: MidiFile, rate: number, pitchShift: number) {
      // Notes sit on beats, so a file written at another tempo (or with none, read as 120) follows the
      // song's. If the clip's speed says the same thing again, it is applied once.
      const tempo = midi.bpm > 0 ? played / midi.bpm : 1;
      const extra = Math.abs(rate / tempo - 1) < 0.01 ? 1 : rate;
      const transpose = isDrumType ? 0 : Math.round(pitchShift);
      if (transpose !== pitchShift) {
        note('approximate', id, `A pitch change on the notes of ${quoted} was rounded or left out${when}.`);
      }
      return midi.tracks.flatMap((m) => m.notes).map((n) => ({
        start: n.start / tempo / extra, duration: n.duration / tempo / extra,
        pitch: num(n.pitch + transpose, 60, 0, 127), velocity: n.velocity,
      }));
    }
    if (lost) {
      note('missing', id, renderPath
        ? `${lost} ${lost > 1 ? 'clips' : 'clip'} on ${quoted} could not be saved from BandLab and will be missing${when}.`
        : `${lost} ${lost > 1 ? 'clips' : 'clip'} on ${quoted} could not be saved from BandLab and will be silent.`);
    }

    const kit = obj(t.samplerKit);
    const layers = list(obj(kit.kit).layers);
    const soundbank = str(t.soundbank) || str(obj(t.soundbank).name) || str(kit.displayName) || str(kit.name);
    const hasMidi = regions.some((r) => r.type === 'midi');
    const hasAudio = regions.some((r) => r.type === 'audio');
    const plays = hasMidi || (!hasAudio && (isDrumType || soundbank !== '' || /synth|piano|keys|organ|string|brass/.test(type)));
    const kind: TrackKind = !plays ? 'audio' : isDrumType ? 'drums' : 'instrument';
    if (hasUnread) {
      note('missing', id, renderPath
        ? `The drum pattern on ${quoted} could not be read. The track sounds right in Exact, but ${regions.length ? 'plays without it' : 'is empty'}${when}.`
        : `The drum pattern on ${quoted} could not be read, and BandLab's recording of the track is not in the export, so ${regions.length ? 'the track plays without it' : 'it is empty'}.`);
    }

    let instrument: InstrumentRef | null = null;
    if (kind !== 'audio' && layers.length) {
      const pads: SamplerPad[] = [];
      const taken = new Set<number>();
      const groups = new Map<string, number>();
      let [loaded, doubled] = [0, 0];
      const ranges: [pad: SamplerPad, from: number, to: number][] = [];
      for (const layer of layers) {
        const pitch = maybe(layer.pitch);
        const path = own(files.samples, str(layer.sampleId));
        if (pitch === undefined || !Number.isInteger(pitch) || pitch < 0 || pitch > 127 || !path || /\.midi?$/i.test(path)) continue;
        loaded++;
        if (taken.has(pitch)) { doubled++; continue; }
        taken.add(pitch);
        const offset = num(layer.startTime, 0, 0, DAY);
        const name = str(layer.name) || `Pad ${pitch}`;
        // A pad has one group here. Those that share one cut each other off.
        const group = Array.isArray(layer.mutexGroups) ? str(layer.mutexGroups[0]) : '';
        if (group && !groups.has(group)) groups.set(group, groups.size + 1);
        const pad: SamplerPad = {
          pitch, name, assetId: assetFor(path, name), offset, length: num(layer.endTime, offset, offset, DAY) - offset,
          gain: num(layer.volume, 1, 0, 4), pan: num(layer.pan, 0, -1, 1), tune: num(layer.pitchShift, 0, -24, 24),
          chokeGroup: groups.get(group) ?? 0, oneShot: layer.launchMode !== 1 && layer.isLoop !== true,
          ...(layer.isLoop === true && { loop: true }),
          // A sound that stops from one sample to the next clicks.
          ...(maybe(layer.attackTime) !== undefined && { attack: num(layer.attackTime, 0, 0.001, 10) }),
          ...(maybe(layer.releaseTime) !== undefined && { release: num(layer.releaseTime, 0, 0.005, 10) }),
        };
        pads.push(pad);
        ranges.push([pad, num(layer.minKeyRange, pitch, 0, pitch), num(layer.maxKeyRange, pitch, pitch, 127)]);
      }
      // A sound can also play on the keys around its own, higher and lower, where no other sound is.
      for (const [pad, from, to] of ranges) {
        for (let pitch = Math.ceil(from); pitch <= to; pitch++) {
          if (taken.has(pitch)) continue;
          taken.add(pitch);
          pads.push({ ...pad, pitch, tune: pad.tune + (obj(kit.kit).transposable === false ? 0 : pitch - pad.pitch) });
        }
      }
      instrument = { id: 'sampler', params: {}, pads };
      if (loaded !== layers.length) {
        note('missing', id, `Only ${loaded} of ${layers.length} sampler sounds on ${quoted} could be loaded${when}. Export again with the latest exporter to include pad sounds.`);
      }
      if (doubled) note('missing', id, `${doubled} sampler ${doubled > 1 ? 'sounds' : 'sound'} on ${quoted} ${doubled > 1 ? 'share a key with others' : 'shares a key with another'}. Only the first on each key plays here${when}.`);
      if (pads.length) note('approximate', id, `The sampler on ${quoted} uses the original sounds. Their tone and how they stop or repeat may differ${when}.`);
    } else if (kind !== 'audio') {
      // Pads whose own sounds are gone get a kit, not a piano.
      const match = deps.matchImported(soundbank || name, kind === 'drums' ? `${type} kit` : type);
      instrument = { id: match.id, params: {}, ...(soundbank ? { importedName: soundbank } : {}) };
      if (hasMidi) {
        note('approximate', id, kind === 'drums'
          ? `The drum sounds on ${quoted} are ours, not BandLab's${renderPath ? ',' : ''}${when}.`
          : `The instrument on ${quoted} is ${match.confident ? 'our closest match' : 'a stand-in'}${soundbank ? ` for '${soundbank}'` : ''}, not BandLab's own sound${renderPath ? ',' : ''}${when}.`);
      }
    }

    const automation: Track['automation'] = {};
    const addLane = (key: string, found: AutomationPoint[]) => { if (found.length) automation[key] = found; };
    const moves = obj(t.automation);
    addLane(lane.volume, points(moves.volume, reach(cut, 'volume', 0, 2)));
    addLane(lane.pan, points(moves.pan, reach(cut, 'panning', -1, 1)));
    addLane(lane.fxMix, points(moves.fxMix, reach(cut, 'effect mix', 0, 1)));
    const sends = list(t.auxSends).flatMap((s) => {
      const busId = busIds.get(str(s.id));
      const level = reach(cut, 'send level', 0, 2);
      if (!busId) {
        if (num(s.sendLevel, 0) > 0 || points(s.automation, level).length) note('missing', id, `${quoted} is sent to a shared effect that BandLab doesn't name, so the send was left out.`);
        return [];
      }
      addLane(lane.send(busId), points(s.automation, level));
      return [{ busId, level: level(s.sendLevel) }];
    });
    const saved = Array.isArray(t.effects) ? t.effects : obj(t.effects).effects, tuning = obj(t.autoPitch);
    const chain = readEffects([...(tuning.bypass === true ? [] : own(TUNING_KINDS, str(tuning.slug)) ?? []), ...list(saved)], id, quoted, when);
    const strange = new Set([
      ...unknownIn(t, known.track), ...unknownIn(obj(t.autoPitch), known.tuning), ...list(t.regions).flatMap((r) => unknownIn(r, known.clip)),
      ...unknownIn(moves, known.lanes), ...list(saved).flatMap((e) => unknownIn(e, known.effect)),
    ]);
    if (strange.size) note('info', id, `BandLab saved something with ${quoted} that OpenLabanda.Studio doesn't know: ${and([...strange])}.${renderPath ? ' You hear it as long as the track is set to Exact.' : ''}`);

    // Older songs may only have the name of a preset, with none of its effects.
    const preset = str(t.preset);
    const hasOnlyPreset = !/^(none|custom|default)?$/i.test(preset) && !list(saved).length;
    if (hasOnlyPreset) note('missing', id, `BandLab only saved the name of the effect preset '${preset}' on ${quoted}, not what is in it, so its effects are missing${when}.`);

    const autoPitch = readAutoPitch(obj(t.autoPitch), id, quoted, when);
    // With nothing but plain clips, playing them equals BandLab's render, which clips where they are boosted.
    const isPlain = kind === 'audio' && regions.length > 0 && !lost && !hasUnread && !hasOnlyPreset && !strange.size && (!autoPitch || autoPitch.bypass) && chain.effects.every((e) => e.bypass)
      && regions.every((r) => r.type === 'audio' && r.playbackRate === 1 && !r.reversed && r.pitchShift === 0);

    if (!renderPath && regions.length) {
      note('approximate', id, `BandLab's own recording of ${quoted} is not in the export, so the track plays from its clips.`);
    }
    const mixer = { volume: reach(cut, 'volume', 0, 2)(t.volume, 1), pan: reach(cut, 'panning', -1, 1)(t.pan), fxMix: reach(cut, 'effect mix', 0, 1)(t.fxMix, 1) };
    if (cut.size) note('approximate', id, `BandLab goes further than OpenLabanda.Studio with the ${and([...cut])} on ${quoted}, so the nearest value is used.`);
    return {
      ...track, kind, ...mixer, muted: t.isMuted === true, solo: t.isSolo === true,
      groupId: groupIds.get(str(t.trackGroupId)) ?? null,
      regions: regions.sort((a, b) => a.start - b.start), instrument, ...(sparePatterns.length && { sparePatterns }),
      autoPitch, effects: chain.effects, sends, automation: { ...automation, ...chain.automation },
      playback: renderPath && !isPlain ? 'exact' : 'editable',
      exact: renderPath ? { assetId: assetFor(renderPath, name) } : null,
    };
  }

  function readAutoPitch(a: Json, trackId: Id, quoted: string, when: string): AutoPitch | null {
    if (!str(a.scale) && !str(a.tonic) && !str(a.slug) && !str(a.algorithm)) return null;
    const bypass = a.bypass === true;
    // `targetNotes` can be left over from an earlier key, so it only counts for scales without a name we know.
    const root = readNoteName(str(a.tonic));
    const tonic = root?.tonic ?? 0;
    const chosen = [...new Set((Array.isArray(a.targetNotes) ? a.targetNotes : []).filter((n) => Number.isInteger(n)).map((n: number) => (((n - tonic) % 12) + 12) % 12))];
    // A scale that begins nobody knows where would pull the voice to wrong notes.
    const scale = (root && own(scales, str(a.scale).replace(/^scale_/i, '').replace(/[^a-z]/gi, '').toLowerCase()))
      ?? (chosen.length ? chosen.sort((x, y) => x - y) : undefined);
    // Other kinds add voices or colour to the tuning.
    const kind = str(a.slug);
    if (kind && !own(TUNING_KINDS, kind)) {
      const named = kind.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z\d])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
      note(bypass ? 'info' : 'missing', trackId, `The vocal tuning on ${quoted} is of the kind '${named}'${bypass ? ', turned off' : ''}. OpenLabanda.Studio only tunes, without what else that kind adds${when}.`);
    }
    if (!bypass) {
      note('approximate', trackId, scale
        ? `The vocal tuning on ${quoted} is our own and may sound a little different${when}.`
        : `The scale of the vocal tuning on ${quoted} could not be read, so it tunes to the nearest note of any kind${when}.`);
    }
    // The unit of responseTime is not known. 0..1 is read as is, larger values as milliseconds up to 400.
    const response = num(a.responseTime, 0.5, 0);
    return {
      bypass, tonic, scale: [...(scale ?? scales.chromatic!)], ...(kind && { importedName: kind }),
      strength: 1 - Math.min(1, response > 1 ? response / 400 : response), mix: num(a.mix, 1, 0, 1),
    };
  }

  const tracks = rawTracks.map(readTrack);
  const cutSong = new Set<string>();
  const masterVolume = reach(cutSong, 'master volume', 0, 2)(rev.volume, 1);
  if (cutSong.size) note('approximate', null, `The master volume goes further in BandLab than here, so it is set to ${masterVolume * 100} %.`);

  const m = obj(rev.mastering);
  const preset = str(m.preset) || str(obj(m.preset).name);
  const tone = (v: unknown) => (m.eqBypass === true ? 0 : num(v, 0, -24, 24));
  const intensity = num(m.intensity, 100, 0, 100) / 100;
  const mastering: Mastering | null = preset ? {
    ...newMastering('balanced', intensity),
    // `finishImport` measures BandLab's from the finished mix and fills the empty table.
    ...(files.mixdown && { learned: { name: masteringName(preset), intensity, ceiling: 1, table: [] } }),
    bypass: m.bypass === true, input: 10 ** (num(m.inputGain, 0, -60, 24) / 20),
    low: tone(m.lowFreqGain), mid: tone(m.midFreqGain), high: tone(m.highFreqGain),
  } : null;
  if (!files.mixdown) {
    if (mastering && !mastering.bypass) {
      note('approximate', null, `BandLab's mastering "${masteringName(preset)}" was replaced by our Balanced mastering, so it may sound a little different.`);
    }
    note('info', null, 'BandLab\'s finished mix is not in the export, so the song plays from its tracks and can\'t be compared with it.');
  }

  const key = readKey(str(rev.key));
  if (!key && str(rev.key)) note('info', null, `The song's key '${str(rev.key)}' isn't one OpenLabanda.Studio has, so the key is left open.`);
  const songName = written(obj(rev.song).name) || written(rev.name) || 'Imported song';
  const lyrics = obj(rev.lyrics);
  const text = [written(rev.description), written(rev.lyrics) || written(lyrics.content) || written(lyrics.text)].filter(Boolean).join('\n\n');
  const strange = [...new Set([
    ...unknownIn(rev, known.song), ...list(rev.trackGroups).flatMap((g) => unknownIn(g, known.group)), ...channels.flatMap((c) => unknownIn(c, known.shared)),
  ])];
  if (strange.length) note('info', null, `BandLab saved something with this song that OpenLabanda.Studio doesn't know: ${and(strange)}.`);
  if (text) note('info', null, 'Lyrics and description are under Lyrics and notes.');
  const about = obj(rev.song);
  const changed = [about.modifiedOn, rev.modifiedOn].find((v): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v)));
  // Who saved this version is only asked when nothing says whose song it is.
  const people = [...new Set([obj(about.author).id || obj(about.author).name || obj(about.author).username ? about.author : rev.creator, ...list(about.collaborators)]
    .map((p) => written(obj(p).name) || written(obj(p).username)).filter(Boolean))];
  const project: Project = {
    ...newProject(songName), bpm, timeSignature: [beatsPerBar, beatUnit], key,
    masterVolume, mastering, tracks, groups, buses, assets,
    notes: text,
    origin: {
      app: 'bandlab', revisionId: str(rev.id), importedAt: new Date().toISOString(),
      mixdownAssetId: files.mixdown ? assetFor(files.mixdown, `${songName} (BandLab mix)`) : null, notes,
      ...(changed && { modifiedAt: changed }), ...(people.length && { people }),
    },
  };
  project.loop.end = barLength(project) * 4;
  return { project, assetPaths };
}
