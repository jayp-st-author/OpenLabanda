/** Ready-made patterns, choosing and clearing them, a sound for each drum, and the Add track menu. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { closeAll, fire, refresh, show, type Shown } from './dock-kit.ts';
import type { MidiRegion, Note, Project } from '../src/model/types.ts';
import { barLength, loopTo, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import { effectById } from '../src/effects/registry.ts';
import { drumSound, kits, soundsFor } from '../src/instruments/kits.ts';
import { instrumentById } from '../src/instruments/registry.ts';
import { renderProject } from '../src/engine/offline.ts';
import type { MenuItem } from '../src/ui/controls.tsx';
import { peak, render } from './instruments-render.ts';

const now = vi.hoisted(() => ({ menu: [] as unknown[], given: [] as unknown[], file: null as unknown }));
vi.mock('../src/ui/controls.tsx', async (load) => ({ ...await load<object>(), openMenu: (_: unknown, items: unknown[]) => { now.menu = items; } }));
vi.mock('../src/ui/files.ts', async (load) => ({ ...await load<object>(), chooseFiles: async () => (now.file ? [now.file] : []), takeFiles: async (files: unknown[]) => { now.given.push(...files); } }));
vi.mock('../src/ui/sounds.ts', async (load) => ({ ...await load<object>(), readSound: async (file: { name: string }) => ({ id: 'file', name: file.name, kind: 'audio', ext: 'wav', duration: 1 }) }));

const session = await import('../src/ui/session.ts');
const { StepGrid } = await import('../src/ui/dock/StepGrid.tsx');
const { SoundTab } = await import('../src/ui/dock/SoundTab.tsx');
const { drumNotes, drumPatterns, patternsFor } = await import('../src/ui/dock/drum-patterns.ts');
const { roomFor, stepCount, stepGrid, stepOf } = await import('../src/ui/dock/patterns.ts');
const { addTrackMenu } = await import('../src/ui/TrackHeads.tsx');
const { renderNotes } = await import('../src/ui/dock/preview.ts');

const studio = () => useStudio.getState();
const track = () => studio().project.tracks[0]!;
const clip = (i = 0) => track().regions[i] as MidiRegion;
const label = () => studio().past.at(-1)!.label;
type Action = Extract<MenuItem, { label: string }>;
const item = (name: string, menu = now.menu as MenuItem[]) => menu.find((m): m is Action => typeof m === 'object' && 'label' in m && m.label === name)!;
const choose = (name: string) => { item(name).run(); refresh(); };
const note = (start: number, pitch: number): Note => ({ start, pitch, duration: 0.1, velocity: 0.8 });
const open = (regions: MidiRegion[], change: Partial<Project> = {}, id = 'studio-kit') => (
  studio().open({ ...newProject(), ...change, tracks: [{ ...newTrack('drums', 'Beat'), instrument: { id, params: {} }, regions }] })
);
const grid = (i = 0): Shown => show(() => StepGrid({ track: useStudio((s) => s.project.tracks[0])!, clip: track().regions[i] as MidiRegion, onRoll() {} } as never), {});
const padsOfKit = (id: string) => new Set(instrumentById(id)!.pads!.map((p) => p.pitch));
beforeEach(() => { closeAll(); Object.assign(now, { menu: [], given: [], file: null }); });

describe('the ready-made patterns', () => {
  const meters = [[4, 4], [2, 2], [3, 4], [2, 4], [5, 4], [7, 8], [6, 8], [9, 8], [12, 8], [7, 16]] as [number, number][];
  test('there are enough, all different, each with its rows filled to the bar and some life in its levels', () => {
    expect(drumPatterns.length).toBeGreaterThanOrEqual(24);
    expect(new Set(drumPatterns.map((d) => d.name)).size).toBe(drumPatterns.length);
    expect(new Set(drumPatterns.map((d) => JSON.stringify(drumNotes(d, 2, 120, padsOfKit('studio-kit'))))).size).toBe(drumPatterns.length);
    for (const d of drumPatterns) {
      const perBar = (d.meter[0] / d.meter[1]) * { 16: 16, 32: 32, '16T': 24 }[d.steps];
      for (const row of Object.values(d.hits)) expect(row.replaceAll(' ', ''), d.name).toMatch(new RegExp(`^[-1-9X]{${perBar * d.bars}}$`));
      expect(new Set(Object.values(d.hits).join('').replace(/[- ]/g, '')).size, d.name).toBeGreaterThan(1);
      expect(d.bpm).toBeGreaterThan(50);
    }
  });
  test('every kit plays every pattern with drums of its own, on the grid, in every meter', () => {
    for (const { id } of kits) for (const meter of meters) {
      const p = { ...newProject(), bpm: 97, timeSignature: meter };
      const list = patternsFor(meter);
      expect(list.length, meter.join('/')).toBeGreaterThan(0);
      for (const d of list) {
        const pads = padsOfKit(id), notes = drumNotes(d, barLength(p), p.bpm, pads);
        const g = stepGrid(0, d.bars, barLength(p), p.bpm, d.steps, d.swing);
        const steps = notes.map((n) => stepOf(g, n));
        expect(notes.length, `${d.name} on ${id} in ${meter.join('/')}`).toBeGreaterThan(2);
        expect(notes.every((n) => pads.has(n.pitch)) && steps.every((s) => s >= 0 && s < stepCount(g)), `${d.name} on ${id} in ${meter.join('/')}`).toBe(true);
        expect(new Set(notes.map((n, i) => `${n.pitch} ${steps[i]}`)).size).toBe(notes.length);
      }
    }
  });
  test('a meter gets only what fits it', () => {
    const names = (...meter: [number, number]) => patternsFor(meter).map((d) => d.name);
    expect(names(4, 4)).toContain('Salsa');
    expect(names(4, 4)).not.toContain('Waltz');
    expect(names(3, 4)).toEqual(expect.arrayContaining(['Waltz', 'Straight rock']));
    expect(names(7, 8)).not.toContain('Salsa');
    expect(names(6, 8)).toEqual(['Slow six-eight']);
  });
  test('a pattern stays out of the next clip', () => {
    const [a, b, c] = [newMidiRegion(0, 2), newMidiRegion(2, 2), newMidiRegion(8, 1)];
    expect([a, b, c].map((r) => roomFor([a, b, c], r, 4, 2))).toEqual([2, 4, 4]);
    expect(roomFor([c, newMidiRegion(9, 2)], c, 4, 2)).toBe(1);
  });
});

describe('in the step grid', () => {
  test('an empty drum track offers patterns; choosing one is one undo step and leaves the tempo', () => {
    open([newMidiRegion(0, 2)]);
    const ui = grid();
    expect(ui.text()).toContain('Start with a pattern');
    expect(ui.all('[role=gridcell]')).toHaveLength(0);
    expect(ui.find('Hear Boom bap')).toBeDefined();
    fire(ui.get(/^Boom bap/), 'onClick');
    expect([label(), studio().past.length, studio().project.bpm]).toEqual(['Pattern: Boom bap', 1, 120]);
    expect(clip()).toMatchObject({ duration: 4, loopLength: 0 });
    expect(ui.all('[role=gridcell]').length).toBeGreaterThan(0);
    expect(ui.text()).not.toContain('off the grid');
    expect(ui.text()).toContain('Swing 55 %');
    studio().undo();
    refresh();
    expect(clip()).toMatchObject({ duration: 2, notes: [] });
    // Not again: whoever takes a pattern back is in the middle of something.
    expect(ui.text()).not.toContain('Start with a pattern');
  });
  test('Empty leads to an empty grid without touching the song', () => {
    open([newMidiRegion(0, 2)]);
    const ui = grid();
    fire(ui.get('Empty'), 'onClick');
    expect(ui.all('[role=gridcell]').length).toBeGreaterThan(0);
    expect(studio().past).toHaveLength(0);
  });
  test('a pattern replaces the notes of a looping clip and keeps its length; a trap pattern shows its fine steps', () => {
    open([loopTo(newMidiRegion(0, 2, [note(0, 36)]), 8) as MidiRegion]);
    const ui = grid();
    expect(ui.text()).not.toContain('Start with a pattern');
    const pop = ui.all('[popover]').find((el) => el.fiber.props['aria-label'] === 'Patterns')!;
    fire(pop, 'onToggle', { newState: 'open' });
    fire(ui.get(/^Trap/), 'onClick');
    expect(clip()).toMatchObject({ duration: 8, loopLength: 4 });
    expect(clip().notes).toHaveLength(drumNotes(drumPatterns.find((d) => d.name === 'Trap')!, 2, 120, padsOfKit('studio-kit')).length);
    expect(ui.text()).not.toContain('off the grid');
    expect(ui.all('[role=gridcell]').length).toBe(padsOfKit('studio-kit').size * 64);
  });
  test('Clear pattern empties it in one step, from its button and from a right-click', () => {
    const notes = [note(0, 36), note(0.5, 38), note(1, 42)];
    open([newMidiRegion(0, 2, notes)]);
    const ui = grid();
    fire(ui.get('Clear pattern'), 'onClick');
    expect([clip().notes.length, label(), studio().past.length]).toEqual([0, 'Clear pattern', 1]);
    expect(ui.text()).not.toContain('Start with a pattern');
    studio().undo();
    refresh();
    expect(clip().notes).toHaveLength(3);
    fire(ui.get(/^Steps of/), 'onContextMenu');
    choose('Clear pattern');
    expect([clip().notes.length, label(), studio().past.length]).toEqual([0, 'Clear pattern', 1]);
  });
});

describe('a sound for every drum', () => {
  test('its name opens the sounds, one undo step each, and the row says so', () => {
    open([newMidiRegion(0, 2, [note(0, 36)])]);
    const ui = grid();
    fire(ui.get('Kick'), 'onClick');
    expect(item('Back to the kit\'s own').disabled).toBe(true);
    choose('Boom Kit');
    expect(track().instrument!.params).toEqual({ 'sound.36': 'boom-kit/36' });
    expect([label(), studio().past.length]).toEqual(['Kick: Boom Kit', 1]);
    fire(ui.get('Kick, sound from Boom Kit'), 'onClick');
    expect(item('Boom Kit').checked).toBe(true);
    choose('Back to the kit\'s own');
    expect([track().instrument!.params, studio().past.length]).toEqual([{}, 2]);
    expect(ui.find('Kick')).toBeDefined();
    studio().undo();
    expect(track().instrument!.params['sound.36']).toBe('boom-kit/36');
  });
  test('a file from this computer takes a drum\'s place until a kit\'s sound does', async () => {
    open([newMidiRegion(0, 2, [note(0, 38)])]);
    now.file = { name: 'Door' };
    const ui = grid();
    fire(ui.get('Snare'), 'onClick');
    choose('Load a sound from this computer');
    await expect.poll(() => track().instrument!.pads?.map((p) => [p.pitch, p.assetId])).toEqual([[38, 'file']]);
    refresh();
    expect(studio().project.assets.file).toBeDefined();
    fire(ui.get('Snare, sound from Door'), 'onClick');
    choose('Club Kit');
    expect(track().instrument).toEqual({ id: 'studio-kit', params: { 'sound.38': 'club-kit/38' } });
  });
  test('another kit keeps the chosen sounds', () => {
    open([], {});
    studio().edit('x', (p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, instrument: { ...t.instrument!, params: { 'sound.36': 'boom-kit/36', tune: 3 } } })) }));
    const ui = show(() => SoundTab({ track: useStudio((s) => s.project.tracks[0])! }), {});
    fire(ui.get('House Kit'), 'onClick');
    expect(track().instrument).toMatchObject({ id: 'house-kit', params: { 'sound.36': 'boom-kit/36', tune: 0 } });
  });
  test('the sounds offered exist, are not the one it has, and start with the same drum', () => {
    for (const kit of kits) for (const { pitch } of kit.pads!) {
      const groups = soundsFor(kit.id, pitch), values = groups.flatMap((g) => g.sounds.map((s) => s.value));
      expect(values.length, `${kit.id} ${pitch}`).toBeGreaterThan(0);
      expect(new Set(values).size).toBe(values.length);
      expect(values).not.toContain(`${kit.id}/${pitch}`);
      expect(values.every(drumSound)).toBe(true);
    }
    expect(soundsFor('studio-kit', 36)[0]).toMatchObject({ drum: 'Kick', sounds: { length: 8 } });
  });

  const kit = instrumentById('studio-kit')!;
  const hit = (pitch: number, params = {}, extra = {}) => render(kit, 0.4, (n) => n.play(pitch, 0.9, 0.01, 0.1), { params, ...extra });
  test('is heard, and an unknown one falls back to the kit\'s own', async () => {
    const [own, boom, other, snare, still] = await Promise.all([
      hit(36), hit(36, { 'sound.36': 'boom-kit/36' }), render(instrumentById('boom-kit')!, 0.4, (n) => n.play(36, 0.9, 0.01, 0.1)), hit(38), hit(38, { 'sound.36': 'boom-kit/36' }),
    ]);
    expect(boom[0]).toEqual(other[0]);
    expect(boom[0]).not.toEqual(own[0]);
    expect(still[0]).toEqual(snare[0]);
    for (const value of ['gone-kit/36', 'boom-kit/99', 'boom-kit', '', 7]) expect((await hit(36, { 'sound.36': value }))[0], String(value)).toEqual(own[0]);
    // A note without a drum of its own can have one too, and else goes with its neighbour.
    expect((await hit(35, { 'sound.36': 'boom-kit/36' }))[0]).toEqual(boom[0]);
    expect((await hit(35, { 'sound.35': 'boom-kit/36' }))[0]).toEqual(boom[0]);
  });
  test('from a file is heard', async () => {
    const file = new AudioBuffer({ length: 4410, sampleRate: 44100, numberOfChannels: 1 });
    file.copyToChannel(new Float32Array(4410).fill(0.25), 0);
    const pad = { pitch: 36, name: 'x', assetId: 'f', gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true };
    const [s, own] = await Promise.all([hit(36, {}, { pads: [pad], audio: { f: file } }), hit(36)]);
    expect(s[0]).not.toEqual(own[0]);
    expect(peak([s[0].subarray(4900), s[1].subarray(4900)])).toBe(0);
  });
  test('is in the export and in what the pattern list plays', async () => {
    const song = (params: Record<string, string>): Project => (
      { ...newProject(), tracks: [{ ...newTrack('drums', 'Beat'), instrument: { id: 'studio-kit', params }, regions: [newMidiRegion(0, 1, [note(0.01, 36)])] }] }
    );
    const out = (p: Project) => renderProject(p, session.audio, { start: 0, end: 0.4, tail: 0, includeMaster: false }).then((b) => b.getChannelData(0).slice());
    const [own, boom, unknown] = await Promise.all([song({}), song({ 'sound.36': 'boom-kit/36' }), song({ 'sound.36': 'x/36' })].map(out));
    expect(boom).not.toEqual(own);
    expect(unknown).toEqual(own);
    const listen = (p: Project) => renderNotes(p.tracks[0]!, [note(0, 36)], 0.4, 120).then((b) => b.getChannelData(0).slice());
    expect(await listen(song({ 'sound.36': 'boom-kit/36' }))).not.toEqual(await listen(song({})));
  });
  test('undoing the first one is also heard while the song is open', async () => {
    open([newMidiRegion(0, 2, [note(0, 36)])]);
    const seen: unknown[] = [];
    const spy = vi.spyOn(session.player, 'setProject').mockImplementation(async (p) => { seen.push(p.tracks[0]!.instrument!.params); });
    await session.syncPlayer();
    fire(grid().get('Kick'), 'onClick');
    choose('Boom Kit');
    await session.syncPlayer();
    studio().undo();
    await session.syncPlayer();
    expect(seen.slice(-2)).toEqual([{ 'sound.36': '' }, {}]);
    await session.syncPlayer();
    expect(seen.at(-1)).toEqual({});
    expect(seen.filter((x) => (x as Record<string, unknown>)['sound.36'] === '')).toHaveLength(1);
    spy.mockRestore();
  });
  test('changes while playing', async () => {
    const ctx = new OfflineAudioContext(2, 44100, 44100);
    const { prepareWorklets } = await import('../src/engine/worklet.ts');
    await prepareWorklets(ctx);
    const node = kit.create(ctx, {}, { bpm: 120, pads: [], getAudio: () => undefined });
    node.output.connect(ctx.destination);
    for (const at of [0, 0.3, 0.6]) node.play(36, 0.9, at, 0.1);
    void ctx.suspend(0.25).then(() => { node.set('sound.36', 'boom-kit/36'); setTimeout(() => void ctx.resume(), 50); });
    void ctx.suspend(0.55).then(() => { node.set('sound.36', ''); setTimeout(() => void ctx.resume(), 50); });
    const x = (await ctx.startRendering()).getChannelData(0);
    // The start of each hit, before the one under it matters much.
    const off = (a: number, b: number) => { let sum = 0; for (let i = 100; i < 1500; i++) sum += Math.abs(x[Math.round(a * 44100) + i]! - x[Math.round(b * 44100) + i]!); return sum / 1400; };
    expect(off(0, 0.3)).toBeGreaterThan(0.05);
    expect(off(0, 0.6)).toBeLessThan(off(0, 0.3));
  });
});

describe('the Add track menu', () => {
  const run = (name: string) => { studio().open(newProject()); item(name, addTrackMenu()).run(); return track(); };
  test('has everything, in order, each with a line about it', () => {
    const items = addTrackMenu() as Action[];
    expect(items.map((i) => i.label)).toEqual(['Voice or audio', 'Guitar', 'Bass', 'Instrument', 'Drum machine', 'Sampler', 'Import a file']);
    expect(items.every((i) => i.about)).toBe(true);
  });
  test('makes the right track in one undo step', () => {
    const made = (name: string) => { const t = run(name); expect(studio().past, name).toHaveLength(1); return [t.name, t.kind, t.instrument?.id, t.effects.map((e) => effectById(e.type)?.category), t.regions.length, session.useView.getState().dockTab]; };
    session.useView.setState({ dockTab: 'clip' });
    expect(made('Voice or audio')).toEqual(['Audio', 'audio', undefined, [], 0, 'clip']);
    expect(made('Guitar')).toEqual(['Guitar', 'audio', undefined, ['amp', 'amp'], 0, 'effects']);
    expect(made('Bass')).toEqual(['Bass', 'audio', undefined, ['amp', 'amp'], 0, 'effects']);
    expect(made('Instrument')).toEqual(['Instrument', 'instrument', 'grand-piano', [], 0, 'sound']);
    expect(made('Drum machine')).toEqual(['Drums', 'drums', 'studio-kit', [], 1, 'clip']);
    expect(studio().selection.regionIds).toEqual(new Set([clip().id]));
    expect(made('Sampler')).toEqual(['Sampler', 'drums', 'sampler', [], 1, 'sound']);
    expect(track().instrument!.pads).toEqual([]);
  });
  test('numbers a second track of a name, and a phone opens the sheet of an audio track', () => {
    session.useView.setState({ size: 'phone' });
    run('Guitar');
    expect(session.useView.getState().dockTab).toBe('track');
    item('Guitar', addTrackMenu()).run();
    expect(studio().project.tracks.map((t) => t.name)).toEqual(['Guitar', 'Guitar 2']);
    item('Drum machine', addTrackMenu()).run();
    expect(session.useView.getState().dockTab).toBe('clip');
    session.useView.setState({ size: 'wide' });
  });
  test('Import a file asks for files and takes them in', async () => {
    now.file = { name: 'song.wav' };
    item('Import a file', addTrackMenu()).run();
    await expect.poll(() => now.given).toEqual([now.file]);
  });
});
