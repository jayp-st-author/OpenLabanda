/** Join closed songs from the Library. The local version also gives retries the same edit id. */
import { hashed } from '../../import/bandlab/song.ts';
import type { Project } from '../../model/types.ts';
import { ask, client, holdLine, person, read, write } from '../../online/client.ts';
import { editRow, openSong, setTitle } from '../../online/songs.ts';
import { download, fingerprint, type Links, pack, sounds, upload } from '../../online/sounds.ts';
import { applyBatch, firstBatch } from '../../share/batch.ts';
import { diff } from '../../share/changes.ts';
import { joining } from '../../share/together.ts';
import { whileClosed } from '../../storage/db.ts';
import { db } from '../session.ts';
import { keep, type Link } from './keep.ts';
import { finishJoin, fresh, localSound, note, onlyNeeded, soundsOf } from './room.ts';
import { useOnline } from './state.ts';

export interface Match { id: string; name: string; handle?: string; same: string[]; answer?: boolean; agreed: boolean }
export interface Plan { song?: string; owner?: string; wait?: boolean; apart?: boolean; shared?: string[] }
export interface Matches { people: Match[]; plans: Record<string, Plan> }

export async function complete(link: Link, signal: AbortSignal): Promise<void> {
  await finishJoin(link);
  if (link.retire) {
    await ask('retire', { ...link.retire, to: link.song }, { as: link.person, signal });
    const old = link.retire.song;
    delete link.retire;
    await keep.put(link);
    useOnline.setState((s) => s.me?.id === link.person && s.songs ? { songs: s.songs.filter((x) => x.id !== old) } : {});
  }
}

/** Include changes on another computer, and any changes still waiting here in a closed tab. */
async function source(local: Project, link?: Link) {
  if (!link) return { project: local };
  if ((await keep.outbox(link.id)).length) throw new Error('Send the waiting messages first.');
  const { song } = link;
  const [there, created] = await Promise.all([openSong(song), read<number>(`songs/${song}/created`)]);
  if (!created) throw new Error('The song is no longer online.');
  let project = { ...there.project, id: local.id };
  link.brought ??= new Map(soundsOf(local).map((id) => [id, true]));
  for (const slot of await keep.slots(local.id)) {
    const state = await keep.state(local.id, slot);
    if (!state) continue;
    let before = state.project;
    if (state.sent) {
      const known = await read<{ n: number }>(`edits/${song}/clients/${state.client}`);
      if (known && known.n >= state.sent.n) before = applyBatch(before, state.sent.changes) ?? before;
    }
    const shown = link.unopened ? onlyNeeded(local) : state.shown;
    note(link.brought, before, false);
    note(link.brought, shown, true);
    const next = applyBatch(project, diff(before, shown, state.rounded));
    if (!next) throw new Error('The changes in this song could not be put together.');
    project = next;
  }
  if (link.renamed) project = { ...project, name: link.renamed };
  return { project, retire: { song, created, number: there.number } };
}

/** An id chosen by someone else never makes a file here ours to send. Only local additions can go up. */
async function transfer(song: string, mine: Project, shared: Project, after: Project, files: Map<string, string>, link: Link | undefined, signal: AbortSignal, confirmed: boolean) {
  const ready = new Set((await sounds(song)).filter((x) => x.ready).map((x) => x.asset));
  const brought = new Map<string, boolean>();
  note(brought, shared, false);
  const own = new Set(soundsOf(mine));
  const copies = new Map<string, string>();
  for (const [from, to] of files) {
    if (!ready.has(to) || await localSound(to)) continue;
    const file = await localSound(from);
    if (!file) continue;
    const { sha } = await ask<Links>('link', { song, asset: to }, { signal });
    if (await fingerprint((await pack(file)).data) === sha) copies.set(from, to);
  }
  for (const id of soundsOf(after)) {
    if (!own.has(id) || (link && !link.brought?.get(id))) continue;
    if (brought.has(id) && (!confirmed || id in (mine.exactMix?.untouched?.assets ?? {}))) continue;
    brought.set(id, true);
    if (ready.has(id)) continue;
    const file = await localSound(id) ?? (link && await download(link.song, id, undefined, signal));
    if (!file) throw new Error('One of your sounds is missing here.');
    await upload(song, id, file, undefined, signal, true);
  }
  return { brought, copies };
}

export function bring(id: string, key: string, song: string, who: string, other: Match, signal: AbortSignal) {
  return whileClosed(id, async () => {
    const links = await keep.links();
    const old = links.find((l) => l.id === id);
    if (links.some((l) => l.song === song) || (old && (old.role !== 'owner' || old.person !== who))) return;
    const local = await db.load(id);
    if (local.origin?.song !== key || local.origin.people?.length === 1) return;
    const mine = await source(local, old);
    if (mine.project.origin?.song !== key || mine.project.origin.people?.length === 1) return;
    const version = await hashed(`join ${who} ${id} ${song} ${JSON.stringify(mine.project)}`);
    await db.snapshot(id, `Before it was joined with ${other.name}'s`, version);
    await ask('joinSong', { song, key }, { as: who, signal });
    const shared = await openSong(song);
    if (shared.project.origin?.song !== key) throw new Error('This is another song.');
    const plan = joining(onlyNeeded(mine.project), shared.project);
    const batch = firstBatch(version, 1, plan.changes);
    if (!batch || !batch.changes.every((c, i) => c === plan.changes[i]) || batch.changes.length !== plan.changes.length) plan.separate = true;
    const known = await read<{ uid: string }>(`edits/${song}/clients/${version}`);
    if (known && known.uid !== who) throw new Error('The edit belongs to someone else.');
    const after = known || plan.separate ? shared.project : applyBatch(shared.project, plan.changes)!;
    const { brought, copies } = await transfer(song, mine.project, shared.project, after, plan.files, old, signal, !!known);
    const copy = plan.separate ? { ...mine.project, id: crypto.randomUUID(), name: `${local.name} (my version)` } : undefined;
    if (!plan.separate && batch?.changes.length) {
      if (!known) {
        await person(who);
        signal.throwIfAborted();
        const lib = await client();
        const free = holdLine(lib);
        try {
          const row = editRow(batch, shared.number + 1, who, lib.fb.serverTimestamp());
          await write(Object.fromEntries(Object.entries(row).map(([k, v]) => [`edits/${song}/${k}`, v])));
        } finally { free(); }
      }
      if (batch.changes.some((c) => 'set' in c && !c.at.length && 'name' in c.set)) await setTitle(song, after.name);
    }
    const confirmed = await openSong(song);
    signal.throwIfAborted();
    const project = { ...confirmed.project, id };
    const link: Link = {
      id, song, person: who, role: 'editor', name: project.name, messages: [], seen: 0, brought, joined: other.id, separate: plan.separate ? local.name : undefined,
      install: { version, slot: crypto.randomUUID(), files: copies, copy }, retire: mine.retire,
    };
    await keep.replace(link, fresh(project, confirmed.number));
    await complete(link, signal);
    useOnline.setState((s) => s.me?.id === who && s.songs ? {
      songs: [{ id: song, name: project.name, owner: other.name, role: 'editor', at: Date.now() }, ...s.songs.filter((x) => x.id !== old?.song && x.id !== song)],
    } : {});
    return plan.separate ? local.name : '';
  });
}
