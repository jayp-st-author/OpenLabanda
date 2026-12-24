/** How close our live mix of an imported song is to BandLab's own mix, and listening to one against the other. */
import { create } from 'zustand';
import type { Id } from '../model/types.ts';
import { compareMixes, type Comparison } from '../engine/compare.ts';
import { renderProject } from '../engine/offline.ts';
import { useStudio } from '../model/store.ts';
import { audio, holdTracks, player, syncPlayer, tracksOnly, transport } from './session.ts';
import { messageOf } from './toast.ts';

interface State {
  /** The song this belongs to. */
  projectId: Id | null;
  working: { text: string; fraction: number } | null;
  result: Comparison | null;
  error: string;
  side: 'openlab' | 'bandlab';
  playing: boolean;
}
export const useComparison = create<State>(() => ({ projectId: null, working: null, result: null, error: '', side: 'openlab', playing: false }));

type Heard = Pick<Comparison, 'loudnessDifferenceDb' | 'correlation'>;
/** Judged by what can be heard. The residual stays large after mastering, even when both sound alike. */
export const soundsSame = ({ loudnessDifferenceDb, correlation }: Heard): boolean => Math.abs(loudnessDifferenceDb) <= 0.5 && correlation > 0.97;
export function verdict(c: Heard): string {
  if (soundsSame(c)) return 'Sounds the same as BandLab\'s mix';
  if (Math.abs(c.loudnessDifferenceDb) <= 1.5 && c.correlation > 0.9) return 'Sounds close to BandLab\'s mix';
  return 'Sounds different from BandLab\'s mix';
}

let mixdown: { id: Id; buffer: AudioBuffer } | null = null;
async function loadMixdown(id: Id): Promise<AudioBuffer> {
  // Held here, because the audio store lets go of sounds that no track uses.
  if (mixdown?.id !== id) mixdown = { id, buffer: await audio.load(id) };
  return mixdown.buffer;
}

export async function compareWithMixdown(): Promise<void> {
  const { project } = useStudio.getState();
  const id = project.origin?.mixdownAssetId;
  if (!id || useComparison.getState().working) return;
  const mine = () => useStudio.getState().project.id === project.id;
  useComparison.setState({ projectId: project.id, result: null, error: '', working: { text: 'Loading sounds', fraction: 0 } });
  const release = holdTracks();
  try {
    await syncPlayer();
    const theirs = await loadMixdown(id);
    const text = 'Playing the live mix through to compare it with BandLab\'s';
    const ours = await renderProject(tracksOnly(project), audio, { onProgress: (fraction) => { if (mine()) useComparison.setState({ working: { text, fraction } }); } });
    const result = await compareMixes(ours, theirs);
    if (mine()) useComparison.setState({ result });
  } catch (e) {
    console.error(e);
    if (mine()) useComparison.setState({ error: messageOf(e) });
  } finally {
    release();
    useComparison.setState({ working: null });
  }
}

// --- Listening --------------------------------------------------------------------------------

let source: { node: AudioBufferSourceNode; at: number; from: number } | null = null;

export const abPosition = (): number => (source ? source.from + player.ctx.currentTime - source.at : transport.position());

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
