/** The bar above the piano roll. Commands act on the chosen notes, or on all of them when none are chosen. */
import type { Note } from '../../model/types.ts';
import { mapRegions, regionEnd } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { setLoop } from './audioEdits.ts';
import { formatPercent } from '../format.ts';
import { Button, IconButton, Knob, NumberField, Select, Switch } from '../controls.tsx';
import { view } from '../session.ts';
import { ARP_PATTERNS, CHORDS, NOTE_LENGTHS, SCALES, diatonicChords, keyName, parseKey, scaleById, tonics } from './music.ts';
import {
  type RollTarget, arpeggiateNotes, chordOnNotes, choose, humanizeNotes, insertChord, legatoNotes, quantizeNotes, randomizeNotes, setVelocity,
  transposeNotes, zoomRoll,
} from './rollActions.ts';
import { type RollState, activeScale, setScaleRows, useRoll } from './rollState.ts';
import { MoreTools, Pop, edit } from './shared.tsx';

const set = useRoll.setState;
const shortGrid = NOTE_LENGTHS.map(({ value }) => ({ value, label: value }));

function Amount({ label, value, max = 1, initial, format = formatPercent, onChange }: {
  label: string; value: number; max?: number; initial: number; format?: (v: number) => string; onChange(v: number): void;
}) {
  return <Knob label={label} value={value} min={0} max={max} defaultValue={initial} format={format} onChange={onChange} />;
}

export function ArpFields({ arp, onChange }: { arp: RollState['arp']; onChange(change: Partial<RollState['arp']>): void }) {
  return (
    <>
      <Select label="Order" value={arp.pattern} options={ARP_PATTERNS} onChange={(pattern) => onChange({ pattern })} />
      <Select label="Rate" value={arp.rate} options={NOTE_LENGTHS} onChange={(rate) => onChange({ rate })} />
      <div className="dock-row">
        <Amount label="Length" value={arp.length} max={1.5} initial={0.8} onChange={(length) => onChange({ length })} />
        <Amount label="Swing" value={arp.swing} initial={0} onChange={(swing) => onChange({ swing })} />
      </div>
    </>
  );
}

/** `onDone` hands the keyboard back to the notes. */
export function RollTools({ target, describe, chosen, said, onSteps, onDone }: {
  target: RollTarget; describe(note: Note): string; chosen: ReadonlySet<Note>; said: string; onSteps?: () => void; onDone(): void;
}) {
  const s = useRoll();
  const phone = view((v) => v.size === 'phone');
  const snapOn = view((v) => v.snapOn);
  const velocityLane = view((v) => v.velocityLane);
  const track = useStudio((st) => st.project.tracks.find((t) => t.id === target.trackId));
  const next = Math.min(Infinity, ...(track?.regions ?? []).filter((r) => r.id !== target.clip.id && r.start >= regionEnd(target.clip) - 1e-6).map((r) => r.start));
  const some = chosen.size > 0;
  const none = !target.clip.notes.length;
  const first = [...chosen][0];
  return (
    <div className="dock-tools" role="toolbar" aria-label="Piano roll">
      {!phone && onSteps && <Button icon="drums" onClick={onSteps}>Step grid</Button>}
      <IconButton icon="pointer" label="Choose and move notes" on={!s.pencil} onClick={() => set({ pencil: false })} />
      <IconButton icon="pencil" label="Draw notes" on={s.pencil} onClick={() => set({ pencil: true })} />
      <span className="dock-gap" />
      <IconButton icon="magnet" label="Snap to grid" shortcut="G" on={snapOn} onClick={() => view.setState({ snapOn: !snapOn })} />
      <Select label="Grid" hideLabel value={s.snap} options={phone ? shortGrid : NOTE_LENGTHS} onChange={(snap) => set({ snap })} onDone={onDone} />
      <span className="dock-gap" />
      <Pop label="Quantize">
        <div className="dock-row">
          <Amount label="Strength" value={s.quantize.strength} initial={1} onChange={(strength) => set({ quantize: { ...s.quantize, strength } })} />
          <Amount label="Swing" value={s.quantize.swing} initial={0} onChange={(swing) => set({ quantize: { ...s.quantize, swing } })} />
        </div>
        <Button disabled={none} onClick={() => quantizeNotes(target)}>Quantize {some ? 'chosen notes' : 'all notes'} to {s.snap}</Button>
      </Pop>
      <MoreTools>
        {phone && onSteps && <Button icon="drums" onClick={onSteps}>Step grid</Button>}
        <EditPop target={target} s={s} none={none} />
        <ChordPop target={target} s={s} some={some} />
        <Pop label="Arpeggiate">
          <ArpFields arp={s.arp} onChange={(change) => set({ arp: { ...s.arp, ...change } })} />
          <Button disabled={none} onClick={() => arpeggiateNotes(target)}>Arpeggiate {some ? 'chosen notes' : 'all notes'}</Button>
        </Pop>
        <ScalePop s={s} />
        <Switch
          label="Loop" checked={target.clip.loopLength > 0}
          onChange={(on) => edit(on ? 'Loop clip' : 'Stop looping clip', (p) => mapRegions(p, new Set([target.clip.id]), (r) => setLoop(r, on, next)))}
        />
        {phone && (
          <Pop label="List view">{(close) => (
            <>
              <div className="phone-heading"><h3>Notes</h3><Button onClick={close}>Done</Button></div>
              {none && <p>No notes yet.</p>}
              {target.clip.notes.map((note, i) => (
                <Button key={i} aria-pressed={chosen.has(note)} onClick={() => choose([note])}>{describe(note)}</Button>
              ))}
            </>
          )}</Pop>
        )}
        <span className="dock-push" />
        {first && (
          <NumberField
            label="Velocity" width={58} unit="%" min={1} max={100} digits={0} value={first.velocity * 100}
            onChange={(v) => setVelocity(target, v / 100)} onDone={onDone} hideLabel
          />
        )}
        <span className="dim dock-said" aria-hidden="true">{said}</span>
        <IconButton icon="group" label="Show only rows with notes" on={s.fold} onClick={() => set({ fold: !s.fold })} />
        <IconButton icon="mixer" label="Velocities" shortcut="V" on={velocityLane} onClick={() => view.setState({ velocityLane: !velocityLane })} />
        <IconButton icon="zoomOut" label="Zoom out" shortcut="Ctrl+−" onClick={() => zoomRoll(0.8)} />
        <IconButton icon="zoomIn" label="Zoom in" shortcut="Ctrl++" onClick={() => zoomRoll(1.25)} />
      </MoreTools>
    </div>
  );
}

function EditPop({ target, s, none }: { target: RollTarget; s: RollState; none: boolean }) {
  return (
    <Pop label="Change">
      <h3>Transpose</h3>
      <div className="dock-row">
        {([[-12, 'Octave down'], [-1, 'Down'], [1, 'Up'], [12, 'Octave up']] as const).map(([by, name]) => (
          <Button key={by} disabled={none} onClick={() => transposeNotes(target, by)}>{name}</Button>
        ))}
      </div>
      <h3>Length</h3>
      <Button disabled={none} title="Stretch each note to meet the next" onClick={() => legatoNotes(target)}>Legato</Button>
      <h3>Humanize</h3>
      <div className="dock-row">
        <Amount
          label="Timing" value={s.humanize.time} max={0.05} initial={0.01} format={(v) => `${Math.round(v * 1000)} ms`}
          onChange={(time) => set({ humanize: { ...s.humanize, time } })}
        />
        <Amount label="Velocity" value={s.humanize.velocity} max={0.5} initial={0.1} onChange={(velocity) => set({ humanize: { ...s.humanize, velocity } })} />
        <Button disabled={none} onClick={() => humanizeNotes(target)}>Humanize</Button>
      </div>
      <h3>Randomise velocity</h3>
      <div className="dock-row">
        <Amount label="Amount" value={s.randomize} initial={0.2} onChange={(randomize) => set({ randomize })} />
        <Button disabled={none} onClick={() => randomizeNotes(target)}>Randomise</Button>
      </div>
    </Pop>
  );
}

function ChordPop({ target, s, some }: { target: RollTarget; s: RollState; some: boolean }) {
  const songKey = keyName(useStudio((st) => st.project.key) ?? '');
  const key = parseKey(songKey);
  const inKey = key ? diatonicChords(key.tonic, scaleById(key.scale)) : [];
  const stamps = [
    { value: 'off', label: 'Off' }, ...(key ? [{ value: 'key', label: `In the key of ${songKey}` }] : []),
    ...CHORDS.map((c) => ({ value: c.id as string, label: c.name })),
  ];
  return (
    <Pop label="Chords" on={s.chord !== 'off'}>
      <Select label="Add a chord with each new note" value={s.chord} options={stamps} onChange={(chord) => set({ chord })} />
      <h3>Build on the chosen notes</h3>
      <div className="dock-wrap">
        {CHORDS.map((c) => <Button key={c.id} disabled={!some} title={c.name} onClick={() => chordOnNotes(target, c.id)}>{c.id}</Button>)}
      </div>
      <h3>{key ? `Chords in ${songKey}, added at the playhead` : 'Set the song’s key to see its chords here'}</h3>
      {inKey.length > 0 && (
        <div className="dock-wrap">
          {inKey.map((c) => <Button key={c.name} onClick={() => insertChord(target, c.root, c.steps)}>{c.name}</Button>)}
        </div>
      )}
    </Pop>
  );
}

function ScalePop({ s }: { s: RollState }) {
  const project = useStudio((st) => st.project);
  const active = activeScale(s, project);
  const names = tonics(s.scale === 'key' ? parseKey(project.key)?.scale ?? null : s.scale);
  return (
    <Pop label="Scale" on={s.lock || (s.scaleRows && !!active)}>
      <Select
        label="Highlight" value={s.scale}
        options={[
          { value: 'key', label: project.key ? `The song's key, ${keyName(project.key)}` : "The song's key (not set)" }, { value: 'off', label: 'Nothing' },
          ...SCALES.map((x) => ({ value: x.id as string, label: x.name })),
        ]}
        onChange={(scale) => set({ scale })}
      />
      <Select
        label="Root" value={s.tonic === null ? 'key' : String(s.tonic)} disabled={s.scale === 'off'}
        options={[{ value: 'key', label: "Same as the song's key" }, ...names.map((label, i) => ({ value: String(i), label }))]}
        onChange={(v) => set({ tonic: v === 'key' ? null : Number(v) })}
      />
      <Switch label="Lock to scale" checked={s.lock} disabled={!active} onChange={(lock) => set({ lock })} />
      <p className="dim">New and moved notes stay in the scale.</p>
      <Switch label="Only show the scale's rows" checked={s.scaleRows} disabled={!active} onChange={setScaleRows} />
      <p className="dim">Notes outside the scale keep their own row.</p>
    </Pop>
  );
}
