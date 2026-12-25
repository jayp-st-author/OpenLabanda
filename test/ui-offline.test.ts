/** The service worker with a stand-in browser around it, and when the studio says that a new version is ready. */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { disk, studio, ui } from './ui-kit.ts';

const HOME = 'https://someone.github.io/openlab-studio/';
const source = readFileSync(new URL('../src/ui/offline-worker.js', import.meta.url), 'utf8');

/** What stays in the browser between versions. */
class Shelf {
  caches = new Map<string, Map<string, string>>();
  net = new Map<string, string>();
  asked: string[] = [];
  online = true;
  constructor(files: Record<string, string>) { this.publish(files); }
  publish(files: Record<string, string>) { this.net = new Map(Object.entries(files).map(([path, body]) => [new URL(path === 'index.html' ? './' : path, HOME).href, body])); }
  /** Run one version of the worker. The "hash" of a file here is its contents. */
  start(version: string, files: Record<string, string>) {
    const heard: Record<string, (event: object) => void> = {};
    const shelf = this;
    const url = (key: string) => new URL(key, HOME).href;
    const match = (name: string, key: string) => { const body = shelf.caches.get(name)?.get(url(key)); return body === undefined ? undefined : new Response(body); };
    const state = { skipped: false };
    runInNewContext(source.replace('const FILES = {};', `const FILES = ${JSON.stringify(files)};`).replace("const VERSION = '';", `const VERSION = '${version}';`), {
      self: {
        registration: { scope: HOME }, clients: { claim: async () => {} }, skipWaiting: async () => { state.skipped = true; },
        addEventListener: (type: string, run: (event: object) => void) => { heard[type] = run; },
      },
      caches: {
        open: async (name: string) => {
          if (!shelf.caches.has(name)) shelf.caches.set(name, new Map());
          return { put: async (key: string, r: Response) => { shelf.caches.get(name)?.set(url(key), await r.text()); }, match: async (key: string) => match(name, key) };
        },
        match: async (key: string) => [...shelf.caches.keys()].map((name) => match(name, key)).find(Boolean),
        keys: async () => [...shelf.caches.keys()], delete: async (name: string) => shelf.caches.delete(name),
      },
      fetch: async (to: string | { url: string }, options: { integrity?: string } = {}) => {
        const address = url(typeof to === 'string' ? to : to.url);
        shelf.asked.push(address);
        if (!shelf.online) throw new TypeError('offline');
        const body = shelf.net.get(address);
        if (body !== undefined && options.integrity !== undefined && options.integrity !== body) throw new TypeError('integrity');
        return body === undefined ? new Response('', { status: 404 }) : new Response(body);
      },
    });
    const wait = async (type: string, more = {}) => { let job: unknown; heard[type]!({ waitUntil: (p: unknown) => { job = p; }, ...more }); await job; };
    return {
      state, install: () => wait('install'), activate: () => wait('activate'), message: (data: string) => heard.message!({ data }),
      /** What the page gets, or undefined when the worker leaves the request to the browser. */
      async ask(address: string, method = 'GET') {
        let answer: Promise<Response> | undefined;
        heard.fetch!({ request: { url: new URL(address, HOME).href, method }, respondWith: (r: Promise<Response>) => { answer = r; } });
        return answer && (await answer).text();
      },
    };
  }
}
const ONE = { 'index.html': 'page 1', 'assets/index-1.js': 'code 1', 'assets/font.woff2': 'font', 'mark.svg': 'mark' };
const TWO = { ...ONE, 'index.html': 'page 2', 'assets/index-2.js': 'code 2' };
Reflect.deleteProperty(TWO, 'assets/index-1.js');

describe('the service worker', () => {
  it('opens the studio without internet after one visit, with any ending on the address', async () => {
    const shelf = new Shelf(ONE);
    const worker = shelf.start('1', ONE);
    await worker.install();
    await worker.activate();
    shelf.online = false;
    for (const page of ['./', 'index.html', './?from=home', './#receive']) expect(await worker.ask(page)).toBe('page 1');
    expect(await worker.ask('assets/index-1.js')).toBe('code 1');
  });
  it('leaves everything that isn\'t ours to the browser, and keeps none of it', async () => {
    const shelf = new Shelf(ONE);
    const worker = shelf.start('1', ONE);
    await worker.install();
    for (const other of ['https://www.bandlab.com/song', 'https://someone.github.io/', 'https://someone.github.io/other/index.html', 'private/song.zip', 'constructor']) {
      expect(await worker.ask(other)).toBeUndefined();
    }
    expect(await worker.ask('./', 'POST')).toBeUndefined();
    expect([...shelf.caches.values()].flatMap((c) => [...c.keys()]).sort()).toEqual(['', 'assets/font.woff2', 'assets/index-1.js', 'mark.svg'].map((f) => HOME + (f || 'index.html')).sort());
  });
  it('updates beside the old version, loads only what changed, and waits to be let in', async () => {
    const shelf = new Shelf(ONE);
    const old = shelf.start('1', ONE);
    await old.install();
    shelf.publish(TWO);
    shelf.asked = [];
    const next = shelf.start('2', TWO);
    await next.install();
    expect(shelf.asked.filter((a) => a.includes('assets/'))).toEqual([`${HOME}assets/index-2.js`]);
    expect([next.state.skipped, await old.ask('./')]).toEqual([false, 'page 1']);
    next.message('update');
    expect(next.state.skipped).toBe(true);
    await next.activate();
    expect(await next.ask('./')).toBe('page 2');
    // A tab that still runs the old version can load the rest of it.
    expect(await next.ask('assets/index-1.js')).toBe('code 1');
  });
  it('refuses a mix of two versions, and leaves the old one working', async () => {
    const shelf = new Shelf(ONE);
    const old = shelf.start('1', ONE);
    await old.install();
    shelf.publish({ ...TWO, 'index.html': 'page 3' });
    await expect(shelf.start('2', TWO).install()).rejects.toThrow('integrity');
    expect(shelf.caches.size).toBe(1);
    expect(await old.ask('./')).toBe('page 1');
  });
  it('removes versions nobody can still have open, and never another site\'s', async () => {
    const shelf = new Shelf(ONE);
    shelf.caches.set('someone else', new Map());
    for (const v of ['1', '2', '3', '4']) { const w = shelf.start(v, ONE); await w.install(); await w.activate(); }
    expect([...shelf.caches.keys()].map((k) => k.split(' ').at(-1))).toEqual(['else', '2', '3', '4']);
  });
});

describe('one click on the update', () => {
  class Worker_ extends EventTarget {
    asked = 0;
    name: string; state: string; onAsk: () => void;
    constructor(name: string, state: string, onAsk = () => {}) { super(); this.name = name; this.state = state; this.onAsk = onAsk; }
    postMessage() { this.asked++; this.onAsk(); }
    to(state: string) { this.state = state; this.dispatchEvent(new Event('statechange')); }
  }
  /** A registration where `newer` is found by looking, if it is there. */
  const browser = (waiting: string | null, newer?: { name: string; fails?: boolean }) => {
    const r = {
      active: 'old', installing: null as Worker_ | null, waiting: null as Worker_ | null,
      async update() {
        if (!newer) return;
        const w = r.installing = make(newer.name, 'installing');
        setTimeout(() => {
          r.installing = null;
          if (newer.fails) { w.to('redundant'); return; }
          const before = r.waiting;
          r.waiting = w;
          before?.to('redundant');
          w.to('installed');
        }, 5);
      },
    };
    const make = (name: string, state: string) => {
      const w: Worker_ = new Worker_(name, state, () => {
        r.waiting = null;
        w.to('activating');
        setTimeout(() => { r.active = name; w.to('activated'); }, 5);
      });
      return w;
    };
    if (waiting) r.waiting = make(waiting, 'installed');
    return r;
  };
  const click = async (r: ReturnType<typeof browser>) => {
    const { bringNewest } = await import('../src/ui/updates.ts');
    await bringNewest(r as never);
    return [r.active];
  };
  it('ends on the newest version, also when that one is only just being found', async () => {
    expect(await click(browser('second'))).toEqual(['second']);
    expect(await click(browser('second', { name: 'third' }))).toEqual(['third']);
  });
  it('takes what is there when the newest one can\'t be loaded, or there is no internet', async () => {
    expect(await click(browser('second', { name: 'third', fails: true }))).toEqual(['second']);
    const offline = browser('second');
    offline.update = async () => { throw new TypeError('offline'); };
    expect(await click(offline)).toEqual(['second']);
  });
  it('only reloads when another tab has let it in', async () => {
    const r = browser(null);
    r.active = 'second';
    expect(await click(r)).toEqual(['second']);
  });
  it('comes before a song from BandLab, so that no old importer brings it over', async () => {
    const { newerCameIn } = await import('../src/ui/updates.ts');
    const receive = (r: ReturnType<typeof browser>, controller: unknown = r.active) => newerCameIn({ controller, getRegistration: async () => r } as never);
    expect(await receive(browser(null, { name: 'second' }))).toBe(true);
    expect(await receive(browser('second'))).toBe(true);
    // Nothing newer, no internet, or a newer one that can't be loaded: the song comes in at once.
    expect(await receive(browser(null))).toBe(false);
    expect(await receive(browser(null, { name: 'second', fails: true }))).toBe(false);
    const offline = browser(null);
    offline.update = async () => { throw new TypeError('offline'); };
    expect(await receive(offline)).toBe(false);
    // The first visit is the newest version, and a browser without service workers always loads it.
    expect(await receive(browser(null, { name: 'second' }), null)).toBe(false);
    expect(await newerCameIn(undefined)).toBe(false);
  });
  it('never gets an old page from the new worker', async () => {
    const shelf = new Shelf(ONE);
    await shelf.start('1', ONE).install();
    shelf.publish(TWO);
    const next = shelf.start('2', TWO);
    await next.install();
    // The browser may throw things away when the disk is full.
    shelf.caches.get([...shelf.caches.keys()].at(-1)!)!.clear();
    expect(await next.ask('./')).toBe('page 2');
    expect(await next.ask('assets/index-1.js')).toBe('code 1');
  });
});

describe('the message about a new version', () => {
  afterEach(() => { vi.useRealTimers(); });
  const begin = async () => {
    const { offerUpdate } = await import('../src/ui/updates.ts');
    await ui.song.newSong();
    ui.toast.useToasts.setState({ toasts: [] });
    return offerUpdate;
  };
  it('stays until it is closed, beside other messages, and comes back after an hour', async () => {
    const offerUpdate = await begin();
    vi.useFakeTimers();
    offerUpdate(async () => {}, () => {});
    for (const text of ['one', 'two', 'three', 'four']) ui.toast.toast({ text });
    await vi.advanceTimersByTimeAsync(3 * 3_600_000);
    expect(offers()).toHaveLength(1);
    const { id, closed } = offers()[0]!;
    ui.toast.dismissToast(id);
    closed!();
    await vi.advanceTimersByTimeAsync(3_500_000);
    expect(offers()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(offers()).toHaveLength(1);
  });
  it('comes back when it was pressed during a recording, or one began while the new version was on its way', async () => {
    const offerUpdate = await begin();
    const recording = (on: boolean) => ui.session.useTransportState.setState({ recording: on });
    let reloads = 0;
    let arrived = () => {};
    let asked = 0;
    offerUpdate(() => { asked++; return new Promise<void>((done) => { arrived = done; }); }, () => { reloads++; });
    const press = () => { const { id, actions } = offers()[0]!; ui.toast.dismissToast(id); actions![0]!.run(); };
    recording(true);
    press();
    await expect.poll(() => ui.toast.useToasts.getState().toasts.some((t) => t.text.startsWith('Stop recording first'))).toBe(true);
    expect([offers().length, asked]).toEqual([0, 0]);
    recording(false);
    await expect.poll(() => offers().length).toBe(1);
    press();
    await expect.poll(() => asked).toBe(1);
    recording(true);
    arrived();
    await expect.poll(() => ui.song.useApp.getState().busy).toBe(null);
    recording(false);
    await expect.poll(() => offers().length).toBe(1);
    expect(reloads).toBe(0);
    press();
    await expect.poll(() => asked).toBe(2);
    // Changed in the last moment: saved before the reload.
    ui.actions.createTrack('drums');
    arrived();
    await expect.poll(() => reloads).toBe(1);
    expect(disk.songs.get(studio().project.id)!.tracks).toHaveLength(1);
  });
  const offers = () => ui.toast.useToasts.getState().toasts.filter((t) => t.actions?.[0]?.label === 'Reload to update');
  it('waits until the song is saved and nothing is recording, comes once, and saves before it reloads', async () => {
    const { offerUpdate } = await import('../src/ui/updates.ts');
    await ui.song.newSong();
    let reloads = 0;
    ui.session.useTransportState.setState({ recording: true });
    ui.actions.createTrack('audio');
    offerUpdate(async () => {}, () => { reloads++; });
    await ui.song.saveNow();
    expect(offers()).toHaveLength(0);
    ui.session.useTransportState.setState({ recording: false });
    expect(offers()).toHaveLength(1);
    const { run } = offers()[0]!.actions![0]!;
    ui.toast.useToasts.setState({ toasts: [] });
    ui.actions.createTrack('drums');
    disk.full = true;
    run();
    await expect.poll(() => ui.song.useApp.getState().save).toBe('failed');
    expect(reloads).toBe(0);
    // Once it could be saved it is offered again.
    disk.full = false;
    await ui.song.saveNow();
    await expect.poll(() => offers().length).toBe(1);
    offers()[0]!.actions![0]!.run();
    await expect.poll(() => reloads).toBe(1);
    expect(disk.songs.get(studio().project.id)!.tracks).toHaveLength(2);
  });
});
