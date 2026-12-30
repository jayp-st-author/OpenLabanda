/** What the dock shows for the selected track and clip, or the bus whose effects were opened in the mixer. The frame, its tabs and the mixer are built around it. */
import { useState } from 'react';
import type { MidiRegion, Track } from '../../model/types.ts';
import { AudioClip } from './AudioClip.tsx';
import { busAsTrack } from './chain.ts';
import { EffectsTab } from './EffectsTab.tsx';
import { useFxBus } from './fxBus.ts';
import { PianoRoll } from './PianoRoll.tsx';
import { SoundTab } from './SoundTab.tsx';
import { StepGrid } from './StepGrid.tsx';
import { Empty, useDockClip, useDockTrack } from './shared.tsx';
import { createClip } from '../actions.ts';
import { transport, useView } from '../session.ts';
import { Button } from '../controls.tsx';
import './dock.css';
import './roll.css';
import './sound.css';

export type DockContent = 'clip' | 'sound' | 'effects';

export function Dock({ tab, onTab }: { tab: DockContent; onTab(tab: DockContent): void }) {
  const track = useDockTrack();
  const clip = useDockClip(track);
  const bus = useFxBus();
  const phone = useView((v) => v.size === 'phone');
  const twice = phone || typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 'Double-tap' : 'Double-click';
  if (tab === 'effects' && bus) return <EffectsTab key={bus.id} track={busAsTrack(bus)} bus />;
  if (!track) {
    return (
      <Empty>
        {tab === 'clip' ? `Select a clip to edit it here. ${twice} an empty spot on an instrument track to make one.`
          : tab === 'sound' ? 'Select a track to choose its sound.' : 'Select a track to add effects to it.'}
      </Empty>
    );
  }
  if (tab === 'sound') return <SoundTab key={track.id} track={track} />;
  if (tab === 'effects') return <EffectsTab key={track.id} track={track} />;
  if (!clip) {
    return (
      <Empty>
        <span>Select a clip on {track.name} to edit it here{track.kind === 'audio' ? '.' : `, or ${twice.toLowerCase()} an empty spot on the track to make one.`}</span>
        {phone && track.kind !== 'audio' && <Button primary icon="plus" onClick={() => createClip(track.id, transport.position())}>New clip here</Button>}
        <Button onClick={() => onTab('sound')}>{track.kind === 'audio' ? 'Vocal tuning' : 'Choose its sound'}</Button>
      </Empty>
    );
  }
  if (clip.type === 'audio') return <AudioClip key={clip.id} track={track} clip={clip} />;
  return track.kind === 'drums' ? <DrumClip track={track} clip={clip} /> : <PianoRoll track={track} clip={clip} />;
}

function DrumClip({ track, clip }: { track: Track; clip: MidiRegion }) {
  const [roll, setRoll] = useState(false);
  return roll
    ? <PianoRoll track={track} clip={clip} onSteps={() => setRoll(false)} />
    : <StepGrid track={track} clip={clip} onRoll={() => setRoll(true)} />;
}
