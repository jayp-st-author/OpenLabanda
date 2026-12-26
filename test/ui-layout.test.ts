/** The arrangement of the studio: the name field, folded tracks, the bar at the bottom, and clips you can read. */
import { afterEach, describe, expect, it } from 'vitest';
import { attribute, closeAll, fire, press, refresh, show } from './dock-kit.ts';
import { newProject, newTrack, TRACK_COLORS } from '../src/model/ops.ts';
import type { TrackKind } from '../src/model/types.ts';
import { useStudio } from '../src/model/store.ts';
import { presetOf, presets } from '../src/ui/dock/presets.ts';
import { toEffect } from '../src/ui/dock/chain.ts';

Object.assign(globalThis, { location: { origin: '', pathname: '' } });
const { SongName } = await import('../src/ui/TopBar.tsx');
const { BottomBar, DockFrame } = await import('../src/ui/DockFrame.tsx');
const { Pop } = await import('../src/ui/dock/shared.tsx');
const { TrackHeads } = await import('../src/ui/TrackHeads.tsx');
const { foldedOf, useView } = await import('../src/ui/view.ts');
const { FOLDED_HEIGHT, GAP } = await import('../src/ui/timeline/layout.ts');
const { viewRows } = await import('../src/ui/timeline/Timeline.tsx');
const { clipColors } = await import('../src/ui/timeline/paint.ts');

const studio = () => useStudio.getState();
const open = (...kinds: TrackKind[]) => studio().open({ ...newProject('Before'), id: 'song', tracks: kinds.map((k) => ({ ...newTrack(k, k), id: k })) });
afterEach(() => { closeAll(); useView.setState({ size: 'wide', dockOpen: false, dockTab: 'clip', folded: new Set() }); });

describe('the song name', () => {
  const type = (text: string, key: string) => {
    const ui = show(SongName, {});
    const field = ui.get('Song name');
    field.focus();
    fire(field, 'onChange', { target: { value: text } });
    press(ui.get('Song name'), key);
    refresh();
    return attribute(ui.get('Song name'), 'value');
  };
  it('keeps a new name with Enter, as one undo step', () => {
    open();
    expect(type('  After ', 'Enter')).toBe('After');
    expect(studio().past.map((p) => p.label)).toEqual(['Rename song']);
    studio().undo();
    expect(studio().project.name).toBe('Before');
  });
  it('brings the old one back with Escape, and never leaves it empty', () => {
    open();
    expect(type('After', 'Escape')).toBe('Before');
    expect(type('  ', 'Enter')).toBe('Before');
    expect(studio().past).toEqual([]);
  });
});

it('folds a track to one line with a lower lane, remembers it, and changes nothing in the song', () => {
  open('audio', 'drums');
  const ui = show(TrackHeads, {});
  ui.get('Volume of audio');
  fire(ui.get('Fold audio'), 'onClick');
  refresh();
  expect(ui.find('Volume of audio')).toBeUndefined();
  ui.get('Volume of drums');
  expect(viewRows(studio().project, useView.getState()).map((r) => r.height)).toEqual([FOLDED_HEIGHT + GAP, 72 + GAP]);
  expect(foldedOf('song')).toEqual(new Set(['audio']));
  expect(foldedOf('another')).toEqual(new Set());
  expect(studio().past).toEqual([]);
  fire(ui.get('Unfold audio'), 'onClick');
  expect(foldedOf('song')).toEqual(new Set());
});

it('names the preset a track still has, until a setting is changed', () => {
  const { name, effects: chain } = presets[0]!;
  const effects = chain.map(toEffect);
  expect(presetOf(effects, [])).toBe(name);
  const [first, ...rest] = effects;
  expect(presetOf([{ ...first!, bypass: true }, ...rest], [])).toBeUndefined();
  open('audio');
  const ui = show(TrackHeads, {});
  expect(ui.get('Add effects (FX) to audio').words).toBe('+ FX');
  studio().edit('Add effects', (p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, effects })) }));
  refresh();
  expect(ui.get(/^Effects of audio/).words).toBe(name);
});

it('puts a panel in its place again when it grows', () => {
  const kept = globalThis.ResizeObserver;
  let grown = () => {};
  globalThis.ResizeObserver = class { constructor(changed: () => void) { grown = changed; } observe() {} disconnect() {} } as never;
  Object.assign(globalThis, { innerWidth: 1000, innerHeight: 600 });
  try {
    const ui = show(Pop, { label: 'More', children: 'x' });
    const panel = ui.all('[role="dialog"]')[0]!;
    fire(panel, 'onToggle', { newState: 'open' });
    refresh();
    grown();
    expect(panel.style.top).toBe('204px');
    panel.offsetHeight = 500;
    grown();
    expect(panel.style.top).toBe('4px');
  } finally { globalThis.ResizeObserver = kept; }
});

describe('the bar at the bottom', () => {
  it('names the panels after the kind of the selected track', () => {
    open('audio', 'instrument', 'drums');
    const ui = show(BottomBar, {});
    const tabs = () => ui.all('[role="tab"]').map((t) => t.words);
    for (const [kind, first] of [['audio', 'Tuning'], ['instrument', 'Instrument'], ['drums', 'Drum kit']] as const) {
      studio().selectTrack(kind);
      refresh();
      expect(tabs()).toEqual([first, 'Effects', 'Editor', 'Mixer']);
    }
  });
  it('dims the panels of a track while none is selected, and still reaches the mixer', () => {
    open();
    const ui = show(BottomBar, {});
    expect(ui.all('[role="tab"]').map((t) => !!attribute(t, 'disabled'))).toEqual([true, true, true, false]);
    expect(attribute(ui.get('Mixer'), 'tabIndex')).toBe(0);
  });
  it('has a button for the sounds, which shows whether they are open', () => {
    const bar = show(BottomBar, {});
    const pressed = () => attribute(bar.get('Sounds'), 'aria-pressed');
    const seen = [pressed()];
    for (let i = 0; i < 2; i++) { fire(bar.get('Sounds'), 'onClick'); refresh(); seen.push(pressed()); }
    expect(seen).toEqual([false, true, false]);
  });
  it('has a button for the Looper, which takes turns with the panels', () => {
    open('audio');
    studio().selectTrack('audio');
    const bar = show(BottomBar, {});
    const pressed = () => attribute(bar.get('Looper'), 'aria-pressed');
    const seen = [pressed()];
    for (const name of ['Looper', 'Tuning', 'Looper', 'Looper']) { fire(bar.get(name), 'onClick'); refresh(); seen.push(pressed()); }
    expect(seen).toEqual([false, true, false, true, false]);
  });
  it('opens a panel above itself, and closes it with a second press', () => {
    open('audio');
    studio().selectTrack('audio');
    const bar = show(BottomBar, {});
    const dock = show(DockFrame, {});
    expect(dock.find('Close the dock')).toBeUndefined();
    fire(bar.get('Tuning'), 'onClick');
    refresh();
    // The input stands on the left of a voice's tuning, and its volume on the right.
    for (const name of ['Input level', 'Volume of audio', 'Pan of audio', 'Close the dock']) dock.get(name);
    press(bar.get('Tuning'), 'ArrowRight');
    refresh();
    expect(attribute(bar.get('Effects'), 'aria-selected')).toBe(true);
    expect(dock.find('Input level')).toBeUndefined();
    fire(bar.get('Effects'), 'onClick');
    refresh();
    expect(dock.find('Close the dock')).toBeUndefined();
  });
});

it('keeps the name of a clip readable on every colour a track can have', () => {
  const light = (color: string) => {
    const parts = /^#/.test(color) ? [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) : color.match(/[\d.]+/g)!.map(Number);
    const [r, g, b] = parts.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  for (const color of [...TRACK_COLORS, '#ffffff']) {
    for (const muted of [false, true]) for (const selected of [false, true]) {
      expect((light('#f3eadb') + 0.05) / (light(clipColors(color, muted, selected).strip) + 0.05), `${color} ${muted} ${selected}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});
