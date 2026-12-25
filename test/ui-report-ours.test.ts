/** The part of the import report about our own sound of each track. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, expect, it } from 'vitest';
import { matches } from '../src/engine/match.ts';
import { newMidiRegion, updateTrack } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { useMeasured } from '../src/ui/match-watch.ts';
import { studio, ui } from './ui-kit.ts';

const NAMES = ['Lead', 'Bass', 'Pads', 'Choir', 'Bells', 'Plain'];
/** All but the last one have an effect. */
function openSong(): Project {
  const p = studio().project;
  const [first] = p.tracks;
  const tracks = NAMES.map((name) => ({
    ...first!, id: name, name, playback: name === 'Plain' ? 'editable' as const : 'exact' as const, exact: { assetId: `render-${name}`, fx: name === 'Plain' ? [] : [`fx-${name}`] },
    effects: name === 'Plain' ? [] : [{ id: `fx-${name}`, type: 'equalizer', bypass: false, params: {} }],
  }));
  const untouched = { ...p, tracks };
  studio().open({ ...untouched, exactMix: { assetId: 'tone', delay: 0, signature: '', masterVolume: 1, untouched, rest: null } });
  return studio().project;
}
const know = (name: string, loud: number, tone: number) => matches.set(`render-${name}`, { instrument: null, gains: [], left: { loud, tone } });
const html = () => renderToString(createElement(ui.report.ReportDialog)).replaceAll('<!-- -->', '').replaceAll('&#x27;', '\'');
const copied = () => ui.report.reportText(studio().project, null);
beforeEach(() => {
  matches.clear();
  useMeasured.setState({ failed: new Set() });
});

it('lists the tracks, the one furthest off first, and folds the close ones', () => {
  openSong();
  know('Lead', 1.4, 2.6);
  know('Bass', 5.25, 9.1);
  know('Pads', 0.5, 1);
  know('Choir', 4, 3.5);
  matches.set('render-Bells', { instrument: null, gains: [], left: null });
  expect(copied()).toContain([
    'Your tracks on OpenLabanda.Studio\'s own instruments and effects',
    'These tracks play BandLab\'s own sound now, so this only matters for tracks you switch to Editable and for new notes.',
    '- Bass: far off. 5.3 dB louder or softer, 9.1 dB in tone, on average',
    '- Choir: far off. 4.0 dB louder or softer, 3.5 dB in tone, on average',
    '- Lead: a little different. 1.4 dB louder or softer, 2.6 dB in tone, on average',
    '- 1 track is close',
    '- Couldn\'t be measured: Bells',
  ].join('\n'));
  const shown = html();
  const places = ['Bass: far off.', 'Choir: far off.', 'Lead: a little different.', '1 track is close', 'Couldn\'t be measured: Bells'].map((text) => shown.indexOf(text));
  expect(places.every((at, i) => at > (places[i - 1] ?? 0))).toBe(true);
  // The recording without effects sounds the same, so it isn't mentioned.
  for (const text of [shown, copied()]) expect(text).not.toMatch(/Plain|Measured \d/);
  // One that is set to Editable is heard already.
  studio().edit('Play Editable', (p) => updateTrack(p, 'Bass', { playback: 'editable' }));
  expect(copied()).toContain('Tracks set to Exact play BandLab\'s own sound, so this only matters for tracks set to Editable and for new notes.');
});

it('says how many tracks have been measured so far', () => {
  openSong();
  let told = 0;
  const off = useMeasured.subscribe(() => told++);
  expect(html()).toContain('Measured 0 of 5 tracks');
  know('Lead', 1, 1);
  know('Bass', 1, 1);
  useMeasured.setState({ failed: new Set(['render-Pads']) });
  expect([html().includes('Measured 3 of 5 tracks'), html().includes('aria-valuenow="60"'), html().includes('2 tracks are close'), html().includes('Couldn\'t be measured: Pads'), told]).toEqual([true, true, true, true, 1]);
  off();
  // Without anything of ours in the song there is nothing to say.
  studio().open({ ...studio().project, exactMix: null });
  expect(html() + copied()).not.toContain('own instruments and effects');
});

it('leaves out tracks that have other effects or another instrument now', () => {
  openSong();
  for (const name of ['Lead', 'Bass']) know(name, 5, 5);
  expect(html()).toContain('Measured 2 of 5 tracks');
  // One that was measured, and one that wasn't yet.
  for (const name of ['Bass', 'Pads']) studio().edit('Other effects', (p) => updateTrack(p, name, { effects: [] }));
  expect([html().includes('Measured 1 of 3 tracks'), html().includes('Lead: far off'), html().includes('Bass: ')]).toEqual([true, true, false]);
  studio().undo();
  studio().undo();
  expect([html().includes('Measured 2 of 5 tracks'), html().includes('Bass: far off')]).toEqual([true, true]);

  const p = openSong();
  const keys = { ...p.tracks[0]!, kind: 'instrument' as const, instrument: { id: 'bass', params: {} }, regions: [newMidiRegion(0, 1, [])] };
  const untouched = { ...p, tracks: [keys] };
  studio().open({ ...untouched, exactMix: { ...p.exactMix!, untouched } });
  matches.set('render-Lead', { instrument: 'bass', gains: [], left: { loud: 5, tone: 5 } });
  expect(html()).toContain('Lead: far off');
  studio().edit('Another instrument', (now) => updateTrack(now, 'Lead', { instrument: { id: 'piano', params: {} } }));
  expect(html()).not.toContain('own instruments and effects');
});

it('warns at the switch to Editable of a track that is far off, also without a mouse', async () => {
  const { TrackSheet } = await import('../src/ui/phone/TrackSheet.tsx');
  openSong();
  /** What the button for Editable is described by. */
  const about = (name: string) => {
    const track = studio().project.tracks.find((t) => t.name === name)!;
    const shown = renderToString(createElement(ui.heads.PlaybackSwitch, { track })).replaceAll('&#x27;', '\'');
    const id = /aria-describedby="([^"]+)"[^>]*>Editable</.exec(shown)![1]!;
    return shown.split(`id="${id}" hidden="">`)[1]!.split('<')[0];
  };
  const sheet = (name: string) => {
    studio().selectTrack(name);
    return renderToString(createElement(TrackSheet)).replaceAll('<!-- -->', '').replaceAll('&#x27;', '\'');
  };
  const FAR = 'Our version of this track is far off from BandLab\'s';
  const before = about('Bass');
  expect([before, sheet('Bass').includes(`>${FAR}.</p>`)]).toEqual(['All of your clips with OpenLabanda.Studio\'s effects', false]);
  know('Bass', 5, 5);
  expect([about('Bass'), sheet('Bass').includes(`>${FAR}.</p>`)]).toEqual([`${before}. ${FAR}`, true]);
  expect([about('Lead'), sheet('Lead').includes(FAR)]).toEqual([before, false]);
});
