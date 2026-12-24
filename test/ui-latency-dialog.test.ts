/** What the latency test says and where the keyboard goes, without playing anything. */
import { afterEach, expect, it, vi } from 'vitest';
import { closeAll, fire, focused, settle, show } from './dock-kit.ts';

vi.mock('../src/ui/latency-test.ts', () => ({
  testLatency: async () => {
    const { setInput } = await import('../src/ui/inputs.ts');
    await setInput({ calibration: { '': 0.113 } });
    return { total: 0.143, reported: 0.03 };
  },
}));
const { LatencyTest } = await import('../src/ui/dialogs/LatencyTest.tsx');
const { useInput } = await import('../src/ui/inputs.ts');
afterEach(closeAll);

it('undoing the test says so and hands the keyboard back to its button', async () => {
  const test = show(LatencyTest, { trackId: 'a' });
  const [status] = test.all('[role=status]');
  fire(test.get('Test'), 'onClick');
  expect(test.text()).toContain('a cable from an output to the input');
  fire(test.get('Play the clicks'), 'onClick');
  await expect.poll(async () => { await settle(); return test.text(); }).toContain('Recordings will be moved 143 ms earlier.');
  const undo = test.get(/^Undo the test \(correction back to 0 ms\)$/);
  undo.focus();
  fire(undo, 'onClick');
  expect(useInput.getState().calibration).toEqual({});
  expect(test.find(/^Undo/)).toBeUndefined();
  expect(focused.el).toBe(test.get('Test'));
  expect(test.all('[role=status]')).toEqual([status]);
  expect(test.text()).toContain('The correction is back to 0 ms.');
});
