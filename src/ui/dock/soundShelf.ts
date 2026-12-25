/** The sounds someone likes and the ones they used last, kept in this browser. */
import { create } from 'zustand';

const KEY = 'openlab:sounds';
const RECENT = 12;
interface Shelf { favourites: string[]; recent: string[] }

const ids = (list: unknown): string[] => (Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []);

export function parseShelf(text: string | null): Shelf {
  try {
    const { favourites, recent } = JSON.parse(text ?? '{}') as Partial<Shelf>;
    return { favourites: ids(favourites), recent: ids(recent) };
  } catch { return { favourites: [], recent: [] }; }
}
const load = (): Shelf => {
  try { return parseShelf(localStorage.getItem(KEY)); } catch { return parseShelf(null); }
};

export const useShelf = create<Shelf>(load);

function save(change: (shelf: Shelf) => Partial<Shelf>): void {
  // Another tab may have changed it since.
  const now = typeof localStorage === 'undefined' ? useShelf.getState() : load();
  const next = { ...now, ...change(now) };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* Storage can be disabled. They last until the page closes. */ }
  useShelf.setState(next);
}

export const toggleFavourite = (id: string): void => save(({ favourites }) => (
  { favourites: favourites.includes(id) ? favourites.filter((f) => f !== id) : [...favourites, id] }
));
export const usedSound = (id: string): void => save(({ recent }) => ({ recent: [id, ...recent.filter((r) => r !== id)].slice(0, RECENT) }));
