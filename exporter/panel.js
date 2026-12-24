/** The small window on bandlab.com. It explains, asks, and shows progress; core.js does the work. */
import { exportSong, revisionIdFrom, tabSink, watchHeaders, zipSink } from './core.js';

/** Where the song is sent. Change this to use your own copy of OpenLab Studio, then run bundle.mjs. */
const OPENLAB = 'https://jayp-st-author.github.io/openlab-studio/';

const css = `
:host { all: initial; }
section { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; box-sizing: border-box;
  width: min(400px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto; padding: 20px;
  background: #171412; color: #f3eadb; border: 1px solid #6b6055; border-radius: 8px; font: 15px/1.5 system-ui, sans-serif; }
[hidden] { display: none !important; }
h2 { margin: 0 0 8px; font-size: 18px; outline: none; }
p, ul { margin: 0 0 12px; } ul { padding-left: 20px; }
label { display: block; margin-bottom: 4px; }
input { box-sizing: border-box; width: 100%; margin-bottom: 12px; padding: 8px; font: inherit; color: inherit; background: #0f0d0b; border: 1px solid #8a7d6f; border-radius: 4px; }
progress { width: 100%; height: 8px; margin-bottom: 12px; accent-color: #ffb000; }
button { margin: 0 8px 8px 0; padding: 8px 14px; font: inherit; color: inherit; background: none; border: 1px solid #8a7d6f; border-radius: 4px; cursor: pointer; }
button.main { color: #171412; background: #ffb000; border-color: #ffb000; font-weight: 600; }
:focus-visible { outline: 2px solid #ffb000; outline-offset: 2px; }
.error { color: #ffb000; }`;

/** @param {any} win @param {any} [settings] replaces addresses (`openlab`, `base`, ...) and timing */
export function openPanel(win = globalThis, settings = {}) {
  const doc = win.document;
  if (win.location.hostname !== 'www.bandlab.com') return win.alert('Open your project on www.bandlab.com first, then start the exporter there.');
  const open = doc.getElementById('openlab-exporter');
  if (open) return open.focus();

  const el = (/** @type {string} */ tag, /** @type {any} */ props = {}, /** @type {any[]} */ ...children) => {
    const node = Object.assign(doc.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const host = el('div', { id: 'openlab-exporter', tabIndex: -1 });
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];

  const heading = el('h2', { id: 'title', tabIndex: -1, textContent: 'Bring this song to OpenLab Studio' });
  const link = el('input', { id: 'link', type: 'url', value: revisionIdFrom(win.location.href) ? win.location.href : '' });
  const intro = el('div', {},
    el('p', { textContent: 'This copies one of your own BandLab projects to OpenLab Studio, which opens in a new tab. It will:' }),
    el('ul', {},
      el('li', { textContent: 'read the project, its clips and its finished mix' }),
      el('li', { textContent: 'ask BandLab for its normal WAV download of every track' }),
      el('li', { textContent: 'use the sign-in that this page sends with its own requests, only while this window is open and only for BandLab' }),
      el('li', { textContent: 'change nothing in the project. The song stays in your browser, on this computer' })),
    el('p', { textContent: 'It works slowly on purpose, so expect several minutes. Keep both tabs open.' }),
    el('p', { textContent: 'Use it only for projects that are yours. BandLab\'s terms restrict automated tools, so whether to use this one is your decision.' }),
    el('label', { htmlFor: 'link', textContent: 'Address of the project' }), link);
  const bar = el('progress', { max: 1, value: 0, hidden: true });
  bar.setAttribute('aria-label', 'Export progress');
  const status = el('p', { hidden: true });
  status.setAttribute('role', 'status');
  const problemList = el('ul', { hidden: true });
  const send = el('button', { type: 'button', className: 'main', textContent: 'Export this song' });
  const save = el('button', { type: 'button', textContent: 'Save as a file instead' });
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  const panel = el('section', {}, heading, intro, bar, status, problemList, send, save, cancel);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'title');
  root.append(panel);
  doc.body.append(host);
  heading.focus();

  /** @type {AbortController | null} */
  let running = null;
  const show = (/** @type {string} */ text, isError = false) => {
    status.hidden = false;
    status.className = isError ? 'error' : '';
    if (status.textContent !== text) status.textContent = text;
  };
  const warn = (/** @type {any} */ e) => e.preventDefault();

  // The page's own API headers. They live in this variable until the window closes, and nowhere else.
  /** @type {Record<string, string> | null} */
  let headers = null;
  const closed = new AbortController();
  const noSignIn = 'First, click something on BandLab\'s page that loads or saves, such as a project in your Library, so this window can see that you are signed in. Don\'t reload the page.';
  show(noSignIn);
  watchHeaders(win, closed.signal).then((seen) => {
    headers = seen;
    show('You are signed in. Ready when you are.');
  }, () => {});
  const leave = () => {
    if (running) return running.abort();
    closed.abort();
    headers = null;
    host.remove();
  };
  cancel.addEventListener('click', leave);
  panel.addEventListener('keydown', (/** @type {any} */ e) => {
    e.stopPropagation(); // keep the page's shortcuts out of it
    if (e.key === 'Escape' && !running) leave();
  });

  const setBusy = (/** @type {boolean} */ busy) => {
    intro.hidden = send.hidden = save.hidden = busy;
    bar.hidden = !busy;
    cancel.textContent = busy ? 'Cancel' : 'Close';
    if (busy) {
      problemList.hidden = true;
      problemList.replaceChildren();
      win.addEventListener('beforeunload', warn);
      win.addEventListener('pagehide', leave);
    } else {
      win.removeEventListener('beforeunload', warn);
      win.removeEventListener('pagehide', leave);
    }
    cancel.focus();
  };

  async function run(/** @type {boolean} */ toFile) {
    if (running) return;
    const revisionId = revisionIdFrom(link.value);
    if (!revisionId) {
      show('This isn\'t the address of a project. Open the project in BandLab\'s studio and copy its address from there.', true);
      return link.focus();
    }
    // Asked before anything opens, because the new tab would cover the request.
    if (!headers) return show(noSignIn, true);
    const job = running = new AbortController();
    const { signal } = job;
    /** @type {any} */
    let disk = null;
    /** @type {Blob[]} */
    const parts = [];
    /** @type {import('./core.js').Sink} */
    let sink;
    if (toFile) {
      try {
        if (win.showSaveFilePicker) {
          const file = await win.showSaveFilePicker({
            suggestedName: 'bandlab-song.zip', types: [{ description: 'Song for OpenLab Studio', accept: { 'application/zip': ['.zip'] } }],
          });
          disk = await file.createWritable();
        }
      } catch (error) {
        running = null;
        if (/** @type {any} */ (error)?.name !== 'AbortError') show('The file could not be created there. Choose another folder.', true);
        return;
      }
      sink = zipSink(disk
        ? (bytes) => disk.write(bytes).catch(() => { throw new Error('The file could not be written. Check that the disk has enough free space.'); })
        : (bytes) => parts.push(new Blob([/** @type {any} */ (bytes)])));
    } else {
      const address = settings.openlab ?? OPENLAB;
      // During the click itself, or the browser takes it for an unwanted pop-up.
      const tab = win.open(`${address}#receive`, '_blank');
      if (!tab) {
        running = null;
        return show('The browser blocked OpenLab\'s tab. Allow pop-ups for this page and try again, or save the song as a file instead.', true);
      }
      sink = tabSink(win, tab, address, job, closed.signal);
    }
    setBusy(true);
    let isDone = false;
    try {
      const { title, problems } = await exportSong({
        revisionId, signal, sink,
        getHeaders: async (s, again) => {
          if (again || !headers) headers = await watchHeaders(win, s);
          return headers;
        },
        onProgress: ({ done, total, text }) => { bar.max = total; bar.value = done; show(text); },
        ...settings,
      });
      if (disk) await disk.close();
      else if (toFile) {
        const url = win.URL.createObjectURL(new Blob(parts, { type: 'application/zip' }));
        el('a', { href: url, download: `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim() || 'bandlab-song'}.zip` }).click();
        win.setTimeout(() => win.URL.revokeObjectURL(url), 600_000);
      }
      isDone = true;
      const where = toFile ? 'saved' : 'in OpenLab Studio';
      show(problems.length ? `'${title}' is ${where}, but some parts are missing. You can still open it.`
        : toFile ? `'${title}' is saved. Open it in OpenLab Studio with Import from BandLab.`
          : `'${title}' is in OpenLab Studio. Go on in its tab.`);
      problemList.hidden = !problems.length;
      problemList.append(...problems.map((p) => el('li', { textContent: p })));
    } catch (error) {
      await disk?.abort().catch(() => {});
      const { name, message } = /** @type {Error} */ (error);
      const isCancelled = signal.aborted && name === 'AbortError';
      const isTab = signal.aborted && !isCancelled;
      // Tells OpenLab's tab, if there is one and it doesn't know yet.
      job.abort(error);
      if (isCancelled) show('Cancelled. Nothing was saved.');
      else show(isTab ? `${message} Try again, or save the song as a file instead.` : message, true);
    } finally {
      running = null;
      setBusy(false);
      // Finished: what is left is reading the result. Otherwise it can be tried again.
      if (isDone) {
        intro.hidden = send.hidden = save.hidden = true;
        headers = null;
      }
    }
  }
  send.addEventListener('click', () => run(false));
  save.addEventListener('click', () => run(true));
}
