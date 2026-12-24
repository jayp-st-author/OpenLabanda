/** Puts the studio together, and listens to the whole window: keys, dropped files, leaving. */
import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { song } from './actions.ts';
import { snap } from '../model/ops.ts';
import { Button, MenuHost, openMenu, Progress } from './controls.tsx';
import { DialogHost, showDialog } from './dialogs/ask.tsx';
import { askStems, openReport } from './dialogs/ImportDialogs.tsx';
import { ShortcutsDialog } from './dialogs/ShortcutsDialog.tsx';
import { DockFrame } from './DockFrame.tsx';
import { watchExact } from './exact-watch.ts';
import { type DropPlace, receiveSong, takeFiles } from './files.ts';
import { watchMix } from './live-mix.tsx';
import { gridSeconds, toastError, useView } from './session.ts';
import { handleKey, openers } from './shortcuts.ts';
import { reopenLast, useApp, watchLeaving } from './song.ts';
import { StartScreen } from './StartScreen.tsx';
import { Timeline } from './timeline/Timeline.tsx';
import { layoutRows, rowAt } from './timeline/layout.ts';
import { dismissToast, useToasts } from './toast.ts';
import { TimelineTools, TopBar } from './TopBar.tsx';
import { addTrackMenu, TrackHeads } from './TrackHeads.tsx';
import './app.css';
import './dialogs/dialogs.css';

const openFiles = (files: File[], place?: DropPlace): void => void takeFiles(files, askStems, openReport, place);

/** Where on the timeline a drop landed, or nothing when it was elsewhere. */
function dropPlace(e: DragEvent): DropPlace | undefined {
  const el = (e.target as Element).closest('.tl-scroll');
  if (!el) return undefined;
  const box = el.getBoundingClientRect();
  const v = useView.getState();
  const p = song();
  const row = rowAt(layoutRows(p, v.rowScale, v.automation), e.clientY - box.top + v.scrollY);
  return { time: Math.max(0, snap((e.clientX - box.left + v.scrollX) / v.pps, gridSeconds(p))), trackId: row?.type === 'track' ? row.track.id : null };
}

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
  const [ready, setReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    openers.shortcuts = () => showDialog(<ShortcutsDialog />);
    openers.addTrack = () => { const at = document.querySelector('.tools-add'); if (at) openMenu(at, addTrackMenu(), 'Add track'); };
    const onKey = (e: KeyboardEvent) => { if (useApp.getState().screen === 'studio') handleKey(e); };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', keepFocus);
    const off = [watchLeaving(), watchExact(), watchMix()];
    if (location.hash === '#receive') {
      void receiveSong(openReport);
      setReady(true);
    } else reopenLast().catch(toastError).finally(() => setReady(true));
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', keepFocus);
      for (const stop of off) stop();
    };
  }, []);
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  return (
    <div
      className="app"
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setDragging(!receiving); } }}
      onDragLeave={(e) => { if (!e.relatedTarget) setDragging(false); }}
      onDrop={(e) => { setDragging(false); if (e.defaultPrevented || !hasFiles(e)) return; e.preventDefault(); if (!receiving) openFiles([...e.dataTransfer.files], dropPlace(e)); }}
    >
      {ready && !receiving && (screen === 'start' ? <StartScreen openFiles={openFiles} /> : (
        <div className="studio">
          <TopBar openFiles={openFiles} />
          <main className="studio-main">
            <TimelineTools />
            <TrackHeads />
            <Timeline />
          </main>
          <DockFrame />
        </div>
      ))}
      {dragging && <div className="app-drop">Drop to open</div>}
      <Busy />
      <DialogHost />
      <MenuHost />
      <Toasts />
    </div>
  );
}

export function Busy() {
  const busy = useApp((s) => s.busy);
  return busy && (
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
  );
}

function Toasts() {
  const toasts = useToasts((s) => s.toasts);
  const ref = useRef<HTMLDivElement>(null);
  // Shown anew for each message, which puts it above a dialog that opened in between.
  useEffect(() => {
    ref.current!.hidePopover();
    if (toasts.length) ref.current!.showPopover();
  }, [toasts]);
  return (
    <div ref={ref} popover="manual" className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone ?? 'plain'}`}>
          <span>{t.text}</span>
          {t.actions?.map((a) => <Button key={a.label} onClick={() => { dismissToast(t.id); a.run(); }}>{a.label}</Button>)}
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>×</button>
        </div>
      ))}
    </div>
  );
}
