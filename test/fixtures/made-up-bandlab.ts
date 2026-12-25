/** What BandLab would answer about made-up songs, whose ids end in their number. For the tests, and for test/try-library.config.ts. */
import { midiFile, RATE, wavFile } from './make-song.ts';

const numberOf = (id: string) => Number(/\d+$/.exec(id)![0]);

/** One long note, a little higher for each song. */
const tone = (pitch: number, seconds: number, level: number) => (
  Float32Array.from({ length: Math.round(RATE * seconds) }, (_, i) => Math.sin((i * pitch * 2 * Math.PI) / RATE) * level * Math.sin((i / RATE) * 6) ** 2)
);

function revision(id: string, seconds: number) {
  const n = numberOf(id);
  const at = (part: number) => part * seconds * 2;
  return {
    id, song: { name: `Tune ${n}` }, metronome: { bpm: 90 + (n % 60), signature: { notesCount: 4, noteValue: 4 } }, volume: 0.9, key: 'C# minor',
    mastering: { preset: 'cdMaster', intensity: 60 }, mixdown: { id: `mix-${n}`, file: `https://cdn.test/${id}/mix.wav` },
    auxChannels: [{ id: 'aux1', preset: 'sharedReverb', returnLevel: 0.8 }],
    samples: [
      { id: `take-${n}`, name: 'Take', audioUrlWav: `https://cdn.test/${id}/take.wav` },
      { id: `notes-${n}`, name: 'Notes', isMidi: true, midiUrl: `https://cdn.test/${id}/notes.mid` },
    ],
    tracks: [
      { id: 'vox', name: 'Vox', type: 'voice', volume: 0.7, pan: -0.2 * (n % 5), auxSends: [{ id: 'aux1', sendLevel: 0.3 }], effects: [{ slug: 'compressor', params: { threshold: -20, ratio: 3 } }],
        regions: [{ sampleId: `take-${n}`, startPosition: 0, endPosition: at(0.4), fadeIn: 0.02 }, { sampleId: `take-${n}`, startPosition: at(0.5), endPosition: at(0.9), gain: 0.8 }] },
      { id: 'keys', name: 'Keys', type: 'piano', volume: 0.6, regions: [{ sampleId: `notes-${n}`, startPosition: 0, endPosition: at(0.6) }] },
    ],
  };
}

/** The answer to one request. `polls` is how often the same address was asked with GET before. */
export function madeUpAnswer(path: string, method: string, polls: number, seconds = 0.5): Response {
  const id = /made-up-\d+/.exec(path)?.[0];
  if (!id) return new Response(null, { status: 404 });
  const track = /tracks\/(\w+)/.exec(path)?.[1];
  // A track takes BandLab a moment.
  if (track) return Response.json(method === 'GET' && polls % 2 ? { url: `https://cdn.test/${id}/${track}-render.wav` } : {});
  if (path.includes('download-options')) return new Response(null, { status: 404 });
  if (path.includes('/revisions/')) return Response.json(revision(id, seconds));
  const n = numberOf(id);
  const [low, high] = [220 * 2 ** ((n % 24) / 12), 330 * 2 ** ((n % 24) / 12)];
  if (path.endsWith('.mid')) return new Response(midiFile([{ beat: 0, beats: seconds, pitch: 60 + (n % 24), velocity: 0.8 }], 90 + (n % 60)) as BodyInit);
  const vox = tone(low, seconds * 2, 0.25);
  const keys = tone(high, seconds * 2, 0.2);
  const sound = path.endsWith('take.wav') ? tone(low, seconds, 0.3) : path.endsWith('vox-render.wav') ? vox : path.endsWith('keys-render.wav') ? keys : vox.map((x, i) => x + keys[i]!);
  return new Response(wavFile([sound]) as BodyInit);
}
