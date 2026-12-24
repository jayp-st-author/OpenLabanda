/** Song, transport, tempo, history, master and Export. */
import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStudio } from '../model/store.ts';
import { changeTempo, createMarker, edit, endGesture, redo, run, song, toggleLoop, undo } from './actions.ts';
import { Button, Fader, IconButton, Menu, type MenuItem, Meter, NumberField, openMenu, Select, Switch } from './controls.tsx';
import { askText, showDialog } from './dialogs/ask.tsx';
import { ExportDialog } from './dialogs/ExportDialog.tsx';
import { openReport } from './dialogs/ImportDialogs.tsx';
import { ShortcutsDialog } from './dialogs/ShortcutsDialog.tsx';
import { VersionsDialog } from './dialogs/VersionsDialog.tsx';
import { Pop } from './dock/shared.tsx';
import { keyOptions } from './dock/music.ts';
import { TunerButton } from './dock/Tuner.tsx';
import { chooseFiles } from './files.ts';
import { formatBars, formatDb, formatTime } from './format.ts';
import { SNAP_DIVISIONS, tapTempo } from './grid.ts';
import { Icon, Mark } from './icons.tsx';
import { showKeys } from './keys.ts';
import { MixIndicator } from './live-mix.tsx';
import { toggleTyping } from './midi-input.ts';
import { TIME_SIGNATURES, withCurrent } from './music.ts';
import { toggleRecording } from './recording.ts';
import { onFrame, player, transport, useTransportState, useView } from './session.ts';
import { playOrStop, toStart } from './shortcuts.ts';
import { closeSong, duplicateSong, keepVersion, saveBundle, saveNow, useApp } from './song.ts';
import { addTrackMenu } from './TrackHeads.tsx';
import { zoomTo } from './view.ts';
import './topbar.css';

export const renameSong = (): void => askText({
  title: 'Rename song', label: 'Name', value: song().name, action: 'Rename', done: (name) => edit('Rename song', (p) => ({ ...p, name })),
});

function songMenu(openFiles: (files: File[]) => void): MenuItem[] {
  return [
    { label: 'Rename', icon: 'pencil', run: renameSong },
    { label: 'Save version', shortcut: showKeys('Ctrl+Shift+S'), run: () => askText({ title: 'Save version', label: 'What is this version?', value: new Date().toLocaleString(), action: 'Save version', done: (label) => run(keepVersion(label)) }) },
    { label: 'Version history', icon: 'history', run: () => showDialog(<VersionsDialog />) },
    { label: 'Duplicate', icon: 'copy', run: () => run(duplicateSong()) },
    'line',
    { label: 'Add files', icon: 'folder', run: () => void chooseFiles().then(openFiles) },
    { label: 'Add marker at playhead', icon: 'marker', run: () => { createMarker(); } },
    ...(song().origin ? [{ label: 'Import report', icon: 'info' as const, run: openReport }] : []),
    { label: 'Export project file', icon: 'file', run: () => run(saveBundle()) },
    { label: 'Keyboard shortcuts', icon: 'keys', shortcut: showKeys('Ctrl+/'), run: () => showDialog(<ShortcutsDialog />) },
    'line',
    { label: 'Close song', run: () => run(closeSong()) },
  ];
}

const SAVE_TEXT = { saved: 'Saved', waiting: 'Saving', saving: 'Saving', failed: 'Not saved' };

function SongTitle({ openFiles }: { openFiles(files: File[]): void }) {
  const name = useStudio((s) => s.project.name);
  const save = useApp((s) => s.save);
  const loading = useTransportState((s) => s.loading);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) { setSlow(false); return undefined; }
    const timer = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(timer);
  }, [loading]);
  return (
    <div className="bar-song">
      <Mark size={24} busy={slow} />
      <Menu label={`Song menu, ${name}`} items={() => songMenu(openFiles)} className="bar-name"><span>{name}</span><Icon name="chevron" size={12} /></Menu>
      {save === 'failed'
        ? <button type="button" className="bar-save failed" onClick={() => void saveNow()}>Not saved. Try again</button>
        : <span className="bar-save" role="status">{slow ? 'Loading sounds' : SAVE_TEXT[save]}</span>}
    </div>
  );
}

function Position() {
  const as = useView((s) => s.positionAs);
  const main = useRef<HTMLSpanElement>(null);
  const second = useRef<HTMLSpanElement>(null);
  useEffect(() => onFrame(() => {
    const at = transport.position();
    const texts = [formatBars(at, song()), formatTime(at)];
    if (as === 'time') texts.reverse();
    if (main.current!.textContent !== texts[0]) main.current!.textContent = texts[0]!;
    if (second.current!.textContent !== texts[1]) second.current!.textContent = texts[1]!;
  }), [as]);
  return (
    <button type="button" className="bar-position num" aria-label={as === 'bars' ? 'Position in bars and beats. Show time first' : 'Position in time. Show bars first'} onClick={() => useView.setState({ positionAs: as === 'bars' ? 'time' : 'bars' })}>
      <span ref={main} /><span ref={second} className="dim" />
    </button>
  );
}

function Transport() {
  const { playing, recording, padTake } = useTransportState();
  const loop = useStudio((s) => s.project.loop.enabled);
  return (
    <div className="bar-group">
      <IconButton icon="toStart" label="Go to start" shortcut="Enter" onClick={toStart} />
      <IconButton icon={playing ? 'stop' : 'play'} label={playing ? 'Stop' : 'Play'} shortcut="Space" className={`bar-play${playing ? ' on' : ''}`} onClick={playOrStop} />
      <IconButton icon="record" rec on={recording || !!padTake} label={padTake ? 'Finish pad recording' : recording ? 'Stop recording' : 'Record'} shortcut="R" className="bar-record" onClick={() => run(toggleRecording())} />
      <IconButton icon="loop" on={loop} label={loop ? 'Loop off' : 'Loop on'} shortcut="C" onClick={toggleLoop} />
    </div>
  );
}

function TempoField() {
  const bpm = useStudio((s) => s.project.bpm);
  return <NumberField hideLabel label="Tempo" value={bpm} min={20} max={400} width={54} onChange={(v) => { changeTempo(v); endGesture(); }} />;
}

function TapAndKey() {
  const signature = useStudio((s) => s.project.timeSignature.join('/'));
  const key = useStudio((s) => s.project.key ?? '');
  const taps = useRef<number[]>([]);
  const tap = () => {
    taps.current = [...taps.current.slice(-8), performance.now()];
    const next = tapTempo(taps.current);
    if (next) changeTempo(Math.min(400, Math.max(20, next)));
  };
  return (
    <>
      <Button className="bar-tap" aria-label="Tap the tempo" onClick={tap}>Tap</Button>
      <Select hideLabel label="Time signature" value={signature} options={withCurrent(TIME_SIGNATURES, signature).map((value) => ({ value, label: value }))} onChange={(v) => edit('Change time signature', (p) => ({ ...p, timeSignature: v.split('/').map(Number) as [number, number] }))} />
      <Select hideLabel label="Key" value={key} options={[{ value: '', label: 'Key' }, ...keyOptions(key)]} onChange={(v) => edit('Change key', (p) => ({ ...p, key: v || null }))} />
    </>
  );
}

const COUNT_IN = 'Count in one bar before recording';
const STRETCH = 'Stretch audio clips when the tempo changes';

function Tempo({ wide }: { wide: boolean }) {
  const metronome = useTransportState((s) => s.metronome);
  const options = (): MenuItem[] => {
    const { countIn } = useTransportState.getState();
    const { stretchWithTempo } = useView.getState();
    return [
      { label: COUNT_IN, checked: countIn, run: () => useTransportState.setState({ countIn: !countIn }) },
      { label: STRETCH, checked: stretchWithTempo, run: () => useView.setState({ stretchWithTempo: !stretchWithTempo }) },
    ];
  };
  return (
    <div className="bar-group">
      <TempoField />
      {wide && <TapAndKey />}
      <IconButton icon="metronome" on={metronome} label={metronome ? 'Metronome off' : 'Metronome on'} shortcut="M" onClick={() => transport.setMetronome(!metronome)} />
      {wide ? <Menu label="Metronome and tempo options" items={options} className="ctl-icon small"><Icon name="chevron" size={12} /></Menu> : <More />}
    </div>
  );
}

export function ClickSwitches() {
  const { metronome, countIn } = useTransportState(useShallow((s) => ({ metronome: s.metronome, countIn: s.countIn })));
  return (
    <>
      <Switch label="Metronome" checked={metronome} onChange={transport.setMetronome} />
      <Switch label={COUNT_IN} checked={countIn} onChange={(on) => useTransportState.setState({ countIn: on })} />
    </>
  );
}

/** What the bar has no room for: on small windows the finer points of the tempo, on phones also the master and the view. */
function More({ phone }: { phone?: boolean }) {
  const v = useView(useShallow(({ snapOn, follow, automation, stretchWithTempo }) => ({ snapOn, follow, automation, stretchWithTempo })));
  return (
    <Pop bare icon="more" label="More controls">
      <div className="more">
        <section className="more-master" aria-label="Master"><h3>Master volume</h3><MasterVolume showValue /></section>
        <section aria-label="Tempo">
          <h3>Tempo and key</h3>
          <div className="dock-row">{phone && <TempoField />}<TapAndKey /></div>
          <ClickSwitches />
          <Switch label={STRETCH} checked={v.stretchWithTempo} onChange={(stretchWithTempo) => useView.setState({ stretchWithTempo })} />
        </section>
        {phone && (
          <section aria-label="View">
            <h3>View</h3>
            <Switch label="Snap to grid" checked={v.snapOn} onChange={(snapOn) => useView.setState({ snapOn })} />
            <Switch label="Follow the playhead" checked={v.follow} onChange={(follow) => useView.setState({ follow })} />
            <Switch label="Automation" checked={v.automation} onChange={(automation) => useView.setState({ automation })} />
            <div className="dock-row">
              <Button icon="zoomOut" onClick={() => zoomTo(useView.getState().pps / 1.5)}>Zoom out</Button>
              <Button icon="zoomIn" onClick={() => zoomTo(useView.getState().pps * 1.5)}>Zoom in</Button>
            </div>
          </section>
        )}
      </div>
    </Pop>
  );
}

function History() {
  const last = useStudio((s) => s.past.at(-1)?.label);
  const next = useStudio((s) => s.future.at(-1)?.label);
  const recording = useTransportState((s) => s.recording);
  return (
    <div className="bar-group">
      <IconButton icon="undo" disabled={!last || recording} label={last ? `Undo: ${last}` : 'Nothing to undo'} shortcut={showKeys('Ctrl+Z')} onClick={undo} />
      <IconButton icon="redo" disabled={!next || recording} label={next ? `Redo: ${next}` : 'Nothing to redo'} shortcut={showKeys('Ctrl+Shift+Z')} onClick={redo} />
    </div>
  );
}

function MasterVolume({ showValue }: { showValue?: boolean }) {
  const volume = useStudio((s) => s.project.masterVolume);
  return (
    <>
      <Fader showValue={showValue} label="Master volume" value={volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} onChange={(masterVolume) => edit('Change master volume', (p) => ({ ...p, masterVolume }), 'master')} onCommit={endGesture} />
      <Meter read={() => player.level('master')} label="Master level" />
    </>
  );
}
const Master = () => <div className="bar-master"><MasterVolume /><MixIndicator /></div>;
const openExport = () => showDialog(<ExportDialog />);

export function TopBar({ openFiles }: { openFiles(files: File[]): void }) {
  const size = useView((v) => v.size);
  if (size === 'phone') {
    return (
      <header className="bar">
        <SongTitle openFiles={openFiles} />
        <TunerButton />
        <MixIndicator />
        <History />
        <IconButton icon="send" label="Export" onClick={openExport} />
      </header>
    );
  }
  return (
    <header className="bar">
      <SongTitle openFiles={openFiles} />
      <Transport />
      <TunerButton />
      <Position />
      <Tempo wide={size === 'wide'} />
      <History />
      <Master />
      <Button primary onClick={openExport}>Export</Button>
    </header>
  );
}

/** On phones the transport is at the bottom, where the thumb is. */
export function TransportBar() {
  return <footer className="foot"><Transport /><Position /><More phone /></footer>;
}

/** Left of the ruler: adding tracks, and how the timeline behaves. */
export function TimelineTools() {
  const { snapOn, snap, automation, tool, follow, typingNotes } = useView(useShallow((v) => ({
    snapOn: v.snapOn, snap: v.snap, automation: v.automation, tool: v.tool, follow: v.follow, typingNotes: v.typingNotes,
  })));
  const snapMenu = (): MenuItem[] => [
    { label: 'Snap to grid', checked: snapOn, shortcut: 'G', run: () => useView.setState({ snapOn: !snapOn }) }, 'line',
    ...SNAP_DIVISIONS.map((d) => ({ label: d.label, checked: d.value === snap, run: () => useView.setState({ snap: d.value, snapOn: true }) })),
  ];
  return (
    <div className="tools">
      <Menu label="Add track" items={addTrackMenu} className="ctl-button tools-add"><Icon name="plus" /><span>Track</span></Menu>
      <IconButton small icon="magnet" on={snapOn} label={`Snap: ${snapOn ? SNAP_DIVISIONS.find((d) => d.value === snap)!.label : 'off'}`} shortcut="G" aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget, snapMenu(), 'Snap')} />
      <IconButton small icon="stretch" on={tool === 'stretch'} label="Stretch clips by their edges" onClick={() => useView.setState({ tool: tool === 'stretch' ? 'select' : 'stretch' })} />
      <IconButton small icon="automation" on={automation} label="Automation" shortcut="A" onClick={() => useView.setState({ automation: !automation })} />
      <IconButton small icon="follow" on={follow} label="Follow the playhead" onClick={() => useView.setState({ follow: !follow })} />
      <IconButton small icon="keys" on={typingNotes} label="Play notes with the letter keys" shortcut="K" onClick={toggleTyping} />
    </div>
  );
}
