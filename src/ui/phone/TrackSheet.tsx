/** The chosen track on a phone: what its head shows on a computer, and what recording needs. */
import { useStudio } from '../../model/store.ts';
import { lane } from '../../model/types.ts';
import { currentTrack, endGesture, run, setPan, setVolume, toggleMute, toggleSolo } from '../actions.ts';
import { Button, Fader, Menu, Meter, Switch } from '../controls.tsx';
import { showDialog } from '../dialogs/ask.tsx';
import { InputDialog } from '../dialogs/InputDialog.tsx';
import { formatDb, formatPan } from '../format.ts';
import { Icon } from '../icons.tsx';
import { arm, setInput, useInput } from '../recording.ts';
import { player, useView } from '../session.ts';
import { ClickSwitches } from '../TopBar.tsx';
import { addTrackMenu, KIND_ICON, PlaybackSwitch, trackMenu } from '../TrackHeads.tsx';

export function TrackSheet() {
  useStudio((s) => s.project);
  useStudio((s) => s.selection);
  const { armedId, monitoring } = useInput();
  const armedLanes = useView((s) => s.armedAutomation);
  const t = currentTrack();
  if (!t) {
    return (
      <div className="track-sheet">
        <p className="dim">Tap a track's name to change its volume or record on it.</p>
        <Menu label="Add track" items={addTrackMenu} className="ctl-button"><Icon name="plus" />Track</Menu>
      </div>
    );
  }
  const armed = armedId === t.id;
  // With a lane in charge, the fader would move without being heard.
  const led = (key: string) => !!t.automation[key]?.length && !armedLanes.has(t.id);
  return (
    <div className="track-sheet" role="group" aria-label={t.name}>
      <div className="track-sheet-row">
        <Icon name={KIND_ICON[t.kind]} />
        <h3>{t.name}</h3>
        <PlaybackSwitch track={t} />
        <Menu label={`More for ${t.name}`} items={() => trackMenu(t)}><Icon name="more" /></Menu>
      </div>
      <div className="track-sheet-row toggles">
        <Button aria-pressed={t.muted} onClick={() => toggleMute(t.id)}>Mute</Button>
        <Button aria-pressed={t.solo} onClick={() => toggleSolo(t.id)}>Solo</Button>
        <Button aria-pressed={armed} className="rec" icon="record" onClick={() => void arm(t)}>{armed ? 'Armed' : 'Arm'}</Button>
      </div>
      <div className="track-sheet-row">
        <span className="track-sheet-label" aria-hidden="true">Volume</span>
        <Fader
          label={`Volume of ${t.name}`} value={t.volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} showValue
          disabled={led(lane.volume)} onChange={(v) => setVolume(t.id, v)} onCommit={endGesture}
        />
      </div>
      <Meter read={() => player.level(t.id)} label={`Level of ${t.name}`} />
      <div className="track-sheet-row">
        <span className="track-sheet-label" aria-hidden="true">Pan</span>
        <Fader label={`Pan of ${t.name}`} value={t.pan} min={-1} max={1} defaultValue={0} format={formatPan} showValue disabled={led(lane.pan)} onChange={(v) => setPan(t.id, v)} onCommit={endGesture} />
      </div>
      <section aria-label="Recording">
        <h3>Recording</h3>
        {t.kind === 'audio' && (
          <>
            <Button icon="mic" onClick={() => showDialog(<InputDialog />)}>Choose the input</Button>
            <Switch label="Hear yourself (use headphones, or it howls)" checked={monitoring} onChange={(on) => run(setInput({ monitoring: on }))} />
          </>
        )}
        <ClickSwitches />
      </section>
    </div>
  );
}
