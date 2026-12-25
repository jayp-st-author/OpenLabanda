/** The row that opens AutoMix, and its panel. */
import { useEffect } from 'react';
import { type MixedTrack, type Role, ROLES, type Style, STYLES } from '../../analysis/automix.ts';
import { useStudio } from '../../model/store.ts';
import type { Track } from '../../model/types.ts';
import { lane } from '../../model/types.ts';
import { run } from '../actions.ts';
import { Button, Fader, Progress, Select } from '../controls.tsx';
import { Choice, Pop } from '../dock/shared.tsx';
import { formatDb, formatPan, formatPercent } from '../format.ts';
import { transport, useTransportState } from '../session.ts';
import { hasMix } from './apply.ts';
import { cancelMix, choose, hearAfter, hearBefore, mix, offersMix, takeOut, useAutoMix } from './work.ts';
import './automix.css';

const listOf = <T extends string>(names: Readonly<Record<T, string>>) => (Object.entries(names) as [T, string][]).map(([value, label]) => ({ value, label }));
const SIDES = [{ value: 'before', label: 'Before' }, { value: 'after', label: 'After' }] as const;

/** What was done, in the order it is heard. */
function changes(t: Track, m: MixedTrack): string {
  const own = (type: string) => t.effects.some((e) => e.type === type && !e.bypass && 'automix' in e.params);
  return [
    t.automation[lane.volume]?.length ? 'volume moves kept' : formatDb(t.volume), formatPan(t.pan),
    ...(own('cuts-and-bell-eq') ? [m.lowCut >= 60 && `less below ${m.lowCut} Hz`, m.bell.db < 0 && `${m.bell.db} dB at ${m.bell.hz} Hz`] : []),
    own('smooth-compressor') && (m.comp?.ratio ?? 1) > 1 && 'evened out', own('quick-room') && 'a little room',
  ].filter(Boolean).join(' · ');
}

function Tracks() {
  const { plan, roles, out } = useAutoMix();
  const tracks = useStudio((s) => s.project.tracks);
  if (!plan) return null;
  return (
    <ul className="automix-tracks" aria-label="What AutoMix did">
      {tracks.map((t) => {
        const m = plan.tracks.find((x) => x.id === t.id);
        const kept = plan.kept.find((x) => x.id === t.id);
        const is = m ?? kept;
        if (!is) return null;
        return (
          <li key={t.id}>
            <input
              type="checkbox" aria-label={`Mix ${t.name}`} title="Untick to leave this track out" checked={!out.has(t.id)}
              onChange={(e) => { const next = new Set(out); if (e.target.checked) next.delete(t.id); else next.add(t.id); choose({ out: next }); }}
            />
            <span className="automix-name" title={t.name}>{t.name}</span>
            <Select<Role> hideLabel label={`What ${t.name} is`} value={is.role} options={listOf(ROLES)} onChange={(role) => choose({ roles: { ...roles, [t.id]: role } })} />
            <p>{is.why}{m && <span className="dim">{changes(t, m)}</span>}</p>
          </li>
        );
      })}
    </ul>
  );
}

export function AutoMixPanel() {
  const { style, amount, plan, working, before, matching, equal } = useAutoMix();
  const made = useStudio((s) => hasMix(s.project));
  const { playing, recording } = useTransportState();
  // Nobody should go on with the old mix in their ears without knowing.
  useEffect(() => hearAfter, []);
  return (
    <div className="automix">
      <p className="dim">Listens to all tracks and sets volume, side, tone and a little room, so that everything can be heard. You can change all of it afterwards.</p>
      <div className="automix-line">
        <Select<Style> label="Style" value={style} options={listOf(STYLES)} disabled={working !== null} onChange={(to) => choose({ style: to })} />
        {working === null && <Button primary={!plan} disabled={recording} onClick={() => void mix()}>{plan || made ? 'Listen and mix again' : 'Listen and mix'}</Button>}
        {made && <Button onClick={takeOut}>Remove AutoMix</Button>}
      </div>
      {working !== null && (
        <div className="automix-line">
          <span role="status">Listening to your tracks</span>
          <Progress value={working} label="Listening to your tracks" />
          <Button onClick={cancelMix}>Cancel</Button>
        </div>
      )}
      {plan && (
        <div className="automix-line">
          <span aria-hidden="true">Amount</span>
          <Fader label="Amount of AutoMix" value={amount} min={0} max={1} defaultValue={1} format={formatPercent} showValue onChange={(to) => choose({ amount: to })} />
        </div>
      )}
      {made && (
        <div className="automix-line">
          <Choice label="Listen to the song before or after AutoMix" value={before ? 'before' : 'after'} options={SIDES} onChange={(side) => (side === 'before' ? run(hearBefore()) : hearAfter())} />
          <Button icon={playing ? 'stop' : 'play'} disabled={recording} onClick={() => (playing ? transport.stop() : run(transport.play()))}>{playing ? 'Stop' : 'Play'}</Button>
          <span className="dim" role="status">{matching ? 'Making both equally loud' : equal ? 'Both are equally loud' : equal === false && 'Before and After may differ in loudness'}</span>
        </div>
      )}
      <Tracks />
    </div>
  );
}

export function AutoMixRow() {
  const shown = useStudio((s) => offersMix(s.project));
  const made = useStudio((s) => hasMix(s.project));
  const working = useAutoMix((s) => s.working);
  return shown && (
    <div className="automix-row">
      <Pop label="AutoMix" icon="mixer" on={made} title="Balance all tracks in one go"><AutoMixPanel /></Pop>
      {working !== null && <Progress value={working} label="AutoMix is listening" />}
    </div>
  );
}
