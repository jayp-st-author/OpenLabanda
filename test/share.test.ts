/** Several people, one song: whatever they do and however bad the line is, they end up with the same one. */
import { isDeepStrictEqual } from 'node:util';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { isPieced } from '../src/engine/kept.ts';
import { effectForBandlab, resolveParams } from '../src/effects/registry.ts';
import { importBandlab } from '../src/import/bandlab/import.ts';
import { matchImported } from '../src/instruments/registry.ts';
import * as ops from '../src/model/ops.ts';
import { reuse, useStudio, type StudioState } from '../src/model/store.ts';
import { lane, type Asset, type Id, type MidiRegion, type Note, type Project, type Region, type SamplerPad, type Track } from '../src/model/types.ts';
import { apply, diff, type Change } from '../src/share/changes.ts';
import { applyBatch, firstBatch } from '../src/share/batch.ts';
import { type Heard, People, playheadOf, type Presence } from '../src/share/presence.ts';
import { type Kept, SharedSong, type Batch, type FromServer, type Numbered, type Transport } from '../src/share/session.ts';
import { validateProject } from '../src/storage/validate.ts';
import { makeSong } from './fixtures/make-song.ts';
import { deps } from './fixtures/stand-ins.ts';

// --- Chance that repeats ---------------------------------------------------------------------

function seeded(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (n: number) => Math.floor(next() * n);
  return { next, upTo, pick: <T>(list: readonly T[]): T | undefined => list[upTo(list.length)], chance: (p: number) => next() < p };
}
type Chance = ReturnType<typeof seeded>;

let ids = 0;
beforeEach(() => {
  ids = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`);
});
afterEach(() => { vi.restoreAllMocks(); });

// --- Songs -----------------------------------------------------------------------------------

const note = (start: number, pitch = 60, velocity = 0.8): Note => ({ start, duration: 0.25, pitch, velocity });
const asset = (id: Id): Asset => ({ id, name: `${id}.wav`, kind: 'audio', ext: 'wav', duration: 20 });
const pad = (pitch: number, assetId: Id): SamplerPad => (
  { pitch, name: 'Pad', assetId, gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true }
);
const effect = (id: Id) => ({ id, type: 'delay', bypass: false, params: { mix: 0.5, time: 0.3, mode: 'tape' } });
const regions = (p: Project) => p.tracks.flatMap((t) => t.regions);
const clip = (p: Project, id: Id) => regions(p).find((r) => r.id === id);
const only = <T>(...items: T[]) => new Set(items);
const sendTo = (busId: Id, level: number) => (t: Track): Track => ({ ...t, sends: [...t.sends.filter((s) => s.busId !== busId), { busId, level }] });
const removeBus = (p: Project, id: Id): Project => ({
  ...p, buses: p.buses.filter((b) => b.id !== id),
  tracks: p.tracks.map((t) => {
    const { [lane.send(id)]: _gone, ...automation } = t.automation;
    return { ...t, sends: t.sends.filter((s) => s.busId !== id), automation };
  }),
});

/** Two audio tracks (vox is Exact), keys, a sampler, a bus, a group and markers. */
function smallSong(): Project {
  const make = (id: Id, kind: Track['kind'], more: Partial<Track>): Track => ({ ...ops.newTrack(kind, id), id, ...more });
  const audio = (id: Id, start: number): Region => ({ ...ops.newAudioRegion('a1', start, 3, id), id });
  const midi = (id: Id, notes: Note[]): Region => ({ ...ops.newMidiRegion(0, 8, notes, id), id });
  return ops.withOriginals({
    ...ops.newProject('Song'), id: 'song', mastering: ops.newMastering('warm'),
    assets: { a1: asset('a1'), a2: asset('a2'), render: asset('render') },
    groups: [{ id: 'g1', name: 'Voices', color: '#ffb000', collapsed: false }],
    buses: [{ id: 'b1', name: 'Reverb', returnLevel: 1, effects: [effect('be1')] }, { id: 'b2', name: 'Delay', returnLevel: 1, effects: [] }],
    markers: [{ id: 'm1', time: 1, name: 'Verse' }, { id: 'm2', time: 5, name: 'Chorus' }],
    tracks: [
      make('vox', 'audio', {
        groupId: 'g1', regions: [audio('r1', 0), audio('r2', 4)], effects: [effect('e1'), effect('e2')], sends: [{ busId: 'b1', level: 0.5 }, { busId: 'b2', level: 0.2 }],
        automation: { [lane.volume]: [{ time: 0, value: 1 }, { time: 2, value: 0.5 }], [lane.send('b1')]: [{ time: 1, value: 1 }], [lane.effect('e1', 'mix')]: [{ time: 0, value: 0 }, { time: 3, value: 1 }] },
        playback: 'exact', exact: { assetId: 'render' }, autoPitch: { bypass: false, tonic: 0, scale: [0, 2, 4], strength: 0.5, mix: 1 },
      }),
      make('double', 'audio', { groupId: 'g1', regions: [audio('r3', 2)] }),
      make('keys', 'instrument', { regions: [midi('n1', [note(0), note(1), note(1, 64), note(2)])], instrument: { id: 'piano', params: { tone: 0.5, decay: 1 } } }),
      make('beat', 'drums', { regions: [midi('n2', [note(0, 36), note(0.5, 38)])], instrument: { id: 'sampler', params: {}, pads: [pad(36, 'a1'), pad(38, 'a2')] } }),
    ],
  });
}

/** Everything a person could do, each with real functions of ops.ts. */
const actions: ((p: Project, c: Chance) => Project)[] = (() => {
  const someTrack = (p: Project, c: Chance) => c.pick(p.tracks)?.id ?? '';
  const someClips = (p: Project, c: Chance) => new Set([c.pick(regions(p))?.id ?? '', ...(c.chance(0.3) ? [c.pick(regions(p))?.id ?? ''] : [])]);
  const someNotes = (p: Project, c: Chance, change: (notes: Note[]) => Note[]) => {
    const r = c.pick(regions(p).filter((x): x is MidiRegion => x.type === 'midi'));
    return r ? ops.setNotes(p, r.id, change(r.notes)) : p;
  };
  const someEffect = (p: Project, c: Chance, change: (track: Id, effect: Id) => Project) => {
    const t = c.pick(p.tracks.filter((x) => x.effects.length));
    return t ? change(t.id, c.pick(t.effects)!.id) : p;
  };
  const time = (c: Chance) => c.upTo(40) / 4;
  const points = (c: Chance) => Array.from({ length: c.upTo(4) }, () => ({ time: time(c), value: c.next() }));
  const alter = (change: (r: Region, c: Chance) => Region) => (p: Project, c: Chance) => ops.mapRegions(p, someClips(p, c), (r) => change(r, c));
  return [
    (p, c) => ops.updateTrack(p, someTrack(p, c), { volume: c.next() * 2 }),
    (p, c) => ops.updateTrack(p, someTrack(p, c), { pan: c.next() * 2 - 1, muted: c.chance(0.5) }),
    (p, c) => ops.updateTrack(p, someTrack(p, c), { name: `Name ${c.upTo(99)}`, groupId: c.pick(p.groups)?.id ?? null }),
    (p, c) => ops.addTrack(p, { ...ops.newTrack(c.pick(['audio', 'instrument', 'drums'] as const)!, 'New'), instrument: { id: 'synth', params: { cutoff: 1 } } }, c.upTo(p.tracks.length + 1)),
    (p, c) => (p.tracks.length > 2 ? ops.removeTracks(p, only(someTrack(p, c))) : p),
    (p, c) => ops.moveTrack(p, someTrack(p, c), c.upTo(p.tracks.length)),
    (p, c) => (p.tracks.length < 9 ? ops.duplicateTrack(p, someTrack(p, c)) : p),
    (p, c) => ops.renderToClips(p, someTrack(p, c)),
    (p, c) => {
      const t = c.pick(p.tracks);
      if (!t) return p;
      if (t.kind !== 'audio') return ops.addRegion(p, t.id, ops.newMidiRegion(time(c), 4, [note(c.upTo(4)), note(c.upTo(4), 62)]));
      const id = ops.newId();
      return ops.addRegion({ ...p, assets: { ...p.assets, [id]: asset(id) } }, t.id, ops.newAudioRegion(id, time(c), 3, 'Take'));
    },
    (p, c) => ops.removeRegions(p, someClips(p, c)),
    (p, c) => { const some = someClips(p, c); const r = clip(p, [...some][0]!); return r ? ops.splitRegions(p, some, r.start + r.duration * c.next()) : p; },
    (p, c) => ops.moveRegions(p, someClips(p, c), c.upTo(9) - 4),
    (p, c) => ops.moveRegions(p, someClips(p, c), c.upTo(3) - 1, c.upTo(5) - 2),
    (p, c) => ops.duplicateRegions(p, someClips(p, c)).project,
    alter((r, c) => ops.trimStart(r, r.start + c.next())), alter((r, c) => ops.trimEnd(r, r.start + r.duration * (0.5 + c.next()))),
    alter((r, c) => ops.loopTo(r, r.start + r.duration * (1 + c.next()))), alter((r, c) => ops.stretchTo(r, r.duration * (0.5 + c.next()))),
    alter((r, c) => ({ ...r, gain: c.next(), fadeIn: c.next(), muted: c.chance(0.5) })),
    (p, c) => someNotes(p, c, (n) => [...n, note(c.upTo(32) / 8, 60 + c.upTo(5))]), (p, c) => someNotes(p, c, (n) => [...n, note(c.upTo(32) / 8, 60, c.next())]),
    (p, c) => someNotes(p, c, (n) => n.filter(() => c.chance(0.7))),
    (p, c) => someNotes(p, c, (n) => ops.quantize(n, 0.5)), (p, c) => someNotes(p, c, (n) => ops.transpose(n, c.upTo(5) - 2)),
    (p, c) => someNotes(p, c, (n) => ops.humanize(n, 0.02, 0.2, c.next)), (p, c) => someNotes(p, c, ops.legato),
    (p, c) => ops.addEffect(p, someTrack(p, c), effect(ops.newId()), c.upTo(3)),
    (p, c) => someEffect(p, c, (t, e) => ops.updateEffect(p, t, e, { params: { mix: c.next(), time: 0.3, ...(c.chance(0.5) && { mode: 'digital' }) } })),
    (p, c) => someEffect(p, c, (t, e) => ops.updateEffect(p, t, e, { bypass: c.chance(0.5) })),
    (p, c) => someEffect(p, c, (t, e) => ops.removeEffect(p, t, e)), (p, c) => someEffect(p, c, (t, e) => ops.moveEffect(p, t, e, c.upTo(3))),
    (p, c) => someEffect(p, c, (t, e) => ops.setAutomation(p, t, lane.effect(e, 'mix'), points(c))),
    (p, c) => ops.setAutomation(p, someTrack(p, c), c.pick([lane.volume, lane.pan, lane.fxMix])!, points(c)),
    (p, c) => { const b = c.pick(p.buses); return b ? ops.setAutomation(p, someTrack(p, c), lane.send(b.id), points(c)) : p; },
    (p, c) => { const b = c.pick(p.buses); return b ? ops.updateTrack(p, someTrack(p, c), sendTo(b.id, c.next())) : p; },
    (p) => ({ ...p, buses: [...p.buses, { id: ops.newId(), name: 'Bus', returnLevel: 1, effects: [effect(ops.newId())] }] }),
    (p, c) => { const b = c.pick(p.buses); return b ? removeBus(p, b.id) : p; },
    (p, c) => ops.setTempo(p, 60 + c.upTo(120), c.chance(0.5)),
    (p, c) => ({ ...p, markers: [...p.markers, { id: ops.newId(), time: time(c), name: 'Marker' }].sort((a, b) => a.time - b.time) }),
    (p, c) => ({ ...p, markers: p.markers.filter(() => c.chance(0.6)) }),
    (p, c) => { const g = { id: ops.newId(), name: 'Group', color: '#ffffff', collapsed: false }; return ops.updateTrack({ ...p, groups: [...p.groups, g] }, someTrack(p, c), { groupId: g.id }); },
    (p, c) => { const g = c.pick(p.groups); return g ? { ...p, groups: p.groups.filter((x) => x !== g), tracks: p.tracks.map((t) => (t.groupId === g.id ? { ...t, groupId: null } : t)) } : p; },
    (p, c) => ({ ...p, mastering: c.chance(0.3) ? null : { ...(p.mastering ?? ops.newMastering('loud')), low: c.upTo(9) } }),
    (p, c) => ({ ...p, name: `Song ${c.upTo(99)}`, loop: { start: c.next(), end: 9, enabled: true } }),
    (p, c) => ops.editTrack(p, someTrack(p, c), (t) => (t.kind === 'audio' ? t : { ...t, instrument: { id: 'sampler', params: { mode: c.upTo(3) }, pads: [36, 38, 40].filter(() => c.chance(0.6)).map((x) => pad(x, c.pick(['a1', 'a2'])!)) } })),
    (p, c) => ops.editTrack(p, someTrack(p, c), (t) => (t.instrument ? { ...t, instrument: { ...t.instrument, params: { ...t.instrument.params, tone: c.next() } } } : t)),
  ];
})();

/** As ui/freeze.ts does it, without making the sound. */
function freeze(p: Project, id: Id, sound: Id = ops.newId()): Project {
  const t = ops.findTrack(p, id);
  if (!t || t.playback === 'exact' || !t.regions.length) return p;
  return ops.updateTrack({ ...p, assets: { ...p.assets, [sound]: asset(sound) } }, id, { playback: 'exact', exact: { assetId: sound, before: t.exact?.assetId ?? null, of: ops.fingerprint(p, t) } });
}
const together: typeof actions = [
  ...actions, ...Array<(typeof actions)[number]>(4).fill((p, c) => freeze(p, c.pick(p.tracks)?.id ?? '')), (p, c) => { const id = c.pick(p.tracks)?.id; return ops.thaw(p, (t) => t.id === id); },
];
/** Tracks whose frozen sound is of something else, and tracks that are only half unfrozen. */
const stale = (p: Project) => p.tracks.filter((t) => t.exact?.before !== undefined && !(ops.isFrozen(t) && t.exact.of === ops.fingerprint(p, t)));

// --- People and a server ---------------------------------------------------------------------

const wire = <T>(message: T): T => JSON.parse(JSON.stringify(message)) as T;
const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));

/** What a real server has to do: number batches, know the last answer to each client, and keep the song. */
class Server {
  readonly batches: Numbered[] = [];
  readonly answers = new Map<Id, { n: number; batch?: Numbered; refused?: string }>();
  readonly everyone = new Map<Id, (m: FromServer) => void>();
  refuse: string | null = null;
  bytes: number[] = [];
  constructor(readonly start: Project) {}

  /** As everyone has to see it: whatever would damage the song is skipped. */
  song(upTo = this.batches.length): Project { return this.batches.slice(0, upTo).reduce((p, b) => applyBatch(p, b.changes) ?? p, this.start); }

  take(batch: Batch): void {
    /** Not there for a batch that no tab of the test has sent. */
    const reply = this.everyone.get(batch.client) ?? (() => {});
    let last = this.answers.get(batch.client);
    const isNew = batch.n > (last?.n ?? 0);
    if (isNew) {
      if (this.refuse) last = { n: batch.n, refused: this.refuse };
      else {
        this.bytes.push(bytes(batch));
        if (this.bytes.at(-1)! > 1_000_000) throw new Error('The batch is larger than one megabyte.');
        const numbered = { ...batch, number: this.batches.length + 1 };
        this.batches.push(numbered);
        last = { n: batch.n, batch: numbered };
        for (const [client, send] of this.everyone) if (client !== batch.client) send({ type: 'batches', batches: [numbered] });
      }
      this.answers.set(batch.client, last);
    }
    if (batch.n !== last!.n) return;
    reply(last!.batch ? { type: 'batches', batches: [last!.batch] } : { type: 'refused', n: batch.n, reason: last!.refused! });
  }
  answer(client: Id, since: number): void {
    this.everyone.get(client)!({ type: 'batches', batches: this.batches.slice(since), answer: true });
  }
}

/** Messages under way. In `bad` weather they get lost, doubled and overtaken. */
class Net {
  now = 0;
  bad = false;
  queue: { at: number; run(): void }[] = [];
  constructor(private readonly c: Chance) {}
  post(run: () => void): void {
    if (this.bad && this.c.chance(0.15)) return;
    const once = () => this.queue.push({ at: this.now + (this.bad ? 10 + this.c.upTo(400) : 20), run });
    once();
    if (this.bad && this.c.chance(0.15)) once();
  }
  pass(ms: number, people: Person[]): void {
    const until = this.now + ms;
    for (; this.now < until; this.now += 50) {
      const due = this.queue.filter((m) => m.at <= this.now).sort((a, b) => a.at - b.at);
      this.queue = this.queue.filter((m) => m.at > this.now);
      for (const m of due) m.run();
      for (const p of people) p.act(() => p.song.tick(this.now));
    }
  }
}

/** One person with a store of their own: there is only one in the app, so theirs is swapped in while they act. */
class Person {
  state: StudioState;
  readonly song: SharedSong;
  online = false;
  refusals: { reason: string; mine: Project }[] = [];
  readonly uploading = new Set<Id>();
  listening = false;

  constructor(readonly name: Id, server: Server, readonly net: Net) {
    const start = wire({ project: server.song(), number: server.batches.length });
    const transport: Transport = {
      send: (batch) => { const b = wire(batch); if (this.online) net.post(() => server.take(b)); },
      ask: (since) => { if (this.online) net.post(() => server.answer(name, since)); },
      tell: () => {},
      uploaded: (id) => !this.uploading.has(id),
    };
    server.everyone.set(name, (m) => {
      const message = wire(m);
      if (this.online) net.post(() => { if (this.online) this.act(() => this.song.hear(message)); });
    });
    this.song = new SharedSong({
      client: name, start, transport, listening: () => this.listening,
      onChange: (change) => useStudio.getState().receive(change),
      onRefused: (reason, mine) => this.refusals.push({ reason, mine }),
    });
    useStudio.getState().open(start.project);
    this.state = useStudio.getState();
    this.connect();
  }
  /** Same wiring as the app needs: every new project in the store goes to the song. */
  act(run: () => void): void {
    useStudio.setState(this.state, true);
    const stop = useStudio.subscribe((s, old) => { if (s.project !== old.project) this.song.edit(s.project); });
    run();
    stop();
    this.state = useStudio.getState();
  }
  edit(change: (p: Project) => Project, mergeKey?: string): void { this.act(() => useStudio.getState().edit('Edit', change, mergeKey)); }
  undo(): void { this.act(() => useStudio.getState().undo()); }
  redo(): void { this.act(() => useStudio.getState().redo()); }
  connect(): void { this.online = true; this.act(() => this.song.connect(this.net.now)); }
  disconnect(): void { this.online = false; this.song.disconnect(); }
  get project(): Project { return this.state.project; }
}

function studio(count: number, start = smallSong(), seed = 1) {
  const c = seeded(seed);
  const net = new Net(c);
  const server = new Server(wire(start));
  const people = Array.from({ length: count }, (_, i) => new Person(`p${i}`, server, net));
  const sync = (ms = 1000) => net.pass(ms, people);
  sync();
  return { c, net, server, people, sync, a: people[0]!, b: people[1]! };
}

const withoutLoop = ({ loop: _loop, ...song }: Project) => song;
function expectAgreement(server: Server, people: Person[], seed?: number): void {
  const song = withoutLoop(wire(server.song()));
  for (const p of people) {
    if (!isDeepStrictEqual(wire(withoutLoop(p.project)), song)) expect(withoutLoop(p.project), `seed ${seed}, ${p.name}`).toEqual(song);
    expect(p.song.settled).toBe(true);
    expect(p.song.project).toBe(p.project);
  }
}

// --- The tests -------------------------------------------------------------------------------

let big: Project;
beforeAll(async () => {
  big = (await importBandlab((await makeSong()).zip, { ...deps, effectForBandlab, resolveParams, matchImported })).project;
}, 30_000);

describe('changes', () => {
  // Only a chain of tempo conversions can round times. Single forward operations and agreement stay exact.
  const times = new Set(['start', 'time', 'duration', 'offset', 'loopLength', 'loopPhase', 'fadeIn', 'fadeOut', 'playbackRate']);
  const rounded = (p: Project) => JSON.parse(JSON.stringify(p, (k, v) => times.has(k) && typeof v === 'number' ? +v.toPrecision(10) : v));
  /** There and back, over the wire. Sound signatures count too: they decide whether the original mix plays. */
  function check(before: Project, after: Project, name = ''): Change[] {
    const there = wire(diff(before, after));
    const loop = { loop: before.loop };
    const arrived = apply(before, there);
    const tempo = before.bpm !== after.bpm;
    const compare = tempo && name.startsWith('seed') ? rounded : (p: Project) => p;
    expect(compare(arrived), name).toEqual(compare({ ...after, ...loop }));
    const back = apply(arrived, wire(diff(arrived, before)));
    const expected = { ...before, assets: { ...before.assets, ...after.assets } };
    if (tempo) expect(rounded(back), name).toEqual(rounded(expected));
    else {
      expect(back, name).toEqual(expected);
      expect(ops.soundSignature(back), name).toBe(ops.soundSignature(before));
    }
    expect(apply(before, [])).toBe(before);
    expect(diff(after, after)).toEqual([]);
    expect(diff(after, structuredClone(after))).toEqual([]);
    return there;
  }

  test('every operation arrives as it was made, on a small song and on a big import', () => {
    for (const p of [smallSong(), big]) {
      const audio = p.tracks.find((t) => t.kind === 'audio' && t.regions.length > 1 && t.effects.length > 1)!;
      const at = p.tracks.indexOf(audio);
      const notes = p.tracks.flatMap((t) => t.regions).find((r): r is MidiRegion => r.type === 'midi' && r.notes.length > 1)!;
      const [r] = audio.regions;
      const [e] = audio.effects;
      const one = only(r!.id);
      const alter = (change: (x: Region) => Region | Region[]) => ops.mapRegions(p, one, change);
      const retune = (change: (n: Note[]) => Note[]) => ops.setNotes(p, notes.id, change(notes.notes));
      const results: Record<string, Project> = {
        updateTrack: ops.updateTrack(p, audio.id, { volume: 0.3, name: 'x' }), editTrack: ops.editTrack(p, audio.id, (t) => ({ ...t, autoPitch: null })),
        addTrack: ops.addTrack(p, ops.newTrack('audio', 'New'), 1), addTrackLast: ops.addTrack(p, ops.newTrack('audio', 'New')), removeTracks: ops.removeTracks(p, only(audio.id, p.tracks[2]!.id)),
        moveTrackDown: ops.moveTrack(p, audio.id, 3), moveTrackUp: ops.moveTrack(p, p.tracks.at(-1)!.id, 0), duplicateTrack: ops.duplicateTrack(p, audio.id), renderToClips: ops.renderToClips(p, audio.id),
        mapRegions: alter((x) => ({ ...x, gain: 2 })), addRegion: ops.addRegion(p, audio.id, ops.newAudioRegion(Object.keys(p.assets)[0]!, 1, 2, 'x')),
        removeRegions: ops.removeRegions(p, only(...audio.regions.map((x) => x.id))), sliceRegion: alter((x) => ops.sliceRegion(x, x.start + 0.1, x.start + 0.5)),
        splitRegions: ops.splitRegions(p, one, r!.start + r!.duration / 3), moveRegions: ops.moveRegions(p, one, 1), duplicateRegions: ops.duplicateRegions(p, one).project,
        moveRegionsDown: ops.moveRegions(p, one, 1, p.tracks.findIndex((t, i) => i > at && t.kind === 'audio') - at),
        trimStart: alter((x) => ops.trimStart(x, x.start + 0.2)), trimEnd: alter((x) => ops.trimEnd(x, x.start + 0.2)), loopTo: alter((x) => ops.loopTo(x, x.start + 50)), stretchTo: alter((x) => ops.stretchTo(x, 9)),
        setNotes: retune((n) => [...n.slice(1), note(0.1), note(0.1), note(0.1, 60, 0.1)]), quantize: retune((n) => ops.quantize(n, 0.5)), humanize: retune((n) => ops.humanize(n, 0.1, 0.1, seeded(3).next)),
        legato: retune(ops.legato), transpose: retune((n) => ops.transpose(n, 2)), noNotes: retune(() => []),
        addEffect: ops.addEffect(p, audio.id, effect('new'), 1), updateEffect: ops.updateEffect(p, audio.id, e!.id, { bypass: !e!.bypass, params: { other: 1 } }),
        removeEffect: ops.removeEffect(p, audio.id, e!.id), moveEffect: ops.moveEffect(p, audio.id, e!.id, 1),
        setAutomation: ops.setAutomation(p, audio.id, lane.pan, [{ time: 1, value: 0 }, { time: 1, value: 1 }]), clearAutomation: ops.setAutomation(p, audio.id, lane.volume, []),
        setTempo: ops.setTempo(p, 101), setTempoAudio: ops.setTempo(p, 101, true), everythingElse: { ...p, name: 'x', notes: 'La', key: 'Am', mastering: null, timeSignature: [6, 8], exactMix: null },
        noBuses: p.buses.reduce((x, b) => removeBus(x, b.id), p),
      };
      for (const [name, after] of Object.entries(results)) {
        expect(after, name).not.toBe(p);
        check(p, after, name);
      }
    }
  });

  test('random edits in a row become one difference that is right', () => {
    for (let seed = 0; seed < 300; seed++) {
      const c = seeded(seed);
      let after = smallSong();
      const before = after;
      for (let n = 0; n < 12; n++) after = c.pick(actions)!(after, c);
      check(before, after, `seed ${seed}`);
    }
  });

  test('loops that follow a new tempo by themselves don\'t say that recordings were stretched', () => {
    const regions = [ops.newAudioRegion('a', 0, 4, 'Take'), ...[8, 16].map((at) => ({ ...ops.newAudioRegion('a', at, 8, 'Loop'), loopLength: 2 }))];
    const p = ops.addTrack(ops.newProject(), { ...ops.newTrack('audio', 'Mixed'), regions });
    for (const stretch of [false, true]) expect(diff(p, ops.setTempo(p, 90, stretch))).toEqual([{ at: [], tempo: 90, stretch }]);
  });

  test.each([false, true])('merged tempo steps keep only real edits (stretch %s)', (stretch) => {
    const p = smallSong();
    const dragged = ops.setTempo(ops.setTempo(p, 121, stretch), 122, stretch);
    const tempo = { at: [], tempo: 122, stretch };
    expect(diff(p, dragged)).toEqual([tempo]);
    const tiny = 1 + 1e-11;
    const extra = ops.mapRegions(dragged, only('r2'), (r) => ({ ...r, gain: tiny }));
    expect(diff(p, extra)).toEqual([tempo, { at: ['regions', 'r2'], set: { gain: tiny } }]);
    // The original sound is back with the tempo by itself.
    expect(diff(dragged, p)).toEqual([{ at: [], tempo: 120, stretch }]);
  });

  test('a moved clip is a move, and one track dragged is one change', () => {
    const p = smallSong();
    expect(diff(p, ops.moveRegions(p, only('r1'), 1, 1))).toEqual([
      { at: ['tracks', 'double', 'regions'], move: 'r1', after: 'r3' }, { at: ['regions', 'r1'], set: { start: 1 } },
    ]);
    expect(diff(p, ops.moveTrack(p, 'vox', 3))).toEqual([{ at: ['tracks'], move: 'vox', after: 'beat' }]);
  });

  test('changes whose target is gone do nothing, and keep the very same song', () => {
    const p = smallSong();
    const gone: Change[] = [
      { at: ['tracks', 'x'], set: { volume: 0 } }, { at: ['regions', 'x'], set: { start: 0 } }, { at: ['regions', 'x', 'notes'], cut: [], add: [note(0)] },
      { at: ['tracks', 'x', 'regions'], put: regions(p)[0]!, after: null }, { at: ['tracks', 'x', 'regions'], move: 'r1', after: null }, { at: ['tracks', 'double', 'regions'], move: 'x', after: null },
      { at: ['tracks', 'keys', 'instrument', 'organ', 'params'], set: { tone: 0 } }, { at: ['tracks', 'double', 'autoPitch'], set: { mix: 0 } },
      { at: ['tracks', 'vox', 'automation', 'fx:x:mix'], cut: [], add: [{ time: 0, value: 0 }] }, { at: ['tracks', 'vox', 'sends'], put: { busId: 'x', level: 1 }, after: null },
      { at: ['tracks', 'vox', 'effects', 'x', 'params'], unset: ['mix'] }, { at: ['tracks'], drop: ['x'] }, { at: ['regions'], drop: ['x'] }, { at: ['tracks'], move: 'x', after: 'vox' },
      { at: ['tracks', 'double'], set: { groupId: 'g1', volume: 1 } }, { at: ['regions', 'n1', 'notes'], cut: [note(7)], add: [note(0)] },
    ];
    for (const c of gone) expect(apply(p, [c]), JSON.stringify(c)).toBe(p);
    const after = apply(p, [{ at: ['tracks', 'vox'], set: { volume: 0.5 } }]);
    expect(after.tracks[1]).toBe(p.tracks[1]);
    expect(after.tracks[0]!.regions).toBe(p.tracks[0]!.regions);
  });

  test('a new track whose neighbour is gone lands before the next one, or last', () => {
    const p = smallSong();
    const added = diff(p, ops.addTrack(p, { ...ops.newTrack('audio', 'New'), id: 'new' }, 2));
    const order = (...gone: Id[]) => apply(ops.removeTracks(p, new Set(gone)), added).tracks.map((t) => t.id).join(' ');
    expect(order('double')).toBe('vox new keys beat');
    expect(order('double', 'keys')).toBe('vox beat new');
  });
});

describe('two people', () => {
  /** Both act before they hear of each other; `a` is first in the server's order. */
  function collide(first: (p: Project) => Project, second: (p: Project) => Project) {
    const s = studio(2);
    s.a.edit(first);
    s.b.edit(second);
    s.sync();
    expectAgreement(s.server, s.people);
    validateProject(s.server.song());
    return { ...s, song: s.server.song() };
  }
  const alter = (id: Id, change: Partial<Region>) => (p: Project) => ops.mapRegions(p, only(id), (r) => ({ ...r, ...change }) as Region);

  test.each([true, false])('tempo scales edits numbered before it, later edits set seconds directly (tempo last %s)', (last) => {
    const slow = (p: Project) => ops.setTempo(p, 60);
    const edits = (p: Project) => {
      const moved = ops.moveRegions(p, only('r1'), 3);
      const added = ops.addRegion(moved, 'double', { ...ops.newAudioRegion('a1', 3, 1, 'Take'), id: 'added' });
      return ops.setNotes(added, 'n1', [...(clip(p, 'n1') as MidiRegion).notes, note(3, 72)]);
    };
    const { song } = last ? collide(edits, slow) : collide(slow, edits);
    const drawn = (clip(song, 'n1') as MidiRegion).notes.find((n) => n.pitch === 72)!;
    expect([clip(song, 'r1')!.start, clip(song, 'added')!.start, drawn.start]).toEqual(last ? [6, 6, 6] : [3, 3, 3]);
  });

  test('different settings of one clip both count, and for the same one the later counts', () => {
    const { song } = collide(alter('r1', { gain: 0.5, fadeIn: 1 }), alter('r1', { start: 7, fadeIn: 2 }));
    expect(clip(song, 'r1')).toMatchObject({ gain: 0.5, start: 7, fadeIn: 2 });
  });

  test('notes both draw in one clip all stay, and quantizing twice doubles nothing', () => {
    const draw = (n: Note) => (p: Project) => ops.setNotes(p, 'n1', [...(clip(p, 'n1') as MidiRegion).notes, n]);
    const { song } = collide(draw(note(0.5)), draw(note(0.7, 72)));
    expect((clip(song, 'n1') as MidiRegion).notes.map((n) => n.start)).toEqual([0, 0.5, 0.7, 1, 1, 2]);
    const later = (p: Project) => ops.setNotes(p, 'n1', ops.quantize((clip(p, 'n1') as MidiRegion).notes, 0.7));
    expect((clip(collide(later, later).song, 'n1') as MidiRegion).notes).toHaveLength(4);
  });

  test('both put the first points on a lane, and both keep them', () => {
    const point = (time: number) => (p: Project) => ops.setAutomation(p, 'keys', lane.volume, [{ time, value: 1 }]);
    expect(collide(point(1), point(2)).song.tracks[2]!.automation).toEqual({ volume: [{ time: 1, value: 1 }, { time: 2, value: 1 }] });
  });

  test.each([[false], [true]])('deleting a track beats editing it (deleted last: %s)', (last) => {
    const remove = (p: Project) => ops.removeTracks(p, only('vox'));
    const { song } = last ? collide(alter('r1', { gain: 2 }), remove) : collide(remove, alter('r1', { gain: 2 }));
    expect(song.tracks.map((t) => t.id)).toEqual(['double', 'keys', 'beat']);
  });

  test.each([[false], [true]])('a clip moved to another track while it is trimmed is moved and trimmed (moved last: %s)', (last) => {
    const move = (p: Project) => ops.moveRegions(p, only('r1'), 0, 1);
    const trim = (p: Project) => ops.mapRegions(p, only('r1'), (r) => ops.trimEnd(r, 2));
    const { song } = last ? collide(trim, move) : collide(move, trim);
    expect(song.tracks.map((t) => t.regions.map((r) => r.id))).toEqual([['r2'], ['r3', 'r1'], ['n1'], ['n2']]);
    expect(clip(song, 'r1')!.duration).toBe(2);
  });

  test('using a bus or effect that is being removed leaves nothing pointing at it', () => {
    const { song } = collide((p) => ops.removeEffect(removeBus(p, 'b1'), 'vox', 'e1'), (p) => ops.setAutomation(ops.setAutomation(ops.updateTrack(p, 'keys', sendTo('b1', 1)), 'keys', lane.send('b1'), [{ time: 0, value: 1 }]), 'vox', lane.effect('e1', 'time'), [{ time: 0, value: 1 }]));
    expect(song.tracks.flatMap((t) => [...t.sends.map((s) => s.busId), ...Object.keys(t.automation)])).toEqual(['b2', 'volume']);
  });

  test('taking back a recording leaves the copy someone made of its clip working', () => {
    const { a, b, sync, server, people } = studio(2);
    a.edit((p) => ops.addRegion({ ...p, assets: { ...p.assets, take: asset('take') } }, 'vox', { ...ops.newAudioRegion('take', 9, 1, 'Take'), id: 'take-clip' }));
    sync();
    b.edit((p) => ops.duplicateRegions(p, only('take-clip')).project);
    a.undo();
    sync();
    expectAgreement(server, people);
    expect(regions(validateProject(server.song())).filter((r) => r.type === 'audio' && r.assetId === 'take')).toHaveLength(1);
  });
});

describe('undo with others around', () => {
  test('undoing the first edit of an Exact track leaves the edits of others on it audible', () => {
    const { a, b, sync } = studio(2);
    a.edit((p) => ops.mapRegions(p, only('r1'), (r) => ({ ...r, gain: 2 })));
    sync();
    b.edit((p) => ops.removeRegions(p, only('r2')));
    sync();
    a.undo();
    sync();
    const vox = ops.findTrack(b.project, 'vox')!;
    expect([vox.playback, vox.regions.map((r) => r.id), vox.exact!.made!.regions.map((r) => r.id)]).toEqual(['exact', ['r1'], ['r1', 'r2']]);
    expect(isPieced(vox)).toBe(true);
  });

  test('undoing tempo keeps later additions by someone else on their beat', () => {
    const { a, b, sync, people, server } = studio(2);
    a.edit((p) => ops.setTempo(p, 60));
    sync();
    b.edit((p) => ops.addRegion(p, 'keys', { ...ops.newMidiRegion(4, 1, [note(0.5)]), id: 'new' }));
    sync();
    a.undo();
    sync();
    expectAgreement(server, people);
    expect(clip(a.project, 'new')).toMatchObject({ start: 2, duration: 0.5, notes: [{ start: 0.25 }] });
    expect(server.batches.at(-1)!.changes).toEqual([{ at: [], tempo: 120, stretch: false }]);
  });

  test('a new tempo from someone else keeps my playback loop on its bars, also through undo', () => {
    const { a, b, sync } = studio(2);
    const loop = (start: number, end: number) => ({ start: expect.closeTo(start, 9), end: expect.closeTo(end, 9), enabled: true });
    a.edit((p) => ({ ...p, loop: { start: 4, end: 8, enabled: true } }));
    a.edit((p) => ({ ...p, name: 'After' }));
    sync();
    b.edit((p) => ops.setTempo(p, 97));
    sync();
    const k = 120 / 97;
    expect([a.project.bpm, a.project.loop, a.state.past.length]).toEqual([97, loop(4 * k, 8 * k), 2]);
    expect(b.project.loop.enabled).toBe(false);
    a.undo();
    expect([a.project.name, a.project.loop]).toEqual(['Song', loop(4 * k, 8 * k)]);
    a.redo();
    sync();
    b.undo();
    sync();
    expect([a.project.bpm, a.project.loop]).toEqual([120, loop(4, 8)]);
    // My tempo gives way to theirs. Rounding must not leave the loop as a difference between the two songs.
    a.edit((p) => ops.setTempo(p, 101));
    sync();
    b.edit((p) => ops.setTempo(p, 87));
    sync();
    expect(a.project.loop).toEqual(loop(4 * 120 / 87, 8 * 120 / 87));
    expect(a.state.past.at(-1)!.project.loop).toBe(a.project.loop);
  });

  test('a tempo drag, later edit, undo and redo all use the numbered times, including history', () => {
    const { a, net, sync, server, people } = studio(2);
    for (const bpm of [121, 122, 127]) a.edit((p) => ops.setTempo(p, bpm, true), 'tempo');
    a.edit((p) => ({ ...p, name: 'After' }));
    a.act(() => a.song.tick(net.now));
    expect(a.project.tracks).toEqual(ops.setTempo(server.start, 127, true).tracks);
    expect(a.state.past.at(-1)!.project.tracks).toBe(a.project.tracks);
    sync();
    expectAgreement(server, people);
    expect(a.state.past.at(-1)!.project.tracks).toBe(a.project.tracks);
    a.undo();
    sync();
    expect(server.batches.at(-1)!.changes).toEqual([{ at: [], set: { name: 'Song' } }]);
    a.undo();
    sync();
    expect(server.batches.at(-1)!.changes[0]).toEqual({ at: [], tempo: 120, stretch: true });
    expectAgreement(server, people);
    a.redo();
    sync();
    expectAgreement(server, people);
  });

  test('takes back my last step and keeps what others did since', () => {
    const { a, b, sync, server, people } = studio(2);
    a.edit((p) => ops.updateTrack(p, 'vox', { volume: 0.5 }));
    sync();
    b.edit((p) => ops.updateTrack(p, 'vox', { pan: 1 }));
    b.edit((p) => ops.setNotes(p, 'n1', [note(3)]));
    sync();
    a.undo();
    sync();
    expect(server.song().tracks[0]).toMatchObject({ volume: 1, pan: 1 });
    expect((clip(server.song(), 'n1') as MidiRegion).notes).toEqual([note(3)]);
    a.redo();
    sync();
    expect(server.song().tracks[0]).toMatchObject({ volume: 0.5, pan: 1 });
    b.undo();
    b.undo();
    sync();
    expect(server.song().tracks[0]).toMatchObject({ volume: 0.5, pan: 0 });
    expectAgreement(server, people);
  });

  test('a track I deleted comes back with what someone changed in it at that moment', () => {
    const { a, b, sync, server, people } = studio(2);
    a.edit((p) => ops.removeTracks(p, only('vox')));
    b.edit((p) => ops.updateTrack(p, 'vox', { pan: 1 }));
    sync();
    a.undo();
    sync();
    expect(server.song().tracks[0]).toMatchObject({ id: 'vox', pan: 1 });
    expectAgreement(server, people);
  });

  test('when both delete a track, one of them can still bring it back', () => {
    const { a, b, sync, server } = studio(2);
    for (const p of [a, b]) p.edit((x) => ops.removeTracks(x, only('vox')));
    sync();
    expect([a, b].map((p) => p.state.past.length)).toEqual([1, 0]);
    a.undo();
    sync();
    expect(server.song().tracks).toHaveLength(4);
  });

  test('undoing one thing doesn\'t bring back an older value of another that someone else set', () => {
    // The first one's batch gets the first number.
    const { a: b, b: a, sync, server } = studio(2);
    b.edit((p) => ({ ...p, masterVolume: 0.8 }));
    a.edit((p) => ({ ...p, masterVolume: 0.5 }));
    a.edit((p) => ({ ...p, name: 'Mine' }));
    sync();
    expect(server.song()).toMatchObject({ masterVolume: 0.5, name: 'Mine' });
    a.undo();
    sync();
    expect(server.song()).toMatchObject({ masterVolume: 0.5, name: 'Song' });
    a.undo();
    sync();
    expect(server.song().masterVolume).toBe(0.8);
  });

  test('the original app\'s mix is back for everyone after an undo', () => {
    const p = smallSong();
    const { a, b, sync, net, people } = studio(2, { ...p, exactMix: { assetId: 'a1', delay: 0, signature: ops.soundSignature(p), masterVolume: 1 } });
    for (const change of [(x: Project) => ops.removeEffect(x, 'vox', 'e1'), (x: Project) => removeBus(x, 'b1'), (x: Project) => ops.updateEffect(x, 'vox', 'e1', { params: { time: 1 } }), (x: Project) => ops.setTempo(x, 101)]) {
      a.edit(change);
      net.pass(500, people);
      expect(ops.usableMix(b.project)).toBeNull();
      a.undo();
      sync();
      expect(people.map((x) => ops.usableMix(x.project) !== null)).toEqual([true, true]);
    }
  });
});

describe('frozen tracks', () => {
  const ice = (p: Project) => freeze(p, 'keys', 'ice');
  const keys = (p: Project) => p.tracks.find((t) => t.id === 'keys')!;
  /** The song when the keys also have an original render, which is then what they go back to. */
  const withRender = (before: Id | null) => ops.updateTrack(smallSong(), 'keys', { exact: before === null ? null : { assetId: before } });
  /** The same for both, with nothing left to send, and no frozen sound of something else. */
  function expectThawed({ server, people, net }: ReturnType<typeof studio>, before: Id | null = null) {
    expectAgreement(server, people);
    for (const p of people) {
      expect(keys(p.project)).toMatchObject({ playback: 'editable', exact: before && { assetId: before } });
      expect(keys(p.project).exact ?? {}).not.toHaveProperty('before');
      expect(p.project.assets).toHaveProperty('ice');
    }
    const sent = server.batches.length;
    net.pass(3000, people);
    expect(server.batches).toHaveLength(sent);
    validateProject(server.song());
  }

  test.each([null, 'render'])('freezing, editing, a new tempo and undo reach everyone (before: %s)', (before) => {
    const { a, b, sync, server, people } = studio(2, withRender(before));
    a.edit(ice);
    sync();
    expect(keys(b.project)).toMatchObject({ playback: 'exact', exact: { assetId: 'ice', before } });
    const { regions } = keys(b.project);
    for (const change of [(p: Project) => ops.removeRegions(p, only('n1')), (p: Project) => ops.setTempo(p, 90), (p: Project) => ops.thaw(p)]) {
      b.edit(change);
      sync();
      expect(keys(a.project)).toMatchObject({ playback: 'editable', exact: before && { assetId: before } });
      b.undo();
      sync();
      expect(keys(a.project)).toMatchObject({ playback: 'exact', exact: { assetId: 'ice', before }, regions });
      expectAgreement(server, people);
      expect(stale(server.song())).toEqual([]);
    }
  });

  const edits: Record<string, (p: Project) => Project> = {
    'edits its notes': (p) => ops.setNotes(p, 'n1', [note(3)]), 'gives it an effect': (p) => ops.addEffect(p, 'keys', effect('new')), 'adds a clip': (p) => ops.addRegion(p, 'keys', ops.newMidiRegion(9, 1, [note(0)])),
    'changes the tempo': (p) => ops.setTempo(p, 90), 'changes the tempo and stretches': (p) => ops.setTempo(p, 90, true),
  };
  describe.each(Object.entries(edits))('one %s while another freezes it', (_, change) => {
    test.each([['edit', null], ['edit', 'render'], ['freeze', null], ['freeze', 'render']] as const)('(the %s is first, before: %s)', (first, before) => {
      const s = studio(2, withRender(before));
      s.a.edit(first === 'edit' ? change : ice);
      s.b.edit(first === 'edit' ? ice : change);
      s.sync();
      expectThawed(s, before);
    });
    test.each([['freezes'], ['edits']])('and the one who %s was offline', (away) => {
      const s = studio(2);
      const [gone, here] = away === 'freezes' ? [ice, change] : [change, ice];
      s.a.disconnect();
      s.a.edit(gone);
      s.b.edit(here);
      s.sync();
      s.a.edit((p) => ({ ...p, name: 'Later' }));
      s.a.connect();
      s.sync(4000);
      expectThawed(s);
      expect(s.server.song().name).toBe('Later');
    });
    test('undoing an edit from before the freeze unfreezes it, also when the undo is numbered first', () => {
      for (const early of [false, true]) {
        const s = studio(2);
        s.a.edit(change);
        s.sync();
        if (early) s.a.undo();
        s.b.edit(ice);
        if (!early) { s.sync(); expect(ops.isFrozen(keys(s.a.project))).toBe(true); s.a.undo(); }
        s.sync();
        expectThawed(s);
      }
    });
  });

  test('moving its fader, renaming it and editing another track leave it frozen', () => {
    const { a, b, sync, server, people } = studio(2);
    a.edit(ice);
    b.edit((p) => ops.updateTrack(ops.setAutomation(ops.setNotes(p, 'n2', []), 'keys', lane.volume, [{ time: 0, value: 0.5 }]), 'keys', { volume: 0.5, muted: true, name: 'Piano', sends: [{ busId: 'b1', level: 1 }] }));
    sync();
    expectAgreement(server, people);
    expect(keys(server.song())).toMatchObject({ playback: 'exact', volume: 0.5, name: 'Piano' });
  });

  test('older undo steps keep it frozen after a tempo was undone, whose times are rounded', () => {
    const uneven = Array.from({ length: 50 }, (_, i) => note(i / 7 + 0.013));
    const { a, sync, server, people } = studio(2, ops.setNotes(smallSong(), 'n1', uneven));
    a.edit(ice);
    a.edit((p) => ({ ...p, name: 'Renamed' }));
    for (const bpm of [121, 127, 90.7]) a.edit((p) => ops.setTempo(p, bpm, true));
    sync();
    for (let i = 0; i < 4; i++) { a.undo(); sync(); }
    expect(server.song()).toMatchObject({ name: 'Song', bpm: 120 });
    expect(ops.isFrozen(keys(server.song()))).toBe(true);
    expect(stale(server.song())).toEqual([]);
    expectAgreement(server, people);
  });

  test.each([[undefined], ['of something else']])('one that doesn\'t fit on the sender\'s side either is sent once, not forever (%s)', (of) => {
    const s = studio(2);
    s.a.edit((p) => ops.updateTrack(ice(p), 'keys', { exact: { assetId: 'ice', before: null, ...(of && { of }) } }));
    s.sync();
    expectThawed(s);
    expect(s.server.batches).toHaveLength(1);
  });

  test('switching a track to Editable leaves nothing half frozen', () => {
    const s = studio(2, withRender('render'));
    s.a.edit(ice);
    s.sync();
    s.server.take({ client: 'x', n: 1, changes: [{ at: ['tracks', 'keys'], set: { playback: 'editable' } }] });
    s.sync();
    expectThawed(s, 'render');
  });

  test('a copy stays frozen for everyone, and one made while someone else changes the tempo keeps its sound', () => {
    const { a, b, sync, server, people } = studio(2, ice(smallSong()));
    b.edit((p) => ops.duplicateTrack(p, 'keys'));
    sync();
    expect(server.song().tracks.filter(ops.isFrozen)).toHaveLength(2);
    a.edit((p) => ops.setTempo(p, 90));
    b.edit((p) => ops.duplicateTrack(p, 'keys'));
    sync();
    expect(server.song().tracks.filter((t) => t.name.startsWith('keys'))).toHaveLength(3);
    expect(server.song().tracks.filter(ops.isFrozen)).toEqual([]);
    expect(server.song().assets).toHaveProperty('ice');
    expectAgreement(server, people);
  });

  test('nobody loses a frozen track without a reason, whatever was done to it before and by whom', () => {
    let frozen = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const { c, people, server, sync } = studio(2, smallSong(), seed);
      for (let n = 0; n < 12; n++) {
        const p = c.pick(people)!;
        if (c.chance(0.25)) p.undo(); else p.edit((x) => c.pick(actions)!(x, c));
        if (c.chance(0.5)) sync(200);
      }
      sync();
      const who = c.pick(people)!;
      for (const t of who.project.tracks) who.edit((p) => freeze(p, t.id));
      const mine = who.project.tracks.filter(ops.isFrozen).map((t) => t.id);
      sync();
      expect(server.song().tracks.filter(ops.isFrozen).map((t) => t.id), `seed ${seed}`).toEqual(mine);
      expectAgreement(server, people, seed);
      frozen += mine.length;
    }
    expect(frozen).toBeGreaterThan(150);
  });

  test('a frozen track too large for one batch arrives frozen', () => {
    const { a, sync, server, people } = studio(2);
    const long = ops.newMidiRegion(0, 2501, Array.from({ length: 20_000 }, (_, i) => note(i / 8 + 0.013, i % 70 + 30)));
    a.edit((p) => freeze(ops.addTrack(p, { ...ops.newTrack('instrument', 'Long'), id: 'long', regions: [long] }), 'long'));
    sync(3000);
    expect(server.batches.length).toBeGreaterThan(1);
    expect(ops.isFrozen(ops.findTrack(server.song(), 'long')!)).toBe(true);
    expectAgreement(server, people);
  });
});

describe('the store takes in others\' changes', () => {
  const s = () => useStudio.getState();
  const volume = (v: number) => (p: Project) => ops.updateTrack(p, 'vox', { volume: v });
  beforeEach(() => s().open(smallSong()));

  test('in every undo step, without making one', () => {
    s().edit('Volume', volume(0.5));
    s().edit('Rename', (p) => ({ ...p, name: 'x' }));
    s().undo();
    s().receive((p) => ops.updateTrack(p, 'keys', { pan: 1 }));
    expect([s().past.length, s().future.length, s().dirty]).toEqual([1, 1, true]);
    expect([s().past[0]!.project, s().project, s().future[0]!.project].map((p) => p.tracks[2]!.pan)).toEqual([1, 1, 1]);
    // Steps still share what is equal between them.
    expect(s().past[0]!.project.tracks[2]).toBe(s().project.tracks[2]);
    expect(s().past[0]!.label).toBe('Volume');
  });

  test('and drops steps and selected things that are gone', () => {
    s().edit('Volume', volume(0.5));
    s().edit('Rename', (p) => ({ ...p, name: 'x' }));
    s().selectRegions(['r1', 'r3'], 'vox');
    s().receive((p) => ops.removeTracks(p, only('vox')));
    expect(s().past.map((x) => x.label)).toEqual(['Rename']);
    expect(s().selection).toEqual({ trackId: null, regionIds: only('r3') });
  });

  test('in the middle of a drag, which stays one step', () => {
    s().edit('Volume', volume(0.9), 'drag');
    s().receive((p) => ({ ...p, name: 'Theirs' }));
    s().edit('Volume', volume(0.8), 'drag');
    expect(s().past).toHaveLength(1);
    // Their change hides the first half of the drag, but the rest can still be undone.
    s().receive(volume(0.3));
    expect(s().past).toHaveLength(0);
    s().edit('Volume', volume(0.7), 'drag');
    s().edit('Volume', volume(0.6), 'drag');
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(s().project).toMatchObject({ name: 'Theirs', tracks: [{ volume: 0.3 }, {}, {}, {}] });
  });

  test('and does nothing at all for a change that does nothing', () => {
    s().edit('Volume', volume(0.5));
    const before = s();
    s().receive((p) => p);
    expect(s()).toBe(before);
  });

  test('reuse gives the old object back when all is equal', () => {
    const p = smallSong();
    expect(reuse(p, structuredClone(p))).toBe(p);
    const changed = reuse(p, { ...structuredClone(p), name: 'x' });
    expect([changed.name, changed.tracks === p.tracks]).toEqual(['x', true]);
  });
});

describe('a bad line', () => {
  test('a damaged edit to a deleted track cannot poison the undo step that brings it back', () => {
    const { a, sync } = studio(1);
    a.edit((p) => ops.removeTracks(p, only('vox')));
    sync();
    a.act(() => a.song.hear({ type: 'batches', batches: [{
      client: 'other', n: 1, number: 2, changes: [{ at: ['tracks', 'vox'], unset: ['regions'] }],
    }] }));
    a.undo();
    expect(validateProject(a.project)).toEqual(smallSong());
  });

  test('damaged numbered batches are skipped as a unit, including on the sender, and later numbers still apply', () => {
    const { a, b, people, net } = studio(2);
    a.edit((p) => ({ ...p, name: 'Mine' }));
    a.act(() => a.song.tick(net.now));
    const bad: Change[] = [
      { at: ['tracks', 'vox'], set: { volume: 1e9 } }, { at: ['regions', 'r1'], set: { duration: 1e30 } },
      { at: ['tracks', 'vox'], unset: ['regions'] }, { at: ['regions', 'r1'], set: { assetId: 'gone' } },
      { at: [], set: { masterVolume: NaN } }, { at: [], tempo: 0, stretch: true },
      { at: ['regions', 'n1', 'notes'], cut: [], add: [note(1, 64, 2)] },
    ];
    const batches: Numbered[] = bad.map((c, i) => ({
      client: a.name, n: i + 1, number: i + 1, changes: [{ at: [], set: { name: 'Bad' } }, c],
    }));
    batches.push({ client: 'other', number: batches.length + 1, n: 1, changes: [{ at: [], set: { notes: 'Good' } }] });
    for (const person of people) {
      person.act(() => person.song.hear({ type: 'batches', batches: batches.toReversed() }));
      expect(person.project).toEqual({ ...smallSong(), notes: 'Good' });
      expect(person.state.past).toEqual([]);
      expect(person.song.settled).toBe(true);
    }
    expect(a.refusals).toMatchObject([{ reason: expect.stringContaining('skipped'), mine: { name: 'Mine' } }]);
    expect(b.refusals).toEqual([]);
  });

  test('a batch without the right form is skipped whole, and the next edit takes nothing back from anyone', () => {
    const { a, b, net, server, sync, people } = studio(2);
    const theirs: Change = { at: ['tracks', 'vox'], set: { name: 'Theirs' } };
    const bad = [
      { at: ['nowhere'], set: null }, { at: ['nowhere'], unset: null }, { at: ['nowhere'], unset: [1] }, { at: 'tracks', set: {} }, { at: [{}], set: {} }, null, {},
      { at: ['nowhere'], drop: 'x' }, { at: ['regions', 'gone', 'notes'], cut: [null], add: [] }, { at: ['nowhere'], put: null, after: null }, { at: ['nowhere'], move: 'x', after: {} },
      { at: ['nowhere'], set: {}, drop: [] },
    ] as unknown as Change[];
    for (const [i, change] of bad.entries()) {
      server.take({ client: `x${i}`, n: 1, changes: [theirs, change] });
      sync();
      for (const p of people) expect(p.project.tracks[0]!.name, JSON.stringify(change)).toBe('vox');
    }
    server.take({ client: 'y', n: 1, changes: [theirs] });
    a.edit((p) => ({ ...p, notes: 'Mine' }));
    net.pass(50, people);
    sync();
    a.edit((p) => ({ ...p, key: 'C' }));
    sync();
    expect(b.project).toMatchObject({ notes: 'Mine', key: 'C', tracks: [{ name: 'Theirs' }, {}, {}, {}] });
    expectAgreement(server, people);
  });

  test('when something fails on the way, the song and the store stay together', () => {
    const { a, server, sync, people } = studio(2);
    a.edit((p) => ({ ...p, key: 'D' }));
    sync();
    // An undo step nothing can be put into any more, for whatever reason.
    a.state = { ...a.state, past: a.state.past.map((step) => ({ ...step, project: { ...step.project, tracks: null as never } })) };
    const complain = vi.spyOn(console, 'error').mockImplementation(() => {});
    server.take({ client: 'y', n: 1, changes: [{ at: ['tracks', 'vox'], set: { name: 'Theirs' } }] });
    sync();
    expect(complain).toHaveBeenCalled();
    complain.mockRestore();
    expect([a.project.tracks[0]!.name, a.song.project === a.project, a.state.past]).toEqual(['Theirs', true, []]);
    // My next edit is only that, and doesn't take theirs back.
    a.edit((p) => ({ ...p, key: 'C' }));
    sync();
    expect(server.batches.at(-1)!.changes).toEqual([{ at: [], set: { key: 'C' } }]);
    expectAgreement(server, people);
  });

  test('nobody can change which song it is, its format, or where others loop', () => {
    const { a, b, server, sync, people } = studio(2);
    a.edit((p) => ({ ...p, loop: { start: 1, end: 2, enabled: true } }));
    const before = { a: a.project, b: b.project };
    const bad: Change[] = [
      ...['id', 'format', 'version', 'loop'].flatMap((k): Change[] => [{ at: [], set: { [k]: 'other' } }, { at: [], unset: [k] }]), { at: ['loop'], set: { start: 5 } },
    ];
    bad.forEach((c, i) => server.take({ client: `x${i}`, n: 1, changes: [c] }));
    sync();
    expect([a.project, b.project]).toEqual([before.a, before.b]);
    expect(people).toHaveLength(2);
  });

  test('numbers that would keep others drawing forever are refused, in changes and in files', () => {
    const { a, server, sync } = studio(2);
    const many = Array.from({ length: 1000 }, (_, i) => note(i / 1e6));
    const bad: Change[] = [
      { at: ['regions', 'r1'], set: { loopLength: 1e-12 } }, { at: ['regions', 'r1'], set: { loopLength: 0.0099 } },
      { at: ['regions', 'r1'], set: { loopLength: 0.01, duration: 80_000 } },
      { at: ['regions', 'n1'], set: { loopLength: 0.01, duration: 100, notes: many } },
      { at: ['regions', 'r1'], set: { pitchShift: 1e300 } }, { at: [], set: { timeSignature: [255, 1] } }, { at: [], tempo: 1e-9, stretch: false },
      { at: ['tracks', 'vox'], set: { effects: Array.from({ length: 1000 }, (_, i) => effect(`e${i}`)) } },
    ];
    for (const [i, c] of bad.entries()) {
      expect(() => validateProject(apply(smallSong(), [c])), JSON.stringify(c).slice(0, 80)).toThrow('damaged');
      server.take({ client: `x${i}`, n: 1, changes: [c] });
    }
    // The song inside an imported one is played through on everyone's computer.
    const far = { ...smallSong(), exactMix: null, markers: [{ id: 'm', time: 1e300, name: '' }] };
    const mix: Change = { at: [], set: { exactMix: { assetId: 'a1', delay: 0, signature: '', masterVolume: 1, untouched: far } } };
    validateProject(apply(smallSong(), [mix]));
    server.take({ client: 'y', n: 1, changes: [mix] });
    sync();
    expect(a.project).toEqual(smallSong());
    validateProject(apply(smallSong(), [{ at: ['regions', 'r1'], set: { loopLength: 0.01 } }]));
    // What the studio makes itself never gets there: such a clip no longer loops.
    const short = apply(smallSong(), [{ at: ['regions', 'n1'], set: { loopLength: 0.012 } }]);
    expect(clip(ops.setTempo(short, 240), 'n1')!.loopLength).toBe(0);
    expect(ops.loopTo({ ...ops.newMidiRegion(0, 0.006), id: 'x' }, 4).loopLength).toBe(0);
  });

  test('a colour is a hex colour, whatever someone sends, also in undo steps', () => {
    const { a, b, server, sync, people } = studio(2);
    const evil = 'url(https://example.test/x.png)';
    a.edit((p) => ({ ...p, key: 'C' }));
    sync();
    server.take({ client: 'x', n: 1, changes: [{ at: ['groups', 'g1'], set: { color: evil } }, { at: ['tracks', 'vox'], set: { color: ['#abcdef'] } }, { at: ['tracks', 'keys'], set: { color: '#abc' } }] });
    sync();
    a.undo();
    sync();
    for (const p of [a.project, b.project]) {
      expect(JSON.stringify(p)).not.toContain('url(');
      expect([p.groups[0]!.color, p.tracks[0]!.color, p.tracks[2]!.color]).toEqual([ops.TRACK_COLORS[0], ops.TRACK_COLORS[0], '#abc']);
    }
    expectAgreement(server, people);
    // An old or imported song still opens.
    const old = { ...smallSong(), groups: [{ id: 'g1', name: 'Voices', color: 'tomato', collapsed: false }] };
    expect(validateProject(old).groups[0]!.color).toBe(ops.TRACK_COLORS[0]);
    expect(validateProject(smallSong())).toEqual(smallSong());
  });

  test('when someone else has used up my client id, my edits go out under a new one', () => {
    const { a, b, server, net, sync, people } = studio(2);
    a.edit((p) => ops.setTempo(p, 90));
    a.edit((p) => ({ ...p, name: 'Mine' }));
    a.act(() => a.song.tick(net.now));
    const { client } = a.song.kept;
    a.act(() => { a.song.hear({ type: 'taken', client }); a.song.hear({ type: 'taken', client }); });
    expect(a.song.kept.client).not.toBe(client);
    // The server never took the first one.
    server.batches.length = 0;
    server.answers.clear();
    net.queue = [];
    sync(3000);
    expect(server.batches.map((x) => x.client)).toEqual([a.song.kept.client]);
    expect(b.project).toMatchObject({ name: 'Mine', bpm: 90 });
    expect(a.refusals).toEqual([]);
    expectAgreement(server, people);
  });

  test('someone who may only listen is told at once, also when the change waits for its sound', () => {
    const { a, server, sync, people } = studio(2);
    a.uploading.add('take');
    a.edit((p) => ops.addRegion({ ...p, assets: { ...p.assets, take: asset('take') } }, 'vox', { ...ops.newAudioRegion('take', 9, 1, 'Take'), id: 'new' }));
    sync();
    expect([a.refusals, !!clip(a.project, 'new')]).toEqual([[], true]);
    const before = server.batches.length;
    a.listening = true;
    sync();
    expect(a.refusals).toMatchObject([{ reason: expect.stringContaining('only listen'), mine: { assets: { take: {} } } }]);
    expect(clip(a.project, 'new')).toBeUndefined();
    expect(server.batches).toHaveLength(before);
    expectAgreement(server, people);
  });

  test('the limit includes UTF-8 and the batch envelope', () => {
    const c = { at: [], set: { notes: '' } };
    const left = 1_000_000 - bytes({ client: 'p', n: 10, changes: [c] });
    c.set.notes = 'é'.repeat(Math.floor(left / 2)) + 'a'.repeat(left % 2);
    expect(bytes(firstBatch('p', 10, [c, c]))).toBe(1_000_000);
    c.set.notes += 'a';
    expect(firstBatch('p', 10, [c]) === null).toBe(true);
  });

  test('pasting and quantizing 20,000 notes in one clip, undo and importing all fit in numbered batches', () => {
    const { a, sync, server, people } = studio(2, ops.newProject());
    const notes = Array.from({ length: 20_000 }, (_, i) => note(i / 8 + 0.013, i % 70 + 30));
    const r = ops.newMidiRegion(0, 2501, notes);
    const track = { ...ops.newTrack('instrument', 'Piano'), regions: [r] };
    const step = (name: string, run: () => void) => {
      const before = a.project;
      const count = server.bytes.length;
      run();
      const after = a.project;
      const raw = bytes({ client: a.name, n: count + 1, changes: diff(before, after) });
      sync(3000);
      const sizes = server.bytes.slice(count);
      console.log(`${name}: ${raw} bytes before splitting, sent ${sizes.join(', ')}`);
      if (raw > 1_000_000) expect(sizes.length).toBeGreaterThan(1);
      expect(a.refusals).toEqual([]);
      expect(isDeepStrictEqual(wire(after), wire(a.project))).toBe(true);
      expectAgreement(server, people);
    };
    step('paste', () => a.edit((p) => ops.addTrack(p, track)));
    step('quantize', () => a.edit((p) => ops.setNotes(p, r.id, ops.quantize(notes, 0.125))));
    step('undo quantize', () => a.undo());
    step('undo paste', () => a.undo());
    step('BandLab import', () => a.edit((p) => ({ ...big, id: p.id })));
  });

  test('the next piece waits for confirmation and undo cancels the unsent remainder', () => {
    const { a, net, server, sync, people } = studio(2);
    a.edit((p) => ops.setNotes(p, 'n1', Array.from({ length: 20_000 }, (_, i) => note(i / 10))));
    a.act(() => a.song.tick(net.now));
    a.act(() => a.song.tick(net.now + 500));
    net.pass(100, people);
    expect(server.batches).toHaveLength(1);
    a.undo();
    sync(3000);
    expectAgreement(server, people);
    expect(server.song()).toEqual(server.start);
  });

  test('one drag is a few batches, not one for each step of the mouse', () => {
    const { a, sync, server, net, people } = studio(2);
    for (let i = 0; i < 100; i++) {
      a.edit((p) => ops.updateTrack(p, 'vox', { volume: i / 100 }), 'drag');
      if (i % 5 === 4) net.pass(50, people);
    }
    sync();
    expect(server.batches.length).toBeLessThanOrEqual(11);
    expect(server.song().tracks[0]!.volume).toBe(0.99);
  });

  test('back after 500 offline edits', () => {
    const { a, b, sync, server, people, c } = studio(2);
    a.edit((p) => ({ ...p, name: 'On its way when the line went' }));
    a.act(() => a.song.tick(1e6));
    a.disconnect();
    for (let i = 0; i < 500; i++) a.edit((p) => c.pick(actions)!(p, c));
    for (let i = 0; i < 40; i++) { b.edit((p) => c.pick(actions)!(p, c)); sync(200); }
    b.edit((p) => ({ ...p, notes: 'Written meanwhile' }));
    sync();
    const before = server.batches.length;
    a.connect();
    sync(8000);
    expectAgreement(server, people);
    validateProject(server.song());
    expect(server.song().notes).toBe('Written meanwhile');
    expect(server.batches.length - before).toBeLessThanOrEqual(2);
  });

  test('a batch whose answer was lost counts once', () => {
    const { a, sync, server, net, people } = studio(2);
    a.edit((p) => ops.setNotes(p, 'n1', []));
    a.act(() => a.song.tick(net.now));
    net.pass(50, people);
    a.disconnect();
    sync();
    expect(server.batches).toHaveLength(1);
    a.edit((p) => ops.setNotes(p, 'n1', [note(5)]));
    a.connect();
    sync(4000);
    expectAgreement(server, people);
    expect(server.batches).toHaveLength(2);
    expect((clip(server.song(), 'n1') as MidiRegion).notes).toEqual([note(5)]);
  });

  test('a refused batch puts the song back and says so, with what you had', () => {
    const { a, b, sync, server, people } = studio(2);
    b.edit((p) => ({ ...p, notes: 'Theirs' }));
    sync();
    server.refuse = 'You can listen to this song but no longer change it.';
    a.edit((p) => ops.removeTracks(p, only('vox')));
    sync(100);
    a.edit((p) => ({ ...p, name: 'Mine' }));
    sync();
    expectAgreement(server, people);
    expect(a.refusals).toHaveLength(1);
    expect(a.refusals[0]).toMatchObject({ reason: 'You can listen to this song but no longer change it.', mine: { name: 'Mine', notes: 'Theirs' } });
    expect(a.project).toMatchObject({ name: 'Song', notes: 'Theirs' });
    expect(a.state.past).toEqual([]);
    server.refuse = null;
    a.edit((p) => ({ ...p, name: 'Allowed again' }));
    sync();
    expect(b.project.name).toBe('Allowed again');
    // Under a new name and from 1 again: the server takes no `n` after one that never counted.
    expect(server.batches.at(-1)).toMatchObject({ n: 1 });
    expect(server.batches.at(-1)!.client).not.toBe('p0');
  });

  test('a clip waits until its sound is uploaded, while other edits go ahead', () => {
    const { a, b, sync, server, people } = studio(2);
    a.uploading.add('take');
    a.edit((p) => ops.addRegion({ ...p, assets: { ...p.assets, take: asset('take') } }, 'vox', { ...ops.newAudioRegion('take', 9, 1, 'Take'), id: 'new' }));
    a.edit((p) => ({ ...p, name: 'Quick' }));
    sync();
    expect([b.project.name, b.project.assets.take, clip(b.project, 'new')]).toEqual(['Quick', undefined, undefined]);
    expect(clip(a.project, 'new')).toBeDefined();
    a.uploading.clear();
    sync();
    expect(clip(b.project, 'new')).toBeDefined();
    expectAgreement(server, people);
  });

  test('three to four people editing at random over a terrible line all end with the same song', () => {
    const sizes: number[] = [];
    let frozen = 0;
    for (let seed = 1; seed <= 300; seed++) {
      ids = 0;
      const { c, net, people, server, sync } = studio(3 + (seed % 2), smallSong(), seed);
      net.bad = true;
      for (let round = 0; round < 25; round++) {
        for (const p of people) {
          if (c.chance(0.06)) { if (p.online) p.disconnect(); else p.connect(); }
          for (let n = c.upTo(3); n > 0; n--) {
            if (c.chance(0.15)) p.undo();
            else if (c.chance(0.08)) p.redo();
            else if (c.chance(0.04)) {
              const stretch = c.chance(0.5);
              for (let bpm = 100 + c.upTo(50), end = bpm + 3; bpm < end; bpm++) p.edit((x) => ops.setTempo(x, bpm, stretch), 'tempo');
              p.act(() => useStudio.getState().endGesture());
              if (c.chance(0.3)) p.undo();
            } else p.edit((x) => c.pick(together)!(x, c));
          }
        }
        net.pass(50 + c.upTo(300), people);
      }
      net.pass(500, people);
      net.bad = false;
      for (const p of people) p.connect();
      sync(3500);
      expectAgreement(server, people, seed);
      const song = server.song();
      validateProject(wire(song));
      const clips = regions(song).map((r) => r.id);
      expect(new Set(clips).size).toBe(clips.length);
      for (const r of regions(song)) if (r.type === 'midi') expect(r.notes).toEqual(ops.sortNotes(r.notes));
      expect(stale(song), `seed ${seed}`).toEqual([]);
      frozen += song.tracks.filter(ops.isFrozen).length;
      for (const t of song.tracks) for (const x of t.sends) expect(song.buses.some((bus) => bus.id === x.busId)).toBe(true);
      const fresh = new Person('fresh', server, net);
      expectAgreement(server, [fresh], seed);
      sizes.push(...server.bytes);
    }
    expect(frozen).toBeGreaterThan(0);
    sizes.sort((x, y) => x - y);
    console.log(`random batches: ${sizes.length}, median ${sizes[sizes.length >> 1]} bytes, 95% under ${sizes[Math.floor(sizes.length * 0.95)]}`);
  }, 60_000);
});

test('speed on a song of 32 tracks, 600 clips and 20,000 notes', () => {
  let p = ops.newProject('Large');
  p.assets.a = asset('a');
  for (let t = 0; t < 32; t++) {
    const track = { ...ops.newTrack(t < 16 ? 'instrument' : 'audio', `Track ${t}`), effects: [effect(`e${t}`)] };
    track.regions = Array.from({ length: t < 24 ? 19 : 18 }, (_, i): Region => (t >= 16 ? ops.newAudioRegion('a', i * 4, 4, 'Clip')
      : ops.newMidiRegion(i * 4, 4, Array.from({ length: 66 }, (_x, n) => note(n / 16, 40 + (n % 30))))));
    p = ops.addTrack(p, track);
  }
  const first = p.tracks[0]!;
  const middle = p.tracks[9]!;
  const measure = (name: string, change: (i: number) => (q: Project) => Project, times = 500) => {
    let q = p;
    let [find, make, size] = [0, 0, 0];
    for (let i = 0; i < times; i++) {
      const after = change(i)(q);
      const t0 = performance.now();
      const changes = diff(q, after);
      const t1 = performance.now();
      const made = applyBatch(q, changes);
      if (!made) throw new Error('The batch failed validation.');
      make += performance.now() - t1;
      find += t1 - t0;
      size = JSON.stringify({ client: ops.newId(), n: i, changes }).length;
      q = made;
    }
    console.log(`${name}: diff ${(find / times).toFixed(4)} ms, apply and validate ${(make / times).toFixed(4)} ms, ${size} bytes`);
    return (find + make) / times;
  };
  const notes = (r: Region) => (r as MidiRegion).notes;
  const knob = measure('knob', (i) => (q) => ops.updateEffect(q, middle.id, 'e9', { params: { mix: i / 500, time: 0.3, mode: 'tape' } }));
  measure('clip moved', () => (q) => ops.moveRegions(q, only(middle.regions[3]!.id), 0.01));
  measure('clip to another track', (i) => (q) => ops.moveRegions(q, only(middle.regions[3]!.id), 0.01, i % 2 ? -1 : 1));
  measure('note drawn', (i) => (q) => ops.setNotes(q, first.regions[0]!.id, [...notes(clip(q, first.regions[0]!.id)!), note(i / 100)]), 100);
  measure('tempo', (i) => (q) => ops.setTempo(q, 100 + i), 5);
  const drag = ops.setTempo(ops.setTempo(p, 121), 122);
  expect(diff(p, drag)).toEqual([{ at: [], tempo: 122, stretch: false }]);
  expect(diff(drag, p)).toEqual([{ at: [], tempo: 120, stretch: false }]);
  expect(knob).toBeLessThan(1);

  // Others' changes also go into every undo step.
  const s = () => useStudio.getState();
  s().open(p);
  for (let i = 0; i < 299; i++) s().edit('Edit', (q) => ops.moveRegions(q, only(p.tracks[i % 32]!.regions[i % 9]!.id), 0.5));
  const theirs = diff(p, ops.updateEffect(p, middle.id, 'e9', { bypass: true }));
  const t0 = performance.now();
  s().receive((q) => apply(q, theirs));
  console.log(`taken into 299 undo steps in ${(performance.now() - t0).toFixed(1)} ms`);
  expect(s().past).toHaveLength(299);
  s().open(ops.newProject());
});

test('who is here: at most twice a second, again when still, and gone after a while', () => {
  const me = (playhead: number, playing = false): Presence => ({ person: 'a', name: 'Ann', color: '#ffb000', trackId: null, regionIds: [], playhead, playing, recording: false });
  const told: (Presence | null)[] = [];
  let seen: ReadonlyMap<Id, Heard> = new Map();
  const people = new People((who) => told.push(who), (others) => { seen = others; });
  for (let t = 0; t < 2000; t += 50) { people.show(me(t)); people.tick(t); }
  expect(told).toHaveLength(4);
  for (let t = 2000; t < 23_000; t += 50) people.tick(t);
  expect(told).toHaveLength(7);

  // Someone new is told at once.
  people.hear('b', me(1, true), 23_000);
  people.hear('c', me(2), 23_000);
  people.tick(23_050);
  expect(told).toHaveLength(8);
  expect([...seen.keys()]).toEqual(['b', 'c']);
  expect([...seen.values()].map((x) => playheadOf(x, 25_000))).toEqual([3, 2]);
  people.hear('c', null);
  expect([...seen.keys()]).toEqual(['b']);
  people.tick(49_000);
  expect(seen.size).toBe(0);
  people.leave();
  expect(told.at(-1)).toBeNull();
});

test('a playhead that just runs on is not told again, a jump is', () => {
  const told: (Presence | null)[] = [];
  const people = new People((who) => told.push(who), () => {});
  const at = (playhead: number): Presence => ({ person: 'a', name: 'Ann', color: '#ffb000', trackId: null, regionIds: [], playhead, playing: true, recording: false });
  for (let t = 0; t < 5000; t += 50) { people.show(at(t / 1000)); people.tick(t); }
  expect(told).toHaveLength(1);
  people.show(at(60));
  people.tick(5000);
  expect(told).toHaveLength(2);
});

test('edits that were not confirmed survive closing the tab, and are not made twice', () => {
  const start = ops.addTrack({ ...ops.newProject('Song'), id: 'song' }, ops.newTrack('audio', 'Vox'));
  const sent: Batch[] = [];
  const open = (from: { project: Project; number: number } | Kept) => new SharedSong({
    client: 'me', start: from, onChange() {}, onRefused() {},
    transport: { send: (b) => sent.push(b), ask() {}, tell() {}, uploaded: () => true },
  });
  const before = open({ project: start, number: 4 });
  before.connect(0);
  before.edit({ ...start, name: 'First' });
  before.tick(1000);
  before.edit({ ...before.project, notes: 'Second' });
  expect(before.waiting).toBe(2);
  const after = open(wire(before.kept));
  expect(after.project).toMatchObject({ name: 'First', notes: 'Second' });
  after.connect(0);
  expect(sent).toEqual([sent[0], sent[0]]);
  // The first time did arrive, and someone else was there in between.
  after.hear({ type: 'batches', batches: [{ client: 'you', n: 1, number: 5, changes: [{ at: [], set: { key: 'C' } }] }, { ...sent[0]!, number: 6 }] });
  after.tick(2000);
  expect(sent.at(-1)).toEqual({ client: 'me', n: 2, changes: [{ at: [], set: { notes: 'Second' } }] });
  after.hear({ type: 'batches', batches: [{ ...sent.at(-1)!, number: 7 }] });
  expect(after.settled).toBe(true);
  expect(after.project).toMatchObject({ name: 'First', notes: 'Second', key: 'C' });
});
