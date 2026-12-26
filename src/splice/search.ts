/** Searching Splice. All of it is free. */
import type { Project } from '../model/types.ts';
import { NOTE_NAMES, parseKey } from '../ui/dock/music.ts';
import { ask } from './account.ts';
import { type Answer, type Found, readCompatible, readDescribed, readSimilar } from './answers.ts';

export interface Choice {
  type: '' | 'loop' | 'oneshot';
  /** In the key of the song and close to its tempo. */
  fits: boolean;
  sort: 'relevance' | 'popularity' | 'recency';
}
export type Wanted = { by: 'words'; words: string } | { by: 'similar' | 'compatible'; to: Found };
type Setting = Pick<Project, 'bpm' | 'key'>;

/** Splice takes whole numbers. Single hits have no tempo, so asking for one would find none. */
function tempo({ type, fits }: Choice, { bpm }: Setting) {
  return fits && type !== 'oneshot' ? { bpm_min: Math.max(1, Math.floor(bpm * 0.85)), bpm_max: Math.ceil(bpm * 1.15) } : {};
}
export function describing(words: string, choice: Choice, song: Setting, page: number): Record<string, unknown> {
  const key = choice.fits ? parseKey(song.key) : null;
  return {
    query: words.trim().slice(0, 500), page, sort: choice.sort, ...(choice.type && { type: choice.type }), ...tempo(choice, song), ...(key && { key: NOTE_NAMES[key.tonic], scale: key.scale }),
  };
}

export async function search(wanted: Wanted, choice: Choice, song: Setting, page: number, signal?: AbortSignal): Promise<{ sounds: Found[]; more: boolean }> {
  const call = async (tool: string, args: Record<string, unknown>) => await (await ask({ do: 'call', tool, args }, signal)).json() as Answer;
  if (wanted.by === 'words') return readDescribed(await call('describe_a_sound', describing(wanted.words, choice, song, page)));
  const more = { ...(choice.type && { type: choice.type }), ...tempo(choice, song) };
  const sounds = wanted.by === 'similar' ? readSimilar(await call('find_similar_sounds', { asset_uuid: wanted.to.id, ...more }))
    : readCompatible(await call('find_compatible_sounds', { seed_asset_uuids: [wanted.to.id], ...more }));
  return { sounds, more: false };
}
