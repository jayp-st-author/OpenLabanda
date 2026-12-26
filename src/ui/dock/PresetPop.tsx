/** Starting chains, ours and the user's own. */
import { useRef, useState } from 'react';
import type { Track } from '../../model/types.ts';
import { Button, IconButton } from '../controls.tsx';
import { askSure, askText } from '../dialogs/ask.tsx';
import { plural } from '../format.ts';
import { toast, toastError } from '../session.ts';
import { download } from '../song.ts';
import { type Chain, effectName, replaceChain, toChain } from './chain.ts';
import { makePresetLink } from './presetLink.ts';
import { PRESET_GROUPS, type Preset, presets } from './presets.ts';
import { type UserPreset, freeName, parsePresets, updatePresets, useUserPresets, writePresets } from './userPresets.ts';
import { Choice, Pop, changeChain } from './shared.tsx';

const TABS = [{ value: 'Mine', label: 'Mine' }, ...PRESET_GROUPS.map((g) => ({ value: g, label: g }))];
const contents = (c: Chain) => c.effects.map((e) => effectName(e.type)).join(', ');

/** The presets in the order of the list, under the heading each is found by. */
function sections(list: readonly Preset[], heading: (p: Preset) => string): [title: string, presets: Preset[]][] {
  const found = new Map<string, Preset[]>();
  for (const p of list) found.set(heading(p), [...found.get(heading(p)) ?? [], p]);
  return [...found];
}

function attempt(change: (list: UserPreset[]) => UserPreset[]): boolean {
  try { updatePresets(change); return true; } catch (e) { toastError(e); return false; }
}

export function PresetPop({ track, bus }: { track: Track; bus?: boolean }) {
  return <Pop label="Presets">{(close) => <PresetList track={track} bus={bus} close={close} />}</Pop>;
}

function PresetList({ track, bus, close }: { track: Track; bus?: boolean; close(): void }) {
  const mine = useUserPresets((s) => s.presets);
  const [tab, setTab] = useState<string>(() => (mine.length ? 'Mine' : bus ? 'Mix' : track.kind === 'drums' ? 'Drums' : track.kind === 'instrument' ? 'Keys' : 'Vocals'));
  const [search, setSearch] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const use = (chain: Chain, name: string) => changeChain(`Use preset ${name}`, track.id, (p) => replaceChain(p, track.id, chain));

  const saveCurrent = () => {
    close();
    askText({
      title: 'Save preset', label: 'Name', value: `${track.name} chain`, action: 'Save preset',
      done: (name) => {
        const chain = toChain(track);
        if (attempt((list) => [...list, { name: freeName(name, list), ...chain }])) toast({ text: `Preset “${name}” saved` });
      },
    });
  };
  const rename = (preset: UserPreset) => {
    close();
    askText({
      title: 'Rename preset', label: 'Name', value: preset.name, action: 'Rename',
      done: (name) => attempt((list) => list.map((p) => (p === preset ? { ...p, name: freeName(name, list.filter((x) => x !== preset)) } : p))),
    });
  };
  const remove = (preset: UserPreset) => {
    close();
    askSure({
      title: 'Delete preset', text: `“${preset.name}” is removed from this computer. Songs that use it keep their effects.`, action: 'Delete preset',
      done: () => attempt((list) => list.filter((p) => p !== preset)),
    });
  };
  const bring = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      const found = parsePresets(await chosen.text());
      updatePresets((list) => found.reduce((all, p) => [...all, { ...p, name: freeName(p.name, all) }], list));
      toast({ text: `${plural(found.length, 'preset')} imported` });
      setTab('Mine');
    } catch (e) { toastError(e); }
  };
  const copyLink = async (preset: UserPreset) => {
    try {
      // Start the clipboard write while the click still grants access.
      const link = makePresetLink(preset, location.origin + location.pathname);
      const data = link.then((text) => new Blob([text], { type: 'text/plain' }));
      // A browser that denies clipboard access may never read the item's promise.
      void data.catch(() => {});
      const write = async () => navigator.clipboard.write([new ClipboardItem({ 'text/plain': data })]);
      const [made, copied] = await Promise.allSettled([link, write()]);
      if (made.status === 'rejected') throw made.reason;
      if (copied.status === 'rejected') throw new Error('The browser didn\'t allow copying.');
      toast({ text: 'Preset link copied.' });
    } catch (e) { toastError(e); }
  };

  // A search goes through every group, and also finds presets by the effects in them.
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (...text: string[]) => words.every((w) => text.join(' ').toLowerCase().includes(w));
  const shownMine = words.length ? mine.filter((p) => fits(p.name, 'mine', contents(p))) : tab === 'Mine' ? mine : [];
  const shown = words.length
    ? sections(presets.filter((p) => fits(p.name, p.group, p.part, contents(p))), (p) => `${p.group}, ${p.part}`)
    : sections(presets.filter((p) => p.group === tab), (p) => p.part);

  return (
    <div className="dock-browser">
      <input className="ctl-input" type="search" aria-label="Search presets" placeholder="Search all presets" value={search} onChange={(e) => setSearch(e.target.value)} />
      <Choice label="Preset group" value={words.length ? null : tab} options={TABS} onChange={(to) => { setSearch(''); setTab(to); }} />
      <div className="dock-browser-list">
        {(shownMine.length > 0 || (tab === 'Mine' && !words.length)) && (
          <section aria-label="Mine">
            {words.length > 0 && <h3>Mine</h3>}
            {!mine.length && <p className="dim">Nothing saved yet. Build a chain you like, then save it here to use it in any song.</p>}
            {shownMine.map((p) => (
              <div key={p.name} className="dock-preset">
                <button type="button" onClick={() => use(p, p.name)}><strong>{p.name}</strong><span>{contents(p) || 'No effects'}</span></button>
                <IconButton small icon="copy" label="Copy link" aria-label={`Copy link for ${p.name}`} onClick={() => void copyLink(p)} />
                <IconButton small icon="pencil" label={`Rename ${p.name}`} onClick={() => rename(p)} />
                <IconButton small icon="trash" label={`Delete ${p.name}`} onClick={() => remove(p)} />
              </div>
            ))}
          </section>
        )}
        {shown.map(([title, list]) => (
          <section key={title} aria-label={title}>
            <h3>{title}</h3>
            {list.map((p) => (
              <button key={p.name} type="button" onClick={() => use(p, p.name)}><strong>{p.name}</strong><span>{contents(p)}</span></button>
            ))}
          </section>
        ))}
        {words.length > 0 && !shown.length && !shownMine.length && <p className="dim">Nothing matches “{search}”.</p>}
      </div>
      <div className="dock-row">
        <Button disabled={!track.effects.length} onClick={saveCurrent}>Save this chain</Button>
        <Button onClick={() => file.current?.click()}>Import presets</Button>
        <Button disabled={!mine.length} onClick={() => download(new Blob([writePresets(mine)], { type: 'application/json' }), 'OpenLabanda.Studio presets.json')}>Export presets</Button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { void bring(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
    </div>
  );
}
