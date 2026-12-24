import type { User } from 'firebase/auth';
import { client, person } from './client.ts';

const home = () => new URL('.', location.href).href;
/** The address a sign-in link was sent to. The link itself doesn't say it. */
const MAIL = 'openlab:mail';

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
export async function emailLink(email: string): Promise<void> {
  const { fb, auth } = await client();
  await fb.sendSignInLinkToEmail(auth, email, { url: home(), handleCodeInApp: true });
  localStorage.setItem(MAIL, email);
}
/** Whether the page was opened with a sign-in link. */
export const isSignInLink = (address: string): boolean => { const q = new URL(address).searchParams; return q.get('mode') === 'signIn' && q.has('oobCode'); };
/** Null: on this device nobody knows whom the link was sent to. */
export const linkMail = (): string | null => localStorage.getItem(MAIL);
export async function openLink(email: string, address: string): Promise<void> {
  const { fb, auth } = await client();
  await fb.signInWithEmailLink(auth, email, address);
  localStorage.removeItem(MAIL);
}
/** Sends a link to a page of Firebase, where a new password can be chosen. */
export async function forgotPassword(email: string): Promise<void> {
  const { fb, auth } = await client();
  await fb.sendPasswordResetEmail(auth, email, { url: home() });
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
