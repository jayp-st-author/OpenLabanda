import type { Project } from '../model/types.ts';
import { applyBatch, checkShared } from '../share/batch.ts';
import type { Numbered, Snapshot } from '../share/session.ts';
import { checked, client, rpc } from './client.ts';
import type { Access } from './invites.ts';
import type { Person } from './profiles.ts';
import { cleanup, upload, type Progress } from './sounds.ts';

export type Role = 'owner' | Access;
export interface OnlineSong {
  id: string; name: string; owner: string; owner_name: string; role: Role; band: string | null; band_name: string | null;
  updated_at: string; updated_by: string | null; published: boolean; allow_copy: boolean;
}
export type SongPerson = Person & { role: Role; in_band: boolean };
export interface OnlineVersion { id: string; name: string | null; number: number; author: string | null; at: string }
export interface Published { id: string; name: string; owner: string; listen: string; allow_copy: boolean; published_at: string }

export const songs = () => rpc<OnlineSong[]>('my_songs');
export const songPeople = (s: string) => rpc<SongPerson[]>('song_people', { s });
export const setRole = (s: string, who: string, access: Access) => rpc<void>('set_role', { s, who, access });
export const setBand = (s: string, b: string | null) => rpc<void>('set_band', { s, b });
/** Also how someone leaves by themselves. */
export const removeMember = async (song: string, person: string) => checked(await (await client()).from('members').delete().match({ song, person }).select().single());

export const versions = async (song: string): Promise<OnlineVersion[]> => checked(await (await client()).from('versions').select('id,name,number,author,at').eq('song', song).order('at', { ascending: false })) ?? [];
export const version = async (id: string) => checkShared(checked(await (await client()).from('versions').select('project').eq('id', id).single())?.project);
export const saveVersion = (s: string, state: Snapshot, title?: string) => rpc<void>('save_version', { s, num: state.number, doc: state.project, title });
/** Only the owner can. */
export const deleteVersion = (v: string) => rpc<void>('delete_version', { v });

export const published = (person: string) => rpc<Published[]>('published', { person });
export async function unpublish(s: string) {
  await rpc('publish', { s, mix: null, copyable: false });
  await cleanup();
}
/** `mix` is what people hear. `state` gives the newest confirmed song, which is what a copy starts from. */
export async function publish(s: string, mix: Blob, copyable: boolean, state: () => Snapshot, progress?: Progress, signal?: AbortSignal) {
  const file = await upload(s, 'mix-' + crypto.randomUUID(), mix, progress, signal);
  for (let tries = 1; ; tries++) {
    try {
      await saveVersion(s, state());
      await rpc('publish', { s, mix: file, copyable });
      break;
    } catch (e) {
      // Someone made an edit in between. The next notice brings it here.
      if (tries === 8) throw e;
      await new Promise((resolve) => { setTimeout(resolve, 400); });
    }
  }
  await cleanup();
}
/** A copy of a published song, with a new id inside, so both can be open on one computer. */
export const copySong = (s: string) => rpc<string>('copy_song', { s });

export async function deleteSong(s: string) {
  await rpc('delete_song', { s });
  await cleanup();
}

/** Puts a song online without its sounds. Send those with `upload`. */
export const newSong = (doc: Project) => rpc<string>('new_song', { doc: checkShared(doc), b: null });

interface Reply { project: unknown; number: number; done: number; saved: number | null; batches: Numbered[] }
/** `saved`: for the owner, the number of the newest version of theirs. New people start from that one. */
export async function catchUp(s: string, c: string, since: number) {
  const { project, number, done, saved, batches } = await rpc<Reply>('catch_up', { s, c, since });
  if (!project) return { type: 'batches' as const, batches, answer: true, saved };
  const state = { project: checkShared(project), number };
  for (const batch of batches) {
    state.project = applyBatch(state.project, batch.changes) ?? state.project;
    state.number = batch.number;
  }
  return { type: 'snapshot' as const, ...state, done, saved };
}

export async function openSong(s: string): Promise<Snapshot> {
  const state = await catchUp(s, crypto.randomUUID(), 0);
  if (state.type !== 'snapshot') throw new Error('No saved version of this song is available.');
  return state;
}
