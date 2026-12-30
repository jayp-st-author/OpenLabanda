import { fingerprint, isAsImported, isFrozen, withOriginals } from '../model/ops.ts';
import type { Project } from '../model/types.ts';
import { applyBatch } from './batch.ts';
import { diff, reached, type Change } from './changes.ts';

/** The import gives even two reads of the same file different ids. Require a one-to-one correspondence. */
function idsOf(a: Project, b: Project): Map<string, string> | null {
  const ids = new Map<string, string>();
  const taken = new Set<string>();
  function pair(x: unknown, y: unknown, key = ''): boolean {
    if (typeof x === 'string' && (key === 'id' || key === 'assetId' || key === 'mixdownAssetId')) {
      if (typeof y !== 'string' || !y) return false;
      if (ids.has(x)) return ids.get(x) === y;
      if (taken.has(y)) return false;
      ids.set(x, y);
      taken.add(y);
      return true;
    }
    if (Array.isArray(x)) return Array.isArray(y) && x.length === y.length && x.every((v, i) => pair(v, y[i]));
    if (!x || typeof x !== 'object') return typeof x === typeof y && (x === null ? y === null : !['type', 'kind'].includes(key) || x === y);
    if (!y || typeof y !== 'object' || Array.isArray(y)) return false;
    if (key === 'assets') return pair(Object.values(x), Object.values(y));
    if (key === 'automation') return Object.keys(x).length === Object.keys(y).length;
    const other = y as Record<string, unknown>;
    return Object.keys(x).length === Object.keys(y).length && Object.entries(x).every(([k, v]) => Object.hasOwn(y, k) && pair(v, other[k], k));
  }
  // JSON drops optional fields that are undefined, as on the way online.
  return pair(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b))) ? ids : null;
}

function mapped(project: Project, ids: Map<string, string>): Project {
  const id = (s: string) => ids.get(s) ?? s;
  function walk(x: unknown, key: string): unknown {
    if (Array.isArray(x)) return x.map((v) => walk(v, key));
    if (!x || typeof x !== 'object') return typeof x === 'string' && /^(id|assetId|trackId|groupId|busId|mixdownAssetId|before|fx)$/.test(key) ? id(x) : x;
    return Object.fromEntries(Object.entries(x).map(([k, v]) => {
      const to = key === 'assets' ? id(k) : key === 'automation' ? k.replace(/^(fx|send):([^:]+)/, (_, kind, ref) => `${kind}:${id(ref)}`) : k;
      return [to, walk(v, k)];
    }));
  }
  return walk(project, '') as Project;
}

export interface Joining { changes: Change[]; files: Map<string, string>; separate: boolean }

/** Never turn an ignored edit into permission to discard the source. */
export function merged(theirs: Project, changes: Change[], before = theirs): Project | null {
  const their = diff(before, theirs);
  const after = applyBatch(theirs, changes);
  if (!after || !changes.every((c) => reached(after, c)) || !their.every((c) => reached(after, c))) return null;
  const again = applyBatch(after, their);
  return again && !diff(after, again).length ? after : null;
}

/** Keep the shared mix, import report and measured rest. Only the difference since import is ours. */
export function joining(mine: Project, theirs: Project, free = false, linked = false): Joining {
  const separate = { changes: [], files: new Map<string, string>(), separate: true };
  const a = mine.exactMix?.untouched;
  const b = theirs.exactMix?.untouched;
  const unchanged = { ...separate, separate: false };
  if (linked) {
    const ids = a && b && idsOf(a, b);
    if (ids) for (const id of Object.keys(a!.assets)) if (ids.has(id)) unchanged.files.set(id, ids.get(id)!);
    return unchanged;
  }
  const replace = () => {
    const changes = diff(theirs, { ...mine, id: theirs.id });
    return merged(theirs, changes) ? { ...unchanged, changes } : separate;
  };
  if (!mine.origin?.revisionId || !theirs.origin?.revisionId) return separate;
  if (mine.origin.revisionId !== theirs.origin.revisionId) {
    const newer = Date.parse(mine.origin.modifiedAt ?? '') > Date.parse(theirs.origin.modifiedAt ?? '');
    if (newer && isAsImported(theirs)) return replace();
    return !newer && (free || isAsImported(mine)) ? unchanged : separate;
  }
  const different = () => free || isAsImported(mine) ? unchanged : isAsImported(theirs) ? replace() : separate;
  if (!a || !b) return free ? unchanged : separate;
  const ids = idsOf(a, b);
  if (!ids) return different();
  for (const key of Object.keys(mine.assets)) {
    if (key.startsWith('take-') && !ids.has(key)) ids.set(key, key.replace(/^take-([0-9a-f-]{36})-(\d+)(?:-([0-9a-f-]{36}))?$/, (_, family, n, recording) =>
      `take-${ids.get(family) ?? family}-${n}${recording ? `-${ids.get(recording) ?? recording}` : ''}`));
  }
  const files = new Map(Object.keys(mine.assets).filter((k) => ids.has(k)).map((key) => [key, ids.get(key)!]));
  const before = withOriginals({ ...b, id: theirs.id, exactMix: theirs.exactMix });
  const translate = (p: Project) => {
    const next = mapped(withOriginals({ ...p, exactMix: mine.exactMix }), ids);
    return { ...next, id: theirs.id, origin: b.origin, exactMix: theirs.exactMix, cover: undefined };
  };
  // Positional matches must also agree on what each clip plays and what each lane controls.
  const original = translate(a);
  const lanes = (p: Project) => p.tracks.map((t) => [Object.keys(t.automation).sort(), Object.keys(t.exact?.was?.automation ?? {}).sort()]);
  if (JSON.stringify(lanes(before)) !== JSON.stringify(lanes(original)) || diff(before, original).length) return different();
  const after = translate(mine);
  if (mine.exactMix?.rest) delete after.assets[mine.exactMix.rest.assetId];
  after.tracks = after.tracks.map((t, i) => {
    const old = mine.tracks[i]!;
    return isFrozen(t) && old.exact?.of === fingerprint(mine, old) ? { ...t, exact: { ...t.exact!, of: fingerprint(after, t) } } : t;
  });
  const changes = diff(before, after);
  return merged(theirs, changes, before) ? { changes, files, separate: false } : separate;
}
