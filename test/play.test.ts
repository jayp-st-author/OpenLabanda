/** Playing live: chords, arpeggios, pedals and several keyboards, down to what a recording keeps of it. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { closeAll, fire, onWindow, refresh, settle, show } from './dock-kit.ts';
import { addTrack, newMidiRegion, newProject, newTrack, removeTracks } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { MidiRegion, Track } from '../src/model/types.ts';

const input = (id: string, name: string) => ({ id, name, state: 'connected', onmidimessage: null as null | ((e: { data: number[] }) => void) });
const plugs = { a: input('a', 'Stage'), b: input('b', 'Mini') };
const access = { inputs: new Map(Object.values(plugs).map((i) => [i.id, i])), onstatechange: null as null | (() => void) };
vi.stubGlobal('navigator', { requestMIDIAccess: async () => access, platform: '' });

const { player, useTransportState, useView } = await import('../src/ui/session.ts');
const { arpSteps, lift, press, setPlaying, silence, usePlaying } = await import('../src/ui/play.ts');
const { giveKeyboard, keyboardChoices } = await import('../src/ui/keyboards.ts');
const { startMidi, toggleTyping } = await import('../src/ui/midi-input.ts');
const { useToasts } = await import('../src/ui/toast.ts');
const { toggleRecording } = await import('../src/ui/recording.ts');
const { setArmed } = await import('../src/ui/inputs.ts');
const { handleKey, SHORTCUTS } = await import('../src/ui/shortcuts.ts');
const { PianoRoll } = await import('../src/ui/dock/PianoRoll.tsx');
const { PlayBar } = await import('../src/ui/dock/PlayBar.tsx');
const { PadGrid } = await import('../src/ui/dock/PadGrid.tsx');
const { setScaleRows, useRoll } = await import('../src/ui/dock/rollState.ts');

const studio = () => useStudio.getState();
const off = { chord: 'off', size: 'triad', arp: { on: false, pattern: 'up', rate: '1/8', length: 0.5, swing: 0 }, fixed: false, velocity: 100, sustain: false, layout: 'piano' } as const;
const arp = (more: object = {}) => setPlaying({ arp: { ...off.arp, on: true, ...more } });

let clock = 0;
/** Where the song was when it began to play, and the loop it goes round in; null while it stands still. */
let rolling: { at: number; from: number; loop?: [number, number] } | null = null;
/** What sounds by hand, by track and pitch, and every arpeggio step the player was given. */
let sounding: string[] = [];
let struck: { pitch: number; at: number; ended?: number }[] = [];
const songAt = (at: number) => {
  if (!rolling) return null;
  const time = rolling.from + at - rolling.at;
  const [start, end] = rolling.loop ?? [0, Infinity];
  return time < end ? time : start + ((time - end) % (end - start));
};
Object.defineProperty(player.ctx, 'currentTime', { get: () => clock, configurable: true });
Object.defineProperty(player, 'position', { get: () => songAt(clock) ?? 0, configurable: true });
const nameOf = (id: string) => studio().project.tracks.find((t) => t.id === id)?.name ?? 'gone';
Object.assign(player, {
  setProject: async () => {}, bend() {}, stop() { rolling = null; },
  noteOn: (id: string, pitch: number) => { sounding.push(`${nameOf(id)} ${pitch}`); },
  noteOff: (id: string, pitch: number) => { sounding = sounding.filter((x) => !x.endsWith(` ${pitch}`) || (nameOf(id) !== 'gone' && !x.startsWith(nameOf(id)))); },
  noteAt: (_: string, pitch: number, __: number, at: number) => { const n = { pitch, at } as (typeof struck)[number]; struck.push(n); return (end: number) => { n.ended = end; }; },
  songAt: (_: string, at: number) => songAt(at), timeAt: (at: number) => songAt(at) ?? 0,
  play: async (from: number, { countIn = 0 } = {}) => { rolling = { at: clock + countIn * 2, from }; },
});
/** Let time pass as the page sees it. */
const wait = (seconds: number) => { for (let i = 0; i < Math.round(seconds / 0.005); i++) { clock += 0.005; vi.advanceTimersByTime(5); } };

let keys: Track, bass: Track, kit: Track;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  closeAll();
  silence();
  setPlaying(off);
  setArmed([]);
  [clock, rolling, sounding, struck] = [10, null, [], []];
  keys = newTrack('instrument', 'Keys');
  bass = newTrack('instrument', 'Bass');
  kit = { ...newTrack('drums', 'Kit'), instrument: { id: 'studio-kit', params: {} } };
  studio().open({ ...[keys, bass, kit].reduce(addTrack, newProject()), key: 'C', bpm: 120 });
  studio().selectTrack(keys.id);
  for (const p of Object.values(plugs)) p.state = 'connected';
  await startMidi();
  access.onstatechange!();
});
afterEach(() => {
  silence();
  if (useView.getState().typingNotes) toggleTyping();
  vi.useRealTimers();
});

const send = (plug: keyof typeof plugs, ...data: number[]) => plugs[plug].onmidimessage!({ data });
/** A key of the computer, for the letters and for the shortcuts. Returns whether anybody used it. */
const letter = (type: 'keydown' | 'keyup', code: string, more: object = {}) => {
  const key = code === 'Tab' ? 'Tab' : code.replace('Key', '').toLowerCase();
  const e = Object.assign(new Event(type, { cancelable: true }), { code, key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, ...more });
  if ('in' in more) Object.defineProperty(e, 'target', { value: more.in });
  dispatchEvent(e);
  return e.defaultPrevented;
};
const pitches = () => sounding.map((x) => Number(x.split(' ')[1])).sort((a, b) => a - b);

describe('one key plays a chord', () => {
  test('letters, a MIDI keyboard and the screen all do, and a note two chords share stays until both are up', () => {
    setPlaying({ chord: 'key' });
    toggleTyping();
    letter('keydown', 'KeyD');
    expect(pitches()).toEqual([64, 67, 71]);
    send('a', 0x90, 60, 100);
    expect(pitches()).toEqual([60, 64, 67, 71]);
    letter('keyup', 'KeyD');
    expect(pitches()).toEqual([60, 64, 67]);
    send('a', 0x80, 60, 0);
    press('screen', keys.id, 62, 0.5);
    expect(pitches()).toEqual([62, 65, 69]);
    lift('screen', 62);
    expect(sounding).toEqual([]);
  });
  test('a drum kit stays a drum kit', () => {
    setPlaying({ chord: 'maj' });
    arp();
    press('screen', kit.id, 36, 1);
    expect([sounding, struck]).toEqual([['Kit 36'], []]);
  });
});

test('a fixed velocity counts for every key and pad, and the bar shows the key and not its chord', () => {
  const loud: number[] = [];
  const { noteOn } = player;
  player.noteOn = (id, pitch, velocity) => { loud.push(Math.round(velocity * 127)); noteOn(id, pitch, velocity); };
  const bar = show(PlayBar, { keys: true });
  setPlaying({ chord: 'min', fixed: true, velocity: 96 });
  send('a', 0x90, 54, 20);
  refresh();
  expect(bar.text()).toContain('F#3 · 96');
  const pads = show(PadGrid, { track: kit, pads: [{ pitch: 36, name: 'Kick' }] });
  fire(pads.get('Kick'), 'onPointerDown');
  expect(loud).toEqual([96, 96, 96, 96]);
  onWindow('pointerup');
  expect(bar.text()).toContain('C2 · 96');
  player.noteOn = noteOn;
});

describe('arpeggio', () => {
  test('keeps to the grid of the song, with swing, also where the loop goes round', () => {
    const at = (t: number) => (t < 1 ? 7 + t : 6 + t - 1);
    const steps = arpSteps(at, 0.1, 1.35, 0.25, 0.6);
    expect(steps.map((s) => +s.time.toFixed(4))).toEqual([7.3, 7.5, 7.8, 6, 6.3]);
    expect(steps.map((s) => +s.at.toFixed(4))).toEqual([0.3, 0.5, 0.8, 1, 1.3]);
  });
  test('looks at each stretch of time once, however it is cut', () => {
    const found = Array.from({ length: 400 }, (_, i) => arpSteps((t) => t - 3, 3 + i * 0.015, 3 + (i + 1) * 0.015, 0.125, 0)).flat();
    const times = [...new Set(found.map((s) => Math.round(s.time * 1000)))];
    expect(times).toEqual(Array.from({ length: 48 }, (_, i) => i * 125));
  });
  test('waits for the beat while the song plays, and stops with the keys', () => {
    arp();
    rolling = { at: 10, from: 4 };
    wait(0.1);
    for (const p of [60, 64, 67]) press('screen', keys.id, p, 0.8);
    wait(1);
    for (const p of [60, 64, 67]) lift('screen', p);
    const count = struck.length;
    wait(1);
    expect(struck.length).toBe(count);
    // Song seconds 4.25, 4.5 and so on: eighths at 120.
    expect(struck.slice(0, 4).map((n) => [n.pitch, +n.at.toFixed(3)])).toEqual([[60, 10.25], [64, 10.5], [67, 10.75], [60, 11]]);
    expect(sounding).toEqual([]);
  });
  test('starts at once while the song stands still, and goes over to the beat when it plays', () => {
    arp();
    wait(0.03);
    press('screen', keys.id, 60, 0.8);
    wait(0.6);
    expect(struck.map((n) => +n.at.toFixed(3))).toEqual([10.03, 10.28, 10.53]);
    rolling = { at: 10.7, from: 0 };
    wait(0.6);
    // The next ones are lines of the grid: 10.7 plus eighths.
    expect(struck.slice(3).map((n) => +n.at.toFixed(3))).toEqual([10.7, 10.95, 11.2]);
  });
});

describe('recording keeps what sounds', () => {
  const recorded = () => (studio().project.tracks[0]!.regions[0] as MidiRegion).notes.map((n) => [n.pitch, +n.start.toFixed(3), +n.duration.toFixed(3)]);
  const record = async (play: () => void) => {
    setArmed([keys.id]);
    await toggleRecording();
    expect(useTransportState.getState().recording).toBe(true);
    play();
    await toggleRecording();
  };
  test('all notes of a chord', async () => {
    setPlaying({ chord: 'maj' });
    await record(() => { wait(2.5); send('a', 0x90, 60, 100); wait(0.5); send('a', 0x80, 60, 0); wait(0.1); });
    expect(recorded().sort((a, b) => a[0]! - b[0]!)).toEqual([[60, 0.5, 0.5], [64, 0.5, 0.5], [67, 0.5, 0.5]]);
  });
  test('the steps of an arpeggio, exactly on the grid, without those of the count-in', async () => {
    arp();
    await record(() => {
      send('a', 0x90, 60, 100); send('a', 0x90, 64, 100);
      wait(2.8);
      send('a', 0x80, 60, 0); send('a', 0x80, 64, 0);
      wait(0.5);
    });
    expect(recorded().map(([, ...when]) => when)).toEqual([[0, 0.125], [0.25, 0.125], [0.5, 0.125], [0.75, 0.125]]);
    expect(new Set(recorded().map(([p]) => p))).toEqual(new Set([60, 64]));
  });
});

describe('sustain', () => {
  test('the switch, Tab and a pedal each hold notes until they end', () => {
    toggleTyping();
    const tap = () => { letter('keydown', 'KeyA'); letter('keyup', 'KeyA'); };
    setPlaying({ sustain: true });
    tap();
    expect(pitches()).toEqual([60]);
    setPlaying({ sustain: false });
    expect(sounding).toEqual([]);
    expect(letter('keydown', 'Tab')).toBe(true);
    tap();
    expect(pitches()).toEqual([60]);
    letter('keyup', 'Tab');
    expect(sounding).toEqual([]);
    // A pedal that is a device of its own holds the notes of the other.
    send('b', 0xb0, 64, 127);
    send('a', 0x90, 60, 100); send('a', 0x80, 60, 0);
    expect(pitches()).toEqual([60]);
    send('b', 0xb0, 64, 0);
    expect(sounding).toEqual([]);
  });
  test('Tab moves the focus as ever without the letter keys, with Shift, and in a dialog', () => {
    const dialog = { closest: (s: string) => (s.includes('dialog') ? {} : null) };
    expect(letter('keydown', 'Tab')).toBe(false);
    toggleTyping();
    expect(letter('keydown', 'Tab', { shiftKey: true })).toBe(false);
    expect(letter('keydown', 'Tab', { in: dialog })).toBe(false);
    expect(letter('keydown', 'Tab', { in: { tagName: 'INPUT', type: 'text' } })).toBe(false);
    expect(usePlaying.getState().tab).toBe(false);
  });
});

test('in the Scale layout every letter is a step of the key, and none runs a shortcut', () => {
  studio().edit('Change key', (p) => ({ ...p, key: 'Em' }));
  setPlaying({ layout: 'scale' });
  toggleTyping();
  const row = (letters: string) => [...letters].map((k) => { letter('keydown', `Key${k}`); const [p] = pitches(); letter('keyup', `Key${k}`); return p; });
  expect(row('ZXCVBNM')).toEqual([52, 54, 55, 57, 59, 60, 62]);
  expect(row('ASDFGHJKL')).toEqual([64, 66, 67, 69, 71, 72, 74, 76, 78]);
  expect(row('QWERTYUIOP')).toEqual([76, 78, 79, 81, 83, 84, 86, 88, 90, 91]);
  const loop = studio().project.loop.enabled;
  handleKey(Object.assign(new Event('keydown', { cancelable: true }), { key: 'c', code: 'KeyC', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }) as KeyboardEvent);
  expect(studio().project.loop.enabled).toBe(loop);
});

describe('nothing goes on sounding', () => {
  const ways: [string, () => void][] = [
    ['the window loses the focus', () => onWindow('blur')],
    ['another song opens', () => studio().open(newProject())],
    ['the track is deleted', () => studio().edit('Delete track', (p) => removeTracks(p, new Set([keys.id])))],
    ['chords are switched on', () => setPlaying({ chord: 'power' })],
    ['the letters change', () => setPlaying({ layout: 'scale' })],
    ['the keyboard is unplugged', () => { plugs.a.state = 'disconnected'; access.onstatechange!(); }],
  ];
  test.each(ways)('when %s', (_, happen) => {
    setPlaying({ sustain: true });
    send('a', 0x90, 60, 100); send('a', 0x90, 64, 100); send('a', 0x80, 64, 0);
    expect(pitches()).toEqual([60, 64]);
    happen();
    expect(sounding).toEqual([]);
  });
  test.each([...ways.filter(([w]) => w !== 'chords are switched on'), ['the arpeggio is switched off', () => setPlaying({ arp: off.arp })] as (typeof ways)[number]])('of an arpeggio when %s', (_, happen) => {
    arp({ length: 1.5 });
    send('a', 0x90, 60, 100);
    wait(0.4);
    happen();
    const count = struck.length;
    expect(struck.at(-1)!.ended).toBeCloseTo(clock);
    wait(1);
    expect(struck.length).toBe(count);
  });
  test('a pedal that was down when its track went doesn\'t stay down', () => {
    giveKeyboard(keys.id, { id: 'a', name: 'Stage' });
    send('a', 0xb0, 64, 127);
    studio().edit('Delete track', (p) => removeTracks(p, new Set([keys.id])));
    send('a', 0xb0, 64, 0);
    studio().undo();
    send('a', 0x90, 60, 100); send('a', 0x80, 60, 0);
    expect(sounding).toEqual([]);
  });
  test('the letters switched off while Tab is down', () => {
    toggleTyping();
    letter('keydown', 'Tab');
    letter('keydown', 'KeyA');
    toggleTyping();
    expect([sounding, usePlaying.getState().tab]).toEqual([[], false]);
  });
});

describe('a keyboard of its own', () => {
  test('two people play two tracks, whichever is chosen, and each has a pedal', () => {
    send('b', 0x90, 40, 100); send('b', 0x80, 40, 0);
    giveKeyboard(bass.id, { id: 'b', name: 'Mini' });
    send('a', 0x90, 60, 100); send('b', 0x90, 60, 100);
    expect(sounding).toEqual(['Keys 60', 'Bass 60']);
    send('b', 0xb0, 64, 127);
    send('a', 0x80, 60, 0); send('b', 0x80, 60, 0);
    expect(sounding).toEqual(['Bass 60']);
    send('b', 0xb0, 64, 0);
    studio().selectTrack(bass.id);
    giveKeyboard(keys.id, { id: 'a', name: 'Stage' });
    send('a', 0x90, 60, 100);
    expect(sounding).toEqual(['Keys 60']);
  });
  test('both are recorded when both tracks are armed', async () => {
    giveKeyboard(bass.id, { id: 'b', name: 'Mini' });
    setArmed([keys.id, bass.id]);
    await toggleRecording();
    wait(2.5);
    send('a', 0x90, 72, 100); send('b', 0x90, 36, 100);
    wait(0.5);
    send('a', 0x80, 72, 0); send('b', 0x80, 36, 0);
    await toggleRecording();
    expect(studio().project.tracks.slice(0, 2).map((t) => (t.regions[0] as MidiRegion).notes.map((n) => n.pitch))).toEqual([[72], [36]]);
  });
  test('it keeps its place while it is unplugged, also under a new id, and belongs to one track', () => {
    giveKeyboard(keys.id, { id: 'b', name: 'Mini' });
    giveKeyboard(bass.id, { id: 'b', name: 'Mini' });
    expect(keyboardChoices(keys.id).find((c) => c.chosen)!.label).toBe('Any keyboard');
    plugs.b.state = 'disconnected';
    access.onstatechange!();
    expect(keyboardChoices(bass.id).map((c) => c.label)).toEqual(['Any keyboard', 'Stage', 'Mini (missing)']);
    const again = input('b2', 'Mini');
    access.inputs.set('b2', again);
    access.onstatechange!();
    expect(keyboardChoices(bass.id).find((c) => c.chosen)!.device!.id).toBe('b2');
    again.onmidimessage!({ data: [0x90, 60, 100] });
    expect(sounding).toEqual(['Bass 60']);
    access.inputs.delete('b2');
    // Kept in this browser, and not in the song.
    expect(localStorage.getItem('openlab:keyboards')).toContain('Mini');
    expect(JSON.stringify(studio().project)).not.toContain('Mini');
  });
});

test('the piano roll can leave out the rows outside the scale, but never one with a note', async () => {
  const notes = [{ start: 0, duration: 0.5, pitch: 60, velocity: 0.8 }, { start: 1, duration: 0.5, pitch: 61, velocity: 0.8 }];
  const clip = newMidiRegion(0, 2, notes);
  studio().edit('Add clip', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === keys.id ? { ...t, regions: [clip] } : t)) }));
  const roll = show(() => PianoRoll({ track: useStudio((s) => s.project.tracks[0])!, clip: useStudio((s) => s.project.tracks[0]!.regions[0]) as MidiRegion } as never), {});
  const height = () => Number((roll.all('canvas')[0]!.fiber.parent!.props.style as { height: number }).height);
  const row = useRoll.getState().rowHeight;
  const every = height();
  setScaleRows(true);
  await settle();
  // Of 128 keys 75 are in C major, and C#4 has a note.
  expect((every - height()) / row).toBe(128 - 76);
  expect(localStorage.getItem('openlab:scale-rows')).toBe('true');
  setScaleRows(false);
});

test('Ctrl+Y and Cmd+Y do an undone step again, also while held', () => {
  const key = (more: object) => handleKey(Object.assign(new Event('keydown', { cancelable: true }), { key: 'y', code: 'KeyY', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, ...more }) as KeyboardEvent);
  for (const name of ['One more', 'Two more', 'Three more']) studio().edit(name, (p) => ({ ...p, name }));
  for (let i = 0; i < 3; i++) studio().undo();
  key({ ctrlKey: true });
  expect(studio().project.name).toBe('One more');
  key({ ctrlKey: true, repeat: true });
  key({ metaKey: true });
  expect(studio().project.name).toBe('Three more');
  expect(SHORTCUTS.some((s) => s.keys === 'Ctrl+Y')).toBe(true);
});

test('K says how to stop the letter keys, Shift+letter is a shortcut, and Escape stops them last', () => {
  addEventListener('keydown', handleKey as never);
  useToasts.setState({ toasts: [] });
  const typing = () => useView.getState().typingNotes;
  const said = () => useToasts.getState().toasts.map((t) => t.text);
  letter('keydown', 'KeyK');
  expect([typing(), said()]).toEqual([true, ['Letter keys play notes now. Press Escape to stop.']]);
  letter('keydown', 'KeyS', { shiftKey: true, key: 'S' });
  expect([sounding, studio().project.tracks[0]!.solo]).toEqual([[], true]);
  const clip = newMidiRegion(0, 2, []);
  studio().edit('Add clip', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === keys.id ? { ...t, regions: [clip] } : t)) }));
  studio().selectRegions([clip.id], keys.id);
  letter('keydown', 'Escape', { key: 'Escape' });
  expect([typing(), studio().selection.regionIds.size]).toEqual([true, 0]);
  letter('keydown', 'Escape', { key: 'Escape' });
  expect(typing()).toBe(false);
  useToasts.setState({ toasts: [] });
  letter('keydown', 'KeyK');
  expect([typing(), said()]).toEqual([true, []]);
  removeEventListener('keydown', handleKey as never);
});
