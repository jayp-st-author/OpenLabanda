/** Recording: a microphone onto audio tracks, played notes onto instrument and drum tracks. */
import { create } from 'zustand';
import type { Asset, AudioRegion, Id, Track } from '../model/types.ts';
import { addRegion, barLength, findTrack, newAudioRegion, newId, newMidiRegion } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { Recorder, type Take } from '../engine/recorder.ts';
import { createTrack, currentTrack, edit, song } from './actions.ts';
import { askSure } from './dialogs/ask.tsx';
import { takeAssetId } from './edits.ts';
import { plural } from './format.ts';
import { startMidi } from './midi-input.ts';
import { type Arrangement, arrange, NoteTaker, passesOf } from './passes.ts';
import { onFrame, onLiveNote, player, toast, toastError, transport, useTransportState } from './session.ts';
import { storeSound } from './sounds.ts';
import type { LiveTake } from './timeline/paint.ts';
import { messageOf } from './toast.ts';

export const recorder = new Recorder(player.ctx);

interface Input {
  /** The track that R records onto. */
  armedId: Id | null;
  deviceId: string;
  stereo: boolean;
  monitoring: boolean;
  /** Seconds, for equipment that reports its delay wrongly. */
  calibration: number;
}
const saved = (() => {
  try { return JSON.parse(localStorage.getItem('openlab:input') ?? '{}') as Partial<Input>; } catch { return {}; }
})();
export const useInput = create<Input>(() => ({ deviceId: '', stereo: false, calibration: 0, ...saved, armedId: null, monitoring: false }));

export async function openInput(): Promise<void> {
  // The recorder has room for one recording, and the next would take the place of this one.
  if (unkept) throw new Error('A recording is still waiting to be kept. Stop it again or discard it first.');
  const { deviceId, stereo, monitoring, calibration } = useInput.getState();
  await recorder.open({ deviceId: deviceId || undefined, channels: stereo ? 2 : 1 });
  recorder.monitoring = monitoring;
  recorder.calibration = calibration;
}

/** Change the input and remember it on this computer. */
export async function setInput(change: Partial<Omit<Input, 'armedId'>>): Promise<void> {
  useInput.setState(change);
  const { deviceId, stereo, calibration, monitoring } = useInput.getState();
  localStorage.setItem('openlab:input', JSON.stringify({ deviceId, stereo, calibration }));
  if (recorder.isOpen && ('deviceId' in change || 'stereo' in change)) await openInput();
  recorder.monitoring = monitoring;
  recorder.calibration = calibration;
}

export async function arm(track: Track | null): Promise<void> {
  if (useTransportState.getState().recording) return;
  const same = !track || useInput.getState().armedId === track.id;
  useInput.setState({ armedId: same ? null : track.id });
  if (same || track.kind !== 'audio') recorder.close();
  if (same) return;
  try {
    if (track.kind === 'audio') await openInput(); else await startMidi();
  } catch (e) {
    if (track.kind === 'audio') useInput.setState({ armedId: null });
    toastError(e);
  }
}

/** A song recording, up to its clip being on the track, or one for a sampler pad. */
export const isRecording = (): boolean => useTransportState.getState().recording || recorder.recording;

/** Let go of the microphone and forget the armed track, because the song they were for is going. */
export function releaseInput(): void {
  useInput.setState({ armedId: null, monitoring: false });
  recorder.monitoring = false;
  recorder.close();
}
/** Without an armed audio track, nobody needs the microphone once the input dialog is closed. */
export function closeUnlessArmed(): void {
  if (findTrack(song(), useInput.getState().armedId ?? '')?.kind !== 'audio') recorder.close();
}
useStudio.subscribe((s, old) => {
  const { armedId } = useInput.getState();
  // While recording, the sound is kept even if its track is deleted.
  if (armedId && s.project !== old.project && !findTrack(s.project, armedId) && !recorder.recording) releaseInput();
});

interface Session {
  track: Track;
  from: number;
  /** Context time at which the song reaches `from`, after the count-in. */
  began: number;
  loopStarts: Set<number>;
  notes: NoteTaker;
  levels: number[];
  stop(): void;
}
let now: Session | null = null;

/** A recording that has ended, until its clip is on the track. When that fails, stopping again tries again. */
interface Unkept extends Arrangement {
  session: Session;
  /** The same on every try, so sounds that were already stored are not stored twice. */
  id: Id;
  live: LiveTake[];
  /** Absent while the recorder still has it. */
  take?: Take;
}
let unkept: Unkept | null = null;
const STEP = 0.02;

/** What is being recorded right now, for the timeline to draw. */
export function liveTakes(): LiveTake[] {
  if (!now) return unkept?.live ?? [];
  const position = transport.position();
  const { loop } = song();
  const start = position < now.from && loop.enabled ? loop.start : now.from;
  return position > start ? [{ trackId: now.track.id, start, end: position, levels: now.levels, step: STEP }] : [];
}

async function start(): Promise<void> {
  // The armed track may have been deleted since, or belong to a song that was open before.
  const armed = findTrack(song(), useInput.getState().armedId ?? '');
  if (!armed) useInput.setState({ armedId: null });
  const track = armed ?? currentTrack() ?? findTrack(song(), createTrack('audio'))!;
  const { id } = track;
  const sound = track.kind === 'audio';
  if (useInput.getState().armedId !== id) {
    await arm(track);
    if (useInput.getState().armedId !== id) return;
  } else if (sound && !recorder.isOpen) await openInput();
  if (useTransportState.getState().playing) transport.stop();

  const from = transport.position();
  const session: Session = { track, from, began: 0, loopStarts: new Set([song().loop.start]), notes: new NoteTaker(), levels: [], stop: () => {} };
  const loopEnd = () => song().loop.end;
  const offNotes = onLiveNote((n) => {
    if (n.trackId !== id) return;
    if (n.on) session.notes.on(n.pitch, n.velocity, transport.position()); else session.notes.off(n.pitch, transport.position(), loopEnd());
  });
  const offLoop = useStudio.subscribe((s) => { session.loopStarts.add(s.project.loop.start); });
  let last = -1;
  const offFrame = onFrame(() => {
    if (!sound) return;
    const start = liveTakes()[0]?.start;
    const i = start === undefined ? -1 : Math.floor((transport.position() - start) / STEP);
    if (i < last) session.levels.length = 0;
    const { peak } = recorder.level();
    for (let k = Math.max(0, Math.min(last + 1, i)); k <= i; k++) session.levels[k] = peak;
    last = i;
  });
  session.stop = () => { offNotes(); offLoop(); offFrame(); player.stopAtEnd = true; };
  now = session;
  player.stopAtEnd = false;
  useTransportState.setState({ recording: true });
  try {
    if (sound) recorder.start();
    await transport.play(from, useTransportState.getState().countIn ? 1 : 0);
    const { currentTime } = player.ctx;
    session.began = currentTime + from - player.timeAt(currentTime);
  } catch (e) {
    now = null;
    session.stop();
    transport.stop();
    useTransportState.setState({ recording: false });
    throw e;
  }
}

async function finish(session: Session): Promise<void> {
  const live = liveTakes();
  now = null;
  session.stop();
  const position = transport.position();
  const ended = player.ctx.currentTime;
  const { loop } = song();
  if (session.track.kind !== 'audio') {
    transport.stop();
    keepNotes(session, position, loop.end);
    return;
  }
  // Asked now, because the player forgets it when playback starts again.
  const arrangement = arrange(passesOf((t) => player.timeAt(t), session.began, ended), session.loopStarts);
  if (ended - session.began <= 0.05) {
    const stopping = recorder.stop();
    transport.stop();
    await stopping.catch(console.error);
    toast({ text: 'Recording stopped before the count-in was over, so nothing was kept.' });
    return;
  }
  unkept = { ...arrangement, session, id: newId(), live };
  const keeping = keep(unkept);
  transport.stop();
  await keeping;
}

/** Put an ended recording on its track. Until that has worked, it stays in `unkept`. */
async function keep(recording: Unkept): Promise<void> {
  const { session, clips, takes, start, length, id } = recording;
  const take = recording.take ??= await recorder.stop();
  // Seconds into the recording at which the song reached the place recording began.
  const lead = session.began - take.startedAt + take.latency;
  const { name } = session.track;
  const assets: Asset[] = [];
  const regions: AudioRegion[] = [];
  if (clips.length) {
    const asset = await storeSound(id, name, take.audio);
    assets.push(asset);
    regions.push(...clips.map((pass) => ({ ...newAudioRegion(asset.id, pass.start, pass.length, name), offset: lead + pass.at })));
  }
  // Every take covers the whole loop, so switching between takes never moves anything.
  for (const [i, pass] of takes.entries()) {
    const buffer = section(take.audio, lead + pass.at - (pass.start - start), length, lead + pass.at, lead + pass.at + pass.length);
    assets.push(await storeSound(takeAssetId(id, i + 1), `${name} take ${i + 1}`, buffer));
  }
  if (takes.length) regions.push(newAudioRegion(assets.at(-1)!.id, start, length, name));
  addClips(session.track.id, assets, regions);
  unkept = null;
  if (takes.length) toast({ text: `Recorded ${plural(takes.length, 'take')}. Choose between them at the top right of the clip.` });
  else if (clips.length > 1) toast({ text: `Playback stopped for a moment while recording, so the recording is in ${clips.length} clips.` });
}

function addClips(trackId: Id, assets: Asset[], regions: AudioRegion[]): void {
  edit('Record', (p) => {
    // The track may have been deleted while recording; the sound still deserves a place.
    const known = findTrack(p, trackId);
    const next = { ...p, assets: { ...p.assets, ...Object.fromEntries(assets.map((a) => [a.id, a])) } };
    return known ? regions.reduce((q, r) => addRegion(q, trackId, r), next) : next;
  });
  useStudio.getState().selectRegions(regions.map((r) => r.id), trackId);
}

/** `length` seconds from `from`, silent outside `[lo, hi]` and outside the recording. */
function section(source: AudioBuffer, from: number, length: number, lo: number, hi: number): AudioBuffer {
  const rate = source.sampleRate;
  const out = new AudioBuffer({ length: Math.max(1, Math.round(length * rate)), numberOfChannels: source.numberOfChannels, sampleRate: rate });
  const start = Math.round(from * rate);
  const a = Math.max(0, start, Math.round(lo * rate));
  const b = Math.min(source.length, start + out.length, Math.round(hi * rate));
  if (b > a) for (let c = 0; c < out.numberOfChannels; c++) out.copyToChannel(source.getChannelData(c).slice(a, b), c, a - start);
  return out;
}

function keepNotes(session: Session, position: number, loopEnd: number): void {
  const notes = session.notes.finish(position, loopEnd);
  if (!notes.length) { toast({ text: 'No notes were played, so nothing was recorded.' }); return; }
  const bar = barLength(song());
  const start = Math.floor(Math.min(...notes.map((n) => n.start)) / bar + 1e-6) * bar;
  const end = Math.ceil(Math.max(...notes.map((n) => n.start + n.duration)) / bar - 1e-6) * bar;
  const region = newMidiRegion(start, Math.max(bar, end - start), notes.map((n) => ({ ...n, start: n.start - start })), session.track.name);
  edit('Record', (p) => addRegion(p, session.track.id, region));
  useStudio.getState().selectRegions([region.id], session.track.id);
}

let busy: Promise<void> | null = null;
/** Removes the message about a recording that could not be kept. */
let settle = () => {};

/** R: start or stop recording, or try again to keep one that could not be kept. */
export async function toggleRecording(): Promise<void> {
  if (busy) return;
  const job = now ? finish(now) : unkept ? keep(unkept) : null;
  // Until the clip is on its track, it still counts as recording: leaving now would lose it.
  busy = job ? job.catch(refused).finally(() => { if (!unkept) over(); }) : start().catch(toastError);
  await busy;
  busy = null;
}
function over(): void {
  settle();
  useTransportState.setState({ recording: false });
}

function refused(error: unknown): void {
  const waiting = unkept;
  if (!waiting) { toastError(error); return; }
  console.error(error);
  // Nothing else may record until this one is kept, and `openInput` sees to that.
  recorder.close();
  settle = toast({
    // While the recorder has it, its own message says what to do.
    text: waiting.take ? `${messageOf(error)} The recording is still here: press R to try again.` : messageOf(error), tone: 'error',
    actions: [{ label: 'Discard the recording', run: () => askSure({
      title: 'Discard the recording?', text: 'What you just recorded will be gone. This can\'t be undone.', action: 'Discard the recording',
      done: () => void discard(waiting),
    }) }],
  });
}
async function discard(waiting: Unkept): Promise<void> {
  // Another try may be under way, and may work.
  await busy;
  if (unkept !== waiting) return;
  unkept = null;
  over();
  toast({ text: 'The recording was discarded.' });
}

async function lost(): Promise<void> {
  toast({ text: 'The microphone was disconnected. What was recorded until then is kept.', tone: 'error' });
  await busy;
  if (now) await toggleRecording();
  // The next recording asks for a microphone again.
  recorder.close();
}
recorder.onLost = () => void lost();
