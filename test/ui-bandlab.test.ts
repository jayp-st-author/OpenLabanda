/** A BandLab song in the interface: opening it, comparing it, and which mix is heard. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { makeSong } from './fixtures/make-song.ts';
import { measured } from '../src/engine/added.ts';
import { matches } from '../src/engine/match.ts';
import { MIXER, restFits } from '../src/engine/rest.ts';
import { isOn, renderOf, soundSignature } from '../src/model/ops.ts';
import { measuredOf, watchMatches } from '../src/ui/match-watch.ts';
import { isLearning, useRestFailed, useRestProgress, watchRest } from '../src/ui/rest-watch.ts';
import { studio, ui } from './ui-kit.ts';

describe('a song from BandLab', () => {
  it('imports, opens, compares itself with the finished mix and fills the report', async () => {
    const { zip } = await makeSong({ seconds: 4 });
    let reported = 0;
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => { reported++; });
    expect(ui.toast.useToasts.getState().toasts.filter((t) => t.tone === 'error').map((t) => t.text)).toEqual([]);
    expect(reported).toBe(1);
    expect(studio().project.tracks).toHaveLength(24);
    expect(ui.song.useApp.getState()).toMatchObject({ screen: 'studio', busy: null });
    await ui.comparison.compareWithMixdown();
    const { result, error } = ui.comparison.useComparison.getState();
    expect(error).toBe('');
    expect(renderToString(createElement(ui.report.ReportDialog)).replaceAll('&#x27;', '\'')).toContain(ui.comparison.verdict(result!));

    // Measured on a song that was changed, the numbers say so, and are measured again once the changes are undone.
    const p = () => studio().project;
    expect(renderToString(createElement(ui.exportDialog.ExportDialog))).toMatch(/<option value="32" selected="">32-bit float/);
    const { blob, lowered } = await ui.exporting.exportSong(p(), {
      kind: 'wav', bits: 32, range: 'song', kbps: 320, normalise: false, fader: 'post',
    }, new AbortController().signal, () => {});
    expect(lowered).toBe(1);
    const wav = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(await blob.arrayBuffer());
    const mix = await ui.session.audio.load(p().exactMix!.assetId);
    expect([wav.length, wav.numberOfChannels]).toEqual([mix.length, 2]);
    for (const c of [0, 1]) {
      const original = mix.getChannelData(c);
      expect(wav.getChannelData(c).every((v, i) => v === original[i])).toBe(true);
    }
    const title = () => /(With your changes|On its own), our mixer/.exec(renderToString(createElement(ui.report.ReportDialog)))?.[1];
    expect([title(), ui.comparison.uncompared(p())]).toEqual(['On its own', false]);
    ui.comparison.useComparison.setState({ result: null });
    ui.actions.setVolume(p().tracks.find((t) => !t.muted)!.id, 0.1);
    await ui.comparison.compareWithMixdown();
    expect([title(), ui.comparison.uncompared(p())]).toEqual(['With your changes', false]);
    studio().undo();
    expect(ui.comparison.uncompared(p())).toBe(true);
    await ui.comparison.compareWithMixdown();
    expect([title(), ui.comparison.uncompared(p())]).toEqual(['On its own', false]);
  });
  it('never shows the numbers of another version of the song', async () => {
    const { zip } = await makeSong({ seconds: 4 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    const { useComparison, compareWithMixdown, uncompared } = ui.comparison;
    const p = () => studio().project;
    /** The numbers in the report, and whether opening it measures again. */
    const shown = () => {
      const html = renderToString(createElement(ui.report.ReportDialog)).replaceAll('&#x27;', '\'');
      return [/(With your changes|On its own), our mixer/.exec(html)?.[1], html.includes('What a change doesn\'t touch stays'), uncompared(p())];
    };
    const [a, b] = p().tracks.filter((t) => !t.muted);
    ui.actions.setVolume(a!.id, 0.3);
    await compareWithMixdown();
    useComparison.setState({ kept: useComparison.getState().result });
    expect(shown()).toEqual(['With your changes', true, false]);
    // A name can't be heard; another change can, and so can the master fader.
    ui.actions.edit('Rename song', (x) => ({ ...x, name: 'Other' }));
    expect(shown()).toEqual(['With your changes', true, false]);
    ui.actions.setVolume(b!.id, 0.1);
    expect(shown()).toEqual([undefined, false, true]);
    studio().undo();
    expect(shown()).toEqual(['With your changes', true, false]);
    ui.actions.edit('Change master volume', (x) => ({ ...x, masterVolume: x.masterVolume / 2 }));
    expect(shown()).toEqual([undefined, false, true]);

    // A change while it measures: the numbers of the old song never become those of the new one.
    const old = soundSignature(p());
    const comparing = compareWithMixdown();
    ui.actions.setVolume(b!.id, 0.2);
    expect(useComparison.getState().working).toBeNull();
    await comparing;
    expect(shown()).toEqual([undefined, false, true]);
    await compareWithMixdown();
    expect([soundSignature(p()) === old, ...shown()]).toEqual([false, 'With your changes', false, false]);
  });
  it('says that it is still learning BandLab\'s sound, until it has', async () => {
    const { zip } = await makeSong({ seconds: 4 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    const bar = () => renderToString(createElement(ui.top.TopBar, { openFiles: () => {} })).replaceAll('&#x27;', '\'').replaceAll('<!-- -->', '');
    const status = () => /<span class="sr-only" role="status">([^<]*)</.exec(bar())?.[1];
    const line = () => /<p class="bar-learning" aria-hidden="true">(.*?)<\/p>/.exec(bar())?.[1]?.replace(/<[^>]*>/g, '');
    useRestProgress.setState({ percent: 0 });
    expect([status(), line()]).toEqual(['Still learning BandLab\'s sound: changes sound exact in a moment', 'Still learning BandLab\'s sound: changes sound exact in a moment 0 %']);
    // The number moves on, what is read out doesn't.
    useRestProgress.setState({ percent: 42 });
    expect([status(), line()]).toEqual(['Still learning BandLab\'s sound: changes sound exact in a moment', 'Still learning BandLab\'s sound: changes sound exact in a moment 42 %']);
    // The badge doesn't say that our live mix is there to stay.
    expect(ui.mix.about('bandlab', false)).toContain('BandLab\'s sound comes back');
    ui.actions.setVolume(studio().project.tracks.find((t) => !t.muted)!.id, 0.1);
    expect(status()).toBe('Still learning BandLab\'s sound: your changed song settles in a moment');
    expect(ui.mix.about('live', false)).toContain('for a moment');
    // Nothing more is coming when it failed.
    const { id } = studio().project;
    useRestFailed.setState({ [id]: true });
    expect([status(), line()]).toEqual(['', undefined]);
    expect(ui.mix.about('live', false)).not.toContain('for a moment');
    useRestFailed.setState({}, true);
    const stop = watchRest();
    const told: number[] = [];
    const off = useRestProgress.subscribe((s) => told.push(s.percent));
    await expect.poll(() => isLearning(studio().project), { timeout: 15_000 }).toBe(false);
    off();
    stop();
    expect([studio().project.exactMix!.rest === undefined, status(), line()]).toEqual([false, '', undefined]);
    expect(told.length).toBeGreaterThan(3);
    expect(useRestFailed.getState()).toEqual({});
  });
  it('learns each of two songs brought in one after the other, also while their report is open', async () => {
    const stop = watchRest();
    // The report lets go of the finished mix, so that the tracks are heard.
    const close = ui.session.holdTracks();
    for (const name of ['one', 'two']) {
      const { zip } = await makeSong({ seconds: 4 });
      await ui.files.takeFiles([new File([zip], `${name}.zip`)], () => {}, () => {});
      expect(isLearning(studio().project)).toBe(true);
      // Not the number of the song before.
      expect(useRestProgress.getState().percent).toBeLessThan(100);
      await expect.poll(() => isLearning(studio().project)).toBe(false);
      expect(studio().project.exactMix!.rest).toMatchObject({ mixer: MIXER });
    }
    close();
    stop();
  });
  it('learns from the song as it was imported, also when it is changed before or meanwhile, and one undo goes back', async () => {
    const { zip } = await makeSong({ seconds: 2 });
    const { soundFile } = await import('../src/ui/sounds.ts');
    const { measureRest } = await import('../src/import/rest.ts');
    const { dryMixes } = await import('../src/import/finish.ts');
    for (const when of ['before', 'meanwhile']) {
      await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
      const { project } = studio();
      const { audio } = ui.session;
      // Only the first go has the import's own render, which ends a moment later. Both are to make theirs.
      dryMixes.delete(project.exactMix!.untouched!);
      const right = (await measureRest(project, audio.hold(), await audio.load(project.exactMix!.assetId)))!;
      const change = () => {
        const [a, b] = studio().project.tracks.filter((t) => !t.muted);
        ui.actions.setVolume(a!.id, 0.1);
        studio().edit('Delete track', (p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== b!.id) }));
      };
      if (when === 'before') change();
      const stop = watchRest();
      if (when === 'meanwhile') {
        await expect.poll(() => useRestProgress.getState().percent, { interval: 1 }).toBeGreaterThan(0);
        expect(isLearning(studio().project)).toBe(true);
        change();
      }
      await expect.poll(() => isLearning(studio().project), { timeout: 15_000 }).toBe(false);
      stop();
      const changed = studio().project;
      const { rest } = changed.exactMix!;
      expect([when, rest, restFits(changed), changed.tracks.length]).toEqual([when, right.rest, true, project.tracks.length - 1]);
      const [ours, theirs] = await Promise.all([soundFile(rest!.assetId), right.file].map(async (f) => Buffer.from(await (await f)!.arrayBuffer())));
      expect(ours!.equals(theirs!)).toBe(true);
      // The song as it was has it too, and is still BandLab's mix.
      studio().undo();
      studio().undo();
      expect([studio().project.tracks, ui.mix.heardMix(studio().project), restFits(studio().project)]).toEqual([project.tracks, 'bandlab', true]);
    }
  }, 60_000);
  it('gives the same mix from the Library as from the open song, also when it was changed and closed before it was learned', async () => {
    const { zip } = await makeSong({ seconds: 2 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    const { bestQuality, exportClosed, exportSong } = ui.exporting;
    const options = () => ({ kind: 'wav', ...bestQuality(studio().project), range: 'song', normalise: false, fader: 'post' }) as const;
    const signal = new AbortController().signal;
    const same = async (closed: { blob: Blob }, open: { blob: Blob }) => Buffer.from(await closed.blob.arrayBuffer()).equals(Buffer.from(await open.blob.arrayBuffer()));
    const imported = studio().project;
    expect(await same(await exportClosed(imported, 'wav', signal, () => {}), await exportSong(imported, options(), signal, () => {}))).toBe(true);

    const { dryMixes } = await import('../src/import/finish.ts');
    // Only the import's own tab has that render, and a song that was closed doesn't.
    dryMixes.delete(imported.exactMix!.untouched!);
    ui.actions.setVolume(imported.tracks.find((t) => !t.muted)!.id, 0.1);
    const changed = studio().project;
    expect(isLearning(changed)).toBe(true);
    const told: number[] = [];
    const closed = await exportClosed(changed, 'wav', signal, (f) => told.push(f));
    expect([studio().project === changed, isLearning(changed)]).toEqual([true, true]);
    expect([told.toSorted((a, b) => a - b), told.at(-1)]).toEqual([told, 1]);
    const stop = watchRest();
    await expect.poll(() => isLearning(studio().project), { timeout: 15_000 }).toBe(false);
    stop();
    expect(restFits(studio().project)).toBe(true);
    expect(await same(closed, await exportSong(studio().project, options(), signal, () => {}))).toBe(true);
  }, 60_000);
  it('measures how loud our own sound has to be before the Library mixes it, only where it is heard, and gives what the studio gives', async () => {
    const forget = () => { matches.clear(); measured.clear(); localStorage.removeItem('openlab:matches'); };
    const { zip } = await makeSong({ seconds: 2 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    const { bestQuality, exportClosed, exportSong } = ui.exporting;
    const { dryMixes } = await import('../src/import/finish.ts');
    dryMixes.delete(studio().project.exactMix!.untouched!);
    const named = (name: string) => studio().project.tracks.find((t) => t.name === name)!;
    const [guitar, piano, silent] = [named('Rhythm "L"'), named('Grand Piano'), named('Muted idea')];
    expect([guitar.effects.some(isOn), piano.regions.length > 0, silent.muted]).toEqual([true, true, true]);
    studio().edit('Change', (p) => ({
      ...p, tracks: p.tracks.map((t) => (t.id === guitar.id || t.id === silent.id ? { ...t, playback: 'editable' as const }
        : t.id === piano.id ? { ...t, regions: t.regions.map((r) => (r.type === 'midi' ? { ...r, notes: r.notes.map((n) => ({ ...n, pitch: n.pitch + 5 })) } : r)) } : t)),
    }));
    const changed = studio().project;
    const signal = new AbortController().signal;
    forget();
    const told: number[] = [];
    const closed = await exportClosed(changed, 'wav', signal, (f) => told.push(f));
    expect([...matches.keys()].sort()).toEqual([renderOf(guitar), renderOf(piano)].sort());
    expect([...matches.values()].every((m) => m.gains.some((g) => Math.abs(g) > 0.1))).toBe(true);
    expect([told.toSorted((a, b) => a - b), told.at(-1), closed.live, studio().project === changed]).toEqual([told, 1, false, true]);

    forget();
    const stop = [watchRest(), watchMatches()];
    try {
      await expect.poll(() => isLearning(studio().project) || measuredOf(studio().project).waiting, { timeout: 60_000 }).toBe(0);
    } finally { stop.forEach((off) => off()); }
    const open = await exportSong(studio().project, { kind: 'wav', ...bestQuality(changed), range: 'song', normalise: false, fader: 'post' }, signal, () => {});
    expect(Buffer.from(await closed.blob.arrayBuffer()).equals(Buffer.from(await open.blob.arrayBuffer()))).toBe(true);

    // Stopped while it measures, it leaves nothing half done.
    forget();
    const control = new AbortController();
    const { exactMix } = studio().project;
    const cancelled = exportClosed({ ...changed, exactMix }, 'wav', control.signal, (f) => { if (f >= 0.2) control.abort(new Error('Cancelled.')); });
    await expect(cancelled).rejects.toThrow('Cancelled.');
    expect(matches.size).toBe(0);
  }, 120_000);
  it('the report compares only once the first edit is ready', async () => {
    const { zip } = await makeSong({ seconds: 4 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    const { useComparison, compareWithMixdown } = ui.comparison;
    const stop = watchRest();
    let ready: boolean | undefined;
    const texts = new Set<string>();
    const off = useComparison.subscribe((s) => {
      if (s.working) texts.add(s.working.text);
      if (s.working?.text.startsWith('Playing')) ready ??= !isLearning(studio().project);
    });
    expect(isLearning(studio().project)).toBe(true);
    await compareWithMixdown();
    off();
    stop();
    expect(ready).toBe(true);
    expect([...texts].some((t) => t.startsWith('Working out how to keep BandLab\'s sound'))).toBe(true);
    // One go for both numbers, because the rest is there by then.
    const { result, kept, error } = useComparison.getState();
    expect([!!result, !!kept, error]).toEqual([true, true, '']);
  });
  it('learns again, also for a changed song, when our mixer sounds different than when it learned', async () => {
    const { zip } = await makeSong({ seconds: 4 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    const stop = watchRest();
    await expect.poll(() => isLearning(studio().project), { timeout: 15_000 }).toBe(false);
    ui.actions.setVolume(studio().project.tracks.find((t) => !t.muted)!.id, 0.1);
    const now = studio().project;
    const { rest, untouched } = now.exactMix!;
    expect([rest!.mixer, untouched!.tracks.length, isLearning(now)]).toEqual([MIXER, now.tracks.length, false]);
    // As a song from before there were versions: the same but for the number, and with a file of its own.
    const { mixer: _, ...before } = { ...rest!, assetId: 'old' };
    const { [rest!.assetId]: file, ...assets } = now.assets;
    const { keepFile, soundFile } = await import('../src/ui/sounds.ts');
    keepFile('old', (await soundFile(rest!.assetId))!);
    studio().open({ ...now, id: 'older', exactMix: { ...now.exactMix!, rest: before }, assets: { ...assets, old: { ...file!, id: 'old' } } });
    expect(isLearning(studio().project)).toBe(true);
    await expect.poll(() => isLearning(studio().project), { timeout: 15_000 }).toBe(false);
    stop();
    const after = studio().project;
    expect(after.exactMix!.rest).toMatchObject({ mixer: MIXER, gain: expect.closeTo(rest!.gain, 5) });
    expect([restFits(after), 'old' in after.assets, after.exactMix!.rest!.assetId in after.assets, after.tracks]).toEqual([true, false, true, now.tracks]);
    expect(useRestFailed.getState()).toEqual({});
  }, 60_000);
  it('says which mix you hear, and tells you once when it changes', async () => {
    const { zip } = await makeSong({ seconds: 4 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    ui.toast.useToasts.setState({ toasts: [] });
    const stop = ui.mix.watchMix();
    const bar = () => renderToString(createElement(ui.top.TopBar, { openFiles: () => {} })).replaceAll('&#x27;', '\'');
    const told = () => ui.toast.useToasts.getState().toasts.filter((t) => t.text.includes('live mix')).length;
    expect(bar()).toContain('BandLab\'s mix');
    // The finished mix can't contain a note played by hand, so the player switches for as long as it takes.
    const keys = studio().project.tracks.find((t) => t.kind === 'instrument')!;
    ui.session.noteOn(keys.id, 60);
    expect(bar()).toContain('Live mix');
    expect([ui.mix.about('bandlab', true), told()]).toEqual([expect.stringContaining('for now'), 0]);
    ui.session.noteOff(keys.id, 60);
    // Three seconds after the last key, or at once when playback starts.
    await ui.session.player.play(0);
    ui.session.player.stop();
    expect(bar()).toContain('BandLab\'s mix');
    // The import report keeps the tracks ready for comparing; that is not a change of the song.
    const release = ui.session.holdTracks();
    await ui.session.syncPlayer();
    expect([ui.session.useTransportState.getState().heardMix, bar().includes('BandLab\'s mix')]).toEqual([false, true]);
    release();
    await ui.session.syncPlayer();
    ui.actions.edit('Rename song', (p) => ({ ...p, name: 'Other' }));
    expect([ui.mix.heardMix(studio().project), told()]).toEqual(['bandlab', 0]);
    const { id, volume } = studio().project.tracks.find((t) => !t.muted)!;
    ui.actions.setVolume(id, volume * 0.5);
    expect(bar()).toContain('Live mix');
    // Not while BandLab's sound may still come back by itself, only once it is certain that it won't.
    expect(told()).toBe(0);
    useRestFailed.setState({ [studio().project.id]: true });
    expect(told()).toBe(1);
    studio().undo();
    expect(bar()).toContain('BandLab\'s mix');
    ui.toast.useToasts.setState({ toasts: [] });
    ui.actions.setVolume(id, volume * 0.5);
    expect([ui.mix.heardMix(studio().project), told()]).toEqual(['live', 0]);
    stop();
    useRestFailed.setState({}, true);
  });
  it('says nothing of a live mix when the changed song keeps BandLab\'s sound', async () => {
    const { zip } = await makeSong({ seconds: 4 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    ui.toast.useToasts.setState({ toasts: [] });
    // All of them, because a message goes away by itself.
    const said = new Set<string>();
    const stops = [ui.toast.useToasts.subscribe((t) => t.toasts.forEach((x) => said.add(x.text))), ui.mix.watchMix(), watchRest()];
    ui.actions.setVolume(studio().project.tracks.find((t) => !t.muted)!.id, 0.1);
    expect([ui.mix.heardMix(studio().project), isLearning(studio().project)]).toEqual(['live', true]);
    await expect.poll(() => isLearning(studio().project), { timeout: 15_000 }).toBe(false);
    expect(restFits(studio().project)).toBe(true);
    expect([...said]).toEqual([]);
    stops.forEach((stop) => stop());
  });
  it('only calls two mixes the same when nothing that can be heard is left between them', () => {
    const say = (loudnessDifferenceDb: number, correlation: number, residualDb: number, worst = residualDb) => (
      ui.comparison.verdict({ loudnessDifferenceDb, correlation, residualDb, worst: [{ time: 0, residualDb: worst }] }).split(' BandLab')[0]
    );
    expect([say(0, 1, -70), say(0, 0.991, -17.5), say(0, 1, -70, -20), say(0, 0.95, -10), say(-2, 0.99, -14), say(0, 0.5, 0)]).toEqual([
      'the same as', 'very close to', 'very close to', 'close to', 'different from', 'different from',
    ]);
  });
  it('always tells similarity, difference left and the worst second', () => {
    const result = { offsetSeconds: 0, gainDb: 0, correlation: 0.991, residualDb: -17.5, loudnessDifferenceDb: 0, worst: [{ time: 152, residualDb: -7.1 }, { time: 28, residualDb: -7.2 }] };
    const text = ui.report.reportText(studio().project, result);
    for (const part of ['Similarity 99.10 %', 'difference left -17.5 dB', 'worst second 2:32 at -7.1 dB', '0:28: -7.2 dB']) expect(text).toContain(part);
    const kept = { ...result, correlation: 1, residualDb: -82.7, worst: [{ time: 72, residualDb: -42.7 }] };
    const both = ui.report.reportText(studio().project, result, kept);
    expect(both).toContain('What a change doesn\'t touch stays the same as BandLab\'s mix. Similarity 100.00 %, difference left -82.7 dB, worst second 1:12 at -42.7 dB');
    expect(both).toContain('difference left -17.5 dB');
  });
  it('names the tracks whose BandLab files are not what its mix has, as long as they play', () => {
    const p = studio().project;
    const [a, b] = p.tracks;
    const text = (playback: 'exact' | 'editable') => ui.report.unlikeText({
      ...p, tracks: p.tracks.map((t) => ({ ...t, playback, exact: { assetId: 'tone' } })),
      exactMix: { assetId: 'tone', delay: 0, signature: '', masterVolume: 1, rest: { assetId: 'r', gain: 1, mastered: false, tracks: [], unlike: [{ id: a!.id, why: 'other' }, { id: b!.id, why: 'cut' }, { id: 'gone', why: 'cut' }] } },
    });
    expect(text('exact')).toBe(`Our mixer can't come closer to BandLab's mix on some tracks. The sound of '${a!.name}' in that mix isn't the one in BandLab's own file of that track. BandLab's own file of '${b!.name}' has its loudest moments cut off.`);
    expect(text('editable')).toBe('');
    expect(ui.report.unlikeText(p)).toBe('');
  });
  it('stops comparing at once when another song opens', async () => {
    const { zip } = await makeSong({ seconds: 4 });
    await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
    const comparing = ui.comparison.compareWithMixdown();
    await ui.song.newSong();
    await comparing;
    expect(ui.comparison.useComparison.getState()).toMatchObject({ working: null, result: null, error: '' });
  });
  it('keeps what only matters in Editable apart from the real notes, on screen and copied', () => {
    const p = studio().project;
    const [a, b] = p.tracks;
    const notes = [
      { level: 'approximate', trackId: a!.id, text: 'Exact, later.' }, { level: 'missing', trackId: a!.id, text: 'Exact, missing.' },
      { level: 'info', trackId: a!.id, text: 'Exact, info.' }, { level: 'approximate', trackId: b!.id, text: 'Editable, now.' },
      { level: 'approximate', trackId: null, text: 'Whole song.' },
    ] as const;
    const show = (playback: 'exact' | 'editable') => {
      studio().open({
        ...p, tracks: p.tracks.map((t) => (t.id === a!.id ? { ...t, playback, exact: { assetId: 'tone' } } : t)),
        origin: { app: 'bandlab', revisionId: '', importedAt: '', mixdownAssetId: null, notes: [...notes] },
      });
      return [renderToString(createElement(ui.report.ReportDialog)).replaceAll('<!-- -->', ''), ui.report.reportText(studio().project, null)] as const;
    };
    for (const text of show('exact')) {
      const [now, later, ...more] = text.split('If you switch tracks to Editable (1)');
      expect(more).toEqual([]);
      for (const n of notes.slice(1)) expect(now).toContain(n.text);
      expect(now).not.toContain('Exact, later.');
      expect(later).toMatch(/own sound now[^]*Exact, later\./);
      for (const n of notes.slice(1)) expect(later).not.toContain(n.text);
    }
    expect(show('exact')[0]).toMatch(/<details(?![^>]*\bopen\b)[^>]*><summary>If you switch/);
    for (const text of show('editable')) {
      expect(text).toContain('Exact, later.');
      expect(text).not.toContain('If you switch tracks');
    }
  });
  it('leaves the known delay of BandLab\'s file out of the timing', () => {
    const p = studio().project;
    const timing = (offsetSeconds: number, delay: number | null) => {
      const exactMix = delay === null ? null : { assetId: 'tone', delay, signature: '', masterVolume: 1 };
      const result = { offsetSeconds, gainDb: 0, correlation: 1, residualDb: -60, loudnessDifferenceDb: 0, worst: [] };
      return /timing (\S+) ms/.exec(ui.report.reportText({ ...p, exactMix }, result))?.[1];
    };
    expect([timing(-0.001, 0.001), timing(-0.00102, 0.001), timing(0.002, 0.001), timing(-0.001, null), timing(-0.00001, null)])
      .toEqual(['0.0', '0.0', '+3.0', '-1.0', '0.0']);
  });
});
