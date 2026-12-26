/** Voice training: find your range, warm up inside it, and breathe. Listens only between Start and Stop, and keeps no sound. */
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Button, Dialog, Select, Switch } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { noteName } from '../dock/music.ts';
import { useFrame } from '../dock/shared.tsx';
import { listenToInput, playTone } from '../dock/Tuner.tsx';
import { formatWhen } from '../format.ts';
import { stopListening } from '../home/listen.ts';
import { isRecording, recorder } from '../inputs.ts';
import { player, toast, transport, useTransportState } from '../session.ts';
import {
  breathAt, breathing, centsWords, closestVoices, isClose, isSure, noteAt, type Range, rangeFinder, roundsIn, setRanges, sizeOf, spanOf, SSS, sungNote,
  type Tempo, TEMPOS, timesOf, USUAL, useRanges, WARM_UPS,
} from './voice.ts';
import './voice.css';

export const openVoice = (): void => showDialog(<VoiceDialog />);

const TABS = [{ id: 'range', name: 'Your range', Panel: YourRange }, { id: 'warm', name: 'Warm-ups', Panel: WarmUps }, { id: 'breath', name: 'Breathing', Panel: Breathing }] as const;

export function VoiceDialog() {
  const [tab, setTab] = useState(0);
  const onKeyDown = (e: KeyboardEvent) => {
    const to = { ArrowRight: tab + 1, ArrowLeft: tab - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = (to + TABS.length) % TABS.length;
    setTab(next);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  const { id, Panel } = TABS[tab]!;
  return (
    <Dialog title="Voice training" onClose={closeDialog}>
      <div className="voice">
        <div role="tablist" aria-label="Voice training" className="voice-tabs" onKeyDown={onKeyDown}>
          {TABS.map((t, i) => (
            <button key={t.id} id={`voice-tab-${t.id}`} type="button" role="tab" aria-selected={i === tab} aria-controls="voice-panel" tabIndex={i === tab ? 0 : -1} onClick={() => setTab(i)}>{t.name}</button>
          ))}
        </div>
        {/* A tab that is left goes away, and lets go of the microphone with it. */}
        <div id="voice-panel" role="tabpanel" aria-labelledby={`voice-tab-${id}`} className="voice-panel"><Panel key={id} /></div>
        <p className="dim">The microphone is asked for only when you press Start, and nothing is recorded or sent.</p>
      </div>
    </Dialog>
  );
}

/** Before listening or playing: other music would be taken for the singer. Returns why it can't start. */
function hush(): string {
  if (isRecording()) return 'Stop recording first, then start again.';
  if (useTransportState.getState().playing) transport.stop();
  stopListening();
  void player.unlock().catch(console.debug);
  return '';
}
const span = ({ low, high }: Range): string => `${noteName(low)} to ${noteName(high)}`;
const describe = (r: Range): string => `${sizeOf(r)}, closest to ${closestVoices(r).join(' and ')}.`;

function YourRange() {
  const ranges = useRanges((s) => s.ranges);
  const [listening, setListening] = useState(false);
  const [now, setNow] = useState('–');
  const [found, setFound] = useState<Range | null>(null);
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  const close = useRef(() => {});
  useEffect(() => () => close.current(), []);

  const start = () => {
    const why = hush();
    setError(why);
    if (why) return;
    const find = rangeFinder();
    setNow('–');
    setFound(null);
    setSaid('');
    setListening(true);
    close.current = listenToInput({
      every: 50,
      ready: () => setSaid('Listening. Sing your lowest comfortable note, then glide up slowly to your highest.'),
      failed: (message) => { setError(message); setSaid(''); setListening(false); close.current(); },
      hear(frame, context, at) {
        const note = sungNote(frame, context.sampleRate);
        setNow(note === null ? '–' : noteName(Math.round(note)));
        setFound(find(note, at / 1000, note !== null && isSure(frame, context.sampleRate, note)));
      },
    });
  };
  const finish = () => {
    close.current();
    setListening(false);
    if (!found || found.low === found.high) {
      setSaid('');
      setError(found ? 'Only one steady note was heard. Hold a low note, then glide up slowly.' : 'No steady note was heard. Hold each note for a moment, a little closer to the microphone.');
      return;
    }
    setRanges([{ ...found, at: Date.now() }, ...ranges]);
    setSaid(`Measured: ${span(found)}, ${describe(found)}`);
  };
  const forget = () => {
    setRanges([]);
    setSaid('');
    toast({ text: 'Your range is forgotten.', actions: [{ label: 'Undo', run: () => setRanges(ranges) }] });
  };

  const [latest, ...older] = ranges;
  return (
    <>
      {listening ? (
        <div className="voice-now num">
          <strong>{now}</strong>
          <dl>
            <div><dt>Lowest</dt><dd>{found ? noteName(found.low) : '–'}</dd></div>
            <div><dt>Highest</dt><dd>{found ? noteName(found.high) : '–'}</dd></div>
          </dl>
        </div>
      ) : latest ? (
        <div className="voice-result">
          <h3 className="num">{span(latest)}</h3>
          <p>{describe(latest)}</p>
          <p className="dim">Measured {formatWhen(latest.at)}, kept in this browser. Voices change with the day and with practice.</p>
        </div>
      ) : <p>Press Start, sing your lowest comfortable note, then glide up slowly to your highest. A note counts once you hold it for a moment.</p>}
      {/* The result is on the screen already. */}
      <p role="status" className={said && listening ? undefined : 'sr-only'}>{said}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="voice-row">
        <Button primary onClick={listening ? finish : start}>{listening ? 'Done' : latest ? 'Measure again' : 'Start'}</Button>
        {!listening && latest && <Button onClick={forget}>Forget my range</Button>}
      </div>
      {!listening && older.length > 0 && (
        <section>
          <h3>Earlier</h3>
          <ul className="rows">{older.map((r) => <li key={r.at}><span className="rows-main num">{span(r)}</span><span className="dim">{formatWhen(r.at)}</span></li>)}</ul>
        </section>
      )}
    </>
  );
}

const TEMPO_NAMES: Record<Tempo, string> = { slow: 'Slow', normal: 'Normal', fast: 'Fast' };
const VOICE_NAMES = { low: 'Low', middle: 'Middle', high: 'High' };
type Voice = keyof typeof USUAL;
/** Semitones of room above and below the pattern, for a voice that is off. */
const ROOM = 3;
/** Half of the sound that a reading looks at, in seconds: it tells the pitch in its middle. */
const HALF_FRAME = 0.04;
const hzOf = (note: number) => 440 * 2 ** ((note - 69) / 12);

function WarmUps() {
  const measured = useRanges((s) => s.ranges[0]);
  const [id, setId] = useState(WARM_UPS[0]!.id);
  const [tempo, setTempo] = useState<Tempo>('normal');
  const [voice, setVoice] = useState<Voice>('middle');
  const [listen, setListen] = useState(true);
  const [step, setStep] = useState<'idle' | 'opening' | 'playing' | 'paused'>('idle');
  const [round, setRound] = useState(0);
  const [sung, setSung] = useState<{ target: number; cents: number } | null>(null);
  const [line, setLine] = useState('');
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');

  const warmUp = WARM_UPS.find((w) => w.id === id)!;
  const range = measured ?? USUAL[voice];
  const rounds = roundsIn(warmUp, range);
  const { notes, seconds } = timesOf(warmUp, tempo);
  const last = notes.at(-1)!;
  const sings = last.at + last.seconds;
  const top = spanOf(warmUp);
  const x = (at: number) => (at / sings) * 100;
  const y = (note: number) => Math.min(99, Math.max(1, 100 - ((note + ROOM) / (top + 2 * ROOM)) * 100));

  /** What is playing. `zero` is the context time at which the first round began, or would have. */
  const playing = useRef<{ zero: number; bus: GainNode; sounds: OscillatorNode[] } | null>(null);
  const close = useRef(() => {});
  const main = useRef<HTMLButtonElement>(null);
  const head = useRef<HTMLDivElement>(null);
  /** Whether the line of the voice goes on from the reading before. */
  const joined = useRef(false);

  const silence = () => {
    const p = playing.current;
    playing.current = null;
    if (!p) return;
    // A tone cut off at once would click.
    const { currentTime } = p.bus.context;
    p.bus.gain.setTargetAtTime(0, currentTime, 0.01);
    for (const s of p.sounds) s.stop(currentTime + 0.06);
  };
  const letGo = () => { close.current(); close.current = () => {}; };
  useEffect(() => () => { silence(); letGo(); }, []);

  /** Everything is handed to the audio clock at once, so a busy or hidden page can't make a note late. */
  const play = (from: number) => {
    const { ctx } = player;
    const bus = new GainNode(ctx);
    bus.connect(ctx.destination);
    // Some overtones, because the speakers of a phone don't play the first one of low notes.
    const wave = ctx.createPeriodicWave(new Float32Array(5), Float32Array.of(0, 1, 0.5, 0.3, 0.15));
    const zero = ctx.currentTime + 0.3 - from * seconds;
    const sounds = rounds.slice(from).flatMap((root, i) => notes.map((n) => playTone(bus, {
      hz: hzOf(root + n.note), toHz: hzOf(root + n.to), at: zero + (from + i) * seconds + n.at, seconds: n.seconds, level: 0.2, wave,
    })));
    playing.current = { zero, bus, sounds };
    // Not left to the frames: a hidden page has none, and would keep the microphone.
    sounds.at(-1)!.onended = () => { if (playing.current?.bus === bus) stop('Finished.'); };
    setRound(from);
    setLine('');
    joined.current = false;
    setStep('playing');
    setSaid('Playing.');
  };
  const stop = (text = 'Stopped.') => {
    silence();
    letGo();
    setStep('idle');
    setRound(0);
    setSung(null);
    setLine('');
    setSaid(text);
  };
  /** Another choice is another exercise. */
  const change = (set: () => void) => { if (step !== 'idle') stop(); set(); };

  // What the microphone and the frames call belongs to the newest drawing.
  const live = useRef({ hear: (_: Float32Array, _rate: number) => {}, play, step });
  live.current = {
    play,
    step,
    hear(frame, rate) {
      const p = playing.current;
      if (!p) return;
      const at = player.ctx.currentTime - recorder.latency - HALF_FRAME - p.zero - round * seconds;
      const target = noteAt(notes, at);
      const note = target === null ? null : sungNote(frame, rate);
      if (target === null || note === null) { joined.current = false; setSung(null); return; }
      const above = note - rounds[round]!;
      const cents = 100 * (above - target);
      // A little calmer than the readings, or nobody could read it.
      setSung((old) => ({ target: rounds[round]! + target, cents: old && Math.abs(old.cents - cents) < 100 ? old.cents * 0.7 + cents * 0.3 : cents }));
      setLine((old) => `${old}${joined.current ? 'L' : 'M'}${x(at).toFixed(1)} ${y(above).toFixed(1)}`);
      joined.current = true;
    },
  };
  useFrame(() => {
    const p = playing.current;
    if (!p) return;
    const at = player.ctx.currentTime - player.outputLatency - p.zero;
    const now = Math.min(rounds.length - 1, Math.max(0, Math.floor(at / seconds)));
    if (now !== round) { setRound(now); setLine(''); joined.current = false; }
    if (head.current) head.current.style.left = `${Math.min(100, Math.max(0, x(at - now * seconds)))}%`;
  });

  const start = () => {
    const why = hush();
    setError(why);
    if (why) return;
    const from = step === 'paused' ? round : 0;
    if (!listen) { play(from); return; }
    setStep('opening');
    setSaid('Waiting for the microphone.');
    close.current = listenToInput({
      every: 50,
      ready: () => live.current.play(from),
      hear: (frame, context) => live.current.hear(frame, context.sampleRate),
      failed(message) {
        letGo();
        setSung(null);
        setError(`${message} The warm-up only plays for now.`);
        if (live.current.step === 'opening') live.current.play(from);
      },
    });
  };
  const pause = () => { silence(); letGo(); setStep('paused'); setSung(null); setSaid('Paused. It goes on with the same round.'); };

  const root = rounds[round];
  return (
    <>
      <div className="voice-choices">
        <Select label="Warm-up" value={id} options={WARM_UPS.map((w) => ({ value: w.id, label: w.name }))} onChange={(v) => change(() => setId(v))} />
        <Select label="Tempo" value={tempo} options={(Object.keys(TEMPOS) as Tempo[]).map((t) => ({ value: t, label: TEMPO_NAMES[t] }))} onChange={(v) => change(() => setTempo(v))} />
        {!measured && <Select label="Your voice" value={voice} options={(Object.keys(USUAL) as Voice[]).map((v) => ({ value: v, label: `${VOICE_NAMES[v]} (${span(USUAL[v])})` }))} onChange={(v) => change(() => setVoice(v))} />}
      </div>
      <p>{warmUp.about} {measured && `Stays inside your range, ${span(measured)}.`}</p>
      <Switch label="Listen to my voice" checked={listen} onChange={(on) => change(() => setListen(on))} />
      {listen && <p className="dim">Use headphones, or the microphone hears the notes that are played.</p>}
      {rounds.length === 0 ? <p className="form-error" role="alert">This warm-up needs {top} semitones, and your range has {range.high - range.low}. Choose another one, or measure your range again.</p> : (
        <>
          <div className="voice-picture" role="img" aria-label="The notes of this round as bars, and your voice as a line">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {notes.map((n) => <line key={n.at} className="voice-bar" x1={x(n.at) + 0.4} x2={x(n.at + n.seconds) - 0.4} y1={y(n.note)} y2={y(n.to)} vectorEffect="non-scaling-stroke" />)}
              <path className="voice-line" d={line} vectorEffect="non-scaling-stroke" />
            </svg>
            {step !== 'idle' && <div ref={head} className="voice-head" />}
          </div>
          <div className="voice-row num">
            <span>Round {round + 1} of {rounds.length}, from {noteName(root!)}</span>
            {listen && <span className={sung ? isClose(sung.cents) ? 'voice-close' : 'voice-off' : 'dim'}>{sung ? `${noteName(Math.round(sung.target))}: ${centsWords(sung.cents)}` : 'Your voice: –'}</span>}
          </div>
        </>
      )}
      <p role="status" className={said ? undefined : 'sr-only'}>{said}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="voice-row">
        <Button ref={main} primary disabled={!rounds.length} onClick={step === 'playing' ? pause : step === 'opening' ? () => stop() : start}>{{ idle: 'Start', opening: 'Cancel', playing: 'Pause', paused: 'Go on' }[step]}</Button>
        {/* Pressing it turns it off, and the keyboard would be lost with it. */}
        <Button disabled={step === 'idle'} onClick={() => { stop(); main.current?.focus(); }}>Stop</Button>
      </div>
    </>
  );
}

function Breathing() {
  const [id, setId] = useState('box');
  const [sss, setSss] = useState(SSS[0]!);
  const [from, setFrom] = useState<number | null>(null);
  const [shown, setShown] = useState({ index: 0, left: 0 });
  // Asked again at every start, because it can be changed meanwhile.
  const [still, setStill] = useState(false);
  const circle = useRef<HTMLDivElement>(null);
  const patterns = breathing(sss);
  const { steps } = patterns.find((p) => p.id === id)!;
  const step = steps[shown.index]!;
  const word = id === 'sss' && step.word === 'Out' ? 'Out on "sss"' : step.word;

  useFrame(() => {
    if (from === null) return;
    const { index, left, full } = breathAt(steps, (performance.now() - from) / 1000);
    if (index !== shown.index || left !== shown.left) setShown({ index, left });
    if (circle.current) circle.current.style.transform = `scale(${(0.3 + 0.7 * full).toFixed(3)})`;
  });
  const start = () => {
    setStill(!!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    setShown({ index: 0, left: steps[0]!.seconds });
    setFrom(performance.now());
  };
  const change = (set: () => void) => { setFrom(null); setShown({ index: 0, left: 0 }); set(); };

  return (
    <>
      <div className="voice-choices">
        <Select label="Pattern" value={id} options={patterns.map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => change(() => setId(v))} />
        {id === 'sss' && <Select label={'Length of the "sss"'} value={`${sss}`} options={SSS.map((s) => ({ value: `${s}`, label: `${s} seconds` }))} onChange={(v) => change(() => setSss(Number(v)))} />}
      </div>
      <p>Breathe low into your belly, with loose shoulders. Stop if you feel dizzy.</p>
      {from !== null && (
        <div className="voice-breath num">
          {!still && <div className="voice-circle" aria-hidden="true"><div ref={circle} /></div>}
          <div aria-hidden="true"><b>{word}</b> <span className={still ? 'voice-count' : undefined}>{shown.left}</span></div>
        </div>
      )}
      {/* Once for each part, and not every second. */}
      <p className="sr-only" role="status">{from === null ? '' : `${word}, ${step.seconds} seconds`}</p>
      <div className="voice-row"><Button primary onClick={from === null ? start : () => change(() => {})}>{from === null ? 'Start' : 'Stop'}</Button></div>
    </>
  );
}
