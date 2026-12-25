/** A song's own picture, or a small drawing of its arrangement. */
import type { SongAbout } from '../../storage/about.ts';
import { Icon } from '../icons.tsx';

/** Even one track alone isn't drawn thicker than this. */
const THICKEST = 16;

export function Picture({ about }: { about?: SongAbout }) {
  if (about?.cover) return <img className="home-cover" src={about.cover} alt="" loading="lazy" decoding="async" />;
  const lines = about?.lines ?? [];
  if (!lines.length) return <span className="home-cover"><Icon name="wave" /></span>;
  const each = Math.min(THICKEST, 100 / lines.length);
  const top = 50 - each * (lines.length - 1) / 2;
  return (
    <svg className="home-cover" viewBox="-10 -10 120 120" aria-hidden="true">
      {lines.map(({ color, clips }, i) => <path key={i} stroke={color} strokeWidth={each * 0.7} d={clips.map(([from, to]) => `M${from} ${top + i * each}H${to}`).join('')} />)}
    </svg>
  );
}
