/**
 * Two computers in one test: each tab gets its own copy of the app's code, and each computer its own storage and its own
 * line to the server, which can be cut. Everything a tab starts, timers and answers included, knows which tab it is.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { connect, createServer, type Server, type Socket } from 'node:net';
// The tab's own fetch and WebSocket below go through these.
const { fetch: realFetch, WebSocket: RealSocket } = globalThis;
import { vi } from 'vitest';

type Table = Map<IDBValidKey, unknown>;
const copy = (v: unknown) => (v instanceof Blob ? v : structuredClone(v));
const soon = (work: () => void) => { setTimeout(work); };

/** The little of IndexedDB that the app uses. */
export function indexedDb() {
  const all = new Map<string, { version: number; tables: Map<string, Table> }>();
  const open = (name: string, version: number) => {
    const db = all.get(name) ?? { version: 0, tables: new Map<string, Table>() };
    all.set(name, db);
    const result = {
      close() {},
      objectStoreNames: { contains: (n: string) => db.tables.has(n) },
      createObjectStore: (n: string) => { db.tables.set(n, new Map()); },
      transaction(names: string[]) {
        const before = names.map((n) => [n, new Map(db.tables.get(n))] as const);
        let waiting = 0;
        let over = false;
        const tx = {
          error: null, oncomplete: null as (() => void) | null, onabort: null as (() => void) | null,
          abort() { over = true; for (const [n, t] of before) db.tables.set(n, t); soon(() => tx.onabort?.()); },
          objectStore(n: string) {
            const ask = (work: (t: Table) => unknown) => {
              const r = { result: undefined as unknown, onsuccess: null as (() => void) | null };
              waiting++;
              soon(() => {
                if (over) return;
                r.result = work(db.tables.get(n)!);
                r.onsuccess?.();
                soon(() => { if (!--waiting && !over) { over = true; tx.oncomplete?.(); } });
              });
              return r;
            };
            return {
              get: (k: IDBValidKey) => ask((t) => copy(t.get(k))), getAll: () => ask((t) => [...t.values()].map(copy)), getAllKeys: () => ask((t) => [...t.keys()]),
              put: (v: unknown, k: IDBValidKey) => { const kept = copy(v); return ask((t) => void t.set(k, kept)); }, delete: (k: IDBValidKey) => ask((t) => void t.delete(k)),
            };
          },
        };
        return tx;
      },
    };
    const request = { result, error: null, onupgradeneeded: null as ((e: { oldVersion: number }) => void) | null, onsuccess: null as (() => void) | null };
    soon(() => {
      if (db.version < version) request.onupgradeneeded?.({ oldVersion: db.version });
      db.version = version;
      request.onsuccess?.();
    });
    return request;
  };
  return { open };
}

/** A line to the database that can be cut and joined again. Cut, nothing else gets through either. */
class Line {
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;
  up = true;
  /** Bytes that came down, frames and all. */
  down = 0;
  port = 0;
  constructor(to: URL) {
    this.server = createServer((near) => {
      if (!this.up) { near.destroy(); return; }
      const far = connect(Number(to.port || 80), to.hostname);
      for (const [a, b] of [[near, far], [far, near]] as const) {
        this.sockets.add(a);
        a.setNoDelay(true);
        if (a === far) a.on('data', (x) => { this.down += x.length; });
        a.pipe(b);
        a.on('error', () => {});
        a.on('close', () => { this.sockets.delete(a); b.destroy(); });
      }
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((done) => { this.server.listen(0, '127.0.0.1', done); });
    this.port = (this.server.address() as { port: number }).port;
  }
  /** What is sent now, either way, is only on its way until `let`. */
  hold(): void { for (const s of this.sockets) s.cork(); }
  let(): void { for (const s of this.sockets) s.uncork(); }
  cut(): void { this.up = false; for (const s of this.sockets) s.destroy(); }
  join(): void { this.up = true; }
  close(): void { this.cut(); this.server.close(); }
}

const load = async () => ({
  auth: await import('../src/online/auth.ts'), config: await import('../src/online/config.ts'), invites: await import('../src/online/invites.ts'),
  songs: await import('../src/online/songs.ts'), api: await import('../src/online/client.ts'), people: await import('../src/online/people.ts'),
  chat: await import('../src/online/chat.ts'), files: await import('../src/online/sounds.ts'), bands: await import('../src/online/bands.ts'), published: await import('../src/online/published.ts'),
  session: await import('../src/ui/online/session.ts'), room: await import('../src/ui/online/room.ts'), online: await import('../src/ui/online/state.ts'),
  queue: await import('../src/ui/online/queue.ts'), keep: await import('../src/ui/online/keep.ts'), song: await import('../src/ui/song.ts'), studio: await import('../src/ui/session.ts'),
  store: await import('../src/model/store.ts'), sounds: await import('../src/ui/sounds.ts'), toast: await import('../src/ui/toast.ts'),
  mine: await import('../src/ui/sounds/mine.ts'), sync: await import('../src/ui/sounds/sync.ts'),
});
type App = Awaited<ReturnType<typeof load>>;

export class Tab {
  dead = false;
  app!: App;
  off = (): void => {};
  private readonly end = new AbortController();
  /** The real locks, but each computer has its own, and a tab lets go of its when it is gone. */
  readonly locks = {
    request: (name: string, ...rest: unknown[]) => {
      // In a browser nothing of a closed tab runs any more.
      if (this.dead) return new Promise<never>(() => {});
      const work = rest.pop() as (lock: unknown) => unknown;
      const over = new Promise<void>((done) => { this.end.signal.addEventListener('abort', () => done()); });
      return locks.request(`${this.computer.name} ${name}`, (rest[0] ?? {}) as LockOptions, (lock) => tabs.run(this, () => Promise.race([work(lock), over])));
    },
    query: async () => {
      const mine = `${this.computer.name} `;
      const own = (all: LockInfo[] = []) => all.filter((l) => l.name!.startsWith(mine)).map((l) => ({ ...l, name: l.name!.slice(mine.length) }));
      const { held, pending } = await locks.query();
      return { held: own(held), pending: own(pending) };
    },
  };
  readonly line: Line;
  readonly page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  constructor(readonly computer: Computer) { this.line = new Line(new URL(computer.studio.database)); }
  /** Do something in this tab. */
  run<T>(work: (app: App) => T): T { return tabs.run(this, () => work(this.app)); }
  /** Gone from one moment to the next, as when the browser is ended. */
  kill(): void {
    this.dead = true;
    this.line.close();
    this.end.abort();
    this.run(({ room }) => { room.liveSong()?.close(); this.off(); });
  }
}
const tabs = new AsyncLocalStorage<Tab>();
const { locks } = navigator;
const here = (): Tab => { const tab = tabs.getStore(); if (!tab) throw new Error('This runs outside every tab.'); return tab; };

/** Where everything is. */
export interface Studio { database: string; project: string; auth: string; doorman: string }
export class Computer {
  readonly kept = new Map<string, string>();
  readonly name = crypto.randomUUID();
  readonly files = indexedDb();
  constructor(readonly studio: Studio) {}
  async tab(): Promise<Tab> {
    const tab = new Tab(this);
    await tab.line.open();
    vi.resetModules();
    const { database, project, auth, doorman } = this.studio;
    for (const [name, value] of Object.entries({ API_KEY: 'only-a-test', AUTH_DOMAIN: 'localhost', DATABASE_URL: database, PROJECT_ID: project, AUTH_EMULATOR: auth })) vi.stubEnv(`VITE_FIREBASE_${name}`, value);
    vi.stubEnv('VITE_DOORMAN_URL', doorman);
    await tabs.run(tab, async () => {
      tab.app = await load();
      // Fetched now, or every tab would get the copy of the one that was opened last.
      await tab.app.api.client();
      tab.off = tab.app.session.watchOnline();
      // As the window for signing in does.
      await tab.app.session.warmUp();
    });
    return tab;
  }
}

/** The database tells the library its own address, so the way through the tab's line is put in here. */
class TabSocket extends RealSocket {
  constructor(to: string | URL, protocols?: string | string[]) {
    const url = new URL(to);
    url.host = `127.0.0.1:${here().line.port}`;
    super(url, protocols);
  }
}
const tabFetch: typeof fetch = async (to, init) => {
  const tab = tabs.getStore();
  if (tab && !tab.line.up) throw new TypeError('Failed to fetch');
  // Browsers say which page is asking.
  const got = await realFetch(to, tab ? { ...init, headers: { ...init?.headers as Record<string, string>, origin: location.origin } } : init);
  if (tab && !tab.line.up) throw new TypeError('Failed to fetch');
  return got;
};
/** As much of it as sending a sound takes. */
class TabRequest {
  readonly upload: { onprogress?(e: { loaded: number }): void } = {};
  status = 0;
  onload?(): void;
  onerror?(): void;
  onabort?(): void;
  onloadend?(): void;
  private readonly over = new AbortController();
  private to = '';
  open(_method: string, to: string): void { this.to = to; }
  abort(): void { this.over.abort(); }
  send(body: Blob): void {
    this.upload.onprogress?.({ loaded: body.size / 2 });
    tabFetch(this.to, { method: 'PUT', body, signal: this.over.signal }).then((got) => { this.status = got.status; this.onload?.(); }, () => { if (this.over.signal.aborted) this.onabort?.(); else this.onerror?.(); }).finally(() => this.onloadend?.());
  }
}

class SilentContext extends OfflineAudioContext { outputLatency = 0; baseLatency = 0; constructor() { super(2, 128, 44100); } }
const never = { open: () => ({}) };
/** Turns Node into something the app takes for a browser. */
export function browser(): void {
  const page = (name: 'addEventListener' | 'removeEventListener') => (...args: unknown[]) => (tabs.getStore()?.page as unknown as Record<string, (...a: unknown[]) => void> | undefined)?.[name]!(...args);
  Object.assign(globalThis, {
    window: globalThis, AudioContext: SilentContext, fetch: tabFetch, WebSocket: TabSocket, XMLHttpRequest: TabRequest, innerWidth: 1440, innerHeight: 900, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    addEventListener: page('addEventListener'), removeEventListener: page('removeEventListener'),
    document: { get visibilityState() { return tabs.getStore()?.page.visibilityState; }, addEventListener: page('addEventListener'), removeEventListener: page('removeEventListener') },
    location: new URL('http://localhost:5181/'), history: { replaceState() {} },
    localStorage: {
      getItem: (k: string) => here().computer.kept.get(k) ?? null, setItem: (k: string, v: string) => { if (!here().dead) here().computer.kept.set(k, v); },
      removeItem: (k: string) => { if (!here().dead) here().computer.kept.delete(k); },
    },
  });
  // It would carry one computer's sign-in over to the other.
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true, get locks() { return tabs.getStore()?.locks; } } });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get: () => (here().dead ? never : here().computer.files) });
}
