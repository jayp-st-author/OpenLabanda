import { parsePresets, type UserPreset, writePresets } from './userPresets.ts';

export const PRESET_HASH = '#preset/';
const MAX_LINK = 8000;
const MAX_BYTES = 200 * 1024;
const TOO_BIG = 'This preset is too big for a link. Save it as a file instead.';
const DAMAGED = 'This preset link is damaged or incomplete.';

export async function makePresetLink(preset: UserPreset, base: string): Promise<string> {
  const json = new Blob([writePresets([preset])]);
  if (json.size > MAX_BYTES) throw new Error(TOO_BIG);
  const packed = await new Response(json.stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  if (base.length + PRESET_HASH.length + Math.ceil(packed.byteLength * 4 / 3) > MAX_LINK) throw new Error(TOO_BIG);
  const data = btoa(String.fromCharCode(...new Uint8Array(packed))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return base + PRESET_HASH + data;
}

export async function readPresetLink(hash: string, base: string): Promise<UserPreset> {
  try {
    if (!hash.startsWith(PRESET_HASH) || base.length + hash.length > MAX_LINK) throw new Error(DAMAGED);
    const data = hash.slice(PRESET_HASH.length);
    if (!/^[A-Za-z0-9_-]+$/.test(data)) throw new Error(DAMAGED);
    const packed = Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    let offset = 0;
    // Pass in small pieces so the inflater can't expand the whole link in one write.
    const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        controller.enqueue(packed.subarray(offset, offset + 64));
        offset += 64;
        if (offset >= packed.length) controller.close();
      },
    });
    const reader = input.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let text = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) throw new Error(DAMAGED);
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel();
    }
    const presets = parsePresets(text + decoder.decode());
    if (presets.length !== 1) throw new Error(DAMAGED);
    return presets[0]!;
  } catch {
    throw new Error(DAMAGED);
  }
}
