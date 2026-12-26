/** Whether the user's own sounds are on their other devices too, and how far that is. */
import { useEffect } from 'react';
import { onlineAvailable } from '../../online/config.ts';
import { Button, Progress, Switch } from '../controls.tsx';
import { formatSize, plural } from '../format.ts';
import { useOnline } from '../online/state.ts';
import { useMine } from './mine.ts';
import { setOn, syncMine, useSync } from './sync.ts';

export function MyOnline() {
  const invited = useOnline((s) => !!s.me?.invited);
  return onlineAvailable && invited ? <Kept /> : null;
}

function Kept() {
  const { on, looking, sending, failed, problem, online } = useSync();
  const there = useMine((s) => s.there.length);
  useEffect(() => {
    const sync = () => { void syncMine(); };
    sync();
    window.addEventListener('online', sync);
    return () => window.removeEventListener('online', sync);
  }, []);
  return (
    <>
      <Switch label="Keep my sounds online" checked={on} onChange={setOn} />
      {!on && <p className="dim">Sends these files to the online studio, so that you have them on your other devices too. Only you can get them there. What was sent stays there when you turn this off.</p>}
      {on && (
        <p className="dim" role="status">
          {sending ? `Sending “${sending.name}”${sending.left ? `, ${sending.left} more to go` : ''}.` : looking ? 'Comparing with what is online.' : online ? `${plural(online.sounds, 'sound')} online, ${formatSize(online.used)} of ${formatSize(online.total)}.` : ''}
          {there > 0 && ` ${there === 1 ? '1 isn\'t on this device yet and is fetched when you first use it.' : `${there} aren't on this device yet. Each is fetched when you first use it.`}`}
        </p>
      )}
      {sending && <Progress label={`Sending ${sending.name}`} value={sending.part} />}
      {on && problem && (
        <div className="sounds-problem" role="alert">
          <p>{failed.length ? `${named(failed)} couldn't be sent. ` : 'Your sounds couldn\'t be compared with what is online. '}{problem} It is tried again when you open Your sounds the next time.</p>
          <Button onClick={() => { void syncMine(); }}>Try again</Button>
        </div>
      )}
    </>
  );
}
const named = (names: string[]): string => (names.length > 4 ? `${names.slice(0, 3).map((n) => `“${n}”`).join(', ')} and ${names.length - 3} more sounds` : names.map((n) => `“${n}”`).join(', '));
