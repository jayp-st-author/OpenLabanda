/** Editing one audio clip: which part plays, its level, pitch, speed, direction and fades. */
import type { AudioRegion, Track } from '../../model/types.ts';
import { mapRegions, regionEnd } from '../../model/ops.ts';
import { envelope, slopeOf } from '../../engine/regions.ts';
import { useStudio } from '../../model/store.ts';
import { reverseRegion, usedContent } from '../edits.ts';
import { formatDb } from '../format.ts';
import { Button, Knob, NumberField, Switch } from '../controls.tsx';
import { audio, toast, transport } from '../session.ts';
import { loudest } from '../timeline/peaks.ts';
import { MAX_SPEED, MIN_SPEED, heardAt, resetClip, setFade, setLoop, setPart, setSpeed, splitPitch } from './audioEdits.ts';
import { PitchBlocks, usePitch } from './PitchBlocks.tsx';
import { Choice, edit, endGesture } from './shared.tsx';
import { Waveform, usePeaks } from './Waveform.tsx';
import { ClipAnalysis } from './ClipAnalysis.tsx';

const signed = (n: number, unit: string) => `${n > 0 ? '+' : ''}${n} ${unit}`;

export function AudioClip({ track, clip }: { track: Track; clip: AudioRegion }) {
  const asset = useStudio((s) => s.project.assets[clip.assetId]);
  const peaks = usePeaks(clip.assetId);
  const sound = audio.clip(clip.assetId);
  const length = sound ? sound.length / sound.sampleRate : asset?.duration ?? usedContent(clip)[1];
  const [from, to] = usedContent(clip);
  const [fadeIn, fadeOut] = [slopeOf(clip, 'in'), slopeOf(clip, 'out')];
  // The picture has one round of a loop.
  const shape = envelope({ ...clip, gain: 1, duration: clip.loopLength || clip.duration });
  const { semitones, cents } = splitPitch(clip.pitchShift);
  const open = usePitch((s) => s.open);

  const change = (label: string, run: (r: AudioRegion) => AudioRegion, drag?: string) => (
    edit(label, (p) => mapRegions(p, new Set([clip.id]), (r) => (r.type === 'audio' ? run(r) : r)), drag && `clip-${drag}-${clip.id}`)
  );
  const normalise = () => {
    const top = peaks && (clip.reversed ? loudest(peaks, length - to, length - from) : loudest(peaks, Math.max(0, from), to));
    if (!top) { toast({ text: 'This part of the clip is silent, so there is nothing to normalise' }); return; }
    change('Normalise clip', (r) => ({ ...r, gain: 1 / top }));
  };
  const next = Math.min(Infinity, ...track.regions.filter((r) => r.id !== clip.id && r.start >= regionEnd(clip) - 1e-6).map((r) => r.start));

  const switcher = (
    <Choice
      label="Show" value={open ? 'pitch' : 'wave'} options={[{ value: 'wave', label: 'Wave' }, { value: 'pitch', label: 'Pitch' }]}
      onChange={(v) => usePitch.setState({ open: v === 'pitch' })}
    />
  );
  if (open) return <PitchBlocks track={track} clip={clip} switcher={switcher} />;

  return (
    <div className="dock-audio">
      <div className="dock-audio-head">{switcher}<ClipAnalysis clip={clip} /></div>
      <Waveform
        key={clip.assetId} assetId={clip.assetId} length={length} color={track.color} gain={clip.gain} reversed={clip.reversed} label={clip.name}
        start={from} end={to} onCommit={endGesture}
        onEdge={(side, at) => change('Trim clip', (r) => setPart(r, side, at, length), 'trim')}
        fades={{
          in: { ...fadeIn, reach: fadeIn.reach * clip.playbackRate }, out: { ...fadeOut, reach: fadeOut.reach * clip.playbackRate },
          level: (second) => shape?.(clip.start + (second - from) / clip.playbackRate) ?? 1,
          onFade: (side, seconds) => change('Change fade', (r) => setFade(r, side, seconds / r.playbackRate), 'fade'),
        }}
        playhead={() => heardAt(clip, transport.position())}
      />
      <div className="dock-audio-controls">
        <Knob
          label="Gain" value={clip.gain} min={0} max={8} defaultValue={1} curve="gain" format={formatDb} onCommit={endGesture}
          onChange={(gain) => change('Change clip gain', (r) => ({ ...r, gain }), 'gain')}
        />
        <Knob
          label="Pitch" value={semitones} min={-24} max={24} defaultValue={0} format={(v) => signed(Math.round(v), 'st')} onCommit={endGesture}
          onChange={(v) => change('Change clip pitch', (r) => ({ ...r, pitchShift: Math.round(v) + splitPitch(r.pitchShift).cents / 100 }), 'pitch')}
        />
        <Knob
          label="Fine" value={cents} min={-49} max={49} defaultValue={0} format={(v) => signed(Math.round(v), 'ct')} onCommit={endGesture}
          onChange={(v) => change('Change clip pitch', (r) => ({ ...r, pitchShift: splitPitch(r.pitchShift).semitones + Math.round(v) / 100 }), 'pitch')}
        />
        <Knob
          label="Speed" value={clip.playbackRate} min={MIN_SPEED} max={MAX_SPEED} defaultValue={1} curve="log" format={(v) => `${v.toFixed(2)} ×`}
          onCommit={endGesture} onChange={(v) => change('Change clip speed', (r) => setSpeed(r, v), 'speed')}
        />
        <div className="dock-stack">
          <Switch label="Keep pitch" checked={clip.preservePitch} onChange={(preservePitch) => change('Keep pitch', (r) => ({ ...r, preservePitch }))} />
          <Switch label="Reverse" checked={clip.reversed} onChange={() => change('Reverse clip', (r) => reverseRegion(r, length) as AudioRegion)} />
          <Switch label="Loop" checked={clip.loopLength > 0} onChange={(on) => change(on ? 'Loop clip' : 'Stop looping clip', (r) => setLoop(r, on, next))} />
        </div>
        <NumberField
          label="Fade in" value={fadeIn.reach} min={0} max={clip.duration} step={0.05} unit="s" onChange={(v) => { if (v !== fadeIn.reach) change('Change fade', (r) => setFade(r, 'in', v)); }}
        />
        <NumberField
          label="Fade out" value={fadeOut.reach} min={0} max={clip.duration} step={0.05} unit="s" onChange={(v) => { if (v !== fadeOut.reach) change('Change fade', (r) => setFade(r, 'out', v)); }}
        />
        <div className="dock-row dock-push">
          <Button disabled={!peaks} title="Raise or lower the clip so its loudest moment is at 0 dB" onClick={normalise}>Normalise</Button>
          <Button title="Undo every sound change on this clip" onClick={() => change('Reset clip', (r) => resetClip(r, length))}>Reset</Button>
        </div>
      </div>
    </div>
  );
}
