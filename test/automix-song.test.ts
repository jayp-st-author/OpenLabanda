/** AutoMix in the song: undo, remove, faders that move, tracks that play BandLab's sound, saving, and the panel. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Plan } from '../src/analysis/automix.ts';
import { duplicateTrack, updateTrack } from '../src/model/ops.ts';
import { lane, type Project, type Track } from '../src/model/types.ts';
import { validateProject } from '../src/storage/validate.ts';
import { toChain } from '../src/ui/dock/chain.ts';
import { studio, tone, ui } from './ui-kit.ts';

let work: typeof import('../src/ui/automix/work.ts');
let apply: typeof import('../src/ui/automix/apply.ts');
let view: typeof import('../src/ui/automix/AutoMix.tsx');
beforeAll(async () => {
  [work, apply, view] = await Promise.all([import('../src/ui/automix/work.ts'), import('../src/ui/automix/apply.ts'), import('../src/ui/automix/AutoMix.tsx')]);
});
const song = () => studio().project;
const named = (name: string, p = song()) => p.tracks.find((t) => t.name === name)!;
const state = () => work.useAutoMix.getState();
const made = (t: Track) => t.effects.filter((e) => 'automix' in e.params);
const html = (what: () => unknown) => renderToString(createElement(what as never)).replaceAll('<!-- -->', '');
const change = (name: string, to: Partial<Track>) => studio().open({ ...song(), id: `${song().id}x`, tracks: song().tracks.map((t) => (t.name === name ? { ...t, ...to } : t)) });

/** The song of ui-kit with a clip on Guitar too. */
beforeEach(() => {
  const vocals = named('Vocals');
  ui.session.audio.put('low', tone(4, 0.1));
  studio().open({
    ...song(), id: 'mixed', assets: { ...song().assets, low: { ...song().assets.tone!, id: 'low' } },
    tracks: song().tracks.map((t) => (t.name === 'Guitar' ? { ...t, volume: 0.5, pan: 0.1, regions: [{ ...vocals.regions[0]!, id: 'g', assetId: 'low' } as never] } : t)),
  });
});

describe('AutoMix in the song', () => {
  it('is one undo step with all that is chosen after it, and is gone with one Undo', async () => {
    const before = song();
    await work.mix();
    expect(apply.hasMix(song())).toBe(true);
    work.choose({ amount: 0.5 });
    work.choose({ amount: 0.7 });
    work.choose({ style: 'punchy' });
    expect(state().working).toBeNull();
    expect(studio().past).toHaveLength(1);
    expect(() => validateProject(JSON.parse(JSON.stringify(song())))).not.toThrow();
    studio().undo();
    expect(song()).toBe(before);
  });
  it('a second time gives the same, and changes nothing', async () => {
    await work.mix();
    const once = song();
    studio().endGesture();
    await work.mix();
    expect(song()).toBe(once);
    expect(studio().past).toHaveLength(1);
    for (const t of song().tracks) expect(new Set(made(t).map((e) => e.type)).size).toBe(made(t).length);
  });
  it('at 0 % nothing is changed, and half way is in between', async () => {
    const before = song();
    await work.mix();
    const full = named('Guitar').volume;
    work.choose({ amount: 0.5 });
    expect(named('Guitar').volume).toBeCloseTo(Math.sqrt(0.5 * full), 5);
    work.choose({ amount: 0 });
    expect(song()).toEqual(before);
  });
  it('Remove puts everything back but what was changed since', async () => {
    const before = song();
    await work.mix();
    studio().edit('Change volume', (p) => updateTrack(p, named('Guitar').id, { volume: 0.123 }));
    work.takeOut();
    expect(song()).toEqual(updateTrack(before, named('Guitar').id, { volume: 0.123 }));
  });
  it('a moving fader keeps its shape and comes back to the last digit', async () => {
    const points = [{ time: 0, value: 0.31 }, { time: 1, value: 0.62 }, { time: 3, value: 0.155 }];
    change('Guitar', { automation: { [lane.volume]: points } });
    const before = song();
    await work.mix();
    const now = named('Guitar').automation[lane.volume]!;
    const scale = now[0]!.value / 0.31;
    expect(Math.abs(scale - 1)).toBeGreaterThan(0.01);
    now.forEach((pt, i) => expect(pt).toEqual({ time: points[i]!.time, value: expect.closeTo(points[i]!.value * scale, 9) }));
    work.takeOut();
    expect(song()).toEqual(before);
  });
  it('leaves muted tracks and those that were left out alone', async () => {
    change('Keys', { muted: true });
    const before = song();
    work.choose({ out: new Set([named('Guitar').id]) });
    await work.mix();
    expect(named('Keys')).toBe(named('Keys', before));
    expect(named('Guitar')).toEqual(named('Guitar', before));
    expect(made(named('Vocals')).length).toBeGreaterThan(0);
  });
  it('a role chosen by hand counts, and is still there when the song is opened again', async () => {
    await work.mix();
    work.choose({ roles: { [named('Guitar').id]: 'lead' }, style: 'warm' });
    expect(state().plan!.tracks.find((t) => t.id === named('Guitar').id)!.role).toBe('lead');
    const saved = JSON.parse(JSON.stringify(song())) as Project;
    studio().open({ ...saved, id: 'again' });
    expect(state()).toMatchObject({ style: 'warm', amount: 1, roles: { [named('Guitar').id]: 'lead' }, plan: null });
  });
  it('a saved chain or a damaged file doesn\'t confuse it', async () => {
    await work.mix();
    expect(JSON.stringify(toChain(named('Vocals')))).not.toContain('automix');
    const t = named('Vocals');
    const odd = { ...t, effects: t.effects.map((e) => ({ ...e, params: { ...e.params, automix: '{"was":{"volume":1e9}}' } })) };
    expect(apply.withoutMix(odd)).toMatchObject({ volume: t.volume, effects: [] });
    const twice = duplicateTrack(song(), t.id);
    expect(apply.hasMix(apply.removeMix(twice))).toBe(false);
  });
});

describe('tracks that play BandLab\'s sound', () => {
  const render = (more: Partial<Track>) => change('Vocals', { playback: 'exact', exact: { assetId: 'tone', fx: ['own'] }, effects: [{ id: 'own', type: 'gain', bypass: false, params: {} }], ...more });
  it('stay exact, with the effects on top', async () => {
    render({});
    const before = song();
    await work.mix();
    expect(named('Vocals')).toMatchObject({ playback: 'exact', exact: named('Vocals', before).exact });
    expect(made(named('Vocals')).some((e) => !e.bypass)).toBe(true);
    expect(named('Vocals').effects[0]!.id).toBe('own');
    work.takeOut();
    expect(song()).toEqual(before);
  });
  it.each([['a wet/dry mix', { fxMix: 0.5 }], ['effects nobody knows', { exact: { assetId: 'tone' } }]])('stay exact with %s, where only volume and side change', async (_, more) => {
    render(more);
    const before = song();
    await work.mix();
    expect(named('Vocals').playback).toBe('exact');
    expect(named('Vocals').volume).not.toBe(1);
    expect(made(named('Vocals')).every((e) => e.bypass)).toBe(true);
    work.takeOut();
    expect(song()).toEqual(before);
  });
});

describe('the panel', () => {
  it('is offered with two tracks that sound, at the tracks and in the mixer', () => {
    expect(html(ui.heads.TrackHeads)).toContain('AutoMix');
    expect(html(ui.mixer.Mixer)).toContain('AutoMix');
    studio().open({ ...song(), id: 'one', tracks: song().tracks.map((t) => ({ ...t, muted: t.name !== 'Vocals' })) });
    expect(html(ui.heads.TrackHeads)).not.toContain('AutoMix');
  });
  it('says what was changed, and names all of its controls', async () => {
    expect(html(view.AutoMixPanel)).toContain('Listen and mix');
    await work.mix();
    const text = html(view.AutoMixPanel);
    for (const part of ['Amount of AutoMix', 'Mix Guitar', 'What Guitar is', 'Before', 'After', 'Remove AutoMix', ...(state().plan as Plan).tracks.map((t) => t.why.replaceAll('\'', '&#x27;'))]) expect(text).toContain(part);
  });
  it('Cancel stops listening and leaves the song as it was', async () => {
    change('Guitar', { effects: [{ id: 'new', type: 'gain', bypass: false, params: { gain: -7 } }] });
    const before = song();
    const working = work.mix();
    expect(state().working).toBe(0);
    work.cancelMix();
    await working;
    expect(song()).toBe(before);
    expect(state()).toMatchObject({ working: null, plan: null });
  });
  it('Before plays the old mix without an edit, until something changes', async () => {
    const before = song();
    await work.mix();
    const now = song();
    await work.hearBefore();
    expect(state().before).toBe(true);
    expect(ui.session.instead.play(song()).tracks).toEqual(before.tracks);
    expect(song()).toBe(now);
    work.choose({ amount: 0.9 });
    expect(state().before).toBe(false);
    expect(ui.session.instead.play(song())).toBe(song());
  });
});
