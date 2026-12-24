import type { AuthChangeEvent, User } from '@supabase/supabase-js';
import { checked, client } from './client.ts';

const home = () => new URL('.', location.href).href;
export const google = async () => checked(await (await client()).auth.signInWithOAuth({ provider: 'google', options: { redirectTo: home() } }));
export const emailLink = async (email: string) => checked(await (await client()).auth.signInWithOtp({ email, options: { emailRedirectTo: home() } }));
export const register = async (email: string, password: string) => checked(await (await client()).auth.signUp({ email, password, options: { emailRedirectTo: home() } }));
export const signIn = async (email: string, password: string) => checked(await (await client()).auth.signInWithPassword({ email, password }));
/** Sends a link that signs in, and then `watchPerson` hears `PASSWORD_RECOVERY`. */
export const forgotPassword = async (email: string) => checked(await (await client()).auth.resetPasswordForEmail(email, { redirectTo: home() }));
export const newPassword = async (password: string) => checked(await (await client()).auth.updateUser({ password }));
/** On this computer only; other devices stay signed in. */
export async function signOut() {
  const { error } = await (await client()).auth.signOut({ scope: 'local' });
  if (error) throw new Error(error.message);
}
export async function watchPerson(change: (person: User | null, event: AuthChangeEvent) => void) {
  const { data } = (await client()).auth.onAuthStateChange((event, session) => change(session?.user ?? null, event));
  return () => data.subscription.unsubscribe();
}
