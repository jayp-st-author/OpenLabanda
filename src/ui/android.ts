/** Only the built-in extension marks the studio before its first render. */
import { useListening } from './home/listen.ts';
import { choice, useQueue } from './online/queue.ts';
import { useOnline } from './online/state.ts';
import { toastError, useTransportState } from './session.ts';
import { closeSong, isBringing, useApp } from './song.ts';

export const inApp = (): boolean => !!globalThis.document?.documentElement?.dataset?.openlabanda;
export function android(action: string): void {
  if (inApp()) window.postMessage('studio:' + action, location.origin);
}

export function watchAndroid(closeTopmost: () => boolean, resume: () => void): () => void {
  if (!inApp()) return () => {};
  void navigator.storage.persist().catch(console.warn);
  android('ready');
  let bringing = false;
  let last = '';
  const update = () => {
    if (bringing !== isBringing()) {
      bringing = !bringing;
      android(bringing ? 'bringing' : 'finished');
    }
    const transfer = bringing || !!useQueue.getState().sending || !!useOnline.getState().room?.upload;
    const playing = useTransportState.getState().playing || useListening.getState().playing;
    const next = (transfer ? '1' : '0') + (playing ? '1' : '0');
    if (next !== last) android(next);
    last = next;
  };
  const hear = ({ source, origin, data }: MessageEvent) => {
    if (source !== window || origin !== location.origin) return;
    if (data === 'android:back' && !closeTopmost()) {
      if (useApp.getState().screen === 'studio') void closeSong().catch(toastError);
      else android('background');
    }
    if (data === 'android:resume') resume();
    if (data === 'android:lost') {
      useApp.getState().library?.stop();
      useApp.setState({ asking: 'lost' });
    }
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
