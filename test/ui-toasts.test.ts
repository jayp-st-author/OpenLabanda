/** Messages while a dialog is open: in reach, read out once, and never at the cost of work under way. */
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeAll, fire, refresh, settle, show, Stand } from './dock-kit.ts';

Object.assign(Stand.prototype, { showModal() {}, close() {} });
const { Busy, Toasts } = await import('../src/ui/App.tsx');
const { Dialog } = await import('../src/ui/controls.tsx');
const { DialogHost, closeDialog, showDialog } = await import('../src/ui/dialogs/ask.tsx');
const { useApp } = await import('../src/ui/song.ts');
const { during, inBackground, toast, useToasts } = await import('../src/ui/toast.ts');
const { offerUpdate } = await import('../src/ui/updates.ts');

const Screen = () => [createElement(DialogHost, { key: 1 }), createElement(Busy, { key: 2 }), createElement(Toasts, { key: 3 })];
const open = (title: string, onClose = closeDialog) => { showDialog(createElement(Dialog, { title, onClose, children: null })); refresh(); };
const say = (message: Parameters<typeof toast>[0]) => { const off = toast(message); refresh(); return off; };
const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { closeAll(); closeDialog(); useToasts.setState({ toasts: [] }); useApp.setState({ busy: null }); vi.useRealTimers(); });

describe('a message', () => {
  it('moves into a dialog and back, works there, and leaves after its own six seconds', async () => {
    const page = show(Screen, {});
    say({ text: 'Copied.' });
    const box = () => page.get('Copied.').closest('dialog');
    expect(box()).toBeNull();
    await wait(4000);
    open('Report');
    expect(box()).toBe(page.all('dialog')[0]);
    await wait(1000);
    closeDialog();
    refresh();
    expect(box()).toBeNull();
    await wait(900);
    expect(page.find('Copied.')).toBeDefined();
    await wait(200);
    expect(page.find('Copied.')).toBeUndefined();
  });
  it('is pressed without closing the dialog', () => {
    const page = show(Screen, {});
    const closed = vi.fn();
    const run = vi.fn();
    open('Report', closed);
    say({ text: 'Deleted.', actions: [{ label: 'Undo', run }] });
    const button = page.get('Undo');
    expect(button.closest('dialog')).toBe(page.all('dialog')[0]);
    fire(button, 'onClick');
    expect([run.mock.calls.length, closed.mock.calls.length, page.all('dialog').length]).toEqual([1, 0, 1]);
    expect(page.find('Undo')).toBeUndefined();
  });
  it('is in the topmost of two dialogs, and in the other one when that closes', () => {
    const page = show(Screen, {});
    open('Below');
    const above = show(Dialog, { title: 'Above', onClose() {}, children: null });
    say({ text: 'Copied.', closed() {} });
    const title = () => page.get('Copied.').closest('dialog');
    expect(title()).toBe(above.all('dialog')[0]);
    above.close();
    refresh();
    expect(title()).toBe(page.all('dialog')[0]);
  });
  it('is read out once, where the dialog lets it be heard', async () => {
    const page = show(Screen, {});
    const heard = () => page.all('p').filter((el) => el.closest('[data-said]')).map((el) => [page.all('dialog').length, !!el.closest('dialog')]);
    say({ text: 'One', closed() {} });
    await wait(150);
    expect(heard()).toEqual([[0, false]]);
    await wait(5000);
    open('Report');
    await wait(150);
    expect(heard()).toEqual([]);
    say({ text: 'Two', closed() {} });
    await wait(150);
    expect(heard()).toEqual([[1, true]]);
    await wait(5000);
    closeDialog();
    refresh();
    await wait(150);
    expect(heard()).toEqual([]);
  });
});

it('a message that comes while its dialog closes does not stop the studio', async () => {
  // As browsers do it.
  const shown = vi.spyOn(Stand.prototype, 'showPopover').mockImplementation(function (this: Stand) {
    if (!this.isConnected) throw new Error('Invalid on disconnected popover elements.');
  });
  const list = show(Toasts, {}).all('[popover]')[0]!;
  say({ text: 'One' });
  await settle();
  expect(shown).toHaveBeenCalledTimes(1);
  list.isConnected = false;
  say({ text: 'Two' });
  await settle();
  expect(shown).toHaveBeenCalledTimes(1);
  shown.mockRestore();
});

it('the progress window covers an open dialog, and messages stay above both', () => {
  const page = show(Screen, {});
  open('Report');
  useApp.setState({ busy: { text: 'Getting the newest version', fraction: 0 } });
  say({ text: 'It failed.', tone: 'error' });
  for (const text of ['Getting the newest version', 'It failed.']) expect(page.get(text).closest('dialog')).toBe(page.all('dialog')[0]);
});

describe('a new version', () => {
  const offer = () => useToasts.getState().toasts.find((t) => t.actions?.[0]?.label === 'Reload to update');
  it.each([['an import or export in a dialog', during], ['work in the background', (work: () => Promise<void>) => inBackground('Freezing', work)]])('never stops %s', async (_, start) => {
    const reload = vi.fn();
    offerUpdate(async () => {}, reload);
    const early = offer()!;
    let finish = () => {};
    const job = start(() => new Promise<void>((done) => { finish = done; }));
    useToasts.setState((s) => ({ toasts: s.toasts.filter((t) => t !== early) }));
    early.actions![0]!.run();
    await wait(0);
    expect(reload).not.toHaveBeenCalled();
    expect(offer()).toBeUndefined();
    expect(useToasts.getState().toasts.some((t) => t.text.startsWith('Something is still being worked on'))).toBe(true);
    finish();
    await job;
    offer()!.actions![0]!.run();
    await wait(0);
    expect(reload).toHaveBeenCalledOnce();
  });
});
