/** Says so when the computer can't work out the sound as fast as it plays, and offers to freeze the track that costs the most. */
import type { EffectCategory } from '../effects/types.ts';
import { effectById } from '../effects/registry.ts';
import { isOn } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import type { Id, Project, Track } from '../model/types.ts';
import { canFreeze, freezeTrack } from './freeze.ts';
import { switchSafeSound } from './safe-sound.ts';
import { player, toast, toastError, useTransportState, wantsSafeSound } from './session.ts';
import { useWork } from './toast.ts';

/** Milliseconds of playing before it counts, because getting everything ready takes its own time. */
const SETTLE = 2000;
/** Milliseconds that are compared at once. */
const SPAN = 3000;
/** Less of the real time than this is behind. A sound card's own clock is never off by nearly as much. */
const ENOUGH = 0.97;
/** Spans in a row, so that one hiccup says nothing. */
const TIMES = 2;
const PAUSE = 60_000;
/** Whoever has closed it this often in a song knows. */
const KNOWN = 2;

/**
 * Percent of a processor core, about.
 * ponytail: rough guesses by kind of effect, whatever its settings, and an instrument costs the same however many notes it
 * plays. Measure each effect if it ever names the wrong track.
 */
const COST: Record<EffectCategory, number> = { reverb: 2.5, drive: 1.6, amp: 2.5, modulation: 1.5, pitch: 2, creative: 1, delay: 0.5, dynamics: 0.7, eq: 0.3, utility: 0.1 };
const INSTRUMENT = 1.5;
const TUNING = 0.5;

const costOf = (type: string): number => { const def = effectById(type); return def ? COST[def.category] : 0; };
const sum = (costs: number[]): number => costs.reduce((a, b) => a + b, 0);
function trackCost({ effects, autoPitch, instrument }: Track): number {
  const tuning = autoPitch && !autoPitch.bypass ? autoPitch : null;
  return sum(effects.filter(isOn).map((e) => costOf(e.type))) + (instrument ? INSTRUMENT : 0)
    + (tuning ? TUNING + (tuning.voices?.length || tuning.octave || tuning.formant ? COST.pitch : 0) + sum((tuning.colour ?? []).map((e) => costOf(e.type))) : 0);
}

/** The track that freezing helps the most. A muted one counts too, because its effects go on. */
export function costliest(p: Project): Track | null {
  let best: Track | null = null;
  let most = 0;
  for (const t of p.tracks) {
    const cost = canFreeze(t) ? trackCost(t) : 0;
    if (cost > most) { best = t; most = cost; }
  }
  return best;
}

const TEXT = 'This song needs more than this computer can do at once, so playback has gaps.';

export function watchOverload(): () => void {
  let ready = Infinity;
  let from: { real: number; heard: number } | null = null;
  let behind = 0;
  /** It happened during a recording, which nothing may disturb. */
  let owed = false;
  let last = -Infinity;
  let hide: (() => void) | null = null;
  const closed = new Map<Id, number>();

  const anew = () => { ready = performance.now() + SETTLE; from = null; behind = 0; };
  const drop = () => { hide?.(); hide = null; };
  const recording = () => { const s = useTransportState.getState(); return s.recording || s.finishing || !!s.padTake; };

  function tell(adviceOnly: boolean): void {
    const { project } = useStudio.getState();
    const now = performance.now();
    if (now - last < PAUSE || (closed.get(project.id) ?? 0) >= KNOWN) return;
    last = now;
    drop();
    // While an imported song's finished mix is heard, its tracks cost nothing.
    const track = adviceOnly || player.heardMix ? null : costliest(project);
    hide = toast({
      text: track ? TEXT : `${TEXT} Turn some effects off, or close other programs.`,
      actions: [
        ...(track ? [{ label: `Freeze “${track.name}”`, run: () => { freezeTrack(track.id).catch(toastError); } }] : []),
        ...(wantsSafeSound() ? [] : [{ label: 'Turn on safe sound', run: () => { switchSafeSound(true).catch(toastError); } }]),
      ],
      closed: () => closed.set(project.id, (closed.get(project.id) ?? 0) + 1),
    });
  }

  function look(): void {
    const { playing, loading } = useTransportState.getState();
    const { ctx } = player;
    // Freezing and exporting take a lot themselves, so then it isn't the song.
    if (!playing || loading || document.hidden || ctx.state !== 'running' || useWork.getState().running) { anew(); return; }
    const real = performance.now();
    if (real < ready) return;
    const heard = ctx.currentTime * 1000;
    if (!from) { from = { real, heard }; return; }
    const span = real - from.real;
    if (span < SPAN) return;
    const share = (heard - from.heard) / span;
    from = { real, heard };
    // Nobody looked for that long: the computer was asleep.
    if (span > 2 * SPAN) { behind = 0; return; }
    behind = share < ENOUGH ? behind + 1 : 0;
    if (behind < TIMES) return;
    behind = 0;
    if (recording()) owed = true; else tell(false);
  }

  const timer = setInterval(look, 1000);
  document.addEventListener('visibilitychange', anew);
  const offs = [
    useTransportState.subscribe((s, old) => {
      if (s.playing !== old.playing || s.loading !== old.loading) anew();
      // Its button would change the song.
      if (recording()) drop();
      else if (owed) { owed = false; tell(true); }
    }),
    useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id) { owed = false; drop(); anew(); } }),
  ];
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', anew); offs.forEach((off) => off()); drop(); };
}
