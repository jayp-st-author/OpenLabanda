/** The interface's code with the real store, engine and importers, a silent sound output and storage in memory. */
import React from 'react';
import { beforeAll, beforeEach } from 'vitest';
import { addRegion, addTrack, newAudioRegion, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { Project } from '../src/model/types.ts';

// A context that never opens the computer's sound output.
class SilentContext extends OfflineAudioContext {
  outputLatency = 0;
  baseLatency = 0;
  constructor() { super(2, 128, 44100); }
}
const load = async () => ({
  actions: await import('../src/ui/actions.ts'), gestures: await import('../src/ui/timeline/gestures.ts'), layout: await import('../src/ui/timeline/layout.ts'),
  session: await import('../src/ui/session.ts'), files: await import('../src/ui/files.ts'), song: await import('../src/ui/song.ts'),
  toast: await import('../src/ui/toast.ts'), exact: await import('../src/ui/exact-watch.ts'), lanes: await import('../src/ui/lanes.ts'),
  paint: await import('../src/ui/timeline/paint.ts'), exporting: await import('../src/ui/exporting.ts'), shortcuts: await import('../src/ui/shortcuts.ts'),
  heads: await import('../src/ui/TrackHeads.tsx'), mixer: await import('../src/ui/Mixer.tsx'), top: await import('../src/ui/TopBar.tsx'),
  home: await import('../src/ui/home/Home.tsx'), invitation: await import('../src/ui/home/Invitation.tsx'), dock: await import('../src/ui/DockFrame.tsx'), timeline: await import('../src/ui/timeline/Timeline.tsx'),
  exportDialog: await import('../src/ui/dialogs/ExportDialog.tsx'), report: await import('../src/ui/dialogs/ReportDialog.tsx'),
  recording: await import('../src/ui/recording.ts'), mix: await import('../src/ui/live-mix.tsx'), mastering: await import('../src/ui/Mastering.tsx'), comparison: await import('../src/ui/comparison.ts'), keys: await import('../src/ui/dialogs/ShortcutsDialog.tsx'),
  points: await import('../src/ui/timeline/points.ts'), ruler: await import('../src/ui/timeline/Ruler.tsx'),
  bookmark: await import('../src/ui/bookmarklet.tsx'), bring: await import('../src/ui/dialogs/ImportDialogs.tsx'), app: await import('../src/ui/App.tsx'),
});
export let ui: Awaited<ReturnType<typeof load>>;
export const studio = () => useStudio.getState();
export const none = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };

beforeAll(async () => {
  const kept = new Map<string, string>();
  Object.assign(globalThis, {
    AudioContext: SilentContext, window: globalThis, innerWidth: 1440, innerHeight: 900, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, addEventListener: () => {}, removeEventListener: () => {},
    localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) },
  });
  // On a server zustand shows a store's first state; here the present one matters.
  Object.assign(React, { useSyncExternalStore: (_: unknown, get: () => unknown) => get() });
  ui = await load();
  Object.assign(ui.session.db, {
    save: async (p: Project, sounds: ReadonlyMap<string, Blob> = new Map()) => {
      if (disk.full || disk.fails-- > 0) throw new Error('There is no room left to save.');
      for (const [id, blob] of sounds) disk.sounds.set(id, blob);
      disk.songs.set(p.id, structuredClone(p));
    },
    load: async (id: string) => disk.songs.get(id)!,
    list: async () => [...disk.songs.values()].map((p) => ({ id: p.id, name: p.name, savedAt: 0 })),
    asset: async (id: string) => disk.sounds.get(id),
    deleted: async () => ({ songs: [], size: 0 }),
    emptyDeleted: async () => {},
    expireDeleted: async () => {},
    lostTakes: async () => [],
    collect: async () => {},
  });
});
/** Stands in for the browser's storage, which has its own tests. */
export const disk = { songs: new Map<string, Project>(), sounds: new Map<string, Blob>(), full: false, fails: 0 };

export const tone = (seconds: number, level: number) => {
  const buffer = new AudioBuffer({ length: seconds * 44100, numberOfChannels: 1, sampleRate: 44100 });
  buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, i) => level * Math.sin(i / 10)), 0);
  return buffer;
};
/** Two audio tracks and an instrument track. The first has clips at 0 and 4 seconds, 2 seconds each. */
function open(): Project {
  let p = newProject('Test song');
  const [a, b, c] = [newTrack('audio', 'Vocals'), newTrack('audio', 'Guitar'), newTrack('instrument', 'Keys')];
  for (const t of [a, b, c]) p = addTrack(p, t);
  p = { ...p, assets: { tone: { id: 'tone', name: 'tone', kind: 'audio', ext: 'wav', duration: 4 } } };
  p = addRegion(p, a.id, newAudioRegion('tone', 0, 2, 'One'));
  p = addRegion(p, a.id, newAudioRegion('tone', 4, 2, 'Two'));
  p = addRegion(p, c.id, newMidiRegion(0, 2, [{ start: 0.1, duration: 0.5, pitch: 60, velocity: 0.8 }]));
  studio().open(p);
  return p;
}
beforeEach(() => {
  ui.session.audio.put('tone', tone(4, 0.25));
  ui.session.useView.setState({ pps: 100, snap: '1/4', snapOn: true, tool: 'select', automation: false });
  ui.toast.useToasts.setState({ toasts: [] });
  open();
});
