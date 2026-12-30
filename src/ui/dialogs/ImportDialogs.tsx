/** Bringing songs over from BandLab: the three ways, and what the downloads can't tell us. */
import { useState } from 'react';
import { finishImport } from '../../import/finish.ts';
import { importStems } from '../../import/stems.ts';
import { inApp } from '../android.ts';
import { SendToOpenLabanda } from '../bookmarklet.tsx';
import { KeepBandlabOnline } from '../online/BandlabOnline.tsx';
import { Button, Dialog, NumberField, Progress, Select } from '../controls.tsx';
import { plural } from '../format.ts';
import { chooseFiles, droppedFiles, hasBrought, importDeps, takeFiles, tooLarge } from '../files.ts';
import { openBandlab } from '../library.tsx';
import { toastError, useView } from '../session.ts';
import { openProject } from '../song.ts';
import { during, messageOf } from '../toast.ts';
import { TIME_SIGNATURES } from '../music.ts';
import { closeDialog, showDialog } from './ask.tsx';
import { ReportDialog } from './ReportDialog.tsx';

export const openReport = (): void => showDialog(<ReportDialog />);
export const askStems = (files: File[]): void => showDialog(<StemsDialog files={files} />);
/** What leads to that dialog is called the same everywhere. */
export const BRING_SONGS = 'Bring my BandLab songs';
export const openBandlabDialog = (): void => showDialog(<BandlabDialog />);
/** Whoever has the bookmark goes straight to BandLab. It doesn't work on a phone, and the dialog says so. */
export const bringSongs = (): void => { if (inApp() || (hasBrought() && useView.getState().size !== 'phone')) void openBandlab(); else openBandlabDialog(); };

export const DEADLINE = 'From January 22, 2027, opening projects on BandLab needs a paid plan, so bring your songs over before then.';

/** A place to drop files, with a button for those who would rather choose them. */
function DropZone({ text, action, accept, multiple = false, onFiles }: { text: string; action: string; accept: string; multiple?: boolean; onFiles(files: File[]): void }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={`drop${over ? ' over' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); droppedFiles(e.dataTransfer, true).then(onFiles, toastError); }}
    >
      <span>{text}</span>
      <Button icon="folder" onClick={() => void chooseFiles(accept, multiple).then(onFiles)}>{action}</Button>
    </div>
  );
}

const take = (files: File[]) => {
  if (!files.length) return;
  closeDialog();
  void takeFiles(files, askStems, openReport);
};
/** Loose stems belong together as one song; anything else says itself what it is. */
export const takeDownloads = (files: File[]): void => {
  if (files.length && !files.some((f) => /\.(zip|olab)$/i.test(f.name))) askStems(files);
  else take(files);
};

export function BandlabDialog() {
  return (
    <Dialog title={BRING_SONGS} wide onClose={closeDialog}>
      <p className="notice">{DEADLINE}</p>
      <SendToOpenLabanda />
      <KeepBandlabOnline />
      <details className="ways-more">
        <summary>Use files instead</summary>
        <div className="ways">
          <section className="way">
            <h3>Open a ZIP from the exporter</h3>
            <p className="dim">Brings one song, with just as much. For when you chose "Save as a file instead" on BandLab's page.</p>
            <DropZone text="Drop the ZIP file here" action="Choose the file" accept=".zip" onFiles={take} />
          </section>
          <section className="way">
            <h3>Use BandLab's own downloads</h3>
            <p className="dim">Stems, MIDI and the finished mix. Brings the sound of every track, but the clips, effects and mixer settings are lost, and so are the notes of tracks without a MIDI file.</p>
            <DropZone text="Drop all the files here together" action="Choose the files" accept=".zip,.wav,.m4a,.mp3,.mid,.midi" multiple onFiles={takeDownloads} />
          </section>
        </div>
      </details>
    </Dialog>
  );
}

/** "My Song - Stems.zip" says what the song is called. */
const songName = (files: File[]): string => {
  const zip = files.find((f) => /\.zip$/i.test(f.name)) ?? files[0];
  return zip?.name.replace(/\.\w+$/, '').replace(/[\s_-]*(stems?|tracks?|midi|\(\d+\))$/i, '').replaceAll('_', ' ').trim() || 'Imported song';
};

function StemsDialog({ files }: { files: File[] }) {
  const [name, setName] = useState(() => songName(files));
  const [bpm, setBpm] = useState(120);
  const [signature, setSignature] = useState('4/4');
  const [working, setWorking] = useState<{ text: string; fraction: number } | null>(null);
  const [error, setError] = useState('');
  const start = async () => {
    setWorking({ text: 'Reading the files', fraction: 0 });
    setError('');
    try {
      const timeSignature = signature.split('/').map(Number) as [number, number];
      await during(async () => {
        const result = await importStems(files.map((f) => ({ name: f.name, blob: f })), { bpm, timeSignature, name }, importDeps).catch(tooLarge);
        const project = await finishImport(result, (fraction, text) => setWorking({ text, fraction })).catch(tooLarge);
        await openProject(project, result.assets, result.audio);
      });
      openReport();
    } catch (e) {
      setError(messageOf(e));
      setWorking(null);
    }
  };
  return (
    <Dialog title="Import from BandLab's downloads" onClose={() => { if (!working) closeDialog(); }}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <p>{plural(files.length, 'file')} chosen. Downloads don't say how fast the song is, so copy the tempo from BandLab. It decides where bars and beats fall.</p>
        <label className="ctl-field"><span>Song name</span><input className="ctl-input" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <div className="form-row">
          <NumberField label="Tempo" value={bpm} min={20} max={400} unit="BPM" width={96} onChange={setBpm} />
          <Select label="Time signature" value={signature} options={TIME_SIGNATURES.map((value) => ({ value, label: value }))} onChange={setSignature} />
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {working && <><p role="status">{working.text}</p><Progress value={working.fraction} label={working.text} /></>}
        <div className="ctl-dialog-actions">
          <Button onClick={closeDialog} disabled={!!working}>Cancel</Button>
          <Button primary type="submit" disabled={!!working}>Import</Button>
        </div>
      </form>
    </Dialog>
  );
}
