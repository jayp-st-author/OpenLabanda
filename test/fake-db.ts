/** The little of IndexedDB that ProjectDb uses: stores with keys, and transactions that undo themselves. */
export class FakeDb {
  stores = new Map<string, Map<IDBValidKey, unknown>>();
  full = false;
  version = 0;
  objectStoreNames = { contains: (name: string) => this.stores.has(name) };
  createObjectStore(name: string) { this.stores.set(name, new Map()); }
  close() {}
  transaction(names: string[]) {
    const before = names.map((n) => [n, new Map(this.stores.get(n))] as const);
    let open = 0;
    let over = false;
    const tx = {
      error: null as DOMException | null,
      oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null,
      abort: () => {
        if (over) throw new DOMException('over', 'InvalidStateError');
        over = true;
        for (const [n, data] of before) this.stores.set(n, data);
        setTimeout(() => tx.onabort?.());
      },
      objectStore: (name: string) => {
        const request = (work: (data: Map<IDBValidKey, unknown>) => unknown) => {
          if (over) throw new DOMException('over', 'TransactionInactiveError');
          const r = { result: undefined as unknown, onsuccess: null as (() => void) | null };
          open++;
          setTimeout(() => {
            if (over) return;
            r.result = work(this.stores.get(name)!);
            r.onsuccess?.();
            settle();
          });
          return r;
        };
        return {
          get: (k: IDBValidKey) => request((d) => structuredClone(d.get(k))),
          getAll: () => request((d) => [...d.values()].map((v) => structuredClone(v))),
          getAllKeys: () => request((d) => [...d.keys()]),
          put: (v: unknown, k: IDBValidKey) => request((d) => {
            if (!this.full) return void d.set(k, v instanceof Blob ? v : structuredClone(v));
            tx.error = new DOMException('full', 'QuotaExceededError');
            tx.abort();
          }),
          delete: (k: IDBValidKey) => request((d) => void d.delete(k)),
        };
      },
    };
    const settle = () => setTimeout(() => {
      if (--open || over) return;
      over = true;
      tx.oncomplete?.();
    });
    return tx;
  }
}

/** What `indexedDB` is for a test. */
export const openFake = (fake: FakeDb) => ({
  open: (_: string, version: number) => {
    const r = { result: fake, onupgradeneeded: null as ((e: { oldVersion: number }) => void) | null, onsuccess: null as (() => void) | null };
    setTimeout(() => {
      if (fake.version < version) r.onupgradeneeded?.({ oldVersion: fake.version });
      fake.version = version;
      r.onsuccess?.();
    });
    return r;
  },
});
