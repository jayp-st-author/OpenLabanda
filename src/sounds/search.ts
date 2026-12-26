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

/** Ordinary words, and those the names, kinds, genres and moods here have for them. */
const MEANS = new Map<string, string[]>([
  ['808', ['bass']], ['808s', ['bass']],
  ['sad', ['bittersweet', 'dark', 'nostalgic']], ['happy', ['upbeat', 'sunny', 'playful', 'bright']],
  ['rap', ['hiphop']], ['trap', ['hiphop']],
  ['beat', ['drums']], ['beats', ['drums']],
  ['chord', ['keys', 'pad', 'strum']], ['chords', ['chord', 'keys', 'pad', 'strum']],
]);
/** Says nothing about a sound while there are other words. */
const FILLER = /^(line|loop|sound)s?$/;
const has = (s: Sound, word: string): boolean => textOf(s).includes(word);
const fits = (s: Sound, word: string): boolean => has(s, word) || !!MEANS.get(word)?.some((w) => has(s, w));
const wordsOf = (f: Filter): string[] => plain(f.words).split(/\s+/).filter(Boolean);
const telling = (words: string[]): string[] => { const some = words.filter((w) => !FILLER.test(w)); return some.length ? some : words; };

/** What fits the filters and all words, first the sounds that have the words themselves. */
export function search(sounds: readonly Sound[], f: Filter): Sound[] {
  const words = wordsOf(f), needed = telling(words);
  const found = filtered(sounds, f).filter((s) => needed.every((w) => fits(s, w)));
  const exact = new Set(found.filter((s) => words.every((w) => has(s, w))));
  return [...exact, ...found.filter((s) => !exact.has(s))];
}

/** For when nothing fits all words: the sounds that fit most of them. */
export function closest(sounds: readonly Sound[], f: Filter): Sound[] {
  const words = telling(wordsOf(f));
  const counted = filtered(sounds, f).map((s) => ({ s, count: words.filter((w) => fits(s, w)).length }));
  const most = counted.reduce((max, { count }) => Math.max(max, count), 0);
  return most ? counted.filter(({ count }) => count === most).map(({ s }) => s) : [];
}

function filtered(sounds: readonly Sound[], f: Filter): Sound[] {
  const anyTempo = f.from <= TEMPO.min && f.to >= TEMPO.max;
  const genre = plain(f.genre);
  return sounds.filter((s) => (
    (!f.kind || s.kind === f.kind)
    && (!genre || s.genres.some((g) => plain(g) === genre))
    && (!f.instrument || instrumentName(s) === f.instrument)
    && (!f.scale || (s.key !== null && ((s.type === 'loop' && s.both) || parseKey(s.key)?.scale === f.scale)))
    && (anyTempo || (s.bpm !== null && s.bpm >= f.from && s.bpm <= f.to))
  ));
}
