import { run, type Job } from './jobs.ts';

/** Sends numbers for how far it is, and then the answer, which never is a number. */
self.onmessage = ({ data }: MessageEvent<Job>) => self.postMessage(run(data, (fraction) => self.postMessage(fraction)));
