/** Lyrics and notes beside the song. Stays open while it plays and records, so it can be sung from. */
import { useEffect, useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useStudio } from '../model/store.ts';
import { IconButton } from './controls.tsx';
import { useView } from './session.ts';
import { endTyping, markSeen, moveCaret, setNotesSize, setNotesWidth, SIZE, toggleNotes, typeNotes, undoTyping, useNotes, WIDTH } from './notes.ts';
import './notes.css';

export function NotesPanel() {
  const { open, width, size } = useNotes();
  const id = useStudio((s) => s.project.id);
  return open ? <Panel key={id} width={width} size={size} /> : null;
}

function Panel({ width, size }: { width: number; size: number }) {
  const notes = useStudio((s) => s.project.notes);
  const phone = useView((v) => v.size === 'phone');
  const field = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const composing = useRef(false);
  /** Given once: React would put a later one into the field over what is being typed. */
  const first = useRef(notes);

  // Ready to type at once with a keyboard; on a phone that would cover half of what was opened to be read.
  useEffect(() => { markSeen(); if (!phone) field.current?.focus(); return endTyping; }, []);
  // The field keeps its own text, so that a change by someone else, or undo, leaves the cursor where it was.
  const show = () => {
    const el = field.current;
    const now = useStudio.getState().project.notes;
    if (!el || composing.current || el.value === now) return;
    const [from, to] = [el.selectionStart, el.selectionEnd].map((at) => moveCaret(at, el.value, now));
    const { scrollTop } = el;
    el.value = now;
    el.setSelectionRange(from!, to!);
    el.scrollTop = scrollTop;
  };
  useEffect(show, [notes]);

  const onKeyDown = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') { e.preventDefault(); field.current?.blur(); return; }
    if (!(e.ctrlKey || e.metaKey) || e.altKey || (key !== 'z' && key !== 'y')) return;
    e.preventDefault();
    undoTyping(key === 'y' || e.shiftKey ? 'redo' : 'undo');
  };
  return (
    <aside className="notes" aria-label="Lyrics and notes" style={phone ? undefined : { width }}>
      {!phone && (
        <div
          className="notes-resize" role="separator" aria-orientation="vertical" aria-label="Width of lyrics and notes" tabIndex={0}
          aria-valuenow={width} aria-valuemin={WIDTH.min} aria-valuemax={WIDTH.max}
          onPointerDown={(e: PointerEvent<HTMLElement>) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, width }; }}
          onPointerMove={(e) => { if (drag.current) setNotesWidth(drag.current.width + drag.current.x - e.clientX); }}
          onPointerUp={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; }}
          onKeyDown={(e) => {
            const by = e.key === 'ArrowLeft' ? 20 : e.key === 'ArrowRight' ? -20 : 0;
            if (by) { e.preventDefault(); e.stopPropagation(); setNotesWidth(width + by); }
          }}
        />
      )}
      <header>
        <h2>Lyrics and notes</h2>
        <IconButton icon="minus" label="Smaller letters" disabled={size <= SIZE.min} onClick={() => setNotesSize(size - 2)} />
        <IconButton icon="plus" label="Larger letters" disabled={size >= SIZE.max} onClick={() => setNotesSize(size + 2)} />
        <IconButton icon="close" label="Close lyrics and notes" shortcut="Shift+N" onClick={toggleNotes} />
      </header>
      <textarea
        ref={field} aria-label="Lyrics and notes of the song" placeholder="Write lyrics, chords or anything you want to remember. It is saved with the song."
        defaultValue={first.current} style={{ fontSize: size }} onChange={(e) => typeNotes(e.target.value)} onBlur={endTyping} onKeyDown={onKeyDown}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      />
    </aside>
  );
}
