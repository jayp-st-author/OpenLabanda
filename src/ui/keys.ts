/** Reading shortcuts such as "Ctrl+Shift+Z". `Ctrl` also means Cmd on a Mac. */
export interface KeyPress { key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }

const names: Record<string, string> = { ' ': 'Space', '=': '+', _: '-', '?': '/' };

/** The pressed key's plain name: letters and digits by position, so Alt and Shift don't disguise them. */
export function keyName(e: Pick<KeyPress, 'key' | 'code'>): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase();
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
  if (letter && e.key.charCodeAt(0) > 127) return letter;
  if (e.key.charCodeAt(0) > 127 && (e.code === 'Minus' || e.code === 'Equal')) return e.code === 'Minus' ? '-' : '+';
  return names[e.key] ?? e.key;
}

export function matches(shortcut: string, e: KeyPress): boolean {
  const parts = shortcut.split(/\+(?=.)/);
  const key = parts.pop()!;
  const name = keyName(e);
  // "+" is Shift+"=" on most keyboards, "/" is Shift+"7" on some: Shift only counts when it can't be part of the sign.
  const sign = /^[+\-/]$/.test(key);
  return name === key
    && parts.includes('Ctrl') === (e.ctrlKey || e.metaKey)
    && parts.includes('Alt') === e.altKey
    && (sign || parts.includes('Shift') === e.shiftKey);
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** How a shortcut is written for the reader. */
export function showKeys(shortcut: string, mac = isMac): string {
  const text = shortcut.replace('ArrowUp', 'Up').replace('ArrowDown', 'Down').replace('ArrowLeft', 'Left').replace('ArrowRight', 'Right');
  return mac ? text.replace('Ctrl+', 'Cmd+') : text;
}

/** Letter keys as piano keys, from the C they start on: the middle row is white keys, the row above black. */
const PIANO = 'AWSEDFTGYHUJKOLP';
export function pianoStep(code: string): number | null {
  const i = PIANO.indexOf(/^Key([A-Z])$/.exec(code)?.[1] ?? '?');
  return i < 0 ? null : i;
}

/** Is this where someone types text? Then keys belong to it. */
export function isTyping(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.matches('textarea, select, input:not([type=checkbox], [type=radio], [type=range], [type=button])');
}
