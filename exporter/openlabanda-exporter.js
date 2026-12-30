// Made from core.js and panel.js by bundle.mjs. Change those, not this.
(() => {
'use strict';
/**
 * Brings BandLab projects to OpenLabanda.Studio: one straight into its tab or as a ZIP, or many one after the
 * other. This file does the talking; panel.js is what you see. Docs: README.md here and docs/bandlab-format.md.
 *
 * It never reads cookies or saved sign-in data. BandLab's API only answers calls that look like the
 * page's own, so `signIn` copies four headers from a call that BandLab's own page makes. They stay in
 * a variable and are sent to BandLab's API only.
 */

const GAP = 1200; // ms, at least, between two API calls
const POLL = 3000; // ms between looks at a track BandLab is preparing
const TRACK_LIMIT = 600_000; // ms to wait for one track
const MIX_LIMIT = 120_000; // ms to wait for the lossless mix, which BandLab may not offer
const TAB_LIMIT = 120_000; // ms OpenLabanda.Studio's tab may take to answer
const SIGN_IN_LIMIT = 20_000; // ms BandLab's page may take to make a call
const PAUSE = 60_000; // ms to wait when BandLab says "too many requests" without saying how long
const PAGE = 100; // songs to ask for at a time in the list of a library
const SMALL_PAGE = 30; // what BandLab's own page asks for, in case it refuses more
const LONGEST_PAUSE = 300_000; // ms; when BandLab asks for more, the export stops
const WAITS = [5, 10, 20, 40, 60, 120]; // seconds between tries while there is no connection, for a whole library
const TAKEN = 'Your songs are already coming over in another tab of OpenLabanda.Studio. Go on there, or stop there first.';
const ASLEEP = 90_000; // ms without a look at the clock. Browsers let timers in the background run once a minute

/**
 * Calls `f` every `ms` until the function it returns is called.
 * @typedef {(f: () => void, ms: number) => () => void} Every
 */

/** The page's own timers. Browsers slow them down in a tab that isn't in front. @param {any} win @returns {Every} */
const pageTimer = (win) => (f, ms) => {
  const timer = win.setInterval(f, ms);
  return () => win.clearInterval(timer);
};

/**
 * Timers that keep their pace in the background, because they run in a worker. Without one, and after
 * `end`, the page's own do the job.
 * @param {any} win @returns {{ every: Every, end: () => void }}
 */
function createTimers(win) {
  /** @type {Map<number, { f: () => void, ms: number, stop?: () => void }>} */
  const timers = new Map();
  let last = 0;
  let url = '';
  /** @type {any} */
  let worker = null;
  const onPage = (/** @type {any} */ timer) => { timer.stop ??= pageTimer(win)(timer.f, timer.ms); };
  const end = () => {
    worker?.terminate();
    worker = null;
    if (url) win.URL.revokeObjectURL(url);
    url = '';
    timers.forEach(onPage);
  };
  try {
    url = win.URL.createObjectURL(new Blob(['const t = {}; onmessage = ({ data: [id, ms] }) => { if (ms) t[id] = setInterval(postMessage, ms, id); else clearInterval(t[id]); }'], { type: 'text/javascript' }));
    worker = new win.Worker(url);
    worker.onmessage = (/** @type {any} */ { data }) => timers.get(data)?.f();
    worker.onerror = end;
  } catch { end(); }
  return {
    end,
    every(f, ms) {
      const id = ++last;
      const timer = { f, ms };
      timers.set(id, timer);
      if (worker) worker.postMessage([id, ms]); else onPage(timer);
      return () => {
        if (!timers.delete(id)) return;
        /** @type {any} */ (timer).stop?.();
        worker?.postMessage([id, 0]);
      };
    },
  };
}

/**
 * A clock that stands still while the computer sleeps, so nobody seems to have been silent for hours after that.
 * It has to be looked at more often than every ASLEEP.
 * @param {() => number} [now] @returns {() => number}
 */
function awake(now = Date.now) {
  let last = now();
  let slept = 0;
  return () => {
    const time = now();
    if (time - last > ASLEEP) slept += time - last;
    last = time;
    return time - slept;
  };
}

/** The project's revision id in a BandLab address, or null. @param {string} link */
function revisionIdFrom(link) {
  let url;
  try { url = new URL(link.trim(), 'https://www.bandlab.com'); } catch { return null; }
  if (!/^(www\.)?bandlab\.com$/.test(url.hostname)) return null;
  const path = url.pathname;
  const id = /\/(studio|mix-editor)\/?$/.test(path) ? url.searchParams.get('id')
    : /\/track\/[^/]+\/?$/.test(path) ? url.searchParams.get('revId')
      : /\/revision\/([^/]+)\/?$/.exec(path)?.[1];
  return id && /^[\w-]{6,64}$/.test(id) ? id : null;
}

/**
 * The id of the person who is signed in, from the addresses BandLab's page has asked for, or null. Other people's ids
 * are in some of those too, also in lists of songs, so an address that only oneself asks for comes before a list.
 * @param {string[]} addresses oldest first
 */
function userIdFrom(addresses) {
  const ids = (/** @type {string} */ what) => addresses.flatMap((address) => (
    new RegExp(`^https://www.bandlab.com/api/v[\\d.]+/users/([\\w-]{6,64})/(?:${what})`).exec(address)?.[1] ?? []));
  const own = ids('conversations/count|membership-plan');
  const lists = ids('songs\\?');
  return lists.findLast((id) => own.includes(id)) ?? own.at(-1) ?? lists.at(-1) ?? null;
}

/** A copy of BandLab's data without anything that could grant access. @returns {any} */
function withoutSecrets(/** @type {any} */ value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !/token|secret|passw|cookie|credential|api[-_]?key|jwt|session|^auth$|oauth|authoriz|authent/i.test(key))
      .map(([key, v]) => [key, withoutSecrets(v)]));
  }
  if (typeof value !== 'string') return value;
  return value
    .replace(/(https?:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/gi, (all, address) =>
      all.length === value.length || /(sig|signature|token|expires|policy|credential|key-pair-id|x-amz-\w+|x-goog-\w+)=/i.test(all) ? address : all)
    .replace(/\bBearer\s+[\w.~+/=-]{8,}/gi, '')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '');
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

/** @param {Uint8Array} bytes */
function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

/**
 * Writes a ZIP piece by piece: files are stored as they are, and only their names stay in memory.
 * @param {(bytes: Uint8Array) => unknown} write
 * @param {number} [at] bytes already written before the first file
 */
function createZip(write, at = 0) {
  const MAX = 0xffffffff;
  /** @type {Uint8Array[]} */
  const directory = [];
  /** Little-endian numbers given as [size in bytes, value]. @param {[number, number][]} fields */
  const pack = (fields, ...tail) => {
    const head = new DataView(new ArrayBuffer(fields.reduce((sum, [size]) => sum + size, 0)));
    let p = 0;
    for (const [size, v] of fields) {
      if (size === 2) head.setUint16(p, v, true);
      else if (size === 4) head.setUint32(p, v, true);
      else head.setBigUint64(p, BigInt(v), true);
      p += size;
    }
    const out = new Uint8Array(p + tail.reduce((sum, t) => sum + t.length, 0));
    out.set(new Uint8Array(head.buffer));
    for (const t of tail) { out.set(t, p); p += t.length; }
    return out;
  };
  const put = async (/** @type {Uint8Array} */ bytes) => { await write(bytes); at += bytes.length; };
  return {
    /** @param {string} path @param {Uint8Array} bytes under 4 GB */
    async add(path, bytes) {
      const name = new TextEncoder().encode(path);
      const start = at;
      const big = start >= MAX;
      /** version, flags (names are UTF-8), stored, time, date (1980-01-01), crc, size, size, name length
       * @type {[number, number][]} */
      const common = [[2, big ? 45 : 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc32(bytes)], [4, bytes.length], [4, bytes.length], [2, name.length]];
      await put(pack([[4, 0x04034b50], ...common, [2, 0]], name));
      await put(bytes);
      const extra = big ? pack([[2, 1], [2, 8], [8, start]]) : new Uint8Array();
      directory.push(pack([[4, 0x02014b50], [2, 45], ...common, [2, extra.length], [2, 0], [2, 0], [2, 0], [4, 0], [4, Math.min(start, MAX)]], name, extra));
    },
    async finish() {
      const start = at;
      for (const entry of directory) await put(entry);
      const size = at - start;
      const count = directory.length;
      if (start >= MAX || count >= 0xffff) {
        const end = at;
        await put(pack([[4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, size], [8, start]]));
        await put(pack([[4, 0x07064b50], [4, 0], [8, end], [4, 1]]));
      }
      const few = Math.min(count, 0xffff);
      await put(pack([[4, 0x06054b50], [2, 0], [2, 0], [2, few], [2, few], [4, size], [4, Math.min(start, MAX)], [2, 0]]));
    },
  };
}

/**
 * Asks the studio that opened this tab whether it waits for BandLab's songs. Nobody else can hear that or answer.
 * @param {any} win @param {string} address @param {boolean} [isQuiet] whether nobody has pressed anything. After a change of
 * page the studio may still be finishing a song, and a page that loads can wait for that. A person can't.
 * @param {string[]} [chosen] song ids when somebody chose them
 * @returns {Promise<{ deleted: string[], chosen?: string[] } | null>} the ids of songs that were deleted there, or null without an answer.
 * Rejects when another tab of the studio is at it.
 */
function knock(win, address, isQuiet = false, chosen) {
  const { opener } = win;
  if (!opener) return Promise.resolve(null);
  const { origin } = new URL(address);
  let tries = isQuiet ? 40 : 3;
  return new Promise((resolve, reject) => {
    const over = (/** @type {{ deleted: string[], chosen?: string[] } | null} */ answer) => {
      win.clearInterval(timer);
      win.removeEventListener('message', hear);
      resolve(answer);
    };
    const hear = (/** @type {any} */ { source, origin: from, data }) => {
      if (source !== opener || from !== origin || data?.openlab !== 1) return;
      if (data.type === 'taken') { reject(new Error(TAKEN)); over(null); }
      if (data.type === 'go') over({ deleted: Array.isArray(data.deleted) ? data.deleted : [], chosen: Array.isArray(data.chosen) ? data.chosen : undefined });
    };
    const hello = () => { if (tries-- > 0) opener.postMessage({ openlab: 1, type: 'hello', quiet: isQuiet, chosen }, origin); else over(null); };
    win.addEventListener('message', hear);
    const timer = win.setInterval(hello, isQuiet ? 1000 : 400);
    hello();
  });
}

/**
 * Where an export goes. `total` is how many files to expect at most.
 * @typedef {{
 *   begin: (manifest: any, revision: any, total: number) => unknown,
 *   file: (path: string, bytes: Uint8Array) => unknown,
 *   end: (manifest: any, isStopped?: boolean) => unknown,
 * }} Sink `isStopped` when BandLab wanted no more requests before everything was asked for
 *
 * Many songs over one line. `known` goes before anything is looked up: it answers with BandLab's ids of the songs that are there,
 * each with its version if that is complete and still the newest, or with null from an older studio, which wants all songs in
 * one `library`. That answers with what is already there, `song` is the sink of one of them.
 * @typedef {{
 *   known: (songs: Song[], auto?: boolean) => Promise<{ songs: Record<string, string | null>, free: number | null } | null>,
 *   library: (songs: { id?: string, revisionId: string, title: string }[], auto?: boolean) => Promise<{ songs: Record<string, { files: string[], done: 'no' | 'project' | 'all' | 'deleted' }>, free: number | null }>,
 *   song: (revisionId: string, part: Part) => Sink,
 *   finish: (stopped: string | null, failed: Failed[]) => void,
 * }} LibrarySink
 *
 * A song of a library. BandLab's list doesn't say its newest version, `revisionId`; `exportLibrary` looks that up when
 * it is missing, and notes it here with what BandLab says `about` the song.
 * @typedef {{ id?: string, revisionId?: string, title: string, modifiedOn?: string, about?: any }} Song
 * @typedef {'project' | 'renders'} Part
 * @typedef {{ revisionId: string, title: string, reason: string }} Failed with the song's `id` when its newest version isn't known
 */

/** @param {(bytes: Uint8Array) => unknown} write @returns {Sink} */
function zipSink(write) {
  const zip = createZip(write);
  const json = (/** @type {string} */ path, /** @type {any} */ value, indent = 0) =>
    zip.add(path, new TextEncoder().encode(JSON.stringify(value, null, indent)));
  return {
    begin: (_, revision) => json('revision.json', revision),
    file: (path, bytes) => zip.add(path, bytes),
    async end(manifest) {
      await json('manifest.json', manifest, 2);
      await zip.finish();
    },
  };
}

/**
 * Sends the export to OpenLabanda.Studio's tab, one file at a time. The other side is src/import/receive.ts. If
 * that tab can't go on, `stop` is aborted with the reason; aborting `stop` tells the tab. A tab that
 * is still loading then can't hear it yet, so it is told again when it is ready, until `closed`.
 * @param {any} win this window @param {any} tab OpenLabanda.Studio's window @param {string} address
 * @param {AbortController} stop @param {AbortSignal} [closed] @param {() => number} [now]
 * @param {Every} [every] @returns {Sink & LibrarySink}
 */
function tabSink(win, tab, address, stop, closed = new AbortController().signal, now = Date.now, every = pageTimer(win)) {
  const { origin } = new URL(address);
  const { signal } = stop;
  let ready = false;
  let begun = false;
  /** Whether the studio takes a list of songs that aren't looked up yet. An older one doesn't say. */
  let takesList = false;
  /** @type {{ what: string, since: number, resolve: (v?: any) => void, reject: (e: any) => void } | null} */
  let waiting = null;
  const post = (/** @type {any} */ message) => tab.postMessage({ openlab: 1, ...message }, origin);
  const fail = (/** @type {string} */ text) => stop.abort(new Error(text));
  const wait = (/** @type {string} */ what) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    waiting = { what, since: now(), resolve, reject };
  });
  const answered = (/** @type {string} */ what, /** @type {any} */ answer) => {
    if (waiting?.what !== what) return;
    waiting.resolve(answer);
    waiting = null;
  };
  const onMessage = (/** @type {any} */ { source, origin: from, data }) => {
    if (source !== tab || from !== origin || data?.openlab !== 1) return;
    if (signal.aborted) return data.type === 'ready' ? post({ type: 'cancel' }) : undefined;
    if (data.type === 'cancel') fail('The import was stopped in OpenLabanda.Studio.');
    else if (data.type === 'got') answered(`file ${data.path}`);
    else if (data.type === 'have' || data.type === 'known') answered(data.type, data);
    else if (data.type === 'saved') answered(`saved ${data.revisionId}`);
    else if (data.type === 'busy' && waiting) waiting.since = now();
    else if (data.type === 'taken') fail(TAKEN);
    else if (data.type === 'full') fail('There is too little room left in this browser for more songs. Free up disk space, or delete songs you don\'t need for good in OpenLabanda.Studio.');
    else if (data.type === 'ready') {
      // It repeats this until the song starts, so a repeat can cross `begin` on the way.
      if (begun && data.again) return;
      // Looking up many songs takes longer than it would wait for a tab that says nothing.
      if (data.again) post({ type: 'busy' });
      if (begun) return fail('OpenLabanda.Studio\'s tab was reloaded before the song was complete.');
      ready = true;
      takesList = data.list === true;
      answered('ready');
    }
  };
  const stopWatching = every(() => {
    if (tab.closed) {
      fail('OpenLabanda.Studio\'s tab was closed, or this page can\'t reach it.');
      close();
    } else if (waiting && now() - waiting.since > TAB_LIMIT) fail('OpenLabanda.Studio\'s tab doesn\'t answer.');
  }, 1000);
  const close = () => {
    stopWatching();
    win.removeEventListener('message', onMessage);
    signal.removeEventListener('abort', onAbort);
    closed.removeEventListener('abort', close);
  };
  const onAbort = () => {
    // With `why`, more may follow in this tab.
    post({ type: 'cancel', ...(signal.reason?.why && { why: signal.reason.why }) });
    waiting?.reject(signal.reason);
    waiting = null;
  };
  win.addEventListener('message', onMessage);
  signal.addEventListener('abort', onAbort);
  closed.addEventListener('abort', close);
  /** Sends a message and waits for the answer to it. */
  const ask = (/** @type {string} */ what, /** @type {any} */ message) => {
    const answer = wait(what);
    post(message);
    return answer;
  };
  const start = async () => {
    if (!ready) await wait('ready');
    begun = true;
  };
  const file = async (/** @type {string} */ path, /** @type {Uint8Array} */ bytes) => {
    await ask(`file ${path}`, { type: 'file', path, blob: new Blob([/** @type {any} */ (bytes)]) });
  };
  return {
    async begin(manifest, revision, total) {
      await start();
      post({ type: 'begin', manifest, revision, total });
    },
    file,
    end({ problems, files }) {
      post({ type: 'end', problems, files });
      close();
    },
    async known(songs, auto) {
      if (!ready) await wait('ready');
      // Not begun yet: an older studio goes on asking while the songs are looked up.
      if (!takesList || !songs.every((s) => s.id)) return null;
      begun = true;
      return ask('known', { type: 'list', auto, songs: songs.map(({ id, title, modifiedOn = '' }) => ({ id, title, modifiedOn })) });
    },
    async library(songs, auto) {
      await start();
      return ask('have', { type: 'library', auto, songs: songs.map(({ id, revisionId, title }) => ({ id, revisionId, title })) });
    },
    song: (revisionId, part) => ({
      begin: (manifest, revision, total) => post({ type: 'begin', revisionId, part, manifest, revision, total }),
      file,
      // Without an `end` the other side knows that this song isn't complete.
      end: ({ problems, files }, isStopped) => (isStopped ? undefined : ask(`saved ${revisionId}`, { type: 'end', problems, files })),
    }),
    finish(stopped, failed) {
      post({ type: 'library-end', stopped, failed });
      close();
    },
  };
}

/** File type from the first bytes, whatever the address claims. @param {Uint8Array} b */
function typeOf(b) {
  const text = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (text(0, 4) === 'RIFF' || text(0, 4) === 'RF64') return 'wav';
  if (text(4, 8) === 'ftyp') return 'm4a';
  if (text(0, 4) === 'MThd') return 'mid';
  if (text(0, 4) === 'OggS') return 'ogg';
  if (text(0, 4) === 'fLaC') return 'flac';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
  if (text(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
  return null;
}

/** @param {Uint8Array} b */
function pictureTypeOf(b) {
  const text = (/** @type {number} */ from, /** @type {number} */ to) => String.fromCharCode(...b.subarray(from, to));
  return b[0] === 0xff && b[1] === 0xd8 ? 'jpg' : text(1, 4) === 'PNG' ? 'png' : text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP' ? 'webp' : null;
}

/**
 * The address of a song's own picture, or null. BandLab's image servers take a size after the address, and the
 * studio makes it 320 wide.
 * @param {any} picture
 */
function pictureAddress(picture) {
  const url = picture?.url;
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || picture.isDefault) return null;
  return /\?|\.\w{3,4}$/.test(url) ? url : `${url.replace(/(\/\d+x\d+)?\/?$/, '')}/640x640`;
}

const list = (/** @type {any} */ v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const text = (/** @type {any} */ v) => (typeof v === 'string' ? v.trim() : '');
const nameOf = (/** @type {any} */ person) => text(person?.name) || text(person?.username);
const isId = (/** @type {any} */ v) => typeof v === 'string' && /^[\w-]{6,64}$/.test(v);
const reason = (/** @type {number} */ status) => (status ? `BandLab answered with error ${status}` : 'there was no answer');

/** BandLab wants no more requests, or not from us. Ends the export early but keeps what was saved. */
class Stopped extends Error {}
/** The sign-in wasn't accepted. For a library that may be about this one song. */
class Refused extends Stopped {}

/**
 * What songs that are read one after the other share: when the API was last called, how often BandLab
 * asked for fewer requests, and the page's headers. With `answered`, the sites that have answered so far, a
 * lost connection is waited for. Other sites may just not let this page read a file.
 * @returns {{ lastCall: number, slowDowns: number, headers: Record<string, string> | null, answered?: Set<string> }}
 */
const newPace = () => ({ lastCall: -Infinity, slowDowns: 0, headers: null });
/** The same for a whole library, from its list to its last song. @returns {ReturnType<typeof newPace>} */
const libraryPace = () => ({ ...newPace(), answered: new Set() });

/** @param {Every} every @returns {(ms: number, signal: AbortSignal) => Promise<unknown>} */
const sleeper = (every) => (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const over = () => { stopTimer(); signal.removeEventListener('abort', cancel); };
  const cancel = () => { over(); reject(signal.reason); };
  const stopTimer = every(() => { over(); resolve(undefined); }, ms);
  signal.addEventListener('abort', cancel);
});

const API = 'https://www.bandlab.com/api/v1.3';

/**
 * What every request goes through, so that they all keep to one pace.
 * @typedef {{
 *   getHeaders: (signal: AbortSignal, again: boolean) => Promise<Record<string, string>>,
 *   signal?: AbortSignal, say?: (text: string) => void, fetch?: typeof fetch, now?: () => number, every?: Every,
 *   sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>, clock?: () => number, pace?: ReturnType<typeof newPace>,
 * }} Net
 * @param {Net} net
 */
function requester({
  getHeaders, signal = new AbortController().signal, say = () => {}, fetch = globalThis.fetch.bind(globalThis),
  now = Date.now, every = pageTimer(globalThis), sleep = sleeper(every), clock = now, pace = newPace(),
}) {
  /**
   * One request, strictly after the previous one, and its answer: `data` is JSON from the API and
   * bytes from elsewhere, or null when it broke off. No answer at all counts as status 0. A `guess`
   * is an address that may not exist, or not let this page read it: it is not worth a new sign-in or a second try. In a library, `steady`
   * is worth another try after an error of BandLab's.
   */
  return async function request(/** @type {string} */ url, { api = false, method = 'GET', guess = false, steady = false } = {}) {
    for (let refused = 0, tries = 0; ;) {
      signal.throwIfAborted();
      if (api) {
        pace.headers ??= await getHeaders(signal, false);
        const wait = pace.lastCall + GAP - now();
        if (wait > 0) await sleep(wait, signal);
        pace.lastCall = now();
      }
      const limit = new AbortController();
      const end = clock() + (api || guess ? 60_000 : 900_000);
      const stopLimit = every(() => { if (clock() >= end) limit.abort(); }, 1000);
      let status = 0;
      let after = null;
      let data = null;
      let isCut = false;
      try {
        const res = await fetch(url, {
          method,
          signal: AbortSignal.any([signal, limit.signal]),
          credentials: api ? 'same-origin' : 'omit',
          headers: (api && pace.headers) || {},
        });
        status = res.status;
        after = res.headers.get('Retry-After');
        if (res.ok) data = await (api ? res.json() : res.arrayBuffer());
        else await res.body?.cancel();
      } catch {
        signal.throwIfAborted();
        isCut = true;
      } finally {
        stopLimit();
      }
      if (pace.answered) {
        const { origin } = new URL(url);
        const isLost = isCut && (api ? !status : !guess && pace.answered.has(origin));
        const wait = WAITS[tries++];
        if ((isLost && wait) || (steady && status >= 500 && tries < 4)) {
          say(`${isLost ? 'There is no connection' : `BandLab answered with error ${status}`}. Trying again in ${wait} seconds.`);
          await sleep(wait * 1000, signal);
          continue;
        }
        if (isLost && api) throw new Stopped('There is no connection to BandLab. Check your internet connection.');
        if (isLost) pace.answered.delete(origin); else if (status) pace.answered.add(origin);
      }
      if (status === 429) {
        if (++pace.slowDowns > 2) throw new Stopped('BandLab asked for fewer requests several times, so the export stopped there. Wait an hour before you try again.');
        // Given in seconds or as a date.
        const asked = Number(after) * 1000 || Date.parse(after ?? '') - now();
        if (asked > LONGEST_PAUSE) throw new Stopped(`BandLab asked for a pause of ${Math.ceil(asked / 60_000)} minutes, so the export stopped there. Try again after that.`);
        const pause = asked > 0 ? asked : PAUSE * pace.slowDowns;
        say(`BandLab asked for a pause. Going on in ${Math.ceil(pause / 1000)} seconds.`);
        await sleep(pause, signal);
        if (!guess) continue;
      }
      if (status === 401 && api && !guess) {
        say('Checking your BandLab sign-in again');
        pace.headers = ++refused > 2 ? null : await getHeaders(signal, true).catch(() => null);
        signal.throwIfAborted();
        if (!pace.headers) throw new Refused('BandLab did not accept your sign-in. Sign in to BandLab again, then start over.');
        continue;
      }
      return { ok: status >= 200 && status < 300, status, data };
    }
  };
}

/**
 * The songs in somebody's Library on BandLab, the last changed first, in the portions BandLab gives. Other people's songs
 * are left out unless this person works on them: BandLab says `canEdit: false` there too, but means only the song's name
 * and page, and opens it in its studio. `others` are the names of everybody else on the song.
 * @param {Net & { userId: string, base?: string }} options
 * @returns {AsyncGenerator<{ id: string, title: string, modifiedOn: string, isMine: boolean, others: string[] }[]>}
 */
async function* listSongs({ userId, base = API, ...net }) {
  const request = requester(net);
  const seen = new Set();
  let limit = PAGE;
  for (let after = ''; ;) {
    const { ok, status, data } = await request(`${base}/users/${encodeURIComponent(userId)}/songs?${after ? `after=${encodeURIComponent(after)}&` : ''}limit=${limit}`, { api: true, steady: true });
    if (status >= 400 && status < 500 && limit > SMALL_PAGE) { limit = SMALL_PAGE; continue; }
    if (!ok) throw new Error(`${reason(status)[0].toUpperCase()}${reason(status).slice(1)}. Try again later.`);
    if (!Array.isArray(data?.data)) throw new Error('BandLab\'s answer could not be read. Try again later.');
    yield list(data.data).filter((s) => isId(s.id) && (s.canEdit !== false || s.isCollaborator === true || s.author?.id === userId)).map((s) => ({
      id: s.id, title: text(s.name) || 'Untitled song', modifiedOn: text(s.modifiedOn), isMine: s.author?.id === userId,
      others: [...new Set([s.author, ...list(s.collaborators)].filter((p) => p?.id !== userId).map(nameOf).filter(Boolean))],
    }));
    seen.add(after);
    // The last page has no cursor.
    after = data.paging?.cursors?.after ? String(data.paging.cursors.after) : '';
    if (!data.data.length || seen.has(after)) return;
  }
}

/**
 * Asks for the newest version of a song, and notes it there.
 * @param {ReturnType<typeof requester>} request @param {Song} song @param {string} [base]
 */
async function findNewest(request, song, base = API) {
  const { ok, status, data } = await request(`${base}/songs/${encodeURIComponent(song.id ?? '')}`, { api: true, steady: true });
  if (!ok) {
    throw new Error(status === 403 || status === 404 ? 'BandLab didn\'t find this song, or your account can\'t open it.'
      : `The song could not be looked up: ${reason(status)}. Try again later.`);
  }
  if (!isId(data?.revision?.id)) throw new Error('BandLab doesn\'t say which version of this song is the newest.');
  song.revisionId = data.revision.id;
  song.about = data;
}

/**
 * For an older studio: asks for the newest version of every song that lacks it. Ends in an error when BandLab wants no more requests, or after
 * three songs in a row that can't be read.
 * @param {Song[]} songs @param {Net & { base?: string, onProgress: (p: { fraction: number, song: string, text: string }) => void }} options
 * @returns {Promise<Map<Song, string>>} the songs that could not be looked up, and why
 */
async function lookUp(songs, { base = API, onProgress, ...net }) {
  const missing = songs.filter((s) => !s.revisionId);
  const lost = new Map();
  let at = 0;
  const say = (/** @type {string} */ text) => onProgress({ fraction: 0, song: `Looking up ${at} of ${missing.length}`, text });
  const request = requester({ ...net, say });
  let wasRefused = false;
  /** @type {Song[]} */
  let inARow = [];
  for (const song of missing) {
    at++;
    say('');
    try {
      await findNewest(request, song, base);
      wasRefused = false;
      inARow = [];
    } catch (error) {
      net.signal?.throwIfAborted();
      // As in `exportLibrary`: one song may be closed to this person, two mean that nobody is signed in any more.
      const isRefused = error instanceof Refused;
      if (error instanceof Stopped && (wasRefused || !isRefused)) throw error;
      wasRefused = isRefused;
      lost.set(song, /** @type {Error} */ (error).message);
      inARow.push(song);
      if (inARow.length === 3) throw new Error(`Three songs in a row could not be looked up: ${inARow.map(({ title }) => `'${title}'`).join(', ')}. Try again later, or untick them to go on with the others.`);
    }
  }
  return lost;
}

/**
 * Reads one project and hands it to `sink`. Files that fail are listed in the manifest's
 * `problems`; only a project that can't be read at all, a cancel or a failing disk ends in an error.
 * If BandLab wanted it to stop, `stopped` says so.
 *
 * @param {{
 *   revisionId: string,
 *   sink: Sink,
 *   getHeaders: (signal: AbortSignal, again: boolean) => Promise<Record<string, string>>,
 *   signal?: AbortSignal,
 *   onProgress?: (p: { done: number, total: number, text: string }) => void,
 *   base?: string, staticBase?: string, fetch?: typeof fetch,
 *   now?: () => number, every?: Every, sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>,
 *   clock?: () => number, parts?: 'all' | Part, have?: Map<string, string>, pace?: ReturnType<typeof newPace>, song?: any,
 * }} options `getHeaders` gives the page's own API headers; `again` asks for
 * new ones, because BandLab refused the last. `clock` is for how long something may take. `parts` leaves out the tracks' WAVs, or everything else.
 * `song` is what BandLab says about the song itself, when that is known; otherwise the project's own data has to do.
 * `have` holds the files the other side has, path without ending to whole path; what is sent is added.
 * @returns {Promise<{ title: string, problems: string[], stopped: Stopped | null, isStuck: boolean }>}
 * `isStuck` when none of the tracks it asked for came
 */
async function exportSong({
  revisionId, sink, getHeaders, signal = new AbortController().signal, onProgress = () => {},
  base = API, staticBase = 'https://static.bandlab.com',
  fetch = globalThis.fetch.bind(globalThis), now = Date.now, every = pageTimer(globalThis), sleep = sleeper(every),
  clock = now, parts = 'all', have = new Map(), pace = newPace(), song = undefined,
}) {
  let done = 0;
  let total = 1;
  const say = (/** @type {string} */ text) => onProgress({ done, total, text });

  const request = requester({ getHeaders, signal, say, fetch, now, every, sleep, clock, pace });

  /** @returns {Promise<{ bytes: Uint8Array, type: string } | string>} the file, or what went wrong */
  async function download(/** @type {string} */ url) {
    const { ok, status, data } = await request(url);
    if (!ok) return reason(status);
    if (!data) return 'the download broke off';
    const bytes = new Uint8Array(data);
    const type = typeOf(bytes);
    return type ? { bytes, type } : 'the file was not sound or MIDI';
  }

  say('Reading the project');
  const { ok, status, data: revision } = await request(`${base}/revisions/${encodeURIComponent(revisionId)}?edit=true`, { api: true, steady: true });
  if (!ok) {
    throw new Error(status === 403 || status === 404
      ? 'BandLab didn\'t find this project, or your account can\'t open it.'
      : `The project could not be read: ${reason(status)}. Try again later.`);
  }
  if (!revision || typeof revision !== 'object') throw new Error('BandLab\'s answer could not be read. Try again later.');

  const tracks = list(revision.tracks).filter((t) => t.id);
  const samples = new Map(list(revision.samples).filter((s) => s.id && s.status !== 'Empty' && s.name !== 'regions-mix').map((s) => [String(s.id), s]));
  // The mix before mastering is large and not needed. Clips may name a sample the list leaves out.
  samples.delete(String(revision.mastering?.drySampleId));
  // Pad sounds live in their own list. A saved drum pattern need not be on the timeline.
  const all = new Map([...list(revision.samplerKits?.samples), ...list(revision.samples)].map((s) => [String(s.id), s]));
  for (const clip of tracks.flatMap((t) => [...list(t.regions), ...list(t.patterns), ...list(t.samplerKit?.kit?.layers)])) {
    const id = String(clip.sampleId ?? '');
    if (id && all.get(id)?.status !== 'Empty') samples.set(id, all.get(id) ?? { id });
  }
  const filled = tracks.filter((t) => list(t.regions).length || samples.has(String(t.sampleId)) || Object.keys(t.patterns ?? {}).length);
  const mix = revision.mixdown;
  const title = text(revision.song?.name) || text(revision.name) || 'BandLab song';
  const [withProject, withRenders] = [parts !== 'renders', parts !== 'project'];
  const picture = pictureAddress((song ?? revision.song)?.picture);
  total = 1 + (withProject ? samples.size + (mix ? 1 : 0) + (picture ? 1 : 0) : 0) + (withRenders ? filled.length : 0);

  /** @type {{ samples: Record<string, string>, renders: Record<string, string>, mixdown: string | null, cover?: string }} */
  const files = { samples: {}, renders: {}, mixdown: null };
  /** @type {string[]} */
  const problems = [];
  const safe = (/** @type {any} */ id) => String(id).replace(/[^\w-]/g, '_');
  // What the other side already has isn't fetched again, but it is part of the song.
  const known = (/** @type {'samples' | 'renders'} */ kind, /** @type {any} */ id) => {
    const path = have.get(`${kind}/${safe(id)}`);
    if (path) files[kind][id] = path;
  };
  for (const id of samples.keys()) known('samples', id);
  for (const { id } of filled) known('renders', id);
  if (mix) files.mixdown = have.get('mixdown') ?? null;
  if (have.has('cover')) files.cover = have.get('cover');
  const send = async (/** @type {string} */ name, /** @type {{ bytes: Uint8Array, type: string }} */ got) => {
    const path = `${name}.${got.type}`;
    await sink.file(path, got.bytes);
    have.set(name, path);
    return path;
  };
  const about = {
    format: 'openlab-bandlab-export', version: 2, exportedAt: new Date(now()).toISOString(), revisionId, title,
    // Of the people only their names.
    ...(song && { song: withoutSecrets({
      id: song.id, modifiedOn: text(song.modifiedOn), author: { name: nameOf(song.author) }, collaborators: list(song.collaborators).map((p) => ({ name: nameOf(p) })),
    }) }),
  };
  await sink.begin({ ...about, files, problems }, withoutSecrets(revision), total - 1);
  done = 1;

  const stock = (/** @type {any} */ id, /** @type {string} */ ext) => `${staticBase}/samples-formatted/${encodeURIComponent(id)}/${encodeURIComponent(id)}.${ext}`;
  /** Tries addresses in order. @param {any[]} urls @param {string} [only] file type to insist on */
  async function firstOf(urls, only) {
    let last = 'it has no file';
    for (const url of new Set(urls.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)))) {
      const got = await download(url);
      if (typeof got !== 'string' && (!only || got.type === only)) return got;
      last = typeof got === 'string' ? got : 'the file was of the wrong kind';
    }
    return last;
  }

  /** BandLab's image servers may not let this page read it. Then the song just has none. @param {string} url */
  async function savePicture(url) {
    say('Saving the song\'s picture');
    const { ok, data } = await request(url, { guess: true });
    if (!ok || !data) return;
    const bytes = new Uint8Array(data);
    const type = pictureTypeOf(bytes);
    if (type) files.cover = await send('cover', { bytes, type });
  }

  async function saveMix() {
    say('Saving the finished mix');
    // BandLab offers tracks as WAV. If it does the same for the mix, that beats its compressed file.
    const wav = await prepared('', true);
    const got = typeof wav !== 'string' ? wav : await firstOf([mix.file, mix.file?.url, mix.fileUrl, mix.audioUrl, mix.url, mix.id && stock(mix.id, 'm4a')]);
    if (typeof got === 'string') return problems.push(`The finished mix could not be saved: ${got}.`);
    files.mixdown = await send('mixdown', got);
  }

  async function saveSample(/** @type {string} */ id, /** @type {any} */ s, /** @type {number} */ n) {
    say(`Saving clip ${n} of ${samples.size}`);
    const got = s.isMidi === true
      ? await firstOf([s.midiUrl, s.file, s.fileUrl, s.url, stock(id, 'mid')], 'mid')
      : await firstOf([s.audioUrlWav, s.audioUrlOriginal, s.file, s.fileUrl, s.audioUrl, s.url, stock(id, 'm4a'), s.isMidi === undefined && stock(id, 'mid')]);
    if (typeof got === 'string') return problems.push(`The clip '${text(s.name) || id}' could not be saved: ${got}.`);
    files.samples[id] = await send(`samples/${safe(id)}`, got);
  }

  /**
   * Asks for one of BandLab's normal WAV downloads and waits until it is ready. `path` is the part of
   * the project it is for. @returns the file, or what went wrong
   */
  async function prepared(/** @type {string} */ path, guess = false) {
    const url = `${base}/revisions/${encodeURIComponent(revisionId)}${path}/download-options/wav-44100-16bit`;
    const end = clock() + (guess ? MIX_LIMIT : TRACK_LIMIT);
    let method = 'POST';
    let failures = 0;
    while (clock() < end) {
      const { ok, status, data } = await request(url, { api: true, method, guess });
      if (ok) {
        const link = data?.url;
        method = 'GET';
        if (link) {
          const got = await firstOf([link]);
          if (typeof got !== 'string' || ++failures === 3) return got;
        }
      } else {
        const isRefused = guess ? status >= 400 && status < 500 : status === 403 || status === 404;
        if (isRefused || ++failures === 3) return reason(status);
        method = 'POST';
      }
      await sleep(POLL, signal);
    }
    return 'BandLab did not finish it within 10 minutes';
  }

  let failedInARow = 0;
  let asked = 0;
  let isStuck = false;
  async function saveRender(/** @type {any} */ t, /** @type {number} */ n) {
    const name = `'${text(t.name) || `Track ${n}`}'`;
    say(`Track ${n} of ${filled.length}: ${name}`);
    const got = await prepared(`/tracks/${encodeURIComponent(t.id)}`);
    failedInARow = typeof got === 'string' ? failedInARow + 1 : 0;
    isStuck = typeof got === 'string' && failedInARow === ++asked;
    if (typeof got === 'string') return problems.push(`The track ${name} could not be saved: ${got}.`);
    files.renders[t.id] = await send(`renders/${safe(t.id)}`, got);
  }

  /** @type {Stopped | null} */
  let stopped = null;
  try {
    if (withProject) {
      if (picture) { if (!files.cover) await savePicture(picture); done++; }
      if (mix) { if (!files.mixdown) await saveMix(); done++; }
      let n = 0;
      for (const [id, s] of samples) { n++; if (!files.samples[id]) await saveSample(id, s, n); done++; }
    }
    if (withRenders) {
      let n = 0;
      for (const t of filled) {
        if (failedInARow === 3) {
          problems.push(`Three tracks in a row could not be saved, so the export did not ask for the other ${filled.length - n}.`);
          break;
        }
        n++;
        if (!files.renders[t.id]) await saveRender(t, n);
        done++;
      }
    }
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    stopped = error;
    problems.push(error.message);
  }
  signal.throwIfAborted();
  await sink.end({ ...about, files, problems }, !!stopped);
  return { title, problems, stopped, isStuck };
}

/**
 * Reads many projects, one after the other, in two rounds: first what makes each of them a song, then
 * BandLab's WAV of every track. A song that can't be read is noted and left out. The queue ends early when
 * BandLab wants it to, without a connection, or after three such songs in a row, and `stopped` says why.
 * In the first round it looks up the newest version of a song just before its turn, those that aren't there yet first, and not at
 * all when the studio has it as it is now. An older studio needs all of them looked up before the first. `getHeaders` also gets the song's revision id, once
 * there is one.
 *
 * @param {Omit<Parameters<typeof exportSong>[0], 'revisionId' | 'sink' | 'onProgress' | 'parts' | 'have' | 'song' | 'getHeaders'> & {
 *   getHeaders: (signal: AbortSignal, again: boolean, revisionId?: string) => Promise<Record<string, string>>,
 *   songs: Song[], sink: LibrarySink, auto?: boolean,
 *   onHave?: (have: Awaited<ReturnType<LibrarySink['library']>> & { need?: number }) => void,
 *   onProgress?: (p: { fraction: number, song: string, text: string }) => void,
 * }} options `onHave` hears what is there already, the first time with how many songs `need` room at most, as far as
 * that is known. `auto` is true when nobody chose the songs, so that deleted ones stay away, and
 * false when somebody did who could see which were deleted.
 * @returns {Promise<{ came: number, stopped: string | null, failed: Failed[] }>} `came` counts the songs
 * that are there now, `failed` says what is missing of which
 */
async function exportLibrary({
  songs, sink, signal = new AbortController().signal, onHave = () => {}, onProgress = () => {}, getHeaders, pace = libraryPace(), auto = undefined, ...options
}) {
  const clock = awake(options.now);
  const known = await sink.known(songs, auto);
  /** Without `done` the studio hasn't said yet what it has of the song. */
  let queue = songs.map((song) => ({
    song, done: /** @type {'no' | 'project' | 'all' | 'deleted' | undefined} */ (undefined), have: /** @type {Map<string, string>} */ (new Map()), isLost: false,
  }));
  const here = new Set();
  /** @type {Failed[]} */
  const failed = [];
  // One without a version goes by its own id, so that both tabs can say what is wrong with it.
  const idOf = (/** @type {Song} */ song) => song.revisionId ?? song.id ?? '';
  const ask = async (/** @type {typeof queue} */ items) => {
    const there = await sink.library(items.map(({ song }) => ({ ...song, revisionId: idOf(song) })), auto);
    for (const item of items) {
      const { files, done } = there.songs[idOf(item.song)] ?? { files: [], done: 'no' };
      item.done = done;
      item.have = new Map(files.map((path) => [path.replace(/\.\w+$/, ''), path]));
      if (done === 'project' || done === 'all') here.add(item); else here.delete(item);
    }
    return there;
  };
  if (known) {
    const isThere = (/** @type {typeof queue[0]} */ { song }) => song.id !== undefined && Object.hasOwn(known.songs, song.id);
    const fresh = queue.filter((item) => !isThere(item));
    const others = queue.filter(isThere);
    queue = [...fresh, ...others];
    for (const item of others) {
      here.add(item);
      const revisionId = known.songs[item.song.id ?? ''];
      if (revisionId) { item.song.revisionId = revisionId; item.done = 'all'; }
    }
    onHave({ songs: Object.fromEntries(others.filter((i) => i.done).map((i) => [idOf(i.song), { files: [], done: 'all' }])), free: known.free, need: fresh.length });
  } else {
    const lost = await lookUp(songs, { ...options, signal, clock, pace, getHeaders, onProgress });
    const there = await ask(queue);
    onHave({ ...there, need: queue.filter((i) => i.done !== 'all' && i.done !== 'deleted').length });
    for (const item of queue) {
      const why = lost.get(item.song);
      if (why) { item.isLost = true; failed.push({ revisionId: idOf(item.song), title: item.song.title, reason: why }); }
    }
  }
  /** Where it is while a song is looked up. */
  let looking = { fraction: 0, song: '' };
  const request = requester({ ...options, signal, clock, pace, getHeaders, say: (text) => onProgress({ ...looking, text }) });
  /** @type {string | null} */
  let stopped = null;
  /** What was said when the last song was refused. @type {string | null} */
  let refused = null;
  let lostInARow = 0;
  for (const [round, part] of /** @type {Part[]} */ (['project', 'renders']).entries()) {
    queue = queue.filter((item) => item.done !== 'deleted');
    for (const [n, item] of queue.entries()) {
      if (stopped) break;
      if (item.isLost || item.done === 'all' || item.done === part) continue;
      const { song } = item;
      const { title } = song;
      try {
        if (!item.done) {
          if (!song.revisionId) {
            looking = { fraction: n / (2 * queue.length), song: `Looking up ${n + 1} of ${queue.length}` };
            onProgress({ ...looking, text: '' });
            await findNewest(request, song, options.base);
          }
          onHave(await ask([item]));
          if (/** @type {string} */ (item.done) !== 'no') {
            // Nothing more to ask for in this round, and BandLab did answer.
            refused = null;
            lostInARow = 0;
            continue;
          }
        }
        const revisionId = idOf(song);
        const result = await exportSong({
          ...options, signal, clock, revisionId, song: song.about, parts: part, have: item.have, pace, sink: sink.song(revisionId, part),
          getHeaders: (s, again) => getHeaders(s, again, revisionId),
          onProgress: ({ done, total, text }) => onProgress({
            fraction: (round * queue.length + n + done / total) / (2 * queue.length), song: `Song ${n + 1} of ${queue.length}: ${title}`, text,
          }),
        });
        if (result.stopped) throw result.stopped;
        refused = null;
        here.add(item);
        if (result.problems.length) failed.push({ revisionId, title, reason: result.problems.join(' ') });
        lostInARow = result.isStuck ? lostInARow + 1 : 0;
      } catch (error) {
        signal.throwIfAborted();
        const { message } = /** @type {Error} */ (error);
        // One song may be closed to this person. Two in a row mean that nobody is signed in any more.
        const wasRefused = refused;
        refused = error instanceof Refused ? message : null;
        if (error instanceof Stopped && (wasRefused || !refused)) { stopped = message; break; }
        item.isLost = true;
        failed.push({ revisionId: idOf(song), title, reason: message });
        // It couldn't be looked up, and the studio still waits to hear of it.
        if (!item.done) onHave(await ask([item]));
        lostInARow++;
      }
      if (lostInARow === 3) stopped = 'Three songs in a row could not be read, so the others were not asked for. Try again later, or untick those three to go on with the others.';
    }
  }
  if (refused && lostInARow < 3) {
    // Then it wasn't about that song, or nothing after it shows otherwise.
    failed.pop();
    stopped ??= refused;
  }
  sink.finish(stopped, failed);
  return { came: here.size, stopped, failed };
}

const COPIED = ['Authorization', 'Accept-Language', 'X-Client-Id', 'X-Client-Version'];

/**
 * Waits for the page's next call to its own API and copies the headers BandLab asks for, no others.
 * The page's calls go through unchanged, and everything is put back once the headers are seen or
 * `signal` ends it.
 * @param {any} win the page's window @param {AbortSignal} signal
 * @param {string} [refused] an Authorization that BandLab no longer accepts, to pass over
 * @returns {Promise<Record<string, string>>}
 */
function watchHeaders(win, signal, refused) {
  return new Promise((resolve, reject) => {
    const { fetch } = win;
    const { prototype } = win.XMLHttpRequest;
    const { open, setRequestHeader } = prototype;
    let isOver = false;
    const isApi = (/** @type {any} */ target) => {
      try {
        const url = new URL(target?.url ?? String(target), win.location.href);
        return url.origin === win.location.origin && url.pathname.startsWith('/api/');
      } catch { return false; }
    };
    const restore = () => {
      isOver = true;
      signal.removeEventListener('abort', stop);
      // Whoever wrapped these after us keeps their version, which then passes through ours.
      if (prototype.open === spies.open) prototype.open = open;
      if (prototype.setRequestHeader === spies.setRequestHeader) prototype.setRequestHeader = setRequestHeader;
      try {
        if (win.fetch === spies.fetch) win.fetch = fetch;
      } catch { /* a frame that went to another site took this with it */ }
    };
    const stop = () => { restore(); reject(signal.reason); };
    const check = (/** @type {Headers} */ sent) => {
      const found = COPIED.flatMap((name) => (sent.get(name) ? [[name, sent.get(name)]] : []));
      if (isOver || found.length < COPIED.length || sent.get('Authorization') === refused) return;
      restore();
      resolve(Object.fromEntries(found));
    };

    /** @type {WeakMap<object, Headers>} */
    const calls = new WeakMap();
    const spies = {
      fetch(/** @type {any} */ input, /** @type {any} */ init) {
        try {
          if (!isOver && isApi(input)) check(new Headers(init?.headers ?? input?.headers));
        } catch { /* the page's own call decides what happens to odd headers */ }
        return fetch.call(this ?? win, input, init);
      },
      open(/** @type {any[]} */ ...args) {
        if (!isOver && isApi(args[1])) calls.set(this, new Headers()); else calls.delete(this);
        return open.apply(this, args);
      },
      setRequestHeader(/** @type {string} */ name, /** @type {string} */ value) {
        const sent = isOver ? undefined : calls.get(this);
        if (sent && COPIED.some((c) => c.toLowerCase() === String(name).toLowerCase())) {
          try {
            sent.set(name, value);
            check(sent);
          } catch { /* as above */ }
        }
        return setRequestHeader.call(this, name, value);
      },
    };
    win.fetch = spies.fetch;
    prototype.open = spies.open;
    prototype.setRequestHeader = spies.setRequestHeader;
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
  });
}

/**
 * The headers of the page's own API calls. BandLab's pages make those mostly while they load, so this
 * loads the project, or without one the Library, once more in a hidden frame and watches there and on the page
 * itself. The first call seen
 * is enough. The frame is always removed again, and nothing is ever sent from here.
 * @param {any} win the page's window @param {string | undefined} revisionId @param {AbortSignal} signal
 * @param {{ refused?: string, every?: Every, now?: () => number }} [options] `refused` as in `watchHeaders`
 * @returns {Promise<Record<string, string>>}
 */
async function signIn(win, revisionId, signal, { refused, every = pageTimer(win), now = Date.now } = {}) {
  signal.throwIfAborted();
  const over = new AbortController();
  const frame = Object.assign(win.document.createElement('iframe'), {
    src: revisionId ? `/studio?id=${encodeURIComponent(revisionId)}` : '/library/projects/recent',
    tabIndex: -1,
    style: 'position: fixed; left: -9999px; top: 0; width: 1024px; height: 720px; border: 0; visibility: hidden',
  });
  frame.setAttribute('aria-hidden', 'true');
  const end = now() + SIGN_IN_LIMIT;
  let stopLooking = () => {};
  const cancel = () => over.abort(signal.reason);
  signal.addEventListener('abort', cancel);
  try {
    return await new Promise((resolve, reject) => {
      over.signal.addEventListener('abort', () => reject(over.signal.reason));
      const watch = (/** @type {any} */ w) => { watchHeaders(w, over.signal, refused).then(resolve, () => {}); };
      /** @type {any} */
      let seen = null;
      stopLooking = every(() => {
        if (now() >= end) return reject(new Refused('BandLab doesn\'t seem to be signed in on this page. Sign in here, then press the button again.'));
        try {
          const inside = frame.contentWindow;
          if (inside.location.href === 'about:blank' || inside.document === seen) return;
          watch(inside);
          seen = inside.document;
        } catch { /* it shows another site, which can't be looked into */ }
      }, 4);
      watch(win);
      win.document.body.append(frame);
    });
  } finally {
    stopLooking();
    signal.removeEventListener('abort', cancel);
    over.abort(); // before the frame goes, so that its page is put back too
    frame.remove();
  }
}

/** The small window on bandlab.com. It explains, asks, and shows progress; core.js does the work. */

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
function openPanel(win = globalThis, settings = {}) {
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

openPanel();
})();
