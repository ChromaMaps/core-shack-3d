import { getFaciesMeta, getTruthAt, sampleCurveAt } from './coreRuns.js';

// Fast deterministic hash & seamless cylindrical noise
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
 * Generates seamless procedural geology textures (diffuse, bump, roughness)
 * AND the outer drilling-mud / smeared-bitumen crust textures for a 1.5m core tube.
 * Canvas orientation matches tex.flipY = false:
 *   y = 0 -> tube.top (left end), y = H -> tube.base (right end)
 *   x = 0..W -> circumference u = 0..1
 */
export function generateTubeTextures(dataset, tube) {
  const W = 512;
  const H = 1024;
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

  // Precompute per-row geological properties from truth + curves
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

  // Pixel synthesis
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

      // High-frequency mineral grain speckle
      const grain = hash3(x + seed * 3, y + seed * 7, 11);
      const grain2 = hash3((x >> 1) + seed, (y >> 1) + seed, 29);

      let rgb = [90, 82, 74];
      let bump = 128;
      let rough = 185;

      if (code === 'NR') {
        rgb = [45, 45, 48];
        bump = 128;
        rough = 220;
      } else if (rm.isInd) {
        // Indurated sandstone: pale buff-grey cemented hard rock with speckled quartz
        const n = fbmCyl(u, v, 2.2, 22, seed, 3);
        const bed = Math.sin((v * 58 + Math.sin(ang) * 0.4 + n * 1.4) * Math.PI);
        rgb = mixRgb([142, 138, 128], [176, 171, 158], 0.5 + 0.35 * bed + (grain - 0.5) * 0.25);
        // Dark calcareous speckles
        if (grain > 0.92) rgb = mixRgb(rgb, [78, 74, 68], 0.5);
        bump = 135 + (grain - 0.5) * 55 + bed * 16;
        rough = 224 + (grain - 0.5) * 20;
      } else if (zCode === 'DW' || g === 'L') {
        // Devonian Limestone (ARG / ARGMIC / MIC / BIOMIC)
        const isMic = code === 'MIC' || code === 'BIOMIC' || code === 'DW_R';
        const nod = fbmCyl(u, v, 3.0, 26, seed + 5, 3);
        const stylo = fbmCyl(u, v, 1.8, 52, seed + 9, 2);
        const thresh = isMic ? 0.32 : code === 'ARGMIC' ? 0.50 : 0.64;
        const isNode = nod > thresh;

        const argCol = [132, 146, 133]; // greenish grey argillaceous mud
        const micCol = [194, 198, 194]; // competent pale grey micrite
        const t = Math.max(0, Math.min(1, (nod - (thresh - 0.08)) / 0.16));
        rgb = mixRgb(argCol, micCol, t);

        // Dark wispy stylolite / argillaceous stringer
        if (Math.abs(stylo - 0.5) < 0.025) {
          rgb = mixRgb(rgb, [86, 94, 88], 0.55);
          bump -= 24;
        }
        // Fossil shell flecks in MIC / BIOMIC
        if ((isMic || code === 'ARGMIC') && grain > 0.965) {
          rgb = mixRgb(rgb, [232, 234, 228], 0.7);
        }
        rgb = mixRgb(rgb, [rgb[0] + (grain - 0.5) * 18, rgb[1] + (grain - 0.5) * 18, rgb[2] + (grain - 0.5) * 18], 1);
        bump = (isNode ? 156 : 112) + (grain - 0.5) * 28;
        rough = isNode ? 205 : 178;
      } else if (g === 'C') {
        // COAL / Coal Swamp: deep black fissile/blocky cleats with bright vitrain bands
        const band = fbmCyl(u, v, 1.2, 70, seed + 3, 2);
        const cleat = Math.abs(Math.sin(ang * 14 + noise3(u * 6, v * 25, seed) * 2.5));
        const vitrain = band > 0.62;
        rgb = vitrain ? [22, 22, 25] : [34, 33, 32];
        if (cleat < 0.08) {
          rgb = [10, 10, 11];
          bump = 70;
        } else {
          bump = vitrain ? 150 + (grain - 0.5) * 18 : 118 + (grain - 0.5) * 38;
        }
        // Coal Swamp (CS) includes dark carbonaceous clay interbeds
        if (code === 'CS' && band < 0.36) {
          rgb = [66, 62, 58];
          rough = 170;
        } else {
          rough = vitrain ? 62 : 135;
        }
      } else if (g === 'M') {
        // Mudstones & Clays (TFM, FP, PM, SMS, OFM, TCM, etc.)
        const dark = code === 'SMS' || code === 'OFM' || code === 'TLM';
        const pale = code === 'PM';
        const baseClay = dark ? [68, 66, 62] : pale ? [164, 155, 142] : [138, 140, 136];
        const altClay = dark ? [52, 50, 48] : pale ? [146, 138, 126] : [118, 120, 117];

        const lam = fbmCyl(u, v, 1.4, 95, seed + 2, 2);
        const silt = fbmCyl(u, v, 2.0, 150, seed + 14, 2);
        rgb = mixRgb(altClay, baseClay, lam);

        // Thin pale silt laminae (common in TFM, FP, TCM)
        if (!pale && !dark && silt > 0.74) {
          rgb = mixRgb(rgb, [198, 195, 184], (silt - 0.74) * 3.0);
        }
        // Tiny dark carbonaceous specks
        if ((dark || code === 'FP') && grain > 0.96) {
          rgb = mixRgb(rgb, [24, 23, 22], 0.75);
        }
        rgb = [rgb[0] + (grain - 0.5) * 12, rgb[1] + (grain - 0.5) * 12, rgb[2] + (grain - 0.5) * 12];
        bump = 128 + (lam - 0.5) * 18 + (grain - 0.5) * 10;
        rough = dark ? 142 : 155;
      } else if (g === 'T') {
        // Quaternary Till (PGTC, PGTS, PGT): mottled pink-brown-grey diamict
        const mot = fbmCyl(u, v, 3.2, 28, seed + 8, 3);
        const base = code === 'PGTC' ? [146, 134, 130] : [162, 142, 118];
        const pink = [168, 134, 126];
        rgb = mixRgb(base, pink, mot * 0.65);
        rgb = [rgb[0] + (grain - 0.5) * 28, rgb[1] + (grain - 0.5) * 26, rgb[2] + (grain - 0.5) * 24];
        bump = 128 + (grain - 0.5) * 44;
        rough = 198;
      } else if (rm.isWater) {
        // Water-saturated sand (FCFW, FCPBSW): clean buff-grey quartz sand, cross-bedded
        const dip = Math.sin(ang) * 0.018;
        const xb = Math.sin(((v + dip) * 85 + fbmCyl(u, v, 1.5, 18, seed, 2) * 2.2) * Math.PI);
        rgb = mixRgb([154, 145, 128], [186, 176, 156], 0.5 + 0.3 * xb);
        rgb = [rgb[0] + (grain - 0.5) * 34, rgb[1] + (grain - 0.5) * 32, rgb[2] + (grain - 0.5) * 28];
        bump = 132 + (grain - 0.5) * 62 + xb * 10;
        rough = 216;
      } else if (g === 'S') {
        // Clean Oil Sand (TCS, FCF, MC, MB, FCC): rich glossy black-espresso bitumen sand
        const dip = Math.sin(ang) * 0.022;
        const n = fbmCyl(u, v, 1.8, 22, seed + 1, 3);
        const xb = Math.sin(((v + dip) * 72 + n * 2.8) * Math.PI);
        const darkSand = rm.rich ? [20, 15, 12] : [48, 35, 24];
        const midSand = rm.rich ? [44, 32, 23] : [82, 61, 42];
        rgb = mixRgb(darkSand, midSand, 0.45 + 0.32 * xb + (grain2 - 0.5) * 0.35);

        // Sparkling quartz grain highlights in bitumen
        if (grain > 0.88) {
          rgb = mixRgb(rgb, [112, 92, 72], 0.25);
        }
        // Occasional isolated thin clay lamina (<10% clay)
        const rareClay = fbmCyl(u, v, 1.2, 80, seed + 21, 2);
        if (rareClay > 0.84) {
          rgb = mixRgb(rgb, [126, 124, 118], (rareClay - 0.84) * 5.0);
          rough = 150;
        } else {
          rough = rm.rich ? 74 + (grain - 0.5) * 26 : 115 + (grain - 0.5) * 30;
        }
        bump = 132 + (grain - 0.5) * 52 + xb * 12;
      } else if (g === 'SH' || g === 'MH') {
        // Heterolithics: SH (10-35% clay, flaser) vs MH (35-65% clay, wavy/lenticular)
        const isMudDom = g === 'MH';
        const dip = Math.sin(ang) * 0.016;
        const warp = fbmCyl(u, v, 2.2, 24, seed + 4, 3);
        const bedFreq = isMudDom ? 95 : 68;
        const bedWave = Math.sin(((v + dip) * bedFreq + warp * 3.5) * Math.PI);
        const burrow = fbmCyl(u, v, 7.5, 55, seed + 17, 2);

        // Clay cutoff: MH has much more grey clay than SH
        const claySignal = bedWave * 0.5 + 0.5 + (warp - 0.5) * 0.55 + (burrow - 0.5) * 0.28;
        const cutoff = isMudDom ? 0.44 : 0.68;
        const clayT = Math.max(0, Math.min(1, (claySignal - (cutoff - 0.07)) / 0.14));

        const sandCol = rm.rich ? [36, 26, 18] : [76, 57, 40];
        const leanSand = [108, 88, 68];
        const sRgb = mixRgb(sandCol, leanSand, grain2 * 0.55);
        const clayCol = [138, 140, 135];
        const siltCol = [184, 181, 170];

        let cRgb = mixRgb(clayCol, siltCol, Math.max(0, (burrow - 0.62) * 2.2));
        rgb = mixRgb(sRgb, cRgb, clayT);
        rgb = [rgb[0] + (grain - 0.5) * 22, rgb[1] + (grain - 0.5) * 20, rgb[2] + (grain - 0.5) * 18];

        bump = 130 + (1 - clayT) * (grain - 0.5) * 54 + clayT * 8;
        rough = (1 - clayT) * (rm.rich ? 95 : 138) + clayT * 165;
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

  // Overlay discrete clasts for Breccias (TCB, FCB, MCB) and Glacial Tills (PGTS, PGTC, PGT)
  const rng = makeRng(seed + 99);
  for (const seg of dataset.truth) {
    if (seg.base <= tube.top || seg.top >= tube.base) continue;
    const isBrec = seg.code === 'TCB' || seg.code === 'FCB' || seg.code === 'MCB';
    const isTill = seg.code === 'PGTS' || seg.code === 'PGTC' || seg.code === 'PGT';
    if (!isBrec && !isTill) continue;

    const y0 = Math.max(0, ((seg.top - tube.top) / tube.length) * H);
    const y1 = Math.min(H, ((seg.base - tube.top) / tube.length) * H);
    const span = y1 - y0;
    const count = Math.max(12, Math.round((span / H) * (isBrec ? 170 : 95)));

    for (let i = 0; i < count; i++) {
      const cx = rng() * W;
      const cy = y0 + rng() * span;
      const rx = isBrec ? 7 + rng() * 20 : 3 + rng() * 9;
      const ry = isBrec ? 5 + rng() * 14 : 3 + rng() * 8;
      const rot = (rng() - 0.5) * 1.4;
      const col = isBrec
        ? `rgb(${132 + ((rng() * 28) | 0)}, ${134 + ((rng() * 26) | 0)}, ${128 + ((rng() * 24) | 0)})`
        : rng() > 0.5 ? `rgb(185,178,168)` : `rgb(88,82,76)`;

      // Wrap across seamless x edges
      for (const ox of [0, -W, W]) {
        if (cx + ox + rx < 0 || cx + ox - rx > W) continue;
        gdCtx.save();
        gdCtx.translate(cx + ox, cy);
        gdCtx.rotate(rot);
        gdCtx.fillStyle = col;
        gdCtx.strokeStyle = 'rgba(25,20,16,0.45)';
        gdCtx.lineWidth = 1.4;
        gdCtx.beginPath();
        gdCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        gdCtx.fill();
        gdCtx.stroke();
        gdCtx.restore();

        gbCtx.save();
        gbCtx.translate(cx + ox, cy);
        gbCtx.rotate(rot);
        gbCtx.fillStyle = 'rgb(168,168,168)';
        gbCtx.beginPath();
        gbCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        gbCtx.fill();
        gbCtx.restore();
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
      const streak = fbmCyl(u, v, 9.0, 4.5, seed + 63, 2); // longitudinal barrel drag streaks
      const grit = hash3(x + seed, y + seed, 77);

      // Earthy brownish-grey drilling mud cake + smeared bitumen streaks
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
 * Generates a canvas texture for the PVC top liner showing depth markings and cut guides.
 */
export function generatePvcLabelCanvas(holeId, tube) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const g = c.getContext('2d');

  // Milky industrial PVC plastic base
  g.fillStyle = '#e7e4db';
  g.fillRect(0, 0, c.width, c.height);

  // Subtle plastic extrusion grain + scuff dirt
  for (let i = 0; i < 180; i++) {
    g.fillStyle = i % 2 === 0 ? 'rgba(95,86,72,0.06)' : 'rgba(255,255,255,0.12)';
    g.fillRect(Math.random() * c.width, Math.random() * c.height, 40 + Math.random() * 140, 2 + Math.random() * 5);
  }

  // Sharpie-style driller markings along top of PVC tube
  g.fillStyle = '#1f2329';
  g.font = 'bold 28px "JetBrains Mono", monospace';
  g.fillText(`${holeId}   RUN ${tube.index + 1}`, 42, 118);
  g.font = 'bold 34px "JetBrains Mono", monospace';
  g.fillText(`TOP ${tube.top.toFixed(2)} m  ──────▶  BASE ${tube.base.toFixed(2)} m`, 42, 164);

  // Up-hole arrow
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
 * Generates a crisp metric depth ruler texture for the core bench cradle.
 */
export function generateRulerCanvas(tube) {
  const c = document.createElement('canvas');
  c.width = 1500;
  c.height = 110;
  const g = c.getContext('2d');

  // Yellow-brass industrial steel tape look
  g.fillStyle = '#e6c555';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#d3b03d';
  g.fillRect(0, 0, c.width, 10);
  g.fillRect(0, c.height - 8, c.width, 8);

  const cmCount = Math.round(tube.length * 100);
  const pxPerCm = c.width / cmCount;

  g.strokeStyle = '#1a1815';
  g.fillStyle = '#1a1815';
  g.textAlign = 'center';

  for (let cm = 0; cm <= cmCount; cm++) {
    const x = cm * pxPerCm;
    const is10 = cm % 10 === 0;
    const is20 = cm % 20 === 0;
    const is5 = cm % 5 === 0;
    g.lineWidth = is10 ? 3 : is5 ? 2 : 1;
    const tickH = is10 ? 40 : is5 ? 28 : 16;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, tickH);
    g.stroke();

    if (is20 && cm >= 15 && cm <= cmCount - 15) {
      const z = (tube.top + cm / 100).toFixed(2);
      g.font = 'bold 21px "JetBrains Mono", monospace';
      g.fillText(`${z}`, x, 82);
    }
  }

  g.textAlign = 'left';
  g.font = 'bold 21px "JetBrains Mono", monospace';
  g.fillText(`${tube.top.toFixed(2)}m`, 8, 82);
  g.textAlign = 'right';
  g.fillText(`${tube.base.toFixed(2)}m`, c.width - 8, 82);

  return c;
}
