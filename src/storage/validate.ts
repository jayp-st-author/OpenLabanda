/** Checks a project from outside before the rest of the app trusts it. */
import { BPM, chainWork, clamp, clipWork, MIN_LOOP, MOST_FADE, MOST_MADE, TRACK_COLORS } from '../model/ops.ts';
import { lane, type Id, type Project, type Track } from '../model/types.ts';

type Check = (v: unknown, path: string) => void;

const fail = (path: string): never => {
  throw new Error(`This project file is damaged or was not made by OpenLabanda.Studio (problem at "${path}").`);
};
const when = (ok: (v: unknown) => boolean): Check => (v, path) => { if (!ok(v)) fail(path); };

const str = when((v) => typeof v === 'string');
const bool = when((v) => typeof v === 'boolean');
const num = when((v) => Number.isFinite(v));
const min = (lo: number) => when((v) => Number.isFinite(v) && (v as number) >= lo);
const between = (lo: number, hi: number) => when((v) => Number.isFinite(v) && (v as number) >= lo && (v as number) <= hi);
const whole = (lo: number, hi: number) => when((v) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi);
const positive = when((v) => Number.isFinite(v) && (v as number) > 0);
const oneOf = (...values: unknown[]) => when((v) => values.includes(v));
const orNull = (c: Check): Check => (v, path) => { if (v !== null) c(v, path); };
const optional = (c: Check): Check => (v, path) => { if (v !== undefined) c(v, path); };
const list = (c: Check): Check => (v, path) => { Array.isArray(v) ? v.forEach((x, i) => c(x, `${path}[${i}]`)) : fail(path); };
const upTo = (most: number, c: Check): Check => (v, path) => { list(c)(v, path); if ((v as unknown[]).length > most) fail(path); };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const record = (c: Check): Check => (v, path) => {
  if (!isObject(v)) return fail(path);
  for (const [k, x] of Object.entries(v)) c(x, `${path}.${k}`);
};
const object = (shape: Record<string, Check>): Check => (v, path) => {
  if (!isObject(v)) return fail(path);
  for (const [k, c] of Object.entries(shape)) c(v[k], path ? `${path}.${k}` : k);
};

// Generous next to what the app and its importers make, but no file can blow up speakers or hang the page.
/** Faders go up to 2. */
const volume = between(0, 8);
/** Clips and pads. BandLab allows up to 100. */
const gain = between(0, 100);

const params = record(when((v) => ['string', 'boolean'].includes(typeof v) || Number.isFinite(v)));
const effects = list(object({ id: str, type: str, bypass: bool, params, importedParams: optional(params) }));
const points = list(object({ time: num, value: num }));

const regionBase = {
  id: str, name: str, start: min(0), duration: positive, offset: num, loopLength: when((v) => v === 0 || (Number.isFinite(v) && (v as number) >= MIN_LOOP)), loopPhase: optional(min(0)), gain, fadeIn: min(0), fadeOut: min(0),
  fadeInCut: optional(min(0)), fadeOutCut: optional(min(0)), muted: bool,
};
/** Notes of a clip with their own pitch. The engine joins them from left to right. */
const pitchEdits: Check = (v, path) => {
  list(object({ start: min(0), end: positive, shift: between(-12, 12), drift: optional(between(0, 1)) }))(v, path);
  (v as { start: number; end: number }[]).forEach((e, i, all) => {
    if (e.end <= e.start || (i > 0 && e.start < all[i - 1]!.end)) fail(`${path}[${i}]`);
  });
};
const audioRegion = object({ ...regionBase, pitchEdits: optional(pitchEdits), stretch: optional(object({ start: num, offset: num, loopLength: min(0), into: min(0) })), assetId: str, playbackRate: positive, pitchShift: between(-120, 120), preservePitch: bool, inTempo: optional(bool), reversed: bool });
const notes = list(object({ start: num, duration: min(0), pitch: num, velocity: between(0, 1) }));
const midiRegion = object({ ...regionBase, notes, slot: optional(str) });
const region: Check = (v, path) => {
  const type = isObject(v) ? v.type : undefined;
  if (type === 'audio') audioRegion(v, path);
  else if (type === 'midi') midiRegion(v, path);
  else fail(`${path}.type`);
};

const pad = object({
  pitch: num, name: str, assetId: str, gain, pan: num, tune: num, offset: min(0), length: min(0), chokeGroup: num, oneShot: bool,
  loop: optional(bool), reversed: optional(bool), normalised: optional(bool), attack: optional(between(0, 60)), release: optional(between(0, 60)), tone: optional(between(1, 1e5)),
  color: optional(str),
});

/** Lanes that move a fader; effects know the limits of their own settings. */
const lanes: Check = (v, path) => {
  record(points)(v, path);
  for (const [key, p] of Object.entries(v as Record<string, { value: number }[]>)) {
    const limit = key === lane.fxMix ? between(0, 1) : key === lane.volume || key.startsWith(lane.send('')) ? volume : null;
    if (limit) p.forEach((x, i) => limit(x.value, `${path}.${key}[${i}].value`));
  }
};

const render = object({
  assetId: str, before: optional(orNull(str)), of: optional(str), tempo: optional(between(1, 1000)), left: optional(bool), fx: optional(list(str)),
  made: optional(object({ bpm: between(BPM.min, BPM.max), regions: list(region) })), was: optional(object({ effects, fxMix: between(0, 1), automation: lanes })),
});
const exact: Check = (v, path) => {
  render(v, path);
  const { made, was } = v as NonNullable<Track['exact']>;
  if (clipWork(made?.regions ?? []) + (was ? chainWork(was) : 0) >= MOST_MADE) fail(`${path}.made`);
};

const absent = when((v) => v === undefined);
const tuning = {
  bypass: bool, tonic: num, scale: list(num), strength: num, mix: num, importedName: optional(str),
  way: optional(oneOf('natural', 'tight', 'gentle')), vibrato: optional(between(0, 1)), formant: optional(between(-5, 5)),
  voices: optional(upTo(2, object({ interval: whole(-12, 12), level: between(0, 1), pan: between(-1, 1) }))),
  octave: optional(object({ up: bool, level: between(0, 1) })), colour: optional(upTo(8, object({ type: str, params }))),
};
const track = object({
  id: str, name: str, kind: oneOf('audio', 'instrument', 'drums'), volume, pan: num, muted: bool, solo: bool,
  groupId: orNull(str), regions: list(region), instrument: orNull(object({ id: str, params, pads: optional(list(pad)), importedName: optional(str) })),
  sparePatterns: optional(list(object({ name: str, duration: positive, notes }))),
  autoPitch: orNull(object({ ...tuning, character: optional(str), before: optional(orNull(object({ ...tuning, character: absent, before: absent }))) })),
  effects, fxMix: between(0, 1), sends: list(object({ busId: str, level: volume })), automation: lanes,
  playback: oneOf('exact', 'editable'), exact: orNull(exact),
});

const project = object({
  id: str, name: str, bpm: between(BPM.min, BPM.max), timeSignature: list(whole(1, 255)), key: orNull(str), masterVolume: volume, fadeOut: optional(num),
  mastering: orNull(object({
    preset: str, intensity: num, bypass: bool, input: optional(num), low: optional(num), mid: optional(num), high: optional(num),
    // The ceiling is before the master fader, so a mix made with that far down has a high one.
    learned: optional(orNull(object({ name: str, intensity: num, ceiling: between(0, 1e4), table: list(between(-8, 8)), delays: optional(list(between(-0.01, 0.01))) }))),
    reference: optional(orNull(object({ name: str, curve: list(between(-6, 6)), gain: between(-12, 12), amount: between(0, 1) }))),
  })),
  exactMix: optional(orNull(object({
    assetId: str, delay: num, signature: str, masterVolume: volume,
    rest: optional(orNull(object({
      assetId: str, mixer: optional(num), gain: between(0, 1e4), mastered: bool,
      tracks: list(object({ id: str, volume, pan: num, volumes: points, pans: points, ring: between(0, 60), sounds: list(object({ from: num, to: num, what: str })) })),
      unlike: optional(list(object({ id: str, why: oneOf('cut', 'other') }))),
    }))),
  }))),
  tracks: list(track), groups: list(object({ id: str, name: str, collapsed: bool })),
  buses: list(object({ id: str, name: str, returnLevel: volume, effects })), markers: list(object({ id: str, time: num, name: str })),
  loop: object({ start: num, end: num, enabled: bool }), notes: str,
  assets: record(object({ id: str, name: str, kind: oneOf('audio', 'midi'), ext: when((v) => typeof v === 'string' && /^[a-z0-9]{1,8}$/i.test(v)), duration: optional(num), takeAt: optional(num), cleaned: optional(object({ assetId: str, at: min(0) })) })),
  origin: optional(object({
    app: oneOf('bandlab'), revisionId: str, song: optional(str), importedAt: str, mixdownAssetId: orNull(str),
    notes: list(object({ level: oneOf('info', 'approximate', 'missing'), trackId: orNull(str), text: str })),
    modifiedAt: optional(when((v) => typeof v === 'string' && !Number.isNaN(Date.parse(v)))), people: optional(list(str)),
  })),
  // It goes into the page as it is, so it may only be a picture, and a small one.
  cover: optional(when((v) => typeof v === 'string' && v.length < 300_000 && /^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/]+=*$/i.test(v))),
});

/** Sounds that clips, pads and renders of the project play. Others are only listed, such as those of deleted clips. */
export function usedAssets(p: Project): Set<Id> {
  return new Set([p.exactMix?.assetId, p.exactMix?.rest?.assetId, ...p.tracks.flatMap((t) => [
    t.exact?.assetId, t.exact?.before ?? undefined, ...t.regions.map((r) => (r.type === 'audio' ? r.assetId : undefined)), ...(t.instrument?.pads ?? []).map((x) => x.assetId),
  ]), ...(p.exactMix?.untouched ? usedAssets(p.exactMix.untouched) : [])].filter((id) => id !== undefined));
}

/** Colours end up in the page's styles, where other text could load things from elsewhere. So anything but a hex colour becomes one. */
const HEX = /^#(?:[0-9a-f]{3}){1,2}$/i;
const isHex = (x: unknown): boolean => typeof x === 'string' && HEX.test(x);
export function safeColors(p: Project): Project {
  const clean = <T extends { color: string }>(all: T[]): T[] => (
    all.every((x) => isHex(x.color)) ? all : all.map((x) => (isHex(x.color) ? x : { ...x, color: TRACK_COLORS[0] }))
  );
  const pads = p.tracks.map((t) => {
    const old = t.instrument?.pads;
    if (!old?.some((x) => x.color !== undefined && !isHex(x.color))) return t;
    return { ...t, instrument: { ...t.instrument!, pads: old.map((x) => (x.color === undefined || isHex(x.color) ? x : { ...x, color: TRACK_COLORS[0] })) } };
  });
  const [tracks, groups] = [clean(pads.every((t, i) => t === p.tracks[i]) ? p.tracks : pads), clean(p.groups)];
  return tracks === p.tracks && groups === p.groups ? p : { ...p, tracks, groups };
}

/** A fade-out of the song that is too long or below zero becomes the nearest that isn't. */
export function safeFade(p: Project): Project {
  const fadeOut = clamp(p.fadeOut ?? 0, 0, MOST_FADE);
  return p.fadeOut === undefined || p.fadeOut === fadeOut ? p : { ...p, fadeOut };
}

/** Far more than any song has, but few enough to draw and play. Repeats count, because each is drawn and played. */
export function tooMuch(p: Project): boolean {
  let regions = 0;
  let pieces = p.markers.length;
  for (const t of p.tracks) {
    regions += t.regions.length;
    for (const pattern of t.sparePatterns ?? []) pieces += 1 + pattern.notes.length;
    for (const r of t.regions) {
      const rounds = r.loopLength ? Math.ceil(r.duration / r.loopLength) : 1;
      if (rounds > 100_000) return true;
      if (r.type === 'midi') pieces += rounds * r.notes.length;
    }
    for (const points of Object.values(t.automation)) pieces += points.length;
  }
  const chains = [...p.tracks, ...p.buses].map((x) => x.effects.length);
  return p.tracks.length > 2000 || p.buses.length > 200 || regions > 100_000 || pieces > 2_000_000 || chains.some((n) => n > 200);
}

/** Returns the project, or throws a sentence saying what is wrong with it. Use what it returns: it may have mended colours and the fade-out. */
export function validateProject(value: unknown): Project {
  if (!isObject(value) || value.format !== 'openlab-project') throw new Error('This is not an OpenLabanda.Studio project.');
  if (typeof value.version === 'number' && value.version > 1) {
    throw new Error('This project was made with a newer version of OpenLabanda.Studio. Reload the page to update, then open it again.');
  }
  oneOf(1)(value.version, 'version');
  project(value, '');
  const p = value as unknown as Project;
  if (p.timeSignature.length !== 2 || !Number.isInteger(Math.log2(p.timeSignature[1])) || p.timeSignature[0] / p.timeSignature[1] > 64) fail('timeSignature');
  if (tooMuch(p)) fail('tracks');
  for (const [id, asset] of Object.entries(p.assets)) if (asset.id !== id || !/^[\w.-]+$/.test(id) || /^\.+$/.test(id)) fail(`assets.${id}`);
  const known = (id: string, path: string) => { if (!Object.hasOwn(p.assets, id)) fail(path); };
  if (p.exactMix) known(p.exactMix.assetId, 'exactMix');
  if (p.exactMix?.rest) known(p.exactMix.rest.assetId, 'exactMix.rest');
  if (p.exactMix?.untouched && validateProject(p.exactMix.untouched).exactMix) fail('exactMix.untouched');
  p.tracks.forEach((t, i) => {
    if (t.exact) known(t.exact.assetId, `tracks[${i}].exact`);
    if (t.exact?.before) known(t.exact.before, `tracks[${i}].exact.before`);
    if (t.playback === 'exact' && !t.exact) fail(`tracks[${i}].exact`);
    t.regions.forEach((r, n) => { if (r.type === 'audio') known(r.assetId, `tracks[${i}].regions[${n}].assetId`); });
    t.instrument?.pads?.forEach((x, n) => known(x.assetId, `tracks[${i}].instrument.pads[${n}]`));
  });
  if (new Set(p.tracks.map((t) => t.id)).size !== p.tracks.length) fail('tracks');
  return safeColors(safeFade(p));
}
