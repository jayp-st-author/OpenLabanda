/** How the metronome sounds and counts in. Remembered on this computer, because it belongs to the player and not to the song. */
import { create } from 'zustand';
import { CLICK_SOUNDS, type ClickSound } from '../engine/clicks.ts';
import type { ClickAccent } from '../engine/player.ts';
import { clamp } from '../model/ops.ts';
import { player, useTransportState } from './session.ts';

export interface Metronome {
  sound: ClickSound;
  /** 0..2, like a fader. */
  volume: number;
  subdivisions: 1 | 2 | 3 | 4;
  /** Accent, normal or silent for each beat. Missing beats use the usual default. */
  accents: ClickAccent[];
  /** Bars of clicks before recording. */
  countIn: 0 | 1 | 2;
  /** Silent while the song only plays. */
  onlyRecording: boolean;
}
const KEY = 'openlab:metronome';
const standard: Metronome = { sound: 'click', volume: 1, subdivisions: 1, accents: ['accent'], countIn: 1, onlyRecording: false };
const ACCENTS = new Set<ClickAccent>(['accent', 'normal', 'silent']);

/** What was saved, as far as it makes sense. */
function saved(): Metronome {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Metronome> & { accent?: boolean };
    return {
      sound: s.sound && s.sound in CLICK_SOUNDS ? s.sound : standard.sound,
      volume: Number.isFinite(s.volume) ? clamp(s.volume!, 0, 2) : standard.volume,
      subdivisions: s.subdivisions === 2 || s.subdivisions === 3 || s.subdivisions === 4 ? s.subdivisions : 1,
      accents: Array.isArray(s.accents) ? s.accents.filter((a): a is ClickAccent => ACCENTS.has(a)).slice(0, 32) : [s.accent === false ? 'normal' : 'accent'],
      countIn: s.countIn === 0 || s.countIn === 2 ? s.countIn : 1,
      onlyRecording: s.onlyRecording ?? standard.onlyRecording,
    };
  } catch { return standard; }
}
export const useMetronome = create<Metronome>(saved);

export function setMetronome(change: Partial<Metronome>): void {
  useMetronome.setState(change);
  localStorage.setItem(KEY, JSON.stringify(useMetronome.getState()));
}

function apply(): void {
  const { sound, volume, subdivisions, accents, onlyRecording } = useMetronome.getState();
  const { metronome, recording } = useTransportState.getState();
  player.clicksLike = { sound, volume, subdivisions, accents };
  player.metronome = metronome && (recording || !onlyRecording);
}
useMetronome.subscribe(apply);
useTransportState.subscribe((s, old) => { if (s.metronome !== old.metronome || s.recording !== old.recording) apply(); });
apply();
