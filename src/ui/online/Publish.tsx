/** Putting a finished mix of the open song on my profile, a newer one in its place, or taking it down. */
import { useEffect, useRef, useState } from 'react';
import type { M4aBitrate } from '../../export/m4a.ts';
import { useStudio } from '../../model/store.ts';
import { listen, publish, type Published, takeDown } from '../../online/published.ts';
import { song } from '../actions.ts';
import { Button, Dialog, Progress, Switch } from '../controls.tsx';
import { askSure, closeDialog, showDialog } from '../dialogs/ask.tsx';
import { exportSong, wasCancelled } from '../exporting.ts';
import { formatWhen } from '../format.ts';
import { during, toast, toastError } from '../toast.ts';
import { CopyField, Failed, listenLink, plain, Text, useJob } from './bits.tsx';
import { PictureField, smallPicture } from './Picture.tsx';
import { saveForCopies } from './room.ts';
import { refreshQuietly } from './session.ts';

/** Small enough for the shared space: a minute takes about 1 MB as M4A, and 1.4 MB as MP3 where the browser can't make M4A. */
async function mixDown(signal: AbortSignal, tell: (fraction: number) => void) {
  const { m4aBitrates } = await import('../../export/m4a.ts');
  const kind = (await m4aBitrates().catch((): M4aBitrate[] => [])).includes(128) ? 'm4a' : 'mp3';
  const { blob, seconds = 0 } = await exportSong(song(), { kind, bits: 24, kbps: 192, m4aKbps: 128, range: 'song', normalise: false, fader: 'post' }, signal, tell);
  return { file: blob, seconds };
}

/** `id`: where the open song is published already. */
export function PublishDialog({ online, id }: { online: string; id?: string }) {
  const project = useStudio((s) => s.project);
  const [old, setOld] = useState<Published | null>(null);
  const [looking, setLooking] = useState(!!id);
  const [name, setName] = useState(project.name);
  const [text, setText] = useState('');
  const [copy, setCopy] = useState(false);
  const [picture, setPicture] = useState<string | null>(null);
  const [step, setStep] = useState<{ text: string; done: number } | null>(null);
  const { busy, error, setError, run } = useJob();
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    let on = true;
    const own = async () => { if (project.cover) { const small = await smallPicture(await (await fetch(project.cover)).blob()); if (on) setPicture(small); } };
    if (!id) { own().catch(console.debug); return () => { on = false; }; }
    listen(id).then((it) => {
      if (!on) return;
      setOld(it); setName(it.name); setText(it.text); setCopy(it.copy); setPicture(it.picture); setLooking(false);
    }, (e) => {
      if (!on) return;
      setLooking(false);
      // Taken down in the meantime, so this is a first time again.
      if ((e as { status?: number }).status === 404) own().catch(console.debug); else setError(plain((e as Error).message));
    });
    return () => { on = false; };
  }, [id]);

  const go = (withMix: boolean) => void run(async () => {
    const control = abort.current = new AbortController();
    try {
      if (copy && (withMix || !old?.copy)) await saveForCopies();
      setStep(withMix ? { text: 'Making the mix', done: 0 } : null);
      const mix = withMix ? await during(() => mixDown(control.signal, (done) => setStep({ text: 'Making the mix', done }))) : undefined;
      const about = { name, text, copy, ...(picture === (old?.picture ?? null) ? {} : { picture }) };
      const at = await publish(online, about, mix, (done, total) => setStep({ text: 'Sending the mix', done: done / total }), control.signal);
      setOld(await listen(at));
      refreshQuietly();
      toast({ text: withMix ? 'Published. Everyone in this online studio who has the link can listen.' : 'Saved.' });
    } catch (e) {
      if (!control.signal.aborted && !wasCancelled(e)) throw e;
    } finally { setStep(null); }
  });
  const down = () => askSure({
    title: `Take down "${old!.name}"?`, text: 'Nobody can listen to it or open a copy any more. Copies that others already have stay with them. Your song itself stays as it is.', action: 'Take it down',
    done: () => { takeDown(old!.id).then(() => { refreshQuietly(); toast({ text: 'The song is no longer published.' }); }).catch(toastError); },
  });
  return (
    <Dialog title={old ? 'Published' : 'Publish this song'} onClose={() => { abort.current?.abort(); closeDialog(); }}>
      {looking ? <p role="status">Looking at what is published</p> : (
        <form className="form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) go(true); }}>
          <p>{old ? `Published: ${formatWhen(old.at)}. What you change in the song since then stays private until you publish a newer version.` : 'One finished mix goes on your profile, with the names of the people in the song. The song itself stays private.'}</p>
          {old && <CopyField label="Link to listen" value={listenLink(old.id)} />}
          <PictureField value={picture} name={name} onChange={setPicture} />
          <Text label="Name" autoComplete="off" required maxLength={256} value={name} onChange={setName} />
          <label className="ctl-field wide"><span>About the song</span><textarea className="ctl-input" rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <Switch label="Others may open their own copy" checked={copy} disabled={busy} onChange={setCopy} />
          {copy && <p className="dim">A copy has every track, clip, note and effect as they are now, and your lyrics and notes. It stays with whoever opened it, also when you take the song down.</p>}
          {copy && project.exactMix?.untouched && <p className="dim">This song came from BandLab. A copy also holds it the way it was when you brought it over.</p>}
          <Failed>{error}</Failed>
          {step && <><p role="status">{step.text}</p><Progress value={step.done} label={step.text} /></>}
          <div className="ctl-dialog-actions">
            {step ? <Button onClick={() => abort.current?.abort()}>Cancel</Button> : old && <Button onClick={down}>Take it down</Button>}
            {old && <Button disabled={busy || !name.trim()} onClick={() => go(false)}>Save without a new mix</Button>}
            <Button primary type="submit" disabled={busy || !name.trim()}>{old ? 'Publish a newer version' : 'Publish'}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
export const openPublish = (online: string, id?: string): void => showDialog(<PublishDialog online={online} id={id} />);
