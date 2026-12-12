// Fast deterministic integer-hash value noise (precomputed LUT — ~15-20x faster than trig-in-loop fBM!)
const PERM = new Uint8Array(512);
const VALS = new Float32Array(256);

(() => {
  let s = 13374201;
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = p[i]; p[i] = p[j]; p[j] = tmp;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
  for (let i = 0; i < 256; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    VALS[i] = s / 4294967296;
  }
})();

export function hash2d(x, y) {
  return VALS[PERM[(PERM[x & 255] + (y & 255)) & 255]];
}

export function noise2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const x0 = xi & 255, x1 = (xi + 1) & 255;
  const y0 = yi & 255, y1 = (yi + 1) & 255;
  const a = VALS[PERM[(PERM[x0] + y0) & 255]];
  const b = VALS[PERM[(PERM[x1] + y0) & 255]];
  const c = VALS[PERM[(PERM[x0] + y1) & 255]];
  const d = VALS[PERM[(PERM[x1] + y1) & 255]];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Fast 3D noise using precomputed cylinder cos/sin (seamless around u = 0..1)
export function noise3Fast(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);
  const x0 = xi & 255, x1 = (xi + 1) & 255;
  const y0 = yi & 255, y1 = (yi + 1) & 255;
  const z0 = zi & 255, z1 = (zi + 1) & 255;

  const p00 = PERM[(PERM[x0] + y0) & 255];
  const p10 = PERM[(PERM[x1] + y0) & 255];
  const p01 = PERM[(PERM[x0] + y1) & 255];
  const p11 = PERM[(PERM[x1] + y1) & 255];

  const c000 = VALS[PERM[(p00 + z0) & 255]], c100 = VALS[PERM[(p10 + z0) & 255]];
  const c010 = VALS[PERM[(p01 + z0) & 255]], c110 = VALS[PERM[(p11 + z0) & 255]];
  const c001 = VALS[PERM[(p00 + z1) & 255]], c101 = VALS[PERM[(p10 + z1) & 255]];
  const c011 = VALS[PERM[(p01 + z1) & 255]], c111 = VALS[PERM[(p11 + z1) & 255]];

  const a0 = c000 + (c100 - c000) * u;
  const a1 = c010 + (c110 - c010) * u;
  const b0 = c001 + (c101 - c001) * u;
  const b1 = c011 + (c111 - c011) * u;
  return (a0 + (a1 - a0) * v) + ((b0 + (b1 - b0) * v) - (a0 + (a1 - a0) * v)) * w;
}

export function fbmCylFast(cu, su, v, fu, fv, seed, oct = 2) {
  let val = 0, amp = 0.65, norm = 0;
  let f1 = fu, f2 = fv;
  for (let o = 0; o < oct; o++) {
    val += noise3Fast(cu * f1 + seed * 7.3 + o * 11, v * f2 + seed * 13.1, su * f1 + seed * 5.7 - o * 7) * amp;
    norm += amp;
    amp *= 0.5;
    f1 *= 2.05;
    f2 *= 2.05;
  }
  return val / norm;
}

export function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

export function makeRng(seed) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
