/** Keeps a copy of the studio in the browser, so it opens without internet, and says when a newer one is ready. */
import { useStudio } from '../model/store.ts';
import { isRecording } from './recording.ts';
import { toast, toastError, useTransportState } from './session.ts';
import { isBringing, settled, useApp } from './song.ts';
import { useWork } from './toast.ts';

const HOUR = 3_600_000;

/** Whether something is being worked on that a reload would stop. */
export const isWorking = (): boolean => {
  const { busy, asking } = useApp.getState();
  return !!busy || isBringing() || (!!asking && asking !== 'lost') || useWork.getState().running > 0;
};

/** A message now would come at a bad time: something isn't saved, is being recorded, or is still being worked on. */
const inTheMiddle = (): boolean => {
  const { screen, save } = useApp.getState();
  return isWorking() || isRecording() || (screen === 'studio' && (useStudio.getState().dirty || save !== 'saved'));
};

/** Whether a reload loses nothing. The song may have changed since the message appeared, so it is saved first. */
async function canReload(): Promise<boolean> {
  if (!await settled()) return false;
  const working = isWorking();
  if (working) toast({ text: 'Something is still being worked on, and a reload would stop it. The new version is offered again when that is done.' });
  return !working;
}

/**
 * Tell it at the first quiet moment, and again when the reload wasn't possible, or an hour after somebody closed the
 * message. `bring` gets the new version ready.
 */
export function offerUpdate(bring: () => Promise<void>, reload: () => void): void {
  const again = () => offerUpdate(bring, reload);
  const update = async (): Promise<boolean> => {
    if (!await canReload()) return false;
    const busy = { text: 'Getting the newest version', fraction: 0 };
    useApp.setState({ busy });
    try {
      await bring();
    } finally {
      if (useApp.getState().busy === busy) useApp.setState({ busy: null });
    }
    // That can take half a minute, in which the studio could be used: something may be recording or coming in by now.
    if (!await canReload()) return false;
    reload();
    return true;
  };
  const off: (() => void)[] = [];
  const tell = () => {
    if (inTheMiddle()) return;
    for (const stop of off.splice(0)) stop();
    toast({
      text: 'A newer version of the studio is ready.',
      closed: () => { setTimeout(again, HOUR); },
      actions: [{ label: 'Reload to update', run: () => { update().catch((e) => { toastError(e); return false; }).then((ok) => { if (!ok) again(); }); } }],
    });
  };
  off.push(useStudio.subscribe(tell), useApp.subscribe(tell), useWork.subscribe(tell), useTransportState.subscribe(tell));
  tell();
}

const seconds = (n: number) => new Promise<void>((done) => { setTimeout(done, n * 1000); });
/** Resolves once the worker is in one of these states, or after some seconds. */
const reaches = (worker: ServiceWorker, states: ServiceWorkerState[], limit: number): Promise<void> => Promise.race([seconds(limit), new Promise<void>((done) => {
  const look = () => { if (states.includes(worker.state)) done(); };
  worker.addEventListener('statechange', look);
  look();
})]);

/**
 * Let the newest version in, so that a reload brings it. The one that was waiting when the message appeared may be
 * an old one by now: the browser looks for newer ones at the same moment, and a click used to end on the one in between.
 */
export async function bringNewest(found: Pick<ServiceWorkerRegistration, 'update' | 'installing' | 'waiting'>): Promise<void> {
  // Without internet it fails, and what is here already is the newest there is.
  await Promise.race([found.update().catch(() => {}), seconds(10)]);
  if (found.installing) await reaches(found.installing, ['installed', 'activating', 'activated', 'redundant'], 30);
  // None is waiting when another tab has let it in: then a reload is all it takes.
  for (let tries = 0; found.waiting && tries < 3; tries++) {
    const next = found.waiting;
    next.postMessage('update');
    // Reloading before it is in charge would bring the old version once more.
    await reaches(next, ['activated', 'redundant'], 10);
    if (next.state === 'activated') break;
  }
}

/**
 * Before a song comes in from BandLab: the studio this browser kept may be weeks old, and its importer with it. True
 * when a newer one took over, so the page has to load again. A first visit came fresh from the internet.
 */
export async function newerCameIn(workers: Pick<ServiceWorkerContainer, 'controller' | 'getRegistration'> | undefined = navigator.serviceWorker): Promise<boolean> {
  const mine = workers?.controller;
  const found = mine && await workers!.getRegistration();
  if (!found) return false;
  await bringNewest(found);
  return found.active !== mine;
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
    offerUpdate(() => bringNewest(found), () => location.reload());
  };
  workers.register('./sw.js').then((found) => {
    if (found.waiting) ready(found);
    const watch = () => {
      const worker = found.installing;
      worker?.addEventListener('statechange', () => { if (worker.state === 'installed') ready(found); });
    };
    // It may have begun before anyone could listen.
    watch();
    found.addEventListener('updatefound', watch);
    // The browser looks for a newer one when the page opens; a studio left open for days has to ask.
    timer = window.setInterval(() => void found.update().catch(() => {}), HOUR);
  }, console.error);
  return () => clearInterval(timer);
}
