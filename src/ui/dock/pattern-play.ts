/**
 * The drum machine playing by itself: one pattern round and round, or live mode, where the pattern buttons decide
 * what comes in the next bar. The song isn't changed; the player gets another one while this lasts.
 */
import { create } from 'zustand';
import type { Id, MidiRegion, Project, Track } from '../../model/types.ts';
import { barLength, phaseOf, withLoop } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { currentTrack, run } from '../actions.ts';
import { instead, showDock, syncPlayer, toast, transport, useTransportState } from '../session.ts';
import { patternLength, rebase } from './patterns.ts';

/** From this song time on, the pattern of this clip plays. */
interface Turn { clipId: Id; from: number }
interface PatternPlay {
  /** Only this clip's pattern is heard, nothing else of the song. */
  alone: { trackId: Id; clipId: Id } | null;
  /** The drum track in live mode. */
  live: Id | null;
  turns: Turn[];
}
const OFF: PatternPlay = { alone: null, live: null, turns: [] };
export const usePatternPlay = create<PatternPlay>(() => OFF);

/** ponytail: the last pattern goes round for this many seconds after its start; nobody plays one for longer. */
const LONG = 3600;

const clipOf = (track: Track, id: Id): MidiRegion | undefined => {
  const r = track.regions.find((x) => x.id === id);
  return r?.type === 'midi' ? rebase(r) : undefined;
};

/** The song as it is played now. */
export function withPatterns(p: Project, { alone, live, turns }: PatternPlay = usePatternPlay.getState()): Project {
  const track = p.tracks.find((t) => t.id === (alone?.trackId ?? live));
  if (!track) return p;
  let regions: MidiRegion[];
  let loop = { ...p.loop, enabled: false };
  if (live) {
    regions = turns.flatMap(({ clipId, from }, i) => {
      const clip = clipOf(track, clipId);
      const length = (turns[i + 1]?.from ?? from + LONG) - from;
      return clip ? [{ ...withLoop(clip, patternLength(clip)), id: `live-${i}`, start: from, duration: length, muted: false }] : [];
    });
  } else {
    const clip = clipOf(track, alone!.clipId);
    if (!clip) return p;
    const length = patternLength(clip);
    regions = [{ ...clip, duration: length, loopLength: phaseOf(clip) ? length : 0, muted: false }];
    // At its own place in the song, so the step grid shows where it is.
    loop = { ...p.loop, enabled: true, start: clip.start, end: clip.start + length };
  }
  const played: Track = { ...track, regions, playback: 'editable', ...(alone && { muted: false, solo: false }) };
  return { ...p, exactMix: null, loop, tracks: alone ? [played] : p.tracks.map((t) => (t === track ? played : t)) };
}

let before = instead.play;
const mine = (p: Project): Project => withPatterns(before(p));
function set(change: Partial<PatternPlay>): void {
  usePatternPlay.setState(change);
  // Hearing one take by itself uses the same place, and still works underneath.
  if (instead.play !== mine) { before = instead.play; instead.play = mine; }
  void syncPlayer();
}

/** Where the playhead stood before the pattern played. */
let back = 0;
/** The whole song is heard again. */
export function leaveAlone(): void { if (usePatternPlay.getState().alone) set({ alone: null }); }
useTransportState.subscribe((s, old) => {
  if (s.recording && !old.recording && usePatternPlay.getState() !== OFF) set(OFF);
  if (!s.playing && old.playing && usePatternPlay.getState().alone) {
    set({ alone: null });
    transport.seek(back);
  }
});
useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id) usePatternPlay.setState(OFF); });

/** Play the pattern of this clip alone, round and round, or stop. */
export function playPattern(trackId: Id, clip: MidiRegion): void {
  if (useTransportState.getState().playing) { transport.stop(); return; }
  back = transport.position();
  set({ alone: { trackId, clipId: clip.id } });
  run(transport.play(usePatternPlay.getState().live ? 0 : clip.start));
}

/** Shift+L, and the button in the drum machine. */
export function toggleLive(): void {
  if (usePatternPlay.getState().live) { set({ live: null, turns: [] }); return; }
  const track = currentTrack();
  const { regionIds } = useStudio.getState().selection;
  const clips = track?.regions.filter((r) => r.type === 'midi') ?? [];
  const clip = clips.find((r) => regionIds.has(r.id)) ?? clips[0];
  if (track?.kind !== 'drums' || !clip) { toast({ text: 'Choose a drum track with a beat to play its patterns live.' }); return; }
  if (useTransportState.getState().recording) { toast({ text: 'Stop recording first, then play patterns live.' }); return; }
  useStudio.getState().selectRegions([clip.id], track.id);
  showDock('clip');
  set({ live: track.id, turns: [{ clipId: clip.id, from: 0 }] });
}

/** Play this pattern from the next bar on; when nothing plays, from the start. */
export function launch(clipId: Id): void {
  if (!useTransportState.getState().playing) { set({ turns: [{ clipId, from: 0 }] }); return; }
  const bar = barLength(useStudio.getState().project);
  // Too close to the line, the sound is already on its way out.
  const from = (Math.floor((transport.position() + 0.1) / bar) + 1) * bar;
  const turns = usePatternPlay.getState().turns.filter((t) => t.from < from);
  set({ turns: turns.at(-1)?.clipId === clipId ? turns : [...turns, { clipId, from }] });
}

/** The clip whose pattern is heard in live mode, the one that comes next, and how far into its round the first is. */
export function liveNow(track: Track, at = transport.position()): { clipId: Id; next: Id | null; into: number } | null {
  const { live, turns } = usePatternPlay.getState();
  if (live !== track.id) return null;
  const i = Math.max(0, turns.findLastIndex((t) => t.from <= at + 1e-6));
  const turn = turns[i];
  const clip = turn && clipOf(track, turn.clipId);
  return clip ? { clipId: turn.clipId, next: turns[i + 1]?.clipId ?? null, into: Math.max(0, at - turn.from) % patternLength(clip) } : null;
}

/** The drum machine that was last clicked in, while nothing else has been. Space belongs to it. */
export const machine: { open: { trackId: Id; clip: MidiRegion } | null } = { open: null };
