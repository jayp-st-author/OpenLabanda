// Run with node android/bandlab.mjs and adb reverse tcp:8174 tcp:8174. No real account.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const origin = 'http://localhost:8174';
const songs = Array.from({ length: 60 }, (_, i) => ({
  id: 'song-' + (100 + i), name: 'Sound check ' + (100 + i), author: { id: 'player1' },
  modifiedOn: new Date(1700000000000 - i * 1000).toISOString(),
}));
const wav = (id, part) => {
  const size = id === 140 ? 20000000 : 441000;
  const b = Buffer.alloc(size + 44);
  b.write('RIFF');
  b.writeUInt32LE(size + 36, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(44100, 24);
  b.writeUInt32LE(88200, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(size, 40);
  for (let i = 0; i < size; i += 2) b.writeInt16LE(Math.round(10000 * Math.sin((id + part) * i / 5000)), 44 + i);
  return b;
};

createServer((req, res) => {
  const path = new URL(req.url, origin).pathname;
  console.log(new Date().toISOString(), path);
  if (path.startsWith('/library/')) {
    res.setHeader('Content-Type', 'text/html');
    return res.end(`<meta name="viewport" content="width=device-width"><h1>Test library</h1>
      <script>setTimeout(() => fetch('/api/v1.3/users/player1/membership-plan', { headers: {
        Authorization:'Bearer test', 'Accept-Language':'en', 'X-Client-Id':'Web', 'X-Client-Version':'1.0'
      }}), 300)</script>`);
  }
  if (path.endsWith('.wav')) {
    const [id, part] = path.slice(1, -4).split('-').map(Number);
    const sound = wav(id, part);
    console.log('SHA256', path, createHash('sha256').update(sound).digest('hex'));
    res.setHeader('Content-Type', 'audio/wav');
    return res.end(sound);
  }
  res.setHeader('Content-Type', 'application/json');
  const id = Number(/(?:song|rev)-(\d+)/.exec(path)?.[1]);
  const song = songs[id - 100];
  const samples = Array.from({ length: id === 140 ? 20 : 1 }, (_, i) => ({
    id: 'sample-' + id + '-' + i, status: 'Ready', isMidi: false, audioUrlWav: origin + '/' + id + '-' + i + '.wav',
  }));
  res.end(JSON.stringify(path.endsWith('/songs') ? { data: songs }
    : path.includes('/songs/') ? { ...song, revision: { id: 'rev-' + id } }
    : path.includes('download-options') ? { url: origin + '/' + id + '-0.wav' }
    : !song ? {} : {
      id: 'rev-' + id, song, metronome: { bpm: 120 }, samples,
      tracks: [{ id: 'voice-' + id, name: 'Tone', type: 'voice',
        regions: samples.map((s, i) => ({ sampleId: s.id, startPosition: i * 5, endPosition: i * 5 + 5 })) }],
    }));
}).listen(8174, '127.0.0.1');