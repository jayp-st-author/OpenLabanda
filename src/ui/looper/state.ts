/** The Looper: whether it is open, and how somebody likes it. The studio loads this at once, the rest when it opens. */
import { create } from 'zustand';
import type { StartOn } from '../../engine/looper.ts';
import { clamp } from '../../model/ops.ts';
import { useNotes } from '../notes.ts';
import { showChat } from '../online/room.ts';
import { useOnline } from '../online/state.ts';
import { closeSounds } from '../sounds/state.ts';
import { useView } from '../view.ts';

const KEY = 'openlab:looper';
/** Remembered on this computer. */
interface Kept {
  startOn: StartOn;
  /** Only one drums loop and one bass loop play at a time. */
  alone: boolean;
  volume: number;
  /** The effects are unfolded. Until somebody chooses, null: only on a computer, as a phone has little room for the pads. */
  effects: boolean | null;
}
function read(): Kept {
  let saved: Partial<Record<keyof Kept, unknown>> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* As if there were nothing. */ }
  const { startOn, alone, volume, effects } = saved;
  return {
    startOn: startOn === 'beat' || startOn === 'now' ? startOn : 'bar', alone: alone !== false,
    volume: typeof volume === 'number' && Number.isFinite(volume) ? clamp(volume, 0, 1) : 1,
    effects: typeof effects === 'boolean' ? effects : null,
  };
}
export const useLooper = create<Kept & { open: boolean }>(() => ({ open: false, ...read() }));
export function setLooper(change: Partial<Kept>): void {
  useLooper.setState(change);
  const { open: _, ...kept } = useLooper.getState();
  try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* Storage can be disabled. */ }
}

const isPhone = (): boolean => useView.getState().size === 'phone';
export const closeLooper = (): void => useLooper.setState({ open: false });
export const toggleLooper = (): void => (useLooper.getState().open ? closeLooper() : showLooper());
export function showLooper(): void {
  // On a phone panels cover each other. On a computer it takes the place of the dock, and Sounds stays beside it.
  if (isPhone()) {
    closeSounds();
    useNotes.setState({ open: false });
    if (useOnline.getState().chat) showChat(false);
  } else useView.setState({ dockOpen: false });
  useLooper.setState({ open: true });
}
useView.subscribe((s, old) => {
  if (s.dockOpen && !(old.dockOpen && s.dockTab === old.dockTab) && !isPhone() && useLooper.getState().open) closeLooper();
});
