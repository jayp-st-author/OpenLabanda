/** Vocal tuning of an audio track: which notes are allowed and how firmly the voice is pulled to them. */
import type { AutoPitch, Track } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { formatPercent } from '../format.ts';
import { Button, Knob, Select, Switch } from '../controls.tsx';
import { SCALES, isBlackKey, keyName, parseKey, scaleById, scaleName, tonics } from './music.ts';
import { changeTrack, endGesture } from './shared.tsx';

/** Tuning for a song's key; every note is allowed while the key is unknown, so nothing is pulled far off. */
export function tuningFor(key: string | null): AutoPitch {
  const found = parseKey(key);
  return { bypass: false, tonic: found?.tonic ?? 0, scale: [...scaleById(found?.scale ?? 'chromatic')], strength: 0.5, mix: 1 };
}

/** Allow or forbid a note. The key note itself always stays. */
export function toggleScaleNote(tuning: AutoPitch, note: number): AutoPitch {
  const step = (note - tuning.tonic + 12) % 12;
  if (step === 0) return tuning;
  const scale = tuning.scale.includes(step) ? tuning.scale.filter((s) => s !== step) : [...tuning.scale, step].sort((a, b) => a - b);
  return { ...tuning, scale };
}

export function VocalTuning({ track }: { track: Track }) {
  const key = useStudio((s) => s.project.key);
  const tuning = track.autoPitch ?? tuningFor(key);
  const on = !!track.autoPitch && !track.autoPitch.bypass;
  const change = (label: string, run: (a: AutoPitch) => AutoPitch, drag?: string) => (
    changeTrack(label, track.id, (t) => ({ ...t, autoPitch: run(t.autoPitch ?? tuningFor(key)) }), drag && `tuning-${drag}-${track.id}`)
  );
  const named = scaleName(tuning.scale);
  const names = tonics(named);
  return (
    <div className="dock-tuning">
      <div className="dock-stack">
        <h3>Vocal tuning</h3>
        <Switch label={`Tune ${track.name}`} checked={on} onChange={(yes) => change(yes ? 'Turn tuning on' : 'Turn tuning off', (a) => ({ ...a, bypass: !yes }))} />
        <p className="dim">Pulls each sung note to the nearest one in the scale.</p>
      </div>
      <div className="dock-stack">
        <div className="dock-row">
          <Select label="Key" value={String(tuning.tonic)} options={names.map((label, i) => ({ value: String(i), label }))} onChange={(v) => change('Change tuning key', (a) => ({ ...a, tonic: Number(v) }))} />
          <Select
            label="Scale" value={named ?? 'custom'} options={[...SCALES.map((s) => ({ value: s.id as string, label: s.name })), ...(named ? [] : [{ value: 'custom', label: 'Your own' }])]}
            onChange={(id) => { if (id !== 'custom') change('Change tuning scale', (a) => ({ ...a, scale: [...scaleById(id)] })); }}
          />
        </div>
        <Button
          disabled={!parseKey(key)} title={key ? undefined : 'Set the key of the song in the top bar first'}
          onClick={() => change("Use the song's key", (a) => ({ ...a, tonic: tuningFor(key).tonic, scale: tuningFor(key).scale }))}
        >
          Use the song's key{key ? `, ${keyName(key)}` : ''}
        </Button>
      </div>
      <div className="dock-stack">
        <span className="dim">Notes to tune to</span>
        <div className="dock-scale" role="group" aria-label="Notes to tune to">
          {names.map((n, i) => {
            const root = i === tuning.tonic;
            const used = tuning.scale.includes((i - tuning.tonic + 12) % 12);
            return (
              <button
                key={n} type="button" className={`${isBlackKey(i) ? 'black' : 'white'}${root ? ' root' : ''}`} aria-pressed={used} disabled={root}
                title={root ? `${n} is the key, so it is always used` : undefined} onClick={() => change('Change tuning notes', (a) => toggleScaleNote(a, i))}
              >
                {n}
              </button>
            );
          })}
        </div>
      </div>
      <div className="dock-row">
        <Knob
          midi="tuning/strength" label="Strength" value={tuning.strength} min={0} max={1} defaultValue={0.5} onCommit={endGesture}
          format={formatPercent} onChange={(strength) => change('Change tuning strength', (a) => ({ ...a, strength }), 'strength')}
        />
        <Knob
          midi="tuning/mix" label="Mix" value={tuning.mix} min={0} max={1} defaultValue={1} format={formatPercent} onCommit={endGesture}
          onChange={(mix) => change('Change tuning mix', (a) => ({ ...a, mix }), 'mix')}
        />
      </div>
      <p className="dim dock-tuning-note">Low strength sounds natural. At 100 % notes jump, the hard-tuned effect.</p>
    </div>
  );
}
