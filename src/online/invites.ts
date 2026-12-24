import { ask } from './client.ts';

export type Access = 'editor' | 'listener';
/** One that waits for me. `until` is a time in ms. */
export interface Invite { id: string; song: string; title: string; role: Access; sender: string; until: number }
/** One I sent. Without an address it is a link that works once. */
export interface SentInvite { id: string; mail: string | null; role: Access; until: number }

/** Returns the code for `#invite=`. */
export const invite = async (song: string, role: Access, mail?: string) => (await ask<{ code: string }>('invite', { song, role, mail })).code;
/** With the code of a link, or one that waits for me. */
export const accept = async (it: { code: string } | { id: string }) => (await ask<{ song: string }>('accept', it)).song;
export const myInvites = () => ask<Invite[]>('waiting');
export const sentInvites = (song: string) => ask<SentInvite[]>('sent', { song });
/** Take back one I sent, or say no to one I got. */
export const endInvite = (id: string) => ask('end', { id });
