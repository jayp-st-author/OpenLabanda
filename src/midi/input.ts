/** Playing live: MIDI keyboards and the computer keyboard. */

export interface PlayHandlers {
  /** `channel` is 1..16. It and the device's name come from a MIDI device only. */
  noteOn(pitch: number, velocity: number, channel?: number, device?: string): void;
  noteOff(pitch: number): void;
  /** Sustain pedal, controller 64. */
  sustain?(down: boolean): void;
  /** Pitch wheel, -1..1. */
  bend?(amount: number): void;
  /** The keyboard is gone: nothing of it may sound any longer, held by a pedal or not. */
  stop?(): void;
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
 * Asks the browser for MIDI keyboards, and asks `handlersOf` once for each who listens to it. `onDevices` runs now and
 * whenever one is plugged in or out.
 */
export async function openMidiInput(handlersOf: (device: MidiDevice) => PlayHandlers, onDevices?: (devices: MidiDevice[]) => void): Promise<MidiInput> {
  if (!('requestMIDIAccess' in navigator)) throw new Error('This browser can\'t use MIDI keyboards. Chrome, Edge and Firefox can. You can still play with your computer\'s keys or the keys on the screen.');
  const access = await navigator.requestMIDIAccess().catch(() => {
    throw new Error('MIDI keyboards are blocked. Allow MIDI devices for this page in the browser\'s site settings.');
  });
  let selected: string | null = null;
  /** Notes down per device, so unplugging or switching away doesn't leave them sounding. */
  const down = new Map<string, Set<number>>();
  const hands = new Map<string, PlayHandlers>();
  const nameOf = (input: { name: string | null }) => input.name || 'MIDI device';
  const letGo = (id: string) => {
    const on = hands.get(id);
    if (!on || !down.has(id)) return;
    for (const pitch of down.get(id)!) on.noteOff(pitch);
    down.delete(id);
    on.sustain?.(false);
    on.bend?.(0);
    on.stop?.();
  };
  const connected = () => [...access.inputs.values()].filter((i) => i.state === 'connected');
  const devices = () => connected().map((i) => ({ id: i.id, name: nameOf(i) }));
  const refresh = () => {
    const present = new Set(connected().map((i) => i.id));
    for (const id of [...down.keys()]) if (!present.has(id)) letGo(id);
    for (const input of connected()) {
      const on = hands.get(input.id) ?? handlersOf({ id: input.id, name: nameOf(input) });
      hands.set(input.id, on);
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

export interface Scale {
  /** 0..11. */
  tonic: number;
  /** Semitones above it. */
  steps: readonly number[];
}
const ROWS = ['ZXCVBNM', 'ASDFGHJKL', 'QWERTYUIOP'];
/**
 * How far a key is above the C the A key begins at, or null when it isn't a note. With a scale, every letter is a step
 * of it: each row begins with its first note, an octave above the row below.
 */
export function letterStep(code: string, scale: Scale | null): number | null {
  if (!scale) return KEYS.includes(code) ? KEYS.indexOf(code) : null;
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  const row = ROWS.findIndex((r) => letter && r.includes(letter));
  if (row < 0) return null;
  const i = ROWS[row]!.indexOf(letter!);
  const { tonic, steps } = scale;
  return (row - 1 + Math.floor(i / steps.length)) * 12 + tonic + steps[i % steps.length]!;
}

/** Turns typing into playing. Returns a function that stops it. With a `scale` the letters are its steps, otherwise a piano. */
export function openComputerKeyboard(
  on: PlayHandlers, onState?: (state: KeyboardState) => void, target: EventTarget = window, scale: () => Scale | null = () => null,
): () => void {
  const state: KeyboardState = { base: 60, velocity: 0.8 };
  /** Pitch each held key started, which may be from before an octave change. */
  const down = new Map<string, number>();
  const release = () => { for (const pitch of down.values()) on.noteOff(pitch); down.clear(); };
  const press = (event: Event) => {
    const e = event as KeyboardEvent;
    // Shift+letter is a shortcut, and Shift+Tab still moves the focus.
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isTyping(e.target)) return;
    if (e.code === 'Tab') {
      // In a dialog or menu Tab moves the focus as ever.
      if (!on.sustain || (e.target as Partial<Element> | null)?.closest?.('dialog, [popover]')) return;
      e.preventDefault();
      if (!e.repeat) on.sustain(true);
      return;
    }
    const steps = scale();
    const step = letterStep(e.code, steps);
    if (step !== null) {
      e.preventDefault();
      const pitch = state.base + step;
      if (e.repeat || down.has(e.code) || pitch > 127 || pitch < 0) return;
      down.set(e.code, pitch);
      on.noteOn(pitch, state.velocity);
      return;
    }
    // In a scale every letter is a note, so the keys next to them change the octave.
    if (e.code === (steps ? 'Comma' : 'KeyZ')) state.base = Math.max(0, state.base - 12);
    else if (e.code === (steps ? 'Period' : 'KeyX')) state.base = Math.min(108, state.base + 12);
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
    if (code === 'Tab') { on.sustain?.(false); return; }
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
    on.stop?.();
  };
}
