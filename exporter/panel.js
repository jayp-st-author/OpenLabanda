/** The small window on bandlab.com. It explains, asks, and shows progress; core.js does the work. */
import { awake, createTimers, exportLibrary, exportSong, knock, libraryPace, listSongs, revisionIdFrom, signIn, tabSink, userIdFrom, zipSink } from './core.js';

/** Where the song is sent. Change this to use your own copy of OpenLabanda.Studio, then run bundle.mjs. */
const OPENLAB = 'https://openlabanda.studio/';

const README = 'https://github.com/jayp-st-author/OpenLabanda/tree/main/exporter#what-it-accesses';

// Rough sizes of a song in MB, to say how much room is needed: as it first plays, and with every track's WAV.
const FIRST = 110;
const WHOLE = 250;
const inGB = (/** @type {number} */ mb) => `about ${(mb / 1000).toFixed(1)} GB`;

const css = `
:host { all: initial; color-scheme: dark; }
section { display: flex; flex-direction: column; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; box-sizing: border-box;
  width: min(400px, calc(100vw - 32px)); max-height: calc(100vh - 32px); padding: 20px 20px 12px;
  background: #171412; color: #f3eadb; border: 1px solid #6b6055; border-radius: 8px; font: 15px/1.5 system-ui, sans-serif; }
.words { display: flex; flex-direction: column; min-height: 0; overflow: auto; }
.words * { flex: none; }
.flat { display: contents; }
[hidden] { display: none !important; }
h2 { margin: 0 0 8px; font-size: 18px; outline: none; }
p, ul { margin: 0 0 12px; } ul { padding-left: 20px; } a { color: #b9a5f0; }
label { display: block; margin-bottom: 4px; }
input, select { box-sizing: border-box; width: 100%; margin-bottom: 12px; padding: 8px; font: inherit; color: inherit; background: #0f0d0b; border: 1px solid #8a7d6f; border-radius: 4px; }
progress { width: 100%; height: 8px; margin-bottom: 12px; accent-color: #b9a5f0; }
button { margin: 0 8px 8px 0; padding: 8px 14px; font: inherit; color: inherit; background: none; border: 1px solid #8a7d6f; border-radius: 4px; cursor: pointer; }
button:disabled { opacity: .5; cursor: default; }
.find { display: flex; }
.find select { flex: 1; min-width: 0; margin: 0 8px 8px 0; }
.words .songs { flex: 0 1 auto; min-height: 90px; overflow: auto; list-style: none; padding: 0; }
.songs label { display: flex; gap: 8px; margin: 0; padding: 4px; overflow-wrap: anywhere; }
.songs span { flex: 1; min-width: 0; }
.songs small { color: #b0a493; }
.songs p { margin: 0 4px 8px 30px; overflow-wrap: anywhere; }
.short { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.songs input { flex: none; width: 18px; height: 18px; margin: 2px 0 0; accent-color: #b9a5f0; }
button.main { color: #171412; background: #b9a5f0; border-color: #b9a5f0; font-weight: 600; }
:focus-visible { outline: 2px solid #b9a5f0; outline-offset: 2px; }
.error { color: #b9a5f0; }
@media (max-height: 700px) { section { padding: 14px 16px 6px; font-size: 14px; line-height: 1.4; } }`;

const ID = 'openlabanda-exporter';

/**
 * Opens the window. If the studio opened this tab and waits for the songs, they all go there without another press. On the
 * page of one song it is that song that is meant.
 * @param {any} win @param {any} [settings] replaces addresses (`openlab`, `base`, ...), timing and `getHeaders`
 */
export function openPanel(win = globalThis, settings = {}) {
  // From quiet.js: the extension runs this on every page, and nobody has pressed anything.
  const isQuiet = win.openlabandaQuiet === true;
  delete win.openlabandaQuiet;
  if (win.location.hostname !== 'www.bandlab.com') return isQuiet ? undefined : win.alert('Open your project or your Library on www.bandlab.com first, then start the exporter there.');
  const open = win.document.getElementById(ID);
  // The studio would wait for a window that is busy, or that somebody is choosing songs in.
  if (open && !open.quit) return isQuiet ? undefined : open.focus();
  if (win.opener && !revisionIdFrom(win.location.href)) {
    knock(win, settings.openlab ?? OPENLAB, isQuiet).then(
      (asked) => { if (asked || !isQuiet) showPanel(win, settings, asked); },
      (error) => { if (!isQuiet) win.alert(error.message); },
    );
  } else if (!isQuiet) showPanel(win, settings, null);
}

/** @param {any} win @param {any} settings @param {{ deleted: string[], chosen?: string[] } | null} asked the answer of the studio that waits for this tab */
function showPanel(win, settings, asked) {
  const doc = win.document;
  const open = doc.getElementById(ID);
  if (open && !(asked && open.quit)) return open.focus();
  open?.quit();

  const el = (/** @type {string} */ tag, /** @type {any} */ props = {}, /** @type {any[]} */ ...children) => {
    const node = Object.assign(doc.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const host = el('div', { id: ID, tabIndex: -1 });
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];

  const isLibrary = !!asked || /^\/library(\/|$)/.test(win.location.pathname);
  const heading = el('h2', { id: 'title', tabIndex: -1, textContent: `Bring ${isLibrary ? 'your songs' : 'this song'} to OpenLabanda.Studio` });
  const link = el('input', { id: 'link', type: 'url' });
  const address = el('div', { hidden: !!revisionIdFrom(win.location.href) },
    el('label', { htmlFor: 'link', textContent: 'Address of the project' }), link);
  const choice = el('div', { className: 'flat', hidden: true });
  const about = el('div', {},
    el('p', { textContent: `This copies ${isLibrary ? '' : 'one of '}your own BandLab projects to OpenLabanda.Studio in a new tab, and changes nothing in ${isLibrary ? 'them' : 'it'}.` }),
    el('p', { textContent: 'Your sign-in is used only for BandLab, and only while this window is open.' }),
    el('p', {},
      el('span', { textContent: 'BandLab\'s terms restrict automated tools, so using this one is your decision. ' }),
      el('a', { href: README, target: '_blank', rel: 'noreferrer', textContent: 'What it does' })));
  const intro = el('div', { className: isLibrary ? 'flat' : '' }, about, isLibrary ? choice : address);
  const bar = el('progress', { max: 1, value: 0, hidden: true });
  bar.setAttribute('aria-label', 'Export progress');
  const status = el('p', { hidden: true });
  status.setAttribute('role', 'status');
  // What happens inside a song, which nobody wants read out file by file.
  const detail = el('p', { className: 'short', hidden: true });
  const room = el('p', { hidden: true });
  const problemList = el('ul', { hidden: true });
  const send = el('button', { type: 'button', className: 'main', textContent: isLibrary ? 'Bring songs over' : 'Export this song', disabled: isLibrary });
  const save = el('button', { type: 'button', hidden: isLibrary, textContent: 'Save as a file instead' });
  const choose = el('button', { type: 'button', hidden: true, textContent: 'Choose songs instead' });
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  // The buttons are always in sight. In a library only the list of songs scrolls, unless the window is too low even for that.
  const panel = el('section', {}, el('div', { className: 'words' }, heading, intro, bar, status, detail, room, problemList), el('div', {}, send, save, choose, cancel));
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

  const closed = new AbortController();
  /** Ends the list: along with this window, or with what runs, unless songs are to be chosen from it. */
  const cut = new AbortController();
  /** Ends what runs, but the studio's tab keeps waiting for this one. */
  const pause = (/** @type {'left' | 'choosing'} */ why) => running?.abort(Object.assign(new DOMException('Stopped.', 'AbortError'), { why }));
  const onLeave = () => pause('left');
  const leave = () => {
    if (running) return running.abort();
    closed.abort();
    cut.abort();
    host.remove();
  };
  cancel.addEventListener('click', leave);
  choose.addEventListener('click', () => pause('choosing'));
  panel.addEventListener('keydown', (/** @type {any} */ e) => {
    e.stopPropagation(); // keep the page's shortcuts out of it
    if (e.key === 'Escape' && !running) leave();
  });

  const setBusy = (/** @type {boolean} */ busy) => {
    intro.hidden = send.hidden = busy;
    save.hidden = busy || isLibrary;
    choose.hidden = true;
    bar.hidden = !busy;
    detail.hidden = !(busy && isLibrary);
    cancel.textContent = !busy ? 'Close' : isLibrary ? 'Stop' : 'Cancel';
    if (busy) {
      problemList.hidden = true;
      problemList.replaceChildren();
      win.addEventListener('beforeunload', warn);
      win.addEventListener('pagehide', onLeave);
    } else {
      win.removeEventListener('beforeunload', warn);
      win.removeEventListener('pagehide', onLeave);
    }
    cancel.focus();
  };

  async function run(/** @type {boolean} */ toFile) {
    if (running) return;
    // Read now: saving, or opening another project, changes the page's address.
    const revisionId = revisionIdFrom(address.hidden ? win.location.href : link.value);
    if (!revisionId) {
      address.hidden = false;
      show('This isn\'t the address of a project. Open the project in BandLab\'s studio and copy its address from there.', true);
      return link.focus();
    }
    const job = running = new AbortController();
    const { signal } = job;
    // This page goes to the background as soon as OpenLabanda.Studio's tab opens.
    const timers = createTimers(win);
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
            suggestedName: 'bandlab-song.zip', types: [{ description: 'Song for OpenLabanda.Studio', accept: { 'application/zip': ['.zip'] } }],
          });
          disk = await file.createWritable();
        }
      } catch (error) {
        running = null;
        timers.end();
        if (/** @type {any} */ (error)?.name !== 'AbortError') show('The file could not be created there. Choose another folder.', true);
        return;
      }
      sink = zipSink(disk
        ? (bytes) => disk.write(bytes).catch(() => { throw new Error('The file could not be written. Check that the disk has enough free space.'); })
        : (bytes) => parts.push(new Blob([/** @type {any} */ (bytes)])));
    } else {
      const openlab = settings.openlab ?? OPENLAB;
      // During the click itself, or the browser takes it for an unwanted pop-up.
      const tab = win.open(`${openlab}#receive`, '_blank');
      if (!tab) {
        running = null;
        timers.end();
        return show('The browser blocked OpenLabanda.Studio\'s tab. Allow pop-ups for this page and try again, or save the song as a file instead.', true);
      }
      sink = tabSink(win, tab, openlab, job, closed.signal, undefined, timers.every);
    }
    setBusy(true);
    // The page's own API headers. They live in this variable while the export runs, and nowhere else.
    /** @type {Record<string, string> | undefined} */
    let headers;
    let isDone = false;
    try {
      const { title, problems } = await exportSong({
        revisionId, signal, sink, every: timers.every,
        getHeaders: async (s) => headers = await signIn(win, revisionId, s, { refused: headers?.Authorization, every: timers.every, now: settings.now }),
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
      const where = toFile ? 'saved' : 'in OpenLabanda.Studio';
      show(problems.length ? `'${title}' is ${where}, but some parts are missing. You can still open it.`
        : toFile ? `'${title}' is saved. Open it in OpenLabanda.Studio with Import from BandLab.`
          : `'${title}' is in OpenLabanda.Studio. Go on in its tab.`);
      problemList.hidden = !problems.length;
      problemList.append(...problems.map((p) => el('li', { textContent: p })));
    } catch (error) {
      await disk?.abort().catch(() => {});
      const { name, message } = /** @type {Error} */ (error);
      const isCancelled = signal.aborted && name === 'AbortError';
      const isTab = signal.aborted && !isCancelled;
      // Tells OpenLabanda.Studio's tab, if there is one and it doesn't know yet.
      job.abort(error);
      if (isCancelled) show('Cancelled. Nothing was saved.');
      else show(isTab ? `${message} Try again, or save the song as a file instead.` : message, true);
    } finally {
      running = null;
      timers.end();
      setBusy(false);
      // Finished: what is left is reading the result. Otherwise it can be tried again.
      if (isDone) intro.hidden = send.hidden = save.hidden = true;
    }
  }

  // What the list and the songs share: how fast BandLab is asked, and the page's own API headers, which live only here.
  const pace = libraryPace();
  /** @type {Record<string, string> | undefined} */
  let headers;
  const headersFor = (/** @type {import('./core.js').Every} */ every, /** @type {(() => number) | undefined} */ now) => (
    async (/** @type {AbortSignal} */ s, /** @type {boolean} */ again, /** @type {string | undefined} */ id = undefined) => (
      headers = await signIn(win, id, s, { refused: again ? headers?.Authorization : undefined, every, now })));

  /** The songs in the list, by their id. `why` is what went wrong. @type {Map<string, { song: import('./core.js').Song, isMine: boolean, isShared: boolean, box: any, row: any, note: any, why: any }>} */
  const rows = new Map();
  let isListed = false;
  const list = el('ul', { className: 'songs' });
  list.setAttribute('aria-label', 'Your songs');
  const need = el('p');
  const find = el('input', { id: 'find', type: 'search', placeholder: 'Find a song', hidden: true });
  find.setAttribute('aria-label', 'Find a song');
  const whose = el('select', { id: 'whose' }, ...[['all', 'All'], ['mine', 'Mine'], ['shared', 'Collaborations']].map(([value, textContent]) => el('option', { value, textContent })));
  whose.setAttribute('aria-label', 'Which songs to show');
  const isWanted = (/** @type {any} */ r) => (whose.value === 'mine' ? r.isMine : whose.value === 'shared' ? r.isShared : true);
  const isShown = (/** @type {any} */ r) => isWanted(r) && r.song.title.toLowerCase().includes(find.value.trim().toLowerCase());
  // A search only finds a song. The choice above the list also says which ones come over.
  const chosen = () => [...rows.values()].filter((r) => r.box.checked && isWanted(r));
  const count = () => {
    const { length } = chosen();
    const missing = chosen().filter(({ note }) => !note.textContent).length;
    need.textContent = missing ? `They need ${inGB(missing * FIRST)} of space to play, and ${inGB(missing * WHOLE)} in total with BandLab's sound of every track.`
      : length ? 'These are all there already.' : 'Choose the songs to bring over.';
    send.textContent = `Bring ${length} ${length === 1 ? 'song' : 'songs'} over`;
    send.disabled = !length || !isListed;
  };

  const refresh = () => {
    for (const r of rows.values()) r.row.hidden = !isShown(r);
    count();
  };
  const tick = (/** @type {string} */ textContent, /** @type {boolean} */ checked) => {
    const button = el('button', { type: 'button', textContent });
    // They follow what is shown, so 'Untick all' and a word choose just the songs with that word.
    button.addEventListener('click', () => {
      for (const r of rows.values()) if (isShown(r)) r.box.checked = checked;
      count();
    });
    return button;
  };

  function addSong(/** @type {{ id: string, title: string, modifiedOn: string, isMine: boolean, others: string[] }} */ { id, title, modifiedOn, isMine, others }) {
    if (rows.has(id)) return;
    const isDeleted = !!asked?.deleted.includes(id);
    const box = el('input', { type: 'checkbox', checked: asked?.chosen ? asked.chosen.includes(id) : !isDeleted });
    const note = el('b');
    const why = el('p', { hidden: true });
    const name = el('span', {}, el('span', { className: 'short', title, textContent: title }));
    const date = new Date(modifiedOn);
    const dim = [Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { dateStyle: 'medium' }), others.length ? `with ${others.join(', ')}` : '', isDeleted ? '(deleted in OpenLabanda.Studio)' : ''].filter(Boolean).join(' ');
    if (dim) name.append(el('small', { className: 'short', textContent: dim }));
    const row = el('li', {}, el('label', {}, box, name, note), why);
    rows.set(id, { song: { id, title, modifiedOn }, isMine, isShared: others.length > 0, box, row, note, why });
    list.append(row);
  }

  /** Only BandLab's page knows who is signed in, and it says so in the addresses it asks for. */
  const findUser = () => userIdFrom(win.performance.getEntriesByType('resource').map((/** @type {any} */ { name }) => name));
  /** Looks at the page once a second until somebody is signed in. It asks BandLab for nothing. @returns {Promise<string>} */
  const waitForUser = () => new Promise((resolve) => {
    let looks = 0;
    const look = () => {
      const userId = findUser();
      if (userId) { stop(); resolve(userId); } else if (++looks === 10) {
        show('BandLab doesn\'t seem to be signed in on this page. Sign in here, and your songs come over by themselves. If you are signed in, open your Library, reload the page and press the bookmark again.');
      }
    };
    const timer = win.setInterval(look, 1000);
    const stop = () => { win.clearInterval(timer); cut.signal.removeEventListener('abort', stop); };
    cut.signal.addEventListener('abort', stop);
    look();
  });

  /** Resolves with what went wrong, or ''. */
  async function readList() {
    if (asked) show('Looking for your songs');
    const userId = findUser() ?? (asked && await waitForUser());
    if (!userId) return 'BandLab\'s page doesn\'t say whose songs to list. Open your Library on BandLab, reload that page, then press the button again.';
    show('Reading the list of your songs');
    // From here on, leaving the page would stop something.
    if (running) win.addEventListener('beforeunload', warn);
    const timers = createTimers(win);
    find.addEventListener('input', refresh);
    whose.addEventListener('change', refresh);
    list.addEventListener('change', count);
    choice.append(find, el('div', { className: 'find' }, whose, tick('Tick all', true), tick('Untick all', false)), list, need);
    let problem = '';
    try {
      for await (const songs of listSongs({
        userId, signal: cut.signal, every: timers.every, pace, say: show, getHeaders: headersFor(timers.every, settings.now), ...settings,
      })) {
        songs.forEach(addSong);
        find.hidden = rows.size <= 20;
        choice.hidden = !rows.size;
        refresh();
        show(`Reading the list of your songs, ${rows.size} so far`);
      }
    } catch (error) {
      problem = `The list of your songs could not be read${rows.size ? ' to its end' : ''}. ${/** @type {Error} */ (error).message}`;
    } finally { timers.end(); }
    // What is there can come over, also when the rest of the list is missing.
    isListed = !cut.signal.aborted;
    count();
    return problem;
  }
  const NONE = 'There are no songs in your Library.';
  const showList = (/** @type {string} */ problem) => {
    if (problem) show(problem, true);
    else if (rows.size) status.hidden = true;
    else show(NONE, true);
  };
  /** It goes on when songs are to be chosen from it. @type {Promise<string> | undefined} */
  let listing;

  /** The chosen songs. With `everything`, all of them as soon as they are listed, except those that were deleted in the studio. */
  async function runLibrary(everything = false) {
    if (running) return;
    const job = running = new AbortController();
    const { signal } = job;
    const openlab = settings.openlab ?? OPENLAB;
    host.quit = null;
    const line = new AbortController();
    // The studio's tab may have gone on to something else since. When another one is at it, a new tab says so.
    if (asked && !everything && !await knock(win, openlab, false, chosen().map(({ song }) => song.id ?? '')).catch(() => null)) asked = null;
    const tab = asked ? win.opener : win.open(`${openlab}#receive-library`, '_blank');
    if (!tab) {
      running = null;
      return show('The browser blocked OpenLabanda.Studio\'s tab. Allow pop-ups for this page and try again.', true);
    }
    const timers = createTimers(win);
    for (const { why } of rows.values()) why.hidden = true;
    setBusy(true);
    choose.hidden = !everything;
    bar.max = 1;
    bar.value = 0;
    detail.textContent = '';
    room.hidden = false;
    const kept = 'Everything that came over is kept.';
    room.textContent = `First every song comes over, then BandLab's sound of every track. Keep both tabs open. You can stop at any time. ${kept}`;
    const clock = awake(settings.now);
    pace.slowDowns = 0;
    let isDone = false;
    let hasAnswered = false;
    try {
      // Before the list, so that OpenLabanda.Studio hears that this tab is at work.
      const sink = tabSink(win, tab, openlab, job, asked ? AbortSignal.any([closed.signal, line.signal]) : closed.signal, clock, timers.every);
      if (everything) {
        // Signing in may lead to another page.
        win.removeEventListener('beforeunload', warn);
        signal.addEventListener('abort', () => { if (signal.reason?.why !== 'choosing') cut.abort(); });
        listing = readList();
        const problem = await Promise.race([listing, new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); })]);
        if (problem) throw new Error(problem);
        // A lost selection must never turn into permission to bring everything.
        if (asked?.chosen && !chosen().length) return pause('choosing');
      }
      let songs = chosen().map(({ song }) => song);
      if (!songs.length) {
        job.abort();
        return show(rows.size ? 'There is nothing to bring over. The songs in your Library were deleted in OpenLabanda.Studio. You can choose them here.' : NONE, true);
      }
      show(songs.some((s) => !s.revisionId) ? 'Looking up your songs' : 'Waiting for OpenLabanda.Studio\'s tab');
      const { came, stopped, failed } = await exportLibrary({
        songs, signal, every: timers.every, pace, sink, auto: asked ? everything && !asked.chosen : undefined,
        getHeaders: headersFor(timers.every, clock),
        onHave: ({ songs: there, free, need: missing }) => {
          hasAnswered = true;
          songs = songs.filter(({ revisionId }) => there[revisionId ?? '']?.done !== 'deleted');
          for (const { song, note } of rows.values()) if (there[song.revisionId ?? '']?.done === 'all') note.textContent = 'Already there';
          count();
          if (free === null || missing === undefined) return;
          const mb = missing * WHOLE;
          room.textContent += ` This browser has ${inGB(free / 1e6)} free for songs.`;
          if (free / 1e6 < mb) room.textContent += ` That may be too little, because ${inGB(mb)} may be needed. What fits comes over.`;
        },
        onProgress: ({ fraction, song, text }) => {
          bar.value = fraction;
          show(song);
          status.className = 'short'; // a song's name can be longer than the window
          detail.textContent = text;
        },
        ...settings,
      });
      isDone = !stopped && !failed.length;
      show(`${came} of ${songs.length} songs are in OpenLabanda.Studio.${stopped ? ` ${stopped} ${kept} The button goes on from there.` : failed.length ? ' Something is missing. The songs at the top of the list say what. The button tries that again.' : ' Go on in its tab.'}`, !!stopped);
      const missing = [];
      for (const { id = '', revisionId = id } of songs) {
        const { row, note, why } = /** @type {any} */ (rows.get(id));
        why.textContent = failed.filter((f) => f.revisionId === revisionId).map((f) => f.reason).join(' ');
        if (why.textContent) {
          why.hidden = row.hidden = false;
          missing.push(row);
        } else if (!stopped) note.textContent = 'Already there';
      }
      list.prepend(...missing);
      list.scrollTop = 0;
      count();
    } catch (error) {
      const { name, message } = /** @type {Error} */ (error);
      const isCancelled = signal.aborted && name === 'AbortError';
      const isTab = signal.aborted && !isCancelled;
      job.abort(error);
      if (signal.reason?.why === 'choosing') status.hidden = isListed;
      else show(`${isCancelled ? 'Stopped.' : message} ${kept} ${isListed || !cut.signal.aborted ? 'The button goes on from there.' : 'Close this and start the exporter again.'}${
        isTab && !hasAnswered && !asked ? ' If that tab shows its Library, it is an older version. Reload it first.' : ''}`, !isCancelled);
    } finally {
      running = null;
      timers.end();
      // Or it would tell the studio the next time that it was stopped.
      line.abort();
      // From now on another press may begin anew, but not while somebody chooses songs.
      if (signal.reason?.why !== 'choosing') host.quit = leave;
      setBusy(false);
      // What it does was read before the first time, and the list needs the space.
      about.hidden = room.hidden = true;
      if (isDone || (!isListed && cut.signal.aborted)) intro.hidden = send.hidden = true;
      else if (!isListed) void listing?.then((problem) => { if (!running) showList(problem); });
    }
  }

  if (asked) void runLibrary(true);
  else if (isLibrary) void readList().then(showList);
  send.addEventListener('click', () => (isLibrary ? runLibrary() : run(false)));
  save.addEventListener('click', () => run(true));
}
