/** What people see of their BandLab songs going online by themselves: the choice, and the line in the Library. */
import { useEffect, useRef, useState } from 'react';
import { inApp } from '../android.ts';
import { run } from '../actions.ts';
import { Button, Switch } from '../controls.tsx';
import { formatClock, formatSize, plural } from '../format.ts';
import { useView } from '../session.ts';
import { toast } from '../toast.ts';
import { answerFree, answerMatch, choice, closeResult, libraryShown, type Rest, stir, useQueue, who } from './queue.ts';
import { useOnline } from './state.ts';

const PRIVATE = 'Only you can open them until you share one.';
const MATCHING = "If a friend here brings over the same song, you both see each other's studio name and can agree to work on it together.";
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
      <p className="dim">{PRIVATE} {MATCHING}</p>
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

export function Together({ account = false }: { account?: boolean }) {
  const compact = useView((v) => v.size === 'phone') && !account;
  const matches = useQueue((s) => s.people);
  const [all, show] = useState(false);
  const [answered, mark] = useState<string[]>([]);
  const results = useQueue((s) => s.results);
  const people = matches.filter((p) => account || (p.answer !== false && (!p.agreed || (answered.includes(p.id) && !results.some((r) => r.id === p.id)))));
  if (!people.length) return null;
  return (
    <section className="online-part together" aria-label="Matching BandLab songs">
      {account && <>
        <h3>Matching BandLab songs</h3>
        <p>Keep apart applies to songs that come later. Songs already shared stay shared. The owner can take someone out in the Share window.</p>
      </>}
      {people.slice(0, account || all ? undefined : 3).map(({ id, name, handle, same, answer, agreed }) => {
        const content = <>
          <span>{name}{handle && ` (@${handle})`} has {same.length === 1 ? 'one of the same songs' : `${same.length} of the same songs`} from BandLab. </span>
          {answer === undefined && <span>Work on them together? Each becomes one song that you can both edit, also those you bring over later. If something doesn't fit together, both versions stay.</span>}
          {answer === true && <span role="status">
            {agreed ? 'Working together.' : `Waiting for ${name} to agree.`}
            {agreed && !account && ` Your songs become one the next time ${name} opens the studio.`}
          </span>}
          {answer === false && 'Kept apart.'}
          <details><summary>Song names</summary><ul>{same.map((title, i) => <li key={i}>{title}</li>)}</ul></details>
          {answer !== true && <Button onClick={() => { mark((ids) => [...ids, id]); run(answerMatch(id, true)); }}>Work together</Button>}{' '}
          {answer !== false && <Button onClick={() => run(answerMatch(id, false))}>Keep apart</Button>}
        </>;
        return compact ? (
          <details key={id} className="match-row online-text">
            <summary>
              <span>{agreed ? 'Working together' : answer ? `Waiting for ${name}` : `${name} has ${same.length} of the same songs`}</span>
              <span>{answer ? 'Details' : 'Answer'}</span>
            </summary>
            {content}
          </details>
        ) : (
          <div className={account ? 'online-text' : 'notice library-line online-text'} key={id} role="group" aria-label={name}>{content}</div>
        );
      })}
      {!account && !all && people.length > 3 && <Button onClick={() => show(true)}>Show all</Button>}
    </section>
  );
}

/** In the Library. `songs` is new after every look at them. */
export function UploadLine({ songs, refresh }: { songs: unknown; refresh?: () => void }) {
  useOnline((s) => s.me);
  const { choice: { on, told, paused }, all, waiting, free, failed, rest, results } = useQueue();
  useEffect(stir, [songs]);
  useEffect(() => {
    libraryShown();
    document.addEventListener('visibilitychange', libraryShown);
    return () => document.removeEventListener('visibilitychange', libraryShown);
  }, []);
  useEffect(() => { if (results.length) refresh?.(); }, [results, refresh]);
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
      <Together />
      {results.map(({ id, name, joined, separate, unsafe, apart, keys }) => {
        const fold = keys.length > 5;
        const names = <>
          {fold && !!joined.length && <p>{joined.join(', ')}</p>}
          {fold && !!separate.length && <p>{separate.join(', ')}</p>}
          {!!unsafe.length && <p>{unsafe.join(', ')}</p>}
          {!!apart.length && <p>{apart.join(', ')}</p>}
        </>;
        return (
          <div className="notice library-line online-text together" key={id}>
            <div role="status">
              {!!joined.length && `You joined ${plural(joined.length, 'song')} with ${name}${fold ? '' : `: ${new Intl.ListFormat('en').format(joined)}`}. `}
              {!!apart.length && `${plural(apart.length, 'song')} with ${name} stayed apart because other people are in both copies. `}
              {!!separate.length && <p>{fold ? plural(separate.length, 'song') : new Intl.ListFormat('en').format(separate)}: some changes didn't fit together, so your own copy stays beside the shared song.</p>}
              {!!unsafe.length && <p>{unsafe.length === 1 ? "This song couldn't be joined safely, so your own copy stays beside it." : "These songs couldn't be joined safely, so your own copies stay beside them."}</p>}
            </div>
            {fold ? <details><summary>Song names</summary>{names}</details> : names}
            <Button onClick={() => closeResult(keys)}>Close</Button>
          </div>
        );
      })}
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
