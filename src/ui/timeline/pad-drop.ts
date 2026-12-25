/** Dragging an audio clip from the timeline onto a pad of the open sampler. */
import type { AudioRegion } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { run } from '../actions.ts';
import { clipToPad } from '../clip-work.ts';
import { useView } from '../session.ts';

export interface PadDrop {
  /** Whether this place is over the sampler, where the clip is no longer moved in the song. Lights the pad there. */
  over(x: number, y: number): boolean;
  /** The drag ended. When it was let go over a pad, that gets the clip's sound. */
  end(letGo: boolean): void;
}

/** Null when no sampler is open. Ask before the clip is chosen: that would put its own track's panel in the sampler's place. */
export function padDrop(clip: AudioRegion): PadDrop | null {
  const panel = document.querySelector<HTMLElement>('.dock-sampler');
  const trackId = panel?.dataset.track;
  if (!panel || !trackId) return null;
  useView.setState({ heldDock: trackId });
  let pad: HTMLElement | null = null;
  const light = (next: HTMLElement | null) => {
    if (next === pad) return;
    pad?.classList.remove('over');
    next?.classList.add('over');
    pad = next;
  };
  return {
    over(x, y) {
      const at = document.elementFromPoint(x, y);
      const inside = !!at && panel.contains(at);
      light(inside ? at.closest<HTMLElement>('[data-pad]') : null);
      return inside;
    },
    end(letGo) {
      const pitch = Number(pad?.dataset.pad ?? NaN);
      light(null);
      if (letGo && !Number.isNaN(pitch)) {
        useStudio.getState().selectTrack(trackId);
        run(clipToPad(clip, { trackId, pitch }));
      }
      useView.setState({ heldDock: null });
    },
  };
}
