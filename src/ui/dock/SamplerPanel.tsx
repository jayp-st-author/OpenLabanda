/** The sampler: sixteen pads, and the chosen pad's sound. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Asset, ParamValue, SamplerPad, Track } from '../../model/types.ts';
import type { TakeCopy } from '../../storage/db.ts';
import { editTrack, findTrack, updateTrack } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { clipOf, stored } from '../../engine/regions.ts';
import { padLevel, sampler } from '../../instruments/sampler.ts';
import { colorItems, colorName } from '../colors.ts';
import { askText } from '../dialogs/ask.tsx';
import { formatDb, formatPan, plural } from '../format.ts';
import { Button, IconButton, Knob, openMenu, Select, Switch } from '../controls.tsx';
import { keepPadAsTrack, openInput, recorder, useInput } from '../recording.ts';
import { audio, db, toast, toastError, useTransportState, useView } from '../session.ts';
import { readSound, storeSound } from '../sounds.ts';
import { holdMicrophone } from '../wake.ts';
import { PADS, changePad, clearPad, fillPad, padPart, setPad, setPadEdge, slicePads } from './padEdits.ts';
import { PadGrid } from './PadGrid.tsx';
import { saveKit } from './samplerKits.ts';
import { Params } from './Params.tsx';
import { stopPreview } from './preview.ts';
import { evenSlices, findHits } from './sound.ts';
import { Choice, Pop, edit, endGesture } from './shared.tsx';
import { Waveform } from './Waveform.tsx';
import { messageOf } from '../toast.ts';
import { noteName } from './music.ts';

let copied: SamplerPad | null = null;
/** An armed audio track keeps the input open for itself. */
const audioArmed = () => useInput.getState().armed.some((id) => findTrack(useStudio.getState().project, id)?.kind === 'audio');
/** What a pad can have of its own instead of what all pads share. */
const SHAPE = sampler.params.filter((d) => ['attack', 'release', 'tone'].includes(d.key));
const CHOKE = Array.from({ length: 9 }, (_, i) => ({ value: String(i), label: i ? `Group ${i}` : 'Off' }));

export function SamplerPanel({ track, onParam }: { track: Track; onParam(key: string, value: ParamValue): void }) {
  const pads = track.instrument?.pads ?? [];
  const assets = useStudio((s) => s.project.assets);
  const chosen = useView((v) => (v.sampler?.trackId === track.id ? v.sampler.pitch : null)) ?? pads[0]?.pitch ?? PADS[0]!;
  const setChosen = (pitch: number) => useView.setState({ sampler: { trackId: track.id, pitch } });
  useEffect(() => setChosen(chosen), [track.id]);
  const [recording, setRecording] = useState(false);
  const [cuts, setCuts] = useState<number[] | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const pad = pads.find((p) => p.pitch === chosen);
  const sound = pad && audio.clip(pad.assetId);
  const duration = sound ? sound.length / sound.sampleRate : pad ? assets[pad.assetId]?.duration ?? 1 : 1;
  const [start, end] = pad ? padPart(pad, duration) : [0, 1];
  const level = useMemo(() => {
    // Not from `sound`, which can have its long silences left out: the part would be somewhere else in it.
    const buffer = pad?.normalised && audio.get(pad.assetId);
    if (!buffer) return 1;
    const whole = clipOf(buffer);
    return padLevel(pad, { rate: whole.sampleRate, channels: whole.channels.map((_, c) => stored(whole, c)) });
  }, [pad, sound]);

  const change = (label: string, run: (list: SamplerPad[]) => SamplerPad[], drag?: string, how = editTrack) => edit(label, (p) => (
    how(p, track.id, (t) => (t.instrument ? { ...t, instrument: { ...t.instrument, pads: run(t.instrument.pads ?? []) } } : t))
  ), drag && `pad-${drag}-${chosen}-${track.id}`);
  const update = (label: string, to: Parameters<typeof changePad>[2], drag?: string) => (
    change(label, (list) => changePad(list, chosen, to), drag)
  );
  const fill = (pitch: number, asset: Asset) => {
    setChosen(pitch);
    edit('Load pad', (p) => fillPad(p, track.id, pitch, asset));
  };
  /** One file for this pad and each one after it. */
  const load = async (pitch: number, files: readonly File[]) => {
    const room = [pitch, ...pitches.filter((p) => p > pitch)], read: Asset[] = [];
    let left = 0;
    for (const f of files) {
      if (read.length === room.length) { left++; continue; }
      try { read.push(await readSound(f)); } catch (e) { toastError(e); }
    }
    if (!read.length) return;
    setChosen(pitch);
    edit(read.length > 1 ? 'Load pads' : 'Load pad', (p) => read.reduce((x, asset, i) => fillPad(x, track.id, room[i]!, asset), p));
    if (left) toast({ text: `There was no pad left for ${plural(left, 'file')}.` });
  };

  const take = useRef<'none' | 'opening' | 'running'>('none');
  const opened = useRef(false);
  /** Let go of the microphone if it was opened here, unless an audio track has been armed with it since. */
  const release = () => {
    if (!opened.current) return;
    opened.current = false;
    if (!audioArmed()) recorder.close();
    holdMicrophone(false);
  };
  const copy = useRef<TakeCopy | null>(null);
  const begin = async () => {
    if (recorder.recording || useTransportState.getState().recording) { toast({ text: 'Stop recording the song first' }); return; }
    stopPreview();
    take.current = 'opening';
    copy.current = null;
    opened.current = !recorder.isOpen;
    try {
      if (opened.current) {
        holdMicrophone(true);
        await openInput();
      }
      // The panel may have closed while the browser was asking for the microphone.
      if (take.current !== 'opening') return;
      const guard = copy.current = db.copyTake({
        projectId: useStudio.getState().project.id, trackId: track.id, trackName: `Recording ${noteName(chosen)}`, latency: recorder.latency, pad: chosen,
      });
      recorder.start((blocks) => guard.write(blocks));
      take.current = 'running';
      // Keep the pad chosen at the start, even if someone selects another one.
      useTransportState.setState({ padTake: finish });
      setRecording(true);
    } catch (e) {
      take.current = 'none';
      copy.current?.drop();
      release();
      toastError(e);
    }
  };
  const finish = async () => {
    take.current = 'none';
    setRecording(false);
    const guard = copy.current!;
    let sound: AudioBuffer | undefined;
    let settle = () => {};
    const keep = async () => {
      settle();
      useTransportState.setState({ padTake: async () => {} });
      try {
        sound ??= (await recorder.stop()).audio;
        release();
        const asset = await storeSound(guard.id, `Recording ${noteName(chosen)}`, sound);
        // By now the track may have another instrument, or be gone.
        if (findTrack(useStudio.getState().project, track.id)?.instrument?.id === 'sampler') fill(chosen, asset);
        else keepPadAsTrack(asset);
        useTransportState.setState({ padTake: null });
      } catch (e) {
        release();
        if (!sound && !recorder.unfinished) {
          useTransportState.setState({ padTake: null });
          guard.drop();
          toastError(e);
          return;
        }
        console.error(e);
        useTransportState.setState({ padTake: keep });
        const discard = () => {
          if (useTransportState.getState().padTake !== keep) return;
          useTransportState.setState({ padTake: null });
          recorder.discard();
          guard.drop();
          toast({ text: 'The recording was discarded.' });
        };
        settle = toast({
          text: sound ? `${messageOf(e)} The recording is still here: press Record to try again.` : messageOf(e), tone: 'error',
          actions: [{ label: 'Try again', run: () => { if (useTransportState.getState().padTake === keep) void keep(); } }, { label: 'Discard the recording', run: discard }],
        });
      }
    };
    await keep();
  };
  const record = () => {
    const { padTake } = useTransportState.getState();
    if (padTake) void padTake();
    else if (take.current === 'none') void begin();
  };
  /** Leaving the panel ends its recording as the button does, so nothing sung is lost. */
  const leave = useRef(() => {});
  leave.current = () => {
    if (take.current === 'opening') { take.current = 'none'; release(); }
    // A song recording that began on the same input since then goes on, and ends the take itself.
    else if (take.current === 'running') {
      if (audioArmed() && useTransportState.getState().recording) {
        useTransportState.setState({ padTake: null });
        release();
      } else void useTransportState.getState().padTake?.();
    }
  };
  useEffect(() => () => leave.current(), []);

  const extra = pads.map((p) => p.pitch).filter((p) => !PADS.includes(p));
  const pitches = [...PADS, ...extra].sort((a, b) => a - b);
  // Low notes at the bottom left, as on a pad controller.
  const rows = Array.from({ length: Math.ceil(pitches.length / 4) }, (_, i) => pitches.slice(i * 4, i * 4 + 4)).reverse().flat();
  const shown = rows.map((pitch) => {
    const p = pads.find((x) => x.pitch === pitch);
    return { pitch, name: p?.name ?? '', empty: !p, color: p?.color };
  });
  const params = track.instrument?.params ?? {};
  const keys = params.mode === 'keys';
  // Backwards, the picture is turned round, so that it is played from left to right like any other.
  const turned = (at: number) => (pad?.reversed ? duration - at : at);
  const own = !!pad && SHAPE.some((d) => pad[d.key as 'tone'] !== undefined);
  // A colour changes nothing you hear, so a track that plays BandLab's sound goes on doing that.
  const paint = (color?: string) => change('Change pad colour', (list) => changePad(list, chosen, { color }), undefined, updateTrack);
  const keep = () => askText({
    title: 'Save as my kit', label: 'Name', value: track.name, action: 'Save kit',
    done: (name) => { saveKit(track.id, name).then((as) => toast({ text: `“${as}” is saved under My kits, for all your songs` }), toastError); },
  });

  return (
    <div className="dock-sampler" data-track={track.id}>
      <PadGrid track={track} pads={shown} selected={chosen} onSelect={(p) => { setChosen(p); setCuts(null); }} onFiles={(pitch, files) => void load(pitch, files)} />
      <div className="dock-pad-editor">
        <div className="dock-tools">
          <strong className="dock-pad-name">{pad ? pad.name : `Pad ${noteName(chosen)}`}</strong>
          <Button icon="folder" onClick={() => file.current?.click()}>Load sound</Button>
          <Button icon={recording ? 'stop' : 'mic'} danger={recording} aria-pressed={recording} onClick={record}>{recording ? 'Stop recording' : 'Record'}</Button>
          <input ref={file} type="file" accept="audio/*" hidden onChange={(e) => { void load(chosen, [...e.target.files ?? []]); e.target.value = ''; }} />
          {pad && (
            <Pop label="Slice across pads">
              {(close) => (
                <Slicer
                  pad={pad} duration={duration} onCuts={setCuts}
                  onSlice={(at) => {
                    // Raised one by one, the quiet slices would come out as loud as the loud ones.
                    const { normalised: _, ...flat } = pad;
                    change('Slice across pads', (list) => slicePads(list, { ...flat, gain: pad.gain * level }, at, duration));
                    toast({ text: `${pad.name} is spread over ${plural(Math.min(at.length, PADS.length), 'pad')}` });
                    setChosen(PADS[0]!);
                    close();
                  }}
                />
              )}
            </Pop>
          )}
          <span className="dock-push" />
          {pad && (
            <Button
              aria-haspopup="menu" aria-label={pad.color ? `Pad colour: ${colorName(pad.color)}` : 'Pad colour'}
              onClick={(e) => openMenu(e.currentTarget, [{ label: 'None', checked: !pad.color, run: () => paint() }, ...colorItems(pad.color, paint)], 'Pad colour')}
            >
              {pad.color && <span className="ctl-swatch" style={{ background: pad.color }} />}{pad.color ? colorName(pad.color) : 'Colour'}
            </Button>
          )}
          <IconButton icon="copy" label="Copy pad" disabled={!pad} onClick={() => { copied = pad ?? null; toast({ text: 'Pad copied' }); }} />
          <IconButton
            icon="bring" label="Paste pad" onClick={() => {
              if (copied) change('Paste pad', (list) => setPad(list, { ...copied!, pitch: chosen }));
              else toast({ text: 'Copy a pad first' });
            }}
          />
          <IconButton icon="trash" label="Clear pad" disabled={!pad} onClick={() => change('Clear pad', (list) => clearPad(list, chosen))} />
        </div>
        {pad ? (
          <>
            <Waveform
              key={pad.assetId} assetId={pad.assetId} length={duration} color={pad.color ?? track.color} gain={pad.gain * level} reversed={pad.reversed} label={pad.name}
              start={pad.reversed ? turned(end) : start} end={pad.reversed ? turned(start) : end} marks={cuts?.map(turned)} onCommit={endGesture}
              onEdge={(edge, to) => change('Trim pad', (list) => list.map((p) => (
                p.pitch === chosen ? setPadEdge(p, pad.reversed ? (edge === 'start' ? 'end' : 'start') : edge, turned(to), duration) : p
              )), 'trim')}
            />
            <div className="dock-audio-controls">
              <Knob label="Gain" value={pad.gain} min={0} max={4} defaultValue={1} curve="gain" format={formatDb} onChange={(gain) => update('Change pad gain', { gain }, 'gain')} onCommit={endGesture} />
              <Knob label="Pan" value={pad.pan} min={-1} max={1} defaultValue={0} format={formatPan} onChange={(pan) => update('Change pad pan', { pan }, 'pan')} onCommit={endGesture} />
              <Knob
                label="Tune" value={pad.tune} min={-24} max={24} defaultValue={0} format={(v) => `${v.toFixed(1)} st`} onCommit={endGesture}
                onChange={(v) => update('Tune pad', { tune: Math.round(v * 10) / 10 }, 'tune')}
              />
              <div className="dock-stack">
                <Select label="Choke group" value={String(pad.chokeGroup)} options={CHOKE} onChange={(v) => update('Change choke group', { chokeGroup: Number(v) })} />
              </div>
              <div className="dock-stack">
                <span className="dim">When pressed</span>
                <Choice
                  label="When pressed" value={pad.oneShot && !keys ? 'shot' : pad.loop ? 'loop' : 'hold'}
                  options={[...(keys ? [] : [{ value: 'shot' as const, label: 'Play it all' }]), { value: 'hold', label: 'While held' }, { value: 'loop', label: 'Loop' }]}
                  // Across the keys, no sound plays on after its key. What the pad does by itself stays as it is.
                  onChange={(v) => update('Change pad mode', { loop: v === 'loop' || undefined, ...(!keys && { oneShot: v === 'shot' }) })}
                />
              </div>
              <div className="dock-stack">
                <Switch label="Reverse" checked={pad.reversed === true} onChange={(on) => update('Reverse pad', { reversed: on || undefined })} />
                <Switch label="Normalise" checked={pad.normalised === true} onChange={(on) => update('Normalise pad', { normalised: on || undefined })} />
                <Switch
                  label="Own attack, release and tone" checked={own}
                  onChange={(on) => update('Change pad sound', Object.fromEntries(SHAPE.map((d) => [d.key, on ? Number(params[d.key] ?? d.default) : undefined])))}
                />
              </div>
              {own && (
                <div role="group" aria-label={`Sound of ${pad.name}`}>
                  <Params
                    defs={SHAPE} values={{ ...params, ...Object.fromEntries(SHAPE.flatMap((d) => { const v = pad[d.key as 'tone']; return v === undefined ? [] : [[d.key, v]]; })) }}
                    onChange={(d, v) => update('Change pad sound', { [d.key]: v }, d.key)} onCommit={endGesture}
                  />
                </div>
              )}
            </div>
          </>
        ) : <p className="dock-pad dim">This pad is empty. Drop a sound or an audio clip on it, load one, or record one.{!pads.length && ' Or take a ready kit from the list of sounds.'}</p>}
        <div className="dock-row dock-sampler-all">
          <Params defs={sampler.params.filter((d) => d.key !== 'pad')} values={params} onChange={(d, v) => onParam(d.key, v)} onCommit={endGesture} midi="sound" />
          {keys && pads.length > 0 && (
            <Select
              label="Pad for the keys" value={String(pads.some((p) => p.pitch === params.pad) ? params.pad : pads[0]!.pitch)}
              options={pads.map((p) => ({ value: String(p.pitch), label: `${p.name} (${noteName(p.pitch)})` }))} onChange={(v) => { onParam('pad', Number(v)); endGesture(); }}
            />
          )}
          <Button disabled={!pads.length} onClick={keep}>Save as my kit</Button>
        </div>
      </div>
    </div>
  );
}

function Slicer({ pad, duration, onCuts, onSlice }: {
  pad: SamplerPad; duration: number; onCuts(cuts: number[] | null): void; onSlice(cuts: number[]): void;
}) {
  const [how, setHow] = useState<'hits' | 'even'>('hits');
  const [sensitivity, setSensitivity] = useState(0.5);
  const [count, setCount] = useState('8');
  const find = (to: { how: 'hits' | 'even'; sensitivity: number; count: string }) => {
    const [start, end] = padPart(pad, duration);
    const buffer = audio.get(pad.assetId);
    if (to.how === 'even' || !buffer) return evenSlices(end - start, Number(to.count)).map((t) => t + start);
    const rate = buffer.sampleRate;
    const part = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).subarray(Math.floor(start * rate), Math.ceil(end * rate)));
    return findHits(part, rate, to.sensitivity, PADS.length).map((t) => t + start);
  };
  const [cuts, setCuts] = useState(() => find({ how, sensitivity, count }));
  useEffect(() => { onCuts(cuts); return () => onCuts(null); }, []);
  const set = (to: Partial<{ how: 'hits' | 'even'; sensitivity: number; count: string }>) => {
    const next = { how, sensitivity, count, ...to };
    setHow(next.how);
    setSensitivity(next.sensitivity);
    setCount(next.count);
    const found = find(next);
    setCuts(found);
    onCuts(found);
  };
  return (
    <>
      <Choice label="Where to cut" value={how} options={[{ value: 'hits', label: 'At each hit' }, { value: 'even', label: 'Evenly' }]} onChange={(v) => set({ how: v })} />
      {how === 'hits'
        ? <Knob label="Sensitivity" value={sensitivity} min={0} max={1} defaultValue={0.5} format={(v) => `${Math.round(v * 100)} %`} onChange={(v) => set({ sensitivity: v })} />
        : <Choice label="Slices" value={count} options={['2', '4', '8', '16'].map((n) => ({ value: n, label: n }))} onChange={(v) => set({ count: v })} />}
      <p className="dim">{plural(cuts.length, 'slice')}, placed from pad {noteName(PADS[0]!)} up. Pads there are replaced.</p>
      <Button onClick={() => onSlice(cuts)}>Slice across pads</Button>
    </>
  );
}
