import { encode, type Mp3Job } from './mp3-core.ts';

self.onmessage = ({ data }: MessageEvent<Mp3Job>) => {
  self.postMessage(encode(data, (fraction) => self.postMessage(fraction)));
};
