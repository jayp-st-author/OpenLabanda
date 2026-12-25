/**
 * Takes a song straight from the exporter's window on bandlab.com, without a file in between. The
 * sender is exporter/core.js; the messages are listed in docs/bandlab-format.md.
 */
import type { BandlabExport } from './bandlab/import.ts';
import type { OnProgress } from './types.ts';

const BANDLAB = 'https://www.bandlab.com';
/** How long BandLab's tab may take to start sending, in ms. */
const START_LIMIT = 90_000;
const filePath = /^(?:(?:samples|renders)\/[\w-]+|mixdown)\.[a-z0-9]{1,5}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Call once, when the address ends in #receive. It answers only to the window that opened this one,
 * and only while that window shows BandLab. Rejects when the transfer is cancelled, breaks off or
 * doesn't start.
 */
export function receiveBandlab(win: Window, onProgress: OnProgress = () => {}): Promise<BandlabExport> {
  return new Promise((resolve, reject) => {
    const sender = win.opener as Window | null;
    if (!sender || sender.closed) {
      reject(new Error('BandLab\'s tab can\'t be reached. Start the exporter there again, or let it save a file and open that here.'));
      return;
    }
    const post = (message: object) => sender.postMessage({ openlab: 1, ...message }, BANDLAB);
    let song: BandlabExport | null = null;
    let total = 0;
    const since = Date.now();

    const stop = () => {
      win.clearInterval(watch);
      win.removeEventListener('message', onMessage);
      win.removeEventListener('pagehide', leave);
    };
    const fail = (text: string) => { stop(); reject(new Error(text)); };
    const refuse = () => {
      post({ type: 'cancel' });
      fail('BandLab\'s tab sent something OpenLabanda.Studio doesn\'t understand. Get the newest exporter and reload this page, then try again.');
    };
    const leave = () => { post({ type: 'cancel' }); stop(); };

    async function take(path: string, blob: Blob, into: BandlabExport): Promise<void> {
      // A copy of our own: the other tab may close, or need the memory, once we say we have it.
      const copy = new Blob([await blob.arrayBuffer()], { type: blob.type });
      into.files.set(path, copy);
      const count = into.files.size;
      onProgress(total ? Math.min(1, count / total) : 0, total ? `Receiving the song, ${count} of ${total}` : 'Receiving the song');
      post({ type: 'got', path });
    }

    const onMessage = (event: MessageEvent<unknown>) => {
      const { data } = event;
      if (event.source !== sender || event.origin !== BANDLAB || !isObject(data) || data.openlab !== 1) return;
      if (data.type === 'cancel') fail('The export was cancelled in BandLab\'s tab.');
      else if (data.type === 'begin') {
        if (song || !isObject(data.manifest) || !isObject(data.revision)) return refuse();
        song = { manifest: data.manifest, revision: data.revision, files: new Map() };
        if (typeof data.total === 'number' && data.total > 0) total = data.total;
        onProgress(0, 'Receiving the song');
      } else if (data.type === 'file') {
        // A path can come twice, when a song has two tracks with one id. The last one counts, as in a ZIP.
        const { path, blob } = data;
        if (!song || typeof path !== 'string' || !filePath.test(path) || !(blob instanceof Blob)) return refuse();
        take(path, blob, song).catch(() => {
          post({ type: 'cancel' });
          fail('A part of the song could not be read. This device may be out of memory. Close other tabs and try again.');
        });
      } else if (data.type === 'end') {
        const { problems, files } = data;
        if (!song || !Array.isArray(problems) || !isObject(files)) return refuse();
        stop();
        song.manifest = { ...song.manifest, files, problems: problems.filter((p) => typeof p === 'string') };
        resolve(song);
      }
    };

    win.addEventListener('message', onMessage);
    win.addEventListener('pagehide', leave);
    const watch = win.setInterval(() => {
      if (sender.closed) fail('BandLab\'s tab was closed before the song was complete. Open the project there and start the exporter again.');
      else if (song) return;
      else if (Date.now() - since >= START_LIMIT) {
        post({ type: 'cancel' });
        fail('BandLab\'s tab didn\'t send the song. Go back to it and start the export again, or save the song as a file there and open that here.');
      } else post({ type: 'ready', again: true }); // it may not have been listening yet
    }, 1000);
    onProgress(0, 'Waiting for BandLab\'s tab');
    post({ type: 'ready' });
  });
}
