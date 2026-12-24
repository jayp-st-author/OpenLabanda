/** Cutting a sound into hits. Waveform outlines live in timeline/peaks.ts. */

function loudest(channels: readonly Float32Array[], from: number, to: number): number {
  let top = 0;
  for (const data of channels) {
    for (let i = Math.max(0, Math.floor(from)); i < Math.min(data.length, to); i++) top = Math.max(top, Math.abs(data[i]!));
  }
  return top;
}

export const channelsOf = (buffer: AudioBuffer): Float32Array[] => (
  Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
);

const HOP = 256;

/**
 * Seconds where hits begin, always including 0. Looks for sudden rises in brightness-weighted energy.
 * With more hits than `most`, the strongest are kept.
 */
export function findHits(channels: readonly Float32Array[], sampleRate: number, sensitivity = 0.5, most = 16): number[] {
  const length = channels[0]?.length ?? 0;
  const frames = Math.floor(length / HOP);
  const energy = new Float32Array(frames);
  for (const data of channels) {
    for (let f = 0; f < frames; f++) {
      let sum = 0;
      for (let i = f * HOP + 1; i < (f + 1) * HOP; i++) {
        const v = data[i]!;
        const d = v - data[i - 1]!;
        sum += d * d * 4 + v * v * 0.25;
      }
      energy[f]! += sum / HOP;
    }
  }
  const top = energy.reduce((a, b) => Math.max(a, b), 0);
  if (!top) return [0];
  // Decibels above a floor 50 dB below the loudest frame, so quiet noise never counts.
  const level = energy.map((e) => Math.max(-50, 10 * Math.log10(e / top + 1e-12)));
  const rise = level.map((v, f) => v - Math.min(level[Math.max(0, f - 1)]!, level[Math.max(0, f - 2)]!));
  const need = 18 - 14 * sensitivity;
  const gap = Math.round((0.05 * sampleRate) / HOP);
  const hits: { frame: number; rise: number }[] = [];
  for (let f = 1; f < frames; f++) {
    if (rise[f]! < need) continue;
    const last = hits.at(-1);
    if (last && f - last.frame < gap) {
      if (rise[f]! > last.rise && f - last.frame <= 2) last.rise = rise[f]!;
      continue;
    }
    hits.push({ frame: f, rise: rise[f]! });
  }
  const strongest = hits.filter((h) => h.frame * HOP > 0.03 * sampleRate)
    .sort((a, b) => b.rise - a.rise).slice(0, most - 1);
  return [0, ...strongest.map((h) => attackStart(channels, h.frame) / sampleRate).sort((a, b) => a - b)];
}

/** The sample where the rise inside a frame begins, so slices don't cut into the hit. */
function attackStart(channels: readonly Float32Array[], frame: number): number {
  const from = Math.max(0, (frame - 1) * HOP);
  const to = (frame + 1) * HOP;
  const need = loudest(channels, from, to) * 0.2;
  for (let i = from; i < to; i++) {
    if (channels.some((data) => Math.abs(data[i] ?? 0) >= need)) return Math.max(0, i - 32);
  }
  return frame * HOP;
}

export const evenSlices = (duration: number, count: number): number[] => Array.from({ length: count }, (_, i) => (duration * i) / count);
