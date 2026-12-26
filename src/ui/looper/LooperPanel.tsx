/** The Looper: a pack of loops on pads that start and stop in time, eight more for one's own choice, and recording what is played. */
import { type CSSProperties, type DragEvent, type KeyboardEvent, useEffect, useRef } from 'react';
import { NOTHING } from '../../engine/looper-effects.ts';
import type { PadState, StartOn } from '../../engine/looper.ts';
import { TRACK_COLORS } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { packs } from '../../sounds/catalogue.ts';
import { KINDS } from '../../sounds/types.ts';
import { run } from '../actions.ts';
import { Button, Fader, IconButton, Select, Switch } from '../controls.tsx';
import { formatPercent } from '../format.ts';
import { Icon, type IconName } from '../icons.tsx';
import { isTyping } from '../keys.ts';
import { startIfAllowed } from '../midi-input.ts';
import { droppedFiles } from '../files.ts';
import { onFrame, useView } from '../session.ts';
import { showSounds } from '../sounds/state.ts';
import { Effects } from './Effects.tsx';
import { choosePack, emptyPad, filesToPads, HALF, hands, leave, letGo, type Pad, pressPad, progressOf, type RecordState, recordOrStop, stopAll, useHeld, useLocks, usePads } from './play.ts';
import { closeLooper, setLooper, useLooper } from './state.ts';
import './looper.css';

/** By their place on the keyboard: one row for each half. */
const KEYS = [...'12345678', ...'QWERTYUI'];
const CODES = KEYS.map((k) => (/\d/.test(k) ? `Digit${k}` : `Key${k}`));
const START_ON: { value: StartOn; label: string }[] = [{ value: 'bar', label: 'Next bar' }, { value: 'beat', label: 'Next beat' }, { value: 'now', label: 'At once' }];
const STATES: Record<PadState, { word: string; icon: IconName }> = {
  silent: { word: '', icon: 'play' }, waiting: { word: 'Waiting', icon: 'history' }, playing: { word: 'Playing', icon: 'loop' }, stopping: { word: 'Stopping', icon: 'stop' },
};
const RECORDING: Record<RecordState, string> = {
  off: '', 'first pad': 'Recording begins with the first pad.', waiting: 'Recording begins at the next bar.', recording: 'Recording what you play.',
  stopping: 'Recording ends here and goes into the song.',
};
const packOptions = packs.map((p) => ({ value: p.id, label: `${p.name}, ${p.genre}` }));

/** `back` gives the focus to the panel. */
function LoopPad({ pad, index, back }: { pad: Pad; index: number; back(): void }) {
  const state = usePads((s) => s.states[pad.id] ?? 'silent');
  const bar = useRef<HTMLSpanElement>(null);
  const { name, kind } = pad.sound, { word, icon } = STATES[state];
  const own = index >= HALF, sounds = state !== 'silent';
  useEffect(() => {
    if (!sounds) return;
    return onFrame(() => { if (bar.current) bar.current.style.transform = `scaleX(${progressOf(pad.id) ?? 0})`; });
  }, [pad.id, sounds]);
  const color = kind ? TRACK_COLORS[KINDS.indexOf(kind) % TRACK_COLORS.length] : 'var(--dim)';
  return (
    <div className={`looper-pad ${state}`} style={{ '--kind': color } as CSSProperties} {...(own && { 'data-loop-pad': index })}>
      <button
        type="button" aria-pressed={sounds} aria-label={`Pad ${index + 1}, ${name}, ${kind ?? 'Recording'}${word && `, ${word.toLowerCase()}`}`}
        onClick={() => run(pressPad(index))}
      >
        <span className="looper-top"><kbd>{KEYS[index]}</kbd><span className="looper-state"><Icon name={icon} size={14} />{word}</span></span>
        <b>{name}</b>
        <small>{kind ?? 'Recording'}</small>
        {sounds && <span className="looper-round"><span ref={bar} /></span>}
      </button>
      {own && <IconButton small icon="close" label={`Take ${name} off pad ${index + 1}`} onClick={() => { emptyPad(index); back(); }} />}
    </div>
  );
}

/** The lower pad that files from the computer are over. Sounds from the panel are handled in sounds/drag.ts. */
const padUnder = (e: DragEvent): HTMLElement | null => (
  e.dataTransfer.types.includes('Files') && e.target instanceof Element ? e.target.closest<HTMLElement>('[data-loop-pad]') : null
);

export default function LooperPanel() {
  const { packId, pads, recording, bpm } = usePads();
  const { startOn, alone, volume, effects } = useLooper();
  const phone = useView((s) => s.size === 'phone'), effectsOpen = effects ?? !phone;
  const meter = useStudio((s) => s.project.timeSignature.join('/'));
  const box = useRef<HTMLElement>(null);
  const back = () => box.current?.focus();

  useEffect(() => {
    back();
    run(startIfAllowed());
    return () => { hands.here = false; leave(); };
  }, []);

  const record = () => {
    recordOrStop();
    // Its button can't be pressed for a moment, and would take the focus with it.
    if (usePads.getState().recording === 'stopping') back();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // An open list has used the key for itself.
    if (e.key === 'Escape' && !e.defaultPrevented && (useHeld.getState() !== NOTHING || Object.values(useLocks.getState()).some(Boolean))) {
      e.preventDefault();
      e.stopPropagation();
      letGo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isTyping(e.target)) return;
    const index = CODES.indexOf(e.code);
    if (index < 0) return;
    // Not a shortcut, and not a note of the letter keys either.
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) run(pressPad(index));
  };
  return (
    <section
      ref={box} tabIndex={-1} className="looper" aria-label="Looper" onKeyDown={onKeyDown}
      onFocus={() => { hands.here = true; }} onBlur={() => { hands.here = false; }}
      // The studio takes the focus from every button that is clicked (see keepFocus in App.tsx). Here the keys are for the pads.
      onClick={() => { if (!document.activeElement || document.activeElement === document.body) back(); }}
    >
      <header>
        <h3>Looper</h3>
        <Select hideLabel label="Pack" value={packId} options={packOptions} onChange={choosePack} onDone={back} />
        <Button icon={recording === 'off' ? 'record' : 'stop'} className={recording === 'off' ? '' : 'looper-recording'} disabled={recording === 'stopping'} onClick={record}>
          {recording === 'off' ? 'Record' : 'Stop recording'}
        </Button>
        <Button onClick={stopAll}>Stop all</Button>
        <Fader label="Volume of the Looper" value={volume} min={0} max={1} defaultValue={1} format={formatPercent} onChange={(v) => setLooper({ volume: v })} />
        <Button className="looper-fold" aria-expanded={effectsOpen} onClick={() => setLooper({ effects: !effectsOpen })}>Effects</Button>
        <IconButton icon="close" label="Close the Looper" onClick={closeLooper} />
      </header>
      <p className="looper-says" role="status">{[RECORDING[recording], bpm && `Playing at ${bpm} bpm, like the first loop.`].filter(Boolean).join(' ')}</p>
      <div className="looper-body">
        {effectsOpen && <Effects />}
        <div className="looper-pads" role="group" aria-label="Loops of the pack">
          {pads.slice(0, HALF).map((pad, i) => pad && <LoopPad key={pad.id} pad={pad} index={i} back={back} />)}
        </div>
        <div
          className="looper-pads" role="group" aria-label="Your own choice"
          // The window sees these too, and leaves them alone because they are handled.
          onDragOver={(e) => { const pad = padUnder(e); if (pad) { e.preventDefault(); pad.classList.add('over'); } }}
          onDragLeave={(e) => padUnder(e)?.classList.remove('over')}
          onDrop={(e) => {
            const pad = padUnder(e);
            if (!pad) return;
            e.preventDefault();
            pad.classList.remove('over');
            const index = Number(pad.dataset.loopPad);
            run(droppedFiles(e.dataTransfer).then((files) => filesToPads(files, index)));
          }}
        >
          {pads.slice(HALF).map((pad, i) => (pad ? <LoopPad key={pad.id} pad={pad} index={HALF + i} back={back} /> : (
            <div key={i} className="looper-pad empty" data-loop-pad={HALF + i}>
              <button type="button" aria-label={`Pad ${HALF + i + 1}, empty. Choose a sound`} onClick={showSounds}><Icon name="plus" size={14} />Empty</button>
            </div>
          )))}
        </div>
        <div className="looper-settings">
          <Select label="Start on" value={startOn} options={START_ON} onChange={(v) => setLooper({ startOn: v })} onDone={back} />
          <Switch label="One drums loop and one bass loop at a time" checked={alone} onChange={(on) => setLooper({ alone: on })} />
          {meter !== '4/4' && <p>This song is in {meter}. The loops are in 4/4, so their bars don't line up with it.</p>}
          <p className="dim">Drag loops and recordings from Sounds, or sound files from your computer, onto the lower pads. The keys 1 to 8 and Q to I play the pads.</p>
        </div>
      </div>
    </section>
  );
}
