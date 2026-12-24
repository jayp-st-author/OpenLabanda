import type { Project } from '../model/types.ts';
import { regionNotes } from '../engine/regions.ts';
import { writeMidi } from '../midi/file.ts';

/** All notes as a MIDI file, one track each, repeats written out. Muted clips are left out. */
export function exportMidi(project: Project, write: typeof writeMidi = writeMidi): Blob {
  const tracks = project.tracks.filter((t) => t.kind !== 'audio').map((t) => {
    const drums = t.kind === 'drums';
    const notes = t.regions.flatMap((r) => (r.type === 'midi' && !r.muted ? regionNotes(r, { drums }) : []));
    return { name: t.name, drums, notes: notes.sort((a, b) => a.start - b.start) };
  }).filter((t) => t.notes.length);
  if (!tracks.length) throw new Error('There are no notes to export. MIDI files hold notes, not recordings.');
  const { bpm, timeSignature } = project;
  return new Blob([new Uint8Array(write({ bpm, timeSignature, tracks }))], { type: 'audio/midi' });
}
