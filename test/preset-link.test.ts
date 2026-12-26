import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { closeAll, fire, show } from './dock-kit.ts';
import { useStudio } from '../src/model/store.ts';
import { closeDialog, DialogHost } from '../src/ui/dialogs/ask.tsx';
import { makePresetLink, PRESET_HASH, readPresetLink } from '../src/ui/dock/presetLink.ts';
import { parsePresets, useUserPresets, writePresets } from '../src/ui/dock/userPresets.ts';
import { openAddress, watchAddress } from '../src/ui/home/address.ts';
import { db } from '../src/ui/session.ts';
import { useApp } from '../src/ui/song.ts';

const base = 'https://studio.example/studio/';
const preset = { name: '<em>Warm café</em>', fxMix: 0.75, effects: [{ type: 'gain', params: { gain: 2 }, bypass: false }] };
const hashOf = (link: string) => new URL(link).hash;
const packedHash = (text: string) => PRESET_HASH + deflateRawSync(text).toString('base64url');
const damaged = 'This preset link is damaged or incomplete.';

afterEach(() => {
  closeDialog();
  closeAll();
  useUserPresets.setState({ presets: [] });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('round trips a single preset', async () => {
  const link = await makePresetLink(preset, base);
  expect(link).toMatch(/^https:\/\/studio\.example\/studio\/#preset\/[A-Za-z0-9_-]+$/);
  await expect(readPresetLink(hashOf(link), base)).resolves.toEqual(preset);
});

it('refuses a damaged link', async () => {
  await expect(readPresetLink('#preset/AAAA', base)).rejects.toThrow(damaged);
});

it('refuses links longer than 8000 characters in either direction', async () => {
  const large = { ...preset, effects: [{ type: 'gain', params: { data: randomBytes(7000).toString('base64') } }] };
  const hash = packedHash(writePresets([large]));
  expect(base.length + hash.length).toBeGreaterThan(8000);
  await expect(makePresetLink(large, base)).rejects.toThrow('This preset is too big for a link. Save it as a file instead.');
  await expect(readPresetLink(hash, base)).rejects.toThrow(damaged);
});

it('refuses presets that expand past the unpacked limit even when the link is short', async () => {
  const large = { ...preset, effects: [{ type: 'gain', params: { data: 'a'.repeat(210_000) } }] };
  const hash = packedHash(writePresets([large]));
  expect(base.length + hash.length).toBeLessThan(8000);
  await expect(makePresetLink(large, base)).rejects.toThrow('too big for a link');
  await expect(readPresetLink(hash, base)).rejects.toThrow(damaged);
});

it('refuses a preset whose name fails the file import validation', async () => {
  const text = writePresets([preset]).replace(JSON.stringify(preset.name), '17');
  expect(parsePresets(text)).toEqual([]);
  await expect(readPresetLink(packedHash(text), base)).rejects.toThrow(damaged);
});

it('offers the preset at startup and on hash changes without replacing the song', async () => {
  const link = await makePresetLink(preset, base);
  const location = new URL(link);
  vi.stubGlobal('location', location);
  const replaceState = vi.fn((_state: unknown, _title: string, address: string) => { location.hash = hashOf(new URL(address, base).href); });
  vi.stubGlobal('history', { state: null, replaceState });
  vi.spyOn(db, 'expireDeleted').mockResolvedValue(undefined);
  useApp.setState({ screen: 'start' });
  const dialog = show(DialogHost, {});
  await openAddress();
  dialog.set({});
  expect(location.hash).toBe('');
  expect(dialog.all('em')).toHaveLength(0);
  expect(dialog.get(preset.name)).toBeDefined();
  expect(dialog.get('Effects preset')).toBeDefined();
  fire(dialog.get('Not now'), 'onClick');
  expect(useUserPresets.getState().presets).toEqual([]);

  useApp.setState({ screen: 'studio' });
  useStudio.getState().edit('Rename song', (p) => ({ ...p, name: 'Unsaved' }));
  const song = useStudio.getState().project;
  const unwatch = watchAddress();
  try {
    location.hash = hashOf(link);
    dispatchEvent(new Event('hashchange'));
    await vi.waitFor(() => { dialog.set({}); expect(dialog.find('Add preset')).toBeDefined(); });
    expect(location.hash).toBe(`#song/${encodeURIComponent(song.id)}`);
    fire(dialog.get('Add preset'), 'onClick');
    expect(useUserPresets.getState().presets).toEqual([preset]);
    expect(useStudio.getState().project).toBe(song);
    expect(useApp.getState().screen).toBe('studio');
  } finally { unwatch(); }
});

it('takes no more effects from a preset than a song may have in one chain', () => {
  const many = { ...preset, effects: Array.from({ length: 5000 }, () => preset.effects[0]!) };
  expect(parsePresets(writePresets([many]))[0]!.effects).toHaveLength(200);
});
