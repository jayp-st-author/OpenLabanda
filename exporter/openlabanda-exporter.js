// Made from core.js and panel.js by bundle.mjs. Change those, not this.
(() => {
'use strict';
/**
 * Brings one BandLab project to OpenLabanda.Studio, straight into its tab or as a ZIP. This file does the
 * talking; panel.js is what you see. Docs: README.md here and docs/bandlab-format.md.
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
const LONGEST_PAUSE = 300_000; // ms; when BandLab asks for more, the export stops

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
 * Where an export goes. `total` is how many files to expect at most.
 * @typedef {{
 *   begin: (manifest: any, revision: any, total: number) => unknown,
 *   file: (path: string, bytes: Uint8Array) => unknown,
 *   end: (manifest: any) => unknown,
 * }} Sink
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
 * @param {Every} [every] @returns {Sink}
 */
function tabSink(win, tab, address, stop, closed = new AbortController().signal, now = Date.now, every = pageTimer(win)) {
  const { origin } = new URL(address);
  const { signal } = stop;
  let ready = false;
  let begun = false;
  /** @type {{ what: string, since: number, resolve: (v?: any) => void, reject: (e: any) => void } | null} */
  let waiting = null;
  const post = (/** @type {any} */ message) => tab.postMessage({ openlab: 1, ...message }, origin);
  const fail = (/** @type {string} */ text) => stop.abort(new Error(text));
  const wait = (/** @type {string} */ what) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    waiting = { what, since: now(), resolve, reject };
  });
  const answered = (/** @type {string} */ what) => {
    if (waiting?.what !== what) return;
    waiting.resolve();
    waiting = null;
  };
  const onMessage = (/** @type {any} */ { source, origin: from, data }) => {
    if (source !== tab || from !== origin || data?.openlab !== 1) return;
    if (signal.aborted) return data.type === 'ready' ? post({ type: 'cancel' }) : undefined;
    if (data.type === 'cancel') fail('The import was stopped in OpenLabanda.Studio.');
    else if (data.type === 'got') answered(`file ${data.path}`);
    else if (data.type === 'ready') {
      // It repeats this until the song starts, so a repeat can cross `begin` on the way.
      if (begun && data.again) return;
      if (begun) return fail('OpenLabanda.Studio\'s tab was reloaded before the song was complete.');
      ready = true;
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
    post({ type: 'cancel' });
    waiting?.reject(signal.reason);
    waiting = null;
  };
  win.addEventListener('message', onMessage);
  signal.addEventListener('abort', onAbort);
  closed.addEventListener('abort', close);
  return {
    async begin(manifest, revision, total) {
      if (!ready) await wait('ready');
      begun = true;
      post({ type: 'begin', manifest, revision, total });
    },
    async file(path, bytes) {
      const got = wait(`file ${path}`);
      post({ type: 'file', path, blob: new Blob([/** @type {any} */ (bytes)]) });
      await got;
    },
    end({ problems, files }) {
      post({ type: 'end', problems, files });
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

/** Ends the export early but keeps what was saved. */
class Stopped extends Error {}

/** @param {Every} every @returns {(ms: number, signal: AbortSignal) => Promise<unknown>} */
const sleeper = (every) => (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const over = () => { stopTimer(); signal.removeEventListener('abort', cancel); };
  const cancel = () => { over(); reject(signal.reason); };
  const stopTimer = every(() => { over(); resolve(undefined); }, ms);
  signal.addEventListener('abort', cancel);
});

/**
 * Reads one project and hands it to `sink`. Files that fail are listed in the manifest's
 * `problems`; only a project that can't be read at all, a cancel or a failing disk ends in an error.
 *
 * @param {{
 *   revisionId: string,
 *   sink: Sink,
 *   getHeaders: (signal: AbortSignal, again: boolean) => Promise<Record<string, string>>,
 *   signal?: AbortSignal,
 *   onProgress?: (p: { done: number, total: number, text: string }) => void,
 *   base?: string, staticBase?: string, fetch?: typeof fetch,
 *   now?: () => number, every?: Every, sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>,
 * }} options `getHeaders` gives the page's own API headers; `again` asks for
 * new ones, because BandLab refused the last
 */
async function exportSong({
  revisionId, sink, getHeaders, signal = new AbortController().signal, onProgress = () => {},
  base = 'https://www.bandlab.com/api/v1.3', staticBase = 'https://static.bandlab.com',
  fetch = globalThis.fetch.bind(globalThis), now = Date.now, every = pageTimer(globalThis), sleep = sleeper(every),
}) {
  let lastCall = -Infinity;
  let slowDowns = 0;
  /** @type {Record<string, string> | null} */
  let headers = null;
  let done = 0;
  let total = 1;
  const say = (/** @type {string} */ text) => onProgress({ done, total, text });

  /**
   * One request, strictly after the previous one, and its answer: `data` is JSON from the API and
   * bytes from elsewhere, or null when it broke off. No answer at all counts as status 0. A `guess`
   * is an address that may not exist: it is not worth a new sign-in or a second try.
   */
  async function request(/** @type {string} */ url, { api = false, method = 'GET', guess = false } = {}) {
    for (let refused = 0; ;) {
      signal.throwIfAborted();
      if (api) {
        headers ??= await getHeaders(signal, false);
        const wait = lastCall + GAP - now();
        if (wait > 0) await sleep(wait, signal);
        lastCall = now();
      }
      const limit = new AbortController();
      const end = now() + (api ? 60_000 : 900_000);
      const stopLimit = every(() => { if (now() >= end) limit.abort(); }, 1000);
      let status = 0;
      let after = null;
      let data = null;
      try {
        const res = await fetch(url, {
          method,
          signal: AbortSignal.any([signal, limit.signal]),
          credentials: api ? 'same-origin' : 'omit',
          headers: api && headers ? headers : {},
        });
        status = res.status;
        after = res.headers.get('Retry-After');
        if (res.ok) data = await (api ? res.json() : res.arrayBuffer());
        else await res.body?.cancel();
      } catch {
        signal.throwIfAborted();
      } finally {
        stopLimit();
      }
      if (status === 429) {
        if (++slowDowns > 2) throw new Stopped('BandLab asked for fewer requests several times, so the export stopped there. Wait an hour before you try again.');
        // Given in seconds or as a date.
        const asked = Number(after) * 1000 || Date.parse(after ?? '') - now();
        if (asked > LONGEST_PAUSE) throw new Stopped(`BandLab asked for a pause of ${Math.ceil(asked / 60_000)} minutes, so the export stopped there. Try again after that.`);
        const pause = asked > 0 ? asked : PAUSE * slowDowns;
        say(`BandLab asked for a pause. Going on in ${Math.ceil(pause / 1000)} seconds.`);
        await sleep(pause, signal);
        if (!guess) continue;
      }
      if (status === 401 && api && !guess) {
        say('Checking your BandLab sign-in again');
        headers = ++refused > 2 ? null : await getHeaders(signal, true).catch(() => null);
        signal.throwIfAborted();
        if (!headers) throw new Stopped('BandLab did not accept your sign-in. Sign in to BandLab again, then start over.');
        continue;
      }
      return { ok: status >= 200 && status < 300, status, data };
    }
  }
  const reason = (/** @type {number} */ status) => (status ? `BandLab answered with error ${status}` : 'there was no answer');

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
  const { ok, status, data: revision } = await request(`${base}/revisions/${encodeURIComponent(revisionId)}?edit=true`, { api: true });
  if (!ok) {
    throw new Error(status === 403 || status === 404
      ? 'BandLab didn\'t find this project, or your account can\'t open it.'
      : `The project could not be read: ${reason(status)}. Try again later.`);
  }
  if (!revision || typeof revision !== 'object') throw new Error('BandLab\'s answer could not be read. Try again later.');

  const list = (/** @type {any} */ v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const text = (/** @type {any} */ v) => (typeof v === 'string' ? v.trim() : '');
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
  total = 1 + samples.size + filled.length + (mix ? 1 : 0);

  /** @type {{ samples: Record<string, string>, renders: Record<string, string>, mixdown: string | null }} */
  const files = { samples: {}, renders: {}, mixdown: null };
  /** @type {string[]} */
  const problems = [];
  const safe = (/** @type {any} */ id) => String(id).replace(/[^\w-]/g, '_');
  const about = { format: 'openlab-bandlab-export', version: 1, exportedAt: new Date(now()).toISOString(), revisionId, title };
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

  async function saveMix() {
    say('Saving the finished mix');
    // BandLab offers tracks as WAV. If it does the same for the mix, that beats its compressed file.
    const wav = await prepared('', true);
    const got = typeof wav !== 'string' ? wav : await firstOf([mix.file, mix.file?.url, mix.fileUrl, mix.audioUrl, mix.url, mix.id && stock(mix.id, 'm4a')]);
    if (typeof got === 'string') return problems.push(`The finished mix could not be saved: ${got}.`);
    await sink.file(`mixdown.${got.type}`, got.bytes);
    files.mixdown = `mixdown.${got.type}`;
  }

  async function saveSample(/** @type {string} */ id, /** @type {any} */ s, /** @type {number} */ n) {
    say(`Saving clip ${n} of ${samples.size}`);
    const got = s.isMidi === true
      ? await firstOf([s.midiUrl, s.file, s.fileUrl, s.url, stock(id, 'mid')], 'mid')
      : await firstOf([s.audioUrlWav, s.audioUrlOriginal, s.file, s.fileUrl, s.audioUrl, s.url, stock(id, 'm4a'), s.isMidi === undefined && stock(id, 'mid')]);
    if (typeof got === 'string') return problems.push(`The clip '${text(s.name) || id}' could not be saved: ${got}.`);
    const path = `samples/${safe(id)}.${got.type}`;
    await sink.file(path, got.bytes);
    files.samples[id] = path;
  }

  /**
   * Asks for one of BandLab's normal WAV downloads and waits until it is ready. `path` is the part of
   * the project it is for. @returns the file, or what went wrong
   */
  async function prepared(/** @type {string} */ path, guess = false) {
    const url = `${base}/revisions/${encodeURIComponent(revisionId)}${path}/download-options/wav-44100-16bit`;
    const end = now() + (guess ? MIX_LIMIT : TRACK_LIMIT);
    let method = 'POST';
    let failures = 0;
    while (now() < end) {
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
  async function saveRender(/** @type {any} */ t, /** @type {number} */ n) {
    if (failedInARow === 3) throw new Stopped(`Three tracks in a row could not be saved, so the export did not ask for the other ${filled.length - n + 1}.`);
    const name = `'${text(t.name) || `Track ${n}`}'`;
    say(`Track ${n} of ${filled.length}: ${name}`);
    const got = await prepared(`/tracks/${encodeURIComponent(t.id)}`);
    failedInARow = typeof got === 'string' ? failedInARow + 1 : 0;
    if (typeof got === 'string') return problems.push(`The track ${name} could not be saved: ${got}.`);
    const path = `renders/${safe(t.id)}.${got.type}`;
    await sink.file(path, got.bytes);
    files.renders[t.id] = path;
  }

  try {
    if (mix) { await saveMix(); done++; }
    let n = 0;
    for (const [id, s] of samples) { await saveSample(id, s, ++n); done++; }
    n = 0;
    for (const t of filled) { await saveRender(t, ++n); done++; }
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    problems.push(error.message);
  }
  signal.throwIfAborted();
  await sink.end({ ...about, files, problems });
  return { title, problems };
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
 * The headers of the page's own API calls. BandLab's studio makes those only while it loads, so this
 * loads it once more in a hidden frame and watches there and on the page itself. The first call seen
 * is enough. The frame is always removed again, and nothing is ever sent from here.
 * @param {any} win the page's window @param {string} revisionId @param {AbortSignal} signal
 * @param {{ refused?: string, every?: Every, now?: () => number }} [options] `refused` as in `watchHeaders`
 * @returns {Promise<Record<string, string>>}
 */
async function signIn(win, revisionId, signal, { refused, every = pageTimer(win), now = Date.now } = {}) {
  signal.throwIfAborted();
  const over = new AbortController();
  const frame = Object.assign(win.document.createElement('iframe'), {
    src: `/studio?id=${encodeURIComponent(revisionId)}`,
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
        if (now() >= end) return reject(new Stopped('BandLab doesn\'t seem to be signed in on this page. Sign in here, then press the button again.'));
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

const css = `
:host { all: initial; }
section { display: flex; flex-direction: column; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; box-sizing: border-box;
  width: min(400px, calc(100vw - 32px)); max-height: calc(100vh - 32px); padding: 20px 20px 12px;
  background: #171412; color: #f3eadb; border: 1px solid #6b6055; border-radius: 8px; font: 15px/1.5 system-ui, sans-serif; }
.words { min-height: 0; overflow: auto; }
[hidden] { display: none !important; }
h2 { margin: 0 0 8px; font-size: 18px; outline: none; }
p, ul { margin: 0 0 12px; } ul { padding-left: 20px; } a { color: #b9a5f0; }
label { display: block; margin-bottom: 4px; }
input { box-sizing: border-box; width: 100%; margin-bottom: 12px; padding: 8px; font: inherit; color: inherit; background: #0f0d0b; border: 1px solid #8a7d6f; border-radius: 4px; }
progress { width: 100%; height: 8px; margin-bottom: 12px; accent-color: #b9a5f0; }
button { margin: 0 8px 8px 0; padding: 8px 14px; font: inherit; color: inherit; background: none; border: 1px solid #8a7d6f; border-radius: 4px; cursor: pointer; }
button.main { color: #171412; background: #b9a5f0; border-color: #b9a5f0; font-weight: 600; }
:focus-visible { outline: 2px solid #b9a5f0; outline-offset: 2px; }
.error { color: #b9a5f0; }`;

/** @param {any} win @param {any} [settings] replaces addresses (`openlab`, `base`, ...) and timing */
function openPanel(win = globalThis, settings = {}) {
  const doc = win.document;
  if (win.location.hostname !== 'www.bandlab.com') return win.alert('Open your project on www.bandlab.com first, then start the exporter there.');
  const open = doc.getElementById('openlabanda-exporter');
  if (open) return open.focus();

  const el = (/** @type {string} */ tag, /** @type {any} */ props = {}, /** @type {any[]} */ ...children) => {
    const node = Object.assign(doc.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const host = el('div', { id: 'openlabanda-exporter', tabIndex: -1 });
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];

  const heading = el('h2', { id: 'title', tabIndex: -1, textContent: 'Bring this song to OpenLabanda.Studio' });
  const link = el('input', { id: 'link', type: 'url' });
  const address = el('div', { hidden: !!revisionIdFrom(win.location.href) },
    el('label', { htmlFor: 'link', textContent: 'Address of the project' }), link);
  const intro = el('div', {},
    el('p', { textContent: 'This copies one of your own BandLab projects to OpenLabanda.Studio in a new tab, and changes nothing in it.' }),
    el('p', { textContent: 'Your sign-in is used only for BandLab, and only while this window works.' }),
    el('p', {},
      el('span', { textContent: 'BandLab\'s terms restrict automated tools, so using this one is your decision. ' }),
      el('a', { href: README, target: '_blank', rel: 'noreferrer', textContent: 'What it does' })),
    address);
  const bar = el('progress', { max: 1, value: 0, hidden: true });
  bar.setAttribute('aria-label', 'Export progress');
  const status = el('p', { hidden: true });
  status.setAttribute('role', 'status');
  const problemList = el('ul', { hidden: true });
  const send = el('button', { type: 'button', className: 'main', textContent: 'Export this song' });
  const save = el('button', { type: 'button', textContent: 'Save as a file instead' });
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  // Only the words scroll in a low window, so the buttons are always in sight.
  const panel = el('section', {}, el('div', { className: 'words' }, heading, intro, bar, status, problemList), el('div', {}, send, save, cancel));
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
  const leave = () => {
    if (running) return running.abort();
    closed.abort();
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
  send.addEventListener('click', () => run(false));
  save.addEventListener('click', () => run(true));
}

openPanel();
})();
