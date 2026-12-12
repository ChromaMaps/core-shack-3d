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

  // 2. QUATERNARY SPECIFIC UNITS (Muskeg, Dune, Glacio-lacustrine, Outwash, Tills, Rafted blocks)
  if (zCode === 'Q') {
    if (code === 'HO') {
      // Muskeg / Peat: fibrous dark brown-black organic mat
      const fib = fbmCylFast(cu, su, v, 3.2, 65, seed + 1, 2);
      mix(42, 31, 22, 86, 63, 42, fib);
      if (grain > 0.85) mix(r, gg, b, 118, 92, 58, 0.55);
      bump = 122 + (fib - 0.5) * 75 + (grain - 0.5) * 35;
      rough = 232;
      return [r, gg, b, bump, rough];
    }
    if (code === 'HL') {
      // Holocene Lake Bottom: very soft black organic ooze/silt
      const n = fbmCylFast(cu, su, v, 1.5, 40, seed + 2, 2);
      mix(48, 50, 48, 72, 74, 70, n);
      if (grain > 0.96) mix(r, gg, b, 218, 215, 204, 0.7); // tiny white shell fragments
      bump = 124 + (n - 0.5) * 18;
      rough = 132;
      return [r, gg, b, bump, rough];
    }
    if (code === 'HAE' || code === 'PFS' || code === 'PFSG' || code === 'PFG' || code === 'HF' || code === 'PLLS') {
      // Sand Dune (clean pale golden tan), Outwash Sand/Gravel, Alluvium, Lake Shore
      const dip = su * (code === 'HAE' ? 0.022 : 0.012);
      const xb = Math.sin(((v + dip) * 95 + fbmCylFast(cu, su, v, 1.4, 24, seed, 2) * 1.4) * Math.PI);
      if (code === 'HAE') mix(204, 186, 138, 228, 212, 166, 0.5 + 0.25 * xb);
      else if (code === 'PLLS') mix(174, 162, 134, 202, 190, 160, 0.5 + 0.28 * xb);
      else mix(164, 148, 114, 198, 180, 140, 0.5 + 0.28 * xb);
      r += (grain - 0.5) * 32; gg += (grain - 0.5) * 30; b += (grain - 0.5) * 26;
      bump = 132 + (grain - 0.5) * (code === 'PFG' || code === 'PFSG' ? 68 : 48);
      rough = 222;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PLLB') {
      // Glacio-lacustrine Lake Bottom: pinkish-grey to olive-grey varved/laminated clay-silt
      const varve = Math.sin((v * 180 + fbmCylFast(cu, su, v, 1.0, 28, seed, 2) * 0.9) * Math.PI);
      mix(154, 136, 140, 192, 178, 174, 0.5 + 0.42 * varve);
      r += (grain - 0.5) * 12; gg += (grain - 0.5) * 12; b += (grain - 0.5) * 12;
      bump = 128 + varve * 12;
      rough = 152;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGGR') {
      // Rafted Grand Rapids: greenish salt-and-pepper disturbed sand
      const n = fbmCylFast(cu, su, v, 2.8, 34, seed, 2);
      mix(138, 152, 128, 172, 184, 158, n);
      if (grain > 0.88) { r -= 58; gg -= 58; b -= 54; }
      else if (grain < 0.12) { r += 36; gg += 36; b += 32; }
      bump = 132 + (grain - 0.5) * 44;
      rough = 205;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGKC' || code === 'PGC') {
      // Rafted/Lodgement Clearwater grey-green plastic clay
      const n = fbmCylFast(cu, su, v, 2.2, 42, seed, 2);
      mix(106, 118, 120, 136, 148, 148, n);
      r += (grain - 0.5) * 14; gg += (grain - 0.5) * 14; b += (grain - 0.5) * 14;
      bump = 128 + (n - 0.5) * 26;
      rough = 150;
      return [r, gg, b, bump, rough];
    }
    if (code === 'PGKM' || code === 'PGM') {
      // Rafted/Lodgement McMurray bituminous till
      const n = fbmCylFast(cu, su, v, 3.0, 28, seed, 2);
      mix(54, 44, 34, 108, 92, 74, n);
      r += (grain - 0.5) * 26; gg += (grain - 0.5) * 24; b += (grain - 0.5) * 22;
      bump = 132 + (grain - 0.5) * 48;
      rough = 165;
      return [r, gg, b, bump, rough];
    }
    // Tills & Fill (PGTC, PGT, PGTS, FILL, HC, Q)
    const mot = fbmCylFast(cu, su, v, 2.8, 26, seed + 8, 2);
    if (code === 'PGTC') mix(144, 130, 128, 172, 142, 136, mot);
    else if (code === 'PGTS') mix(158, 138, 110, 184, 158, 128, mot);
    else mix(142, 126, 108, 168, 146, 128, mot);
    r += (grain - 0.5) * 26; gg += (grain - 0.5) * 24; b += (grain - 0.5) * 22;
    bump = 128 + (grain - 0.5) * 44;
    rough = 196;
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

  // 4. CLEARWATER FORMATION (KC, KCG..KCW + KCC1-6 & KCB1-3 sub-units)
  if (zCode === 'KC') {
    const dip = su * 0.008;
    const lam = fbmCylFast(cu, su, v + dip, 1.6, 85, seed + 6, 2);
    const fine = fbmCylFast(cu, su, v + dip, 1.2, 190, seed + 19, 2);
    const glaucSand = (code === 'KCD' || code === 'KCW' || code === 'KCF' || code === 'KCB' || code === 'KCB3' || code === 'KCB1');
    const darkFissile = (code === 'KCE' || code === 'KCC1' || code === 'KCC6' || code === 'KCB2');
    const siltyBurrowed = (code === 'KCC3' || code === 'KCC5' || code === 'KCC4');

    if (glaucSand) {
      const bed = Math.sin(((v + dip) * (code === 'KCB1' ? 125 : 105) + lam * 1.4) * Math.PI);
      const clayCut = (code === 'KCD' || code === 'KCW' || code === 'KCB1') ? 0.36 : 0.14;
      if (bed > clayCut) {
        mix(72, 80, 78, 100, 108, 104, lam);
        rough = 150;
      } else {
        // Distinct olive/emerald glauconitic fine sand
        mix(80, 124, 82, 128, 164, 110, lam);
        if (grain > 0.83) { r -= 34; gg += 14; b -= 26; }
        rough = 192;
      }
    } else if (darkFissile) {
      // Low-density dark grey to black fissile marine shale/clay (KCE, KCC1, KCC6, KCB2)
      mix(48, 52, 54, 76, 82, 82, lam);
      if (fine > 0.82) mix(r, gg, b, 118, 126, 122, 0.45);
      rough = 136;
    } else if (siltyBurrowed) {
      // Burrowed medium grey clayey silt with pale silt & green glauconitic lenses (KCC3, KCC4, KCC5)
      const pale = code === 'KCC3' || code === 'KCC5';
      mix(pale ? 106 : 86, pale ? 114 : 94, pale ? 112 : 94, pale ? 142 : 122, pale ? 148 : 130, pale ? 144 : 126, lam);
      if (fine > 0.72) mix(r, gg, b, 134, 158, 130, 0.55); // glauconitic silt streaks
      rough = 158;
    } else {
      // KCA, KCC, KCC2, KCG, KC: medium-to-dark grey marine clay with subtle glauconitic wisps
      const dark = code === 'KCA' || code === 'KCC2' || code === 'KCC';
      mix(dark ? 74 : 114, dark ? 80 : 120, dark ? 82 : 116, dark ? 104 : 146, dark ? 110 : 152, dark ? 110 : 144, lam);
      if (lam > 0.76) mix(r, gg, b, 116, 146, 110, 0.55);
      rough = 148;
    }
    r += (grain - 0.5) * 14; gg += (grain - 0.5) * 14; b += (grain - 0.5) * 13;
    bump = 128 + (grain - 0.5) * 28;
    return [r, gg, b, bump, rough];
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

function drawDiscreteOverlays(gdCtx, gbCtx, W, H, segs, tubeTop, tubeLen, seed) {
  const rng = makeRng(seed + 99);
  for (const seg of segs) {
    if (seg.base <= tubeTop || seg.top >= tubeTop + tubeLen) continue;
    const y0 = Math.max(0, ((seg.top - tubeTop) / tubeLen) * H);
    const y1 = Math.min(H, ((seg.base - tubeTop) / tubeLen) * H);
    const span = y1 - y0;
    if (span < 3) continue;

    const c = seg.code;
    const isBrec = c === 'TCB' || c === 'FCB' || c === 'MCB' || c === 'COL';
    const isTill = c === 'PGTS' || c === 'PGTC' || c === 'PGT' || c === 'PFSG' || c === 'PFG' || c === 'HC' || c === 'FILL';
    const isBurrowed = c === 'TFS' || c === 'TCTF' || c === 'USF' || c === 'LSF' || c === 'MSF' || c === 'OFM'
      || c === 'KCW' || c === 'KCC' || c === 'KCC3' || c === 'KCC4' || c === 'KCC5' || c === 'KCB1' || c === 'KCB3';
    const isRooted = c === 'PM' || c === 'HF';
    const isCoarse = c === 'FCC' || c === 'TCFC';
    const isFossil = c === 'BIOMIC' || c === 'DW_R';

    if (isBrec || isTill) {
      const count = Math.max(10, Math.round((span / H) * (isBrec ? 145 : (c === 'PFG' ? 160 : 85))));
      for (let i = 0; i < count; i++) {
        const cx = rng() * W;
        const cy = y0 + rng() * span;
        const rx = (isBrec ? 5 + rng() * 14 : (c === 'PFG' || c === 'PFSG' ? 3 + rng() * 8 : 2 + rng() * 6)) * (W / 256);
        const ry = (isBrec ? 4 + rng() * 10 : (c === 'PFG' || c === 'PFSG' ? 3 + rng() * 7 : 2 + rng() * 5)) * (H / 512);
        const rot = (rng() - 0.5) * 1.4;
        const col = c === 'COL'
          ? `rgb(${182 + ((rng() * 24) | 0)}, ${186 + ((rng() * 22) | 0)}, ${180 + ((rng() * 22) | 0)})`
          : isBrec
            ? `rgb(${128 + ((rng() * 26) | 0)}, ${130 + ((rng() * 25) | 0)}, ${124 + ((rng() * 24) | 0)})`
            : rng() > 0.65 ? 'rgb(198,176,166)' : rng() > 0.3 ? 'rgb(172,168,160)' : 'rgb(74,70,66)';

        for (const ox of [0, -W, W]) {
          if (cx + ox + rx < 0 || cx + ox - rx > W) continue;
          gdCtx.save();
          gdCtx.translate(cx + ox, cy);
          gdCtx.rotate(rot);
          gdCtx.fillStyle = col;
          gdCtx.strokeStyle = 'rgba(22,18,14,0.52)';
          gdCtx.lineWidth = 1.1;
          gdCtx.beginPath();
          gdCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
          gdCtx.fill();
          gdCtx.stroke();
          gdCtx.restore();

          if (gbCtx) {
            gbCtx.save();
            gbCtx.translate(cx + ox, cy);
            gbCtx.rotate(rot);
            gbCtx.fillStyle = 'rgb(174,174,174)';
            gbCtx.beginPath();
            gbCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
            gbCtx.fill();
            gbCtx.restore();
          }
        }
      }
    }

    if (isBurrowed) {
      const count = Math.max(8, Math.round((span / H) * (c === 'MSF' ? 120 : 75)));
      for (let i = 0; i < count; i++) {
        const cx = rng() * W, cy = y0 + rng() * span;
        const rx = (2 + rng() * 3.5) * (W / 256);
        const ry = (1.6 + rng() * 2.8) * (H / 512);
        const sandFill = rng() > 0.35;
        gdCtx.save();
        gdCtx.fillStyle = sandFill ? 'rgba(88,68,48,0.75)' : 'rgba(154,156,149,0.78)';
        gdCtx.strokeStyle = sandFill ? 'rgba(150,152,147,0.55)' : 'rgba(54,42,32,0.45)';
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
        const rad = (1.2 + rng() * 2.4) * (W / 256);
        gdCtx.fillStyle = rng() > 0.4 ? 'rgba(198,188,170,0.76)' : 'rgba(132,124,110,0.78)';
        gdCtx.beginPath();
        gdCtx.arc(cx, cy, rad, 0, Math.PI * 2);
        gdCtx.fill();
      }
    }

    if (isFossil) {
      // Curved pale calcite brachiopod / crinoid skeletal fragments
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
 * Renders a crisp horizontal slabbed core preview swatch for the Facies Inspector Contact Sheet!
 */
export function renderFaciesSwatchCanvas(facies, { rich = true, isWater = false, isInd = false } = {}) {
  const W = 220; // length axis (left -> right)
  const H = 64;  // width across the slabbed core face
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(W, H);
  const data = img.data;

  const rm = { code: facies.c, meta: facies, isInd, isWater, rich };
  const seed = facies.c.split('').reduce((a, ch) => a + ch.charCodeAt(0) * 17, 31);

  for (let y = 0; y < H; y++) {
    // Map vertical across the slabbed chord (-0.8..+0.8 around top of cylinder)
    const u = 0.25 + (y / H) * 0.5;
    const ang = u * Math.PI * 2;
    const cu = Math.cos(ang), su = Math.sin(ang);
    // Subtle cylindrical edge shading so the swatch reads as a real slabbed core tube!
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

  // Rotate context 90 deg to draw discrete overlays (clasts/burrows/pebbles/fossils) cleanly along length!
  ctx.save();
  ctx.translate(0, H);
  ctx.rotate(-Math.PI / 2);
  drawDiscreteOverlays(ctx, null, H, W, [{ top: 0, base: 1, code: facies.c }], 0, 1, seed);
  ctx.restore();

  return c;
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
 * Realistic Lufkin / Stanley steel metric core-shack tape measure texture.
 * High-resolution proportional ticks (cm, 5cm, 10cm, red meter badges) with brushed metallic yellow finish.
 */
export function generateRulerCanvas(tube) {
  const c = document.createElement('canvas');
  c.width = 2400;
  c.height = 128;
  const g = c.getContext('2d');

  // Satin yellow steel tape blade gradient with realistic concave sheen
  const bg = g.createLinearGradient(0, 0, 0, c.height);
  bg.addColorStop(0.0, '#c8a62d');
  bg.addColorStop(0.08, '#ebd056');
  bg.addColorStop(0.32, '#f5df78');
  bg.addColorStop(0.65, '#e8cb4e');
  bg.addColorStop(0.92, '#d9b93b');
  bg.addColorStop(1.0, '#a88820');
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);

  // Subtle horizontal brushed-metal micro-grain
  g.fillStyle = 'rgba(255,255,255,0.08)';
  for (let y = 14; y < c.height - 14; y += 6) g.fillRect(0, y, c.width, 1);

  // Crisp steel dark bevel lines along top & bottom edges
  g.fillStyle = '#3c3420';
  g.fillRect(0, 0, c.width, 3);
  g.fillRect(0, c.height - 3, c.width, 3);

  const cmCount = Math.max(1, Math.round(tube.length * 100));
  const pxPerCm = c.width / cmCount;

  // Fine 5 mm half-cm ticks (when tube length <= 1.6 m)
  const stepMm = cmCount <= 160 ? 5 : 10;
  const totalMm = cmCount * 10;
  const pxPerMm = c.width / totalMm;

  for (let mm = 0; mm <= totalMm; mm += stepMm) {
    const x = mm * pxPerMm;
    const absMm = Math.round(tube.top * 1000) + mm;
    const is1000 = absMm % 1000 === 0; // whole meter!
    const is100 = absMm % 100 === 0;   // 10 cm
    const is50 = absMm % 50 === 0;     // 5 cm
    const is10 = absMm % 10 === 0;     // 1 cm

    let tickH = 14;
    let lw = 1.1;
    let col = '#1b1915';

    if (is1000) { tickH = 54; lw = 3.2; col = '#b22222'; }
    else if (is100) { tickH = 44; lw = 2.6; col = '#181612'; }
    else if (is50) { tickH = 32; lw = 2.0; col = '#1c1a15'; }
    else if (is10) { tickH = 22; lw = 1.4; col = '#2a261e'; }
    else { tickH = 13; lw = 0.9; col = 'rgba(30,26,18,0.6)'; }

    g.strokeStyle = col;
    g.lineWidth = lw;
    g.beginPath();
    g.moveTo(x, 3);
    g.lineTo(x, 3 + tickH);
    g.stroke();

    // Subtle bottom mirror ticks every 10 cm
    if (is100) {
      g.beginPath();
      g.moveTo(x, c.height - 3);
      g.lineTo(x, c.height - 15);
      g.stroke();
    }

    // Crisp un-squished labels (canvas aspect 2400x128 vs 1.50m x 0.044m -> ~1.6x horizontal stretch on plane,
    // so drawing with ctx.scale(0.68, 1) compensates aspect ratio for razor-sharp natural digits!)
    if (is100 && mm >= 45 && mm <= totalMm - 45) {
      const meters = absMm / 1000;
      g.save();
      g.translate(x, 0);
      g.scale(0.66, 1.0);
      g.textAlign = 'center';
      if (is1000) {
        // Red surveyor's whole-meter badge
        g.fillStyle = '#b22222';
        g.fillRect(-52, 58, 104, 44);
        g.fillStyle = '#ffffff';
        g.font = '700 32px "JetBrains Mono", monospace';
        g.fillText(`${meters.toFixed(0)}.0m`, 0, 91);
      } else {
        const cmPart = Math.round((absMm % 1000) / 10);
        // Show full depth every 20 cm and crisp ".10" / ".30" on odd 10 cm ticks
        if (cmPart % 20 === 0) {
          g.fillStyle = '#141210';
          g.font = '700 30px "JetBrains Mono", monospace';
          g.fillText(meters.toFixed(2), 0, 92);
        } else {
          g.fillStyle = '#8b261d';
          g.font = '600 24px "JetBrains Mono", monospace';
          g.fillText(`.${String(cmPart).padStart(2, '0')}`, 0, 89);
        }
      }
      g.restore();
    }
  }

  // Crisp left/right end depth markers
  g.save();
  g.translate(10, 0);
  g.scale(0.66, 1.0);
  g.textAlign = 'left';
  g.fillStyle = '#141210';
  g.font = '700 27px "JetBrains Mono", monospace';
  g.fillText(`${tube.top.toFixed(2)}m`, 0, 92);
  g.restore();

  g.save();
  g.translate(c.width - 10, 0);
  g.scale(0.66, 1.0);
  g.textAlign = 'right';
  g.fillStyle = '#141210';
  g.font = '700 27px "JetBrains Mono", monospace';
  g.fillText(`${tube.base.toFixed(2)}m`, 0, 92);
  g.restore();

  return c;
}
