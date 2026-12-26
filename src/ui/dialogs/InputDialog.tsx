/** Choose and check where a track records from, and how you hear yourself. */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { InputDevice } from '../../engine/recorder.ts';
import type { Track } from '../../model/types.ts';
import { findTrack } from '../../model/ops.ts';
import { run, song } from '../actions.ts';
import { Button, Dialog, type MenuItem, Meter, NumberField, openMenu, Select, Switch } from '../controls.tsx';
import { Choice } from '../dock/shared.tsx';
import {
  armedTracks, correctionKey, correctionOf, inputLevel, inputOf, lookAt, monitorDelay, type Monitoring, monitoringOf, needsTest, recorder, setInput, setMonitoring, setTrackInput,
  type TrackInput, useInput,
} from '../inputs.ts';
import { player } from '../session.ts';
import { messageOf } from '../toast.ts';
import { holdMicrophone } from '../wake.ts';
import { closeDialog, showDialog } from './ask.tsx';
import { LatencyTest } from './LatencyTest.tsx';

const MONITORING: readonly { value: Monitoring; label: string }[] = [
  { value: 'off', label: 'Off' }, { value: 'direct', label: 'Direct' }, { value: 'effects', label: 'With effects' },
];
const key = (channels: readonly number[]) => channels.join();

/** Every channel by itself, and neighbours as stereo. */
export function channelChoices(count: number): { channels: number[]; label: string }[] {
  const each = Array.from({ length: count }, (_, i) => i);
  return [
    ...each.map((i) => ({ channels: [i], label: `Channel ${i + 1}` })),
    ...each.filter((i) => i % 2 === 0 && i + 1 < count).map((i) => ({ channels: [i, i + 1], label: `Channels ${i + 1} and ${i + 2}, stereo` })),
  ];
}
/** The channels to choose from. Most browsers say how many there are, but not all, and not before the microphone is allowed. */
function choicesFor(input: TrackInput, devices: readonly InputDevice[]) {
  const device = devices.find((d) => d.id === (input.deviceId || 'default'));
  return channelChoices(Math.max(device?.channels ?? 2, ...input.channels.map((c) => c + 1)));
}
const deviceChoices = (devices: readonly InputDevice[]) => [
  { value: '', label: 'The default input' }, ...devices.filter((d) => d.id && d.id !== 'default').map((d) => ({ value: d.id, label: d.name })),
];

/** The menu of the arm button. */
export async function openInputMenu(at: { x: number; y: number } | Element, track: Track): Promise<void> {
  const devices = await recorder.devices().catch(() => []);
  const input = inputOf(track.id);
  const { several } = useInput.getState();
  const items: MenuItem[] = [
    { heading: 'Record from' },
    ...deviceChoices(devices).map(({ value, label }) => ({
      label, checked: value === input.deviceId, run: () => run(setTrackInput(track.id, { deviceId: value, channels: value === input.deviceId ? input.channels : [0] })),
    })),
    'line',
    ...choicesFor(input, devices).map(({ channels, label }) => ({
      label, checked: key(channels) === key(input.channels), run: () => run(setTrackInput(track.id, { deviceId: input.deviceId, channels })),
    })),
    'line', { heading: 'Hear yourself' },
    ...MONITORING.map(({ value, label }) => ({ label, checked: value === monitoringOf(track.id), run: () => setMonitoring([track.id], value) })),
    'line',
    { label: 'Record several tracks at once', ...(several && { checked: true }), run: () => run(setInput({ several: !several })) },
    { label: 'Recording input', icon: 'mic', run: () => showDialog(<InputDialog trackId={track.id} />) },
  ];
  openMenu(at, items, `Input of ${track.name}`);
}

const LATE = 0.03;
const SLOW = 0.01;
const ms = (seconds: number) => `${Math.round(seconds * 1000)} ms`;

/** Whether and how you hear yourself on a track, and how late that is. */
export function HearYourself({ trackId }: { trackId: string }) {
  const monitoring = useInput((s) => monitoringOf(trackId, s));
  const armed = useInput((s) => s.armed);
  const every = useInput((s) => s.monitoring);
  const audio = armedTracks().filter((t) => t.kind === 'audio').map((t) => t.id);
  const [delay, setDelay] = useState<ReturnType<typeof monitorDelay>>(null);
  useEffect(() => {
    const look = () => setDelay(monitorDelay(trackId));
    look();
    if (monitoring === 'off') return undefined;
    const timer = setInterval(look, 500);
    return () => clearInterval(timer);
  }, [monitoring, trackId]);
  const slow = delay?.causes.filter((c) => c.seconds > SLOW) ?? [];
  const equipment = delay ? delay.total - delay.effects : 0;
  return (
    <div className="hear">
      <span>Hear yourself (use headphones, or it howls)</span>
      <Choice label="Hear yourself" value={monitoring} options={MONITORING} onChange={(value) => setMonitoring([trackId], value)} />
      {audio.length > 1 && audio.includes(trackId) && (
        <>
          <Button onClick={() => setMonitoring(audio, monitoring)}>Use this for all {audio.length} armed tracks</Button>
          <p className="dim" role="status">{audio.every((id) => (every[id] ?? 'off') === monitoring) && 'All armed tracks are set to this.'}</p>
        </>
      )}
      {monitoring !== 'off' && !delay && !armed.includes(trackId) && <p className="dim">You hear yourself once the track is armed.</p>}
      {monitoring !== 'off' && delay && (
        <p className="dim num">
          {ms(delay.total)} late{delay.effects > 0.0005 && `: ${ms(equipment)} from your equipment and ${ms(delay.effects)} from the effects`}
        </p>
      )}
      {slow.length > 0 && <p>{slow.map((c) => `${c.name} adds ${ms(c.seconds)}.`).join(' ')}</p>}
      {delay && delay.total > LATE && (
        <p className="hear-late" role="status">
          That is late enough to put you off.{slow.length > 0 && ' Turn that effect off while you record, or choose Direct.'}
          {equipment > LATE / 2 && ' Wired headphones and an audio interface help. Bluetooth makes it much later.'}
          {player.safe && ' Safe sound makes it later too.'}
        </p>
      )}
      {monitoring === 'effects' && <p className="dim">The effects are only heard. The recording stays without them, so you can change them later.</p>}
    </div>
  );
}

/** The inputs there are, what went wrong with them, and the microphone itself for as long as `listening` is on. */
function useInputs(trackId: string, listening: boolean) {
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [error, setError] = useState('');
  const check = (job: Promise<void>) => { setError(''); job.catch((e) => setError(messageOf(e))); };
  useEffect(() => {
    if (!listening) {
      // Without the browser's permission the names stay unknown, which is no reason to ask for it here.
      void recorder.devices().then(setDevices, () => {});
      return undefined;
    }
    holdMicrophone(true);
    check((async () => {
      await lookAt(trackId);
      // Names are only known once the browser has allowed the microphone.
      setDevices(await recorder.devices());
    })());
    return () => { void lookAt(null).catch(() => {}); holdMicrophone(false); };
  }, [trackId, listening]);
  return { devices, error, check };
}

/** Where a track records from, how loud that is, and how you hear yourself. */
function InputFields({ trackId, devices, check, children }: { trackId: string; devices: InputDevice[]; check(job: Promise<void>): void; children?: ReactNode }) {
  const input = useInput(useShallow((s) => inputOf(trackId, s)));
  const set = (change: Partial<TrackInput>) => check(setTrackInput(trackId, { deviceId: input.deviceId, channels: input.channels, ...change }));
  return (
    <>
      <Select label="Input" value={input.deviceId} onChange={(deviceId) => set({ deviceId, channels: [0] })} options={deviceChoices(devices)} />
      <Select
        label="Channel" value={key(input.channels)} onChange={(value) => set({ channels: value.split(',').map(Number) })}
        options={choicesFor(input, devices).map((c) => ({ value: key(c.channels), label: c.label }))}
      />
      <Meter read={() => inputLevel(trackId)} label="Input level" />
      {children}
      <HearYourself trackId={trackId} />
    </>
  );
}

/** Beside a voice's tuning. The microphone stays closed until the track is armed or its level is asked for. */
export function InputColumn({ trackId }: { trackId: string }) {
  const armed = useInput((s) => s.armed.includes(trackId));
  const [listening, setListening] = useState(false);
  const { devices, error, check } = useInputs(trackId, listening);
  return (
    <section className="dock-input form" aria-label="Input">
      <InputFields trackId={trackId} devices={devices} check={check}>
        {(!armed || listening) && <Switch label="Check the level" checked={listening} onChange={setListening} />}
      </InputFields>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}

export function InputDialog({ trackId }: { trackId: string }) {
  const all = useInput();
  const input = inputOf(trackId, all);
  const { devices, error, check } = useInputs(trackId, true);
  const correct = (value: number) => check(setInput({ calibration: { ...all.calibration, [correctionKey(input.deviceId)]: value / 1000 } }));
  return (
    <Dialog title={`Input of ${findTrack(song(), trackId)?.name ?? 'the track'}`} onClose={closeDialog}>
      <div className="form">
        <InputFields trackId={trackId} devices={devices} check={check} />
        <Switch label="Record several tracks at once" checked={all.several} onChange={(several) => check(setInput({ several }))} />
        <p className="dim">{all.several ? 'Arming a track leaves the others armed.' : 'Arming a track lets go of the others, unless you hold Ctrl or Cmd, or hold your finger on the button.'}</p>
        <NumberField label="Timing correction" value={correctionOf(input.deviceId, all) * 1000} min={-200} max={750} digits={0} unit="ms" onChange={correct} />
        <p className="dim">Recordings are lined up by the delay your equipment reports. If they still land late, raise this; if early, lower it. Or let the test find it.</p>
        {needsTest(input.deviceId, all) && <p>The delay hasn't been tested since safe sound was switched, so recordings may land early or late. Let the test check it.</p>}
        <LatencyTest key={`${input.deviceId} ${key(input.channels)}`} trackId={trackId} />
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      <div className="ctl-dialog-actions"><Button primary onClick={closeDialog}>Done</Button></div>
    </Dialog>
  );
}
