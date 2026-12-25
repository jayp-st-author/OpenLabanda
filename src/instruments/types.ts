import type { ParamValue, SamplerPad } from '../model/types.ts';
import type { ParamDef } from '../effects/types.ts';

export type InstrumentCategory = 'keys' | 'organ' | 'mallet' | 'guitar' | 'bass' | 'strings' | 'brass' | 'wind' | 'voice' | 'synth' | 'pluck' | 'pad' | 'arp' | 'texture' | 'world' | 'chip' | 'effects' | 'drums' | 'sampler';

/** A playing instrument. Works the same on a live and on an offline context. */
export interface InstrumentNode {
  output: AudioNode;
  /**
   * Play a note at context time `at`. `duration` null means "until the returned function is called",
   * which is how live keys work. The function takes the context time to release at.
   */
  play(pitch: number, velocity: number, at: number, duration: number | null): (at: number) => void;
  /** No value is the usual one. */
  set(key: string, value: ParamValue | undefined): void;
  /** Song second `songTime` sounds at context time `at`: chorus and tremolo move in step with the song. */
  sync(at: number, songTime: number): void;
  /** Take back every note that was to begin from context time `at` on, and let go of those held then. */
  cut?(at: number): void;
  /** Silence everything immediately. */
  stopAll(): void;
  dispose(): void;
}

export interface InstrumentDef {
  id: string;
  name: string;
  category: InstrumentCategory;
  /** More words to find it by, besides its name and family. */
  words?: string;
  params: ParamDef[];
  /** Drum kits: what each pad is, in display order. */
  pads?: { pitch: number; name: string }[];
  create(
    ctx: BaseAudioContext,
    params: Record<string, ParamValue>,
    env: { bpm: number; pads: SamplerPad[]; getAudio(assetId: string): AudioBuffer | undefined },
  ): InstrumentNode;
}
