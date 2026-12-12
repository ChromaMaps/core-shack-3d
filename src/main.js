import './style.css';
import {
  ZONES,
  getAvailableHoles,
  loadHoleDataset,
  getFaciesList,
  getFaciesMeta,
  runFieldKnifeTest,
  draftDescription
} from './sim/coreRuns.js';
import { CoreScene } from './sim/CoreScene.js';
import { HeadTracker } from './sim/HeadTracker.js';
import { soundEngine } from './sim/soundEngine.js';
import {
  parseMiniplotFile,
  parseLasText,
  parseCoreWorkbook,
  autoPickFromCurves,
  synthesizeCurvesFromCore
} from './sim/fileImporters.js';
import { renderGeophysicsStrip } from './ui/geophysicsStrip.js';
import { evaluateSession, renderDebriefCanvas, exportLogCsv } from './ui/scoring.js';

const $ = (sel) => document.querySelector(sel);
const TUBES_PER_SET = 3;

const state = {
  holes: getAvailableHoles(),
  customHoles: new Map(), // id -> { curves, truth, scheme, zStart, fullStart, fullEnd, trueShift }
  dataset: null,
  setIndex: 0,
  activeTubeIndex: 0,
  tool: 'cut',
  trainingMode: 'blind', // 'blind' | 'guided'
  intervals: [],
  selectedInterval: 0,
  hoverDepth: null,
  headTrackOn: false
};

let coreScene = null;
let headTracker = null;
let toastTimer = 0;
let pokeTimer = 0;

function toast(msg, bad = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 4000);
}

function totalSets() {
  if (!state.dataset) return 1;
  return Math.max(1, Math.ceil(state.dataset.tubes.length / TUBES_PER_SET));
}

function visibleTubes() {
  if (!state.dataset) return [];
  const start = state.setIndex * TUBES_PER_SET;
  return state.dataset.tubes.slice(start, start + TUBES_PER_SET);
}

function activeTube() {
  if (!state.dataset) return null;
  return state.dataset.tubes[state.activeTubeIndex] || visibleTubes()[0] || null;
}

function redrawGeophysics() {
  if (!state.dataset) return;
  renderGeophysicsStrip(
    $('#geophysCanvas'),
    state.dataset,
    visibleTubes(),
    activeTube(),
    state.hoverDepth,
    state.intervals
  );
}

function initScene() {
  coreScene = new CoreScene($('#canvasHost'), {
    onHoverDepth: (depth) => {
      state.hoverDepth = depth;
      updateHudReadout();
      if ($('#pane-geophys').classList.contains('active')) {
        redrawGeophysics();
      }
    },
    onActiveTubeChanged: (tubeIdx) => {
      state.activeTubeIndex = tubeIdx;
      updateTubeBar();
      updateHudReadout();
      if ($('#pane-geophys').classList.contains('active')) redrawGeophysics();
    },
    onTubeChanged: (tubeIdx) => {
      if (tubeIdx !== undefined) state.activeTubeIndex = tubeIdx;
      updateTubeBar();
      updateHudReadout();
      const t = activeTube();
      if (t && !t.lidRemoved && t.cutLeft >= 0.85 && t.cutRight >= 0.85 && !t._notifiedCut) {
        t._notifiedCut = true;
        toast(`Tube ${t.index + 1} seams sliced! Click "Peel Lid" (or click the PVC lid) to open it.`);
      }
    },
    onPokeDepth: (depth) => {
      const res = runFieldKnifeTest(state.dataset, depth);
      soundEngine.playPoke(res.sound);
      const card = $('#pokeCard');
      card.innerHTML = `<div class="pk-head"><span>🔪 ${res.title}</span><span class="mono">${depth.toFixed(2)} m</span></div><div class="pk-body">${res.detail}</div>`;
      card.style.display = 'block';
      clearTimeout(pokeTimer);
      pokeTimer = setTimeout(() => { card.style.display = 'none'; }, 5500);
    },
    onAddContact: (depth) => {
      splitIntervalAt(depth);
    },
    onToast: (msg, bad) => toast(msg, bad)
  });
}

function initHeadTracker() {
  headTracker = new HeadTracker({
    videoEl: $('#htVideo'),
    overlayCanvas: $('#htOverlay'),
    onPose: (pose) => {
      if (coreScene) coreScene.updateHeadPose(pose);
    },
    onStatus: (msg) => {
      $('#htNote').textContent = msg;
    }
  });
}

function rebuildHoleDropdown(selectedId = null) {
  const holeSel = $('#holeSelect');
  holeSel.innerHTML = '';
  state.holes.forEach(h => {
    const o = document.createElement('option');
    o.value = h.id;
    o.textContent = h.label;
    holeSel.appendChild(o);
  });
  if (selectedId) holeSel.value = selectedId;
}

function loadSession(holeId, scope) {
  const info = state.holes.find(h => h.id === holeId) || state.holes[0];
  const customStore = info.isCustom ? state.customHoles.get(info.id) : null;
  state.dataset = loadHoleDataset(info, scope, customStore);
  state.setIndex = 0;
  state.activeTubeIndex = 0;

  // Initialize one unlogged interval per tube across the session
  state.intervals = state.dataset.tubes.map(t => ({
    top: t.top,
    base: t.base,
    code: 'UNLOGGED',
    qual: '',
    bitumen: '',
    desc: ''
  }));
  state.selectedInterval = 0;

  // Sync depth shift controls
  $('#chkShiftSim').checked = !!state.dataset.shiftSimEnabled;
  $('#shiftSlider').value = '0';
  updateShiftReadout();

  populateFaciesSelect();
  renderFaciesChart();
  switchSet(0);
  setTool('cut');
  updateTrainingModeUI();
  toast(`${info.id} loaded · ${state.dataset.tubes.length} tubes (${totalSets()} sets of 3)`);
}

function switchSet(setIdx) {
  if (!state.dataset) return;
  const maxSet = totalSets() - 1;
  state.setIndex = Math.max(0, Math.min(maxSet, setIdx));
  state.hoverDepth = null;
  const vis = visibleTubes();
  state.activeTubeIndex = vis[0] ? vis[0].index : 0;

  coreScene.loadTubeSet(state.dataset, vis, state.activeTubeIndex);
  coreScene.renderContacts(state.intervals, state.selectedInterval);

  // Select first interval overlapping this 3-tube rack
  if (vis.length) {
    const rTop = vis[0].top, rBase = vis[vis.length - 1].base;
    const ivIdx = state.intervals.findIndex(iv => iv.base > rTop + 0.01 && iv.top < rBase - 0.01);
    if (ivIdx >= 0) state.selectedInterval = ivIdx;
  }

  updateTubeBar();
  renderIntervalList();
  renderEditor();
  updateHudReadout();
  redrawGeophysics();
}

function setTool(tool) {
  state.tool = tool;
  coreScene.setTool(tool);
  document.querySelectorAll('#toolDock .tool-btn[data-tool]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  updateHudReadout();
}

function updateTubeBar() {
  const vis = visibleTubes();
  if (!vis.length) return;
  const nSets = totalSets();
  const first = vis[0], last = vis[vis.length - 1];
  $('#tubeTitle').textContent = `Set ${state.setIndex + 1} / ${nSets} · Tubes ${first.index + 1}–${last.index + 1} (${first.top.toFixed(2)} – ${last.base.toFixed(2)} m)`;
  $('#prevSet').disabled = state.setIndex === 0;
  $('#nextSet').disabled = state.setIndex >= nSets - 1;

  // Render clickable per-tube status pills for the 3 tubes on the bench
  const slotsBox = $('#tubeSlots');
  slotsBox.innerHTML = '';
  vis.forEach(t => {
    const isAct = t.index === state.activeTubeIndex;
    const cutPct = t.lidRemoved ? 100 : Math.round(((t.cutLeft + t.cutRight) / 2) * 100);
    const scrPct = Math.round(t.scrapeProgress * 100);
    const donePrep = t.lidRemoved && scrPct >= 75;
    const pill = document.createElement('span');
    pill.className = 'pill' + (donePrep ? ' done' : '') + (isAct ? ' active-slot' : '');
    pill.textContent = `T${t.index + 1} (${t.top.toFixed(1)}m): ${t.lidRemoved ? `Slab ${scrPct}%` : `Cut ${cutPct}%`}`;
    pill.title = `Select Tube ${t.index + 1} (${t.top.toFixed(2)}–${t.base.toFixed(2)} m)`;
    pill.addEventListener('click', () => {
      state.activeTubeIndex = t.index;
      coreScene.setActiveTube(t.index);
      updateTubeBar();
      updateHudReadout();
      redrawGeophysics();
    });
    slotsBox.appendChild(pill);
  });

  // Enable Peel Lid if active tube (or any tube on bench) is ready
  const readySlot = vis.find(t => !t.lidRemoved && t.cutLeft >= 0.85 && t.cutRight >= 0.85);
  const peelBtn = $('#btnPeelLid');
  peelBtn.disabled = !readySlot;
  peelBtn.classList.toggle('ready', !!readySlot);
}

function updateHudReadout() {
  const t = activeTube();
  $('#hudDepth').textContent = state.hoverDepth !== null
    ? `Depth: ${state.hoverDepth.toFixed(2)} m`
    : 'Depth: — m';

  let hint = '';
  if (!t) return;
  if (state.tool === 'cut') {
    if (t.lidRemoved) hint = `Tube ${t.index + 1} open! Switch to Scrape 2/3 (3) to slice off the top 1/3 mud crust · Wheel zooms anytime.`;
    else if (t.cutLeft >= 0.85 && t.cutRight >= 0.85) hint = `Tube ${t.index + 1} seams cut! Click "Peel Lid" (P) or click the PVC top shell.`;
    else hint = `Drag along BOTH red PVC seams (Front ${Math.round(t.cutLeft * 100)}% · Back ${Math.round(t.cutRight * 100)}%) · Wheel zooms.`;
  } else if (state.tool === 'scrape') {
    hint = 'Drag along an open tube to carve the top 1/3 off into a flat 2/3 geological slab face · Wheel zooms anytime.';
  } else if (state.tool === 'poke') {
    hint = 'Click anywhere on a scraped core to test hardness, plasticity, bitumen tack, or HCl fizz.';
  } else if (state.tool === 'contact') {
    hint = 'Click any of the 3 tubes on the bench to drop a contact pin and split the logged interval.';
  } else {
    hint = state.headTrackOn
      ? 'Head tracking ON — lean in to inspect grains, shift left/right for parallax, wheel zooms.'
      : 'Left-drag orbits · Right-drag pans · Scroll wheel zooms in/out across all 3 tubes.';
  }
  $('#hudHint').textContent = hint;
}

function updateShiftReadout() {
  if (!state.dataset) return;
  const v = state.dataset.userShift || 0;
  $('#shiftVal').textContent = `${v >= 0 ? '+' : ''}${v.toFixed(2)} m`;
  $('#shiftSlider').value = String(v);
}

function splitIntervalAt(depth) {
  const d = +depth.toFixed(2);
  const idx = state.intervals.findIndex(iv => d > iv.top + 0.04 && d < iv.base - 0.04);
  if (idx < 0) {
    toast('Click inside an interval (at least 5 cm from an existing contact) to split.', true);
    return;
  }
  const orig = state.intervals[idx];
  const upper = { ...orig, base: d };
  const lower = {
    top: d,
    base: orig.base,
    code: 'UNLOGGED',
    qual: '',
    bitumen: '',
    desc: ''
  };
  state.intervals.splice(idx, 1, upper, lower);
  state.selectedInterval = idx + 1;

  renderIntervalList();
  renderEditor();
  updateTubeBar();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
  toast(`Added contact at ${d.toFixed(2)} m`);
}

function mergeSelectedInterval() {
  if (state.intervals.length <= 1) return;
  const i = state.selectedInterval;
  if (i > 0) {
    state.intervals[i - 1].base = state.intervals[i].base;
    state.intervals.splice(i, 1);
    state.selectedInterval = i - 1;
  } else {
    state.intervals[1].top = state.intervals[0].top;
    state.intervals.splice(0, 1);
    state.selectedInterval = 0;
  }
  renderIntervalList();
  renderEditor();
  updateTubeBar();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
}

function populateFaciesSelect() {
  const sel = $('#edFacies');
  sel.innerHTML = '';
  const unOpt = document.createElement('option');
  unOpt.value = 'UNLOGGED';
  unOpt.textContent = '— Select Facies —';
  sel.appendChild(unOpt);

  const list = getFaciesList(state.dataset.scheme);
  ZONES.forEach(z => {
    const items = list.filter(f => f.z === z.key);
    if (!items.length) return;
    const og = document.createElement('optgroup');
    og.label = z.name;
    items.forEach(f => {
      const o = document.createElement('option');
      o.value = f.c;
      o.textContent = `${f.s} — ${f.n}`;
      og.appendChild(o);
    });
    sel.appendChild(og);
  });

  const nrOpt = document.createElement('option');
  nrOpt.value = 'NR';
  nrOpt.textContent = 'NR — No Recovery';
  sel.appendChild(nrOpt);
}

function renderIntervalList() {
  const listEl = $('#intervalList');
  listEl.innerHTML = '';
  const vis = visibleTubes();
  const rTop = vis.length ? vis[0].top : 0;
  const rBase = vis.length ? vis[vis.length - 1].base : 0;

  state.intervals.forEach((iv, idx) => {
    const meta = getFaciesMeta(iv.code, state.dataset.scheme);
    const onTable = iv.base > rTop + 0.01 && iv.top < rBase - 0.01;
    const row = document.createElement('div');
    row.className = 'irow' + (idx === state.selectedInterval ? ' on' : '');
    if (!onTable) row.style.opacity = '0.55';

    const label = iv.code === 'UNLOGGED' ? 'Unlogged' : `${meta.s}${iv.qual || ''} · ${meta.n}`;
    row.innerHTML = `
      <span class="sw" style="background:${meta.col}"></span>
      <span class="d">${iv.top.toFixed(2)}–${iv.base.toFixed(2)}</span>
      <div>
        <div class="t">${label}</div>
        <div class="s">${iv.desc ? iv.desc.split('\n')[0] : (onTable ? 'On table now' : 'Other tube set')}</div>
      </div>
    `;
    row.addEventListener('click', () => {
      state.selectedInterval = idx;
      const mid = (iv.top + iv.base) / 2;
      const ti = state.dataset.tubes.findIndex(tb => mid >= tb.top - 0.01 && mid <= tb.base + 0.01);
      if (ti >= 0) {
        const targetSet = Math.floor(ti / TUBES_PER_SET);
        if (targetSet !== state.setIndex) {
          switchSet(targetSet);
          state.activeTubeIndex = ti;
          coreScene.setActiveTube(ti);
          updateTubeBar();
          return;
        }
        state.activeTubeIndex = ti;
        coreScene.setActiveTube(ti);
        updateTubeBar();
      }
      renderIntervalList();
      renderEditor();
      coreScene.renderContacts(state.intervals, state.selectedInterval);
      redrawGeophysics();
    });
    listEl.appendChild(row);
  });
}

function renderEditor() {
  const iv = state.intervals[state.selectedInterval];
  const card = $('#editorCard');
  if (!iv) { card.style.display = 'none'; return; }
  card.style.display = 'block';

  const meta = getFaciesMeta(iv.code, state.dataset.scheme);
  $('#edSwatch').style.background = meta.col;
  $('#edTitle').textContent = iv.code === 'UNLOGGED' ? 'Assign Facies' : `${meta.s}${iv.qual || ''} — ${meta.n}`;
  $('#edRange').textContent = `${iv.top.toFixed(2)} – ${iv.base.toFixed(2)} m (${(iv.base - iv.top).toFixed(2)} m)`;
  $('#edTop').value = iv.top.toFixed(2);
  $('#edBase').value = iv.base.toFixed(2);
  $('#edFacies').value = iv.code || 'UNLOGGED';
  $('#edQual').value = iv.qual || '';
  $('#edBitumen').value = iv.bitumen || '';
  $('#edDesc').value = iv.desc || '';
  $('#edDelete').disabled = state.intervals.length <= 1;
}

function renderFaciesChart(filter = '') {
  const box = $('#chartList');
  box.innerHTML = '';
  $('#chartTitle').textContent = state.dataset.scheme === 'syncrude'
    ? 'Syncrude Facies Chart'
    : 'Suncor Unified Facies Chart';

  const q = filter.trim().toLowerCase();
  const list = getFaciesList(state.dataset.scheme);

  ZONES.forEach(z => {
    const items = list.filter(f => f.z === z.key && (
      !q ||
      f.c.toLowerCase().includes(q) ||
      f.s.toLowerCase().includes(q) ||
      f.n.toLowerCase().includes(q) ||
      (f.l || '').toLowerCase().includes(q)
    ));
    if (!items.length) return;
    const zh = document.createElement('div');
    zh.className = 'zhead';
    zh.textContent = z.name;
    box.appendChild(zh);

    items.forEach(f => {
      const r = document.createElement('div');
      r.className = 'lg-row';
      r.title = 'Click to assign this facies to the selected interval';
      r.innerHTML = `
        <span class="sw" style="background:${f.col}"></span>
        <div>
          <div><b>${f.s}</b> — ${f.n}</div>
          <div class="muted small">${f.l || ''}</div>
        </div>
      `;
      r.addEventListener('click', () => {
        const iv = state.intervals[state.selectedInterval];
        if (!iv) return;
        iv.code = f.c;
        if (!iv.desc) iv.desc = draftDescription(iv, state.dataset.scheme);
        renderIntervalList();
        renderEditor();
        updateTubeBar();
        coreScene.renderContacts(state.intervals, state.selectedInterval);
        redrawGeophysics();
        toast(`Assigned ${f.s} (${f.n}) to ${iv.top.toFixed(2)}–${iv.base.toFixed(2)} m`);
      });
      box.appendChild(r);
    });
  });
}

function updateTrainingModeUI() {
  const blind = state.trainingMode === 'blind';
  $('#blindVeil').style.display = blind ? 'flex' : 'none';
  document.querySelectorAll('#modeSeg span').forEach(s => {
    s.classList.toggle('on', s.dataset.mode === state.trainingMode);
  });
  if (!blind) redrawGeophysics();
}

async function handleImportedFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;

  let loadedCurves = null;
  let loadedCore = null;
  let holeName = '';

  for (const f of files) {
    try {
      if (/\.(xlsm|xlsx|xls|csv)$/i.test(f.name)) {
        toast(`Reading core spreadsheet ${f.name}…`);
        loadedCore = await parseCoreWorkbook(f);
        holeName = holeName || loadedCore.name;
      } else if (/\.(pdf|png|jpe?g)$/i.test(f.name)) {
        loadedCurves = await parseMiniplotFile(f, (msg) => toast(msg));
        holeName = loadedCurves.name;
      } else if (/\.las$/i.test(f.name)) {
        toast(`Reading LAS file ${f.name}…`);
        loadedCurves = parseLasText(await f.text(), f.name);
        holeName = loadedCurves.name;
      }
    } catch (err) {
      toast(`${f.name}: ${err.message}`, true);
    }
  }

  if (!loadedCurves && !loadedCore) return;

  // Pair uploaded curves + core, or synthesize the missing side automatically!
  const truth = loadedCore ? loadedCore.truth : autoPickFromCurves(loadedCurves.curves);
  const curves = loadedCurves ? loadedCurves.curves : synthesizeCurvesFromCore(truth);
  const fullStart = Math.floor((loadedCore ? loadedCore.zMin : loadedCurves.zMin) * 2) / 2;
  const fullEnd = Math.ceil((loadedCore ? loadedCore.zMax : loadedCurves.zMax) * 2) / 2;
  const id = holeName || `Imported_${Date.now().toString().slice(-4)}`;

  // Assign a realistic depth-shift challenge for imported real holes too
  const simShift = loadedCurves && loadedCore ? 0.35 : 0.45;
  const customStore = {
    curves,
    truth,
    scheme: 'suncor',
    zStart: fullStart,
    fullStart,
    fullEnd,
    trueShift: simShift
  };
  state.customHoles.set(id, customStore);

  const existingIdx = state.holes.findIndex(h => h.id === id);
  const holeInfo = {
    id,
    scheme: 'suncor',
    isCustom: true,
    label: `📂 ${id} (Imported)`,
    minZ: fullStart,
    maxZ: fullEnd,
    trainingWindow: {
      start: fullStart,
      end: Math.min(fullEnd, fullStart + 9.0),
      simShift,
      note: loadedCore && loadedCurves
        ? 'Imported miniplot/LAS + core Excel log'
        : loadedCore
          ? 'Imported Excel core log (with synthesized geophysics)'
          : 'Imported miniplot/LAS (auto-generated core beds)'
    }
  };
  if (existingIdx >= 0) state.holes[existingIdx] = holeInfo;
  else state.holes.unshift(holeInfo);

  rebuildHoleDropdown(id);
  loadSession(id, $('#scopeSelect').value);
  toast(`Loaded ${id} (${truth.length} intervals, ${(fullEnd - fullStart).toFixed(1)} m)`);
}

function openDebrief() {
  const res = evaluateSession(state.dataset, state.intervals);
  $('#debriefSub').textContent = `${state.dataset.hole.id} · ${state.dataset.zStart.toFixed(2)} – ${state.dataset.zEnd.toFixed(2)} m · ${state.trainingMode === 'blind' ? 'Blind Training' : 'Guided'} · Shift ${res.userShift >= 0 ? '+' : ''}${res.userShift.toFixed(2)}m (True ${res.trueShift >= 0 ? '+' : ''}${res.trueShift.toFixed(2)}m)`;

  $('#scoreGrid').innerHTML = `
    <div class="sc-card"><b>${Math.round(res.exactPct * 100)}%</b><span>Exact Facies Match</span></div>
    <div class="sc-card"><b>${Math.round(res.groupPct * 100)}%</b><span>Clay / Lithology Group</span></div>
    <div class="sc-card"><b>${res.avgContactErrCm !== null ? '±' + res.avgContactErrCm + ' cm' : '—'}</b><span>Contact Accuracy</span></div>
    <div class="sc-card"><b>±${res.shiftErrCm} cm</b><span>Depth Shift Error</span></div>
    <div class="sc-card"><b>${Math.round(res.prepPct * 100)}%</b><span>Cut &amp; 2/3 Slab Prep</span></div>
  `;

  renderDebriefCanvas($('#debriefCanvas'), state.dataset, state.intervals);

  const list = $('#debriefList');
  list.innerHTML = '';
  res.rows.forEach(r => {
    const tMeta = getFaciesMeta(r.truth.code, state.dataset.scheme);
    const uMeta = getFaciesMeta(r.userMainCode, state.dataset.scheme);
    const div = document.createElement('div');
    div.className = 'db-item ' + (r.exact ? 'hit' : 'miss');
    const badge = r.exact
      ? '<span class="badge ok">Exact Match</span>'
      : r.groupMatch
        ? '<span class="badge ok">Clay Group Match</span>'
        : '<span class="badge diff">Differs</span>';
    div.innerHTML = `
      <div class="db-top">
        <span class="mono"><b>${r.top.toFixed(2)} – ${r.base.toFixed(2)} m</b></span>
        ${badge}
      </div>
      <div class="small" style="margin-bottom:4px">
        Your Pick: <b>${r.userMainCode === 'UNLOGGED' ? 'Unlogged' : uMeta.s}</b> &nbsp;·&nbsp;
        Geologist Truth: <b>${tMeta.s}${r.truth.qual || ''}</b> (${tMeta.n})
      </div>
      <div class="muted small" style="white-space:pre-wrap">${r.truth.desc || tMeta.l || ''}</div>
    `;
    list.appendChild(div);
  });

  $('#debriefTip').textContent = res.shiftErrCm > 10 && state.dataset.shiftSimEnabled
    ? `Depth Shift tip: True core-to-log offset was ${res.trueShift >= 0 ? '+' : ''}${res.trueShift.toFixed(2)} m (you set ${res.userShift >= 0 ? '+' : ''}${res.userShift.toFixed(2)} m).`
    : 'Wireline curves and actual core descriptions are unlocked above for review.';

  $('#debriefModal').style.display = 'flex';
}

async function toggleHeadTracking() {
  const btn = $('#btnHeadTrack');
  if (state.headTrackOn) {
    headTracker.stop();
    state.headTrackOn = false;
    coreScene.setHeadTracking(false);
    btn.classList.remove('active-ht');
    $('#htLabel').textContent = 'Head Track';
    $('#btnRecenter').style.display = 'none';
    $('#htPanel').style.display = 'none';
    updateHudReadout();
    toast('Head tracking disabled — mouse orbit & zoom active.');
    return;
  }

  try {
    $('#htLabel').textContent = 'Starting…';
    $('#htPanel').style.display = 'block';
    await headTracker.start();
    state.headTrackOn = true;
    coreScene.setHeadTracking(true);
    btn.classList.add('active-ht');
    $('#htLabel').textContent = 'Head Track ON';
    $('#btnRecenter').style.display = 'inline-flex';
    updateHudReadout();
    toast('Webcam head tracking active! Lean in or shift side-to-side.');
  } catch (err) {
    $('#htPanel').style.display = 'none';
    $('#htLabel').textContent = 'Head Track';
    toast(err.message || 'Could not start webcam head tracking.', true);
  }
}

function wireUI() {
  rebuildHoleDropdown();

  const holeSel = $('#holeSelect');
  holeSel.addEventListener('change', () => loadSession(holeSel.value, $('#scopeSelect').value));
  $('#scopeSelect').addEventListener('change', () => loadSession(holeSel.value, $('#scopeSelect').value));

  // File input & global drag-and-drop for PDF miniplots, LAS, and Excel core logs
  $('#fileOpen').addEventListener('change', (e) => {
    if (e.target.files.length) handleImportedFiles(e.target.files);
    e.target.value = '';
  });
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    $('#dropOverlay').style.display = 'flex';
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('#dropOverlay').style.display = 'none';
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('#dropOverlay').style.display = 'none';
    if (e.dataTransfer && e.dataTransfer.files.length) {
      handleImportedFiles(e.dataTransfer.files);
    }
  });

  // Training mode segment
  document.querySelectorAll('#modeSeg span').forEach(s => {
    s.addEventListener('click', () => {
      state.trainingMode = s.dataset.mode;
      updateTrainingModeUI();
      toast(state.trainingMode === 'blind'
        ? 'Blind Training Mode: geophysics hidden until Debrief.'
        : 'Guided Mode: read GR / Density / Rt markers & align depth shift.');
    });
  });
  $('#btnRevealGuided').addEventListener('click', () => {
    state.trainingMode = 'guided';
    updateTrainingModeUI();
  });

  // Depth Shift Simulator controls
  const setUserShift = (val) => {
    if (!state.dataset) return;
    state.dataset.userShift = +Math.max(-1.5, Math.min(1.5, val)).toFixed(2);
    updateShiftReadout();
    redrawGeophysics();
  };
  $('#chkShiftSim').addEventListener('change', (e) => {
    if (!state.dataset) return;
    state.dataset.shiftSimEnabled = e.target.checked;
    redrawGeophysics();
    toast(e.target.checked
      ? 'Depth shift challenge enabled — use wireline markers to find the offset!'
      : 'Depth shift offset disabled (true alignment shown).');
  });
  $('#shiftSlider').addEventListener('input', (e) => setUserShift(parseFloat(e.target.value)));
  $('#btnShiftDown').addEventListener('click', () => setUserShift((state.dataset?.userShift || 0) - 0.05));
  $('#btnShiftUp').addEventListener('click', () => setUserShift((state.dataset?.userShift || 0) + 0.05));
  $('#btnShiftZero').addEventListener('click', () => setUserShift(0));

  // 3-tube set pagination & Quick Prep
  $('#prevSet').addEventListener('click', () => switchSet(state.setIndex - 1));
  $('#nextSet').addEventListener('click', () => switchSet(state.setIndex + 1));
  $('#btnQuickPrep').addEventListener('click', () => {
    coreScene.quickPrepTube(true);
    setTool('poke');
    toast('All 3 tubes on the bench opened & 2/3 slab-scraped — ready to inspect and log!');
  });

  // On-screen zoom buttons
  $('#btnZoomIn').addEventListener('click', () => coreScene.zoomBy(0.78));
  $('#btnZoomOut').addEventListener('click', () => coreScene.zoomBy(1.28));
  $('#btnFitTable').addEventListener('click', () => coreScene.fitTable());

  // Tool dock
  document.querySelectorAll('#toolDock .tool-btn[data-tool]').forEach(btn => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });
  $('#btnPeelLid').addEventListener('click', () => {
    const ready = coreScene.slots.find(s => !s.tube.lidRemoved && s.tube.cutLeft >= 0.85 && s.tube.cutRight >= 0.85);
    if (ready) {
      coreScene.peelLid(ready);
      setTool('scrape');
      toast(`Tube ${ready.tube.index + 1} PVC lid peeled! Drag with Scrape 2/3 (3) to slice off the top 1/3 crust.`);
    }
  });
  $('#btnRotateCore').addEventListener('click', () => coreScene.rollCore(Math.PI / 2));

  // Sidebar tabs
  document.querySelectorAll('#sideTabs button').forEach(b => {
    b.addEventListener('click', () => {
      document.querySelectorAll('#sideTabs button').forEach(x => x.classList.remove('on'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      b.classList.add('on');
      const pane = $('#pane-' + b.dataset.tab);
      pane.classList.add('active');
      if (b.dataset.tab === 'geophys') redrawGeophysics();
    });
  });

  // Editor bindings
  const applyEdit = () => {
    const iv = state.intervals[state.selectedInterval];
    if (!iv) return;
    iv.code = $('#edFacies').value;
    iv.qual = $('#edQual').value;
    iv.bitumen = $('#edBitumen').value;
    iv.desc = $('#edDesc').value;
    renderIntervalList();
    renderEditor();
    updateTubeBar();
    coreScene.renderContacts(state.intervals, state.selectedInterval);
    redrawGeophysics();
  };
  $('#edFacies').addEventListener('change', () => {
    const iv = state.intervals[state.selectedInterval];
    if (iv) {
      iv.code = $('#edFacies').value;
      if (!iv.desc && iv.code !== 'UNLOGGED') iv.desc = draftDescription(iv, state.dataset.scheme);
    }
    applyEdit();
  });
  $('#edQual').addEventListener('change', applyEdit);
  $('#edBitumen').addEventListener('change', applyEdit);
  $('#edDesc').addEventListener('input', () => {
    const iv = state.intervals[state.selectedInterval];
    if (iv) iv.desc = $('#edDesc').value;
    renderIntervalList();
  });

  const applyDepthEdit = () => {
    const i = state.selectedInterval;
    const iv = state.intervals[i];
    if (!iv) return;
    const nt = parseFloat($('#edTop').value);
    const nb = parseFloat($('#edBase').value);
    if (isFinite(nt) && isFinite(nb) && nb > nt + 0.04) {
      iv.top = +nt.toFixed(2);
      iv.base = +nb.toFixed(2);
      if (i > 0) state.intervals[i - 1].base = iv.top;
      if (i < state.intervals.length - 1) state.intervals[i + 1].top = iv.base;
      renderIntervalList();
      renderEditor();
      coreScene.renderContacts(state.intervals, state.selectedInterval);
      redrawGeophysics();
    } else {
      renderEditor();
    }
  };
  $('#edTop').addEventListener('change', applyDepthEdit);
  $('#edBase').addEventListener('change', applyDepthEdit);
  $('#edDelete').addEventListener('click', mergeSelectedInterval);
  $('#edDraft').addEventListener('click', () => {
    const iv = state.intervals[state.selectedInterval];
    if (!iv || iv.code === 'UNLOGGED') { toast('Pick a facies code first.', true); return; }
    iv.desc = draftDescription(iv, state.dataset.scheme);
    renderEditor();
    renderIntervalList();
  });
  $('#edSplit').addEventListener('click', () => {
    const iv = state.intervals[state.selectedInterval];
    if (iv) splitIntervalAt((iv.top + iv.base) / 2);
  });

  // Facies chart filter
  $('#chartSearch').addEventListener('input', (e) => renderFaciesChart(e.target.value));

  // Header actions
  $('#btnHeadTrack').addEventListener('click', toggleHeadTracking);
  $('#btnHtClose').addEventListener('click', toggleHeadTracking);
  $('#btnRecenter').addEventListener('click', () => {
    headTracker.recenter();
    coreScene.recenterCamera();
  });
  $('#htGain').addEventListener('input', (e) => headTracker.setGain(parseFloat(e.target.value)));

  $('#btnAudio').addEventListener('click', () => {
    const muted = soundEngine.toggleMute();
    $('#btnAudio').textContent = muted ? '🔇' : '🔊';
  });

  $('#btnDebrief').addEventListener('click', openDebrief);
  $('#closeDebrief').addEventListener('click', () => { $('#debriefModal').style.display = 'none'; });
  $('#debriefModal').addEventListener('click', (e) => {
    if (e.target.id === 'debriefModal') $('#debriefModal').style.display = 'none';
  });
  $('#btnExportCsv').addEventListener('click', () => exportLogCsv(state.dataset, state.intervals, false));
  $('#btnExportOGC').addEventListener('click', () => exportLogCsv(state.dataset, state.intervals, true));

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.key === '1') setTool('orbit');
    else if (e.key === '2') setTool('cut');
    else if (e.key === '3') setTool('scrape');
    else if (e.key === '4') setTool('poke');
    else if (e.key === '5') setTool('contact');
    else if (e.key.toLowerCase() === 'r') coreScene.rollCore(Math.PI / 2);
    else if (e.key.toLowerCase() === 'p') {
      const ready = coreScene.slots.find(s => !s.tube.lidRemoved && s.tube.cutLeft >= 0.85 && s.tube.cutRight >= 0.85);
      if (ready) { coreScene.peelLid(ready); setTool('scrape'); }
    } else if (e.key === '[') switchSet(state.setIndex - 1);
    else if (e.key === ']') switchSet(state.setIndex + 1);
    else if (e.key === 'Escape') {
      $('#debriefModal').style.display = 'none';
      $('#pokeCard').style.display = 'none';
    }
  });
}

// Boot
initScene();
initHeadTracker();
wireUI();
loadSession(state.holes[0].id, 'training');
