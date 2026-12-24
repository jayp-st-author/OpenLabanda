import { checked, client, rpc } from './client.ts';

export const bands = async () => checked(await (await client()).from('bands').select('id,name,band_members(person,admin)'));
export const makeBand = (title: string) => rpc<string>('make_band', { title });
export const renameBand = async (id: string, name: string) => checked(await (await client()).from('bands').update({ name }).eq('id', id).select().single());
export const removeFromBand = async (band: string, person: string) => checked(await (await client()).from('band_members').delete().match({ band, person }).select().single());
export const inviteToBand = (b: string, handle?: string) => rpc<string | null>('invite', { s: null, b, access: 'editor', handle });
