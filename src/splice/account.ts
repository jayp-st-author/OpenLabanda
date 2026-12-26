/**
 * The person's own Splice account: signing in, and asking Splice with it. Splice answers no web page directly, so
 * everything but the sign-in window goes through doorman/api/splice.ts, which keeps nothing.
 */
import { create } from 'zustand';

const env = import.meta.env as Record<string, string | undefined>;
/** Where that function is. Empty: there is no Splice here. VITE_SPLICE_URL is for trying it out on one computer. */
const server = env.VITE_SPLICE_URL || (env.VITE_DOORMAN_URL ? `${env.VITE_DOORMAN_URL.replace(/\/+$/, '')}/splice` : '');
/**
 * Nobody has seen a real answer of Splice yet, see answers.ts. Until that is done, the search on the public site is only
 * at openlabanda.studio/?splice. Then this is `!!server`.
 */
export const spliceAvailable = !!server && (!!env.VITE_SPLICE_URL || new URLSearchParams(globalThis.location?.search).has('splice'));

const KEY = 'openlab:splice';
/** `sure`: they don't want to be asked about credits again. */
interface Kept { client?: string; access?: string; refresh?: string; sure?: boolean }
function read(): Kept { try { return JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}') ?? {}; } catch { return {}; } }
export const useSplice = create<{ signedIn: boolean }>(() => ({ signedIn: !!read().access }));
function keep(next: Kept | null): void {
  if (next) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY);
  useSplice.setState({ signedIn: !!next?.access });
}
// Signed in or out in another tab.
globalThis.addEventListener?.('storage', (e) => { if ((e as StorageEvent).key === KEY) useSplice.setState({ signedIn: !!read().access }); });

export const signOut = (): void => keep(null);
export const isSure = (): boolean => !!read().sure;
export const beSure = (): void => keep({ ...read(), sure: true });

/** What went wrong, for the person. `status` 0: no answer came. */
export class SpliceError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
const signedOut = () => new SpliceError('Splice signed you out. Sign in again.', 401);

async function post(about: Record<string, unknown>, access?: string, signal?: AbortSignal): Promise<Response> {
  let got: Response;
  try {
    got = await fetch(server, { signal, method: 'POST', headers: { 'content-type': 'application/json', ...(access ? { authorization: `Bearer ${access}` } : {}) }, body: JSON.stringify(about) });
  } catch (e) {
    signal?.throwIfAborted();
    throw new SpliceError(globalThis.navigator?.onLine === false ? 'You are offline. Splice needs the internet.' : 'Splice can\'t be reached right now. Try again in a moment.', 0);
  }
  if (got.ok) return got;
  const { error } = await got.json().catch(() => ({})) as { error?: string };
  throw new SpliceError(error ?? 'Splice can\'t be reached right now. Try again in a moment.', got.status);
}

/** A new token in place of `old`, asked for once however many need it: also when another tab does so in the same moment. */
let renewing: Promise<string> | null = null;
function renew(old: string): Promise<string> {
  const work = async (): Promise<string> => {
    const { access, refresh, client } = read();
    if (!access) throw signedOut();
    // Somebody else was faster.
    if (access !== old) return access;
    // Signed out or in anew meanwhile: that counts.
    const same = () => read().access === old;
    try {
      if (!refresh) throw signedOut();
      const made = await (await post({ do: 'token', refresh, client })).json() as { access: string; refresh?: string };
      if (!same()) throw signedOut();
      keep({ ...read(), ...made });
      return made.access;
    } catch (e) {
      // Without a line nobody is signed out.
      if (e instanceof SpliceError && e.status === 401 && same()) signOut();
      throw e;
    }
  };
  return renewing ??= (async () => (globalThis.navigator?.locks ? navigator.locks.request('openlab-splice', work) : work()))().finally(() => { renewing = null; });
}

/** Asks with the person's token. A 401 means that Splice did nothing, so asking once more with a new token is safe, for `get` too. */
export async function ask(about: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  const { access, client } = read();
  if (!access) throw signedOut();
  try { return await post(about, access, signal); } catch (e) { if (!(e instanceof SpliceError) || e.status !== 401) throw e; }
  const next = await renew(access);
  signal?.throwIfAborted();
  // Each sign-in has a client of its own. What one account asked for must not cost another one a credit.
  if (read().client !== client) throw new SpliceError('Another Splice account was signed in meanwhile. Try again.', 401);
  try { return await post(about, next, signal); } catch (e) {
    if (e instanceof SpliceError && e.status === 401 && read().access === next) signOut();
    throw e;
  }
}

// --- Signing in --------------------------------------------------------------------------------

const base64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = (): string => base64(crypto.getRandomValues(new Uint8Array(32)));

let giveUp: (() => void) | null = null;
/**
 * Call it directly in the click, or the browser opens no window. True once the person is signed in, false when they
 * began anew meanwhile. A window that is just closed can't be told from one that is still in use, so this may wait for ever.
 */
export async function signIn(): Promise<boolean> {
  giveUp?.();
  const page = window.open('', '_blank', 'popup,width=520,height=720');
  if (!page) throw new SpliceError('The browser didn\'t open the window for Splice. Allow pop-ups for this page and try again.', 0);
  let over = false;
  const state = random(), verifier = random();
  const channel = new BroadcastChannel('openlab-splice');
  try {
    // Splice's page gets no hold of the studio.
    page.opener = null;
    const answer = new Promise<{ code?: string | null; error?: string | null } | null>((resolve) => {
      giveUp = () => { over = true; page.close(); resolve(null); };
      // Anything with another state is for another tab, or from somebody who wants to sign this one in to their own account.
      channel.onmessage = ({ data }) => { if (data?.state === state) resolve(data); };
    });
    const redirect = new URL('splice.html', location.href).href;
    const { client } = await (await post({ do: 'register', redirect })).json() as { client: string };
    if (over) return false;
    const to = new URL('https://mcp.splice.com/oauth/authorize');
    to.search = new URLSearchParams({
      response_type: 'code', client_id: client, redirect_uri: redirect, scope: 'openid profile email offline_access', state,
      code_challenge: base64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))), code_challenge_method: 'S256', resource: 'https://mcp.splice.com/mcp',
    }).toString();
    page.location.replace(to.href);
    const got = await answer;
    if (!got || over) return false;
    if (!got.code) throw new SpliceError(got.error === 'access_denied' ? 'You weren\'t signed in, because Splice was told not to allow it.' : 'Splice didn\'t sign you in. Try again.', 0);
    const made = await (await post({ do: 'token', code: got.code, verifier, client, redirect })).json() as { access: string; refresh?: string };
    if (over) return false;
    keep({ client, ...made });
    return true;
  } catch (e) {
    page.close();
    if (over) return false;
    throw e instanceof SpliceError && e.status === 401 ? new SpliceError('Splice didn\'t sign you in. Try again.', 0) : e;
  } finally {
    channel.close();
    if (!over) giveUp = null;
  }
}
