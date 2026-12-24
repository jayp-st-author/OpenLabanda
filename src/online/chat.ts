import { checked, client } from './client.ts';

export interface Message { id: number; author: string; text: string; at: string; kind: 'text' | 'joined'; key: string | null }

/** Sending the same `key` again changes nothing, so a message whose answer got lost can just be repeated. */
export async function post(song: string, text: string, key: string) {
  const { error } = await (await client()).from('messages').insert({ song, text, key });
  if (error && error.code !== '23505') throw Object.assign(new Error(error.message), { code: error.code });
}
export const messages = async (song: string, after = 0): Promise<Message[]> => (
  checked(await (await client()).from('messages').select('id,author,text,at,kind,key').eq('song', song).gt('id', after).order('id', { ascending: false }).limit(500)) ?? []
).reverse();
