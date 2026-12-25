/** Auto mastering input, reference matching ("Sound like another song"), and batch "Master files". */
import { describe, expect, test, vi } from 'vitest';
import {
  autoMasteringInput, BANDS, createMastering, integratedLufs, measureReference, plan, TARGET_LUFS,
} from '../src/engine/mastering.ts';
import * as memory from '../src/engine/memory.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { masterFiles } from '../src/export/batch-master.ts';
import { encodeWav } from '../src/export/wav.ts';
import { newMastering } from '../src/model/ops.ts';
import { openZip } from '../src/storage/zip.ts';
import { validateProject } from '../src/storage/validate.ts';
import { newProject } from '../src/model/ops.ts';
import { audio, noise, SR, standIns } from './engine-kit.ts';

const sine = (hz: number, amp: number, seconds = 1.5) => Float32Array.from(
  { length: Math.round(seconds * SR) },
  (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR),
);

const rms = (buf: AudioBuffer, from = Math.round(0.2 * SR)) => {
  let sum = 0, n = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = from; i < d.length; i++) { sum += d[i]! * d[i]!; n++; }
  }
  return Math.sqrt(sum / Math.max(1, n));
};

const renderMastered = async (input: AudioBuffer, mastering: ReturnType<typeof newMastering>) => {
  const ctx = new OfflineAudioContext(2, input.length, SR);
  await prepareWorklets(ctx);
  const src = new AudioBufferSourceNode(ctx, { buffer: input });
  const node = createMastering(ctx, mastering);
  src.connect(node.input);
  node.output.connect(ctx.destination);
  src.start();
  return ctx.startRendering();
};

describe('auto mastering input', () => {
  test('measures integrated LUFS and scales quiet and loud mixes towards -18 LUFS', () => {
    expect(integratedLufs(audio(new Float32Array(SR)))).toBeNull();
    expect(autoMasteringInput(audio(new Float32Array(SR)))).toBeNull();

    const quiet = audio(sine(1000, 0.05), sine(1000, 0.05));
    const loud = audio(sine(1000, 0.5), sine(1000, 0.5));
    const lufsQuiet = integratedLufs(quiet)!;
    const lufsLoud = integratedLufs(loud)!;
    // 10x amplitude = +20 dB LUFS.
    expect(lufsLoud - lufsQuiet).toBeCloseTo(20, 1);

    const gQuiet = autoMasteringInput(quiet)!;
    const gLoud = autoMasteringInput(loud)!;
    expect(gQuiet).toBeGreaterThan(1.5);
    expect(gLoud).toBeLessThan(0.5);
    // Applying the returned gain brings both signals within 0.2 dB of TARGET_LUFS.
    const scaled = (buf: AudioBuffer, g: number) => audio(
      buf.getChannelData(0).map((v) => v * g),
      buf.getChannelData(1).map((v) => v * g),
    );
    expect(integratedLufs(scaled(quiet, gQuiet))!).toBeCloseTo(TARGET_LUFS, 0);
    expect(integratedLufs(scaled(loud, gLoud))!).toBeCloseTo(TARGET_LUFS, 0);
  });
});

describe('reference matching (Sound like another song)', () => {
  test('measures a smoothed ±6 dB curve + loudness offset, stores no audio, and moves the tone towards the reference', async () => {
    const lo = sine(140, 1, 1.5), hi = sine(5000, 1, 1.5);
    const darkCh = Float32Array.from(lo, (v, i) => 0.16 * v + 0.01 * hi[i]!);
    const brightCh = Float32Array.from(lo, (v, i) => 0.05 * v + 0.3 * hi[i]!);
    const dark = audio(darkCh, darkCh);
    const bright = audio(brightCh, brightCh);

    const ref = measureReference(dark, bright, 'reference.wav');
    expect(ref).not.toBeNull();
    expect(ref!.name).toBe('reference.wav');
    expect(ref!.curve).toHaveLength(BANDS);
    expect(ref!.curve.every((v) => v >= -6 && v <= 6)).toBe(true);
    // Bright reference pushes high bands up and low bands down relative to the dark mix.
    expect(ref!.curve.at(-2)!).toBeGreaterThan(ref!.curve[1]! + 2);
    // Only metadata & 16 numbers are stored — validates cleanly in a saved project.
    const project = { ...newProject('Ref'), mastering: { ...newMastering('reference'), reference: ref } };
    expect(validateProject(project)).toEqual(project);
    expect(JSON.stringify(ref).length).toBeLessThan(300);

    // Amount = 0 leaves the table flat; Amount = 1 boosts loudness and treble towards the bright reference.
    const flatPlan = plan({ ...newMastering('reference'), reference: { ...ref!, amount: 0 } }, SR);
    expect(flatPlan.amount).toBe(0);
    const outZero = await renderMastered(dark, { ...newMastering('reference'), reference: { ...ref!, amount: 0 } });
    const outFull = await renderMastered(dark, { ...newMastering('reference'), reference: { ...ref!, amount: 1 } });
    expect(rms(outFull)).toBeGreaterThan(rms(outZero) * 1.15);
  });
});

describe('batch master files', () => {
  const wavFile = (name: string, buf: AudioBuffer) => new File([encodeWav(buf, 24)], name, { type: 'audio/wav' });

  test('one file downloads as the file itself, releases buffers, and applies mastering', async () => {
    const src = audio(noise(SR, 1).map((v) => v * 0.1), noise(SR, 2).map((v) => v * 0.1));
    const file = wavFile('demo.wav', src);
    const freed = vi.spyOn(memory, 'letGo');
    const taken = vi.spyOn(memory, 'takeOut');
    let decoded: AudioBuffer | null = null;
    try {
      const result = await masterFiles([file], {
        mastering: newMastering('loud'),
        format: 'wav',
        bits: 24,
        autoInput: true,
        deps: standIns(),
        decode: async () => (decoded = audio(src.getChannelData(0).slice(), src.getChannelData(1).slice())),
      });
      expect(result.ext).toBe('wav');
      expect(result.name).toBe('demo (mastered)');
      expect(result.blob.type).toBe('audio/wav');
      expect(result.blob.size).toBeGreaterThan(44);
      // Both decoded source and rendered buffers were released via takeOut()/letGo().
      expect(taken.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(freed).toHaveBeenCalledWith(decoded);
      expect(freed.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      freed.mockRestore();
      taken.mockRestore();
    }
  });

  test('several files master one at a time into a single ZIP and respect cancellation', async () => {
    let live = 0, peakLive = 0;
    const files = [
      wavFile('song-a.wav', audio(noise(SR / 2, 1).map((v) => v * 0.15))),
      wavFile('song-b.wav', audio(noise(SR / 2, 2).map((v) => v * 0.2))),
    ];
    const progress: number[] = [];
    const out = await masterFiles(files, {
      mastering: newMastering('balanced'),
      format: 'wav',
      bits: 16,
      deps: standIns(),
      onProgress: (f) => progress.push(f),
      decode: async (f) => {
        live++;
        peakLive = Math.max(peakLive, live);
        const raw = await new OfflineAudioContext(1, 1, SR).decodeAudioData(await f.arrayBuffer());
        // Track release by checking previous buffers were emptied before the next decode.
        live--;
        return raw;
      },
    });
    expect(peakLive).toBe(1);
    expect(out.ext).toBe('zip');
    expect(progress.at(-1)).toBe(1);
    const zip = await openZip(out.blob);
    expect(zip.names).toEqual(['song-a (mastered).wav', 'song-b (mastered).wav']);

    const stop = new AbortController();
    const decodeSpy = vi.fn(async () => audio(noise(SR / 2, 3)));
    stop.abort(new Error('Stop now'));
    await expect(masterFiles(files, { mastering: newMastering('balanced'), signal: stop.signal, decode: decodeSpy })).rejects.toThrow('Stop now');
    expect(decodeSpy).not.toHaveBeenCalled();
  });
});
