/** Listen to one clip before track effects, using the same samples as playback. */
import { useLayoutEffect, useRef, useState } from 'react';
import { findKey, findNotes, findTempo, type BeatNote } from '../../analysis/index.ts';
import { addRegionAudio, clipOf, needsStretch } from '../../engine/regions.ts';
import { spanOf, stretched } from '../../engine/stretch.ts';
import { defaultInstrumentParams, fallbackInstrument } from '../../instruments/registry.ts';
import { addTrack, mapRegions, newMidiRegion, newTrack, TRACK_COLORS } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import type { AudioRegion, Track } from '../../model/types.ts';
import { changeTempo, edit, endGesture, song } from '../actions.ts';
import { Button, Switch } from '../controls.tsx';
import { audio } from '../session.ts';
import { messageOf } from '../toast.ts';
import { MAX_SPEED, MIN_SPEED, setSpeed } from './audioEdits.ts';
import { keyName } from './music.ts';

async function samples(clip: AudioRegion, signal: AbortSignal) {
  const buffer = await audio.load(clip.assetId);
  signal.throwIfAborted();
  const { sampleRate } = buffer;
  const span = needsStretch(clip) && spanOf(clip, buffer);
  const source = span ? await stretched(buffer, span) : clipOf(buffer);
  signal.throwIfAborted();
  const length = Math.round(clip.duration * sampleRate);
  const channels = source.channels.map(() => new Float32Array(length));
  const region = { ...clip, start: 0 };
  // Give Cancel a turn even when unrolling a long loop or resampling a recording.
  const block = sampleRate * 5;
  for (let from = 0; from < length; from += block) {
    if (from) await new Promise((done) => setTimeout(done, 0));
    signal.throwIfAborted();
    addRegionAudio({ from, sampleRate, channels: channels.map((c) => c.subarray(from, from + block)) }, region, source);
  }
  return { channels, sampleRate };
}

function placeNotes(track: Track, clip: AudioRegion, notes: BeatNote[], bpm: number) {
  const index = song().tracks.findIndex((t) => t.id === track.id && t.regions.includes(clip));
  if (index < 0) return;
  const name = clip.name || track.name;
  const region = newMidiRegion(clip.start, clip.duration, notes.map(({ start, length, pitch, velocity }) => ({
    start: start * 60 / bpm, duration: length * 60 / bpm, pitch, velocity,
  })), name);
  const added = newTrack('instrument', name, TRACK_COLORS[song().tracks.length % TRACK_COLORS.length]);
  const def = fallbackInstrument('instrument');
  added.instrument = { id: def.id, params: defaultInstrumentParams(def) };
  added.groupId = track.groupId;
  added.regions = [region];
  edit('Turn into notes', (p) => addTrack(p, added, index + 1));
  useStudio.getState().selectRegions([region.id], added.id);
}

type Task = 'notes' | 'tempo' | 'key';
type Result = { key: string; confidence: number } | { bpm: number; confidence: number } | { message: string };

export function ClipAnalysis({ clip, track }: { clip: AudioRegion; track: Track }) {
  const bpm = useStudio((s) => s.project.bpm);
  const [skipShort, setSkipShort] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState('');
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
    try {
      const { channels, sampleRate } = await samples(clip, signal);
      setBusy(task === 'notes' ? 'Listening for notes…' : task === 'tempo' ? 'Finding the tempo…' : 'Finding the key…');
      if (task === 'notes') {
        const key = song().key;
        const notes = await findNotes(channels, sampleRate, {
          bpm, minNote: skipShort ? 0.5 : undefined, key: key && keyName(key).replace('♭', 'b'),
        }, signal);
        signal.throwIfAborted();
        if (notes.length) placeNotes(track, clip, notes, bpm);
        else setResult({ message: 'No notes were found. Try a single voice or instrument playing one note at a time.' });
      } else if (task === 'tempo') {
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
      ? { ...setSpeed(clip, rate), preservePitch: true, pitchShift } : r));
    reset();
  };

  return (
    <div className="dock-analysis" role="group" aria-label="Listen to this clip" onKeyDown={(e) => {
      if (e.key === 'Escape' && (busy || result)) { e.stopPropagation(); reset(); }
    }}>
      <div className="dock-wrap" hidden={!!busy || !!result}>
        <Button title="For a single voice or instrument playing one note at a time" onClick={(e) => void run('notes', e.currentTarget)}>Turn into notes</Button>
        <Switch label="Skip short notes" checked={skipShort} onChange={setSkipShort} />
        <Button onClick={(e) => void run('tempo', e.currentTarget)}>Find tempo</Button>
        <Button onClick={(e) => void run('key', e.currentTarget)}>Find key</Button>
      </div>
      {busy && <>
        <progress aria-label={busy} /><span role="status">{busy}</span>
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
