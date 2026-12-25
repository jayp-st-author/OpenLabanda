/** Vocal tuning of an audio track: its character, how firmly the voice is pulled, and which notes it is pulled to. */
import { useEffect, useRef, useState } from 'react';
import { findKey } from '../../analysis/index.ts';
import type { AudioRegion, AutoPitch, Track, TuningVoice } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { CHARACTER_GROUPS, type Character, type CharacterGroup, characters, withCharacter, withoutCharacter } from '../../effects/characters.ts';
import { clipSamples } from '../clip-work.ts';
import { formatPan, formatPercent } from '../format.ts';
import { Button, Knob, Select, Switch } from '../controls.tsx';
import { messageOf } from '../toast.ts';
import { SCALES, isBlackKey, keyName, parseKey, scaleById, scaleName, tonics } from './music.ts';
import { Choice, changeTrack, endGesture } from './shared.tsx';

/** Tuning for a song's key; every note is allowed while the key is unknown, so nothing is pulled far off. */
export function tuningFor(key: string | null): AutoPitch {
  const found = parseKey(key);
  return { bypass: false, tonic: found?.tonic ?? 0, scale: [...scaleById(found?.scale ?? 'chromatic')], strength: 0.5, mix: 1 };
}

/** Allow or forbid a note. The key note itself always stays. */
export function toggleScaleNote(tuning: AutoPitch, note: number): AutoPitch {
  const step = (note - tuning.tonic + 12) % 12;
  if (step === 0) return tuning;
  const scale = tuning.scale.includes(step) ? tuning.scale.filter((s) => s !== step) : [...tuning.scale, step].sort((a, b) => a - b);
  return { ...tuning, scale };
}

type Way = NonNullable<AutoPitch['way']>;
const WAYS: { value: Way; label: string; about: string }[] = [
  { value: 'natural', label: 'Natural', about: 'Eases each note onto the nearest one in the scale. At full strength it jumps there.' },
  { value: 'tight', label: 'Tight', about: 'Moves almost at once and holds the note firmly, the well-known hard-tuned sound.' },
  { value: 'gentle', label: 'Gentle', about: 'Only corrects notes that are clearly off, and leaves slides and small bends as you sang them.' },
];
const HOW_FIRM: [below: number, word: string][] = [[0.01, 'Hardly at all'], [0.3, 'Light'], [0.6, 'Medium'], [0.85, 'Firm'], [Infinity, 'As firm as it gets']];

/** Most seconds of a track that are listened to for its key. */
const ENOUGH = 90;
/** The track's own clips one after another, before any effect. */
async function soundOf(track: Track, signal: AbortSignal): Promise<{ channels: Float32Array[]; sampleRate: number } | null> {
  const parts: Float32Array[] = [];
  let left = ENOUGH, rate = 0;
  for (const clip of track.regions.filter((r): r is AudioRegion => r.type === 'audio' && !r.muted).sort((a, b) => a.start - b.start)) {
    if (left <= 0) break;
    const { channels, sampleRate } = await clipSamples({ ...clip, duration: Math.min(clip.duration, left) }, signal);
    rate = sampleRate;
    left -= clip.duration;
    parts.push(channels[0]!.map((_, i) => channels.reduce((sum, c) => sum + c[i]!, 0) / channels.length));
  }
  if (!parts.length) return null;
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return { channels: [all], sampleRate: rate };
}

const STEP_NAMES = ['Same note', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Octave', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth', 'Thirteenth'];
/** "Third above" for two steps. */
const intervalName = (steps: number): string => `${STEP_NAMES[Math.abs(steps)]}${steps ? (steps < 0 ? ' below' : ' above') : ''}`;
const INTERVALS = [2, 3, 4, 5, 7, -2, -3, -4, -5, -7];

/** Whether every note is allowed, so that nobody has said which key it is in. */
const isKeyless = (a: AutoPitch): boolean => a.scale.length === 0 || a.scale.length === 12;

/** What a track gets when somebody chooses to have a second voice. */
const newVoice = (interval: number, second: boolean): TuningVoice => ({ interval, level: 0.5, pan: second ? 0.5 : -0.5 });

export function VocalTuning({ track }: { track: Track }) {
  const key = useStudio((s) => s.project.key);
  const tuning = track.autoPitch ?? tuningFor(key);
  const on = !!track.autoPitch && !track.autoPitch.bypass;
  const chosen = characters.find((c) => c.id === tuning.character);
  const [group, setGroup] = useState<CharacterGroup>(chosen?.group ?? CHARACTER_GROUPS[0]);
  const [heard, setHeard] = useState<string | null>(null);
  const listening = useRef<{ stop: AbortController; byItself: boolean } | null>(null);
  // What started by itself goes on when the panel closes, because the harmonies wait for it.
  useEffect(() => { setHeard(null); return () => { if (!listening.current?.byItself) listening.current?.stop.abort(); listening.current = null; }; }, [track.id]);

  const change = (label: string, run: (a: AutoPitch) => AutoPitch, drag?: string) => (
    changeTrack(label, track.id, (t) => ({ ...t, autoPitch: run(t.autoPitch ?? tuningFor(key)) }), drag && `tuning-${drag}-${track.id}`)
  );
  const way = WAYS.find((w) => w.value === tuning.way) ?? WAYS[0]!;
  const voices = tuning.voices ?? [];
  const setVoice = (label: string, i: number, to: Partial<TuningVoice> | null, drag?: string) => change(label, (a) => {
    const { voices: was = [], ...rest } = a;
    const next = to === null ? was.filter((_, j) => j !== i) : i < was.length ? was.map((v, j) => (j === i ? { ...v, ...to } : v)) : [...was, { ...newVoice(2, i > 0), ...to }];
    return next.length ? { ...rest, voices: next } : rest;
  }, drag);

  const hasSound = track.regions.some((r) => r.type === 'audio' && !r.muted);
  const listen = async (byItself = false) => {
    const run = listening.current = { stop: new AbortController(), byItself }, { signal } = run.stop;
    const say = (text: string | null) => { if (listening.current === run) setHeard(text); };
    // Meanwhile somebody may have chosen a key, or taken the harmonies away again.
    const isWanted = () => {
      const now = useStudio.getState().project.tracks.find((t) => t.id === track.id)?.autoPitch;
      return !!now?.character && !!now.voices?.length && isKeyless(now);
    };
    say('Listening…');
    try {
      const sound = await soundOf(track, signal);
      const found = sound && await findKey(sound.channels, sound.sampleRate, signal);
      signal.throwIfAborted();
      if (byItself && !isWanted()) { say(null); return; }
      const read = found && parseKey(found.key);
      if (!read) { say('No key was found. Try it with more singing on the track.'); return; }
      change('Find the key', (a) => ({ ...a, tonic: read.tonic, scale: [...scaleById(read.scale)] }));
      const name = `${tonics(read.scale)[read.tonic]} ${read.scale}`;
      say(found.confidence < 0.5 ? `Probably ${name}, but it isn’t sure. Change it if notes go to the wrong place.` : `Found ${name}.`);
    } catch (error) {
      if (!signal.aborted) say(messageOf(error));
    } finally {
      if (listening.current === run) listening.current = null;
    }
  };

  const choose = (c: Character) => {
    changeTrack(`Use ${c.name}`, track.id, (t) => ({ ...t, autoPitch: withCharacter(t.autoPitch ?? tuningFor(key), c, t.autoPitch) }));
    if (c.settings.voices && hasSound && !parseKey(key) && isKeyless(tuning) && !listening.current) void listen(true);
  };
  const chooseNone = () => {
    if (tuning.character) changeTrack('Use no character', track.id, (t) => ({ ...t, autoPitch: withoutCharacter(t.autoPitch) }));
  };

  const named = scaleName(tuning.scale);
  const names = tonics(named);
  return (
    <div className="dock-tuning">
      <section className="dock-stack dock-characters" aria-label="Character">
        <div className="dock-row">
          <h3>Vocal tuning</h3>
          <Switch label={`Tune ${track.name}`} checked={on} onChange={(yes) => change(yes ? 'Turn tuning on' : 'Turn tuning off', (a) => ({ ...a, bypass: !yes }))} />
        </div>
        <Choice<CharacterGroup> label="Kind of character" value={group} options={CHARACTER_GROUPS.map((g) => ({ value: g, label: g }))} onChange={setGroup} />
        <div className="dock-tiles" role="group" aria-label="Character">
          {characters.filter((c) => c.group === group).map((c) => (
            <button key={c.id} type="button" aria-pressed={c === chosen} title={c.about} onClick={() => choose(c)}>{c.name}</button>
          ))}
          <button type="button" className="none" aria-pressed={!tuning.character} title="What this track had before you chose a character" onClick={chooseNone}>None</button>
        </div>
        <p className="dim">{chosen ? `${chosen.name}: ${chosen.about}` : 'Your own settings, nothing added.'}</p>
      </section>

      <section className="dock-stack dock-strength" aria-label="Strength">
        <Knob
          size={112} midi="tuning/strength" label="Strength" value={tuning.strength} min={0} max={1} defaultValue={0.5} onCommit={endGesture}
          format={formatPercent} onChange={(strength) => change('Change tuning strength', (a) => ({ ...a, strength }), 'strength')}
        />
        <strong>{HOW_FIRM.find(([below]) => tuning.strength < below)![1]}</strong>
        <Choice label="Way of tuning" value={way.value} options={WAYS} onChange={(to) => change('Change way of tuning', (a) => ({ ...a, way: to }))} />
        <p className="dim">{way.about}</p>
        <Knob
          midi="tuning/mix" label="Mix" value={tuning.mix} min={0} max={1} defaultValue={1} format={formatPercent} onCommit={endGesture}
          onChange={(mix) => change('Change tuning mix', (a) => ({ ...a, mix }), 'mix')}
        />
      </section>

      <section className="dock-stack" aria-label="Notes to tune to">
        <div className="dock-row">
          <Select label="Key" value={String(tuning.tonic)} options={names.map((label, i) => ({ value: String(i), label }))} onChange={(v) => change('Change tuning key', (a) => ({ ...a, tonic: Number(v) }))} />
          <Select
            label="Scale" value={named ?? 'custom'} options={[...SCALES.map((s) => ({ value: s.id as string, label: s.name })), ...(named ? [] : [{ value: 'custom', label: 'Your own' }])]}
            onChange={(id) => { if (id !== 'custom') change('Change tuning scale', (a) => ({ ...a, scale: [...scaleById(id)] })); }}
          />
        </div>
        <div className="dock-scale" role="group" aria-label="Notes to tune to">
          {names.map((n, i) => {
            const root = i === tuning.tonic;
            const used = tuning.scale.includes((i - tuning.tonic + 12) % 12);
            return (
              <button
                key={n} type="button" className={`${isBlackKey(i) ? 'black' : 'white'}${root ? ' root' : ''}`} aria-pressed={used} disabled={root}
                title={root ? `${n} is the key, so it is always used` : undefined} onClick={() => change('Change tuning notes', (a) => toggleScaleNote(a, i))}
              >
                {n}
              </button>
            );
          })}
        </div>
        <div className="dock-row">
          <Button disabled={!hasSound || heard === 'Listening…'} title={hasSound ? 'Listens to this track and sets key and scale' : 'Record or add a clip first'} onClick={() => void listen()}>Find the key</Button>
          <Button
            disabled={!parseKey(key)} title={key ? undefined : 'Set the key of the song in the top bar first'}
            onClick={() => change("Use the song's key", (a) => ({ ...a, tonic: tuningFor(key).tonic, scale: tuningFor(key).scale }))}
          >
            Use the song's key{key ? `, ${keyName(key)}` : ''}
          </Button>
        </div>
        <p className="dim" role="status">{heard}</p>
      </section>

      <section className="dock-stack" aria-label="Harmonies">
        <h3>Harmonies</h3>
        {/* The second appears once there is a first. */}
        {[0, 1].slice(0, voices.length + 1).map((i) => {
          const voice = voices[i], label = `Voice ${i + 1}`;
          const steps = voice && !INTERVALS.includes(voice.interval) ? [voice.interval, ...INTERVALS] : INTERVALS;
          return (
            <div key={i} className="dock-row" role="group" aria-label={`Harmony ${i + 1}`}>
              <Select
                label={label} value={voice ? String(voice.interval) : 'off'}
                options={[{ value: 'off', label: 'Off' }, ...steps.map((n) => ({ value: String(n), label: intervalName(n) }))]}
                onChange={(v) => (v === 'off' ? setVoice('Remove harmony', i, null) : setVoice(voice ? 'Change harmony' : 'Add harmony', i, { interval: Number(v) }))}
              />
              {voice && <>
                <Knob
                  label={`Level ${i + 1}`} value={voice.level} min={0} max={1} defaultValue={0.5} format={formatPercent} onCommit={endGesture}
                  onChange={(level) => setVoice('Change harmony level', i, { level }, `voice-level-${i}`)}
                />
                <Knob
                  label={`Side ${i + 1}`} value={voice.pan} min={-1} max={1} defaultValue={0} format={formatPan} onCommit={endGesture}
                  onChange={(pan) => setVoice('Change harmony side', i, { pan }, `voice-pan-${i}`)}
                />
              </>}
            </div>
          );
        })}
        <p className="dim">Other voices sing along, on notes of the scale you chose.</p>
      </section>
    </div>
  );
}
