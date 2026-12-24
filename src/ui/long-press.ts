/** Holding a finger on a button, where a mouse has its right button. */
import { useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

const LONG = 500;

/**
 * For the button: `hold` runs while the finger is still down, and the press then doesn't count as a click. `menu`
 * is for the right button and the menu key.
 */
export function useLongPress(hold: () => void, menu: (e: MouseEvent<HTMLElement>) => void) {
  const press = useRef({ timer: 0, held: false, finger: false }).current;
  const stop = () => clearTimeout(press.timer);
  return {
    onPointerDown: (e: PointerEvent) => {
      stop();
      Object.assign(press, { held: false, finger: e.pointerType === 'touch' });
      if (press.finger) press.timer = window.setTimeout(() => { press.held = true; hold(); }, LONG);
    },
    onPointerUp: stop, onPointerCancel: stop, onPointerLeave: stop,
    onClickCapture: (e: MouseEvent) => { if (press.held) { press.held = false; e.preventDefault(); e.stopPropagation(); } },
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      // Some browsers also send this for a long press.
      if (!press.finger) menu(e);
      press.finger = false;
    },
  };
}

/** A panel closes on the release of the press that opened it, so it has to wait for that. */
export function afterRelease(run: () => void): void {
  const stop = new AbortController();
  const { signal } = stop;
  window.addEventListener('pointerup', () => { stop.abort(); setTimeout(run); }, { signal, capture: true });
  window.addEventListener('pointercancel', () => stop.abort(), { signal, capture: true });
}
