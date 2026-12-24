/** Where the online studio is. All of this is public. Empty: songs stay on this computer. */
const env = import.meta.env as Record<string, string | undefined>;
export const config = {
  apiKey: env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  databaseURL: env.VITE_FIREBASE_DATABASE_URL ?? '',
  projectId: env.VITE_FIREBASE_PROJECT_ID ?? '',
  /** The address of the doorman, see `doorman/`. */
  doorman: env.VITE_DOORMAN_URL ?? '',
  google: env.VITE_GOOGLE === 'true',
  /** Only for trying things out: the address of the sign-in emulator on this computer. */
  authEmulator: env.VITE_FIREBASE_AUTH_EMULATOR ?? '',
};
export const onlineAvailable = !!(config.apiKey && config.authDomain && config.databaseURL && config.projectId && config.doorman);
