import { getFaciesMeta, getTruthAt, sampleCurveAt } from './coreRuns.js';

function hash3(x, y, z) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647);
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smooth(t) { return t * t * (3 - 2 * t); }

function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = smooth(x - xi), yf = smooth(y - yi), zf = smooth(z - zi);
  const c000 = hash3(xi, yi, zi), c100 = hash3(xi + 1, yi, zi);
  const c010 = hash3(xi, yi + 1, zi), c110 = hash3(xi + 1, yi + 1, zi);
  const c001 = hash3(xi, yi, zi + 1), c101 = hash3(xi + 1, yi, zi + 1);
  const c011 = hash3(xi, yi + 1, zi + 1), c111 = hash3(xi + 1, yi + 1, zi + 1);
  const x00 = c000 + (c100 - c000) * xf;
  const x10 = c010 + (c110 - c010) * xf;
  const x01 = c001 + (c101 - c001) * xf;
  const x11 = c011 + (c111 - c011) * xf;
  const y0 = x00 + (x10 - x00) * yf;
  const y1 = x01 + (x11 - x01) * yf;
  return y0 + (y1 - y0) * zf;
}

function fbmCyl(u, v, freqU, freqV, seed, octaves = 3) {
  const ang = u * Math.PI * 2;
  let val = 0, amp = 0.5, fu = freqU, fv = freqV, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const nx = Math.cos(ang) * fu + seed * 13.7 + o * 7.1;
    const nz = Math.sin(ang) * fu + seed * 5.3 - o * 3.9;
    const ny = v * fv + seed * 19.1;
    val += noise3(nx, ny, nz) * amp;
    norm += amp;
    amp *= 0.5;
    fu *= 2.02;
    fv *= 2.04;
  }
  return val / norm;
}

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function mixRgb(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k
  ];
}

function makeRng(seed) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Generates seamless high-craft procedural oil sands geology textures (diffuse, bump, roughness)
 * and the outer drilling-mud / smeared-bitumen crust for a 1.5 m core tube.
 * Canvas orientation matches tex.flipY = false:
 *   y = 0 -> tube.top (left), y = H -> tube.base (right)
 *   x = 0..W -> circumference u = 0..1
 */
export function generateTubeTextures(dataset, tube) {
  const W = 512;
  const H = 1024; // ~6.8 px per cm on a 1.5 m tube
  const seed = Math.round(tube.top * 100) + 17;

  const geoDiff = document.createElement('canvas');
  geoDiff.width = W; geoDiff.height = H;
  const gdCtx = geoDiff.getContext('2d');
  const gdImg = gdCtx.createImageData(W, H);

  const geoBump = document.createElement('canvas');
  geoBump.width = W; geoBump.height = H;
  const gbCtx = geoBump.getContext('2d');
  const gbImg = gbCtx.createImageData(W, H);

  const geoRough = document.createElement('canvas');
  geoRough.width = W; geoRough.height = H;
  const grCtx = geoRough.getContext('2d');
  const grImg = grCtx.createImageData(W, H);

  // Precompute per-row geological properties from ground truth + curves
  const rowMeta = new Array(H);
  for (let y = 0; y < H; y++) {
    const frac = y / (H - 1);
    const depth = tube.top + frac * tube.length;
    const seg = getTruthAt(dataset, depth);
    const gr = sampleCurveAt(dataset.curves, 'GRGM', depth);
    const den = sampleCurveAt(dataset.curves, 'DEN', depth);
    const res = sampleCurveAt(dataset.curves, 'RTAO', depth);
    const code = seg ? seg.code : 'TCS';
    const meta = getFaciesMeta(code, dataset.scheme);
    const qual = seg ? seg.qual : '';
    const legend = seg ? seg.legend : '';
    const desc = seg ? seg.desc : '';
    const isInd = qual === 'IND' || /SANDSTONE/i.test(desc);
    const isWater = qual === 'W' || /WATER/i.test(desc) || (isFinite(res) && res < 12 && meta.g === 'S');
    const rich = legend === 'ROS' || (isFinite(res) && res > 55 && !isWater);
    rowMeta[y] = { depth, code, meta, qual, legend, desc, gr, den, res, isInd, isWater, rich };
  }

  const dData = gdImg.data;
  const bData = gbImg.data;
  const rData = grImg.data;

  for (let y = 0; y < H; y++) {
    const rm = rowMeta[y];
    const v = y / H;
    const g = rm.meta.g;
    const code = rm.code;
    const zCode = rm.meta.z;

    for (let x = 0; x < W; x++) {
      const u = x / W;
      const idx = (y * W + x) * 4;
      const ang = u * Math.PI * 2;

      const grain = hash3(x + seed * 3, y + seed * 7, 11);
      const grain2 = hash3((x >> 1) + seed, (y >> 1) + seed, 29);
      const micro = hash3((x * 2) + seed, (y * 2) + seed, 53);

      let rgb = [90, 82, 74];
      let bump = 128;
      let rough = 185;

      if (code === 'NR') {
        rgb = [45, 45, 48];
        bump = 128;
        rough = 220;
      } else if (rm.isInd) {
        // Indurated / Calcareous Cemented Sandstone (TCSIND, FCFIND, FCCIND)
        const n = fbmCyl(u, v, 2.0, 28, seed, 3);
        const bed = Math.sin((v * 95 + Math.sin(ang) * 0.12 + n * 0.9) * Math.PI);
        rgb = mixRgb([146, 143, 134], [182, 178, 167], 0.5 + 0.25 * bed + (grain - 0.5) * 0.22);
        // Fine calcite/quartz crystalline sparkle + rare dark specks
        if (grain > 0.94) rgb = mixRgb(rgb, [215, 212, 202], 0.5);
        else if (grain < 0.05) rgb = mixRgb(rgb, [76, 74, 70], 0.45);
        bump = 136 + (grain - 0.5) * 48 + bed * 10;
        rough = 222 + (grain - 0.5) * 18;
      } else if (zCode === 'DW' || g === 'L') {
        // Devonian Limestone (ARG, ARGMIC, MIC, BIOMIC)
        const isMic = code === 'MIC' || code === 'BIOMIC' || code === 'DW_R';
        const isArgMic = code === 'ARGMIC';
        const nod = fbmCyl(u, v, 3.6, 32, seed + 5, 3);
        const stylo = fbmCyl(u, v, 1.5, 68, seed + 9, 2);
        const thresh = isMic ? 0.28 : isArgMic ? 0.49 : 0.65;

        const argCol = [132, 146, 133]; // greenish-grey weathered argillaceous carbonate mud
        const micCol = [196, 200, 196]; // dense pale grey micrite
        const t = Math.max(0, Math.min(1, (nod - (thresh - 0.07)) / 0.14));
        rgb = mixRgb(argCol, micCol, t);

        // Dark hairline wavy stylolites / argillaceous wisps
        if (Math.abs(stylo - 0.50) < 0.018 || Math.abs(stylo - 0.34) < 0.012) {
          rgb = mixRgb(rgb, [76, 84, 78], 0.62);
          bump = 96;
        } else {
          bump = (t > 0.5 ? 152 : 114) + (grain - 0.5) * 22;
        }
        // Fossil shell fragments in MIC / BIOMIC
        if ((isMic || isArgMic) && grain > 0.968) {
          rgb = mixRgb(rgb, [235, 237, 232], 0.78);
        }
        rgb = [rgb[0] + (grain - 0.5) * 14, rgb[1] + (grain - 0.5) * 14, rgb[2] + (grain - 0.5) * 14];
        rough = t > 0.5 ? 202 : 176;
      } else if (g === 'C') {
        // COAL / Coal Swamp: jet-black alternating bright vitrain & dull fusain bands + blocky cleats
        const band = fbmCyl(u, v, 0.8, 135, seed + 3, 2);
        const cleat = Math.abs(Math.sin(ang * 16 + noise3(u * 5, v * 30, seed) * 2.2));
        const vitrain = band > 0.58;
        rgb = vitrain ? [19, 20, 23] : [33, 32, 31];
        if (cleat < 0.065) {
          rgb = [8, 8, 9];
          bump = 65;
        } else {
          bump = vitrain ? 154 + (grain - 0.5) * 14 : 118 + (grain - 0.5) * 34;
        }
        // Coal Swamp (CS) has dark carbonaceous clay interbeds
        if (code === 'CS' && band < 0.38) {
          rgb = [60, 57, 53];
          rough = 168;
        } else {
          rough = vitrain ? 48 : 138;
        }
      } else if (g === 'M') {
        // Mudstones & Clays (TFM, TCM, FP, PM, SMS, OFM, TLM, KCA/KCE/KCC)
        const dark = code === 'SMS' || code === 'OFM' || code === 'TLM';
        const pale = code === 'PM';
        const greenTint = zCode === 'KC';
        const baseClay = dark ? [62, 60, 56]
          : pale ? [168, 158, 145]
          : greenTint ? [108, 118, 112]
          : [134, 137, 133];
        const altClay = dark ? [46, 44, 42]
          : pale ? [152, 143, 131]
          : greenTint ? [90, 100, 96]
          : [116, 119, 115];

        const dip = Math.sin(ang) * 0.004;
        const lam = fbmCyl(u, v + dip, 0.9, 140, seed + 2, 2);
        const silt = fbmCyl(u, v + dip, 1.1, 230, seed + 14, 2);
        rgb = mixRgb(altClay, baseClay, pale ? 0.5 + (lam - 0.5) * 0.45 : lam);

        // Crisp hairline mm-scale pale white-grey silt laminae in TFM / FP / TCM
        if (!pale && !dark && silt > 0.76) {
          rgb = mixRgb(rgb, [202, 199, 189], Math.min(1, (silt - 0.76) * 3.8));
          bump = 136;
        } else {
          bump = 128 + (lam - 0.5) * 14 + (grain - 0.5) * 9;
        }
        // Carbonaceous wood/plant flecks in SMS / FP
        if ((dark || code === 'FP') && grain > 0.965) {
          rgb = mixRgb(rgb, [18, 17, 16], 0.8);
        }
        rgb = [rgb[0] + (grain - 0.5) * 10, rgb[1] + (grain - 0.5) * 10, rgb[2] + (grain - 0.5) * 10];
        rough = dark ? 140 : pale ? 158 : 152;
      } else if (g === 'T') {
        // Quaternary Till (PGTC, PGTS, PGT): mottled pink-grey/brown stiff diamict
        const mot = fbmCyl(u, v, 3.0, 28, seed + 8, 3);
        const base = code === 'PGTC' ? [146, 134, 130] : [162, 142, 118];
        const pink = [170, 136, 128];
        rgb = mixRgb(base, pink, mot * 0.62);
        rgb = [rgb[0] + (grain - 0.5) * 26, rgb[1] + (grain - 0.5) * 24, rgb[2] + (grain - 0.5) * 22];
        bump = 128 + (grain - 0.5) * 42;
        rough = 196;
      } else if (rm.isWater) {
        // Water-saturated sand (FCFW, FCPBSW): pale buff/tan-grey clean quartz sand, cross-bedded
        const dip = Math.sin(ang) * 0.015;
        const xb = Math.sin(((v + dip) * 115 + fbmCyl(u, v, 1.2, 22, seed, 2) * 1.4) * Math.PI);
        rgb = mixRgb([158, 149, 132], [190, 180, 160], 0.5 + 0.22 * xb);
        rgb = [rgb[0] + (grain - 0.5) * 32, rgb[1] + (grain - 0.5) * 30, rgb[2] + (grain - 0.5) * 26];
        bump = 132 + (grain - 0.5) * 58 + xb * 8;
        rough = 220;
      } else if (g === 'S') {
        // Clean Oil Sand (TCS, FCF, MC, MB, FCC, TCFC): rich velvety black-espresso fine quartz sand
        const coarse = code === 'FCC' || code === 'TCFC';
        const dip = Math.sin(ang) * (coarse ? 0.024 : 0.016);
        const n = fbmCyl(u, v, 1.4, 26, seed + 1, 3);
        const xb = Math.sin(((v + dip) * 110 + n * 1.8) * Math.PI);
        const darkSand = rm.rich ? [21, 16, 13] : [50, 37, 26];
        const midSand = rm.rich ? [46, 33, 24] : [84, 63, 44];
        rgb = mixRgb(darkSand, midSand, 0.45 + 0.28 * xb + (grain2 - 0.5) * 0.28);

        // Fine sparkling quartz grains coated in dark bitumen
        const spec = coarse ? grain2 : grain;
        if (spec > 0.87) {
          rgb = mixRgb(rgb, coarse ? [148, 128, 102] : [114, 92, 70], coarse ? 0.38 : 0.22);
        }
        // Rare hairline grey clay lamina (<10% clay)
        const rareClay = fbmCyl(u, v + dip * 0.4, 0.9, 130, seed + 21, 2);
        if (rareClay > 0.86) {
          rgb = mixRgb(rgb, [122, 121, 116], (rareClay - 0.86) * 5.2);
          rough = 152;
        } else {
          rough = rm.rich ? 68 + (micro - 0.5) * 26 : 112 + (micro - 0.5) * 28;
        }
        bump = 132 + (spec - 0.5) * (coarse ? 66 : 48) + xb * 9;
      } else if (g === 'SH' || g === 'MH') {
        // Authentic IHS Heterolithics:
        // SH (TCTF, USF, FCPBS, 10-35% clay): Sand-dominated with thin discontinuous flaser grey clay drapes
        // MH (TFS, LSF, FCPBM, FPOB, OB, 35-65% clay): Mud-dominated wavy/lenticular grey clay + lean oil sand lenses
        const isMudDom = g === 'MH';
        const dip = Math.sin(ang) * 0.011; // subtle ~8 deg IHS dip across cylinder
        const pinch = fbmCyl(u, v, 2.4, 18, seed + 4, 2); // gentle pinch-and-swell lenticularity
        const fineWarp = fbmCyl(u, v, 1.3, 45, seed + 12, 2);

        // Realistic cm-scale horizontal/gently-dipping beds (NOT bold zebra waves!)
        const bedSignal = Math.sin(((v + dip) * (isMudDom ? 145 : 105) + fineWarp * 1.1) * Math.PI) * 0.42
          + Math.sin(((v + dip) * (isMudDom ? 62 : 44) + pinch * 1.4) * Math.PI) * 0.28
          + (pinch - 0.5) * 0.55;

        const cutoff = isMudDom ? -0.04 : 0.34; // MH ~50% clay, SH ~22% clay
        const clayT = Math.max(0, Math.min(1, (bedSignal - (cutoff - 0.09)) / 0.18));

        // Oil sand phase (lean-to-moderate brown in heterolithics)
        const sandDark = rm.rich ? [38, 28, 20] : [68, 52, 37];
        const sandLight = rm.rich ? [64, 48, 34] : [102, 82, 62];
        const sRgb = mixRgb(sandDark, sandLight, grain2 * 0.55 + (micro - 0.5) * 0.25);

        // Silty grey clay phase with subtle pale silt streaks
        const siltStreak = fbmCyl(u, v + dip, 1.2, 240, seed + 19, 2);
        let cRgb = mixRgb([124, 126, 121], [148, 150, 144], fineWarp);
        if (siltStreak > 0.74) {
          cRgb = mixRgb(cRgb, [196, 193, 182], (siltStreak - 0.74) * 2.8);
        }

        rgb = mixRgb(sRgb, cRgb, clayT);
        rgb = [rgb[0] + (grain - 0.5) * 18, rgb[1] + (grain - 0.5) * 17, rgb[2] + (grain - 0.5) * 16];

        bump = 130 + (1 - clayT) * (grain - 0.5) * 48 + clayT * 6;
        rough = (1 - clayT) * (rm.rich ? 96 : 138) + clayT * 162;
      }

      dData[idx] = clamp255(rgb[0]);
      dData[idx + 1] = clamp255(rgb[1]);
      dData[idx + 2] = clamp255(rgb[2]);
      dData[idx + 3] = 255;

      const bv = clamp255(bump);
      bData[idx] = bv; bData[idx + 1] = bv; bData[idx + 2] = bv; bData[idx + 3] = 255;

      const rv = clamp255(rough);
      rData[idx] = rv; rData[idx + 1] = rv; rData[idx + 2] = rv; rData[idx + 3] = 255;
    }
  }

  gdCtx.putImageData(gdImg, 0, 0);
  gbCtx.putImageData(gbImg, 0, 0);
  grCtx.putImageData(grImg, 0, 0);

  // Overlay discrete sedimentary features per interval (clasts, pebbles, burrows, rootlets, shell flecks)
  const rng = makeRng(seed + 99);
  for (const seg of dataset.truth) {
    if (seg.base <= tube.top || seg.top >= tube.base) continue;
    const y0 = Math.max(0, ((seg.top - tube.top) / tube.length) * H);
    const y1 = Math.min(H, ((seg.base - tube.top) / tube.length) * H);
    const span = y1 - y0;
    if (span < 4) continue;

    const isBrec = seg.code === 'TCB' || seg.code === 'FCB' || seg.code === 'MCB';
    const isTill = seg.code === 'PGTS' || seg.code === 'PGTC' || seg.code === 'PGT' || seg.code === 'PFSG' || seg.code === 'PFG';
    const isBurrowed = seg.code === 'TFS' || seg.code === 'TCTF' || seg.code === 'USF' || seg.code === 'LSF' || seg.code === 'MSF' || seg.code === 'OFM' || seg.code === 'KCW';
    const isRooted = seg.code === 'PM';
    const isCoarse = seg.code === 'FCC' || seg.code === 'TCFC';

    if (isBrec || isTill) {
      const count = Math.max(14, Math.round((span / H) * (isBrec ? 185 : 105)));
      for (let i = 0; i < count; i++) {
        const cx = rng() * W;
        const cy = y0 + rng() * span;
        const rx = isBrec ? 7 + rng() * 21 : 3 + rng() * 9;
        const ry = isBrec ? 5 + rng() * 14 : 3 + rng() * 8;
        const rot = (rng() - 0.5) * 1.4;
        const col = isBrec
          ? `rgb(${130 + ((rng() * 26) | 0)}, ${132 + ((rng() * 25) | 0)}, ${126 + ((rng() * 24) | 0)})`
          : rng() > 0.65 ? 'rgb(196,178,168)' : rng() > 0.3 ? 'rgb(168,165,158)' : 'rgb(76,72,68)';

        for (const ox of [0, -W, W]) {
          if (cx + ox + rx < 0 || cx + ox - rx > W) continue;
          gdCtx.save();
          gdCtx.translate(cx + ox, cy);
          gdCtx.rotate(rot);
          gdCtx.fillStyle = col;
          gdCtx.strokeStyle = 'rgba(22,18,14,0.52)';
          gdCtx.lineWidth = 1.4;
          gdCtx.beginPath();
          gdCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
          gdCtx.fill();
          gdCtx.stroke();
          gdCtx.restore();

          gbCtx.save();
          gbCtx.translate(cx + ox, cy);
          gbCtx.rotate(rot);
          gbCtx.fillStyle = 'rgb(172,172,172)';
          gbCtx.beginPath();
          gbCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
          gbCtx.fill();
          gbCtx.restore();
        }
      }
    }

    if (isBurrowed) {
      // Subtle small Planolites / Skolithos burrow cross-sections (3-7 mm ovals)
      const count = Math.max(8, Math.round((span / H) * 95));
      for (let i = 0; i < count; i++) {
        const cx = rng() * W;
        const cy = y0 + rng() * span;
        const rx = 2.5 + rng() * 4.5;
        const ry = 2.0 + rng() * 3.5;
        const sandFill = rng() > 0.35;
        gdCtx.save();
        gdCtx.fillStyle = sandFill ? 'rgba(92,72,52,0.75)' : 'rgba(155,157,150,0.75)';
        gdCtx.strokeStyle = sandFill ? 'rgba(148,150,145,0.55)' : 'rgba(54,42,32,0.45)';
        gdCtx.lineWidth = 1.0;
        gdCtx.beginPath();
        gdCtx.ellipse(cx, cy, rx, ry, (rng() - 0.5) * 0.6, 0, Math.PI * 2);
        gdCtx.fill();
        gdCtx.stroke();
        gdCtx.restore();
      }
    }

    if (isRooted) {
      // Hairline dark carbonaceous rootlet traces in Pond Mud (PM)
      const count = Math.max(6, Math.round((span / H) * 45));
      gdCtx.strokeStyle = 'rgba(58,52,44,0.42)';
      gdCtx.lineWidth = 1.1;
      for (let i = 0; i < count; i++) {
        const cx = rng() * W;
        const cy = y0 + rng() * span;
        gdCtx.beginPath();
        gdCtx.moveTo(cx, cy);
        gdCtx.quadraticCurveTo(cx + (rng() - 0.5) * 14, cy + 8 + rng() * 14, cx + (rng() - 0.5) * 18, cy + 16 + rng() * 22);
        gdCtx.stroke();
      }
    }

    if (isCoarse) {
      // Scattered 2-5 mm quartz pebbles/granules in FCC / TCFC
      const count = Math.max(10, Math.round((span / H) * 85));
      for (let i = 0; i < count; i++) {
        const cx = rng() * W;
        const cy = y0 + rng() * span;
        const r = 1.6 + rng() * 3.0;
        gdCtx.fillStyle = rng() > 0.4 ? 'rgba(195,186,168,0.72)' : 'rgba(130,122,108,0.75)';
        gdCtx.beginPath();
        gdCtx.arc(cx, cy, r, 0, Math.PI * 2);
        gdCtx.fill();
      }
    }
  }

  // Generate Outer Mud-Cake / Smeared Drilling Fluid Crust Canvas
  const mudDiff = document.createElement('canvas');
  mudDiff.width = W; mudDiff.height = H;
  const mdCtx = mudDiff.getContext('2d');
  const mdImg = mdCtx.createImageData(W, H);

  const mudBump = document.createElement('canvas');
  mudBump.width = W; mudBump.height = H;
  const mbCtx = mudBump.getContext('2d');
  const mbImg = mbCtx.createImageData(W, H);

  const mData = mdImg.data;
  const mbData = mbImg.data;

  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const idx = (y * W + x) * 4;
      const n1 = fbmCyl(u, v, 3.0, 14, seed + 41, 3);
      const streak = fbmCyl(u, v, 9.0, 4.5, seed + 63, 2);
      const grit = hash3(x + seed, y + seed, 77);

      let rgb = mixRgb([96, 88, 76], [134, 124, 108], n1);
      rgb = mixRgb(rgb, [54, 45, 36], Math.max(0, (streak - 0.56) * 1.9));
      rgb = [rgb[0] + (grit - 0.5) * 18, rgb[1] + (grit - 0.5) * 16, rgb[2] + (grit - 0.5) * 14];

      mData[idx] = clamp255(rgb[0]);
      mData[idx + 1] = clamp255(rgb[1]);
      mData[idx + 2] = clamp255(rgb[2]);
      mData[idx + 3] = 255;

      const bv = clamp255(120 + (n1 - 0.5) * 65 + (streak - 0.5) * 45 + (grit - 0.5) * 32);
      mbData[idx] = bv; mbData[idx + 1] = bv; mbData[idx + 2] = bv; mbData[idx + 3] = 255;
    }
  }

  mdCtx.putImageData(mdImg, 0, 0);
  mbCtx.putImageData(mbImg, 0, 0);

  return { geoDiff, geoBump, geoRough, mudDiff, mudBump };
}

/**
 * Generates a canvas texture for the PVC top liner showing depth markings and downhole arrow.
 */
export function generatePvcLabelCanvas(holeId, tube) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const g = c.getContext('2d');

  g.fillStyle = '#e7e4db';
  g.fillRect(0, 0, c.width, c.height);

  for (let i = 0; i < 160; i++) {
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
  g.moveTo(860, 110);
  g.lineTo(960, 110);
  g.lineTo(938, 92);
  g.moveTo(960, 110);
  g.lineTo(938, 128);
  g.stroke();
  g.fillStyle = '#c15f3c';
  g.font = 'bold 20px Inter, sans-serif';
  g.fillText('DOWNHOLE', 855, 84);

  return c;
}

/**
 * Generates a crisp metric depth ruler texture aligned accurately to [tube.top, tube.base].
 */
export function generateRulerCanvas(tube) {
  const c = document.createElement('canvas');
  c.width = 1500;
  c.height = 110;
  const g = c.getContext('2d');

  g.fillStyle = '#e6c555';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#d3b03d';
  g.fillRect(0, 0, c.width, 10);
  g.fillRect(0, c.height - 8, c.width, 8);

  const cmCount = Math.max(1, Math.round(tube.length * 100));
  const pxPerCm = c.width / cmCount;

  g.strokeStyle = '#1a1815';
  g.fillStyle = '#1a1815';
  g.textAlign = 'center';

  for (let cm = 0; cm <= cmCount; cm++) {
    const x = cm * pxPerCm;
    const absCm = Math.round(tube.top * 100) + cm;
    const is10 = absCm % 10 === 0;
    const is20 = absCm % 20 === 0;
    const is5 = absCm % 5 === 0;
    g.lineWidth = is10 ? 3 : is5 ? 2 : 1;
    const tickH = is10 ? 40 : is5 ? 28 : 16;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, tickH);
    g.stroke();

    if (is20 && cm >= 14 && cm <= cmCount - 14) {
      const z = (absCm / 100).toFixed(2);
      g.font = 'bold 21px "JetBrains Mono", monospace';
      g.fillText(z, x, 82);
    }
  }

  g.textAlign = 'left';
  g.font = 'bold 21px "JetBrains Mono", monospace';
  g.fillText(`${tube.top.toFixed(2)}m`, 8, 82);
  g.textAlign = 'right';
  g.fillText(`${tube.base.toFixed(2)}m`, c.width - 8, 82);

  return c;
}
