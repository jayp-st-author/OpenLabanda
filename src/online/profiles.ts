import { checked, client, rpc } from './client.ts';
import { config } from './config.ts';

export interface Person { id: string; handle: string; name: string; picture: string | null }
export interface Profile extends Person { bio: string }
/** `invited`: this account may use the online studio. */
export interface Me { invited: boolean; profile: (Profile & { admin: boolean }) | null }

const COLUMNS = 'id,handle,name,bio,picture';
export const whoami = () => rpc<Me>('whoami');
/** Also without an account, but only for exactly this handle. */
export const profileOf = async (h: string): Promise<Profile | null> => (await rpc<Profile[]>('find_profile', { h: h.trim().toLowerCase() }))[0] ?? null;
export const profilesById = async (ids: string[]): Promise<Profile[]> => checked(await (await client()).from('profiles').select(COLUMNS).in('id', ids)) ?? [];
export const pictureUrl = ({ id, picture }: Person) => (picture ? `${config.url}/storage/v1/object/public/pictures/${id}?v=${Date.parse(picture)}` : null);

const myId = async () => checked(await (await client()).auth.getSession()).session!.user.id;
export async function saveProfile(handle: string, name: string, bio: string) {
  const db = await client();
  const profile = { handle: handle.trim().toLowerCase(), name: name.trim(), bio: bio.trim() };
  const id = await myId();
  const mine = checked(await db.from('profiles').select('id').eq('id', id).maybeSingle());
  const { error } = await (mine ? db.from('profiles').update(profile).eq('id', id) : db.from('profiles').insert(profile));
  if (error) throw new Error(error.code === '23505' ? 'Someone else has this handle. Choose another one.' : error.message);
}
/** Null takes the picture away. */
export async function savePicture(image: Blob | null) {
  const db = await client();
  const id = await myId();
  const bucket = db.storage.from('pictures');
  if (image) checked(await bucket.upload(id, await square(image), { upsert: true, contentType: 'image/jpeg' }));
  else checked(await bucket.remove([id]));
  const { error } = await db.from('profiles').update({ picture: image && new Date().toISOString() }).eq('id', id);
  if (error) throw new Error(error.message);
}
async function square(image: Blob): Promise<Blob> {
  const source = await createImageBitmap(image).catch(() => { throw new Error('This file can\'t be read as a picture. Choose a JPEG or PNG.'); });
  const size = Math.min(source.width, source.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  canvas.getContext('2d')!.drawImage(source, (source.width - size) / 2, (source.height - size) / 2, size, size, 0, 0, 256, 256);
  source.close();
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Choose a different picture.'))), 'image/jpeg', 0.9));
}
/** Songs have to be deleted first, with `deleteSong`. */
export const deleteAccount = (h: string) => rpc<void>('delete_account', { h });

export const passes = async () => checked(await (await client()).from('passes').select('email').order('email')) as { email: string }[];
export async function setPass(address: string, allow: boolean) {
  const table = (await client()).from('passes');
  const email = address.trim().toLowerCase();
  checked(await (allow ? table.insert({ email }) : table.delete().eq('email', email)));
}
