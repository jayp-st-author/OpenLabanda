/** Practice: a stretch of the song, slower and round and round. What it plays is in practice.ts. */
import { useEffect, useRef } from 'react';
import { MOST } from '../../engine/practice.ts';
import { barLength, isAudible } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { Button, Dialog, NumberField, Progress, Select, Switch } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { Choice, useFrame } from '../dock/shared.tsx';
import { countLength, formatPercent, plural } from '../format.ts';
import { transport } from '../session.ts';
import { aroundPlayhead, barsFrom, barsOf, enterPractice, leavePractice, loopOf, practicePosition, setPractice, SLOWEST, startPractice, STEP, stopPractice, usePractice } from './practice.ts';
import './practice.css';

export function openPractice(): void {
  enterPractice();
  showDialog(<PracticeDialog />);
}

const QUICK = ['50', '75', '100'].map((value) => ({ value, label: `${value} %` }));
const ALL = '';

export function PracticeDialog() {
  const p = useStudio((s) => s.project);
  const { speed, stretch, muted, faster, countIn, step, ready, heard, error } = usePractice();
  useEffect(() => leavePractice, []);
  const bar = barLength(p), all = barsOf(p);
  const first = Math.floor(stretch.start / bar + 1e-6), count = Math.max(1, Math.round((stretch.end - stretch.start) / bar));
  const loop = loopOf(p);
  const empty = !p.tracks.some((t) => t.regions.length);
  const tracks = p.tracks.filter((t) => t.id === muted || isAudible(p, t));
  const percent = Math.round(speed * 100);

  const place = useRef<HTMLSpanElement>(null);
  useFrame(() => {
    const beats = Math.floor(practicePosition() / countLength(p) + 1e-6), per = p.timeSignature[0];
    const text = `Bar ${Math.floor(beats / per) + 1}, beat ${(beats % per) + 1}`;
    if (place.current && place.current.textContent !== text) place.current.textContent = text;
  });

  return (
    <Dialog title="Practice" onClose={closeDialog}>
      <div className="practice">
        <div className="practice-speed">
          <label htmlFor="practice-speed">Speed</label>
          <output className="num" htmlFor="practice-speed">{formatPercent(speed)}</output>
          <input
            id="practice-speed" type="range" min={SLOWEST * 100} max={100} step={STEP * 100} value={percent} aria-valuetext={formatPercent(speed)}
            onChange={(e) => setPractice({ speed: Number(e.target.value) / 100 })}
          />
          <Choice label="Quick speeds" value={`${percent}`} options={QUICK} onChange={(v) => setPractice({ speed: Number(v) / 100 })} />
        </div>
        <Switch label="A little faster each time round" checked={faster} onChange={(on) => setPractice({ faster: on })} />

        <div className="practice-row">
          <NumberField label="From bar" value={first + 1} min={1} max={all} digits={0} onChange={(v) => setPractice({ stretch: barsFrom(p, v - 1, count) })} />
          <NumberField label="Bars" value={count} min={1} max={all} digits={0} onChange={(v) => setPractice({ stretch: barsFrom(p, first, v) })} />
          <Button onClick={() => setPractice({ stretch: aroundPlayhead(p, transport.position()) })}>Around the playhead</Button>
          <Button disabled={!loop} onClick={() => setPractice({ stretch: loop! })}>The song&apos;s loop</Button>
        </div>
        <p className="dim num">{plural(Number((stretch.end - stretch.start).toFixed(1)), 'second')} of the song, round and round. Up to {MOST} seconds at a time.</p>

        <Select
          label="Track you play or sing yourself" value={muted ?? ALL} onChange={(id) => setPractice({ muted: id || null })}
          options={[{ value: ALL, label: 'None, play them all' }, ...tracks.map((t) => ({ value: t.id, label: t.name }))]}
        />
        <Switch label="Count in one bar" checked={countIn} onChange={(on) => setPractice({ countIn: on })} />

        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="practice-row">
          <Button primary disabled={empty} onClick={step === 'idle' ? startPractice : stopPractice}>{step === 'idle' ? 'Start' : 'Stop'}</Button>
          <span ref={place} className="num" aria-hidden="true" />
          <span role="status" className="dim num">{step === 'preparing' ? 'Getting it ready' : step === 'playing' ? `Playing at ${formatPercent(heard)}` : ''}</span>
        </div>
        {ready !== null && <Progress value={ready} label="Getting the sound ready" />}
        <p className="dim">{empty ? 'There is nothing to practise yet. Add a clip to the song first.' : 'Your song stays as it is: its tempo, loop and mute buttons don\'t change.'}</p>
      </div>
    </Dialog>
  );
}
