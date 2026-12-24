/** Short messages, with something to do about them. */
import { create } from 'zustand';

export interface Toast {
  text: string; actions?: { label: string; run(): void }[]; tone?: 'plain' | 'error';
  /** With this it stays until somebody closes it, which calls this. */
  closed?(): void;
}
export interface ShownToast extends Toast { id: number }

export const useToasts = create<{ toasts: ShownToast[] }>(() => ({ toasts: [] }));
let count = 0;

export const dismissToast = (id: number): void => useToasts.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

/** Stays for six seconds, longer when it offers something to press, or until it is closed. Returns a function that removes it. */
export function toast(message: Toast): () => void {
  const id = ++count;
  useToasts.setState((s) => {
    const others = s.toasts.filter((t) => t.text !== message.text);
    const newest = others.filter((t) => !t.closed).slice(-2);
    return { toasts: [...others.filter((t) => t.closed || newest.includes(t)), { ...message, id }] };
  });
  if (!message.closed) setTimeout(() => dismissToast(id), message.actions?.length || message.tone === 'error' ? 14_000 : 6000);
  return () => dismissToast(id);
}

export const messageOf = (error: unknown): string => (error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.');
export const toastError = (error: unknown): void => { console.error(error); toast({ text: messageOf(error), tone: 'error' }); };
