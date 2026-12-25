/** Tuner modes and in-tune tone, automation point copy/paste/Shift+click, clip rename, and multi-select keys. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAutomation } from '../src/model/ops.ts';
import type { MidiRegion } from '../src/model/types.ts';
import { ProjectDb } from '../src/storage/db.ts';
import { inTuneTone, matchPitch, saveTunerSettings, TUNER_MODES, Tuner, tunerReading, tunerSettings } from '../src/ui/dock/Tuner.tsx';
import { rollKey } from '../src/ui/dock/rollActions.ts';
import { useRoll } from '../src/ui/dock/rollState.ts';
import { laneMenu } from '../src/ui/timeline/menus.ts';
import { choosePoints, usePoints } from '../src/ui/timeline/points.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { none, studio, ui } from './ui-kit.ts';

const rows = () => ui.layout.layoutRows(studio().project, 1, ui.session.useView.getState().automation);
const press = (key: string, more: Partial<KeyboardEvent> = {}) => {
  if (typeof HTMLElement === 'undefined') vi.stubGlobal('HTMLElement', class {});
  return ui.shortcuts.handleKey({
    key, code: key, ...none, repeat: false, defaultPrevented: false, target: null, preventDefault() {}, ...more,
  } as unknown as KeyboardEvent);
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  choosePoints(null);
  useRoll.setState({ chosen: new Set() });
});

describe('tuner modes and in-tune tone', () => {
  it('offers Any note plus guitar, drop D, bass, ukulele and violin string modes', () => {
    expect(TUNER_MODES.map((m) => m.id)).toEqual(['any', 'guitar', 'guitar-drop-d', 'bass', 'ukulele', 'violin']);
    expect(TUNER_MODES.find((m) => m.id === 'guitar')!.strings.map((s) => s.name)).toEqual(['E2', 'A2', 'D3', 'G3', 'B3', 'E4']);
    expect(TUNER_MODES.find((m) => m.id === 'guitar-drop-d')!.strings[0]!.name).toBe('D2');
    expect(TUNER_MODES.find((m) => m.id === 'bass')!.strings.map((s) => s.name)).toEqual(['E1', 'A1', 'D2', 'G2']);
    expect(TUNER_MODES.find((m) => m.id === 'ukulele')!.strings.map((s) => s.name)).toEqual(['G4', 'C4', 'E4', 'A4']);
    expect(TUNER_MODES.find((m) => m.id === 'violin')!.strings.map((s) => s.name)).toEqual(['G3', 'D4', 'A4', 'E5']);
  });

  it('picks the nearest string automatically and measures against a locked string when chosen', () => {
    // Low D (~73.42 Hz) in standard guitar is flat relative to E2 (82.41 Hz) -> -200 cents; in Drop D it is in tune!
    const lowD = 440 * 2 ** ((38 - 69) / 12);
    expect(matchPitch(lowD, { mode: 'guitar', locked: null })).toMatchObject({ name: 'E2', stringIndex: 0 });
    expect(matchPitch(lowD, { mode: 'guitar', locked: null }).cents).toBeCloseTo(-200, 1);
    expect(matchPitch(lowD, { mode: 'guitar-drop-d', locked: null })).toMatchObject({ name: 'D2', stringIndex: 0 });
    expect(matchPitch(lowD, { mode: 'guitar-drop-d', locked: null }).cents).toBeCloseTo(0, 1);
    // Locked to A2 (string 1), a D3 (146.83 Hz) still measures relative to A2 (+500 cents) instead of switching strings.
    const d3 = 440 * 2 ** ((50 - 69) / 12);
    const locked = matchPitch(d3, { mode: 'guitar', locked: 1 });
    expect([locked.name, locked.stringIndex, Math.round(locked.cents)]).toEqual(['A2', 1, 500]);
  });

  it('reads a sine wave against the chosen string mode', () => {
    const rate = 44100;
    const hz = 110 * 2 ** (12 / 1200); // A2, 12 cents sharp
    const frame = Float32Array.from({ length: 4096 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
    const read = tunerReading(rate, () => ({ mode: 'guitar', locked: null }));
    read(frame); // first frame is pending
    const got = read(frame);
    expect(got).toMatchObject({ name: 'A2', stringIndex: 1 });
    expect(got!.cents).toBeGreaterThanOrEqual(11);
    expect(got!.cents).toBeLessThanOrEqual(13);
  });

  it('chimes once after half a second within 3 cents, suppresses re-triggering, and resets when off', () => {
    const tone = inTuneTone();
    const ok = { name: 'A2', cents: 2, stringIndex: 1 };
    expect(tone.update(ok, 0, true)).toBe(false);
    expect(tone.update(ok, 400, true)).toBe(false);
    expect(tone.update(ok, 500, true)).toBe(true);
    // Suppressed right after the chime so the speaker sound cannot re-trigger the tuner.
    expect(tone.muted(700)).toBe(true);
    expect(tone.update(ok, 700, true)).toBe(false);
    expect(tone.muted(1000)).toBe(false);
    // Still steady on the same note: does not repeat.
    expect(tone.update(ok, 1600, true)).toBe(false);
    // Going off pitch and coming back allows a fresh chime.
    expect(tone.update({ name: 'A2', cents: 15, stringIndex: 1 }, 1700, true)).toBe(false);
    expect(tone.update(ok, 1800, true)).toBe(false);
    expect(tone.update(ok, 2300, true)).toBe(true);
    // Disabled switch never chimes.
    expect(tone.update(null, 2900, false)).toBe(false);
    expect(tone.update(ok, 3000, false)).toBe(false);
    expect(tone.update(ok, 3600, false)).toBe(false);
  });

  it('remembers the last mode and tone switch in localStorage and renders them', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v) });
    expect(tunerSettings()).toEqual({ mode: 'any', tone: false });
    saveTunerSettings({ mode: 'ukulele', tone: true });
    expect(tunerSettings()).toEqual({ mode: 'ukulele', tone: true });
    const html = renderToString(createElement(Tuner));
    expect(html).toContain('Tone when in tune');
    expect(html).toContain('G4');
    expect(html).toContain('C4');
  });
});

describe('automation points: copy, cut, paste, Shift+click', () => {
  it('copies, cuts and pastes chosen points on the same lane and scales across lanes of different ranges', () => {
    ui.session.useView.setState({ automation: true });
    const [trackA, trackB] = studio().project.tracks;
    studio().edit('seed', (p) => setAutomation(p, trackA!.id, 'pan', [{ time: 1, value: -1 }, { time: 2, value: 0 }, { time: 3, value: 1 }]));
    // Choose clips first, then points: points win because they were chosen last.
    studio().selectRegions(trackA!.regions.map((r) => r.id), trackA!.id);
    choosePoints({ trackId: trackA!.id, key: 'pan', times: new Set([1, 3]) });

    press('c', { ctrlKey: true });
    ui.session.transport.seek(5);
    press('v', { ctrlKey: true });
    expect(studio().project.tracks[0]!.automation.pan).toEqual([
      { time: 1, value: -1 }, { time: 2, value: 0 }, { time: 3, value: 1 }, { time: 5, value: -1 }, { time: 7, value: 1 },
    ]);

    // Cut the newly pasted points, then paste onto track B's volume lane (different range: 0..2 gain curve).
    press('x', { ctrlKey: true });
    expect(studio().project.tracks[0]!.automation.pan).toHaveLength(3);
    studio().selectTrack(trackB!.id);
    ui.session.useView.setState({ automationLane: { [trackB!.id]: 'volume' } });
    ui.session.transport.seek(2);
    press('v', { ctrlKey: true });
    const vol = studio().project.tracks[1]!.automation.volume!;
    expect(vol.map((pt) => pt.time)).toEqual([2, 4]);
    expect(vol[0]!.value).toBeCloseTo(0, 4);
    expect(vol[1]!.value).toBeCloseTo(2, 4);

    // Lane menu also exposes Copy, Cut and Paste at playhead.
    const info = ui.lanes.shownLane(studio().project, studio().project.tracks[1]!, { [trackB!.id]: 'volume' });
    const labels = laneMenu(trackB!.id, info, 2).flatMap((i) => (i !== 'line' && 'label' in i ? [i.label] : []));
    expect(labels).toEqual(expect.arrayContaining(['Copy', 'Cut', 'Paste at playhead']));
  });

  it('Shift+click on empty automation line adds a point and keeps the rest chosen', () => {
    ui.session.useView.setState({ automation: true });
    const row = rows()[0] as Extract<ReturnType<typeof rows>[number], { type: 'track' }>;
    const info = ui.lanes.shownLane(studio().project, row.track, {});
    const yMid = row.clipHeight + 28;
    // Plain click adds first point at t = 1 s (x = 100 at pps 100).
    let g = ui.gestures.laneGesture(row, info, { x: 100, y: yMid }, none, () => {});
    g.end();
    expect([...usePoints.getState().chosen!.times]).toEqual([1]);
    // Shift+click at t = 2 s adds a second point and keeps t = 1 s chosen as well!
    g = ui.gestures.laneGesture(row, info, { x: 200, y: yMid }, { ...none, shiftKey: true }, () => {});
    g.end();
    expect(studio().project.tracks[0]!.automation.volume!.map((pt) => pt.time)).toEqual([1, 2]);
    expect([...usePoints.getState().chosen!.times].sort()).toEqual([1, 2]);
  });
});

describe('clip rename', () => {
  it('renames a clip via the menu action, supports undo/redo, and persists through ProjectDb', async () => {
    const clip = studio().project.tracks[0]!.regions[0]!;
    const before = clip.name;
    ui.actions.renameClip(clip.id, 'Chorus vocal');
    expect(studio().project.tracks[0]!.regions[0]!.name).toBe('Chorus vocal');
    expect(studio().past.at(-1)?.label).toBe('Rename clip');

    // Persists when saved and reloaded from IndexedDB.
    const fake = new FakeDb();
    vi.stubGlobal('indexedDB', openFake(fake));
    const db = new ProjectDb();
    await db.save(studio().project);
    const loaded = await db.load(studio().project.id);
    expect(loaded.tracks[0]!.regions[0]!.name).toBe('Chorus vocal');

    // Undo and redo restore and re-apply the name.
    studio().undo();
    expect(studio().project.tracks[0]!.regions[0]!.name).toBe(before);
    studio().redo();
    expect(studio().project.tracks[0]!.regions[0]!.name).toBe('Chorus vocal');
  });
});

describe('multi-select consistency: Delete, Escape, arrows across notes, clips and points', () => {
  it('handles Escape, arrows and Delete across several chosen clips, points and notes', () => {
    const track = studio().project.tracks[0]!;
    // 1. Clips: several chosen -> Alt+Shift+Right moves all, Escape clears selection, Delete removes all.
    studio().selectRegions(track.regions.map((r) => r.id), track.id);
    const starts = track.regions.map((r) => r.start);
    press('ArrowRight', { altKey: true, shiftKey: true });
    expect(studio().project.tracks[0]!.regions.map((r) => r.start)).toEqual(starts.map((s) => s + 0.5));
    press('Escape');
    expect(studio().selection.regionIds.size).toBe(0);
    studio().selectRegions(studio().project.tracks[0]!.regions.map((r) => r.id), track.id);
    press('Delete');
    expect(studio().project.tracks[0]!.regions).toHaveLength(0);
    studio().undo();

    // 2. Automation points: several chosen -> Alt+Shift+Right moves all, ArrowUp raises all, Escape clears, Delete removes all.
    studio().edit('pts', (p) => setAutomation(p, track.id, 'pan', [{ time: 1, value: 0 }, { time: 2, value: 0 }]));
    choosePoints({ trackId: track.id, key: 'pan', times: new Set([1, 2]) });
    press('ArrowRight', { altKey: true, shiftKey: true });
    expect(studio().project.tracks[0]!.automation.pan!.map((pt) => pt.time)).toEqual([1.5, 2.5]);
    press('ArrowUp');
    expect(studio().project.tracks[0]!.automation.pan!.every((pt) => pt.value > 0)).toBe(true);
    press('Escape');
    expect(usePoints.getState().chosen).toBeNull();
    choosePoints({ trackId: track.id, key: 'pan', times: new Set([1.5, 2.5]) });
    press('Delete');
    expect(studio().project.tracks[0]!.automation.pan).toBeUndefined();

    // 3. Notes: several chosen -> ArrowRight moves all, Escape clears, Delete removes all.
    const midiTrack = studio().project.tracks[2]!;
    const clip = midiTrack.regions[0] as MidiRegion;
    studio().edit('add note', (p) => ({
      ...p,
      tracks: p.tracks.map((t) => (t.id === midiTrack.id ? {
        ...t,
        regions: [{ ...clip, notes: [{ start: 0, duration: 0.5, pitch: 60, velocity: 0.8 }, { start: 1, duration: 0.5, pitch: 64, velocity: 0.8 }] }],
      } : t)),
    }));
    const fresh = () => studio().project.tracks[2]!.regions[0] as MidiRegion;
    useRoll.setState({ chosen: new Set(fresh().notes) });
    rollKey({ key: 'ArrowRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false } as KeyboardEvent, { trackId: midiTrack.id, clip: fresh() });
    expect(fresh().notes.map((n) => n.start)).toEqual([0.125, 1.125]);
    rollKey({ key: 'Escape', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false } as KeyboardEvent, { trackId: midiTrack.id, clip: fresh() });
    expect(useRoll.getState().chosen.size).toBe(0);
    useRoll.setState({ chosen: new Set(fresh().notes) });
    rollKey({ key: 'Delete', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false } as KeyboardEvent, { trackId: midiTrack.id, clip: fresh() });
    expect(fresh().notes).toHaveLength(0);
  });
});
