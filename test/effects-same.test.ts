/** Processors that were made faster put out the very samples they did before. The fingerprints are from the code as it was then. */
import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';

const { codes } = vi.hoisted(() => ({ codes: new Map<string, string>() }));
vi.mock('../src/engine/worklet.ts', () => ({ defineWorklet: (name: string, code: string) => { codes.set(name, code); }, prepareWorklets: async () => {} }));
await import('../src/effects/flanger.ts');

interface Processor { process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>): boolean }
type Kind = (new (options: object) => Processor) & { parameterDescriptors: { name: string; defaultValue: number }[] };
const BLOCK = 128;
const LOOPS = [1499, 1693, 1877, 2083, 2269, 2477, 2683, 2917, 3119, 3343, 3557, 3779, 4001, 4241, 4483, 4733];

function output(name: string, processorOptions: object, moving: Record<string, [number, number]>): { print: string; silent: number } {
  let kind!: Kind;
  new Function('registerProcessor', 'AudioWorkletProcessor', codes.get(name)!)((_: string, c: Kind) => { kind = c; }, class { port = {}; });
  const node = new kind({ processorOptions });
  const params = Object.fromEntries(kind.parameterDescriptors.map((d) => [d.name, Float32Array.of(d.defaultValue)]));
  let seed = 5;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return seed / 2147483648; };
  const hash = createHash('sha256');
  let silent = 0;
  // Noise in stereo and mono, the tail after it, a recording of silence, broken samples, and hardly anything, twice.
  const parts: { channels: number; level: number; still?: boolean }[] = [
    { channels: 2, level: 0.5, still: true }, { channels: 1, level: 0.5 }, { channels: 0, level: 0 }, { channels: 2, level: 0 }, { channels: 2, level: 1e-7 }, { channels: 0, level: 0, still: true },
  ];
  for (let i = 0; i < 12 * 400; i++) {
    const { channels, level, still } = parts[Math.floor(i / 400) % parts.length]!;
    if (!still && i % 9 === 0) for (const [key, [low, high]] of Object.entries(moving)) params[key]![0] = low + (high - low) * Math.abs(random());
    const input = Array.from({ length: channels }, () => Float32Array.from({ length: BLOCK }, () => random() * level));
    if (channels === 1 && i % 50 === 0) input[0]![7] = NaN;
    const out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    Object.assign(globalThis, { currentFrame: i * BLOCK });
    node.process([input], [out], params);
    for (const side of out) hash.update(new Uint8Array(side.buffer));
    if (out.every((side) => side.every((v) => v === 0))) silent++;
  }
  return { print: hash.digest('hex').slice(0, 16), silent };
}

test.each([
  ['ol-tank', { loops: LOOPS, damping: -6 }, { decay: [0.05, 0.4], damp: [500, 14500] }, '916bc0854d471a11'],
  ['ol-tank', { loops: LOOPS }, { decay: [0.05, 0.4] }, 'ba31fa96a2f5521b'],
  ['ol-flanger', {}, { depth: [0, 1], feedback: [-0.8, 0.8], mix: [0, 1], manual: [0.001, 0.01] }, '81b2efe87a55818d'],
] as [string, object, Record<string, [number, number]>, string][])('%s with %j', (name, options, moving, print) => {
  Object.assign(globalThis, { sampleRate: 44100 });
  const got = output(name, options, moving);
  expect(got.print).toBe(print);
  // It did get to where nothing is left, and began again.
  expect(got.silent).toBeGreaterThan(200);
});
