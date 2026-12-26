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
  /** The redo steps there were before the edits with this key, for when they are cancelled. */
  aside: Step[];
  selection: Selection;
  /** Edits since the last save. */
  dirty: boolean;

  open(project: Project): void;
  /** Change the song. Returning the same project changes nothing and leaves no undo step. */
  edit(label: string, change: (p: Project) => Project, mergeKey?: string): void;
  /** Call when a drag ends, so the next one gets its own undo step. */
  endGesture(): void;
  /** Take back the edits with this key as if they had never been: unlike after `undo`, there is nothing to redo, and what there was comes back. */
  cancelGesture(key: string): void;
  undo(): void;
  redo(): void;
  /**
   * Take in what others did to the song, now and in every undo step, so undo only takes back what was done
   * here. Steps that no longer change anything go. `change` must give an equal result for equal songs.
   */
  receive(change: (p: Project) => Project): void;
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

/** `next`, with each part that equals the same part of `prev` replaced by it. Gives `prev` itself when all is equal. */
export function reuse<T extends object>(prev: T, next: T): T {
  if (prev === next) return prev;
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  // Different things have different ids, so there is no need to look inside.
  if (Array.isArray(prev) !== Array.isArray(next) || a.id !== b.id) return next;
  const keys = Object.keys(b);
  let equal = keys.length === Object.keys(a).length;
  let out = b;
  for (const k of keys) {
    const [from, to] = [a[k], b[k]];
    if (from === to && k in a) continue;
    const part = from && to && typeof from === 'object' && typeof to === 'object' ? reuse(from, to) : to;
    if (part !== from) equal = false;
    if (part === to) continue;
    if (out === b) out = (Array.isArray(b) ? [...b] : { ...b }) as Record<string, unknown>;
    out[k] = part;
  }
  return equal ? prev : out as T;
}

export const useStudio = create<StudioState>((set) => ({
  project: newProject(),
  past: [],
  future: [],
  mergeKey: null,
  aside: [],
  selection: nothing,
  dirty: false,

  open: (project) => set({ project, past: [], future: [], mergeKey: null, aside: [], selection: nothing, dirty: false }),

  edit: (label, change, mergeKey) => set((s) => {
    const project = change(s.project);
    if (project === s.project) return s;
    const merge = mergeKey !== undefined && mergeKey === s.mergeKey;
    return {
      project,
      past: merge ? s.past : [...s.past.slice(1 - HISTORY_LIMIT), { project: s.project, label }],
      future: [],
      mergeKey: mergeKey ?? null,
      aside: merge ? s.aside : mergeKey === undefined ? [] : s.future,
      selection: prune(s.selection, project),
      dirty: true,
    };
  }),

  endGesture: () => set({ mergeKey: null, aside: [] }),

  // The song may have been saved in the middle of it, so it is saved again.
  cancelGesture: (key) => set((s) => {
    const step = s.past.at(-1);
    if (s.mergeKey !== key || !step) return s;
    return { project: step.project, past: s.past.slice(0, -1), future: s.aside, mergeKey: null, aside: [], selection: prune(s.selection, step.project), dirty: true };
  }),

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

  receive: (change) => set((s) => {
    const project = change(s.project);
    // From now outwards, each song shares with its neighbour what is equal, so a step without effect shows.
    const gone = new Set<Step>();
    const outwards = (steps: Step[], from = project): Step[] => {
      let near = from;
      return steps.toReversed().flatMap((step) => {
        const song = reuse(near, change(step.project));
        if (song === near) { gone.add(step); return []; }
        near = song;
        return [song === step.project ? step : { ...step, project: song }];
      }).reverse();
    };
    const past = outwards(s.past);
    const future = outwards(s.future);
    // Without the step its gesture began with, the rest of the gesture needs a new one.
    const cut = s.past.length > 0 && gone.has(s.past.at(-1)!);
    // These follow the song from before the gesture.
    const aside = outwards(s.aside, cut ? project : past.at(-1)?.project);
    const unchanged = (now: Step[], before: Step[]) => now.length === before.length && now.every((step, i) => step === before[i]);
    if (project === s.project && unchanged(past, s.past) && unchanged(future, s.future) && unchanged(aside, s.aside)) return s;
    return {
      project, past, future: cut && aside.length ? aside : future, aside: cut ? [] : aside,
      mergeKey: cut ? null : s.mergeKey,
      selection: prune(s.selection, project),
      dirty: s.dirty || project !== s.project,
    };
  }),

  selectTrack: (trackId) => set({ selection: { trackId, regionIds: new Set() } }),
  selectRegions: (ids, trackId) => set((s) => ({
    selection: { trackId: trackId === undefined ? s.selection.trackId : trackId, regionIds: new Set(ids) },
  })),
  markSaved: (project) => set((s) => ({ dirty: s.project !== project })),
}));
