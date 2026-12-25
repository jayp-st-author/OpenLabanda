/** Live EQ spectrum: zero analysers while hidden or stopped; draws and releases cleanly while playing. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { attribute, closeAll, refresh, show, Stand } from './dock-kit.ts';
import { newProject, newTrack } from '../src/model/ops.ts';
import { effectById, resolveParams } from '../src/effects/registry.ts';
import { Graph } from '../src/engine/graph.ts';
import { AudioStore } from '../src/engine/audio-store.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { toEffect } from '../src/ui/dock/chain.ts';

const { EqDisplay, spectrumPath } = await import('../src/ui/dock/EffectDisplay.tsx');
const { player, useTransportState } = await import('../src/ui/session.ts');

const eqDef = effectById('parametric-eq')!;
const eqParams = resolveParams(eqDef, {});
const rafQueue: FrameRequestCallback[] = [];

Object.assign(Stand.prototype, {
  setAttribute(this: Stand & { attrs?: Record<string, string> }, name: string, value: string) {
    (this.attrs ??= {})[name] = value;
  },
});

beforeEach(() => {
  rafQueue.length = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; });
  useTransportState.setState({ playing: false });
});

afterEach(() => {
  closeAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('EqDisplay never watches audio while stopped, draws while playing, and stops on hide or pause', () => {
  const stop = vi.fn();
  const bins = new Float32Array(1024).fill(-80);
  bins[23] = -12; // ~1 kHz at 44.1 kHz
  const read = vi.fn(() => ({ bins, sampleRate: 44100 }));
  const watch = vi.spyOn(player, 'watchSpectrum').mockReturnValue({ read, stop });

  const view = show(EqDisplay, {
    def: eqDef, params: eqParams, selected: 0, onSelect: () => {}, onChange: () => {}, onCommit: () => {},
    trackId: 't1', effectId: 'e1',
  });
  expect(watch).not.toHaveBeenCalled();

  useTransportState.setState({ playing: true });
  refresh();
  expect(watch).toHaveBeenCalledTimes(1);
  expect(watch).toHaveBeenCalledWith('t1', 'e1');
  expect(rafQueue.length).toBeGreaterThan(0);
  rafQueue.shift()!(16);
  const path = view.all('path').find((p) => attribute(p, 'className') === 'spectrum') as (Stand & { attrs?: Record<string, string> }) | undefined;
  expect(path).toBeDefined();
  expect(read).toHaveBeenCalled();
  expect(path?.attrs?.d).toMatch(/^M0 132L.*Z$/);
  expect(spectrumPath(bins, 44100)).toBe(path?.attrs?.d);

  useTransportState.setState({ playing: false });
  refresh();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(path?.attrs?.d).toBe('');

  useTransportState.setState({ playing: true });
  refresh();
  expect(watch).toHaveBeenCalledTimes(2);
  closeAll();
  expect(stop).toHaveBeenCalledTimes(2);
});

test('Graph creates no AnalyserNode until watched, reattaches on chain rebuild, and disconnects on stop', async () => {
  const ctx = new OfflineAudioContext(2, 2048, 44100);
  await prepareWorklets(ctx);
  const created = vi.spyOn(ctx, 'createAnalyser');
  const eq = toEffect({ type: 'parametric-eq', params: {} });
  const track = { ...newTrack('audio', 'Voice'), effects: [eq] };
  const project = { ...newProject('Test'), tracks: [track] };
  const graph = new Graph(ctx, project, new AudioStore(async () => undefined));
  expect(created).not.toHaveBeenCalled();

  const tap = graph.watchSpectrum(track.id, eq.id);
  expect(created).toHaveBeenCalledTimes(1);
  const reading = tap.read();
  expect(reading?.bins.length).toBe(1024);
  expect(reading?.sampleRate).toBe(44100);

  // Rebuilding the strip keeps the same analyser attached to the new chain.
  const updated = { ...project, tracks: [{ ...track, effects: [eq, toEffect({ type: 'gain', params: {} })] }] };
  graph.update(updated);
  expect(created).toHaveBeenCalledTimes(1);
  expect(tap.read()?.bins.length).toBe(1024);

  tap.stop();
  expect(tap.read()).toBeNull();
  graph.dispose();
});
