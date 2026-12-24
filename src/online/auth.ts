import type { User } from '@supabase/supabase-js';
import { checked, client } from './client.ts';

const home = () => new URL('.', location.href).href;
export const google = async () => checked(await (await client()).auth.signInWithOAuth({ provider: 'google', options: { redirectTo: home() } }));
export const emailLink = async (email: string) => checked(await (await client()).auth.signInWithOtp({ email, options: { emailRedirectTo: home() } }));
export const register = async (email: string, password: string) => checked(await (await client()).auth.signUp({ email, password, options: { emailRedirectTo: home() } }));
export const signIn = async (email: string, password: string) => checked(await (await client()).auth.signInWithPassword({ email, password }));
export async function signOut() {
  const { error } = await (await client()).auth.signOut();
  if (error) throw new Error(error.message);
}
export const current = async () => checked(await (await client()).auth.getSession()).session?.user ?? null;
export async function watchPerson(change: (person: User | null) => void) {
  const { data } = (await client()).auth.onAuthStateChange((_, session) => change(session?.user ?? null));
  return () => data.subscription.unsubscribe();
}
