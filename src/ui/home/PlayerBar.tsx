/** What plays in the Library, at the bottom of it. */
import { IconButton, Progress } from '../controls.tsx';
import { formatTime } from '../format.ts';
import { playOrPause, seekTo, stopListening, useListening } from './listen.ts';
import { Picture } from './Picture.tsx';

export function PlayerBar() {
  const { song, progress, playing, at, length } = useListening();
  if (!song) return null;
  const isMade = progress === null;
  const text = isMade ? song.name : `Getting ${song.name} ready`;
  const [now, end] = [formatTime(at, 0), formatTime(length, 0)];
  return (
    <section className="home-player" aria-label="Player">
      <Picture about={song.about} />
      <IconButton icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'} disabled={!isMade} onClick={playOrPause} />
      <div className="home-player-song">
        <span className="home-name" role="status">{text}</span>
        {isMade ? (
          <div className="home-player-time num">
            <span aria-hidden="true">{now}</span>
            {/* The browser's own, because a click on it goes to that place. */}
            <input type="range" aria-label={`Position in ${song.name}`} aria-valuetext={`${now} of ${end}`} min={0} max={Math.max(length, 0.1)} step={0.1} value={Math.min(at, length)} onChange={(e) => seekTo(Number(e.target.value))} />
            <span aria-hidden="true">{end}</span>
          </div>
        ) : <Progress value={progress} label={text} />}
      </div>
      <IconButton icon="close" label="Close the player" onClick={stopListening} />
    </section>
  );
}
