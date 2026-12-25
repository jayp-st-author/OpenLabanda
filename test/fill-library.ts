/**
 * To see and measure the Library with many songs in a real browser. Start `npx vite`, open the studio, and in the
 * browser's console:
 *
 *   const many = await import('/test/fill-library.ts');
 *   await many.fill();      300 made-up songs next to those that are there
 *   await many.measure();   milliseconds from asking the storage to the rows being drawn
 *   await many.clear();     deletes the made-up ones for good
 *
 * Nothing in src/ knows this file, so no build has it.
 */
import { defaultInstrumentParams, fallbackInstrument } from '../src/instruments/registry.ts';
import { newMidiRegion, newProject, newTrack, TRACK_COLORS } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { ProjectDb } from '../src/storage/db.ts';

const ID = 'made-up-';
const PEOPLE = ['Anna', 'Ben', 'Cleo', 'Dora'];
/** One orange dot, with as much behind it as a photo takes. Browsers don't look past the end of a PNG. */
const COVER = `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJg${'A'.repeat(32_000)}`;

/** The same for the same number. Every second one is from BandLab, every third has a picture, and all can be played. */
export function madeUpSong(i: number): Project {
  const def = fallbackInstrument('instrument');
  const tracks = Array.from({ length: 1 + i % 14 }, (_, t) => ({
    ...newTrack('instrument', `Track ${t + 1}`, TRACK_COLORS[(i + t) % TRACK_COLORS.length]), volume: 0.3,
    instrument: { id: def.id, params: defaultInstrumentParams(def) },
    regions: Array.from({ length: 1 + (i + t) % 6 }, (_, r) => newMidiRegion((r * 2 + t % 3) * 8, 8, Array.from({ length: 16 }, (_, n) => ({ start: n / 2, duration: 0.4, pitch: 48 + (i + t * 4 + n * 7) % 24, velocity: 0.7 })))),
  }));
  return {
    ...newProject(`Made-up song ${i + 1}`), id: `${ID}${i}`, bpm: 70 + i % 90, key: i % 4 ? 'Am' : null, tracks,
    ...(i % 3 === 0 && { cover: COVER }),
    ...(i % 2 === 0 && { origin: { app: 'bandlab', revisionId: `${ID}${i}`, importedAt: '2026-01-01T00:00:00Z', mixdownAssetId: null, notes: [], people: PEOPLE.slice(0, 1 + i % 4) } }),
  };
}

export async function fill(count = 300): Promise<void> {
  const db = new ProjectDb();
  for (let i = 0; i < count; i++) await db.save(madeUpSong(i));
}

export async function clear(): Promise<void> {
  const db = new ProjectDb();
  for (const { id } of (await db.list()).filter((s) => s.id.startsWith(ID))) {
    await db.bin(id);
    await db.delete(id);
  }
}

/** Opens a second Library over the page and takes it away again. */
export async function measure(): Promise<number> {
  const [{ createElement }, { createRoot }, { Home, useHome }] = await Promise.all([import('react'), import('react-dom/client'), import('../src/ui/home/Home.tsx')]);
  const count = (await new ProjectDb().list()).length;
  useHome.setState({ view: 'all', search: '' });
  const box = document.body.appendChild(document.createElement('div'));
  box.style.cssText = 'position: fixed; inset: 0; z-index: 99; background: var(--bg)';
  const root = createRoot(box);
  const frame = () => new Promise((r) => { requestAnimationFrame(r); });
  const from = performance.now();
  root.render(createElement(Home, { openFiles() {} }));
  while (box.querySelectorAll('.home-songs > li').length < count) await frame();
  // The rows are in the page now, and the next frame begins once they are drawn.
  await frame();
  const took = Math.round(performance.now() - from);
  root.unmount();
  box.remove();
  return took;
}
