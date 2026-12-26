/** The column beside the timeline: one head per track, one bar per group. Scrolls with the clips. */
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import { isFarOff } from '../engine/match.ts';
import { defaultInstrumentParams } from '../instruments/registry.ts';
import { sampler } from '../instruments/sampler.ts';
import type { Id, Track, TrackKind } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { fitsTempo, isFrozen, moveTrack, playsClips, setPlayback } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import {
  changeTrack, copyTrack, createDrums, createGroup, createTrack, deleteTrack, edit, endGesture, gestureBase, run, setPan, setVolume, song, toggleAutomationArm, toggleMute, toggleSolo,
} from './actions.ts';
import { exportTrackMidi } from './clip-work.ts';
import { colorItems } from './colors.ts';
import { radioArrow } from './buttons.tsx';
import { Fader, IconButton, Knob, Menu, type MenuItem, Meter, openMenu, Select, Tooltip } from './controls.tsx';
import { InputDialog, openInputMenu } from './dialogs/InputDialog.tsx';
import { ExportDialog } from './dialogs/ExportDialog.tsx';
import { KeyboardDialog, openKeyboardMenu } from './dialogs/KeyboardDialog.tsx';
import { askText, showDialog } from './dialogs/ask.tsx';
import { askStems, openReport } from './dialogs/ImportDialogs.tsx';
import { type Chain, toEffect } from './dock/chain.ts';
import { showBus } from './dock/fxBus.ts';
import { bassRig, guitarRig, presetOf } from './dock/presets.ts';
import { useUserPresets } from './dock/userPresets.ts';
import { dropTrack, groupVolume, setGroup, setGroupVolume, ungroup, updateGroup } from './edits.ts';
import { useEscape } from './escape.ts';
import { chooseFiles, takeFiles } from './files.ts';
import { formatDb, formatPan, plural } from './format.ts';
import { aboutFreezing, canFreeze, freezeTrack, unfreezeTrack } from './freeze.ts';
import type { IconName } from './icons.tsx';
import { Icon } from './icons.tsx';
import { inputLevel } from './inputs.ts';
import { lanesOf, shownLane } from './lanes.ts';
import { useLongPress } from './long-press.ts';
import { useMeasured } from './match-watch.ts';
import { Others } from './online/Others.tsx';
import { keyboardLabel } from './keyboards.ts';
import { arm, useInput } from './recording.ts';
import { player, showDock, useView } from './session.ts';
import type { Row, TrackRow } from './timeline/layout.ts';
import { rowsHeight } from './timeline/layout.ts';
import { TakeHeads } from './timeline/TakeLanes.tsx';
import { useRows } from './timeline/Timeline.tsx';
import { showLooper } from './looper/state.ts';
import { showSounds } from './sounds/state.ts';
import { scrollAlong, toggleFold } from './view.ts';
import './heads.css';

export const KIND_ICON: Record<TrackKind, IconName> = { audio: 'mic', instrument: 'keys', drums: 'drums' };
/** Also from the bus whose effects the dock shows, when the track was chosen all along. */
export function chooseTrack(id: Id): void {
  if (useStudio.getState().selection.trackId === id) showBus(null); else useStudio.getState().selectTrack(id);
}

/** What a track plays, and what comes in while it is armed. */
export function levelOf(id: Id, listening: boolean): { peak: number; rms: number } {
  const out = player.level(id);
  if (!listening) return out;
  const into = inputLevel(id);
  return { peak: Math.max(out.peak, into.peak), rms: Math.max(out.rms, into.rms) };
}

/** To record on, with its input beside the panel that opens. A phone opens its sheet, where its input and volume are. */
function addAudio(name?: string, rig?: Chain): void {
  createTrack('audio', name, rig && { effects: rig.effects.map(toEffect), fxMix: rig.fxMix });
  if (useView.getState().size === 'phone') showDock('track'); else showDock(rig ? 'effects' : 'sound');
}

/** Everything the New track dialog offers. */
export const addTrackMenu = (): { label: string; icon: IconName; about: string; run(): void }[] => [
  { label: 'Voice or audio', icon: 'mic', about: 'Record with a microphone', run: () => addAudio() },
  { label: 'Drum machine', icon: 'drums', about: 'Start with a ready-made pattern or an empty one', run: () => { createDrums(); showDock('clip'); } },
  { label: 'Guitar', icon: 'effects', about: 'Plug in: an amp and a cabinet are ready', run: () => addAudio('Guitar', guitarRig) },
  { label: 'Instrument', icon: 'keys', about: 'Play or draw notes for piano, synths, strings and more', run: () => { createTrack('instrument'); showDock('sound'); } },
  { label: 'Sampler', icon: 'wave', about: 'Play your own sounds on 16 pads', run: () => { createDrums('Sampler', { id: 'sampler', params: defaultInstrumentParams(sampler), pads: [] }); showDock('sound'); } },
  { label: 'Bass', icon: 'effects', about: 'Plug in: a bass amp and cabinet are ready', run: () => addAudio('Bass', bassRig) },
  { label: 'Import a file', icon: 'folder', about: 'Audio, video, MIDI or a whole song', run: () => void chooseFiles().then((files) => takeFiles(files, askStems, openReport)) },
  // What is chosen there makes its own track.
  { label: 'Sounds', icon: 'note', about: 'Begin with a ready-made loop or a single sound', run: showSounds },
  { label: 'Looper', icon: 'loop', about: 'Start and stop loops in time, and record what you play', run: showLooper },
];

/** A name that turns into a field on double-click. */
function Name({ value, label, onChange }: { value: string; label: string; onChange(name: string): void }) {
  const [editing, setEditing] = useState(false);
  if (!editing) return <span className="head-name" title={value} onDoubleClick={() => setEditing(true)}>{value}</span>;
  const done = (text: string) => { setEditing(false); if (text.trim() && text !== value) onChange(text.trim()); };
  return (
    <input
      className="ctl-input head-name" aria-label={label} defaultValue={value} autoFocus onFocus={(e) => e.target.select()}
      onBlur={(e) => done(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); } }}
    />
  );
}

/** M and S: letters every musician knows, with names for everyone else. */
export function LetterButton({ letter, label, on, onClick, midi, shortcut }: { letter: string; label: string; on: boolean; onClick(): void; midi?: string; shortcut?: string }) {
  return (
    <Tooltip text={label} shortcut={shortcut}>
      <button type="button" className={`head-letter${on ? ' on' : ''}`} data-midi={midi} aria-label={label} aria-pressed={on} onClick={onClick}>{letter}</button>
    </Tooltip>
  );
}

export function trackMenu(t: Track): MenuItem[] {
  const { groups, tracks } = song();
  const index = tracks.findIndex((x) => x.id === t.id);
  return [
    { label: 'Rename', icon: 'pencil', run: () => askText({ title: 'Rename track', label: 'Name', value: t.name, action: 'Rename', done: (name) => changeTrack('Rename track', t.id, { name }) }) },
    { label: 'Duplicate', icon: 'copy', shortcut: 'Shift+D', run: () => copyTrack(t.id) },
    { label: 'Move up', disabled: index <= 0, run: () => edit('Move track', (p) => moveTrack(p, t.id, index - 1)) },
    { label: 'Move down', disabled: index < 0 || index >= tracks.length - 1, run: () => edit('Move track', (p) => moveTrack(p, t.id, index + 1)) },
    { label: 'Delete', icon: 'trash', shortcut: 'Shift+Delete', run: () => deleteTrack(t.id) },
    { label: 'Export this track', icon: 'send', disabled: !t.regions.length && !t.exact, run: () => showDialog(<ExportDialog trackId={t.id} />) },
    isFrozen(t) ? { label: 'Unfreeze', icon: 'snowflake', run: () => unfreezeTrack(t.id) } : {
      label: 'Freeze', icon: 'snowflake', about: aboutFreezing(t),
      disabled: !canFreeze(t), run: () => run(freezeTrack(t.id)),
    },
    { label: 'Arm automation', icon: 'automation', shortcut: 'Shift+A', run: () => toggleAutomationArm(t.id) },
    ...(t.kind === 'audio' ? [{ label: 'Recording input', icon: 'mic' as const, run: () => showDialog(<InputDialog trackId={t.id} />) }]
      : [{ label: `Keyboard: ${keyboardLabel(t.id)}`, icon: 'keys' as const, run: () => showDialog(<KeyboardDialog trackId={t.id} />) },
        { label: 'Export MIDI', icon: 'send' as const, disabled: !t.regions.some((r) => r.type === 'midi' && !r.muted && r.notes.length), run: () => exportTrackMidi(t) }]),
    'line', { heading: 'Group' },
    ...groups.map((g): MenuItem => ({ label: g.name, checked: t.groupId === g.id, run: () => edit('Group track', (p) => setGroup(p, t.id, t.groupId === g.id ? null : g.id)) })),
    { label: 'New group', icon: 'group', run: () => createGroup(t.id) },
    'line', { heading: 'Colour' },
    ...colorItems(t.color, (color) => changeTrack('Change colour', t.id, { color })),
  ];
}

export const FAR_OFF = 'Our version of this track is far off from BandLab\'s';
export function PlaybackSwitch({ track }: { track: Track }) {
  const fits = useStudio((s) => fitsTempo(track, s.project.bpm));
  const id = useId();
  // What is known about the track comes while it is on screen.
  useMeasured();
  if (isFrozen(track)) return <IconButton small icon="snowflake" label={`Unfreeze ${track.name}`} onClick={() => unfreezeTrack(track.id)} />;
  if (!track.exact) return null;
  const set = (playback: Track['playback']) => { if (playback !== track.playback) edit(playback === 'exact' ? 'Play Exact' : 'Play Editable', (p) => setPlayback(p, track.id, playback)); };
  const options = [
    ['exact', 'Exact', fits && playsClips(track) ? 'No effects are on, so the track plays its own clips. BandLab\'s sound comes back when you turn them on again' : fits ? `BandLab\'s own sound${track.exact.made ? '. Only what isn\'t in it plays with OpenLabanda.Studio\'s effects' : ' of this track'}` : 'BandLab\'s own sound only fits the tempo the song had'],
    ['editable', 'Editable', `All of your clips with OpenLabanda.Studio\'s effects${isFarOff(track) ? `. ${FAR_OFF}` : ''}`],
  ] as const;
  return (
    <div className="head-switch" role="radiogroup" aria-label={`How ${track.name} plays`} onKeyDown={(e) => radioArrow(e, (i) => set(options[i]![0]))}>
      {options.map(([value, text, tip]) => (
        <Tooltip key={value} text={tip}>
          <button type="button" role="radio" aria-checked={track.playback === value} tabIndex={track.playback === value || !fits ? 0 : -1} aria-describedby={`${id}${value}`} disabled={value === 'exact' && !fits} onClick={() => set(value)}>
            {value === 'exact' && <Icon name="lock" size={11} />}{text}
          </button>
        </Tooltip>
      ))}
      {/* The tooltip only exists while it is shown. */}
      {options.map(([value, , tip]) => <span key={value} id={`${id}${value}`} hidden>{tip}</span>)}
    </div>
  );
}

type Place = { y: number; beforeId: Id | null; groupId: Id | null };
interface Dragging { place(clientY: number): Place; show(place: Place | null): void }

function Grip({ id, dragging }: { id: Id; dragging: Dragging }) {
  const drag = useRef<{ from: number; moved: boolean } | null>(null);
  const drop = () => {
    const was = drag.current;
    drag.current = null;
    dragging.show(null);
    return was;
  };
  useEscape(() => !!drag.current && !!drop());
  return (
    <span
      className="head-grip" title="Drag to reorder"
      onPointerDown={(e: PointerEvent<HTMLElement>) => { if (e.button === 0) { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { from: e.clientY, moved: false }; } }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.moved ||= Math.abs(e.clientY - d.from) >= 4;
        if (d.moved) dragging.show(dragging.place(e.clientY));
      }}
      onPointerUp={(e) => {
        if (!drop()?.moved) return;
        const to = dragging.place(e.clientY);
        edit('Move track', (p) => dropTrack(p, id, to.beforeId, to.groupId));
      }}
      onPointerCancel={drop}
    >
      <Icon name="grip" size={12} />
    </span>
  );
}

/** What the track's sound goes through: the preset's name while it is one, or how many effects there are. Opens them. */
function EffectsButton({ track: t }: { track: Track }) {
  const mine = useUserPresets((s) => s.presets);
  const preset = useMemo(() => (t.effects.length ? presetOf(t.effects, mine) : undefined), [t.effects, mine]);
  const text = t.effects.length ? preset ?? plural(t.effects.length, 'effect') : '+ FX';
  return (
    <Tooltip text={t.effects.length ? 'Open the effects' : 'Add effects'}>
      <button type="button" className={`head-fx${t.effects.length ? ' on' : ''}`} aria-label={t.effects.length ? `Effects of ${t.name}: ${text}` : `Add effects (FX) to ${t.name}`} onClick={() => { chooseTrack(t.id); showDock('effects'); }}>{text}</button>
    </Tooltip>
  );
}

/** Dragging a clip changes the song many times a second; only heads whose own track changed draw again. */
const same = (a: { row: TrackRow }, b: { row: TrackRow }) => (
  a.row.track === b.row.track && a.row.height === b.row.height && a.row.clipHeight === b.row.clipHeight && a.row.inGroup === b.row.inGroup && a.row.takes === b.row.takes && a.row.index === b.row.index
);

const TrackHead = memo(({ row, dragging }: { row: TrackRow; dragging: Dragging }) => {
  const t = row.track;
  const selected = useStudio((s) => s.selection.trackId === t.id);
  const armed = useInput((s) => s.armed.includes(t.id));
  const press = useLongPress(() => void arm(t, true), (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    // The menu key has no place of its own.
    const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left, y: box.bottom + 4 };
    if (t.kind === 'audio') void openInputMenu(at, t); else void openKeyboardMenu(at, t);
  });
  const automation = useView((s) => s.automation);
  const writes = useView((s) => s.armedAutomation.has(t.id));
  // With a lane in charge, the fader would move without being heard.
  const led = (key: string) => !!t.automation[key]?.length && !writes;
  const folded = useView((s) => s.folded.has(t.id));
  // Tracks that were made lower show one line as well.
  const small = row.clipHeight < 60;
  const armButton = <IconButton small icon="record" rec data-midi={`track/${t.id}/arm`} label={armed ? 'Disarm recording' : 'Arm for recording'} on={armed} onClick={(e) => void arm(t, e.ctrlKey || e.metaKey || undefined)} {...press} />;
  return (
    <div
      className={`head${selected ? ' selected' : ''}${row.inGroup ? ' in-group' : ''}${small ? ' small' : ''}`} role="group" aria-label={t.name} data-head={t.id}
      style={{ height: row.height, '--track': t.color } as CSSProperties} onPointerDown={() => chooseTrack(t.id)}
      onContextMenu={(e) => { e.preventDefault(); openMenu({ x: e.clientX, y: e.clientY }, trackMenu(t), t.name); }}
    >
      <div className="head-side"><Grip id={t.id} dragging={dragging} /></div>
      <div className="head-main" style={{ height: row.clipHeight }}>
        <div className="head-row">
          <Icon name={KIND_ICON[t.kind]} className="head-kind" />
          <span className="head-number num" aria-hidden="true">{String(row.index + 1).padStart(2, '0')}</span>
          <Name value={t.name} label="Track name" onChange={(name) => changeTrack('Rename track', t.id, { name })} />
          {small && armed && armButton}
          <Tooltip text="More"><Menu label={`More for ${t.name}`} items={() => trackMenu(t)} className="ctl-icon small"><Icon name="more" /></Menu></Tooltip>
          <LetterButton letter="M" label="Mute" shortcut="Shift+M" midi={`track/${t.id}/mute`} on={t.muted} onClick={() => toggleMute(t.id)} />
          <LetterButton letter="S" label="Solo" shortcut="Shift+S" midi={`track/${t.id}/solo`} on={t.solo} onClick={() => toggleSolo(t.id)} />
          <IconButton small icon={folded ? 'chevronRight' : 'chevron'} label={folded ? `Unfold ${t.name}` : `Fold ${t.name}`} aria-expanded={!folded} onClick={() => toggleFold(song().id, t.id)} />
        </div>
        {!small && (
          <>
            <div className="head-row">
              <EffectsButton track={t} />
              <PlaybackSwitch track={t} />
              <span className="head-gap" />
              {armButton}
            </div>
            <div className="head-row head-controls">
              <Fader
                midi={`track/${t.id}/volume`} label={`Volume of ${t.name}`} value={t.volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} showValue
                disabled={led(lane.volume)} onChange={(v) => setVolume(t.id, v)} onCommit={endGesture}
              />
              <Knob bare size={22} midi={`track/${t.id}/pan`} label={`Pan of ${t.name}`} value={t.pan} min={-1} max={1} defaultValue={0} format={formatPan} disabled={led(lane.pan)} onChange={(v) => setPan(t.id, v)} onCommit={endGesture} />
            </div>
          </>
        )}
        <Meter read={() => levelOf(t.id, armed && t.kind === 'audio')} label={`Level of ${t.name}`} />
      </div>
      {automation && <LaneChooser track={t} />}
      {row.takes > 0 && <TakeHeads row={row} />}
    </div>
  );
}, same);

function LaneChooser({ track }: { track: Track }) {
  const chosen = useView((s) => s.automationLane);
  const p = useStudio((s) => s.project);
  const info = shownLane(p, track, chosen);
  const armed = useView((s) => s.armedAutomation.has(track.id));
  return (
    <div className="head-lane">
      <Select
        hideLabel label={`Automation of ${track.name}`} value={info.key}
        options={lanesOf(p, track).map((l) => ({ value: l.key, label: `${track.automation[l.key]?.length ? '• ' : ''}${l.label}` }))}
        onChange={(key) => useView.setState((s) => ({ automationLane: { ...s.automationLane, [track.id]: key } }))}
      />
      <IconButton small icon="automation" label={armed ? 'Stop writing automation' : 'Write moves as automation while playing'} on={armed} onClick={() => toggleAutomationArm(track.id)} />
    </div>
  );
}

export function GroupHead({ row }: { row: Extract<Row, { type: 'group' }> }) {
  const { group, tracks } = row;
  const muted = tracks.every((t) => t.muted);
  const solo = tracks.every((t) => t.solo);
  const key = `group ${group.id}`;
  const all = (label: string, change: Partial<Track>) => edit(label, (p) => ({ ...p, tracks: p.tracks.map((t) => (t.groupId === group.id ? { ...t, ...change } : t)) }));
  const change = (label: string, to: Parameters<typeof updateGroup>[2]) => edit(label, (p) => updateGroup(p, group.id, to));
  const items = (): MenuItem[] => [
    { label: 'Rename', icon: 'pencil', run: () => askText({ title: 'Rename group', label: 'Name', value: group.name, action: 'Rename', done: (name) => change('Rename group', { name }) }) },
    { label: 'Ungroup', icon: 'group', run: () => edit('Ungroup tracks', (p) => ungroup(p, group.id)) },
    'line', { heading: 'Colour' }, ...colorItems(group.color, (color) => change('Change colour', { color })),
  ];
  return (
    <div className="head group" role="group" aria-label={`Group ${group.name}`} style={{ height: row.height }} onContextMenu={(e) => { e.preventDefault(); openMenu({ x: e.clientX, y: e.clientY }, items(), group.name); }}>
      <div className="head-color" style={{ background: group.color }} />
      <IconButton small icon={group.collapsed ? 'chevronRight' : 'chevron'} label={group.collapsed ? 'Show tracks' : 'Hide tracks'} aria-expanded={!group.collapsed} onClick={() => change(group.collapsed ? 'Show group' : 'Hide group', { collapsed: !group.collapsed })} />
      <Name value={group.name} label="Group name" onChange={(name) => change('Rename group', { name })} />
      <LetterButton letter="M" label="Mute group" on={muted} onClick={() => all(muted ? 'Unmute group' : 'Mute group', { muted: !muted })} />
      <LetterButton letter="S" label="Solo group" on={solo} onClick={() => all(solo ? 'Unsolo group' : 'Solo group', { solo: !solo })} />
      <Fader
        label={`Volume of group ${group.name}`} value={groupVolume(tracks)} min={0} max={2} defaultValue={1} curve="gain" format={formatDb}
        onChange={(v) => edit('Change group volume', (p) => setGroupVolume(p, group.id, gestureBase(key).tracks.filter((t) => t.groupId === group.id), v), key)}
        onCommit={endGesture}
      />
      <Menu label={`More for group ${group.name}`} items={items} className="ctl-icon small"><Icon name="more" /></Menu>
    </div>
  );
}

export function TrackHeads() {
  const rows = useRows();
  const scrollY = useView((s) => s.scrollY);
  const list = useRef<HTMLDivElement>(null);
  const [drop, setDrop] = useState<Place | null>(null);

  useEffect(() => {
    const el = list.current!;
    const onWheel = (e: WheelEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey) return;
      const v = useView.getState();
      const most = Math.max(0, rowsHeight(rows) + 120 - v.height);
      useView.setState({ scrollY: Math.max(0, Math.min(most, v.scrollY + e.deltaY * (e.deltaMode === 1 ? 33 : 1))) });
    };
    el.addEventListener('wheel', onWheel, { passive: true });
    return () => el.removeEventListener('wheel', onWheel);
  }, [rows]);

  const latest = useRef(rows);
  latest.current = rows;
  const place = useCallback((clientY: number): Place => {
    const all = latest.current;
    const y = clientY - list.current!.getBoundingClientRect().top + useView.getState().scrollY;
    const tracks = all.filter((r) => r.type === 'track');
    const next = tracks.find((r) => y < r.y + r.height / 2);
    const before = next && tracks[tracks.indexOf(next) - 1];
    // Between two tracks of a group it joins the group; at a group's edge it stays outside.
    const groupId = next?.inGroup && before?.track.groupId === next.track.groupId ? next.track.groupId : null;
    return { y: next ? next.y : rowsHeight(all), beforeId: next?.track.id ?? null, groupId };
  }, []);
  const dragging = useRef<Dragging>({ place, show: setDrop }).current;
  return (
    <div className="heads" ref={list} onScroll={scrollAlong} role="region" aria-label="Tracks">
      <div className="heads-list" style={{ transform: `translateY(${-scrollY}px)` }}>
        {rows.map((row) => (row.type === 'group' ? <GroupHead key={row.group.id} row={row} /> : <TrackHead key={row.track.id} row={row} dragging={dragging} />))}
        <Others heads />
        {drop && <div className="heads-drop" style={{ top: drop.y - 1 }} />}
      </div>
    </div>
  );
}
