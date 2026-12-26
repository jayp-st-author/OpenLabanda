/** The page behind `#listen/<id>`: one published song, to hear and, if its owner allows it, to open as a copy. */
import { useEffect, useState } from 'react';
import { copySong, listen, mixOf, type Published, type Reason, REASONS, report } from '../../online/published.ts';
import { Button, Dialog, Progress, Select } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { formatTime } from '../format.ts';
import { transport } from '../session.ts';
import { toast } from '../toast.ts';
import { CopyField, Failed, listenLink, plain, useJob } from './bits.tsx';
import { Picture } from './Picture.tsx';
import { ProfileDialog } from './Profile.tsx';
import { openOnline } from './room.ts';
import { refreshQuietly } from './session.ts';

export function ListenDialog({ id }: { id: string }) {
  const [it, setIt] = useState<Published | null>(null);
  const [failed, setFailed] = useState('');
  const [url, setUrl] = useState('');
  const [done, setDone] = useState(0);
  const { busy, error, run } = useJob();
  useEffect(() => { listen(id).then(setIt, (e) => setFailed(plain((e as Error).message))); }, [id]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const close = () => {
    if (location.hash.startsWith('#listen/')) history.replaceState(null, '', location.pathname + location.search);
    closeDialog();
  };
  // Fetched only when someone wants to hear it, and then only once: every byte counts against what is free.
  const play = () => void run(async () => { const mix = await mixOf(id, (n, total) => setDone(n / total)); transport.stop(); setUrl(URL.createObjectURL(mix)); });
  const copy = () => void run(async () => {
    const song = await copySong(id);
    refreshQuietly();
    close();
    await openOnline(song);
    toast({ text: 'This is your own copy. Only you can open it, and the original stays as it is.' });
  });
  const others = it?.people.filter((name) => name !== it.by.name) ?? [];
  return (
    <Dialog title={it?.name ?? 'Published song'} onClose={close} wide>
      <div className="form listen">
        <Failed>{failed}</Failed>
        {!it && !failed && <p role="status">Opening the song</p>}
        {it && (
          <>
            <Picture src={it.picture} name={it.name} size={240} />
            <p>
              By {it.by.handle ? <span className="online-links"><button type="button" onClick={() => { close(); showDialog(<ProfileDialog handle={it.by.handle!} />); }}>{it.by.name}</button></span> : <b>{it.by.name}</b>}
              {others.length > 0 && ` with ${others.join(', ')}`}
            </p>
            {url
              ? <audio controls autoPlay src={url} aria-label={it.name} />
              : <Button primary large icon="play" disabled={busy} onClick={play}>{`Play, ${formatTime(it.seconds, 0)}`}</Button>}
            {busy && done > 0 && !url && <Progress value={done} label="Fetching the song" />}
            {it.text && <p className="online-text">{it.text}</p>}
            {it.copy && !it.mine && <Button icon="copy" disabled={busy} onClick={copy}>Open my own copy</Button>}
            <Failed>{error}</Failed>
            {!it.mine && <span className="online-links"><button type="button" className="dim" onClick={() => { showDialog(<ReportDialog id={id} name={it.name} />); }}>Report</button></span>}
            {it.mine && <CopyField label="Link to this page. It works for people who are invited to this online studio." value={listenLink(id)} />}
          </>
        )}
      </div>
    </Dialog>
  );
}

function ReportDialog({ id, name }: { id: string; name: string }) {
  const [reason, setReason] = useState<Reason>('rights');
  const [text, setText] = useState('');
  const { busy, error, run } = useJob();
  const back = () => showDialog(<ListenDialog id={id} />);
  const send = () => void run(async () => {
    await report(id, reason, text.trim());
    back();
    toast({ text: 'Your report was sent.' });
  });
  return (
    <Dialog title={`Report "${name}"`} onClose={back}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <p>Whoever runs this online studio reads your report, sees your name with it and decides whether the song stays. The person who published it isn't told.</p>
        <Select label="What is wrong" value={reason} options={(Object.keys(REASONS) as Reason[]).map((value) => ({ value, label: REASONS[value] }))} onChange={(v) => setReason(v)} />
        <label className="ctl-field wide"><span>{reason === 'other' ? 'What is it' : 'Anything that helps to check it, if you like'}</span><textarea className="ctl-input" rows={4} maxLength={500} required={reason === 'other'} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <Failed>{error}</Failed>
        <div className="ctl-dialog-actions"><Button onClick={back}>Cancel</Button><Button primary type="submit" disabled={busy || (reason === 'other' && !text.trim())}>Send report</Button></div>
      </form>
    </Dialog>
  );
}
