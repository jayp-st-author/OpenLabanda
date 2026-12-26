import { afterEach, expect, it, vi } from 'vitest';
import { closeAll, fire, settle, show, Stand } from './dock-kit.ts';

const { ExportDialog } = await import('../src/ui/dialogs/ExportDialog.tsx');
Object.assign(Stand.prototype, { showModal() {}, close() {} });
afterEach(closeAll);

it('says so when the browser can\'t make M4A files', async () => {
  const dialog = show(ExportDialog, {});
  expect(dialog.text()).not.toContain('This browser can\'t');
  await import('../src/export/m4a.ts');
  await expect.poll(async () => { await settle(); return dialog.text(); }).toContain('This browser can\'t make M4A files.');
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
