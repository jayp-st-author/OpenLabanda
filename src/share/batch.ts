import type { MidiRegion, Project, Track } from '../model/types.ts';
import { validateProject } from '../storage/validate.ts';
import { apply, byTime, type Change } from './changes.ts';
import type { Batch } from './session.ts';

const LIMIT = 1_000_000;
const encoder = new TextEncoder();
const bytes = (x: unknown) => encoder.encode(JSON.stringify(x)).length;

/** A large import can be a single track, or even a single clip. Every prefix must still be playable. */
function* pieces(c: Change, room: number): Generator<[Change, number]> {
  const size = bytes(c);
  if (size <= room) { yield [c, size]; return; }
  if ('put' in c && c.at.length === 1 && c.at[0] === 'tracks') {
    const t = c.put as Track;
    const empty = { ...c, put: { ...t, regions: [], automation: {} } };
    yield [empty, bytes(empty)];
    let after: string | null = null;
    for (const r of t.regions) {
      yield* pieces({ at: ['tracks', t.id, 'regions'], put: r, after }, room);
      after = r.id;
    }
    let lane: string | null = null;
    for (const [key, add] of Object.entries(t.automation)) {
      yield* pieces({ at: ['tracks', t.id, 'automation', key], cut: [], add, lane }, room);
      lane = key;
    }
  } else if ('put' in c && c.at[2] === 'regions' && 'notes' in c.put) {
    const r = c.put as MidiRegion;
    const empty = { ...c, put: { ...r, notes: [] } };
    yield [empty, bytes(empty)];
    yield* pieces({ at: ['regions', r.id, 'notes'], cut: [], add: r.notes }, room);
  } else if ('cut' in c && c.cut.length && c.add.length) {
    yield* pieces({ ...c, add: [] }, room);
    yield* pieces({ ...c, cut: [] }, room);
  } else if ('cut' in c && c.cut.length + c.add.length > 1) {
    const key = c.cut.length ? 'cut' : 'add';
    const items = c[key];
    // Equal-time, equal-pitch events are replaced together by diffTimed. Never resend half a tie forever.
    const middle = items.length >> 1;
    let mid = middle;
    while (mid && byTime(items[mid - 1]!, items[middle]!) === 0) mid--;
    if (!mid) {
      mid = middle;
      while (mid < items.length && byTime(items[mid]!, items[middle]!) === 0) mid++;
      if (mid === items.length) { yield [c, size]; return; }
    }
    yield* pieces({ ...c, [key]: items.slice(0, mid) }, room);
    yield* pieces({ ...c, [key]: items.slice(mid) }, room);
  } else yield [c, size];
}

/** Leave the remainder in the difference between base and shown, so it can still be edited or undone. */
export function firstBatch(client: string, n: number, all: Change[]): Batch | null {
  const batch: Batch = { client, n, changes: [] };
  const room = LIMIT - bytes(batch);
  let left = room;
  for (const c of all) for (const [change, size] of pieces(c, room)) {
    if (size > room) return null;
    if (size > left) return batch;
    batch.changes.push(change);
    left -= size + 1;
  }
  return batch;
}

/** Validate the result as a unit. Only skip regions already checked against this same asset list. */
export function applyBatch(before: Project, changes: Change[], history?: { theirs: Change[]; check?: boolean }): Project | null {
  try {
    let p = before;
    for (const c of changes) {
      if ('tempo' in c && (c.at.length || !Number.isFinite(c.tempo) || typeof c.stretch !== 'boolean')) return null;
      const next = apply(p, [c]);
      // Of two people deleting the same thing, only the first keeps the undo step.
      if (history && (next !== p || !('drop' in c))) {
        history.theirs.push(c);
        // A deleted target may still exist in history. The server song couldn't validate that edit.
        if (next === p) history.check = true;
      }
      p = next;
    }
    if (p === before) return p;
    if (p.loop !== before.loop) return null;
    const tracks = p.tracks.map((t, i) => {
      const old = before.tracks[i];
      if (p.assets !== before.assets || !old) return t;
      if (t.regions === old.regions) return { ...t, regions: [] };
      return { ...t, regions: t.regions.filter((r, j) => r !== old.regions[j]) };
    });
    validateProject({ ...p, tracks });
    // File validation accepts any finite length. Keep shared timelines within a day of audio.
    const limit = 86_400;
    for (const t of tracks) {
      for (const r of t.regions) {
        if (r.start + r.duration > limit || Math.abs(r.offset) > limit || r.loopLength > limit || r.fadeIn > limit || r.fadeOut > limit) return null;
        if (r.type === 'audio' && r.playbackRate > 1_000) return null;
        if (r.type === 'midi' && r.notes.some((n, i) => Math.abs(n.start) > limit || n.duration > limit || (i && n.start < r.notes[i - 1]!.start))) return null;
      }
      for (const points of Object.values(t.automation)) if (points.some((x) => Math.abs(x.time) > limit)) return null;
      if (t.instrument?.pads?.some((pad) => pad.length > limit || pad.offset > limit)) return null;
    }
    if (p.markers.some((m) => Math.abs(m.time) > limit) || Object.values(p.assets).some((a) => Math.abs(a.duration ?? 0) > limit)) return null;
    return p;
  } catch {
    return null;
  }
}
