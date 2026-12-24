/** Right-click menus of the clip area. */
import type { Id, Region } from '../../model/types.ts';
import { mapRegions, regionEnd, setAutomation, snap } from '../../model/ops.ts';
import {
  canPaste, copy, copyTrack, createClip, createMarker, cut, deleteSelection, deleteTrack, duplicateSelection, edit, mergeSelection,
  normaliseSelection, paste, renameClip, reverseSelection, run, selectedRegions, song, splitAt, toggleClipMute,
} from '../actions.ts';
import { askText } from '../dialogs/ask.tsx';
import type { MenuItem } from '../controls.tsx';
import { loopAround, takesOf } from '../edits.ts';
import { showKeys } from '../keys.ts';
import type { LaneInfo } from '../lanes.ts';
import { gridSeconds, showDock, transport } from '../session.ts';
import { choosePoints, deletePoints } from './points.ts';
import type { TrackRow } from './layout.ts';

export function takeMenu(region: Region): MenuItem[] {
  return [
    { heading: 'Takes' },
    ...takesOf(song(), region).map(({ assetId, number }): MenuItem => ({
      label: `Take ${number}`, checked: region.type === 'audio' && region.assetId === assetId,
      run: () => edit(`Choose take ${number}`, (p) => mapRegions(p, new Set([region.id]), (r) => (r.type === 'audio' ? { ...r, assetId } : r))),
    })),
  ];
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
    'line',
    { label: 'Split here', icon: 'split', run: () => splitAt(inside, new Set(chosen.map((r) => r.id))) },
    { label: 'Split at playhead', shortcut: 'S', run: () => splitAt(transport.position()) },
    'line',
    { label: 'Cut', icon: 'cut', shortcut: showKeys('Ctrl+X'), run: cut },
    { label: 'Copy', icon: 'copy', shortcut: showKeys('Ctrl+C'), run: copy },
    { label: 'Duplicate', run: duplicateSelection },
    { label: 'Delete', icon: 'trash', shortcut: 'Delete', run: deleteSelection },
    'line',
    { label: chosen.some((r) => !r.muted) ? 'Mute' : 'Unmute', icon: 'mute', run: toggleClipMute },
    ...(sound ? [
      { label: 'Normalise', icon: 'wave' as const, run: () => run(normaliseSelection()) },
      { label: 'Reverse', icon: 'reverse' as const, run: () => run(reverseSelection()) },
    ] : []),
    { label: 'Merge', disabled: chosen.length < 2, run: () => run(mergeSelection()) },
    { label: 'Loop around', icon: 'loop', run: () => edit('Loop clips', (p) => loopAround(p, new Set(chosen.map((r) => r.id)))) },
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
  return [
    { heading: info.label },
    { label: 'Delete point', disabled: time === null, run: () => { if (time !== null) { choosePoints({ trackId, key: info.key, times: new Set([time]) }); deletePoints(); } } },
    { label: 'Clear lane', run: () => { choosePoints(null); edit('Clear automation', (p) => setAutomation(p, trackId, info.key, [])); } },
  ];
}
