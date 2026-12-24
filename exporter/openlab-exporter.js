// Made from core.js and panel.js by bundle.mjs. Change those, not this.
(() => {
'use strict';
/**
 * Brings one BandLab project to OpenLab Studio, straight into its tab or as a ZIP. This file does the
 * talking; panel.js is what you see. Docs: README.md here and docs/bandlab-format.md.
 *
 * It never reads cookies or saved sign-in data. BandLab's API only answers calls that look like the
 * page's own, so `watchHeaders` copies four headers from the page's next call, keeps them in a
 * variable, and sends them to BandLab's API only.
 */

const GAP = 1200; // ms, at least, between two API calls
const POLL = 3000; // ms between looks at a track BandLab is preparing
const TRACK_LIMIT = 600_000; // ms to wait for one track
const MIX_LIMIT = 120_000; // ms to wait for the lossless mix, which BandLab may not offer
const TAB_LIMIT = 120_000; // ms OpenLab's tab may take to answer
const PAUSE = 60_000; // ms to wait when BandLab says "too many requests" without saying how long
const LONGEST_PAUSE = 300_000; // ms; when BandLab asks for more, the export stops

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
 * Sends the export to OpenLab's tab, one file at a time. The other side is src/import/receive.ts. If
 * that tab can't go on, `stop` is aborted with the reason; aborting `stop` tells the tab. A tab that
 * is still loading then can't hear it yet, so it is told again when it is ready, until `closed`.
 * @param {any} win this window @param {any} tab OpenLab's window @param {string} address
 * @param {AbortController} stop @param {AbortSignal} [closed] @param {() => number} [now] @returns {Sink}
 */
function tabSink(win, tab, address, stop, closed = new AbortController().signal, now = Date.now) {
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
    if (data.type === 'cancel') fail('The import was stopped in OpenLab Studio.');
    else if (data.type === 'got') answered(`file ${data.path}`);
    else if (data.type === 'ready') {
      // It repeats this until the song starts, so a repeat can cross `begin` on the way.
      if (begun && data.again) return;
      if (begun) return fail('OpenLab\'s tab was reloaded before the song was complete.');
      ready = true;
      answered('ready');
    }
  };
  const watch = win.setInterval(() => {
    if (tab.closed) {
      fail('OpenLab\'s tab was closed, or this page can\'t reach it.');
      close();
    } else if (waiting && now() - waiting.since > TAB_LIMIT) fail('OpenLab\'s tab doesn\'t answer.');
  }, 1000);
  const close = () => {
    win.clearInterval(watch);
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

const defaultSleep = (/** @type {number} */ ms, /** @type {AbortSignal} */ signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(undefined); }, ms);
  signal.addEventListener('abort', stop, { once: true });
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
 *   now?: () => number, sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>,
 * }} options `getHeaders` gives the page's own API headers; `again` asks for
 * new ones, because BandLab refused the last
 */
async function exportSong({
  revisionId, sink, getHeaders, signal = new AbortController().signal, onProgress = () => {},
  base = 'https://www.bandlab.com/api/v1.3', staticBase = 'https://static.bandlab.com',
  fetch = globalThis.fetch.bind(globalThis), now = Date.now, sleep = defaultSleep,
}) {
  let lastCall = -Infinity;
  let slowDowns = 0;
  /** @type {Record<string, string> | null} */
  let headers = null;
  let done = 0;
  let total = 1;
  const say = (/** @type {string} */ text) => onProgress({ done, total, text });

  /**
   * One request, strictly after the previous one. No answer at all counts as status 0. A `guess` is
   * an address that may not exist: it is not worth asking the user or BandLab a second time for.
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
      let res;
      try {
        res = await fetch(url, {
          method,
          signal: AbortSignal.any([signal, AbortSignal.timeout(api ? 60_000 : 900_000)]),
          credentials: api ? 'same-origin' : 'omit',
          headers: api && headers ? headers : {},
        });
      } catch {
        signal.throwIfAborted();
        return { ok: false, status: 0, res: null };
      }
      if (res.status === 429) {
        await res.body?.cancel();
        if (++slowDowns > 2) throw new Stopped('BandLab asked for fewer requests several times, so the export stopped there. Wait an hour before you try again.');
        // Given in seconds or as a date.
        const after = res.headers.get('Retry-After');
        const asked = Number(after) * 1000 || Date.parse(after) - now();
        if (asked > LONGEST_PAUSE) throw new Stopped(`BandLab asked for a pause of ${Math.ceil(asked / 60_000)} minutes, so the export stopped there. Try again after that.`);
        const pause = asked > 0 ? asked : PAUSE * slowDowns;
        say(`BandLab asked for a pause. Going on in ${Math.ceil(pause / 1000)} seconds.`);
        await sleep(pause, signal);
        if (guess) return { ok: false, status: 429, res: null };
        continue;
      }
      if (res.status === 401 && api && !guess) {
        await res.body?.cancel();
        if (++refused > 2) throw new Stopped('BandLab did not accept your sign-in. Sign in to BandLab again, then start over.');
        say('BandLab wants to see again that it\'s you. Click something on its page that loads or saves, and the export goes on by itself.');
        headers = await getHeaders(signal, true);
        say('Thank you. Going on.');
        continue;
      }
      return { ok: res.ok, status: res.status, res };
    }
  }
  const reason = (/** @type {number} */ status) => (status ? `BandLab answered with error ${status}` : 'there was no answer');

  /** @returns {Promise<{ bytes: Uint8Array, type: string } | string>} the file, or what went wrong */
  async function download(/** @type {string} */ url) {
    const { ok, status, res } = await request(url);
    if (!ok || !res) {
      await res?.body?.cancel();
      return reason(status);
    }
    try {
      const bytes = new Uint8Array(await res.arrayBuffer());
      const type = typeOf(bytes);
      return type ? { bytes, type } : 'the file was not sound or MIDI';
    } catch {
      signal.throwIfAborted();
      return 'the download broke off';
    }
  }

  say('Reading the project');
  const { ok, status, res } = await request(`${base}/revisions/${encodeURIComponent(revisionId)}?edit=true`, { api: true });
  if (!ok || !res) {
    throw new Error(status === 403 || status === 404
      ? 'BandLab didn\'t find this project, or your account can\'t open it.'
      : `The project could not be read: ${reason(status)}. Try again later.`);
  }
  const revision = await res.json().catch(() => null);
  if (!revision || typeof revision !== 'object') throw new Error('BandLab\'s answer could not be read. Try again later.');

  const list = (/** @type {any} */ v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const text = (/** @type {any} */ v) => (typeof v === 'string' ? v.trim() : '');
  const tracks = list(revision.tracks).filter((t) => t.id);
  const samples = new Map(list(revision.samples).filter((s) => s.id && s.status !== 'Empty' && s.name !== 'regions-mix').map((s) => [String(s.id), s]));
  // The mix before mastering is large and not needed. Clips may name a sample the list leaves out.
  samples.delete(String(revision.mastering?.drySampleId));
  const all = new Map(list(revision.samples).map((s) => [String(s.id), s]));
  for (const clip of tracks.flatMap((t) => list(t.regions))) {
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
      const { ok, status, res } = await request(url, { api: true, method, guess });
      if (ok && res) {
        const link = (await res.json().catch(() => null))?.url;
        method = 'GET';
        if (link) {
          const got = await firstOf([link]);
          if (typeof got !== 'string' || ++failures === 3) return got;
        }
      } else {
        await res?.body?.cancel();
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
 * @param {any} win the page's window @param {AbortSignal} signal @returns {Promise<Record<string, string>>}
 */
function watchHeaders(win, signal) {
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
      // Whoever wrapped these after us keeps their version, which then passes through ours.
      if (win.fetch === spies.fetch) win.fetch = fetch;
      if (prototype.open === spies.open) prototype.open = open;
      if (prototype.setRequestHeader === spies.setRequestHeader) prototype.setRequestHeader = setRequestHeader;
      signal.removeEventListener('abort', stop);
    };
    const stop = () => { restore(); reject(signal.reason); };
    const check = (/** @type {Headers} */ sent) => {
      const found = COPIED.flatMap((name) => (sent.get(name) ? [[name, sent.get(name)]] : []));
      if (isOver || found.length < COPIED.length) return;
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

/** The small window on bandlab.com. It explains, asks, and shows progress; core.js does the work. */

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
function openPanel(win = globalThis, settings = {}) {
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

openPanel();
})();
