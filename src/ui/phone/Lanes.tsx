/** On phones the track heads have no room, so each track's name stands above its own clips. */
import type { CSSProperties } from 'react';
import { useStudio } from '../../model/store.ts';
import { Button, Meter } from '../controls.tsx';
import { Icon } from '../icons.tsx';
import { inputLevel } from '../inputs.ts';
import { openNewTrack } from '../NewTrack.tsx';
import { useInput } from '../recording.ts';
import { showDock, useView } from '../session.ts';
import { scrollAlong } from '../view.ts';
import { NAME_HEIGHT, rowsHeight, type TrackRow } from '../timeline/layout.ts';
import { useRows } from '../timeline/Timeline.tsx';
import { chooseTrack, GroupHead } from '../TrackHeads.tsx';

function LaneName({ row }: { row: TrackRow }) {
  const t = row.track;
  const selected = useStudio((s) => s.selection.trackId === t.id);
  const armed = useInput((s) => s.armed.includes(t.id));
  const state = [t.muted && 'muted', t.solo && 'solo', armed && 'armed for recording'].filter(Boolean).join(', ');
  return (
    <>
      <button
        type="button" className={`lane-name${selected ? ' selected' : ''}${t.muted ? ' muted' : ''}`} aria-label={`${t.name}${state ? `, ${state}` : ''}. Open the track`}
        style={{ top: row.y - NAME_HEIGHT, '--track': t.color } as CSSProperties} onClick={() => { chooseTrack(t.id); showDock('track'); }}
      >
        <span>{t.name}</span>
        {t.muted && <b>M</b>}{t.solo && <b className="on">S</b>}{armed && <Icon name="record" size={14} className="lane-armed" />}
      </button>
      {armed && t.kind === 'audio' && <div className="lane-level" style={{ top: row.y - 6 }}><Meter read={() => inputLevel(t.id)} label={`Input level of ${t.name}`} /></div>}
    </>
  );
}

export function Lanes() {
  const rows = useRows();
  const scrollY = useView((s) => s.scrollY);
  return (
    <div className="lanes" onScroll={scrollAlong} role="region" aria-label="Tracks">
      <div style={{ transform: `translateY(${-scrollY}px)` }}>
        {rows.map((row) => (row.type === 'track' ? <LaneName key={row.track.id} row={row} /> : (
          <div key={row.group.id} className="lane-group" style={{ top: row.y }}><GroupHead row={row} /></div>
        )))}
        <div className="lane-add" style={{ top: rowsHeight(rows) + 10 }}>
          <Button icon="plus" aria-label="Add track" aria-haspopup="dialog" onClick={openNewTrack}>{rows.length ? 'Track' : 'Add a track to record on'}</Button>
        </div>
      </div>
    </div>
  );
}
