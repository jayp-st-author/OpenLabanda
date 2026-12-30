/** Only the built-in extension marks the studio before its first render. */
import { topDialog } from './controls.tsx';
import { useListening } from './home/listen.ts';
import { closeLooper, useLooper } from './looper/state.ts';
import { toggleMapping, useMapping } from './midi-input.ts';
import { toggleNotes, useNotes } from './notes.ts';
import { choice, useQueue } from './online/queue.ts';
import { useOnline } from './online/state.ts';
import { useTransportState, useView } from './session.ts';
import { isBringing, useApp } from './song.ts';
import { closeSounds, useSounds } from './sounds/state.ts';

export const inApp = (): boolean => !!globalThis.document?.documentElement?.dataset?.openlabanda;
export function android(action: string): void {
  if (inApp()) window.postMessage('studio:' + action, location.origin);
}

function back(): void {
  const menu = document.querySelector('[role="menu"]:popover-open');
  const dialog = topDialog();
  if (menu) menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  else if (dialog) dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  else if (useMapping.getState().on) toggleMapping();
  else if (useSounds.getState().open) closeSounds();
  else if (useOnline.getState().chat) useOnline.setState({ chat: false });
  else if (useNotes.getState().open) toggleNotes();
  else if (useLooper.getState().open) closeLooper();
  else if (useView.getState().dockOpen) useView.setState({ dockOpen: false });
  else android('background');
}

export function watchAndroid(): () => void {
  if (!inApp()) return () => {};
  void navigator.storage.persist().catch(console.warn);
  let last = '';
  const update = () => {
    const transfer = isBringing() || !!useQueue.getState().sending || !!useOnline.getState().room?.upload;
    const playing = useTransportState.getState().playing || useListening.getState().playing;
    const next = (transfer ? '1' : '0') + (playing ? '1' : '0');
    if (next !== last) android(next);
    last = next;
  };
  const hear = ({ source, origin, data }: MessageEvent) => {
    if (source !== window || origin !== location.origin) return;
    if (data === 'android:back') back();
    if (data === 'android:timeout') {
      useApp.getState().library?.stop();
      if (useQueue.getState().sending) choice({ paused: true });
    }
  };
  window.addEventListener('message', hear);
  const off = [useApp.subscribe(update), useTransportState.subscribe(update), useListening.subscribe(update), useQueue.subscribe(update), useOnline.subscribe(update)];
  update();
  return () => {
    window.removeEventListener('message', hear);
    for (const stop of off) stop();
  };
}
