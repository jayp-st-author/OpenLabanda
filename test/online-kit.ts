/**
 * Two computers in one test: each tab gets its own copy of the app's code, and each computer its own storage and its own
 * line to the server, which can be cut. Everything a tab starts, timers and answers included, knows which tab it is.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { connect, createServer, type Server, type Socket } from 'node:net';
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

/** A line to the server that can be cut and joined again. */
class Line {
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;
  private up = true;
  port = 0;
  constructor(to: URL) {
    this.server = createServer((near) => {
      if (!this.up) { near.destroy(); return; }
      const far = connect(Number(to.port || 80), to.hostname);
      for (const [a, b] of [[near, far], [far, near]] as const) {
        this.sockets.add(a);
        a.setNoDelay(true);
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
  cut(): void { this.up = false; for (const s of this.sockets) s.destroy(); }
  join(): void { this.up = true; }
  close(): void { this.cut(); this.server.close(); }
}

const load = async () => ({
  auth: await import('../src/online/auth.ts'), config: await import('../src/online/config.ts'), invites: await import('../src/online/invites.ts'),
  songs: await import('../src/online/songs.ts'), api: await import('../src/online/client.ts'), profiles: await import('../src/online/profiles.ts'),
  bands: await import('../src/online/bands.ts'), files: await import('../src/online/sounds.ts'),
  session: await import('../src/ui/online/session.ts'), room: await import('../src/ui/online/room.ts'), online: await import('../src/ui/online/state.ts'),
  keep: await import('../src/ui/online/keep.ts'), song: await import('../src/ui/song.ts'), studio: await import('../src/ui/session.ts'),
  store: await import('../src/model/store.ts'), sounds: await import('../src/ui/sounds.ts'), toast: await import('../src/ui/toast.ts'),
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
      const work = rest.pop() as (lock: unknown) => unknown;
      const over = new Promise<void>((done) => { this.end.signal.addEventListener('abort', () => done()); });
      return locks.request(`${this.computer.name} ${name}`, (rest[0] ?? {}) as LockOptions, (lock) => tabs.run(this, () => Promise.race([work(lock), over])));
    },
    query: () => locks.query(),
  };
  readonly line: Line;
  readonly page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  constructor(readonly computer: Computer, server: string) { this.line = new Line(new URL(server)); }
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

export class Computer {
  readonly kept = new Map<string, string>();
  readonly name = crypto.randomUUID();
  readonly files = indexedDb();
  constructor(private readonly server: string, private readonly key: string) {}
  async tab(): Promise<Tab> {
    const tab = new Tab(this, this.server);
    await tab.line.open();
    vi.resetModules();
    vi.stubEnv('VITE_SUPABASE_URL', `http://127.0.0.1:${tab.line.port}`);
    vi.stubEnv('VITE_SUPABASE_KEY', this.key);
    await tabs.run(tab, async () => {
      tab.app = await load();
      tab.off = tab.app.session.watchOnline();
    });
    return tab;
  }
}

class SilentContext extends OfflineAudioContext { outputLatency = 0; baseLatency = 0; constructor() { super(2, 128, 44100); } }
const never = { open: () => ({}) };
/** Turns Node into something the app takes for a browser. */
export function browser(): void {
  const page = (name: 'addEventListener' | 'removeEventListener') => (...args: unknown[]) => (tabs.getStore()?.page as unknown as Record<string, (...a: unknown[]) => void> | undefined)?.[name]!(...args);
  Object.assign(globalThis, {
    window: globalThis, AudioContext: SilentContext, innerWidth: 1440, innerHeight: 900, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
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
