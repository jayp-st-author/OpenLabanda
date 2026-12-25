/**
 * The one step that takes nearly all the time, as WebAssembly: many numbers at once, which JavaScript can't do. Written
 * out here instruction by instruction, so that building the app needs no other tool.
 */
const get = (i: number) => [0x20, i], set = (i: number) => [0x21, i];
const add = 0x6a, sub = 0x6b, less = 0x49, end = 0x0b;
const number = (n: number) => [0x41, n], again = (loop: number) => [0x0d, loop], loop = [0x03, 0x40];
/** Four numbers at an address; one number four times; and back into memory. */
const four = [0xfd, 0x00, 4, 0], same = [0xfd, 0x09, 2, 0], store = (at: number) => [0xfd, 0x0b, 4, at];
const plus = [0xfd, 0xe4, 1], times = [0xfd, 0xe6, 1];

const [X, FILTERS, OUT, STEP, STEP2, STEP3, RUN, SKIP, ROWS, STOP, WEIGHTS, SUM] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
/** Adds what four filters make of the sound at one of four places. */
const place = (n: number, further: number[]) => [...get(SUM + n), ...get(WEIGHTS), ...get(X), ...further, ...same, ...times, ...plus, ...set(SUM + n)];
const code = [
  2, 1, 0x7f, 5, 0x7b, // Besides what it is given: one address and five times four numbers.
  ...loop,
  ...get(X), ...get(RUN), add, ...set(STOP),
  ...loop,
  ...get(FILTERS), ...four, ...set(WEIGHTS),
  ...place(0, []), ...place(1, [...get(STEP), add]), ...place(2, [...get(STEP2), add]), ...place(3, [...get(STEP3), add]),
  ...get(FILTERS), ...number(16), add, ...set(FILTERS),
  ...get(X), ...number(4), add, ...set(X),
  ...get(X), ...get(STOP), less, ...again(0),
  end,
  ...get(X), ...get(SKIP), add, ...set(X),
  ...get(ROWS), ...number(1), sub, ...set(ROWS),
  ...get(ROWS), ...again(0),
  end,
  ...[0, 1, 2, 3].flatMap((n) => [...get(OUT), ...get(SUM + n), ...store(16 * n)]),
  end,
];
/** Lengths above 127 take two bytes. */
const sized = (bytes: number[]) => [(bytes.length & 127) | 128, bytes.length >> 7, ...bytes];
const PAGES = 64;
const MODULE = [
  0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
  1, 13, 1, 0x60, 9, ...Array<number>(9).fill(0x7f), 0, // One function that is given nine whole numbers.
  3, 2, 1, 0,
  5, 4, 1, 0, 0x80 | (PAGES & 127), PAGES >> 7,
  7, 9, 2, 1, 0x6d, 2, 0, 1, 0x66, 0, 0, // They are called m and f outside.
  10, ...sized([1, ...sized(code)]),
];

/** All addresses and lengths are in bytes. `rows` times: `run` along the sound and the filters, then `skip` in the sound only. */
export type Multiply = (x: number, filters: number, out: number, step: number, step2: number, step3: number, run: number, skip: number, rows: number) => void;

export function multiplier(): { memory: Float32Array; multiply: Multiply } {
  const { m, f } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(MODULE))).exports;
  return { memory: new Float32Array((m as WebAssembly.Memory).buffer), multiply: f as Multiply };
}
