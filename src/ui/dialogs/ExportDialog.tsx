import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { projectEnd } from '../../engine/offline.ts';
import type { M4aBitrate } from '../../export/m4a.ts';
import { song } from '../actions.ts';
import { Button, Dialog, Progress, Select, Switch } from '../controls.tsx';
import { bestQuality, exportedText, type ExportOptions, exportSong, type Kind, START, wasCancelled } from '../exporting.ts';
import { formatTime } from '../format.ts';
import { download, fileName, saveBundle } from '../song.ts';
import { during, messageOf } from '../toast.ts';
import { closeDialog } from './ask.tsx';

const KINDS: { value: Kind | 'olab'; label: string; about: string }[] = [
  { value: 'wav', label: 'WAV', about: 'Full quality, for mastering and other studios.' },
  { value: 'mp3', label: 'MP3', about: 'Small, for sharing and listening.' },
  { value: 'm4a', label: 'M4A (AAC)', about: 'Small as well, and better than MP3 at the same size. For phones and Apple devices.' },
  { value: 'video', label: 'Video (MP4)', about: 'The song with its picture, title and a moving waveform, ready to post.' },
  { value: 'stems', label: 'Tracks', about: 'One file per chosen track, all starting together. One track comes as the file itself.' },
  { value: 'midi', label: 'MIDI', about: 'The notes of instrument and drum tracks.' },
  { value: 'olab', label: 'Project file', about: 'The whole song with every sound, to open here again or keep safe.' },
];

export function ExportDialog({ trackId }: { trackId?: string }) {
  const project = song();
  const [kind, setKind] = useState<Kind | 'olab'>(trackId ? 'stems' : 'wav');
  const [options, setOptions] = useState<Omit<ExportOptions, 'kind'>>(() => ({
    ...bestQuality(project), m4aKbps: 256, range: 'song', normalise: false, fader: 'post', shape: 'square',
    trackIds: trackId ? [trackId] : project.tracks.filter((t) => t.regions.length || t.exact).map((t) => t.id), trackFormat: 'wav',
  }));
  const [progress, setProgress] = useState<number | null>(null);
  const [waiting, setWaiting] = useState<string>();
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  /** What this browser can encode as AAC: nothing in some, and null until it has answered. */
  const [m4a, setM4a] = useState<M4aBitrate[] | null>(null);
  const [video, setVideo] = useState(false);
  useEffect(() => {
    void import('../../export/video.ts').then((x) => x.canVideo()).then(setVideo, console.error);
    void import('../../export/m4a.ts').then((x) => x.m4aBitrates()).then((can) => {
      setM4a(can);
      if (can[0]) setOptions((o) => ({ ...o, m4aKbps: can[0]! }));
    }, console.error);
  }, []);
  const abort = useRef<AbortController | null>(null);
  const set = (change: Partial<typeof options>) => { setMessage(null); setOptions({ ...options, ...change }); };
  const { label, about } = KINDS.find((k) => k.value === kind)!;
  const mix = kind === 'wav' || kind === 'mp3' || kind === 'm4a' || kind === 'video';
  const format = kind === 'stems' ? options.trackFormat! : kind;
  const tracks = project.tracks.filter((t) => t.regions.length || t.exact);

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
        const { blob, ext, name, lowered } = await during(() => exportSong(song(), { ...options, kind }, control.signal, (fraction, wait) => { setProgress(fraction); setWaiting(wait); }));
        download(blob, fileName(kind === 'stems' ? name ? `${project.name} ${name}` : `${project.name} tracks` : project.name, ext));
        setMessage({ text: exportedText(lowered) });
      }
    } catch (e) {
      if (!wasCancelled(e)) { console.error(e); setMessage({ text: messageOf(e), bad: true }); }
    } finally {
      setProgress(null);
      setWaiting(undefined);
    }
  };
  // Also when the song is left with the browser's Back.
  useEffect(() => () => abort.current?.abort(), []);
  const working = progress !== null;
  const kinds = KINDS.filter((k) => (k.value === 'm4a' ? m4a?.length : k.value !== 'video' || video));
  const choose = (to: typeof kind) => { setKind(to); set(options.range === 'start' ? { range: 'song' } : {}); };
  const onArrow = (e: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const next = (kinds.findIndex((k) => k.value === kind) + by + kinds.length) % kinds.length;
    choose(kinds[next]!.value);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <Dialog title="Export" onClose={closeDialog}>
      <div className="form">
        <div className="choices" role="radiogroup" aria-label="What to export" onKeyDown={onArrow}>
          {kinds.map((k) => (
            <button key={k.value} type="button" role="radio" aria-checked={k.value === kind} tabIndex={k.value === kind ? 0 : -1} disabled={working} onClick={() => choose(k.value)}>{k.label}</button>
          ))}
        </div>
        <p>{about}</p>
        {m4a?.length === 0 && <p className="dim">This browser can't make M4A files.</p>}
        <div className="form-row">
          {kind === 'stems' && (
            <Select
              label="File format" value={options.trackFormat!} disabled={working} onChange={(trackFormat) => set({ trackFormat: trackFormat as 'wav' | 'mp3' | 'm4a' })}
              options={[{ value: 'wav', label: 'WAV' }, { value: 'mp3', label: 'MP3' }, ...(m4a?.length ? [{ value: 'm4a', label: 'M4A (AAC)' }] : [])]}
            />
          )}
          {format === 'wav' && (
            <Select
              label="Quality" value={String(options.bits)} disabled={working} onChange={(v) => set({ bits: Number(v) as 16 | 24 | 32 })}
              options={[{ value: '16', label: '16-bit' }, { value: '24', label: '24-bit' }, { value: '32', label: '32-bit float' }]}
            />
          )}
          {format === 'mp3' && (
            <Select
              label="Quality" value={String(options.kbps)} disabled={working} onChange={(v) => set({ kbps: Number(v) as 128 | 192 | 256 | 320 })}
              options={['320', '256', '192', '128'].map((value) => ({ value, label: `${value} kbps` }))}
            />
          )}
          {format === 'm4a' && (
            <Select
              label="Quality" value={String(options.m4aKbps)} disabled={working} onChange={(v) => set({ m4aKbps: Number(v) as M4aBitrate })}
              options={m4a!.map((n) => ({ value: String(n), label: `${n} kbps` }))}
            />
          )}
          {kind === 'video' && (
            <Select
              label="Shape" value={options.shape!} disabled={working} onChange={(shape) => set({ shape })}
              options={[{ value: 'square', label: 'Square, 1080 x 1080' }, { value: 'tall', label: 'Tall, 1080 x 1920' }, { value: 'wide', label: 'Wide, 1920 x 1080' }]}
            />
          )}
          {mix && (
            <Select
              label="Length" value={options.range} disabled={working} onChange={(range) => set({ range })}
              options={[
                { value: 'song', label: 'Whole song' }, { value: 'loop', label: `Loop, ${formatTime(project.loop.start, 0)} to ${formatTime(project.loop.end, 0)}` },
                ...(kind === 'video' && projectEnd(project) > START ? [{ value: 'start' as const, label: `First ${START} seconds` }] : []),
              ]}
            />
          )}
          {kind === 'stems' && (
            <Select
              label="Mixing" value={options.fader} disabled={working} onChange={(fader) => set({ fader })}
              options={[{ value: 'post', label: 'With volume, pan and sends' }, { value: 'pre', label: 'Without, to mix from scratch' }]}
            />
          )}
        </div>
        {kind === 'stems' && (
          <fieldset className="export-tracks" disabled={working}>
            <legend>Tracks to export</legend>
            {tracks.map((t) => (
              <label key={t.id}>
                <input
                  type="checkbox" checked={options.trackIds!.includes(t.id)}
                  onChange={(e) => set({ trackIds: e.target.checked ? [...options.trackIds!, t.id] : options.trackIds!.filter((id) => id !== t.id) })}
                />{t.name}
              </label>
            ))}
          </fieldset>
        )}
        {mix && <Switch label="Normalise, so the loudest moment reaches -1 dB" checked={options.normalise} disabled={working} onChange={(normalise) => set({ normalise })} />}
        {working && kind !== 'olab' && <Progress value={progress} label={`Exporting ${label}`} />}
        {waiting && <p role="status">{waiting}</p>}
        {working && kind === 'olab' && <p role="status">Gathering the sounds of the song.</p>}
        {message && <p className={message.bad ? 'form-error' : 'form-ok'} role={message.bad ? 'alert' : 'status'}>{message.text}</p>}
      </div>
      <div className="ctl-dialog-actions">
        {working && kind !== 'olab' ? <Button onClick={() => abort.current?.abort()}>Cancel</Button> : <Button onClick={closeDialog}>Close</Button>}
        <Button primary icon="send" disabled={working || kind === 'stems' && !options.trackIds?.length} onClick={() => void start()}>Export {label}</Button>
      </div>
    </Dialog>
  );
}
