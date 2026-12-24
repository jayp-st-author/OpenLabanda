/** Every dock panel drawn once without a browser: nothing crashes, and every control has a name and a value to read out. */
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { createElement as h } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Effect, Note, Track } from '../src/model/types.ts';
import { newAudioRegion, newMidiRegion, newTrack } from '../src/model/ops.ts';
import { effects } from '../src/effects/registry.ts';
import { instruments } from '../src/instruments/registry.ts';
import { toEffect } from '../src/ui/dock/chain.ts';
import { newPad } from '../src/ui/dock/padEdits.ts';

// No sound card is needed or touched.
const Real = globalThis.AudioContext;
vi.stubGlobal('AudioContext', class extends Real { constructor(o?: AudioContextOptions) { super({ ...o, sinkId: { type: 'none' } } as AudioContextOptions); } });
// Panels behind buttons are drawn open, so what is in them is checked too.
vi.mock('../src/ui/dock/shared.tsx', async (load) => ({
  ...await load<object>(),
  Pop: ({ label, children }: { label: string; children: ReactNode | ((close: () => void) => ReactNode) }) => (
    h('div', { role: 'dialog', 'aria-label': label }, typeof children === 'function' ? children(() => {}) : children)
  ),
}));

let ui: Record<'Dock' | 'PianoRoll' | 'StepGrid' | 'AudioClip' | 'SoundTab' | 'EffectsTab', (props: never) => ReactNode>;
beforeAll(async () => {
  const [a, b, c, d, e, f] = await Promise.all([
    import('../src/ui/dock/Dock.tsx'), import('../src/ui/dock/PianoRoll.tsx'), import('../src/ui/dock/StepGrid.tsx'),
    import('../src/ui/dock/AudioClip.tsx'), import('../src/ui/dock/SoundTab.tsx'), import('../src/ui/dock/EffectsTab.tsx'),
  ]);
  ui = { ...a, ...b, ...c, ...d, ...e, ...f } as never;
});
const show = (what: keyof typeof ui, props: object): string => {
  const html = renderToStaticMarkup(h(ui[what] as never, props as never) as ReactElement);
  for (const [, attributes, inside] of html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)) {
    expect(/aria-label="[^"]+"/.test(attributes!) || inside!.replace(/<[^>]*>/g, '').trim() !== '', `a button without a name: ${attributes}`).toBe(true);
  }
  for (const [tag] of html.matchAll(/<\w+[^>]*role="slider"[^>]*>/g)) expect(tag).toMatch(/aria-label="[^"]+".*aria-valuetext="[^"]+"/s);
  for (const [tag] of html.matchAll(/<(?:input|select)[^>]*>/g)) expect(tag, 'a field without a name').toMatch(/aria-label="[^"]+"|hidden/);
  expect(html).not.toMatch(/NaN|undefined|\[object/);
  return html;
};

const note = (start: number, pitch: number, velocity = 0.8): Note => ({ start, pitch, duration: 0.125, velocity });
const withInstrument = (kind: Track['kind'], id: string, more: object = {}): Track => ({ ...newTrack(kind, 'Track'), instrument: { id, params: {}, ...more } });

test('nothing selected', () => {
  for (const tab of ['clip', 'sound', 'effects']) expect(show('Dock', { tab, onTab: () => {} })).toMatch(/Select a (clip|track)/);
});

test('piano roll', () => {
  const clip = newMidiRegion(0, 2, [note(0, 60), note(0.5, 64)]);
  const html = show('PianoRoll', { track: { ...withInstrument('instrument', 'grand-piano'), regions: [clip] }, clip });
  for (const name of ['Quantize', 'Legato', 'Humanize', 'Octave up', 'Randomise', 'Arpeggiate', 'Lock to scale', 'Draw notes', '2 notes in this clip']) expect(html).toContain(name);
});

test('step grid shows steps and hits between them', () => {
  const clip = newMidiRegion(0, 2, [note(0, 36), note(0.29, 36), note(1, 38, 0.4)]);
  const html = show('StepGrid', { track: { ...withInstrument('drums', 'studio-kit'), regions: [clip] }, clip, onRoll: () => {} });
  const pads = instruments.find((i) => i.id === 'studio-kit')!.pads!.length;
  expect(html.match(/role="gridcell"/g)).toHaveLength(pads * 16);
  expect(html.match(/aria-selected="true"/g)).toHaveLength(2);
  expect(html).toContain('Off the grid, level 80 %');
  expect(html).toContain('1 hit off the grid');
  expect(html).toContain('Pattern A, 1 clip');
  expect(html).toContain('Start pattern B');
});

test('audio clip', () => {
  const clip = { ...newAudioRegion('a', 0, 2, 'Take'), pitchShift: 1.5, fadeIn: 0.2 };
  const html = show('AudioClip', { track: { ...newTrack('audio', 'Voice'), regions: [clip] }, clip });
  for (const name of ['Start', 'End', 'Fade in', 'Fade out', 'Keep pitch', 'Reverse', 'Normalise', 'Reset', '+2 st', '-50 ct']) expect(html).toContain(name);
});

describe('sound', () => {
  test.each(instruments.map((i) => [i.id, i.pads || i.id === 'sampler' ? 'drums' : 'instrument'] as const))('%s', (id, kind) => {
    const html = show('SoundTab', { track: withInstrument(kind, id, { importedName: 'Deluxe Keys', pads: id === 'sampler' ? [newPad(36, 'a', 'Kick')] : undefined }) });
    expect(html).toContain('Stands in for “Deluxe Keys” from BandLab');
  });
  test('vocal tuning', () => {
    const html = show('SoundTab', { track: newTrack('audio', 'Voice') });
    expect(html).toContain('Use the song');
    expect(html).toContain('Notes to tune to');
  });
});

describe('effects', () => {
  const chain = (list: Effect[]) => show('EffectsTab', { track: { ...newTrack('audio', 'Voice'), effects: list } });
  test.each(effects.map((e) => [e.id, e] as const))('%s', (id, def) => expect(chain([toEffect({ type: id, params: {} })])).toContain(def.name.replace('&', '&amp;')));
  test('one we do not have', () => {
    const html = chain([{ id: 'x', type: 'bandlab:superFuzz', bypass: false, params: { a: 1 } }]);
    expect(html).toContain('Super Fuzz');
    expect(html).toContain('Not available yet: sound passes through');
  });
  test('browser and presets', () => {
    const html = chain([]);
    for (const e of effects) expect(html).toContain(e.about.replaceAll("'", '&#x27;').replaceAll('&n', '&n'));
    expect(html).toContain('Save this chain');
  });
});
