export const OPENLAB = 'https://openlab.test';
type Listener = (e: { source: unknown; origin: string; data: unknown }) => void;

/** Two tabs that can only talk through postMessage: BandLab's, and OpenLabanda.Studio's opened from it. */
export function twoTabs() {
  const log: { to: string; data: Record<string, unknown> }[] = [];
  let posted: (data: Record<string, unknown>) => void = () => {};
  const tab = (origin: string) => {
    const listeners = new Map<string, Set<Listener>>();
    const timers = new Set<() => void>();
    const self = {
      closed: false, opener: null as unknown,
      addEventListener: (type: string, f: Listener) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(f)); },
      removeEventListener: (type: string, f: Listener) => { listeners.get(type)?.delete(f); },
      setInterval: (f: () => void) => { timers.add(f); return f; },
      clearInterval: (f: () => void) => { timers.delete(f); },
    };
    const hear = (source: unknown, from: string, data: unknown) => {
      for (const f of [...listeners.get('message') ?? []]) f({ source, origin: from, data });
    };
    /** This tab as another one sees it. */
    const seenFrom = (sender: () => unknown, from: string) => ({
      get closed() { return self.closed; },
      get parent(): object { return this; },
      postMessage(data: Record<string, unknown>, target: string) {
        if (target !== origin || self.closed) return;
        const copy = structuredClone(data);
        log.push({ to: origin, data: copy });
        posted(copy);
        queueMicrotask(() => { if (!self.closed) hear(sender(), from, copy); });
      },
    });
    return { self, hear, seenFrom, tick: () => { for (const f of [...timers]) f(); }, isQuiet: () => !timers.size && ![...listeners.values()].some((l) => l.size), leave: () => { for (const f of [...listeners.get('pagehide') ?? []]) (f as () => void)(); } };
  };
  const bandlab = tab('https://www.bandlab.com');
  const openlab = tab(OPENLAB);
  const openlabHandle: object = openlab.seenFrom(() => bandlabHandle, 'https://www.bandlab.com');
  const bandlabHandle: object = bandlab.seenFrom(() => openlabHandle, OPENLAB);
  openlab.self.opener = bandlabHandle;
  return { log, bandlab, openlab, openlabHandle, bandlabHandle, onPost: (f: (data: Record<string, unknown>) => void) => { posted = f; } };
}
