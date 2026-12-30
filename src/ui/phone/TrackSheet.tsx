/** The chosen track on a phone: what its head shows on a computer, and what recording needs. */
import { isFarOff } from '../../engine/match.ts';
import { isFrozen } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { lane } from '../../model/types.ts';
import { currentTrack, endGesture, setPan, setVolume, toggleMute, toggleSolo } from '../actions.ts';
import { Button, Fader, Menu, Meter } from '../controls.tsx';
import { showDialog } from '../dialogs/ask.tsx';
import { HearYourself, InputDialog, openInputMenu } from '../dialogs/InputDialog.tsx';
import { KeyboardDialog, openKeyboardMenu } from '../dialogs/KeyboardDialog.tsx';
import { formatDb, formatPan } from '../format.ts';
import { Icon } from '../icons.tsx';
import { keyboardLabel, useKeyboards } from '../keyboards.ts';
import { useLongPress } from '../long-press.ts';
import { useMeasured } from '../match-watch.ts';
import { openNewTrack } from '../NewTrack.tsx';
import { arm, useInput } from '../recording.ts';
import { useView } from '../session.ts';
import { ClickSettings } from '../TopBar.tsx';
import { FAR_OFF, KIND_ICON, levelOf, PlaybackSwitch, trackMenu } from '../TrackHeads.tsx';

export function TrackSheet() {
  useStudio((s) => s.project);
  useStudio((s) => s.selection);
  useKeyboards();
  // Whether the track is far off may turn out while this is open.
  useMeasured();
  const armedIds = useInput((s) => s.armed);
  const armedLanes = useView((s) => s.armedAutomation);
  const t = currentTrack();
  const press = useLongPress(() => { if (t) void arm(t, true); }, (e) => { if (t) void (t.kind === 'audio' ? openInputMenu : openKeyboardMenu)({ x: e.clientX, y: e.clientY }, t); });
  if (!t) {
    return (
      <div className="track-sheet">
        <p className="dim">Tap a track's name to change its volume or record on it.</p>
        <Button icon="plus" aria-label="Add track" aria-haspopup="dialog" onClick={openNewTrack}>Track</Button>
      </div>
    );
  }
  const armed = armedIds.includes(t.id);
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
      {/* A finger gets no tooltips. A frozen track has no switch. */}
      {!isFrozen(t) && isFarOff(t) && <p className="dim">{FAR_OFF}.</p>}
      <div className="track-sheet-row toggles">
        <Button data-midi={`track/${t.id}/mute`} aria-pressed={t.muted} onClick={() => toggleMute(t.id)}>Mute</Button>
        <Button data-midi={`track/${t.id}/solo`} aria-pressed={t.solo} onClick={() => toggleSolo(t.id)}>Solo</Button>
        <Button data-midi={`track/${t.id}/arm`} aria-pressed={armed} className="rec" icon="record" onClick={(e) => void arm(t, e.ctrlKey || e.metaKey || undefined)} {...press}>{armed ? 'Armed' : 'Arm'}</Button>
      </div>
      <div className="track-sheet-row">
        <span className="track-sheet-label" aria-hidden="true">Volume</span>
        <Fader
          midi={`track/${t.id}/volume`} label={`Volume of ${t.name}`} value={t.volume} min={0} max={2} defaultValue={1} curve="gain" format={formatDb} showValue
          disabled={led(lane.volume)} onChange={(v) => setVolume(t.id, v)} onCommit={endGesture}
        />
      </div>
      <Meter read={() => levelOf(t.id, armed && t.kind === 'audio')} label={`Level of ${t.name}`} />
      <div className="track-sheet-row">
        <span className="track-sheet-label" aria-hidden="true">Pan</span>
        <Fader midi={`track/${t.id}/pan`} label={`Pan of ${t.name}`} value={t.pan} min={-1} max={1} defaultValue={0} format={formatPan} showValue disabled={led(lane.pan)} onChange={(v) => setPan(t.id, v)} onCommit={endGesture} />
      </div>
      <section aria-label="Recording">
        <h3>Recording</h3>
        {t.kind !== 'audio' ? <Button icon="keys" onClick={() => showDialog(<KeyboardDialog trackId={t.id} />)}>Keyboard: {keyboardLabel(t.id)}</Button> : (
          <>
            <Button icon="mic" onClick={() => showDialog(<InputDialog trackId={t.id} />)}>Choose the input</Button>
            <HearYourself trackId={t.id} />
          </>
        )}
        <ClickSettings hideVolume />
      </section>
    </div>
  );
}
