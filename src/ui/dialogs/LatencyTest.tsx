/** Measures how late recordings come in, and sets their correction by it. */
import { useEffect, useRef, useState } from 'react';
import type { Id } from '../../model/types.ts';
import { Button } from '../controls.tsx';
import { correctionOf, inputOf, setInput, useInput } from '../inputs.ts';
import { type Measured, testLatency } from '../latency-test.ts';
import { messageOf } from '../toast.ts';

const ms = (seconds: number) => `${Math.round(seconds * 1000)} ms`;

type State =
  | { step: 'idle' | 'ready' | 'playing' }
  | { step: 'failed'; error: string }
  /** `now` is the correction that is back. */
  | { step: 'undone'; now: number }
  /** `before` is what the corrections were, to go back to. */
  | { step: 'done'; found: Measured; before: ReturnType<typeof useInput.getState>['calibration'] };

const LABEL = { idle: 'Test', ready: 'Play the clicks', playing: 'Stop', failed: 'Test again', undone: 'Test', done: 'Test again' };

export function LatencyTest({ trackId }: { trackId: Id }) {
  const [state, setState] = useState<State>({ step: 'idle' });
  const work = useRef<AbortController | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => () => work.current?.abort(), []);
  const play = async () => {
    const mine = work.current = new AbortController();
    const before = useInput.getState().calibration;
    setState({ step: 'playing' });
    try {
      const found = await testLatency(trackId, mine.signal);
      setState({ step: 'done', found, before });
    } catch (e) {
      setState(mine.signal.aborted ? { step: 'idle' } : { step: 'failed', error: messageOf(e) });
    }
  };
  const press = () => {
    if (state.step === 'playing') work.current!.abort();
    else if (state.step === 'ready') void play();
    else setState({ step: 'ready' });
  };
  const { deviceId } = inputOf(trackId);
  const old = state.step === 'done' ? correctionOf(deviceId, { ...useInput.getState(), calibration: state.before }) : 0;
  const undo = () => {
    if (state.step !== 'done') return;
    void setInput({ calibration: state.before });
    setState({ step: 'undone', now: old });
    // The button that was pressed goes away.
    button.current?.focus();
  };
  return (
    <div className="hear">
      {/* One button all the way through, so the keyboard stays where it is. */}
      <Button ref={button} onClick={press}>{LABEL[state.step]}</Button>
      <div role="status">
        {state.step === 'ready' && (
          <>
            <p>Hold the microphone near the speaker, or one side of your headphones. You will hear eight clicks.</p>
            <p>An instrument can't hear them. If you only have one plugged in, connect a microphone to the same input device, or a cable from an output to the input, and choose its channel above. The correction then holds for the whole device.</p>
          </>
        )}
        {state.step === 'playing' && <p>Listening for the clicks. Keep still for seven seconds.</p>}
        {state.step === 'undone' && <p className="num">The correction is back to {ms(state.now)}.</p>}
        {state.step === 'done' && (
          <p className="form-ok num">
            Recordings will be moved {ms(state.found.total)} earlier. Your equipment reports {ms(state.found.reported)}, and the correction makes up the difference.
          </p>
        )}
      </div>
      {state.step === 'failed' && <p className="form-error" role="alert">{state.error} The correction stays as it was.</p>}
      {state.step === 'done' && (
        <Button onClick={undo}>Undo the test (correction back to {ms(old)})</Button>
      )}
    </div>
  );
}
