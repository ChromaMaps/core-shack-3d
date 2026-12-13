import {
  ZONES,
  SUNCOR_FACIES,
  SYNCRUDE_FACIES,
  QUALIFIERS,
  DEMO_CORE,
  DEMO_CORE_SYN,
  DEMO_DESC,
  EXAMPLES,
  EXAMPLES_SYN,
  EXAMPLE_LOC
} from '../data/geologyData.js';

export { ZONES, SUNCOR_FACIES, SYNCRUDE_FACIES, QUALIFIERS, EXAMPLE_LOC };

export function getHoleLocation(holeId) {
  return EXAMPLE_LOC[holeId] || null;
}

/**
 * Ultra-fast lightweight hole summary for Map & Cross-Section (zero tube/Float32Array allocations!).
 */
export function getHoleQuickSummary(holeInfo, customStore = null) {
  const loc = getHoleLocation(holeInfo.id);
  if (holeInfo.isCustom && customStore) {
    const tops = getFormationTops({ truth: customStore.truth, scheme: customStore.scheme || 'suncor' });
    return {
      id: holeInfo.id,
      label: holeInfo.label,
      scheme: customStore.scheme || 'suncor',
      isMockAll: false,
      loc,
      zStart: +customStore.fullStart.toFixed(2),
      zEnd: +customStore.fullEnd.toFixed(2),
      tops,
      curves: customStore.curves,
      truth: customStore.truth
    };
  }
  const isSyn = holeInfo.scheme === 'syncrude';
  const rawCore = isSyn ? DEMO_CORE_SYN[holeInfo.id] : DEMO_CORE[holeInfo.id];
  const rawCurves = isSyn ? EXAMPLES_SYN[holeInfo.id] : EXAMPLES[holeInfo.id];
  const truth = (rawCore || []).map(([top, base, legend, rawCode]) => {
    const norm = normalizeFaciesCode(rawCode, holeInfo.scheme);
    return { top: +top.toFixed(2), base: +base.toFixed(2), legend: legend || '', code: norm.code, qual: norm.qual };
  });
  const zStart = +(Math.floor(holeInfo.minZ * 2) / 2).toFixed(2);
  const zEnd = +(Math.ceil(holeInfo.maxZ * 2) / 2).toFixed(2);
  const tops = getFormationTops({ truth, scheme: holeInfo.scheme });
  return {
    id: holeInfo.id,
    displayName: holeInfo.displayName || holeInfo.id,
    label: holeInfo.label,
    scheme: holeInfo.scheme,
    isMockAll: !!holeInfo.isMockAll,
    loc,
    zStart,
    zEnd,
    tops,
    curves: rawCurves,
    truth
  };
}

export function getFormationTops(dataset) {
  if (!dataset || !dataset.truth) return {};
  const fmMap = { Q: 'Q', KGR: 'KGR', KC: 'KC', UKM: 'KM', MKM: 'KM', LKM: 'KM', DW: 'DW' };
  const tops = {};
  for (const seg of dataset.truth) {
    if (!seg.code || seg.code === 'NR') continue;
    const z = getFaciesMeta(seg.code, dataset.scheme).z;
    const fm = fmMap[z];
    if (fm && tops[fm] === undefined) tops[fm] = seg.top;
  }
  return tops;
}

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

// Default focus depth for each built-in hole (all tubes remain accessible!)
const HOLE_PRESETS = {
  'FH26-GT0820-MR1-VW': { focusZ: 108.5 },
  'FH26-GT0726-MR1':    { focusZ: 132.0 },
  'FH26-GT0815-MR1-VW': { focusZ: 89.5 },
  'FH26-GT0823-MR1-VW': { focusZ: 108.5 },
  'FH26-GT0712-MR1':    { focusZ: 88.5 },
  'FH26-GT0728-MR1-VW': { focusZ: 98.0 },
  'FH26-GT0723-MR1':    { focusZ: 97.0 },
  'FH26-GT0814-MR1-VW': { focusZ: 117.5 },
  'FH26-GT0729-MR1':    { focusZ: 115.0 },
  'FH26-GT0731-MR1':    { focusZ: 84.5 }
};

export function getAvailableHoles() {
  const holes = [
    {
      id: 'MOCK-ALL-SUNCOR',
      scheme: 'suncor',
      isMockAll: true,
      label: '[Mock Atlas] All Suncor Facies',
      minZ: 0,
      maxZ: SUNCOR_FACIES.length * 0.75,
      focusZ: 0
    },
    {
      id: 'MOCK-ALL-SYNCRUDE',
      scheme: 'syncrude',
      isMockAll: true,
      label: '[Mock Atlas] All Syncrude Facies',
      minZ: 0,
      maxZ: SYNCRUDE_FACIES.length * 0.75,
      focusZ: 0
    }
  ];
  for (const id of Object.keys(DEMO_CORE)) {
    if (!EXAMPLES[id]) continue;
    const rawCore = DEMO_CORE[id];
    const minZ = rawCore[0][0];
    const maxZ = rawCore[rawCore.length - 1][1];
    const p = HOLE_PRESETS[id] || { focusZ: minZ };
    holes.push({
      id,
      scheme: 'suncor',
      label: `${id} (Fort Hills)`,
      minZ,
      maxZ,
      focusZ: p.focusZ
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
      focusZ: minZ
    });
  }
  holes.sort((a, b) => {
    const order = ['FH26-GT0820-MR1-VW', 'FH26-GT0726-MR1', 'FH26-GT0815-MR1-VW', 'FH26-GT0823-MR1-VW', 'MOCK-ALL-SUNCOR', 'MOCK-ALL-SYNCRUDE'];
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.id.localeCompare(b.id);
  });

  // Assign clean anonymized display names (Example 1, Example 2, ...) to all built-in boreholes
  let exNum = 1;
  holes.forEach(h => {
    if (h.isMockAll) {
      h.displayName = h.scheme === 'syncrude' ? 'All Syncrude Facies' : 'All Suncor Facies';
      h.label = `[Atlas] ${h.displayName}`;
    } else {
      const name = `Example ${exNum++}`;
      h.displayName = name;
      h.label = `${name} (${h.scheme === 'syncrude' ? 'Syncrude' : 'Suncor'})`;
    }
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
 * Builds a complete stratigraphic mock core containing EVERY facies in the chart (0.75 m each, pre-slabbed!).
 */
function buildAllFaciesMockDataset(holeInfo) {
  const list = getFaciesList(holeInfo.scheme);
  const segLen = 0.75;
  const truth = list.map((f, i) => {
    const top = +(i * segLen).toFixed(2);
    const base = +((i + 1) * segLen).toFixed(2);
    const legend = f.g === 'S' ? 'ROS' : f.g === 'SH' || f.g === 'MH' ? 'LOS' : f.g === 'C' ? 'CO' : f.g === 'L' ? 'LI' : 'CI';
    return {
      top,
      base,
      legend,
      code: f.c,
      qual: '',
      rawCode: f.s,
      desc: `${f.n} (${f.s})\n${f.l || ''}`
    };
  });
  const zStart = 0;
  const zEnd = +(Math.ceil((list.length * segLen) / 1.5) * 1.5).toFixed(2);
  const tubes = buildTubesForRange(zStart, zEnd);
  // Pre-open and 2/3-slab all mock atlas tubes so user can immediately inspect every facies!
  tubes.forEach(t => {
    t.cutLeft = 1; t.cutRight = 1;
    t.cutSegmentsLeft.fill(1); t.cutSegmentsRight.fill(1);
    t.lidRemoved = true;
    t.scrapeProgress = 1;
    t.slabProfile.fill(1);
  });

  // Synthetic curves matching each facies
  const step = 0.05;
  const GRGM = [], DEN = [], NPRS = [], PDPE = [], RTAO = [];
  for (let z = zStart; z <= zEnd; z = +(z + step).toFixed(3)) {
    const seg = truth.find(t => z >= t.top && z < t.base);
    const meta = seg ? getFaciesMeta(seg.code, holeInfo.scheme) : { g: 'S', z: 'MKM' };
    let gr = 32, den = 2.08, nphi = 0.35, pe = 2.1, rt = 140;
    if (meta.g === 'C') { gr = 55; den = 1.48; nphi = 0.52; rt = 45; }
    else if (meta.g === 'L' || meta.z === 'DW') { gr = seg?.code === 'MIC' ? 30 : 65; den = 2.58; nphi = 0.14; pe = 4.6; rt = 65; }
    else if (meta.g === 'M') { gr = 108; den = 2.24; nphi = 0.42; rt = 8; }
    else if (meta.g === 'MH') { gr = 78; den = 2.16; nphi = 0.38; rt = 22; }
    else if (meta.g === 'SH') { gr = 52; den = 2.11; nphi = 0.36; rt = 58; }
    else if (meta.g === 'T') { gr = 75; den = 2.18; nphi = 0.34; rt = 18; }
    GRGM.push(gr); DEN.push(den); NPRS.push(nphi); PDPE.push(pe); RTAO.push(rt);
  }

  return {
    hole: holeInfo,
    scheme: holeInfo.scheme,
    zStart,
    zEnd,
    curves: { z0: zStart, step, GRGM, DEN, NPRS, PDPE, RTAO },
    truth,
    tubes,
    initialSetIndex: 0,
    isMockAll: true
  };
}

/**
 * Loads ALL tubes across the entire cored interval (never truncating).
 */
export function loadHoleDataset(holeInfo, customStore = null) {
  if (holeInfo.isMockAll) {
    return buildAllFaciesMockDataset(holeInfo);
  }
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
      initialSetIndex: 0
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
    initialSetIndex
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

/**
 * Knife Facies Readout: identifies the facies at the clicked depth plus its physical feel.
 */
export function getKnifeFaciesReadout(dataset, depth) {
  const seg = getTruthAt(dataset, depth);
  if (!seg || seg.code === 'NR') {
    return {
      depth,
      code: 'NR',
      symbol: 'NR',
      name: 'No Recovery',
      color: '#ffffff',
      zone: 'Empty Liner',
      note: 'Empty PVC trough — core was not recovered across this interval.'
    };
  }
  const meta = getFaciesMeta(seg.code, dataset.scheme);
  const zObj = ZONES.find(z => z.key === meta.z);
  const sym = (meta.s || seg.code) + (seg.qual || '');
  const descFirst = seg.desc ? seg.desc.split('\n').slice(1).join(' ').trim() : '';
  return {
    depth,
    code: seg.code,
    symbol: sym,
    name: meta.n || seg.code,
    color: meta.col || '#ccc',
    zone: zObj ? zObj.name : '',
    note: descFirst || meta.l || ''
  };
}

export function draftDescription(interval, scheme = 'suncor') {
  const meta = getFaciesMeta(interval.code, scheme);
  const sym = (meta.s || interval.code) + (interval.qual || '');
  let head = '';
  if (meta.z === 'DW') head = (meta.n || 'LIMESTONE').toUpperCase();
  else if (meta.z === 'Q') head = (meta.n || 'QUATERNARY').toUpperCase();
  else if (meta.z === 'KGR') head = 'GRAND RAPIDS SAND';
  else if (meta.z === 'KC') head = `CLEARWATER (${sym})`;
  else if (meta.g === 'C') head = 'McMURRAY COAL';
  else if (meta.g === 'M') head = 'McMURRAY CLAY';
  else if (interval.qual === 'IND') head = 'McMURRAY SANDSTONE';
  else if (interval.qual === 'W') head = 'McMURRAY WATER SAND';
  else head = 'McMURRAY OILSAND';

  const parts = [];
  if (meta.z === 'Q' || meta.z === 'KGR' || meta.z === 'KC') {
    // Use accurate formation-specific description instead of McMurray bitumen wording!
    parts.push((meta.l || meta.n || '').replace(/\.$/, ''));
  } else if (interval.bitumen) {
    parts.push(interval.bitumen);
  } else if (meta.g === 'S' && interval.qual !== 'W') {
    parts.push('moderate to rich bitumen, fine grained, trace silt, dense, dark brown to black');
  } else if (meta.g === 'S' && interval.qual === 'W') {
    parts.push('fine to medium grained, trace silt, dense, light grey-brown, moist to wet');
  } else if (meta.g === 'SH') {
    parts.push('lean to moderate bitumen, fine grained, silty, occasional medium grey clay beds and lenses (10-35% clay)');
  } else if (meta.g === 'MH') {
    parts.push('lean bitumen, fine grained, silty, numerous medium grey clay beds and lenses (35-65% clay)');
  } else if (meta.g === 'M') {
    parts.push('silty, hard, medium plastic, grey, moist (>65% clay)');
  } else if (meta.g === 'C') {
    parts.push('black, fissile to blocky, low density');
  } else if (meta.g === 'L') {
    parts.push('light greenish grey to grey, weak to medium strong (R1-R3), calcareous');
  }

  const title = meta.z === 'KC' ? head : `${head} (${sym})`;
  return `${title}\n${parts.filter(Boolean).join(', ')}`;
}
