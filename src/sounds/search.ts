/** Finding sounds by words and filters. */
import { instrumentName } from './catalogue.ts';
import { parseKey } from '../ui/dock/music.ts';
import type { Kind, Sound } from './types.ts';

export interface Filter {
  words: string;
  /** Empty means any. */
  kind: Kind | '';
  genre: string;
  /** Name of the instrument or kit. */
  instrument: string;
  scale: 'major' | 'minor' | '';
  from: number;
  to: number;
}
export const TEMPO = { min: 20, max: 400 };
export const ANY: Filter = { words: '', kind: '', genre: '', instrument: '', scale: '', from: TEMPO.min, to: TEMPO.max };
/** How many filters are on, the words not counted. */
export const filtersOn = (f: Filter): number => [f.kind, f.genre, f.instrument, f.scale, f.from > TEMPO.min || f.to < TEMPO.max].filter(Boolean).length;

/** "Lo-fi", "lofi" and "LOFI" are the same word. */
const plain = (text: string): string => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’-]/g, '');

const texts = new WeakMap<Sound, string>();
function textOf(s: Sound): string {
  let text = texts.get(s);
  if (text === undefined) texts.set(s, text = plain([s.name, s.pack, s.kind, instrumentName(s), ...s.genres, ...s.moods].join(' ')));
  return text;
}

export function search(sounds: readonly Sound[], f: Filter): Sound[] {
  const words = plain(f.words).split(/\s+/).filter(Boolean);
  const anyTempo = f.from <= TEMPO.min && f.to >= TEMPO.max;
  const genre = plain(f.genre);
  return sounds.filter((s) => (
    (!f.kind || s.kind === f.kind)
    && (!genre || s.genres.some((g) => plain(g) === genre))
    && (!f.instrument || instrumentName(s) === f.instrument)
    && (!f.scale || (s.key !== null && ((s.type === 'loop' && s.both) || parseKey(s.key)?.scale === f.scale)))
    && (anyTempo || (s.bpm !== null && s.bpm >= f.from && s.bpm <= f.to))
    && words.every((w) => textOf(s).includes(w))
  ));
}
