/** Phones and small windows: which layout, what it offers, and what phones do to sound, keyboards and recordings. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hitClip, layoutRows, NAME_HEIGHT, rowAt, type TrackRow } from '../src/ui/timeline/layout.ts';
import { covered, watchKeyboard } from '../src/ui/phone/keyboard.ts';
import { studio, ui } from './ui-kit.ts';

const html = (component: unknown, props: object = {}) => renderToString(createElement(component as never, props as never)).replaceAll('<!-- -->', '').replaceAll('&#x27;', '\'');
const size = (to: 'wide' | 'narrow' | 'phone') => ui.session.useView.setState({ size: to });
const toasts = () => ui.toast.useToasts.getState().toasts;
beforeEach(() => size('phone'));
afterEach(() => size('wide'));

/** Answers the three kinds of question `sizeOf` asks, for a screen. */
const screen = (width: number, height: number, finger: boolean) => async () => {
  const { sizeOf } = await import('../src/ui/view.ts');
  return sizeOf((query) => query.split(/,\s*/).some((one) => one.split(' and ').every((part) => {
    const [, what, sign, px] = /\((\w+) (<=?|>=) (\d+)px\)/.exec(part) ?? [];
    if (!what) { expect(part).toBe('(pointer: coarse)'); return finger; }
    const value = what === 'width' ? width : height;
    return sign === '<' ? value < +px! : sign === '<=' ? value <= +px! : value >= +px!;
  })));
};
it.each([
  [320, 568, true, 'phone'], [393, 852, true, 'phone'], [430, 932, true, 'phone'], [568, 320, true, 'phone'], [852, 393, true, 'phone'], [800, 1100, true, 'phone'],
  [360, 640, true, 'phone'], [480, 900, true, 'phone'], [800, 360, true, 'phone'], [820, 1180, true, 'phone'], [500, 700, false, 'phone'],
  [700, 800, false, 'narrow'], [850, 700, false, 'narrow'], [1100, 800, false, 'narrow'], [1101, 800, false, 'wide'], [1440, 900, false, 'wide'], [1180, 820, true, 'wide'],
])('%i x %i, finger %s: %s', async (width, height, finger, expected) => {
  expect(await screen(width, height, finger)()).toBe(expected);
});

it('leaves the field alone after a manual scroll, even with a pending keyboard resize', () => {
  const visualViewport = Object.assign(new EventTarget(), { height: 350, offsetTop: 0, scale: 1 });
  const page = Object.assign(new EventTarget(), { visualViewport });
  class Field { matches = () => true; scrollIntoView = vi.fn(); }
  const field = new Field();
  let frame = () => {};
  vi.stubGlobal('window', page);
  vi.stubGlobal('HTMLElement', Field);
  vi.stubGlobal('document', { activeElement: field, documentElement: { clientHeight: 640, style: { setProperty() {} }, toggleAttribute() {} } });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { frame = f; });
  const stop = watchKeyboard();
  try {
    visualViewport.dispatchEvent(new Event('resize'));
    frame();
    visualViewport.height--;
    visualViewport.dispatchEvent(new Event('resize'));
    page.dispatchEvent(new Event('touchmove'));
    frame();
    expect(field.scrollIntoView).toHaveBeenCalledTimes(1);
  } finally { stop(); vi.unstubAllGlobals(); }
});

describe('lanes', () => {
  const rows = () => layoutRows(studio().project, 1, false, true).filter((r) => r.type === 'track') as TrackRow[];
  it('keep a place for each name above its clips', () => {
    const all = rows();
    const [a, b] = all;
    expect([a!.y, b!.y - a!.y]).toEqual([36, 88]);
    expect(a!.y).toBe(NAME_HEIGHT);
    expect(b!.y - a!.y - a!.height).toBe(NAME_HEIGHT);
    expect(rowAt(all, b!.y - 5)).toBe(b);
    expect(hitClip(all, 50, a!.y - 5, 100)).toBeNull();
  });
  it('give a finger wide edges on a chosen clip, outside it too, and none on the others', () => {
    const [row] = rows();
    const clip = row!.track.regions[1]!; // 400 to 600 pixels
    const at = (x: number, dy: number, selected = true, touch = true) => hitClip(rows(), x, row!.y + dy, 100, { touch, selected: new Set(selected ? [clip.id] : []) })?.part;
    expect(['left', 'left', 'body', 'right', 'right']).toEqual([385, 418, 500, 585, 615].map((x) => at(x, 45)));
    expect([at(410, 10), at(590, 10), at(500, 10)]).toEqual(['fadeIn', 'fadeOut', 'body']);
    expect([at(402, 45, false), at(385, 45, false), at(385, 45, true, false)]).toEqual(['body', undefined, undefined]);
  });
});

describe('screens', () => {
  it('offer listening, recording and small edits', async () => {
    const { Lanes } = await import('../src/ui/phone/Lanes.tsx');
    const { ClipBar } = await import('../src/ui/phone/ClipBar.tsx');
    const { TransportBar } = await import('../src/ui/TopBar.tsx');
    const [track] = studio().project.tracks;
    studio().selectTrack(track!.id);
    expect(html(Lanes)).toMatch(/Vocals\. Open the track.*Guitar\. Open the track.*aria-label="Add track"/s);
    const foot = html(TransportBar);
    for (const name of ['Go to start', 'Play', 'Record', 'Loop on', 'More controls']) expect(foot).toContain(`aria-label="${name}"`);
    const top = html(ui.top.TopBar, { openFiles: () => {} });
    for (const name of ['Song menu, Test song', 'Nothing to undo', 'Export']) expect(top).toContain(`aria-label="${name}"`);
    expect(top).not.toContain('aria-label="Play"');
    ui.session.useView.setState({ dockTab: 'track', dockOpen: true });
    const sheet = html(ui.dock.DockFrame);
    for (const text of ['Volume of Vocals', 'Pan of Vocals', '>Mute<', '>Solo<', '>Arm<', 'Choose the input', 'use headphones', 'Metronome', 'Count in']) expect(sheet).toContain(text);
    expect(sheet).not.toContain('Metronome volume');
    expect(html(ClipBar)).toBe('');
    studio().selectRegions([track!.regions[0]!.id]);
    for (const text of ['Split', 'Duplicate', 'Delete', 'Edit', 'More']) expect(html(ClipBar)).toContain(`<span>${text}</span>`);
  });
  it('have no Track tab on a computer, also after a phone layout showed it', () => {
    ui.session.useView.setState({ dockTab: 'track', dockOpen: true, size: 'wide' });
    expect(html(ui.dock.DockFrame)).not.toContain('dock-tab-track');
    expect(html(ui.dock.BottomBar)).toMatch(/aria-selected="true"[^>]*><svg.*?<\/svg>Editor/s);
  });
  it('fold the finer points of the tempo away in a small window, and nothing in a big one', () => {
    const bar = () => html(ui.top.TopBar, { openFiles: () => {} });
    size('narrow');
    expect(bar()).toContain('aria-label="Tempo"');
    expect(bar()).not.toContain('aria-label="Key"');
    expect(bar()).toContain('More controls');
    size('wide');
    expect(bar()).toContain('aria-label="Key"');
    expect(bar()).not.toContain('More controls');
  });
  it('offers the built-in exporter only inside the Android app', () => {
    expect(html(ui.bookmark.SendToOpenLabanda)).toContain('Android app');
    vi.stubGlobal('document', { documentElement: { dataset: { openlabanda: 'https://www.bandlab.com' } } });
    try {
      const invitation = html(ui.bookmark.SendToOpenLabanda, { quiet: true });
      expect(invitation).toContain('Bring my BandLab songs');
      expect(invitation).not.toMatch(/bookmark|needs a computer|new tab/i);
    } finally { vi.unstubAllGlobals(); }
  });
  it('only accepts Android Back from the studio and closes the dock before leaving', async () => {
    const { watchAndroid } = await import('../src/ui/android.ts');
    const postMessage = vi.fn();
    const origin = 'https://openlabanda.studio';
    const page = Object.assign(new EventTarget(), { postMessage });
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', { origin });
    vi.stubGlobal('navigator', { storage: { persist: async () => true } });
    vi.stubGlobal('document', { documentElement: { dataset: { openlabanda: 'https://www.bandlab.com' } }, querySelector: () => null });
    const back = (from: string) => page.dispatchEvent(Object.assign(new Event('message'), { source: page, origin: from, data: 'android:back' }));
    ui.song.useApp.setState({ screen: 'studio' });
    const resume = vi.fn();
    const stop = watchAndroid(ui.app.closeTopmost, resume);
    try {
      ui.session.useView.setState({ dockOpen: true });
      for (const from of ['https://www.bandlab.com', origin]) {
        page.dispatchEvent(Object.assign(new Event('message'), { source: page, origin: from, data: 'android:resume' }));
      }
      expect(resume).toHaveBeenCalledTimes(1);
      ui.session.useTransportState.setState({ playing: true });
      postMessage.mockClear();
      for (const data of ['android:timeout', 'android:stopped', 'android:started']) {
        page.dispatchEvent(Object.assign(new Event('message'), { source: page, origin, data }));
      }
      expect(postMessage).toHaveBeenCalledWith('studio:01', origin);
      ui.session.useTransportState.setState({ playing: false });
      back('https://www.bandlab.com');
      expect(ui.session.useView.getState().dockOpen).toBe(true);
      back(origin);
      expect(ui.session.useView.getState().dockOpen).toBe(false);
      expect(postMessage).not.toHaveBeenCalledWith('studio:background', origin);
      ui.song.useApp.setState({ screen: 'start' });
      back(origin);
      expect(postMessage).toHaveBeenCalledWith('studio:background', origin);
    } finally { stop(); vi.unstubAllGlobals(); }
  });
  it('send people to a computer for the bookmark, which phones can\'t have', () => {
    expect(html(ui.bookmark.SendToOpenLabanda)).toContain('needs a computer');
    size('wide');
    expect(html(ui.bookmark.SendToOpenLabanda)).toContain('bookmarks bar');
  });
});

it('moves tracks up and down from their menu at every size, with the ends disabled', async () => {
  const { trackMenu } = await import('../src/ui/TrackHeads.tsx');
  type Item = Extract<import('../src/ui/controls.tsx').MenuItem, { label: string }>;
  const item = (trackIndex: number, label: string) => trackMenu(studio().project.tracks[trackIndex]!).find((i): i is Item => i !== 'line' && 'label' in i && i.label === label)!;
  for (const screen of ['wide', 'narrow', 'phone'] as const) {
    size(screen);
    expect(item(0, 'Move up').disabled).toBe(true);
    expect(item(0, 'Move down').disabled).toBe(false);
    expect(item(2, 'Move up').disabled).toBe(false);
    expect(item(2, 'Move down').disabled).toBe(true);
  }
  const before = studio().project;
  item(0, 'Move down').run();
  expect(studio().project.tracks.map((t) => t.name)).toEqual(['Guitar', 'Vocals', 'Keys']);
  expect(studio().past.map((s) => s.label)).toEqual(['Move track']);
  item(1, 'Move up').run();
  expect(studio().project.tracks.map((t) => t.name)).toEqual(['Vocals', 'Guitar', 'Keys']);
  studio().undo();
  studio().undo();
  expect(studio().project).toBe(before);
});

it('tells the keyboard from the browser\'s own bar and from zooming in', () => {
  const at = (height: number, offsetTop = 0, scale = 1) => covered(800, { height, offsetTop, scale });
  expect(at(800)).toEqual({ keyboard: 0, pan: 0 });
  expect(at(744)).toEqual({ keyboard: 0, pan: 0 });
  expect(at(400, 100, 2)).toEqual({ keyboard: 0, pan: 0 });
  expect(at(500)).toEqual({ keyboard: 300, pan: 0 });
  expect(at(500, 120)).toEqual({ keyboard: 180, pan: 120 });
});

it('offers to record again from the same place, until something else is edited', async () => {
  const { watchRetakes } = await import('../src/ui/phone/retake.ts');
  const { useTransportState, transport } = ui.session;
  const stop = watchRetakes();
  const record = () => {
    useTransportState.setState({ recording: true });
    ui.actions.edit('Record', (p) => ({ ...p, name: `${p.name}.` }));
    useTransportState.setState({ recording: false });
  };
  studio().selectTrack(studio().project.tracks[0]!.id);
  transport.seek(2);
  const before = studio().project;
  record();
  expect(toasts().map((t) => t.text)).toEqual(['Keep this recording?']);
  ui.actions.edit('Rename song', (p) => ({ ...p, name: 'Other' }));
  expect(toasts()).toEqual([]);
  studio().undo(); studio().undo();
  record();
  transport.seek(9);
  const again = toasts()[0]!.actions!.find((a) => a.label === 'Record again')!;
  again.run();
  expect(studio().project).toBe(before);
  expect(transport.position()).toBe(2);
  // Nothing was kept, so there is nothing to ask about.
  ui.toast.useToasts.setState({ toasts: [] });
  useTransportState.setState({ recording: true });
  useTransportState.setState({ recording: false });
  expect(toasts().filter((t) => t.text === 'Keep this recording?')).toEqual([]);
  stop();
});

it('tells Safari what the sound is for before the microphone or the song starts, and wakes it on every tap', async () => {
  const page = new EventTarget();
  Object.assign(globalThis, { document: page });
  const session = { type: 'auto' };
  Object.defineProperty(navigator, 'audioSession', { value: session, configurable: true });
  const { holdMicrophone, watchSound } = await import('../src/ui/wake.ts');
  const { player, useTransportState } = ui.session;
  const { unlock } = player;
  let woken = 0;
  player.unlock = async () => { woken++; if (woken === 1) throw new Error('A call is going on'); };
  const stop = watchSound();
  try {
    page.dispatchEvent(new Event('pointerup'));
    page.dispatchEvent(new Event('pointerup'));
    expect(woken).toBe(2);
    useTransportState.setState({ playing: true });
    expect(session.type).toBe('playback');
    ui.recording.useInput.setState({ armed: [studio().project.tracks[0]!.id] });
    expect(session.type).toBe('play-and-record');
    ui.recording.useInput.setState({ armed: [studio().project.tracks[2]!.id] });
    expect(session.type).toBe('playback');
    useTransportState.setState({ playing: false });
    expect(session.type).toBe('auto');
    holdMicrophone(true);
    expect(session.type).toBe('play-and-record');
    holdMicrophone(false);
    expect(session.type).toBe('auto');
  } finally {
    stop();
    player.unlock = unlock;
    ui.recording.useInput.setState({ armed: [] });
    Reflect.deleteProperty(globalThis, 'document');
  }
});
