import { encode, type Mp3Job } from './mp3-core.ts';

self.onmessage = ({ data }: MessageEvent<Mp3Job>) => {
  encode(data, (fraction) => self.postMessage(fraction))
    .then((bytes) => self.postMessage(bytes, { transfer: [bytes.buffer] }))
    // Whoever started this worker only hears of errors that nothing here has caught.
    .catch((e) => reportError(e));
};
