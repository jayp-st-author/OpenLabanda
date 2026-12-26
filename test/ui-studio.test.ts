/** The interface's own code running against the real store, engine and importers. No browser: what it looks like is not checked here. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { addEffect, addTrack, editTrack, findTrack, newMastering, newMidiRegion, newProject, newTrack, withOriginals } from '../src/model/ops.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { encodeWav } from '../src/export/wav.ts';
import { disk, none, studio, tone, ui } from './ui-kit.ts';

const rows = () => ui.layout.layoutRows(studio().project, 1, ui.session.useView.getState().automation);
const grab = (x: number, y: number, keys = none) => {
  const hit = ui.layout.hitClip(rows(), x, y, 100, { selected: studio().selection.regionIds })!;
  return ui.gestures.clipGesture(hit, { x, y }, keys, rows());
};

describe('dragging clips', () => {
  it.each([false, true])('keeps incoming changes through a drag and Escape (copy %s)', (altKey) => {
    const keys = { ...none, altKey };
    const g = grab(50, 40, keys);
    g.move({ x: 150, y: 40 }, keys);
    studio().receive((p) => ({ ...p, name: 'New title' }));
    g.move({ x: 250, y: 40 }, keys);
    expect(studio().project.name).toBe('New title');
    g.cancel();
    expect(studio().project.name).toBe('New title');
    expect(studio().project.tracks[0]!.regions.map((r) => r.start)).toEqual([0, 4]);
  });
  it('moves on the grid, across tracks, and undoes as one step', () => {
    const before = studio().project;
    const g = grab(50, 40);
    for (let x = 50; x <= 262; x += 4) g.move({ x, y: 110 }, none);
    g.end();
    expect(studio().project.tracks[1]!.regions[0]!.start).toBe(2);
    expect(studio().past).toHaveLength(1);
    studio().undo();
    expect(studio().project).toBe(before);
  });
  it('leaves a copy with Alt, and Escape takes everything back', async () => {
    const g = grab(50, 40, { ...none, altKey: true });
    g.move({ x: 250, y: 40 }, { ...none, altKey: true });
    await Promise.resolve();
    expect(studio().project.tracks[0]!.regions.map((r) => r.start).sort()).toEqual([0, 2, 4]);
    expect(studio().selection.regionIds.size).toBe(1);
    g.cancel();
    expect(studio().project.tracks[0]!.regions).toHaveLength(2);
  });
  it('trims to the recording\'s end and no further, and stretches with the stretch tool', () => {
    let g = grab(198, 40);
    g.move({ x: 900, y: 40 }, none);
    g.end();
    expect(studio().project.tracks[0]!.regions[0]!.duration).toBe(4);
    studio().undo();
    ui.session.useView.setState({ tool: 'stretch' });
    g = grab(198, 40);
    g.move({ x: 398, y: 40 }, none);
    g.end();
    expect(studio().project.tracks[0]!.regions[0]).toMatchObject({ duration: 4, playbackRate: 0.5 });
  });
  it('chooses with a marquee', () => {
    const g = ui.gestures.marqueeGesture({ x: 300, y: 5 }, none, rows(), () => {});
    g.move({ x: 500, y: 60 }, none);
    g.end();
    expect(ui.actions.selectedRegions().map((r) => r.name)).toEqual(['Two']);
  });
});

describe('automation', () => {
  it('adds a point and drags it in one step', () => {
    ui.session.useView.setState({ automation: true });
    const row = rows()[0] as Extract<ReturnType<typeof rows>[number], { type: 'track' }>;
    const info = ui.lanes.shownLane(studio().project, row.track, {});
    const g = ui.gestures.laneGesture(row, info, { x: 100, y: row.clipHeight + 28 }, none, () => {});
    studio().receive((p) => ({ ...p, name: 'New title' }));
    g.move({ x: 200, y: row.clipHeight + 48 }, none);
    g.end();
    expect(studio().project.name).toBe('New title');
    expect(studio().project.tracks[0]!.automation.volume).toEqual([{ time: 2, value: 0 }]);
    expect(studio().past).toHaveLength(1);
    ui.actions.deleteSelection();
    expect(studio().project.tracks[0]!.automation.volume).toBeUndefined();
    expect(studio().project.tracks[0]!.regions).toHaveLength(2);
  });
});

describe('clip commands', () => {
  it('merges two clips into one recording that sounds the same', async () => {
    studio().selectRegions(studio().project.tracks[0]!.regions.map((r) => r.id));
    await ui.actions.mergeSelection();
    const [merged, ...rest] = studio().project.tracks[0]!.regions as AudioRegion[];
    expect(rest).toHaveLength(0);
    expect(merged).toMatchObject({ start: 0, duration: 6 });
    expect(studio().project.assets[merged!.assetId]).toMatchObject({ ext: 'wav', duration: 6 });
    const peak = (from: number, to: number) => {
      const buffer = ui.session.audio.get(merged!.assetId)!;
      return buffer.getChannelData(0).slice(from * 44100, to * 44100).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    };
    expect(peak(0.5, 1.5)).toBeCloseTo(0.25, 2);
    expect(peak(2.5, 3.5)).toBe(0);
    expect(peak(4.5, 5.5)).toBeCloseTo(0.25, 2);
  });
  it('normalises to 0 dB', async () => {
    const id = studio().project.tracks[0]!.regions[0]!.id;
    studio().selectRegions([id]);
    await ui.actions.normaliseClips(ui.actions.selectedRegions());
    expect(studio().project.tracks[0]!.regions[0]!.gain).toBeCloseTo(4, 1);
  });
  it('quantizes against the song\'s grid, not the clip\'s', () => {
    const id = studio().project.tracks[2]!.regions[0]!.id;
    studio().selectRegions([id]);
    studio().edit('shift', (p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => (r.id === id ? { ...r, start: 0.3 } : r)) })) }));
    ui.actions.quantizeSelection();
    const r = studio().project.tracks[2]!.regions[0]!;
    expect(r.type === 'midi' && r.start + r.notes[0]!.start).toBeCloseTo(0.5);
  });
});

describe('Exact tracks', () => {
  const open = () => {
    const p = studio().project;
    const id = p.tracks[0]!.id;
    studio().open(withOriginals({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, playback: 'exact', exact: { assetId: 'tone' } } : t)) }));
    studio().selectRegions([p.tracks[0]!.regions[0]!.id]);
    return id;
  };
  it('says when clips first play with our effects beside the original sound, and not when that moves along', () => {
    const id = open();
    const stop = ui.exact.watchExact();
    const { toasts } = ui.toast.useToasts.getState();
    ui.actions.nudge(1);
    expect(ui.toast.useToasts.getState().toasts).toEqual(toasts);
    const louder = (gain: number) => studio().edit('Louder', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, regions: t.regions.map((r, i) => (i ? r : { ...r, gain })) } : t)) }));
    louder(2);
    const shown = ui.toast.useToasts.getState().toasts.at(-1)!;
    expect(shown.text).toBe('What you changed on Vocals plays with OpenLabanda.Studio\'s effects. The rest keeps BandLab\'s sound.');
    expect(shown.actions!.map((a) => a.label)).toEqual(['Undo', 'Use them on the whole track']);
    louder(3);
    expect(ui.toast.useToasts.getState().toasts).toEqual(toasts);
    studio().undo();
    shown.actions![1]!.run();
    expect(findTrack(studio().project, id)!.playback).toBe('editable');
    stop();
  });
  it('says when an edit switches one, and can keep the original sound', () => {
    const id = open();
    const stop = ui.exact.watchExact();
    // New effects play on top of the original sound.
    studio().edit('Add effect', (p) => addEffect(p, id, { id: 'e', type: 'reverb', bypass: false, params: {} }));
    expect([findTrack(studio().project, id)!.playback, ui.toast.useToasts.getState().toasts]).toEqual(['exact', []]);
    studio().edit('Vocal tuning', (p) => editTrack(p, id, (t) => ({ ...t, autoPitch: { bypass: false, tonic: 0, scale: [0], strength: 1, mix: 1 } })));
    const [shown] = ui.toast.useToasts.getState().toasts;
    expect(shown!.text).toBe('Vocals now plays your clips with OpenLabanda.Studio\'s effects.');
    expect(shown!.actions!.map((a) => a.label)).toEqual(['Undo', 'Keep the original sound']);
    shown!.actions![1]!.run();
    const track = findTrack(studio().project, id)!;
    expect(track.playback).toBe('editable');
    expect(track.regions.every((r) => r.type === 'audio' && r.offset === r.start)).toBe(true);
    expect(track.effects.map((e) => e.id)).toEqual(['e']);
    stop();
  });
});

describe('files', () => {
  it('opens a sound as a new song, and exports it', async () => {
    const file = new File([encodeWav(tone(1, 0.5), 16)], 'Loud guitar.wav');
    await ui.files.takeFiles([file], () => {}, () => {});
    const { project } = studio();
    expect(project.name).toBe('Loud guitar');
    expect(project.tracks[0]!.regions[0]).toMatchObject({ start: 0, duration: 1, name: 'Loud guitar' });
    const options = { kind: 'wav', bits: 16, kbps: 320, range: 'song', normalise: true, fader: 'post' } as const;
    const seen: number[] = [];
    const { blob } = await ui.exporting.exportSong(project, options, new AbortController().signal, (f) => seen.push(f));
    expect(blob.size).toBe(44 + 44100 * 4);
    const loudest = async (b: Blob) => new Int16Array((await b.arrayBuffer()).slice(44)).reduce((m, v) => Math.max(m, Math.abs(v) / 32768), 0);
    expect(await loudest(blob)).toBeCloseTo(0.891, 2);
    expect(seen.at(-1)).toBe(1);
    // Too loud for 16 bits: quieter as a whole instead of cut off, and no blame.
    const hot = { ...project, masterVolume: 4 };
    const quieter = await ui.exporting.exportSong(hot, { ...options, normalise: false }, new AbortController().signal, () => {});
    expect(quieter.lowered).toBeCloseTo(2, 1);
    expect(await loudest(quieter.blob)).toBeCloseTo(1, 2);
    expect((await ui.exporting.exportSong(project, { ...options, normalise: false }, new AbortController().signal, () => {})).lowered).toBe(1);
  });
  it('stops an export that is cancelled', async () => {
    const control = new AbortController();
    const job = ui.exporting.exportSong(studio().project, { kind: 'wav', bits: 16, kbps: 320, range: 'song', normalise: false, fader: 'post' }, control.signal, () => {});
    control.abort();
    await expect(job).rejects.toSatisfy(ui.exporting.wasCancelled);
  });
});

describe('saving', () => {
  it('saves by itself a second after an edit, says when it can\'t, and opens it again', async () => {
    await ui.song.newSong();
    const { id } = studio().project;
    expect(disk.songs.has(id)).toBe(true);
    const track = ui.actions.createTrack('drums');
    expect(ui.song.useApp.getState().save).toBe('waiting');
    expect(disk.songs.get(id)!.tracks).toHaveLength(0);
    await expect.poll(() => disk.songs.get(id)!.tracks.map((t) => t.id), { timeout: 3000 }).toEqual([track]);
    await expect.poll(() => ui.song.useApp.getState().save).toBe('saved');
    expect(studio().dirty).toBe(false);

    // A save that fails once is tried again before anything is said.
    disk.fails = 1;
    const said = ui.toast.useToasts.getState().toasts.length;
    ui.actions.createTrack('drums');
    await ui.song.saveNow();
    expect([ui.song.useApp.getState().save, disk.songs.get(id)!.tracks.length, ui.toast.useToasts.getState().toasts.length]).toEqual(['saved', 2, said]);
    ui.actions.undo();
    await ui.song.saveNow();

    disk.full = true;
    ui.actions.createTrack('audio');
    await ui.song.saveNow();
    expect(ui.song.useApp.getState().save).toBe('failed');
    expect(studio().dirty).toBe(true);
    expect(ui.toast.useToasts.getState().toasts.at(-1)!.actions![0]!.label).toBe('Export project file');
    // A song that isn't saved doesn't close.
    await ui.song.closeSong();
    expect(ui.song.useApp.getState().screen).toBe('studio');
    disk.full = false;
    await ui.song.saveNow();
    expect(disk.songs.get(id)!.tracks).toHaveLength(2);

    ui.song.useApp.setState({ screen: 'start' });
    studio().open(newProject());
    await ui.song.openSaved(id);
    expect(studio().project.id).toBe(id);
    expect(studio().project.tracks).toHaveLength(2);
  });
});

describe('mastering', () => {
  it('fades the song out, with one undo step for a drag, and leaves no trace when it is off', () => {
    const before = JSON.stringify(studio().project);
    const steps = studio().past.length;
    expect(renderToString(createElement(ui.mastering.MasteringPanel))).toMatch(/aria-label="Fade out"[^>]*aria-valuetext="Off"/);
    for (const v of [2, 5.04, 8.01]) ui.mastering.setSongFade(v);
    studio().endGesture();
    expect([studio().project.fadeOut, studio().past.length]).toEqual([8, steps + 1]);
    expect(renderToString(createElement(ui.mastering.MasteringPanel))).toMatch(/aria-label="Fade out"[^>]*aria-valuetext="8 s"/);
    ui.mastering.setSongFade(0);
    expect(JSON.stringify(studio().project)).toBe(before);
    studio().undo();
    expect(studio().project.fadeOut).toBe(8);
    studio().undo();
    expect(JSON.stringify(studio().project)).toBe(before);
    studio().redo();
    expect(studio().project.fadeOut).toBe(8);
  });
  const panel = () => renderToString(createElement(ui.mastering.MasteringPanel)).replaceAll('&#x27;', '\'');
  const mastering = () => studio().project.mastering;
  it('starts off, and goes back to nothing', () => {
    expect(mastering()).toBeNull();
    expect(panel()).toContain('without mastering');
    ui.mastering.choosePreset('warm');
    expect(mastering()).toMatchObject({ preset: 'warm', intensity: 0.5, bypass: false });
    expect(panel()).toContain('Fuller lows and softer highs.');
    ui.mastering.choosePreset('off');
    expect(mastering()).toBeNull();
  });
  it('offers what was learned from BandLab first, and never loses it', () => {
    const learned = { name: 'Universal', intensity: 0.7, ceiling: 1, table: [1] };
    const before = { ...newMastering('learned', 0.7), learned };
    studio().open({ ...studio().project, mastering: before });
    expect(panel()).toMatch(/<select[^>]*><option[^>]*>BandLab: Universal/);
    ui.mastering.choosePreset('off');
    expect(mastering()).toEqual({ ...before, bypass: true });
    ui.mastering.choosePreset('loud');
    ui.mastering.choosePreset('learned');
    expect(JSON.stringify(mastering())).toBe(JSON.stringify(before));
    studio().open({ ...studio().project, mastering: { ...before, preset: 'balanced', learned: { ...learned, table: [] } } });
    expect(panel()).not.toContain('Universal');
  });
});

describe('writing automation', () => {
  it('keeps the whole move of a fader, and what was there before it', () => {
    const { id } = studio().project.tracks[0]!;
    const at = vi.spyOn(ui.session.transport, 'position');
    ui.session.useView.setState({ armedAutomation: new Set([id]) });
    ui.session.useTransportState.setState({ playing: true });
    for (const [time, volume] of [[2, 0.9], [2.02, 0.8], [2.1, 0.7], [2.2, 0.5], [2.2, 0.4]] as const) { at.mockReturnValue(time); ui.actions.setVolume(id, volume); }
    const lane = () => studio().project.tracks[0]!.automation.volume!.map((pt) => [pt.time, pt.value]);
    expect(lane()).toEqual([[1.99, 1], [2, 0.9], [2.1, 0.7], [2.2, 0.4]]);
    expect(studio().project.tracks[0]!.volume).toBe(0.4);
    expect(studio().past).toHaveLength(1);
    // A second pass over the middle replaces only that.
    ui.actions.endGesture();
    at.mockReturnValue(2.05); ui.actions.setVolume(id, 2);
    at.mockReturnValue(2.15); ui.actions.setVolume(id, 2);
    expect(lane().map(([time]) => time)).toEqual([1.99, 2, 2.04, 2.05, 2.15, 2.2]);
    at.mockRestore();
    ui.session.useTransportState.setState({ playing: false });
    ui.session.useView.setState({ armedAutomation: new Set() });
  });
});

describe('screens', () => {
  it('draw without errors, and name their controls', () => {
    const noop = () => {};
    const html = (element: Parameters<typeof renderToString>[0]) => renderToString(element).replaceAll('<!-- -->', '');
    expect(html(createElement(ui.top.TopBar, { openFiles: noop }))).toContain('Test song');
    ui.session.useView.setState({ automation: true });
    const heads = html(createElement(ui.heads.TrackHeads));
    for (const name of ['Vocals', 'Guitar', 'Keys']) expect(heads).toContain(`aria-label="Volume of ${name}"`);
    expect(html(createElement(ui.mixer.Mixer))).toContain('aria-label="Master"');
    expect(html(createElement(ui.timeline.Timeline))).toContain('Playhead');
    expect(html(createElement(ui.home.Home, { openFiles: noop }))).toContain('From BandLab');
    expect(html(createElement(ui.exportDialog.ExportDialog))).toContain('Export WAV');
    expect(html(createElement(ui.report.ReportDialog))).toContain('Import report');
    expect(html(createElement(ui.keys.ShortcutsDialog))).toContain('Quantize');
    for (const dockTab of ['clip', 'sound', 'effects', 'mixer'] as const) {
      ui.session.useView.setState({ dockTab, dockOpen: true });
      expect(html(createElement(ui.dock.DockFrame))).toContain('role="tabpanel"');
    }
  });
  it('gives every shortcut one meaning', () => {
    const keys = ui.shortcuts.SHORTCUTS.map((s) => s.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('a big song', () => {
  it('paints only what is on screen', () => {
    let p = newProject();
    for (let i = 0; i < 32; i++) {
      const t = newTrack('instrument', `T${i}`);
      t.regions = Array.from({ length: 32 }, (_, k) => newMidiRegion(k * 4, 3.9, Array.from({ length: 32 }, (_n, n) => ({ start: n * 0.12, duration: 0.1, pitch: 50 + n % 12, velocity: 1 })), `c${i}.${k}`));
      p = addTrack(p, t);
    }
    const names: string[] = [];
    const ctx = new Proxy({} as CanvasRenderingContext2D, {
      get: (_, key) => (key === 'fillText' ? (text: string) => names.push(text) : key === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true,
    });
    const scene = {
      ctx, width: 1200, height: 432, scrollX: 4000, scrollY: 720, pps: 50, snapSeconds: 0.5, project: p, rows: ui.layout.layoutRows(p, 1, false),
      selected: new Set<string>(), trackId: null, peaks: () => null, takeLabel: () => null, lane: () => null, pointSelected: () => false, box: null, live: [],
    };
    const from = performance.now();
    for (let i = 0; i < 20; i++) ui.paint.paintTimeline(scene);
    const each = (performance.now() - from) / 20;
    // 24 seconds and 6 tracks are visible: about 7 clips on each, out of 1,024.
    expect(names.length / 20).toBeLessThan(50);
    expect(names).toContain('c10.21');
    expect(each).toBeLessThan(16);

    // Every row ends in a dark gap that no clip reaches, and the grid stops at the last one.
    const two = { ...p, tracks: p.tracks.slice(0, 2) };
    const rows = ui.layout.layoutRows(two, 1, false);
    const rects: { color: string; y: number; w: number; h: number }[] = [];
    const clips: number[] = [];
    let color = '';
    const noting = new Proxy({} as CanvasRenderingContext2D, {
      get: (_, key) => (key === 'fillRect' ? (_x: number, y: number, w: number, h: number) => rects.push({ color, y, w, h })
        : key === 'roundRect' ? (_x: number, y: number, _w: number, h: number) => clips.push(y + h) : key === 'measureText' ? () => ({ width: 10 }) : () => {}),
      set: (_, key, value) => { if (key === 'fillStyle') color = value; return true; },
    });
    ui.paint.paintTimeline({ ...scene, ctx: noting, project: two, rows, scrollX: 0, scrollY: 0 });
    const gaps = rects.filter((r) => r.color === '#0d0b0a').map((r) => [r.y, r.y + r.h]);
    expect(gaps).toEqual(rows.map((r) => [r.y + r.height - ui.layout.GAP, r.y + r.height]));
    expect(new Set(clips.map((bottom) => gaps.filter(([y]) => y! >= bottom).length))).toEqual(new Set([2, 1]));
    expect(Math.max(...rects.filter((r) => r.w === 1).map((r) => r.y + r.h))).toBe(ui.layout.rowsHeight(rows));

    // Ninety thousand repeats in one clip are a smear anyway.
    const t = newTrack('instrument', 'Loop');
    t.regions = [{ ...newMidiRegion(0, 900, [{ start: 0, duration: 0.005, pitch: 60, velocity: 1 }]), loopLength: 0.01 }];
    const loop = addTrack(newProject(), t);
    let drawn = 0;
    const counting = new Proxy({} as CanvasRenderingContext2D, { get: (_, key) => (key === 'measureText' ? () => ({ width: 10 }) : () => { drawn++; }), set: () => true });
    ui.paint.paintTimeline({ ...scene, ctx: counting, project: loop, rows: ui.layout.layoutRows(loop, 1, false), scrollX: 0, scrollY: 0, pps: 1 });
    expect(drawn).toBeLessThan(5000);
  });
});
