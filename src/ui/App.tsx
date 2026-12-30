/** Puts the studio together, and listens to the whole window: keys, dropped files, leaving. */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Button, Dialog, MenuHost, OnTop, Progress, topDialog } from './controls.tsx';
import { closeDialog, DialogHost, showDialog } from './dialogs/ask.tsx';
import { askStems, openReport } from './dialogs/ImportDialogs.tsx';
import { ShortcutsDialog } from './dialogs/ShortcutsDialog.tsx';
import { BottomBar, DockFrame } from './DockFrame.tsx';
import { DropHint } from './DropHint.tsx';
import { DropPreview, dropPlace, filesOver, preview } from './DropPreview.tsx';
import { openAddress, watchAddress } from './home/address.ts';
import { Home } from './home/Home.tsx';
import { watchExact } from './exact-watch.ts';
import { canOpen, type DropPlace, droppedFiles, receiveSong, takeFiles } from './files.ts';
import { LIBRARY_READY, receiveSongs, resumeBandlab } from './library.tsx';
import { watchMix } from './live-mix.tsx';
import { watchMatches } from './match-watch.ts';
import { watchOverload } from './overload-watch.ts';
import { watchRest } from './rest-watch.ts';
import { toggleMapping, useMapping, watchController } from './midi-input.ts';
import { openNewTrack } from './NewTrack.tsx';
import { NotesPanel } from './NotesPanel.tsx';
import { toggleNotes, useNotes } from './notes.ts';
import { ChatPanel, openChat } from './online/Chat.tsx';
import { useOnline } from './online/state.ts';
import { closeSheet } from './overlays.tsx';
import { Others } from './online/Others.tsx';
import { watchOnline } from './online/session.ts';
import { onFrame, toastError, useView } from './session.ts';
import { coverKey, handleKey, openers, saveKey } from './shortcuts.ts';
import { useStudio } from '../model/store.ts';
import { beginning, useApp, watchLeaving } from './song.ts';
import { closeSounds, useSounds } from './sounds/state.ts';
import { Timeline } from './timeline/Timeline.tsx';
import { dismissToast, messageOf, type ShownToast, useToasts } from './toast.ts';
import { nameVersion, TimelineTools, TopBar, TransportBar } from './TopBar.tsx';
import { AutoMixRow } from './automix/AutoMix.tsx';
import { TrackHeads } from './TrackHeads.tsx';
import { closeLooper, useLooper } from './looper/state.ts';
import { newerCameIn, watchUpdates } from './updates.ts';
import { watchAndroid } from './android.ts';
import { watchSound } from './wake.ts';
import { ClipBar } from './phone/ClipBar.tsx';
import { watchKeyboard } from './phone/keyboard.ts';
import { Lanes } from './phone/Lanes.tsx';
import { watchRetakes } from './phone/retake.ts';
import './app.css';
import './dialogs/dialogs.css';
import './phone/phone.css';

const MidiMapping = lazy(() => import('./MidiMapping.tsx'));
const LooperPanel = lazy(() => import('./looper/LooperPanel.tsx'));
const SoundsPanel = lazy(() => import('./sounds/SoundsPanel.tsx'));

/** Phone Back. Let the dialog's usual Escape handler decide whether it is safe to leave. */
export function closeTopmost(): boolean {
  const view = useView.getState();
  if (view.size !== 'phone') return false;
  if (closeSheet()) return true;
  const dialog = topDialog();
  if (dialog) {
    flushSync(() => dialog.dispatchEvent(new Event('cancel', { cancelable: true })));
    return topDialog() !== dialog;
  }
  if (useApp.getState().screen !== 'studio') return false;
  if (useMapping.getState().on) toggleMapping();
  else if (useOnline.getState().chat) openChat(false);
  else if (useSounds.getState().open) closeSounds();
  else if (useNotes.getState().open) toggleNotes();
  else if (useLooper.getState().open) closeLooper();
  else if (view.dockOpen) useView.setState({ dockOpen: false });
  else return false;
  return true;
}

const openFiles = (files: File[], place?: DropPlace): void => void takeFiles(files, askStems, openReport, place);
/** The song's name is a field or a menu, so the page has its heading here, for screen readers. */
const SongHeading = () => <h1 className="sr-only">{useStudio((s) => s.project.name)}</h1>;
/** Reading a large folder takes a moment, and what is in it belongs to the song it was dropped on. */
const takeDrop = (data: DataTransfer, place?: DropPlace): void => {
  const at = () => `${useApp.getState().screen} ${useStudio.getState().project.id}`, was = at();
  droppedFiles(data, true).then((files) => {
    if (at() !== was) throw new Error('Another song was opened while the folder was being read, so nothing was added. Drop it again where you want it.');
    // The file is the new track, so the question which one it should be is answered.
    if (files.some(canOpen) && document.querySelector('dialog .new-track')) closeDialog();
    openFiles(files, place);
  }).catch(toastError);
};

/** Pressing a button with the mouse leaves the keyboard with the studio, so Space still plays. */
function keepFocus(e: MouseEvent): void {
  const target = e.target as Element;
  if (!target.closest('button') || target.closest('dialog, [popover]')) return;
  e.preventDefault();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

export function App() {
  const screen = useApp((s) => s.screen);
  const receiving = useApp((s) => !!s.busy?.cancel);
  const phone = useView((s) => s.size === 'phone');
  const mapping = useMapping((s) => s.on);
  const sounds = useSounds((s) => s.open);
  const looper = useLooper((s) => s.open);
  const [ready, setReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    openers.shortcuts = () => showDialog(<ShortcutsDialog />);
    openers.nameVersion = nameVersion;
    openers.addTrack = openNewTrack;
    beginning.ask = openNewTrack;
    const onKey = (e: KeyboardEvent) => { if (useApp.getState().screen === 'studio') handleKey(e); };
    window.addEventListener('keydown', onKey);
    // Before dialogs keep their keys to themselves.
    window.addEventListener('keydown', saveKey, true);
    // Some browsers press a button only when Space is let go.
    for (const type of ['keydown', 'keyup'] as const) window.addEventListener(type, coverKey, true);
    document.addEventListener('mousedown', keepFocus);
    // Before a song opens: it may be one that is also online.
    const off = [watchAndroid(closeTopmost, resumeBandlab), watchOnline(), watchLeaving(), watchExact(), watchMix(), watchRest(), watchMatches(), watchOverload(), watchSound(), watchKeyboard(), watchRetakes(), watchUpdates(), watchAddress()];
    void watchController().catch(toastError);
    const many = LIBRARY_READY && location.hash === '#receive-library';
    if (many || location.hash === '#receive') {
      useApp.setState({ busy: { text: 'Looking for the newest version', fraction: 0 } });
      // BandLab's tab hears nothing until the version that stays is running.
      newerCameIn().catch(() => false).then((came) => {
        if (came) return location.reload();
        void (many ? receiveSongs() : receiveSong(openReport));
        setReady(true);
      });
    } else openAddress().catch(toastError).finally(() => setReady(true));
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', saveKey, true);
      for (const type of ['keydown', 'keyup'] as const) window.removeEventListener(type, coverKey, true);
      document.removeEventListener('mousedown', keepFocus);
      for (const stop of off) stop();
    };
  }, []);
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  return (
    <div
      className="app"
      onDragOver={(e) => { if (hasFiles(e)) { setDragging(!receiving && filesOver(e, screen === 'studio')); e.preventDefault(); } }}
      onDragLeave={(e) => { if (!e.relatedTarget) { setDragging(false); preview(null); } }}
      onDrop={(e) => { setDragging(false); preview(null); if (e.defaultPrevented || !hasFiles(e)) return; e.preventDefault(); if (receiving) return; takeDrop(e.dataTransfer, dropPlace(e)); }}
    >
      {ready && !receiving && (screen === 'start' ? <Home openFiles={openFiles} /> : (
        <div className="studio">
          <SongHeading />
          <TopBar openFiles={openFiles} />
          <main className="studio-main">
            {!phone && <TimelineTools />}
            {/* Its row of the grid moves the timeline down along with the track heads. */}
            {!phone && <AutoMixRow />}
            {!phone && <TrackHeads />}
            <Timeline>{phone ? <Lanes /> : <DropHint openFiles={openFiles} />}<Others /></Timeline>
            {phone && <ClipBar />}
          </main>
          <DockFrame />
          {looper && <Suspense fallback={null}><LooperPanel /></Suspense>}
          <NotesPanel />
          <ChatPanel />
          {sounds && <Suspense fallback={null}><SoundsPanel placeOf={dropPlace} /></Suspense>}
          {mapping && <Suspense fallback={null}><MidiMapping /></Suspense>}
          {phone ? <TransportBar /> : <BottomBar />}
          <DropPreview />
        </div>
      ))}
      {dragging && <div className="app-drop">Drop to open</div>}
      <Busy />
      <Interrupted />
      <DialogHost />
      <OnTop><MenuHost /></OnTop>
      <Toasts />
    </div>
  );
}

function Interrupted() {
  const interrupted = useApp((s) => s.interrupted);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const take = interrupted[0];
  if (!take) return null;
  const next = () => {
    setError('');
    if (useApp.getState().interrupted === interrupted) useApp.setState({ interrupted: interrupted.slice(1) });
  };
  const finish = async (action: () => Promise<void>) => {
    setSaving(true);
    try { await action(); next(); }
    catch (e) { setError(messageOf(e)); }
    finally { setSaving(false); }
  };
  return (
    <Dialog title="Interrupted recording" onClose={() => { if (!saving) next(); }}>
      <p>{take.text}</p>
      {error && <p role="alert">{error}</p>}
      <div className="ctl-dialog-actions">
        <Button primary disabled={saving} onClick={() => void finish(take.keep)}>Keep it</Button>
        <Button disabled={saving} onClick={next}>Later</Button>
        <Button danger disabled={saving} onClick={() => void finish(take.discard)}>Discard</Button>
      </div>
    </Dialog>
  );
}

export function Busy() {
  const busy = useApp((s) => s.busy);
  return busy && (
    <OnTop>
      <div className={`app-busy${busy.cancel ? ' receiving' : ''}`}>
        <div>
          <p role="status">{busy.text}</p>
          <Progress value={busy.fraction} label={busy.text} />
          {busy.cancel && (
            <>
              <p className="dim">This can take several minutes. Keep BandLab's tab open until your song is here.</p>
              <Button onClick={busy.cancel}>Cancel</Button>
            </>
          )}
        </div>
      </div>
    </OnTop>
  );
}

function Working({ read, label }: { read(): number; label: string }) {
  const [done, setDone] = useState(0);
  // In whole percent, so most frames draw nothing.
  useEffect(() => onFrame(() => setDone(Math.floor(read() * 100) / 100)), [read]);
  return <Progress value={done} label={label} />;
}

/** Reads each message out once, however often the messages move into a dialog and back. */
function Announcer({ toasts }: { toasts: ShownToast[] }) {
  const home = useRef<HTMLDivElement>(null);
  const last = useRef(0);
  const [said, setSaid] = useState<{ id: number; text: string; place: Element }[]>([]);
  useEffect(() => {
    for (const { id, text, actions = [] } of toasts) {
      if (id <= last.current) continue;
      last.current = id;
      // Only what is added to a place that was already there is read out, and a dialog may open or close along with the message.
      setTimeout(() => setSaid((s) => [...s, { id, text: [text, ...actions.map((a) => a.label)].join(' '), place: topDialog()?.querySelector('[data-said]') ?? home.current! }]), 100);
      setTimeout(() => setSaid((s) => s.filter((x) => x.id !== id)), 3000);
    }
  }, [toasts]);
  return (
    <>
      <div ref={home} className="sr-only" aria-live="polite" data-said="" />
      {said.map((s) => createPortal(<p>{s.text}</p>, s.place, String(s.id)))}
    </>
  );
}

export function Toasts() {
  const toasts = useToasts((s) => s.toasts);
  return <><Announcer toasts={toasts} /><OnTop><ToastList toasts={toasts} /></OnTop></>;
}

function ToastList({ toasts }: { toasts: ShownToast[] }) {
  const ref = useRef<HTMLDivElement>(null);
  // Shown anew for each message, which puts it above a panel that opened in between.
  useEffect(() => {
    // Inside a dialog that closes along with the message: OnTop draws it anew in a moment, somewhere that is still there.
    if (!ref.current!.isConnected) return;
    ref.current!.hidePopover();
    if (toasts.length) ref.current!.showPopover();
  }, [toasts]);
  return (
    <div ref={ref} popover="manual" className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone ?? 'plain'}`}>
          <span>{t.text}</span>
          {t.progress && <Working read={t.progress} label={t.text} />}
          {t.actions?.map((a) => <Button key={a.label} onClick={() => { dismissToast(t.id); a.run(); }}>{a.label}</Button>)}
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => { dismissToast(t.id); t.closed?.(); }}>×</button>
        </div>
      ))}
    </div>
  );
}
