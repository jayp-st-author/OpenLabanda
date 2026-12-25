/** One song in the Library, and what can be done with it. */
import { memo } from 'react';
import type { MouseEvent } from 'react';
import { run } from '../actions.ts';
import { Menu, type MenuItem, openMenu } from '../controls.tsx';
import { coverFrom } from '../cover.ts';
import { askText, showDialog } from '../dialogs/ask.tsx';
import { VersionsDialog } from '../dialogs/VersionsDialog.tsx';
import { chooseFiles } from '../files.ts';
import { Icon } from '../icons.tsx';
import { askEndSharing, endLabel } from '../online/Songs.tsx';
import { openOnline } from '../online/room.ts';
import { db, toast } from '../session.ts';
import { KEEP_DAYS, openSaved, saveBundle } from '../song.ts';
import { listen, stopListening, useListening } from './listen.ts';
import { Picture } from './Picture.tsx';
import { type Entry, lineOf } from './songs.ts';

const open = ({ id, online }: Entry): void => run(id ? openSaved(id) : openOnline(online!.id));

async function changePicture(id: string): Promise<void> {
  const [file] = await chooseFiles('image/*', false);
  if (file) await db.setCover(id, await coverFrom(file));
}

/** `then` does something and looks at the list again. */
function menuOf(e: Entry, then: (job: Promise<unknown>) => void): MenuItem[] {
  const { id, name, online, about } = e;
  const first: MenuItem = { label: 'Open', icon: 'folder', run: () => open(e) };
  const end: MenuItem[] = online ? [{ label: endLabel(online), run: () => askEndSharing(online, !!id) }] : [];
  if (!id) return [first, 'line', ...end];
  const both: MenuItem[] = [
    { label: 'Duplicate', icon: 'copy', run: () => then(db.duplicate(id)) },
    { label: 'Save as project file', icon: 'file', run: () => run(db.load(id).then(saveBundle)) },
    'line',
  ];
  // Going back, a name and a picture are edits there, which reach the others only from the open song.
  if (online) return [first, { label: 'Version history', icon: 'history', run: () => run(openSaved(id).then(() => showDialog(<VersionsDialog />))) }, ...both, ...end];
  return [
    first,
    { label: 'Version history', icon: 'history', run: () => showDialog(<VersionsDialog id={id} />) },
    { label: 'Rename', icon: 'pencil', run: () => askText({ title: 'Rename song', label: 'Name', value: name, action: 'Rename', done: (to) => then(db.rename(id, to)) }) },
    { label: 'Change picture', run: () => then(changePicture(id)) },
    ...(about?.cover ? [{ label: 'Remove picture', run: () => then(db.setCover(id, undefined)) }] : []),
    ...both,
    {
      label: 'Delete', icon: 'trash',
      run: () => then(db.bin(id).then(() => {
        if (useListening.getState().song?.id === id) stopListening();
        toast({ text: `Deleted "${name}". It stays under Deleted songs for ${KEEP_DAYS} days.`, actions: [{ label: 'Undo', run: () => then(db.unbin(id)) }] });
      })),
    },
  ];
}

function PlayButton({ song }: { song: Entry & { id: string } }) {
  const isIt = useListening((s) => s.song?.id === song.id);
  const playing = useListening((s) => s.playing && s.song?.id === song.id);
  return (
    <button type="button" className={`home-play${isIt ? ' on' : ''}`} aria-label={`${playing ? 'Pause' : 'Play'} ${song.name}`} onClick={() => void listen(song)}>
      <Icon name={playing ? 'pause' : 'play'} />
    </button>
  );
}

export const Row = memo(function Row({ song, then }: { song: Entry; then(job: Promise<unknown>): void }) {
  const { id, name, about } = song;
  const label = `More for ${name}`;
  const items = () => menuOf(song, then);
  const onContextMenu = (e: MouseEvent) => { e.preventDefault(); openMenu({ x: e.clientX, y: e.clientY }, items(), label); };
  return (
    <li className="home-song" onContextMenu={onContextMenu}>
      <div className="home-picture"><Picture about={about} />{id && <PlayButton song={{ ...song, id }} />}</div>
      <button type="button" className="home-open" onClick={() => open(song)}><span className="home-name">{name}</span><span className="dim">{about?.isImport && <><span className="home-from"><span className="sr-only">From </span>BandLab</span> · </>}{lineOf(song)}</span></button>
      <Menu label={label} items={items}><Icon name="more" /></Menu>
    </li>
  );
});
