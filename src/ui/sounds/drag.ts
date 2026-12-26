/** Dragging a sound out of the panel with the mouse: to the timeline, a pad of the sampler or the Looper, or a drum of a kit. */
import type { DragEvent } from 'react';
import type { Sound } from '../../sounds/types.ts';
import { currentTrack, song } from '../actions.ts';
import { type Landings, type Point, preview } from '../DropPreview.tsx';
import type { DropPlace } from '../files.ts';
import { fitsPad, putOnPad } from '../looper/play.ts';
import { toastError, useView } from '../session.ts';
import { addSound, clipFrom, soundToDrum, soundToPad, trackForSound } from './put.ts';

export type PlaceOf = (e: Point) => DropPlace | undefined;

let dragged: Sound | null = null;
export function startDrag(e: DragEvent, sound: Sound): void {
  dragged = sound;
  e.dataTransfer.effectAllowed = 'copy';
  // Firefox only drags what carries something. The type is our own, so that no text field takes it.
  e.dataTransfer.setData('application/x-openlab-sound', sound.id);
}

/** How it would come to lie on the timeline. */
function landing(sound: Sound, place?: DropPlace): Landings | null {
  if (!place) return null;
  const p = song(), clip = clipFrom(sound, place.time, p);
  return { time: place.time, all: [{ track: trackForSound(p, sound, clip, place), name: sound.name, seconds: sound.type === 'audio' && !sound.seconds ? null : clip.duration }] };
}

/** What letting go here would do, and what lights up or is shown on the timeline meanwhile. */
function spotAt(e: globalThis.DragEvent, sound: Sound, placeOf: PlaceOf): { drop(): Promise<unknown>; light?: Element; look?(): Landings | null } | null {
  const at = e.target instanceof Element ? e.target : null;
  if (!at) return null;
  const slot = at.closest<HTMLElement>('[data-loop-pad]');
  if (slot) return fitsPad(sound) ? { light: slot, drop: async () => {
    // First, or a sound of Splice that somebody then doesn't want would leave a pad that never plays.
    if (sound.type === 'audio') await sound.file();
    putOnPad(sound, Number(slot.dataset.loopPad));
  } } : null;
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
  const { target, clientX, clientY } = e;
  return { drop: () => addSound(sound, place), look: () => landing(sound, placeOf({ target, clientX, clientY })) };
}

/** While the panel is there. */
export function watchDrops(placeOf: PlaceOf): () => void {
  let lit: Element | undefined;
  const light = (next?: Element) => {
    if (next !== lit) lit?.classList.remove('over');
    // Each time, because a pad puts its own light out when the pointer crosses its text.
    next?.classList.add('over');
    lit = next;
  };
  const clear = () => { light(); preview(null); };
  const over = (e: globalThis.DragEvent) => {
    // Files are shown by the window itself.
    if (!dragged) return;
    const spot = spotAt(e, dragged, placeOf);
    light(spot?.light);
    preview(spot?.look ?? null);
    if (!spot) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  };
  const drop = (e: globalThis.DragEvent) => {
    const spot = dragged && spotAt(e, dragged, placeOf);
    end();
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
