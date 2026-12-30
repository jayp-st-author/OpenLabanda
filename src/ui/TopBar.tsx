/** Two rows: the song, how it is saved and Export, then everything for playing it. Phones have a bar of their own. */
import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { CLICK_SOUNDS, type ClickSound } from '../engine/clicks.ts';
import { useStudio } from '../model/store.ts';
import { changeTempo, createMarker, edit, endGesture, redo, run, song, toggleLoop, undo } from './actions.ts';
import { Button, Fader, IconButton, Menu, type MenuItem, openMenu, Meter, NumberField, Select, Switch, Tooltip } from './controls.tsx';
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
import { formatBars, formatClock, formatDb, formatTime } from './format.ts';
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
import { MasteringSwitch } from './Mastering.tsx';
import { openNewTrack } from './NewTrack.tsx';
import { AccountButton, ChatButton, Faces, hiddenItems, ShareButton, useLine } from './online/Account.tsx';
import { beatsLeft, toggleRecording } from './recording.ts';
import { isLearning, useRestFailed, useRestProgress } from './rest-watch.ts';
import { db, onFrame, player, transport, useTransportState, useView, wantsSafeSound } from './session.ts';
import { switchSafeSound } from './safe-sound.ts';
import { playOrStop, toStart } from './shortcuts.ts';
import { closeSong, duplicateSong, keepVersion, newSong, openSaved, saveBundle, saveNow, useApp } from './song.ts';
import { toggleSounds } from './sounds/state.ts';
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
  useEffect(() => {
    db.list().then((all) => {
      recent = all.filter((s) => s.id !== id).slice(0, 5);
      const savedAt = all.find((s) => s.id === id)?.savedAt;
      // Unless it was saved again while the list was read.
      if (savedAt && useStudio.getState().project.id === id) useApp.setState((s) => ({ savedAt: s.savedAt ?? savedAt }));
    }, console.error);
  }, [id]);
}

function songMenu(openFiles: (files: File[]) => void, exporting: boolean): MenuItem[] {
  const phone = useView.getState().size === 'phone';
  const others: MenuItem[] = [
    { label: 'New song', icon: 'plus', run: () => run(newSong()) },
    { label: 'Open…', icon: 'folder', run: () => void chooseFiles('.olab,.zip', false).then(openFiles) },
  ];
  const songs = recent.map((s) => ({ label: s.name, run: () => run(openSaved(s.id)) }));
  if (songs.length) {
    if (phone) others.push({ label: 'Recent songs', more: true, run: (at) => openMenu(at!, songs, 'Recent songs') });
    else others.push({ heading: 'Recent songs' }, ...songs);
  }
  return [
    ...(!phone ? [...others, 'line' as const] : []),
    { label: 'Rename', icon: 'pencil', run: renameSong },
    { label: 'Save version', shortcut: showKeys('Ctrl+Shift+S'), run: nameVersion },
    { label: 'Version history', icon: 'history', run: () => showDialog(<VersionsDialog />) },
    { label: 'Duplicate', icon: 'copy', run: () => run(duplicateSong()) },
    { label: 'Lyrics and notes', icon: 'file', shortcut: 'Shift+N', ...(hasNewText(song(), useNotes.getState().seen) && { swatch: 'var(--lamp)' }), run: toggleNotes },
    // Elsewhere it has a button in the bar at the bottom.
    ...(useView.getState().size === 'phone' ? [{ label: 'Sounds', icon: 'note' as const, run: toggleSounds }] : []),
    'line',
    { label: 'Add files to this song', icon: 'bring', run: () => void chooseFiles().then(openFiles) },
    { label: 'Add marker at playhead', icon: 'marker', run: () => { createMarker(); } },
    ...(song().origin ? [{ label: 'Import report', icon: 'info' as const, run: openReport }] : []),
    ...(exporting ? [{ label: 'Export', icon: 'send' as const, run: openExport }] : []),
    { label: 'Export project file', icon: 'file', run: () => run(saveBundle()) },
    ...(phone ? ['line' as const, ...others, 'line' as const] : []),
    { label: 'Master files…', icon: 'effects', run: () => showDialog(<MasterFilesDialog />) },
    { label: 'Practice', icon: 'metronome', run: () => run(import('./practice/PracticeDialog.tsx').then((p) => p.openPractice())) },
    { label: 'Voice training', icon: 'mic', run: () => run(import('./voice/VoiceDialog.tsx').then((v) => v.openVoice())) },
    { label: 'MIDI controls', icon: 'effects', ...(useMapping.getState().on && { checked: true }), run: toggleMapping },
    {
      label: 'Safe sound', icon: 'speaker', about: 'Fewer gaps and crackles, but playing live answers later', ...(wantsSafeSound() && { checked: true }),
      run: () => run(switchSafeSound(!wantsSafeSound())),
    },
    ...(!phone ? [{ label: 'Keyboard shortcuts', icon: 'keys' as const, shortcut: showKeys('Ctrl+/'), run: () => showDialog(<ShortcutsDialog />) }] : []),
    'line',
    ...hiddenItems(),
    { label: 'Back to Library', run: () => run(closeSong()) },
  ];
}

const SAVE_TEXT = { saved: 'Saved', waiting: 'Saving', saving: 'Saving', failed: 'Not saved' };

/** Whether the sounds of the song have been loading for long enough to say so. */
function useSlow(): boolean {
  const loading = useTransportState((s) => s.loading);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) { setSlow(false); return undefined; }
    const timer = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(timer);
  }, [loading]);
  return slow;
}

function SaveState({ slow }: { slow: boolean }) {
  const save = useApp((s) => s.save);
  const savedAt = useApp((s) => s.savedAt);
  const line = useLine();
  const phone = useView((v) => v.size === 'phone');
  if (save === 'failed') return <button type="button" className="bar-save failed" onClick={() => void saveNow()}>Not saved. Try again</button>;
  const when = !phone && !slow && line === null && save === 'saved' && savedAt;
  return <span className="bar-save" role="status">{when ? <>Last saved <b className="num">{formatClock(when)}</b></> : slow ? 'Loading sounds' : line ?? SAVE_TEXT[save]}</span>;
}

/** On phones the menu carries the song's name. Elsewhere the name is a field of its own, so there is only the icon. */
function SongMenu({ openFiles, phone }: { openFiles(files: File[]): void; phone?: boolean }) {
  const name = useStudio((s) => s.project.name);
  const seen = useNotes((s) => s.seen);
  const news = useStudio((s) => hasNewText(s.project, seen));
  const line = useLine();
  useRecent();
  return (
    <Tooltip text="Song menu">
      <Menu label={`Song menu, ${name}${news ? '. The import brought lyrics or notes' : ''}`} items={() => songMenu(openFiles, !!phone && !!line)} className={`${phone ? 'bar-name' : 'ctl-icon'}${news ? ' bar-dot' : ''}`}>
        {phone ? <><span>{name}</span><Icon name="chevron" size={12} /></> : <Icon name="menu" size={18} />}
      </Menu>
    </Tooltip>
  );
}

/** The song's name, edited where it stands. Enter or leaving it keeps the new name, Escape brings the old one back. */
export function SongName() {
  const name = useStudio((s) => s.project.name);
  const [text, setText] = useState<string | null>(null);
  const dropped = useRef(false);
  const leave = () => {
    const next = dropped.current ? '' : text?.trim();
    dropped.current = false;
    setText(null);
    if (next && next !== name) edit('Rename song', (p) => ({ ...p, name: next }));
  };
  return (
    <Tooltip text="Rename the song">
      <input
        className="bar-title" aria-label="Song name" value={text ?? name} size={Math.max(8, (text ?? name).length)} spellCheck={false}
        onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onBlur={leave}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          dropped.current = e.key === 'Escape';
          e.currentTarget.blur();
        }}
      />
    </Tooltip>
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
    // The place stands still during a count-in, so its beats are shown there.
    const left = beatsLeft();
    if (left) texts[0] = `${left}`;
    if (main.current!.textContent !== texts[0]) main.current!.textContent = texts[0]!;
    if (second.current!.textContent !== texts[1]) second.current!.textContent = texts[1]!;
  }), [as]);
  return (
    <Tooltip text={as === 'bars' ? 'Show time first' : 'Show bars and beats first'}>
      <button type="button" className="bar-position num" aria-label={as === 'bars' ? 'Position in bars and beats. Show time first' : 'Position in time. Show bars first'} onClick={() => useView.setState({ positionAs: as === 'bars' ? 'time' : 'bars' })}>
        <span ref={main} /><span ref={second} className="dim" />
      </button>
    </Tooltip>
  );
}

/** On phones Go to start comes first, so that Play is nearer the middle. */
function Transport({ phone }: { phone?: boolean }) {
  const { playing, padTake, ...state } = useTransportState();
  const recording = state.recording && !state.finishing;
  const loop = useStudio((s) => s.project.loop.enabled);
  const start = <IconButton icon="toStart" label="Go to start" shortcut="Enter" onClick={toStart} />;
  return (
    <div className="bar-group">
      {phone && start}
      <IconButton data-midi="play" icon={playing ? 'stop' : 'play'} label={playing ? 'Stop' : 'Play'} shortcut="Space" className={`bar-play${playing ? ' on' : ''}`} onClick={playOrStop} />
      {!phone && start}
      <IconButton data-midi="record" icon="record" rec on={recording || !!padTake} label={padTake ? 'Finish pad recording' : recording ? (state.counting ? 'Counting in' : 'Stop recording') : 'Record'} shortcut="R" className="bar-record" onClick={() => run(toggleRecording())} />
      <IconButton data-midi="loop" icon="loop" on={loop} label={loop ? 'Loop off' : 'Loop on'} shortcut="C" onClick={toggleLoop} />
    </div>
  );
}

function TempoField() {
  const bpm = useStudio((s) => s.project.bpm);
  return <NumberField hideLabel label="Tempo" value={bpm} min={20} max={400} width={54} onChange={(v) => { changeTempo(v); endGesture(); }} />;
}

function TapAndSignature() {
  const signature = useStudio((s) => s.project.timeSignature.join('/'));
  const taps = useRef<number[]>([]);
  const tap = () => {
    taps.current = [...taps.current.slice(-8), performance.now()];
    const next = tapTempo(taps.current);
    if (next) changeTempo(Math.min(400, Math.max(20, next)));
  };
  return (
    <>
      <Tooltip text="Tap the tempo"><Button className="bar-tap" aria-label="Tap the tempo" onClick={tap}>Tap</Button></Tooltip>
      <Select hideLabel label="Time signature" value={signature} options={withCurrent(TIME_SIGNATURES, signature).map((value) => ({ value, label: value }))} onChange={(v) => edit('Change time signature', (p) => ({ ...p, timeSignature: v.split('/').map(Number) as [number, number] }))} />
    </>
  );
}

function KeyField() {
  const key = useStudio((s) => s.project.key ?? '');
  return <Select hideLabel label="Key" value={key} options={[{ value: '', label: 'Key' }, ...keyOptions(key)]} onChange={(v) => changeKey(v || null)} />;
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
      <IconButton icon="metronome" on={metronome} label={metronome ? 'Metronome off' : 'Metronome on'} shortcut="M" onClick={() => transport.setMetronome(!metronome)} {...press} />
      {wide && (
        <Pop bare icon="chevron" label="Metronome and tempo options">
          <ClickSettings />
          <Switch label={STRETCH} checked={stretchWithTempo} onChange={(on) => useView.setState({ stretchWithTempo: on })} />
        </Pop>
      )}
      <TempoField />
      {wide ? <TapAndSignature /> : <More />}
    </div>
  );
}

const SOUNDS = (Object.entries(CLICK_SOUNDS) as [ClickSound, string][]).map(([value, label]) => ({ value, label }));
const COUNT_IN = [{ value: '0', label: 'None' }, { value: '1', label: '1 bar' }, { value: '2', label: '2 bars' }] as const;

export function ClickSettings({ hideVolume = false }: { hideVolume?: boolean }) {
  const metronome = useTransportState((s) => s.metronome);
  const { sound, volume, subdivisions, accents, countIn, onlyRecording } = useMetronome();
  const beats = useStudio((s) => s.project.timeSignature[0]);
  const beatAccents = Array.from({ length: beats }, (_, i) => accents[i] ?? (i === 0 ? 'accent' : 'normal'));
  const cycle = { accent: 'normal', normal: 'silent', silent: 'accent' } as const;
  return (
    <div className="click-settings">
      <Switch label="Metronome" checked={metronome} onChange={transport.setMetronome} />
      {!hideVolume && (
        <div className="click-volume">
          <span aria-hidden="true">Volume</span>
          <Fader showValue label="Metronome volume" value={volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} onChange={(v) => setMetronome({ volume: v })} />
        </div>
      )}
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

/** What the bar has no room for: on small windows the finer points of the tempo and the master, on phones also the view. */
function More({ phone }: { phone?: boolean }) {
  const click = useTransportState((s) => s.metronome);
  const v = useView(useShallow(({ snapOn, snap, tool, follow, automation, stretchWithTempo }) => ({ snapOn, snap, tool, follow, automation, stretchWithTempo })));
  return (
    <Pop bare icon="more" label="More controls">
      {(close) => (
        <div className="more">
          {phone && <div className="phone-heading"><h2>More controls</h2><IconButton icon="close" label="Close More controls" onClick={close} /></div>}
          <section className="more-master" aria-label="Master"><h3>Master volume</h3><MasterVolume /></section>
          {!phone && <section aria-label="Mastering"><h3>Mastering</h3><MasteringSwitch /></section>}
          <section aria-label="Tempo">
            <h3>Tempo and key</h3>
            <div className="dock-row">{phone && <TempoField />}<TapAndSignature /><KeyField /></div>
            {!phone && <ClickSettings />}
            <Switch label={STRETCH} checked={v.stretchWithTempo} onChange={(stretchWithTempo) => useView.setState({ stretchWithTempo })} />
          </section>
          {phone && <>
            <details>
              <summary>Metronome: {click ? 'on' : 'off'}</summary>
              <ClickSettings />
            </details>
            <details>
              <summary>Grid: {v.snapOn ? SNAP_DIVISIONS.find((d) => d.value === v.snap)?.label.toLowerCase() : 'off'}</summary>
              <Switch label="Snap to grid" checked={v.snapOn} onChange={(snapOn) => useView.setState({ snapOn })} />
              <Select label="Grid" value={v.snap} options={SNAP_DIVISIONS} onChange={(snap) => useView.setState({ snap, snapOn: true })} />
            </details>
            <details>
              <summary>View: automation {v.automation ? 'on' : 'off'}, follow {v.follow ? 'on' : 'off'}</summary>
              <Switch label="Stretch clips by their edges" checked={v.tool === 'stretch'} onChange={(on) => useView.setState({ tool: on ? 'stretch' : 'select' })} />
              <Switch label="Follow the playhead" checked={v.follow} onChange={(follow) => useView.setState({ follow })} />
              <Switch label="Automation" checked={v.automation} onChange={(automation) => useView.setState({ automation })} />
              <TunerButton />
              <div className="dock-row">
                <Button icon="zoomOut" onClick={() => zoomTo(useView.getState().pps / 1.5)}>Zoom out</Button>
                <Button icon="zoomIn" onClick={() => zoomTo(useView.getState().pps * 1.5)}>Zoom in</Button>
              </div>
            </details>
          </>}
        </div>
      )}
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

function MasterVolume() {
  const volume = useStudio((s) => s.project.masterVolume);
  return (
    <>
      <Fader showValue midi="master" label="Master volume" value={volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} onChange={(masterVolume) => edit('Change master volume', (p) => ({ ...p, masterVolume }), 'master')} onCommit={endGesture} />
      <Meter read={() => player.level('master')} label="Master level" />
    </>
  );
}
function MappingButton() {
  const on = useMapping((s) => s.on);
  return on && <IconButton icon="mixer" on label="Close MIDI controls" onClick={toggleMapping} />;
}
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
      {learning && <p className="bar-learning" aria-hidden="true"><span>{text}</span> <span className="num">{percent} %</span></p>}
    </>
  );
}
const openExport = () => showDialog(<ExportDialog />);

/** The logo leads to the Library. */
const LibraryButton = ({ slow }: { slow: boolean }) => (
  <Tooltip text="Library"><button type="button" className="ctl-icon bar-home" aria-label="Library" onClick={() => run(closeSong())}><Mark size={24} busy={slow} /></button></Tooltip>
);

export function TopBar({ openFiles }: { openFiles(files: File[]): void }) {
  const size = useView((v) => v.size);
  const typing = useView((v) => v.typingNotes);
  const line = useLine();
  const slow = useSlow();
  if (size === 'phone') {
    return (
      <header className="bar">
        <div className="bar-song"><LibraryButton slow={slow} /><SongMenu phone openFiles={openFiles} /><SaveState slow={slow} /><Faces /></div>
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
    <header className="bar two">
      <div className="bar-row bar-top">
        <div className="bar-side">
          <SongMenu openFiles={openFiles} />
          <LibraryButton slow={slow} />
          <MixIndicator />
          <Learning />
        </div>
        <SongName />
        <div className="bar-side end">
          <SaveState slow={slow} />
          <Faces />
          <ChatButton />
          <ShareButton />
          <AccountButton />
          <Tooltip text="Export the song"><Button primary onClick={openExport}>Export</Button></Tooltip>
        </div>
      </div>
      <div className="bar-row bar-play-row">
        <History />
        <IconButton icon="keys" on={typing} label="Play notes with the letter keys" shortcut="K" onClick={toggleTyping} />
        <Tempo wide={size === 'wide'} />
        {size === 'wide' && <KeyField />}
        <div className="bar-group"><Transport /><Position /></div>
        {size === 'wide' && <MasteringSwitch />}
        <div className="bar-master" role="group" aria-label="Master"><Icon name="speaker" /><MasterVolume /></div>
        <TunerButton />
        <MappingButton />
      </div>
    </header>
  );
}

/** On phones the transport is at the bottom, where the thumb is. */
export function TransportBar() {
  return <footer className="foot"><Transport phone /><Position /><More phone /></footer>;
}

/** Left of the ruler: adding tracks, and what dragging in the timeline does. */
export function TimelineTools() {
  const { automation, tool } = useView(useShallow((v) => ({ automation: v.automation, tool: v.tool })));
  return (
    <div className="tools">
      <Tooltip text="Add track" shortcut="Shift+T"><Button icon="plus" className="tools-add" aria-haspopup="dialog" onClick={openNewTrack}>Add track</Button></Tooltip>
      <IconButton icon="automation" on={automation} label="Automation" shortcut="A" onClick={() => useView.setState({ automation: !automation })} />
      <IconButton icon="stretch" on={tool === 'stretch'} label="Stretch clips by their edges" onClick={() => useView.setState({ tool: tool === 'stretch' ? 'select' : 'stretch' })} />
    </div>
  );
}
