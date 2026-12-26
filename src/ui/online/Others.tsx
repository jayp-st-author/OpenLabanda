/** What the others have selected and where they play. Drawn by hand: people move all the time, and React needn't know. */
import { useEffect, useRef } from 'react';
import { regionEnd } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import type { Project } from '../../model/types.ts';
import { type Heard, playheadOf } from '../../share/presence.ts';
import { onFrame, useView } from '../session.ts';
import { NAME_HEIGHT } from '../timeline/layout.ts';
import { viewRows } from '../timeline/Timeline.tsx';
import type { ViewState } from '../view.ts';
import { colorsOf, useOnline } from './state.ts';

/** `heads`: beside the timeline, where tracks are chosen. On phones the track's name above its clips stands for that. */
export function Others({ heads = false }: { heads?: boolean }) {
  const company = useOnline((s) => !!s.room?.others.size);
  return company ? <Layer heads={heads} /> : null;
}

export interface Outline { left: number; top: number; width: number; height: number; color: string; name: string }
type View = Pick<ViewState, 'pps' | 'rowScale' | 'automation' | 'size'>;
/** Boxes in timeline pixels, scroll not included. A width of 0 is all of it. */
export function outlines(p: Project, v: View, others: Iterable<Heard['who']>, colorOf: (who: Heard['who']) => string, heads: boolean): Outline[] {
  const rows = viewRows(p, v).filter((r) => r.type === 'track');
  const out: Outline[] = [];
  for (const who of others) {
    const color = colorOf(who);
    const row = rows.find((r) => r.track.id === who.trackId);
    // In a low row the name would cover the buttons. The colour says it too.
    if (heads) { if (row) out.push({ left: 0, top: row.y, width: 0, height: row.clipHeight, color, name: row.clipHeight < 60 ? '' : who.name }); continue; }
    if (row && v.size === 'phone') out.push({ left: 0, top: row.y - NAME_HEIGHT, width: 0, height: NAME_HEIGHT, color, name: who.name });
    const chosen = new Set(who.regionIds);
    let { name } = who;
    for (const r of rows) {
      for (const region of r.track.regions) {
        if (!chosen.has(region.id)) continue;
        out.push({ left: region.start * v.pps, top: r.y, width: (regionEnd(region) - region.start) * v.pps, height: r.clipHeight, color, name });
        // Once is enough for a whole selection.
        name = '';
      }
    }
  }
  return out;
}

const div = (className: string, color: string): HTMLElement => {
  const el = document.createElement('div');
  el.className = className;
  el.style.setProperty('--who', color);
  return el;
};
function box(o: Outline): HTMLElement {
  const el = div('other', o.color);
  Object.assign(el.style, { left: `${o.left}px`, top: `${o.top}px`, width: o.width ? `${o.width}px` : '100%', height: `${o.height}px` });
  if (o.name) el.append(Object.assign(document.createElement('span'), { textContent: o.name }));
  return el;
}

function Layer({ heads }: { heads: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const boxes = document.createElement('div');
    const lines = document.createElement('div');
    ref.current!.replaceChildren(boxes, lines);
    let playing: { line: HTMLElement; heard: Heard }[] = [];
    let drawn: unknown[] = [];
    return onFrame(() => {
      const { room, me } = useOnline.getState();
      const { project } = useStudio.getState();
      const v = useView.getState();
      if (!room) return;
      const now = [room.others, room.people, project.tracks, project.groups, v.pps, v.rowScale, v.automation, v.size, v.folded];
      if (now.some((x, i) => x !== drawn[i])) {
        drawn = now;
        const others = [...room.others.values()].filter(({ who }) => who.person !== me?.id);
        const colors = colorsOf(room.people);
        const colorOf = (who: Heard['who']) => colors.get(who.person) ?? who.color;
        boxes.replaceChildren(...outlines(project, v, others.map((o) => o.who), colorOf, heads).map(box));
        playing = heads ? [] : others.map((heard) => ({ line: div('other-line', colorOf(heard.who)), heard }));
        lines.replaceChildren(...playing.map((p) => p.line));
      }
      if (heads) return;
      boxes.style.transform = `translate(${-v.scrollX}px, ${-v.scrollY}px)`;
      for (const { line, heard } of playing) line.style.transform = `translateX(${playheadOf(heard) * v.pps - v.scrollX}px)`;
    });
  }, [heads]);
  return <div ref={ref} className="others" aria-hidden="true" />;
}
