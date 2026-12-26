/** The ready-made drum patterns by style, each with a button to hear it on the track's own kit. */
import { useEffect, useRef, useState } from 'react';
import type { Track } from '../../model/types.ts';
import { barLength } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { IconButton } from '../controls.tsx';
import { toastError } from '../session.ts';
import { type DrumPattern, drumNotes, PATTERN_STYLES, patternsFor } from './drum-patterns.ts';
import { hearNotes, stopPreview } from './preview.ts';
import { padsOf } from './shared.tsx';

export function PatternList({ track, bpmFor, onPick }: {
  track: Track; /** The tempo the song has once it is chosen. */ bpmFor(pattern: DrumPattern): number; onPick(pattern: DrumPattern): void;
}) {
  const project = useStudio((s) => s.project);
  const [heard, setHeard] = useState('');
  const timer = useRef(0);
  const quiet = () => { clearTimeout(timer.current); stopPreview(); setHeard(''); };
  useEffect(() => () => { clearTimeout(timer.current); stopPreview(); }, []);
  const hear = async (d: DrumPattern) => {
    quiet();
    if (heard === d.name) return;
    setHeard(d.name);
    const bpm = bpmFor(d);
    const bar = barLength({ ...project, bpm });
    const notes = drumNotes(d, bar, bpm, new Set(padsOf(track).map((p) => p.pitch)));
    try {
      const seconds = await hearNotes(track, notes, d.bars * bar, bpm);
      if (seconds) timer.current = window.setTimeout(() => setHeard(''), seconds * 1000);
    } catch (e) { quiet(); toastError(e); }
  };
  const found = patternsFor(project.timeSignature);
  return (
    <div className="dock-patterns">
      {PATTERN_STYLES.map((style) => {
        const list = found.filter((d) => d.style === style);
        return list.length > 0 && (
          <section key={style} aria-label={style}>
            <h3>{style}</h3>
            {list.map((d) => (
              <div key={d.name} className="dock-picker-row">
                <button type="button" onClick={() => { quiet(); onPick(d); }}><span>{d.name}</span> <span className="dim num">{d.bpm} BPM</span></button>
                <IconButton small icon={heard === d.name ? 'stop' : 'play'} label={`Hear ${d.name}`} on={heard === d.name} onClick={() => void hear(d)} />
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}
