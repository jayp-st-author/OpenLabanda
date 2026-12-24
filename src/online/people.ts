import { ask, person } from './client.ts';

export interface Person { id: string; name: string }
/** `verified`: the link in the mail was opened. `invited`: this account may use the online studio. `admin`: may let new people in. */
export interface Me { verified: boolean; invited: boolean; admin: boolean; name: string | null }

export async function whoami(name?: string): Promise<Me> {
  const me = await person();
  // The sign-in still says what was true when it was made, so look whether the link was opened since.
  if (!me.emailVerified) { await me.reload(); if (me.emailVerified) await me.getIdToken(true); }
  return ask<Me>('who', name === undefined ? {} : { name });
}
