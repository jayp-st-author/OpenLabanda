import { client, read, write } from './client.ts';

export interface Message { key: string; author: string; name: string; text: string; /** The server's time in ms. */ at: number; kind: 'text' | 'joined' }
export interface Row { by: string; name: string; text: string; at: number; kind?: string }

/** Oldest first. Anything that isn't a message is left out. */
export const messagesOf = (rows: Record<string, Row> | null): Message[] => Object.entries(rows ?? {})
  .filter(([, m]) => typeof m?.by === 'string' && typeof m.name === 'string' && typeof m.text === 'string' && typeof m.at === 'number')
  .map(([key, m]): Message => ({ key, author: m.by, name: m.name, text: m.text, at: m.at, kind: m.kind === 'joined' ? 'joined' : 'text' }))
  .sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));

/** To a song, or with `talk` to a band. Sending the same `key` again changes nothing, so a message whose answer got lost can just be repeated. */
export async function post(song: string, me: { id: string; name: string }, text: string, key: string, place: 'messages' | 'talk' = 'messages'): Promise<void> {
  const { fb } = await client();
  try { await write({ [`${place}/${song}/${key}`]: { by: me.id, name: me.name, text, at: fb.serverTimestamp() } }); } catch (e) {
    if (!await read(`${place}/${song}/${key}`)) throw e;
  }
}
