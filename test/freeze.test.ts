/** Freezing tracks: the sound stays, nothing is lost, and a frozen sound never plays for something else. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as ops from '../src/model/ops.ts';
import { lane, type Project, type Track } from '../src/model/types.ts';
import { encodeWav } from '../src/export/wav.ts';
import { validateProject } from '../src/storage/validate.ts';
import { transposeSong } from '../src/ui/transpose.ts';
import type { MenuItem } from '../src/ui/controls.tsx';
import { studio, tone, ui } from './ui-kit.ts';

type Item = Extract<MenuItem, { label: string }>;
let freeze: typeof import('../src/ui/freeze.ts');
let sheet: typeof import('../src/ui/phone/TrackSheet.tsx');
beforeAll(async () => { [freeze, sheet] = [await import('../src/ui/freeze.ts'), await import('../src/ui/phone/TrackSheet.tsx')]; });

const song = () => studio().project;
const named = (name: string, p = song()) => p.tracks.find((t) => t.name === name)!;
const told = () => ui.toast.useToasts.getState().toasts.map((t) => t.text);
const item = (t: Track) => ui.heads.trackMenu(t).find((i): i is Item => i !== 'line' && 'label' in i && /reeze$/.test(i.label))!;
const effect = (type: string) => ({ id: type, type, bypass: false, params: {} });

/** Keys with an effect and moving faders. What they sound like is in freeze-sound.test.ts. */
beforeEach(() => {
  const p = song();
  studio().open({
    ...p, key: 'C', buses: [{ id: 'b', name: 'Room', returnLevel: 0.8, effects: [] }],
    tracks: p.tracks.map((t) => (t.name !== 'Keys' ? t : {
      ...t, pan: 0.3, sends: [{ busId: 'b', level: 0.5 }], effects: [effect('gain')],
      automation: {
        [lane.volume]: [{ time: 0, value: 0.2 }, { time: 1.5, value: 1.4 }], [lane.send('b')]: [{ time: 0, value: 1 }, { time: 1, value: 0.2 }],
        [lane.fxMix]: [{ time: 0, value: 1 }, { time: 1, value: 0.5 }],
      },
    })),
  });
});

describe('what unfreezes a track', () => {
  const frozen = async () => { await freeze.freezeTrack(named('Keys').id); return { p: song(), id: named('Keys').id, sound: named('Keys').exact!.assetId }; };
  it('is any change to what it was made from, which also lets go of the sound', async () => {
    const { p, id, sound } = await frozen();
    const region = named('Keys').regions[0]!.id;
    const edits: Record<string, Project> = {
      move: ops.moveRegions(p, new Set([region]), 1), effect: ops.updateEffect(p, id, 'gain', { bypass: true }), automation: ops.setAutomation(p, id, 'fxMix', []),
      tempo: ops.setTempo(p, 90), transpose: transposeSong(p, 2, 'D'),
    };
    for (const [name, q] of Object.entries(edits)) {
      expect(named('Keys', q), name).toMatchObject({ playback: 'editable', exact: null });
      expect(q.assets, name).not.toHaveProperty(sound);
      expect(() => validateProject(q), name).not.toThrow();
    }
    const notes = (q: Project) => named('Keys', q).regions.flatMap((r) => (r.type === 'midi' ? r.notes.map((n) => n.pitch) : []));
    expect(notes(edits.transpose!)).toEqual(notes(p).map((n) => n + 2));
    expect(named('Keys', edits.transpose!).kind).toBe('instrument');
  });
  it('is not the mixer, a name, or an edit that changes nothing', async () => {
    const { p, id } = await frozen();
    const same = [
      ops.updateTrack(p, id, { volume: 0.1, pan: 0, muted: true, solo: true, name: 'Keys', sends: [] }), ops.setAutomation(p, id, lane.volume, []), ops.setAutomation(p, id, lane.send('b'), []),
      ops.editTrack(p, id, (t) => t), ops.moveRegions(p, new Set(named('Vocals').regions.map((r) => r.id)), 1),
    ];
    for (const q of same) expect(named('Keys', q)).toMatchObject({ playback: 'exact', exact: named('Keys').exact });
  });
  it('leaves the sound to a copy of the track', async () => {
    const { p, id, sound } = await frozen();
    const both = ops.duplicateTrack(p, id);
    const one = ops.thaw(both, (t) => t.id === id);
    expect(one.assets).toHaveProperty(sound);
    expect(ops.thaw(one).assets).not.toHaveProperty(sound);
  });
  it('is a file dropped on it', async () => {
    const { id } = named('Guitar');
    studio().edit('x', (p) => ops.addRegion(p, id, ops.newAudioRegion('tone', 0, 1, 'x')));
    await freeze.freezeTrack(id);
    ui.song.useApp.setState({ screen: 'studio' });
    await ui.files.takeFiles([new File([encodeWav(tone(1, 0.5), 16)], 'New.wav')], () => {}, () => {}, { trackId: id, time: 3 });
    ui.song.useApp.setState({ screen: 'start' });
    expect(named('Guitar')).toMatchObject({ playback: 'editable', exact: null, regions: [{ name: 'x' }, { name: 'New' }] });
  });
  it('is said, with a way back', async () => {
    const stop = ui.exact.watchExact();
    const { p } = await frozen();
    ui.actions.changeTempo(90);
    // The clips of the other tracks are recordings.
    expect(told()).toEqual(['Keys was unfrozen, because you changed it.', 'Your recordings kept their speed.']);
    const { actions } = ui.toast.useToasts.getState().toasts[0]!;
    expect(actions!.map((a) => a.label)).toEqual(['Undo']);
    actions![0]!.run();
    expect(song()).toBe(p);
    ui.toast.useToasts.setState({ toasts: [] });
    studio().edit('Transpose song', (x) => transposeSong(x, 2, 'D'));
    expect(told()).toEqual(['Keys was unfrozen, because you changed it.']);
    studio().undo();
    ui.toast.useToasts.setState({ toasts: [] });
    freeze.unfreezeTrack(named('Keys').id);
    expect(told()).toEqual([]);
    stop();
  });
});

describe('while it is being frozen', () => {
  const started = () => { const job = freeze.freezeTrack(named('Keys').id); return { job, toast: ui.toast.useToasts.getState().toasts.at(-1)! }; };
  it('can be cancelled', async () => {
    const before = song();
    const { job, toast } = started();
    expect(toast).toMatchObject({ text: 'Freezing Keys', progress: expect.any(Function), actions: [{ label: 'Cancel' }] });
    toast.actions![0]!.run();
    await job;
    expect(song()).toBe(before);
    expect(told()).toEqual([]);
    // And then again.
    await freeze.freezeTrack(named('Keys').id);
    expect(ops.isFrozen(named('Keys'))).toBe(true);
    expect(named('Keys').exact!.of).toBe(ops.fingerprint(before, named('Keys', before)));
  });
  it.each<[string, () => void]>([
    ['edited', () => studio().edit('Edit', (p) => ops.removeEffect(p, named('Keys').id, 'gain'))],
    ['in another tempo', () => studio().edit('Edit', (p) => ops.setTempo(p, 90))],
    ['deleted', () => studio().edit('Edit', (p) => ops.removeTracks(p, new Set([named('Keys').id])))],
    ['closed', () => studio().open(ops.newProject('Other'))],
  ])('is left alone when it was %s meanwhile', async (_, change) => {
    const { job } = started();
    change();
    const after = song();
    await job;
    expect(song()).toBe(after);
    expect(told().at(-1)).toBe('Keys changed while it was being frozen, so it stays as it is. Try it again.');
  });
  it('may have its fader moved, and another track waits', async () => {
    const { id } = named('Keys');
    const { job } = started();
    ui.actions.setPan(id, -0.5);
    await freeze.freezeTrack(named('Vocals').id);
    expect(told()).toContain('Another track is being frozen. Freeze this one when that is done.');
    await job;
    expect(named('Keys')).toMatchObject({ playback: 'exact', pan: -0.5 });
    expect(named('Vocals').playback).toBe('editable');
  });
});

describe('the interface', () => {
  const html = (element: Parameters<typeof renderToString>[0]) => renderToString(element).replaceAll('<!-- -->', '');
  it('offers it in the menu, and says when there is no need', async () => {
    expect(item(named('Keys'))).toMatchObject({ label: 'Freeze', about: 'Saves computing power', disabled: false });
    expect(item(named('Guitar'))).toMatchObject({ label: 'Freeze', disabled: true });
    expect(item({ ...named('Vocals'), playback: 'exact', exact: { assetId: 'own' } })).toMatchObject({ label: 'Freeze', disabled: true, about: expect.stringContaining('Not needed') });
    item(named('Keys')).run();
    await expect.poll(() => ops.isFrozen(named('Keys')), { timeout: 10_000 }).toBe(true);
    expect(item(named('Keys')).label).toBe('Unfreeze');
    item(named('Keys')).run();
    expect(named('Keys').playback).toBe('editable');
  });
  it('shows a button in the head and on a phone instead of Exact and Editable', async () => {
    const { id } = named('Vocals');
    studio().edit('x', (p) => ops.updateTrack({ ...p, assets: { ...p.assets, own: { ...p.assets.tone!, id: 'own' } } }, id, { exact: { assetId: 'own' } }));
    studio().selectTrack(id);
    const screens = () => [html(createElement(ui.heads.TrackHeads)), html(createElement(sheet.TrackSheet))];
    for (const text of screens()) { expect(text).toContain('How Vocals plays'); expect(text).not.toContain('Unfreeze'); }
    await freeze.freezeTrack(id);
    for (const text of screens()) { expect(text).toContain('aria-label="Unfreeze Vocals"'); expect(text).not.toContain('How Vocals plays'); }
  });
});

it('projects with and without frozen tracks are valid, and a lost original isn\'t', async () => {
  const p = song();
  expect(() => validateProject(structuredClone(p))).not.toThrow();
  const having = (exact: unknown) => structuredClone({ ...p, tracks: p.tracks.map((t, i) => (i ? t : { ...t, playback: 'exact', exact })) });
  for (const exact of [{ assetId: 'tone' }, { assetId: 'tone', before: null }, { assetId: 'tone', before: 'tone', of: 'x' }]) expect(validateProject(having(exact)).tracks[0]!.exact).toEqual(exact);
  for (const before of [5, 'gone']) expect(() => validateProject(having({ assetId: 'tone', before }))).toThrow('tracks[0].exact.before');
  expect(() => validateProject(having({ assetId: 'tone', before: null, of: 5 }))).toThrow('tracks[0].exact.of');
});
