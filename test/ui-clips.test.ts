import { afterEach, describe, expect, it, vi } from 'vitest';
import { addRegion, addTrack, newAudioRegion, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { AudioRegion, Project } from '../src/model/types.ts';
import { readMidi } from '../src/midi/file.ts';
import { openZip } from '../src/storage/zip.ts';
import { validateProject } from '../src/storage/validate.ts';
import type { MenuItem } from '../src/ui/controls.tsx';
import { countLength } from '../src/ui/format.ts';
import { none, studio, ui } from './ui-kit.ts';

type Item = Extract<MenuItem, { label: string }>;
const work = () => import('../src/ui/clip-work.ts');
const menus = () => import('../src/ui/timeline/menus.ts');
const all = () => studio().project.tracks.flatMap((t) => t.regions);
const named = (name: string) => all().find((r) => r.name === name)!;
const rows = () => ui.layout.layoutRows(studio().project, 1, false);
const grab = (x: number, y: number, keys = none) => (
  ui.gestures.clipGesture(ui.layout.hitClip(rows(), x, y, 100, { selected: studio().selection.regionIds })!, { x, y }, keys, rows()));
const drag = (from: number, to: number, keys = none) => { const g = grab(from, 40); for (const x of [(from + to) / 2, to]) g.move({ x, y: 40 }, keys); g.end(); };
const items = async (name: string) => (await menus()).clipMenu(named(name), 1).filter((i): i is Item => i !== 'line' && 'label' in i);

/** What `download` was given, caught where the browser would take it. */
function downloads(): { name: string; blob: Blob }[] {
  const files: { name: string; blob: Blob }[] = [];
  let last: Blob;
  const real = URL.createObjectURL;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => real(last = blob as Blob));
  vi.stubGlobal('document', { createElement: () => { const a = { href: '', download: '', click: () => { files.push({ name: a.download, blob: last }); } }; return a; } });
  return files;
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const sound = async (blob: Blob) => new OfflineAudioContext(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());

describe('trimming several clips', () => {
  const both = () => studio().selectRegions([named('One').id, named('Two').id]);
  it('trims them by the same time, on the grid of the dragged one, as one step', () => {
    both();
    const before = studio().project;
    drag(198, 148);
    expect([named('One').duration, named('Two').duration]).toEqual([1.5, 1.5]);
    expect(studio().past.map((s) => s.label)).toEqual(['Trim 2 clips']);
    studio().undo();
    expect(studio().project).toBe(before);
    both();
    drag(402, 460);
    expect([named('One').start, named('Two').start]).toEqual([0.5, 4.5]);
    expect((named('Two') as AudioRegion).offset).toBe(0.5);
  });
  it('lets the others go on when one has reached the end of its sound, or its shortest length', () => {
    // One has a second of sound left after it and Two has two.
    studio().edit('x', (p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => (r.name === 'One' ? { ...r, offset: 1 } : r)) })) }));
    both();
    drag(198, 400);
    expect([named('One').duration, named('Two').duration]).toEqual([3, 4]);
    studio().undo();
    studio().edit('x', (p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => (r.name === 'One' ? { ...r, duration: 0.5 } : r)) })) }));
    both();
    drag(598, 500);
    expect([named('One').duration, named('Two').duration]).toEqual([0.005, 1]);
  });
  it('leaves the others alone when the dragged clip is not one of them', () => {
    studio().selectRegions([named('Two').id]);
    drag(198, 148);
    expect([named('One').duration, named('Two').duration]).toEqual([1.5, 2]);
  });
  it('trims to the playhead from the menu, for the keyboard', async () => {
    both();
    ui.session.transport.seek(0.75);
    const open = vi.spyOn(ui.toast, 'toast');
    ui.actions.trimToPlayhead(named('One'), 'left');
    expect([named('One').start, named('Two').start]).toEqual([0.75, 4.75]);
    ui.actions.trimToPlayhead(named('Two'), 'right');
    expect(studio().past).toHaveLength(1);
    open.mockRestore();
    expect((await items('One')).find((i) => i.label === 'Trim')!.more).toBe(true);
  });
});

describe('nudging', () => {
  const press = (key: string, more = {}) => ui.shortcuts.handleKey({
    key, code: key, ...none, ctrlKey: true, repeat: false, defaultPrevented: false, target: null, preventDefault() {}, ...more,
  } as unknown as KeyboardEvent);
  it('moves the clips by milliseconds, ten times as far with Shift, and a held key is one step', () => {
    vi.stubGlobal('HTMLElement', class {});
    studio().selectRegions([named('One').id, named('Two').id]);
    const before = studio().project;
    press('ArrowRight');
    for (let i = 0; i < 4; i++) press('ArrowRight', { repeat: true });
    expect(named('One').start).toBeCloseTo(0.05);
    expect(studio().past.map((s) => s.label)).toEqual(['Nudge 2 clips']);
    press('ArrowRight', { shiftKey: true });
    expect(named('Two').start).toBeCloseTo(4.15);
    expect(studio().past).toHaveLength(2);
    studio().undo();
    studio().undo();
    expect(studio().project).toBe(before);
  });
  it('stops at the start of the song and keeps the spacing', () => {
    studio().selectRegions([named('One').id, named('Two').id]);
    ui.actions.nudgeMs(30);
    ui.actions.nudgeMs(-500);
    expect([named('One').start, named('Two').start]).toEqual([0, 4]);
  });
  it('takes an amount from 1 to 500 ms, says it in the menu and remembers it', () => {
    ui.session.setNudge(9000);
    expect(ui.session.useView.getState().nudge).toBe(500);
    expect(localStorage.getItem('openlab:nudge')).toBe('500');
    ui.session.setNudge(10);
    const listed = ui.shortcuts.SHORTCUTS.map((s) => s.keys);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toEqual(expect.arrayContaining(['Ctrl+ArrowLeft', 'Ctrl+Shift+ArrowRight']));
  });
});

describe('noise removal', () => {
  const RATE = 44100;
  /** Hiss all the way, and a tone from second 1 to 3. */
  function noisy(): AudioBuffer {
    let seed = 1;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return seed / 2 ** 31; };
    const buffer = new AudioBuffer({ length: 4 * RATE, numberOfChannels: 1, sampleRate: RATE });
    buffer.copyToChannel(Float32Array.from({ length: 4 * RATE }, (_, i) => 0.01 * random() + (i >= RATE && i < 3 * RATE ? 0.3 * Math.sin(2 * Math.PI * 440 * i / RATE) : 0)), 0);
    return buffer;
  }
  const db = (x: number) => 20 * Math.log10(x);
  const rms = (d: Float32Array, from: number, to: number) => Math.sqrt(d.subarray(from * RATE, to * RATE).reduce((a, v) => a + v * v, 0) / ((to - from) * RATE));
  /** Level of 440 Hz, and of everything else, between two seconds. */
  function parts(d: Float32Array, from: number, to: number) {
    let [re, im] = [0, 0];
    const n = (to - from) * RATE;
    for (let i = from * RATE; i < to * RATE; i++) { re += d[i]! * Math.cos(2 * Math.PI * 440 * i / RATE); im += d[i]! * Math.sin(2 * Math.PI * 440 * i / RATE); }
    const [a, b] = [2 * re / n, 2 * im / n];
    const rest = Float32Array.from({ length: n }, (_, k) => { const i = from * RATE + k; return d[i]! - a * Math.cos(2 * Math.PI * 440 * i / RATE) - b * Math.sin(2 * Math.PI * 440 * i / RATE); });
    return { tone: Math.hypot(a, b), phase: Math.atan2(a, b), rest: Math.sqrt(rest.reduce((s, v) => s + v * v, 0) / n) };
  }

  it('lowers hiss by about 8, 16 and 28 dB, keeps a tone within 0.1 dB, and moves nothing', async () => {
    const { withoutNoise } = await work();
    const source = noisy();
    const before = source.getChannelData(0);
    for (const [strength, least] of [['Light', 7.5], ['Medium', 15], ['Strong', 27]] as const) {
      const out = await withoutNoise(source, [0, 4 * RATE], [0, 4 * RATE], strength);
      expect([out.length, out.numberOfChannels]).toEqual([4 * RATE, 1]);
      const after = out.getChannelData(0);
      const hiss = db(rms(before, 3.2, 3.9) / rms(after, 3.2, 3.9));
      const start = db(rms(before, 0, 0.8) / rms(after, 0, 0.8));
      const [a, b] = [parts(before, 1.2, 2.8), parts(after, 1.2, 2.8)];
      console.log(strength, 'hiss', hiss.toFixed(1), 'at the start', start.toFixed(1), 'tone', db(b.tone / a.tone).toFixed(3), 'dB, hiss under it', db(a.rest / b.rest).toFixed(1), 'phase', (b.phase - a.phase).toFixed(5));
      expect(hiss).toBeGreaterThan(least);
      expect(start).toBeGreaterThan(least);
      expect(Math.abs(db(b.tone / a.tone))).toBeLessThan(0.1);
      // A sample off would be 0.06.
      expect(Math.abs(b.phase - a.phase)).toBeLessThan(0.005);
    }
  });

  it.each([false, true])('replaces the clip\'s sound in one step, and goes back (reversed %s)', async (reversed) => {
    const { removeNoise, backToOriginal, originalOf } = await work();
    ui.session.audio.put('noisy', noisy());
    const clip = { ...newAudioRegion('noisy', 5, 1, 'Hum'), offset: 1.5, reversed, gain: 0.5, fadeIn: 0.1, pitchEdits: [{ start: 1.6, end: 1.8, shift: 0 }] };
    studio().edit('add', (p) => addRegion({ ...p, assets: { ...p.assets, noisy: { id: 'noisy', name: 'noisy', kind: 'audio', ext: 'wav', duration: 4 } } }, p.tracks[0]!.id, clip));
    const before = studio().project;
    const steps = studio().past.length;
    studio().selectRegions([clip.id]);
    await removeNoise('Medium');
    const now = named('Hum') as AudioRegion;
    expect(studio().past).toHaveLength(steps + 1);
    expect(now).toMatchObject({ start: 5, duration: 1, gain: 0.5, fadeIn: 0.1, reversed, offset: 0.5 });
    expect(now.assetId).not.toBe('noisy');
    expect(now.pitchEdits![0]).toEqual({ start: expect.closeTo(0.6, 6), end: expect.closeTo(0.8, 6), shift: 0 });
    expect(studio().project.assets.noisy).toBeDefined();
    expect(() => validateProject(structuredClone(studio().project))).not.toThrow();
    // The very same moment of the tone: the loud part correlates sample for sample.
    const sums = [before, studio().project].map(async (p) => {
      const { renderClip } = await import('../src/export/clip.ts');
      return (await renderClip(p.tracks[0]!.regions.find((r) => r.id === clip.id) as AudioRegion, ui.session.audio)).getChannelData(0);
    });
    const [a, b] = await Promise.all(sums);
    expect(b!.length).toBe(a!.length);
    const off = a!.map((v, i) => v - b![i]!).subarray(5000, 40000);
    expect(Math.sqrt(off.reduce((s, v) => s + v * v, 0) / off.length)).toBeLessThan(0.004);
    // Once more, and it still knows the first sound.
    await removeNoise('Light');
    expect(originalOf(studio().project, named('Hum'))!.assetId).toBe('noisy');
    await backToOriginal();
    const back = named('Hum') as AudioRegion;
    expect(back).toMatchObject({ assetId: 'noisy', offset: expect.closeTo(1.5, 9), duration: 1 });
    expect(originalOf(studio().project, back)).toBeNull();
    for (let i = 0; i < 3; i++) studio().undo();
    expect(studio().project).toBe(before);
  });

  it('can be cancelled from its message, and then changes nothing', async () => {
    const { removeNoise } = await work();
    studio().selectRegions([named('One').id]);
    const done = removeNoise('Strong');
    const [shown] = ui.toast.useToasts.getState().toasts;
    expect(shown!.progress!()).toBe(0);
    shown!.actions![0]!.run();
    await done;
    expect(studio().past).toHaveLength(0);
    expect(ui.toast.useToasts.getState().toasts).toHaveLength(0);
  });
  it('says so when the clip was changed meanwhile', async () => {
    const { removeNoise } = await work();
    studio().selectRegions([named('One').id]);
    const done = removeNoise('Light');
    ui.actions.reverseSelection();
    await done;
    expect(ui.toast.useToasts.getState().toasts.map((t) => t.text).join()).toContain('changed while');
  });
});

describe('exporting clips', () => {
  it('gives the sound of one clip with its gain and fades, and nothing of the track', async () => {
    const files = downloads();
    const { exportSelection } = await work();
    studio().edit('x', (p) => ({ ...p, masterVolume: 0.1, tracks: p.tracks.map((t) => ({
      ...t, volume: 0.2, pan: 1, muted: true, regions: t.regions.map((r) => (r.name === 'One' ? { ...r, gain: 2, fadeIn: 1, start: 0.3 } : r)),
    })) }));
    studio().selectRegions([named('One').id]);
    await exportSelection();
    expect(files.map((f) => f.name)).toEqual(['One.wav']);
    const out = await sound(files[0]!.blob);
    expect(out.length).toBe(2 * 44100);
    const [l, r] = [out.getChannelData(0), out.getChannelData(1)];
    for (const i of [11025, 60000, 88000]) {
      expect(l[i]).toBeCloseTo(0.5 * Math.min(1, i / 44100) * Math.sin(i / 10), 4);
      expect(r[i]).toBe(l[i]);
    }
  });
  it('puts several clips in a ZIP, notes as MIDI from the start of the clip', async () => {
    const files = downloads();
    const { exportSelection } = await work();
    studio().edit('x', (p) => addRegion(p, p.tracks[2]!.id, newMidiRegion(6, 2, [{ start: 0.5, duration: 0.5, pitch: 64, velocity: 1 }], 'Riff')));
    studio().selectRegions([named('One').id, named('Riff').id]);
    await exportSelection();
    expect(files.map((f) => f.name)).toEqual(['Test song clips.zip']);
    const zip = await openZip(files[0]!.blob);
    expect(zip.names).toEqual(['01 One.wav', '02 Riff.mid']);
    const midi = readMidi(new Uint8Array(await (await zip.read('02 Riff.mid')).arrayBuffer()));
    expect(midi.tracks.flatMap((t) => t.notes)).toMatchObject([{ start: expect.closeTo(0.5, 3), pitch: 64 }]);
  });
  it('writes a track\'s notes where they are in the song, with tempo and meter', async () => {
    const files = downloads();
    let p: Project = { ...newProject('Song'), bpm: 90, timeSignature: [7, 8] };
    const [keys, drums] = [newTrack('instrument', 'Keys'), newTrack('drums', 'Beat')];
    p = addTrack(addTrack(p, keys), drums);
    p = addRegion(p, keys.id, newMidiRegion(0, 1, [{ start: 0, duration: 1, pitch: 60, velocity: 1 }]));
    p = addRegion(p, drums.id, { ...newMidiRegion(3, 2, [{ start: 0.25, duration: 0.1, pitch: 36, velocity: 1 }]), loopLength: 1 });
    studio().open(p);
    const item = ui.heads.trackMenu(p.tracks[1]!).find((i): i is Item => i !== 'line' && 'label' in i && i.label === 'Export MIDI')!;
    item.run();
    expect(files.map((f) => f.name)).toEqual(['Song Beat.mid']);
    const midi = readMidi(new Uint8Array(await files[0]!.blob.arrayBuffer()));
    expect(midi).toMatchObject({ bpm: expect.closeTo(90, 1), timeSignature: [7, 8] });
    const played = midi.tracks.filter((t) => t.notes.length);
    expect(played).toHaveLength(1);
    expect(played[0]).toMatchObject({ channel: 9, notes: [{ start: expect.closeTo(3.25, 3), pitch: 36 }, { start: expect.closeTo(4.25, 3), pitch: 36 }] });
    expect(ui.heads.trackMenu(newTrack('audio', 'Voice')).some((i) => i !== 'line' && 'label' in i && i.label === 'Export MIDI')).toBe(false);
  });
});

describe('turning a recording into notes', () => {
  const RATE = 44100;
  /** Two bars at 120: a deep thump on 1 and 3, a burst of noise on 2 and 4. */
  function beat(): AudioBuffer {
    const buffer = new AudioBuffer({ length: 4 * RATE, numberOfChannels: 1, sampleRate: RATE });
    const data = buffer.getChannelData(0);
    for (let n = 0; n < 8; n++) {
      for (let i = 0; i < RATE * 0.3; i++) {
        const t = i / RATE;
        data[Math.round(n * RATE / 2) + i] = n % 2 ? 0.5 * (Math.random() * 2 - 1) * Math.exp(-t * 25) + 0.3 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 25)
          : 0.8 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-t * 12);
      }
    }
    return buffer;
  }
  const kinds = async (name: string) => {
    const shown = vi.spyOn(await import('../src/ui/controls.tsx'), 'openMenu').mockImplementation(() => {});
    (await items(name)).find((i) => i.label === 'Turn into notes')!.run({ x: 0, y: 0 });
    return shown.mock.lastCall![1].filter((i): i is Item => i !== 'line' && 'label' in i);
  };

  it('asks for melody or drums, the likely one first, and puts drums on a new drum track below', async () => {
    ui.session.audio.put('beat', beat());
    const clip = newAudioRegion('beat', 6, 4, 'Loop');
    studio().edit('add', (p) => addRegion({ ...p, assets: { ...p.assets, beat: { id: 'beat', name: 'beat', kind: 'audio', ext: 'wav', duration: 4 } } }, p.tracks[1]!.id, clip));
    const before = studio().project;
    const steps = studio().past.length;
    expect((await kinds('One')).map((i) => i.label)).toEqual(['Melody', 'Drums']);
    const [first] = await kinds('Loop');
    expect(first!.label).toBe('Drums');
    first!.run();
    await vi.waitFor(() => expect(studio().past).toHaveLength(steps + 1), 5000);
    const track = studio().project.tracks[2]!;
    expect([track.kind, track.name]).toEqual(['drums', 'Loop']);
    const [made] = track.regions;
    expect(made).toMatchObject({ type: 'midi', start: 6, duration: 4 });
    const notes = made!.type === 'midi' ? made!.notes : [];
    expect(notes.map((n) => n.pitch)).toEqual([36, 38, 36, 38, 36, 38, 36, 38]);
    notes.forEach((n, i) => expect(Math.abs(n.start - i / 2)).toBeLessThan(0.01));
    studio().undo();
    expect(studio().project).toBe(before);
  });
  it('says so when there is nothing to find', async () => {
    const { clipIntoNotes } = await work();
    ui.session.audio.put('tone', new AudioBuffer({ length: 4 * RATE, numberOfChannels: 1, sampleRate: RATE }));
    await clipIntoNotes('drums', named('One') as AudioRegion);
    expect(ui.toast.useToasts.getState().toasts.map((t) => t.text).join()).toContain('No drums were found');
    expect(studio().past).toHaveLength(0);
  });
});

describe('the ruler', () => {
  /** Six pixels a letter, wider than the real one. */
  function drawn(p: Project, pps: number, scrollX: number, width = 1400) {
    ui.session.useView.setState({ pps, scrollX });
    const texts: { text: string; x: number }[] = [];
    let marks = 0;
    const ctx = { measureText: (t: string) => ({ width: 6 * t.length }), fillText: (text: string, x: number) => texts.push({ text, x }), fillRect: () => { marks++; } };
    ui.ruler.paintRuler(ctx as unknown as CanvasRenderingContext2D, width, p);
    return { texts: texts.sort((a, b) => a.x - b.x), marks };
  }
  const song = (timeSignature: [number, number], bpm = 120): Project => ({ ...newProject(), timeSignature, bpm });
  it('numbers beats once they have room, and pins the bar at the left edge', () => {
    // Bar 17 begins at 32 seconds.
    expect(drawn(song([4, 4]), 200, 32 * 200, 500).texts.map((t) => t.text)).toEqual(['17', '17.2', '17.3', '17.4', '18', '18.2']);
    // Inside the second beat of bar 17, zoomed in so far that no line shows.
    expect(drawn(song([4, 4]), 1200, 32.6 * 1200, 300).texts).toEqual([{ text: '17', x: 4 }]);
    expect(drawn(song([6, 8]), 300, 0, 460).texts.map((t) => t.text)).toEqual(['1', '1.2', '1.3', '1.4', '1.5', '1.6', '2']);
    expect(drawn(song([7, 8]), 300, 0, 620).texts.map((t) => t.text)).toEqual(['1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '2', '2.2']);
    expect(drawn(song([4, 4]), 40, 0, 500).texts.map((t) => t.text)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
  });
  it('never lets numbers overlap, says the right bar, and draws no more than there is room for', () => {
    for (const meter of [[4, 4], [3, 4], [6, 8], [7, 8], [12, 8]] as [number, number][]) {
      const p = song(meter, 97);
      for (let pps = 2; pps <= 1200; pps *= 1.23) {
        for (const from of [0, 1, 3.3, 61.7, 700.123, 9000]) {
          const { texts, marks } = drawn(p, pps, from * pps);
          for (let i = 1; i < texts.length; i++) expect(texts[i]!.x).toBeGreaterThanOrEqual(texts[i - 1]!.x + 6 * texts[i - 1]!.text.length + 2);
          expect(texts[0]).toEqual({ text: String(Math.floor(from / (countLength(p) * meter[0]) + 1e-6) + 1), x: 4 });
          expect(texts.length).toBeLessThanOrEqual(1400 / 44 + 2);
          expect(marks).toBeLessThanOrEqual(1400 / 9 + 6);
        }
      }
    }
  });
});

