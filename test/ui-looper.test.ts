/** The Looper on a clock that the tests turn: what is handed to the instruments, what goes into the song, and the panel. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, focused, press, refresh, settle, show } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { LooperEffects } from '../src/engine/looper-effects.ts';
import { regionNotes } from '../src/engine/regions.ts';
import { encodeWav } from '../src/export/wav.ts';
import { instruments } from '../src/instruments/registry.ts';
import { addTrack, newMidiRegion, newProject, newTrack, setTempo } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { AudioRegion, MidiRegion, Project } from '../src/model/types.ts';
import type { Loop, Recording } from '../src/sounds/types.ts';

vi.stubGlobal('indexedDB', openFake(new FakeDb()));
let menu: { label: string; run(): void }[] = [];
vi.mock('../src/ui/controls.tsx', async (load) => ({ ...await load<object>(), openMenu: (_: unknown, items: typeof menu) => { menu = items; } }));
const { default: SoundsPanel } = await import('../src/ui/sounds/SoundsPanel.tsx');
const { startDrag } = await import('../src/ui/sounds/drag.ts');
const { default: LooperPanel } = await import('../src/ui/looper/LooperPanel.tsx');
const play = await import('../src/ui/looper/play.ts');
const { useLooper, setLooper, showLooper, closeLooper } = await import('../src/ui/looper/state.ts');
const { controller } = await import('../src/ui/midi-input.ts');
const { instead, leaving, player, transport, useTransportState, useView } = await import('../src/ui/session.ts');
const { soundFile } = await import('../src/ui/sounds.ts');
const { toggleRecording } = await import('../src/ui/recording.ts');
const { setArmed } = await import('../src/ui/inputs.ts');
const { useSounds } = await import('../src/ui/sounds/state.ts');
const { useToasts } = await import('../src/ui/toast.ts');
const { packs, singles } = await import('../src/sounds/catalogue.ts');
const { loopNotes } = await import('../src/sounds/fit.ts');

const { usePads, pressPad, recordOrStop, stopAll } = play;
const studio = () => useStudio.getState();
const song = () => studio().project;
const SR = 44100;
const pack = packs[0]!, sounds = pack.sounds as Loop[];
/** Pads of the first pack, by number from 0: two drum loops, percussion, bass, keys. */
const [DRUMS, OTHER_DRUMS, SHAKER, BASS, KEYS] = [0, 1, 2, 3, 4] as const;

/** Every note an instrument was given and that wasn't taken back, as context frames. */
interface Heard { on: string; frame: number; end: number; pitch: number }
let heard: Heard[] = [];
let disposed = 0, made = 0;
let t = 0;
/** What the song's clock says, or null while it stands still. */
let songTime: ((at: number) => number) | null = null;
const frame = (s: number) => Math.round(s * SR - 0.01);

/** Turn the clock on, a tick at a time. */
function go(seconds: number, step = 0.025): void {
  for (let i = Math.round(seconds / step); i > 0; i--) { t += step; vi.advanceTimersByTime(25); }
}
const push = async (index: number) => { await pressPad(index); await settle(); };
const starts = (index: number) => heard.filter((n) => n.on === sounds[index]!.on).map((n) => n.frame);
const state = (index: number) => usePads.getState().states[usePads.getState().pads[index]!.id] ?? 'silent';
const begun = (bpm = 120, key: string | null = 'Em'): Project => ({
  ...addTrack(newProject('Song'), { ...newTrack('instrument', 'Keys'), instrument: { id: 'grand-piano', params: {} }, regions: [newMidiRegion(0, 60)] }), bpm, key,
});
/** A song without clips. */
const bare = (): Project => ({ ...newProject('Empty'), bpm: 120, key: null });
const tune = (bpm: number, key = song().key) => studio().edit('Tempo', (p) => ({ ...setTempo(p, bpm), key }));
const wav = (seconds: number) => {
  const buffer = new AudioBuffer({ length: seconds * SR, numberOfChannels: 1, sampleRate: SR });
  buffer.copyToChannel(new Float32Array(buffer.length).fill(0.25), 0);
  return new File([encodeWav(buffer, 16)], 'own.wav', { type: 'audio/wav' });
};
const own = (bpm: number | null, seconds = 2): Recording => (
  { type: 'audio', id: `own ${bpm} ${seconds}`, name: 'Door', pack: 'Your sounds', kind: null, genres: [], moods: [], bpm, key: null, follows: false, seconds, ext: 'wav', file: async () => wav(seconds) }
);

beforeAll(async () => {
  await prepareWorklets(player.ctx);
  Object.defineProperty(player.ctx, 'currentTime', { get: () => t, configurable: true });
});
beforeEach(() => {
  t += 10; heard = []; disposed = made = 0; songTime = null;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(player, 'unlock').mockResolvedValue();
  vi.spyOn(player, 'songAt').mockImplementation((_, at) => songTime?.(at) ?? null);
  vi.spyOn(player, 'timeAt').mockImplementation((at) => songTime?.(at) ?? 0);
  vi.spyOn(transport, 'position').mockImplementation(() => songTime?.(t) ?? 0);
  vi.spyOn(transport, 'seek').mockImplementation(() => {});
  for (const def of instruments) {
    vi.spyOn(def, 'create').mockImplementation((ctx) => {
      // The piano is the song's own, on its track.
      const ours = def.id !== 'grand-piano';
      if (ours) made++;
      let mine: Heard[] = [];
      return {
        output: ctx.createGain(),
        play(pitch, _, at, duration) {
          expect(at).toBeGreaterThanOrEqual(t - 1e-9);
          const n = { on: def.id, frame: frame(at), end: frame(at + duration!), pitch };
          mine.push(n); heard.push(n);
          return () => {};
        },
        cut(at) {
          const end = frame(at);
          heard = heard.filter((n) => !mine.includes(n) || n.frame < end);
          mine = mine.filter((n) => n.frame < end);
          for (const n of mine) n.end = Math.min(n.end, end);
        },
        set() {}, sync() {}, stopAll() {}, dispose() { if (ours) disposed++; },
      };
    });
  }
  studio().open(begun());
  play.choosePack(pack.id);
  setLooper({ startOn: 'bar', alone: true, volume: 1, effects: null });
  useToasts.setState({ toasts: [] });
});
afterEach(() => {
  closeAll();
  play.leave();
  vi.advanceTimersByTime(1000);
  closeLooper();
  useTransportState.setState({ recording: false, padTake: null, playing: false });
  useSounds.setState({ open: false });
  useView.setState({ size: 'wide', dockOpen: false });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The first moment the looper gives to a sound: what is asked for now can't be sooner. */
const soon = () => Math.ceil((t + 0.05) * SR) / SR;

describe('playing', () => {
  it('starts at once with nothing playing, in the tempo and key of the song, and goes round without a gap', async () => {
    const zero = soon();
    await push(BASS);
    go(17);
    const round = loopNotes(sounds[BASS]!, 'Em', 120);
    const expected = [0, 1, 2].flatMap((k) => round.map((n) => frame(zero + k * 8 + n.start))).filter((f) => f < heard.at(-1)!.frame);
    expect(starts(BASS).slice(0, expected.length)).toEqual(expected);
    expect(starts(BASS).length).toBeGreaterThan(2 * round.length);
    expect(heard[0]!.pitch).toBe(round[0]!.pitch);
  });
  it('the next pad comes in at the next bar, and a press stops at the next bar and lets go of held notes there', async () => {
    const zero = soon();
    await push(BASS);
    go(0.7);
    await push(KEYS);
    expect([state(BASS), state(KEYS)]).toEqual(['playing', 'waiting']);
    go(2);
    expect(state(KEYS)).toBe('playing');
    expect(starts(KEYS)[0]).toBe(frame(zero + 2 + loopNotes(sounds[KEYS]!, 'Em', 120)[0]!.start));
    await push(BASS);
    expect(state(BASS)).toBe('stopping');
    go(3);
    expect(state(BASS)).toBe('silent');
    const mine = heard.filter((n) => n.on === sounds[BASS]!.on), end = frame(zero + 4);
    expect(Math.max(...mine.map((n) => n.frame))).toBeLessThan(end);
    expect(Math.max(...mine.map((n) => n.end))).toBeLessThanOrEqual(end);
    expect(state(KEYS)).toBe('playing');
  });
  it('starts on the next beat or at once when that is chosen', async () => {
    const zero = soon();
    await push(DRUMS);
    go(0.7);
    setLooper({ startOn: 'beat' });
    await push(BASS);
    expect(starts(BASS)[0]).toBe(frame(zero + 1));
    setLooper({ startOn: 'now' });
    const at = t + 0.05;
    await push(SHAKER);
    expect(starts(SHAKER)[0]! - frame(at + loopNotes(sounds[SHAKER]!, null, 120)[0]!.start)).toBe(0);
  });
  it('one drums loop at a time, unless that is switched off', async () => {
    await push(DRUMS);
    await push(BASS);
    go(0.5);
    await push(OTHER_DRUMS);
    // The bass was pressed before the first note was out, so it began together with the drums.
    expect([state(DRUMS), state(OTHER_DRUMS), state(BASS)]).toEqual(['stopping', 'waiting', 'playing']);
    go(2);
    expect([state(DRUMS), state(OTHER_DRUMS), state(BASS)]).toEqual(['silent', 'playing', 'playing']);
    setLooper({ alone: false });
    await push(DRUMS);
    go(2.1);
    expect([state(DRUMS), state(OTHER_DRUMS)]).toEqual(['playing', 'playing']);
  });
  it('joins the bars of a song that plays, and goes along when its loop goes round', async () => {
    const began = t;
    songTime = (at) => (3.3 + at - began) % 8;
    await push(BASS);
    expect(starts(BASS)[0]).toBe(frame(began + 0.7));
    go(12);
    const round = loopNotes(sounds[BASS]!, 'Em', 120);
    // The song has jumped back twice by then; the loop goes on as if nothing was.
    const expected = [0, 1].flatMap((k) => round.map((n) => began + 0.7 + k * 8 + n.start));
    starts(BASS).slice(0, expected.length).forEach((f, i) => expect(Math.abs(f - frame(expected[i]!))).toBeLessThanOrEqual(1));
    expect(made).toBe(1);
  });
  it('gets into the bars of a song that is started or moved while it plays', async () => {
    await push(DRUMS);
    go(1.3);
    const at = t;
    songTime = (x) => 4 + x - at;
    go(0.05);
    const after = t;
    go(4);
    const grid = loopNotes(sounds[DRUMS]!, null, 120).map((n) => frame(n.start % 2));
    const later = starts(DRUMS).filter((f) => f > frame(after + 0.05));
    expect(later.length).toBeGreaterThan(5);
    // Every hit is at a place of the bar where the loop has one, counted in the song.
    for (const f of later) expect(Math.min(...grid.map((g) => Math.abs(((f - frame(at)) % (2 * SR)) - g)))).toBeLessThanOrEqual(1);
  });
  it('follows a new tempo at the same beat, and a new key', async () => {
    await push(BASS);
    go(1);
    studio().edit('Tempo', (p) => ({ ...setTempo(p, 60), key: 'Am' }));
    const from = t;
    go(8);
    const pitches = loopNotes(sounds[BASS]!, 'Am', 60).map((n) => n.pitch);
    const later = heard.filter((n) => n.frame > frame(from + 0.05));
    expect(later.length).toBeGreaterThan(3);
    expect(later.every((n) => pitches.includes(n.pitch))).toBe(true);
    expect(state(BASS)).toBe('playing');
  });
  it('a page that was held up goes on in time instead of catching up', async () => {
    const zero = soon();
    await push(DRUMS);
    go(1);
    const before = heard.length;
    t += 5.03;
    vi.advanceTimersByTime(25);
    const round = loopNotes(sounds[DRUMS]!, null, 120), length = sounds[DRUMS]!.bars * 2;
    const grid = new Set(Array.from({ length: 12 }, (_, k) => round.map((n) => frame(zero + k * length + n.start))).flat());
    expect(heard.length).toBeGreaterThan(before);
    expect(heard.every((n) => grid.has(n.frame))).toBe(true);
  });
  it('Stop all ends everything at the next bar, and nothing is left behind', async () => {
    await push(DRUMS);
    await push(KEYS);
    go(0.5);
    stopAll();
    go(2);
    expect(Object.values(usePads.getState().states).every((s) => s === 'silent')).toBe(true);
    go(6);
    expect([made, disposed, vi.getTimerCount()]).toEqual([2, 2, 0]);
  });
  it('goes quiet when the panel closes, when another song opens and when a recording begins', async () => {
    const ends = [() => play.leave(), () => studio().open({ ...begun(), id: 'another' }), () => useTransportState.setState({ recording: true })];
    for (const end of ends) {
      made = disposed = 0;
      await push(DRUMS);
      go(0.3);
      end();
      expect(state(DRUMS)).toBe('silent');
      vi.advanceTimersByTime(1000);
      expect([disposed, vi.getTimerCount()]).toEqual([made, 0]);
    }
    await push(DRUMS);
    expect(state(DRUMS)).toBe('silent');
    expect(useToasts.getState().toasts.at(-1)!.text).toContain('Stop that recording first');
  });
  it('takes the tempo of the first of two pads that are pressed while the sound still wakes up', async () => {
    const other = packs.find((p) => p.bpm !== pack.bpm)!;
    for (const letGo of [false, true]) {
      studio().open({ ...bare(), id: `wakes ${letGo}` });
      play.putOnPad(other.sounds[0] as Loop, 8);
      let wake = () => {};
      vi.mocked(player.unlock).mockReturnValue(new Promise((done) => { wake = done; }));
      const presses = [pressPad(8), pressPad(BASS)];
      // One that is let go of before it plays isn't the first.
      if (letGo) presses.push(pressPad(8));
      wake();
      await Promise.all(presses);
      expect([state(BASS), usePads.getState().bpm]).toEqual(['waiting', letGo ? pack.bpm : other.bpm]);
      vi.mocked(player.unlock).mockResolvedValue();
      play.leave();
    }
  });
  it('makes a sound anew after its loading was let go of or has failed', async () => {
    let reads = 0, answer: () => Promise<File> = () => new Promise(() => {});
    const door: Recording = { ...own(120, 1), id: 'slow door', file: () => { reads++; return answer(); } };
    play.putOnPad(door, 8);
    for (const letGo of [() => void pressPad(8), stopAll, () => { play.emptyPad(8); play.putOnPad(door, 8); }, () => play.leave()]) {
      void pressPad(8);
      await settle();
      expect(state(8)).toBe('waiting');
      letGo();
      await settle();
      const before = reads;
      void pressPad(8);
      await settle();
      expect(reads).toBeGreaterThan(before);
      stopAll();
    }
    answer = () => Promise.reject(new Error('Gone.'));
    await expect(pressPad(8)).rejects.toThrow('Gone.');
    expect(state(8)).toBe('silent');
    answer = async () => wav(1);
    await pressPad(8);
    go(0.2);
    expect(state(8)).toBe('playing');
  });
  it('another pack stops what played at the next bar', async () => {
    await push(DRUMS);
    go(0.5);
    const last = soon();
    play.choosePack(packs[1]!.id);
    expect(usePads.getState().pads[0]!.sound.id).toBe(packs[1]!.sounds[0]!.id);
    go(3);
    expect(Math.max(...starts(DRUMS))).toBeLessThan(frame(last + 2));
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe('recording', () => {
  it('puts each pad on a track of its own, where it was played, as one step, with the note starts that were heard', async () => {
    vi.spyOn(transport, 'position').mockReturnValue(5);
    recordOrStop();
    expect(usePads.getState().recording).toBe('first pad');
    const zero = soon();
    await push(BASS);
    go(3);
    await push(SHAKER);
    go(14);
    await push(BASS);
    go(2.5);
    recordOrStop();
    expect(usePads.getState().recording).toBe('stopping');
    go(2.2);
    const [, bass, shaker] = song().tracks;
    // The playhead was in the third bar, so it begins with the fourth, at 6 seconds.
    expect(bass!.regions.map((r) => [r.name, r.start, r.duration, r.loopLength])).toEqual([[sounds[BASS]!.name, 6, 18, 8]]);
    expect(shaker!.regions.map((r) => [r.name, r.start, r.duration, r.loopLength])).toEqual([[sounds[SHAKER]!.name, 10, 16, sounds[SHAKER]!.bars * 2]]);
    expect([song().tracks.length, studio().past.length, usePads.getState().recording]).toEqual([3, 1, 'off']);
    for (const [track, index] of [[bass!, BASS], [shaker!, SHAKER]] as const) {
      const clip = regionNotes(track.regions[0] as MidiRegion, { drums: track.kind === 'drums' });
      expect(starts(index)).toEqual(clip.map((n) => frame(zero + n.start - 6)));
    }
    expect(Object.values(usePads.getState().states).every((s) => s === 'silent')).toBe(true);
    studio().undo();
    expect(song().tracks).toHaveLength(1);
  });
  it('gives an empty song the tempo and key of the first loop', async () => {
    studio().open({ ...newProject('Empty'), bpm: 120, key: null });
    recordOrStop();
    await push(DRUMS);
    go(0.3);
    await push(BASS);
    const bar = 240 / pack.bpm;
    go(bar * 3.5 - 0.3);
    recordOrStop();
    go(bar);
    expect([song().bpm, song().key, studio().past.length]).toEqual([pack.bpm, 'Dm', 1]);
    expect(song().tracks.map((t) => t.regions.map((r) => [r.start / bar, r.duration / bar].map((x) => +x.toFixed(6))))).toEqual([[[0, 4]], [[1, 3]]]);
    studio().undo();
    expect([song().bpm, song().key, song().tracks.length]).toEqual([120, null, 0]);
  });
  it('a tempo or key that is set after the first loop wins, for what plays and for what is recorded', async () => {
    studio().open(bare());
    recordOrStop();
    await push(BASS);
    go(1);
    expect(usePads.getState().bpm).toBe(pack.bpm);
    tune(100, 'Am');
    const from = t;
    go(9);
    const pitches = loopNotes(sounds[BASS]!, 'Am', 100).map((n) => n.pitch), later = heard.filter((n) => n.frame > frame(from + 0.1));
    expect(later.length).toBeGreaterThan(3);
    expect(later.every((n) => pitches.includes(n.pitch))).toBe(true);
    expect(usePads.getState().bpm).toBeNull();
    // Also the one the song had before, and right before the end.
    tune(120);
    play.leave();
    expect([song().bpm, song().key, song().tracks[0]!.regions[0]!.loopLength]).toEqual([120, 'Am', 8]);
  });
  it('gives a song without clips its tempo before the song itself is recorded, from the same bar', async () => {
    const voice = newTrack('instrument', 'Voice');
    studio().open(addTrack(bare(), voice));
    let playhead = 4;
    vi.mocked(transport.position).mockImplementation(() => playhead);
    vi.spyOn(player, 'retime').mockImplementation((k) => { playhead *= k; });
    const begins = vi.spyOn(transport, 'play').mockResolvedValue();
    recordOrStop();
    await push(DRUMS);
    go(3);
    setArmed([voice.id]);
    await toggleRecording();
    const bar = 240 / pack.bpm;
    expect([useTransportState.getState().recording, song().bpm, state(DRUMS)]).toEqual([true, pack.bpm, 'silent']);
    expect(song().tracks[1]!.regions[0]!.start).toBeCloseTo(2 * bar);
    expect(begins.mock.calls[0]![0]).toBeCloseTo(2 * bar);
    await toggleRecording();
    setArmed([]);
  });
  it('a recording has its file with it, also when Record is pressed while it is read again for a new tempo', async () => {
    let slow = false;
    const door: Recording = { ...own(120, 2), id: 'read again', file: () => (slow ? new Promise(() => {}) : Promise.resolve(wav(2))) };
    play.putOnPad(door, 8);
    await push(8);
    go(1);
    slow = true;
    // Twice, so that the one before had no file of its own either.
    for (const bpm of [100, 90]) { tune(bpm); go(0.1); }
    recordOrStop();
    go(5);
    play.leave();
    expect(song().tracks[1]!.regions.length).toBeGreaterThan(0);
    expect(await soundFile(door.id)).toBeInstanceOf(Blob);
  });
  it('a loop that had begun before goes in with the rest of its round first', async () => {
    const zero = soon();
    await push(BASS);
    go(3);
    recordOrStop();
    expect(usePads.getState().recording).toBe('waiting');
    go(11.5);
    recordOrStop();
    go(2);
    const clips = song().tracks[1]!.regions as MidiRegion[];
    expect(clips.map((r) => [r.start, r.offset, r.duration, r.loopLength])).toEqual([[0, 4, 4, 0], [4, 0, 8, 0]]);
    const all = clips.flatMap((r) => regionNotes(r)).map((n) => frame(zero + 4 + n.start));
    const from = frame(zero + 4);
    // What was held already when it began goes on from there.
    expect([...new Set(all)].filter((f) => f > from)).toEqual(starts(BASS).filter((f) => f > from));
  });
  it('ends where the song is moved, and keeps what was played until then', async () => {
    const began = t;
    songTime = (at) => 2 + at - began;
    await push(DRUMS);
    recordOrStop();
    go(5);
    const at = t;
    songTime = (x) => 30.7 + x - at;
    go(0.1);
    const [clip] = song().tracks[1]!.regions;
    expect([usePads.getState().recording, clip!.start]).toEqual(['off', 4]);
    expect(clip!.duration).toBeCloseTo(3, 1);
    expect(state(DRUMS)).toBe('playing');
  });
  it('lets the loop of the song rest meanwhile', () => {
    recordOrStop();
    expect(instead.loops).toBe(false);
    recordOrStop();
    expect([instead.loops, studio().past.length, usePads.getState().recording]).toEqual([true, 0, 'off']);
  });
  it('is kept when the panel closes or the song is left', async () => {
    for (const end of [() => play.leave(), () => leaving.finish()]) {
      studio().open(begun());
      recordOrStop();
      await push(DRUMS);
      go(3);
      end();
      const [clip] = song().tracks[1]!.regions;
      expect(clip!.duration).toBeCloseTo(2.95, 1);
      expect([usePads.getState().recording, instead.loops]).toEqual(['off', true]);
    }
  });
  it('a recording comes along with its file, repeats in whole beats, and fades where it is cut', async () => {
    play.putOnPad(own(120, 1.96), 8);
    recordOrStop();
    await push(8);
    go(4.5);
    recordOrStop();
    go(2);
    const track = song().tracks[1]!, clip = track.regions[0] as AudioRegion;
    expect(clip).toMatchObject({ assetId: 'own 120 1.96', start: 0, duration: 6, loopLength: 2, fadeOut: 0.005 });
    expect([track.kind, track.volume, song().assets[clip.assetId]!.name, studio().past.length]).toEqual(['audio', 1, 'Door', 1]);
  });
  it('sounds as loud in the song as in the Looper', async () => {
    setLooper({ volume: 0.5 });
    recordOrStop();
    await push(DRUMS);
    go(1);
    recordOrStop();
    go(2);
    expect(song().tracks[1]!.volume).toBeCloseTo(0.175);
  });
});

describe('the panel', () => {
  const panel = () => { useLooper.setState({ open: true }); return show(LooperPanel, {}); };
  const pads = (p: ReturnType<typeof show>) => p.all('button').map((b) => String(attribute(b, 'aria-label'))).filter((n) => n.startsWith('Pad '));

  it('names every pad with its kind and what it does, and leaves eight to fill', async () => {
    const p = panel();
    expect(pads(p)).toHaveLength(16);
    expect(pads(p)[0]).toBe('Pad 1, Rim instead of snare, Drums');
    expect(pads(p)[8]).toBe('Pad 9, empty. Choose a sound');
    fire(p.get(pads(p)[0]!), 'onClick');
    await settle();
    expect(pads(p)[0]).toBe('Pad 1, Rim instead of snare, Drums, waiting');
    go(0.2);
    refresh();
    expect(pads(p)[0]).toBe('Pad 1, Rim instead of snare, Drums, playing');
    expect(attribute(p.get(pads(p)[0]!), 'aria-pressed')).toBe(true);
    expect(p.text()).toContain('Playing');
    p.close();
    expect(state(DRUMS)).toBe('silent');
  });
  it('is played with 1 to 8 and Q to I, and with MIDI pads, but only while it has the focus', async () => {
    play.putOnPad(sounds[KEYS]!, 8);
    const p = panel(), box = p.get('Looper');
    expect(focused.el).toBe(box);
    expect(press(box, '4', { code: 'Digit4' })).toEqual({ prevented: true, stopped: true });
    press(box, '4', { code: 'Digit4', repeat: true });
    press(box, 'q', { code: 'KeyQ' });
    await settle();
    expect([state(BASS), state(8)]).toEqual(['waiting', 'waiting']);
    // Everything else stays with the studio.
    expect(press(box, ' ', { code: 'Space' }).prevented).toBe(false);
    expect(press(box, '4', { code: 'Digit4', ctrlKey: true }).prevented).toBe(false);
    expect([controller.pad(36), controller.pad(35), controller.pad(52)]).toEqual([true, false, false]);
    await settle();
    expect(state(DRUMS)).toBe('waiting');
    box.blur();
    expect(controller.pad(36)).toBe(false);
  });
  it('says what recording does, and offers to stop it', async () => {
    const p = panel();
    fire(p.get('Record'), 'onClick');
    expect(p.text()).toContain('Recording begins with the first pad.');
    fire(p.get(pads(p)[0]!), 'onClick');
    await settle();
    go(0.3);
    refresh();
    expect(p.text()).toContain('Recording what you play.');
    fire(p.get('Stop recording'), 'onClick');
    expect(attribute(p.get('Stop recording'), 'disabled')).toBe(true);
    go(2);
    refresh();
    expect([p.find('Record') !== undefined, song().tracks.length]).toEqual([true, 2]);
  });
  it('has effects that are played with the keys, and says their values', async () => {
    const p = panel(), filter = p.get('Filter'), says = (name: string) => attribute(p.get(name), 'aria-valuetext');
    await push(DRUMS);
    expect([attribute(filter, 'role'), says('Filter'), says('Gate')]).toEqual(['slider', 'Off', 'Off']);
    filter.focus();
    expect(press(filter, 'ArrowLeft')).toEqual({ prevented: true, stopped: true });
    press(filter, 'ArrowLeft');
    expect(says('Filter')).toMatch(/^Low-pass \d+ Hz, resonance 20 %$/);
    press(filter, 'ArrowUp');
    expect(says('Filter')).toContain('resonance 30 %');
    press(filter, 'Escape');
    expect([says('Filter'), play.useHeld.getState().filter]).toEqual(['Off', null]);
    // Nothing to let go of: the key is for others.
    expect(press(filter, 'Escape').prevented).toBe(false);
    press(p.get('Gate'), 'ArrowRight');
    expect(says('Gate')).toBe('1/8 triplet, depth 100 %');
    // The keys of the pads work there too.
    press(p.get('Gate'), '4', { code: 'Digit4' });
    await settle();
    expect(state(BASS)).not.toBe('silent');
    p.close();
    expect(play.useHeld.getState()).toEqual({ filter: null, gate: null, stutter: null, tape: false });
  });
  it('lets go of a field with the finger or the focus, unless Hold is on', () => {
    const p = panel(), filter = p.get('Filter'), at = () => play.useHeld.getState().filter;
    const finger = { pointerId: 7, clientX: 60, clientY: 100 };
    fire(filter, 'onPointerDown', finger);
    expect(at()).toEqual({ x: 0.1, y: 0.5 });
    fire(filter, 'onPointerMove', { ...finger, pointerId: 8, clientX: 600 });
    expect(at()!.x).toBe(0.1);
    fire(filter, 'onPointerUp', finger);
    expect(at()).toBeNull();
    filter.focus();
    press(filter, 'ArrowRight');
    filter.blur();
    expect(at()).toBeNull();
    fire(p.get('Hold Filter'), 'onClick');
    fire(filter, 'onPointerDown', finger);
    fire(filter, 'onPointerUp', finger);
    expect([at()?.x, attribute(p.get('Hold Filter'), 'aria-pressed'), attribute(p.get('Hold Gate'), 'aria-pressed')]).toEqual([0.1, true, false]);
    fire(p.get('Hold Filter'), 'onClick');
    expect(at()).toBeNull();
  });
  it('folds the effects away, lets go of them then, and remembers it', () => {
    const p = panel(), open = () => attribute(p.get('Effects'), 'aria-expanded');
    expect([open(), p.find('Filter') !== undefined]).toEqual([true, true]);
    fire(p.get('Hold Filter'), 'onClick');
    press(p.get('Filter'), 'ArrowLeft');
    expect(play.useHeld.getState().filter).not.toBeNull();
    fire(p.get('Effects'), 'onClick');
    expect([open(), p.find('Filter'), play.useHeld.getState().filter]).toEqual([false, undefined, null]);
    expect(JSON.parse(localStorage.getItem('openlab:looper')!).effects).toBe(false);
    p.close();
    // Not chosen yet: folded on a phone.
    setLooper({ effects: null });
    useView.setState({ size: 'phone' });
    const small = panel();
    expect(attribute(small.get('Effects'), 'aria-expanded')).toBe(false);
    fire(small.get('Effects'), 'onClick');
    expect(small.find('Filter')).toBeDefined();
  });
  it('stutters and stops the tape while a key or finger is down', async () => {
    const p = panel(), held = play.useHeld.getState;
    await push(DRUMS);
    const stutter = p.get('Stutter'), tape = p.get('Tape stop');
    stutter.focus();
    expect(press(stutter, ' ')).toEqual({ prevented: true, stopped: true });
    expect([held().stutter, attribute(stutter, 'aria-pressed')]).toEqual(['eighthNote', true]);
    press(stutter, ' ', { repeat: true });
    fire(stutter, 'onKeyUp', { key: ' ', type: 'keyup' });
    expect(held().stutter).toBeNull();
    fire(p.get('Stutter in 1/16 instead of 1/8'), 'onClick');
    fire(stutter, 'onPointerDown');
    expect(held().stutter).toBe('sixteenthNote');
    fire(stutter, 'onPointerUp');
    expect(held().stutter).toBeNull();
    press(tape, 'Enter');
    expect(held().tape).toBe(true);
    tape.focus();
    tape.blur();
    expect(held().tape).toBe(false);
    // Those who can only click.
    fire(tape, 'onClick', { detail: 0 });
    expect(held().tape).toBe(true);
    fire(tape, 'onClick', { detail: 0 });
    expect(held().tape).toBe(false);
  });
  it('records the effects with the loops, at the beat they were played, and says what it leaves out', async () => {
    vi.mocked(transport.position).mockReturnValue(5);
    const p = panel();
    expect(p.text()).not.toContain('Not recorded');
    recordOrStop();
    refresh();
    expect(p.text()).toContain('Not recorded');
    const zero = soon();
    await push(DRUMS);
    await push(BASS);
    go(1);
    const from = t - zero + 6;
    play.hold({ gate: { x: 0.3, y: 1 } });
    go(1);
    play.hold({ gate: null, tape: true });
    go(0.5);
    recordOrStop();
    go(3);
    const [, ...made] = song().tracks;
    expect(made).toHaveLength(2);
    expect(studio().past).toHaveLength(1);
    for (const track of made) {
      expect(track.effects.map((e) => [e.type, e.params.period])).toEqual([['chopper', 'eighthNote']]);
      const points = track.automation[`fx:${track.effects[0]!.id}:depth`]!;
      expect(points.map((x) => x.value)).toEqual([0, 1, 1, 0]);
      expect(points[0]!.time).toBeCloseTo(from);
      expect(points[3]!.time).toBeCloseTo(from + 1);
    }
  });
  it('leaves out a stutter that was held before the recording began, says so, and records the next one', async () => {
    const p = panel(), count = () => p.text().split('Not recorded').length - 1;
    await push(DRUMS);
    go(0.5);
    play.hold({ stutter: 'eighthNote' });
    recordOrStop();
    refresh();
    // The tape stop always says it.
    expect(count()).toBe(2);
    go(3);
    refresh();
    expect(count()).toBe(2);
    play.hold({ stutter: null });
    refresh();
    expect(count()).toBe(1);
    go(1);
    play.hold({ stutter: 'eighthNote' });
    refresh();
    expect(count()).toBe(1);
    go(0.5);
    play.hold({ stutter: null });
    recordOrStop();
    go(3);
    const track = song().tracks[1]!, mute = track.effects.find((e) => e.type === 'gain')!;
    const points = track.automation[`fx:${mute.id}:gain`]!;
    expect(points.map((x) => x.value)).toEqual([0, -60, -60, 0]);
    expect(points[2]!.time - points[0]!.time).toBeCloseTo(0.5);
  });
  it('letting go of a stutter also silences the one in the tempo from before', async () => {
    const quiet = vi.spyOn(LooperEffects.prototype, 'end'), at = () => quiet.mock.calls.filter(([when]) => when <= t);
    await push(DRUMS);
    go(0.5);
    play.hold({ stutter: 'eighthNote' });
    tune(100);
    go(0.5);
    expect(at()).toHaveLength(0);
    play.hold({ stutter: null });
    expect(at()).toHaveLength(1);
    expect((quiet.mock.contexts.at(-1) as InstanceType<typeof LooperEffects>).bpm).toBe(120);
  });
  it('Stop all and closing let go of everything, Hold included, and at rest no effect runs', async () => {
    const gone = vi.spyOn(LooperEffects.prototype, 'dispose');
    const p = panel(), pressed = () => attribute(p.get('Hold Gate'), 'aria-pressed');
    const latch = () => { fire(p.get('Hold Gate'), 'onClick'); press(p.get('Gate'), 'ArrowRight'); play.hold({ tape: true }); };
    for (const end of [stopAll, () => play.leave()]) {
      gone.mockClear();
      await push(DRUMS);
      go(0.5);
      latch();
      expect(pressed()).toBe(true);
      end();
      refresh();
      expect([pressed(), play.useHeld.getState()]).toEqual([false, { filter: null, gate: null, stutter: null, tape: false }]);
      go(8);
      expect([gone.mock.calls.length, vi.getTimerCount()]).toEqual([1, 0]);
    }
    // Let go of only after the last sound.
    gone.mockClear();
    await push(DRUMS);
    latch();
    await push(DRUMS);
    go(8);
    expect(gone).not.toHaveBeenCalled();
    fire(p.get('Hold Gate'), 'onClick');
    play.hold({ tape: false });
    go(1);
    expect([gone.mock.calls.length, vi.getTimerCount()]).toEqual([1, 0]);
  });
  it('Escape anywhere lets go of everything, and a finger that is still down doesn\'t bring it back', () => {
    const p = panel(), filter = p.get('Filter'), held = play.useHeld.getState;
    fire(p.get('Hold Gate'), 'onClick');
    press(p.get('Gate'), 'ArrowRight');
    fire(filter, 'onPointerDown', { pointerId: 7, clientX: 60 });
    play.hold({ stutter: 'eighthNote' });
    p.get('Stop all').focus();
    expect(press(p.get('Stop all'), 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(held()).toEqual({ filter: null, gate: null, stutter: null, tape: false });
    expect(attribute(p.get('Hold Gate'), 'aria-pressed')).toBe(false);
    fire(filter, 'onPointerMove', { pointerId: 7, clientX: 90 });
    expect(held().filter).toBeNull();
    // With nothing held it is for others.
    expect(press(p.get('Stop all'), 'Escape').prevented).toBe(false);
  });
  it('when the window loses the focus, only what Hold keeps stays', () => {
    const p = panel(), held = play.useHeld.getState;
    fire(p.get('Hold Gate'), 'onClick');
    press(p.get('Gate'), 'ArrowRight');
    fire(p.get('Filter'), 'onPointerDown', { pointerId: 7, clientX: 60 });
    play.hold({ stutter: 'eighthNote', tape: true });
    window.dispatchEvent(new Event('blur'));
    expect(held()).toMatchObject({ filter: null, stutter: null, tape: false });
    expect(held().gate).not.toBeNull();
  });
  it('says which tempo it plays while the song says another', async () => {
    studio().open(bare());
    const p = panel(), says = `Playing at ${pack.bpm} bpm, like the first loop.`;
    expect(p.text()).not.toContain('Playing at');
    await push(DRUMS);
    expect(p.text()).toContain(says);
    tune(100);
    go(0.1);
    refresh();
    expect(p.text()).not.toContain('Playing at');
  });
  it('keeps the focus when the button that was pressed goes away or rests', async () => {
    play.putOnPad(own(null), 8);
    const p = panel(), box = p.get('Looper');
    const use = (name: string) => { const el = p.get(name); el.focus(); fire(el, 'onClick'); };
    use('Take Door off pad 9');
    expect([usePads.getState().pads[8], focused.el === box]).toEqual([null, true]);
    use('Record');
    await push(DRUMS);
    go(0.3);
    refresh();
    use('Stop recording');
    expect([usePads.getState().recording, focused.el === box]).toEqual(['stopping', true]);
  });
  it('takes loops and recordings onto the first empty pad, and off again', () => {
    expect([play.fitsPad(sounds[0]!), play.fitsPad(own(null)), play.fitsPad(singles[0]!)]).toEqual([true, true, false]);
    play.addToLooper(own(null));
    expect([useLooper.getState().open, usePads.getState().pads[8]!.sound.name]).toEqual([true, 'Door']);
    const p = panel();
    expect(pads(p)[8]).toBe('Pad 9, Door, Recording');
    fire(p.get('Take Door off pad 9'), 'onClick');
    expect(usePads.getState().pads[8]).toBeNull();
    for (let i = 0; i < 9; i++) play.addToLooper(sounds[0]!);
    expect(useToasts.getState().toasts.at(-1)!.text).toContain('are full');
    studio().open({ ...begun(), id: 'next' });
    expect(usePads.getState().pads.slice(8)).toEqual(Array(8).fill(null));
  });
  it('is reached from a pack, from the menu of a sound and by dragging one there', async () => {
    useSounds.setState({ open: true });
    const sound = packs[1]!.sounds[0]!, p = show(SoundsPanel, { placeOf: () => undefined });
    fire(p.get('Packs'), 'onClick');
    fire(p.get(new RegExp(`^${packs[1]!.name}`)), 'onClick');
    fire(p.get('Play in the Looper'), 'onClick');
    expect([useLooper.getState().open, usePads.getState().packId]).toEqual([true, packs[1]!.id]);
    fire(p.get(`More for ${sound.name}`), 'onClick');
    menu.find((m) => m.label === 'Add to the Looper')!.run();
    expect(usePads.getState().pads[8]!.sound.id).toBe(sound.id);
    // Onto a pad of the lower half, whatever is on it.
    class Spot extends EventTarget {
      dataset = { loopPad: '10' };
      classList = { add() {}, remove() {} };
      closest(what: string) { return what === '[data-loop-pad]' ? this : null; }
    }
    const Before = globalThis.Element;
    vi.stubGlobal('Element', Spot);
    const drop = () => {
      const e = Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: {} });
      Object.defineProperty(e, 'target', { get: () => new Spot() });
      window.dispatchEvent(e);
    };
    const transfer = { dataTransfer: { setData() {}, setDragImage() {} } } as never;
    startDrag(transfer, singles[0]!);
    drop();
    expect(usePads.getState().pads[10]).toBeNull();
    startDrag(transfer, sound);
    drop();
    expect(usePads.getState().pads[10]!.sound.id).toBe(sound.id);
    vi.stubGlobal('Element', Before);
  });
  it('takes files from the computer on its lower pads: they are kept, and what is no sound changes nothing', async () => {
    // The storage waits for the real ones.
    vi.useRealTimers();
    showLooper();
    const p = show(LooperPanel, {}), before = song();
    play.putOnPad(sounds[0]!, 12);
    refresh();
    class Spot { dataset = { loopPad: '11' }; classList = { add() {}, remove() {} }; closest() { return this; } }
    const Before = globalThis.Element;
    vi.stubGlobal('Element', Spot);
    const drop = (...files: File[]) => {
      let handled = false;
      fire(p.get('Your own choice'), 'onDrop', { target: new Spot(), dataTransfer: { types: ['Files'], files, items: [] }, preventDefault: () => { handled = true; } });
      return handled;
    };
    const own = () => usePads.getState().pads.slice(8).map((x) => x?.sound.name ?? '');
    try {
      expect(drop(new File(['no sound'], 'notes.txt'))).toBe(true);
      await vi.waitFor(() => expect(useToasts.getState().toasts.map((x) => x.text).join()).toContain('"notes.txt" can\'t be read as sound'));
      expect(own()).toEqual(['', '', '', '', sounds[0]!.name, '', '', '']);
      drop(new File([wav(1)], 'a.wav'), new File([wav(1)], 'b.wav'));
      await vi.waitFor(() => expect(own()).toEqual(['', '', '', 'a', sounds[0]!.name, 'b', '', '']));
      expect(song()).toBe(before);
    } finally { vi.stubGlobal('Element', Before); vi.useFakeTimers(); }
  });
  it('takes turns with the dock, and on a phone with the other panels', () => {
    useView.setState({ dockOpen: true });
    showLooper();
    expect([useView.getState().dockOpen, useLooper.getState().open]).toEqual([false, true]);
    useView.setState({ dockOpen: true });
    expect(useLooper.getState().open).toBe(false);
    useSounds.setState({ open: true });
    showLooper();
    expect(useSounds.getState().open).toBe(true);
    useView.setState({ size: 'phone', dockOpen: false });
    showLooper();
    useView.setState({ dockOpen: true });
    expect([useSounds.getState().open, useLooper.getState().open]).toEqual([false, true]);
    // Somebody choosing sounds there stays with them.
    closeLooper();
    play.addToLooper(own(null));
    expect(useLooper.getState().open).toBe(false);
    expect(useToasts.getState().toasts.at(-1)!.actions![0]!.label).toBe('Open the Looper');
  });
});
