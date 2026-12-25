/** What AutoMix decides, on made-up tracks and without a browser. */
import { describe, expect, test } from 'vitest';
import { findRoles, measureSound, type MixedTrack, type MixTrack, planMix, type Sound } from '../src/analysis/automix.ts';
import { integratedLufs } from '../src/engine/mastering.ts';
import { bass, both, drums, guitar, voice } from './automix-kit.ts';
import { audio, noise, SR } from './engine-kit.ts';

const S = 8;
const heard = (x: Float32Array<ArrayBuffer>) => measureSound([x, x], SR);
const sounds = { voice: heard(voice(S, 0.03)), guitar: heard(guitar(S, 0.4)), second: heard(guitar(S, 0.35, 1.01)), bass: heard(bass(S, 0.3)), drums: heard(drums(S, 0.5)), kick: heard(drums(S, 0.5)), silence: heard(new Float32Array(S * SR)), hiss: heard(noise(S * SR).map((v) => v * 0.001)) };
const track = (name: string, sound: Sound, more: Partial<MixTrack> = {}): MixTrack => ({ id: name, name, kind: 'audio', instrument: '', sound, gain: 1, most: 2, ...more });
const band = [track('Vocals', sounds.voice), track('Guitar L', sounds.guitar), track('Guitar R', sounds.second), track('Bass', sounds.bass), track('Drums', sounds.drums)];
const of = (tracks: MixTrack[], name: string, style: Parameters<typeof planMix>[1] = 'balanced') => planMix(tracks, style).tracks.find((t) => t.id === name) as MixedTrack;

describe('measuring', () => {
  test.each(['voice', 'guitar', 'bass', 'drums'] as const)('hears %s as loud as the standard says', (name) => {
    const buffer = both({ voice: voice(S, 0.03), guitar: guitar(S, 0.4), bass: bass(S, 0.3), drums: drums(S, 0.5) }[name]);
    expect(Math.abs(sounds[name].loudness - integratedLufs(buffer)!)).toBeLessThan(0.5);
  });
  test('tells wide from narrow', () => {
    expect(sounds.guitar.width).toBe(0);
    const wide = audio(noise(SR, 1), noise(SR, 2));
    expect(measureSound([wide.getChannelData(0), wide.getChannelData(1)], SR).width).toBeGreaterThan(0.9);
  });
});

describe('roles', () => {
  const role = (name: string, more: Partial<MixTrack> = {}) => findRoles([track('Voz principal', sounds.voice), track(name, sounds.guitar, more)])[1];
  test.each([
    ['Coros 2', 'backing'], ['BackingVox', 'backing'], ['Bombo', 'kick'], ['Bajo eléctrico', 'bass'], ['808', 'bass'], ['Caja', 'drums'], ['Batería', 'drums'], ['Guitarra rítmica', 'chords'],
    ['Lead Guitar', 'melody'], ['Cuerdas', 'pads'], ['Riser FX', 'effects'], ['Teclado', 'chords'], ['Bass drum', 'kick'],
  ])('%s is %s', (name, is) => expect(role(name)).toBe(is));
  test('an instrument tells what its name doesn\'t, and a choice by hand wins', () => {
    expect(role('Track 3', { kind: 'instrument', instrument: 'Sub Bass bass' })).toBe('bass');
    expect(role('Track 3', { kind: 'instrument', instrument: 'Warm Pad pad' })).toBe('pads');
    expect(role('Track 3', { kind: 'drums' })).toBe('drums');
    expect(role('Bajo', { role: 'melody' })).toBe('melody');
  });
  test('without names, the sound decides', () => {
    expect(findRoles([track('Audio', sounds.bass), track('Audio 2', sounds.voice), track('Audio 3', sounds.guitar), track('Audio 4', sounds.drums)])).toEqual(['bass', 'lead', 'chords', expect.stringMatching(/drums|kick/)]);
  });
  test('of two voices at once one stands behind', () => {
    expect(findRoles([track('Vocals', sounds.voice), track('Vocals 2', sounds.voice)])).toEqual(['lead', 'backing']);
  });
});

describe('the mix', () => {
  test('a buried voice comes out in front', () => {
    const { tracks } = planMix(band, 'balanced');
    const lead = tracks.find((t) => t.role === 'lead')!;
    expect(sounds.voice.loudness).toBeLessThan(sounds.guitar.loudness - 6);
    for (const t of tracks) if (t !== lead) expect(lead.target).toBeGreaterThan(t.target + 1);
    expect(lead.why).toMatch(/voice is in front/);
  });
  test('two guitars that mask each other go apart, and one makes room', () => {
    const [a, b] = [of(band, 'Guitar L'), of(band, 'Guitar R')];
    expect(a.pan).toBe(-b.pan);
    expect(Math.abs(a.pan)).toBeGreaterThan(0.3);
    const cut = Math.min(a.bell.db, b.bell.db);
    expect(cut).toBeLessThanOrEqual(-2);
    expect(cut).toBeGreaterThanOrEqual(-4);
  });
  test('bass, kick and voice stay in the middle, and only the others lose their lows', () => {
    const tracks = [...band, track('Kick', sounds.kick)];
    for (const name of ['Bass', 'Kick', 'Vocals']) expect(of(tracks, name).pan).toBe(0);
    for (const name of ['Bass', 'Kick']) expect(of(tracks, name).lowCut).toBeLessThan(40);
    expect(of(tracks, 'Guitar L').lowCut).toBe(100);
    expect(of([track('Piano', sounds.guitar), track('Vocals', sounds.voice)], 'Piano').lowCut).toBeLessThanOrEqual(40);
  });
  test('silence, noise and closed faders are left alone', () => {
    const plan = planMix([...band, track('Empty', sounds.silence), track('Hiss', sounds.hiss), track('Keys', sounds.guitar, { gain: 0 }), track('Mine', sounds.guitar, { out: true })], 'balanced');
    expect(plan.kept.map((t) => t.id)).toEqual(['Empty', 'Hiss', 'Keys', 'Mine']);
    expect(JSON.stringify(plan)).not.toMatch(/null,"why|NaN/);
    expect(planMix([track('Empty', sounds.silence)], 'balanced').tracks).toEqual([]);
  });
  test('a track that can\'t get loud enough stays quiet, and the others hardly notice', () => {
    const quiet = heard(guitar(S, 0.008, 1.5));
    expect(quiet.loudness).toBeGreaterThan(-50);
    const two = [track('Vocals', sounds.guitar), track('Drums', sounds.drums)];
    const three = [...two, track('Effects', quiet, { role: 'effects' })];
    const db = (tracks: MixTrack[], name: string) => 20 * Math.log10(of(tracks, name).volume) + (of(tracks, name).comp?.lift ?? 0);
    for (const t of two) expect(Math.abs(db(three, t.id) - db(two, t.id)), t.name).toBeLessThan(1);
    // Also as a voice that everything else should stay behind.
    const hushed = [...two.slice(1), track('Guitar', sounds.guitar)];
    for (const t of hushed) expect(Math.abs(db([...hushed, track('Vocals', quiet)], t.id) - db(hushed, t.id)), t.name).toBeLessThan(3);
    expect(db([...hushed, track('Vocals', quiet)], 'Vocals')).toBeCloseTo(20 * Math.log10(2) + 12, 1);
  });
  test('a quiet track that is left out doesn\'t turn the others down', () => {
    const quiet = track('Mine', heard(guitar(S, 0.008, 1.5)), { out: true });
    planMix([...band, quiet], 'balanced').tracks.forEach((t) => expect(Math.abs(20 * Math.log10(t.volume / of(band, t.id).volume)), t.id).toBeLessThan(3));
  });
  test('the styles differ in what they are named after', () => {
    const gap = (name: string, style: Parameters<typeof planMix>[1]) => of(band, name, style).target - of(band, 'Vocals', style).target;
    expect(gap('Drums', 'voice')).toBeLessThan(gap('Drums', 'balanced'));
    expect(gap('Drums', 'punchy')).toBeGreaterThan(gap('Drums', 'balanced'));
    expect(gap('Guitar L', 'warm')).toBeGreaterThan(gap('Guitar L', 'balanced'));
  });
  test('the faders as they are don\'t matter, so a second time gives the same', () => {
    const levels = (gain: number) => planMix(band.map((t) => ({ ...t, gain })), 'balanced').tracks.map(({ why: _, ...t }) => t);
    expect(levels(0.3)).toEqual(levels(1));
  });
});
