/** The address and publishable key of the online studio. Both are public. Empty: songs stay on this computer. */
const env = import.meta.env;
export const config = {
  url: (env.VITE_SUPABASE_URL ?? '') as string,
  key: (env.VITE_SUPABASE_KEY ?? '') as string,
  google: env.VITE_SUPABASE_GOOGLE === 'true',
};
export const onlineAvailable = !!(config.url && config.key);
