/** A chromatic tuner on the same input as recording, without starting a take. */
import { useEffect, useState } from 'react';
import { detectPitch, nearestNote } from '../../analysis/index.ts';
import { Button, Dialog } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { closeUnlessArmed, openInput, recorder } from '../recording.ts';
import { onFrame } from '../session.ts';
import { messageOf } from '../toast.ts';
import { holdMicrophone } from '../wake.ts';
import { useDockTrack } from './shared.tsx';

interface Reading { name: string; cents: number }

/** At ten readings per second, ignore brief gaps and require a second frame for a change of note. */
export function tunerReading(rate: number) {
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
    const { name, cents } = nearestNote(pitch.hz);
    if (name !== last?.name && name !== pending) { pending = name; return last; }
    pending = '';
    const value = Math.round(last?.name === name ? (last.cents + cents) / 2 : cents) || 0;
    if (last?.name !== name || last.cents !== value) last = { name, cents: value };
    return last;
  };
}

export function TunerButton() {
  const track = useDockTrack();
  return track?.kind === 'audio'
    ? <Button className="dock-tuner-button" aria-haspopup="dialog" onClick={() => showDialog(<Tuner />)}>Tuner</Button>
    : null;
}

function Tuner() {
  const [reading, setReading] = useState<Reading | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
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
      const read = tunerReading(rate);
      let next = 0;
      const off = onFrame((now) => {
        if (now < next) return;
        next = now + 100;
        if (!recorder.isOpen) { setError('The input was disconnected.'); off(); return; }
        analyser.getFloatTimeDomainData(frame);
        setReading(read(frame));
      });
      stop = () => {
        off();
        if (recorder.input === source) source.disconnect(analyser);
      };
    };
    void listen().catch((e) => { if (!closed) setError(messageOf(e)); });
    return () => {
      closed = true;
      stop();
      if (opened && !recorder.recording) closeUnlessArmed();
      holdMicrophone(false);
    };
  }, []);

  const cents = reading?.cents ?? 0;
  const tuned = Math.abs(cents) <= 3;
  return (
    <Dialog title="Tuner" onClose={closeDialog}>
      {error ? <p role="alert">{error}</p> : (
        <div className="dock-tuner num" role="status" aria-atomic="true">
          <strong>{reading?.name ?? '–'}</strong>
          <div className="dock-tuner-scale" aria-hidden="true">
            {reading && <i style={{ left: `${50 + cents}%`, background: tuned ? 'var(--ok)' : 'var(--lamp)' }} />}
          </div>
          {reading
            ? <span>{cents > 0 ? '+' : ''}{cents} {Math.abs(cents) === 1 ? 'cent' : 'cents'} · {tuned ? 'In tune' : cents < 0 ? 'Flat · Tune up' : 'Sharp · Tune down'}</span>
            : <span>Play one string at a time.</span>}
        </div>
      )}
      <div className="ctl-dialog-actions"><Button onClick={closeDialog}>Done</Button></div>
    </Dialog>
  );
}
