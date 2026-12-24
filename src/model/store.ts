/** The open song, its undo history, and what is selected. */
import { create } from 'zustand';
import type { Id, Project } from './types.ts';
import { newProject } from './ops.ts';

interface Step {
  project: Project;
  /** What undoing this step undoes, e.g. "Split clip". */
  label: string;
}

const HISTORY_LIMIT = 300;

export interface Selection {
  trackId: Id | null;
  regionIds: ReadonlySet<Id>;
}

export interface StudioState {
  project: Project;
  past: Step[];
  future: Step[];
  /** Consecutive edits with the same key, such as one knob drag, undo as one. */
  mergeKey: string | null;
  selection: Selection;
  /** Edits since the last save. */
  dirty: boolean;

  open(project: Project): void;
  /** Change the song. Returning the same project changes nothing and leaves no undo step. */
  edit(label: string, change: (p: Project) => Project, mergeKey?: string): void;
  /** Call when a drag ends, so the next one gets its own undo step. */
  endGesture(): void;
  undo(): void;
  redo(): void;
  selectTrack(id: Id | null): void;
  selectRegions(ids: Iterable<Id>, trackId?: Id | null): void;
  markSaved(project: Project): void;
}

const nothing: Selection = { trackId: null, regionIds: new Set() };

/** Drop selected things that no longer exist. */
function prune(selection: Selection, p: Project): Selection {
  const regions = new Set(p.tracks.flatMap((t) => t.regions.map((r) => r.id)));
  return {
    trackId: p.tracks.some((t) => t.id === selection.trackId) ? selection.trackId : null,
    regionIds: new Set([...selection.regionIds].filter((id) => regions.has(id))),
  };
}

export const useStudio = create<StudioState>((set) => ({
  project: newProject(),
  past: [],
  future: [],
  mergeKey: null,
  selection: nothing,
  dirty: false,

  open: (project) => set({ project, past: [], future: [], mergeKey: null, selection: nothing, dirty: false }),

  edit: (label, change, mergeKey) => set((s) => {
    const project = change(s.project);
    if (project === s.project) return s;
    const merge = mergeKey !== undefined && mergeKey === s.mergeKey;
    return {
      project,
      past: merge ? s.past : [...s.past.slice(1 - HISTORY_LIMIT), { project: s.project, label }],
      future: [],
      mergeKey: mergeKey ?? null,
      selection: prune(s.selection, project),
      dirty: true,
    };
  }),

  endGesture: () => set({ mergeKey: null }),

  undo: () => set((s) => {
    const step = s.past.at(-1);
    if (!step) return s;
    return {
      project: step.project, past: s.past.slice(0, -1), future: [...s.future, { project: s.project, label: step.label }],
      mergeKey: null, selection: prune(s.selection, step.project), dirty: true,
    };
  }),

  redo: () => set((s) => {
    const step = s.future.at(-1);
    if (!step) return s;
    return {
      project: step.project, future: s.future.slice(0, -1), past: [...s.past, { project: s.project, label: step.label }],
      mergeKey: null, selection: prune(s.selection, step.project), dirty: true,
    };
  }),

  selectTrack: (trackId) => set({ selection: { trackId, regionIds: new Set() } }),
  selectRegions: (ids, trackId) => set((s) => ({
    selection: { trackId: trackId === undefined ? s.selection.trackId : trackId, regionIds: new Set(ids) },
  })),
  markSaved: (project) => set((s) => ({ dirty: s.project !== project })),
}));
