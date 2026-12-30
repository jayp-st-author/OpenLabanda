/**
 * Takes a song straight from the exporter's window on bandlab.com, without a file in between. The
 * sender is exporter/core.js; the messages are listed in docs/bandlab-format.md.
 */
import type { BandlabExport } from './bandlab/import.ts';
import type { OnProgress } from './types.ts';

// Only a local test studio may receive songs from the emulator's stand-in.
const local = globalThis.location?.hostname === 'localhost' && document.documentElement?.dataset.openlabanda;
export const BANDLAB = local && /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(local) ? local : 'https://www.bandlab.com';
/** How long BandLab's tab may take to start sending, in ms. */
const START_LIMIT = 90_000;
export const filePath = /^(?:(?:samples|renders)\/[\w-]+|mixdown|cover)\.[a-z0-9]{1,5}$/;

export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What ended a transfer: there is no other tab, it stopped, it sent nonsense, it is gone, or it never began. BandLab's tab
 * may also have gone to another page, or somebody is choosing songs there. Then more can follow.
 */
export type End = 'unreachable' | 'cancelled' | 'odd' | 'closed' | 'silent' | 'left' | 'choosing';
export interface Line {
  post(message: object): void;
  /** Hear no more. */
  stop(): void;
}

/**
 * The line to BandLab's tab, which opened this one or was opened by it. It answers only to that window, and only while it
 * shows BandLab. `hear` gets its messages and refuses one by returning false, which ends the transfer. Until
 * `begun`, the other side is told every second that this one is ready, along with what `can` says. `over` hears once what ended it.
 */
export function connect(win: Window, hear: (data: Json) => boolean | void, begun: () => boolean, over: (end: End) => void, sender = win.opener as Window | null, can: object = {}): Line | null {
  // A frame with BandLab's page could sit in anybody's site.
  if (!sender || sender.closed || sender.parent !== sender) { over('unreachable'); return null; }
  const post = (message: object) => sender.postMessage({ openlab: 1, ...message }, BANDLAB);
  let since = Date.now();
  const stop = () => {
    win.clearInterval(watch);
    win.removeEventListener('message', onMessage);
    win.removeEventListener('pagehide', leave);
  };
  const end = (why: End) => { stop(); over(why); };
  const leave = () => { post({ type: 'cancel' }); stop(); };
  const onMessage = (event: MessageEvent<unknown>) => {
    const { data } = event;
    if (event.source !== sender || event.origin !== BANDLAB || !isObject(data) || data.openlab !== 1) return;
    if (data.type === 'cancel') end(data.why === 'left' || data.why === 'choosing' ? data.why : 'cancelled');
    // It is still looking up which songs to send.
    else if (data.type === 'busy') since = Date.now();
    else if (hear(data) === false) { post({ type: 'cancel' }); end('odd'); }
  };
  win.addEventListener('message', onMessage);
  win.addEventListener('pagehide', leave);
  const watch = win.setInterval(() => {
    if (sender.closed) end('closed');
    else if (begun()) return;
    else if (Date.now() - since >= START_LIMIT) { post({ type: 'cancel' }); end('silent'); }
    else post({ type: 'ready', again: true, ...can }); // it may not have been listening yet
  }, 1000);
  post({ type: 'ready', ...can });
  return { post, stop };
}

/**
 * Waits for the exporter in `tab`, which this page opened. `receiveLibrary` then answers it. False when the tab is gone
 * or `signal` ended it. The extension's own greeting on a page that loads counts only while `isExpected`; a press always does.
 */
export function awaitHello(win: Window, tab: Window | null, signal: AbortSignal, isExpected: (sender: Window, chosen?: string[]) => boolean = () => true): Promise<boolean> {
  return new Promise((resolve) => {
    const over = (isThere: boolean) => {
      win.clearInterval(watch);
      win.removeEventListener('message', onMessage);
      signal.removeEventListener('abort', give);
      resolve(isThere);
    };
    const give = () => over(false);
    const onMessage = ({ source, origin, data }: MessageEvent<unknown>) => {
      if (origin !== BANDLAB || !isObject(data) || data.openlab !== 1 || data.type !== 'hello') return;
      // Gecko grants a blocked popup asynchronously. Only its own top-level child can supply the missing handle.
      if (!source) return;
      const sender = source as Window;
      if (tab ? sender !== tab : sender.opener !== win || sender.parent !== sender) return;
      const chosen = Array.isArray(data.chosen) && data.chosen.every((id) => typeof id === 'string') ? data.chosen : undefined;
      if (isExpected(sender, chosen) || tab && data.quiet !== true) over(true);
    };
    win.addEventListener('message', onMessage);
    signal.addEventListener('abort', give);
    const deadline = Date.now() + 15_000;
    const watch = win.setInterval(() => { if (tab ? tab.closed : Date.now() >= deadline) give(); }, 1000);
    if (signal.aborted) give();
  });
}

/** A copy of our own: the other tab may close, or need the memory, once we say we have it. */
export const ownCopy = async (blob: Blob): Promise<Blob> => new Blob([await blob.arrayBuffer()], { type: blob.type });

const CANCELLED = 'The export was cancelled in BandLab\'s tab.';
const TEXT: Record<End, string> = {
  unreachable: 'BandLab\'s tab can\'t be reached. Start the exporter there again, or let it save a file and open that here.',
  cancelled: CANCELLED, left: CANCELLED, choosing: CANCELLED,
  odd: 'BandLab\'s tab sent something OpenLabanda.Studio doesn\'t understand. Get the newest exporter and reload this page, then try again.',
  closed: 'BandLab\'s tab was closed before the song was complete. Open the project there and start the exporter again.',
  silent: 'BandLab\'s tab didn\'t send the song. Go back to it and start the export again, or save the song as a file there and open that here.',
};

/**
 * Call once, when the address ends in #receive. Rejects when the transfer is cancelled, breaks off or
 * doesn't start.
 */
export function receiveBandlab(win: Window, onProgress: OnProgress = () => {}): Promise<BandlabExport> {
  return new Promise((resolve, reject) => {
    let song: BandlabExport | null = null;
    let total = 0;

    async function take(path: string, blob: Blob, into: BandlabExport): Promise<void> {
      into.files.set(path, await ownCopy(blob));
      const count = into.files.size;
      onProgress(total ? Math.min(1, count / total) : 0, total ? `Receiving the song, ${count} of ${total}` : 'Receiving the song');
      line!.post({ type: 'got', path });
    }

    const line = connect(win, (data) => {
      if (data.type === 'begin') {
        if (song || !isObject(data.manifest) || !isObject(data.revision)) return false;
        song = { manifest: data.manifest, revision: data.revision, files: new Map() };
        if (typeof data.total === 'number' && data.total > 0) total = data.total;
        onProgress(0, 'Receiving the song');
      } else if (data.type === 'file') {
        // A path can come twice, when a song has two tracks with one id. The last one counts, as in a ZIP.
        const { path, blob } = data;
        if (!song || typeof path !== 'string' || !filePath.test(path) || !(blob instanceof Blob)) return false;
        take(path, blob, song).catch(() => {
          line!.post({ type: 'cancel' });
          line!.stop();
          reject(new Error('A part of the song could not be read. This device may be out of memory. Close other tabs and try again.'));
        });
      } else if (data.type === 'end') {
        const { problems, files } = data;
        if (!song || !Array.isArray(problems) || !isObject(files)) return false;
        line!.stop();
        song.manifest = { ...song.manifest, files, problems: problems.filter((p) => typeof p === 'string') };
        resolve(song);
      }
      return true;
    }, () => !!song, (end) => reject(new Error(TEXT[end])));
    if (line) onProgress(0, 'Waiting for BandLab\'s tab');
  });
}
