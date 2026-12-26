import { ask, person } from './client.ts';

export interface Person { id: string; name: string }
/** `verified`: the link in the mail was opened. `invited`: this account may use the online studio. `admin`: may let new people in. `owner`: runs the online studio.
 * `leaving`: deleting this account was begun and isn't finished. */
export interface Me { verified: boolean; invited: boolean; admin: boolean; name: string | null; handle?: string; owner?: boolean; leaving?: boolean }
/** What people see of someone, and what they published. Never an address. */
export interface Profile extends Person { handle: string | null; about: string; picture: string | null; songs: { id: string; name: string; at: number; seconds: number; copy: boolean }[] }

export async function whoami(name?: string): Promise<Me> {
  const me = await person();
  // The pass still says what was true when it was made, so look whether the link was opened since. Only the pass counts:
  // `emailVerified` may be ahead of it, when the page was closed or the connection went before a new one came.
  if (!(await me.getIdTokenResult()).claims.email_verified) { await me.reload(); if (me.emailVerified) await me.getIdToken(true); }
  return ask<Me>('who', name === undefined ? {} : { name }, { as: me.uid });
}

/** By exactly this username, or my own. */
export const profileOf = (handle?: string) => ask<Profile>('profile', { handle });
/** What stands on my profile besides the name. A picture of null takes it away. */
export const describe = (about: { handle?: string; about?: string; picture?: string | null }) => ask('describe', about);

/** Everything online of the person with this id, and the sign-in last. The server does as much at a time as fits in one request. */
export async function deleteAccount(id: string): Promise<void> {
  for (let i = 0; i < 100; i++) if ((await ask<{ done: boolean }>('deleteAccount', {}, { as: id })).done) return;
  throw new Error('There is still something left to delete. Press the button again to go on.');
}
