/** A song on its way from BandLab's tab, and the bookmark that sends it. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LIBRARY_READY } from '../src/ui/library.tsx';
import { makeSong } from './fixtures/make-song.ts';
import { studio, ui } from './ui-kit.ts';

describe('a song sent from BandLab\'s tab', () => {
  const BANDLAB = 'https://www.bandlab.com';
  /** This page as the exporter opened it, and BandLab's tab with what it was told. */
  function page(hasOpener = true) {
    const told: Record<string, unknown>[] = [];
    const opener = { closed: false, postMessage: (data: Record<string, unknown>) => { told.push(data); } };
    const addresses: string[] = [];
    const win = Object.assign(new EventTarget(), {
      opener: hasOpener ? opener : null, location: { pathname: '/openlabanda/', search: '', hash: '#receive' },
      history: { replaceState: (_: unknown, _title: string, to: string) => { addresses.push(to); } },
      setInterval: (f: () => void) => setInterval(f, 5), clearInterval: (t: NodeJS.Timeout) => clearInterval(t),
    });
    const send = (data: object) => win.dispatchEvent(Object.assign(new Event('message'), { source: opener, origin: BANDLAB, data: { openlab: 1, ...data } }));
    let reports = 0;
    ui.song.useApp.setState({ screen: 'start', busy: null, notice: '' });
    const done = ui.files.receiveSong(() => { reports++; }, win as unknown as Window);
    return { told, opener, addresses, send, done, reports: () => reports, got: () => told.filter((m) => m.type === 'got').length };
  }
  const app = () => ui.song.useApp.getState();
  async function parts() {
    const zip = await ui.files.importDeps.openZip((await makeSong({ seconds: 4 })).zip);
    const json = async (name: string) => JSON.parse(await (await zip.read(name)).text());
    const paths = zip.names.filter((n) => !n.endsWith('.json'));
    return { manifest: await json('manifest.json'), revision: await json('revision.json'), files: await Promise.all(paths.map(async (path) => ({ path, blob: await zip.read(path) }))) };
  }

  it('shows how far it is, then opens the song and its report', async () => {
    const { manifest, revision, files } = await parts();
    const p = page();
    expect(p.addresses).toEqual(['/openlabanda/']);
    expect(p.told).toEqual([{ openlab: 1, type: 'ready' }]);
    p.send({ type: 'begin', manifest, revision, total: files.length });
    for (const [i, file] of files.entries()) {
      p.send({ type: 'file', ...file });
      await expect.poll(p.got, { interval: 1 }).toBe(i + 1);
      expect(app().busy!.text).toBe(`Receiving your song from BandLab, ${i + 1} of ${files.length}`);
    }
    const screen = renderToString(createElement(ui.app.Busy));
    expect(screen).toContain('receiving');
    expect(screen).toContain('Cancel');
    p.send({ type: 'end', problems: [], files: manifest.files });
    await p.done;
    expect(app()).toMatchObject({ screen: 'studio', busy: null, notice: '' });
    expect(p.reports()).toBe(1);
    expect(studio().project.tracks).toHaveLength(24);
    expect(studio().project.exactMix).not.toBeNull();
  });
  it('cancels in both tabs, also when the song is already being opened', async () => {
    const early = page();
    app().busy!.cancel!();
    await early.done;
    expect(early.told.at(-1)).toMatchObject({ type: 'cancel' });
    expect(app()).toMatchObject({ screen: 'start', busy: null, notice: 'You cancelled, so the song was not brought over.' });

    const { manifest, revision, files } = await parts();
    const before = studio().project;
    const late = page();
    late.send({ type: 'begin', manifest, revision, total: files.length });
    for (const [i, file] of files.entries()) {
      late.send({ type: 'file', ...file });
      await expect.poll(late.got, { interval: 1 }).toBe(i + 1);
    }
    late.send({ type: 'end', problems: [], files: manifest.files });
    await expect.poll(() => app().busy!.text, { interval: 1 }).not.toContain('Receiving');
    app().busy!.cancel!();
    await late.done;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(app()).toMatchObject({ screen: 'start', busy: null });
    expect(studio().project).toBe(before);
    expect(late.reports()).toBe(0);
  });
  it('goes to the Library with a reason when nothing arrives', async () => {
    const alone = page(false);
    await alone.done;
    expect(alone.addresses).toHaveLength(1);
    expect(app()).toMatchObject({ screen: 'start', busy: null });
    const start = () => renderToString(createElement(ui.home.Home, { openFiles: () => {} })).replaceAll('&#x27;', '\'');
    expect(start()).toContain('BandLab\'s tab can\'t be reached.');
    const left = page();
    left.opener.closed = true;
    await left.done;
    expect(start()).toContain('BandLab\'s tab was closed');
    await ui.song.newSong();
    expect(app().notice).toBe('');
  });
});

it('says nothing about whole libraries yet', () => {
  localStorage.setItem('openlab:library', '["made-up-1"]');
  expect(LIBRARY_READY).toBe(false);
  const start = renderToString(createElement(ui.home.Home, { openFiles: () => {} }));
  expect(start).not.toMatch(/songs? (is|are) here/);
  expect(start).not.toContain('Bring my whole library');
  localStorage.removeItem('openlab:library');
});

describe('the "Send to OpenLabanda.Studio" bookmark', () => {
  it('is the whole exporter, sends to this copy of the studio, and runs', () => {
    const home = 'https://studio.test/it\'s $& "mine"/';
    const link = ui.bookmark.bookmarklet(home);
    expect(link).toMatch(/^javascript:(?:[\w.!~*'()-]|%[0-9A-F]{2})+$/);
    // Firefox keeps no bookmark longer than 65,536. Listing a library still has to fit in.
    expect(link.length).toBeLessThan(45_000);
    const code = decodeURIComponent(link.slice('javascript:'.length));
    expect(code).toContain(JSON.stringify(home));
    expect(code).not.toContain('OPENLAB_HOME');
    expect(code).not.toContain('https://openlabanda.studio');
    const said: string[] = [];
    // Anything but undefined would replace BandLab's page.
    const result = new Function('globalThis', `return eval(${JSON.stringify(code)})`)({ location: { hostname: 'example.com' }, document: {}, alert: (text: string) => { said.push(text); } });
    expect(result).toBeUndefined();
    expect(said).toEqual([expect.stringContaining('www.bandlab.com')]);
  });
  it('is offered first in the dialog, and in a Library without songs', () => {
    const html = (element: Parameters<typeof renderToString>[0]) => renderToString(element).replaceAll('&#x27;', '\'');
    const dialog = html(createElement(ui.bring.BandlabDialog));
    const at = ['January 22, 2027', 'Send to OpenLabanda.Studio', 'Drop the ZIP file here', 'are lost'].map((text) => dialog.indexOf(text));
    expect(at.every((n, i) => n > (at[i - 1] ?? 0))).toBe(true);
    for (const text of [dialog, html(createElement(ui.invitation.Invitation))]) {
      expect(text).toContain('Ctrl+Shift+B');
      expect(text).toContain('BandLab\'s terms restrict automated tools');
    }
  });
});
