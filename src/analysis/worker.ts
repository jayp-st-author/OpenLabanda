import { run, type Job } from './jobs.ts';

self.onmessage = ({ data }: MessageEvent<Job>) => self.postMessage(run(data));
