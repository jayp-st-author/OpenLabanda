/** Dragging a sound out of the panel with the mouse: to the timeline, a pad of the sampler or the Looper, or a drum of a kit. */
import type { DragEvent } from 'react';
import type { Sound } from '../../sounds/types.ts';
import type { DropPlace } from '../files.ts';
import { currentTrack, song } from '../actions.ts';
import { fitsPad, putOnPad } from '../looper/play.ts';
import { toastError, useView } from '../session.ts';
import { GAP, rowAt } from '../timeline/layout.ts';
import { viewRows } from '../timeline/Timeline.tsx';
import { addSound, clipFrom, soundToDrum, soundToPad } from './put.ts';

export interface Ghost { left: number; top: number; width: number; height: number }
export type PlaceOf = (e: { target: EventTarget | null; clientX: number; clientY: number }) => DropPlace | undefined;

let dragged: Sound | null = null;
export function startDrag(e: DragEvent, sound: Sound): void {
  dragged = sound;
  e.dataTransfer.effectAllowed = 'copy';
  // Firefox only drags what carries something. The type is our own, so that no text field takes it.
  e.dataTransfer.setData('application/x-openlab-sound', sound.id);
}

/** What letting go here would do, and what lights up meanwhile. */
function spotAt(e: globalThis.DragEvent, sound: Sound, placeOf: PlaceOf): { drop(): Promise<unknown>; light?: Element; ghost?: Ghost } | null {
  const at = e.target instanceof Element ? e.target : null;
  if (!at) return null;
  const slot = at.closest<HTMLElement>('[data-loop-pad]');
  if (slot) return fitsPad(sound) ? { drop: async () => putOnPad(sound, Number(slot.dataset.loopPad)), light: slot } : null;
  if (sound.type !== 'loop') {
    const sampler = at.closest<HTMLElement>('.dock-sampler'), pad = sampler && at.closest<HTMLElement>('[data-pad]');
    if (pad) return { drop: () => soundToPad(sound, sampler.dataset.track!, Number(pad.dataset.pad)), light: pad };
    const row = at.closest('.dock-grid-row'), drum = row?.querySelector<HTMLElement>('[data-pad]');
    // The same track as in useDockTrack.
    const track = song().tracks.find((t) => t.id === useView.getState().heldDock) ?? currentTrack();
    if (row && drum && track) return { drop: () => soundToDrum(sound, track.id, Number(drum.dataset.pad)), light: row };
  }
  const place = placeOf(e);
  if (!place) return null;
  const v = useView.getState(), p = song();
  const box = at.closest('.tl-scroll')!.getBoundingClientRect();
  const row = rowAt(viewRows(p, v), e.clientY - box.top + v.scrollY);
  const left = Math.max(box.left, box.left + place.time * v.pps - v.scrollX);
  const right = Math.min(box.right, box.left + (place.time + clipFrom(sound, 0, p).duration) * v.pps - v.scrollX);
  const top = row ? Math.max(box.top, box.top + row.y - v.scrollY) : e.clientY - 24;
  return { drop: () => addSound(sound, place), ghost: { left, width: Math.max(2, right - left), top, height: row ? Math.max(0, Math.min(box.bottom, box.top + row.y + row.height - GAP - v.scrollY) - top) : 48 } };
}

/** While the panel is there. `show` is given where the clip would come to lie. */
export function watchDrops(placeOf: PlaceOf, show: (ghost: Ghost | null) => void): () => void {
  let lit: Element | undefined;
  const light = (next?: Element) => {
    if (next !== lit) lit?.classList.remove('over');
    // Each time, because a pad puts its own light out when the pointer crosses its text.
    next?.classList.add('over');
    lit = next;
  };
  const clear = () => { light(); show(null); };
  const over = (e: globalThis.DragEvent) => {
    const spot = dragged && spotAt(e, dragged, placeOf);
    light(spot?.light);
    show(spot?.ghost ?? null);
    if (!spot) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  };
  const drop = (e: globalThis.DragEvent) => {
    const spot = dragged && spotAt(e, dragged, placeOf);
    clear();
    if (!spot) return;
    e.preventDefault();
    spot.drop().catch(toastError);
  };
  const end = () => { dragged = null; clear(); };
  window.addEventListener('dragover', over);
  window.addEventListener('drop', drop);
  window.addEventListener('dragend', end);
  return () => {
    window.removeEventListener('dragover', over);
    window.removeEventListener('drop', drop);
    window.removeEventListener('dragend', end);
    end();
  };
}
