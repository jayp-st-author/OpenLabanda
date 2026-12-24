/** How the studio is being looked at. Never saved with the song, never undone. */
import { create } from 'zustand';
import type { Id, Project } from '../model/types.ts';
import { clamp } from '../model/ops.ts';
import { divisionSeconds, MAX_PPS, MIN_PPS, scrollForZoom, type SnapDivision } from './grid.ts';

export type DockTab = 'clip' | 'sound' | 'effects' | 'mixer';
export type Tool = 'select' | 'stretch';

export interface ViewState {
  /** Zoom, in pixels per second. */
  pps: number;
  scrollX: number;
  scrollY: number;
  /** Size of the visible clip area, kept up to date by the timeline. */
  width: number;
  height: number;
  /** Track height, 1 = normal. */
  rowScale: number;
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
  positionAs: 'bars' | 'time';
  /** The piano roll shows velocities. V switches it. */
  velocityLane: boolean;
  /** Letter keys play notes instead of running shortcuts. */
  typingNotes: boolean;
  /** Changing the tempo also changes the speed of audio clips. */
  stretchWithTempo: boolean;
}

const screen = typeof innerWidth === 'number' ? { width: innerWidth, height: innerHeight } : { width: 1440, height: 900 };

export const useView = create<ViewState>(() => ({
  pps: 40, scrollX: 0, scrollY: 0, width: 1000, height: 400, rowScale: 1, snap: 'auto', snapOn: true, tool: 'select',
  automation: false, armedAutomation: new Set(), automationLane: {}, follow: true, dockTab: 'clip', dockOpen: screen.width >= 900,
  dockHeight: Math.round(Math.max(200, Math.min(300, screen.height * 0.36))), positionAs: 'bars',
  velocityLane: true, typingNotes: false, stretchWithTempo: false,
}));
/** The same store under the name the dock uses. */
export const view = useView;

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

export const showDock = (dockTab: DockTab): void => useView.setState({ dockTab, dockOpen: true });
