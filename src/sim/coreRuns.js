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
  if (!code) return { c: 'UNLOGGED', s: '—', z: '', g: 'X', n: 'Unlogged', col: '#d8d4c8', l: '' };
  const map = scheme === 'syncrude' ? SYNCRUDE_MAP : SUNCOR_MAP;
  const norm = normalizeFaciesCode(code, scheme);
  return map[norm.code] || { c: norm.code, s: norm.code, z: '', g: 'X', n: norm.code, col: '#b8b2a4', l: '' };
}

/**
 * Curated 9.0 m (6 x 1.5 m tubes = 2 sets of 3 tubes on the table) training windows
 * with rich lithological transitions & realistic simulated core-to-log depth shifts.
 */
const CURATED_WINDOWS = {
  'FH26-GT0820-MR1-VW': {
    start: 108.5,
    end: 117.5,
    simShift: 0.45,
    note: 'Rich TCS oil sand → Floodplain silt → COAL seam → Pond mud → Point-bar heterolithics'
  },
  'FH26-GT0815-MR1-VW': {
    start: 89.5,
    end: 98.5,
    simShift: -0.50,
    note: 'Rich TCS oil sand with Mud-Clast Breccia (TCB) beds & indurated sandstone fragments'
  },
  'FH26-GT0726-MR1': {
    start: 132.0,
    end: 141.0,
    simShift: 0.60,
    note: 'Overbank mud → Indurated Sandstone (FCFIND) → Salt marsh clay → Devonian Limestone (ARG/MIC)'
  },
  'FH26-GT0712-MR1': {
    start: 88.5,
    end: 97.5,
    simShift: -0.35,
    note: 'Rich TCS oil sand → Floodplain clay → Point-bar mud → Lean & flushed oil sand'
  },
  'FH26-GT0823-MR1-VW': {
    start: 108.5,
    end: 117.5,
    simShift: 0.55,
    note: 'TCS → Pond mud → Coal Swamp → COAL seam → Salt Marsh Swamp → Fluvial Oil Sand'
  },
  'FH26-GT0728-MR1-VW': {
    start: 98.0,
    end: 107.0,
    simShift: -0.40,
    note: 'Fluvial oil sand → Overbank clay → COAL → Coal Swamp → Pond Mud → Floodplain'
  },
  'FH26-GT0723-MR1': {
    start: 97.0,
    end: 106.0,
    simShift: 0.40,
    note: 'Rich TCS → Pond Mud → Salt Marsh Swamp → Fluvial sand → Coal Swamp → Floodplain'
  },
  'FH26-GT0814-MR1-VW': {
    start: 117.5,
    end: 126.5,
    simShift: -0.45,
    note: 'Point-bar oil sand (FCPBs) → Unconformity into Devonian Argillaceous Limestone (ARG)'
  },
  'FH26-GT0729-MR1': {
    start: 115.0,
    end: 124.0,
    simShift: 0.50,
    note: 'Pond mud → Salt marsh mud → Devonian ARG & competent MIC Limestone'
  },
  'FH26-GT0731-MR1': {
    start: 84.5,
    end: 93.5,
    simShift: -0.30,
    note: 'Rich TCS → Floodplain clay → Devonian ARG & MIC Limestone contact'
  }
};

export function getAvailableHoles() {
  const holes = [];
  for (const id of Object.keys(DEMO_CORE)) {
    if (!EXAMPLES[id]) continue;
    const rawCore = DEMO_CORE[id];
    const minZ = rawCore[0][0];
    const maxZ = rawCore[rawCore.length - 1][1];
    const win = CURATED_WINDOWS[id] || {
      start: Math.floor(minZ * 2) / 2,
      end: Math.min(maxZ, Math.floor(minZ * 2) / 2 + 6.0),
      note: 'Fort Hills oil sands core'
    };
    holes.push({
      id,
      scheme: 'suncor',
      label: `${id} (Fort Hills · Suncor)`,
      minZ,
      maxZ,
      trainingWindow: win
    });
  }
  for (const id of Object.keys(DEMO_CORE_SYN)) {
    if (!EXAMPLES_SYN[id]) continue;
    const rawCore = DEMO_CORE_SYN[id];
    const minZ = rawCore[0][0];
    const maxZ = rawCore[rawCore.length - 1][1];
    const start = Math.floor(minZ * 2) / 2;
    holes.push({
      id,
      scheme: 'syncrude',
      label: `${id} (Syncrude)`,
      minZ,
      maxZ,
      trainingWindow: {
        start,
        end: Math.min(maxZ, start + 9.0),
        simShift: 0.40,
        note: 'Syncrude facies logging run'
      }
    });
  }
  // Put FH26-GT0820-MR1-VW first because it has rich oil sand, coal, clays, and point-bar sands!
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
      slabProfile: new Float32Array(120), // 0 = muddy full round cylinder, 1 = 2/3 carved flat geological slab face
      scrapeMask: null,
      rotationAngle: 0
    });
  }
  return tubes;
}

export function loadHoleDataset(holeInfo, scope = 'training', customStore = null) {
  if (holeInfo.isCustom && customStore) {
    const c = customStore;
    const zStart = scope === 'training' ? c.zStart : c.fullStart;
    const zEnd = scope === 'training' ? Math.min(c.fullEnd, c.zStart + 9.0) : c.fullEnd;
    return {
      hole: holeInfo,
      scheme: c.scheme || 'suncor',
      zStart,
      zEnd,
      curves: c.curves,
      truth: c.truth,
      tubes: buildTubesForRange(zStart, zEnd),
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
      top,
      base,
      legend: legend || '',
      code: norm.code,
      qual: norm.qual,
      rawCode: rawCode || 'NR',
      desc: descEntry ? descEntry[2] : ''
    };
  });

  const zStart = scope === 'training' ? holeInfo.trainingWindow.start : Math.floor(holeInfo.minZ * 2) / 2;
  const zEnd = scope === 'training' ? holeInfo.trainingWindow.end : Math.ceil(holeInfo.maxZ * 2) / 2;
  const tubes = buildTubesForRange(zStart, zEnd);

  return {
    hole: holeInfo,
    scheme: holeInfo.scheme,
    zStart,
    zEnd,
    curves: rawCurves,
    truth,
    tubes,
    trueShift: holeInfo.trainingWindow.simShift ?? 0.45,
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
 * Physical Knife / Field Test feedback at a given depth — gives realistic sensory clues
 * without immediately giving away the facies code in Blind Mode!
 */
export function runFieldKnifeTest(dataset, depth) {
  const seg = getTruthAt(dataset, depth);
  const gr = sampleCurveAt(dataset.curves, 'GRGM', depth);
  const den = sampleCurveAt(dataset.curves, 'DEN', depth);
  const res = sampleCurveAt(dataset.curves, 'RTAO', depth);

  if (!seg || seg.code === 'NR') {
    return {
      sound: 'hollow',
      title: 'Empty PVC Liner (No Recovery)',
      detail: 'Blade taps hollow plastic liner — core was not recovered across this interval.'
    };
  }

  const meta = getFaciesMeta(seg.code, dataset.scheme);
  const isInd = seg.qual === 'IND' || /SANDSTONE/i.test(seg.desc);
  const isWater = seg.qual === 'W' || /WATER/i.test(seg.desc) || (isFinite(res) && res < 12 && meta.g === 'S');

  if (isInd) {
    return {
      sound: 'clink',
      title: 'CLINK! Indurated / Cemented Rock (R2–R3)',
      detail: 'Knife blade glances off with a sharp metallic ring. Hard calcareous/silica-cemented sandstone bed; cannot scratch with fingernail or blade.'
    };
  }

  if (meta.z === 'DW' || meta.g === 'L') {
    const hard = seg.code === 'MIC' || seg.code === 'BIOMIC' || seg.code === 'DW_R';
    return {
      sound: hard ? 'clink' : 'thud',
      title: hard ? 'CLINK! Competent Carbonate Rock (R2–R3)' : 'Weak Argillaceous Carbonate (R0–R1)',
      detail: hard
        ? 'Hard, dense light grey micritic limestone — knife leaves a faint white scratch; brisk effervescence (fizz) with 10% HCl.'
        : 'Greenish-grey weathered calcareous mudstone/limestone with harder nodular ribs. Easily gouged by knife; fizzes mildly with HCl.'
    };
  }

  if (meta.g === 'C') {
    return {
      sound: 'crunch',
      title: 'Brittle, Low-Density Carbonaceous / Coal Seam',
      detail: 'Very light weight, shiny black blocky/fissile fracture along cleats. Leaves dull black dusty smudge on glove (not sticky bitumen).'
    };
  }

  if (meta.g === 'M') {
    const dark = seg.code === 'SMS' || seg.code === 'CS' || seg.code === 'OFM' || seg.code === 'TLM';
    return {
      sound: 'thud',
      title: 'Firm to Hard Plastic Clay / Mudstone',
      detail: dark
        ? 'Knife slides in with smooth waxy resistance. Dark grey, medium–high plasticity clay; rolls cleanly into a cohesive thread, trace carbonaceous flecks.'
        : 'Knife slices cleanly with waxy sheen. Light-to-medium grey stiff silty clay, low–medium plasticity, slight gritty feel along silt laminae.'
    };
  }

  if (meta.g === 'T') {
    return {
      sound: 'crunch',
      title: 'Gritty Diamict / Glacial Till',
      detail: 'Knife catches against scattered sub-rounded gravel/pebble clasts suspended inside a dense, mottled silty-clay or sandy matrix.'
    };
  }

  if (isWater) {
    return {
      sound: 'crunch',
      title: 'Wet, Friable Water-Saturated Sand',
      detail: 'Knife easily crumbles loose fine-to-medium quartz sand grains. Wet to moist, clean grey-brown grains, zero sticky bitumen staining on gloves.'
    };
  }

  if (meta.g === 'S') {
    const rich = seg.legend === 'ROS' || (isFinite(res) && res > 60);
    return {
      sound: 'crunch',
      title: rich ? 'Dense, Sticky Rich Bitumen Sand' : 'Compact Fine-Grained Oil Sand',
      detail: rich
        ? 'Knife pushes in with dense granular resistance and pulls out coated in thick, sticky dark brown-black bitumen. Clean fine quartz sand, <10% clay, strong hydrocarbon odour.'
        : 'Fine-grained bituminous sand with trace silt; dark brown staining, minor thin clay drapes.'
    };
  }

  if (meta.g === 'SH') {
    const brec = seg.code === 'TCB' || seg.code === 'FCB' || seg.code === 'MCB';
    return {
      sound: 'crunch',
      title: brec ? 'Sand Matrix with Firm Mud Clasts' : 'Sand-Dominated Heterolithic (10–35% Clay)',
      detail: brec
        ? 'Blade alternates abruptly between gritty bituminous sand and smooth waxy resistance as it strikes embedded cm-scale grey clay clasts.'
        : 'Dense fine oil sand beds interrupted by discrete waxy grey clay drapes/lenses (flaser bedded). Lean to moderate bitumen tack.'
    };
  }

  // MH
  return {
    sound: 'thud',
    title: 'Mud-Dominated Heterolithic (35–65% Clay)',
    detail: 'Blade drags alternately across waxy stiff grey clay beds and thin gritty lean-oil-sand/silt lenses (wavy to lenticular bedding, burrowed).'
  };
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
  else if (meta.g === 'SH') parts.push('lean to moderate bitumen, fine grained, silty, occasional medium grey clay beds and lenses (10–35% clay)');
  else if (meta.g === 'MH') parts.push('lean bitumen, fine grained, silty, numerous medium grey clay beds and lenses (35–65% clay)');
  else if (meta.g === 'M') parts.push('silty, hard, medium plastic, grey, moist (>65% clay)');
  else if (meta.g === 'C') parts.push('black, fissile to blocky, low density');
  else if (meta.g === 'L') parts.push('light greenish grey to grey, weak to medium strong (R1–R3), calcareous');

  return `${head} (${sym})\n${parts.join(', ')}`;
}
