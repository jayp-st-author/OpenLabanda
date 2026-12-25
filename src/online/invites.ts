import { ask } from './client.ts';

export type Access = 'editor' | 'listener';
/** What someone is invited to. */
export type Target = { song: string } | { band: string };
/** One that waits for me, to a song or a band. `until` is a time in ms. */
export interface Invite { id: string; song?: string; band?: string; title: string; role: Access; sender: string; until: number }
/** One I sent. For neither an address nor a username it is a link that works once. */
export interface SentInvite { id: string; mail: string | null; handle?: string; role: Access; until: number }

/** Returns the code for `#invite=`. */
export const invite = async (to: Target, role: Access, who: { mail?: string; handle?: string } = {}) => (await ask<{ code: string }>('invite', { ...to, role, ...who })).code;
/** With the code of a link, or one that waits for me. */
export const accept = (it: { code: string } | { id: string }) => ask<Target>('accept', it);
export const myInvites = () => ask<Invite[]>('waiting');
export const sentInvites = (to: Target) => ask<SentInvite[]>('sent', to);
/** Take back one I sent, or say no to one I got. */
export const endInvite = (id: string) => ask('end', { id });
