/** Master one or several finished audio files at once, delivering one file or one ZIP. */
import { useEffect, useRef, useState } from 'react';
import { MASTERING_PRESETS } from '../../engine/mastering.ts';
import { masterFiles } from '../../export/batch-master.ts';
import type { M4aBitrate } from '../../export/m4a.ts';
import type { Mp3Bitrate } from '../../export/mp3.ts';
import type { StemFormat } from '../../export/stems.ts';
import type { WavBits } from '../../export/wav.ts';
import { newMastering } from '../../model/ops.ts';
import { Button, Dialog, IconButton, Knob, Progress, Select, Switch } from '../controls.tsx';
import { wasCancelled } from '../exporting.ts';
import { chooseFiles } from '../files.ts';
import { formatPercent, plural, signed } from '../format.ts';
import { download, fileName } from '../song.ts';
import { during, messageOf } from '../toast.ts';
import { closeDialog } from './ask.tsx';

const formatTone = (v: number) => `${signed(v)} dB`;

export function MasterFilesDialog() {
  const [files, setFiles] = useState<File[]>([]);
  const [preset, setPreset] = useState('balanced');
  const [intensity, setIntensity] = useState(0.5);
  const [low, setLow] = useState(0);
  const [mid, setMid] = useState(0);
  const [high, setHigh] = useState(0);
  const [autoInput, setAutoInput] = useState(true);
  const [format, setFormat] = useState<StemFormat>('wav');
  const [bits, setBits] = useState<WavBits>(24);
  const [kbps, setKbps] = useState<Mp3Bitrate>(320);
  const [m4aKbps, setM4aKbps] = useState<M4aBitrate>(256);
  const [m4a, setM4a] = useState<M4aBitrate[] | null>(null);
  const [progress, setProgress] = useState<{ fraction: number; label: string } | null>(null);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    void import('../../export/m4a.ts').then((x) => x.m4aBitrates()).then((can) => {
      setM4a(can);
      if (can[0]) setM4aKbps(can[0]!);
    }, console.error);
  }, []);

  const pick = async () => {
    const added = await chooseFiles('audio/*,.wav,.mp3,.m4a,.ogg,.flac', true);
    if (added.length) { setFiles((old) => [...old, ...added]); setMessage(null); }
  };

  const start = async () => {
    if (!files.length) return;
    setMessage(null);
    setProgress({ fraction: 0, label: files[0]!.name });
    const control = new AbortController();
    abort.current = control;
    try {
      const mastering = { ...newMastering(preset), intensity, low, mid, high };
      const out = await during(() => masterFiles(files, {
        mastering, format, bits, kbps, m4aKbps, autoInput, signal: control.signal,
        onProgress: (fraction, label) => setProgress({ fraction, label }),
      }));
      download(out.blob, fileName(out.name ?? 'Mastered files', out.ext));
      setMessage({ text: files.length === 1 ? 'Mastered and downloaded.' : `Mastered ${plural(files.length, 'file')} into one ZIP.` });
    } catch (e) {
      if (!wasCancelled(e) && !(e instanceof DOMException && e.name === 'AbortError')) {
        console.error(e);
        setMessage({ text: messageOf(e), bad: true });
      }
    } finally {
      setProgress(null);
    }
  };

  const close = () => { abort.current?.abort(); closeDialog(); };
  const working = progress !== null;
  const about = MASTERING_PRESETS.find((p) => p.id === preset)?.about;

  return (
    <Dialog title="Master files" onClose={close}>
      <div className="form">
        <p>Master finished audio files one at a time in this browser. One file downloads as itself; several download in one ZIP.</p>
        <div className="form-row">
          <Button icon="folder" disabled={working} onClick={() => void pick()}>Choose audio files</Button>
          {files.length > 0 && <Button disabled={working} onClick={() => setFiles([])}>Clear list</Button>}
        </div>
        {files.length > 0 && (
          <ul className="master-files-list" aria-label="Files to master">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`}>
                <span>{f.name}</span>
                <IconButton small icon="close" label={`Remove ${f.name}`} disabled={working} onClick={() => setFiles((old) => old.filter((_, j) => j !== i))} />
              </li>
            ))}
          </ul>
        )}
        <div className="form-row">
          <Select label="Preset" value={preset} disabled={working} onChange={setPreset} options={MASTERING_PRESETS.map((p) => ({ value: p.id, label: p.name }))} />
          <Select
            label="Format" value={format} disabled={working} onChange={(v) => setFormat(v as StemFormat)}
            options={[{ value: 'wav', label: 'WAV' }, { value: 'mp3', label: 'MP3' }, ...(m4a?.length ? [{ value: 'm4a', label: 'M4A (AAC)' }] : [])]}
          />
          {format === 'wav' && (
            <Select label="Quality" value={String(bits)} disabled={working} onChange={(v) => setBits(Number(v) as WavBits)} options={[{ value: '16', label: '16-bit' }, { value: '24', label: '24-bit' }, { value: '32', label: '32-bit float' }]} />
          )}
          {format === 'mp3' && (
            <Select label="Quality" value={String(kbps)} disabled={working} onChange={(v) => setKbps(Number(v) as Mp3Bitrate)} options={['320', '256', '192', '128'].map((value) => ({ value, label: `${value} kbps` }))} />
          )}
          {format === 'm4a' && m4a && (
            <Select label="Quality" value={String(m4aKbps)} disabled={working} onChange={(v) => setM4aKbps(Number(v) as M4aBitrate)} options={m4a.map((n) => ({ value: String(n), label: `${n} kbps` }))} />
          )}
        </div>
        {m4a?.length === 0 && <p className="dim">This browser can't make M4A files.</p>}
        {about && <p className="dim">{about}</p>}
        <div className="mastering-knobs">
          <Knob label="Intensity" value={intensity} min={0} max={1} defaultValue={0.5} disabled={working} format={formatPercent} onChange={setIntensity} />
          <Knob label="Low" value={low} min={-12} max={12} defaultValue={0} disabled={working} format={formatTone} onChange={setLow} />
          <Knob label="Mid" value={mid} min={-12} max={12} defaultValue={0} disabled={working} format={formatTone} onChange={setMid} />
          <Knob label="High" value={high} min={-12} max={12} defaultValue={0} disabled={working} format={formatTone} onChange={setHigh} />
        </div>
        <Switch label="Set input level automatically for each file" checked={autoInput} disabled={working} onChange={setAutoInput} />
        {working && <Progress value={progress.fraction} label={`Mastering ${progress.label}`} />}
        {message && <p className={message.bad ? 'form-error' : 'form-ok'} role={message.bad ? 'alert' : 'status'}>{message.text}</p>}
      </div>
      <div className="ctl-dialog-actions">
        {working ? <Button onClick={() => abort.current?.abort()}>Cancel</Button> : <Button onClick={close}>Close</Button>}
        <Button primary icon="send" disabled={working || !files.length} onClick={() => void start()}>
          Master {files.length > 1 ? plural(files.length, 'file') : 'file'}
        </Button>
      </div>
    </Dialog>
  );
}
