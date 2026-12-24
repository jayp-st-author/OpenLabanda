import type { SupabaseClient } from '@supabase/supabase-js';
import { config, onlineAvailable } from './config.ts';

/** Where this browser keeps the sign-in. The library empties it once the server no longer takes it. */
export const SIGNED_IN = 'openlab:auth';
let connection: Promise<SupabaseClient> | undefined;
export async function client(): Promise<SupabaseClient> {
  if (!onlineAvailable) throw new Error('Online songs are not set up here.');
  return connection ??= import('@supabase/supabase-js').then(({ createClient }) => createClient(config.url, config.key, { auth: { storageKey: SIGNED_IN } }));
}

export function checked<T extends { data: unknown; error: { message: string } | null }>(result: T): T['data'] {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

export async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await (await client()).rpc(name, args);
  if (result.error) throw Object.assign(new Error(result.error.message), { status: result.status });
  return result.data as T;
}
