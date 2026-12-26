/** Nothing is lost when saving fails or another tab has songs open. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addTrack, newProject, newTrack } from '../src/model/ops.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { disk, studio, ui } from './ui-kit.ts';

const messages = () => ui.toast.useToasts.getState().toasts;
const heldLocks = async () => (await navigator.locks.query()).held!.map((l) => l.name);
afterEach(() => { disk.full = false; });

it('keeps a song that can\'t be saved open, and offers it as a file', async () => {
  await ui.song.newSong();
  const { id } = studio().project;
  const copied: string[] = [];
  Object.assign(ui.session.db, {
    duplicate: async (from: string) => { copied.push(from); return { ...disk.songs.get(from)!, id: 'copy' }; },
    snapshot: async () => { copied.push('version'); },
  });
  const track = ui.actions.createTrack('drums');
  disk.full = true;
  const mine = () => [studio().project.id, studio().project.tracks.map((t) => t.id), studio().dirty];

  await ui.song.openProject(newProject('Other')).catch(ui.toast.toastError);
  expect(mine()).toEqual([id, [track], true]);
  expect(messages().flatMap((t) => t.actions ?? []).map((a) => a.label)).toContain('Export project file');
  expect(messages().at(-1)!.text).toContain('stays open');

  await ui.song.duplicateSong();
  await ui.song.keepVersion('Mix 1');
  expect(mine()).toEqual([id, [track], true]);
  expect(copied).toEqual([]);

  disk.full = false;
  await ui.song.duplicateSong();
  expect([studio().project.id, studio().project.tracks.length]).toEqual(['copy', 1]);
});

it('counts as open in this tab once another tab has closed the same song', async () => {
  const song = newProject('Shared');
  const name = `openlab-song-${song.id}`;
  let close = () => {};
  const other = navigator.locks.request(name, () => new Promise<void>((resolve) => { close = resolve; }));
  await expect.poll(heldLocks).toContain(name);
  await ui.song.openProject(song, new Map());
  await expect.poll(() => messages().map((t) => t.text).join()).toContain('also open in another tab');
  close();
  await other;
  await expect.poll(heldLocks).toContain(name);

  // Its own lock must be gone before the clean-up, or the storage would think a song is still open.
  let during: (string | undefined)[] = [name];
  Object.assign(ui.session.db, { collect: async () => { during = await heldLocks(); } });
  await ui.song.closeSong();
  expect(during).not.toContain(name);
});

it.each(['another song opens', 'it closes'])('keeps what is changed while an online song is put away and %s', async (how) => {
  await ui.song.openProject(newProject('Shared'));
  const { id } = studio().project;
  const names = (tracks: readonly { name: string }[] = []) => tracks.map((t) => t.name);
  const { flush, closing } = ui.song.sharing;
  const kept: string[][] = [];
  let left: string[] = [];
  Object.assign(ui.song.sharing, {
    flush: async () => {
      kept.push(names(studio().project.tracks));
      await Promise.resolve();
      if (kept.length === 1) studio().edit('Add', (p) => addTrack(p, newTrack('audio', 'Late')));
    },
    closing: () => { left = names(studio().project.tracks); },
  });
  try {
    await (how === 'it closes' ? ui.song.closeSong() : ui.song.openProject(newProject('Other')));
  } finally { Object.assign(ui.song.sharing, { flush, closing }); }
  expect(studio().project.id).not.toBe(id);
  expect([names(disk.songs.get(id)?.tracks), kept.at(-1), left]).toEqual([['Late'], ['Late'], ['Late']]);
});

it('brings the sound along when a clip is pasted into another song', async () => {
  const wav = new Blob(['sound']);
  disk.sounds.set('tone', wav);
  studio().selectRegions([studio().project.tracks[0]!.regions[0]!.id]);
  ui.actions.copy();
  await ui.song.openProject(addTrack(newProject('Other'), newTrack('audio', 'Audio 1')), new Map());
  // The first song and its sound were deleted meanwhile.
  disk.sounds.delete('tone');
  ui.actions.paste(1);
  const { project } = studio();
  const [r] = project.tracks[0]!.regions as AudioRegion[];
  expect([r!.assetId, project.assets.tone?.name]).toEqual(['tone', 'tone']);
  await ui.song.saveNow();
  expect(disk.sounds.get('tone')).toBe(wav);
});

it('forgets armed automation when the song is opened again', async () => {
  const { project } = studio();
  const { id } = project.tracks[0]!;
  await ui.song.openProject(project);
  ui.actions.toggleAutomationArm(id);
  await ui.song.openProject(project);
  ui.session.useTransportState.setState({ playing: true });
  ui.actions.setVolume(id, 0.5);
  ui.session.useTransportState.setState({ playing: false });
  expect(studio().project.tracks[0]).toMatchObject({ volume: 0.5, automation: {} });
});

it('takes the message away once saving works again', async () => {
  await ui.song.openProject(newProject('Full'));
  disk.full = true;
  studio().edit('Rename song', (p) => ({ ...p, name: 'Fuller' }));
  await ui.song.saveNow();
  const shown = () => messages().some((t) => t.text.includes('no room left'));
  expect(shown()).toBe(true);
  disk.full = false;
  await ui.song.saveNow();
  expect(shown()).toBe(false);
});

describe('a new song', () => {
  const noted = new Map<string, string>();
  const dropped: string[] = [];
  beforeEach(() => {
    noted.clear();
    dropped.length = 0;
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => noted.get(k) ?? null, setItem: (k: string, v: string) => noted.set(k, v), removeItem: (k: string) => noted.delete(k) });
    Object.assign(ui.session.db, { dropNew: async (id: string) => { dropped.push(id); disk.songs.delete(id); }, duplicate: async (id: string) => ({ ...disk.songs.get(id)!, id: 'copy' }) });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const make = async () => { await ui.song.newSong(); return studio().project.id; };

  it('leaves nothing behind when nothing was done in it, also after a reload', async () => {
    const first = await make();
    expect(disk.songs.has(first)).toBe(true);
    const second = await make();
    expect(dropped).toEqual([first]);
    await ui.song.openSaved(second);
    expect(dropped).toEqual([first]);
    await ui.song.closeSong();
    expect(dropped).toEqual([first, second]);
  });
  it('stays after any edit, also one that was undone, and after it was copied', async () => {
    await make();
    studio().edit('Change tempo', (p) => ({ ...p, bpm: 90 }));
    await ui.song.closeSong();
    await make();
    studio().edit('Rename song', (p) => ({ ...p, name: 'Mine' }));
    studio().undo();
    await ui.song.closeSong();
    await make();
    await ui.song.duplicateSong();
    await ui.song.closeSong();
    expect(dropped).toEqual([]);
  });
  it('is the only kind that goes: an old empty song stays', async () => {
    const old = newProject();
    disk.songs.set(old.id, old);
    await ui.song.openSaved(old.id);
    await ui.song.closeSong();
    expect(dropped).toEqual([]);
  });
});
