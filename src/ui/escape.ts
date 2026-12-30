import { useEffect, useRef } from 'react';

/** Before the studio shortcuts hear Escape. `cancel` says whether a drag or sheet used the key. */
export function useEscape(cancel: (e: KeyboardEvent) => boolean): void {
  const latest = useRef(cancel);
  latest.current = cancel;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !latest.current(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}
