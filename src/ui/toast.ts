/** Short messages, with something to do about them. */
import { create } from 'zustand';

export interface Toast { text: string; actions?: { label: string; run(): void }[]; tone?: 'plain' | 'error' }
export interface ShownToast extends Toast { id: number }

export const useToasts = create<{ toasts: ShownToast[] }>(() => ({ toasts: [] }));
let count = 0;

export const dismissToast = (id: number): void => useToasts.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

/** Stays for six seconds, or longer when it offers something to press. Returns a function that removes it. */
export function toast(message: Toast): () => void {
  const id = ++count;
  useToasts.setState((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== message.text).slice(-2), { ...message, id }] }));
  setTimeout(() => dismissToast(id), message.actions?.length || message.tone === 'error' ? 14_000 : 6000);
  return () => dismissToast(id);
}

export const messageOf = (error: unknown): string => (error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.');
export const toastError = (error: unknown): void => { console.error(error); toast({ text: messageOf(error), tone: 'error' }); };
