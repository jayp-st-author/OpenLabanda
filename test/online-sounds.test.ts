/** How sounds are packed for their way to the others. */
import { expect, test } from 'vitest';
import { pack, unpack } from '../src/online/sounds.ts';

test('lossless WAV packing preserves headers and every byte, and leaves other formats alone', async () => {
  for (const bits of [16,24,32]) for (const channels of [1,2]) {
    const bytes = new Uint8Array(44 + channels * 12345 * bits / 8);
    bytes.set(new TextEncoder().encode('RIFF....WAVE'));
    bytes[22] = channels;
    bytes[34] = bits;
    for (let i=44; i<bytes.length; i+=5) bytes[i]=i;
    const file = new Blob([bytes], { type: 'audio/wav' });
    const small = await pack(file);
    expect(small.size).toBeLessThan(file.size);
    const restored = await unpack(small, file.type);
    expect(Buffer.from(await restored.arrayBuffer()).equals(bytes)).toBe(true);
  }
  const other = new Blob(['another format']);
  expect(await pack(other)).toBe(other);
});
