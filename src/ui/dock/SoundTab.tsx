/** What a track sounds like before effects: its instrument, drum kit or sampler, or vocal tuning for audio. */
import { useCallback } from 'react';
import type { ParamValue, Track } from '../../model/types.ts';
import { editTrack } from '../../model/ops.ts';
import { SOUND } from '../../instruments/kits.ts';
import { defaultInstrumentParams } from '../../instruments/registry.ts';
import type { InstrumentDef } from '../../instruments/types.ts';
import { stopPreview } from './preview.ts';
import { InstrumentPicker } from './InstrumentPicker.tsx';
import { Keyboard } from './Keyboard.tsx';
import { PadGrid } from './PadGrid.tsx';
import { Params } from './Params.tsx';
import { PlayBar } from './PlayBar.tsx';
import { SamplerPanel } from './SamplerPanel.tsx';
import { usedSound } from './soundShelf.ts';
import { VocalTuning } from './VocalTuning.tsx';
import { changeTrack, edit, endGesture, instrumentOf, playsKeys } from './shared.tsx';

const namedFor = (name: string, base: string): boolean => (
  name === base || (name.startsWith(base) && /^ [1-9]\d*$/.test(name.slice(base.length)))
);

export function SoundTab({ track }: { track: Track }) {
  return track.kind === 'audio' ? <VocalTuning track={track} /> : <InstrumentPanel track={track} />;
}

function InstrumentPanel({ track }: { track: Track }) {
  const def = instrumentOf(track);
  const params = track.instrument?.params ?? {};
  const setParam = (key: string, value: ParamValue) => changeTrack('Change sound', track.id, (t) => (
    { ...t, instrument: { ...t.instrument, id: t.instrument?.id ?? def.id, params: { ...t.instrument?.params, [key]: value } } }
  ), `sound-${key}-${track.id}`);
  const { id } = track;
  const choose = useCallback((next: InstrumentDef) => {
    stopPreview();
    usedSound(next.id);
    edit('Change instrument', (p) => editTrack(p, id, (t) => {
      const { pads, ...old } = t.instrument ?? { id: '', params: {} };
      let name = t.name;
      // ponytail: names matching these patterns look automatic, track name origin if they need to be distinguished.
      if (!t.instrument?.importedName && (namedFor(name, t.kind === 'drums' ? 'Drums' : 'Instrument') || namedFor(name, instrumentOf(t).name))) {
        const taken = new Set(p.tracks.filter((other) => other.id !== id).map((other) => other.name));
        name = next.name;
        for (let n = 2; taken.has(name); n++) name = `${next.name} ${n}`;
      }
      // Drums that were given a sound of their own keep it in another kit. A sampler's pads would replace the kit.
      const kept = Object.entries(old.params).filter(([key]) => key.startsWith(SOUND));
      const keepPads = next.id === 'sampler' ? { pads: pads ?? [] } : pads && old.id !== 'sampler' ? { pads } : {};
      return { ...t, name, instrument: { ...old, id: next.id, params: { ...defaultInstrumentParams(next), ...Object.fromEntries(kept) }, ...keepPads } };
    }));
  }, [id]);
  const stand = track.instrument?.importedName;
  return (
    <div className="dock-sound">
      <InstrumentPicker trackId={id} drums={track.kind === 'drums'} current={def.id} onChoose={choose} />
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
