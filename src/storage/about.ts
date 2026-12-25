/** What the Library shows of a song. Kept beside its name, so that nobody has to load whole songs for a list. */
import type { Project } from '../model/types.ts';
import { isAsImported, regionEnd, usableMix } from '../model/ops.ts';

export interface SongAbout {
  /** Seconds up to the end of the last clip; 0 without any. */
  length: number;
  bpm: number;
  key: string | null;
  /** Whoever worked on it in the app it came from, its owner first. */
  people: string[];
  cover?: string;
  isImport: boolean;
  /** When it was last changed there, in ms, for as long as nobody has changed it here. */
  cameAt?: number;
  /** Its first tracks with clips: from where to where there are some, in hundredths of the length. */
  lines: { color: string; clips: [number, number][] }[];
}

const MOST_LINES = 12;

/**
 * Whether an imported song is still as it came. What isn't heard only counts once BandLab's sound was measured,
 * because the song as it was is kept from then on.
 * ponytail: a song that came without its finished mix has nothing to compare it with, so it counts as changed.
 */
const isUnchanged = (p: Project): boolean => !!usableMix(p) && (!p.exactMix!.untouched || isAsImported(p));

export function aboutOf(p: Project): SongAbout {
  const tracks = p.tracks.map((t) => {
    const clips = t.regions.filter((r) => !r.muted).map((r) => [r.start, regionEnd(r)] as [number, number]).sort((a, b) => a[0] - b[0]);
    const whole = !t.regions.length && t.playback === 'exact' && t.exact ? p.assets[t.exact.assetId]?.duration : 0;
    return { color: t.color, clips: whole ? [[0, whole] as [number, number]] : clips };
  }).filter((t) => t.clips.length);
  const length = tracks.flatMap((t) => t.clips).reduce((end, [, to]) => Math.max(end, to), 0);
  const lines = tracks.slice(0, MOST_LINES).map(({ color, clips }) => {
    const bars: [number, number][] = [];
    for (const clip of clips) {
      const from = Math.min(99, Math.round(clip[0] / length * 100));
      const to = Math.max(from + 1, Math.round(clip[1] / length * 100));
      const last = bars.at(-1);
      // Together where no gap could be seen, so a thousand clips stay a few numbers.
      if (last && from <= last[1]) last[1] = Math.max(last[1], to); else bars.push([from, to]);
    }
    return { color, clips: bars };
  });
  const { origin, cover } = p;
  return {
    length, bpm: p.bpm, key: p.key, people: origin?.people ?? [], isImport: !!origin, lines, ...(cover && { cover }),
    ...(origin?.modifiedAt && isUnchanged(p) && { cameAt: Date.parse(origin.modifiedAt) }),
  };
}
