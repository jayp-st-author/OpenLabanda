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
  it('puts the result in words', () => {
    const say = (loudnessDifferenceDb: number, correlation: number) => ui.comparison.verdict({ loudnessDifferenceDb, correlation }).split(' BandLab')[0];
    expect([say(-0.5, 0.98), say(0.6, 0.98), say(0, 0.95), say(-2, 0.99), say(0, 0.5)]).toEqual([
      'Sounds the same as', 'Sounds close to', 'Sounds close to', 'Sounds different from', 'Sounds different from',
    ]);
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
