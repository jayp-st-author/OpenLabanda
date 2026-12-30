/** Join closed songs from the Library. The local version also gives retries the same edit id. */
import { hashed } from '../../import/bandlab/song.ts';
import { readOriginal } from '../../import/library.ts';
import type { Project } from '../../model/types.ts';
import { ask, client, holdLine, person, read, Refused, write } from '../../online/client.ts';
import { editRow, openSong, saveVersion, setTitle } from '../../online/songs.ts';
import { download, fingerprint, type Links, pack, sounds, upload } from '../../online/sounds.ts';
import { applyBatch, firstBatch } from '../../share/batch.ts';
import { diff } from '../../share/changes.ts';
import { joining, merged } from '../../share/together.ts';
import { whileClosed } from '../../storage/db.ts';
import { importDeps } from '../files.ts';
import { db } from '../session.ts';
import { keep, type Link } from './keep.ts';
import { finishJoin, fresh, localSound, note, onlyNeeded, soundsOf } from './room.ts';
import { useOnline } from './state.ts';

export interface Match { id: string; name: string; handle?: string; same: string[]; answer?: boolean; agreed: boolean }
export interface Plan { song?: string; owner?: string; joined?: boolean; apart?: boolean; shared?: string[] }
export interface Matches { people: Match[]; plans: Record<string, Plan> }

/** Include changes on another computer, and any changes still waiting here in a closed tab. */
async function source(local: Project, link: Link | undefined, marked: boolean) {
  if (!link) return { project: local };
  if ((await keep.outbox(link.id)).length) return null;
  const { song } = link;
  const there = await openSong(song);
  let project = there.project;
  if (!marked && !link.brought && there.number) return null;
  let changed = !!link.renamed;
  for (const slot of await keep.slots(local.id)) {
    const state = await keep.state(local.id, slot);
    if (!state) return null;
    if (marked && (state.sent || diff(state.project, state.shown, state.rounded).length)) return null;
    let before = state.project;
    if (state.sent) {
      const known = await read<{ n: number }>(`edits/${song}/clients/${state.client}`);
      if (known && known.n >= state.sent.n) before = applyBatch(before, state.sent.changes) ?? before;
    }
    const shown = link.unopened ? onlyNeeded(local) : state.shown;
    const changes = diff(before, shown, state.rounded);
    if (marked && changes.length) return null;
    changed ||= !!changes.length;
    const next = merged(project, changes, { ...before, id: project.id });
    if (!next) return null;
    project = next;
  }
  if (link.renamed) project = { ...project, name: link.renamed };
  if (!link.brought && changed) return null;
  return { project, number: there.number, changed, base: there.base };
}

/** An id chosen by someone else never makes a file here ours to send. Only local additions can go up. */
async function transfer(song: string, mine: Project, shared: Project, after: Project, files: Map<string, string>, link: Link | undefined, signal: AbortSignal, confirmed: boolean) {
  const ready = new Set((await sounds(song)).filter((x) => x.ready).map((x) => x.asset));
  const brought = new Map<string, boolean>();
  note(brought, shared, false);
  const fromId = new Map([...files].map(([from, to]) => [to, from]));
  const own = new Set(soundsOf(mine));
  const send = new Map<string, Blob>();
  for (const id of soundsOf(after)) {
    const from = fromId.get(id) ?? id;
    if (brought.has(id)) {
      if (confirmed && own.has(from) && !mine.exactMix?.untouched?.assets[from] && (!link || link.brought?.get(from))) brought.set(id, true);
      continue;
    }
    if (!own.has(from) || (link && !link.brought?.get(from))) return null;
    brought.set(id, true);
    if (ready.has(id)) continue;
    const file = await localSound(from) ?? (link && await download(link.song, from, undefined, signal).catch((e: unknown) => {
      if (e instanceof Refused && (e.status === 403 || e.status === 404)) return null;
      throw e;
    }));
    if (!file) return null;
    send.set(id, file);
  }
  const copies = new Map<string, string>();
  for (const [from, to] of files) {
    if (from === to || await localSound(to)) continue;
    if (send.has(to)) { copies.set(from, to); continue; }
    if (!ready.has(to)) continue;
    const file = await localSound(from);
    if (!file) continue;
    const { sha } = await ask<Links>('link', { song, asset: to }, { signal });
    if (await fingerprint((await pack(file)).data) === sha) copies.set(from, to);
  }
  for (const [id, file] of send) await upload(song, id, file, undefined, signal, true);
  return { brought, copies };
}

export function bring(id: string, key: string, song: string, who: string, other: Match, signal: AbortSignal, joined = false) {
  return whileClosed(id, async () => {
    const links = await keep.links();
    const old = links.find((l) => l.id === id);
    if (links.some((l) => l.song === song) || (old && (old.role !== 'owner' || old.person !== who))) return;
    const local = await db.load(id);
    if (local.origin?.song !== key || local.origin.people?.length === 1) return;
    const into = old && await read<{ song: string; number: number }>(`songs/${old.song}/into`);
    const mine = await source(local, old, !!into);
    if (into && (into.song !== song || into.number !== mine?.number || mine.changed)) return 'separate' as const;
    const pair = `${who} ${old?.song ?? id} ${song}`;
    const version = await hashed(`join ${pair} ${JSON.stringify(mine?.project ?? local)}`);
    await db.snapshot(id, `Before it was joined with ${other.name}'s`, version);
    if (!joined) await ask('joinSong', { song, key }, { as: who, signal });
    const shared = await openSong(song);
    useOnline.setState((s) => s.me?.id === who && s.songs && !s.songs.some((x) => x.id === song) ? {
      songs: [{ id: song, name: shared.project.name, owner: other.name, role: 'editor', at: Date.now() }, ...s.songs],
    } : {});
    const separate = async (why: 'separate' | 'unsafe' = 'separate') => {
      const name = `${local.name.slice(0, 243)} (my version)`;
      if (old) {
        await setTitle(old.song, name);
        useOnline.setState((s) => s.me?.id === who && s.songs ? { songs: s.songs.map((x) => x.id === old.song ? { ...x, name } : x) } : {});
      }
      await db.rename(id, name, true);
      return why;
    };
    if (!mine || mine.project.origin?.song !== key || mine.project.origin.people?.length === 1 || shared.project.origin?.song !== key) return separate();
    const revision = mine.project.origin.revisionId;
    const original = revision && !into && (!old || !mine.project.exactMix?.untouched) ? await db.original(revision) : undefined;
    const free = !old && original?.project === id && await db.standing(original) === 'free';
    const rebuilt = original && !mine.project.exactMix?.untouched
      ? await readOriginal(original, db, importDeps).then((r) => onlyNeeded(r.project)).catch(() => undefined) : undefined;
    const plan = joining(onlyNeeded(into ? local : mine.project), shared.project, {
      free, linked: !!into, original: rebuilt, uploaded: mine.base, shared: shared.base,
    });
    const batch = firstBatch(version, 1, plan.changes);
    const known = !into && await read<{ uid: string }>(`edits/${song}/clients/${version}`);
    if (known && known.uid !== who) throw new Error('The edit belongs to someone else.');
    const backup = await hashed(`before ${pair}`);
    if (!known && !into && await read(`saves/${song}/list/${backup}`)) return separate('unsafe');
    if (!known && ((old && !old.brought && plan.changes.length) || plan.separate || !batch || !batch.changes.every((c, i) => c === plan.changes[i]) || batch.changes.length !== plan.changes.length)) return separate();
    const after = known || into ? shared.project : applyBatch(shared.project, plan.changes)!;
    const files = await transfer(song, mine.project, shared.project, after, plan.files, old, signal, !!known);
    if (!files) return separate();
    const { brought, copies } = files;
    if (batch?.changes.length) {
      if (!known) {
        await person(who);
        signal.throwIfAborted();
        await saveVersion(song, shared, `Before ${useOnline.getState().me!.name}'s changes were joined`, backup);
        const lib = await client();
        const free = holdLine(lib);
        try {
          const row = editRow(batch, shared.number + 1, who, lib.fb.serverTimestamp());
          await write(Object.fromEntries(Object.entries(row).map(([k, v]) => [`edits/${song}/${k}`, v])));
        } finally { free(); }
      }
      if (batch.changes.some((c) => 'set' in c && !c.at.length && 'name' in c.set)) await setTitle(song, after.name);
    }
    const confirmed = into ? shared : await openSong(song);
    if (!known && plan.changes.length && confirmed.number <= shared.number) throw new Error('Waiting for the joined changes.');
    signal.throwIfAborted();
    const project = { ...confirmed.project, id };
    const link: Link = {
      id, song, person: who, role: 'editor', name: project.name, messages: [], seen: 0, brought, joined: other.id,
      install: { version, slot: crypto.randomUUID(), files: copies },
    };
    if (old && !into) {
      await ask('into', { song: old.song, to: song, number: mine.number }, { as: who, signal });
      if (await read(`edits/${old.song}/last`) !== mine.number) return 'separate' as const;
    }
    await keep.replace(link, fresh(project, confirmed.number));
    await finishJoin(link);
    useOnline.setState((s) => s.me?.id === who && s.songs ? { songs: s.songs.map((x) => x.id === old?.song ? { ...x, folded: true } : x) } : {});
    return 'joined' as const;
  });
}
