/** Song, transport, tempo, history, master and Export. */
import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { CLICK_SOUNDS, type ClickSound } from '../engine/clicks.ts';
import { useStudio } from '../model/store.ts';
import { changeTempo, createMarker, edit, endGesture, redo, run, song, toggleLoop, undo } from './actions.ts';
import { Button, Fader, IconButton, Menu, type MenuItem, Meter, NumberField, openMenu, Select, Switch, Tooltip } from './controls.tsx';
import { askText, showDialog } from './dialogs/ask.tsx';
import { ExportDialog } from './dialogs/ExportDialog.tsx';
import { MasterFilesDialog } from './dialogs/MasterFilesDialog.tsx';
import { openReport } from './dialogs/ImportDialogs.tsx';
import { changeKey } from './dialogs/KeyDialog.tsx';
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
import { heardMix, MixIndicator } from './live-mix.tsx';
import { afterRelease, useLongPress } from './long-press.ts';
import { setMetronome, useMetronome } from './metronome.ts';
import { toggleMapping, toggleTyping, useMapping } from './midi-input.ts';
import type { ProjectInfo } from '../storage/db.ts';
import { TIME_SIGNATURES, withCurrent } from './music.ts';
import { hasNewText, toggleNotes, useNotes } from './notes.ts';
import { AccountButton, ChatButton, Faces, hiddenItems, ShareButton, useLine } from './online/Account.tsx';
import { toggleRecording } from './recording.ts';
import { isLearning, useRestFailed, useRestProgress } from './rest-watch.ts';
import { db, onFrame, player, transport, useTransportState, useView } from './session.ts';
import { playOrStop, toStart } from './shortcuts.ts';
import { closeSong, duplicateSong, keepVersion, newSong, openSaved, saveBundle, saveNow, useApp } from './song.ts';
import { addTrackMenu } from './TrackHeads.tsx';
import { zoomTo } from './view.ts';
import './topbar.css';

export const renameSong = (): void => askText({
  title: 'Rename song', label: 'Name', value: song().name, action: 'Rename', done: (name) => edit('Rename song', (p) => ({ ...p, name })),
});

export const nameVersion = (): void => askText({
  title: 'Save version', label: 'What is this version?', value: new Date().toLocaleString(), action: 'Save version', done: (label) => run(keepVersion(label)),
});

/** Read ahead, because a menu can't wait for the storage. */
let recent: ProjectInfo[] = [];
function useRecent(): void {
  const id = useStudio((s) => s.project.id);
  useEffect(() => { db.list().then((all) => { recent = all.filter((s) => s.id !== id).slice(0, 5); }, console.error); }, [id]);
}

function songMenu(openFiles: (files: File[]) => void, exporting: boolean): MenuItem[] {
  return [
    { label: 'New song', icon: 'plus', run: () => run(newSong()) },
    { label: 'Open…', icon: 'folder', run: () => void chooseFiles('.olab,.zip', false).then(openFiles) },
    ...(recent.length ? [{ heading: 'Recent songs' }, ...recent.map((s) => ({ label: s.name, run: () => run(openSaved(s.id)) }))] : []),
    'line',
    { label: 'Rename', icon: 'pencil', run: renameSong },
    { label: 'Save version', shortcut: showKeys('Ctrl+Shift+S'), run: nameVersion },
    { label: 'Version history', icon: 'history', run: () => showDialog(<VersionsDialog />) },
    { label: 'Duplicate', icon: 'copy', run: () => run(duplicateSong()) },
    { label: 'Lyrics and notes', icon: 'file', shortcut: 'Shift+N', ...(hasNewText(song(), useNotes.getState().seen) && { swatch: 'var(--lamp)' }), run: toggleNotes },
    'line',
    { label: 'Add files to this song', icon: 'bring', run: () => void chooseFiles().then(openFiles) },
    { label: 'Add marker at playhead', icon: 'marker', run: () => { createMarker(); } },
    ...(song().origin ? [{ label: 'Import report', icon: 'info' as const, run: openReport }] : []),
    ...(exporting ? [{ label: 'Export', icon: 'send' as const, run: openExport }] : []),
    { label: 'Export project file', icon: 'file', run: () => run(saveBundle()) },
    { label: 'Master files…', icon: 'effects', run: () => showDialog(<MasterFilesDialog />) },
    { label: 'MIDI controls', icon: 'effects', ...(useMapping.getState().on && { checked: true }), run: toggleMapping },
    { label: 'Keyboard shortcuts', icon: 'keys', shortcut: showKeys('Ctrl+/'), run: () => showDialog(<ShortcutsDialog />) },
    'line',
    ...hiddenItems(),
    { label: 'Back to Library', run: () => run(closeSong()) },
  ];
}

const SAVE_TEXT = { saved: 'Saved', waiting: 'Saving', saving: 'Saving', failed: 'Not saved' };

function SongTitle({ openFiles }: { openFiles(files: File[]): void }) {
  const name = useStudio((s) => s.project.name);
  const save = useApp((s) => s.save);
  const loading = useTransportState((s) => s.loading);
  const seen = useNotes((s) => s.seen);
  const news = useStudio((s) => hasNewText(s.project, seen));
  const line = useLine();
  const phone = useView((v) => v.size === 'phone');
  useRecent();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) { setSlow(false); return undefined; }
    const timer = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(timer);
  }, [loading]);
  return (
    <div className="bar-song">
      <Tooltip text="Library"><button type="button" className="ctl-icon bar-home" aria-label="Library" onClick={() => run(closeSong())}><Mark size={24} busy={slow} /></button></Tooltip>
      <Menu label={`Song menu, ${name}${news ? '. The import brought lyrics or notes' : ''}`} items={() => songMenu(openFiles, phone && !!line)} className={`bar-name${news ? ' bar-dot' : ''}`}><span>{name}</span><Icon name="chevron" size={12} /></Menu>
      {save === 'failed'
        ? <button type="button" className="bar-save failed" onClick={() => void saveNow()}>Not saved. Try again</button>
        : <span className="bar-save" role="status">{slow ? 'Loading sounds' : line ?? SAVE_TEXT[save]}</span>}
      {phone && <Faces />}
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
  const { playing, padTake, ...state } = useTransportState();
  const recording = state.recording && !state.finishing;
  const loop = useStudio((s) => s.project.loop.enabled);
  return (
    <div className="bar-group">
      <IconButton icon="toStart" label="Go to start" shortcut="Enter" onClick={toStart} />
      <IconButton data-midi="play" icon={playing ? 'stop' : 'play'} label={playing ? 'Stop' : 'Play'} shortcut="Space" className={`bar-play${playing ? ' on' : ''}`} onClick={playOrStop} />
      <IconButton data-midi="record" icon="record" rec on={recording || !!padTake} label={padTake ? 'Finish pad recording' : recording ? 'Stop recording' : 'Record'} shortcut="R" className="bar-record" onClick={() => run(toggleRecording())} />
      <IconButton data-midi="loop" icon="loop" on={loop} label={loop ? 'Loop off' : 'Loop on'} shortcut="C" onClick={toggleLoop} />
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
      <Select hideLabel label="Key" value={key} options={[{ value: '', label: 'Key' }, ...keyOptions(key)]} onChange={(v) => changeKey(v || null)} />
    </>
  );
}

const STRETCH = 'Stretch audio clips when the tempo changes';

function Tempo({ wide }: { wide: boolean }) {
  const metronome = useTransportState((s) => s.metronome);
  const stretchWithTempo = useView((s) => s.stretchWithTempo);
  const group = useRef<HTMLDivElement>(null);
  const settings = () => group.current?.querySelector<HTMLElement>('[popovertarget]')?.click();
  const press = useLongPress(() => afterRelease(settings), (e) => (e.buttons ? afterRelease(settings) : settings()));
  return (
    <div className="bar-group" ref={group}>
      <TempoField />
      {wide && <TapAndKey />}
      <IconButton icon="metronome" on={metronome} label={metronome ? 'Metronome off' : 'Metronome on'} shortcut="M" onClick={() => transport.setMetronome(!metronome)} {...press} />
      {wide ? (
        <Pop bare icon="chevron" label="Metronome and tempo options">
          <ClickSettings />
          <Switch label={STRETCH} checked={stretchWithTempo} onChange={(on) => useView.setState({ stretchWithTempo: on })} />
        </Pop>
      ) : <More />}
    </div>
  );
}

const SOUNDS = (Object.entries(CLICK_SOUNDS) as [ClickSound, string][]).map(([value, label]) => ({ value, label }));
const COUNT_IN = [{ value: '0', label: 'None' }, { value: '1', label: '1 bar' }, { value: '2', label: '2 bars' }] as const;

export function ClickSettings() {
  const metronome = useTransportState((s) => s.metronome);
  const { sound, volume, subdivisions, accents, countIn, onlyRecording } = useMetronome();
  const beats = useStudio((s) => s.project.timeSignature[0]);
  const beatAccents = Array.from({ length: beats }, (_, i) => accents[i] ?? (i === 0 ? 'accent' : 'normal'));
  const cycle = { accent: 'normal', normal: 'silent', silent: 'accent' } as const;
  return (
    <div className="click-settings">
      <Switch label="Metronome" checked={metronome} onChange={transport.setMetronome} />
      <div className="click-volume">
        <span aria-hidden="true">Volume</span>
        <Fader showValue label="Metronome volume" value={volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} onChange={(v) => setMetronome({ volume: v })} />
      </div>
      <Select label="Sound" value={sound} options={SOUNDS} onChange={(v) => setMetronome({ sound: v })} />
      <Select label="Clicks per beat" value={`${subdivisions}`} options={['1', '2', '3', '4'].map((value) => ({ value, label: value }))} onChange={(v) => setMetronome({ subdivisions: Number(v) as 1 | 2 | 3 | 4 })} />
      <Select label="Count in" value={`${countIn}`} options={COUNT_IN} onChange={(v) => setMetronome({ countIn: Number(v) as 0 | 1 | 2 })} />
      <div className="click-accents" role="group" aria-label="Beat accents">
        {beatAccents.map((accent, i) => (
          <Button
            key={i} className={accent} aria-label={`Beat ${i + 1}: ${accent}`} aria-pressed={accent === 'accent'}
            onClick={() => setMetronome({ accents: beatAccents.map((a, at) => at === i ? cycle[a] : a) })}
          >{i + 1}</Button>
        ))}
      </div>
      <Switch label="Only while recording" checked={onlyRecording} onChange={(on) => setMetronome({ onlyRecording: on })} />
    </div>
  );
}

/** What the bar has no room for: on small windows the finer points of the tempo, on phones also the master and the view. */
function More({ phone }: { phone?: boolean }) {
  const v = useView(useShallow(({ snapOn, snap, tool, follow, automation, stretchWithTempo }) => ({ snapOn, snap, tool, follow, automation, stretchWithTempo })));
  return (
    <Pop bare icon="more" label="More controls">
      <div className="more">
        <section className="more-master" aria-label="Master"><h3>Master volume</h3><MasterVolume showValue /></section>
        <section aria-label="Tempo">
          <h3>Tempo and key</h3>
          <div className="dock-row">{phone && <TempoField />}<TapAndKey /></div>
          <ClickSettings />
          <Switch label={STRETCH} checked={v.stretchWithTempo} onChange={(stretchWithTempo) => useView.setState({ stretchWithTempo })} />
        </section>
        {phone && (
          <section aria-label="View">
            <h3>View</h3>
            <Switch label="Snap to grid" checked={v.snapOn} onChange={(snapOn) => useView.setState({ snapOn })} />
            <Select label="Grid" value={v.snap} options={SNAP_DIVISIONS} onChange={(snap) => useView.setState({ snap, snapOn: true })} />
            <Switch label="Stretch clips by their edges" checked={v.tool === 'stretch'} onChange={(on) => useView.setState({ tool: on ? 'stretch' : 'select' })} />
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
      <Fader showValue={showValue} midi="master" label="Master volume" value={volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} onChange={(masterVolume) => edit('Change master volume', (p) => ({ ...p, masterVolume }), 'master')} onCommit={endGesture} />
      <Meter read={() => player.level('master')} label="Master level" />
    </>
  );
}
/** On phones it is in the song menu, because the bar is full there. */
function NotesButton() {
  const open = useNotes((s) => s.open);
  return <IconButton icon="file" on={open} label="Lyrics and notes" shortcut="Shift+N" onClick={toggleNotes} />;
}
const Master = () => <div className="bar-master"><MasterVolume /><MixIndicator /></div>;
/** Goes with the badge that says which mix you hear, until changes keep BandLab's sound (see rest-watch.ts). */
function Learning() {
  // Another reason for it to go.
  useRestFailed();
  const learning = useStudio((s) => isLearning(s.project));
  const changed = useStudio((s) => heardMix(s.project) === 'live');
  const percent = useRestProgress((s) => s.percent);
  const text = learning ? `Still learning BandLab's sound: ${changed ? 'your changed song settles in a moment' : 'changes sound exact in a moment'}` : '';
  return (
    <>
      {/* Read out without the number, or it would be read out again and again. */}
      <span className="sr-only" role="status">{text}</span>
      {learning && <p className="bar-learning" aria-hidden="true">{text} <span className="num">{percent} %</span></p>}
    </>
  );
}
const openExport = () => showDialog(<ExportDialog />);

export function TopBar({ openFiles }: { openFiles(files: File[]): void }) {
  const size = useView((v) => v.size);
  const line = useLine();
  if (size === 'phone') {
    return (
      <header className="bar">
        <SongTitle openFiles={openFiles} />
        <TunerButton />
        <MixIndicator />
        <Learning />
        <History />
        <ChatButton />
        <ShareButton />
        {/* The chat takes its place, and Export goes to the song menu. */}
        {!line && <IconButton icon="send" label="Export" onClick={openExport} />}
      </header>
    );
  }
  return (
    <header className="bar">
      <SongTitle openFiles={openFiles} />
      <Faces />
      <Transport />
      <TunerButton />
      <Position />
      <Tempo wide={size === 'wide'} />
      <History />
      <NotesButton />
      <ChatButton />
      <Master />
      <Learning />
      <ShareButton />
      <Button primary onClick={openExport}>Export</Button>
      <AccountButton />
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
