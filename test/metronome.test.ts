/** The metronome's settings, and that it is only ever heard, never exported. */
import { beforeEach, expect, it, vi } from 'vitest';
import { CLICK_SOUNDS, type ClickSound, makeClicks } from '../src/engine/clicks.ts';
import { renderProject } from '../src/engine/offline.ts';
import { studio, ui } from './ui-kit.ts';

const metronome = () => import('../src/ui/metronome.ts');
beforeEach(async () => {
  (await metronome()).setMetronome({ sound: 'click', volume: 1, subdivisions: 1, accents: ['accent'], countIn: 1, onlyRecording: false });
  ui.session.useTransportState.setState({ metronome: false, recording: false });
});

it('has four sounds with a softer subdivision, all below full scale and ending in silence', () => {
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
  expect(heard.size).toBe(12);
  for (const sound of Object.keys(CLICK_SOUNDS) as ClickSound[]) {
    const { beat, subdivision } = makeClicks(new OfflineAudioContext(1, 1, 44100), sound);
    const peak = (buffer: AudioBuffer) => Math.max(...buffer.getChannelData(0).map(Math.abs));
    expect(peak(subdivision)).toBeLessThan(peak(beat));
  }
});

it('passes the click choices on to the player and remembers them on this computer', async () => {
  const { setMetronome } = await metronome();
  setMetronome({ sound: 'wood', volume: 0.5, subdivisions: 3, accents: ['normal', 'accent', 'silent'] });
  expect(ui.session.player.clicksLike).toEqual({ sound: 'wood', volume: 0.5, subdivisions: 3, accents: ['normal', 'accent', 'silent'] });
  expect(JSON.parse(localStorage.getItem('openlab:metronome')!)).toMatchObject({ sound: 'wood', volume: 0.5, subdivisions: 3, accents: ['normal', 'accent', 'silent'] });
  expect(JSON.stringify(studio().project)).not.toContain('wood');
});

it('cycles every beat through accent, normal and silent', async () => {
  const { ClickSettings } = ui.top;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const html = () => renderToStaticMarkup(createElement(ClickSettings));
  expect(html()).toContain('Clicks per beat');
  expect(html()).toContain('Beat 1: accent');
  expect(html()).toContain('Beat 4: normal');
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
