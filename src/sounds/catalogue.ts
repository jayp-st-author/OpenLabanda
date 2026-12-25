/** Everything there is to find in the Sounds panel, apart from the user's own. Loaded only once the panel opens. */
import { drumSound, soundsFor } from '../instruments/kits.ts';
import { instrumentById, instruments } from '../instruments/registry.ts';
import type { InstrumentCategory } from '../instruments/types.ts';
import { bandPacks } from './packs-bands.ts';
import { beatPacks } from './packs-beats.ts';
import { clubPacks } from './packs-club.ts';
import { readPack } from './score.ts';
import type { Kind, Pack, Single, Sound } from './types.ts';

export const packs: Pack[] = [...beatPacks, ...clubPacks, ...bandPacks].map(readPack);

const KIND_OF: Partial<Record<InstrumentCategory, Kind>> = {
  keys: 'Keys', organ: 'Keys', mallet: 'Keys', synth: 'Synth', pluck: 'Synth', bass: 'Bass', pad: 'Pad', strings: 'Strings', brass: 'Brass', guitar: 'Guitar',
};
/** The drums of a kit that nobody hits with a stick or a foot pedal. */
const SMALL = [54, 56, 60, 61, 62, 63, 64, 67, 68, 70, 75, 76];

const common = { type: 'single', genres: [], moods: [], bpm: null, key: null } as const;
/** Straight from the kits and the instruments, so a new one there is here too. A drum that several kits share is listed once. */
const drums = [...new Set(instruments.flatMap((i) => i.pads?.map((p) => p.pitch) ?? []))].sort((a, b) => a - b).flatMap((pitch): Single[] => (
  soundsFor('', pitch)[0]!.sounds.map(({ value }) => {
    const { kit, name } = drumSound(value)!;
    return { ...common, genres: [], moods: [], id: `hit/${value}`, name, pack: kit.name, kind: kit.id === 'percussion-kit' || SMALL.includes(pitch) ? 'Percussion' : 'Drums', on: kit.id, pitch };
  })
));
const notes = instruments.flatMap((i): Single[] => {
  const kind = KIND_OF[i.category];
  return kind ? [{ ...common, genres: [], moods: [], id: `note/${i.id}`, name: i.name, pack: 'One note', kind, on: i.id, pitch: kind === 'Bass' ? 36 : kind === 'Guitar' ? 48 : 60 }] : [];
});
export const singles: Single[] = [...drums, ...notes];

export const ours: Sound[] = [...packs.flatMap((p) => p.sounds), ...singles];
export const genres: string[] = [...new Set(packs.map((p) => p.genre))].sort();
export const instrumentName = (sound: Sound): string => (sound.type === 'audio' ? 'Recording' : instrumentById(sound.on)?.name ?? '');
