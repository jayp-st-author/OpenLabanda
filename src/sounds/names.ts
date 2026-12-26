/** What the name of a sound file and its folders say about the sound. There is no rule for such names, so what isn't clear stays empty. */
import { keyName } from '../ui/dock/music.ts';
import type { Kind } from './types.ts';

export interface Named {
  name: string;
  bpm: number | null;
  key: string | null;
  kind: Kind | null;
  /** Off for drums and effects, which have no key. */
  follows: boolean;
}

/** The first that fits wins: a bass drum is a drum, and a synth pad is a pad. */
const WORDS: readonly (readonly [Kind | 'Effect', RegExp])[] = [
  ['Drums', /^(drums?|drumloops?|beats?|breakbeats?|breaks?|kicks?|snares?|claps?|hats?|hihats?|rims?|rimshots?|toms?|cymbals?|crash|crashes|rides?)$/],
  ['Percussion', /^(percs?|percussions?|shakers?|congas?|bongos?|tambourines?|claves?|cowbells?|maracas?|timbales?)$/],
  ['Bass', /^(bass|basses|basslines?|subs?|reese)$/],
  ['Guitar', /^(guitars?|gtrs?)$/],
  ['Pad', /^(pads?|drones?)$/],
  ['Strings', /^(strings?|violins?|violas?|cellos?)$/],
  ['Brass', /^(brass|trumpets?|trombones?|horns?|sax|saxophones?)$/],
  ['Keys', /^(keys|pianos?|epianos?|rhodes|wurli|wurlitzer|organs?|clavinet)$/],
  ['Synth', /^(synths?|leads?|arps?|plucks?)$/],
  ['Melody', /^(melody|melodies|melodic)$/],
  ['Effect', /^(fx|sfx|risers?|impacts?|sweeps?|noises?|foley|uplifters?|downlifters?|whoosh|whooshes)$/],
];
function kindIn(text: string): Kind | 'Effect' | undefined {
  const words = text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  return WORDS.find(([, word]) => words.some((w) => word.test(w)))?.[0];
}

const TEMPO = /^[1-9]\d{1,2}(\.\d+)?$/;
const isTempo = (part = ''): boolean => TEMPO.test(part) && Number(part) >= 50 && Number(part) <= 220;
/** Small letters alone are words, such as "am". */
const KEY = /^([A-G][#b♯♭]?(m|min|minor|maj|major|Min|Minor|Maj|Major|MIN|MINOR|MAJ|MAJOR)?|[a-g]([#♯]m?|[#b♯♭]?(min|minor|maj|major)))$/;
const MODE = /^(min|minor|maj|major)$/i;
const NOTE = /^[A-G][#b♯♭]?$/;

/** `file` with its ending, `folders` from the pack down to it. */
export function fromName(file: string, folders: readonly string[] = []): Named {
  const plain = file.replace(/\.[^.]*$/, '');
  const parts = plain.replace(/bpm/gi, ' bpm ').split(/[\s_\-,()[\]{}+&]+/).filter(Boolean);

  const tempos = parts.flatMap((p, i) => (isTempo(p) ? [i] : []));
  const tempo = tempos.find((i) => parts[i + 1]?.toLowerCase() === 'bpm') ?? tempos.find((i) => parts[i - 1]?.toLowerCase() === 'bpm') ?? tempos.at(-1);
  // The one closest to the sound decides: a loop may lie in a pack of loops and one-shots.
  const said = [plain, ...folders.toReversed()].find((t) => /one[\s_-]*shot|loop/i.test(t)) ?? '';
  const isHit = /one[\s_-]*shot/i.test(said) && !/loop/i.test(said);

  const key = parts.flatMap((p, i) => {
    if (NOTE.test(p) && MODE.test(parts[i + 1] ?? '')) return [p + parts[i + 1]!.toLowerCase()];
    if (!KEY.test(p)) return [];
    // A single letter is more often a part or a version.
    const before = parts[i - 1]?.toLowerCase() === 'bpm' ? i - 2 : i - 1;
    return p.length > 1 || i === parts.length - 1 || (tempo !== undefined && before === tempo) ? [p] : [];
  }).at(-1);

  // The pack, and the folder in it that repeats its name, are about all of its sounds.
  const about = folders.slice(folders.length > 2 ? 2 : 1).toReversed();
  const kind = [plain, ...about].map(kindIn).find(Boolean);
  const follows = kind !== 'Drums' && kind !== 'Percussion' && kind !== 'Effect';
  return {
    name: plain.replaceAll('_', ' ').trim() || file, bpm: tempo === undefined || isHit ? null : Number(parts[tempo]),
    key: key && follows ? keyName(key).replace('♭', 'b') : null, kind: kind === 'Effect' || !kind ? null : kind, follows,
  };
}
