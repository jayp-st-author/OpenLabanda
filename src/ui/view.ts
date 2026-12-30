/** How the studio is being looked at. Never saved with the song, never undone. */
import { create } from 'zustand';
import type { Id, Project } from '../model/types.ts';
import { clamp } from '../model/ops.ts';
import { divisionSeconds, MAX_PPS, MIN_PPS, scrollForZoom, type SnapDivision } from './grid.ts';

/** `track` is only offered on phones, where the track heads have no room. */
export type DockTab = 'track' | 'clip' | 'sound' | 'effects' | 'mixer';
export type Tool = 'select' | 'stretch';
/** Phones, and small tablets used with a finger, get the layout for touch. `narrow` is a small window on a computer. */
export type Size = 'wide' | 'narrow' | 'phone';

export interface ViewState {
  size: Size;
  /** Zoom, in pixels per second. */
  pps: number;
  scrollX: number;
  scrollY: number;
  /** Size of the visible clip area, kept up to date by the timeline. */
  width: number;
  height: number;
  /** Track height, 1 = normal. */
  rowScale: number;
  /** Tracks shown as one line, with a lower lane. */
  folded: ReadonlySet<Id>;
  snap: SnapDivision;
  snapOn: boolean;
  tool: Tool;
  /** Automation lanes are open. */
  automation: boolean;
  /** Tracks whose fader and pan moves are written down while the song plays. */
  armedAutomation: ReadonlySet<Id>;
  /** Which lane each track shows; volume when absent. */
  automationLane: Record<Id, string>;
  follow: boolean;
  dockTab: DockTab;
  dockOpen: boolean;
  dockHeight: number;
  side: boolean;
  clipFull: boolean;
  panelFull: boolean;
  positionAs: 'bars' | 'time';
  /** The piano roll shows velocities. V switches it. */
  velocityLane: boolean;
  /** Letter keys play notes instead of running shortcuts. */
  typingNotes: boolean;
  /** Changing the tempo also changes the speed of audio clips. */
  stretchWithTempo: boolean;
  /** Milliseconds a nudge moves the chosen clips by. */
  nudge: number;
  /** The sampler that was open last, and the pad chosen in it. */
  sampler: { trackId: Id; pitch: number } | null;
  /** The dock stays on this track while a clip is dragged to it, although pressing the clip chose another one. */
  heldDock: Id | null;
  /** On touch screens: tapping clips adds or removes them from the selection instead of replacing it. */
  choosing: boolean;
}

export const sizeOf = (matches: (query: string) => boolean): Size => (
  matches('(width < 700px), (width <= 1100px) and (height < 500px), (width <= 1100px) and (pointer: coarse)') ? 'phone'
    : matches('(width <= 1100px)') ? 'narrow' : 'wide'
);
/** A phone on its side: too low for bars above and below the timeline, so they go beside it. */
const SIDE = '(height < 500px) and (width >= 568px)';
const matches = (query: string): boolean => typeof matchMedia === 'function' && matchMedia(query).matches;

const initialSize = sizeOf(matches);
const screenHeight = typeof innerHeight === 'number' ? innerHeight : 900;

const NUDGE = 'openlab:nudge';
/** Kept on this computer: it belongs to how someone works, not to the song. */
function savedNudge(): number {
  try {
    const ms = Number(localStorage.getItem(NUDGE));
    return ms >= 1 && ms <= 500 ? ms : 10;
  } catch { return 10; }
}

export const useView = create<ViewState>(() => ({
  size: initialSize,
  pps: 40, scrollX: 0, scrollY: 0, width: 1000, height: 400, rowScale: 1, folded: new Set(), snap: 'auto', snapOn: true, tool: 'select',
  automation: false, armedAutomation: new Set(), automationLane: {}, follow: true, dockTab: initialSize === 'phone' ? 'track' : 'clip', dockOpen: false,
  dockHeight: Math.round(Math.max(200, Math.min(300, screenHeight * 0.36))), positionAs: 'bars',
  side: matches(SIDE), clipFull: false, panelFull: false,
  velocityLane: initialSize !== 'phone', typingNotes: false, stretchWithTempo: false, nudge: savedNudge(), sampler: null, heldDock: null, choosing: false,
}));
/** The same store under the name the dock uses. */
export const view = useView;

// The styles read the size from <html>, so where the layouts change is written down once, in `sizeOf`.
if (typeof matchMedia === 'function') {
  const measure = () => {
    const size = sizeOf(matches);
    document.documentElement.dataset.size = size;
    const side = size === 'phone' && matches(SIDE);
    document.documentElement.toggleAttribute('data-side', side);
    const old = useView.getState();
    if (size !== old.size) useView.setState({ size, side, ...(size === 'phone' || old.size === 'phone' ? { velocityLane: size !== 'phone' } : {}) });
    else if (side !== old.side) useView.setState({ side });
  };
  window.addEventListener('resize', measure);
  measure();
}

/** Seconds between snap points right now; 0 when snapping is off. */
export function gridSeconds(project: Project): number {
  const { snap, snapOn, pps } = useView.getState();
  return snapOn ? divisionSeconds(project, snap, pps) : 0;
}

/** Zoom, keeping the time under `pointerX` (pixels from the left of the clip area) in place. */
export function zoomTo(pps: number, pointerX?: number): void {
  const v = useView.getState();
  const next = clamp(pps, MIN_PPS, MAX_PPS);
  useView.setState({ pps: next, scrollX: scrollForZoom(v.scrollX, pointerX ?? v.width / 2, v.pps, next) });
}

/** After a new tempo, when seconds are `k` times as long: every bar stays where it is on the screen. */
export function keepBars(k: number): void {
  const v = useView.getState(), pps = clamp(v.pps / k, MIN_PPS, MAX_PPS);
  useView.setState({ pps, scrollX: v.scrollX * k * pps / v.pps });
}

/** The browser scrolls a hidden overflow by itself to show what gets the focus. The timeline has to go along. */
export function scrollAlong(e: { currentTarget: HTMLElement }): void {
  const by = e.currentTarget.scrollTop;
  if (!by) return;
  e.currentTarget.scrollTop = 0;
  useView.setState((v) => ({ scrollY: v.scrollY + by }));
}
export function setNudge(ms: number): void {
  const nudge = clamp(ms, 1, 500);
  useView.setState({ nudge });
  localStorage.setItem(NUDGE, String(nudge));
}

export const showDock = (dockTab: DockTab): void => useView.setState({ dockTab, dockOpen: true });

const FOLDED = 'openlab:folded';
type Folded = Record<Id, Id[]>;
function savedFolds(): Folded {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(FOLDED) ?? '{}');
    return all && typeof all === 'object' ? all as Folded : {};
  } catch { return {}; }
}
/** The tracks of a song that were folded in this browser. */
export function foldedOf(songId: Id): ReadonlySet<Id> {
  const ids = savedFolds()[songId];
  return new Set(Array.isArray(ids) ? ids : []);
}
/** Fold a track, or unfold it. It belongs to how someone looks at the song, so it isn't an edit. */
export function toggleFold(songId: Id, trackId: Id): void {
  const folded = new Set(useView.getState().folded);
  if (!folded.delete(trackId)) folded.add(trackId);
  useView.setState({ folded });
  const { [songId]: _, ...others } = savedFolds();
  try { localStorage.setItem(FOLDED, JSON.stringify(folded.size ? { ...others, [songId]: [...folded] } : others)); } catch { /* Folded until the song is closed. */ }
}
