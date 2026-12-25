/** Hundreds of made-up projects with everything unusual that BandLab can hold; see test/odd-songs.ts. `ODD=2000 ODD_FROM=5000 ODD_EVERY=1` runs others. */
import { expect, test } from 'vitest';
import { effectForBandlab, resolveParams } from '../src/effects/registry.ts';
import { importBandlab } from '../src/import/bandlab/import.ts';
import { finishImport } from '../src/import/finish.ts';
import type { ImportDeps } from '../src/import/types.ts';
import { matchImported } from '../src/instruments/registry.ts';
import { readMidi } from '../src/midi/file.ts';
import { usableMix, withOriginals } from '../src/model/ops.ts';
import { lane, type Project } from '../src/model/types.ts';
import { readBundle, writeBundle } from '../src/storage/bundle.ts';
import { validateProject } from '../src/storage/validate.ts';
import { openZip } from '../src/storage/zip.ts';
import { standIns } from './engine-kit.ts';
import { zipOf } from './fixtures/make-song.ts';
import { type Json, oddSong, type OddSong } from './odd-songs.ts';

const deps: ImportDeps = {
  openZip, effectForBandlab, resolveParams, matchImported,
  readMidi: (bytes) => { const m = readMidi(bytes); return { ...m, bpm: m.bpm ?? 120, timeSignature: m.timeSignature ?? [4, 4] }; },
};
const SR = 44100;
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const readable = (v: unknown): Json[] => list(v).filter((p) => typeof p.position === 'number' && typeof p.value === 'number');
const said = (p: Project, trackId: string | null) => p.origin!.notes.filter((n) => n.trackId === trackId).map((n) => n.text).join('\n');
/** Ids are made up on each import, so only which are the same counts. */
const withoutIds = (p: Project) => {
  const ids = new Map<string, number>();
  return JSON.stringify({ ...p, origin: { ...p.origin, importedAt: '' } }).replace(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/g, (id) => {
    if (!ids.has(id)) ids.set(id, ids.size);
    return `id${ids.get(id)}`;
  });
};

/** What BandLab has and neither the song nor its report does, in words. Knows nothing of how the import works. */
function lost({ revision: rev, manifest, notes }: OddSong, p: Project): string[] {
  const out: string[] = [];
  const miss = (ok: unknown, what: string) => { if (!ok) out.push(what); };
  const about = said(p, null);
  const { bpm, signature } = rev.metronome ?? {};
  miss(p.bpm === Number(bpm) || /tempo/.test(about), `tempo ${bpm}`);
  miss((p.timeSignature[0] === (signature?.notesCount ?? 4) && p.timeSignature[1] === (signature?.noteValue ?? 4)) || /time signature/i.test(about), 'time signature');
  miss(!rev.key || p.key || about.includes(String(rev.key)), `key ${rev.key}`);
  if (/min|m$/i.test(rev.key ?? '') && p.key) miss(p.key.endsWith('m'), `minor key ${rev.key}`);
  miss(p.masterVolume === (rev.volume ?? 1) || /master volume/i.test(about), `volume ${rev.volume}`);
  miss(p.groups.length === list(rev.trackGroups).length, 'groups');
  miss(p.tracks.length === list(rev.tracks).length, 'tracks');
  const seen = new Set<string>();
  for (const raw of list(rev.tracks)) {
    const number = / ?#\d+$/.exec(raw.name)![0];
    const t = p.tracks.find((x) => x.name.endsWith(number));
    if (!t) { out.push(`track ${number}`); continue; }
    const miss = (ok: unknown, what: string) => { if (!ok) out.push(`${number}: ${what}`); };
    const text = said(p, t.id);
    miss(t.name === raw.name, 'name');
    miss(t.muted === raw.isMuted && t.solo === raw.isSolo, 'mute or solo');
    miss(t.volume === (raw.volume ?? 1) || /volume/.test(text), `volume ${raw.volume}`);
    miss(t.pan === (raw.pan ?? 0) || /pan/.test(text), `pan ${raw.pan}`);
    const group = list(rev.trackGroups).findIndex((g) => g.id === raw.trackGroupId);
    miss((group < 0 ? null : p.groups[group]!.id) === t.groupId, 'group');
    // A second track with the same id can't have the same render.
    if (manifest.files.renders[raw.id] && !seen.has(raw.id)) miss(t.exact || !t.regions.length || /recording/.test(text), 'render');
    miss(!t.exact || p.tracks.every((x) => x === t || x.exact?.assetId !== t.exact!.assetId), 'a render of its own');
    seen.add(raw.id);

    const clips = list(raw.regions);
    let gone = 0;
    for (const r of clips) {
      const found = t.regions.filter((x) => x.name === r.name);
      if (!found.length) { gone++; continue; }
      const start = Math.max(0, r.startPosition ?? 0);
      // Of a repeat that is cut where the song begins, less than 5 ms can't stay.
      const early = Math.min(...found.map((x) => x.start)) - start;
      miss(Math.abs(early * SR) < 0.5 || (r.startPosition < 0 && r.loopLength && early > 0 && early < 0.005), `start of ${r.name}`);
      if (typeof r.endPosition === 'number') miss(Math.abs(Math.max(...found.map((x) => x.start + x.duration)) - r.endPosition) < (r.startPosition < 0 && r.loopLength ? 0.005 : 0.5 / SR), `end of ${r.name}`);
      const [x] = found;
      if (x!.type === 'midi') miss(found.every((f) => f.type === 'midi' && f.notes.length === notes.get(r.sampleId)), `notes of ${r.name}`);
      else {
        if (r.playbackRate === 1 && !r.pitchShift && !r.loopLength) miss(Math.round((x!.start - x!.offset) * SR) === Math.round((r.startPosition ?? 0) * SR) - Math.round((r.sampleOffset ?? 0) * SR), `place in the sound of ${r.name}`);
        miss(x!.playbackRate === Math.abs(r.playbackRate || 1) || /speed/.test(text), `speed of ${r.name}`);
        miss(x!.reversed === r.playbackRate < 0, `direction of ${r.name}`);
        miss(x!.pitchShift === (r.pitchShift ?? 0) || /pitch/.test(text), `pitch of ${r.name}`);
      }
      miss(x!.gain === (r.gain ?? 1) || /gain/.test(text), `gain of ${r.name}`);
      miss(found.some((f) => f.loopLength === (r.loopLength ?? 0)) || /repeat/.test(text) || r.loopLength >= x!.duration, `loop of ${r.name}`);
    }
    const told = [...text.matchAll(/^(\d+) clips? on/gm)].reduce((sum, m) => sum + Number(m[1]), 0);
    miss(told >= gone, `${gone} clips, ${told} told`);

    const effects = list(raw.effects?.effects ?? raw.effects);
    const own = t.effects.slice(t.effects.length - effects.length);
    effects.forEach((e, i) => {
      const def = effectForBandlab(e.slug)?.def;
      const o = own[i];
      miss(o?.type === (def?.id ?? `bandlab:${e.slug}`) && o?.bypass === (e.bypass === true), `effect ${e.slug}`);
      if (!o || e.bypass) return;
      miss(def || text.includes(e.slug), `word about ${e.slug}`);
      for (const [key, value] of Object.entries(e.params ?? {})) {
        miss(value === null || o.params[key] === value || o.importedParams?.[key] === value || /Some settings/.test(text) || !def, `${e.slug}.${key} = ${JSON.stringify(value)}`);
      }
      for (const [key, points] of Object.entries(e.automation ?? {})) {
        if (!readable(points).length) continue;
        const kept = t.automation[lane.effect(o.id, key)] ?? (e.slug === 'cleanLimiter' && key === 'threshold' ? t.automation[lane.effect(o.id, 'input')] : undefined);
        miss((kept?.length ?? 0) >= new Set(readable(points).map((x) => x.position)).size || /moving setting/.test(text), `lane ${e.slug}.${key}`);
      }
    });
    if (!effects.length && /Magic/.test(raw.preset)) miss(text.includes(raw.preset), 'preset');
    for (const [key, points] of Object.entries(raw.automation ?? {})) {
      const given = readable(points);
      if (!given.length) continue;
      const kept = t.automation[key];
      miss(kept ? JSON.stringify(kept.map((x) => x.time)) === JSON.stringify(given.map((x) => x.position).sort((a, b) => a - b)) : text.includes(key), `lane ${key}`);
    }
    for (const s of list(raw.auxSends)) if (s.sendLevel > 0 || readable(s.automation).length) miss(t.sends.some((x) => x.level === s.sendLevel) || /shared effect/.test(text), 'send');
    const placed = new Set(clips.map((r) => r.sampleId));
    const patterns = list(raw.patterns).filter((x) => !placed.has(x.sampleId)).length;
    miss((t.sparePatterns?.length ?? 0) === patterns || /pattern/.test(text), 'pattern');
    if (raw.autoPitch?.scale) miss(t.autoPitch, 'vocal tuning');
    if (raw.autoPitch?.scale === 'scale_major' && raw.autoPitch.tonic === null) miss(/tuning/.test(text) && t.autoPitch!.scale.length === 12, 'key of the vocal tuning');
  }
  for (const n of p.origin!.notes) miss(!/undefined|\[object|NaN|\bnull\b/.test(n.text), `plain words in "${n.text}"`);
  return out;
}

async function check(seed: number, whole: boolean): Promise<string[]> {
  const song = oddSong(seed);
  const input = seed % 10 ? song : await zipOf({ 'manifest.json': song.manifest, 'revision.json': song.revision }, await Promise.all([...song.files].map(async ([path, b]) => [path, new Uint8Array(await b.arrayBuffer())] as [string, Uint8Array])));
  const [first, again] = [await importBandlab(input, deps), await importBandlab(input, deps)];
  const out = withoutIds(first.project) === withoutIds(again.project) ? [] : ['the same song twice'];
  out.push(...lost(song, first.project));
  validateProject(first.project);
  if (!whole) return out;
  const before = JSON.stringify(first.project);
  const done = withOriginals(await finishImport(first, undefined, standIns()));
  if (JSON.stringify(first.project) !== before) out.push('finishing changed what it was given');
  validateProject(done);
  const text = JSON.stringify(done, (_, v) => { if (typeof v === 'number' && !Number.isFinite(v)) out.push('a number without end'); return v; });
  const opened = await readBundle(await writeBundle(done, async (id) => first.assets.get(id)));
  if (JSON.stringify(opened.project) !== text || JSON.stringify(withOriginals(opened.project)) !== text) out.push('saving and opening');
  if (done.exactMix && !usableMix(opened.project)) out.push('the finished mix');
  if (done.origin!.notes.some((n) => /could not be compared/.test(n.text)) && done.tracks.some((t) => !t.muted && (t.playback === 'exact' || t.regions.length))) out.push('comparing with the finished mix');
  return out;
}

const count = Number(process.env.ODD) || 500;
const start = Number(process.env.ODD_FROM) || 1;
/** Lining a song up with its finished mix takes 40 times as long as reading it, so only some go all the way. */
const every = Number(process.env.ODD_EVERY) || 12;
test(`${count} odd projects arrive whole, or say what is missing`, async () => {
  const problems = new Map<string, number[]>();
  let slowest = 0;
  for (let seed = start; seed < start + count; seed++) {
    const from = performance.now();
    const found = await check(seed, seed % every === 0).catch((cause: Error) => [`threw ${cause.message}`]);
    slowest = Math.max(slowest, performance.now() - from);
    for (const what of new Set(found)) {
      const kind = what.replace(/\d[\d.]*/g, '0');
      problems.set(kind, [...problems.get(kind) ?? [], seed]);
    }
  }
  expect([...problems].map(([what, seeds]) => `${what} (${seeds.length}: seeds ${seeds.slice(0, 5).join(', ')})`)).toEqual([]);
  expect(slowest).toBeLessThan(10_000);
}, 600_000);
