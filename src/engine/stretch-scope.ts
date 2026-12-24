/**
 * signalsmith-stretch only hands out its engine inside an audio worklet. This pretends to be one, so it
 * can also run as a plain function, faster than real time. Import it before the library.
 */
type EngineClass = new (options: object) => { wasmReady: boolean; wasmModule: unknown };

const scope = globalThis as Record<string, unknown>;
const names = ['AudioWorkletProcessor', 'registerProcessor', 'sampleRate'] as const;
const before = names.map((n) => [n, n in scope, scope[n]] as const);

let engine: EngineClass | undefined;
scope.AudioWorkletProcessor = class { port = { postMessage() {} }; };
scope.registerProcessor = (_: string, c: EngineClass) => { engine = c; };
scope.sampleRate = 44100;

/** Starts the engine and puts the global names back. */
export async function loadEngine(): Promise<unknown> {
  if (!engine) throw new Error('Time stretching could not start. Reload the page and try again.');
  const e = new engine({ numberOfOutputs: 1, outputChannelCount: [2] });
  while (!e.wasmReady) await new Promise((r) => setTimeout(r, 1));
  for (const [name, had, value] of before) {
    if (had) scope[name] = value;
    else delete scope[name];
  }
  return e.wasmModule;
}
