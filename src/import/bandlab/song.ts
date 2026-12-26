/** Which song of BandLab's a song came from, so that it can be recognised on another computer. */

/**
 * BandLab's id of the song, which stays the same with every version of it, as a hash in the form of a UUID. Only this is
 * kept in the song and goes online. Without an id of the song, that of its version has to do.
 */
export async function songHash(revision: unknown): Promise<string | undefined> {
  const { id, songId, song } = (revision ?? {}) as { id?: unknown; songId?: unknown; song?: { id?: unknown } | null };
  const known = [song?.id, songId, id].find((x) => typeof x === 'string' && x);
  return known === undefined ? undefined : hashed(known as string);
}
export async function hashed(id: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`bandlab ${id}`)));
  const hex = [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}
