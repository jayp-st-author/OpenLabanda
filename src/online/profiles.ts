import { checked, client } from './client.ts';

export const profiles = async () => checked(await (await client()).from('profiles').select('id,handle,name,bio').order('handle'));
export async function saveProfile(handle: string, name: string, bio: string) {
  const db = await client();
  const profile = { handle: handle.trim().toLowerCase(), name: name.trim(), bio };
  const { id } = checked(await db.auth.getUser()).user!;
  const mine = checked(await db.from('profiles').select('id').eq('id', id).maybeSingle());
  checked(await (mine ? db.from('profiles').update(profile).eq('id', id) : db.from('profiles').insert(profile)));
}
export async function picture(image: Blob) {
  const db = await client();
  const { id } = checked(await db.auth.getUser()).user!;
  const source = await createImageBitmap(image);
  const size = Math.min(source.width, source.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  canvas.getContext('2d')!.drawImage(source, (source.width-size)/2, (source.height-size)/2, size, size, 0, 0, 512, 512);
  source.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) throw new Error('Choose a different picture.');
  checked(await db.storage.from('pictures').upload(id, blob, { upsert: true }));
  return db.storage.from('pictures').getPublicUrl(id).data.publicUrl;
}
export const passes = async () => checked(await (await client()).from('passes').select('email'));
export async function setPass(address: string, allow: boolean) {
  const table = (await client()).from('passes');
  const email = address.trim().toLowerCase();
  checked(await (allow ? table.insert({ email }) : table.delete().eq('email', email)));
}
