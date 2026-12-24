import { checked, client, rpc } from './client.ts';
import type { Person } from './profiles.ts';

export interface Band { id: string; name: string; people: (Person & { admin: boolean })[] }

export async function bands(): Promise<Band[]> {
  const rows = checked(await (await client()).from('bands').select('id,name,band_members(admin,profiles(id,handle,name,picture))').order('name'));
  return (rows as unknown as { id: string; name: string; band_members: { admin: boolean; profiles: Person }[] }[])
    .map(({ id, name, band_members }) => ({ id, name, people: band_members.map((m) => ({ ...m.profiles, admin: m.admin })) }));
}
export const makeBand = (title: string) => rpc<string>('make_band', { title });
export const renameBand = async (id: string, name: string) => checked(await (await client()).from('bands').update({ name }).eq('id', id).select().single());
export const removeFromBand = async (band: string, person: string) => checked(await (await client()).from('band_members').delete().match({ band, person }).select().single());
export const leaveBand = (b: string) => rpc<void>('leave_band', { b });
