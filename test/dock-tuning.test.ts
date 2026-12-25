/** The vocal tuning panel in use, and finding presets among many. */
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { attribute, closeAll, fire, refresh, show } from './dock-kit.ts';
import { characters } from '../src/effects/characters.ts';
import { newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { AutoPitch } from '../src/model/types.ts';
import { audio as buffer } from './engine-kit.ts';
import { sing } from './pitch-kit.ts';
import { plain } from './tuning-kit.ts';

// Panels behind buttons are drawn open.
vi.mock('../src/ui/dock/shared.tsx', async (load) => ({
  ...await load<object>(), Pop: ({ children }: { children: unknown }) => (typeof children === 'function' ? children(() => {}) : children),
}));
const { audio } = await import('../src/ui/session.ts');
const { VocalTuning } = await import('../src/ui/dock/VocalTuning.tsx');
const { PresetPop } = await import('../src/ui/dock/PresetPop.tsx');
const { presets } = await import('../src/ui/dock/presets.ts');

const studio = () => useStudio.getState();
const track = () => studio().project.tracks[0]!;
const tuning = () => track().autoPitch;
/** A tune in A minor: it dwells on A, C and E and comes home. A little out of tune, with vibrato. */
const TUNE = [57, 60, 64, 62, 60, 59, 57, 64, 65, 64, 60, 62, 59, 57];

beforeAll(() => {
  audio.put('tune', buffer(sing(TUNE.map((pitch, i) => ({ for: [0, 4, 8].includes(i) ? 0.4 : i === 13 ? 1 : 0.3, pitch: pitch + (i % 3 - 1) * 0.15 })), { vibrato: 0.3 })));
  audio.put('nothing', buffer(new Float32Array(44100)));
});
afterEach(closeAll);
const open = (autoPitch: AutoPitch | null = null, asset = 'tune') => {
  studio().open({ ...newProject(), tracks: [{ ...newTrack('audio', 'Voice'), autoPitch, regions: [{ ...newAudioRegion(asset, 0, asset === 'tune' ? 5 : 1, 'Take') }] }] });
  return show(() => VocalTuning({ track: useStudio((s) => s.project.tracks[0])! }), {});
};

test('a character is one undo step, keeps the key, and None brings back what was there', () => {
  const mine = { ...plain, tonic: 7, strength: 0.4 };
  const ui = open(mine), first = characters.find((c) => c.group === 'Together')!;
  fire(ui.get('Together'), 'onClick');
  fire(ui.get(first.name), 'onClick');
  expect(tuning()).toMatchObject({ ...mine, ...first.settings, character: first.id });
  expect(attribute(ui.get(first.name), 'aria-pressed')).toBe(true);
  expect(ui.text()).toContain(first.about);
  expect(studio().past).toHaveLength(1);
  fire(ui.get('None'), 'onClick');
  expect(tuning()).toEqual(mine);
  studio().undo();
  studio().undo();
  expect(tuning()).toEqual(mine);
});

test('None gives back a voice and a way that were set by hand, also after a second character', () => {
  const mine: AutoPitch = { ...plain, way: 'gentle', vibrato: 0.4, voices: [{ interval: 4, level: 0.3, pan: 0.1 }], formant: 1 };
  const ui = open(mine);
  for (const name of ['First Take', 'Basement', 'None']) fire(ui.get(name), 'onClick');
  expect(tuning()).toEqual(mine);
  expect(studio().past).toHaveLength(3);
});

test('None does nothing when no character is chosen', () => {
  for (const mine of [{ ...plain, way: 'tight', octave: { up: true, level: 0.5 } } as AutoPitch, null]) {
    const ui = open(mine), before = studio().project;
    fire(ui.get('None'), 'onClick');
    expect(studio().project).toBe(before);
    closeAll();
  }
});

test('None takes the tuning away again where there was none', () => {
  const ui = open(null);
  fire(ui.get('Basement'), 'onClick');
  expect(tuning()).toMatchObject({ bypass: false, character: 'basement', before: null });
  fire(ui.get('None'), 'onClick');
  expect(tuning()).toBeNull();
});

test('None leaves tuning off that was off', () => {
  const mine = { ...plain, bypass: true }, ui = open(mine);
  fire(ui.get('Basement'), 'onClick');
  expect(tuning()!.bypass).toBe(false);
  fire(ui.get('None'), 'onClick');
  expect(tuning()).toEqual(mine);
});

test('harmonies without a key sound right away and look for the key by themselves, also when the panel closes', async () => {
  const ui = open(null);
  fire(ui.get('Together'), 'onClick');
  fire(ui.get('Upstairs'), 'onClick');
  expect(tuning()).toMatchObject({ character: 'upstairs', scale: { length: 12 } });
  expect(ui.text()).toContain('Listening');
  expect(ui.text()).toContain('Third above');
  closeAll();
  await vi.waitFor(() => expect(tuning()).toMatchObject({ character: 'upstairs', tonic: 9, scale: [0, 2, 3, 5, 7, 8, 10], before: null }), 10_000);
  expect(studio().past).toHaveLength(2);
});

test('it does not listen by itself with a key, and changes nothing when the harmonies are gone or no key is found', async () => {
  const start = (autoPitch: AutoPitch | null, key: string | null, asset = 'tune') => {
    const ui = open(autoPitch, asset);
    if (key) { studio().edit('Key', (p) => ({ ...p, key })); refresh(); }
    fire(ui.get('Together'), 'onClick');
    fire(ui.get('Upstairs'), 'onClick');
    return ui;
  };
  expect(start(plain, null).text()).not.toContain('Listening');
  closeAll();
  expect(start(null, 'D').text()).not.toContain('Listening');
  expect(tuning()).toMatchObject({ tonic: 2, scale: plain.scale });
  closeAll();
  const gone = start(null, null);
  fire(gone.get('None'), 'onClick');
  await vi.waitFor(() => { refresh(); expect(gone.text()).not.toContain('Listening'); }, 10_000);
  expect(tuning()).toBeNull();
  closeAll();
  const nothing = start(null, null, 'nothing');
  await vi.waitFor(() => { refresh(); expect(nothing.text()).toContain('No key was found'); }, 10_000);
  expect(tuning()!.scale).toHaveLength(12);
  expect(studio().past).toHaveLength(1);
});

test('ways of tuning say what they do, and harmonies come and go', () => {
  const ui = open(plain);
  fire(ui.get('Gentle'), 'onClick');
  expect(tuning()!.way).toBe('gentle');
  expect(ui.text()).toContain('leaves slides');
  const choose = (name: string, value: string) => { fire(ui.get(name), 'onChange', { target: { value, matches: () => false, blur() {} }, currentTarget: { value } }); };
  expect(ui.find('Voice 2')).toBeUndefined();
  choose('Voice 1', '2');
  expect(tuning()!.voices).toEqual([{ interval: 2, level: 0.5, pan: -0.5 }]);
  choose('Voice 2', '-2');
  expect(tuning()!.voices).toHaveLength(2);
  expect(ui.find('Side 2')).toBeDefined();
  choose('Voice 1', 'off');
  choose('Voice 1', 'off');
  expect(tuning()).toEqual({ ...plain, way: 'gentle' });
});

test('finding the key sets key and scale in one step and says what it is', async () => {
  const ui = open(null);
  fire(ui.get('Find the key'), 'onClick');
  await vi.waitFor(() => { refresh(); expect(ui.text()).toMatch(/A minor/); }, 10_000);
  expect(tuning()).toMatchObject({ tonic: 9, scale: [0, 2, 3, 5, 7, 8, 10] });
  expect(studio().past).toHaveLength(1);
});

test('without anything sung it says so and changes nothing', async () => {
  const ui = open(plain, 'nothing');
  fire(ui.get('Find the key'), 'onClick');
  await vi.waitFor(() => { refresh(); expect(ui.text()).toContain('No key was found'); });
  expect(tuning()).toEqual(plain);
});

test('presets are grouped, and a search goes through all of them', () => {
  open();
  const ui = show(() => PresetPop({ track: useStudio((s) => s.project.tracks[0])! }), {});
  for (const title of ['Lead', 'Rap', 'Spoken word']) expect(ui.find(title)).toBeDefined();
  expect(ui.find('Heavy Wall')).toBeUndefined();
  const search = (value: string) => fire(ui.get('Search presets'), 'onChange', { target: { value } });
  search('wall heavy');
  expect(ui.text()).toContain('Guitar, Heavy');
  search('spring reverb jangle surf');
  expect(ui.text()).toContain('Nothing matches');
  search('heavy wall');
  fire(ui.all('[type=button]').find((b) => b.querySelectorAll('[type]').length <= 1 && b.fiber.kids.length === 2)!, 'onClick');
  expect(track().effects.map((e) => e.type)).toEqual(presets.find((p) => p.name === 'Heavy Wall')!.effects.map((e) => e.type));
  search('');
  expect(ui.find('Rap')).toBeDefined();
});
