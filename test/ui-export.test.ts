import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, focused, press, settle, show, Stand } from './dock-kit.ts';

const { ExportDialog } = await import('../src/ui/dialogs/ExportDialog.tsx');
Object.assign(Stand.prototype, { showModal() {}, close() {} });
afterEach(closeAll);

it('says so when the browser can\'t make M4A files', async () => {
  const dialog = show(ExportDialog, {});
  expect(dialog.text()).not.toContain('This browser can\'t');
  await import('../src/export/m4a.ts');
  await import('../src/export/video.ts');
  await expect.poll(async () => { await settle(); return dialog.text(); }).toContain('This browser can\'t make M4A files or videos.');
  expect(dialog.find('M4A (AAC)')).toBeUndefined();
});

it('offers a video where the browser can make one', async () => {
  const video = await import('../src/export/video.ts');
  const can = vi.spyOn(video, 'canVideo').mockResolvedValue(true);
  const dialog = show(ExportDialog, {});
  await expect.poll(async () => { await settle(); return !!dialog.find('Video (MP4)'); }).toBe(true);
  fire(dialog.get('Video (MP4)'), 'onClick');
  expect(dialog.text()).toContain('Square, 1080 x 1080');
  can.mockResolvedValue(false);
  const without = show(ExportDialog, {});
  await settle();
  expect(without.find('Video (MP4)')).toBeUndefined();
});

it('moves between the kinds with the arrow keys, and Tab reaches only the chosen one', async () => {
  const dialog = show(ExportDialog, {});
  await settle();
  const radios = () => dialog.all('[role=radio]');
  const chosen = () => radios().filter((r) => attribute(r, 'aria-checked')).map((r) => r.words);
  const reached = () => radios().filter((r) => attribute(r, 'tabIndex') === 0).map((r) => r.words);
  dialog.get('WAV').focus();
  expect(press(focused.el!, 'ArrowRight').prevented).toBe(true);
  expect([chosen(), reached(), focused.el!.words]).toEqual([['MP3'], ['MP3'], 'MP3']);
  press(focused.el!, 'ArrowLeft');
  press(focused.el!, 'ArrowUp');
  expect([chosen(), reached(), focused.el!.words]).toEqual([['Project file'], ['Project file'], 'Project file']);
});

it('gives the focus back when it closes', () => {
  // As the browser does it: only a dialog that is still on the page can.
  let before: Stand | null = null;
  const open = vi.spyOn(Stand.prototype, 'showModal').mockImplementation(() => { before = focused.el; });
  const close = vi.spyOn(Stand.prototype, 'close').mockImplementation(function (this: Stand) { if (this.isConnected) before?.focus(); });
  const opener = show(() => createElement('button', { type: 'button' }, 'Open'), {}).get('Open');
  opener.focus();
  const dialog = show(ExportDialog, {});
  dialog.get('WAV').focus();
  dialog.close();
  expect(focused.el).toBe(opener);
  open.mockRestore();
  close.mockRestore();
});
