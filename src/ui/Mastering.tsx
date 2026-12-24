/** Tone and loudness of the finished mix, opened from the master strip. */
import type { Mastering } from '../model/types.ts';
import { newMastering } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { MASTERING_PRESETS } from '../engine/mastering.ts';
import { edit, endGesture } from './actions.ts';
import { Knob, Select, Switch } from './controls.tsx';
import { Pop } from './dock/shared.tsx';
import { formatDb, formatPercent, signed } from './format.ts';

const OFF = 'off';
const TONES = [['low', 'Low'], ['mid', 'Mid'], ['high', 'High']] as const;
const formatTone = (v: number) => `${signed(v)} dB`;

/** What the import learned from BandLab's mix. The table stays empty when there was nothing to learn from. */
const learnedOf = (m: Mastering | null) => (m?.learned?.table.length ? m.learned : null);
/** Downloads don't say what the mastering was called; the import then names it after the app. */
const learnedName = (name: string) => (name === 'BandLab' ? 'BandLab\'s mastering' : `BandLab: ${name}`);

function presetName(m: Mastering | null): string {
  if (!m || m.bypass) return 'Off';
  const learned = learnedOf(m);
  return m.preset === 'learned' && learned ? learnedName(learned.name) : MASTERING_PRESETS.find((p) => p.id === m.preset)?.name ?? MASTERING_PRESETS[0]!.name;
}

export const choosePreset = (preset: string): void => edit('Change mastering', (p) => {
  const m = p.mastering;
  // Off only bypasses a learned mastering, because it can't be learned again.
  if (preset === OFF) return { ...p, mastering: m && learnedOf(m) ? { ...m, bypass: true } : null };
  return { ...p, mastering: m ? { ...m, preset, bypass: false } : newMastering(preset) };
});

const change = (part: Partial<Mastering>): void => edit(
  'Change mastering', (p) => (p.mastering ? { ...p, mastering: { ...p.mastering, ...part } } : p), `mastering ${Object.keys(part).join()}`,
);

export function MasteringPanel() {
  const m = useStudio((s) => s.project.mastering);
  const learned = learnedOf(m);
  const value = !m || m.bypass ? OFF : m.preset;
  const options = [
    ...(learned ? [{ value: 'learned', label: learnedName(learned.name) }] : []),
    ...MASTERING_PRESETS.map((p) => ({ value: p.id, label: p.name })),
    { value: OFF, label: 'Off' },
  ];
  const text = value === OFF ? 'The mix as it is, without mastering.'
    : value === 'learned' ? 'What BandLab\'s mastering did to this song, learned from its finished mix.'
      : MASTERING_PRESETS.find((p) => p.id === value)?.about;
  const shown = m ?? newMastering(OFF);
  const common = { disabled: !m, onCommit: endGesture };
  return (
    <div className="mastering">
      <Select label="Preset" value={value} options={options} onChange={choosePreset} />
      <p className="dim">{text}</p>
      <div className="mastering-knobs">
        <Knob {...common} midi="mastering/intensity" label="Intensity" value={shown.intensity} min={0} max={1} defaultValue={m?.preset === 'learned' && learned ? learned.intensity : 0.5} format={formatPercent} onChange={(intensity) => change({ intensity })} />
        <Knob {...common} midi="mastering/input" label="Input" value={shown.input} min={0} max={4} defaultValue={1} curve="gain" format={formatDb} onChange={(input) => change({ input })} />
        {TONES.map(([key, label]) => (
          <Knob key={key} {...common} midi={`mastering/${key}`} label={label} value={shown[key]} min={-12} max={12} defaultValue={0} format={formatTone} onChange={(v) => change({ [key]: v })} />
        ))}
      </div>
      <Switch label="Bypass" checked={!!m?.bypass} disabled={!m} onChange={(bypass) => change({ bypass })} />
      <p className="dim">Switch Bypass on and off while the song plays to hear before and after.</p>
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
