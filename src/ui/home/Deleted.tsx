/** Deleted songs, which can still come back for a while. */
import type { DeletedInfo } from '../../storage/db.ts';
import { Button } from '../controls.tsx';
import { askSure } from '../dialogs/ask.tsx';
import { formatSize, formatWhen } from '../format.ts';
import { db } from '../session.ts';
import { emptyDeleted, KEEP_DAYS } from '../song.ts';

export function Deleted({ songs, size, then, refresh }: { songs: DeletedInfo[]; size: number; then(job: Promise<unknown>): void; refresh(): void }) {
  return (
    <section aria-labelledby="home-deleted">
      <div className="home-tools">
        <h2 id="home-deleted">Deleted songs</h2>
        {songs.length > 0 && <Button danger icon="trash" aria-label="Empty deleted songs" onClick={() => emptyDeleted(songs.length, refresh)}>Empty</Button>}
      </div>
      {songs.length > 0 ? (
        <p className="dim">They take {formatSize(size)}, and go for good after {KEEP_DAYS} days. Until then they can come back with their versions and recordings.</p>
      ) : <p className="dim">Nothing here. A song you delete stays here for {KEEP_DAYS} days, in case you want it back.</p>}
      <ul className="home-songs">
        {songs.map((s) => (
          <li key={s.id} className="home-song">
            <div className="home-open"><span className="home-name">{s.name}</span><span className="dim">Deleted: {formatWhen(s.deletedAt)}</span></div>
            <div className="home-deleted-actions">
              <Button aria-label={`Restore ${s.name}`} onClick={() => then(db.unbin(s.id))}>Restore</Button>
              <Button
                danger aria-label={`Delete ${s.name} for good`}
                onClick={() => askSure({ title: 'Delete this song for good?', text: `"${s.name}", its versions and its recordings will be gone from this browser. This can't be undone.`, action: 'Delete for good', done: () => then(db.delete(s.id)) })}
              >
                Delete for good
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
