/**
 * AudioWorklet loading that works in browsers (live and offline) and in Node tests.
 *
 * `code` is a complete worklet module as a string that calls `registerProcessor(name, ...)`.
 * Call `prepareWorklets(ctx)` once per context before building a graph; after that,
 * creating worklet nodes is synchronous.
 */
const modules = new Map<string, string>();
const ready = new WeakMap<BaseAudioContext, Promise<void>>();

export function defineWorklet(name: string, code: string): void {
  modules.set(name, code);
}

export function prepareWorklets(ctx: BaseAudioContext): Promise<void> {
  let p = ready.get(ctx);
  if (!p) {
    // Each module gets its own scope so helper names can't collide.
    const source = [...modules.values()].map((c) => `{\n${c}\n}`).join('\n');
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    ready.set(ctx, p);
  }
  return p;
}
