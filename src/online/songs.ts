import type { Project } from '../model/types.ts';
import { applyBatch } from '../share/batch.ts';
import type { Numbered, Snapshot } from '../share/session.ts';
import { usedAssets, validateProject } from '../storage/validate.ts';
import { checked, client, rpc } from './client.ts';
import { cleanup, upload } from './sounds.ts';

export const songs = async () => checked(await (await client()).from('songs').select('*').order('updated_at', { ascending: false }));
export const members = async (song: string) => checked(await (await client()).from('members').select('person,role').eq('song', song));
export const removeMember = async (song: string, person: string) => checked(await (await client()).from('members').delete().match({ song, person }).select().single());
export const invite = (s: string, access: 'editor' | 'listener', handle?: string) => rpc<string | null>('invite', { s, b: null, access, handle });
export const accept = (code: string) => rpc<string>('accept_invite', { code });
export const versions = async (song: string) => checked(await (await client()).from('versions').select('id,name,number,author,at').eq('song', song).order('at', { ascending: false }));
export const version = async (id: string) => validateProject(checked(await (await client()).from('versions').select('project').eq('id', id).single())?.project);
export const saveVersion = (s: string, state: Snapshot, title?: string) => rpc<void>('save_version', { s, num: state.number, doc: state.project, title });
export const copySong = (s: string) => rpc<string>('copy_song', { s });
export const published = (person: string) => rpc<{ id: string; name: string; owner: string; listen: string; allow_copy: boolean; published_at: string }[]>('published', { person });
export const unpublish = (s: string) => rpc<void>('publish', { s, mix: null, copyable: false });

export async function publish(s: string, file: Blob, copyable: boolean) {
  const mix = await upload(s, 'mix-' + crypto.randomUUID(), file);
  await rpc('publish', { s, mix, copyable });
}

export async function deleteSong(s: string) {
  await rpc('delete_song', { s });
  await cleanup();
}

export async function putOnline(doc: Project, read: (id: string) => Promise<Blob | undefined>, b?: string) {
  const s = await rpc<string>('new_song', { doc: validateProject(doc), b });
  const required = usedAssets(doc);
  try {
    for (const [id, asset] of Object.entries(doc.assets)) {
      const data = await read(id);
      if (data) await upload(s, id, data);
      else if (required.has(id)) throw new Error('The audio for “' + asset.name + '” is missing.');
    }
    return s;
  } catch (cause) {
    throw Object.assign(new Error('Upload stopped. The incomplete song is online. Resume or delete it.', { cause }), { song: s });
  }
}

interface Reply { project: unknown; number: number; done: number; batches: Numbered[] }
export async function catchUp(s: string, c: string, since: number) {
  const { project, number, done, batches } = await rpc<Reply>('catch_up', { s, c, since });
  if (!project) return { type: 'batches' as const, batches, answer: true };
  const state = { project: validateProject(project), number };
  for (const batch of batches) {
    state.project = applyBatch(state.project, batch.changes) ?? state.project;
    state.number = batch.number;
  }
  return { type: 'snapshot' as const, ...state, done };
}

export async function openSong(s: string): Promise<Snapshot> {
  const state = await catchUp(s, crypto.randomUUID(), 0);
  if (state.type !== 'snapshot') throw new Error('No saved version of this song is available.');
  return state;
}
