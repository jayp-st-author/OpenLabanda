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
      const r = re[i]!, m = im[i]!;
      re[i] = re[j]!; im[i] = im[j]!;
      re[j] = r; im[j] = m;
    }
  }
  let half = 1;
  // With an odd number of rounds the first one, which turns nothing, goes by itself. The others go in twos.
  if (Math.log2(n) % 2) {
    for (let p = 0; p < n; p += 2) {
      const r = re[p + 1]!, i = im[p + 1]!;
      re[p + 1] = re[p]! - r; im[p + 1] = im[p]! - i;
      re[p] = re[p]! + r; im[p] = im[p]! + i;
    }
    half = 2;
  }
  for (; half < n; half *= 4) {
    const step = n / half / 4;
    for (let k = 0; k < half; k++) {
      const c1 = cos[2 * k * step]!, s1 = sin[2 * k * step]!, c2 = cos[k * step]!, s2 = sin[k * step]!, c3 = cos[(k + half) * step]!, s3 = sin[(k + half) * step]!;
      for (let a = k; a < n; a += 4 * half) {
        const b = a + half, c = b + half, d = c + half;
        const br = re[b]! * c1 - im[b]! * s1, bi = re[b]! * s1 + im[b]! * c1, dr = re[d]! * c1 - im[d]! * s1, di = re[d]! * s1 + im[d]! * c1;
        const ar = re[a]! + br, ai = im[a]! + bi, er = re[a]! - br, ei = im[a]! - bi;
        const cr = re[c]! + dr, ci = im[c]! + di, fr = re[c]! - dr, fi = im[c]! - di;
        const gr = cr * c2 - ci * s2, gi = cr * s2 + ci * c2, hr = fr * c3 - fi * s3, hi = fr * s3 + fi * c3;
        re[a] = ar + gr; im[a] = ai + gi;
        re[c] = ar - gr; im[c] = ai - gi;
        re[b] = er + hr; im[b] = ei + hi;
        re[d] = er - hr; im[d] = ei - hi;
      }
    }
  }
}
