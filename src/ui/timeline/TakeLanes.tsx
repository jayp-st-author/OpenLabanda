/** The takes under a track: swipe over one to use that part of it, click to use all of it. The canvas draws them. */
import { useEffect, useMemo, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import type { Id } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { edit, run, song } from '../actions.ts';
import { Button, IconButton, Menu, type MenuItem, openMenu } from '../controls.tsx';
import { audio, useView } from '../session.ts';
import { chooseTake, type Comp, findComp, type Join, joinsOf, moveJoin, setJoin, type Take } from '../takes.ts';
import { closeTakes, flatten, openComp, pickTake, removeTake, toggleOnly, useTakes } from '../takes-view.ts';
import { editing, type Gesture } from './gestures.ts';
import type { Row, TrackRow } from './layout.ts';
import { peaksOf } from './peak-store.ts';

function useComp(trackId: Id): Comp | null {
  const project = useStudio((s) => s.project);
  const open = useTakes((s) => s.open);
  return useMemo(() => openComp(project, trackId, open), [project, trackId, open]);
}

const CROSSFADES = [5, 10, 20, 50, 100];
const takeItems = (comp: Comp, take: Take, only: boolean): MenuItem[] => [
  { label: `Use all of take ${take.number}`, icon: 'check', run: () => pickTake(comp, take) },
  { label: only ? 'Hear what was put together' : `Hear only take ${take.number}`, icon: 'headphones', run: () => toggleOnly(comp, take) },
  { label: `Delete take ${take.number}`, icon: 'trash', run: () => removeTake(comp, take) },
];
const joinItems = (comp: Comp, join: Join): MenuItem[] => [
  { heading: 'Crossfade here' },
  ...CROSSFADES.map((n): MenuItem => ({
    label: `${n} ms`, checked: Math.abs(join.width * 1000 - n) < 0.5,
    run: () => edit('Change crossfade', (p) => { const c = findComp(p, comp); return c ? setJoin(p, c, join.index, n / 1000) : p; }),
  })),
];

/** The column beside the lanes on a computer. */
export function TakeHeads({ row }: { row: TrackRow }) {
  const comp = useComp(row.track.id);
  const only = useTakes((s) => s.only?.assetId);
  if (!comp) return null;
  return (
    <div className="head-takes" role="group" aria-label={`Takes of ${row.track.name}`}>
      {comp.takes.map((take) => (
        <div key={take.assetId} className="head-take" style={{ height: row.takeHeight }}>
          <button type="button" className="head-take-name" title="Use all of this take" aria-pressed={comp.clips.every((r) => r.assetId === take.assetId)} onClick={() => pickTake(comp, take)}>Take {take.number}</button>
          <IconButton small icon="headphones" label={`Hear only take ${take.number}`} on={only === take.assetId} onClick={() => toggleOnly(comp, take)} />
          <IconButton small icon="trash" label={`Delete take ${take.number}`} onClick={() => removeTake(comp, take)} />
        </div>
      ))}
      <Foot comp={comp} />
    </div>
  );
}
function Foot({ comp }: { comp: Comp }) {
  return (
    <div className="takes-foot">
      <Button title="Keep what you hear as one clip and remove the takes" onClick={() => run(flatten(comp))}>Flatten</Button>
      <Button onClick={() => closeTakes(comp.trackId)}>Close takes</Button>
    </div>
  );
}

/** Lies over the clip area, so that a finger can swipe there instead of scrolling. */
export function TakeLanes({ rows, redraw }: { rows: readonly Row[]; redraw(): void }) {
  const scrollY = useView((s) => s.scrollY);
  const shown = rows.filter((r): r is TrackRow => r.type === 'track' && r.takes > 0);
  return shown.length ? (
    <div className="tl-takes">
      <div style={{ transform: `translateY(${-scrollY}px)` }}>{shown.map((row) => <Lanes key={row.track.id} row={row} redraw={redraw} />)}</div>
    </div>
  ) : null;
}

function Lanes({ row, redraw }: { row: TrackRow; redraw(): void }) {
  const trackId = row.track.id;
  const comp = useComp(trackId);
  const only = useTakes((s) => s.only?.assetId);
  const phone = useView((s) => s.size === 'phone');
  const gesture = useRef<Gesture | null>(null);
  useEffect(() => {
    // The player holds only the takes that are heard; the others are needed for their waveforms.
    const missing = comp?.takes.filter((t) => !peaksOf(t.assetId) && !audio.has(t.assetId)) ?? [];
    if (missing.length) void Promise.allSettled(missing.map((t) => audio.load(t.assetId))).then(redraw);
  }, [comp, redraw]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !gesture.current) return;
      e.preventDefault();
      e.stopPropagation();
      drop();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  if (!comp) return null;

  const drop = () => { gesture.current?.cancel(); gesture.current = null; };
  const locate = (e: MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const v = useView.getState();
    const point = { x: e.clientX - box.left + v.scrollX, y: e.clientY - box.top };
    const now = openComp(song(), trackId);
    const time = point.x / v.pps;
    const join = (reach: number) => (now ? joinsOf(now).find((j) => Math.abs(j.at - time) * v.pps <= Math.max(reach, j.width / 2 * v.pps)) : undefined);
    return { point, comp: now, take: now?.takes[Math.floor(point.y / row.takeHeight)], join };
  };
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    // A second finger: they zoom, and what the first one began didn't happen.
    if (!e.isPrimary) { drop(); return; }
    const { point, comp: at, take, join: near } = locate(e);
    if (!at || !take) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const join = near(e.pointerType === 'touch' ? 12 : 5);
    const { pps } = useView.getState();
    gesture.current = join
      ? editing(e.shiftKey ? 'Change crossfade' : 'Move join', (p, to) => {
        const base = findComp(p, at)!;
        return e.shiftKey ? setJoin(p, base, join.index, 2 * Math.abs(to.x / pps - join.at)) : moveJoin(p, base, join.index, to.x / pps);
      }, point)
      : editing(`Use part of take ${take.number}`, (p, to) => (
        chooseTake(p, findComp(p, at)!, take.assetId, Math.min(point.x, to.x) / pps, Math.max(point.x, to.x) / pps)
      ), point, () => pickTake(at, take));
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const { point, join } = locate(e);
    if (gesture.current) gesture.current.move(point, e);
    else e.currentTarget.style.cursor = join(5) ? 'ew-resize' : 'crosshair';
  };
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    // A long press, which must not go on as a swipe.
    drop();
    const { comp: at, take, join } = locate(e);
    const near = join(12);
    if (at && take) openMenu({ x: e.clientX, y: e.clientY }, [...takeItems(at, take, only === take.assetId), ...(near ? ['line' as const, ...joinItems(at, near)] : [])], `Take ${take.number}`);
  };
  return (
    <>
      <div
        className="tl-takes-swipe" style={{ top: row.y + row.takesTop, height: comp.takes.length * row.takeHeight }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => { gesture.current?.end(); gesture.current = null; }}
        onPointerCancel={drop} onContextMenu={onContextMenu}
      />
      {phone && comp.takes.map((take, i) => (
        <div key={take.assetId} className="tl-take-name" style={{ top: row.y + row.takesTop + i * row.takeHeight }}>
          <Menu label={`Take ${take.number}`} items={() => takeItems(comp, take, only === take.assetId)} className={`ctl-button${only === take.assetId ? ' on' : ''}`}>{take.number}</Menu>
        </div>
      ))}
      <div className="tl-takes-foot" style={{ top: row.y + row.takesTop + comp.takes.length * row.takeHeight }}>
        {phone ? <Foot comp={comp} /> : <span className="dim">Swipe over a take to use that part. Click it to use all of it. Drag a join to move it, or hold Shift to fade longer.</span>}
      </div>
    </>
  );
}
