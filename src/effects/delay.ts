import { db, dryWet, effect, flag, glide, notePick, num, pick, series, type Graph } from './kit.ts';

const LONGEST = 10;
const FEEDBACK = 0.97;

/**
 * Two delay lines, one per side, with filters in the loop. `spread` 0 keeps left and right apart;
 * at 1 the sound enters on the left, or on `both` sides, and every repeat changes sides.
 */
function echo(g: Graph) {
  const input = g.stereo();
  const split = g.split();
  const loop = g.split();
  const merge = g.merge();
  const low = g.biquad('highpass', 10, -3);
  const high = g.biquad('lowpass', 20000, -3);
  const lines = [g.delay(0.3, LONGEST), g.delay(0.3, LONGEST)];
  const enter = [0, 1, 2, 3].map(() => g.gain());
  const straight = [g.gain(), g.gain()];
  const cross = [g.gain(), g.gain()];
  input.connect(split);
  split.connect(enter[0]!, 0);
  split.connect(enter[1]!, 1);
  split.connect(enter[2]!, 1);
  split.connect(enter[3]!, 0);
  series(enter[0]!, lines[0]!);
  series(enter[1]!, lines[1]!);
  series(enter[2]!, lines[0]!);
  series(enter[3]!, lines[1]!);
  lines.forEach((line, i) => {
    line.connect(merge, 0, i);
    loop.connect(straight[i]!, i);
    loop.connect(cross[i]!, i);
    straight[i]!.connect(line);
    cross[i]!.connect(lines[1 - i]!);
  });
  series(merge, low, high, loop);
  return {
    input,
    output: high,
    time(seconds: number, at: number, offset = 0) {
      // At zero, Web Audio still enforces a processing block of delay inside the feedback loop.
      const t = (s: number) => Math.min(LONGEST, Math.max(0, s));
      glide(lines[0]!.delayTime, t(seconds), at, 0.05);
      glide(lines[1]!.delayTime, t(seconds + offset), at, 0.05);
    },
    repeat(feedback: number, spread: number, at: number, both = false) {
      const f = Math.min(FEEDBACK, feedback);
      glide(enter[0]!.gain, 1 - spread / 2, at);
      glide(enter[1]!.gain, 1 - (both ? spread / 2 : spread), at);
      glide(enter[2]!.gain, spread / 2, at);
      glide(enter[3]!.gain, both ? spread / 2 : 0, at);
      straight.forEach((s) => glide(s.gain, f * (1 - spread), at));
      cross.forEach((c) => glide(c.gain, f * spread, at));
    },
    lowCut: (hz: number, at: number) => glide(low.frequency, hz, at),
    highCut: (hz: number, at: number) => glide(high.frequency, hz, at),
  };
}

const simpleEcho = effect({
  id: 'echo', name: 'Echo', category: 'delay', bandlab: ['delay', 'beatSyncDelay2'],
  bandlabDefaults: { beatSyncDelay2: { delayUnitSelection: 'syncDelay' } },
  about: 'Repeats that get darker each time, free or locked to the beat.',
  params: [
    num('delayTime', 'Time', 0, 5, 0.35, 's', 'log'), notePick('syncDelay', 'Note'),
    pick('delayUnitSelection', 'Timing', { delayTime: 'Seconds', syncDelay: 'Notes' }), num('feedback', 'Feedback', 0, 1, 0.4),
    num('cutoff', 'High Cut', 200, 20000, 5000, 'Hz', 'log'), num('dryWetMix', 'Mix', 0, 1, 0.3),
  ],
  build(g) {
    const e = echo(g);
    const mix = dryWet(g, e);
    return {
      input: mix.input, output: mix.output,
      on: {
        'delayTime syncDelay delayUnitSelection': (at) => e.time(g.s('delayUnitSelection') === 'syncDelay' ? g.note('syncDelay') : g.n('delayTime'), at),
        feedback: (at) => e.repeat(g.n('feedback'), 0, at),
        cutoff: (at) => e.highCut(g.n('cutoff'), at),
        dryWetMix: (at) => mix.round(g.n('dryWetMix'), at),
      },
    };
  },
});

const studioDelay = effect({
  id: 'studio-delay', name: 'Studio Delay', category: 'delay', bandlab: ['ddelay'],
  about: 'Clean repeats with both ends trimmed, as wide or narrow as you like.',
  params: [
    num('time', 'Time', 0.001, 5, 0.3, 's', 'log'), num('regen', 'Feedback', 0, 100, 30, '%'), num('dry', 'Dry', 0, 100, 100, '%'),
    num('wet', 'Wet', 0, 100, 30, '%'), num('level', 'Level', -24, 12, 0, 'dB'), num('hpf', 'Low Cut', 20, 5000, 235, 'Hz', 'log'),
    num('lpf', 'High Cut', 500, 20000, 8000, 'Hz', 'log'), flag('stereo', 'Side to Side'),
  ],
  build(g) {
    const e = echo(g);
    const mix = dryWet(g, e);
    const out = g.gain();
    mix.output.connect(out);
    return {
      input: mix.input, output: out,
      on: {
        time: (at) => e.time(g.n('time'), at),
        'regen stereo': (at) => e.repeat(g.n('regen') / 100, g.b('stereo') ? 1 : 0, at),
        dry: (at) => glide(mix.dry, g.n('dry') / 100, at),
        wet: (at) => glide(mix.wet, g.n('wet') / 100, at),
        level: (at) => glide(out.gain, db(g.n('level')), at),
        hpf: (at) => e.lowCut(g.n('hpf'), at),
        lpf: (at) => e.highCut(g.n('lpf'), at),
      },
    };
  },
});

const wideDelay = effect({
  id: 'wide-delay', name: 'Wide Delay', category: 'delay', bandlab: ['ddelayPlus', 'ddelayPlus2'],
  about: 'Repeats that wander from side to side, free or locked to the beat.',
  params: [
    num('delayTimeMsec', 'Time', 0.001, 5, 0.3, 's', 'log'), notePick('delayTimeBeats', 'Note', 'eighthNote'),
    pick('delayUnitSelection', 'Timing', { delayTimeBeats: 'Notes', delayTimeMsec: 'Seconds' }), num('feedback', 'Feedback', 0, 1, 0.3),
    num('spread', 'Spread', 0, 1, 0.7), num('dry', 'Dry', 0, 1, 1), num('wet', 'Wet', 0, 1, 0.3), num('level', 'Level', -24, 12, 0, 'dB'),
    num('hpf', 'Low Cut', 20, 5000, 200, 'Hz', 'log'), num('lpf', 'High Cut', 500, 20000, 8000, 'Hz', 'log'),
  ],
  build(g) {
    const e = echo(g);
    const mix = dryWet(g, e);
    const out = g.gain();
    mix.output.connect(out);
    return {
      input: mix.input, output: out,
      on: {
        'delayTimeMsec delayTimeBeats delayUnitSelection': (at) => e.time(g.s('delayUnitSelection') === 'delayTimeMsec' ? g.n('delayTimeMsec') : g.note('delayTimeBeats'), at),
        'feedback spread': (at) => e.repeat(g.n('feedback'), g.n('spread'), at),
        dry: (at) => glide(mix.dry, g.n('dry'), at),
        wet: (at) => glide(mix.wet, g.n('wet'), at),
        level: (at) => glide(out.gain, db(g.n('level')), at),
        hpf: (at) => e.lowCut(g.n('hpf'), at),
        lpf: (at) => e.highCut(g.n('lpf'), at),
      },
    };
  },
});

const pingPong = effect({
  id: 'ping-pong-delay', name: 'Ping-Pong Delay', category: 'delay', bandlab: ['pingpongDelay'],
  about: 'Repeats bounce between left and right.',
  params: [
    num('delayTimeSec', 'Time', 0.001, 5, 0.3, 's', 'log'), notePick('delayTimeBeats', 'Note', 'eighthNote'),
    pick('delayUnitSelection', 'Timing', { delayTimeBeats: 'Notes', delayTimeSec: 'Seconds' }),
    num('delayOffsetSec', 'Right Offset', 0, 2, 0, 's'), notePick('delayOffsetBeats', 'Right Offset Note', 'sixteenthNote'),
    pick('delayOffsetUnitSelection', 'Offset Timing', { delayOffsetSec: 'Seconds', delayOffsetBeats: 'Notes' }),
    num('feedback', 'Feedback', 0, 1, 0.5), num('spread', 'Spread', 0, 1, 1), num('cutoff', 'High Cut', 200, 20000, 6000, 'Hz', 'log'),
    num('dryWetMix', 'Mix', 0, 1, 0.3),
  ],
  build(g) {
    const e = echo(g);
    const mix = dryWet(g, e);
    return {
      input: mix.input, output: mix.output,
      on: {
        'delayTimeSec delayTimeBeats delayUnitSelection delayOffsetSec delayOffsetBeats delayOffsetUnitSelection feedback spread': (at) => {
          const offset = g.s('delayOffsetUnitSelection') === 'delayOffsetSec' ? g.n('delayOffsetSec') : g.note('delayOffsetBeats');
          e.time(g.s('delayUnitSelection') === 'delayTimeSec' ? g.n('delayTimeSec') : g.note('delayTimeBeats'), at, offset);
          // The offset already makes the first repeat bounce, from the left to the right.
          e.repeat(g.n('feedback'), g.n('spread'), at, offset > 0);
        },
        cutoff: (at) => e.highCut(g.n('cutoff'), at),
        dryWetMix: (at) => mix.round(g.n('dryWetMix'), at),
      },
    };
  },
});

export const delay = [simpleEcho, studioDelay, wideDelay, pingPong];
