import type { AudioStore } from '../engine/audio-store.ts';
import type { EffectDef } from '../effects/types.ts';
import type { Id, Note, ParamValue, Project } from '../model/types.ts';

export interface MidiFile {
  bpm: number;
  timeSignature: [number, number];
  tracks: { name: string; channel: number; notes: Note[] }[];
}

/** What the importers need from the rest of the app, passed in so they stay testable on their own. */
export interface ImportDeps {
  openZip(blob: Blob): Promise<{ names: string[]; read(name: string): Promise<Blob> }>;
  readMidi(bytes: Uint8Array): MidiFile;
  effectForBandlab(slug: string): { def: EffectDef; defaults: Record<string, ParamValue> } | undefined;
  resolveParams(def: EffectDef, params: Record<string, ParamValue>): Record<string, ParamValue>;
  matchImported(name: string, trackType: string): { id: string; confident: boolean };
  /** A song's picture, made small and square. Without this, songs come without one. */
  coverFrom?(picture: Blob): Promise<string>;
}

export interface ImportResult {
  project: Project;
  assets: Map<Id, Blob>;
  /** These sounds, as far as they have been decoded on the way. */
  audio?: AudioStore;
}

/** `fraction` runs from 0 to 1; `text` says what is happening. */
export type OnProgress = (fraction: number, text: string) => void;
