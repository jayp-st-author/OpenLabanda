/** Lyrics and notes: whether the panel is open, how it looks on this computer, and typing as edits of the song. */
import { create } from 'zustand';
import type { Id, Project } from '../model/types.ts';
import { clamp } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { edit, endGesture, redo, song, undo } from './actions.ts';

const KEY = 'openlab:notes';
export const WIDTH = { min: 240, max: 720 };
export const SIZE = { min: 14, max: 40 };

interface NotesView {
  open: boolean;
  width: number;
  /** Letter size, in pixels. */
  size: number;
  /** Imported songs whose text was looked at; the others get a dot on the song menu. */
  seen: Id[];
}
const saved = (() => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<NotesView>; } catch { return {}; }
})();
const number = (v: unknown, usual: number, { min, max }: typeof WIDTH) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, min, max) : usual);
export const useNotes = create<NotesView>(() => ({
  open: false, width: number(saved.width, 340, WIDTH), size: number(saved.size, 18, SIZE), seen: Array.isArray(saved.seen) ? saved.seen : [],
}));

function keep(change: Partial<NotesView>): void {
  useNotes.setState(change);
  const { width, size, seen } = useNotes.getState();
  localStorage.setItem(KEY, JSON.stringify({ width, size, seen }));
}
export const setNotesWidth = (width: number): void => keep({ width: Math.round(clamp(width, WIDTH.min, WIDTH.max)) });
export const setNotesSize = (size: number): void => keep({ size: clamp(size, SIZE.min, SIZE.max) });

/** An import brought text that nobody has looked at yet. */
export const hasNewText = (p: Project, seen: readonly Id[]): boolean => !!p.origin && p.notes.trim() !== '' && !seen.includes(p.id);

export function markSeen(): void {
  const p = song();
  const { seen } = useNotes.getState();
  // The last hundred are plenty: a dot that comes back once does no harm.
  if (hasNewText(p, seen)) keep({ seen: [...seen, p.id].slice(-100) });
}
export const toggleNotes = (): void => useNotes.setState((s) => ({ open: !s.open }));

// --- Typing ---------------------------------------------------------------------------------

const LABEL = 'Edit lyrics and notes';
const MERGE = 'notes';
const PAUSE_MS = 1000;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Ends the undo step of the typing so far, and never one of something else that is going on. */
export function endTyping(): void {
  clearTimeout(timer);
  if (useStudio.getState().mergeKey === MERGE) endGesture();
}
export function typeNotes(notes: string): void {
  edit(LABEL, (p) => (p.notes === notes ? p : { ...p, notes }), MERGE);
  clearTimeout(timer);
  timer = setTimeout(endTyping, PAUSE_MS);
}
/** Undo from inside the text takes back typing only, never a change to a clip that can't be seen from there. */
export function undoTyping(step: 'undo' | 'redo'): void {
  endTyping();
  const { past, future } = useStudio.getState();
  if ((step === 'undo' ? past : future).at(-1)?.label === LABEL) (step === 'undo' ? undo : redo)();
}

/** Where a place in the text ends up when someone else changes the text: it stays with the letters around it. */
export function moveCaret(at: number, before: string, after: string): number {
  const most = Math.min(before.length, after.length);
  let head = 0;
  while (head < most && before[head] === after[head]) head++;
  if (at <= head) return at;
  let tail = 0;
  while (tail < most - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return at >= before.length - tail ? at + after.length - before.length : Math.min(at, after.length - tail);
}
