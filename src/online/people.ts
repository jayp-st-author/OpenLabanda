import { ask, person } from './client.ts';

export interface Person { id: string; name: string }
/** `verified`: the link in the mail was opened. `invited`: this account may use the online studio. `admin`: may let new people in. */
export interface Me { verified: boolean; invited: boolean; admin: boolean; name: string | null; handle?: string }
/** What people see of someone, and what they published. Never an address. */
export interface Profile extends Person { handle: string | null; about: string; picture: string | null; songs: { id: string; name: string; at: number; seconds: number; copy: boolean }[] }

export async function whoami(name?: string): Promise<Me> {
  const me = await person();
  // The sign-in still says what was true when it was made, so look whether the link was opened since.
  if (!me.emailVerified) { await me.reload(); if (me.emailVerified) await me.getIdToken(true); }
  return ask<Me>('who', name === undefined ? {} : { name });
}

/** By exactly this username, or my own. */
export const profileOf = (handle?: string) => ask<Profile>('profile', { handle });
/** What stands on my profile besides the name. A picture of null takes it away. */
export const describe = (about: { handle?: string; about?: string; picture?: string | null }) => ask('describe', about);
