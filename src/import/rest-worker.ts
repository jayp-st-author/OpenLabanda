import { createParts, free, type Parts, soundsIn } from './rest-parts.ts';

let parts: Parts | null = null;
/** First the settings, then jobs. Every job gets one answer, in order. New settings begin something new. */
self.onmessage = ({ data }: MessageEvent<Parameters<typeof createParts> | [keyof Parts, ...unknown[]]>) => {
  if (typeof data[0] === 'number') {
    parts = createParts(...(data as Parameters<typeof createParts>));
    return;
  }
  const [job, ...args] = data as [keyof Parts, ...unknown[]];
  const answer = (parts![job] as (...args: unknown[]) => unknown)(...args);
  self.postMessage(answer, { transfer: soundsIn(answer).map((x) => x.buffer) });
  free(soundsIn(args));
};
