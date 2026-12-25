/** Starting chains, ours and the user's own. */
import { useRef, useState } from 'react';
import type { Track } from '../../model/types.ts';
import { Button, IconButton } from '../controls.tsx';
import { askSure, askText } from '../dialogs/ask.tsx';
import { plural } from '../format.ts';
import { toast, toastError } from '../session.ts';
import { download } from '../song.ts';
import { type Chain, effectName, replaceChain, toChain } from './chain.ts';
import { PRESET_GROUPS, presets } from './presets.ts';
import { type UserPreset, freeName, parsePresets, updatePresets, useUserPresets, writePresets } from './userPresets.ts';
import { Choice, Pop, changeChain } from './shared.tsx';

const TABS = [{ value: 'Mine', label: 'Mine' }, ...PRESET_GROUPS.map((g) => ({ value: g, label: g }))];
const contents = (c: Chain) => c.effects.map((e) => effectName(e.type)).join(', ');

function attempt(change: (list: UserPreset[]) => UserPreset[]): boolean {
  try { updatePresets(change); return true; } catch (e) { toastError(e); return false; }
}

export function PresetPop({ track, bus }: { track: Track; bus?: boolean }) {
  return <Pop label="Presets">{(close) => <PresetList track={track} bus={bus} close={close} />}</Pop>;
}

function PresetList({ track, bus, close }: { track: Track; bus?: boolean; close(): void }) {
  const mine = useUserPresets((s) => s.presets);
  const [tab, setTab] = useState<string>(() => (mine.length ? 'Mine' : bus ? 'Mix' : track.kind === 'drums' ? 'Drums' : track.kind === 'instrument' ? 'Keys' : 'Vocals'));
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

  return (
    <div className="dock-browser">
      <Choice label="Preset group" value={tab} options={TABS} onChange={setTab} />
      <div className="dock-browser-list">
        {tab === 'Mine' ? (
          <>
            {!mine.length && <p className="dim">Nothing saved yet. Build a chain you like, then save it here to use it in any song.</p>}
            {mine.map((p) => (
              <div key={p.name} className="dock-preset">
                <button type="button" onClick={() => use(p, p.name)}><strong>{p.name}</strong><span>{contents(p) || 'No effects'}</span></button>
                <IconButton small icon="pencil" label={`Rename ${p.name}`} onClick={() => rename(p)} />
                <IconButton small icon="trash" label={`Delete ${p.name}`} onClick={() => remove(p)} />
              </div>
            ))}
          </>
        ) : presets.filter((p) => p.group === tab).map((p) => (
          <button key={p.name} type="button" onClick={() => use(p, p.name)}><strong>{p.name}</strong><span>{contents(p)}</span></button>
        ))}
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
