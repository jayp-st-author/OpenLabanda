import { afterEach, expect, it } from 'vitest';
import { closeAll, settle, show, Stand } from './dock-kit.ts';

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
