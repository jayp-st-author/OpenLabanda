/** Tone and loudness of the finished mix, opened from the master strip. */
import { useState } from 'react';
import type { Mastering } from '../model/types.ts';
import { newMastering } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { autoMasteringInput, BANDS, MASTERING_PRESETS, measureReference } from '../engine/mastering.ts';
import { letGo } from '../engine/memory.ts';
import { renderProject } from '../engine/offline.ts';
import { edit, endGesture, song } from './actions.ts';
import { Button, Fader, Knob, Select, Switch, Tooltip } from './controls.tsx';
import { Pop } from './dock/shared.tsx';
import { chooseFiles } from './files.ts';
import { formatDb, formatPercent, signed } from './format.ts';
import { audio, syncWhole, toast } from './session.ts';
import { messageOf } from './toast.ts';

const OFF = 'off';
const TONES = [['low', 'Low'], ['mid', 'Mid'], ['high', 'High']] as const;
const formatTone = (v: number) => `${signed(v)} dB`;

/** What the import learned from BandLab's mix. The table stays empty when there was nothing to learn from. */
const learnedOf = (m: Mastering | null) => (m?.learned?.table.length ? m.learned : null);
const referenceOf = (m: Mastering | null) => (m?.reference?.curve.length === BANDS ? m.reference : null);
/** Downloads don't say what the mastering was called; the import then names it after the app. */
const learnedName = (name: string) => (name === 'BandLab' ? 'BandLab\'s mastering' : `BandLab: ${name}`);

/** What was chosen, also while it is switched off. */
function chosenName(m: Mastering): string {
  const learned = learnedOf(m);
  if (m.preset === 'learned' && learned) return learnedName(learned.name);
  const ref = referenceOf(m);
  if (m.preset === 'reference' && ref) return `Like ${ref.name}`;
  return MASTERING_PRESETS.find((p) => p.id === m.preset)?.name ?? MASTERING_PRESETS[0]!.name;
}
const presetName = (m: Mastering | null): string => (!m || m.bypass ? 'Off' : chosenName(m));

export const choosePreset = (preset: string): void => edit('Change mastering', (p) => {
  const m = p.mastering;
  // Off only bypasses a learned or reference mastering, so its measured curve isn't lost.
  if (preset === OFF) return { ...p, mastering: m && (learnedOf(m) || referenceOf(m)) ? { ...m, bypass: true } : null };
  return { ...p, mastering: m ? { ...m, preset, bypass: false } : newMastering(preset) };
});

const change = (part: Partial<Mastering>): void => edit(
  'Change mastering', (p) => (p.mastering ? { ...p, mastering: { ...p.mastering, ...part } } : p), `mastering ${Object.keys(part).join()}`,
);

/** At 0 the song is again as if it had never had one. */
export const setSongFade = (seconds: number): void => edit('Change song fade-out', (p) => {
  const next = Math.round(seconds * 10) / 10;
  if (next === (p.fadeOut ?? 0)) return p;
  const { fadeOut: _, ...rest } = p;
  return next > 0 ? { ...rest, fadeOut: next } : rest;
}, 'song fade-out');
const formatFade = (v: number) => (v > 0 ? `${+v.toFixed(1)} s` : 'Off');

/** Render the song before mastering so loudness and reference matching measure the raw mix. */
async function renderDry(): Promise<AudioBuffer> {
  await syncWhole();
  const current = song();
  return renderProject({ ...current, mastering: null, exactMix: null }, audio, { includeMaster: false, tail: 0 });
}

export function MasteringPanel() {
  const m = useStudio((s) => s.project.mastering);
  const fadeOut = useStudio((s) => s.project.fadeOut ?? 0);
  const [busy, setBusy] = useState<'auto' | 'reference' | null>(null);
  const learned = learnedOf(m);
  const reference = referenceOf(m);
  const value = !m || m.bypass ? OFF : m.preset;
  const options = [
    ...(learned ? [{ value: 'learned', label: learnedName(learned.name) }] : []),
    ...(reference ? [{ value: 'reference', label: `Like ${reference.name}` }] : []),
    ...MASTERING_PRESETS.map((p) => ({ value: p.id, label: p.name })),
    { value: OFF, label: 'Off' },
  ];
  const text = value === OFF ? 'The mix as it is, without mastering.'
    : value === 'learned' ? 'What BandLab\'s mastering did to this song, learned from its finished mix.'
      : value === 'reference' && reference ? `Matched to ${reference.name}. Only the curve and file name are kept.`
        : MASTERING_PRESETS.find((p) => p.id === value)?.about;
  const shown = m ?? newMastering(OFF);
  const common = { disabled: !m || !!busy, onCommit: endGesture };

  const autoInput = async () => {
    setBusy('auto');
    let dry: AudioBuffer | null = null;
    try {
      dry = await renderDry();
      const input = autoMasteringInput(dry);
      if (input === null) { toast({ text: 'The song is silent, so there is no level to measure.' }); return; }
      edit('Auto mastering input', (p) => ({ ...p, mastering: p.mastering ? { ...p.mastering, input } : { ...newMastering('balanced'), input } }));
      toast({ text: `Mastering input set to ${formatDb(input)}.` });
    } catch (e) {
      toast({ text: messageOf(e), tone: 'error' });
    } finally {
      if (dry) letGo(dry);
      setBusy(null);
    }
  };

  const matchFile = async () => {
    const [file] = await chooseFiles('audio/*,.wav,.mp3,.m4a,.ogg,.flac', false);
    if (!file) return;
    setBusy('reference');
    let dry: AudioBuffer | null = null;
    let refBuf: AudioBuffer | null = null;
    try {
      const ctx = new OfflineAudioContext(1, 1, 44100);
      [dry, refBuf] = await Promise.all([renderDry(), file.arrayBuffer().then((b) => ctx.decodeAudioData(b))]);
      const measured = measureReference(dry, refBuf, file.name);
      if (!measured) { toast({ text: 'Need sound in both your song and the reference file to match them.' }); return; }
      edit('Match reference song', (p) => ({
        ...p,
        // Measured without an input level, so that has no part in it.
        mastering: { ...(p.mastering ?? newMastering('reference')), preset: 'reference', input: 1, bypass: false, reference: measured },
      }));
      toast({ text: `Matched to ${file.name}.` });
    } catch (e) {
      toast({ text: messageOf(e), tone: 'error' });
    } finally {
      if (dry) letGo(dry);
      if (refBuf) letGo(refBuf);
      setBusy(null);
    }
  };

  return (
    <div className="mastering">
      <Select label="Preset" value={value} options={options} onChange={choosePreset} />
      <p className="dim">{text}</p>
      <div className="mastering-actions">
        <Button icon="wave" disabled={!!busy} onClick={() => void matchFile()}>
          {busy === 'reference' ? 'Measuring…' : 'Sound like another song'}
        </Button>
      </div>
      <div className="mastering-knobs">
        {value === 'reference' && reference ? (
          <Knob
            {...common} midi="mastering/amount" label="Amount" value={reference.amount} min={0} max={1} defaultValue={0.75} format={formatPercent}
            onChange={(amount) => change({ reference: { ...reference, amount } })}
          />
        ) : (
          <Knob
            {...common} midi="mastering/intensity" label="Intensity" value={shown.intensity} min={0} max={1}
            defaultValue={m?.preset === 'learned' && learned ? learned.intensity : 0.5} format={formatPercent}
            onChange={(intensity) => change({ intensity })}
          />
        )}
        <div className="mastering-input">
          <Knob {...common} midi="mastering/input" label="Input" value={shown.input} min={0} max={4} defaultValue={1} curve="gain" format={formatDb} onChange={(input) => change({ input })} />
          <Button disabled={!m || !!busy} title="Measure this song and set the input level for mastering" onClick={() => void autoInput()}>
            {busy === 'auto' ? '…' : 'Auto'}
          </Button>
        </div>
        {TONES.map(([key, label]) => (
          <Knob key={key} {...common} midi={`mastering/${key}`} label={label} value={shown[key]} min={-12} max={12} defaultValue={0} format={formatTone} onChange={(v) => change({ [key]: v })} />
        ))}
      </div>
      <Switch label="Bypass" checked={!!m?.bypass} disabled={!m} onChange={(bypass) => change({ bypass })} />
      <p className="dim">Switch Bypass on and off while the song plays to hear before and after.</p>
      <div className="mastering-fade">
        <span aria-hidden="true">Fade out</span>
        <Fader showValue label="Fade out" value={fadeOut} min={0} max={20} defaultValue={0} format={formatFade} onChange={setSongFade} onCommit={endGesture} />
      </div>
      <p className="dim">The whole song gets quieter over its last seconds.</p>
    </div>
  );
}

/** On or off, keeping what was chosen. The first time it starts with the preset that suits most songs. */
const switchMastering = (on: boolean): void => edit(on ? 'Turn mastering on' : 'Turn mastering off', (p) => (
  { ...p, mastering: { ...(p.mastering ?? newMastering(MASTERING_PRESETS[0]!.id)), bypass: !on } }
));

/** In the top bar: the preset's name opens the panel, and the switch beside it turns it on and off. */
export function MasteringSwitch() {
  const m = useStudio((s) => s.project.mastering);
  const on = !!m && !m.bypass;
  return (
    <div className="bar-mastering" role="group" aria-label="Mastering">
      <Pop label={m ? chosenName(m) : 'Mastering'} title={`Mastering: ${presetName(m)}`} on={on}><MasteringPanel /></Pop>
      <Tooltip text={on ? 'Turn mastering off' : 'Turn mastering on'}><Switch label={<span className="sr-only">Mastering</span>} checked={on} onChange={switchMastering} /></Tooltip>
    </div>
  );
}

export function MasteringButton() {
  const m = useStudio((s) => s.project.mastering);
  return (
    <div className="strip-mastering">
      <Pop label="Mastering" on={!!m && !m.bypass}><MasteringPanel /></Pop>
      <span className="dim" title={presetName(m)}>{presetName(m)}</span>
    </div>
  );
}
