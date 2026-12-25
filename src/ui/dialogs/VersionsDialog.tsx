import { useEffect, useState } from 'react';
import type { VersionInfo } from '../../storage/db.ts';
import { run, song } from '../actions.ts';
import { Button, Dialog } from '../controls.tsx';
import { formatWhen } from '../format.ts';
import { OnlineVersions } from '../online/OnlineVersions.tsx';
import { db, toastError } from '../session.ts';
import { restoreVersion } from '../song.ts';
import { closeDialog } from './ask.tsx';

/** Of the open song, or of another one that is in this browser. */
export function VersionsDialog({ id = song().id }: { id?: string }) {
  const [versions, setVersions] = useState<VersionInfo[] | null>(null);
  useEffect(() => { db.versions(id).then(setVersions, toastError); }, [id]);
  return (
    <Dialog title="Version history" onClose={closeDialog}>
      {versions?.length === 0 && <p>No versions yet. Use "Save version" in the song menu before a big change, and you can always come back to it here.</p>}
      <ul className="rows">
        {versions?.map((v) => (
          <li key={v.id}>
            <span className="rows-main">{v.label}</span>
            <span className="dim">{formatWhen(v.savedAt)}</span>
            <Button onClick={() => { closeDialog(); run(restoreVersion(v.id)); }}>Go back to this</Button>
          </li>
        ))}
      </ul>
      <OnlineVersions />
    </Dialog>
  );
}
