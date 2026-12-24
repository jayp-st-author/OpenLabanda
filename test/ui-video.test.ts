import { expect, it } from 'vitest';
import { encodeWav } from '../src/export/wav.ts';
import { studio, tone, ui } from './ui-kit.ts';

it('takes the sound of a video, keeps no pictures, and says when there is none', async () => {
  // The browser reads by content. A WAV with a lot after its sound stands in for a film.
  const film = new File([encodeWav(tone(1, 0.5), 16), new Uint8Array(500_000)], 'Rehearsal.mp4', { type: 'video/mp4' });
  await ui.files.takeFiles([film], () => {}, () => {});
  const asset = Object.values(studio().project.assets).find((a) => a.name === 'Rehearsal')!;
  expect([asset.ext, Math.round(asset.duration!)]).toEqual(['wav', 1]);
  await ui.files.takeFiles([new File(['nothing'], 'Silent.mov', { type: 'video/quicktime' })], () => {}, () => {});
  expect(ui.toast.useToasts.getState().toasts.at(-1)!.text).toContain('finds no sound it can read in "Silent.mov"');
});
