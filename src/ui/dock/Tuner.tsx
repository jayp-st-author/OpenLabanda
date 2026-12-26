/** A chromatic and per-string tuner on the same input as recording, without starting a take. */
import { useEffect, useRef, useState } from 'react';
import { detectPitch, nearestNote } from '../../analysis/index.ts';
import { clamp } from '../../model/ops.ts';
import { Button, Dialog, Select, Switch } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { closeUnlessArmed, openInput, recorder } from '../recording.ts';
import { onFrame } from '../session.ts';
import { messageOf } from '../toast.ts';
import { holdMicrophone } from '../wake.ts';
import { useDockTrack } from './shared.tsx';

export interface TunerString { name: string; midi: number }
export interface TunerMode { id: TunerModeId; label: string; strings: readonly TunerString[] }
export type TunerModeId = 'any' | 'guitar' | 'guitar-drop-d' | 'bass' | 'ukulele' | 'violin';

export const TUNER_MODES: readonly TunerMode[] = [
  { id: 'any', label: 'Any note', strings: [] },
  { id: 'guitar', label: 'Guitar', strings: [{ name: 'E2', midi: 40 }, { name: 'A2', midi: 45 }, { name: 'D3', midi: 50 }, { name: 'G3', midi: 55 }, { name: 'B3', midi: 59 }, { name: 'E4', midi: 64 }] },
  { id: 'guitar-drop-d', label: 'Guitar (Drop D)', strings: [{ name: 'D2', midi: 38 }, { name: 'A2', midi: 45 }, { name: 'D3', midi: 50 }, { name: 'G3', midi: 55 }, { name: 'B3', midi: 59 }, { name: 'E4', midi: 64 }] },
  { id: 'bass', label: 'Bass', strings: [{ name: 'E1', midi: 28 }, { name: 'A1', midi: 33 }, { name: 'D2', midi: 38 }, { name: 'G2', midi: 43 }] },
  { id: 'ukulele', label: 'Ukulele', strings: [{ name: 'G4', midi: 67 }, { name: 'C4', midi: 60 }, { name: 'E4', midi: 64 }, { name: 'A4', midi: 69 }] },
  { id: 'violin', label: 'Violin', strings: [{ name: 'G3', midi: 55 }, { name: 'D4', midi: 62 }, { name: 'A4', midi: 69 }, { name: 'E5', midi: 76 }] },
];

export interface Reading { name: string; cents: number; stringIndex: number | null }
export interface TunerSettings { mode: TunerModeId; tone: boolean }
const KEY = 'openlab:tuner';
const MODE_BY_ID = new Map(TUNER_MODES.map((m) => [m.id, m]));

export function tunerSettings(): TunerSettings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<TunerSettings>;
    return { mode: s.mode && MODE_BY_ID.has(s.mode) ? s.mode : 'any', tone: !!s.tone };
  } catch { return { mode: 'any', tone: false }; }
}

export function saveTunerSettings(next: TunerSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* Storage can be disabled. */ }
}

export interface TargetChoice { mode: TunerModeId; locked: number | null }

/** Match a pitch to the chromatic note, the nearest string in the mode, or a tapped string. */
export function matchPitch(hz: number, choice: TargetChoice = { mode: 'any', locked: null }): { name: string; cents: number; stringIndex: number | null } {
  const strings = MODE_BY_ID.get(choice.mode)?.strings ?? [];
  if (!strings.length) {
    const { name, cents } = nearestNote(hz);
    return { name, cents, stringIndex: null };
  }
  const exact = 69 + 12 * Math.log2(hz / 440);
  let index = choice.locked !== null && strings[choice.locked] ? choice.locked : 0;
  if (choice.locked === null || !strings[choice.locked]) {
    let best = Infinity;
    for (let i = 0; i < strings.length; i++) {
      const dist = Math.abs(exact - strings[i]!.midi);
      if (dist < best) { best = dist; index = i; }
    }
  }
  const target = strings[index]!;
  return { name: target.name, cents: 100 * (exact - target.midi), stringIndex: index };
}

/**
 * Plays once when the note stays within 3 cents for half a second, then ignores readings briefly
 * so the short tone from the speakers doesn't trigger the tuner again.
 */
export function inTuneTone() {
  let heldName = '';
  let heldSince: number | null = null;
  let chimed = false;
  let muteUntil = -Infinity;
  return {
    muted: (now: number): boolean => now < muteUntil,
    update(reading: Reading | null, now: number, enabled: boolean): boolean {
      if (!enabled || now < muteUntil) {
        if (!enabled) { heldSince = null; chimed = false; }
        return false;
      }
      if (!reading) { heldSince = null; chimed = false; return false; }
      if (Math.abs(reading.cents) <= 3) {
        if (reading.name !== heldName || heldSince === null) {
          heldName = reading.name;
          heldSince = now;
          chimed = false;
        } else if (!chimed && now - heldSince >= 500) {
          chimed = true;
          muteUntil = now + 450;
          return true;
        }
      } else if (Math.abs(reading.cents) > 5 || reading.name !== heldName) {
        heldSince = null;
        chimed = false;
      }
      return false;
    },
  };
}

/** A soft tone, never routed into the recording path. With `toHz` it glides there. `wave` is a plain sine unless it is given. */
export function playTone(to: AudioNode, { hz, toHz = hz, at, seconds, level, wave }: { hz: number; toHz?: number; at: number; seconds: number; level: number; wave?: PeriodicWave }): OscillatorNode {
  const osc = to.context.createOscillator();
  const gain = to.context.createGain();
  if (wave) osc.setPeriodicWave(wave); else osc.type = 'sine';
  osc.frequency.setValueAtTime(hz, at);
  if (toHz !== hz) osc.frequency.exponentialRampToValueAtTime(toHz, at + seconds);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.linearRampToValueAtTime(level, at + 0.015);
  gain.gain.setValueAtTime(level, at + Math.max(0.015, seconds - 0.145));
  gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
  osc.connect(gain).connect(to);
  osc.start(at);
  osc.stop(at + seconds + 0.02);
  return osc;
}

/**
 * Open the recording input unless it is open already, and hand out what it hears every so many milliseconds, until the
 * returned function is called. That lets go of the microphone again, unless something else needs it.
 */
export function listenToInput({ every, hear, failed, ready }: {
  every: number; hear(frame: Float32Array, context: AudioContext, now: number): void; failed(message: string): void; ready?(): void;
}): () => void {
  let closed = false;
  let stop = () => {};
  const opened = !recorder.isOpen;
  holdMicrophone(true);
  const listen = async () => {
    if (opened) await openInput();
    if (closed) return;
    const source = recorder.input;
    if (!source) throw new Error('The recording input is unavailable. Check the input and try again.');
    const rate = source.context.sampleRate;
    // Two periods of low B, with room for a flat string.
    const fftSize = Math.min(32768, 2 ** Math.ceil(Math.log2(rate * 0.08)));
    const analyser = new AnalyserNode(source.context, { fftSize });
    source.connect(analyser);
    const frame = new Float32Array(fftSize);
    let next = 0;
    const off = onFrame((now) => {
      if (now < next) return;
      next = now + every;
      if (!recorder.isOpen) { off(); failed('The input was disconnected.'); return; }
      analyser.getFloatTimeDomainData(frame);
      hear(frame, source.context as AudioContext, now);
    });
    stop = () => {
      off();
      if (recorder.input === source) source.disconnect(analyser);
    };
    ready?.();
  };
  void listen().catch((e) => { if (!closed) failed(messageOf(e)); });
  return () => {
    if (closed) return;
    closed = true;
    stop();
    if (opened && !recorder.recording) closeUnlessArmed();
    holdMicrophone(false);
  };
}

/** At ten readings per second, ignore brief gaps and require a second frame for a change of note. */
export function tunerReading(rate: number, choice: () => TargetChoice = () => ({ mode: 'any', locked: null })) {
  let last: Reading | null = null;
  let pending = '';
  let missed = 0;
  return (frame: Float32Array): Reading | null => {
    const pitch = detectPitch(frame, rate);
    if (!pitch || pitch.clarity < 0.8) {
      pending = '';
      if (++missed >= 5) last = null;
      return last;
    }
    missed = 0;
    const { name, cents, stringIndex } = matchPitch(pitch.hz, choice());
    const id = `${name}:${stringIndex ?? ''}`;
    const lastId = last ? `${last.name}:${last.stringIndex ?? ''}` : '';
    if (id !== lastId && id !== pending) { pending = id; return last; }
    pending = '';
    const value = Math.round(lastId === id ? (last!.cents + cents) / 2 : cents) || 0;
    if (lastId !== id || last!.cents !== value) last = { name, cents: value, stringIndex };
    return last;
  };
}

export function TunerButton() {
  const track = useDockTrack();
  return track?.kind === 'audio'
    ? <Button className="dock-tuner-button" aria-haspopup="dialog" onClick={() => showDialog(<Tuner />)}>Tuner</Button>
    : null;
}

export function Tuner() {
  const [settings, setSettings] = useState<TunerSettings>(tunerSettings);
  const [locked, setLocked] = useState<number | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [error, setError] = useState('');
  const live = useRef({ mode: settings.mode, locked, tone: settings.tone });
  live.current = { mode: settings.mode, locked, tone: settings.tone };

  const updateSettings = (patch: Partial<TunerSettings>) => {
    setSettings((cur) => {
      const next = { ...cur, ...patch };
      saveTunerSettings(next);
      return next;
    });
    if (patch.mode !== undefined) { setLocked(null); setReading(null); }
  };

  useEffect(() => {
    let read: ReturnType<typeof tunerReading> | undefined;
    const chime = inTuneTone();
    return listenToInput({
      every: 100,
      failed: setError,
      hear(frame, context, now) {
        if (chime.muted(now)) return;
        read ??= tunerReading(context.sampleRate, () => ({ mode: live.current.mode, locked: live.current.locked }));
        const r = read(frame);
        setReading(r);
        if (chime.update(r, now, live.current.tone) && !recorder.recording) {
          playTone(context.destination, { hz: 880, at: context.currentTime, seconds: 0.16, level: 0.12 });
        }
      },
    });
  }, []);

  const mode = MODE_BY_ID.get(settings.mode) ?? TUNER_MODES[0]!;
  const cents = reading?.cents ?? 0;
  const tuned = Math.abs(cents) <= 3;
  const barOffset = clamp(cents, -50, 50);
  return (
    <Dialog title="Tuner" onClose={closeDialog}>
      <div className="dock-tuner-controls">
        <Select
          label="Tuning"
          value={settings.mode}
          options={TUNER_MODES.map((m) => ({ value: m.id, label: m.label }))}
          onChange={(v) => updateSettings({ mode: v as TunerModeId })}
        />
        <Switch label="Tone when in tune" checked={settings.tone} onChange={(tone) => updateSettings({ tone })} />
      </div>
      {mode.strings.length > 0 && (
        <div className="dock-tuner-strings" role="group" aria-label="Strings">
          {mode.strings.map((s, i) => (
            <Button
              key={`${s.name}-${i}`}
              className={reading?.stringIndex === i ? 'hit' : undefined}
              aria-pressed={locked === i}
              aria-label={`String ${i + 1}: ${s.name}${locked === i ? ' (locked)' : ''}`}
              onClick={() => setLocked((cur) => (cur === i ? null : i))}
            >{s.name}</Button>
          ))}
        </div>
      )}
      {error ? <p role="alert">{error}</p> : (
        <div className="dock-tuner num" role="status" aria-atomic="true">
          <strong>{reading?.name ?? (locked !== null ? mode.strings[locked]?.name ?? '–' : '–')}</strong>
          <div className="dock-tuner-scale" aria-hidden="true">
            {reading && <i style={{ left: `${50 + barOffset}%`, background: tuned ? 'var(--ok)' : 'var(--lamp)' }} />}
          </div>
          {reading
            ? <span>{cents > 0 ? '+' : ''}{cents} {Math.abs(cents) === 1 ? 'cent' : 'cents'} · {tuned ? 'In tune' : cents < 0 ? 'Flat · Tune up' : 'Sharp · Tune down'}</span>
            : <span>{locked !== null ? `Play ${mode.strings[locked]?.name ?? 'this string'}.` : 'Play one string at a time.'}</span>}
        </div>
      )}
      <div className="ctl-dialog-actions"><Button onClick={closeDialog}>Done</Button></div>
    </Dialog>
  );
}
