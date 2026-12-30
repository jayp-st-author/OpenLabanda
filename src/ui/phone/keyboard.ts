/** The on-screen keyboard lies over the page. The styles keep everything clear of it, with the numbers set here. */
import { isTyping } from '../keys.ts';

/** What the keyboard covers at the bottom, and how far the browser has pushed the page up for it. */
export function covered(page: number, view: { height: number; offsetTop: number; scale: number }): { keyboard: number; pan: number } {
  const hidden = page - view.height;
  // Less than that is the browser's own bar; a page that is zoomed in shows less of itself without any keyboard.
  if (hidden < 100 || view.scale > 1.01) return { keyboard: 0, pan: 0 };
  const pan = Math.max(0, view.offsetTop);
  return { keyboard: Math.max(0, Math.round(hidden - pan)), pan: Math.round(pan) };
}

export function watchKeyboard(): () => void {
  const view = window.visualViewport;
  if (!view) return () => {};
  const root = document.documentElement;
  let height = 0;
  let manual = false;
  const scroll = () => { manual = true; };
  const reset = () => { manual = false; };
  const measure = () => {
    const { keyboard, pan } = covered(root.clientHeight, view);
    root.style.setProperty('--keyboard', `${keyboard}px`);
    root.style.setProperty('--pan', `${pan}px`);
    const now = keyboard + pan > 0;
    root.toggleAttribute('data-keyboard', now);
    if (!now) reset();
    const field = document.activeElement;
    if (now && view.height !== height && isTyping(field)) requestAnimationFrame(() => {
      if (!manual && field === document.activeElement && height) field?.scrollIntoView({ block: 'nearest' });
    });
    height = now ? view.height : 0;
  };
  view.addEventListener('resize', measure);
  view.addEventListener('scroll', measure);
  window.addEventListener('touchmove', scroll, { passive: true });
  window.addEventListener('wheel', scroll, { passive: true });
  window.addEventListener('focusin', reset);
  return () => {
    view.removeEventListener('resize', measure);
    view.removeEventListener('scroll', measure);
    window.removeEventListener('touchmove', scroll);
    window.removeEventListener('wheel', scroll);
    window.removeEventListener('focusin', reset);
  };
}
