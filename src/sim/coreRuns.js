import {
  ZONES,
  SUNCOR_FACIES,
  SYNCRUDE_FACIES,
  QUALIFIERS,
  DEMO_CORE,
  DEMO_CORE_SYN,
  DEMO_DESC,
  EXAMPLES,
  EXAMPLES_SYN
} from '../data/geologyData.js';

export { ZONES, SUNCOR_FACIES, SYNCRUDE_FACIES, QUALIFIERS };

const SUNCOR_MAP = Object.fromEntries(SUNCOR_FACIES.map(f => [f.c.toUpperCase(), f]));
const SYNCRUDE_MAP = Object.fromEntries(SYNCRUDE_FACIES.map(f => [f.c.toUpperCase(), f]));
const QUAL_SUFFIX = ['CW', 'SW', 'SG', 'IND', 'UN', 'W', 'G', 'C', 'S'];

export function getFaciesList(scheme = 'suncor') {
  return scheme === 'syncrude' ? SYNCRUDE_FACIES : SUNCOR_FACIES;
}

export function normalizeFaciesCode(raw, scheme = 'suncor') {
  if (!raw) return { code: 'NR', qual: '' };
  const map = scheme === 'syncrude' ? SYNCRUDE_MAP : SUNCOR_MAP;
  const list = getFaciesList(scheme);
  let up = String(raw).trim().toUpperCase();
  if (up === 'NR' || up === 'SLOUGH') return { code: 'NR', qual: '' };
  if (map[up]) return { code: up, qual: '' };
  const bySym = list.find(f => f.s.toUpperCase() === up);
  if (bySym) return { code: bySym.c, qual: '' };
  for (const q of QUAL_SUFFIX) {
    if (up.endsWith(q) && up.length > q.length) {
      const base = up.slice(0, -q.length);
      if (map[base]) return { code: base, qual: q };
      const byBase = list.find(f => f.s.toUpperCase() === base);
      if (byBase) return { code: byBase.c, qual: q };
    }
  }
  return { code: up, qual: '' };
}

export function getFaciesMeta(code, scheme = 'suncor') {
  if (!code) return { c: 'UNLOGGED', s: '--', z: '', g: 'X', n: 'Unlogged', col: '#d8d4c8', l: '' };
  const map = scheme === 'syncrude' ? SYNCRUDE_MAP : SUNCOR_MAP;
  const norm = normalizeFaciesCode(code, scheme);
  return map[norm.code] || { c: norm.code, s: norm.code, z: '', g: 'X', n: norm.code, col: '#b8b2a4', l: '' };
}

// Default focus depth & simulated core-to-log shift for each built-in hole (all tubes remain accessible!)
const HOLE_PRESETS = {
  'FH26-GT0820-MR1-VW': { focusZ: 108.5, simShift: 0.45 },
  'FH26-GT0726-MR1':    { focusZ: 132.0, simShift: 0.60 },
  'FH26-GT0815-MR1-VW': { focusZ: 89.5,  simShift: -0.50 },
  'FH26-GT0823-MR1-VW': { focusZ: 108.5, simShift: 0.55 },
  'FH26-GT0712-MR1':    { focusZ: 88.5,  simShift: -0.35 },
  'FH26-GT0728-MR1-VW': { focusZ: 98.0,  simShift: -0.40 },
  'FH26-GT0723-MR1':    { focusZ: 97.0,  simShift: 0.40 },
  'FH26-GT0814-MR1-VW': { focusZ: 117.5, simShift: -0.45 },
  'FH26-GT0729-MR1':    { focusZ: 115.0, simShift: 0.50 },
  'FH26-GT0731-MR1':    { focusZ: 84.5,  simShift: -0.30 }
};

export function getAvailableHoles() {
  const holes = [];
  for (const id of Object.keys(DEMO_CORE)) {
    if (!EXAMPLES[id]) continue;
    const rawCore = DEMO_CORE[id];
    const minZ = rawCore[0][0];
    const maxZ = rawCore[rawCore.length - 1][1];
    const p = HOLE_PRESETS[id] || { focusZ: minZ, simShift: 0.4 };
    holes.push({
      id,
      scheme: 'suncor',
      label: `${id} (Fort Hills)`,
      minZ,
      maxZ,
      focusZ: p.focusZ,
      simShift: p.simShift
    });
  }
  for (const id of Object.keys(DEMO_CORE_SYN)) {
    if (!EXAMPLES_SYN[id]) continue;
    const rawCore = DEMO_CORE_SYN[id];
    const minZ = rawCore[0][0];
    const maxZ = rawCore[rawCore.length - 1][1];
    holes.push({
      id,
      scheme: 'syncrude',
      label: `${id} (Syncrude)`,
      minZ,
      maxZ,
      focusZ: minZ,
      simShift: 0.4
    });
  }
  holes.sort((a, b) => {
    const order = ['FH26-GT0820-MR1-VW', 'FH26-GT0726-MR1', 'FH26-GT0815-MR1-VW', 'FH26-GT0823-MR1-VW'];
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.id.localeCompare(b.id);
  });
  return holes;
}

export function buildTubesForRange(zStart, zEnd) {
  const tubeLen = 1.5;
  const tubes = [];
  let idx = 0;
  for (let z = zStart; z < zEnd - 0.01; z = +(z + tubeLen).toFixed(2)) {
    const top = +z.toFixed(2);
    const base = +Math.min(zEnd, z + tubeLen).toFixed(2);
    if (base - top < 0.05) break;
    tubes.push({
      index: idx++,
      top,
      base,
      length: +(base - top).toFixed(2),
      cutLeft: 0,
      cutRight: 0,
      cutSegmentsLeft: new Uint8Array(32),
      cutSegmentsRight: new Uint8Array(32),
      lidRemoved: false,
      scrapeProgress: 0,
      slabProfile: new Float32Array(120),
      scrapeMask: null,
      rotationAngle: 0
    });
  }
  return tubes;
}

/**
 * Loads ALL tubes across the entire cored interval (never truncating).
 */
export function loadHoleDataset(holeInfo, customStore = null) {
  if (holeInfo.isCustom && customStore) {
    const c = customStore;
    const zStart = +c.fullStart.toFixed(2);
    const zEnd = +c.fullEnd.toFixed(2);
    const tubes = buildTubesForRange(zStart, zEnd);
    return {
      hole: holeInfo,
      scheme: c.scheme || 'suncor',
      zStart,
      zEnd,
      curves: c.curves,
      truth: c.truth,
      tubes,
      initialSetIndex: 0,
      trueShift: c.trueShift || 0,
      userShift: 0,
      shiftSimEnabled: Math.abs(c.trueShift || 0) > 0.01
    };
  }

  const isSyn = holeInfo.scheme === 'syncrude';
  const rawCurves = isSyn ? EXAMPLES_SYN[holeInfo.id] : EXAMPLES[holeInfo.id];
  const rawCore = isSyn ? DEMO_CORE_SYN[holeInfo.id] : DEMO_CORE[holeInfo.id];
  const rawDesc = DEMO_DESC[holeInfo.id] || [];

  const truth = rawCore.map(([top, base, legend, rawCode]) => {
    const norm = normalizeFaciesCode(rawCode, holeInfo.scheme);
    const descEntry = rawDesc.find(d => Math.abs(d[0] - top) < 0.08 && Math.abs(d[1] - base) < 0.15)
      || rawDesc.find(d => d[0] <= (top + base) / 2 && d[1] >= (top + base) / 2);
    return {
      top: +top.toFixed(2),
      base: +base.toFixed(2),
      legend: legend || '',
      code: norm.code,
      qual: norm.qual,
      rawCode: rawCode || 'NR',
      desc: descEntry ? descEntry[2] : ''
    };
  });

  // Start cleanly on a 0.5 m boundary aligned with the actual cored interval top
  const zStart = +(Math.floor(holeInfo.minZ * 2) / 2).toFixed(2);
  const zEnd = +(Math.ceil(holeInfo.maxZ * 2) / 2).toFixed(2);
  const tubes = buildTubesForRange(zStart, zEnd);

  // Start viewing on the preset interesting set (while ALL tubes from top to TD are toggleable!)
  const focusIdx = tubes.findIndex(t => holeInfo.focusZ >= t.top - 0.01 && holeInfo.focusZ < t.base + 0.01);
  const initialSetIndex = focusIdx >= 0 ? Math.floor(focusIdx / 3) : 0;

  return {
    hole: holeInfo,
    scheme: holeInfo.scheme,
    zStart,
    zEnd,
    curves: rawCurves,
    truth,
    tubes,
    initialSetIndex,
    trueShift: holeInfo.simShift ?? 0.45,
    userShift: 0,
    shiftSimEnabled: true
  };
}

export function sampleCurveAt(curves, name, depth) {
  if (!curves || !curves[name]) return NaN;
  const arr = curves[name];
  const idx = Math.round((depth - curves.z0) / curves.step);
  if (idx < 0 || idx >= arr.length) return NaN;
  const v = arr[idx];
  return v === null || v === undefined ? NaN : v;
}

export function getTruthAt(dataset, depth) {
  return dataset.truth.find(t => depth >= t.top - 0.001 && depth < t.base + 0.001) || null;
}

/**
 * Pure physical sensory feedback for the Geologist's Knife (sound + particles + blade stain + recoil).
 * Zero interpretive text hints — logger reads the core by sight, sound, and feel!
 */
export function getKnifePhysicsAt(dataset, depth) {
  const seg = getTruthAt(dataset, depth);
  const res = sampleCurveAt(dataset.curves, 'RTAO', depth);

  if (!seg || seg.code === 'NR') {
    return { sound: 'hollow', particleColor: 0xd8d5cc, particleCount: 2, bladeStain: null, recoil: 0.006 };
  }

  const meta = getFaciesMeta(seg.code, dataset.scheme);
  const isInd = seg.qual === 'IND' || /SANDSTONE/i.test(seg.desc);
  const isWater = seg.qual === 'W' || /WATER/i.test(seg.desc) || (isFinite(res) && res < 12 && meta.g === 'S');

  if (isInd) {
    return { sound: 'clink', particleColor: 0xebe6d8, particleCount: 9, bladeStain: null, recoil: 0.015 };
  }
  if (meta.z === 'DW' || meta.g === 'L') {
    const hard = seg.code === 'MIC' || seg.code === 'BIOMIC' || seg.code === 'DW_R';
    return {
      sound: hard ? 'clink' : 'thud',
      particleColor: hard ? 0xe5e8e4 : 0x9ca99b,
      particleCount: hard ? 8 : 5,
      bladeStain: hard ? null : 0x8e9b8d,
      recoil: hard ? 0.014 : 0.004
    };
  }
  if (meta.g === 'C') {
    return { sound: 'coal', particleColor: 0x151517, particleCount: 10, bladeStain: 0x18181a, recoil: 0.008 };
  }
  if (meta.g === 'M') {
    return { sound: 'thud', particleColor: 0x888a86, particleCount: 3, bladeStain: 0x7c7e7a, recoil: 0.002 };
  }
  if (isWater) {
    return { sound: 'crunch', particleColor: 0xc2b7a0, particleCount: 9, bladeStain: null, recoil: 0.004 };
  }
  if (meta.g === 'S') {
    const rich = seg.legend === 'ROS' || (isFinite(res) && res > 55);
    return {
      sound: rich ? 'tacky' : 'crunch',
      particleColor: rich ? 0x221912 : 0x543e2a,
      particleCount: 7,
      bladeStain: rich ? 0x1a120c : 0x453222,
      recoil: 0.004
    };
  }
  if (meta.g === 'SH') {
    return { sound: 'tacky', particleColor: 0x5d4936, particleCount: 6, bladeStain: 0x382a1e, recoil: 0.004 };
  }
  return { sound: 'thud', particleColor: 0x7d7a72, particleCount: 5, bladeStain: 0x6f6c64, recoil: 0.003 };
}

export function draftDescription(interval, scheme = 'suncor') {
  const meta = getFaciesMeta(interval.code, scheme);
  const sym = (meta.s || interval.code) + (interval.qual || '');
  let head = '';
  if (meta.z === 'DW') head = (meta.n || 'LIMESTONE').toUpperCase();
  else if (meta.z === 'Q') head = (meta.n || 'QUATERNARY').toUpperCase();
  else if (meta.g === 'C') head = 'McMURRAY COAL';
  else if (meta.g === 'M') head = 'McMURRAY CLAY';
  else if (interval.qual === 'IND') head = 'McMURRAY SANDSTONE';
  else if (interval.qual === 'W') head = 'McMURRAY WATER SAND';
  else head = 'McMURRAY OILSAND';

  const parts = [];
  if (interval.bitumen) parts.push(interval.bitumen);
  else if (meta.g === 'S' && interval.qual !== 'W') parts.push('moderate to rich bitumen, fine grained, trace silt, dense, dark brown to black');
  else if (meta.g === 'SH') parts.push('lean to moderate bitumen, fine grained, silty, occasional medium grey clay beds and lenses (10-35% clay)');
  else if (meta.g === 'MH') parts.push('lean bitumen, fine grained, silty, numerous medium grey clay beds and lenses (35-65% clay)');
  else if (meta.g === 'M') parts.push('silty, hard, medium plastic, grey, moist (>65% clay)');
  else if (meta.g === 'C') parts.push('black, fissile to blocky, low density');
  else if (meta.g === 'L') parts.push('light greenish grey to grey, weak to medium strong (R1-R3), calcareous');

  return `${head} (${sym})\n${parts.join(', ')}`;
}
