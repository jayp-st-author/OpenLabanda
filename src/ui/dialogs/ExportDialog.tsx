import { useRef, useState } from 'react';
import { song } from '../actions.ts';
import { Button, Dialog, Progress, Select, Switch } from '../controls.tsx';
import { type ExportOptions, exportSong, type Kind, wasCancelled } from '../exporting.ts';
import { formatDb, formatTime } from '../format.ts';
import { download, fileName, saveBundle } from '../song.ts';
import { messageOf } from '../toast.ts';
import { closeDialog } from './ask.tsx';

const KINDS: { value: Kind | 'olab'; label: string; about: string }[] = [
  { value: 'wav', label: 'WAV', about: 'Full quality, for mastering and other studios.' },
  { value: 'mp3', label: 'MP3', about: 'Small, for sharing and listening.' },
  { value: 'stems', label: 'Stems', about: 'One WAV per track in a ZIP, all starting together.' },
  { value: 'midi', label: 'MIDI', about: 'The notes of instrument and drum tracks.' },
  { value: 'olab', label: 'Project file', about: 'The whole song with every sound, to open here again or keep safe.' },
];

export function ExportDialog() {
  const project = song();
  const [kind, setKind] = useState<Kind | 'olab'>('wav');
  const [options, setOptions] = useState<Omit<ExportOptions, 'kind'>>({ bits: 24, kbps: 320, range: 'song', normalise: false, fader: 'post' });
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const set = (change: Partial<typeof options>) => { setMessage(null); setOptions({ ...options, ...change }); };
  const { label, about } = KINDS.find((k) => k.value === kind)!;
  const mix = kind === 'wav' || kind === 'mp3';

  const start = async () => {
    setMessage(null);
    setProgress(0);
    const control = new AbortController();
    abort.current = control;
    try {
      if (kind === 'olab') {
        await saveBundle();
        setMessage({ text: 'Exported.' });
      } else {
        const { blob, ext, peak = 0 } = await exportSong(song(), { ...options, kind }, control.signal, setProgress);
        download(blob, fileName(kind === 'stems' ? `${project.name} stems` : project.name, ext));
        const over = peak > 1.0005 && !(kind === 'wav' && options.bits === 32);
        setMessage(over
          ? { text: `Exported, but the mix peaks at +${formatDb(peak)}, so its loudest moments are cut off. Turn the master volume down or switch on Normalise, then export again.`, bad: true }
          : { text: 'Exported.' });
      }
    } catch (e) {
      if (!wasCancelled(e)) { console.error(e); setMessage({ text: messageOf(e), bad: true }); }
    } finally {
      setProgress(null);
    }
  };
  const close = () => { abort.current?.abort(); closeDialog(); };
  const working = progress !== null;
  return (
    <Dialog title="Export" onClose={close}>
      <div className="form">
        <div className="choices" role="radiogroup" aria-label="What to export">
          {KINDS.map((k) => (
            <button key={k.value} type="button" role="radio" aria-checked={k.value === kind} disabled={working} onClick={() => { setKind(k.value); setMessage(null); }}>{k.label}</button>
          ))}
        </div>
        <p>{about}</p>
        <div className="form-row">
          {(kind === 'wav' || kind === 'stems') && (
            <Select
              label="Quality" value={String(options.bits)} disabled={working} onChange={(v) => set({ bits: Number(v) as 16 | 24 | 32 })}
              options={[{ value: '16', label: '16-bit' }, { value: '24', label: '24-bit' }, { value: '32', label: '32-bit float' }]}
            />
          )}
          {kind === 'mp3' && (
            <Select
              label="Quality" value={String(options.kbps)} disabled={working} onChange={(v) => set({ kbps: Number(v) as 128 | 192 | 256 | 320 })}
              options={['320', '256', '192', '128'].map((value) => ({ value, label: `${value} kbps` }))}
            />
          )}
          {mix && (
            <Select
              label="Length" value={options.range} disabled={working} onChange={(range) => set({ range })}
              options={[{ value: 'song', label: 'Whole song' }, { value: 'loop', label: `Loop, ${formatTime(project.loop.start, 0)} to ${formatTime(project.loop.end, 0)}` }]}
            />
          )}
          {kind === 'stems' && (
            <Select
              label="Mixing" value={options.fader} disabled={working} onChange={(fader) => set({ fader })}
              options={[{ value: 'post', label: 'With volume, pan and sends' }, { value: 'pre', label: 'Without, to mix from scratch' }]}
            />
          )}
        </div>
        {mix && <Switch label="Normalise, so the loudest moment reaches -1 dB" checked={options.normalise} disabled={working} onChange={(normalise) => set({ normalise })} />}
        {working && kind !== 'olab' && <Progress value={progress} label={`Exporting ${label}`} />}
        {working && kind === 'olab' && <p role="status">Gathering the sounds of the song.</p>}
        {message && <p className={message.bad ? 'form-error' : 'form-ok'} role={message.bad ? 'alert' : 'status'}>{message.text}</p>}
      </div>
      <div className="ctl-dialog-actions">
        {working && kind !== 'olab' ? <Button onClick={() => abort.current?.abort()}>Cancel</Button> : <Button onClick={close}>Close</Button>}
        <Button primary icon="send" disabled={working} onClick={() => void start()}>Export {label}</Button>
      </div>
    </Dialog>
  );
}
