/** The Library: your songs, whenever none is open. */
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { onlineAvailable } from '../../online/config.ts';
import { run } from '../actions.ts';
import { Button, Menu, type MenuItem, topDialog } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { BRING_SONGS, bringSongs, openBandlabDialog } from '../dialogs/ImportDialogs.tsx';
import { MasterFilesDialog } from '../dialogs/MasterFilesDialog.tsx';
import { chooseFiles } from '../files.ts';
import { formatSize, plural } from '../format.ts';
import { Icon, Mark } from '../icons.tsx';
import { LIBRARY_READY, LibraryLine, LibraryStrip } from '../library.tsx';
import { AccountButton } from '../online/Account.tsx';
import { UploadLine } from '../online/BandlabOnline.tsx';
import { Glyph, PrivacyLink, TermsLink } from '../online/bits.tsx';
import { useQueue, who } from '../online/queue.ts';
import { refreshQuietly } from '../online/session.ts';
import { Invitations, useLinks } from '../online/Songs.tsx';
import { useOnline } from '../online/state.ts';
import { useView } from '../session.ts';
import { newSong, useApp } from '../song.ts';
import { showBand, useBand } from './address.ts';
import { Deleted } from './Deleted.tsx';
import { Invitation } from './Invitation.tsx';
import { playOrPause, stopListening, useListening } from './listen.ts';
import { PlayerBar } from './PlayerBar.tsx';
import { Row } from './Row.tsx';
import { arrange, entriesOf, type Sort, useSongs, type View } from './songs.ts';
import './home.css';

/** Stays as it is while a song is open in between. */
export const useHome = create<{ view: View; sort: Sort; search: string }>(() => ({ view: 'all', sort: 'changed', search: '' }));
/** How far down the list was, for the way back from a song. */
let scrolled = 0;

const SORTS: Record<Sort, string> = { changed: 'Last changed', name: 'Name', newest: 'Newest' };
interface Place { view: View; name: string; icon: ReactNode }
/** The links on the left. More kinds of songs, or other pages, go in here. */
const PLACES: Place[] = [{ view: 'all', name: 'All songs', icon: <Icon name="wave" /> }, { view: 'bandlab', name: 'From BandLab', icon: <Icon name="bring" /> }];
const ONLINE_PLACES: Place[] = [{ view: 'shared', name: 'Shared with me', icon: <Glyph name="person" /> }, { view: 'together', name: 'Collaborations', icon: <Glyph name="share" /> }];
const NONE: Record<View, string> = {
  all: 'No songs yet.', bandlab: 'No songs from BandLab yet. Import brings them here.', shared: 'Nobody has shared a song with you yet.',
  together: 'Nothing yet. Open a song, press Share, and it shows here on every device you sign in on.', deleted: '',
};

const isBusy = (el: Element | null): boolean => !!topDialog() || !!el?.closest?.('button, input, select, textarea, a, summary, [popover]');

/** Bytes this site takes in the browser. Undefined where the browser doesn't say. */
function useSpace(songs: unknown): number | undefined {
  const [space, setSpace] = useState<number>();
  useEffect(() => { globalThis.navigator?.storage?.estimate?.().then(({ usage }) => setSpace(usage), console.debug); }, [songs]);
  return space;
}

/** The bands' screens, fetched once there is a band to show. Null until then, and without a connection. */
function useBandScreens(wanted: boolean): typeof import('../online/Bands.tsx') | null {
  const [screens, setScreens] = useState<typeof import('../online/Bands.tsx') | null>(null);
  useEffect(() => { if (wanted) import('../online/Bands.tsx').then(setScreens, console.debug); }, [wanted]);
  return screens;
}

export function Home({ openFiles }: { openFiles(files: File[]): void }) {
  const { songs, problem, bin, refresh } = useSongs();
  const { view: chosen, sort, search } = useHome();
  const notice = useApp((s) => s.notice);
  const arriving = useApp((s) => (!!s.asking && s.asking !== 'lost') || (!!s.library && !s.library.isOver));
  const came = useApp((s) => s.library?.songs.filter((x) => x.state === 'ready').length ?? 0);
  const phone = useView((v) => v.size === 'phone');
  const me = useOnline((s) => s.me);
  const online = useOnline((s) => s.songs);
  const links = useLinks();
  const bands = useOnline((s) => s.bands.length > 0);
  const space = useSpace(songs);
  const signedIn = onlineAvailable && !!me;
  const invited = !!who();
  const goesOnline = useQueue((s) => s.choice.on) && invited;
  // Also when it was turned off since.
  const wentOnline = useQueue((s) => s.all > s.waiting.size) && invited;
  const view = signedIn || !ONLINE_PLACES.some((p) => p.view === chosen) ? chosen : 'all';
  const asked = useBand((s) => s.id);
  const band = signedIn ? asked : null;
  const screens = useBandScreens(signedIn && (bands || !!band));
  const entries = useMemo(() => songs && entriesOf(songs, online ?? [], links), [songs, online, links]);
  const shown = useMemo(() => entries && arrange(entries, view, sort, search), [entries, view, sort, search]);
  const copies = shown?.filter((s) => s.online?.folded) ?? [];
  const body = useRef<HTMLDivElement>(null);
  const listed = !!songs;
  useLayoutEffect(() => { if (listed) body.current!.scrollTop = scrolled; }, [listed]);
  // The storage tells only the other tabs of a new song.
  useEffect(() => { if (came) void refresh(); }, [came]);
  const then = useCallback((job: Promise<unknown>) => run(job.finally(refresh)), [refresh]);

  useEffect(() => {
    refreshQuietly();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || !useListening.getState().song || isBusy(e.target as Element | null)) return;
      e.preventDefault();
      if (!e.repeat) playOrPause();
    };
    window.addEventListener('keydown', onKey);
    // This screen goes when a song opens.
    return () => { window.removeEventListener('keydown', onKey); stopListening(); };
  }, []);

  const importItems = (): MenuItem[] => [
    { label: BRING_SONGS, icon: 'bring', run: bringSongs },
    { label: 'Open a file', icon: 'folder', ...(!phone && { about: 'Or drop it anywhere: songs, BandLab exports, audio and MIDI' }), run: () => void chooseFiles().then(openFiles) },
    { label: 'Master finished files', icon: 'effects', run: () => showDialog(<MasterFilesDialog />) },
  ];
  const sortItems = (): MenuItem[] => (Object.keys(SORTS) as Sort[]).map((s) => ({ label: SORTS[s], checked: s === sort, run: () => useHome.setState({ sort: s }) }));
  const create = <Button primary icon="plus" className="home-new" onClick={() => run(newSong())}>New song</Button>;
  const link = ({ view: to, name, icon }: Place, count?: number) => (
    <button key={to} type="button" aria-current={to === view && !band ? 'page' : undefined} onClick={() => { useHome.setState({ view: to }); showBand(null); }}>
      {icon}<span>{name}</span>{!!count && <span className="home-count num">{count}</span>}
    </button>
  );
  const isEmpty = !entries?.length;
  const field = !isEmpty && (
    <label className="home-search">
      <Icon name="search" />
      <input className="ctl-input" type="search" aria-label="Search songs and people" placeholder="Search songs and people" value={search} onChange={(e) => useHome.setState({ search: e.target.value })} />
    </label>
  );
  const voice = () => run(import('../voice/VoiceDialog.tsx').then((v) => v.openVoice()));
  const places = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!phone) return;
    const nav = places.current!;
    const current = nav.querySelector('[aria-current="page"]');
    if (!current) return;
    const row = nav.getBoundingClientRect(), item = current.getBoundingClientRect();
    nav.scrollLeft += Math.min(0, item.left - row.left) + Math.max(0, item.right - row.right);
  }, [phone, view, band, screens, signedIn]);
  /** The first visit: the page itself says how to begin. */
  const isFirst = songs?.length === 0 && isEmpty && !signedIn && !arriving;
  const whole = !arriving && !!songs && isEmpty && <Button icon="bring" className="home-new" onClick={bringSongs}>{BRING_SONGS}</Button>;

  return (
    <div className="home">
      <header className="home-head">
        <h1><Mark size={32} /><span>OpenLa<b>banda</b><span className="sr-only">, Library</span></span></h1>
        {onlineAvailable && <AccountButton words />}
      </header>
      <div ref={body} className="home-body" onScroll={(e) => { if (listed) scrolled = e.currentTarget.scrollTop; }}>
        <div className="home-side">
          <div className="home-links">
            <nav ref={places} aria-label="Library">
              {PLACES.map((p) => link(p))}
              {signedIn && ONLINE_PLACES.map((p) => link(p))}
              {signedIn && bands && screens && <><h2>Bands</h2><screens.BandLinks open={showBand} current={band} /></>}
              {!phone && <>
                <hr />
                {link({ view: 'deleted', name: 'Deleted songs', icon: <Icon name="trash" /> }, bin.songs.length)}
                <button type="button" onClick={bringSongs}><Icon name="bring" /><span>{BRING_SONGS}</span></button>
                <button type="button" aria-haspopup="dialog" onClick={voice}><Icon name="mic" /><span>Voice training</span></button>
              </>}
            </nav>
            {phone && (
              <Menu className="home-places" label={`More places, ${plural(bin.songs.length, 'deleted song')}`} items={() => [
                { label: `Deleted songs (${bin.songs.length})`, icon: 'trash', checked: view === 'deleted', run: () => { useHome.setState({ view: 'deleted' }); showBand(null); } },
                { label: 'Voice training', icon: 'mic', run: voice },
              ]}><Icon name="more" />{!!bin.songs.length && <span>{bin.songs.length}</span>}</Menu>
            )}
          </div>
          <p className="dim">
            {songs && `${plural(songs.length, 'song')}${space && songs.length ? `, ${formatSize(space)} in this browser` : ''}. `}
            {goesOnline || wentOnline
              ? `Songs are kept in this browser, on this ${phone ? 'device' : 'computer'}. What you share is online too, and so are ${goesOnline ? 'your songs from BandLab, one after the other' : 'songs from BandLab that went online before'}. Only you can open those until you share one.`
              : `Songs stay in this browser, on this ${phone ? 'device' : 'computer'}. ${onlineAvailable ? 'Only what you share goes online.' : 'Nothing is uploaded.'}`} <PrivacyLink />, <TermsLink />
          </p>
        </div>
        <main className="home-main" tabIndex={-1}>
          {notice && <p className="notice" role="alert">{notice}</p>}
          {problem && <div className="notice home-problem" role="alert"><p>Your songs can't be shown right now. {problem}</p><Button onClick={() => void refresh()}>Try again</Button></div>}
          <LibraryStrip showBookmark={openBandlabDialog} />
          {LIBRARY_READY && !arriving && <LibraryLine songs={songs} changed={refresh} />}
          {signedIn && <UploadLine songs={songs} refresh={refresh} />}
          {signedIn && <Invitations />}
          {band ? (
            <section aria-label="Band">
              {screens ? <screens.BandPage id={band} left={() => showBand(null)} edited={closeDialog} /> : <p role="status">The band shows once there is a connection.</p>}
            </section>
          ) : view === 'deleted' ? <Deleted {...bin} then={then} refresh={refresh} /> : (
            <section aria-label={[...PLACES, ...ONLINE_PLACES].find((p) => p.view === view)!.name}>
              {/* The list has no room for it on a phone. Without any songs it is at the bottom. */}
              {phone && !arriving && view === 'bandlab' && !isEmpty && <Button icon="bring" className="home-bring" onClick={bringSongs}>{BRING_SONGS}</Button>}
              <div className="home-tools">
                {phone && field}
                {!isEmpty && <Menu className="ctl-button" label={`Sort by: ${SORTS[sort]}`} items={sortItems}>{phone ? <Icon name="sort" /> : <><span>{SORTS[sort]}</span><Icon name="chevron" size={12} /></>}</Menu>}
                <span className="home-tools-gap" />
                <Menu className="ctl-button" label="Import" items={importItems}><Icon name="bring" />{!phone && <span>Import</span>}</Menu>
                {!phone && !isFirst && whole}
                {!phone && !isFirst && create}
              </div>
              {!phone && field}
              {isFirst && <Invitation start={!phone && create} />}
              {shown?.length === 0 && (!isEmpty || signedIn) && <p className="dim home-none">{search.trim() && !isEmpty ? `Nothing here matches "${search.trim()}".` : NONE[view]}</p>}
              <ul className="home-songs" aria-label="Songs">{shown?.filter((s) => !s.online?.folded).map((s) => <Row key={s.key} song={s} then={then} />)}</ul>
              {!!copies.length && <details className="online-copies">
                <summary>Copies from before joining ({copies.length})</summary>
                <ul className="home-songs">{copies.map((s) => <Row key={s.key} song={s} then={then} />)}</ul>
              </details>}
              {signedIn && me.invited && !online && <p className="dim" role="status">Your online songs show once there is a connection. Those you have opened here open without one.</p>}
              {search.trim() && <p className="sr-only" role="status">{plural(shown?.length ?? 0, 'song')} found</p>}
            </section>
          )}
        </main>
      </div>
      <footer className="home-foot"><PlayerBar />{phone && !isFirst && whole}{phone && create}</footer>
    </div>
  );
}
