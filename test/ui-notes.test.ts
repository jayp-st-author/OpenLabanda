/** Lyrics and notes: typing is an edit of the song, and nobody's cursor jumps. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, press, refresh, show, Stand } from './dock-kit.ts';
import { newProject } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';

const { NotesPanel } = await import('../src/ui/NotesPanel.tsx');
const { hasNewText, moveCaret, toggleNotes, useNotes } = await import('../src/ui/notes.ts');
const { TopBar } = await import('../src/ui/TopBar.tsx');
const studio = () => useStudio.getState();

Object.assign(Stand.prototype, { selectionEnd: 0, setSelectionRange(this: Stand & { selectionEnd: number }, from: number, to: number) { this.selectionStart = from; this.selectionEnd = to; } });
const open = () => {
  const panel = show(NotesPanel, {});
  const [field] = panel.all('textarea') as (Stand & { selectionEnd: number })[];
  field!.value = studio().project.notes;
  return { panel, field: field! };
};
const type = (field: Stand, text: string) => { field.value = text; fire(field, 'onChange'); };

beforeEach(() => {
  vi.useFakeTimers();
  studio().open({ ...newProject('Song'), notes: 'Verse one' });
  useNotes.setState({ open: true, seen: [] });
});
afterEach(() => { closeAll(); vi.useRealTimers(); });

it('takes typing without a pause as one step, and undoes only typing from inside', () => {
  studio().edit('Rename song', (p) => ({ ...p, name: 'Kept' }));
  const { field } = open();
  type(field, 'Verse one,');
  type(field, 'Verse one, two');
  vi.advanceTimersByTime(1500);
  type(field, 'Verse one, two, three');
  expect(studio().past).toHaveLength(3);
  press(field, 'z', { ctrlKey: true });
  expect([studio().project.notes, field.value]).toEqual(['Verse one, two', 'Verse one, two']);
  press(field, 'z', { ctrlKey: true });
  press(field, 'z', { ctrlKey: true });
  expect([studio().project.notes, studio().project.name]).toEqual(['Verse one', 'Kept']);
  press(field, 'z', { ctrlKey: true, shiftKey: true });
  expect(field.value).toBe('Verse one, two');
});

it('keeps the cursor with its words when someone else writes', () => {
  const { field } = open();
  field.selectionStart = field.selectionEnd = 6;
  studio().receive((p) => ({ ...p, notes: `Title\n${p.notes}` }));
  refresh();
  expect([field.value, field.selectionStart]).toEqual(['Title\nVerse one', 12]);
  expect(moveCaret(3, 'abcdef', 'abcdefgh')).toBe(3);
  expect(moveCaret(4, 'abcdef', 'abf')).toBe(2);
});

it('stays open for the next song with that song\'s text, and remembers its width', () => {
  const { panel } = open();
  press(panel.get('Width of lyrics and notes'), 'ArrowLeft');
  expect(JSON.parse(localStorage.getItem('openlab:notes')!)).toMatchObject({ width: 360 });
  studio().open({ ...newProject('Next'), notes: 'Other' });
  refresh();
  expect(attribute(panel.all('textarea')[0]!, 'defaultValue')).toBe('Other');
});

it('marks the song menu until the text of an import was opened', () => {
  useNotes.setState({ open: false });
  const origin = { app: 'bandlab' as const, revisionId: 'r', importedAt: '', mixdownAssetId: null, notes: [] };
  studio().open({ ...studio().project, origin });
  const bar = show(TopBar, { openFiles: () => {} });
  expect(bar.find(/The import brought lyrics/)).toBeDefined();
  toggleNotes();
  open();
  expect(hasNewText(studio().project, useNotes.getState().seen)).toBe(false);
  expect(bar.find(/The import brought lyrics/)).toBeUndefined();
});
