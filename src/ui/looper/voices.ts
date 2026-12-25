/** What makes the sound of one pad. Told in advance what comes, and able to take it back to the sample. */
import { type Clock, contextOf } from '../../engine/looper.ts';
import { regionNotes, repeats } from '../../engine/regions.ts';
import { instrumentById } from '../../instruments/registry.ts';
import { regionEnd } from '../../model/ops.ts';
import type { AudioRegion, MidiRegion, Project, Region } from '../../model/types.ts';
import type { Loop, Recording } from '../../sounds/types.ts';
import { player } from '../session.ts';
import { instrumentOn, recordingBuffer } from '../sounds/listen.ts';
import { CUT_FADE, roundFrom, volumeOf } from '../sounds/put.ts';

/** `load` reads what it needs first, and gives the file. */
interface Source extends Pick<Voice, 'fill' | 'cut' | 'dispose'> { load?(): Promise<Blob> }
export interface Voice {
  sound: Loop | Recording;
  /** One round, which is also what a recorded clip is made of. */
  round: Region;
  file: Blob | null;
  /** Song second up to which everything is planned. */
  done: number;
  ready: boolean;
  loaded: Promise<void>;
  /** Plan what begins between two moments of a clip in the song. */
  fill(clip: Region, from: number, to: number, clock: Clock): void;
  /** At this context time it ends, whatever is planned after it is taken back, and notes ring out. */
  cut(at: number): void;
  dispose(): void;
}

/** `p` is the song in the key and tempo that are played. */
export function voiceFor(sound: Loop | Recording, p: Project, into: AudioNode): Voice {
  const gain = new GainNode(player.ctx, { gain: volumeOf(sound) });
  gain.connect(into);
  const round = roundFrom(sound, p);
  const voice = sound.type === 'loop' ? notes(sound, p, gain) : recording(sound, round as AudioRegion, gain);
  const made: Voice = { ...voice, sound, round, file: null, done: -Infinity, ready: !voice.load, loaded: Promise.resolve(), dispose() { voice.dispose(); gain.disconnect(); } };
  if (voice.load) made.loaded = voice.load().then((file) => { made.file = file; made.ready = true; });
  // Whoever waits for it hears of a failure; for the others it stays silent.
  made.loaded.catch(() => {});
  return made;
}

/** The same notes as the clip in the song has, asked for in the same way as when the song plays. */
function notes(sound: Loop, p: Project, into: AudioNode): Source {
  const node = instrumentOn(sound.on, p.bpm, into);
  const drums = !!instrumentById(sound.on)!.pads;
  let synced = NaN;
  return {
    fill(clip: Region, from: number, to: number, clock: Clock) {
      if (synced !== clock.at - clock.time) node.sync(player.ctx.currentTime, clock.time + player.ctx.currentTime - clock.at);
      synced = clock.at - clock.time;
      for (const n of regionNotes(clip as MidiRegion, { from, to, drums })) node.play(n.pitch, n.velocity, contextOf(clock, n.start), n.duration);
    },
    cut: (at: number) => node.cut?.(at),
    dispose() { node.stopAll(); node.dispose(); },
  };
}

interface Playing { source: AudioBufferSourceNode; fade: GainNode; at: number; end: number }
/** Each round is a source of its own, on the sample where the clip in the song has it. */
function recording(sound: Recording, round: AudioRegion, into: AudioNode): Source {
  const { ctx } = player, cancel = new AbortController();
  const onSample = (time: number) => Math.round(time * ctx.sampleRate) / ctx.sampleRate;
  let buffer: AudioBuffer | undefined, playing: Playing[] = [], planned = -Infinity;
  const endAt = (p: Playing, end: number) => {
    p.end = end;
    p.fade.gain.setValueAtTime(1, Math.max(ctx.currentTime, end - CUT_FADE));
    p.fade.gain.linearRampToValueAtTime(0, end);
    p.source.stop(end);
  };
  return {
    async load() {
      const [file, sounding] = await Promise.all([sound.file(), recordingBuffer(sound, { ...round, loopLength: 0, fadeOut: 0 }, cancel.signal)]);
      buffer = sounding;
      return file;
    },
    fill(clip: Region, from: number, to: number, clock: Clock) {
      for (const { start, end } of repeats(clip as AudioRegion, from, to)) {
        const last = contextOf(clock, end);
        if (start >= to || end <= from || last <= planned + 1e-3) continue;
        // After a jump it comes in where it would be by now.
        const begin = Math.max(start, from), at = onSample(contextOf(clock, begin));
        const source = new AudioBufferSourceNode(ctx, { buffer }), fade = new GainNode(ctx);
        source.connect(fade).connect(into);
        source.start(Math.max(at, ctx.currentTime), begin - start);
        const one: Playing = { source, fade, at, end: onSample(last) };
        if (end === regionEnd(clip)) endAt(one, one.end); else source.stop(one.end);
        source.onended = () => { source.disconnect(); fade.disconnect(); playing = playing.filter((p) => p !== one); };
        playing.push(one);
        planned = last;
      }
    },
    cut(at: number) {
      const end = Math.max(onSample(at), ctx.currentTime);
      for (const p of playing) if (p.at >= end) p.source.stop(ctx.currentTime); else if (p.end > end) endAt(p, end);
      playing = playing.filter((p) => p.at < end);
      planned = Math.min(planned, at);
    },
    dispose() { cancel.abort(new Error('Cancelled.')); for (const { source, fade } of playing) { source.stop(); fade.disconnect(); } playing = []; },
  };
}
