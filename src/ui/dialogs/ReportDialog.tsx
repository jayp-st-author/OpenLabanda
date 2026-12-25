/** The import report: how close the song is, listening to both, and what could not be carried over. */
import { useEffect, useRef } from 'react';
import type { Comparison } from '../../engine/compare.ts';
import { closeness } from '../../engine/match.ts';
import type { Id, ImportNote, Project, UnlikeTrack } from '../../model/types.ts';
import { thawed } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { abPlay, abPosition, abStop, abSwitch, compareWithMixdown, isCurrent, stopComparing, uncompared, useComparison, verdict } from '../comparison.ts';
import { run } from '../actions.ts';
import { Button, Dialog, Progress } from '../controls.tsx';
import { formatTime, plural, signed } from '../format.ts';
import { Icon } from '../icons.tsx';
import { heardMix } from '../live-mix.tsx';
import { type Measured, measuredOf, useMeasured } from '../match-watch.ts';
import { useRestFailed } from '../rest-watch.ts';
import { holdTracks, onFrame, toast } from '../session.ts';
import { closeDialog } from './ask.tsx';

const LEVELS = { missing: 'Missing', approximate: 'Approximate', info: 'Good to know' } as const;

/** `later` holds what can't be heard yet: a track in Exact plays BandLab's own recording. */
function groupNotes(p: Project): { groups: { name: string; notes: ImportNote[] }[]; later: ImportNote[] } {
  const exact = new Set<Id | null>(p.tracks.filter((t) => thawed(t).playback === 'exact').map((t) => t.id));
  const isLater = (n: ImportNote) => n.level === 'approximate' && exact.has(n.trackId);
  const all = p.origin?.notes ?? [];
  const notes = all.filter((n) => !isLater(n));
  const groups = [{ name: 'The song', notes: notes.filter((n) => !p.tracks.some((t) => t.id === n.trackId)) }];
  for (const t of p.tracks) groups.push({ name: t.name, notes: notes.filter((n) => n.trackId === t.id) });
  return { groups: groups.filter((g) => g.notes.length), later: all.filter(isLater) };
}
const laterTitle = (later: ImportNote[]) => `If you switch tracks to Editable (${later.length})`;
const LATER = 'These tracks play BandLab\'s own sound now. When OpenLabanda.Studio\'s instruments and effects take over, these things can sound different.';

const OURS = 'Your tracks on OpenLabanda.Studio\'s own instruments and effects';
/** Why it may not matter, how far measuring is, each track that isn't close, and the others together. */
function oursText({ all, waiting, editable, known, unknown }: Measured) {
  const levels = known.map((k) => ({ ...k, level: closeness(k.left) }));
  const close = levels.filter((k) => k.level === 'close').length;
  // Those that couldn't be measured are done as well.
  const done = all - waiting;
  return {
    done,
    about: editable
      ? 'Tracks set to Exact play BandLab\'s own sound, so this only matters for tracks set to Editable and for new notes.'
      : 'These tracks play BandLab\'s own sound now, so this only matters for tracks you switch to Editable and for new notes.',
    progress: waiting ? `Measured ${done} of ${plural(all, 'track')}` : '',
    tracks: levels.filter((k) => k.level !== 'close').map(({ name, level, left }) => ({
      far: level === 'far', title: `${name}: ${level === 'far' ? 'far off' : 'a little different'}.`,
      text: `${left.loud.toFixed(1)} dB louder or softer, ${left.tone.toFixed(1)} dB in tone, on average`,
    })),
    close: close ? `${plural(close, 'track')} ${close === 1 ? 'is' : 'are'} close` : '',
    unknown: unknown.length ? `Couldn't be measured: ${unknown.join(', ')}` : '',
  };
}

const worstOf = (c: Comparison) => c.worst.slice(0, 5);

const MEANING = 'Difference left is what remains when one mix is taken away from the other, against the loudness of the song. Below -60 dB nobody hears it. BandLab compresses its finished mix, which alone leaves about -20 dB.';
const numbersOf = (p: Project, c: Comparison): string => [
  `Similarity ${(c.correlation * 100).toFixed(2)} %`, `difference left ${c.residualDb.toFixed(1)} dB`,
  ...(c.worst[0] ? [`worst second ${formatTime(c.worst[0].time, 0)} at ${c.worst[0].residualDb.toFixed(1)} dB`] : []),
  `loudness ${signed(c.loudnessDifferenceDb)} dB`,
  // BandLab's file starts late by a known delay, which playback skips. The offset counts the other way, so adding removes it.
  `timing ${signed((c.offsetSeconds + (p.exactMix?.delay ?? 0)) * 1000)} ms`,
].join(', ');

const heading = (p: Project): string => (heardMix(p) === 'bandlab' ? 'You hear BandLab\'s own mix' : 'You hear the changed song');
const keptText = (p: Project, kept: Comparison): string => `What a change doesn't touch stays ${verdict(kept)}. ${numbersOf(p, kept)}.`;
/** What you hear, untouched and after an edit. */
const hearing = (p: Project): string => {
  if (!p.exactMix) return '';
  const { rest } = p.exactMix;
  if (rest) return 'Until you change something, you hear BandLab\'s own mix. After that, OpenLabanda.Studio plays what your changes touch, and everything else keeps BandLab\'s sound.';
  if (rest === null) return 'Until you change something, you hear BandLab\'s own mix. The tracks have too little in common with it to keep its sound after a change, so then you hear OpenLabanda.Studio\'s mixer.';
  if (useRestFailed.getState()[p.id]) {
    return 'OpenLabanda.Studio couldn\'t work out how to keep BandLab\'s sound after a change, so a change brings in our mixer for the whole song. Reload the page to try again.';
  }
  return p.exactMix.untouched || heardMix(p) === 'bandlab'
    ? 'Until you change something, you hear BandLab\'s own mix. OpenLabanda.Studio is still working out how to keep its sound after a change. Until then, a change brings in our mixer for the whole song. After that, everything you didn\'t change has BandLab\'s sound again.'
    : 'The song was changed before OpenLabanda.Studio could work out how to keep BandLab\'s sound, so you hear our mixer. Import the song again to get it.';
};

const aloneTitle = (result: Comparison, edited: boolean): string => `${edited ? 'With your changes, our mixer alone' : 'On its own, our mixer'} is ${verdict(result)}`;
const EDITED = 'These numbers count what you changed yourself too. Undo your changes to see how close the import is.';

/** Where BandLab's own files of the tracks differ from its mix, so that no mixer could make that mix from them. */
export function unlikeText(p: Project): string {
  const names = (why: UnlikeTrack['why']) => (p.exactMix?.rest?.unlike ?? []).flatMap((u) => {
    const t = u.why === why && p.tracks.find((x) => x.id === u.id && thawed(x).playback === 'exact');
    return t ? [`'${t.name}'`] : [];
  });
  const [other, cut] = [names('other'), names('cut')];
  const said = [
    ...(other.length ? [`The sound of ${listed(other)} in that mix isn't the one in BandLab's own ${other.length > 1 ? 'files of those tracks' : 'file of that track'}.`] : []),
    ...(cut.length ? [`BandLab's own ${cut.length > 1 ? 'files' : 'file'} of ${listed(cut)} ${cut.length > 1 ? 'have their' : 'has its'} loudest moments cut off.`] : []),
  ];
  return said.length ? `Our mixer can't come closer to BandLab's mix on some tracks. ${said.join(' ')}` : '';
}
const listed = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}` : names[0]!);

/** The report as text, for the Copy button. */
export function reportText(p: Project, result: Comparison | null, kept: Comparison | null = null, edited = false): string {
  const { groups, later } = groupNotes(p);
  const measured = measuredOf(p);
  const ours = oursText(measured);
  return [
    `${p.name}: import report`, hearing(p), kept ? keptText(p, kept) : '', result ? `${aloneTitle(result, edited)}. ${numbersOf(p, result)}. ${edited ? `${EDITED} ` : ''}${[unlikeText(p), MEANING].filter(Boolean).join(' ')}` : '',
    ...(result ? worstOf(result).map((w) => `${formatTime(w.time, 0)}: ${w.residualDb.toFixed(1)} dB`) : []),
    ...(measured.all ? ['', OURS, ours.about, ...[ours.progress, ...ours.tracks.map((t) => `${t.title} ${t.text}`), ours.close, ours.unknown].filter(Boolean).map((line) => `- ${line}`)] : []),
    ...groups.flatMap((g) => ['', g.name, ...g.notes.map((n) => `- ${LEVELS[n.level]}: ${n.text}`)]),
    ...(later.length ? ['', laterTitle(later), LATER, ...later.map((n) => `- ${n.text}`)] : []),
  ].filter((line, i) => line || i > 3).join('\n');
}

export function ReportDialog() {
  const project = useStudio((s) => s.project);
  const state = useComparison();
  // Changes what `hearing` says.
  useRestFailed();
  // Another track has been measured.
  useMeasured();
  const known = isCurrent(project);
  const result = known ? state.result : null;
  const kept = known ? state.kept : null;
  const working = known ? state.working : null;
  const hasMix = !!project.origin?.mixdownAssetId;
  const clock = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const release = holdTracks();
    // Start with what the song itself plays.
    useComparison.setState({ side: heardMix(useStudio.getState().project) === 'bandlab' ? 'bandlab' : 'openlab' });
    const off = onFrame(() => { if (clock.current) clock.current.textContent = formatTime(abPosition()); });
    return () => { off(); stopComparing(); if (useComparison.getState().playing) abStop(); useComparison.setState({ side: 'openlab' }); release(); };
  }, [project.id, hasMix]);
  // Once more when the rest of BandLab's mix has been worked out while this is open.
  const pending = !working && !(known && state.error) && uncompared(project);
  useEffect(() => { if (pending) void compareWithMixdown(); }, [pending]);

  const { groups, later } = groupNotes(project);
  const measured = measuredOf(project);
  const ours = oursText(measured);
  const worst = result ? worstOf(result) : [];
  const copy = () => {
    navigator.clipboard.writeText(reportText(project, result, kept, state.edited)).then(() => toast({ text: 'Copied.' }), () => toast({ text: 'The browser didn\'t allow copying.', tone: 'error' }));
  };

  return (
    <Dialog title="Import report" wide onClose={closeDialog}>
      {!hasMix && <p>There was no finished mix in this import, so the song could not be compared with BandLab's.</p>}
      {hasMix && (
        <section className="report-result">
          {project.exactMix && <h3>{heading(project)}</h3>}
          <p>{hearing(project)}</p>
          {kept && <p className="num">{keptText(project, kept)}</p>}
        </section>
      )}
      {working && <div className="form"><p>{working.text}</p><Progress value={working.fraction} label={working.text} /></div>}
      {known && state.error && (
        <div className="form"><p className="form-error" role="alert">The song could not be compared. {state.error}</p><Button onClick={() => void compareWithMixdown()}>Compare again</Button></div>
      )}
      {result && (
        <section className="report-result">
          <h3>{aloneTitle(result, state.edited)}</h3>
          <p className="num">{numbersOf(project, result)}</p>
          {state.edited && <p>{EDITED}</p>}
          {unlikeText(project) && <p>{unlikeText(project)}</p>}
          <p className="dim">{MEANING}</p>
          {worst.length > 0 && (
            <>
              <p>The loudest differences, by time:</p>
              <ul className="report-worst num">
                {worst.map((w) => <li key={w.time}><button type="button" onClick={() => run(abPlay(w.time))} aria-label={`Play from ${formatTime(w.time, 0)}`}>{formatTime(w.time, 0)}</button> {w.residualDb.toFixed(1)} dB</li>)}
              </ul>
            </>
          )}
        </section>
      )}
      {hasMix && (
        <div className="report-listen">
          <Button icon={state.playing ? 'stop' : 'play'} onClick={() => { if (state.playing) abStop(); else run(abPlay()); }}>{state.playing ? 'Stop' : 'Play'}</Button>
          <span ref={clock} className="num">0:00.0</span>
          <Button aria-pressed={state.side === 'bandlab'} onClick={() => run(abSwitch(state.side === 'openlab' ? 'bandlab' : 'openlab'))}>
            Switch to {state.side === 'openlab' ? 'BandLab\'s mix' : 'our mixer alone'}
          </Button>
          <span role="status">You hear {state.side === 'openlab' ? 'our mixer alone' : 'BandLab\'s mix'}</span>
        </div>
      )}
      {measured.all > 0 && (
        <section className="report-notes">
          <h3>{OURS}</h3>
          <p>{ours.about}</p>
          {ours.progress && <><p className="num">{ours.progress}</p><Progress value={ours.done / measured.all} label={ours.progress} /></>}
          <ul className="num">
            {ours.tracks.map((t, i) => <li key={i}><Icon name={t.far ? 'warning' : 'info'} /><span><b>{t.title}</b> {t.text}</span></li>)}
            {ours.close && <li>{ours.close}</li>}
            {ours.unknown && <li>{ours.unknown}</li>}
          </ul>
        </section>
      )}
      {groups.map((g) => (
        <section key={g.name} className="report-notes">
          <h3>{g.name}</h3>
          <ul>
            {g.notes.map((n, i) => <li key={i}><Icon name={n.level === 'info' ? 'info' : 'warning'} /><span><b>{LEVELS[n.level]}.</b> {n.text}</span></li>)}
          </ul>
        </section>
      ))}
      {later.length > 0 && (
        <details className="report-notes">
          <summary>{laterTitle(later)}</summary>
          <p>{LATER}</p>
          <ul>{later.map((n, i) => <li key={i}><Icon name="info" /><span>{n.text}</span></li>)}</ul>
        </details>
      )}
      <div className="ctl-dialog-actions"><Button icon="copy" onClick={copy}>Copy</Button><Button primary onClick={closeDialog}>Done</Button></div>
    </Dialog>
  );
}
