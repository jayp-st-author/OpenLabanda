/** One clip as a file: what it sounds like by itself, or its notes. */
import type { AudioRegion, Project, Region, Track } from '../model/types.ts';
import { newProject, newTrack } from '../model/ops.ts';
import { renderProject, type RenderOptions } from '../engine/offline.ts';
import type { AudioSource } from '../engine/regions.ts';
import { writeZip } from '../storage/zip.ts';
import { exportMidi } from './midi.ts';
import { encodeWav } from './wav.ts';

type Options = Pick<RenderOptions, 'deps' | 'sampleRate' | 'signal' | 'onProgress'>;

/** Clips on a track without effects, with its fader and pan in the middle. */
export const bareSong = (regions: AudioRegion[], change: Partial<Track> = {}): Project => (
  { ...newProject(), tracks: [{ ...newTrack('audio', 'Clip'), regions, ...change }] }
);

export function renderClip(r: AudioRegion, audio: AudioSource, options: Options = {}): Promise<AudioBuffer> {
  return renderProject(bareSong([{ ...r, start: 0, muted: false }]), audio, { ...options, start: 0, end: r.duration, tail: 0, includeMaster: false });
}

/** 24 bits as in other exports, unless the clip is louder than those can hold. */
function clipWav(buffer: AudioBuffer): Blob {
  const over = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)).some((d) => d.some((v) => Math.abs(v) > 1));
  return encodeWav(buffer, over ? 32 : 24);
}

export interface ClipFile { name: string; ext: 'wav' | 'mid'; data: Blob }

/** Sound becomes WAV and notes MIDI, each beginning with its clip. Clips without notes are left out. */
export async function exportClips(p: Project, regions: readonly Region[], audio: AudioSource, options: Options = {}): Promise<ClipFile[]> {
  const files: ClipFile[] = [];
  const chosen = regions.filter((r) => r.type === 'audio' || r.notes.length);
  if (!chosen.length) throw new Error('There are no notes in this clip to export.');
  for (const [i, r] of chosen.entries()) {
    if (r.type === 'audio') {
      const sound = await renderClip(r, audio, { ...options, onProgress: (f) => options.onProgress?.((i + f) / chosen.length) });
      files.push({ name: r.name, ext: 'wav', data: clipWav(sound) });
    } else {
      const track = p.tracks.find((t) => t.regions.includes(r))!;
      files.push({ name: r.name, ext: 'mid', data: exportMidi({ ...p, tracks: [{ ...track, name: r.name, regions: [{ ...r, start: 0, muted: false }] }] }) });
    }
  }
  return files;
}

/** Numbered, because clips often share a name. */
export const zipClips = (files: readonly ClipFile[], nameOf: (name: string, ext: string) => string): Promise<Blob> => writeZip(
  files.map((f, i) => ({ name: `${String(i + 1).padStart(2, '0')} ${nameOf(f.name, f.ext)}`, data: f.data })),
);
