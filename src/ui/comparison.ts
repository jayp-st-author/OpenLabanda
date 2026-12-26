/** How close our mixer alone comes to BandLab's own mix of an imported song, and listening to one against the other. */
import { create } from 'zustand';
import type { Id, Project } from '../model/types.ts';
import { compareMixes, type Comparison } from '../engine/compare.ts';
import { renderProject } from '../engine/offline.ts';
import type { AudioSource } from '../engine/regions.ts';
import { restFits } from '../engine/rest.ts';
import { withSums } from '../import/lanes.ts';
import { soundSignature, usableMix } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { restMeasured, useRestProgress } from './rest-watch.ts';
import { audio, holdTracks, player, syncPlayer, tracksOnly, transport } from './session.ts';
import { messageOf } from './toast.ts';

interface State {
  /** The version of the song that all of this belongs to; see `versionOf`. */
  version: string | null;
  working: { text: string; fraction: number } | null;
  /** Our mixer alone. */
  result: Comparison | null;
  /** The song had already been changed when `result` was measured, so that counts the changes as well. */
  edited: boolean;
  /** What a change doesn't touch: our mixer with the rest of BandLab's mix. */
  kept: Comparison | null;
  error: string;
  side: 'openlab' | 'bandlab';
  playing: boolean;
}
export const useComparison = create<State>(() => ({ version: null, working: null, result: null, edited: false, kept: null, error: '', side: 'openlab', playing: false }));

type Heard = Pick<Comparison, 'loudnessDifferenceDb' | 'correlation' | 'residualDb' | 'worst'>;
/** Nobody hears a difference that stays below these, in dB against the mix: over the song, and in its worst second. */
const UNHEARD = { song: -60, second: -40 };
/** Never calls two mixes the same because their loudness and shape agree: what is left between them counts. */
export function verdict({ loudnessDifferenceDb: loudness, correlation, residualDb, worst }: Heard): string {
  if (residualDb <= UNHEARD.song && (worst[0]?.residualDb ?? -Infinity) <= UNHEARD.second) return 'the same as BandLab\'s mix';
  if (Math.abs(loudness) <= 0.5 && correlation > 0.97) return 'very close to BandLab\'s mix, but not the same';
  if (Math.abs(loudness) <= 1.5 && correlation > 0.9) return 'close to BandLab\'s mix, with differences you can hear';
  return 'different from BandLab\'s mix';
}

let mixdown: { id: Id; buffer: AudioBuffer } | null = null;
async function loadMixdown(id: Id): Promise<AudioBuffer> {
  // Held here, because the audio store lets go of sounds that no track uses.
  if (mixdown?.id !== id) mixdown = { id, buffer: await audio.load(id) };
  return mixdown.buffer;
}

let running: AbortController | null = null;
/** Stop comparing at once, for a song that is on its way out or a report that was closed. */
export function stopComparing(): void {
  running?.abort();
  running = null;
  useComparison.setState({ working: null });
}
/** What the numbers depend on: the song's sound, and its master fader, which `soundSignature` leaves out. */
const versionOf = (p: Project): string => `${p.id} ${p.masterVolume} ${soundSignature(p)}`;
/** Whether what is there, or being measured, belongs to the song as it is now. */
export const isCurrent = (p: Project): boolean => useComparison.getState().version === versionOf(p);
// The numbers of a song that has just changed would be of no use. An open report begins again by itself.
useStudio.subscribe((s, old) => { if (running && s.project !== old.project && !isCurrent(s.project)) stopComparing(); });

/** The untouched song, played as it is after a change. Null as long as nothing keeps BandLab's sound then. */
const asChanged = (p: Project): Project | null => (
  p.exactMix && usableMix(p) && restFits(p) ? { ...p, masterVolume: p.exactMix.masterVolume, exactMix: { ...p.exactMix, signature: '' } } : null
);
/** Whether there are numbers for this version of the song. */
export const isCompared = (p: Project): boolean => isCurrent(p) && !!useComparison.getState().result;
/** Whether there is anything to measure that hasn't been yet. */
export const uncompared = (p: Project): boolean => (
  !!p.origin?.mixdownAssetId && (!isCompared(p) || (!useComparison.getState().kept && !!asChanged(p)))
);

export async function compareWithMixdown(): Promise<void> {
  const { project } = useStudio.getState();
  const id = project.origin?.mixdownAssetId;
  if (!id || running) return;
  const control = running = new AbortController();
  const { signal } = control;
  const mine = () => running === control;
  const known = isCompared(project);
  useComparison.setState({ version: versionOf(project), error: '', working: { text: 'Loading sounds', fraction: 0 }, ...(known ? {} : { result: null, kept: null }) });
  const release = holdTracks();
  const learning = () => {
    if (mine()) useComparison.setState({ working: { text: 'Working out how to keep BandLab\'s sound after a change', fraction: useRestProgress.getState().percent / 100 } });
  };
  const off = useRestProgress.subscribe(learning);
  try {
    // An edit needs that, and only the report needs these numbers. Both at once would take turns, and the edit wait for them.
    await Promise.race([restMeasured(), new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }); })]);
    off();
    await syncPlayer();
    const theirs = await loadMixdown(id);
    signal.throwIfAborted();
    const measure = async (p: Project, sounds: AudioSource, text: string) => {
      // BandLab's mix doesn't have the song's fade-out.
      const ours = await renderProject({ ...p, fadeOut: undefined }, sounds, {
        signal, onProgress: (fraction) => { if (mine()) useComparison.setState({ working: { text, fraction } }); },
      });
      return withSums(theirs.sampleRate, (sums) => compareMixes(ours, theirs, signal, { sums: sums.offsets }), signal);
    };
    if (!useComparison.getState().result) {
      const result = await measure(tracksOnly(project), audio, 'Playing the tracks through our mixer to compare it with BandLab\'s');
      if (mine()) useComparison.setState({ result, edited: !usableMix(project) || project.masterVolume !== project.exactMix!.masterVolume });
    }
    const changed = asChanged(useStudio.getState().project);
    if (changed && !useComparison.getState().kept) {
      // Loaded by itself, because while the report is open the player only has the tracks.
      await audio.load(changed.exactMix!.rest!.assetId);
      const kept = await measure(changed, audio.hold(), 'Measuring what a change leaves alone');
      if (mine()) useComparison.setState({ kept });
    }
  } catch (e) {
    if (mine()) {
      console.error(e);
      useComparison.setState({ error: messageOf(e) });
    }
  } finally {
    off();
    release();
    // Another comparison may have begun since this one was stopped.
    if (mine()) {
      useComparison.setState({ working: null });
      running = null;
    }
  }
}

// --- Listening --------------------------------------------------------------------------------

let source: { node: AudioBufferSourceNode; at: number; from: number } | null = null;

export const abPosition = (): number => (source ? source.from + Math.max(0, player.heard - source.at) : transport.position());

export function abStop(): void {
  const position = abPosition();
  source?.node.stop();
  source = null;
  transport.stop();
  transport.seek(position);
  useComparison.setState({ playing: false });
}

export async function abPlay(from = abPosition()): Promise<void> {
  const { side, result } = useComparison.getState();
  const id = useStudio.getState().project.origin?.mixdownAssetId;
  abStop();
  useComparison.setState({ playing: true });
  if (side === 'openlab' || !id) { await transport.play(from); return; }
  const buffer = await loadMixdown(id);
  await player.unlock();
  const node = new AudioBufferSourceNode(player.ctx, { buffer });
  node.connect(player.ctx.destination);
  node.onended = () => { if (source?.node === node) abStop(); };
  // The two can start a few milliseconds apart; the comparison measured by how much.
  node.start(0, Math.max(0, from - (result?.offsetSeconds ?? 0)));
  source = { node, at: player.ctx.currentTime, from };
}

/** Change sides without losing the place. */
export async function abSwitch(side: State['side']): Promise<void> {
  const { playing } = useComparison.getState();
  const position = abPosition();
  if (playing) abStop();
  useComparison.setState({ side });
  if (playing) await abPlay(position);
}
