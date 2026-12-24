/** A BandLab song in the interface: opening it, comparing it, and which mix is heard. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { makeSong } from './fixtures/make-song.ts';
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
    expect(told()).toBe(1);
    studio().undo();
    expect(bar()).toContain('BandLab\'s mix');
    ui.toast.useToasts.setState({ toasts: [] });
    ui.actions.setVolume(id, volume * 0.5);
    expect([ui.mix.heardMix(studio().project), told()]).toEqual(['live', 0]);
    stop();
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
