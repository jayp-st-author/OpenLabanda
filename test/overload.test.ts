/** The message that playback has gaps: when it comes, what it offers, and when it keeps quiet. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../src/model/types.ts';
import { studio, ui } from './ui-kit.ts';

const { freezeTrack, switchSafeSound } = vi.hoisted(() => ({ freezeTrack: vi.fn(async (_id: string) => {}), switchSafeSound: vi.fn(async (_on: boolean) => {}) }));
vi.mock('../src/ui/safe-sound.ts', () => ({ switchSafeSound }));
vi.mock('../src/ui/freeze.ts', async (load) => ({ ...await load<typeof import('../src/ui/freeze.ts')>(), freezeTrack }));

let watch: typeof import('../src/ui/overload-watch.ts');
let off: () => void;
let changed: () => void;
/** Seconds of sound for each second that passes. */
let speed = 1;
const ctx = { heard: 0, state: 'running', get currentTime() { return this.heard; } };
const page = { hidden: false, addEventListener: (_: string, run: () => void) => { changed = run; }, removeEventListener() {} };

beforeAll(async () => {
  watch = await import('../src/ui/overload-watch.ts');
  Object.defineProperty(ui.session.player, 'ctx', { value: ctx });
  ui.session.player.setProject = async () => {};
  Object.assign(globalThis, { document: page });
});
const state = () => ui.session.useTransportState;
const toasts = () => ui.toast.useToasts.getState().toasts;
const pass = (seconds: number) => { for (let i = 0; i < seconds * 10; i++) { ctx.heard += 0.1 * speed; vi.advanceTimersByTime(100); } };
const labels = (t: ReturnType<typeof toasts>[number]) => t.actions!.map((a) => a.label);
const close = () => { const t = toasts()[0]!; ui.toast.dismissToast(t.id); t.closed!(); };
const change = (name: string, by: Partial<Track>) => studio().edit('Test', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.name === name ? { ...t, ...by } : t)) }));
const effect = (type: string, bypass = false) => ({ id: type, type, bypass, params: {} });

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(ctx, { heard: 0, state: 'running' });
  page.hidden = false;
  speed = 1;
  freezeTrack.mockClear();
  change('Vocals', { effects: [effect('studio-reverb'), effect('tape')] });
  change('Guitar', { effects: [effect('three-band-eq'), effect('studio-reverb', true)] });
  off = watch.watchOverload();
  state().setState({ playing: true, loading: false, recording: false, finishing: false });
});
afterEach(() => { off(); vi.clearAllTimers(); vi.useRealTimers(); state().setState({ playing: false, recording: false, finishing: false }); });

describe('playback that falls behind', () => {
  it('is said once, with the track to freeze', () => {
    speed = 0.9;
    pass(30);
    expect(toasts().map((t) => [t.text, t.actions!.map((a) => a.label)])).toEqual([['This song needs more than this computer can do at once, so playback has gaps.', ['Freeze “Vocals”', 'Turn on safe sound']]]);
    toasts()[0]!.actions![0]!.run();
    expect(freezeTrack).toHaveBeenCalledWith(studio().project.tracks.find((t) => t.name === 'Vocals')!.id);
  });
  it('offers safe sound, and is as before once that is on', () => {
    speed = 0.9;
    pass(15);
    toasts()[0]!.actions![1]!.run();
    expect(switchSafeSound).toHaveBeenCalledWith(true);
    ui.session.chooseSafeSound(true);
    pass(75);
    expect(labels(toasts()[0]!)).toEqual(['Freeze “Vocals”']);
    ui.session.chooseSafeSound(false);
  });
  it('comes again after a minute, but not after it was closed twice in this song', () => {
    speed = 0.9;
    pass(15);
    close();
    pass(40);
    expect(toasts()).toEqual([]);
    pass(25);
    expect(toasts()).toHaveLength(1);
    close();
    pass(180);
    expect(toasts()).toEqual([]);
  });
  it('is only advice when no track can be frozen for it', () => {
    for (const t of studio().project.tracks) change(t.name, { effects: [], instrument: null });
    pass(1);
    speed = 0.9;
    pass(15);
    expect(toasts().map((t) => [t.text.endsWith('Turn some effects off, or close other programs.'), labels(t)])).toEqual([[true, ['Turn on safe sound']]]);
  });
  it('is only said after a recording, without anything that changes the song', () => {
    state().setState({ recording: true });
    speed = 0.9;
    pass(30);
    expect(toasts()).toEqual([]);
    state().setState({ recording: false, finishing: true, playing: false });
    expect(toasts()).toEqual([]);
    state().setState({ finishing: false });
    expect(toasts().map(labels)).toEqual([['Turn on safe sound']]);
  });
  it('takes its button away when a recording begins', () => {
    speed = 0.9;
    pass(15);
    expect(toasts()).toHaveLength(1);
    state().setState({ recording: true });
    expect(toasts()).toEqual([]);
  });
});

describe('nothing is said', () => {
  const quiet = (seconds = 30) => { pass(seconds); expect(toasts()).toEqual([]); };
  it('when it keeps up, or stumbles once', () => {
    speed = 0.98;
    quiet();
    speed = 0.5;
    pass(2);
    speed = 1;
    quiet();
  });
  it('in a hidden tab, and only anew after coming back', () => {
    page.hidden = true;
    speed = 0.3;
    quiet();
    page.hidden = false;
    changed();
    speed = 1;
    quiet();
  });
  it('while it starts, stands still, loads, or the browser holds the sound back', () => {
    speed = 0.1;
    pass(2);
    speed = 1;
    quiet();
    speed = 0;
    state().setState({ playing: false });
    quiet();
    state().setState({ playing: true, loading: true });
    quiet();
    state().setState({ loading: false });
    ctx.state = 'interrupted';
    quiet();
  });
  it('while something else takes the computing, such as freezing', async () => {
    let done = () => {};
    const work = ui.toast.during(() => new Promise<void>((r) => { done = r; }));
    speed = 0.5;
    quiet();
    done();
    await work;
  });
  it('when the computer slept through the second time', () => {
    speed = 0.5;
    pass(7);
    const now = performance.now() + 600_000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.advanceTimersByTime(3000);
    clock.mockRestore();
    expect(toasts()).toEqual([]);
  });
});
