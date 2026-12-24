import { checked, client } from './client.ts';

export const post = async (song: string, text: string) => checked(await (await client()).from('messages').insert({ song, text }));
export const messages = async (song: string, after = 0) => checked(await (await client()).from('messages').select('*').eq('song', song).gt('id', after).order('id'));
