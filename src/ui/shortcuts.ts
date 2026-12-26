/** Every shortcut, once: the key handler and the list behind Ctrl+/ both read this. */
import { clamp } from '../model/ops.ts';
import {
  clearSelection, copy, copyTrack, createTrack, cut, deleteSelection, deleteTrack, duplicateSelection, mergeSelection, nudge, nudgeMs, paste, quantizeSelection, redo, run,
  selectAll, song, splitAt, stepClip, stepTrack, toggleAutomationArm, toggleLoop, toggleMute, toggleSolo, transposeSelection, undo,
} from './actions.ts';
import { leaveAlone, machine, playPattern, toggleLive } from './dock/pattern-play.ts';
import { divisionSeconds } from './grid.ts';
import { isTyping, matches, pianoStep } from './keys.ts';
import { letterScale, toggleTyping } from './midi-input.ts';
import { toggleNotes } from './notes.ts';
import { toggleRecording } from './recording.ts';
import { gridSeconds, toast, transport, useTransportState, useView } from './session.ts';
import { saveVersion, useApp } from './song.ts';
import { toggleSounds } from './sounds/state.ts';
import { zoomTo } from './view.ts';

export interface Shortcut {
  keys: string;
  label: string;
  group: 'Play and record' | 'Clips and notes' | 'Tracks' | 'View' | 'Song';
  /** Absent for things done with the mouse, which are only listed. `held` when the key repeats. */
  run?(held?: boolean): void;
}

const toggle = (key: 'automation' | 'snapOn' | 'velocityLane') => () => useView.setState((v) => ({ [key]: !v[key] }));
const rows = (k: number) => () => useView.setState((v) => ({ rowScale: clamp(v.rowScale * k, 0.5, 3) }));
export const playOrStop = (): void => {
  const { playing, recording } = useTransportState.getState();
  if (recording) run(toggleRecording());
  else if (playing) transport.stop();
  else run(transport.play());
};
export const toStart = (): void => transport.seek(0);
/** In the drum machine, Space is for the pattern. The Play button is always for the song. */
const spaceBar = (): void => { if (machine.open) playPattern(machine.open.trackId, machine.open.clip); else playOrStop(); };
/** To the next line of the grid, or the one before. */
function movePlayhead(by: 1 | -1, step: number): void {
  const at = transport.position() / step;
  transport.seek((by > 0 ? Math.floor(at + 0.01) + 1 : Math.ceil(at - 0.01) - 1) * step);
}
const gridStep = () => gridSeconds(song()) || divisionSeconds(song(), '1/16', 1);
const wholeBar = () => divisionSeconds(song(), 'bar', 1);

let told = false;
/** Only ever on: from then on K is a note. */
function lettersOn(): void {
  toggleTyping();
  if (!told) toast({ text: 'Letter keys play notes now. Press Escape to stop.' });
  told = true;
}
/** The letter keys stop last, when nothing else had a use for Escape. A tooltip is a popover too, but a manual one. */
function escape(): void {
  if (!clearSelection() && useView.getState().typingNotes && !document.querySelector('dialog[open], [role="menu"], [popover="auto"]:popover-open')) toggleTyping();
}

/** Filled in by the app, which owns the dialogs. */
export const openers = { shortcuts: () => {}, addTrack: () => { createTrack('audio'); }, nameVersion: () => {} };

export const SHORTCUTS: Shortcut[] = [
  { keys: 'Space', label: 'Play or stop. In the drum machine: the pattern alone', group: 'Play and record', run: spaceBar },
  { keys: 'Shift+Space', label: 'Play the song from the loop, or from the start', group: 'Play and record', run: () => { leaveAlone(); run(transport.play(song().loop.enabled ? song().loop.start : 0)); } },
  { keys: 'ArrowRight', label: 'Playhead a grid step on', group: 'Play and record', run: () => movePlayhead(1, gridStep()) },
  { keys: 'ArrowLeft', label: 'Playhead a grid step back', group: 'Play and record', run: () => movePlayhead(-1, gridStep()) },
  { keys: 'Shift+ArrowRight', label: 'Playhead a bar on', group: 'Play and record', run: () => movePlayhead(1, wholeBar()) },
  { keys: 'Shift+ArrowLeft', label: 'Playhead a bar back', group: 'Play and record', run: () => movePlayhead(-1, wholeBar()) },
  { keys: 'Enter', label: 'Go to the start', group: 'Play and record', run: toStart },
  { keys: 'Enter on the ruler', label: 'Ruler menu, with the marker at the playhead', group: 'Play and record' },
  { keys: 'R', label: 'Record, or stop recording', group: 'Play and record', run: () => run(toggleRecording()) },
  { keys: 'C', label: 'Loop on or off', group: 'Play and record', run: toggleLoop },
  { keys: 'M', label: 'Metronome on or off', group: 'Play and record', run: () => transport.setMetronome(!useTransportState.getState().metronome) },
  { keys: 'K', label: 'Play notes with the letter keys', group: 'Play and record', run: lettersOn },
  { keys: 'Hold Tab', label: 'Sustain, while the letter keys play notes', group: 'Play and record' },
  { keys: 'Z and X', label: 'An octave down or up, while the letter keys play notes. In the Scale layout: comma and full stop', group: 'Play and record' },
  { keys: 'Shift+L', label: 'Drum machine live: patterns switch at the next bar', group: 'Play and record', run: toggleLive },

  { keys: 'S', label: 'Slice at the playhead', group: 'Clips and notes', run: () => splitAt(transport.position()) },
  { keys: 'Q', label: 'Quantize notes', group: 'Clips and notes', run: quantizeSelection },
  { keys: 'Delete', label: 'Delete chosen clips, notes or automation points', group: 'Clips and notes', run: deleteSelection },
  { keys: 'Backspace', label: 'Delete', group: 'Clips and notes', run: deleteSelection },
  { keys: 'Escape', label: 'Clear selection, cancel a drag, or stop playing notes with the letter keys', group: 'Clips and notes', run: escape },
  { keys: 'Ctrl+C', label: 'Copy clips, notes or automation points', group: 'Clips and notes', run: copy },
  { keys: 'Ctrl+X', label: 'Cut clips, notes or automation points', group: 'Clips and notes', run: cut },
  { keys: 'Ctrl+V', label: 'Paste clips, notes or automation points at the playhead', group: 'Clips and notes', run: () => paste() },
  { keys: 'Shift+click on automation', label: 'Add a point to the selection', group: 'Clips and notes' },
  { keys: 'Ctrl+D', label: 'Duplicate', group: 'Clips and notes', run: duplicateSelection },
  { keys: 'Ctrl+J', label: 'Merge clips', group: 'Clips and notes', run: () => run(mergeSelection()) },
  { keys: 'Ctrl+A', label: 'Select everything', group: 'Clips and notes', run: selectAll },
  { keys: 'Alt+drag', label: 'Duplicate while moving', group: 'Clips and notes' },
  { keys: 'ArrowUp', label: 'Up a semitone', group: 'Clips and notes', run: () => transposeSelection(1) },
  { keys: 'ArrowDown', label: 'Down a semitone', group: 'Clips and notes', run: () => transposeSelection(-1) },
  { keys: 'Shift+ArrowUp', label: 'Up an octave', group: 'Clips and notes', run: () => transposeSelection(12) },
  { keys: 'Shift+ArrowDown', label: 'Down an octave', group: 'Clips and notes', run: () => transposeSelection(-12) },
  { keys: 'Alt+ArrowRight', label: 'Next clip', group: 'Clips and notes', run: () => stepClip(1) },
  { keys: 'Alt+ArrowLeft', label: 'Previous clip', group: 'Clips and notes', run: () => stepClip(-1) },
  { keys: 'Alt+Shift+ArrowRight', label: 'Move clip later', group: 'Clips and notes', run: () => nudge(1) },
  { keys: 'Alt+Shift+ArrowLeft', label: 'Move clip earlier', group: 'Clips and notes', run: () => nudge(-1) },
  { keys: 'Ctrl+ArrowRight', label: 'Nudge clips later (the milliseconds are in the clip menu)', group: 'Clips and notes', run: (held) => nudgeMs(useView.getState().nudge, held) },
  { keys: 'Ctrl+ArrowLeft', label: 'Nudge clips earlier', group: 'Clips and notes', run: (held) => nudgeMs(-useView.getState().nudge, held) },
  { keys: 'Ctrl+Shift+ArrowRight', label: 'Nudge clips later, ten times as far', group: 'Clips and notes', run: (held) => nudgeMs(10 * useView.getState().nudge, held) },
  { keys: 'Ctrl+Shift+ArrowLeft', label: 'Nudge clips earlier, ten times as far', group: 'Clips and notes', run: (held) => nudgeMs(-10 * useView.getState().nudge, held) },
  { keys: 'Ctrl+Shift+ArrowUp', label: 'Move clip a track up', group: 'Clips and notes', run: () => nudge(0, -1) },
  { keys: 'Ctrl+Shift+ArrowDown', label: 'Move clip a track down', group: 'Clips and notes', run: () => nudge(0, 1) },
  { keys: 'V', label: 'Show or hide velocities', group: 'Clips and notes', run: toggle('velocityLane') },

  { keys: 'Shift+T', label: 'Add a track', group: 'Tracks', run: () => openers.addTrack() },
  { keys: 'Shift+D', label: 'Duplicate track', group: 'Tracks', run: () => copyTrack() },
  { keys: 'Shift+Delete', label: 'Delete track', group: 'Tracks', run: () => deleteTrack() },
  { keys: 'Shift+M', label: 'Mute track', group: 'Tracks', run: () => toggleMute() },
  { keys: 'Shift+S', label: 'Solo track', group: 'Tracks', run: () => toggleSolo() },
  { keys: 'Ctrl+ArrowUp', label: 'Previous track', group: 'Tracks', run: () => stepTrack(-1) },
  { keys: 'Ctrl+ArrowDown', label: 'Next track', group: 'Tracks', run: () => stepTrack(1) },
  { keys: 'Ctrl+click on arm', label: 'Record on this track as well', group: 'Tracks' },
  { keys: 'Shift+A', label: 'Arm automation', group: 'Tracks', run: () => toggleAutomationArm() },

  { keys: 'A', label: 'Show or hide automation', group: 'View', run: toggle('automation') },
  { keys: 'L', label: 'Sounds: loops and single sounds', group: 'View', run: toggleSounds },
  { keys: 'Shift+N', label: 'Lyrics and notes', group: 'View', run: toggleNotes },
  { keys: 'G', label: 'Snap on or off (hold Ctrl or Cmd while dragging to skip it)', group: 'View', run: toggle('snapOn') },
  { keys: 'Ctrl++', label: 'Zoom in', group: 'View', run: () => zoomTo(useView.getState().pps * 1.3) },
  { keys: 'Ctrl+-', label: 'Zoom out', group: 'View', run: () => zoomTo(useView.getState().pps / 1.3) },
  { keys: 'Alt++', label: 'Taller tracks', group: 'View', run: rows(1.2) },
  { keys: 'Alt+-', label: 'Lower tracks', group: 'View', run: rows(1 / 1.2) },

  { keys: 'Ctrl+Z', label: 'Undo', group: 'Song', run: undo },
  { keys: 'Ctrl+Shift+Z', label: 'Redo', group: 'Song', run: redo },
  { keys: 'Ctrl+Y', label: 'Redo, as in most Windows programs', group: 'Song', run: redo },
  { keys: 'Ctrl+S', label: 'Save, and keep a version', group: 'Song', run: () => run(saveVersion()) },
  { keys: 'Ctrl+Shift+S', label: 'Save a version with a name', group: 'Song', run: () => openers.nameVersion() },
  { keys: 'Ctrl+/', label: 'Show this list', group: 'Song', run: () => openers.shortcuts() },
];

const PIANO_EXTRAS = ['KeyZ', 'KeyX', 'KeyC', 'KeyV'];
/** Whether a key belongs to the letters that play notes. */
const playsNotes = (code: string): boolean => (
  letterScale() ? /^(Key[A-Z]|Comma|Period)$/.test(code) : pianoStep(code) !== null || PIANO_EXTRAS.includes(code)
);
/** Keys that keep repeating while held. All others act once. */
const REPEATS = /Arrow|Ctrl\+Z|Ctrl\+Shift\+Z|Ctrl\+Y|\+\+$|\+-$/;

/**
 * Ctrl+S, also while typing. Everywhere in the app it belongs to us, or the browser would open its own save box, even
 * where there is nothing to save. Asking for a name would close a dialog that is open, so that waits.
 */
export function saveKey(e: KeyboardEvent): boolean {
  const hit = SHORTCUTS.find((s) => /^Ctrl\+(Shift\+)?S$/.test(s.keys) && matches(s.keys, e));
  if (!hit) return false;
  e.preventDefault();
  const inDialog = e.target instanceof HTMLElement && !!e.target.closest('dialog');
  if (!e.repeat && useApp.getState().screen === 'studio' && !(inDialog && hit.keys.includes('Shift'))) hit.run!();
  return true;
}

/**
 * While a screen says what is being read, no key reaches what lies under it, such as a button that still has the focus.
 * Tab goes on to that screen's own button, and the browser keeps its keys. Letting go is still heard, so no note hangs.
 */
export function coverKey(e: KeyboardEvent): void {
  if (!useApp.getState().busy || (e.target as Partial<Element> | null)?.closest?.('.app-busy, .toasts')) return;
  if (e.key === 'Tab') return;
  const browsers = (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key)) && e.key !== ' ' && e.key !== 'Enter' && !isTyping(e.target);
  if (!browsers) e.preventDefault();
  if (e.type === 'keydown') e.stopPropagation();
}

export function handleKey(e: KeyboardEvent): void {
  // Nobody can see what a key would change behind the screen that says what is being read.
  if (e.defaultPrevented || saveKey(e) || e.isComposing || isTyping(e.target) || useApp.getState().busy) return;
  const target = e.target instanceof HTMLElement ? e.target : null;
  if (target?.closest('dialog, [popover]')) return;
  // A focused button or tab answers Space and Enter itself.
  if ((e.key === ' ' || e.key === 'Enter') && target?.closest('button, a, [role="button"]')) return;
  const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
  // The browser moves a focused slider with these, unless they are taken from it here.
  if (plain && /^(Arrow.*|Home|End|PageUp|PageDown)$/.test(e.key) && target?.matches('input[type=range]')) return;
  if (plain && !e.shiftKey && useView.getState().typingNotes && playsNotes(e.code)) return;
  const hit = SHORTCUTS.find((s) => s.run && matches(s.keys, e));
  if (!hit) return;
  e.preventDefault();
  if (e.repeat && !REPEATS.test(hit.keys)) return;
  hit.run!(e.repeat);
}
