/** The dock's controls in use: keys, focus, pads, recording and undo, on the real store. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { attribute, closeAll, fire, focused, onWindow, press, refresh, settle, show } from './dock-kit.ts';
import type { MidiRegion, Note, Track } from '../src/model/types.ts';
import { lane } from '../src/model/types.ts';
import { newAudioRegion, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import { encodeWav } from '../src/export/wav.ts';
import { effectById } from '../src/effects/registry.ts';

const now = vi.hoisted(() => ({
  position: 0, on: [] as number[], off: [] as number[], previews: [] as unknown[], menu: [] as { label: string; run(): void }[],
  mic: { isOpen: false, recording: false, takes: 0, closed: 0, refusals: 0, unfinished: false, allow: null as null | (() => void), armedId: null as string | null },
}));
vi.mock('../src/ui/session.ts', async (load) => {
  const real = await load<typeof import('../src/ui/session.ts')>();
  return {
    ...real, syncPlayer: async () => {}, noteOn: (_: string, pitch: number) => now.on.push(pitch), noteOff: (_: string, pitch: number) => now.off.push(pitch),
    player: { noteOn() {}, noteOff() {}, preview(b: unknown) { now.previews.push(b); } }, transport: { ...real.transport, position: () => now.position },
  };
});
vi.mock('../src/ui/controls.tsx', async (load) => ({ ...await load<object>(), openMenu: (_: unknown, items: typeof now.menu) => { now.menu = items; } }));
vi.mock('../src/ui/sounds.ts', async (load) => ({ ...await load<object>(), storeSound: async (id: string, name: string) => ({ id, name, kind: 'audio', ext: 'wav', duration: 1 }) }));
vi.mock('../src/ui/recording.ts', () => {
  const { mic } = now;
  return {
    useInput: { getState: () => ({ armed: mic.armedId ? [mic.armedId] : [] }) },
    audioArmed: () => !!mic.armedId,
    keepPadAsTrack() {},
    openInput: () => new Promise<void>((done) => { mic.allow = () => { mic.isOpen = true; done(); }; }),
    recorder: {
      get isOpen() { return mic.isOpen; }, get recording() { return mic.recording; },
      get unfinished() { return mic.unfinished; }, discard() { mic.unfinished = false; },
      start() { mic.recording = true; },
      stop: async () => {
        mic.recording = false;
        mic.unfinished = mic.refusals-- > 0;
        if (mic.unfinished) throw new Error('There isn\'t enough memory. Stop it again.');
        mic.takes++;
        return { audio: {} };
      },
      // As in the real one, an input that is still being asked for is let go of too.
      close() { mic.closed++; mic.isOpen = mic.recording = false; const done = mic.allow; mic.allow = () => {}; done?.(); mic.isOpen = false; },
    },
  };
});
const { AudioClip } = await import('../src/ui/dock/AudioClip.tsx');
const { EffectCard } = await import('../src/ui/dock/EffectCard.tsx');
const { PadGrid } = await import('../src/ui/dock/PadGrid.tsx');
const { PianoRoll } = await import('../src/ui/dock/PianoRoll.tsx');
const { SamplerPanel } = await import('../src/ui/dock/SamplerPanel.tsx');
const { StepGrid } = await import('../src/ui/dock/StepGrid.tsx');
const { toEffect } = await import('../src/ui/dock/chain.ts');
const { newPad } = await import('../src/ui/dock/padEdits.ts');
const { useRoll } = await import('../src/ui/dock/rollState.ts');

const note = (start: number, pitch: number, velocity = 0.8): Note => ({ start, pitch, duration: 0.25, velocity });
const studio = () => useStudio.getState();
const track = () => studio().project.tracks[0]!;
const clip = (i = 0) => track().regions[i] as MidiRegion;
const open = (t: Track) => { studio().open({ ...newProject(), tracks: [t] }); return t; };
/** A panel that gets the newest track, as from the dock. */
const live = (draw: (t: Track) => unknown) => show(() => draw(useStudio((s) => s.project.tracks[0])!), {});
const kit = (...regions: MidiRegion[]) => open({ ...newTrack('drums', 'Beat'), instrument: { id: 'studio-kit', params: {} }, regions });

const { audio, useTransportState } = await import('../src/ui/session.ts');
const { useToasts } = await import('../src/ui/toast.ts');
for (const id of ['a', 'b']) audio.put(id, new AudioBuffer({ length: 44100 * 2, numberOfChannels: 1, sampleRate: 44100 }));

beforeEach(() => {
  closeAll();
  Object.assign(now, { position: 0, on: [], off: [], menu: [] });
  Object.assign(now.mic, { isOpen: false, recording: false, takes: 0, closed: 0, refusals: 0, unfinished: false, allow: null, armedId: null });
});

describe('keys on handles stay away from the clip', () => {
  const KEYS = ['Delete', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  test('waveform', () => {
    const t = open({ ...newTrack('audio', 'Voice'), regions: [newAudioRegion('a', 0, 2, 'Take')] });
    const ui = show(AudioClip, { track: t, clip: t.regions[0] as never });
    for (const name of ['Start', 'End', 'Fade in', 'Fade out']) {
      for (const key of KEYS) expect(press(ui.get(name), key), `${name}, ${key}`).toEqual({ stopped: true, prevented: true });
      expect(press(ui.get(name), 'z', { ctrlKey: true }).stopped).toBe(false);
    }
  });
  test.each([['cuts-and-bell-eq', 'Low Cut'], ['graphic-eq-7', '100 Hz'], ['parametric-eq', 'Point 1']])('%s', (type, name) => {
    open({ ...newTrack('audio', 'Voice'), effects: [toEffect({ type, params: {} })] });
    const ui = live((x) => EffectCard({ track: x, effect: x.effects[0]!, index: 0, onGrab() {} } as never));
    for (const key of KEYS) expect(press(ui.get(name), key), key).toEqual({ stopped: true, prevented: true });
    expect(press(ui.get(/^Move .* arrow keys/), 'Delete').stopped).toBe(true);
  });
});

describe('recording a pad', () => {
  const sampler = () => {
    open({ ...newTrack('drums', 'Pads'), instrument: { id: 'sampler', params: { mode: 'keys' }, pads: [newPad(36, 'a', 'Kick'), newPad(37, 'b', 'Snare')] } });
    return live((t) => SamplerPanel({ track: t, onParam: (key: string, value: unknown) => studio().edit('Change sound', (p) => ({ ...p, notes: `${key} ${value}` }), `sound-${key}`) } as never));
  };
  test('leaving while it records keeps the take and closes the microphone', async () => {
    const session = { type: 'auto' };
    vi.stubGlobal('navigator', { audioSession: session });
    const ui = sampler();
    fire(ui.get('Record'), 'onClick');
    expect(session.type).toBe('play-and-record');
    now.mic.allow!();
    await settle();
    expect(now.mic).toMatchObject({ isOpen: true, recording: true });
    ui.close();
    await settle();
    expect(now.mic).toMatchObject({ isOpen: false, recording: false, takes: 1 });
    expect(session.type).toBe('auto');
    vi.unstubAllGlobals();
    expect(track().instrument!.pads![0]!.name).toMatch(/^Recording/);
  });
  test('leaving before the microphone is allowed never starts', async () => {
    const ui = sampler();
    fire(ui.get('Record'), 'onClick');
    await settle();
    ui.close();
    await settle();
    expect(now.mic).toMatchObject({ isOpen: false, recording: false, closed: 1 });
  });
  test('an input that was open already stays open', async () => {
    now.mic.isOpen = true;
    const ui = sampler();
    fire(ui.get('Record'), 'onClick');
    await settle();
    ui.close();
    await settle();
    expect(now.mic).toMatchObject({ isOpen: true, recording: false, takes: 1, closed: 0 });
  });
  test('stops any running preview when recording starts', async () => {
    now.mic.isOpen = true;
    now.previews.length = 0;
    const ui = sampler();
    fire(ui.get('Record'), 'onClick');
    expect(now.previews).toEqual([null]);
    await settle();
    ui.close();
    await settle();
  });
  test.each([[false, 1, false], [true, 0, true]])('an audio track armed since keeps its input; song recording: %s', async (song, takes, recording) => {
    const ui = sampler();
    fire(ui.get('Record'), 'onClick');
    now.mic.allow!();
    await settle();
    const voice = newTrack('audio', 'Voice');
    studio().edit('Add track', (p) => ({ ...p, tracks: [...p.tracks, voice] }));
    now.mic.armedId = voice.id;
    useTransportState.setState({ recording: song });
    ui.close();
    await settle();
    useTransportState.setState({ recording: false });
    expect(now.mic).toMatchObject({ isOpen: true, recording, takes, closed: 0 });
  });
  test('a take that could not be finished can be tried again or discarded', async () => {
    const toasts = () => useToasts.getState().toasts.flatMap((t) => t.actions ?? []);
    const press = async (ui: ReturnType<typeof sampler>, name: string) => { fire(ui.get(name), 'onClick'); await settle(); refresh(); };
    for (const [refusals, answer, takes] of [[1, 'Record', 1], [1, 'Try again', 1], [9, 'Discard the recording', 0]] as const) {
      const ui = sampler();
      Object.assign(now.mic, { isOpen: true, refusals, takes: 0 });
      await press(ui, 'Record');
      await press(ui, 'Stop recording');
      expect(track().instrument!.pads![0]!.name).toBe('Kick');
      if (answer === 'Record') await press(ui, 'Record');
      else { toasts().find((a) => a.label === answer)!.run(); await settle(); }
      expect([now.mic.takes, now.mic.unfinished, now.mic.recording]).toEqual([takes, false, false]);
      expect(track().instrument!.pads![0]!.name).toMatch(takes ? /^Recording/ : 'Kick');
      ui.close();
    }
  });
  test('the pad can be finished after leaving its panel and a failed stop', async () => {
    const ui = sampler();
    Object.assign(now.mic, { isOpen: true, refusals: 1 });
    fire(ui.get('Record'), 'onClick');
    await settle();
    ui.close();
    await settle();
    expect(now.mic.unfinished).toBe(true);
    await useTransportState.getState().padTake!();
    expect(useTransportState.getState().padTake).toBeNull();
    expect(track().instrument!.pads![0]!.name).toMatch(/^Recording/);
  });
  test('leaving without recording touches nothing', async () => {
    now.mic.isOpen = now.mic.recording = true;
    sampler().close();
    await settle();
    expect(now.mic).toMatchObject({ isOpen: true, recording: true, takes: 0 });
  });
  test('each choice of pad for the keys is its own undo step', () => {
    const ui = sampler();
    const select = ui.get('Pad for the keys');
    for (const value of ['37', '36']) fire(select, 'onChange', { target: Object.assign(select, { value }) });
    expect(studio().past).toHaveLength(2);
  });
});

describe('settings of a sampler pad', () => {
  const plain = () => [newPad(36, 'a', 'Kick'), newPad(37, 'b', 'Snare')];
  const panel = (params: Track['instrument'] extends null ? never : Record<string, string | number> = {}, pads = plain(), more: Partial<Track> = {}) => {
    open({ ...newTrack('drums', 'Pads'), instrument: { id: 'sampler', params, pads }, ...more });
    return live((t) => SamplerPanel({ track: t, onParam() {} } as never));
  };
  const pads = () => track().instrument!.pads!;
  const steps = () => studio().past.map((s) => s.label);

  test('reverse and normalise are one step each, and undo leaves the pad as it was', () => {
    const ui = panel();
    const before = studio().project;
    fire(ui.get('Reverse'), 'onClick');
    fire(ui.get('Normalise'), 'onClick');
    expect(pads()).toEqual([{ ...plain()[0], reversed: true, normalised: true }, plain()[1]]);
    expect(steps()).toEqual(['Reverse pad', 'Normalise pad']);
    fire(ui.get('Reverse'), 'onClick');
    expect(pads()[0]).toEqual({ ...plain()[0], normalised: true });
    for (let i = 0; i < 3; i++) studio().undo();
    expect(studio().project).toBe(before);
  });
  test('files fill the pad they are dropped on and the ones after it, as one step; a sound from the panel is not lit here', async () => {
    const ui = panel();
    const drag = (types: string[]) => { const seen = { prevented: false }; fire(ui.get('Snare'), 'onDragOver', { dataTransfer: { types }, preventDefault: () => { seen.prevented = true; } }); return seen.prevented; };
    expect([drag(['application/x-openlab-sound']), drag(['Files'])]).toEqual([false, true]);
    const buffer = new AudioBuffer({ length: 4410, numberOfChannels: 1, sampleRate: 44100 });
    const wav = (name: string) => new File([encodeWav(buffer, 16)], name, { type: 'audio/wav' });
    fire(ui.get(/^Empty pad .*/), 'onDragLeave', {});
    // The second to last pad.
    const pad = ui.all('[data-pad="50"]')[0]!;
    fire(pad, 'onDrop', { dataTransfer: { files: [wav('a.wav'), wav('b.wav'), wav('c.wav')], items: [] }, preventDefault() {} });
    await vi.waitFor(() => expect(steps()).toEqual(['Load pads']));
    expect(pads().slice(2).map((p) => [p.pitch, p.name])).toEqual([[50, 'a'], [51, 'b']]);
    expect(useToasts.getState().toasts.at(-1)!.text).toBe('There was no pad left for 1 file.');
  });
  test('sound of its own begins as the shared one is, and goes away again', () => {
    const ui = panel({ tone: 900, release: 0.2 });
    expect(ui.find('Sound of Kick')).toBeUndefined();
    fire(ui.get('Own attack, release and tone'), 'onClick');
    expect(pads()[0]).toMatchObject({ attack: 0.001, release: 0.2, tone: 900 });
    expect(ui.find('Sound of Kick')).toBeDefined();
    fire(ui.get('Own attack, release and tone'), 'onClick');
    expect(pads()).toEqual(plain());
  });
  test('plays it all, while held or in a loop; across the keys there is no playing it all', () => {
    const ui = panel();
    fire(ui.get('Loop'), 'onClick');
    expect(pads()[0]).toEqual({ ...plain()[0], oneShot: false, loop: true });
    expect(attribute(ui.get('Loop'), 'aria-pressed')).toBe(true);
    fire(ui.get('Play it all'), 'onClick');
    expect(pads()).toEqual(plain());
    ui.close();
    const keys = panel({ mode: 'keys' });
    expect(keys.find('Play it all')).toBeUndefined();
    fire(keys.get('Loop'), 'onClick');
    // By itself the pad still plays to the end.
    expect(pads()[0]).toEqual({ ...plain()[0], loop: true });
  });
  test('a colour is chosen by name, is no sign on its own, and keeps BandLab\'s sound playing', () => {
    const ui = panel({}, plain(), { playback: 'exact', exact: { assetId: 'a' } });
    fire(ui.get('Pad colour'), 'onClick');
    const [none, first] = now.menu;
    first!.run();
    refresh();
    expect(pads()[0]!.color).toMatch(/^#/);
    expect(attribute(ui.get(`Pad colour: ${first!.label}`), 'aria-haspopup')).toBe('menu');
    expect([track().playback, steps()]).toEqual(['exact', ['Change pad colour']]);
    none!.run();
    expect(pads()).toEqual(plain());
    // A change of the sound makes it our own, as everywhere.
    refresh();
    fire(ui.get('Reverse'), 'onClick');
    expect(track().playback).not.toBe('exact');
  });
  test('backwards, the start on the screen is the end of the part', () => {
    const ui = panel({}, [{ ...plain()[0]!, reversed: true, offset: 0.5, length: 1 }]);
    const at = (name: string) => Number(attribute(ui.get(name), 'aria-valuenow'));
    // The sound lasts two seconds: 0.5 to 1.5 is in the middle both ways, so move one edge.
    press(ui.get('Start'), 'ArrowRight');
    const [pad] = pads();
    expect(pad!.offset).toBe(0.5);
    expect(pad!.length).toBeLessThan(1);
    expect(at('Start')).toBeCloseTo(2 - pad!.offset - pad!.length);
    expect(at('End')).toBeCloseTo(1.5);
  });
  test('normalise finds the part in a sound kept as whole numbers without its long silence', async () => {
    const sound = new AudioBuffer({ length: 44100 * 4, numberOfChannels: 1, sampleRate: 44100 });
    // Loud for half a second, long silence, then quiet from three seconds on.
    sound.getChannelData(0).forEach((_, i, data) => { data[i] = i < 22050 ? 0.5 : i < 44100 * 3 ? 0 : 0.1; });
    audio.put('packed', encodeWav(sound, 16));
    await audio.duration('packed');
    expect(audio.clip('packed')!.channels[0]).toBeInstanceOf(Int16Array);
    expect(audio.clip('packed')!.segments).toHaveLength(2);
    const ui = panel({}, [{ ...newPad(36, 'packed', 'Late'), normalised: true, offset: 3, length: 0.5 }]);
    const pop = ui.get('Slice across pads');
    fire(pop, 'onToggle', { newState: 'open' });
    fire(pop.children.at(-1)!, 'onClick');
    expect(pads()[0]!.gain).toBeCloseTo(8, 1);
  });
  test('Save as my kit needs a sound to save', () => {
    const ui = panel({}, []);
    expect(attribute(ui.get('Save as my kit'), 'disabled')).toBe(true);
    ui.close();
    expect(attribute(panel().get('Save as my kit'), 'disabled')).toBe(false);
  });
});

test('kits are chosen in the list of sounds; deleting one of my own asks first', async () => {
  const { db } = await import('../src/ui/session.ts');
  const { SoundTab } = await import('../src/ui/dock/SoundTab.tsx');
  const { DialogHost } = await import('../src/ui/dialogs/ask.tsx');
  const { starterKits } = await import('../src/ui/dock/starterKits.ts');
  let mine = [{ id: 'k', name: 'Mine', params: {}, pads: [newPad(36, 'a', 'Kick')], sounds: [] }];
  Object.assign(db, { kits: async () => mine, deleteKit: async (id: string) => { mine = mine.filter((k) => k.id !== id); } });
  open(newTrack('instrument', 'Keys'));
  const [ui, dialog] = [live((t) => SoundTab({ track: t })), show(DialogHost, {})];
  await settle();
  for (const k of starterKits) expect(ui.text()).toContain(k.style);
  fire(ui.get('Mine'), 'onClick');
  expect(track().instrument).toEqual({ id: 'sampler', params: {}, pads: mine[0]!.pads });
  expect(ui.find('Rename Mine')).toBeDefined();
  fire(ui.get('Delete Mine'), 'onClick');
  expect([mine.length, dialog.text().includes('Songs that use it keep their pads and sounds')]).toEqual([1, true]);
  fire(dialog.all('button').at(-1)!, 'onClick');
  await settle();
  expect([mine.length, ui.find('Delete Mine')]).toEqual([0, undefined]);
  expect(track().instrument!.pads).toHaveLength(1);
});

describe('step grid', () => {
  const grid = (i = () => 0) => live((t) => StepGrid({ track: t, clip: t.regions[i()] as MidiRegion, onRoll() {} } as never));
  test('a spare drum pattern only enters the song when placed, and undo keeps the spare', () => {
    const spare = { name: 'BandLab pattern 2', notes: [note(0, 36)], duration: 2 };
    open({ ...kit(newMidiRegion(0, 2, [])), sparePatterns: [spare] });
    const ui = grid();
    expect(track().regions).toHaveLength(1);
    fire(ui.get('+ BandLab pattern 2'), 'onClick');
    expect(clip(1)).toMatchObject(spare);
    expect(clip(1).start).toBeGreaterThanOrEqual(2);
    studio().undo();
    expect(track().regions).toHaveLength(1);
    expect(track().sparePatterns).toEqual([spare]);
  });
  const fill = (ui: ReturnType<typeof show>) => {
    fire(ui.get(/^Fill or clear Kick/), 'onClick');
    now.menu.find((m) => m.label === 'Every beat')!.run();
    refresh();
  };
  test('a row menu uses the level, the link and the clip of now', () => {
    let at = 0;
    kit(newMidiRegion(0, 2, []), newMidiRegion(2, 2, []), newMidiRegion(4, 2, [note(0, 38)]));
    const ui = grid(() => at);
    fire(ui.get('Loud'), 'onClick');
    fire(ui.get(/^Change all 2 clips/), 'onClick');
    fill(ui);
    expect(clip(0).notes.map((n) => n.velocity)).toEqual([1, 1, 1, 1]);
    expect(clip(1).notes).toHaveLength(0);
    at = 2;
    ui.set({});
    studio().edit('Clear', (p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r, i) => (i ? r : { ...r, notes: [] } as MidiRegion)) })) }));
    fill(ui);
    expect(clip(0).notes).toHaveLength(0);
    expect(clip(2).notes).toHaveLength(5);
  });
  test('there is always exactly one step to tab to, and keys act on it', () => {
    kit(newMidiRegion(0, 4, []));
    const ui = grid();
    fire(ui.get('Empty'), 'onClick');
    const stops = () => ui.all('[role=gridcell]').filter((el) => attribute(el, 'tabIndex') === 0);
    for (let i = 0; i < 20; i++) press(stops()[0]!, 'ArrowRight');
    press(stops().at(-1)!, 'ArrowDown');
    expect(stops()).toHaveLength(1);
    fire(ui.get('1 bar'), 'onClick');
    expect(stops()).toHaveLength(1);
    press(stops()[0]!, 'Enter');
    expect(clip().notes.map((n) => n.start)).toEqual([expect.closeTo(1.875)]);
  });
});

describe('piano roll tools', () => {
  const roll = () => {
    open({ ...newTrack('instrument', 'Keys'), instrument: { id: 'grand-piano', params: {} }, regions: [newMidiRegion(0, 2, [note(0, 60, 0.4), note(1, 64, 0.8)])] });
    const ui = live((t) => PianoRoll({ track: t, clip: t.regions[0] as MidiRegion } as never));
    useRoll.setState({ chosen: new Set(clip().notes), snap: '1/16' });
    refresh();
    return ui;
  };
  const levels = () => clip().notes.map((n) => +n.velocity.toFixed(3));
  const canvas = (ui: ReturnType<typeof show>) => ui.all('canvas')[0]!;

  test('arrows on the velocity step it, one undo each, and never reach the notes', () => {
    const ui = roll();
    ui.get('Velocity').focus();
    press(focused.el!, 'ArrowUp');
    press(focused.el!, 'ArrowUp');
    expect(levels()).toEqual([0.42, 0.42]);
    expect(clip().notes.map((n) => n.pitch)).toEqual([60, 64]);
    expect(studio().past).toHaveLength(2);
    studio().undo();
    expect(levels()).toEqual([0.41, 0.41]);
  });
  test('typing the value shown levels a mixed selection in one step; Enter returns to the notes', () => {
    const ui = roll();
    const field = ui.get('Velocity');
    field.focus();
    fire(field, 'onChange', { target: Object.assign(field, { value: '40' }) });
    press(field, 'Enter');
    expect(levels()).toEqual([0.4, 0.4]);
    expect(studio().past).toHaveLength(1);
    expect(focused.el).toBe(canvas(ui));
    // Nothing left to level.
    field.focus();
    fire(field, 'onChange', { target: Object.assign(field, { value: '40' }) });
    press(field, 'Enter');
    expect(studio().past).toHaveLength(1);
  });
  test('leaving the field by hand keeps the focus where it went', () => {
    const ui = roll();
    const field = ui.get('Velocity');
    field.focus();
    fire(field, 'onChange', { target: Object.assign(field, { value: '70' }) });
    ui.get('Grid').focus();
    expect(levels()).toEqual([0.7, 0.7]);
    expect(focused.el).toBe(ui.get('Grid'));
  });
  test('the grid menu returns to the notes after the mouse or Enter, not after an arrow', () => {
    const ui = roll();
    const select = ui.get('Grid');
    const choose = (value: string) => fire(select, 'onChange', { target: Object.assign(select, { value }) });
    select.focus();
    press(select, 'ArrowDown');
    choose('1/8');
    expect(focused.el).toBe(select);
    press(select, 'Enter');
    expect(focused.el).toBe(canvas(ui));
    select.focus();
    fire(select, 'onPointerDown');
    choose('1/4');
    expect(focused.el).toBe(canvas(ui));
    expect(useRoll.getState().snap).toBe('1/4');
  });
  test('commands on all notes leave a trimmed clip as long as it is', () => {
    const ui = roll();
    const [first] = clip().notes;
    studio().edit('Trim', (p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => ({ ...r, notes: [first!, note(5.03, 60)] } as MidiRegion)) })) }));
    useRoll.setState({ chosen: new Set() });
    refresh();
    for (const key of ['q', 'ArrowUp']) press(canvas(ui), key);
    expect(clip().duration).toBe(2);
  });
});

describe('a held pad', () => {
  const pads = () => { const t = kit(); return show(PadGrid, { track: t, pads: [{ pitch: 36, name: 'Kick' }, { pitch: 38, name: 'Snare' }] }); };
  test('ends when the focus leaves it, once', () => {
    const ui = pads();
    ui.get('Kick').focus();
    press(ui.get('Kick'), 'Enter');
    ui.get('Snare').focus();
    expect(now).toMatchObject({ on: [36], off: [36] });
    fire(ui.get('Kick'), 'onKeyUp', { key: 'Enter' });
    onWindow('blur');
    expect(now.off).toEqual([36]);
  });
  test('ends when the window loses the focus, also when held with the mouse', () => {
    const ui = pads();
    fire(ui.get('Kick'), 'onPointerDown');
    onWindow('blur');
    expect(now.off).toEqual([36]);
  });
  test('ends when the panel goes away', () => {
    const ui = pads();
    press(ui.get('Kick'), ' ');
    ui.close();
    expect(now.off).toEqual([36]);
  });
  test('letting go of a key ends only its own pad', () => {
    const ui = pads();
    press(ui.get('Kick'), 'Enter');
    fire(ui.get('Snare'), 'onPointerDown');
    fire(ui.get('Kick'), 'onKeyUp', { key: 'Enter' });
    expect(now.off).toEqual([36]);
    onWindow('pointerup');
    expect(now.off).toEqual([36, 38]);
  });
});

test('pictures and their keys follow automation at the playhead', () => {
  const effect = toEffect({ type: 'three-band-eq', params: { midGain: 0 } });
  const key = lane.effect(effect.id, 'midGain');
  expect(effectById('three-band-eq')).toBeDefined();
  open({ ...newTrack('audio', 'Voice'), effects: [effect], automation: { [key]: [{ time: 0, value: 0 }, { time: 4, value: 8 }] } });
  now.position = 2;
  const ui = live((t) => EffectCard({ track: t, effect: t.effects[0]!, index: 0, onGrab() {} } as never));
  expect(attribute(ui.get('Mid'), 'aria-valuenow')).toBeCloseTo(4);
  press(ui.get('Mid'), 'ArrowUp');
  press(ui.get('Mid'), 'ArrowUp');
  expect(track().automation[key]!.find((pt) => pt.time === 2)!.value).toBeCloseTo(5);
});
