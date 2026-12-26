/** Every track as a strip, then the buses, then the master. */
import { memo } from 'react';
import type { Bus, Id, Project, Track } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { newId, updateTrack } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { effectById } from '../effects/registry.ts';
import { AutoMixRow } from './automix/AutoMix.tsx';
import { edit, endGesture, setPan, setVolume, toggleMute, toggleSolo, writeAutomation } from './actions.ts';
import { Button, Fader, IconButton, Knob, Meter } from './controls.tsx';
import { askText } from './dialogs/ask.tsx';
import { showBus } from './dock/fxBus.ts';
import { formatDb, formatPan } from './format.ts';
import { Icon } from './icons.tsx';
import { MasteringButton } from './Mastering.tsx';
import { player, showDock, useView } from './session.ts';
import { KIND_ICON, LetterButton } from './TrackHeads.tsx';
import './mixer.css';

const setBus = (id: Id, change: Partial<Bus>) => (p: Project): Project => ({ ...p, buses: p.buses.map((b) => (b.id === id ? { ...b, ...change } : b)) });

function setSend(trackId: Id, busId: Id, level: number): void {
  const key = `send ${trackId} ${busId}`;
  writeAutomation(trackId, lane.send(busId), level, key);
  edit('Change send', (p) => updateTrack(p, trackId, (t) => ({ ...t, sends: [...t.sends.filter((s) => s.busId !== busId), ...(level > 0 ? [{ busId, level }] : [])] })), key);
}

const removeBus = (id: Id) => (p: Project): Project => ({
  ...p,
  buses: p.buses.filter((b) => b.id !== id),
  tracks: p.tracks.map((t) => {
    if (!t.sends.some((s) => s.busId === id) && !t.automation[lane.send(id)]) return t;
    const { [lane.send(id)]: _gone, ...automation } = t.automation;
    return { ...t, sends: t.sends.filter((s) => s.busId !== id), automation };
  }),
});

/** What is in a chain; opens it in the dock. */
function EffectList({ of, onOpen }: { of: Track | Bus; onOpen(): void }) {
  const names = of.effects.map((e) => `${effectById(e.type)?.name ?? 'Unavailable'}${e.bypass ? ', off' : ''}`).join('; ');
  return (
    <button type="button" className="strip-effects" aria-label={names ? `Effects of ${of.name}: ${names}` : `Add effects to ${of.name}`} onClick={() => { onOpen(); showDock('effects'); }}>
      {of.effects.map((e) => <span key={e.id} className={e.bypass ? 'off' : ''}>{effectById(e.type)?.name ?? 'Unavailable'}</span>)}
      {!of.effects.length && <span className="dim">Add effects</span>}
    </button>
  );
}

/** A track's volume with its meter, and its pan: in its strip, and beside its open panel. */
export function TrackLevel({ track: t }: { track: Track }) {
  const writes = useView((s) => s.armedAutomation.has(t.id));
  // With a lane in charge, the fader would move without being heard.
  const led = (key: string) => !!t.automation[key]?.length && !writes;
  return (
    <>
      <Knob bare size={30} midi={`track/${t.id}/pan`} label={`Pan of ${t.name}`} value={t.pan} min={-1} max={1} defaultValue={0} format={formatPan} disabled={led(lane.pan)} onChange={(v) => setPan(t.id, v)} onCommit={endGesture} />
      <div className="strip-level">
        <Fader vertical showValue midi={`track/${t.id}/volume`} label={`Volume of ${t.name}`} value={t.volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} disabled={led(lane.volume)} onChange={(v) => setVolume(t.id, v)} onCommit={endGesture} />
        <Meter vertical read={() => player.level(t.id)} label={`Level of ${t.name}`} />
      </div>
    </>
  );
}

const Strip = memo(({ track: t, buses }: { track: Track; buses: Bus[] }) => {
  const selected = useStudio((s) => s.selection.trackId === t.id);
  const writes = useView((s) => s.armedAutomation.has(t.id));
  const led = (key: string) => !!t.automation[key]?.length && !writes;
  return (
    <section className={`strip${selected ? ' selected' : ''}`} aria-label={t.name} onPointerDown={() => { if (selected) showBus(null); else useStudio.getState().selectTrack(t.id); }}>
      <div className="strip-color" style={{ background: t.color }} />
      <EffectList of={t} onOpen={() => useStudio.getState().selectTrack(t.id)} />
      {buses.length > 0 && (
        <div className="strip-sends">
          {buses.map((b) => (
            <Knob
              key={b.id} size={26} midi={`track/${t.id}/send/${b.id}`} label={b.name} value={t.sends.find((s) => s.busId === b.id)?.level ?? 0} min={0} max={2} defaultValue={0} curve="gain"
              format={formatDb} disabled={led(lane.send(b.id))} onChange={(v) => setSend(t.id, b.id, v)} onCommit={endGesture}
            />
          ))}
        </div>
      )}
      <TrackLevel track={t} />
      <div className="strip-buttons">
        <LetterButton letter="M" label="Mute" midi={`track/${t.id}/mute`} on={t.muted} onClick={() => toggleMute(t.id)} />
        <LetterButton letter="S" label="Solo" midi={`track/${t.id}/solo`} on={t.solo} onClick={() => toggleSolo(t.id)} />
      </div>
      <div className="strip-name" title={t.name}><Icon name={KIND_ICON[t.kind]} size={13} />{t.name}</div>
    </section>
  );
});

function BusStrip({ bus: b }: { bus: Bus }) {
  return (
    <section className="strip bus" aria-label={`Bus ${b.name}`}>
      <EffectList of={b} onOpen={() => showBus(b.id)} />
      <div className="strip-level">
        <Fader vertical showValue midi={`bus/${b.id}/return`} label={`Return level of ${b.name}`} value={b.returnLevel} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} onChange={(returnLevel) => edit('Change return level', setBus(b.id, { returnLevel }), `bus ${b.id}`)} onCommit={endGesture} />
      </div>
      <div className="strip-buttons">
        <IconButton small icon="pencil" label="Rename bus" onClick={() => askText({ title: 'Rename bus', label: 'Name', value: b.name, action: 'Rename', done: (name) => edit('Rename bus', setBus(b.id, { name })) })} />
        <IconButton small icon="trash" label="Delete bus" onClick={() => edit('Delete bus', removeBus(b.id))} />
      </div>
      <div className="strip-name" title={b.name}>{b.name}</div>
    </section>
  );
}

export function Mixer() {
  const project = useStudio((s) => s.project);
  const addBus = () => {
    const bus: Bus = { id: newId(), name: `Bus ${project.buses.length + 1}`, returnLevel: 1, effects: [] };
    edit('Add bus', (p) => ({ ...p, buses: [...p.buses, bus] }));
  };
  return (
    <div className="mixer">
      <div className="mixer-strips">
        {project.tracks.map((t) => <Strip key={t.id} track={t} buses={project.buses} />)}
        {!project.tracks.length && <p className="dim mixer-empty">Tracks appear here as strips once you add one.</p>}
        {project.buses.map((b) => <BusStrip key={b.id} bus={b} />)}
        <div className="mixer-add"><Button icon="plus" onClick={addBus}>Bus</Button></div>
      </div>
      <section className="strip master" aria-label="Master">
        <AutoMixRow />
        <MasteringButton />
        <div className="strip-level">
          <Fader vertical showValue midi="master" label="Master volume" value={project.masterVolume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} onChange={(masterVolume) => edit('Change master volume', (p) => ({ ...p, masterVolume }), 'master')} onCommit={endGesture} />
          <Meter vertical read={() => player.level('master')} label="Master level" />
        </div>
        <div className="strip-name">Master</div>
      </section>
    </div>
  );
}
