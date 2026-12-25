/** The part of the import report about our own sound of each track. */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, expect, it } from 'vitest';
import { matches } from '../src/engine/match.ts';
import { updateTrack } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { useMeasured } from '../src/ui/match-watch.ts';
import { studio, ui } from './ui-kit.ts';

const NAMES = ['Lead', 'Bass', 'Pads', 'Choir', 'Bells', 'Plain'];
/** All but the last one have an effect. */
function openSong(): Project {
  const p = studio().project;
  const [first] = p.tracks;
  const tracks = NAMES.map((name) => ({
    ...first!, id: name, name, playback: name === 'Plain' ? 'editable' as const : 'exact' as const, exact: { assetId: `render-${name}` },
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
  expect([html().includes('Measured 2 of 5 tracks'), html().includes('2 tracks are close'), html().includes('Couldn\'t be measured: Pads'), told]).toEqual([true, true, true, 1]);
  off();
  // Without anything of ours in the song there is nothing to say.
  studio().open({ ...studio().project, exactMix: null });
  expect(html() + copied()).not.toContain('own instruments and effects');
});

it('warns at the switch to Editable of a track that is far off', () => {
  openSong();
  /** The explanations of both choices, as given to their tooltips. */
  const tips = (name: string) => {
    const track = studio().project.tracks.find((t) => t.name === name)!;
    let found: string[] = [];
    const Probe = () => {
      const { children } = (ui.heads.PlaybackSwitch({ track }) as { props: { children: { props: { text: string } }[] } }).props;
      found = children.map((c) => c.props.text);
      return null;
    };
    renderToString(createElement(Probe));
    return found;
  };
  const before = tips('Bass')[1];
  matches.set('render-Bass', { instrument: null, gains: [], left: { loud: 5, tone: 5 } });
  studio().edit('Know', (p) => updateTrack(p, 'Bass', (t) => ({ ...t, exact: { ...t.exact!, fx: t.effects.map((e) => e.id) } })));
  expect([before, tips('Bass')[1]]).toEqual([
    'All of your clips with OpenLabanda.Studio\'s effects',
    'All of your clips with OpenLabanda.Studio\'s effects. Our version of this track is far off from BandLab\'s',
  ]);
  expect(tips('Lead')[1]).toBe(before);
});
