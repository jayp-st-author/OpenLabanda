import { rpc } from './client.ts';

export type Access = 'editor' | 'listener';
export interface Target { song?: string; band?: string }
/** One that waits for me. */
export interface Invite { id: string; song: string | null; band: string | null; title: string; role: Access; sender: string; expires_at: string }
/** One I sent. Without a handle and an address it is a link that works once. */
export interface SentInvite { id: string; handle: string | null; email: string | null; role: Access; expires_at: string }

/** Returns the code for `#invite=`. */
export const invite = ({ song, band }: Target, access: Access, to: { handle?: string; mail?: string } = {}) => (
  rpc<string>('invite', { s: song ?? null, b: band ?? null, access, handle: to.handle ?? null, mail: to.mail ?? null })
);
export const accept = (code: string) => rpc<{ song: string | null; band: string | null }>('accept_invite', { code });
export const myInvites = () => rpc<Invite[]>('my_invites');
export const sentInvites = ({ song, band }: Target) => rpc<SentInvite[]>('sent_invites', { s: song ?? null, b: band ?? null });
/** Take back one I sent, or say no to one I got. */
export const endInvite = (i: string) => rpc<void>('end_invite', { i });
