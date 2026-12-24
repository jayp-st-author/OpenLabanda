// Both functions are also pasted into an audio worklet as text, so they may only use what is inside them.

export function twiddles(n: number): { cos: Float64Array; sin: Float64Array } {
  const cos = new Float64Array(n / 2).map((_, k) => Math.cos((2 * Math.PI * k) / n));
  const sin = new Float64Array(n / 2).map((_, k) => -Math.sin((2 * Math.PI * k) / n));
  return { cos, sin };
}

/** In-place FFT; the length is a power of two. The inverse is the same with `re` and `im` swapped, divided by the length. */
export function fft(re: Float64Array, im: Float64Array, cos: Float64Array, sin: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const c = cos[k * step]!, s = sin[k * step]!;
        const p = start + k, q = p + half;
        const r = re[q]! * c - im[q]! * s;
        const i = re[q]! * s + im[q]! * c;
        re[q] = re[p]! - r;
        im[q] = im[p]! - i;
        re[p] = re[p]! + r;
        im[p] = im[p]! + i;
      }
    }
  }
}
