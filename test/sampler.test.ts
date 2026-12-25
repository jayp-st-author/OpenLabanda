/** Sampler pads and kits in a song: what is kept, what one undo takes back, and what lands on a pad. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioRegion, Project, SamplerPad } from '../src/model/types.ts';
import { newMidiRegion, newProject, newTrack, soundSignature, TRACK_COLORS } from '../src/model/ops.ts';
import { readBundle, writeBundle } from '../src/storage/bundle.ts';
import { encodeWav } from '../src/export/wav.ts';
import { ProjectDb } from '../src/storage/db.ts';
import { validateProject } from '../src/storage/validate.ts';
import type { MenuItem } from '../src/ui/controls.tsx';
import { changePad, fillPad, freePad, newPad, PADS } from '../src/ui/dock/padEdits.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { studio, tone, ui } from './ui-kit.ts';

const kits = () => import('../src/ui/dock/samplerKits.ts');
const starters = () => import('../src/ui/dock/starterKits.ts');
const work = () => import('../src/ui/clip-work.ts');
const song = () => studio().project;
const told = () => ui.toast.useToasts.getState().toasts.map((t) => t.text).join();
const steps = () => studio().past.map((s) => s.label);
const peak = (b: AudioBuffer) => b.getChannelData(0).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const own: Partial<SamplerPad> = { oneShot: false, loop: true, reversed: true, normalised: true, attack: 0.02, release: 0.3, tone: 900, color: TRACK_COLORS[2] };
/** Add a sampler with these pads, which all play `tone`. */
const addSampler = (pads: SamplerPad[] = [], name = 'Pads') => {
  const track = { ...newTrack('drums', name), instrument: { id: 'sampler', params: { tune: 2 }, pads } };
  studio().open({ ...song(), tracks: [...song().tracks, track] });
  return track.id;
};
const padsOf = (id: string) => song().tracks.find((t) => t.id === id)!.instrument!.pads!;
beforeEach(() => ui.session.useView.setState({ sampler: null, heldDock: null }));

describe('settings of a pad', () => {
  const withPads = (...pads: SamplerPad[]): Project => ({
    ...newProject('Kit'), assets: { a: { id: 'a', name: 'a', kind: 'audio', ext: 'wav' } }, tracks: [{ ...newTrack('drums', 'Pads'), instrument: { id: 'sampler', params: {}, pads } }],
  });
  it('go into a project file and come back, and a pad without them gets none', async () => {
    const p = withPads({ ...newPad(36, 'a', 'Kick'), ...own }, newPad(37, 'a', 'Snare'));
    const { project } = await readBundle(await writeBundle(p, async () => new Blob(['x'])));
    expect(project.tracks[0]!.instrument!.pads).toEqual(p.tracks[0]!.instrument!.pads);
    expect(Object.keys(project.tracks[0]!.instrument!.pads![1]!)).toEqual(Object.keys(newPad(0, '', '')));
  });
  it.each([{ attack: -1 }, { release: 'long' }, { tone: 0 }, { loop: 1 }, { reversed: 'yes' }, { color: 3 }])('refuses a file with %o', (wrong) => {
    const file = (more: object) => JSON.parse(JSON.stringify(withPads({ ...newPad(36, 'a', 'Kick'), ...more })));
    expect(() => validateProject(file({}))).not.toThrow();
    expect(() => validateProject(file(wrong))).toThrow();
  });
  it('a colour that is none becomes one of ours, as on a track', () => {
    const p = validateProject(withPads({ ...newPad(36, 'a', 'Kick'), color: 'url(x)' }, { ...newPad(37, 'a', 'Snare'), color: '#123456' }));
    expect(p.tracks[0]!.instrument!.pads!.map((x) => x.color)).toEqual([TRACK_COLORS[0], '#123456']);
  });
  it('that are taken back leave the pad as if they had never been there; a colour is no change of the sound', () => {
    const plain = [newPad(36, 'a', 'Kick'), newPad(37, 'a', 'Snare')];
    const beat = newMidiRegion(0, 1, [{ start: 0, duration: 0.1, pitch: 36, velocity: 1 }]);
    const on = changePad(plain, 36, own);
    expect([on[0], on[1]]).toEqual([{ ...plain[0], ...own }, plain[1]]);
    const back = changePad(on, 36, { ...Object.fromEntries(Object.keys(own).map((k) => [k, undefined])), oneShot: true });
    expect(JSON.stringify(back)).toBe(JSON.stringify(plain));
    const [a, b, c] = [plain, changePad(plain, 36, { color: '#ffffff' }), changePad(plain, 36, { reversed: true })].map((x) => ({ ...withPads(...x), id: 'p' }))
      .map((p) => soundSignature({ ...p, tracks: p.tracks.map((t) => ({ ...t, id: 't', regions: [{ ...beat, id: 'r' }] })) }));
    expect([b === a, c === a]).toEqual([true, false]);
  });
  it('stay when another sound goes on the pad, but for the part of the old one', () => {
    const p = withPads({ ...newPad(36, 'a', 'Kick'), ...own, offset: 1, length: 2 });
    const filled = fillPad(p, p.tracks[0]!.id, 36, { id: 'b', name: 'New', kind: 'audio', ext: 'wav' });
    expect(filled.tracks[0]!.instrument!.pads).toEqual([{ ...newPad(36, 'b', 'New'), ...own }]);
    expect([freePad([]), freePad(PADS.filter((x) => x !== 40).map((x) => newPad(x, 'a', ''))), freePad(PADS.map((x) => newPad(x, 'a', '')))]).toEqual([36, 40, undefined]);
  });
});

describe('my kits', () => {
  let fake: FakeDb;
  beforeEach(() => {
    vi.stubGlobal('indexedDB', openFake(fake = new FakeDb()));
    const db = new ProjectDb();
    for (const name of ['kits', 'saveKit', 'renameKit', 'deleteKit'] as const) Object.assign(ui.session.db, { [name]: db[name].bind(db) });
    return () => vi.unstubAllGlobals();
  });
  /** A sampler whose pads play sounds the browser has files of. */
  const filled = async () => {
    const { storeSound } = await import('../src/ui/sounds.ts');
    const [kick, snare] = [await storeSound('kick', 'Kick', tone(0.2, 0.5)), await storeSound('snare', 'Snare', tone(0.1, 0.3))];
    const id = addSampler([{ ...newPad(36, 'kick', 'Kick'), ...own }, newPad(38, 'snare', 'Snare'), newPad(40, 'kick', 'Kick again')]);
    studio().open({ ...song(), assets: { ...song().assets, kick: { ...kick, originalName: 'x' } as never, snare } });
    return id;
  };

  it('saved in one song and loaded in another: pads, settings and sounds, as one undo step', async () => {
    const { saveKit, loadMyKit, useMyKits } = await kits();
    const from = await filled();
    const pads = padsOf(from);
    expect(await saveKit(from, 'Mine')).toBe('Mine');
    const [kit] = useMyKits.getState().kits;
    expect(kit!.sounds.map((s) => s.asset.name).sort()).toEqual(['Kick', 'Snare']);

    const { storeSound } = await import('../src/ui/sounds.ts');
    const old = await storeSound('old', 'Old', tone(0.1, 0.1));
    const other = { ...newTrack('instrument', 'Keys'), instrument: { id: 'sampler', params: {}, pads: [newPad(36, 'old', 'Old')] } };
    studio().open({ ...newProject('Another'), assets: { old }, tracks: [other] });
    const before = song();
    loadMyKit(other.id, kit!);
    expect(song().tracks[0]!.instrument).toEqual({ id: 'sampler', params: { tune: 2 }, pads });
    // The sound that only the old pad played has gone with it.
    expect(Object.keys(song().assets).sort()).toEqual(['kick', 'snare']);
    expect(peak(await ui.session.audio.load('kick'))).toBeCloseTo(0.5, 2);
    expect(steps()).toEqual(['Load kit Mine']);
    studio().undo();
    expect(song()).toBe(before);
  });
  it('of the same name get a number, and are renamed and deleted', async () => {
    const { saveKit, renameKit, deleteKit, useMyKits } = await kits();
    const id = await filled();
    const names = () => useMyKits.getState().kits.map((k) => k.name);
    expect([await saveKit(id, 'Mine'), await saveKit(id, 'Mine')]).toEqual(['Mine', 'Mine 2']);
    await renameKit(useMyKits.getState().kits[1]!, 'Mine');
    expect(names()).toEqual(['Mine', 'Mine 2']);
    await renameKit(useMyKits.getState().kits[0]!, 'Other');
    expect(names()).toEqual(['Mine 2', 'Other']);
    await deleteKit(useMyKits.getState().kits[0]!);
    expect(names()).toEqual(['Other']);
    // The song never noticed any of it.
    expect(steps()).toEqual([]);
  });
  it('say so when the disk is full or a sound is missing, and keep what there was', async () => {
    const { saveKit, useMyKits } = await kits();
    const id = await filled();
    await saveKit(id, 'Mine');
    const before = song();
    fake.full = true;
    await expect(saveKit(id, 'More')).rejects.toThrow('no room left for this kit');
    fake.full = false;
    studio().edit('x', (p) => fillPad(p, id, 41, { id: 'gone', name: 'Lost one', kind: 'audio', ext: 'wav' }));
    await expect(saveKit(id, 'More')).rejects.toThrow('The sound of Lost one is missing');
    studio().undo();
    expect([song(), useMyKits.getState().kits.map((k) => k.name)]).toEqual([before, ['Mine']]);
  });
});

describe('starter kits', () => {
  it('are at least six in different styles, with sixteen named pads on the usual notes and names of their own', async () => {
    const { starterKits } = await starters();
    expect(starterKits.length).toBeGreaterThanOrEqual(6);
    for (const of of ['id', 'name', 'style'] as const) expect(new Set(starterKits.map((k) => k[of])).size).toBe(starterKits.length);
    for (const k of starterKits) {
      expect(k.pads.map((p) => p.pitch), k.name).toEqual(PADS);
      expect(new Set(k.pads.map((p) => p.name)).size, k.name).toBe(16);
    }
  });
  it('every pad can be heard, and what repeats is long enough for it', { timeout: 60_000 }, async () => {
    const { renderPad, starterKits } = await starters();
    const wrong: string[] = [];
    const jobs = starterKits.flatMap((k) => k.pads.map((pad) => ({ k, pad })));
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let job = jobs.pop(); job; job = jobs.pop()) {
        const { k, pad: { name, pad, ...spec } } = job;
        const sound = await renderPad({ name, pad, ...spec });
        const part = sound.getChannelData(0).slice((pad.offset ?? 0) * 44100, pad.length ? ((pad.offset ?? 0) + pad.length) * 44100 : undefined);
        const loud = part.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
        if (loud < 0.03 || loud > 1 || (pad.loop && part.length < pad.length! * 44100)) wrong.push(`${k.name}, ${name}: ${loud.toFixed(3)}, ${(part.length / 44100).toFixed(2)} s`);
      }
    }));
    expect(wrong).toEqual([]);
  });
  it('is loaded as one undo step, on a track with any instrument', { timeout: 30_000 }, async () => {
    const { loadStarterKit } = await kits();
    const [kit] = (await starters()).starterKits;
    const { id } = song().tracks[2]!;
    const before = song();
    await loadStarterKit(id, kit!);
    const track = song().tracks[2]!;
    expect([track.instrument!.id, padsOf(id).map((p) => p.name)]).toEqual(['sampler', kit!.pads.map((p) => p.name)]);
    expect(padsOf(id).every((p) => song().assets[p.assetId]!.duration! > 0.02 && p.color)).toBe(true);
    expect(() => validateProject(JSON.parse(JSON.stringify(song())))).not.toThrow();
    expect(steps()).toEqual([`Load kit ${kit!.name}`]);
    studio().undo();
    expect(song()).toBe(before);
  });
});

describe('a clip on a pad', () => {
  const clip = (change: Partial<AudioRegion> = {}): AudioRegion => ({ ...song().tracks[0]!.regions[0] as AudioRegion, ...change });
  const soundOf = async (pad: SamplerPad) => ui.session.audio.load(pad.assetId);

  it('goes on the first free pad of the sampler that was open last, as one undo step', async () => {
    const { clipToPad } = await work();
    const [first, second] = [addSampler([newPad(36, 'tone', 'Kick')], 'First'), addSampler([], 'Second')];
    ui.session.useView.setState({ sampler: { trackId: first, pitch: 36 } });
    const before = song();
    await clipToPad(clip());
    expect(padsOf(first).map((p) => [p.pitch, p.name, p.offset, p.length])).toEqual([[36, 'Kick', 0, 0], [37, 'One', 0, 0]]);
    expect(padsOf(second)).toEqual([]);
    expect([steps(), studio().selection.trackId, ui.session.useView.getState().sampler]).toEqual([['Put clip on pad'], first, { trackId: first, pitch: 37 }]);
    expect(told()).toContain('One is on pad C#2 of First');
    studio().undo();
    expect(song()).toBe(before);
  });
  it('makes a sampler when none has been open, also as one undo step', async () => {
    const { clipToPad } = await work();
    const before = song();
    await clipToPad(clip());
    const made = song().tracks.at(-1)!;
    expect([song().tracks.length, made.kind, made.instrument!.id, padsOf(made.id).map((p) => [p.pitch, p.name])]).toEqual([4, 'drums', 'sampler', [[36, 'One']]]);
    expect(steps()).toHaveLength(1);
    studio().undo();
    expect(song()).toBe(before);
  });
  it('gives the pad what the clip plays: its cut, volume, speed and pitch, not the file', async () => {
    const { clipToPad } = await work();
    // Quiet first, then loud, so that it shows where the cut is.
    const steps2 = tone(4, 0.5);
    const data = steps2.getChannelData(0);
    data.forEach((v, i) => { if (i < 44100) data[i] = v / 10; });
    ui.session.audio.put('steps', steps2);
    studio().open({ ...song(), assets: { ...song().assets, steps: { id: 'steps', name: 'steps', kind: 'audio', ext: 'wav', duration: 4 } } });
    const id = addSampler();
    ui.session.useView.setState({ sampler: { trackId: id, pitch: 36 } });
    /** Crossings of zero in the middle, per second. */
    const pitch = (b: AudioBuffer) => { const x = b.getChannelData(0).slice(0.1 * 44100, 0.4 * 44100); return x.reduce((n, v, i) => n + (i && v * x[i - 1]! < 0 ? 1 : 0), 0) / 0.3; };
    await clipToPad(clip({ assetId: 'steps', offset: 0.5, duration: 1, gain: 0.5 }));
    await clipToPad(clip({ assetId: 'steps', offset: 1.5, duration: 0.5, playbackRate: 2, preservePitch: false }));
    const [cut, fast] = await Promise.all(padsOf(id).map(soundOf));
    expect([cut!.duration, fast!.duration]).toEqual([1, 0.5]);
    const loud = (b: AudioBuffer, from: number, to: number) => b.getChannelData(0).slice(from * 44100, to * 44100).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(loud(cut!, 0.1, 0.45)).toBeCloseTo(0.025, 2);
    expect(loud(cut!, 0.55, 0.9)).toBeCloseTo(0.25, 2);
    expect(pitch(fast!) / pitch(tone(1, 0.5))).toBeCloseTo(2, 1);
  });
  it('gives the pad the same from a sound that is kept as whole numbers without its long silence', async () => {
    const { clipToPad } = await work();
    const { audio } = ui.session;
    const gap = tone(4, 0.5);
    gap.getChannelData(0).fill(0, 44100, 3 * 44100);
    audio.put('packed', encodeWav(gap, 16));
    await audio.duration('packed');
    expect(audio.clip('packed')!.channels[0]).toBeInstanceOf(Int16Array);
    studio().open({ ...song(), assets: { ...song().assets, packed: { id: 'packed', name: 'packed', kind: 'audio', ext: 'wav', duration: 4 } } });
    const id = addSampler();
    ui.session.useView.setState({ sampler: { trackId: id, pitch: 36 } });
    await clipToPad(clip({ assetId: 'packed', offset: 2.5, duration: 1, gain: 1 }));
    const got = (await soundOf(padsOf(id)[0]!)).getChannelData(0), want = gap.getChannelData(0).subarray(2.5 * 44100, 3.5 * 44100);
    // The edges have a clip's short fades.
    expect(Math.max(...[0.2, 0.499, 0.501, 0.7, 0.9].map((s) => Math.round(s * 44100)).map((i) => Math.abs(got[i]! - want[i]!)))).toBeLessThan(1e-3);
    expect(peak(await soundOf(padsOf(id)[0]!))).toBeCloseTo(0.5, 2);
  });
  it('says so when all pads have a sound, and changes nothing', async () => {
    const { clipToPad } = await work();
    const id = addSampler(PADS.map((p) => newPad(p, 'tone', `P${p}`)));
    ui.session.useView.setState({ sampler: { trackId: id, pitch: 36 } });
    const before = song();
    await clipToPad(clip());
    expect(told()).toContain('All 16 pads of Pads have a sound');
    expect(song()).toBe(before);
    // Dropped on one of them, it takes that pad.
    await clipToPad(clip(), { trackId: id, pitch: 40 });
    expect(padsOf(id).find((p) => p.pitch === 40)!.name).toBe('One');
  });
  it('is in the menu of audio clips only', async () => {
    const { clipMenu } = await import('../src/ui/timeline/menus.ts');
    const labels = (t: number) => clipMenu(song().tracks[t]!.regions[0]!, 1).flatMap((i: MenuItem) => (i !== 'line' && 'label' in i ? [i.label] : []));
    expect([labels(0).includes('Use in a sampler pad'), labels(2).includes('Use in a sampler pad')]).toEqual([true, false]);
  });
});
