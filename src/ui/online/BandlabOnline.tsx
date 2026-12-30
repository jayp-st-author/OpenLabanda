/** What people see of their BandLab songs going online by themselves: the choice, and the line in the Library. */
import { useEffect, useRef, useState } from 'react';
import { inApp } from '../android.ts';
import { run } from '../actions.ts';
import { Button, Switch } from '../controls.tsx';
import { formatClock, formatSize, plural } from '../format.ts';
import { useView } from '../session.ts';
import { toast } from '../toast.ts';
import { answerFree, choice, type Rest, stir, useQueue, who } from './queue.ts';
import { useOnline } from './state.ts';

const PRIVATE = 'Only you can open them until you share one.';
/** How long the line says what is about to happen before anything is sent, in ms. */
const NOTICE = 20_000;

/** For the dialog where the import starts, on a phone outside the app: there only to turn it on again. Nothing is sent while it is still open to choose. */
export function KeepBandlabOnline() {
  useOnline((s) => s.me);
  const { on } = useQueue((s) => s.choice);
  const [wasOff] = useState(!on);
  const isPhone = useView((v) => v.size) === 'phone';
  const may = !!who() && (inApp() || !isPhone || wasOff);
  // Only once it was really there to be seen. Taking part in it by leaving it as it is counts as well.
  useEffect(() => (may ? () => choice({ told: true }) : undefined), [may]);
  if (!may) return null;
  return (
    <div>
      <Switch label="Keep my BandLab songs online too" checked={on} onChange={(to) => choice({ on: to, paused: false })} />
      <p className="dim">{PRIVATE}</p>
    </div>
  );
}

/** "today at 19:00", because the day of the online studio ends at midnight in UTC, which can be this evening. */
const day = (again: number): string => (new Date(again).toDateString() === new Date().toDateString() ? `today at ${formatClock(again)}` : 'tomorrow');
function restText(rest: Rest, left: number): string {
  const [songs, go] = [plural(left, 'song'), left === 1 ? 'goes' : 'go'];
  if (rest.why === 'day') return `${songs} ${go} on ${day(rest.again!)}, because everybody together sends at most ${formatSize(rest.total!).replace('.0 ', ' ')} a day.`;
  if (rest.why === 'line') return 'The online studio can\'t be reached right now. It goes on by itself.';
  return `${rest.text ?? 'The shared space is full.'} ${songs} ${left === 1 ? 'waits' : 'wait'} until there is room, and ${left === 1 ? 'stays' : 'stay'} in this browser.`;
}

/** In the Library. `songs` is new after every look at them. */
export function UploadLine({ songs }: { songs: unknown }) {
  useOnline((s) => s.me);
  const { choice: { on, told, paused }, all, waiting, free, failed, rest } = useQueue();
  useEffect(stir, [songs]);
  const left = waiting.size;
  const shown = !!who() && on && left > 0;
  const isNew = shown && !told;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!isNew) return undefined;
    // Only the time in which somebody could read it counts.
    const look = () => {
      clearTimeout(timer.current);
      if (document.visibilityState !== 'hidden') timer.current = setTimeout(() => choice({ told: true }), NOTICE);
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => { clearTimeout(timer.current); document.removeEventListener('visibilitychange', look); };
  }, [isNew]);
  const off = () => { choice({ on: false }); toast({ text: 'Songs that are online already stay there, and one that is only halfway there comes down again. You can turn this on again where you bring songs over from BandLab.' }); };
  return (
    <>
      {isNew && (
        <p className="notice library-line" role="status">
          Your songs from BandLab go online into your account too, so that you have them on your other devices. {PRIVATE}{' '}
          <Button onClick={() => choice({ told: true, paused: true })}>Not now</Button>
        </p>
      )}
      {shown && !isNew && (
        <p className="notice library-line">
          {paused ? `${plural(left, 'song')} from BandLab ${left === 1 ? 'isn\'t' : 'aren\'t'} online yet.` : `Putting your BandLab songs online: ${all - left} of ${all}.`}
          {!paused && rest && ` ${restText(rest, left)}`}
          {!paused && !rest && failed > 0 && ` ${plural(failed, 'song')} didn't get through and ${failed === 1 ? 'is' : 'are'} tried again later.`}
          {' '}<Button onClick={() => choice({ paused: !paused })}>{paused ? 'Go on' : 'Pause'}</Button>{' '}
          <Button onClick={off}>Turn off</Button>
        </p>
      )}
      {!!who() && on && free.length > 0 && (
        <p className="notice library-line">
          Keep {plural(free.length, 'song')} from BandLab online too? {PRIVATE}{' '}
          <Button onClick={() => run(answerFree(true))}>Keep online</Button>{' '}
          <Button onClick={() => run(answerFree(false))}>Only here</Button>
        </p>
      )}
    </>
  );
}
