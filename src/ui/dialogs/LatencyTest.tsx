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
  /** `before` is what the corrections were, to go back to. */
  | { step: 'done'; found: Measured; before: ReturnType<typeof useInput.getState>['calibration'] };

const LABEL = { idle: 'Test', ready: 'Play the clicks', playing: 'Stop', failed: 'Test again', done: 'Test again' };

export function LatencyTest({ trackId }: { trackId: Id }) {
  const [state, setState] = useState<State>({ step: 'idle' });
  const work = useRef<AbortController | null>(null);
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
  return (
    <div className="hear">
      {/* One button all the way through, so the keyboard stays where it is. */}
      <Button onClick={press}>{LABEL[state.step]}</Button>
      <div role="status">
        {state.step === 'ready' && <p>Hold the microphone near the speaker, or one side of your headphones. You will hear eight clicks.</p>}
        {state.step === 'playing' && <p>Listening for the clicks. Keep still for seven seconds.</p>}
        {state.step === 'done' && (
          <p className="form-ok num">
            Recordings will be moved {ms(state.found.total)} earlier. Your equipment reports {ms(state.found.reported)}, and the correction makes up the difference.
          </p>
        )}
      </div>
      {state.step === 'failed' && <p className="form-error" role="alert">{state.error} The correction stays as it was.</p>}
      {state.step === 'done' && (
        <Button onClick={() => { void setInput({ calibration: state.before }); setState({ step: 'idle' }); }}>
          Go back to {ms(correctionOf(deviceId, { ...useInput.getState(), calibration: state.before }))}
        </Button>
      )}
    </div>
  );
}
