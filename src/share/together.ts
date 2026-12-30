import { fingerprint, isAsImported, isFrozen, withOriginals } from '../model/ops.ts';
import type { Project } from '../model/types.ts';
import { applyBatch } from './batch.ts';
import { diff, type Change } from './changes.ts';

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
    if (key === 'assets' || key === 'automation') return pair(Object.values(x), Object.values(y));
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
const unchanged = (p: Project) => isAsImported(p) && p.name === p.exactMix?.untouched?.name;

/** Keep the shared mix, import report and measured rest. Only the difference since import is ours. */
export function joining(mine: Project, theirs: Project): Joining {
  const separate = { changes: [], files: new Map<string, string>(), separate: true };
  const a = mine.exactMix?.untouched;
  const b = theirs.exactMix?.untouched;
  if (!a || !b || !mine.origin?.revisionId || !theirs.origin?.revisionId) return separate;
  if (mine.origin.revisionId !== theirs.origin.revisionId) {
    const newer = Date.parse(mine.origin.modifiedAt ?? '') > Date.parse(theirs.origin.modifiedAt ?? '');
    if (newer && unchanged(theirs)) {
      const changes = diff(theirs, { ...mine, id: theirs.id });
      return applyBatch(theirs, changes) ? { ...separate, separate: false, changes } : separate;
    }
    return !newer && unchanged(mine) ? { ...separate, separate: false } : separate;
  }
  const ids = idsOf(a, b);
  if (!ids) return separate;
  const files = new Map(Object.keys(a.assets).map((key) => [key, ids.get(key)!]));
  const before = withOriginals({ ...b, id: theirs.id, exactMix: theirs.exactMix });
  const translate = (p: Project) => {
    const next = mapped(withOriginals({ ...p, exactMix: mine.exactMix }), ids);
    return { ...next, id: theirs.id, origin: b.origin, exactMix: theirs.exactMix, cover: undefined };
  };
  // Positional matches must also agree on what each clip plays and what each lane controls.
  if (diff(before, translate(a)).length) return separate;
  const after = translate(mine);
  if (mine.exactMix?.rest) delete after.assets[mine.exactMix.rest.assetId];
  after.tracks = after.tracks.map((t, i) => {
    const old = mine.tracks[i]!;
    return isFrozen(t) && old.exact?.of === fingerprint(mine, old) ? { ...t, exact: { ...t.exact!, of: fingerprint(after, t) } } : t;
  });
  const changes = diff(before, after);
  return applyBatch(theirs, changes) ? { changes, files, separate: false } : separate;
}
