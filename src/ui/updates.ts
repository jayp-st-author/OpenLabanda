/** Keeps a copy of the studio in the browser, so it opens without internet, and says when a newer one is ready. */
import { useStudio } from '../model/store.ts';
import { isRecording } from './recording.ts';
import { toast, toastError, useTransportState } from './session.ts';
import { settled, useApp } from './song.ts';

const HOUR = 3_600_000;

/** A message now would come at a bad time: something isn't saved, is being recorded, or is still coming in. */
const inTheMiddle = (): boolean => {
  const { screen, save, busy } = useApp.getState();
  return !!busy || isRecording() || (screen === 'studio' && (useStudio.getState().dirty || save !== 'saved'));
};

/** Tell it once, at the first quiet moment. `reload` puts the new version in place. */
export function offerUpdate(reload: () => void): void {
  const off: (() => void)[] = [];
  const tell = () => {
    if (inTheMiddle()) return;
    for (const stop of off.splice(0)) stop();
    toast({
      text: 'A newer version of the studio is ready.',
      // The song may have changed since this appeared, so it is saved first, or stays open.
      actions: [{ label: 'Reload to update', run: () => { settled().then((ok) => { if (ok) reload(); }, toastError); } }],
    });
  };
  off.push(useStudio.subscribe(tell), useApp.subscribe(tell), useTransportState.subscribe(tell));
  tell();
}

export function watchUpdates(): () => void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return () => {};
  const workers = navigator.serviceWorker;
  let timer = 0;
  let told = false;
  const ready = (found: ServiceWorkerRegistration) => {
    // On the first visit there is nothing older to replace.
    if (told || !workers.controller) return;
    told = true;
    offerUpdate(() => {
      // Another tab may have let it in already.
      if (!found.waiting) { location.reload(); return; }
      workers.addEventListener('controllerchange', () => location.reload(), { once: true });
      found.waiting.postMessage('update');
    });
  };
  workers.register('./sw.js').then((found) => {
    if (found.waiting) ready(found);
    found.addEventListener('updatefound', () => {
      const worker = found.installing;
      worker?.addEventListener('statechange', () => { if (worker.state === 'installed') ready(found); });
    });
    // The browser looks for a newer one when the page opens; a studio left open for days has to ask.
    timer = window.setInterval(() => void found.update().catch(() => {}), HOUR);
  }, console.error);
  return () => clearInterval(timer);
}
