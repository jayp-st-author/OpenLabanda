/** While something is dragged over the studio: which track it will land on and where it will start. For files and for sounds from the panel. */
import { useLayoutEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { create } from 'zustand';
import type { Project, Track } from '../model/types.ts';
import { barLength, clamp, newTrack, snap } from '../model/ops.ts';
import { song } from './actions.ts';
import { type DropPlace, startOf, trackForFile } from './files.ts';
import { formatBars } from './format.ts';
import { gridSeconds, onFrame, useTransportState, useView } from './session.ts';
import { rowAt } from './timeline/layout.ts';
import { viewRows } from './timeline/Timeline.tsx';
import type { ViewState } from './view.ts';

export interface Point { target: EventTarget | null; clientX: number; clientY: number }
/** Without a track it gets a new one. `seconds` is null when nobody knows yet how long it is. */
export interface Landing { track?: Track; name?: string; seconds: number | null }
export interface Landings { time: number; all: Landing[] }

/** Asked anew on each frame, because the song, the scroll position and the playhead go on while the pointer rests. */
type Look = () => Landings | null;
export const useDrop = create<{ look: Look | null }>(() => ({ look: null }));
export const preview = (look: Look | null): void => { if (look !== useDrop.getState().look) useDrop.setState({ look }); };

/** Where on the timeline a point is, or nothing when it is elsewhere. The ruler says when and a track's head on which track, there at the playhead. */
export function dropPlace(e: Point): DropPlace | undefined {
  const at = e.target as Element, head = at.closest<HTMLElement>('[data-head]');
  if (head) return { time: startOf(), trackId: head.dataset.head! };
  const el = at.closest('.tl-scroll, .tl-ruler');
  if (!el) return undefined;
  const box = el.getBoundingClientRect();
  const v = useView.getState();
  const p = song();
  const row = el.classList.contains('tl-ruler') ? undefined : rowAt(viewRows(p, v), e.clientY - box.top + v.scrollY);
  const grid = gridSeconds(p);
  // Whole beats at least: what is let go a little beside a bar was meant for it.
  const step = grid && v.snap === 'auto' ? Math.max(grid, barLength(p) / p.timeSignature[0]) : grid;
  return { time: Math.max(0, snap((e.clientX - box.left + v.scrollX) / v.pps, step)), trackId: row?.type === 'track' ? row.track.id : null };
}

/** Before files are let go, the browser tells only their types. */
function fileLandings(types: readonly string[], place?: DropPlace): Landings | null {
  // Some browsers don't even tell those. Pictures and text among the files are left out by takeFiles.
  const usable = types.length ? types.filter((t) => !/^(image|text)\//.test(t)) : ['audio/'];
  if (!usable.length) return null;
  return { time: startOf(place), all: usable.map((t, i) => ({ track: trackForFile(song(), i, !/midi?$/.test(t), place), seconds: null })) };
}

interface FileDrag extends Point { defaultPrevented: boolean; dataTransfer: { items: ArrayLike<{ kind: string; type: string }> } }
/** Files are over the window. True when they open as a whole, as a song does, and don't go to a place on the timeline. */
export function filesOver(e: FileDrag, studio: boolean): boolean {
  const types = Array.from(e.dataTransfer.items).filter((i) => i.kind === 'file').map((i) => i.type);
  const whole = !studio || useTransportState.getState().recording || types.some((t) => !t || t.includes('zip'));
  const at = { target: e.target, clientX: e.clientX, clientY: e.clientY };
  // Pads and the Sounds panel take files themselves, and have said so by now.
  preview(whole || e.defaultPrevented ? null : () => fileLandings(types, dropPlace(at)));
  return whole;
}

/** In pixels from the corner of the visible clip area. */
export interface Ghost { left: number; top: number; width: number; height: number; color?: string; name?: string; where: string; open: boolean }
export interface Ghosts { ghosts: Ghost[]; /** Where it starts, if that can be seen. */ line: number | null }

/** What is seen of one that lies outside, in pixels. */
const EDGE = 6;

export function ghostsOf(p: Project, v: Pick<ViewState, 'pps' | 'scrollX' | 'scrollY' | 'width' | 'height' | 'rowScale' | 'automation' | 'size' | 'folded'>, { time, all }: Landings): Ghosts {
  const added = all.filter((to) => !to.track);
  // The new tracks are laid out along with the others, so they are shown exactly where they will be.
  const rows = viewRows({ ...p, tracks: [...p.tracks, ...added.map(() => newTrack('audio', ''))] }, v).filter((r) => r.type === 'track');
  const fresh = rows.slice(rows.length - added.length);
  // Out of sight at a side, it stays at that edge.
  const x = time * v.pps - v.scrollX, left = x > v.width ? v.width - EDGE : Math.max(0, x);
  const [bar, beat, rest] = formatBars(time, p).split('.');
  const ghost = (to: Landing, top: number, height: number): Ghost => ({
    left, top, height, width: clamp(x + (to.seconds ?? barLength(p) * 4) * v.pps, Math.min(left + EDGE, v.width), v.width) - left, color: to.track?.color, name: to.name,
    where: `${to.track?.name ?? 'New track'}, bar ${rest !== '00' ? `${bar}.${beat}.${rest}` : beat !== '1' ? `${bar}.${beat}` : bar}`, open: to.seconds === null,
  });
  const ghosts: Ghost[] = [];
  for (const to of all) {
    const row = to.track && rows.find((r) => r.track.id === to.track!.id);
    if (!row) continue;
    const top = clamp(row.y - v.scrollY, 0, v.height);
    ghosts.push(ghost(to, top, clamp(row.y + row.clipHeight - v.scrollY, top, v.height) - top));
  }
  if (added.length) {
    const height = Math.min(fresh[0]!.clipHeight, v.height);
    // Out of sight below, they stay at the bottom edge.
    const first = clamp(fresh[0]!.y - v.scrollY, 0, v.height - height);
    const tops = fresh.map((r) => first + r.y - fresh[0]!.y);
    // Never over the one that goes to a track of the song: that says how many more there are.
    const room = ghosts.some((g) => g.top + g.height > first) ? 0 : tops.filter((top) => top + height <= v.height).length;
    ghosts.push(...added.slice(0, room).map((to, i) => ghost(to, tops[i]!, height)));
    if (added.length > room) ghosts.at(-1)!.where += `, and ${added.length - room} more`;
  }
  return { ghosts, line: x >= 0 && x <= v.width ? x : null };
}

export function DropPreview() {
  return useDrop((s) => !!s.look) && <Layer />;
}

/** Room for a label at the right and lower edge, where it moves inwards. */
const LABEL = { width: 180, height: 18 };

function Layer() {
  const [shown, setShown] = useState<(Ghosts & { left: number; top: number; ruler: number; width: number; height: number }) | null>(null);
  useLayoutEffect(() => {
    let was = '';
    const draw = () => {
      const landings = useDrop.getState().look?.(), lanes = document.querySelector('.tl-scroll');
      const v = useView.getState();
      let now: typeof shown = null;
      if (landings && lanes) {
        const box = lanes.getBoundingClientRect(), top = lanes.closest('.tl')!.getBoundingClientRect().top;
        now = { ...ghostsOf(song(), v, landings), left: box.left, top, ruler: box.top - top, width: v.width, height: v.height };
      }
      const text = JSON.stringify(now);
      if (text !== was) setShown(now);
      was = text;
    };
    const clear = () => preview(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') clear(); };
    window.addEventListener('dragend', clear);
    window.addEventListener('keydown', onKey, true);
    draw();
    const stop = onFrame(draw);
    return () => { stop(); window.removeEventListener('dragend', clear); window.removeEventListener('keydown', onKey, true); };
  }, []);
  if (!shown) return null;
  const { ghosts, line, left, top, ruler, width, height } = shown;
  return (
    <div className="drop-preview" aria-hidden="true" style={{ left, top, width, height: ruler + height }}>
      <div style={{ top: ruler }}>
        {ghosts.map((g, i) => (
          <div key={i} className={`drop-ghost${g.open ? ' open' : ''}`} style={{ left: g.left, top: g.top, width: g.width, height: g.height, '--on': g.color } as CSSProperties}>
            <span style={{ left: Math.min(0, width - g.left - LABEL.width), top: Math.min(0, height - g.top - LABEL.height), maxWidth: Math.max(LABEL.width, width - g.left) }}>
              {g.name && <b>{g.name}</b>}<span>{g.where}</span>
            </span>
          </div>
        ))}
      </div>
      {line !== null && <i style={{ left: line }} />}
    </div>
  );
}
