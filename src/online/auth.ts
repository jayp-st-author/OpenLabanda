import type { User } from 'firebase/auth';
import { client, person } from './client.ts';

const home = () => new URL('.', location.href).href;

/** Once this is through, `google` opens its window right from the press, which browsers insist on. */
export async function ready(): Promise<void> {
  const { auth } = await client();
  await auth.authStateReady();
}
export async function google(): Promise<void> {
  const { fb, auth } = await client();
  await fb.signInWithPopup(auth, new fb.GoogleAuthProvider());
}
export async function signIn(email: string, password: string): Promise<void> {
  const { fb, auth } = await client();
  await fb.signInWithEmailAndPassword(auth, email, password);
}
/** The account is there at once, but counts only after the link in the mail that `verifyMail` sends was opened. */
export async function register(email: string, password: string): Promise<void> {
  const { fb, auth } = await client();
  await fb.createUserWithEmailAndPassword(auth, email, password);
}
export async function verifyMail(): Promise<void> {
  const { fb } = await client();
  await fb.sendEmailVerification(await person(), { url: home() });
}
/** Sends a link to a page of Firebase, where a new password can be chosen. */
export async function forgotPassword(email: string): Promise<void> {
  const { fb, auth } = await client();
  await fb.sendPasswordResetEmail(auth, email, { url: home() });
}
/** Whether this account has a password. The others came with Google. */
export const hasPassword = async (): Promise<boolean> => (await person()).providerData.some((p) => p.providerId === 'password');
/** The same person once more, for what needs a recent sign-in. Without a password, with Google. */
export async function signInAgain(password?: string): Promise<void> {
  const { fb } = await client();
  const me = await person();
  if (password === undefined) await fb.reauthenticateWithPopup(me, new fb.GoogleAuthProvider());
  else await fb.reauthenticateWithCredential(me, fb.EmailAuthProvider.credential(me.email!, password));
}
/** On this computer only; other devices stay signed in. */
export async function signOut(): Promise<void> {
  const { fb, auth } = await client();
  await fb.signOut(auth);
}
export async function watchPerson(change: (person: User | null) => void): Promise<() => void> {
  const { fb, auth } = await client();
  return fb.onAuthStateChanged(auth, change);
}
