import { useEffect, useRef } from 'react';

/** Escape during a drag, before anything else hears the key. `cancel` says whether there was a drag to take back. */
export function useEscape(cancel: () => boolean): void {
  const latest = useRef(cancel);
  latest.current = cancel;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !latest.current()) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}
