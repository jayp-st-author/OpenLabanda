import { describe, expect, it } from 'vitest';
import {
  addRegion, addTrack, editTrack, newAudioRegion, newId, newMidiRegion, newProject, newTrack, regionEnd, withOriginals,
} from '../src/model/ops.ts';
import type { AudioRegion, Project } from '../src/model/types.ts';
import {
  copyRegions, dropTrack, groupTracks, pasteRegions, restoreTrack, reverseRegion, setGroupVolume, switchedTracks, takeAssetId, takesOf, trimWithin,
} from '../src/ui/edits.ts';
import { formatBars, formatDb, formatPan, formatTime } from '../src/ui/format.ts';
import { barStride, divisionSeconds, gridLines, scrollForZoom, tapTempo } from '../src/ui/grid.ts';
import { matches, pianoStep, showKeys } from '../src/ui/keys.ts';
import { arrange, NoteTaker, passesOf } from '../src/ui/passes.ts';
import { fromPosition, readNumber, toPosition, valueFromText } from '../src/ui/range.ts';
import { clipsInBox, GAP, GROUP_HEIGHT, hitClip, LANE_HEIGHT, layoutRows, TRACK_HEIGHT } from '../src/ui/timeline/layout.ts';
import { buildPeaks, levelFor, peakBetween } from '../src/ui/timeline/peaks.ts';

const press = (key: string, mods = '', code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key) => ({
  key, code, ctrlKey: mods.includes('c'), metaKey: mods.includes('m'), shiftKey: mods.includes('s'), altKey: mods.includes('a'),
});

/** Two audio tracks and an instrument track, one clip each, at 0, 2 and 4 seconds. */
function song(): Project {
  let p = newProject();
  (['audio', 'audio', 'instrument'] as const).forEach((kind, i) => {
    const t = newTrack(kind, `Track ${i + 1}`);
    p = addRegion(addTrack(p, t), t.id, kind === 'audio' ? newAudioRegion('a', i * 2, 2, 'Clip') : newMidiRegion(i * 2, 2));
  });
  return p;
}

describe('grid', () => {
  const p = newProject();
  it('measures divisions in seconds', () => {
    expect(divisionSeconds(p, 'bar', 40)).toBe(2);
    expect(divisionSeconds(p, '1/16', 40)).toBe(0.125);
    expect(divisionSeconds(p, '1/8T', 40)).toBeCloseTo(0.25 * 2 / 3);
    expect(divisionSeconds({ ...p, timeSignature: [6, 8] }, 'bar', 40)).toBe(1.5);
  });
  it('gets finer as you zoom in, and never crowds', () => {
    const steps = [2, 10, 40, 100, 400].map((pps) => divisionSeconds(p, 'auto', pps));
    expect(steps).toEqual([...steps].sort((a, b) => b - a));
    expect(steps.at(-1)).toBe(0.0625);
    for (const pps of [3, 17, 60, 300]) {
      const x = gridLines(p, 0, 60, pps, divisionSeconds(p, 'auto', pps)).map((l) => l.time * pps).sort((a, b) => a - b);
      for (let i = 1; i < x.length; i++) expect(x[i]! - x[i - 1]!).toBeGreaterThan(7.9);
    }
  });
  it('numbers bars and thins them out', () => {
    expect(gridLines(p, 0, 4, 40, 0).filter((l) => l.level === 'bar').map((l) => l.bar)).toEqual([1, 2, 3]);
    expect(barStride(p, 2)).toBe(16);
  });
  it('zooms around the pointer', () => {
    const scroll = scrollForZoom(300, 200, 40, 80);
    expect((scroll + 200) / 80).toBeCloseTo((300 + 200) / 40);
  });
  it('reads a tapped tempo, ignoring taps before a pause', () => {
    expect(tapTempo([0, 5000, 5500, 6000, 6500])).toBe(120);
    expect(tapTempo([0, 500])).toBeNull();
  });
});

describe('numbers on screen', () => {
  const p = newProject();
  it('writes positions', () => {
    expect(formatBars(0, p)).toBe('1.1.00');
    expect(formatBars(2.75, p)).toBe('2.2.50');
    expect(formatBars(1.5, { ...p, timeSignature: [6, 8] })).toBe('2.1.00');
    expect(formatTime(75.26)).toBe('1:15.2');
    expect(formatTime(59.999, 0)).toBe('0:59');
  });
  it('writes levels and pan', () => {
    expect([formatDb(1), formatDb(0), formatDb(0.5), formatPan(0), formatPan(-0.3)]).toEqual(['0.0 dB', '-∞ dB', '-6.0 dB', 'Centre', '30 L']);
  });
  it('reads them back', () => {
    expect(['1.2 kHz', '250 ms', '30 L', 'R 20', 'Centre', '1,5', 'abc'].map(readNumber)).toEqual([1200, 0.25, -30, 20, 0, 1.5, null]);
  });
});

describe('knob values', () => {
  it('goes both ways on every curve', () => {
    for (const r of [{ min: 0, max: 2, curve: 'gain' as const }, { min: 20, max: 20000, curve: 'log' as const }, { min: 0, max: 5, curve: 'log' as const }, { min: -1, max: 1 }]) {
      for (const x of [0, 0.25, 0.5, 1]) expect(toPosition(fromPosition(x, r), r)).toBeCloseTo(x);
    }
  });
  it('turns typed text into the value that reads the same', () => {
    const gain = { min: 0, max: 2, curve: 'gain' as const };
    expect(formatDb(valueFromText('-6', gain, formatDb, 1)!)).toBe('-6.0 dB');
    expect(valueFromText('0', gain, formatDb, 0.5)).toBeCloseTo(1, 2);
    expect(valueFromText('-inf', gain, formatDb, 1)).toBe(0);
    expect(valueFromText('40', gain, formatDb, 1)).toBe(2);
    const hz = { min: 20, max: 20000, curve: 'log' as const };
    const format = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${v.toFixed(0)} Hz`);
    expect(valueFromText('1200', hz, format, 500)).toBe(1200);
    expect(valueFromText('1.2k', hz, format, 500)).toBe(1200);
    expect(formatPan(valueFromText('30 L', { min: -1, max: 1 }, formatPan, 0)!)).toBe('30 L');
    expect(valueFromText('loud', gain, formatDb, 1)).toBeNull();
  });
});

describe('timeline layout', () => {
  it('stacks rows, lanes and groups', () => {
    const p = song();
    const g = { id: 'g', name: 'Band', color: '#fff', collapsed: false };
    const grouped = groupTracks(p, [p.tracks[0]!.id, p.tracks[2]!.id], g);
    const rows = layoutRows(grouped, 1, true);
    expect(rows.map((r) => (r.type === 'group' ? 'group' : r.track.name))).toEqual(['group', 'Track 1', 'Track 3', 'Track 2']);
    expect(rows[2]!.y).toBe(GROUP_HEIGHT + TRACK_HEIGHT + LANE_HEIGHT + 2 * GAP);
    expect(layoutRows({ ...grouped, groups: [{ ...g, collapsed: true }] }, 1, false)).toHaveLength(2);
  });
  it('tells edges, handles and bodies apart', () => {
    const p = song();
    const rows = layoutRows(p, 1, false);
    const clip = p.tracks[1]!.regions[0]!;
    const y = rows[1]!.y;
    const at = (x: number, dy: number, selected = true) => hitClip(rows, x, y + dy, 100, { selected: new Set(selected ? [clip.id] : []) })?.part;
    expect(at(300, 40)).toBe('body');
    expect(at(202, 40)).toBe('left');
    expect(at(398, 40)).toBe('right');
    expect(at(205, 20)).toBe('fadeIn');
    expect(at(395, 65)).toBe('loop');
    expect(at(395, 65, false)).toBe('right');
    expect(at(150, 40)).toBeUndefined();
  });
  it('gathers what a marquee touches, from any corner', () => {
    const p = song();
    const rows = layoutRows(p, 1, false);
    const ids = clipsInBox(rows, { x: 450, y: 200 }, { x: 250, y: 80 }, 100);
    expect(ids).toEqual([p.tracks[1]!.regions[0]!.id, p.tracks[2]!.regions[0]!.id]);
  });
});

describe('peaks', () => {
  const data = new Float32Array(100_000);
  data[50_000] = 0.9;
  data[50_001] = -0.7;
  // Stored with its first half left out, as the audio store does with long silences.
  const work = buildPeaks({ channels: [data.slice(40_000)], sampleRate: 1000, length: 100_000, segments: [{ at: 40_000, from: 0, frames: 60_000 }] }, 5_000);
  let step = work.next();
  let slices = 0;
  while (!step.done) { slices++; step = work.next(); }
  const peaks = step.value;
  it('works in slices', () => expect(slices).toBeGreaterThan(5));
  it('finds a single loud sample at every zoom', () => {
    for (const level of peaks.levels) {
      const [lo, hi] = peakBetween(peaks, level, 49, 51);
      expect([hi, lo]).toEqual([Math.fround(0.9), Math.fround(-0.7)]);
    }
    expect(peakBetween(peaks, peaks.levels[0]!, 10, 11)).toEqual([0, 0]);
    expect(peakBetween(peaks, peaks.levels[0]!, 500, 501)).toEqual([0, 0]);
  });
  it('picks a level no coarser than a pixel', () => {
    expect(levelFor(peaks, 300).size).toBe(256);
    expect(levelFor(peaks, 5).size).toBe(64);
  });
});

describe('clip edits', () => {
  it('pastes at the playhead, on the chosen track when it fits', () => {
    const p = song();
    const board = copyRegions(p, new Set([p.tracks[0]!.regions[0]!.id]));
    const { project, ids } = pasteRegions(p, board, 10, p.tracks[1]!.id);
    expect(project.tracks[1]!.regions.map((r) => r.start)).toEqual([2, 10]);
    expect(ids.has(project.tracks[1]!.regions[1]!.id)).toBe(true);
    // Sound can't go on an instrument track, so it returns to its own.
    expect(pasteRegions(p, board, 10, p.tracks[2]!.id).project.tracks[0]!.regions).toHaveLength(2);
  });
  it('takes only the sounds of pasted clips along', () => {
    const sound = (id: string) => ({ id, name: id, kind: 'audio' as const, ext: 'wav' });
    const p = { ...song(), assets: Object.fromEntries(['a', 'other'].map((id) => [id, sound(id)])) };
    const audio = p.tracks.flatMap((t) => t.regions).find((r) => r.type === 'audio')!;
    const from = { ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => (r.type === 'audio' ? { ...r, assetId: 'a' } : r)) })) };
    const { project } = pasteRegions({ ...p, assets: {} }, copyRegions(from, new Set([audio.id])), 0, null);
    expect(Object.keys(project.assets)).toEqual(['a']);
  });
  it('changes nothing when a track is dropped where it was', () => {
    const p = song();
    const [a, b] = p.tracks;
    expect(dropTrack(p, a!.id, b!.id, null)).toBe(p);
    expect(dropTrack(p, p.tracks.at(-1)!.id, null, null)).toBe(p);
    const g = groupTracks(p, [a!.id, b!.id], { id: 'g', name: 'G', color: '#fff', collapsed: false });
    expect(dropTrack(g, a!.id, b!.id, 'g')).toBe(g);
    expect(dropTrack(g, a!.id, b!.id, null)).not.toBe(g);
  });
  it('reverses the same stretch of sound, and twice is nothing', () => {
    const r: AudioRegion = { ...newAudioRegion('a', 0, 2, 'x'), offset: 1, playbackRate: 2, fadeIn: 0.5 };
    const back = reverseRegion(r, 10) as AudioRegion;
    expect([back.offset, back.reversed, back.fadeOut]).toEqual([5, true, 0.5]);
    expect(reverseRegion(back, 10)).toEqual(r);
  });
  it('stops trimming where the recording ends', () => {
    const r = { ...newAudioRegion('a', 5, 2, 'x'), offset: 1 };
    expect(trimWithin(r, 'left', 0, 4).start).toBe(4);
    expect(regionEnd(trimWithin(r, 'right', 20, 4))).toBe(8);
    expect(regionEnd(trimWithin(newMidiRegion(0, 1), 'right', 20, undefined))).toBe(20);
  });
  it('finds the takes recorded with a clip', () => {
    const session = newId();
    const ids = [2, 1, 10].map((n) => takeAssetId(session, n));
    const assets = Object.fromEntries([...ids, takeAssetId(newId(), 1)].map((id) => [id, { id, name: '', kind: 'audio' as const, ext: 'wav' }]));
    expect(takesOf({ ...newProject(), assets }, newAudioRegion(ids[0]!, 0, 1, '')).map((t) => t.number)).toEqual([1, 2, 10]);
  });
});

describe('tracks', () => {
  it('moves a group fader by the same amount for every track', () => {
    const p = groupTracks(song(), [], { id: 'g', name: '', color: '', collapsed: false });
    const tracks = p.tracks.map((t, i) => ({ ...t, groupId: 'g', volume: [1, 0.5, 0][i]! }));
    expect(setGroupVolume({ ...p, tracks }, 'g', tracks, 0.5).tracks.map((t) => t.volume)).toEqual([0.5, 0.25, 0]);
  });
  it('reorders by dropping', () => {
    const p = song();
    const [a, b, c] = p.tracks.map((t) => t.id) as [string, string, string];
    expect(dropTrack(p, a, c, null).tracks.map((t) => t.id)).toEqual([b, a, c]);
    expect(dropTrack(p, a, null, null).tracks.map((t) => t.id)).toEqual([b, c, a]);
    expect(dropTrack(p, a, a, null)).toBe(p);
  });
  it('notices a track leaving Exact and can put its sound back', () => {
    const base = song();
    const p = withOriginals({
      ...base, assets: { r: { id: 'r', name: 'r', kind: 'audio', ext: 'wav', duration: 8 } },
      tracks: base.tracks.map((t, i) => (i ? t : { ...t, playback: 'exact', exact: { assetId: 'r' } })),
    });
    const id = p.tracks[0]!.id;
    expect(switchedTracks(p, addRegion(p, id, newAudioRegion('a', 5, 1, 'new')))).toEqual([]);
    const after = editTrack(p, id, (t) => ({ ...t, autoPitch: { bypass: false, tonic: 0, scale: [0], strength: 1, mix: 1 } }));
    expect(switchedTracks(p, after).map((t) => t.id)).toEqual([id]);
    expect(restoreTrack(after, p, id, 'exact').tracks[0]).toBe(p.tracks[0]);
    const kept = restoreTrack(after, p, id, 'clips').tracks[0]!;
    expect(kept.playback).toBe('editable');
    expect(kept.regions.every((r) => r.type === 'audio' && r.assetId === 'r')).toBe(true);
  });
});

describe('shortcuts', () => {
  it('matches keys and modifiers exactly', () => {
    expect(matches('Ctrl+Z', press('z', 'c'))).toBe(true);
    expect(matches('Ctrl+Z', press('z', 'm'))).toBe(true);
    expect(matches('Ctrl+Z', press('Z', 'cs'))).toBe(false);
    expect(matches('Ctrl+Shift+Z', press('Z', 'cs'))).toBe(true);
    expect(matches('S', press('s', 'c'))).toBe(false);
    expect(matches('Space', press(' '))).toBe(true);
  });
  it('accepts signs however the keyboard makes them', () => {
    expect(matches('Ctrl++', press('=', 'c'))).toBe(true);
    expect(matches('Ctrl++', press('+', 'cs'))).toBe(true);
    expect(matches('Alt+-', press('-', 'a'))).toBe(true);
    expect(matches('Ctrl+/', press('/', 'cs'))).toBe(true);
  });
  it('sees through letters that Alt changes', () => expect(matches('Alt+A', press('å', 'a', 'KeyA'))).toBe(true));
  it('writes them for the reader', () => expect([showKeys('Ctrl+Z', true), showKeys('Shift+ArrowUp', false)]).toEqual(['Cmd+Z', 'Shift+Up']));
  it('lays a piano over the letters', () => expect(['KeyA', 'KeyW', 'KeyK', 'KeyZ'].map(pianoStep)).toEqual([0, 1, 12, null]));
});

describe('recording', () => {
  /** Context time 100 is where the song starts from `from` and goes round between 4 and 8. */
  const passes = (from: number, seconds: number, loop = true) => passesOf((t) => {
    const at = from + t - 100;
    return loop && at >= 8 ? 4 + (at - 8) % 4 : at;
  }, 100, 100 + seconds);
  it('begins a new pass wherever the song jumped', () => {
    expect(passes(3, 10, false)).toEqual([{ start: 3, length: 10, at: 0 }]);
    expect(passes(6, 10)).toEqual([{ start: 6, length: 2, at: 0 }, { start: 4, length: 4, at: 2 }, { start: 4, length: 4, at: 6 }]);
  });
  it('makes takes of the rounds, and drops a last one that barely began', () => {
    expect(arrange(passes(6, 10), [4])).toMatchObject({ clips: [], start: 4, length: 4, takes: [{ at: 0 }, { at: 2 }, { at: 6 }] });
    expect(arrange(passes(4, 8.2), [4]).takes).toHaveLength(2);
    expect(arrange(passes(4, 4.1), [4])).toMatchObject({ clips: [{ start: 4, length: 4 }], takes: [] });
    expect(arrange(passes(6, 2.3), [4])).toMatchObject({ clips: [{ start: 6, length: 2 }], takes: [] });
  });
  it('keeps a short round where nothing else was recorded', () => {
    expect(arrange(passes(7.7, 2.3), [4]).takes).toMatchObject([{ start: 7.7 }, { start: 4 }]);
    expect(arrange(passes(7.7, 4.3), [4])).toMatchObject({ clips: [{ start: 4, length: 4 }], takes: [] });
  });
  it('ends a held note where the loop ends', () => {
    const taker = new NoteTaker();
    taker.on(60, 0.8, 7);
    taker.off(60, 4.5, 8);
    taker.on(62, 0.8, 5);
    expect(taker.finish(5.5, 8).map((n) => [n.pitch, n.start, n.duration])).toEqual([[60, 7, 1], [62, 5, 0.5]]);
  });
  it('leaves out what was played to warm up during the count-in', () => {
    let ahead = Infinity;
    const taker = new NoteTaker(() => ahead);
    const play = (pitch: number, down: number, up: number) => { ahead = down; taker.on(pitch, 0.8, 4); return () => { ahead = up; taker.off(pitch, 4 - Math.min(0, up), 8); }; };
    play(60, 1.5, 1.2)();
    // Held into the song, and struck a moment too soon.
    play(62, 0.9, -0.5)();
    play(64, 0.1, 0.05)();
    expect(taker.finish(5, 8).map((n) => [n.pitch, n.start])).toEqual([[62, 4], [64, 4]]);
  });
});
