/** Recording: microphones and instruments onto audio tracks, played notes onto instrument and drum tracks, all at once. */
import type { Asset, AudioRegion, Id, MidiRegion, Project, Track } from '../model/types.ts';
import { addRegion, addTrack, barLength, clamp, editTrack, findTrack, newAudioRegion, newMidiRegion, newTrack, regionEnd } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { type Block, joinBlocks, pickAudio, pickBlock, type Recorder, type Take } from '../engine/recorder.ts';
import type { LostTake, TakeCopy } from '../storage/db.ts';
import { createTrack, currentTrack, edit, song } from './actions.ts';
import { askSure } from './dialogs/ask.tsx';
import { newPad, setPad } from './dock/padEdits.ts';
import { stopPreview } from './dock/preview.ts';
import { allRegions, familyOf, takeAssetId } from './edits.ts';
import { countLength, plural } from './format.ts';
import { arm, armedTracks, closeInputs, inputLevel, openInput, recorder, recorders, setArmed, sourceOf, useInput } from './inputs.ts';
import { useMetronome } from './metronome.ts';
import { type Arrangement, arrange, NoteTaker, type Pass, passesOf } from './passes.ts';
import { db, leaving, onFrame, onLiveNote, player, toast, toastError, transport, useTransportState } from './session.ts';
import { storeSound } from './sounds.ts';
import { clearLoops, type CompKey, findComp, putTake, SHORTEST, SPARE, underneath } from './takes.ts';
import type { LiveTake } from './timeline/paint.ts';
import { messageOf } from './toast.ts';

export {
  arm, armedTracks, audioArmed, closeUnlessArmed, isRecording, openInput, recorder, releaseInput, setInput, useInput,
} from './inputs.ts';

/** One armed track of a recording. */
interface Part {
  track: Track;
  /** Where its sound comes in, and which channels of that. Absent when it records notes. */
  source: { recorder: Recorder; channels: readonly number[] } | null;
  notes: NoteTaker;
  levels: number[];
  /** Written to the storage while the sound comes in. Its id becomes that of the sound. */
  copy: TakeCopy | null;
}
interface Session {
  parts: Part[];
  from: number;
  /** Context time at which the song reaches `from`, after the count-in. */
  began: number;
  /** Beats of the count-in. */
  count: number;
  loopStarts: Set<number>;
  /** What each recorder in use holds, as channels of its device. */
  channels: Map<Recorder, number[]>;
  stop(): void;
}
let now: Session | null = null;
const dropCopies = (session: Session) => { for (const { copy } of session.parts) copy?.drop(); };

/** A recording that has ended, until its clips are on the tracks. When that fails, stopping again tries again. */
interface Unkept {
  session: Session;
  arrangement: Arrangement;
  live: LiveTake[];
  notes: { track: Track; region: MidiRegion }[];
  /** What the recorders have handed over. The others still have theirs. */
  takes: Map<Recorder, Take>;
  /** Recorders that got no sound at all. */
  empty: Map<Recorder, unknown>;
}
let unkept: Unkept | null = null;
const STEP = 0.02;

/** What is being recorded right now, for the timeline to draw. */
export function liveTakes(): LiveTake[] {
  if (!now) return unkept?.live ?? [];
  const position = transport.position();
  const { loop } = song();
  const start = position < now.from && loop.enabled ? loop.start : now.from;
  return position > start ? now.parts.map(({ track, levels }) => ({ trackId: track.id, start, end: position, levels, step: STEP })) : [];
}

/** Beats left of the count-in: 1 is the last one, and 0 means that the song plays or nothing is being recorded. */
export function beatsLeft(): number {
  // Until the sounds are ready, the count is still to come.
  if (!now?.began) return now?.count ?? 0;
  // Counted when the clicks are heard. The first one comes a moment after the count begins.
  const seconds = now.began - player.heard;
  return clamp(Math.ceil(seconds / countLength(song()) - 1e-6), 0, now.count);
}

/** The tracks armed by hand, or else the chosen one, or else a new one. Empty when their input can't be opened. */
async function tracksToRecord(): Promise<Track[]> {
  // They may have been deleted since, or belong to a song that was open before.
  const armed = armedTracks();
  if (armed.length !== useInput.getState().armed.length) setArmed(armed.map((t) => t.id));
  const chosen = currentTrack();
  if (armed.length && !(useInput.getState().byRecord && chosen && chosen.id !== armed[0]!.id)) {
    if (armed.some((t) => t.kind === 'audio')) await openInput();
    return armed;
  }
  const id = chosen?.id ?? createTrack('audio');
  await arm(findTrack(song(), id)!, false, true);
  return armedTracks();
}

async function start(): Promise<void> {
  if (recorders().some((r) => r.recording || r.unfinished)) throw new Error('Finish the recording on the sampler pad first.');
  stopPreview();
  const tracks = await tracksToRecord();
  if (!tracks.length) return;
  if (useTransportState.getState().playing) transport.stop();
  // Its first loop may bring another tempo, which moves the playhead.
  leaving.finish();

  const from = transport.position();
  // Without a count-in nobody warms up; a note then only came before the sound was ready.
  const ahead = () => (!session.count ? 0 : session.began ? session.began - player.heard : Infinity);
  const parts = tracks.map((track): Part => (
    { track, source: track.kind === 'audio' ? sourceOf(track.id) : null, notes: new NoteTaker(ahead), levels: [], copy: null }
  ));
  const channels: Session['channels'] = new Map();
  for (const { source } of parts) if (source) channels.set(source.recorder, [...new Set([...channels.get(source.recorder) ?? [], ...source.channels])]);
  const { countIn } = useMetronome.getState();
  const session: Session = { parts, from, began: 0, count: countIn * song().timeSignature[0], loopStarts: new Set([song().loop.start]), channels, stop: () => {} };
  const loopEnd = () => song().loop.end;
  const offNotes = onLiveNote((n) => {
    // An arpeggio runs during the count-in too, and those steps aren't part of the song.
    if (n.at === null || (n.at !== undefined && !(session.began && player.heard >= session.began))) return;
    const part = parts.find((p) => p.track.id === n.trackId && !p.source);
    const at = n.at ?? transport.position();
    if (n.on) part?.notes.on(n.pitch, n.velocity, at); else part?.notes.off(n.pitch, at, loopEnd());
  });
  const offLoop = useStudio.subscribe((s) => { session.loopStarts.add(s.project.loop.start); });
  let last = -1;
  const offFrame = onFrame(() => {
    if (useTransportState.getState().counting && !beatsLeft()) useTransportState.setState({ counting: false });
    const start = liveTakes()[0]?.start;
    const i = start === undefined ? -1 : Math.floor((transport.position() - start) / STEP);
    for (const { track, source, levels } of parts) {
      if (!source) continue;
      if (i < last) levels.length = 0;
      const { peak } = inputLevel(track.id);
      for (let k = Math.max(0, Math.min(last + 1, i)); k <= i; k++) levels[k] = peak;
    }
    last = i;
  });
  session.stop = () => { offNotes(); offLoop(); offFrame(); player.stopAtEnd = true; useTransportState.setState({ counting: false }); };
  now = session;
  player.stopAtEnd = false;
  useTransportState.setState({ recording: true, counting: session.count > 0 });
  try {
    const { id: projectId, loop } = song();
    for (const part of parts) {
      if (!part.source) continue;
      part.copy = db.copyTake({
        projectId, trackId: part.track.id, trackName: part.track.name, latency: part.source.recorder.latency, from,
        loop: loop.enabled && from < loop.end ? { start: loop.start, end: loop.end } : null,
      });
    }
    for (const [r, list] of channels) {
      const own = parts.flatMap(({ source, copy }) => (source?.recorder === r ? [{ copy: copy!, at: source.channels.map((c) => list.indexOf(c)) }] : []));
      r.start((blocks) => { for (const { copy, at } of own) copy.write(blocks.map((b) => pickBlock(b, at))); }, list);
    }
    await transport.play(from, countIn);
    const { currentTime } = player.ctx;
    session.began = currentTime + from - player.timeAt(currentTime);
    for (const { copy } of parts) copy?.note({ began: session.began });
  } catch (e) {
    now = null;
    if ([...channels.keys()].some((r) => r.recording)) closeInputs();
    for (const r of channels.keys()) r.discard();
    dropCopies(session);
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
  const loopEnd = song().loop.end;
  const { channels, began, loopStarts } = session;
  const notes = session.parts.flatMap(({ track, source, notes: taker }) => {
    const region = source ? null : notesClip(taker, position, loopEnd, track.name);
    return region ? [{ track, region }] : [];
  });
  if (channels.size && ended - began <= 0.05) {
    const stopping = Promise.allSettled([...channels.keys()].map((r) => r.stop()));
    transport.stop();
    await stopping;
    for (const r of channels.keys()) r.discard();
    dropCopies(session);
    toast({ text: 'Recording stopped before the count-in was over, so nothing was kept.' });
    return;
  }
  if (!channels.size && !notes.length) {
    transport.stop();
    toast({ text: 'No notes were played, so nothing was recorded.' });
    return;
  }
  // Asked now, because the player forgets it when playback starts again.
  const arrangement = arrange(passesOf((t) => player.timeAt(t), began, ended), loopStarts);
  unkept = { session, arrangement, live, notes, takes: new Map(), empty: new Map() };
  const keeping = keep(unkept);
  transport.stop();
  await keeping;
}

/** Put an ended recording on its tracks, all in one step. Until that has worked, it stays in `unkept`. */
async function keep(recording: Unkept): Promise<void> {
  const { session: { parts, channels, began }, arrangement, takes, empty, notes } = recording;
  let waiting: unknown;
  await Promise.all([...channels.keys()].filter((r) => !takes.has(r) && !empty.has(r)).map(async (r) => {
    try {
      takes.set(r, await r.stop());
    } catch (e) {
      if (r.unfinished) waiting ??= e; else empty.set(r, e);
    }
  }));
  if (waiting) throw waiting;
  const [nothing] = empty.values();
  if (!takes.size && !notes.length) {
    // Nothing came in, so there is nothing to try again.
    unkept = null;
    dropCopies(recording.session);
    throw nothing;
  }
  const laid: Laid[] = [];
  for (const { track, source, copy } of parts) {
    const take = source && takes.get(source.recorder);
    if (!source || !take) { copy?.drop(); continue; }
    const at = source.channels.map((c) => channels.get(source.recorder)!.indexOf(c));
    laid.push(await place(arrangement, { ...take, audio: pickAudio(take.audio, at) }, { id: copy!.id, trackId: track.id, name: track.name, began }));
  }
  commit(laid, notes);
  unkept = null;
  if (nothing) toastError(nothing);
}

/** A recording cut into clips that are ready to go on a track. */
interface Laid {
  trackId: Id;
  name: string;
  assets: Asset[];
  /** In the order they go on the track. `over` is the comp that the clip is a take of, which may begin with it. */
  clips: { region: AudioRegion; over: CompKey | null }[];
  /** What the message says about it. */
  takes: number;
  pieces: number;
  over: boolean;
}

/** `began` is when the song reached the place recording began. The same `id` on every try, so nothing is stored twice. */
async function place(arrangement: Arrangement, take: Take, { id, trackId, name, began }: { id: Id; trackId: Id; name: string; began: number }): Promise<Laid> {
  const { clips, takes, start, length } = arrangement;
  const { audio } = take;
  // Seconds into the recording at which that was.
  const lead = began - take.startedAt + take.latency;
  const out: Laid = { trackId, name, assets: [], clips: [], takes: takes.length, pieces: clips.length, over: false };
  const numbers = new Map<Id, number>();
  const nextId = (family: Id): Id => {
    const number = (numbers.get(family) ?? familyOf(song(), family).at(-1)?.number ?? 1) + 1;
    numbers.set(family, number);
    return takeAssetId(family, number, id);
  };
  const store = async (assetId: Id, label: string, sound: AudioBuffer, takeAt?: number): Promise<void> => {
    out.assets.push({ ...await storeSound(assetId, label, sound), ...(takeAt !== undefined && { takeAt }) });
  };
  /**
   * Store what a pass has between two moments of the song, and a little around it to fade with. Where there is
   * no sound the take is shorter, so that it never claims silence. Returns the offset at which `from` is heard.
   */
  const cut = async (assetId: Id, label: string, pass: Pass, from: number, to: number, zero: number): Promise<number> => {
    const begin = clamp(from, pass.start, pass.start + pass.length) - SPARE;
    const lo = Math.max(0, within(pass, begin));
    const sound = section(audio, lo, within(pass, Math.min(to, pass.start + pass.length) + SPARE));
    const offset = within(pass, from) - lo;
    await store(assetId, label, sound, from - offset - zero);
    return offset;
  };
  /** Only a recorder that began late has nothing yet where the clip begins. */
  const clip = (assetId: Id, start: number, length: number, offset: number): AudioRegion => {
    const late = Math.max(0, -offset);
    return { ...newAudioRegion(assetId, start + late, length - late, name), offset: offset + late };
  };
  /** Where in the recording the song was at `time` during a pass. */
  const within = (pass: Pass, time: number) => lead + pass.at + time - pass.start;

  let whole = false;
  for (const pass of clips) {
    const over = underneath(song(), trackId, pass.start, pass.start + pass.length);
    if (!over.length) {
      if (!whole) await store(id, name, audio, takes.length ? undefined : 0);
      whole = true;
      out.clips.push({ region: clip(id, pass.start, pass.length, within(pass, pass.start)), over: null });
      continue;
    }
    out.over = true;
    for (const { comp, from, to } of over) {
      const assetId = nextId(comp.family);
      // All of it when it stays in one piece, so that its clip can be pulled out to what came before.
      const all = over.length === 1 && clips.length === 1 && !takes.length;
      const offset = all ? within(pass, from) : await cut(assetId, name, pass, from, to, comp.zero);
      if (all) await store(assetId, name, audio, from - offset - comp.zero);
      out.clips.push({ region: clip(assetId, from, to - from, offset), over: comp });
    }
  }
  if (takes.length) {
    const over = underneath(song(), trackId, start, start + length);
    out.over ||= over.length > 0;
    // Stopped before the middle of another round, most likely a little late: the last whole one stays what is heard.
    const last = takes.at(-1)!;
    const late = last.length < length / 2 - 1e-3
      && takes.some((t) => t.start <= start + 1e-3 && t.start + t.length >= start + length - 1e-3);
    const sections: { comp: CompKey; from: number; to: number }[] = over.length ? over : [{ comp: { trackId, family: id, zero: start }, from: start, to: start + length }];
    for (const { comp, from, to } of sections) {
      for (const [i, pass] of takes.entries()) {
        // Each round replaces only what it went over, so that everywhere the newest one with sound is heard.
        const [a, b] = [Math.max(from, pass.start), Math.min(to, pass.start + pass.length)];
        if (b - a < SHORTEST) continue;
        const assetId = over.length ? nextId(comp.family) : takeAssetId(id, i + 1);
        const offset = await cut(assetId, `${name} take ${i + 1}`, pass, a, b, comp.zero);
        if (!(late && pass === last)) out.clips.push({ region: clip(assetId, a, b - a, offset), over: comp });
      }
    }
  }
  return out;
}

/** Everything that was recorded together, as one step to undo. */
function commit(laid: readonly Laid[], notes: Unkept['notes'] = []): void {
  // A track may have been deleted while recording; the sound still deserves a place.
  const targets = laid.map((x) => {
    const track = findTrack(song(), x.trackId);
    return track?.kind === 'audio' ? { track, made: false } : { track: newTrack('audio', x.name), made: true };
  });
  edit('Record', (p) => {
    laid.forEach(({ assets, clips }, i) => {
      const { track, made } = targets[i]!;
      if (made) p = addTrack(p, track);
      p = { ...p, assets: { ...p.assets, ...Object.fromEntries(assets.map((a) => [a.id, a])) } };
      for (const { region, over } of clips) {
        p = clearLoops(p, track.id, region.start, regionEnd(region));
        const comp = over && findComp(p, { ...over, trackId: track.id });
        p = comp ? putTake(p, comp, region.assetId, region.start, region.start + region.duration, region) : addRegion(p, track.id, region);
      }
    });
    return notes.reduce((q: Project, { track, region }) => addRegion(q, track.id, region), p);
  });
  const first = targets[0]?.track ?? notes[0]?.track;
  // A later round may have taken the whole place of an earlier one.
  const there = new Set(allRegions(song()).map((r) => r.id));
  useStudio.getState().selectRegions([...laid.flatMap((x) => x.clips.map((c) => c.region.id)), ...notes.map((n) => n.region.id)].filter((id) => there.has(id)), first?.id);

  const takes = Math.max(0, ...laid.map((x) => x.takes));
  const pieces = Math.max(0, ...laid.map((x) => x.pieces));
  if (takes) toast({ text: `Recorded ${plural(takes, 'take')}. Open them at the top right of the clip to choose the best parts.` });
  else if (laid.some((x) => x.over)) toast({ text: 'Recorded as a new take. Open the takes at the top right of the clip to choose the best parts.' });
  else if (pieces > 1) toast({ text: `Playback stopped for a moment while recording, so the recording is in ${pieces} clips.` });
}

export function keepPadAsTrack(asset: Asset): void {
  const region = newAudioRegion(asset.id, 0, asset.duration!, asset.name);
  commit([{ trackId: '', name: asset.name, assets: [asset], clips: [{ region, over: null }], takes: 0, pieces: 1, over: false }]);
}

/** From one second of a recording to another, or to its end. */
function section(source: AudioBuffer, from: number, to: number): AudioBuffer {
  const { sampleRate, numberOfChannels } = source;
  const a = Math.round(from * sampleRate);
  const b = Math.min(source.length, Math.round(to * sampleRate));
  const out = new AudioBuffer({ length: Math.max(1, b - a), numberOfChannels, sampleRate });
  if (b > a) for (let c = 0; c < numberOfChannels; c++) out.copyToChannel(source.getChannelData(c).subarray(a, b), c);
  return out;
}

/** The notes that were played, in whole bars. */
function notesClip(taker: NoteTaker, position: number, loopEnd: number, name: string): MidiRegion | null {
  const notes = taker.finish(position, loopEnd);
  if (!notes.length) return null;
  const bar = barLength(song());
  const start = Math.floor(Math.min(...notes.map((n) => n.start)) / bar + 1e-6) * bar;
  const end = Math.ceil(Math.max(...notes.map((n) => n.start + n.duration)) / bar - 1e-6) * bar;
  return newMidiRegion(start, Math.max(bar, end - start), notes.map((n) => ({ ...n, start: n.start - start })), name);
}

let busy: Promise<void> | null = null;
/** Removes the message about a recording that could not be kept. */
let settle = () => {};

/** R: start or stop recording, or try again to keep one that could not be kept. */
export async function toggleRecording(): Promise<void> {
  if (busy) return;
  const { padTake } = useTransportState.getState();
  if (padTake) return padTake();
  const job = now ? finish(now) : unkept ? keep(unkept) : null;
  // The last sound is still on its way in, but for whoever pressed Stop it is over.
  if (job) useTransportState.setState({ finishing: true });
  // Until the clips are on their tracks, it still counts as recording: leaving now would lose it.
  busy = job ? job.catch(refused).finally(() => { useTransportState.setState({ finishing: false }); if (!unkept) over(); }) : start().catch(toastError);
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
  closeInputs();
  settle();
  settle = toast({
    // While a recorder has it, its own message says what to do.
    text: recorders().some((r) => r.unfinished) ? messageOf(error) : `${messageOf(error)} The recording is still here. Press Record to try again.`, tone: 'error',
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
  for (const r of recorders()) r.discard();
  dropCopies(waiting.session);
  over();
  toast({ text: 'The recording was discarded.' });
}

/** An input was unplugged. */
export async function inputLost(): Promise<void> {
  toast({ text: 'The microphone was disconnected. What was recorded until then is kept.', tone: 'error' });
  await busy;
  if (now || (recorder.recording && useTransportState.getState().padTake)) await toggleRecording();
  // Two inputs can go at once, and the other call may be finishing the recording.
  await busy;
  // The next recording asks for a microphone again.
  closeInputs();
}

// --- After a crash --------------------------------------------------------------------------

export interface LostRecording {
  /** Says what it is: 'A recording from 14:32 wasn\'t finished.' */
  text: string;
  /** Put it where it was recorded. It stays on offer until the song has been saved with it. */
  keep(): Promise<void>;
  discard(): Promise<void>;
}

/** Recordings of the open song that a crash or a closed tab cut off, the newest first. Ask once the song is open. */
export async function lostRecordings(): Promise<LostRecording[]> {
  return (await db.lostTakes(song().id)).map((take) => ({
    text: `A recording from ${whenever(take.startedAt)} wasn't finished.`,
    keep: () => recover(take),
    discard: () => db.dropTake(take.id),
  }));
}
const whenever = (at: number): string => {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, today ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
};

async function recover(lost: LostTake): Promise<void> {
  if (song().id !== lost.projectId) throw new Error('This recording belongs to another song. Open that song to keep it.');
  const pieces = await db.takePieces<Block[]>(lost.id);
  if (song().id !== lost.projectId) throw new Error('Open the original song to keep this recording.');
  const sound = joinBlocks(player.ctx, pieces.flat());
  if (!sound) throw new Error('Nothing is left of this recording.');
  const { id, trackId, trackName, pad, latency, from = 0, began = sound.startedAt, loop } = lost;
  const { startedAt, audio: { duration } } = sound;
  if (pad !== undefined) {
    const asset = await storeSound(id, trackName, sound.audio);
    if (findTrack(song(), trackId)?.instrument?.id !== 'sampler') return keepPadAsTrack(asset);
    edit('Record', (p) => editTrack({ ...p, assets: { ...p.assets, [id]: asset } }, trackId, (t) => (
      { ...t, instrument: { ...t.instrument!, pads: setPad(t.instrument!.pads ?? [], newPad(pad, id, asset.name)) } }
    )));
    return;
  }
  const ended = startedAt + duration - latency;
  if (ended - began <= 0.05) {
    await db.dropTake(id);
    toast({ text: 'That recording stopped before the count-in was over, so there was nothing to keep.' });
    return;
  }
  const timeAt = (t: number) => {
    const time = from + t - began;
    return loop && time >= loop.end ? loop.start + (time - loop.start) % (loop.end - loop.start) : time;
  };
  commit([await place(arrange(passesOf(timeAt, began, ended), loop ? [loop.start] : []), { ...sound, latency }, { id, trackId, name: trackName, began })]);
}
