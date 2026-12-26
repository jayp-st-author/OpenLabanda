/** Safe sound: how it reaches what makes the sound, how it is switched, and where recordings land with it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioStore } from '../src/engine/audio-store.ts';
import { Player } from '../src/engine/player.ts';
import { Recorder } from '../src/engine/recorder.ts';
import { disk, studio, ui } from './ui-kit.ts';

const KEY = 'openlab:safe-sound';
const setSafe = (safe: boolean) => Object.assign(ui.session.player, { safe });
const texts = () => ui.toast.useToasts.getState().toasts.map((t) => t.text);
/** What the browser says: the way out, one buffer, and the clock that goes in steps. */
const context = (more: object = {}) => ({ outputLatency: 0.38, baseLatency: 0.186, currentTime: 10, sampleRate: 44100, state: 'running', ...more }) as unknown as AudioContext;
const store = () => new AudioStore(async () => undefined);

beforeEach(() => { localStorage.removeItem(KEY); setSafe(false); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the sound output', () => {
  it('gets more time only when it is asked for', () => {
    const asked: unknown[] = [];
    vi.stubGlobal('AudioContext', class { baseLatency = 0.186; constructor(options: unknown) { asked.push(options); } });
    const [usual, safe] = [new Player(store()), new Player(store(), { safe: true })];
    expect(asked).toEqual([{ sampleRate: 44100, latencyHint: 'interactive' }, { sampleRate: 44100, latencyHint: 0.2 }]);
    expect([usual.buffer, safe.buffer]).toEqual([0, 0.186]);
  });
  it('says what is heard between two steps of its clock, and never more than was worked out', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(5000);
    const p = new Player(store(), { safe: true, context: context({ getOutputTimestamp: () => ({ contextTime: 9.62, performanceTime: 5000 }) }) });
    expect(p.heard).toBeCloseTo(9.62, 9);
    now.mockReturnValue(5100);
    expect(p.heard).toBeCloseTo(9.72, 9);
    now.mockReturnValue(60_000);
    expect(p.heard).toBe(10);
    // As ever without safe sound, or in a browser that can't say.
    expect(new Player(store(), { context: context({ getOutputTimestamp: () => ({ contextTime: 1, performanceTime: 1 }) }) }).heard).toBeCloseTo(9.62, 9);
    expect(new Player(store(), { safe: true, context: context() }).heard).toBeCloseTo(9.62, 9);
  });
});

describe('switching', () => {
  const open = async () => { await ui.song.newSong(); ui.actions.createTrack('audio'); ui.toast.useToasts.setState({ toasts: [] }); };
  const later = 'Safe sound turns on the next time the studio opens.';
  let reload: ReturnType<typeof vi.fn<() => void>>;
  let switchSafeSound: typeof import('../src/ui/safe-sound.ts')['switchSafeSound'];
  beforeEach(async () => { reload = vi.fn<() => void>(); ({ switchSafeSound } = await import('../src/ui/safe-sound.ts')); await open(); });

  it('saves the song, then reloads', async () => {
    reload.mockImplementation(() => { expect(disk.songs.get(studio().project.id)!.tracks).toHaveLength(1); });
    await switchSafeSound(true, reload);
    expect([reload.mock.calls.length, localStorage.getItem(KEY), texts()]).toEqual([1, '1', []]);
  });
  it('waits for the next start while something is recorded, exported or can\'t be saved', async () => {
    const { useTransportState } = ui.session;
    useTransportState.setState({ recording: true });
    await switchSafeSound(true, reload);
    expect(texts()).toEqual([later]);
    useTransportState.setState({ recording: false });

    await ui.toast.during(() => switchSafeSound(true, reload));
    expect(texts()).toEqual([later]);

    disk.full = true;
    await switchSafeSound(true, reload);
    disk.full = false;
    expect(texts()).toContain(later);
    expect([reload.mock.calls.length, localStorage.getItem(KEY)]).toEqual([0, '1']);
    // Switched back before it took effect: nothing to load again.
    await switchSafeSound(false, reload);
    expect([reload.mock.calls.length, localStorage.getItem(KEY)]).toEqual([0, null]);
    await ui.song.saveNow();
  });
  it('says so when the browser keeps no settings, instead of reloading for nothing', async () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    await switchSafeSound(true, reload);
    expect([reload.mock.calls.length, texts()[0]]).toEqual([0, expect.stringContaining('can\'t be switched')]);
  });
});

describe('where recordings land', () => {
  it('counts the buffer that the input waits for, which no browser reports', () => {
    expect(new Recorder(context()).latency).toBeCloseTo(0.38, 9);
    const safe = new Recorder(context(), 0.186);
    expect(safe.latency).toBeCloseTo(0.38 + 0.186, 9);
    safe.calibration = 0.02;
    expect(safe.latency).toBeCloseTo(0.38 + 0.186 + 0.02, 9);
  });
  it('keeps a correction for each way, and goes by the other one only until it is tested', async () => {
    const { correctionKey, correctionOf, needsTest, setInput, useInput } = await import('../src/ui/inputs.ts');
    const set = (deviceId: string, value: number) => setInput({ calibration: { ...useInput.getState().calibration, [correctionKey(deviceId)]: value } });
    await setInput({ calibration: {} });
    await set('', 0.05);
    await set('mic', 0.113);
    expect([correctionOf('mic'), needsTest('mic')]).toEqual([0.113, false]);
    setSafe(true);
    expect([correctionOf('mic'), needsTest('mic')]).toEqual([0.113, true]);
    await set('mic', 0.14);
    expect([correctionOf('mic'), needsTest('mic'), correctionOf('other')]).toEqual([0.14, false, 0.05]);
    expect(JSON.parse(localStorage.getItem('openlab:input')!).calibration).toEqual({ '': 0.05, mic: 0.113, 'safe mic': 0.14 });
    setSafe(false);
    expect([correctionOf('mic'), needsTest('mic')]).toEqual([0.113, false]);
    await setInput({ calibration: {} });
  });
});

// Last, because it loads the studio's code anew.
it('is made as this device remembers it, also when the storage is blocked', async () => {
  const start = async (getItem: () => string | null) => {
    const asked: { latencyHint?: unknown }[] = [];
    vi.stubGlobal('AudioContext', class { constructor(options: object) { asked.push(options); } });
    vi.stubGlobal('localStorage', { getItem });
    vi.resetModules();
    await import('../src/ui/session.ts');
    return asked[0]!.latencyHint;
  };
  expect(await start(() => '1')).toBe(0.2);
  expect(await start(() => null)).toBe('interactive');
  expect(await start(() => { throw new Error('blocked'); })).toBe('interactive');
}, 30_000);
