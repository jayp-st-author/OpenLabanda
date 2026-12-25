/** Web Workers for Node, which has its own kind. */
import { Worker as Thread } from 'node:worker_threads';

const START = `
const { parentPort, workerData } = require('node:worker_threads');
globalThis.self = globalThis;
globalThis.postMessage = (message, options) => parentPort.postMessage(message, options?.transfer);
import(workerData).then(() => {
  // See BiquadFilterNode in src/engine/soft/nodes.ts. Workers for other things have no Web Audio.
  if (globalThis.BiquadFilterNode) BiquadFilterNode.rounds = false;
  parentPort.on('message', (data) => globalThis.onmessage({ data }));
});
`;

/** All that have been started, for tests to look at. */
export const started: NodeWorker[] = [];

export class NodeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  ended = false;
  private readonly thread: Thread;
  readonly url: string;
  constructor(url: URL) {
    this.url = url.href;
    this.thread = new Thread(START, { eval: true, workerData: url.href });
    this.thread.on('message', (data) => { if (!this.ended) this.onmessage?.({ data }); });
    this.thread.on('error', (error) => this.onerror?.({ message: String(error) }));
    started.push(this);
  }
  postMessage(message: unknown, transfer: ArrayBuffer[] = []): void { this.thread.postMessage(message, transfer); }
  terminate(): void {
    this.ended = true;
    void this.thread.terminate();
  }
}
