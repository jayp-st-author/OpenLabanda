/** Which MIDI keyboard plays which track. By default every keyboard plays the chosen one. */
import { create } from 'zustand';
import type { Id } from '../model/types.ts';
import { useStudio } from '../model/store.ts';
import type { MidiDevice } from '../midi/input.ts';
import { silence } from './play.ts';

interface Keyboards {
  /** Those plugged in now. */
  devices: readonly MidiDevice[];
  /** What tracks were given, by song and track. Keyboards differ between computers, so this isn't part of the song. */
  given: Readonly<Record<string, MidiDevice>>;
}
const KEY = 'openlab:keyboards';
/** The oldest go first. */
const REMEMBERED = 300;

function saved(): Keyboards['given'] {
  try {
    const all = Object.entries(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Partial<MidiDevice> | null>);
    return Object.fromEntries(all.filter((x): x is [string, MidiDevice] => typeof x[1]?.id === 'string' && typeof x[1].name === 'string'));
  } catch { return {}; }
}
export const useKeyboards = create<Keyboards>(() => ({ devices: [], given: saved() }));

const song = () => useStudio.getState().project;
const place = (trackId: Id): string => `${song().id}/${trackId}`;
/** Browsers may give a keyboard a new id when it is plugged in again; then its name tells. */
const isSame = (device: MidiDevice, given: MidiDevice): boolean => (
  device.id === given.id || (device.name === given.name && !useKeyboards.getState().devices.some((d) => d.id === given.id))
);

/** The keyboard a track was given, plugged in or not. Null when any plays it. */
export const keyboardOf = (trackId: Id): MidiDevice | null => useKeyboards.getState().given[place(trackId)] ?? null;
export function trackOf(device: MidiDevice): Id | null {
  return song().tracks.find((t) => { const given = keyboardOf(t.id); return given && t.kind !== 'audio' && isSame(device, given); })?.id ?? null;
}
export const anyGiven = (): boolean => Object.keys(useKeyboards.getState().given).length > 0;

/** Give a keyboard to a track, which takes it from the track that had it. With null, any keyboard plays the track again. */
export function giveKeyboard(trackId: Id, device: MidiDevice | null): void {
  const others = Object.entries(useKeyboards.getState().given).filter(([at, given]) => (
    at !== place(trackId) && !(device && at.startsWith(`${song().id}/`) && isSame(device, given))
  ));
  const given = Object.fromEntries([...others, ...(device ? [[place(trackId), device] as const] : [])].slice(-REMEMBERED));
  useKeyboards.setState({ given });
  localStorage.setItem(KEY, JSON.stringify(given));
  silence();
}

/** What a track can be given. A keyboard that isn't plugged in stays in the list of the track that has it. */
export function keyboardChoices(trackId: Id): { device: MidiDevice | null; label: string; chosen: boolean }[] {
  const given = keyboardOf(trackId);
  const { devices } = useKeyboards.getState();
  const mine = given && devices.find((d) => isSame(d, given));
  return [
    { device: null, label: 'Any keyboard', chosen: !given },
    ...devices.map((device) => ({ device, label: device.name, chosen: device === mine })),
    ...(given && !mine ? [{ device: given, label: `${given.name} (missing)`, chosen: true }] : []),
  ];
}
export const keyboardLabel = (trackId: Id): string => (keyboardOf(trackId) ? keyboardChoices(trackId).find((c) => c.chosen)!.label : 'any');
