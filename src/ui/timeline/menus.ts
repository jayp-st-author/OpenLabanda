/** Right-click menus of the clip area. */
import type { AudioRegion, Id, Region } from '../../model/types.ts';
import { mapRegions, regionEnd, setAutomation, snap } from '../../model/ops.ts';
import {
  canPaste, copy, copyTrack, createClip, createMarker, cut, deleteSelection, deleteTrack, duplicateSelection, edit, mergeSelection,
  normaliseClips, nudgeMs, paste, renameClip, reverseSelection, run, selectedRegions, song, splitAt, toggleClipMute, trimToPlayhead,
} from '../actions.ts';
import { askText } from '../dialogs/ask.tsx';
import { backToOriginal, clipIntoNotes, clipToPad, exportSelection, guessDrums, removeNoise, STRENGTHS, type Strength, withNoise } from '../clip-work.ts';
import { type MenuItem, openMenu } from '../controls.tsx';
import { withoutEdits } from '../dock/audioEdits.ts';
import { loopAround, originalId, originalOf, takesOf, trackOf } from '../edits.ts';
import type { IconName } from '../icons.tsx';
import { showKeys } from '../keys.ts';
import type { LaneInfo } from '../lanes.ts';
import { chooseTake, type Comp, compOf, findComp, isBeyond, type Join, joinNear, moveJoin, setJoin } from '../takes.ts';
import { flatten, openComp, toggleTakes } from '../takes-view.ts';
import { gridSeconds, setNudge, showDock, toast, transport, useView } from '../session.ts';
import { canPastePoints, choosePoints, deletePoints, pastePoints, usePoints } from './points.ts';
import type { TrackRow } from './layout.ts';

const CROSSFADES = [5, 10, 20, 50, 100];
export const crossfadeItems = (comp: Comp, join: Join): MenuItem[] => CROSSFADES.map((n) => ({
  label: `${n} ms`, checked: Math.abs(join.width * 1000 - n) < 0.5,
  run: () => edit('Change crossfade', (p) => { const c = findComp(p, comp); return c ? setJoin(p, c, join.index, n / 1000) : p; }),
}));
/** What the mouse does to a join in the lanes, for the one next to the playhead. */
function joinItems(comp: Comp): MenuItem[] {
  const at = transport.position();
  const join = joinNear(comp, at);
  return join ? [
    { label: 'Move the join to the playhead', run: () => edit('Move join', (p) => { const c = findComp(p, comp); return c ? moveJoin(p, c, join.index, at) : p; }) },
    { heading: 'Crossfade next to the playhead' }, ...crossfadeItems(comp, join),
  ] : [];
}

export function takeMenu(region: Region): MenuItem[] {
  const trackId = trackOf(song(), region.id)?.id ?? '';
  const comp = compOf(song(), trackId, region.id);
  const open = !!openComp(song(), trackId)?.clips.some((r) => r.id === region.id);
  return [
    { heading: 'Takes' },
    ...takesOf(song(), region).map(({ assetId, number }): MenuItem => ({
      label: `Take ${number}`, checked: region.type === 'audio' && originalId(song(), region.assetId) === assetId,
      // Only for this clip, so that splitting and choosing puts takes together without a mouse.
      run: () => edit(`Choose take ${number}`, (p) => {
        const now = compOf(p, trackId, region.id);
        const take = now?.takes.find((t) => t.assetId === assetId);
        // One that no clip reaches goes where it was recorded.
        if (now && take && isBeyond(now, take)) return chooseTake(p, now, assetId);
        return now ? chooseTake(p, now, assetId, region.start, regionEnd(region)) : mapRegions(p, new Set([region.id]), (r) => (r.type === 'audio' && originalId(p, r.assetId) !== assetId ? { ...withoutEdits(withNoise(p, r)), assetId } : r));
      }),
    })),
    ...(comp ? [
      { label: open ? 'Close takes' : 'Show takes', run: () => { toggleTakes(trackId, region.id); } },
      { label: 'Flatten takes', run: () => run(flatten(comp)) },
      ...joinItems(comp),
    ] : []),
  ];
}

const submenu = (label: string, items: () => MenuItem[], icon?: IconName): MenuItem => (
  { label, icon, more: true, run: (place) => { if (place) openMenu(place, items(), label); } }
);

const nudgeMenu = (): MenuItem[] => {
  const { nudge } = useView.getState();
  return [
    { label: `${nudge} ms later`, shortcut: showKeys('Ctrl+ArrowRight'), run: () => nudgeMs(nudge) },
    { label: `${nudge} ms earlier`, shortcut: showKeys('Ctrl+ArrowLeft'), run: () => nudgeMs(-nudge) },
    { label: `${nudge * 10} ms later`, shortcut: showKeys('Ctrl+Shift+ArrowRight'), run: () => nudgeMs(nudge * 10) },
    { label: `${nudge * 10} ms earlier`, shortcut: showKeys('Ctrl+Shift+ArrowLeft'), run: () => nudgeMs(-nudge * 10) },
    'line',
    { label: 'Change the amount', run: () => askText({
      title: 'Nudge amount', label: 'Milliseconds, 1 to 500', value: String(nudge), action: 'Set', inputMode: 'decimal',
      done: (text) => { const ms = parseFloat(text.replace(',', '.')); if (Number.isNaN(ms)) toast({ text: 'Type a number of milliseconds, such as 10.' }); else setNudge(ms); },
    }) },
  ];
};

/** Which kind comes first is a guess from the sound, as far as it is loaded. */
function notesMenu(clip: AudioRegion): MenuItem[] {
  const drums: MenuItem = { label: 'Drums', icon: 'drums', run: () => run(clipIntoNotes('drums', clip)) };
  const played: MenuItem[] = [
    { label: 'Melody', icon: 'keys', run: () => run(clipIntoNotes('melody', clip)) },
    { label: 'Chords', icon: 'keys', run: () => run(clipIntoNotes('chords', clip)) },
  ];
  return guessDrums(clip) ? [drums, ...played] : [...played, drums];
}

export function clipMenu(region: Region, time: number): MenuItem[] {
  const chosen = selectedRegions();
  const sound = chosen.some((r) => r.type === 'audio');
  const at = snap(time, gridSeconds(song()));
  const inside = at > region.start && at < regionEnd(region) ? at : time;
  const takes = takesOf(song(), region).length ? takeMenu(region) : [];
  return [
    { label: 'Open', icon: 'pencil', run: () => showDock('clip') },
    { label: 'Rename', run: () => askText({ title: 'Rename clip', label: 'Name', value: region.name, action: 'Rename', done: (name) => renameClip(region.id, name) }) },
    ...(useView.getState().size === 'phone' ? [{ label: 'Choose several', run: () => useView.setState({ choosing: true }) }] : []),
    'line',
    { label: 'Split here', icon: 'split', run: () => splitAt(inside, new Set(chosen.map((r) => r.id))) },
    { label: 'Split at playhead', shortcut: 'S', run: () => splitAt(transport.position()) },
    submenu('Trim', () => [
      { label: 'Begin at the playhead', run: () => trimToPlayhead(region, 'left') },
      { label: 'End at the playhead', run: () => trimToPlayhead(region, 'right') },
    ]),
    submenu('Nudge', nudgeMenu),
    'line',
    { label: 'Cut', icon: 'cut', shortcut: showKeys('Ctrl+X'), run: cut },
    { label: 'Copy', icon: 'copy', shortcut: showKeys('Ctrl+C'), run: copy },
    { label: 'Duplicate', shortcut: showKeys('Ctrl+D'), run: duplicateSelection },
    { label: 'Delete', icon: 'trash', shortcut: 'Delete', run: deleteSelection },
    'line',
    { label: chosen.some((r) => !r.muted) ? 'Mute' : 'Unmute', icon: 'mute', run: toggleClipMute },
    ...(sound ? [
      { label: 'Normalise', icon: 'wave' as const, run: () => run(normaliseClips(selectedRegions())) },
      { label: 'Reverse', icon: 'reverse' as const, run: () => run(reverseSelection()) },
      submenu('Remove noise', () => Object.keys(STRENGTHS).map((s) => ({ label: s, run: () => run(removeNoise(s as Strength)) }))),
    ] : []),
    ...(chosen.some((r) => r.type === 'audio' && originalOf(song(), r.assetId)) ? [{ label: 'Back to the original', run: () => run(backToOriginal()) }] : []),
    { label: 'Merge', disabled: chosen.length < 2, run: () => run(mergeSelection()) },
    { label: 'Loop around', icon: 'loop', run: () => edit('Loop clips', (p) => loopAround(p, new Set(chosen.map((r) => r.id)))) },
    'line',
    ...(region.type === 'audio' ? [
      submenu('Turn into notes', () => notesMenu(region), 'keys'),
      { label: 'Use in a sampler pad', icon: 'drums' as const, run: () => run(clipToPad(region)) },
    ] : []),
    { label: chosen.length > 1 ? 'Export clips' : 'Export clip', icon: 'send', run: () => run(exportSelection()) },
    ...(takes.length ? ['line' as const, ...takes] : []),
  ];
}

export function emptyMenu(row: TrackRow | null, time: number): MenuItem[] {
  const at = snap(time, gridSeconds(song()));
  const track = row?.track;
  return [
    ...(track && track.kind !== 'audio' ? [{ label: 'Add clip', icon: 'plus' as const, run: () => createClip(track.id, time) }] : []),
    { label: 'Paste here', disabled: !canPaste(), run: () => paste(at) },
    { label: 'Add marker here', icon: 'marker', run: () => { createMarker(time); } },
    ...(track ? [
      'line' as const,
      { label: 'Duplicate track', shortcut: 'Shift+D', run: () => copyTrack(track.id) },
      { label: 'Delete track', icon: 'trash' as const, shortcut: 'Shift+Delete', run: () => deleteTrack(track.id) },
    ] : []),
  ];
}

export function laneMenu(trackId: Id, info: LaneInfo, time: number | null): MenuItem[] {
  const hasChosen = usePoints.getState().chosen?.trackId === trackId && usePoints.getState().chosen?.key === info.key && (usePoints.getState().chosen?.times.size ?? 0) > 0;
  const pickPoint = () => { if (time !== null && !hasChosen) choosePoints({ trackId, key: info.key, times: new Set([time]) }); };
  return [
    { heading: info.label },
    { label: 'Copy', icon: 'copy', shortcut: showKeys('Ctrl+C'), disabled: time === null && !hasChosen, run: () => { pickPoint(); copy(); } },
    { label: 'Cut', icon: 'cut', shortcut: showKeys('Ctrl+X'), disabled: time === null && !hasChosen, run: () => { pickPoint(); cut(); } },
    { label: 'Paste at playhead', shortcut: showKeys('Ctrl+V'), disabled: !canPastePoints(), run: () => { pastePoints(transport.position(), { trackId, key: info.key }); } },
    'line',
    { label: 'Delete point', disabled: time === null, run: () => { if (time !== null) { choosePoints({ trackId, key: info.key, times: new Set([time]) }); deletePoints(); } } },
    { label: 'Clear lane', run: () => { choosePoints(null); edit('Clear automation', (p) => setAutomation(p, trackId, info.key, [])); } },
  ];
}
