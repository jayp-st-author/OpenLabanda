/** Listen to one clip before track effects, using the same samples as playback. */
import { useLayoutEffect, useRef, useState } from 'react';
import { findKey, findTempo } from '../../analysis/index.ts';
import { mapRegions } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import type { AudioRegion } from '../../model/types.ts';
import { changeTempo, edit, endGesture } from '../actions.ts';
import { clipSamples, type NoteKind, turnIntoNotes } from '../clip-work.ts';
import { Button, Switch } from '../controls.tsx';
import { messageOf } from '../toast.ts';
import { MAX_SPEED, MIN_SPEED, setSpeed } from './audioEdits.ts';
import { keyName } from './music.ts';

type Task = NoteKind | 'tempo' | 'key';
type Result = { key: string; confidence: number } | { bpm: number; confidence: number } | { message: string };

export function ClipAnalysis({ clip }: { clip: AudioRegion }) {
  const bpm = useStudio((s) => s.project.bpm);
  const [skipShort, setSkipShort] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState('');
  /** 0..1 for work that knows how far it is. */
  const [done, setDone] = useState<number>();
  const work = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const reset = () => {
    work.current?.abort();
    work.current = null;
    setBusy('');
    setResult(null);
  };
  useLayoutEffect(() => {
    if (!busy && !result) { trigger.current?.focus(); trigger.current = null; }
  }, [busy, result]);
  useLayoutEffect(() => {
    setResult(null);
    setBusy('');
    return () => { work.current?.abort(); work.current = null; };
  }, [clip]);

  const run = async (task: Task, button: HTMLButtonElement) => {
    trigger.current = button;
    const controller = work.current = new AbortController();
    const { signal } = controller;
    setBusy('Preparing the clip…');
    setDone(undefined);
    try {
      if (task !== 'tempo' && task !== 'key') {
        const heard = () => setBusy(task === 'drums' ? 'Listening for drums…' : 'Listening for notes…');
        const tell = (fraction: number) => { if (!signal.aborted) setDone(fraction); };
        const found = await turnIntoNotes(task, clip, signal, { minNote: skipShort ? 0.5 : undefined, heard, tell });
        if (typeof found === 'string') setResult({ message: found });
        return;
      }
      const { channels, sampleRate } = await clipSamples(clip, signal);
      setBusy(task === 'tempo' ? 'Finding the tempo…' : 'Finding the key…');
      if (task === 'tempo') {
        const tempo = await findTempo(channels, sampleRate, signal);
        signal.throwIfAborted();
        setResult(tempo.bpm ? tempo : { message: 'No steady beat was found. Try a longer clip with a clear rhythm.' });
      } else {
        const found = await findKey(channels, sampleRate, signal);
        signal.throwIfAborted();
        setResult(found.key ? found : { message: 'No key was found. Try a clip with a melody or chords.' });
      }
    } catch (error) {
      if (!signal.aborted) setResult({ message: messageOf(error) });
    } finally {
      if (!signal.aborted) { work.current = null; setBusy(''); }
    }
  };

  const apply = () => {
    if (!result || 'message' in result) return;
    if ('bpm' in result) { changeTempo(result.bpm); endGesture(); }
    else edit('Change key', (p) => ({ ...p, key: result.key }));
    reset();
  };
  const speed = result && 'bpm' in result ? clip.playbackRate * bpm / result.bpm : null;
  const fit = (rate: number) => {
    // Switching from tape speed to time stretch must keep the pitch the listener heard.
    const pitchShift = clip.pitchShift + (clip.preservePitch ? 0 : 12 * Math.log2(clip.playbackRate));
    edit('Fit clip to tempo', (p) => mapRegions(p, new Set([clip.id]), (r) => r === clip
      ? { ...setSpeed(clip, rate), preservePitch: true, pitchShift, inTempo: true } : r));
    reset();
  };

  return (
    <div className="dock-analysis" role="group" aria-label="Listen to this clip" onKeyDown={(e) => {
      if (e.key === 'Escape' && (busy || result)) { e.stopPropagation(); reset(); }
    }}>
      <div className="dock-wrap" hidden={!!busy || !!result}>
        <div className="dock-wrap" role="group" aria-label="Turn into notes">
          <span aria-hidden="true">Turn into notes</span>
          <Button title="For a single voice or instrument playing one note at a time" onClick={(e) => void run('melody', e.currentTarget)}>Melody</Button>
          <Button title="For one instrument playing several notes at a time, such as a piano or a guitar" onClick={(e) => void run('chords', e.currentTarget)}>Chords</Button>
          <Button title="For a recording of drums or a beat" onClick={(e) => void run('drums', e.currentTarget)}>Drums</Button>
          <Switch label="Skip short notes" checked={skipShort} onChange={setSkipShort} />
        </div>
        <Button onClick={(e) => void run('tempo', e.currentTarget)}>Find tempo</Button>
        <Button onClick={(e) => void run('key', e.currentTarget)}>Find key</Button>
      </div>
      {busy && <>
        <progress aria-label={busy} value={done} /><span role="status">{busy}</span>
        <Button autoFocus onClick={reset}>Cancel</Button>
      </>}
      {result && <>
        <span role="status">{'message' in result ? result.message : <strong>
          {'bpm' in result ? `${result.bpm} bpm` : keyName(result.key)}
          {result.confidence < 0.5 && ' (uncertain)'}
        </strong>}</span>
        {!('message' in result) && <Button autoFocus onClick={apply}>Use for the song</Button>}
        {speed !== null && (speed < MIN_SPEED || speed > MAX_SPEED
          ? <span>Fitting this clip would take its speed outside 0.25–4 ×.</span>
          : <Button onClick={() => fit(speed)}>Fit this clip to the song's tempo</Button>)}
        <Button autoFocus={'message' in result} onClick={reset}>Done</Button>
      </>}
    </div>
  );
}
