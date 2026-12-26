/** Voice training: what counts as sung, voice types, warm-ups, breathing, and who may hold the microphone. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, press, refresh, settle, show } from './dock-kit.ts';
import {
  breathAt, breathing, centsWords, closestVoices, isSure, noteAt, rangeFinder, roundsIn, setRanges, sizeOf, spanOf, sungNote, TEMPOS, timesOf, type Tempo, USUAL, useRanges, WARM_UPS,
} from '../src/ui/voice/voice.ts';

/** The page's frames, run by hand. */
let frame = (_: number): void => {};
Object.assign(globalThis, { requestAnimationFrame: (f: typeof frame) => { frame = f; return 1; } });
const { VoiceDialog } = await import('../src/ui/voice/VoiceDialog.tsx');
const { recorder, useInput } = await import('../src/ui/inputs.ts');
const { player, useTransportState } = await import('../src/ui/session.ts');

const RATE = 44100;
const sine = (note: number, level = 0.2, length = 4096) => Float32Array.from({ length }, (_, i) => level * Math.sin((2 * Math.PI * 440 * 2 ** ((note - 69) / 12) * i) / RATE));

describe('the range', () => {
  /** Readings every 50 ms: each part is a note, or none, for so many seconds. */
  const sing = (...parts: [note: number | null | ((part: number) => number), seconds: number, sure?: boolean][]) => {
    const find = rangeFinder();
    let at = 0;
    let found = null as ReturnType<typeof find>;
    for (const [note, seconds, sure] of parts) {
      const count = Math.round(seconds / 0.05);
      for (let i = 0; i < count; i++) found = find(typeof note === 'function' ? note(i / count) : note, at += 0.05, sure);
    }
    return found;
  };
  it('counts notes held for 0.4 s, also with vibrato', () => {
    expect(sing([48, 0.6], [null, 0.3], [65, 0.6])).toEqual({ low: 48, high: 65 });
    expect(sing([(p) => 60 + 0.4 * Math.sin(p * 40), 1])).toEqual({ low: 60, high: 60 });
  });
  it('leaves out short notes, noises and wobbles of more than 50 cents', () => {
    expect(sing([55, 0.6], [null, 0.3], [40, 0.3], [null, 0.3], [80, 0.35])).toEqual({ low: 55, high: 55 });
    let seed = 1;
    expect(sing([() => 40 + (seed = (seed * 16807) % 2147483647) % 40, 5])).toBeNull();
    expect(sing([(p) => 60 + (Math.round(p * 20) % 2 ? 0.7 : -0.7), 1])).toBeNull();
    // Two halves of 0.2 s with a break between them are not one note.
    expect(sing([60, 0.25], [null, 0.1], [60, 0.25])).toBeNull();
  });
  it('follows a slow glide but not a quick one', () => {
    expect(sing([48, 0.5], [(p) => 48 + 12 * p, 8], [60, 0.5])).toEqual({ low: 48, high: 60 });
    expect(sing([(p) => 48 + 24 * p, 1])).toBeNull();
  });
  it('leaves out octave errors, however long they stay, also after a breath', () => {
    expect(sing([55, 0.6], [67, 1], [55, 0.3], [43, 1], [55, 0.5])).toEqual({ low: 55, high: 55 });
    for (const off of [12, 19, 24, -12, -19]) expect(sing([60, 0.6], [null, 0.5], [60 + off, 1])).toEqual({ low: 60, high: 60 });
    expect(sing([55, 0.6], [null, 0.5], [67, 0.3], [(p) => 67 + 4 * p, 3])).toEqual({ low: 55, high: 55 });
    // The wrong one came first.
    expect(sing([67, 0.6], [null, 0.5], [55, 0.6, true])).toEqual({ low: 55, high: 55 });
    // An error at the very beginning doesn't make the true note doubtful.
    expect(sing([67, 0.05], [55, 0.6])).toEqual({ low: 55, high: 55 });
  });
  it('counts an octave that is sure, or reached by a glide or notes in between', () => {
    expect(sing([55, 0.6, true], [null, 0.5], [67, 0.6, true])).toEqual({ low: 55, high: 67 });
    expect(sing([55, 0.6], [null, 0.5], [(p) => 55 + 12 * p, 0.6], [67, 0.6])).toEqual({ low: 55, high: 67 });
    expect(sing([55, 0.6], [null, 0.5], [59, 0.6], [null, 0.5], [63, 0.6], [null, 0.5], [67, 0.6])).toEqual({ low: 55, high: 67 });
  });
  it('tells octave errors and the hum of the mains by their sound', () => {
    /** Half a second each, with a break after it: the level of every partial. */
    const listen = (...sounds: [hz: number, partials: number[]][]) => {
      const find = rangeFinder();
      let at = 0;
      let found = null as ReturnType<typeof find>;
      for (const [hz, partials] of sounds) {
        const frame = Float32Array.from({ length: 4096 }, (_, i) => partials.reduce((sum, level, k) => sum + level * Math.sin((2 * Math.PI * hz * (k + 1) * i) / RATE), 0));
        const note = sungNote(frame, RATE)!;
        heardNotes.push(Math.round(note));
        for (let i = 0; i < 12; i++) found = find(note, at += 0.05, isSure(frame, RATE, note));
        at += 0.5;
      }
      return found;
    };
    const heardNotes: number[] = [];
    const voice = [0.2, 0.1, 0.05], loudSecond = [0.02, 0.3, 0.005], loudThird = [0.01, 0.01, 0.3];
    expect(listen([220, voice], [220, loudSecond])).toEqual({ low: 57, high: 57 });
    expect(listen([220, loudSecond], [220, voice])).toEqual({ low: 57, high: 57 });
    expect(listen([220, voice], [220, loudThird])).toEqual({ low: 57, high: 57 });
    // The detector did take them for the octave and the twelfth.
    expect(heardNotes).toEqual([57, 69, 69, 57, 57, 76]);
    expect(listen([220, voice], [440, voice], [110, voice])).toEqual({ low: 45, high: 69 });
    for (const hum of [50, 60, 100, 120]) expect(listen([hum, [0.02, 0.01]], [220, voice], [hum, [0.02, 0.01]])).toEqual({ low: 57, high: 57 });
  });
  it('hears a voice, but no hum below it and nothing quiet', () => {
    expect(sungNote(sine(50), RATE)).toBeCloseTo(50, 1);
    expect([sungNote(sine(31), RATE), sungNote(sine(50, 0.001), RATE), sungNote(new Float32Array(4096), RATE)]).toEqual([null, null, null]);
  });
  it('says its size, and which voices are closest', () => {
    expect([sizeOf({ low: 48, high: 75 }), sizeOf({ low: 48, high: 60 }), sizeOf({ low: 48, high: 49 })]).toEqual(['2 octaves and 3 semitones', '1 octave', '1 semitone']);
    expect([40, 45, 48, 53, 57, 60].map((low) => closestVoices({ low, high: low + 24 }))).toEqual([['Bass'], ['Baritone'], ['Tenor'], ['Alto'], ['Mezzo-soprano'], ['Soprano']]);
    expect(closestVoices({ low: 52, high: 64 })).toEqual(['Baritone', 'Tenor']);
  });
  it('keeps the last ten', () => {
    setRanges(Array.from({ length: 12 }, (_, i) => ({ low: 48, high: 60, at: 100 - i })));
    expect(useRanges.getState().ranges.map((r) => r.at)).toEqual([100, 99, 98, 97, 96, 95, 94, 93, 92, 91]);
  });
});

describe('warm-ups', () => {
  it.each(WARM_UPS.map((w) => [w.name, w] as const))('%s stays in the range, up a semitone at a time and back', (_, w) => {
    for (const range of [...Object.values(USUAL), { low: 50, high: 50 + spanOf(w) }]) {
      const rounds = roundsIn(w, range);
      const all = rounds.flatMap((r) => w.steps.flatMap((s) => [r + s.note, r + (s.to ?? s.note)]));
      expect([Math.min(...all), Math.max(...all)]).toEqual([range.low, range.high]);
      expect(rounds.slice(1).every((r, i) => Math.abs(r - rounds[i]!) === 1)).toBe(true);
      expect([rounds[0], rounds.at(-1)]).toEqual([range.low, range.low]);
    }
    expect(roundsIn(w, { low: 50, high: 49 + spanOf(w) })).toEqual([]);
  });
  it('knows what to sing at any time, also in the middle of a glide', () => {
    const { notes, seconds } = timesOf(WARM_UPS.find((w) => w.id === 'glide')!, 'slow');
    expect([0.5, 2, 3.5, 5, 6.5, 7.5].map((t) => noteAt(notes, t))).toEqual([0, 6, 12, 6, 0, null]);
    expect(seconds).toBe(9);
    const lengths = (Object.keys(TEMPOS) as Tempo[]).map((t) => timesOf(WARM_UPS[0]!, t).seconds);
    expect(lengths).toEqual([...lengths].sort((a, b) => b - a));
  });
  it('says how far off a voice is', () => {
    expect([centsWords(-23.4), centsWords(40), centsWords(4), centsWords(-0.2)]).toEqual(['23 cents too low', '40 cents too high', 'On the note (+4 cents)', 'On the note (0 cents)']);
  });
});

it('breathes in time, for any number of rounds', () => {
  const [box, long, sss] = breathing(30).map((p) => p.steps);
  const words = (steps: typeof box, ...at: number[]) => at.map((t) => { const b = breathAt(steps!, t); return `${steps![b.index]!.word} ${b.left} ${b.full}`; });
  expect(words(box, 0, 2, 4, 8, 10, 12, 15.5, 16)).toEqual(['In 4 0', 'In 2 0.5', 'Hold 4 1', 'Out 4 1', 'Out 2 0.5', 'Hold 4 0', 'Hold 1 0', 'In 4 0']);
  expect(words(long, 4, 11, 19 * 100 + 11)).toEqual(['Hold 7 1', 'Out 8 1', 'Out 8 1']);
  expect(words(sss, 4, 33.5, 34)).toEqual(['Out 30 1', `Out 1 ${1 - 29.5 / 30}`, 'In 4 0']);
});

describe('the dialog', () => {
  const mic = { asked: 0, open: false, refuse: false };
  let clock = 0;
  let heard = 48;
  beforeEach(() => {
    Object.assign(mic, { asked: 0, open: false, refuse: false });
    clock = 0;
    setRanges([]);
    useInput.setState({ armed: [] });
    useTransportState.setState({ recording: false });
    Object.defineProperty(recorder, 'isOpen', { get: () => mic.open, configurable: true });
    const input = new GainNode(player.ctx);
    Object.defineProperty(recorder, 'input', { get: () => (mic.open ? input : null), configurable: true });
    Object.defineProperty(player.ctx, 'currentTime', { get: () => clock, configurable: true });
    Object.assign(recorder, {
      open: async () => { mic.asked++; if (mic.refuse) throw new Error('Not allowed.'); mic.open = true; },
      close: () => { mic.open = false; },
    });
    vi.spyOn(player, 'unlock').mockResolvedValue();
    vi.spyOn(AnalyserNode.prototype, 'getFloatTimeDomainData').mockImplementation((to) => { to.set(sine(heard, 0.2, to.length)); });
  });
  afterEach(() => { closeAll(); vi.restoreAllMocks(); });
  const started = async () => { for (let i = 0; i < 5; i++) await settle(); };

  it('asks for the microphone only at Start, and lets go of it when it closes or the tab is left', async () => {
    const s = show(VoiceDialog, {});
    fire(s.get('Warm-ups'), 'onClick');
    fire(s.get('Breathing'), 'onClick');
    fire(s.get('Start'), 'onClick');
    fire(s.get('Your range'), 'onClick');
    await started();
    expect(mic.asked).toBe(0);
    fire(s.get('Start'), 'onClick');
    await started();
    expect(mic).toMatchObject({ asked: 1, open: true });
    fire(s.get('Breathing'), 'onClick');
    expect(mic.open).toBe(false);
    fire(s.get('Warm-ups'), 'onClick');
    fire(s.get('Start'), 'onClick');
    await started();
    expect(mic).toMatchObject({ asked: 2, open: true });
    s.close();
    expect(mic.open).toBe(false);
  });

  it('measures a range, keeps it, and forgets it with a way back', async () => {
    const s = show(VoiceDialog, {});
    fire(s.get('Start'), 'onClick');
    await started();
    let now = 1000;
    const hold = (note: number) => { heard = note; for (let i = 0; i < 12; i++) { frame(now += 51); refresh(); } now += 400; };
    hold(48); hold(67);
    expect(s.text()).toMatch(/G4.*Lowest.*C3.*Highest.*G4/);
    fire(s.get('Done'), 'onClick');
    expect(mic.open).toBe(false);
    expect(s.text()).toContain('C3 to G4');
    expect(s.text()).toMatch(/1 octave and 7 semitones, closest to Baritone and Tenor/);
    expect(s.all('[role=status]')[0]!.words).toBe('Measured: C3 to G4, 1 octave and 7 semitones, closest to Baritone and Tenor.');
    expect(JSON.parse(localStorage.getItem('openlab:voice')!)).toMatchObject([{ low: 48, high: 67 }]);
    fire(s.get('Forget my range'), 'onClick');
    expect(localStorage.getItem('openlab:voice')).toBe('[]');
    const { useToasts } = await import('../src/ui/toast.ts');
    useToasts.getState().toasts.at(-1)!.actions![0]!.run();
    expect(useRanges.getState().ranges).toHaveLength(1);
  });

  it('plays without a microphone, pauses, goes on with the same round, and says how the voice is', async () => {
    const s = show(VoiceDialog, {});
    fire(s.get('Warm-ups'), 'onClick');
    mic.refuse = true;
    fire(s.get('Start'), 'onClick');
    await started();
    expect(s.text()).toContain('Not allowed. The warm-up only plays for now.');
    const { seconds } = timesOf(WARM_UPS[0]!, 'normal');
    clock = 0.3 + seconds * 1.05;
    frame(1000); refresh();
    expect(s.text()).toContain('Round 2 of 35');
    fire(s.get('Pause'), 'onClick');
    clock += 100;
    frame(2000); refresh();
    fire(s.get('Go on'), 'onClick');
    await started();
    clock += 0.35;
    frame(3000); refresh();
    expect(s.text()).toContain('Round 2 of 35');
    fire(s.get('Stop'), 'onClick');
    mic.refuse = false;
    fire(s.get('Start'), 'onClick');
    await started();
    fire(s.get('Pause'), 'onClick');
    expect(mic.open).toBe(false);
    const { asked } = mic;
    const tones = vi.spyOn(player.ctx, 'createOscillator');
    fire(s.get('Go on'), 'onClick');
    await started();
    expect(mic).toMatchObject({ asked: asked + 1, open: true });
    clock += 0.3 + 0.2;
    heard = 47.7;
    frame(4000); refresh();
    expect(s.text()).toMatch(/C3: 30 cents too low/);
    // The page is hidden: no more frames, only the end of the last tone.
    clock += seconds * 35;
    (tones.mock.results.at(-1)!.value as { onended: () => void }).onended(); refresh();
    expect([s.text().includes('Finished.'), mic.open]).toEqual([true, false]);
  });

  it('doesn\'t start while something is being recorded, and has arrow keys between its tabs', async () => {
    const s = show(VoiceDialog, {});
    useTransportState.setState({ recording: true });
    fire(s.get('Start'), 'onClick');
    await started();
    expect([mic.asked, s.text().includes('Stop recording first')]).toEqual([0, true]);
    useTransportState.setState({ recording: false });
    press(s.get('Your range'), 'ArrowLeft');
    expect(s.all('[role=tab]').map((t) => attribute(t, 'aria-selected'))).toEqual([false, false, true]);
  });
});
