/** The bus whose effects the dock shows instead of the selected track's, if any. */
import { create } from 'zustand';
import type { Bus, Id } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';

const useShown = create<{ id: Id | null }>(() => ({ id: null }));

export const showBus = (id: Id | null): void => useShown.setState({ id });

export function useFxBus(): Bus | null {
  const id = useShown((s) => s.id);
  return useStudio((s) => s.project.buses.find((b) => b.id === id) ?? null);
}

// Edits tidy the selection too, so only a selection that changes by itself is somebody selecting something.
useStudio.subscribe((s, old) => {
  const { id } = useShown.getState();
  if (id === null) return;
  const selected = s.project === old.project && s.selection !== old.selection && (s.selection.trackId || s.selection.regionIds.size);
  if (selected || !s.project.buses.some((b) => b.id === id)) showBus(null);
});
