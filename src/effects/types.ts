import type { ParamValue } from '../model/types.ts';

export type EffectCategory =
  | 'dynamics' | 'eq' | 'reverb' | 'delay' | 'modulation' | 'drive' | 'amp' | 'pitch' | 'creative' | 'utility';

export interface NumberParam {
  type: 'number';
  key: string;
  label: string;
  min: number;
  max: number;
  default: number;
  /** Shown after the value: "dB", "Hz", "s", "%", ":1" or "". */
  unit: string;
  /** Knob feel; `log` needs min > 0. */
  curve?: 'linear' | 'log';
}

export interface ChoiceParam {
  type: 'choice';
  key: string;
  label: string;
  options: { value: string; label: string }[];
  default: string;
}

export interface SwitchParam {
  type: 'switch';
  key: string;
  label: string;
  default: boolean;
}

export type ParamDef = NumberParam | ChoiceParam | SwitchParam;

export interface EffectEnv {
  /** For tempo-synced times. */
  bpm: number;
}

/** A running effect. Works the same on a live and on an offline context. */
export interface EffectNode {
  input: AudioNode;
  output: AudioNode;
  /** Change a parameter at context time `at` (now when omitted), without clicks. */
  set(key: string, value: ParamValue, at?: number): void;
  /** Song second `songTime` sounds at context time `at`; beat-synced movement restarts in step with it. */
  sync?(at: number, songTime: number): void;
  /** Forget changes planned for `at` or later; what has been applied stays. */
  cancel?(at: number): void;
  /** Seconds of delay the effect adds to the signal. */
  latency: number;
  dispose(): void;
}

export interface EffectDef {
  /** Our own neutral name for it; never a brand or product name. */
  id: string;
  name: string;
  category: EffectCategory;
  /** One sentence for musicians. */
  about: string;
  /** BandLab effect slugs that map to this effect. Parameter keys match BandLab's, so values carry over. */
  bandlab: string[];
  /** Values a slug implies, for effects that cover several slugs. */
  bandlabDefaults?: Record<string, Record<string, ParamValue>>;
  /** How closely it follows the BandLab effect it stands in for. */
  match: 'measured' | 'similar';
  params: ParamDef[];
  create(ctx: BaseAudioContext, params: Record<string, ParamValue>, env: EffectEnv): EffectNode;
}
