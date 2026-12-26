/**
 * FLAC, the lossless format of RFC 9639: whole numbers of 16 or 24 bits, one or two sides, a block at a time.
 * Sums are done in doubles, which are exact up to 53 bits, so 24-bit sound needs no way of its own. Nothing asks `Math`
 * for a cosine or a logarithm: browsers differ in their last digits, and the same sound has to become the same bytes everywhere.
 */

export interface Form { sides: 1 | 2; bits: 16 | 24; sampleRate: number }

/** Frames in a block. Only the last may have fewer. */
export const BLOCK = 4096;
/** The highest sample rate that fits in the head. */
export const FASTEST = (1 << 20) - 1;
/** Values a prediction looks back on. */
const ORDER = 12;
/** Finest division of a block for the Rice codes: 2 to this power. */
const FINEST = 6;
/** Predictions that miss by more aren't used, so that everything fits in 32 bits. */
const FAR = 2 ** 30;

const table = (bits: 8 | 16, poly: number): Uint16Array => Uint16Array.from({ length: 256 }, (_, i) => {
  let c = i << (bits - 8);
  for (let k = 0; k < 8; k++) c = c >> (bits - 1) & 1 ? (c << 1) ^ poly : c << 1;
  return c & (2 ** bits - 1);
});
const [CRC8, CRC16] = [table(8, 0x07), table(16, 0x8005)];

/** What a stream begins with. The checksum of the sound is left out, as the format allows. */
export function flacHead({ sides, bits, sampleRate }: Form, frames: number): Uint8Array<ArrayBuffer> {
  const head = new DataView(new ArrayBuffer(42));
  head.setUint32(0, 0x664c6143);
  // The only block of its kind, and the last: 34 bytes.
  head.setUint32(4, 0x80000022);
  head.setUint16(8, BLOCK);
  head.setUint16(10, BLOCK);
  head.setUint32(18, sampleRate * 4096 + (sides - 1) * 512 + (bits - 1) * 16 + Math.floor(frames / 2 ** 32));
  head.setUint32(22, frames % 2 ** 32);
  return new Uint8Array(head.buffer);
}

// --- Writing --------------------------------------------------------------------------------------

/** The natural logarithm, close enough to compare sizes with. */
const split = new DataView(new ArrayBuffer(8));
function ln(x: number): number {
  split.setFloat64(0, x);
  const high = split.getUint32(0);
  split.setUint32(0, high & 0xfffff | 0x3ff00000);
  const m = split.getFloat64(0);
  const [t, whole] = [(m - 1) / (m + 1), (high >>> 20) - 1023];
  const s = t * t;
  return whole * Math.LN2 + 2 * t * (1 + s * (1 / 3 + s * (1 / 5 + s / 7)));
}

/** How one side of a block is written, and in how many bits. */
interface Plan {
  kind: 'constant' | 'verbatim' | 'fixed' | 'lpc';
  size: number;
  order: number;
  /** Bits to move the sum of an LPC prediction to the right. */
  shift: number;
  left: Int32Array;
  /** The Rice codes: 2 to this power of them. */
  division: number;
  rice: Uint8Array;
}

/** Room for looking at one side of a block. */
function createSide(precision: number) {
  const x = new Float64Array(BLOCK);
  const windowed = new Float64Array(BLOCK);
  const lags = new Float64Array(ORDER + 1);
  const factors = new Float64Array(ORDER);
  const sets = Array.from({ length: ORDER + 1 }, () => new Float64Array(ORDER));
  const errors = new Float64Array(ORDER + 1);
  const coefs = new Float64Array(ORDER);
  const sums = new Float64Array(2 << FINEST);
  const trial = new Uint8Array(1 << FINEST);
  const spare = (): Plan => ({ kind: 'verbatim', size: 0, order: 0, shift: 0, left: new Int32Array(BLOCK), division: 0, rice: new Uint8Array(1 << FINEST) });
  let [best, other] = [spare(), spare()];
  let wasted = 0;

  /** The cheapest Rice codes for what a prediction left over, in bits. */
  function divide(plan: Plan, n: number): number {
    const { left, order } = plan;
    let finest = 0;
    while (finest < FINEST && !(n >> finest & 1) && n >> (finest + 1) > order) finest++;
    const length = n >> finest;
    for (let p = 0, i = order; p < 1 << finest; p++) {
      let sum = 0;
      for (const end = (p + 1) * length; i < end; i++) { const v = left[i]!; sum += (v << 1 ^ v >> 31) >>> 0; }
      sums[p] = sum;
    }
    let least = Infinity;
    for (let division = finest; division >= 0; division--) {
      const parts = 1 << division;
      let size = 6;
      for (let p = 0; p < parts; p++) {
        const count = (n >> division) - (p ? 0 : order);
        const sum = sums[p]!;
        // The parameter that fits the mean, or the one after it.
        let k = Math.max(0, 30 - Math.clz32(Math.min(sum / count, FAR) + 1));
        const bits = (k: number) => count * (k + 1) + Math.max(0, sum - count * ((1 << k) - 1) / 2) / (1 << k);
        const [now, next] = [bits(k), bits(k + 1)];
        if (next < now) k++;
        trial[p] = k;
        size += 5 + Math.min(now, next);
      }
      if (size < least) {
        least = size;
        plan.division = division;
        plan.rice.set(trial.subarray(0, parts));
      }
      for (let p = 0; p < parts >> 1; p++) sums[p] = sums[2 * p]! + sums[2 * p + 1]!;
    }
    return least;
  }

  /** Predict each value by continuing the line, or curve, of the last ones. */
  function fixed(plan: Plan, n: number): void {
    // How far each order is off. Single variables, because this looks at every value.
    let a = 0, b = 0, c = 0, d = 0, off0 = 0, off1 = 0, off2 = 0, off3 = 0, off4 = 0;
    for (let i = 0; i < n; i++) {
      const e0 = x[i]!, e1 = e0 - a, e2 = e1 - b, e3 = e2 - c, e4 = e3 - d;
      a = e0; b = e1; c = e2; d = e3;
      if (i < 4) continue;
      off0 += Math.abs(e0); off1 += Math.abs(e1); off2 += Math.abs(e2); off3 += Math.abs(e3); off4 += Math.abs(e4);
    }
    const off = [off0, off1, off2, off3, off4];
    const order = n > 4 ? off.indexOf(Math.min(...off)) : 0;
    plan.kind = 'fixed';
    plan.order = order;
    const { left } = plan;
    if (order === 0) for (let i = 0; i < n; i++) left[i] = x[i]!;
    else if (order === 1) for (let i = 1; i < n; i++) left[i] = x[i]! - x[i - 1]!;
    else if (order === 2) for (let i = 2; i < n; i++) left[i] = x[i]! - 2 * x[i - 1]! + x[i - 2]!;
    else if (order === 3) for (let i = 3; i < n; i++) left[i] = x[i]! - 3 * x[i - 1]! + 3 * x[i - 2]! - x[i - 3]!;
    else for (let i = 4; i < n; i++) left[i] = x[i]! - 4 * x[i - 1]! + 6 * x[i - 2]! - 4 * x[i - 3]! + x[i - 4]!;
  }

  /** Predict each value from what the block is like (Levinson and Durbin). False when that can't work here. */
  function predict(plan: Plan, n: number, bits: number): boolean {
    const most = Math.min(ORDER, n - 1);
    // Fading at both ends keeps the edges of the block from sounding like something.
    const fade = n >> 2;
    windowed.set(x);
    for (let i = 0; i < fade; i++) {
      const t = (i + 0.5) / fade;
      const w = t * t * (3 - 2 * t);
      windowed[i]! *= w;
      windowed[n - 1 - i]! *= w;
    }
    for (let lag = 0; lag <= most; lag++) {
      // Four sums side by side are faster than one after the other.
      let a = 0, b = 0, c = 0, d = 0, i = lag;
      for (; i + 3 < n; i += 4) {
        a += windowed[i]! * windowed[i - lag]!;
        b += windowed[i + 1]! * windowed[i + 1 - lag]!;
        c += windowed[i + 2]! * windowed[i + 2 - lag]!;
        d += windowed[i + 3]! * windowed[i + 3 - lag]!;
      }
      for (; i < n; i++) a += windowed[i]! * windowed[i - lag]!;
      lags[lag] = a + b + c + d;
    }
    let error = lags[0]!;
    if (!(error > 0)) return false;
    let order = 0;
    let least = Infinity;
    for (let m = 1; m <= most; m++) {
      let r = lags[m]!;
      for (let j = 1; j < m; j++) r -= factors[j - 1]! * lags[m - j]!;
      r /= error;
      const before = sets[m - 1]!;
      factors[m - 1] = r;
      for (let j = 1; j < m; j++) factors[j - 1] = before[j - 1]! - r * before[m - 1 - j]!;
      sets[m]!.set(factors);
      error *= 1 - r * r;
      errors[m] = error;
      if (!(error > 0)) error = errors[m] = lags[0]! * 1e-15;
      // The bits that so large an error takes, and the numbers of this order.
      const size = Math.max(0, ln(error / n) / (2 * Math.LN2)) * (n - m) + m * (bits + precision);
      if (size < least) { least = size; order = m; }
      if (error <= lags[0]! * 1e-15) break;
    }
    const wanted = sets[order]!;
    let largest = 0;
    for (let j = 0; j < order; j++) largest = Math.max(largest, Math.abs(wanted[j]!));
    const top = (1 << (precision - 1)) - 1;
    let shift = 15;
    while (shift && largest * (1 << shift) > top) shift--;
    if (!(largest * (1 << shift) <= top)) return false;
    let rest = 0;
    for (let j = 0; j < order; j++) {
      // What rounding takes from one number, the next one gets.
      const exact = wanted[j]! * (1 << shift) + rest;
      coefs[j] = Math.max(-top, Math.min(top, Math.round(exact)));
      rest = exact - coefs[j]!;
    }
    plan.kind = 'lpc';
    plan.order = order;
    plan.shift = shift;
    const { left } = plan;
    const scale = 1 / (1 << shift);
    let far = 0;
    for (let i = order; i < ORDER; i++) {
      let sum = 0;
      for (let j = 0; j < order; j++) sum += coefs[j]! * x[i - 1 - j]!;
      const v = x[i]! - Math.floor(sum * scale);
      left[i] = v;
      far = Math.max(far, Math.abs(v));
    }
    // All twelve written out, those beyond the order being 0: several times as fast as a loop in the loop.
    coefs.fill(0, order);
    const [c0, c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11] = coefs as unknown as number[] & { length: 12 };
    for (let i = ORDER; i < n; i++) {
      const sum = (c0! * x[i - 1]! + c1! * x[i - 2]! + c2! * x[i - 3]!) + (c3! * x[i - 4]! + c4! * x[i - 5]! + c5! * x[i - 6]!)
        + ((c6! * x[i - 7]! + c7! * x[i - 8]! + c8! * x[i - 9]!) + (c9! * x[i - 10]! + c10! * x[i - 11]! + c11! * x[i - 12]!));
      const v = x[i]! - Math.floor(sum * scale);
      left[i] = v;
      if (v > far) far = v; else if (-v > far) far = -v;
    }
    return far < FAR;
  }

  return {
    x,
    coefs,
    get wasted() { return wasted; },
    get plan() { return best; },
    /** Find the best way to write the first `n` values of `x`, which have so many bits, and tell its size. */
    look(n: number, bits: number): number {
      let all = 0;
      let same = true;
      const first = x[0]!;
      for (let i = 0; i < n; i++) { const v = x[i]!; all |= v; if (v !== first) same = false; }
      wasted = 0;
      best.order = 0;
      if (same) {
        best.kind = 'constant';
        return best.size = 8 + bits;
      }
      // Zeros at the end of every value needn't be written.
      wasted = 31 - Math.clz32(all & -all);
      if (wasted) for (let i = 0; i < n; i++) x[i]! /= 1 << wasted;
      const real = bits - wasted;
      best.kind = 'verbatim';
      best.size = 8 + wasted + n * real;
      fixed(other, n);
      other.size = 8 + wasted + other.order * real + divide(other, n);
      if (other.size < best.size) [best, other] = [other, best];
      if (n > ORDER && predict(other, n, real)) {
        other.size = 8 + wasted + other.order * (real + precision) + 9 + divide(other, n);
        if (other.size < best.size) [best, other] = [other, best];
      }
      return best.size;
    },
  };
}
type Side = ReturnType<typeof createSide>;

/** Writes one block after the other. */
export function createEncoder({ sides, bits, sampleRate }: Form) {
  const precision = bits === 16 ? 13 : 15;
  // Left, right, their middle and their difference.
  const looks = Array.from({ length: sides === 2 ? 4 : 1 }, () => createSide(precision));
  // More than the values would take as they are. A way of writing that needs more isn't chosen, but its size is an estimate.
  const out = new Uint8Array(BLOCK * sides * 5 + 64);
  const view = new DataView(out.buffer);
  let [at, word, room, number] = [0, 0, 32, 0];

  /** Write the lowest `count` bits of a value that has no others, 1 to 32. */
  const put = (value: number, count: number): void => {
    if (count < room) {
      room -= count;
      word |= value << room;
      return;
    }
    const rest = count - room;
    view.setInt32(at, word | value >>> rest);
    at += 4;
    room = 32 - rest;
    word = rest ? value << room : 0;
  };
  const signed = (value: number, count: number): void => put(count < 32 ? value & ((1 << count) - 1) : value, count);
  /** Fill up the last byte, and have every byte in `out`. */
  const settle = (): void => {
    room &= ~7;
    view.setInt32(at, word);
    at += (32 - room) >> 3;
    [word, room] = [0, 32];
  };

  function write({ x, coefs, wasted, plan }: Side, n: number, bits: number): void {
    const { kind, order, shift, left, division, rice } = plan;
    const real = bits - wasted;
    const type = kind === 'constant' ? 0 : kind === 'verbatim' ? 1 : kind === 'fixed' ? 8 + order : 31 + order;
    put(type << 1 | (wasted ? 1 : 0), 8);
    if (wasted) put(1, wasted);
    if (kind === 'constant') return signed(x[0]!, real);
    const plain = kind === 'verbatim' ? n : order;
    for (let i = 0; i < plain; i++) signed(x[i]!, real);
    if (kind === 'verbatim') return;
    if (kind === 'lpc') {
      put(precision - 1, 4);
      put(shift, 5);
      for (let j = 0; j < order; j++) signed(coefs[j]!, precision);
    }
    const parts = 1 << division;
    let wide = 4;
    for (let p = 0; p < parts; p++) if (rice[p]! > 14) wide = 5;
    put(wide - 4, 2);
    put(division, 4);
    for (let p = 0, i = order; p < parts; p++) {
      const k = rice[p]!;
      put(k, wide);
      const mark = 1 << k;
      for (const end = (p + 1) * (n >> division); i < end; i++) {
        const v = left[i]!;
        const u = (v << 1 ^ v >> 31) >>> 0;
        let zeros = u >>> k;
        const code = mark | u & (mark - 1);
        if (zeros + k < 32) put(code, zeros + k + 1);
        else {
          for (; zeros > 31; zeros -= 31) put(0, 31);
          if (zeros) put(0, zeros);
          put(code, k + 1);
        }
      }
    }
  }

  /** The next block. The answer holds only until the one after it. */
  return (sound: Int32Array[], n: number): Uint8Array<ArrayBuffer> => {
    const [left, right] = sound as [Int32Array, Int32Array];
    const [l, r, m, s] = looks as [Side, Side, Side, Side];
    let order = [0];
    if (sides === 1) {
      for (let i = 0; i < n; i++) l.x[i] = left[i]!;
      l.look(n, bits);
    } else {
      for (let i = 0; i < n; i++) {
        const a = left[i]!, b = right[i]!;
        l.x[i] = a;
        r.x[i] = b;
        m.x[i] = (a + b) >> 1;
        s.x[i] = a - b;
      }
      const [ls, rs, ms, ss] = [l.look(n, bits), r.look(n, bits), m.look(n, bits), s.look(n, bits + 1)];
      const least = Math.min(ls + rs, ls + ss, ss + rs, ms + ss);
      order = least === ls + rs ? [0, 1] : least === ls + ss ? [0, 3] : least === ss + rs ? [3, 1] : [2, 3];
    }
    [at, word, room] = [0, 0, 32];
    put(0xfff8, 16);
    put(n === BLOCK ? 12 : 7, 4);
    put(sampleRate === 44100 ? 9 : sampleRate === 48000 ? 10 : 0, 4);
    put(sides === 1 ? 0 : order[1] === 1 ? order[0] ? 9 : 1 : order[0] ? 10 : 8, 4);
    put(bits === 16 ? 8 : 12, 4);
    // The number of the block, written as text would write a letter of that number.
    if (number < 128) put(number, 8);
    else {
      const more = number < 0x800 ? 1 : number < 0x10000 ? 2 : number < 0x200000 ? 3 : 4;
      put(0xff00 >> more + 1 & 0xff | number >>> 6 * more, 8);
      for (let i = more - 1; i >= 0; i--) put(0x80 | number >>> 6 * i & 63, 8);
    }
    number++;
    if (n !== BLOCK) put(n - 1, 16);
    settle();
    let sum = 0;
    for (let i = 0; i < at; i++) sum = CRC8[sum ^ out[i]!]!;
    // On from the middle of a word: `put` begins at any byte.
    put(sum, 8);
    for (const i of order) write(looks[i]!, n, i === 3 ? bits + 1 : bits);
    settle();
    sum = 0;
    for (let i = 0; i < at; i++) sum = (sum << 8 & 0xffff) ^ CRC16[sum >> 8 ^ out[i]!]!;
    view.setUint16(at, sum);
    return out.subarray(0, at + 2);
  };
}

// --- Reading --------------------------------------------------------------------------------------

const damaged = () => new Error('This sound is damaged.');
/** Bytes read at a time. */
const SLICE = 1 << 20;
/** More than a block of ours can have. */
const LARGEST = BLOCK * 2 * 5 + 64;

/** Read a stream as `createEncoder` writes it. Each block holds only until the next one. */
export async function readFlac(file: Blob): Promise<Form & { frames: number; blocks: AsyncGenerator<{ sound: Int32Array[]; n: number }> }> {
  const head = new DataView(await file.slice(0, 42).arrayBuffer());
  if (head.byteLength < 42 || head.getUint32(0) !== 0x664c6143 || head.getUint32(4) !== 0x80000022) throw damaged();
  const about = head.getUint32(18);
  const [sampleRate, sides, bits] = [about >>> 12, (about >>> 9 & 7) + 1, (about >>> 4 & 31) + 1];
  if ((sides !== 1 && sides !== 2) || (bits !== 16 && bits !== 24)) throw damaged();
  const frames = (about & 15) * 2 ** 32 + head.getUint32(22);
  return { sampleRate, sides, bits, frames, blocks: blocks(file, sides, bits, frames) };
}

async function* blocks(file: Blob, sides: 1 | 2, bits: 16 | 24, frames: number) {
  let data = new Uint8Array(0);
  /** Where `data` ends in the file, and in bits what has been read of `data`. */
  let [end, at] = [42, 0];
  const x = [new Float64Array(BLOCK), new Float64Array(BLOCK)];
  const sound = [new Int32Array(BLOCK), new Int32Array(BLOCK)].slice(0, sides);
  const coefs = new Float64Array(32);

  /** The next 32 bits, without going on. */
  const peek = (): number => {
    const i = at >>> 3, s = at & 7;
    return (data[i]! << 24 | data[i + 1]! << 16 | data[i + 2]! << 8 | data[i + 3]!) << s | data[i + 4]! >>> (8 - s);
  };
  const take = (count: number): number => { if (!count) return 0; const v = peek() >>> (32 - count); at += count; return v; };
  const signed = (count: number): number => { const v = peek() >> (32 - count); at += count; return v; };
  /** How many zeros come before the next one. */
  const zeros = (): number => {
    let count = 0;
    for (;;) {
      const word = peek();
      if (word) { const more = Math.clz32(word); at += more + 1; return count + more; }
      count += 32;
      at += 32;
      if (at > data.length * 8) throw damaged();
    }
  };

  function rest(into: Float64Array, n: number, order: number): void {
    const wide = 4 + take(2);
    const division = take(4);
    if (wide > 5 || n >> division << division !== n || n >> division < order) throw damaged();
    for (let p = 0, i = order; p < 1 << division; p++) {
      const k = take(wide);
      const end = (p + 1) * (n >> division);
      if (k === (1 << wide) - 1) {
        const count = take(5);
        for (; i < end; i++) into[i] = count ? signed(count) : 0;
        continue;
      }
      for (; i < end; i++) {
        const word = peek();
        const none = Math.clz32(word);
        let u: number;
        if (none + k < 32) {
          u = none << k | (word << none) >>> (31 - k) ^ 1 << k;
          at += none + k + 1;
        } else u = zeros() << k | take(k);
        into[i] = u >>> 1 ^ -(u & 1);
      }
    }
  }

  function side(x: Float64Array, n: number, bits: number): void {
    const kind = take(8);
    const wasted = kind & 1 ? zeros() + 1 : 0;
    const type = kind >> 1;
    const real = bits - wasted;
    if (real < 1) throw damaged();
    if (type === 0) x.fill(signed(real), 0, n);
    else if (type === 1) for (let i = 0; i < n; i++) x[i] = signed(real);
    else {
      const order = type >= 32 ? type - 31 : type - 8;
      if (order < 0 || type < 32 && order > 4 || order > n) throw damaged();
      for (let i = 0; i < order; i++) x[i] = signed(real);
      if (type >= 32) {
        const precision = take(4) + 1;
        const scale = 1 / (1 << take(5));
        for (let j = 0; j < order; j++) coefs[j] = signed(precision);
        rest(x, n, order);
        for (let i = order; i < n; i++) {
          let sum = 0;
          for (let j = 0; j < order; j++) sum += coefs[j]! * x[i - 1 - j]!;
          x[i]! += Math.floor(sum * scale);
        }
      } else {
        rest(x, n, order);
        if (order === 1) for (let i = 1; i < n; i++) x[i]! += x[i - 1]!;
        else if (order === 2) for (let i = 2; i < n; i++) x[i]! += 2 * x[i - 1]! - x[i - 2]!;
        else if (order === 3) for (let i = 3; i < n; i++) x[i]! += 3 * x[i - 1]! - 3 * x[i - 2]! + x[i - 3]!;
        else if (order === 4) for (let i = 4; i < n; i++) x[i]! += 4 * x[i - 1]! - 6 * x[i - 2]! + 4 * x[i - 3]! - x[i - 4]!;
      }
    }
    if (wasted) for (let i = 0; i < n; i++) x[i]! *= 1 << wasted;
  }

  for (let done = 0; done < frames;) {
    if (data.length - (at >> 3) < LARGEST && end < file.size) {
      const more = new Uint8Array(await file.slice(end, end + SLICE).arrayBuffer());
      const left = data.subarray(at >> 3);
      const both = new Uint8Array(left.length + more.length);
      both.set(left);
      both.set(more, left.length);
      [data, at, end] = [both, 0, end + more.length];
    }
    if (take(16) !== 0xfff8) throw damaged();
    const [size, , way] = [take(4), take(4), take(4)];
    take(4);
    const first = take(8);
    if (first > 127) at += (Math.clz32(~(first << 24)) - 1) * 8;
    const n = size === 12 ? BLOCK : size === 7 ? take(16) + 1 : 0;
    at += 8;
    if (!n || n > BLOCK || n > frames - done || (sides === 1 ? way !== 0 : way !== 1 && (way < 8 || way > 10))) throw damaged();
    const [a, b] = x as [Float64Array, Float64Array];
    side(a, n, way === 9 ? bits + 1 : bits);
    if (sides === 2) side(b, n, way === 8 || way === 10 ? bits + 1 : bits);
    at = (at + 7 >> 3) * 8 + 16;
    if (at > data.length * 8) throw damaged();
    const [left, right] = sound as [Int32Array, Int32Array];
    if (way < 8) sound.forEach((into, c) => { const from = x[c]!; for (let i = 0; i < n; i++) into[i] = from[i]!; });
    else if (way === 8) for (let i = 0; i < n; i++) { left[i] = a[i]!; right[i] = a[i]! - b[i]!; }
    else if (way === 9) for (let i = 0; i < n; i++) { left[i] = a[i]! + b[i]!; right[i] = b[i]!; }
    else for (let i = 0; i < n; i++) {
      const s = b[i]!;
      const twice = 2 * a[i]! + (s & 1);
      left[i] = (twice + s) / 2;
      right[i] = (twice - s) / 2;
    }
    done += n;
    yield { sound, n };
  }
}
