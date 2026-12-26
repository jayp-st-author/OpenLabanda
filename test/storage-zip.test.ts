import * as zlib from 'node:zlib';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import type { Project } from '../src/model/types.ts';
import { newAudioRegion, newMastering, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { readBundle, writeBundle } from '../src/storage/bundle.ts';
import { crc32, openZip, writeZip } from '../src/storage/zip.ts';

const bytes = (n: number, f = (i: number) => (i * 31) % 251) => new Uint8Array(n).map((_, i) => f(i));
const read = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
/** Random access only: reading the whole archive at once would defeat the purpose. */
function watched(blob: Blob) {
  const seen = { most: 0 };
  const slice = blob.slice.bind(blob);
  blob.slice = (a = 0, b = blob.size, t) => { seen.most = Math.max(seen.most, b - a); return slice(a, b, t); };
  blob.arrayBuffer = () => { throw new Error('read the whole file'); };
  return seen;
}

describe('zip', () => {
  test('checksum', () => expect(crc32(0, new TextEncoder().encode('123456789'))).toBe(0xcbf43926));
  test('checksums of any length, from any place and in two parts are those of zlib', () => {
    const data = bytes(1000, (i) => (i * i * 7919) >>> 3);
    for (let n = 0; n < 100; n++) {
      const part = data.subarray(n % 9, n % 9 + n);
      expect(crc32(n * 7919, part)).toBe(zlib.crc32(part, n * 7919));
    }
    expect(crc32(crc32(0, data.subarray(0, 333)), data.subarray(333))).toBe(zlib.crc32(data));
  });

  test.each([false, true])('round trip, large-file format: %s', async (zip64) => {
    const data = bytes(300_000);
    const zip = await writeZip([{ name: 'a/Größe 🎸.bin', data }, { name: 'empty', data: '' }, { name: 'b.txt', data: new Blob(['hi']) }], { zip64 });
    const seen = watched(zip);
    const z = await openZip(zip);
    expect(seen.most).toBeLessThan(70_000);
    expect(z.names).toEqual(['a/Größe 🎸.bin', 'empty', 'b.txt']);
    expect(await read(await z.read('a/Größe 🎸.bin'))).toEqual(data);
    expect((await z.read('empty')).size).toBe(0);
    expect(await (await z.read('b.txt')).text()).toBe('hi');
    await expect(z.read('c')).rejects.toThrow('not in this file');
  });

  test.each([false, true])('compresses what asks for it and gets smaller, large-file format: %s', async (zip64) => {
    const [data, mixed] = [bytes(300_000), new Uint8Array(zlib.deflateRawSync(bytes(300_000, (i) => (i * i * 7919) >>> 3)))];
    const zip = await writeZip([{ name: 'a', data, smaller: true }, { name: 'b', data: mixed, smaller: true }, { name: 'c', data }, { name: 'd', data: '', smaller: true }], { zip64 });
    expect(zip.size).toBeLessThan(300_000 + mixed.length + 20_000);
    const z = await openZip(zip);
    for (const [name, was] of [['a', data], ['b', mixed], ['c', data]] as const) expect(await read(await z.read(name))).toEqual(was);
    expect((await z.read('d')).size).toBe(0);
    if (!zip64) expect(unzipSync(await read(zip)).a).toEqual(data);
  });

  test('a browser that can\'t compress this way still writes the file, uncompressed', async () => {
    const data = bytes(300_000);
    vi.stubGlobal('CompressionStream', class { constructor() { throw new TypeError('Unsupported compression format: deflate-raw'); } });
    const zip = await writeZip([{ name: 'a', data, smaller: true }]).finally(() => vi.unstubAllGlobals());
    expect(zip.size).toBeGreaterThan(data.length);
    expect(await read(await (await openZip(zip)).read('a'))).toEqual(data);
  });

  test('opens compressed files from another tool, also with something in front', async () => {
    const data = bytes(200_000, (i) => i % 7);
    const zip = zipSync({ 'dir/x.bin': [data, { level: 9 }], 'y.bin': [data, { level: 0 }], 'folder/': new Uint8Array() }, { comment: 'made elsewhere' });
    for (const blob of [new Blob([zip as BlobPart]), new Blob([bytes(777), zip as BlobPart])]) {
      const z = await openZip(blob);
      expect(z.names.sort()).toEqual(['dir/x.bin', 'y.bin']);
      expect(await read(await z.read('dir/x.bin'))).toEqual(data);
      expect(await read(await z.read('y.bin'))).toEqual(data);
    }
  });

  test.each(['../up.txt', '/root.txt', 'C:/win.txt', 'a\\..\\..\\b', 'ok/../../no'])('refuses the path %s', async (name) => {
    await expect(openZip(new Blob([zipSync({ [name]: bytes(3) }) as BlobPart]))).rejects.toThrow('unsafe file name');
  });

  test('refuses damaged files in plain words', async () => {
    const good = zipSync({ 'x.bin': [bytes(5000), { level: 0 }], 'z.bin': bytes(5000, (i) => i % 3) });
    await expect(openZip(new Blob(['not a zip at all']))).rejects.toThrow('not a ZIP file');
    await expect(openZip(new Blob([good.slice(0, 3000) as BlobPart]))).rejects.toThrow('damaged');
    await expect(openZip(new Blob([]))).rejects.toThrow('not a ZIP file');
    const flipped = good.slice();
    flipped[100]! ^= 1;
    await expect((await openZip(new Blob([flipped as BlobPart]))).read('x.bin')).rejects.toThrow('checksum');
    const packed = good.slice();
    for (let i = 5060; i < 5090; i++) packed[i]! ^= 0x55;
    await expect((await openZip(new Blob([packed as BlobPart]))).read('z.bin')).rejects.toThrow('damaged');
  });
});

describe('project files', () => {
  const asset = { id: 'a-1', name: 'Gitarre.wav', kind: 'audio' as const, ext: 'wav', duration: 1 };
  const song = (): Project => ({
    ...newProject('Lied'), assets: { 'a-1': asset },
    tracks: [
      { ...newTrack('audio', 'Gitarre'), regions: [newAudioRegion('a-1', 0, 1, 'x')], automation: { volume: [{ time: 0, value: 1 }] } },
      { ...newTrack('instrument', 'Keys'), regions: [newMidiRegion(0, 1, [{ start: 0, duration: 1, pitch: 60, velocity: 1 }])] },
    ],
  });
  const wav = new Blob([bytes(999)]);

  test('round trip', async () => {
    const p = song();
    const { project, assets } = await readBundle(await writeBundle(p, async () => wav));
    expect(project).toEqual(p);
    expect(await read(assets.get('a-1')!)).toEqual(bytes(999));
  });

  const learned = (change: object) => ({ ...newMastering('learned'), learned: { name: 'x', intensity: 0.5, ceiling: 1, table: [1], ...change } });

  test('accepts the loudest that the app and its importers make', async () => {
    const p = song();
    const [t] = p.tracks as [Project['tracks'][0]];
    const loud = {
      ...p, bpm: 400, timeSignature: [32, 32], masterVolume: 2, mastering: learned({ ceiling: 60, table: [-8, 8] }),
      tracks: [{ ...t, volume: 2, regions: t.regions.map((r) => ({ ...r, gain: 100 })), sends: [{ busId: 'b', level: 2 }], automation: { volume: [{ time: 0, value: 2 }], 'fx:e:freq': [{ time: 0, value: 20000 }] } }],
    } as Project;
    expect((await readBundle(await writeBundle(loud, async () => wav))).project).toEqual(loud);
  });

  const bad: [string, (p: Project) => unknown, string][] = [
    ['another format', () => ({ hello: 1 }), 'not an OpenLabanda.Studio project'],
    ['a newer version', (p) => ({ ...p, version: 2 }), 'newer version'],
    ['a broken number', (p) => ({ ...p, bpm: null }), 'bpm'],
    ['a clip without length', (p) => ({ ...p, tracks: [{ ...p.tracks[0]!, regions: [{ ...p.tracks[0]!.regions[0]!, duration: 0 }] }] }), 'tracks[0].regions[0].duration'],
    ['a clip without audio', (p) => ({ ...p, assets: {} }), 'assetId'],
    ['a cover that is no picture', (p) => ({ ...p, cover: 'data:text/html;base64,PGI+' }), 'cover'],
    ['a cover from elsewhere', (p) => ({ ...p, cover: 'https://example.com/a.jpg' }), 'cover'],
    ['an original mix without audio', (p) => ({ ...p, exactMix: { assetId: 'gone', delay: 0, signature: '', masterVolume: 1 } }), 'exactMix'],
    ['a deafening fader', (p) => ({ ...p, masterVolume: 1000 }), 'masterVolume'],
    ['a deafening clip', (p) => ({ ...p, tracks: [{ ...p.tracks[0]!, regions: [{ ...p.tracks[0]!.regions[0]!, gain: 1e6 }] }] }), 'regions[0].gain'],
    ['a deafening lane', (p) => ({ ...p, tracks: [{ ...p.tracks[0]!, automation: { 'send:b': [{ time: 0, value: 1e6 }] } }] }), 'send:b[0].value'],
    ['a deafening send', (p) => ({ ...p, tracks: [{ ...p.tracks[0]!, sends: [{ busId: 'b', level: 1e6 }] }] }), 'sends[0].level'],
    ['a deafening mastering', (p) => ({ ...p, mastering: learned({ table: [1e6] }) }), 'table[0]'],
    ['an endless ceiling', (p) => ({ ...p, mastering: learned({ ceiling: 1e9 }) }), 'ceiling'],
    ['beats too short to count', (p) => ({ ...p, timeSignature: [4, 2 ** 40] }), 'timeSignature'],
    ['half a beat', (p) => ({ ...p, timeSignature: [3.5, 4] }), 'timeSignature'],
    ['an odd beat', (p) => ({ ...p, timeSignature: [4, 3] }), 'timeSignature'],
    ['an endless tempo', (p) => ({ ...p, bpm: 1e9 }), 'bpm'],
    ['an asset that leaves the folder', (p) => ({ ...p, assets: { '../x': { ...asset, id: '../x' }, 'a-1': asset } }), 'assets.'],
  ];
  test.each(bad)('refuses %s', async (_, change, text) => {
    const zip = await writeZip([{ name: 'project.json', data: JSON.stringify(change(song())) }, { name: 'assets/a-1.wav', data: wav }]);
    await expect(readBundle(zip)).rejects.toThrow(text);
  });

  test('says which audio is missing', async () => {
    await expect(writeBundle(song(), async () => undefined)).rejects.toThrow('Gitarre.wav');
    await expect(readBundle(await writeZip([{ name: 'project.json', data: JSON.stringify(song()) }]))).rejects.toThrow('Gitarre.wav');
    // One that nothing plays any more is no reason to refuse.
    const p = { ...song(), assets: { 'a-1': asset, old: { ...asset, id: 'old' } } };
    const { project, assets } = await readBundle(await writeBundle(p, async (id) => (id === 'old' ? undefined : wav)));
    expect([project, [...assets.keys()]]).toEqual([p, ['a-1']]);
    await expect(readBundle(await writeZip([{ name: 'x', data: '' }]))).rejects.toThrow('no project inside');
    await expect(readBundle(await writeZip([{ name: 'project.json', data: '{' }]))).rejects.toThrow('can\'t be read');
  });
});
