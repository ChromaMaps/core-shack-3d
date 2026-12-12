import { getFaciesMeta, getTruthAt, sampleCurveAt } from './coreRuns.js';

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

function hash2d(x, y) {
  return VALS[PERM[(PERM[x & 255] + (y & 255)) & 255]];
}

function noise2(x, y) {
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

// Fast 3D noise using precomputed cylinder cos/sin (seamless around u = 0..1!)
function noise3Fast(x, y, z) {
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

function fbmCylFast(cu, su, v, fu, fv, seed, oct = 2) {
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

function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v | 0; }

function makeRng(seed) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Evaluates exact geological RGB, bump, and roughness for one pixel of ANY Suncor or Syncrude facies.
 * Exported so both the 3-tube Core Bench and the Facies Inspector use the exact same renderer!
 */
function sampleFaciesPixel(rm, cu, su, v, grain, grain2, seed) {
  const code = rm.code;
  const g = rm.meta.g;
  const zCode = rm.meta.z;

  let r = 90, gg = 82, b = 74;
  let bump = 128;
  let rough = 185;

  const mix = (r0, g0, b0, r1, g1, b1, t) => {
    const k = t < 0 ? 0 : t > 1 ? 1 : t;
    r = r0 + (r1 - r0) * k;
    gg = g0 + (g1 - g0) * k;
    b = b0 + (b1 - b0) * k;
  };

  if (code === 'NR') {
    return [46, 46, 50, 128, 220];
  }

  // 1. INDURATED SANDSTONE / CALCARENITE
  if (rm.isInd || code === 'CAL') {
    const n = fbmCylFast(cu, su, v, 2.0, 26, seed, 2);
    const bed = Math.sin((v * 82 + su * 0.14 + n * 0.9) * Math.PI);
    const t = 0.5 + 0.24 * bed + (grain - 0.5) * 0.2;
    if (code === 'CAL') mix(168, 174, 178, 204, 209, 212, t);
    else mix(146, 142, 132, 184, 180, 168, t);
    if (grain > 0.93) { r += 26; gg += 26; b += 24; }
    else if (grain < 0.05) { r -= 38; gg -= 38; b -= 36; }
    bump = 136 + (grain - 0.5) * 46 + bed * 10;
    rough = 224 + (grain - 0.5) * 16;
    return [r, gg, b, bump, rough];
  }

  // 2. QUATERNARY SPECIFIC UNITS (Muskeg, Colluvium, Lakes, Outwash, Tills, Rafted blocks)
  if (zCode === 'Q') {
    if (code === 'HO') {
      // Muskeg / Peat: very dark nearly-black fibrous peat matrix (twigs & dense fibers drawn in overlay)
      const fib = fbmCylFast(cu, su, v, 4.2, 85, seed + 1, 2);
      const fib2 = fbmCylFast(cu, su, v, 8.5, 45, seed + 13, 2);
      mix(14, 12, 10, 38, 29, 21, fib * 0.65 + fib2 * 0.35);
      if (grain > 0.88) mix(r, gg, b, 62, 46, 31, 0.45);
      bump = 118 + (fib - 0.5) * 85 + (fib2 - 0.5) * 45 + (grain - 0.5) * 35;
      rough = 236;
      return [r, gg, b, bump, rough];
    }
    if (code === 'HC') {
      // Colluvium: darker earthy grey-brown slumped soil/debris diamict
      const mot = fbmCylFast(cu, su, v, 3.0, 28, seed + 8, 2);
      mix(68, 59, 49, 104, 90, 75, mot);
      r += (grain - 0.5) * 26; gg += (grain - 0.5) * 24; b += (grain - 0.5) * 22;
      bump = 128 + (grain - 0.5) * 48;
      rough = 208;
      return [r, gg, b, bump, rough];
    }
    if (code === 'HL') {
      // Holocene Lake Bottom/Shore: very soft dark black-grey ooze with RARE tiny shell flecks
      const n = fbmCylFast(cu, su, v, 1.5, 38, seed + 2, 2);
      mix(40, 42, 40, 64, 66, 62, n);
      if (grain > 0.996) mix(r, gg, b, 214, 210, 198, 0.7);
      bump = 124 + (n - 0.5) * 16;
      rough = 132;
      return [r, gg, b, bump, rough];
    }
    if (code === 'HAE' || code === 'PFS' || code === 'PFSG' || code === 'PFG' || code === 'HF' || code === 'PLLS') {
      const dip = su * (code === 'HAE' ? 0.022 : 0.012);
      const xb = Math.sin(((v + dip) * (code === 'PLLS' ? 120 : 92) + fbmCylFast(cu, su, v, 1.4, 24, seed, 2) * 1.3) * Math.PI);
      if (code === 'HAE') {
        mix(204, 186, 138, 228, 212, 166, 0.5 + 0.25 * xb);
        r += (grain - 0.5) * 28; gg += (grain - 0.5) * 26; b += (grain - 0.5) * 22;
        bump = 132 + (grain - 0.5) * 42;
      } else if (code === 'PLLS') {
        // Same warm buff-tan color, noticeably FINER & smoother grain than PFS
        mix(174, 162, 134, 198, 186, 158, 0.5 + 0.22 * xb);
        r += (grain - 0.5) * 14; gg += (grain - 0.5) * 13; b += (grain - 0.5) * 12;
        bump = 129 + (grain - 0.5) * 20;
      } else if (code === 'PFG') {
        // Dark coarse sandy interstitial matrix beneath dense clast-supported gravel overlay
        mix(124, 112, 92, 156, 142, 116, 0.5 + 0.25 * xb);
        r += (grain - 0.5) * 34; gg += (grain - 0.5) * 32; b += (grain - 0.5) * 28;
        bump = 112 + (grain - 0.5) * 55;
      } else {
        // PFS, PFSG, HF: coarser sandy outwash matrix
        mix(164, 148, 114, 198, 180, 140, 0.5 + 0.28 * xb);
        r += (grain - 0.5) * 34; gg += (grain - 0.5) * 32; b += (grain - 0.5) * 28;
        bump = 132 + (grain - 0.5) * 52;
      }
      rough = 222;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PLLB') {
      // Pleistocene Lake Bottom: darker laminated clay mixed with irregular pinkish-grey clay blobs
      const warp = fbmCylFast(cu, su, v, 1.4, 24, seed + 3, 2);
      const varve = Math.sin((v * 165 + warp * 1.1) * Math.PI);
      const blob = fbmCylFast(cu, su, v, 3.2, 22, seed + 27, 2);
      // Darker laminated grey/olive clay base
      mix(74, 78, 76, 110, 114, 110, 0.5 + 0.40 * varve);
      // Irregular pinkish-grey clay blobs mixed into the dark laminated clay
      if (blob > 0.61) {
        const bt = Math.min(1, (blob - 0.61) / 0.14);
        mix(r, gg, b, 166, 138, 142, bt * 0.78);
      }
      r += (grain - 0.5) * 11; gg += (grain - 0.5) * 11; b += (grain - 0.5) * 11;
      bump = 128 + varve * 12;
      rough = 148;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGGR') {
      const n = fbmCylFast(cu, su, v, 2.8, 34, seed, 2);
      mix(138, 152, 128, 172, 184, 158, n);
      if (grain > 0.88) { r -= 58; gg -= 58; b -= 54; }
      else if (grain < 0.12) { r += 36; gg += 36; b += 32; }
      bump = 132 + (grain - 0.5) * 44;
      rough = 205;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGKC') {
      const n = fbmCylFast(cu, su, v, 2.2, 42, seed, 2);
      mix(106, 118, 120, 136, 148, 148, n);
      r += (grain - 0.5) * 14; gg += (grain - 0.5) * 14; b += (grain - 0.5) * 14;
      bump = 128 + (n - 0.5) * 26;
      rough = 150;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGC') {
      // Clearwater Lodgement Till: darker, near-black clay with distinctly warped / sheared remoulded flow bands & waxy sheen
      const wx = fbmCylFast(cu, su, v, 2.4, 18, seed + 11, 2);
      const wy = fbmCylFast(cu, su, v, 2.8, 28, seed + 31, 2);
      const swirl = Math.sin((v * 54 + wx * 4.8 + wy * 3.2 + su * 0.45) * Math.PI);
      const band = fbmCylFast(cu, su, v + (wx - 0.5) * 0.12, 3.2, 36, seed + 5, 2);
      mix(24, 27, 29, 54, 58, 60, 0.5 + 0.34 * swirl + (band - 0.5) * 0.35);
      r += (grain - 0.5) * 10; gg += (grain - 0.5) * 10; b += (grain - 0.5) * 10;
      bump = 128 + swirl * 18 + (band - 0.5) * 16;
      rough = 114;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGKM' || code === 'PGM') {
      const n = fbmCylFast(cu, su, v, 3.0, 28, seed, 2);
      mix(54, 44, 34, 108, 92, 74, n);
      r += (grain - 0.5) * 26; gg += (grain - 0.5) * 24; b += (grain - 0.5) * 22;
      bump = 132 + (grain - 0.5) * 48;
      rough = 165;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGTS') {
      // Sandy Till: PFS-like sandy texture (realistic gravel overlaid below)
      const dip = su * 0.010;
      const n = fbmCylFast(cu, su, v + dip, 2.4, 28, seed + 7, 2);
      mix(156, 139, 109, 188, 170, 134, n);
      r += (grain - 0.5) * 32; gg += (grain - 0.5) * 30; b += (grain - 0.5) * 26;
      bump = 132 + (grain - 0.5) * 48;
      rough = 212;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGT') {
      // Silty Till: much more clay-rich stiff brownish-grey clay matrix with gravel
      const mot = fbmCylFast(cu, su, v, 2.4, 24, seed + 8, 2);
      mix(94, 88, 80, 126, 119, 108, mot);
      r += (grain - 0.5) * 15; gg += (grain - 0.5) * 14; b += (grain - 0.5) * 13;
      bump = 128 + (mot - 0.5) * 24 + (grain - 0.5) * 18;
      rough = 162;
      return [r, gg, b, bump, rough];
    }
    // PGTC (Clay Till): smoother higher-plasticity grey clay with pinkish mottles & sparse gravel
    const mot = fbmCylFast(cu, su, v, 2.2, 22, seed + 8, 2);
    const pink = fbmCylFast(cu, su, v, 3.0, 26, seed + 23, 2);
    mix(92, 87, 86, 118, 113, 111, mot);
    if (pink > 0.54) {
      const pt = Math.min(1, (pink - 0.54) / 0.22);
      mix(r, gg, b, 162, 124, 122, pt * 0.72);
    }
    r += (grain - 0.5) * 10; gg += (grain - 0.5) * 10; b += (grain - 0.5) * 10;
    bump = 128 + (mot - 0.5) * 18;
    rough = 140; // smoother, higher-plasticity waxy clay
    return [r, gg, b, bump, rough];
  }

  // 3. GRAND RAPIDS (KGR): greenish-grey "salt and pepper" sand
  if (zCode === 'KGR') {
    const n = fbmCylFast(cu, su, v, 1.8, 36, seed + 3, 2);
    mix(144, 158, 136, 178, 190, 166, n);
    // Distinct salt-and-pepper black chert/glauconite + white quartz grains!
    if (grain > 0.84) { r = 46; gg = 50; b = 46; }
    else if (grain < 0.16) { r = 214; gg = 216, b = 206; }
    bump = 134 + (grain - 0.5) * 52;
    rough = 212;
    return [r, gg, b, bump, rough];
  }

  // 4. CLEARWATER FORMATION:
  // Realistic dark grey-to-black marine clay with embedded dark muted glauconitic sand speckles
  // (almost same dark tone as clay, subtle olive-greenish speckle rather than bright green!)
  if (zCode === 'KC') {
    const dip = su * 0.007;
    const lam = fbmCylFast(cu, su, v + dip, 1.8, 65, seed + 6, 2);
    const patch = fbmCylFast(cu, su, v + dip, 3.4, 30, seed + 19, 2);
    const fine = fbmCylFast(cu, su, v + dip, 1.4, 175, seed + 29, 2);

    if (code === 'KCG') {
      // KCG kept as-is
      mix(116, 122, 116, 148, 154, 146, lam);
      if (lam > 0.74) mix(r, gg, b, 98, 124, 94, 0.55);
      r += (grain - 0.5) * 14; gg += (grain - 0.5) * 14; b += (grain - 0.5) * 13;
      return [r, gg, b, 128 + (grain - 0.5) * 24, 148];
    }

    // Core dark Clearwater clay base: dark grey to near-black
    const clayR = 30 + lam * 20;
    const clayG = 33 + lam * 21;
    const clayB = 35 + lam * 21;

    // Embedded dark glauconitic sand: nearly same dark value as clay, muted dark olive-greenish-grey with dark green & quartz speckles
    const gSandR = 38 + lam * 18;
    const gSandG = 48 + lam * 21;
    const gSandB = 40 + lam * 17;

    // Subtle brown oil/silty sand component (for KCB3, minor in KCB1, and KCW adjacent to McMurray)
    const brSandR = 82 + lam * 26;
    const brSandG = 64 + lam * 22;
    const brSandB = 47 + lam * 17;

    // Helper: add realistic dark green glauconite pellets + fine salt-and-pepper quartz speckles
    const addGlaucSpeckles = (density) => {
      if (grain > 1 - density * 0.65) {
        // Dark blackish-green glauconite grain
        r = r * 0.55 + 24 * 0.45;
        gg = gg * 0.55 + 52 * 0.45;
        b = b * 0.55 + 28 * 0.45;
      } else if (grain < density * 0.35) {
        // Fine pale quartz/silt grain glint
        r += 24; gg += 26; b += 22;
      }
    };

    if (code === 'KCF' || code === 'KCD') {
      // Very dark clay with embedded dark glauconitic sand speckles built right into the dark matrix
      const sandMask = code === 'KCD'
        ? Math.max(0, Math.min(1, (Math.sin(((v + dip) * 85 + patch * 1.9) * Math.PI) * 0.35 + (patch - 0.45) * 1.1)))
        : Math.max(0, Math.min(1, (patch - 0.32) * 1.65));
      mix(clayR, clayG, clayB, gSandR, gSandG, gSandB, sandMask);
      if (sandMask > 0.25) addGlaucSpeckles(0.34);
      else if (grain > 0.88) addGlaucSpeckles(0.18);
      r += (grain - 0.5) * 14; gg += (grain - 0.5) * 14; b += (grain - 0.5) * 13;
      return [r, gg, b, 128 + sandMask * (grain - 0.5) * 44, (1 - sandMask) * 142 + sandMask * 194];
    }

    if (code === 'KCW') {
      // Wabiskaw: similar to KCD/KCF (dark clay + embedded dark glauconitic sand speckles) PLUS brownish McMurray-adjacent sand streaks!
      const gMask = Math.max(0, Math.min(1, (patch - 0.30) * 1.6));
      const bPatch = fbmCylFast(cu, su, v + dip, 2.8, 38, seed + 47, 2);
      const bMask = Math.max(0, Math.min(1, (bPatch - 0.56) * 2.8));
      mix(clayR, clayG, clayB, gSandR, gSandG, gSandB, gMask);
      if (gMask > 0.25) addGlaucSpeckles(0.32);
      if (bMask > 0.05) {
        mix(r, gg, b, brSandR + (grain2 - 0.5) * 18, brSandG + (grain2 - 0.5) * 15, brSandB + (grain2 - 0.5) * 12, bMask * 0.82);
      }
      r += (grain - 0.5) * 15; gg += (grain - 0.5) * 15; b += (grain - 0.5) * 14;
      return [r, gg, b, 130 + Math.max(gMask, bMask) * (grain - 0.5) * 46, 182 - (1 - gMask) * 30];
    }

    if (code === 'KCB3' || code === 'KCB1') {
      // KCB3: clayey dark matrix with embedded dark glauconitic sand + noticeable brown sand pockets/streaks
      // KCB1: same clayey + embedded dark glauconitic sand look, with LESS brown sand
      const gMask = Math.max(0, Math.min(1, (patch - 0.42) * 1.9));
      const bPatch = fbmCylFast(cu, su, v + dip, 3.1, 34, seed + 53, 2);
      const bThresh = code === 'KCB3' ? 0.54 : 0.70;
      const bMask = Math.max(0, Math.min(1, (bPatch - bThresh) * 3.0));
      mix(clayR, clayG, clayB, gSandR, gSandG, gSandB, gMask);
      if (gMask > 0.20) addGlaucSpeckles(0.30);
      if (bMask > 0.05) {
        mix(r, gg, b, brSandR + (grain2 - 0.5) * 16, brSandG + (grain2 - 0.5) * 14, brSandB + (grain2 - 0.5) * 11, bMask * 0.78);
      }
      r += (grain - 0.5) * 13; gg += (grain - 0.5) * 13; b += (grain - 0.5) * 12;
      return [r, gg, b, 128 + Math.max(gMask, bMask) * (grain - 0.5) * 38, 148 + Math.max(gMask, bMask) * 36];
    }

    if (code === 'KCB2') {
      // Low-density high-plasticity dark clay with SHINY waxy sheen & slickensided lustre!
      const sheen = fbmCylFast(cu, su, v + dip, 2.2, 42, seed + 17, 2);
      mix(24, 27, 29, 46, 50, 52, lam * 0.6 + sheen * 0.4);
      // Subtle glossy shear streak highlight
      if (Math.abs(sheen - 0.52) < 0.06) { r += 10; gg += 11; b += 12; }
      r += (grain - 0.5) * 7; gg += (grain - 0.5) * 7; b += (grain - 0.5) * 7;
      // Very low roughness (58-78) => visible shiny plastic sheen in 3D lighting!
      return [r, gg, b, 128 + (sheen - 0.5) * 20, 62 + (lam - 0.5) * 22];
    }

    if (code === 'KCC4') {
      // KCC4: dark burrowed silty clay WITH a characteristic pale-grey cemented siltstone band built in!
      // Place crisp competent siltstone band around v in [0.42..0.56] (repeats naturally every ~1.2m)
      const bandPos = ((v * 1.15 + 0.1) % 1.0);
      if (bandPos > 0.44 && bandPos < 0.57) {
        const sBed = Math.sin((v * 110 + lam * 1.2) * Math.PI);
        mix(124, 127, 124, 152, 154, 150, 0.5 + 0.25 * sBed);
        r += (grain - 0.5) * 16; gg += (grain - 0.5) * 16; b += (grain - 0.5) * 15;
        return [r, gg, b, 148 + (grain - 0.5) * 32, 214];
      }
      mix(clayR + 6, clayG + 7, clayB + 7, gSandR + 8, gSandG + 9, gSandB + 8, Math.max(0, (patch - 0.46) * 1.7));
      if (patch > 0.55) addGlaucSpeckles(0.18);
      r += (grain - 0.5) * 12; gg += (grain - 0.5) * 12; b += (grain - 0.5) * 11;
      return [r, gg, b, 128 + (grain - 0.5) * 24, 150];
    }

    // KCE, KCC1, KCC6 (dark fissile marine clays) & KCC3, KCC5, KCC2, KCA
    const isDarkFissile = (code === 'KCE' || code === 'KCC1' || code === 'KCC6');
    const isSiltyKcc = (code === 'KCC3' || code === 'KCC5');
    if (isDarkFissile) {
      mix(26, 29, 31, 46, 50, 52, lam);
      if (fine > 0.84) mix(r, gg, b, 68, 76, 70, 0.45);
      r += (grain - 0.5) * 10; gg += (grain - 0.5) * 10; b += (grain - 0.5) * 10;
      return [r, gg, b, 128 + (lam - 0.5) * 16, code === 'KCC1' ? 110 : 132];
    }
    if (isSiltyKcc) {
      const sandT = Math.max(0, Math.min(1, (patch - 0.44) * 1.8));
      mix(clayR + 10, clayG + 11, clayB + 11, gSandR + 12, gSandG + 14, gSandB + 12, sandT);
      if (fine > 0.76) mix(r, gg, b, 118, 124, 118, 0.48);
      if (sandT > 0.3) addGlaucSpeckles(0.18);
      r += (grain - 0.5) * 12; gg += (grain - 0.5) * 12; b += (grain - 0.5) * 12;
      return [r, gg, b, 128 + sandT * (grain - 0.5) * 32, 156];
    }
    // KCA, KCC, KCC2: dark stiff marine clay with subtle embedded dark glauconitic sand wisps
    mix(32, 35, 37, 54, 58, 59, lam);
    if (patch > 0.62 && fine > 0.52) {
      mix(r, gg, b, gSandR, gSandG, gSandB, 0.65);
      addGlaucSpeckles(0.22);
    }
    r += (grain - 0.5) * 11; gg += (grain - 0.5) * 11; b += (grain - 0.5) * 11;
    return [r, gg, b, 128 + (grain - 0.5) * 20, code === 'KCA' ? 116 : 138];
  }

  // 5. DEVONIAN & PALEOSOLS (PSOL, PSOL_I, PSOL_J, PSOL_R, ARG, ARGMIC, MIC, BIOMIC, DW_R, COL)
  if (zCode === 'DW' || g === 'L') {
    if (code === 'PSOL_J') {
      // Rainbow Paleosol clay: intensely slickensided mottled red / ochre / terracotta / pink / grey!
      const n1 = fbmCylFast(cu, su, v, 2.6, 22, seed + 1, 2);
      const n2 = fbmCylFast(cu, su, v, 1.8, 35, seed + 17, 2);
      if (n1 < 0.36) mix(154, 78, 74, 186, 112, 98, n2);      // brick red / pink clay
      else if (n1 < 0.68) mix(168, 132, 92, 194, 162, 124, n2); // ochre / tan clay
      else mix(132, 146, 134, 168, 166, 158, n2);               // pale greenish-grey mottles
      r += (grain - 0.5) * 14; gg += (grain - 0.5) * 14; b += (grain - 0.5) * 14;
      bump = 128 + (n2 - 0.5) * 32;
      rough = 122; // waxy slickensided sheen!
      return [r, gg, b, bump, rough];
    }
    if (code === 'PSOL_I' || code === 'PSOL' || code === 'PSOL_R') {
      const n = fbmCylFast(cu, su, v, 2.4, 28, seed + 4, 2);
      if (code === 'PSOL_I') mix(128, 150, 130, 162, 178, 158, n); // greenish-grey massive calcareous clay
      else mix(152, 138, 122, 184, 170, 154, n);
      r += (grain - 0.5) * 16; gg += (grain - 0.5) * 16; b += (grain - 0.5) * 16;
      bump = 128 + (n - 0.5) * 28;
      rough = 148;
      return [r, gg, b, bump, rough];
    }
    if (code === 'COL') {
      // Karst Collapse Breccia: chaotic pale limestone blocks in dark muddy/bituminous matrix
      const n = fbmCylFast(cu, su, v, 3.6, 30, seed + 9, 2);
      mix(74, 68, 62, 186, 190, 184, n > 0.52 ? 1 : 0.15);
      bump = n > 0.52 ? 158 : 108;
      rough = 195;
      return [r, gg, b, bump, rough];
    }

    const isMic = code === 'MIC' || code === 'BIOMIC' || code === 'DW_R' || code === 'DW';
    const isArgMic = code === 'ARGMIC';
    const nod = fbmCylFast(cu, su, v, 3.2, 30, seed + 5, 2);
    const stylo = fbmCylFast(cu, su, v, 1.4, 64, seed + 9, 2);
    const thresh = isMic ? 0.25 : isArgMic ? 0.49 : 0.65;

    const t = Math.max(0, Math.min(1, (nod - (thresh - 0.07)) / 0.14));
    mix(130, 146, 133, 198, 202, 198, t);

    if (Math.abs(stylo - 0.50) < 0.019 || Math.abs(stylo - 0.34) < 0.012) {
      mix(r, gg, b, 74, 82, 76, 0.65);
      bump = 96;
    } else {
      bump = (t > 0.5 ? 152 : 114) + (grain - 0.5) * 20;
    }
    if ((code === 'BIOMIC' || code === 'DW_R' || isMic) && grain > (code === 'MIC' ? 0.96 : 0.90)) {
      mix(r, gg, b, 238, 240, 234, 0.82);
    }
    r += (grain - 0.5) * 14; gg += (grain - 0.5) * 14; b += (grain - 0.5) * 14;
    rough = t > 0.5 ? 202 : 176;
    return [r, gg, b, bump, rough];
  }

  // 6. COAL & COAL SWAMP (COAL, MCOAL, CS)
  if (g === 'C') {
    const band = fbmCylFast(cu, su, v, 0.8, 128, seed + 3, 2);
    const cleat = Math.abs(Math.sin(su * 16 + cu * 16 + v * 22));
    const vitrain = band > 0.56;
    if (vitrain) { r = 18; gg = 19; b = 22; } else { r = 34; gg = 33; b = 32; }
    if (cleat < 0.06) {
      r = 8; gg = 8; b = 9;
      bump = 65;
    } else {
      bump = vitrain ? 154 + (grain - 0.5) * 14 : 118 + (grain - 0.5) * 32;
    }
    if (code === 'CS' && band < 0.40) {
      r = 62; gg = 58; b = 54;
      rough = 168;
    } else {
      rough = vitrain ? 46 : 138;
    }
    return [r, gg, b, bump, rough];
  }

  // 7. McMURRAY MUDSTONES & CLAYS (TFM, TCM, FP, PM, SMS, OFM, TLM, OST, LM)
  if (g === 'M') {
    const dark = code === 'SMS' || code === 'OFM' || code === 'TLM' || code === 'OST';
    const pale = code === 'PM';
    const greenLag = code === 'LM';
    const dip = su * 0.004;
    const lam = fbmCylFast(cu, su, v + dip, 0.9, 135, seed + 2, 2);
    const silt = fbmCylFast(cu, su, v + dip, 1.1, 215, seed + 14, 2);

    if (dark) mix(44, 42, 40, 66, 63, 59, lam);
    else if (pale) mix(156, 147, 135, 174, 165, 152, 0.5 + (lam - 0.5) * 0.45);
    else if (greenLag) mix(122, 138, 132, 146, 162, 154, lam);
    else mix(116, 119, 115, 138, 141, 137, lam);

    // Hairline pale white-grey silt laminae in TFM / FP / TCM / OST
    if (!pale && !dark && silt > 0.75) {
      mix(r, gg, b, 204, 201, 191, Math.min(1, (silt - 0.75) * 3.8));
      bump = 136;
    } else if ((code === 'OST' || code === 'OFM') && silt > 0.80) {
      mix(r, gg, b, 112, 92, 72, 0.65); // thin very-fine oil sand lenses
      bump = 132;
    } else {
      bump = 128 + (lam - 0.5) * 14 + (grain - 0.5) * 9;
    }
    if ((dark || code === 'FP') && grain > 0.962) mix(r, gg, b, 16, 15, 14, 0.8);
    r += (grain - 0.5) * 10; gg += (grain - 0.5) * 10; b += (grain - 0.5) * 10;
    rough = dark ? 140 : pale ? 158 : 152;
    return [r, gg, b, bump, rough];
  }

  // 8. WATER-SATURATED SAND (W qualifier — FCFW, FCPBSW, TCSW)
  if (rm.isWater) {
    const dip = su * 0.015;
    const xb = Math.sin(((v + dip) * 110 + fbmCylFast(cu, su, v, 1.2, 22, seed, 2) * 1.4) * Math.PI);
    mix(160, 151, 134, 192, 182, 162, 0.5 + 0.22 * xb);
    r += (grain - 0.5) * 30; gg += (grain - 0.5) * 28; b += (grain - 0.5) * 25;
    bump = 132 + (grain - 0.5) * 56 + xb * 8;
    rough = 222;
    return [r, gg, b, bump, rough];
  }

  // 9. CLEAN OIL SANDS (TCS, FCF, FCC, TCFC, MC, MB)
  if (g === 'S') {
    const coarse = code === 'FCC' || code === 'TCFC';
    const dip = su * (coarse ? 0.024 : 0.015);
    const n = fbmCylFast(cu, su, v, 1.4, 24, seed + 1, 2);
    const xb = Math.sin(((v + dip) * 105 + n * 1.7) * Math.PI);
    const t = 0.45 + 0.28 * xb + (grain2 - 0.5) * 0.28;
    if (rm.rich) mix(20, 15, 12, 46, 33, 24, t);
    else mix(52, 38, 26, 86, 65, 45, t);

    const spec = coarse ? grain2 : grain;
    if (spec > 0.87) {
      mix(r, gg, b, coarse ? 152 : 114, coarse ? 132 : 92, coarse ? 104 : 70, coarse ? 0.40 : 0.22);
    }
    const rareClay = fbmCylFast(cu, su, v + dip * 0.4, 0.9, 125, seed + 21, 2);
    if (rareClay > 0.86) {
      mix(r, gg, b, 122, 121, 116, (rareClay - 0.86) * 5.0);
      rough = 152;
    } else {
      rough = rm.rich ? 68 + (grain - 0.5) * 26 : 114 + (grain - 0.5) * 26;
    }
    bump = 132 + (spec - 0.5) * (coarse ? 64 : 46) + xb * 9;
    return [r, gg, b, bump, rough];
  }

  // 10. HETEROLITHICS (SH: 10-35% clay flaser; MH: 35-65% clay wavy/lenticular; OB chaotic splay)
  const isMudDom = g === 'MH';
  const chaotic = code === 'OB' || code === 'FPOB' || code === 'MSF';
  const dip = su * (chaotic ? 0.005 : 0.011);
  const pinch = fbmCylFast(cu, su, v, chaotic ? 4.2 : 2.3, chaotic ? 36 : 18, seed + 4, 2);
  const fineWarp = fbmCylFast(cu, su, v, 1.4, 42, seed + 12, 2);

  const bedSignal = Math.sin(((v + dip) * (isMudDom ? 140 : 102) + fineWarp * (chaotic ? 2.6 : 1.1)) * Math.PI) * 0.42
    + Math.sin(((v + dip) * (isMudDom ? 60 : 42) + pinch * 1.4) * Math.PI) * 0.28
    + (pinch - 0.5) * 0.55;

  const cutoff = isMudDom ? -0.04 : 0.34;
  const clayT = Math.max(0, Math.min(1, (bedSignal - (cutoff - 0.09)) / 0.18));

  const sR = (rm.rich ? 38 : 68) + grain2 * (rm.rich ? 24 : 32);
  const sG = (rm.rich ? 28 : 52) + grain2 * (rm.rich ? 18 : 26);
  const sB = (rm.rich ? 20 : 37) + grain2 * (rm.rich ? 12 : 22);

  let cR = 124 + fineWarp * 24, cG = 126 + fineWarp * 24, cB = 121 + fineWarp * 23;
  const siltStreak = fbmCylFast(cu, su, v + dip, 1.2, 220, seed + 19, 2);
  if (siltStreak > 0.74) {
    const sk = Math.min(1, (siltStreak - 0.74) * 2.8);
    cR += (196 - cR) * sk; cG += (193 - cG) * sk; cB += (182 - cB) * sk;
  }

  mix(sR, sG, sB, cR, cG, cB, clayT);
  r += (grain - 0.5) * 18; gg += (grain - 0.5) * 17; b += (grain - 0.5) * 16;
  bump = 130 + (1 - clayT) * (grain - 0.5) * 46 + clayT * 6;
  rough = (1 - clayT) * (rm.rich ? 96 : 138) + clayT * 162;
  return [r, gg, b, bump, rough];
}

// Realistic faceted/sub-rounded shaded stone pebble (zero cartoon outlines!)
function drawFacetedStone(gdCtx, gbCtx, cx, cy, rx, ry, rot, palette, rng) {
  const verts = 7 + ((rng() * 4) | 0);
  const pts = [];
  for (let k = 0; k < verts; k++) {
    const a = (k / verts) * Math.PI * 2 + (rng() - 0.5) * 0.25;
    const radScale = 0.74 + rng() * 0.34;
    pts.push([Math.cos(a) * rx * radScale, Math.sin(a) * ry * radScale]);
  }
  const trace = (ctx) => {
    ctx.beginPath();
    const last = pts[pts.length - 1];
    ctx.moveTo((last[0] + pts[0][0]) * 0.5, (last[1] + pts[0][1]) * 0.5);
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k], nxt = pts[(k + 1) % pts.length];
      ctx.quadraticCurveTo(p[0], p[1], (p[0] + nxt[0]) * 0.5, (p[1] + nxt[1]) * 0.5);
    }
    ctx.closePath();
  };

  // Subtle recessed contact shadow in matrix beneath stone
  gdCtx.save();
  gdCtx.translate(cx + 1.2, cy + 1.4);
  gdCtx.rotate(rot);
  gdCtx.fillStyle = 'rgba(18,15,11,0.36)';
  trace(gdCtx);
  gdCtx.fill();
  gdCtx.restore();

  // Natural 3D directional rock gradient + internal mineral grain speckles
  gdCtx.save();
  gdCtx.translate(cx, cy);
  gdCtx.rotate(rot);
  const [cr, cg, cb] = palette;
  const maxR = Math.max(rx, ry, 2);
  const grad = gdCtx.createRadialGradient(-rx * 0.25, -ry * 0.25, maxR * 0.1, 0, 0, maxR * 1.15);
  grad.addColorStop(0, `rgb(${clamp255(cr + 28)},${clamp255(cg + 26)},${clamp255(cb + 24)})`);
  grad.addColorStop(0.65, `rgb(${clamp255(cr)},${clamp255(cg)},${clamp255(cb)})`);
  grad.addColorStop(1, `rgb(${clamp255(cr - 32)},${clamp255(cg - 30)},${clamp255(cb - 28)})`);
  gdCtx.fillStyle = grad;
  trace(gdCtx);
  gdCtx.fill();

  // Subtle internal granite/quartzite speckles on larger pebbles
  if (maxR > 4) {
    gdCtx.clip();
    for (let s = 0; s < 5; s++) {
      gdCtx.fillStyle = s % 2 ? 'rgba(24,22,20,0.28)' : 'rgba(240,236,225,0.26)';
      gdCtx.fillRect((rng() - 0.5) * rx * 1.4, (rng() - 0.5) * ry * 1.4, 1.5, 1.5);
    }
  }
  gdCtx.restore();

  if (gbCtx) {
    gbCtx.save();
    gbCtx.translate(cx, cy);
    gbCtx.rotate(rot);
    gbCtx.fillStyle = 'rgb(186,186,186)';
    trace(gbCtx);
    gbCtx.fill();
    gbCtx.restore();
  }
}

const GRAVEL_ROCKS = [
  [162, 152, 140], // buff quartzite
  [178, 154, 146], // pink granite
  [124, 122, 118], // medium grey limestone/chert
  [68, 66, 64],    // dark charcoal chert/shale
  [148, 130, 108], // tan sandstone
  [192, 186, 174], // milky quartz
  [118, 96, 84],   // reddish-brown ironstone/granite
  [92, 94, 90]     // dark grey basalt/gabbro
];

function drawDiscreteOverlays(gdCtx, gbCtx, W, H, segs, tubeTop, tubeLen, seed) {
  const rng = makeRng(seed + 99);
  const sX = W / 256, sY = H / 512;

  for (const seg of segs) {
    if (seg.base <= tubeTop || seg.top >= tubeTop + tubeLen) continue;
    const y0 = Math.max(0, ((seg.top - tubeTop) / tubeLen) * H);
    const y1 = Math.min(H, ((seg.base - tubeTop) / tubeLen) * H);
    const span = y1 - y0;
    if (span < 3) continue;

    const c = seg.code;
    const isBrec = c === 'TCB' || c === 'FCB' || c === 'MCB' || c === 'COL';
    const isGravelHost = c === 'PFSG' || c === 'PFG' || c === 'PGTS' || c === 'PGT' || c === 'PGTC' || c === 'HC' || c === 'PGC';
    const isBurrowed = c === 'TFS' || c === 'TCTF' || c === 'USF' || c === 'LSF' || c === 'MSF' || c === 'OFM'
      || c === 'KCW' || c === 'KCC' || c === 'KCC3' || c === 'KCC4' || c === 'KCC5' || c === 'KCB1' || c === 'KCB3';
    const isRooted = c === 'PM' || c === 'HF';
    const isCoarse = c === 'FCC' || c === 'TCFC';
    const isFossil = c === 'BIOMIC' || c === 'DW_R';

    // 1. HO (Muskeg / Peat): dense dark fibrous strands + scattered natural woody twigs/branches
    if (c === 'HO') {
      // Fine interwoven peat fibers
      const fibCount = Math.max(40, Math.round((span / H) * 320));
      for (let i = 0; i < fibCount; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        const len = (6 + rng() * 18) * sX;
        const ang = (rng() - 0.5) * 2.4;
        gdCtx.strokeStyle = rng() > 0.45 ? 'rgba(52,38,26,0.58)' : 'rgba(12,10,8,0.68)';
        gdCtx.lineWidth = 0.7 + rng() * 1.1;
        gdCtx.beginPath();
        gdCtx.moveTo(cx, cy);
        gdCtx.quadraticCurveTo(cx + Math.cos(ang) * len * 0.5, cy + Math.sin(ang) * len * 0.5 + (rng() - 0.5) * 5, cx + Math.cos(ang) * len, cy + Math.sin(ang) * len);
        gdCtx.stroke();
      }
      // Occasional natural twigs & woody branches (not too many!)
      const twigCount = Math.max(2, Math.round((span / H) * 9));
      for (let i = 0; i < twigCount; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        const len = (18 + rng() * 34) * sX;
        const ang = (rng() - 0.5) * 1.8;
        const thick = (2.2 + rng() * 3.0) * sX;
        const ex = cx + Math.cos(ang) * len, ey = cy + Math.sin(ang) * len;
        const mx = (cx + ex) * 0.5 + (rng() - 0.5) * 6, my = (cy + ey) * 0.5 + (rng() - 0.5) * 6;

        // Shadow
        gdCtx.strokeStyle = 'rgba(6,5,4,0.65)';
        gdCtx.lineWidth = thick + 1.4;
        gdCtx.lineCap = 'round';
        gdCtx.beginPath(); gdCtx.moveTo(cx + 1, cy + 1.5); gdCtx.quadraticCurveTo(mx + 1, my + 1.5, ex + 1, ey + 1.5); gdCtx.stroke();
        // Bark body
        gdCtx.strokeStyle = rng() > 0.5 ? '#5c432d' : '#73563a';
        gdCtx.lineWidth = thick;
        gdCtx.beginPath(); gdCtx.moveTo(cx, cy); gdCtx.quadraticCurveTo(mx, my, ex, ey); gdCtx.stroke();
        // Wood highlight streak
        gdCtx.strokeStyle = 'rgba(154,122,86,0.55)';
        gdCtx.lineWidth = thick * 0.35;
        gdCtx.beginPath(); gdCtx.moveTo(cx, cy - 0.5); gdCtx.quadraticCurveTo(mx, my - 0.5, ex, ey - 0.5); gdCtx.stroke();

        if (gbCtx) {
          gbCtx.strokeStyle = 'rgb(198,198,198)';
          gbCtx.lineWidth = thick;
          gbCtx.beginPath(); gbCtx.moveTo(cx, cy); gbCtx.quadraticCurveTo(mx, my, ex, ey); gbCtx.stroke();
        }
      }
    }

    // 2. Realistic Multi-Sized Shaded Gravel (PFG, PFSG, PGTS, PGT, PGTC, HC, PGC)
    if (isGravelHost) {
      // Density & size calibrated directly to lithology:
      // PFG = almost all interlocking gravel (>70%); PFSG = heavy gravel (35-50%); PGTS = ~15%; PGT = ~7%; PGTC = ~4%; PGC = rare ~1-2%
      const cfg = {
        PFG:  { count: 520, minR: 3.0, maxR: 13.5, fineGrit: 260 },
        PFSG: { count: 240, minR: 2.5, maxR: 10.5, fineGrit: 140 },
        PGTS: { count: 78,  minR: 2.0, maxR: 7.5,  fineGrit: 45 },
        PGT:  { count: 44,  minR: 1.8, maxR: 6.5,  fineGrit: 25 },
        PGTC: { count: 24,  minR: 1.8, maxR: 5.5,  fineGrit: 12 },
        HC:   { count: 65,  minR: 2.0, maxR: 8.5,  fineGrit: 30 },
        PGC:  { count: 8,   minR: 1.5, maxR: 4.5,  fineGrit: 0 }
      }[c];

      const nFine = Math.round((span / H) * cfg.fineGrit);
      for (let i = 0; i < nFine; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        const pal = GRAVEL_ROCKS[(rng() * GRAVEL_ROCKS.length) | 0];
        const rr = (1.1 + rng() * 2.1) * sX;
        gdCtx.fillStyle = `rgb(${pal[0]},${pal[1]},${pal[2]})`;
        gdCtx.beginPath(); gdCtx.arc(cx, cy, rr, 0, Math.PI * 2); gdCtx.fill();
      }

      const nStones = Math.max(3, Math.round((span / H) * cfg.count));
      for (let i = 0; i < nStones; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        // Power-law size distribution (many small/medium pebbles, fewer large cobbles)
        const uSize = Math.pow(rng(), 1.6);
        const rx = (cfg.minR + uSize * (cfg.maxR - cfg.minR)) * sX;
        const ry = rx * (0.62 + rng() * 0.55) * (sY / sX);
        const rot = rng() * Math.PI * 2;
        const pal = GRAVEL_ROCKS[(rng() * GRAVEL_ROCKS.length) | 0];

        for (const ox of [0, -W, W]) {
          if (cx + ox + rx * 1.4 < 0 || cx + ox - rx * 1.4 > W) continue;
          drawFacetedStone(gdCtx, gbCtx, cx + ox, cy, rx, ry, rot, pal, rng);
        }
      }
    }

    // 3. Mud-Clast Breccias & Collapse Breccia (TCB, FCB, MCB, COL)
    if (isBrec) {
      const count = Math.max(12, Math.round((span / H) * 145));
      for (let i = 0; i < count; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        const rx = (5 + rng() * 14) * sX;
        const ry = (4 + rng() * 10) * sY;
        const rot = (rng() - 0.5) * 1.4;
        const baseVal = c === 'COL' ? 182 + ((rng() * 22) | 0) : 126 + ((rng() * 26) | 0);
        const pal = [baseVal, baseVal + 2, baseVal - 3];

        for (const ox of [0, -W, W]) {
          if (cx + ox + rx * 1.3 < 0 || cx + ox - rx * 1.3 > W) continue;
          drawFacetedStone(gdCtx, gbCtx, cx + ox, cy, rx, ry, rot, pal, rng);
        }
      }
    }

    if (isBurrowed) {
      const isKc = c.startsWith('KC');
      const count = Math.max(8, Math.round((span / H) * (c === 'MSF' ? 120 : isKc ? 65 : 75)));
      for (let i = 0; i < count; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        const rx = (2 + rng() * 3.5) * sX;
        const ry = (1.6 + rng() * 2.8) * sY;
        const sandFill = rng() > 0.35;
        gdCtx.save();
        if (isKc) {
          gdCtx.fillStyle = sandFill ? 'rgba(54,66,55,0.72)' : 'rgba(32,35,37,0.75)';
          gdCtx.strokeStyle = 'rgba(20,22,24,0.42)';
        } else {
          gdCtx.fillStyle = sandFill ? 'rgba(88,68,48,0.75)' : 'rgba(154,156,149,0.78)';
          gdCtx.strokeStyle = sandFill ? 'rgba(150,152,147,0.55)' : 'rgba(54,42,32,0.45)';
        }
        gdCtx.lineWidth = 0.85;
        gdCtx.beginPath();
        gdCtx.ellipse(cx, cy, rx, ry, (rng() - 0.5) * 0.6, 0, Math.PI * 2);
        gdCtx.fill();
        gdCtx.stroke();
        gdCtx.restore();
      }
    }

    if (isRooted) {
      const count = Math.max(6, Math.round((span / H) * 38));
      gdCtx.strokeStyle = 'rgba(56,50,42,0.44)';
      gdCtx.lineWidth = 1.0;
      for (let i = 0; i < count; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        gdCtx.beginPath();
        gdCtx.moveTo(cx, cy);
        gdCtx.quadraticCurveTo(cx + (rng() - 0.5) * 10, cy + 5 + rng() * 10, cx + (rng() - 0.5) * 14, cy + 12 + rng() * 16);
        gdCtx.stroke();
      }
    }

    if (isCoarse) {
      const count = Math.max(10, Math.round((span / H) * 70));
      for (let i = 0; i < count; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        const rad = (1.2 + rng() * 2.4) * sX;
        gdCtx.fillStyle = rng() > 0.4 ? 'rgba(198,188,170,0.76)' : 'rgba(132,124,110,0.78)';
        gdCtx.beginPath();
        gdCtx.arc(cx, cy, rad, 0, Math.PI * 2);
        gdCtx.fill();
      }
    }

    if (isFossil) {
      const count = Math.max(10, Math.round((span / H) * 75));
      gdCtx.strokeStyle = 'rgba(242,244,238,0.82)';
      gdCtx.lineWidth = 1.4;
      for (let i = 0; i < count; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        const rad = 2.5 + rng() * 5;
        const a0 = rng() * Math.PI * 2;
        gdCtx.beginPath();
        gdCtx.arc(cx, cy, rad, a0, a0 + 1.2 + rng() * 1.4);
        gdCtx.stroke();
      }
    }
  }
}

/**
 * High-speed procedural geology texture generator (~20-30ms per tube!).
 */
export function generateTubeTextures(dataset, tube) {
  const W = 256;
  const H = 512;
  const seed = Math.round(tube.top * 100) + 17;

  const geoDiff = document.createElement('canvas'); geoDiff.width = W; geoDiff.height = H;
  const gdCtx = geoDiff.getContext('2d'); const gdImg = gdCtx.createImageData(W, H);

  const geoBump = document.createElement('canvas'); geoBump.width = W; geoBump.height = H;
  const gbCtx = geoBump.getContext('2d'); const gbImg = gbCtx.createImageData(W, H);

  const geoRough = document.createElement('canvas'); geoRough.width = W; geoRough.height = H;
  const grCtx = geoRough.getContext('2d'); const grImg = grCtx.createImageData(W, H);

  const mudDiff = document.createElement('canvas'); mudDiff.width = W; mudDiff.height = H;
  const mdCtx = mudDiff.getContext('2d'); const mdImg = mdCtx.createImageData(W, H);

  const mudBump = document.createElement('canvas'); mudBump.width = W; mudBump.height = H;
  const mbCtx = mudBump.getContext('2d'); const mbImg = mbCtx.createImageData(W, H);

  // Precompute cos/sin lookup table for circumference u (zero trig inside pixel loop!)
  const cosU = new Float32Array(W);
  const sinU = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const ang = (x / W) * Math.PI * 2;
    cosU[x] = Math.cos(ang);
    sinU[x] = Math.sin(ang);
  }

  // Precompute per-row geological properties
  const rowMeta = new Array(H);
  for (let y = 0; y < H; y++) {
    const depth = tube.top + (y / (H - 1)) * tube.length;
    const seg = getTruthAt(dataset, depth);
    const res = sampleCurveAt(dataset.curves, 'RTAO', depth);
    const code = seg ? seg.code : 'TCS';
    const meta = getFaciesMeta(code, dataset.scheme);
    const qual = seg ? seg.qual : '';
    const legend = seg ? seg.legend : '';
    const desc = seg ? seg.desc : '';
    const isInd = qual === 'IND' || /SANDSTONE/i.test(desc);
    const isWater = qual === 'W' || /WATER/i.test(desc) || (isFinite(res) && res < 12 && meta.g === 'S');
    const rich = legend === 'ROS' || (isFinite(res) && res > 55 && !isWater);
    rowMeta[y] = { code, meta, isInd, isWater, rich };
  }

  const dData = gdImg.data, bData = gbImg.data, rData = grImg.data;
  const mData = mdImg.data, mbData = mbImg.data;

  for (let y = 0; y < H; y++) {
    const rm = rowMeta[y];
    const v = y / H;
    const yShift = (y + seed * 7) & 255;
    const yHalf = ((y >> 1) + seed) & 255;

    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const cu = cosU[x], su = sinU[x];
      const grain = hash2d(x + seed * 3, yShift);
      const grain2 = hash2d((x >> 1) + seed, yHalf);

      const [r, gg, b, bv, rv] = sampleFaciesPixel(rm, cu, su, v, grain, grain2, seed);
      dData[idx] = clamp255(r);
      dData[idx + 1] = clamp255(gg);
      dData[idx + 2] = clamp255(b);
      dData[idx + 3] = 255;

      const bvc = clamp255(bv);
      bData[idx] = bvc; bData[idx + 1] = bvc; bData[idx + 2] = bvc; bData[idx + 3] = 255;

      const rvc = clamp255(rv);
      rData[idx] = rvc; rData[idx + 1] = rvc; rData[idx + 2] = rvc; rData[idx + 3] = 255;

      // Mud-cake crust pixel (fast single-pass!)
      const n1 = fbmCylFast(cu, su, v, 2.8, 12, seed + 41, 2);
      const streak = noise3Fast(cu * 7 + seed, v * 4.5, su * 7);
      const sm = Math.max(0, (streak - 0.56) * 1.9);
      let mr = 96 + (134 - 96) * n1;
      let mg = 88 + (124 - 88) * n1;
      let mb = 76 + (108 - 76) * n1;
      mr = mr + (54 - mr) * sm + (grain - 0.5) * 16;
      mg = mg + (45 - mg) * sm + (grain - 0.5) * 15;
      mb = mb + (36 - mb) * sm + (grain - 0.5) * 14;
      mData[idx] = clamp255(mr);
      mData[idx + 1] = clamp255(mg);
      mData[idx + 2] = clamp255(mb);
      mData[idx + 3] = 255;

      const mbv = clamp255(120 + (n1 - 0.5) * 65 + (streak - 0.5) * 45 + (grain - 0.5) * 30);
      mbData[idx] = mbv; mbData[idx + 1] = mbv; mbData[idx + 2] = mbv; mbData[idx + 3] = 255;
    }
  }

  gdCtx.putImageData(gdImg, 0, 0);
  gbCtx.putImageData(gbImg, 0, 0);
  grCtx.putImageData(grImg, 0, 0);
  mdCtx.putImageData(mdImg, 0, 0);
  mbCtx.putImageData(mbImg, 0, 0);

  drawDiscreteOverlays(gdCtx, gbCtx, W, H, dataset.truth, tube.top, tube.length, seed);
  return { geoDiff, geoBump, geoRough, mudDiff, mudBump };
}

/**
 * Renders a crisp horizontal slabbed core preview swatch for the Facies Inspector sidebar!
 * Compact 110x36 size renders ~4x faster and stays razor-sharp inside 78x30 list thumbnails.
 */
export function renderFaciesSwatchCanvas(facies, { rich = true, isWater = false, isInd = false } = {}) {
  const W = 110;
  const H = 36;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(W, H);
  const data = img.data;

  const rm = { code: facies.c, meta: facies, isInd, isWater, rich };
  const seed = facies.c.split('').reduce((a, ch) => a + ch.charCodeAt(0) * 17, 31);

  for (let y = 0; y < H; y++) {
    const u = 0.25 + (y / H) * 0.5;
    const ang = u * Math.PI * 2;
    const cu = Math.cos(ang), su = Math.sin(ang);
    const edgeShade = 1.0 - Math.pow((y / H - 0.5) * 2, 4) * 0.22;

    for (let x = 0; x < W; x++) {
      const v = x / W;
      const grain = hash2d(x + seed, y + seed * 3);
      const grain2 = hash2d((x >> 1) + seed, (y >> 1) + seed);
      const [r, g, b] = sampleFaciesPixel(rm, cu, su, v * 0.45, grain, grain2, seed);
      const idx = (y * W + x) * 4;
      data[idx] = clamp255(r * edgeShade);
      data[idx + 1] = clamp255(g * edgeShade);
      data[idx + 2] = clamp255(b * edgeShade);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  ctx.save();
  ctx.translate(0, H);
  ctx.rotate(-Math.PI / 2);
  drawDiscreteOverlays(ctx, null, H, W, [{ top: 0, base: 1, code: facies.c }], 0, 1, seed);
  ctx.restore();

  return c;
}

/**
 * Generates fresh internal fracture-face textures (diffuse, bump, roughness) when breaking a core in half!
 * Plastic/sheared clays (KCB2, KCA, KCC1, KCC2, KCC6, PGC, PSOL_J, SMS, PM) reveal gleaming striated SLICKENSIDES!
 */
export function generateFractureTextures(facies, { rich = true, isWater = false, isInd = false } = {}) {
  const S = 192;
  const diff = document.createElement('canvas'); diff.width = S; diff.height = S;
  const dCtx = diff.getContext('2d'); const dImg = dCtx.createImageData(S, S);

  const bump = document.createElement('canvas'); bump.width = S; bump.height = S;
  const bCtx = bump.getContext('2d'); const bImg = bCtx.createImageData(S, S);

  const rough = document.createElement('canvas'); rough.width = S; rough.height = S;
  const rCtx = rough.getContext('2d'); const rImg = rCtx.createImageData(S, S);

  const c = facies.c;
  const isSlick = c === 'KCB2' || c === 'KCA' || c === 'KCC1' || c === 'KCC2' || c === 'KCC6'
    || c === 'PGC' || c === 'PGKC' || c === 'PSOL_J' || c === 'PSOL_I' || c === 'SMS' || c === 'PM' || c === 'KCE' || c === 'PGTC';
  const rm = { code: c, meta: facies, isInd, isWater, rich };
  const seed = c.split('').reduce((a, ch) => a + ch.charCodeAt(0) * 19, 73);

  const dd = dImg.data, bd = bImg.data, rd = rImg.data;
  for (let y = 0; y < S; y++) {
    const ny = y / S;
    for (let x = 0; x < S; x++) {
      const nx = x / S;
      const idx = (y * S + x) * 4;
      const grain = hash2d(x + seed, y + seed * 5);
      const grain2 = hash2d((x >> 1) + seed, (y >> 1) + seed);
      const ang = nx * Math.PI * 2;
      let [r, g, b, bv, rv] = sampleFaciesPixel(rm, Math.cos(ang), Math.sin(ang), ny * 0.35, grain, grain2, seed);

      if (isSlick) {
        // Gleaming parallel-striated SLICKENSIDE shear plane!
        const shearAxis = nx * 0.82 + ny * 0.57;
        const crossAxis = -nx * 0.57 + ny * 0.82;
        const stria = Math.sin((crossAxis * 145 + noise2(shearAxis * 6, crossAxis * 12) * 3.0) * Math.PI);
        const facet = noise2(nx * 5 + seed, ny * 5);
        const polish = Math.max(0, Math.min(1, 0.55 + stria * 0.35 + (facet - 0.5) * 0.5));
        // Mirror-like polish glint & low roughness (28-55) across slickenside striations!
        r += polish * 26;
        g += polish * 28;
        b += polish * 30;
        bv = 128 + stria * 38 + (facet - 0.5) * 40;
        rv = 26 + (1 - polish) * 52;
      } else {
        // Fresh stepped granular / hackly rock fracture relief
        const stepF = noise2(nx * 9 + seed, ny * 9);
        bv = 128 + (stepF - 0.5) * 95 + (grain - 0.5) * 48;
      }

      dd[idx] = clamp255(r); dd[idx + 1] = clamp255(g); dd[idx + 2] = clamp255(b); dd[idx + 3] = 255;
      const bvc = clamp255(bv); bd[idx] = bvc; bd[idx + 1] = bvc; bd[idx + 2] = bvc; bd[idx + 3] = 255;
      const rvc = clamp255(rv); rd[idx] = rvc; rd[idx + 1] = rvc; rd[idx + 2] = rvc; rd[idx + 3] = 255;
    }
  }

  dCtx.putImageData(dImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  return { diff, bump, rough, isSlick };
}

export function generatePvcLabelCanvas(holeId, tube) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 256;
  const g = c.getContext('2d');

  g.fillStyle = '#e7e4db';
  g.fillRect(0, 0, c.width, c.height);

  for (let i = 0; i < 120; i++) {
    g.fillStyle = i % 2 === 0 ? 'rgba(95,86,72,0.055)' : 'rgba(255,255,255,0.12)';
    g.fillRect(Math.random() * c.width, Math.random() * c.height, 40 + Math.random() * 140, 2 + Math.random() * 5);
  }

  g.fillStyle = '#1f2329';
  g.font = 'bold 28px "JetBrains Mono", monospace';
  g.fillText(`${holeId}   TUBE ${tube.index + 1}`, 42, 118);
  g.font = 'bold 34px "JetBrains Mono", monospace';
  g.fillText(`TOP ${tube.top.toFixed(2)} m  ──────>  BASE ${tube.base.toFixed(2)} m`, 42, 164);

  g.strokeStyle = '#c15f3c';
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(860, 110); g.lineTo(960, 110); g.lineTo(938, 92);
  g.moveTo(960, 110); g.lineTo(938, 128);
  g.stroke();
  g.fillStyle = '#c15f3c';
  g.font = 'bold 20px Inter, sans-serif';
  g.fillText('DOWNHOLE', 855, 84);

  return c;
}

/**
 * High-legibility Lufkin / Stanley steel metric core-shack tape measure texture.
 * Aspect-compensated crisp digits, high-contrast TOP/BASE end depth badges,
 * and proportional 5mm / 1cm / 5cm / 10cm / 1m ticks.
 */
export function generateRulerCanvas(tube, planeW = null, planeH = 0.052) {
  const c = document.createElement('canvas');
  c.width = 3072;
  c.height = 160;
  const g = c.getContext('2d');

  // Exact horizontal text scale so digits are 1:1 un-squished on any tube length (0.80m or 1.50m)
  const physW = planeW || Math.max(0.2, tube.length || 1.5);
  const physH = planeH || 0.052;
  const textScaleX = Math.min(1.15, Math.max(0.55, (c.width / c.height) / (physW / physH)));

  // Bright, high-contrast satin yellow steel tape blade
  const bg = g.createLinearGradient(0, 0, 0, c.height);
  bg.addColorStop(0.0, '#d8b738');
  bg.addColorStop(0.06, '#f6e068');
  bg.addColorStop(0.30, '#fff094');
  bg.addColorStop(0.72, '#f5dc62');
  bg.addColorStop(0.94, '#e5c644');
  bg.addColorStop(1.0, '#b59424');
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);

  // Subtle horizontal brushed-metal micro-grain
  g.fillStyle = 'rgba(255,255,255,0.10)';
  for (let y = 16; y < c.height - 16; y += 8) g.fillRect(0, y, c.width, 1.5);

  // Crisp dark bevel lines along top & bottom edges
  g.fillStyle = '#2d2718';
  g.fillRect(0, 0, c.width, 4);
  g.fillRect(0, c.height - 4, c.width, 4);

  const cmCount = Math.max(1, Math.round(tube.length * 100));
  const stepMm = cmCount <= 160 ? 5 : 10;
  const totalMm = cmCount * 10;
  const pxPerMm = c.width / totalMm;

  // Measure high-contrast TOP and BASE end badges first so interior labels never collide with them
  const topLabel = `${tube.top.toFixed(2)}m`;
  const baseLabel = `${tube.base.toFixed(2)}m`;
  g.font = '800 44px "JetBrains Mono", monospace';
  const topBadgeW = Math.ceil((g.measureText(topLabel).width + 36) * textScaleX);
  const baseBadgeW = Math.ceil((g.measureText(baseLabel).width + 36) * textScaleX);
  const safeLeftPx = topBadgeW + 24;
  const safeRightPx = c.width - baseBadgeW - 24;

  for (let mm = 0; mm <= totalMm; mm += stepMm) {
    const x = mm * pxPerMm;
    const absMm = Math.round(tube.top * 1000) + mm;
    const is1000 = absMm % 1000 === 0; // whole meter
    const is100 = absMm % 100 === 0;   // 10 cm
    const is50 = absMm % 50 === 0;     // 5 cm
    const is10 = absMm % 10 === 0;     // 1 cm

    let tickH = 16;
    let lw = 1.4;
    let col = '#1b1812';

    if (is1000) { tickH = 62; lw = 4.4; col = '#b91c1c'; }
    else if (is100) { tickH = 52; lw = 3.4; col = '#14120e'; }
    else if (is50) { tickH = 38; lw = 2.6; col = '#1a1712'; }
    else if (is10) { tickH = 26; lw = 1.8; col = '#262219'; }
    else { tickH = 15; lw = 1.1; col = 'rgba(28,24,16,0.58)'; }

    g.strokeStyle = col;
    g.lineWidth = lw;
    g.beginPath();
    g.moveTo(x, 4);
    g.lineTo(x, 4 + tickH);
    g.stroke();

    // Bottom alignment tick every 10 cm
    if (is100) {
      g.beginPath();
      g.moveTo(x, c.height - 4);
      g.lineTo(x, c.height - 18);
      g.stroke();
    }

    // Interior labels (guaranteed clear of left/right end badges!)
    if (is100 && x > safeLeftPx + 36 && x < safeRightPx - 36) {
      const meters = absMm / 1000;
      g.save();
      g.translate(x, 0);
      g.scale(textScaleX, 1.0);
      g.textAlign = 'center';
      if (is1000) {
        // High-contrast red surveyor's whole-meter badge
        const txt = `${meters.toFixed(0)}.0m`;
        g.font = '800 42px "JetBrains Mono", monospace';
        const bw = g.measureText(txt).width + 26;
        g.fillStyle = '#b91c1c';
        g.fillRect(-bw / 2, 72, bw, 58);
        g.strokeStyle = '#ffffff';
        g.lineWidth = 2.5;
        g.strokeRect(-bw / 2 + 1.5, 73.5, bw - 3, 55);
        g.fillStyle = '#ffffff';
        g.fillText(txt, 0, 115);
      } else {
        const cmPart = Math.round((absMm % 1000) / 10);
        if (cmPart % 20 === 0) {
          g.fillStyle = '#11100d';
          g.font = '800 40px "JetBrains Mono", monospace';
          g.fillText(meters.toFixed(2), 0, 116);
        } else {
          g.fillStyle = '#991b1b';
          g.font = '700 34px "JetBrains Mono", monospace';
          g.fillText(`.${String(cmPart).padStart(2, '0')}`, 0, 113);
        }
      }
      g.restore();
    }
  }

  // High-contrast TOP (left) end badge — crystal clear even zoomed out!
  g.save();
  g.fillStyle = '#181a1f';
  g.fillRect(0, 62, topBadgeW, 88);
  g.fillStyle = '#47945e'; // Matches green TOP cap
  g.fillRect(0, 62, 10, 88);
  g.fillStyle = '#ffd866';
  g.fillRect(0, 62, topBadgeW, 3);
  g.translate(18, 0);
  g.scale(textScaleX, 1.0);
  g.textAlign = 'left';
  g.fillStyle = '#ffffff';
  g.font = '800 44px "JetBrains Mono", monospace';
  g.fillText(topLabel, 0, 121);
  g.restore();

  // High-contrast BASE (right) end badge — crystal clear even zoomed out!
  g.save();
  g.fillStyle = '#181a1f';
  g.fillRect(c.width - baseBadgeW, 62, baseBadgeW, 88);
  g.fillStyle = '#cc4b37'; // Matches red BASE cap
  g.fillRect(c.width - 10, 62, 10, 88);
  g.fillStyle = '#ffd866';
  g.fillRect(c.width - baseBadgeW, 62, baseBadgeW, 3);
  g.translate(c.width - 18, 0);
  g.scale(textScaleX, 1.0);
  g.textAlign = 'right';
  g.fillStyle = '#ffffff';
  g.font = '800 44px "JetBrains Mono", monospace';
  g.fillText(baseLabel, 0, 121);
  g.restore();

  return c;
}
