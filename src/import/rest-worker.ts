import { createParts, free, type Parts } from './rest-parts.ts';

let parts: Parts | null = null;
/** First the settings, then jobs. Every job gets one answer, in order. */
self.onmessage = ({ data }: MessageEvent<Parameters<typeof createParts> | [keyof Parts, ...unknown[]]>) => {
  if (!parts) {
    parts = createParts(...(data as Parameters<typeof createParts>));
    return;
  }
  const [job, ...args] = data as [keyof Parts, ...unknown[]];
  self.postMessage((parts[job] as (...args: unknown[]) => unknown)(...args));
  free(args.flat());
};
