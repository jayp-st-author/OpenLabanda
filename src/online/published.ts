import { ask } from './client.ts';
import { fetchParts, fingerprint, type Links, type Progress, upload } from './sounds.ts';

/** What the page of a published song says. `copy`: others may open their own copy. */
export interface Published {
  id: string; name: string; text: string; picture: string | null; people: string[]; seconds: number; at: number; copy: boolean; mine: boolean; by: { name: string; handle: string | null };
}
/** The words and the permission. Without a `picture` the old one stays, and null takes it away. */
export interface About { name: string; text: string; copy: boolean; picture?: string | null }

export const listen = (id: string) => ask<Published>('listen', { id });
/** The whole mix at once: it plays and seeks without asking again, however often. */
export const mixOf = async (id: string, progress?: Progress): Promise<Blob> => fetchParts(await ask<Links>('play', { id }), progress);
/** Returns the id for `#listen/`, which stays the same for newer versions. Without a `mix` the one that is out stays. */
export async function publish(song: string, about: About, mix?: { file: Blob; seconds: number }, progress?: Progress, signal?: AbortSignal): Promise<string> {
  let asset: string | undefined;
  if (mix) {
    // Named after what is in it, so that trying again goes on with the same one.
    asset = `published-mix-${(await fingerprint(mix.file)).slice(0, 16)}`;
    await upload(song, asset, mix.file, progress, signal);
  }
  return (await ask<{ id: string }>('publish', { song, ...about, asset, seconds: mix?.seconds })).id;
}
export const takeDown = (id: string) => ask('unpublish', { id });
/** Returns my new song. */
export const copySong = async (id: string) => (await ask<{ song: string }>('copy', { id })).song;
