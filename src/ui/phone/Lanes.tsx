/** On phones the track heads have no room, so each track's name stands above its own clips. */
import { memo, type CSSProperties } from 'react';
import type { Track } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { toggleMute, toggleSolo } from '../actions.ts';
import { Button, Meter } from '../controls.tsx';
import { Icon } from '../icons.tsx';
import { inputLevel } from '../inputs.ts';
import { openNewTrack } from '../NewTrack.tsx';
import { useInput } from '../recording.ts';
import { showDock, useView } from '../session.ts';
import { scrollAlong } from '../view.ts';
import { NAME_HEIGHT, rowsHeight } from '../timeline/layout.ts';
import { useRows } from '../timeline/Timeline.tsx';
import { chooseTrack, GroupHead } from '../TrackHeads.tsx';

type Heading = Pick<Track, 'id' | 'name' | 'kind' | 'color' | 'muted' | 'solo'> & { y: number };

const LaneName = memo(function LaneName(t: Heading) {
  const selected = useStudio((s) => s.selection.trackId === t.id);
  const armed = useInput((s) => s.armed.includes(t.id));
  const state = [t.muted && 'muted', t.solo && 'solo', armed && 'armed for recording'].filter(Boolean).join(', ');
  return (
    <div className="lane-heading" style={{ top: t.y - NAME_HEIGHT, '--track': t.color } as CSSProperties}>
      <button
        type="button" className={`lane-name${selected ? ' selected' : ''}${t.muted ? ' muted' : ''}`} aria-label={`${t.name}${state ? `, ${state}` : ''}. Open the track`}
        aria-current={selected || undefined} onClick={() => { chooseTrack(t.id); showDock('track'); }}
      >
        <span>{t.name}</span>
        {armed && <Icon name="record" size={14} className="lane-armed" />}
      </button>
      <button type="button" aria-label={`Mute ${t.name}`} aria-pressed={t.muted} onClick={() => toggleMute(t.id)}>M</button>
      <button type="button" aria-label={`Solo ${t.name}`} aria-pressed={t.solo} onClick={() => toggleSolo(t.id)}>S</button>
      {armed && t.kind === 'audio' && <div className="lane-level"><Meter read={() => inputLevel(t.id)} label={`Input level of ${t.name}`} /></div>}
    </div>
  );
});

export function Lanes() {
  const rows = useRows();
  const scrollY = useView((s) => s.scrollY);
  return (
    <div className="lanes" onScroll={scrollAlong} role="region" aria-label="Tracks">
      <div style={{ transform: `translateY(${-scrollY}px)` }}>
        {rows.map((row) => {
          if (row.type === 'group') return <div key={row.group.id} className="lane-group" style={{ top: row.y }}><GroupHead row={row} /></div>;
          const { id, name, kind, color, muted, solo } = row.track;
          return <LaneName key={id} id={id} name={name} kind={kind} color={color} muted={muted} solo={solo} y={row.y} />;
        })}
        <div className="lane-add" style={{ top: rowsHeight(rows) + 10 }}>
          <Button icon="plus" aria-label="Add track" aria-haspopup="dialog" onClick={openNewTrack}>{rows.length ? 'Track' : 'Add a track to record on'}</Button>
        </div>
      </div>
    </div>
  );
}
