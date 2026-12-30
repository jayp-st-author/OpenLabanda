/** The timeline under a finger, and controls under the keyboard: real components, with a stand-in page. */
import { createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, fire, closeAll, press, refresh, show } from './dock-kit.ts';
import { addRegion, addTrack, newAudioRegion, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';

Object.assign(document, { fonts: { ready: Promise.resolve() } });
const { Timeline, viewRows } = await import('../src/ui/timeline/Timeline.tsx');
const { TrackHeads } = await import('../src/ui/TrackHeads.tsx');
const { Fader } = await import('../src/ui/controls.tsx');
const { Dock: uiDock } = await import('../src/ui/dock/Dock.tsx');
const { audio, useView, transport } = await import('../src/ui/session.ts');
const { newPad } = await import('../src/ui/dock/padEdits.ts');
const { NAME_HEIGHT } = await import('../src/ui/timeline/layout.ts');
const { laneY } = await import('../src/ui/timeline/paint.ts');
const { showBus, useFxBus } = await import('../src/ui/dock/fxBus.ts');

const studio = () => useStudio.getState();
const start = () => studio().project.tracks[0]!.regions[0]!.start;
const chosen = () => studio().selection.regionIds.size;

beforeEach(() => {
  let p = newProject('Song');
  p = addTrack(addTrack(p, newTrack('audio', 'Vocals')), newTrack('audio', 'Guitar'));
  p = addRegion(p, p.tracks[0]!.id, newAudioRegion('a', 1, 4, 'Verse'));
  studio().open(p);
  useView.setState({ size: 'phone', pps: 100, scrollX: 0, scrollY: 0, snap: '1/4', snapOn: true, automation: false, rowScale: 1, choosing: false, velocityLane: false });
  transport.seek(0);
});
afterEach(closeAll);

it('keeps the clip stop separate and shares the other stop across tabs and orientations', async () => {
  const { DockFrame } = await import('../src/ui/DockFrame.tsx');
  useView.setState({ dockOpen: true, dockTab: 'clip', side: false, clipFull: false, panelFull: false });
  const page = show(DockFrame, {});
  const height = () => page.get('Panel height');
  expect(attribute(height(), 'aria-valuetext')).toBe('Half');
  fire(height(), 'onClick');
  expect(attribute(height(), 'aria-valuetext')).toBe('Full');
  fire(page.get('Track'), 'onClick');
  expect(attribute(height(), 'aria-valuetext')).toBe('Half');
  press(height(), 'ArrowUp');
  useView.setState({ side: true, dockTab: 'sound' });
  refresh();
  const width = page.get('Panel width');
  expect(attribute(width, 'aria-valuetext')).toBe('Full');
  fire(width, 'onPointerDown', touch(100));
  fire(width, 'onPointerUp', touch(200));
  fire(width, 'onClick', { detail: 1 });
  expect(attribute(width, 'aria-valuetext')).toBe('Half');
  press(width, 'ArrowRight');
  expect(useView.getState().dockOpen).toBe(false);
  expect(useView.getState().clipFull).toBe(true);
  useView.setState({ side: false, clipFull: false });
});

it('mutes and solos from the name row without opening a panel', async () => {
  const { Lanes } = await import('../src/ui/phone/Lanes.tsx');
  const page = show(Lanes, {});
  for (const label of ['Mute Guitar', 'Solo Guitar']) {
    fire(page.get(label), 'onClick');
    expect(attribute(page.get(label), 'aria-pressed')).toBe(true);
  }
  expect(useView.getState().dockOpen).toBe(false);
  fire(page.get(/Guitar.*Open the track/), 'onClick');
  expect(useView.getState()).toMatchObject({ dockTab: 'track', dockOpen: true });
  expect(studio().selection.trackId).toBe(studio().project.tracks[1]!.id);
});

const canvas = () => show(Timeline, {}).all('canvas')[1]!;
const touch = (x: number, y = NAME_HEIGHT + 45, more = {}) => ({ pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, ...more });

it('scrolls over a clip without choosing or moving it, however often', () => {
  const el = canvas();
  for (let i = 0; i < 3; i++) {
    fire(el, 'onPointerDown', touch(300));
    fire(el, 'onPointerMove', touch(280));
    fire(el, 'onPointerCancel', touch(260));
  }
  expect([chosen(), start(), studio().past.length]).toEqual([0, 1, 0]);
});
it('a tap chooses the clip and puts the playhead there; then the same finger moves it', () => {
  const el = canvas();
  fire(el, 'onPointerDown', touch(302));
  fire(el, 'onPointerUp', touch(304));
  expect([chosen(), transport.position()]).toEqual([1, 3]);
  fire(el, 'onPointerDown', touch(300));
  fire(el, 'onPointerMove', touch(305));
  expect(start()).toBe(1);
  fire(el, 'onPointerMove', touch(400));
  fire(el, 'onPointerUp', touch(400));
  expect([start(), studio().past.length, transport.position()]).toEqual([2, 1, 3]);
});
it('a second finger takes back what the first began', () => {
  const el = canvas();
  studio().selectRegions([studio().project.tracks[0]!.regions[0]!.id]);
  fire(el, 'onPointerDown', touch(300));
  fire(el, 'onPointerMove', touch(400));
  expect(start()).toBe(2);
  fire(el, 'onPointerDown', touch(200, 60, { isPrimary: false, pointerId: 2 }));
  fire(el, 'onPointerUp', touch(400));
  expect([start(), transport.position()]).toEqual([1, 0]);
});
it('a long press opens the menu, and letting go is not a tap', () => {
  const el = canvas();
  fire(el, 'onPointerDown', touch(300));
  fire(el, 'onContextMenu', touch(300));
  fire(el, 'onPointerUp', touch(300));
  expect([chosen(), transport.position()]).toEqual([1, 0]);
});

describe('choosing several clips', () => {
  const startChoosing = async () => {
    const { ClipBar } = await import('../src/ui/phone/ClipBar.tsx');
    const { clipMenu } = await import('../src/ui/timeline/menus.ts');
    const clip = studio().project.tracks[0]!.regions[0]!;
    studio().selectRegions([clip.id]);
    const bar = show(ClipBar, {});
    const item = clipMenu(clip, 1).find((i) => typeof i === 'object' && 'label' in i && i.label === 'Choose several');
    expect(item && typeof item === 'object' && 'label' in item && item.label).toBe('Choose several');
    if (item && typeof item === 'object' && 'label' in item) item.run();
    refresh();
    return bar;
  };

  it('adds and removes clips with taps, moves them together and keeps the selection actions', async () => {
    const p = addRegion(studio().project, studio().project.tracks[0]!.id, newAudioRegion('a', 6, 2, 'Chorus'));
    studio().open(p);
    const bar = await startChoosing();
    const el = canvas();
    expect(bar.text()).toContain('1 clip chosen');
    for (const name of ['Merge', 'Duplicate', 'Copy', 'Delete', 'Done']) expect(bar.get(name)).toBeDefined();
    expect(attribute(bar.get('Merge'), 'disabled')).toBe(true);

    fire(el, 'onPointerDown', touch(650));
    fire(el, 'onPointerUp', touch(650));
    expect([...studio().selection.regionIds]).toHaveLength(2);
    expect(attribute(bar.get('Merge'), 'disabled')).toBe(false);
    fire(el, 'onPointerDown', touch(650));
    fire(el, 'onPointerUp', touch(650));
    expect([...studio().selection.regionIds]).toHaveLength(1);
    fire(el, 'onPointerDown', touch(650));
    fire(el, 'onPointerUp', touch(650));

    const before = studio().project;
    fire(el, 'onPointerDown', touch(300));
    fire(el, 'onPointerMove', touch(400));
    fire(el, 'onPointerUp', touch(400));
    expect(studio().project.tracks[0]!.regions.map((r) => r.start)).toEqual([2, 7]);
    expect(studio().past.map((s) => s.label)).toEqual(['Move clip']);
    studio().undo();
    expect(studio().project).toBe(before);
    fire(bar.get('Done'), 'onClick');
    expect(useView.getState().choosing).toBe(false);
  });

  it('ends on Escape or a tap on empty timeline', async () => {
    await startChoosing();
    const el = canvas();
    const escape = new Event('keydown', { cancelable: true });
    Object.assign(escape, { key: 'Escape' });
    window.dispatchEvent(escape);
    refresh();
    expect(useView.getState().choosing).toBe(false);

    useView.setState({ choosing: true });
    fire(el, 'onPointerDown', touch(50));
    fire(el, 'onPointerUp', touch(50));
    expect(useView.getState().choosing).toBe(false);
  });
});

describe('automation under a finger', () => {
  const lane = () => {
    useView.setState({ automation: true });
    return viewRows(studio().project, useView.getState())[0] as Extract<ReturnType<typeof viewRows>[number], { type: 'track' }>;
  };
  const info = async () => (await import('../src/ui/lanes.ts')).shownLane(studio().project, studio().project.tracks[0]!, {});

  it('adds a point when the line is tapped, in one undoable step', async () => {
    const row = lane();
    const at = { x: 250, y: row.y + laneY(row, await info(), 1) };
    const el = canvas();
    fire(el, 'onPointerDown', touch(at.x, at.y));
    fire(el, 'onPointerUp', touch(at.x, at.y));
    expect(studio().project.tracks[0]!.automation.volume).toEqual([{ time: 2.5, value: 1 }]);
    expect(studio().past.map((s) => s.label)).toEqual(['Add point']);
    studio().undo();
    expect(studio().project.tracks[0]!.automation.volume).toBeUndefined();
  });

  it('drags a point from anywhere in its 44-pixel target and undoes in one step', async () => {
    const p = studio().project;
    studio().open({ ...p, tracks: p.tracks.map((t, i) => i ? t : { ...t, automation: { volume: [{ time: 2, value: 1 }] } }) });
    const row = lane();
    const y = row.y + laneY(row, await info(), 1);
    const el = canvas();
    fire(el, 'onPointerDown', touch(220, y));
    fire(el, 'onPointerMove', touch(320, y + 10));
    fire(el, 'onPointerUp', touch(320, y + 10));
    const [point] = studio().project.tracks[0]!.automation.volume!;
    expect(point!.time).toBe(3);
    expect(point!.value).toBeLessThan(1);
    expect(studio().past.map((s) => s.label)).toEqual(['Move point']);
    studio().undo();
    expect(studio().project.tracks[0]!.automation.volume).toEqual([{ time: 2, value: 1 }]);
  });

  it('opens a small menu with the value and Delete point when a point is tapped', async () => {
    const p = studio().project;
    studio().open({ ...p, tracks: p.tracks.map((t, i) => i ? t : { ...t, automation: { volume: [{ time: 2, value: 1 }] } }) });
    const row = lane();
    const y = row.y + laneY(row, await info(), 1);
    const { MenuHost } = await import('../src/ui/controls.tsx');
    const menu = show(MenuHost, {});
    const el = canvas();
    fire(el, 'onPointerDown', touch(220, y));
    fire(el, 'onPointerUp', touch(220, y));
    expect(menu.text()).toContain('0.0 dB');
    expect(studio().past).toHaveLength(0);
    fire(menu.get('Delete point'), 'onClick');
    expect(studio().project.tracks[0]!.automation.volume).toBeUndefined();
    expect(studio().past.map((s) => s.label)).toEqual(['Delete point']);
  });

  it('leaves a pan that starts away from the line to the browser', async () => {
    const row = lane();
    const y = row.y + laneY(row, await info(), 1);
    const el = canvas();
    const scroller = el.closest('[role="group"]')!;
    vi.stubGlobal('HTMLCanvasElement', el.constructor);
    try {
      const event = new Event('touchstart', { cancelable: true });
      Object.assign(event, { touches: [{ clientX: 250, clientY: y + 30 }] });
      scroller.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      fire(el, 'onPointerDown', touch(250, y + 30));
      fire(el, 'onPointerMove', touch(200, y + 30));
      fire(el, 'onPointerCancel', touch(200, y + 30));
      expect([studio().project.tracks[0]!.automation.volume, studio().past]).toEqual([undefined, []]);
    } finally { vi.unstubAllGlobals(); }
  });

  it('still zooms with two fingers', () => {
    const el = canvas();
    const scroller = el.closest('[role="group"]')!;
    const before = useView.getState().pps;
    const begin = new Event('touchstart', { cancelable: true });
    Object.assign(begin, { touches: [{ clientX: 100, clientY: 100 }, { clientX: 200, clientY: 100 }] });
    scroller.dispatchEvent(begin);
    const move = new Event('touchmove', { cancelable: true });
    Object.assign(move, { touches: [{ clientX: 50, clientY: 100 }, { clientX: 250, clientY: 100 }] });
    scroller.dispatchEvent(move);
    expect(useView.getState().pps).toBe(before * 2);
  });
});

it('offers the desktop stretch tool and every grid size in the phone controls', async () => {
  const { TransportBar } = await import('../src/ui/TopBar.tsx');
  const { SNAP_DIVISIONS } = await import('../src/ui/grid.ts');
  const shown = show(TransportBar, {});
  fire(shown.all('[role="dialog"]')[0]!, 'onToggle', { newState: 'open' });
  expect(shown.get('Close More controls')).toBeDefined();
  expect(shown.all('summary').map((el) => el.words)).toEqual(['Metronome: off', 'Grid: 1/4', 'View: automation off, follow on']);
  expect(shown.all('details').every((el) => !attribute(el, 'open'))).toBe(true);
  const grid = shown.get('Grid');
  expect(grid.children.map((option) => attribute(option, 'value'))).toEqual(SNAP_DIVISIONS.map((d) => d.value));
  grid.value = '1/16';
  fire(grid, 'onChange');
  expect(useView.getState().snap).toBe('1/16');
  expect(shown.get('Grid: 1/16')).toBeDefined();
  fire(shown.get('Stretch clips by their edges'), 'onClick');
  expect(useView.getState().tool).toBe('stretch');
  fire(shown.get('Stretch clips by their edges'), 'onClick');
  expect(useView.getState().tool).toBe('select');
});

it.each(['instrument', 'drums'] as const)('loops a clip with notes from the Clip tab on a %s track', (kind) => {
  const track = newTrack(kind, kind === 'drums' ? 'Beat' : 'Keys');
  const clip = newMidiRegion(0, 2, [{ start: 0, duration: 0.5, pitch: 60, velocity: 1 }], 'Riff');
  studio().open(addRegion(addTrack(studio().project, track), track.id, clip));
  studio().selectRegions([clip.id], track.id);
  const shown = show(uiDock, { tab: 'clip' as const, onTab: () => {} });
  expect(shown.find('Loop')).toBeUndefined();
  const more = shown.get('More');
  expect(attribute(more, 'popoverTarget')).toBeDefined();
  const tools = shown.all('[role="dialog"]').find((el) => attribute(el, 'id') === attribute(more, 'popoverTarget'))!;
  tools.hidePopover = () => fire(tools, 'onToggle', { newState: 'closed' });
  fire(tools, 'onToggle', { newState: 'open' });
  if (kind === 'instrument') {
    for (const label of ['Change', 'Chords', 'Arpeggiate', 'Scale', 'List view', 'Show only rows with notes', 'Zoom in', 'Zoom out', 'Velocities']) expect(shown.get(label)).toBeDefined();
    const panel = shown.get('List view');
    panel.hidePopover = () => fire(panel, 'onToggle', { newState: 'closed' });
    fire(panel, 'onToggle', { newState: 'open' });
    expect(panel.words).toContain('velocity 100 %');
    expect(fire(panel, 'onClick').stopped).toBe(true);
    expect(panel.words).not.toContain('velocity 100 %');
    fire(panel, 'onToggle', { newState: 'open' });
    window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
    refresh();
    expect(panel.words).not.toContain('velocity 100 %');
    expect(attribute(more, 'aria-expanded')).toBe(true);
    fire(shown.get('Velocities'), 'onClick');
    expect(useView.getState().velocityLane).toBe(true);
  }
  fire(shown.get('Loop'), 'onClick');
  let now = studio().project.tracks.at(-1)!.regions[0]!;
  expect(now).toMatchObject({ loopLength: 2, duration: 4 });
  fire(shown.get('Loop'), 'onClick');
  now = studio().project.tracks.at(-1)!.regions[0]!;
  expect(now).toMatchObject({ loopLength: 0, duration: 2 });
  expect(studio().past.map((s) => s.label)).toEqual(['Loop clip', 'Stop looping clip']);
  studio().undo();
  expect(studio().project.tracks.at(-1)!.regions[0]).toMatchObject({ loopLength: 2, duration: 4 });
});
it('leaves the mouse as it was: one press moves a clip', () => {
  useView.setState({ size: 'wide' });
  const el = canvas();
  fire(el, 'onPointerDown', { pointerType: 'mouse', clientX: 300, clientY: 40 });
  fire(el, 'onPointerMove', { pointerType: 'mouse', clientX: 400, clientY: 40 });
  fire(el, 'onPointerUp', { pointerType: 'mouse', clientX: 400, clientY: 40 });
  expect(start()).toBe(2);
});

describe('an audio clip dragged to an open sampler', () => {
  const mouse = (x: number, y: number) => ({ pointerType: 'mouse', clientX: x, clientY: y });
  const lit = new Set<string>();
  /** The sampler's panel begins 500 pixels down, and its pads 600 pixels down. */
  const pad = { dataset: { pad: '38' }, closest: () => pad as unknown, classList: { add: (c: string) => lit.add(c), remove: (c: string) => lit.delete(c) } };
  const between = { closest: () => null };
  let sampler = '';
  const pads = () => studio().project.tracks[2]!.instrument!.pads!.map((p) => [p.pitch, p.name]);
  beforeEach(() => {
    lit.clear();
    audio.put('a', new AudioBuffer({ length: 44100 * 6, numberOfChannels: 1, sampleRate: 44100 }));
    const p = addTrack(studio().project, { ...newTrack('drums', 'Pads'), instrument: { id: 'sampler', params: {}, pads: [newPad(36, 'a', 'Kick')] } });
    studio().open(p);
    sampler = p.tracks[2]!.id;
    useView.setState({ size: 'wide' });
    Object.assign(document, {
      querySelector: (s: string) => (s === '.dock-sampler' ? { dataset: { track: sampler }, contains: () => true } : null),
      elementFromPoint: (_: number, y: number) => (y > 600 ? pad : y > 500 ? between : null),
    });
    return () => Object.assign(document, { querySelector: () => null, elementFromPoint: () => null });
  });
  const drag = (...to: [number, number][]) => {
    const el = canvas();
    fire(el, 'onPointerDown', mouse(300, 40));
    for (const [x, y] of to) fire(el, 'onPointerMove', mouse(x, y));
    return el;
  };

  it('lands on the pad and stays where it was in the song, in one step', async () => {
    const el = drag([400, 40]);
    // The panel stays, although the clip's track is chosen now.
    expect([start(), useView.getState().heldDock]).toEqual([2, sampler]);
    fire(el, 'onPointerMove', mouse(400, 650));
    expect([start(), [...lit]]).toEqual([1, ['over']]);
    fire(el, 'onPointerUp', mouse(400, 650));
    expect([[...lit], useView.getState().heldDock, studio().selection.trackId]).toEqual([[], null, sampler]);
    await vi.waitFor(() => expect(pads()).toEqual([[36, 'Kick'], [38, 'Verse']]), 5000);
    expect([start(), studio().past.map((s) => s.label)]).toEqual([1, ['Put clip on pad']]);
  });
  it.each([['between the pads', 550, 'onPointerUp'], ['by the browser, over a pad', 650, 'onPointerCancel']])('changes nothing when it ends %s', (_, y, how) => {
    fire(drag([400, 40], [400, y]), how, mouse(400, y));
    expect([start(), pads(), studio().past.length, useView.getState().heldDock, lit.size]).toEqual([1, [[36, 'Kick']], 0, null, 0]);
  });
  it('moves in the song as ever when it comes back', () => {
    fire(drag([400, 650], [500, 40]), 'onPointerUp', mouse(500, 40));
    expect([start(), pads(), studio().past.length]).toEqual([3, [[36, 'Kick']], 1]);
  });
});

it('goes back from a bus to the track that was chosen all along', () => {
  const p = studio().project;
  studio().open({ ...p, buses: [{ id: 'b', name: 'Echo', returnLevel: 1, effects: [] }] });
  const { id } = p.tracks[0]!;
  studio().selectTrack(id);
  useView.setState({ size: 'wide' });
  const bus = show(() => h('p', null, useFxBus()?.name ?? 'none'), {});
  const heads = show(TrackHeads, {});
  showBus('b');
  bus.set({});
  expect(bus.text()).toContain('Echo');
  fire(heads.get('Vocals'), 'onPointerDown');
  expect(bus.text()).toContain('none');
  expect(studio().selection.trackId).toBe(id);
});

it.each([['a control', false], ['a locked control', true]])('Delete on %s stays there', (_, disabled) => {
  let value = 0.3;
  const shown = show(Fader, { label: 'Volume', value, min: 0, max: 1, defaultValue: 1, format: String, disabled, onChange: (v: number) => { value = v; } });
  for (const more of [{}, { shiftKey: true }, { ctrlKey: true }]) {
    expect(press(shown.get('Volume'), 'Delete', more).stopped).toBe(true);
  }
  expect(value).toBe(0.3);
  expect(press(shown.get('Volume'), 'Backspace').stopped).toBe(true);
  expect(value).toBe(disabled ? 0.3 : 1);
  expect(press(shown.get('Volume'), 's').stopped).toBe(false);
});

it('Escape lets go of a track that is dragged by its grip', () => {
  const heads = show(TrackHeads, {});
  const names = () => studio().project.tracks.map((t) => t.name);
  const grip = () => heads.all('[title="Drag to reorder"]')[0]!;
  const drag = (escape: boolean) => {
    fire(grip(), 'onPointerDown', { clientY: 10 });
    fire(grip(), 'onPointerMove', { clientY: 900 });
    if (escape) window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    fire(grip(), 'onPointerMove', { clientY: 901 });
    fire(grip(), 'onPointerUp', { clientY: 901 });
  };
  drag(true);
  expect([names(), studio().past.length]).toEqual([['Vocals', 'Guitar'], 0]);
  drag(false);
  expect([names(), studio().past.length]).toEqual([['Guitar', 'Vocals'], 1]);
});

it('puts this song first and opens recent songs from one line', async () => {
  const { TopBar } = await import('../src/ui/TopBar.tsx');
  const { db } = await import('../src/ui/session.ts');
  const { MenuHost } = await import('../src/ui/controls.tsx');
  const list = vi.spyOn(db, 'list').mockResolvedValue([{ id: 'other', name: 'Earlier', savedAt: 1 }]);
  try {
    const bar = show(TopBar, { openFiles() {} });
    const menu = show(MenuHost, {});
    await Promise.resolve();
    fire(bar.get(/Song menu,/), 'onClick');
    const names = menu.all('span').filter((el) => attribute(el, 'className') === 'ctl-menu-text').map((el) => el.words);
    expect(names.slice(0, 5)).toEqual(['Rename', 'Save version', 'Version history', 'Duplicate', 'Lyrics and notes']);
    expect(menu.text()).toMatch(/New song.*Open….*Recent songs/);
    expect(menu.find('Earlier')).toBeUndefined();
    fire(menu.get('Recent songs'), 'onClick');
    expect(menu.get('Earlier')).toBeDefined();
    const sheet = menu.all('[role=menu]')[0]!;
    expect(attribute(sheet, 'className')).toBe('phone-sheet');
    expect(fire(sheet, 'onPointerDown').stopped).toBe(true);
    expect(menu.get('Earlier')).toBeDefined();
    expect(fire(sheet, 'onClick').stopped).toBe(true);
    expect(menu.all('[role=menu]')).toHaveLength(0);
  } finally { list.mockRestore(); }
});

it('creates a clip at the playhead and cancels the first pencil stroke when pinching', async () => {
  const { useRoll } = await import('../src/ui/dock/rollState.ts');
  const track = newTrack('instrument', 'Keys');
  studio().open(addTrack(studio().project, track));
  studio().selectTrack(track.id);
  transport.seek(4);
  const page = show(uiDock, { tab: 'clip' as const, onTab() {} });
  expect(page.text()).toContain('double-tap');
  fire(page.get('New clip here'), 'onClick');
  expect(studio().project.tracks.at(-1)!.regions[0]!.start).toBe(4);
  expect(page.text()).not.toMatch(/click/i);
  for (const name of ['Choose and move notes', 'Draw notes', 'Snap to grid', 'Grid', 'Quantize', 'More']) expect(page.get(name)).toBeDefined();
  fire(page.get('Draw notes'), 'onClick');
  const el = page.all('canvas')[0]!;
  const initial = useRoll.getState().pps;
  fire(el, 'onPointerDown', touch(100, 100));
  fire(el, 'onPointerDown', touch(200, 100, { pointerId: 2 }));
  fire(el, 'onPointerMove', touch(300, 100, { pointerId: 2 }));
  fire(el, 'onPointerUp', touch(300, 100, { pointerId: 2 }));
  fire(el, 'onPointerUp', touch(100, 100));
  expect(useRoll.getState().pps).toBe(initial * 2);
  expect(studio().past.map((s) => s.label)).toEqual(['Add clip']);
});

it.each(['audio', 'instrument', 'drums'] as const)('offers five undoable presets for %s', (kind) => {
  const track = newTrack(kind, 'Part');
  studio().open(addTrack(studio().project, track));
  studio().selectTrack(track.id);
  const page = show(uiDock, { tab: 'effects' as const, onTab() {} });
  const group = page.get(({ audio: 'Vocals', instrument: 'Keys', drums: 'Drums' })[kind] + ' presets');
  expect(group.children).toHaveLength(5);
  fire(group.children[0]!, 'onClick');
  expect(studio().project.tracks.at(-1)!.effects.length).toBeGreaterThan(0);
  studio().undo();
  expect(studio().project.tracks.at(-1)!.effects).toHaveLength(0);
});
