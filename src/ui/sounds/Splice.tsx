/** The sounds somebody has from Splice, the sample library. */
import { useEffect, useMemo } from 'react';
import type { Sound } from '../../sounds/types.ts';
import { spliceAvailable } from '../../splice/account.ts';
import { Button, IconButton, openMenu } from '../controls.tsx';
import { plural } from '../format.ts';
import { toast, toastError } from '../session.ts';
import { canChoose, chooseFolder, connect, forget, look, lookSoon, useSplice } from './folder.ts';
import { SoundList } from './SoundList.tsx';
import SpliceSearch from './SpliceSearch.tsx';

interface Props {
  /** What the search of the panel leaves, of all packs or of the open one. */
  found: readonly Sound[];
  /** Says how many that are, or that they only come closest. */
  count: string;
  /** Whether something is searched for. */
  looking: boolean;
  /** Name of the open pack. */
  inside: string | null;
  open(pack: string | null): void;
}

/** `online`: the search of Splice itself is shown, which has a search field of its own, and not the folder. */
export function Splice({ online, show, ...props }: Props & { online: boolean; show(online: boolean): void }) {
  return (
    <>
      {spliceAvailable && (
        <nav className="sounds-views" aria-label="Where to look for Splice sounds">
          {[true, false].map((x) => <button key={String(x)} type="button" aria-current={x === online ? 'page' : undefined} onClick={() => show(x)}>{x ? 'All of Splice' : 'On this computer'}</button>)}
        </nav>
      )}
      {online ? <SpliceSearch /> : <Folder {...props} />}
      <p className="sounds-count dim">OpenLabanda.Studio isn't a partner of Splice and earns nothing from it. This is only here for people who already use Splice.</p>
    </>
  );
}

const choose = () => { chooseFolder().catch(toastError); };
const again = () => {
  look().then((fresh) => {
    const { state, problem } = useSplice.getState();
    if (state === 'here' && !problem) toast({ text: fresh ? `${plural(fresh, 'new sound')} in your Splice folder.` : 'Nothing new in your Splice folder.' });
  }, toastError);
};

function Folder({ found, count: said, looking, inside, open }: Props) {
  const { state, name, sounds, looking: busy, problem, stays } = useSplice();
  useEffect(() => {
    lookSoon();
    window.addEventListener('focus', lookSoon);
    return () => window.removeEventListener('focus', lookSoon);
  }, []);
  const packs = useMemo(() => {
    const count = new Map<string, number>();
    for (const s of sounds) count.set(s.pack, (count.get(s.pack) ?? 0) + 1);
    return [...count];
  }, [sounds]);

  if (state === 'new') return null;
  if (state === 'none') {
    return canChoose() ? (
      <div className="sounds-head">
        <p>Choose the folder where Splice keeps your sounds. It is called Splice, in your user folder or in Documents. Nothing in it is changed or uploaded.</p>
        <Button icon="folder" onClick={choose}>Choose your Splice folder</Button>
      </div>
    ) : <p className="sounds-empty dim">Your Splice folder can be used on a computer.</p>;
  }
  const more = (
    <IconButton icon="more" label="More for your Splice folder" onClick={(e) => openMenu(e.currentTarget, [
      { label: 'Another folder', icon: 'folder', run: choose },
      { label: 'Forget this folder', run: () => { forget().catch(toastError); } },
    ], name)} />
  );
  if (state === 'ask') {
    return (
      <div className="sounds-head">
        <Button icon="folder" onClick={() => { connect().catch(toastError); }}>Connect your Splice folder again</Button>
        {more}
        <p className="dim">The browser asks once more whether the studio may read “{name}”.</p>
        {problem && <p role="alert">{problem}</p>}
      </div>
    );
  }
  return (
    <>
      <div className="sounds-head">
        {inside ? <><Button onClick={() => open(null)}>All Splice packs</Button><h3>{inside}</h3></> : (
          <>
            {/* The list that other browsers give can't be read a second time. */}
            {stays && <Button onClick={again}>Look again</Button>}
            {more}
            {sounds.length > 0 && <p className="dim">{plural(sounds.length, 'sound')} in {plural(packs.length, 'pack')}, from the folder “{name}”.</p>}
            {!stays && <p className="dim">This browser can't remember the folder. Choose it again on your next visit.</p>}
          </>
        )}
        {problem && <p role="alert">{problem}</p>}
      </div>
      {looking && <p className="sounds-count dim" role="status">{said}</p>}
      {!sounds.length ? (
        !problem && <p className="sounds-empty dim" role="status">{busy ? `Looking through “${name}”` : `There are no sound files in “${name}”. Choose the folder that is called Splice.`}</p>
      ) : looking || inside ? (
        <SoundList key={inside} sounds={found} empty={looking ? 'Nothing fits. Try fewer words or clear the filters.' : 'This pack has no sounds any more.'} />
      ) : (
        <ul className="sounds-shelf">
          {packs.map(([pack, count]) => <li key={pack}><button type="button" onClick={() => open(pack)}><b>{pack}</b><small>{plural(count, 'sound')}</small></button></li>)}
        </ul>
      )}
    </>
  );
}
