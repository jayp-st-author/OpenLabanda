/** Plays clicks, records them the way a song is recorded and works out the correction that puts recordings in their place. */
import type { Id } from '../model/types.ts';
import { clickRow, findDelay } from '../engine/latency.ts';
import { borrowInput, closeInputs, correctionKey, inputOf, setInput, useInput } from './inputs.ts';
import { player, transport } from './session.ts';

/** Seconds until the first click, for the row to be ready and nobody's own sound to be left. */
const LEAD = 0.3;
/** Seconds to wait for clicks beyond their time, because a sound output that was unplugged never plays them to the end. */
const PATIENCE = 3;

const WHY = {
  quiet: 'The clicks didn\'t reach the microphone. Turn the volume up, hold the microphone nearer and test again. If your headset or another app removes echo or noise, turn that off, because it removes the clicks as well.',
  noise: 'There was too much other sound to make out the clicks. Turn the volume up or wait until it is quieter, then test again.',
  spread: 'The clicks came back at different times, so no number would be right. Keep the microphone still, close other audio apps and test again. Bluetooth often does this; a cable helps.',
};

/** In seconds: how much earlier recordings are moved now, and the part of it that the equipment reports by itself. */
export interface Measured { total: number; reported: number }

export async function testLatency(trackId: Id, signal: AbortSignal): Promise<Measured> {
  const { ctx } = player;
  transport.stop();
  await player.unlock();
  const { deviceId } = inputOf(trackId);
  const measured = await borrowInput(trackId, async (r, channels): Promise<Measured> => {
    signal.throwIfAborted();
    const row = clickRow(ctx.sampleRate);
    const buffer = ctx.createBuffer(1, row.length, ctx.sampleRate);
    buffer.copyToChannel(row, 0);
    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(ctx.destination);
    r.start(undefined, channels);
    // On a whole sample, so that the clicks go out as they are.
    const at = Math.ceil((ctx.currentTime + LEAD) * ctx.sampleRate) / ctx.sampleRate;
    try {
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        r.onLost = () => { closeInputs(); reject(new Error('The microphone was disconnected. Plug it in and test again.')); };
        source.onended = () => resolve();
        setTimeout(resolve, (LEAD + buffer.duration + PATIENCE) * 1000);
        source.start(at);
      });
    } finally {
      source.disconnect();
    }
    // Of the same moment as the delay that a recording is moved by.
    const { reported } = r;
    const { audio, startedAt } = await r.stop();
    const heard = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) audio.getChannelData(c).forEach((v, i) => { heard[i]! += v / audio.numberOfChannels; });
    const found = findDelay(heard, ctx.sampleRate, Math.round((at - startedAt) * ctx.sampleRate));
    if ('problem' in found) throw new Error(WHY[found.problem]);
    return { total: found.delay, reported };
  });
  signal.throwIfAborted();
  await setInput({ calibration: { ...useInput.getState().calibration, [correctionKey(deviceId)]: measured.total - measured.reported } });
  return measured;
}
