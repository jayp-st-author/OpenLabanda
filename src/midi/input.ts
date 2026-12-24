/** Playing live: MIDI keyboards and the computer keyboard. */

export interface PlayHandlers {
  /** `channel` is 1..16. It and the device's name come from a MIDI device only. */
  noteOn(pitch: number, velocity: number, channel?: number, device?: string): void;
  noteOff(pitch: number): void;
  /** Sustain pedal, controller 64. */
  sustain?(down: boolean): void;
  /** Pitch wheel, -1..1. */
  bend?(amount: number): void;
  /** Every other controller, value 0..1. */
  control?(controller: number, value: number, channel: number, device: string): void;
}

export interface MidiDevice {
  id: string;
  name: string;
}

export interface MidiInput {
  devices(): MidiDevice[];
  /** Listen to one device, or to all of them with null (the default). */
  select(deviceId: string | null): void;
  close(): void;
}

/** One message from a MIDI device. Exported for tests. */
export function handleMessage(data: ArrayLike<number>, on: PlayHandlers, device = ''): void {
  const kind = data[0]! >> 4, channel = (data[0]! & 15) + 1, a = data[1] ?? 0, b = data[2] ?? 0;
  if (kind === 9 && b > 0) on.noteOn(a, b / 127, channel, device);
  else if (kind === 8 || kind === 9) on.noteOff(a);
  else if (kind === 14) on.bend?.(Math.max(-1, ((b << 7) + a - 8192) / 8191));
  else if (kind === 11) {
    if (a === 64) on.sustain?.(b >= 64);
    else on.control?.(a, b / 127, channel, device);
  }
}

/**
 * Asks the browser for MIDI keyboards. `onDevices` runs now and whenever one is plugged in or out.
 */
export async function openMidiInput(on: PlayHandlers, onDevices?: (devices: MidiDevice[]) => void): Promise<MidiInput> {
  if (!('requestMIDIAccess' in navigator)) throw new Error('This browser can\'t use MIDI keyboards. Chrome, Edge and Firefox can.');
  const access = await navigator.requestMIDIAccess().catch(() => {
    throw new Error('MIDI keyboards are blocked. Allow MIDI devices for this page in the browser\'s site settings.');
  });
  let selected: string | null = null;
  /** Notes down per device, so unplugging or switching away doesn't leave them sounding. */
  const down = new Map<string, Set<number>>();
  const letGo = (id: string) => {
    if (!down.has(id)) return;
    for (const pitch of down.get(id)!) on.noteOff(pitch);
    down.delete(id);
    on.sustain?.(false);
    on.bend?.(0);
  };
  const connected = () => [...access.inputs.values()].filter((i) => i.state === 'connected');
  const devices = () => connected().map((i) => ({ id: i.id, name: i.name || 'MIDI device' }));
  const refresh = () => {
    const present = new Set(connected().map((i) => i.id));
    for (const id of [...down.keys()]) if (!present.has(id)) letGo(id);
    for (const input of connected()) {
      input.onmidimessage = ({ data }) => {
        if (!data || (selected !== null && selected !== input.id)) return;
        const keys = down.get(input.id) ?? new Set<number>();
        down.set(input.id, keys);
        const kind = data[0]! >> 4;
        if (kind === 9 && data[2]! > 0) keys.add(data[1]!);
        else if (kind === 8 || kind === 9) keys.delete(data[1]!);
        handleMessage(data, on, input.name ?? '');
      };
    }
    onDevices?.(devices());
  };
  access.onstatechange = refresh;
  refresh();
  return {
    devices,
    select(id) {
      for (const other of [...down.keys()]) if (id !== null && other !== id) letGo(other);
      selected = id;
    },
    close() {
      access.onstatechange = null;
      for (const input of access.inputs.values()) input.onmidimessage = null;
      for (const id of [...down.keys()]) letGo(id);
    },
  };
}

/** Physical keys, so the piano keeps its shape on every keyboard layout. A is C. */
const KEYS = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK', 'KeyO', 'KeyL', 'KeyP'];

const isTyping = (target: EventTarget | null): boolean => {
  const el = target as Partial<HTMLInputElement> | null;
  if (el?.isContentEditable) return true;
  if (el?.tagName === 'INPUT') return !/^(range|checkbox|radio|button|color|file|submit|reset)$/.test(el.type ?? 'text');
  return el?.tagName === 'TEXTAREA' || el?.tagName === 'SELECT';
};

export interface KeyboardState {
  /** Note of the A key. */
  base: number;
  velocity: number;
}

/** Turns typing into playing. Returns a function that stops it. */
export function openComputerKeyboard(on: PlayHandlers, onState?: (state: KeyboardState) => void, target: EventTarget = window): () => void {
  const state: KeyboardState = { base: 60, velocity: 0.8 };
  /** Pitch each held key started, which may be from before an octave change. */
  const down = new Map<string, number>();
  const release = () => { for (const pitch of down.values()) on.noteOff(pitch); down.clear(); };
  const press = (event: Event) => {
    const e = event as KeyboardEvent;
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    const step = KEYS.indexOf(e.code);
    if (step >= 0) {
      e.preventDefault();
      const pitch = state.base + step;
      if (e.repeat || down.has(e.code) || pitch > 127) return;
      down.set(e.code, pitch);
      on.noteOn(pitch, state.velocity);
      return;
    }
    if (e.code === 'KeyZ') state.base = Math.max(0, state.base - 12);
    else if (e.code === 'KeyX') state.base = Math.min(108, state.base + 12);
    else if (e.code === 'KeyC') state.velocity = Math.max(0.1, Math.round((state.velocity - 0.1) * 10) / 10);
    else if (e.code === 'KeyV') state.velocity = Math.min(1, Math.round((state.velocity + 0.1) * 10) / 10);
    else return;
    e.preventDefault();
    onState?.({ ...state });
  };
  // Letting go always counts, even with a modifier down or a text field focused since.
  const lift = (event: Event) => {
    const { code, key } = event as KeyboardEvent, pitch = down.get(code);
    // macOS sends no key-up for keys let go while Cmd is down.
    if (key === 'Meta') { release(); return; }
    if (pitch === undefined) return;
    down.delete(code);
    on.noteOff(pitch);
  };
  target.addEventListener('keydown', press);
  target.addEventListener('keyup', lift);
  target.addEventListener('blur', release);
  onState?.({ ...state });
  return () => {
    target.removeEventListener('keydown', press);
    target.removeEventListener('keyup', lift);
    target.removeEventListener('blur', release);
    release();
  };
}
