import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { attribute, closeAll, refresh, show } from './dock-kit.ts';
import { newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';

Object.assign(document, { fonts: { ready: Promise.resolve() } });
const { Timeline } = await import('../src/ui/timeline/Timeline.tsx');
const { Lanes } = await import('../src/ui/phone/Lanes.tsx');
const { useView, transport } = await import('../src/ui/session.ts');
const { setVolume } = await import('../src/ui/actions.ts');

it('draws a window of a fifteen-minute song with forty tracks', async () => {
  const tracks = Array.from({ length: 40 }, (_, i) => ({
    ...newTrack('instrument', 'Track ' + i),
    regions: Array.from({ length: 225 }, (_, j) => newMidiRegion(j * 4, 4, [])),
  }));
  useStudio.getState().open({ ...newProject('Long'), tracks });
  useView.setState({ size: 'phone', width: 393, height: 644, pps: 40 });
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
  const frame = () => frames.splice(0).forEach((fn) => fn(16));
  const clips: number[] = [];
  const ctx = new Proxy({ roundRect: (_: number, y: number) => clips.push(y), measureText: () => ({ width: 10 }) }, {
    get: (obj, key) => Reflect.get(obj, key) ?? (() => {}),
  });
  try {
    const page = show(Timeline, { children: createElement(Lanes) });
    const canvas = page.all('canvas')[1]!;
    Object.assign(canvas, { clientWidth: 393, clientHeight: 644, getContext: () => ctx });
    const names = () => page.all('button').filter((b) => String(attribute(b, 'className')).startsWith('lane-name'));
    frame();
    const step = (label: string, act: () => void) => {
      const before = new Set(names().map((b) => b.fiber.props));
      clips.length = 0;
      act();
      refresh();
      frame();
      const rows = names();
      const changed = rows.filter((b) => !before.has(b.fiber.props)).length;
      console.info(label, { mounted: rows.length, changed, paintedRows: new Set(clips).size, clips: clips.length });
      return { changed, clips: clips.length };
    };
    expect(names()).toHaveLength(40);
    expect(step('scroll', () => useView.setState({ scrollY: 88 }))).toEqual({ changed: 0, clips: 21 });
    const scroller = canvas.closest('[role="group"]')!;
    const pinch = (type: string, x: number) => scroller.dispatchEvent(Object.assign(new Event(type), { touches: [{ clientX: 50, clientY: 0 }, { clientX: x, clientY: 0 }] }));
    expect(step('pinch', () => { pinch('touchstart', 150); pinch('touchmove', 200); })).toEqual({ changed: 0, clips: 14 });
    expect(step('fader', () => setVolume(tracks[1]!.id, 0.6))).toEqual({ changed: 0, clips: 0 });
    expect(step('playhead', () => transport.seek(2))).toEqual({ changed: 0, clips: 0 });
    expect(page.all('div').find((el) => attribute(el, 'className') === 'tl-playhead')!.style.transform).toBe('translateX(58px)');
    expect(step('selection', () => useStudio.getState().selectTrack(tracks[1]!.id))).toEqual({ changed: 1, clips: 14 });
    expect(page.all('canvas')).toHaveLength(2);
  } finally { closeAll(); vi.unstubAllGlobals(); }
});
