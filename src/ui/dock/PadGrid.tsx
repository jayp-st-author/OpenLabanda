/** Drum pads: press to play, they light up with the song. The sampler also chooses pads and takes dropped files here. */
import { droppedFiles } from '../files.ts';
import { toastError } from '../session.ts';
import { useEffect, useRef } from 'react';
import { isWhole } from '../../engine/kept.ts';
import type { Track } from '../../model/types.ts';
import { thawed } from '../../model/ops.ts';
import { noteName } from './music.ts';
import { type PadInfo, flash, holdNote, usePlayedNotes } from './shared.tsx';

export function PadGrid({ track, pads, selected, onSelect, onFiles }: {
  track: Track; pads: readonly (PadInfo & { empty?: boolean; color?: string })[]; selected?: number; onSelect?(pitch: number): void; onFiles?(pitch: number, files: File[]): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** Ends the pad that a key holds down. */
  const letGo = useRef(() => {});
  useEffect(() => () => letGo.current(), []);
  const light = (pitch: number) => flash(box.current?.querySelector(`[data-pad="${pitch}"]`));
  usePlayedNotes(!isWhole(thawed(track)) && !track.muted ? track.regions : [], light);
  return (
    <div ref={box} className="dock-pads" role="group" aria-label="Pads">
      {pads.map((p) => (
        <button
          key={p.pitch} type="button" data-pad={p.pitch} className={`${p.empty ? 'empty' : ''}${selected === p.pitch ? ' selected' : ''}`}
          style={p.color ? { borderLeft: `5px solid ${p.color}` } : undefined}
          aria-pressed={onSelect ? selected === p.pitch : undefined} aria-label={p.empty ? `Empty pad ${noteName(p.pitch)}` : p.name}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            onSelect?.(p.pitch);
            if (!p.empty) { light(p.pitch); holdNote(track.id, p.pitch, 0.9); }
          }}
          onKeyDown={(e) => {
            if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat) return;
            e.preventDefault();
            onSelect?.(p.pitch);
            if (p.empty) return;
            light(p.pitch);
            letGo.current();
            letGo.current = holdNote(track.id, p.pitch, 0.9);
          }}
          onKeyUp={() => letGo.current()} onBlur={() => letGo.current()}
          // Sounds from the panel light their pad themselves; see sounds/drag.ts.
          onDragOver={(e) => { if (onFiles && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.currentTarget.classList.add('over'); } }}
          onDragLeave={(e) => e.currentTarget.classList.remove('over')}
          onDrop={(e) => {
            e.currentTarget.classList.remove('over');
            if (!onFiles || !e.dataTransfer.files.length) return;
            // The window sees the drop too, and leaves it alone because it is handled.
            e.preventDefault();
            droppedFiles(e.dataTransfer).then((files) => onFiles(p.pitch, files), toastError);
          }}
        >
          <span>{p.name}</span><small>{noteName(p.pitch)}</small>
        </button>
      ))}
    </div>
  );
}
