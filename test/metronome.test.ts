/** The metronome's settings, and that it is only ever heard, never exported. */
import { beforeEach, expect, it, vi } from 'vitest';
import { CLICK_SOUNDS, type ClickSound, makeClicks } from '../src/engine/clicks.ts';
import { renderProject } from '../src/engine/offline.ts';
import { studio, ui } from './ui-kit.ts';

const metronome = () => import('../src/ui/metronome.ts');
beforeEach(async () => {
  (await metronome()).setMetronome({ sound: 'click', volume: 1, accent: true, countIn: 1, onlyRecording: false });
  ui.session.useTransportState.setState({ metronome: false, recording: false });
});

it('has four sounds that differ, stay below full scale and end in silence', () => {
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const heard = new Set<string>();
  for (const sound of Object.keys(CLICK_SOUNDS) as ClickSound[]) {
    for (const buffer of Object.values(makeClicks(ctx, sound))) {
      const data = buffer.getChannelData(0);
      const peak = Math.max(...data.map(Math.abs));
      expect(peak).toBeGreaterThan(0.1);
      expect(peak).toBeLessThan(1);
      expect(data.at(-1)).toBe(0);
      heard.add(data.slice(20, 60).join());
    }
  }
  expect(heard.size).toBe(8);
});

it('passes sound, volume and accent on to the player, and remembers them on this computer', async () => {
  const { setMetronome } = await metronome();
  setMetronome({ sound: 'wood', volume: 0.5, accent: false });
  expect(ui.session.player.clicksLike).toEqual({ sound: 'wood', volume: 0.5, accent: false });
  expect(JSON.parse(localStorage.getItem('openlab:metronome')!)).toMatchObject({ sound: 'wood', volume: 0.5, accent: false });
  expect(JSON.stringify(studio().project)).not.toContain('wood');
});

it('can stay silent while the song only plays', async () => {
  const { setMetronome } = await metronome();
  const { player, transport, useTransportState } = ui.session;
  transport.setMetronome(true);
  expect(player.metronome).toBe(true);
  setMetronome({ onlyRecording: true });
  expect(player.metronome).toBe(false);
  useTransportState.setState({ recording: true });
  expect(player.metronome).toBe(true);
});

it('counts in for as many bars as were chosen', async () => {
  const { setMetronome } = await metronome();
  const { player } = ui.session;
  const { recorder } = ui.recording;
  const play = vi.spyOn(player, 'play').mockResolvedValue();
  Object.defineProperty(recorder, 'isOpen', { get: () => true, configurable: true });
  Object.assign(recorder, { open: async () => {}, close() {}, start() {}, stop: async () => { throw new Error('No sound arrived from the input.'); }, level: () => ({ peak: 0, rms: 0 }) });
  Object.defineProperty(player, 'position', { get: () => 0, configurable: true });
  studio().selectTrack(studio().project.tracks[1]!.id);
  for (const countIn of [0, 1, 2] as const) {
    setMetronome({ countIn });
    await ui.recording.toggleRecording();
    expect(play.mock.lastCall).toEqual([0, { countIn }]);
    await ui.recording.toggleRecording();
  }
});

it('never gets into an export', async () => {
  const { setMetronome } = await metronome();
  ui.session.transport.setMetronome(true);
  setMetronome({ volume: 2 });
  const silent = { ...studio().project, tracks: [] };
  const out = await renderProject(silent, ui.session.audio, { start: 0, end: 2 });
  expect(out.getChannelData(0).every((v) => v === 0)).toBe(true);
});
