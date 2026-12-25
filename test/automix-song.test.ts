/** AutoMix in the song: undo, remove, faders that move, tracks that play BandLab's sound, saving, and the panel. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Plan } from '../src/analysis/automix.ts';
import { duplicateTrack, fingerprint, newMidiRegion, updateTrack } from '../src/model/ops.ts';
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

describe('settings from a damaged file', () => {
  const good = { style: 'warm', amount: 0.5, was: { volume: 0.4, pan: 0 }, set: { volume: 1, pan: 0 } };
  const now = (memo: unknown, more: Partial<Track> = {}): Track => ({ ...named('Guitar'), volume: 1, pan: 0, effects: [{ id: 'x', type: 'cuts-and-bell-eq', bypass: false, params: { automix: JSON.stringify(memo) } }], ...more });
  const points = [{ time: 0, value: 0.5 }, { time: 1, value: 1 }];
  it('is read when it is whole', () => expect(apply.withoutMix(now(good))).toMatchObject({ volume: 0.4, effects: [] }));
  it.each<[string, unknown]>([
    ['nothing', null], ['a style every object has', { ...good, style: 'toString' }], ['another', { ...good, style: '__proto__' }], ['a role every object has', { ...good, role: 'constructor' }],
    ['no volume', { ...good, was: { volume: null, pan: 0 } }], ['a text as volume', { ...good, was: { volume: '0.4', pan: 0 } }], ['no side', { ...good, was: { volume: 0.4, pan: null } }],
    ['no amount', { ...good, amount: null }], ['a list as amount', { ...good, amount: [0.5] }], ['texts as points', { ...good, was: { ...good.was, points: ['1', null] }, set: { ...good.set, scale: 1 } }],
    ['a text as scale', { ...good, set: { ...good.set, scale: '2' } }], ['no scale', { ...good, set: { ...good.set, scale: null } }],
  ])('counts for nothing with %s', (_, memo) => {
    const t = now(memo, { automation: { [lane.volume]: points } });
    expect(apply.withoutMix(t)).toMatchObject({ volume: 1, pan: 0, effects: [], automation: { [lane.volume]: points } });
    expect(apply.mixOf({ ...song(), tracks: [t] })).toBeNull();
  });
  it('a track with the name of something every object has gets no role from it', async () => {
    studio().open({ ...song(), id: 'odd', tracks: song().tracks.map((t) => (t.name === 'Guitar' ? { ...t, id: 'constructor' } : t)) });
    await work.mix();
    expect(state().plan!.tracks.find((t) => t.id === 'constructor')!.role).toBe('chords');
    for (const t of song().tracks) expect([t.volume, t.pan].every(Number.isFinite), t.name).toBe(true);
  });
});

describe('what changed since the mix', () => {
  const lanes = () => named('Guitar').automation[lane.volume]!;
  const draw = (points: { time: number; value: number }[]) => {
    studio().endGesture();
    studio().edit('Draw', (p) => updateTrack(p, named('Guitar').id, (t) => ({ ...t, automation: { ...t.automation, [lane.volume]: points } })));
  };
  it.each([3, 2500])('Remove keeps points that were drawn, and brings back the others (%i of them)', async (count) => {
    const points = Array.from({ length: count }, (_, i) => ({ time: (3 * i) / count, value: 0.3 + 0.2 * Math.sin(i) }));
    change('Guitar', { automation: { [lane.volume]: points } });
    await work.mix();
    expect(lanes()[0]!.value).not.toBeCloseTo(0.3, 3);
    const mixed = song();
    // As it comes back from a file.
    const back = apply.removeMix(JSON.parse(JSON.stringify(mixed)) as Project);
    named('Guitar', back).automation[lane.volume]!.forEach((pt, i) => { if (Math.abs(pt.value - points[i]!.value) > 1e-9) throw new Error(`Point ${i} is ${pt.value}`); });
    const drawn = lanes().map((pt, i) => (i === 1 ? { ...pt, value: 0.77 } : pt));
    draw(drawn);
    work.takeOut();
    expect(lanes()).toEqual(drawn);
  });
  it('a track that is muted now doesn\'t decide what an opened song shows', async () => {
    await work.mix();
    const { id } = named('Vocals');
    studio().edit('Mute', (p) => updateTrack(p, id, { muted: true }));
    const before = named('Vocals');
    work.choose({ style: 'punchy', amount: 0.6 });
    expect(named('Vocals')).toMatchObject({ volume: before.volume, pan: before.pan });
    expect(apply.mixOf(song())).toMatchObject({ style: 'punchy', amount: 0.6 });
    work.takeOut();
    expect(named('Vocals')).toMatchObject({ volume: 1, effects: [] });
  });
});

describe('frozen tracks', () => {
  const freeze = async () => { await (await import('../src/ui/freeze.ts')).freezeTrack(named('Guitar').id); expect(named('Guitar').playback).toBe('exact'); };
  const same = (exact: Track['exact']) => {
    expect(named('Guitar')).toMatchObject({ playback: 'exact', exact: { assetId: exact!.assetId } });
    expect(song().assets).toHaveProperty(exact!.assetId);
    // Or sharing the song would unfreeze it.
    expect(named('Guitar').exact!.of).toBe(fingerprint(song(), named('Guitar')));
  };
  it('stay frozen, and only their volume and side change', async () => {
    await freeze();
    const before = song();
    const { exact, volume } = named('Guitar');
    await work.mix();
    same(exact);
    expect(named('Guitar').volume).not.toBe(volume);
    expect(made(named('Guitar')).every((e) => e.bypass)).toBe(true);
    work.takeOut();
    expect(song()).toEqual(before);
  });
  it('that were mixed before can be mixed, compared and removed without their clips', async () => {
    const { volume, pan } = named('Guitar');
    await work.mix();
    await freeze();
    const { exact } = named('Guitar');
    const saved = JSON.parse(JSON.stringify(song())) as Project;
    studio().open({ ...saved, id: 'reopened' });
    await ui.session.syncPlayer();
    // After a reload only what is played is loaded.
    (ui.session.audio as unknown as { loaded: Map<string, unknown> }).loaded.delete('low');
    await work.mix();
    work.choose({ style: 'punchy' });
    expect(state()).toMatchObject({ working: null, style: 'punchy' });
    expect(apply.mixOf(song())!.style).toBe('punchy');
    same(exact);
    expect(new Set(named('Guitar').effects.map((e) => e.id)).size).toBe(named('Guitar').effects.length);
    await work.hearBefore();
    expect(state().before).toBe(true);
    expect(ui.toast.useToasts.getState().toasts.filter((t) => t.tone === 'error')).toEqual([]);
    work.takeOut();
    same(exact);
    expect(named('Guitar')).toMatchObject({ volume, pan });
    expect(apply.hasMix(song())).toBe(false);
    // Once it is unfrozen, the effects that were in its sound can go too.
    const { unfreezeTrack } = await import('../src/ui/freeze.ts');
    unfreezeTrack(named('Guitar').id);
    expect(apply.hasMix(song())).toBe(true);
    work.takeOut();
    expect(named('Guitar').effects).toEqual([]);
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
    expect(html(view.AutoMixRow)).toContain('AutoMix');
    expect(html(ui.mixer.Mixer)).toContain('AutoMix');
    studio().open({ ...song(), id: 'one', tracks: song().tracks.map((t) => ({ ...t, muted: t.name !== 'Vocals' })) });
    expect(html(view.AutoMixRow)).not.toContain('AutoMix');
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
  it('After stops working on the comparison, and pressing Before again doesn\'t begin it twice', async () => {
    await work.mix();
    const first = work.hearBefore();
    expect(state().matching).toBe(true);
    let over = false;
    await work.hearBefore().then(() => { over = true; });
    expect(over && state().matching).toBe(true);
    work.hearAfter();
    expect(state()).toMatchObject({ matching: false, before: false });
    await first;
    expect(state()).toMatchObject({ matching: false, before: false, equal: null });
    expect(ui.toast.useToasts.getState().toasts.filter((t) => t.tone === 'error')).toEqual([]);
    await work.hearBefore();
    expect(state()).toMatchObject({ matching: false, before: true, equal: true });
    expect(html(view.AutoMixPanel)).toContain('Both are equally loud');
  });
  it('compares where a soloed track sounds, and claims nothing when it can\'t tell', async () => {
    change('Guitar', { solo: true, regions: named('Guitar').regions.map((r) => ({ ...r, start: 20 })) });
    // Nobody has listened yet, so it doesn't know where to look, and finds the silence at the beginning.
    expect((await work.asLoud(song(), song(), ui.session.audio.hold())).equal).toBe(false);
    await work.mix();
    expect(html(view.AutoMixPanel)).not.toContain('equally loud');
    await work.hearBefore();
    expect(state().equal).toBe(true);
  });
  it('one track that fails stops the others, and little memory means one at a time', async () => {
    const long = { ...newMidiRegion(0, 40, [{ start: 0, duration: 39, pitch: 50, velocity: 0.7 }]) };
    change('Keys', { regions: [long] });
    const held = ui.session.audio.hold();
    const asked = new Set<string>();
    const sounds = { ...held, get: () => undefined, clip: (id: string) => { asked.add(id); return undefined; } };
    let told = 0;
    const listen = () => work.listen(song(), sounds, new AbortController().signal, () => { told++; });
    await expect(listen()).rejects.toThrow('isn\'t loaded');
    const then = told;
    await new Promise((r) => { setTimeout(r, 2500); });
    expect(told).toBe(then);
    // The second track was begun beside the first one.
    expect(asked).toContain('low');
    asked.clear();
    Object.defineProperty(navigator, 'deviceMemory', { value: 0.01, configurable: true });
    try {
      await expect(listen()).rejects.toThrow('isn\'t loaded');
      expect([...asked]).toEqual(['tone']);
    } finally { delete (navigator as { deviceMemory?: number }).deviceMemory; }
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
