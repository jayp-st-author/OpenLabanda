/** How the piano roll is set up and which notes are chosen. Shared by the canvas and its tools; never saved with the song. */
import { create } from 'zustand';
import type { Note, Project } from '../../model/types.ts';
import { view } from '../session.ts';
import type { ArpPattern } from './music.ts';
import { noteLength, parseKey, scaleById } from './music.ts';
import type { Chosen, ScaleLock } from './noteEdits.ts';

export interface RollState {
  chosen: Chosen;
  pps: number;
  rowHeight: number;
  /** A note length such as "1/16" or "1/8T". */
  snap: string;
  pencil: boolean;
  fold: boolean;
  /** Tonic 0..11, or null for the song's key. */
  tonic: number | null;
  /** 'key' for the song's own scale, 'off' for none. */
  scale: string;
  lock: boolean;
  /** Leave out the rows outside the scale. Remembered on this computer. */
  scaleRows: boolean;
  /** Chord added with every new note: 'off', 'key' for the chord of that step, or a chord id. */
  chord: string;
  /** Seconds; the length of the last note touched, reused for the next one. 0 until there is one. */
  length: number;
  quantize: { strength: number; swing: number };
  humanize: { time: number; velocity: number };
  randomize: number;
  arp: { pattern: ArpPattern; rate: string; length: number; swing: number };
}

const ROWS = 'openlab:scale-rows';
const savedRows = (): boolean => { try { return localStorage.getItem(ROWS) === 'true'; } catch { return false; } };

export const useRoll = create<RollState>(() => ({
  chosen: new Set(), pps: 120, rowHeight: 14, snap: '1/16', pencil: false, fold: false, tonic: null, scale: 'key', lock: false, scaleRows: savedRows(),
  chord: 'off', length: 0, quantize: { strength: 1, swing: 0 }, humanize: { time: 0.01, velocity: 0.1 }, randomize: 0.2,
  arp: { pattern: 'up', rate: '1/16', length: 0.8, swing: 0 },
}));

export function setScaleRows(scaleRows: boolean): void {
  useRoll.setState({ scaleRows });
  localStorage.setItem(ROWS, String(scaleRows));
}

/** The scale to highlight and lock to, if any. */
export function activeScale(s: RollState, p: Project): ScaleLock | null {
  if (s.scale === 'off') return null;
  const key = parseKey(p.key);
  if (s.scale === 'key') return key && { tonic: s.tonic ?? key.tonic, steps: scaleById(key.scale) };
  return { tonic: s.tonic ?? key?.tonic ?? 0, steps: scaleById(s.scale) };
}

/** Seconds between grid lines, whether or not snapping is on. */
export const rollGrid = (p: Project): number => noteLength(useRoll.getState().snap, p.bpm);
/** Seconds to snap to; 0 while snapping is off or Ctrl/Cmd is held. */
export const rollSnap = (p: Project, e?: { ctrlKey: boolean; metaKey: boolean }): number => (
  !view.getState().snapOn || e?.ctrlKey || e?.metaKey ? 0 : rollGrid(p)
);

let copied: Note[] = [];
/** Copied notes, counted from the first one. */
export const copyNotes = (notes: Iterable<Note>): void => {
  const list = [...notes];
  const first = Math.min(...list.map((n) => n.start));
  if (list.length) copied = list.map((n) => ({ ...n, start: n.start - first }));
};
export const copiedNotes = (): readonly Note[] => copied;
