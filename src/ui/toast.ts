/** Short messages, with something to do about them. */
import { create } from 'zustand';

export interface Toast {
  text: string; actions?: { label: string; run(): void }[]; tone?: 'plain' | 'error';
  /** With this it stays until somebody closes it, which calls this. */
  closed?(): void;
  /** For work in progress: how far it is, 0..1. Read on every frame. */
  progress?(): number;
}
export interface ShownToast extends Toast { id: number }

export const useToasts = create<{ toasts: ShownToast[] }>(() => ({ toasts: [] }));
let count = 0;

export const dismissToast = (id: number): void => useToasts.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

/** Stays for six seconds, longer when it offers something to press, or until it is closed. Returns a function that removes it. */
export function toast(message: Toast): () => void {
  const id = ++count;
  useToasts.setState((s) => {
    const others = s.toasts.filter((t) => t.progress || t.text !== message.text);
    const newest = others.filter((t) => !t.closed).slice(-2);
    return { toasts: [...others.filter((t) => t.closed || newest.includes(t)), { ...message, id }] };
  });
  if (!message.closed) setTimeout(() => dismissToast(id), message.actions?.length || message.tone === 'error' ? 14_000 : 6000);
  return () => dismissToast(id);
}

/** Long work that a reload would throw away. What fills the screen is `busy` in song.ts instead. */
export const useWork = create<{ running: number }>(() => ({ running: 0 }));
export async function during<T>(work: () => Promise<T>): Promise<T> {
  const count = (by: number) => useWork.setState((s) => ({ running: s.running + by }));
  count(1);
  try { return await work(); } finally { count(-1); }
}

/** Do something long while the studio stays in use, with a message that shows how far it is and can stop it. Undefined when stopped. */
export async function inBackground<T>(text: string, work: (signal: AbortSignal, tell: (fraction: number) => void) => Promise<T>): Promise<T | undefined> {
  const stop = new AbortController();
  const cancel = () => stop.abort(new Error('Cancelled.'));
  let done = 0;
  const dismiss = toast({ text, progress: () => done, closed: cancel, actions: [{ label: 'Cancel', run: cancel }] });
  try {
    const result = await during(() => work(stop.signal, (fraction) => { done = fraction; }));
    return stop.signal.aborted ? undefined : result;
  } catch (e) {
    if (!stop.signal.aborted) throw e;
    return undefined;
  } finally { dismiss(); }
}

/** How Chrome, Firefox and Safari say that a part of the studio couldn't be fetched. */
const NOT_FETCHED = /dynamically imported module|Importing a module script failed/i;
export const messageOf = (error: unknown): string => {
  const said = error instanceof Error && error.message;
  if (!said) return 'Something went wrong. Try again.';
  return NOT_FETCHED.test(said) ? 'This part of the studio couldn\'t be loaded. Check your internet connection, then reload the page.' : said;
};
export const toastError = (error: unknown): void => { console.error(error); toast({ text: messageOf(error), tone: 'error' }); };
