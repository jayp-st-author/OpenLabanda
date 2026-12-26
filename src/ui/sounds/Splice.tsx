/** The sounds somebody has from Splice, the sample library. */
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import type { Sound } from '../../sounds/types.ts';
import { Button, IconButton, openMenu } from '../controls.tsx';
import { plural } from '../format.ts';
import { toast, toastError } from '../session.ts';
import { canChoose, chooseFolder, connect, forget, look, lookSoon, useSplice } from './folder.ts';
import { SoundList } from './SoundList.tsx';

interface Props {
  /** What the search of the panel leaves, of all packs or of the open one. */
  found: readonly Sound[];
  /** Whether something is searched for. */
  looking: boolean;
  /** Name of the open pack. */
  inside: string | null;
  open(pack: string | null): void;
}

/** With only one there is nothing to switch, and no buttons are shown. */
const SECTIONS: readonly { name: string; Section(props: Props): ReactNode }[] = [
  { name: 'On this computer', Section: Folder },
  // SPLICE SEARCH GOES HERE: { name: 'All of Splice', Section: SpliceSearch } from SpliceSearch.tsx. Nothing else has to change.
];

export function Splice(props: Props) {
  const [at, setAt] = useState(0);
  const { Section } = SECTIONS[at]!;
  return (
    <>
      {SECTIONS.length > 1 && (
        <nav className="sounds-views" aria-label="Where to look for Splice sounds">
          {SECTIONS.map(({ name }, i) => <button key={name} type="button" aria-current={i === at ? 'page' : undefined} onClick={() => setAt(i)}>{name}</button>)}
        </nav>
      )}
      <Section {...props} />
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

function Folder({ found, looking, inside, open }: Props) {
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
      {looking && <p className="sounds-count dim" role="status">{plural(found.length, 'sound')} found</p>}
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
