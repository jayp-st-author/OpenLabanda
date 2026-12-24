/**
 * Chromium starts a feedback loop at whichever of its nodes is asked first, and asks in the order of memory
 * addresses. A loop with one way out always starts there. With several, the same song sounds different each
 * time, and what an imported song keeps of its finished mix no longer fits. Node never shows this.
 */
import { afterEach, expect, test, vi } from 'vitest';
import { defaultParams, effects } from '../src/effects/registry.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';

afterEach(() => { vi.restoreAllMocks(); });

type Edges = Map<unknown, Set<unknown>>;

/** Every node that can be reached from one, itself only if a loop leads back. */
function reach(edges: Edges, from: unknown, without?: unknown): Set<unknown> {
  const seen = new Set<unknown>(), todo = [...edges.get(from) ?? []];
  for (let n = todo.pop(); n; n = todo.pop()) {
    if (n === without || seen.has(n)) continue;
    seen.add(n);
    todo.push(...edges.get(n) ?? []);
  }
  return seen;
}

/** What makes the order matter, if anything does. */
function problem(edges: Edges): string | null {
  for (const node of edges.keys()) {
    const loop = [...reach(edges, node)].filter((n) => reach(edges, n).has(node));
    if (!loop.length) continue;
    const exits = loop.filter((n) => [...edges.get(n)!].some((to) => !loop.includes(to)));
    if (exits.length > 1) return `a loop of ${loop.length} nodes with ${exits.length} ways out`;
    if (loop.some((n) => n !== exits[0] && reach(edges, n, exits[0]).has(n))) return 'a loop inside a loop';
  }
  return null;
}

test('every feedback loop in the effects always starts at the same place', async () => {
  const ctx = new OfflineAudioContext(2, 128, 44100);
  await prepareWorklets(ctx);
  let edges: Edges = new Map();
  let proto = Object.getPrototypeOf(ctx.createGain()) as AudioNode;
  while (!Object.hasOwn(proto, 'connect')) proto = Object.getPrototypeOf(proto) as AudioNode;
  const connect = proto.connect;
  vi.spyOn(proto, 'connect').mockImplementation(function record(this: AudioNode, ...args: unknown[]) {
    edges.set(this, (edges.get(this) ?? new Set()).add(args[0]));
    return (connect as (...a: unknown[]) => never).apply(this, args);
  } as never);
  const found: Record<string, string> = {};
  let loops = 0;
  for (const def of effects) {
    edges = new Map();
    const node = def.create(ctx, defaultParams(def), { bpm: 120 });
    node.output.connect(ctx.destination);
    const bad = problem(edges);
    if (bad) found[def.id] = bad;
    if ([...edges.keys()].some((n) => reach(edges, n).has(n))) loops++;
  }
  expect(found).toEqual({});
  // The echoes are loops, so the test does see them.
  expect(loops).toBeGreaterThan(2);
});
