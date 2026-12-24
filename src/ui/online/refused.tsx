/** When the server doesn't take a change, what someone made is offered or kept as a song of its own. */
import type { Project } from '../../model/types.ts';
import { Button, Dialog } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { db, toast, toastError } from '../session.ts';
import { openSaved } from '../song.ts';
import { unsavedSounds } from '../sounds.ts';
import { refused } from './room.ts';

async function keepCopy(mine: Project): Promise<Project> {
  const copy = { ...mine, id: crypto.randomUUID(), name: `${mine.name} (my version)` };
  await db.save(copy, unsavedSounds());
  return copy;
}
const open = (copy: Project) => { closeDialog(); openSaved(copy.id).catch(toastError); };

export function watchRefusals(): void {
  refused.show = (reason, mine, listening) => {
    if (listening) {
      toast({
        text: 'You can only listen to this song, so your change was taken back.',
        actions: [{ label: 'Keep my change as a copy', run: () => { keepCopy(mine).then(open, toastError); } }],
      });
      return;
    }
    keepCopy(mine).then((copy) => {
      showDialog(
        <Dialog title="Your last change didn't fit" onClose={closeDialog}>
          <p>{/too large/.test(reason) ? 'It was too much at once to send to the others.' : 'It could no longer go together with what the others did, or you may no longer edit this song.'} The song now shows what everyone has.</p>
          <p>Nothing of yours is lost: "{copy.name}" on your start screen is the song as you had it.</p>
          <div className="ctl-dialog-actions"><Button onClick={() => open(copy)}>Open my version</Button><Button primary onClick={closeDialog}>Go on here</Button></div>
        </Dialog>,
      );
    }, toastError);
  };
}
