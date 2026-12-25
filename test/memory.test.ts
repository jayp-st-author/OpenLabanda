/** Long songs: how little of them is kept in memory, and what happens when it is full all the same. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioStore } from '../src/engine/audio-store.ts';
import { isNoMemory } from '../src/engine/memory.ts';
import { Player } from '../src/engine/player.ts';
import { addClip } from '../src/engine/regions.ts';
import { renderProject } from '../src/engine/offline.ts';
import { addShares } from '../src/engine/rest.ts';
import { BANDS } from '../src/engine/mastering.ts';
import { encodeWav } from '../src/export/wav.ts';
import { audio, audioTrack, noise, song, SR, standIns } from './engine-kit.ts';
import { makeSong } from './fixtures/make-song.ts';
import { disk, studio, ui } from './ui-kit.ts';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** More than two slices of the reader, with a silence that is left out and one that is too short for that. */
const gappy = (seed: number) => noise(50 * SR, seed).map((v, i) => ((i > 5 * SR && i < 30 * SR) || (i > 40 * SR && i < 40.5 * SR) ? 0 : v));
const project = song(audioTrack('t', [], { playback: 'exact', exact: { assetId: 'x' } }));

describe('a 16-bit render', () => {
  it.each([
    ['stereo', [gappy(1), gappy(2)], 2], ['mono as stereo', [gappy(1), gappy(1)], 1], ['mono', [gappy(3)], 1], ['without silences', [noise(3 * SR, 1), noise(3 * SR, 2)], 2],
  ] as const)('%s is kept as it is and plays like a decoded one, sample for sample', async (_, sound, sides) => {
    const file = encodeWav(audio(...sound), 16);
    const store = new AudioStore(async () => file);
    await store.loadProject(project);
    const clip = store.clip('x')!;
    expect(clip.channels.map((c) => c.constructor)).toEqual(Array(sides).fill(Int16Array));
    expect(clip.channels[0]!.length).toBeLessThanOrEqual(sound[0].length > 40 * SR ? 25.1 * SR : 3 * SR);
    const decoded = await new OfflineAudioContext(1, 1, SR).decodeAudioData(await file.arrayBuffer());
    const [same, played] = [store.get('x')!, await renderProject(project, store, { deps: standIns() })];
    expect([same.length, played.length]).toEqual([decoded.length, decoded.length]);
    for (const c of [0, 1]) {
      const [want, got, heard] = [decoded.getChannelData(Math.min(c, decoded.numberOfChannels - 1)), same.getChannelData(Math.min(c, sides - 1)), played.getChannelData(c)];
      expect(want.every((v, i) => v === got[i] && v === heard[i])).toBe(true);
    }
    // Backwards goes another way through the clip.
    const w = { channels: [new Float32Array(SR)], from: 0, sampleRate: SR };
    addClip(w, clip, 0, SR, 0, 1, true);
    const left = decoded.getChannelData(0);
    expect(w.channels[0]!.every((v, i) => v === left[left.length - 1 - i])).toBe(true);
  });
  it('still says whose the rest is', async () => {
    const shares = { tracks: 1, block: 2048, data: new Uint8Array(BANDS * 2).fill(7) };
    const file = addShares(encodeWav(audio(gappy(1), gappy(2)), 16), shares);
    const store = new AudioStore(async () => file);
    await store.loadProject(project);
    expect([store.shares('x'), store.clip('x')!.channels[0]!.constructor]).toEqual([shares, Int16Array]);
  });
});

/** Any array or sound of more than a megabyte fails, the way browsers do it. */
function fill(): void {
  const Whole = AudioBuffer, Bytes = ArrayBuffer;
  const check = (bytes: number) => { if (bytes > 1e6) throw new RangeError('Array buffer allocation failed'); };
  vi.stubGlobal('AudioBuffer', class extends Whole { constructor(o: AudioBufferOptions) { check(o.length * 4 * (o.numberOfChannels ?? 1)); super(o); } });
  vi.stubGlobal('ArrayBuffer', class extends Bytes { constructor(n: number) { check(n); super(n); } });
  // The decoder doesn't say why.
  vi.spyOn(OfflineAudioContext.prototype, 'decodeAudioData').mockRejectedValue(new DOMException('Unable to decode audio data', 'EncodingError'));
}
const errors = () => ui.toast.useToasts.getState().toasts.filter((t) => t.tone === 'error').map((t) => t.text);

describe('when the memory is full', () => {
  it('is told apart from other errors', () => {
    const endless = (): number => 1 + endless();
    let deep: unknown;
    try { endless(); } catch (e) { deep = e; }
    expect([deep, new Error('This file is damaged.'), null, new DOMException('The start time is wrong', 'NotSupportedError')].map(isNoMemory)).toEqual([false, false, false, false]);
    expect([new RangeError('Invalid typed array length: 9'), new DOMException('createBuffer(2, 9, 44100) failed.', 'NotSupportedError'), new Error('Array buffer allocation failed')].map(isNoMemory)).toEqual([true, true, true]);
  });
  it('an import ends with a message and leaves nothing behind', async () => {
    const { zip } = await makeSong({ seconds: 12 });
    const before = studio().project;
    disk.songs.clear();
    disk.sounds.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fill();
    let reported = 0;
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => { reported++; });
    expect(errors()).toEqual([expect.stringMatching(/^There isn't enough free memory for this song, so it was not imported\. Nothing was changed or saved\. Close other tabs/)]);
    expect([reported, disk.songs.size, disk.sounds.size, studio().project === before, ui.song.useApp.getState().busy]).toEqual([0, 0, 0, true, null]);
    // With room again it comes in whole.
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => { reported++; });
    expect([reported, studio().project.tracks.length]).toEqual([1, 24]);
  });
  it('a song that is opened tells once that tracks are silent, and doesn\'t call them damaged', async () => {
    const file = encodeWav(audio(gappy(1), gappy(2)), 16);
    const store = new AudioStore(async () => file);
    fill();
    await expect(store.loadProject(project)).rejects.toThrow(/^There isn't enough free memory for all sounds of this song, so some of its tracks are silent\./);
    await store.loadProject({ ...project });
  });
  it('an export ends with a message', async () => {
    const options = { kind: 'wav', bits: 16, range: 'song', kbps: 320, normalise: false, fader: 'post' } as const;
    await ui.session.syncPlayer();
    vi.spyOn(OfflineAudioContext.prototype, 'startRendering').mockRejectedValue(new RangeError('Array buffer allocation failed'));
    await expect(ui.exporting.exportSong(studio().project, options, new AbortController().signal, () => {})).rejects.toThrow(/^There isn't enough free memory to export this, so no file was made\. Your song is safe\./);
  });
  it('playback stops, says so once and can start again', async () => {
    const p = song(audioTrack('t', [{ duration: 8 }]));
    const store = Object.assign(new Map([['a', audio(new Float32Array(8 * SR).fill(0.5))]]), { loadProject: async () => {} }) as unknown as AudioStore;
    const { AudioContext } = await import('node-web-audio-api');
    const context = new AudioContext({ sampleRate: SR, sinkId: { type: 'none' } } as never) as unknown as globalThis.AudioContext;
    const player = new Player(store, { deps: standIns(), context });
    const said: string[] = [];
    const ended = vi.fn();
    player.onError = (e) => said.push(e.message);
    player.onEnded = ended;
    await player.setProject(p);
    await player.play(0);
    const make = vi.spyOn(context, 'createBuffer').mockImplementation(() => { throw new RangeError('Array buffer allocation failed'); });
    await vi.waitFor(() => expect(player.playing).toBe(false));
    await player.play(1);
    expect([player.playing, ended.mock.calls.length, said.length, player.position]).toEqual([false, 2, 2, 1]);
    expect(said[0]).toMatch(/^There isn't enough free memory, so playback has stopped\./);
    make.mockRestore();
    await player.play(1);
    expect(player.playing).toBe(true);
    await player.dispose();
  });
});

describe('an offline render', () => {
  const drive = (id: string) => audioTrack(id, [{ duration: 2 }], { effects: [{ id: `${id}-fx`, type: 'overdrive', bypass: false, params: {} }] });
  /** Renders, and says how many frames each of the browser's results still has. Chrome never frees those. */
  const held = async (render: () => Promise<unknown>): Promise<number[]> => {
    const results: AudioBuffer[] = [];
    const start = OfflineAudioContext.prototype.startRendering;
    vi.spyOn(OfflineAudioContext.prototype, 'startRendering').mockImplementation(async function (this: OfflineAudioContext) {
      const out = await start.call(this);
      // Browsers always hand out the same array, and Node a new one each time.
      const own = Array.from({ length: out.numberOfChannels }, (_, c) => out.getChannelData(c).slice());
      out.getChannelData = (c) => own[c]!;
      results.push(out);
      return out;
    });
    await render();
    await vi.waitFor(() => expect(results.length).toBeGreaterThan(0));
    await new Promise((done) => { setTimeout(done, 300); });
    return results.flatMap((r) => Array.from({ length: r.numberOfChannels }, (_, c) => r.getChannelData(c).length));
  };
  const source = { get: () => audio(noise(2 * SR, 1), noise(2 * SR, 2)) };
  it.each([[1], [2]])('leaves nothing behind, in %i groups', async (groups) => {
    let peak = 0;
    const left = await held(async () => {
      const out = await renderProject(song(drive('a'), drive('b')), source, { groups, workers: false });
      peak = Math.max(...out.getChannelData(0).slice(0, SR));
    });
    expect(peak).toBeGreaterThan(0.1);
    expect(left).toEqual(Array(groups > 1 ? 6 : 2).fill(0));
  });
  it('leaves nothing behind when it is stopped', async () => {
    const stop = new AbortController();
    const left = await held(() => renderProject(song(drive('a')), source, { workers: false, signal: stop.signal, onProgress: () => stop.abort() }).catch(() => {}));
    expect(left).toEqual([0, 0]);
  });
});
