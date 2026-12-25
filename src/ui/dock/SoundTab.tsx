/** What a track sounds like before effects: its instrument, drum kit or sampler, or vocal tuning for audio. */
import { useEffect, useState } from 'react';
import type { ParamValue, Track } from '../../model/types.ts';
import { SOUND } from '../../instruments/kits.ts';
import { defaultInstrumentParams, instruments } from '../../instruments/registry.ts';
import type { InstrumentCategory, InstrumentDef } from '../../instruments/types.ts';
import { IconButton, Select } from '../controls.tsx';
import { toastError } from '../session.ts';
import { hearInstrument, stopPreview } from './preview.ts';
import { Keyboard } from './Keyboard.tsx';
import { PadGrid } from './PadGrid.tsx';
import { Params } from './Params.tsx';
import { PlayBar } from './PlayBar.tsx';
import { SamplerPanel } from './SamplerPanel.tsx';
import { VocalTuning } from './VocalTuning.tsx';
import { changeTrack, endGesture, instrumentOf, playsKeys } from './shared.tsx';

const CATEGORIES: Record<InstrumentCategory, string> = {
  keys: 'Keys', synth: 'Leads', bass: 'Bass', pad: 'Pads', pluck: 'Plucks and bells', strings: 'Strings', brass: 'Brass and wind', guitar: 'Guitar',
  drums: 'Drum kits', sampler: 'Sampler',
};

export function SoundTab({ track }: { track: Track }) {
  return track.kind === 'audio' ? <VocalTuning track={track} /> : <InstrumentPanel track={track} />;
}

function InstrumentPanel({ track }: { track: Track }) {
  const def = instrumentOf(track);
  const params = track.instrument?.params ?? {};
  const setParam = (key: string, value: ParamValue) => changeTrack('Change sound', track.id, (t) => (
    { ...t, instrument: { ...t.instrument, id: t.instrument?.id ?? def.id, params: { ...t.instrument?.params, [key]: value } } }
  ), `sound-${key}-${track.id}`);
  const choose = (next: InstrumentDef) => {
    stopPreview();
    changeTrack('Change instrument', track.id, (t) => {
      const { pads, ...old } = t.instrument ?? { id: '', params: {} };
      // Drums that were given a sound of their own keep it in another kit. A sampler's pads would replace the kit.
      const kept = Object.entries(old.params).filter(([key]) => key.startsWith(SOUND));
      const keepPads = next.id === 'sampler' ? { pads: pads ?? [] } : pads && old.id !== 'sampler' ? { pads } : {};
      return { ...t, instrument: { ...old, id: next.id, params: { ...defaultInstrumentParams(next), ...Object.fromEntries(kept) }, ...keepPads } };
    });
  };
  const stand = track.instrument?.importedName;
  return (
    <div className="dock-sound">
      <Picker track={track} current={def} onChoose={choose} />
      <div className="dock-instrument">
        <div className="dock-instrument-head">
          <h3>{def.name}</h3>
          {stand && <span className="dim">Stands in for “{stand}” from BandLab</span>}
        </div>
        {def.id === 'sampler' ? <SamplerPanel key={track.id} track={track} onParam={setParam} /> : (
          <div className="dock-instrument-body">
            {def.pads && <PadGrid track={track} pads={def.pads} />}
            <Params defs={def.params} values={params} onChange={(p, v) => setParam(p.key, v)} onCommit={endGesture} midi="sound" />
          </div>
        )}
        <PlayBar keys={playsKeys(track)} />
        {playsKeys(track) && <Keyboard trackId={track.id} />}
      </div>
    </div>
  );
}

function Picker({ track, current, onChoose }: { track: Track; current: InstrumentDef; onChoose(def: InstrumentDef): void }) {
  // Drum tracks play pads and the others play keys, so each is offered what its notes fit.
  const fitting = instruments.filter((i) => i.category === 'sampler' || (i.category === 'drums') === (track.kind === 'drums'));
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [previewing, setPreviewing] = useState<string | null>(null);
  useEffect(() => stopPreview, []);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = fitting.filter((i) => (category === 'all' || i.category === category)
    && words.every((w) => `${i.name} ${CATEGORIES[i.category]}`.toLowerCase().includes(w)));
  const categories = Object.entries(CATEGORIES).filter(([id]) => fitting.some((i) => i.category === id));
  const hear = async (def: InstrumentDef) => {
    setPreviewing(def.id);
    try { await hearInstrument(def); } catch (e) { toastError(e); } finally { setPreviewing((now) => (now === def.id ? null : now)); }
  };
  return (
    <div className="dock-picker">
      <div className="dock-row">
        <input className="ctl-input" type="search" aria-label="Search instruments" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select
          label="Category" hideLabel value={category} options={[{ value: 'all', label: 'All' }, ...categories.map(([value, label]) => ({ value, label }))]}
          onChange={setCategory}
        />
      </div>
      <div className="dock-picker-list">
        {categories.map(([id, title]) => {
          const list = found.filter((i) => i.category === id);
          return list.length > 0 && (
            <section key={id} aria-label={title}>
              <h3>{title}</h3>
              {list.map((i) => (
                <div key={i.id} className={`dock-picker-row${i.id === current.id ? ' on' : ''}`}>
                  <button type="button" aria-pressed={i.id === current.id} onClick={() => onChoose(i)}>{i.name}</button>
                  {i.id !== 'sampler' && <IconButton small icon="play" label={`Hear ${i.name}`} on={previewing === i.id} onClick={() => void hear(i)} />}
                </div>
              ))}
            </section>
          );
        })}
        {!found.length && <p className="dim dock-pad">Nothing matches “{search}”.</p>}
      </div>
    </div>
  );
}
