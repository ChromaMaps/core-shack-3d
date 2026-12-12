import './style.css';
import {
  ZONES,
  getAvailableHoles,
  loadHoleDataset,
  getFaciesList,
  getFaciesMeta,
  draftDescription
} from './sim/coreRuns.js';
import { CoreScene } from './sim/CoreScene.js';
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
import { FaciesInspector } from './ui/faciesInspector.js';

const $ = (sel) => document.querySelector(sel);
const TUBES_PER_SET = 3;

const QUICK_CHIPS_SUNCOR = ['TCS', 'TCTF', 'TFS', 'TFM', 'TCB', 'FCF', 'FCPBS', 'FCPBM', 'FP', 'PM', 'SMS', 'COAL', 'ARG', 'MIC', 'NR'];
const QUICK_CHIPS_SYNCRUDE = ['11', '7', '10', '12', '21', '41', '1', '63', '26', '95', '96', 'NR'];

const state = {
  holes: getAvailableHoles(),
  customHoles: new Map(),
  dataset: null,
  setIndex: 0,
  activeTubeIndex: 0,
  tool: 'cut',
  intervals: [],
  selectedInterval: 0,
  hoverDepth: null,
  clipboardOpen: false,
  pendingRange: null // { top, base }
};

let coreScene = null;
let faciesInspector = null;
let toastTimer = 0;

function toast(msg, bad = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 3800);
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
  const vis = visibleTubes();
  const act = activeTube();
  if ($('#pane-geophys').classList.contains('active')) {
    renderGeophysicsStrip($('#geophysCanvas'), state.dataset, vis, act, state.hoverDepth, state.intervals);
  }
  if (state.clipboardOpen && vis.length) {
    $('#clipRange').textContent = `${vis[0].top.toFixed(2)} - ${vis[vis.length - 1].base.toFixed(2)} m`;
    renderGeophysicsStrip($('#clipGeophysCanvas'), state.dataset, vis, act, state.hoverDepth, state.intervals);
  }
}

function setClipboardOpen(open) {
  state.clipboardOpen = open;
  $('#geophysClipboard').style.display = open ? 'flex' : 'none';
  $('#btnPullGeophys').classList.toggle('active-btn', open);
  $('#btnDockGeophys').classList.toggle('active', open);
  if (open) redrawGeophysics();
}

/**
 * Cleanly writes a logged interval [top, base] into state.intervals,
 * trimming/splitting any overlapping intervals so depths stay contiguous and non-overlapping.
 */
function applyRangeInterval(top, base, code, qual = '', bitumen = '') {
  const d0 = +Math.min(top, base).toFixed(2);
  const d1 = +Math.max(top, base).toFixed(2);
  if (d1 - d0 < 0.04) return;

  const next = [];
  for (const iv of state.intervals) {
    if (iv.base <= d0 + 0.001 || iv.top >= d1 - 0.001) {
      next.push(iv);
    } else {
      if (iv.top < d0 - 0.01) next.push({ ...iv, base: d0 });
      if (iv.base > d1 + 0.01) next.push({ ...iv, top: d1 });
    }
  }
  const newIv = { top: d0, base: d1, code, qual, bitumen, desc: '' };
  if (code && code !== 'UNLOGGED') {
    newIv.desc = draftDescription(newIv, state.dataset.scheme);
  }
  next.push(newIv);
  next.sort((a, b) => a.top - b.top);

  // Merge adjacent identical unlogged segments
  const clean = [];
  for (const iv of next) {
    const prev = clean[clean.length - 1];
    if (prev && prev.code === 'UNLOGGED' && iv.code === 'UNLOGGED' && Math.abs(prev.base - iv.top) < 0.02) {
      prev.base = iv.base;
    } else {
      clean.push(iv);
    }
  }

  state.intervals = clean;
  state.selectedInterval = state.intervals.findIndex(iv => Math.abs(iv.top - d0) < 0.01 && Math.abs(iv.base - d1) < 0.01);
  if (state.selectedInterval < 0) state.selectedInterval = 0;

  closeQuickLog();
  renderIntervalList();
  renderEditor();
  updateTubeBar();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
}

function openQuickLog(top, base) {
  state.pendingRange = { top, base };
  $('#qlTop').value = top.toFixed(2);
  $('#qlBase').value = base.toFixed(2);
  $('#qlThk').textContent = `${(base - top).toFixed(2)} m`;
  $('#qlQual').value = '';

  // Pre-fill dropdown with existing facies if the range falls inside an already-logged interval
  const mid = (top + base) / 2;
  const existing = state.intervals.find(iv => mid >= iv.top && mid <= iv.base);
  $('#qlFacies').value = existing && existing.code !== 'UNLOGGED' ? existing.code : 'TCS';

  $('#quickLogPop').style.display = 'block';
}

function closeQuickLog() {
  state.pendingRange = null;
  $('#quickLogPop').style.display = 'none';
  if (coreScene) coreScene.clearRangeBracket();
}

function initScene() {
  coreScene = new CoreScene($('#canvasHost'), {
    onHoverDepth: (depth) => {
      state.hoverDepth = depth;
      updateHudReadout();
      redrawGeophysics();
    },
    onActiveTubeChanged: (tubeIdx) => {
      state.activeTubeIndex = tubeIdx;
      updateTubeBar();
      updateHudReadout();
      redrawGeophysics();
    },
    onTubeChanged: (tubeIdx) => {
      if (tubeIdx !== undefined) state.activeTubeIndex = tubeIdx;
      updateTubeBar();
      updateHudReadout();
      const t = activeTube();
      if (t && !t.lidRemoved && t.cutLeft >= 0.85 && t.cutRight >= 0.85 && !t._notifiedCut) {
        t._notifiedCut = true;
        toast(`Tube ${t.index + 1} seams cut. Click Peel Lid to open.`);
      }
    },
    onRangePreview: (d0, d1) => {
      $('#hudDepth').textContent = `Range: ${d0.toFixed(2)} - ${d1.toFixed(2)} m (${(d1 - d0).toFixed(2)} m)`;
    },
    onRangeSelected: (top, base) => {
      openQuickLog(top, base);
    },
    onSelectInterval: (idx) => {
      // Never jump away from the current 3-tube set when clicking directly on the bench!
      selectIntervalByIndex(idx, false);
    },
    onClickDepthInRange: (depth) => {
      const idx = state.intervals.findIndex(iv => depth >= iv.top - 0.01 && depth <= iv.base + 0.01);
      if (idx >= 0) selectIntervalByIndex(idx, false);
    },
    onToast: (msg, bad) => toast(msg, bad)
  });
}

function selectIntervalByIndex(idx, allowSetJump = true) {
  const iv = state.intervals[idx];
  if (!iv) return;
  state.selectedInterval = idx;

  // Only jump sets if the interval does NOT already overlap the currently visible 3-tube bench!
  const vis = visibleTubes();
  const rTop = vis.length ? vis[0].top : 0;
  const rBase = vis.length ? vis[vis.length - 1].base : 0;
  const overlapsBench = vis.length && iv.base > rTop + 0.01 && iv.top < rBase - 0.01;

  if (allowSetJump && !overlapsBench) {
    const mid = (iv.top + iv.base) / 2;
    const ti = state.dataset.tubes.findIndex(tb => mid >= tb.top - 0.01 && mid <= tb.base + 0.01);
    if (ti >= 0) {
      const targetSet = Math.floor(ti / TUBES_PER_SET);
      if (targetSet !== state.setIndex) {
        switchSet(targetSet, ti);
        return;
      }
      state.activeTubeIndex = ti;
      coreScene.setActiveTube(ti);
      updateTubeBar();
    }
  }
  renderIntervalList();
  renderEditor();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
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

function rebuildSetJumpDropdown() {
  const sel = $('#setJump');
  sel.innerHTML = '';
  const nSets = totalSets();
  for (let s = 0; s < nSets; s++) {
    const chunk = state.dataset.tubes.slice(s * TUBES_PER_SET, (s + 1) * TUBES_PER_SET);
    if (!chunk.length) continue;
    const first = chunk[0], last = chunk[chunk.length - 1];
    const o = document.createElement('option');
    o.value = String(s);
    o.textContent = `Set ${s + 1}/${nSets}: ${first.top.toFixed(1)}-${last.base.toFixed(1)} m (T${first.index + 1}-T${last.index + 1})`;
    sel.appendChild(o);
  }
  sel.value = String(state.setIndex);
}

function loadSession(holeId) {
  const info = state.holes.find(h => h.id === holeId) || state.holes[0];
  const customStore = info.isCustom ? state.customHoles.get(info.id) : null;
  state.dataset = loadHoleDataset(info, customStore);
  closeQuickLog();

  // For the Mock All-Facies Atlas, pre-populate labeled intervals so every facies badge shows on the bench!
  if (state.dataset.isMockAll) {
    state.intervals = state.dataset.truth.map(t => ({
      top: t.top,
      base: t.base,
      code: t.code,
      qual: t.qual || '',
      bitumen: '',
      desc: t.desc || ''
    }));
  } else {
    state.intervals = [{
      top: state.dataset.zStart,
      base: state.dataset.zEnd,
      code: 'UNLOGGED',
      qual: '',
      bitumen: '',
      desc: ''
    }];
  }
  state.selectedInterval = 0;

  syncShiftControls();
  populateFaciesControls();
  renderFaciesChart();
  rebuildSetJumpDropdown();
  switchSet(state.dataset.initialSetIndex || 0);
  setTool(state.dataset.isMockAll ? 'pan' : 'cut');
  toast(`${info.id}: ${state.dataset.tubes.length} tubes (${state.dataset.zStart.toFixed(1)} - ${state.dataset.zEnd.toFixed(1)} m)`);
}

function switchSet(setIdx, forceActiveTube = null) {
  if (!state.dataset) return;
  const maxSet = totalSets() - 1;
  state.setIndex = Math.max(0, Math.min(maxSet, setIdx));
  state.hoverDepth = null;
  closeQuickLog();

  const vis = visibleTubes();
  state.activeTubeIndex = forceActiveTube !== null ? forceActiveTube : (vis[0] ? vis[0].index : 0);

  coreScene.loadTubeSet(state.dataset, vis, state.activeTubeIndex);
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  $('#setJump').value = String(state.setIndex);

  updateTubeBar();
  renderIntervalList();
  renderEditor();
  updateHudReadout();
  redrawGeophysics();

  // Pre-warm next and previous 3-tube sets during idle time so Next 3 / Prev 3 is instant!
  const nextStart = (state.setIndex + 1) * TUBES_PER_SET;
  const prevStart = Math.max(0, (state.setIndex - 1) * TUBES_PER_SET);
  const preList = [
    ...state.dataset.tubes.slice(nextStart, nextStart + TUBES_PER_SET),
    ...(state.setIndex > 0 ? state.dataset.tubes.slice(prevStart, prevStart + TUBES_PER_SET) : [])
  ];
  coreScene.prewarmTubes(state.dataset, preList);
}

function setTool(tool) {
  state.tool = tool;
  if (tool !== 'range') closeQuickLog();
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
  $('#tubeTitle').textContent = `Set ${state.setIndex + 1} / ${nSets} · T${first.index + 1}-T${last.index + 1} (${first.top.toFixed(2)} - ${last.base.toFixed(2)} m)`;
  $('#prevSet').disabled = state.setIndex === 0;
  $('#nextSet').disabled = state.setIndex >= nSets - 1;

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
    pill.addEventListener('click', () => {
      state.activeTubeIndex = t.index;
      coreScene.setActiveTube(t.index);
      updateTubeBar();
      updateHudReadout();
      redrawGeophysics();
    });
    slotsBox.appendChild(pill);
  });

  const readySlot = vis.find(t => !t.lidRemoved && t.cutLeft >= 0.85 && t.cutRight >= 0.85);
  const peelBtn = $('#btnPeelLid');
  peelBtn.disabled = !readySlot;
  peelBtn.classList.toggle('ready', !!readySlot);
}

function updateHudReadout() {
  const t = activeTube();
  $('#hudDepth').textContent = state.hoverDepth !== null
    ? `Depth: ${state.hoverDepth.toFixed(2)} m`
    : 'Depth: -- m';

  let hint = '';
  if (!t) return;
  if (state.tool === 'pan') {
    hint = 'Left-drag to pan across the 3-tube bench · Wheel zooms.';
  } else if (state.tool === 'orbit') {
    hint = 'Left-drag to orbit camera · Wheel zooms · Space+drag pans.';
  } else if (state.tool === 'cut') {
    if (t.lidRemoved) hint = `Tube ${t.index + 1} open. Select Scrape 2/3 to carve the top crust · Space+drag or WASD pans.`;
    else if (t.cutLeft >= 0.85 && t.cutRight >= 0.85) hint = `Tube ${t.index + 1} seams cut. Click Peel Lid (or click the PVC shell).`;
    else hint = `Drag along both red seams (Front ${Math.round(t.cutLeft * 100)}% · Back ${Math.round(t.cutRight * 100)}%) · Space+drag / WASD pans.`;
  } else if (state.tool === 'scrape') {
    hint = 'Drag along an open core to carve off the top 1/3 crust · Space+drag or WASD pans.';
  } else if (state.tool === 'poke') {
    hint = 'Click anywhere on the core to strike with the knife and listen to hardness/feel.';
  } else if (state.tool === 'range') {
    hint = 'Click and drag from depth A to depth B directly on any tube to log that interval.';
  }
  $('#hudHint').textContent = hint;
}

function syncShiftControls() {
  if (!state.dataset) return;
  const v = state.dataset.userShift || 0;
  const txt = `${v >= 0 ? '+' : ''}${v.toFixed(2)} m`;
  const on = !!state.dataset.shiftSimEnabled;
  $('#chkShiftSim').checked = on;
  $('#chkClipShift').checked = on;
  $('#shiftSlider').value = String(v);
  $('#clipShiftSlider').value = String(v);
  $('#shiftVal').textContent = txt;
  $('#clipShiftVal').textContent = txt;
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

function populateFaciesControls() {
  const list = getFaciesList(state.dataset.scheme);
  const fillSelect = (sel, includeUnlogged) => {
    sel.innerHTML = '';
    if (includeUnlogged) {
      const u = document.createElement('option');
      u.value = 'UNLOGGED';
      u.textContent = '-- Select Facies --';
      sel.appendChild(u);
    }
    ZONES.forEach(z => {
      const items = list.filter(f => f.z === z.key);
      if (!items.length) return;
      const og = document.createElement('optgroup');
      og.label = z.name;
      items.forEach(f => {
        const o = document.createElement('option');
        o.value = f.c;
        o.textContent = `${f.s} - ${f.n}`;
        og.appendChild(o);
      });
      sel.appendChild(og);
    });
    const nr = document.createElement('option');
    nr.value = 'NR';
    nr.textContent = 'NR - No Recovery';
    sel.appendChild(nr);
  };

  fillSelect($('#edFacies'), true);
  fillSelect($('#qlFacies'), false);

  // Build 1-click quick-pick chips for the Here-to-Here popover
  const chipsBox = $('#qlChips');
  chipsBox.innerHTML = '';
  const codes = state.dataset.scheme === 'syncrude' ? QUICK_CHIPS_SYNCRUDE : QUICK_CHIPS_SUNCOR;
  codes.forEach(c => {
    const meta = getFaciesMeta(c, state.dataset.scheme);
    const btn = document.createElement('button');
    btn.className = 'fchip';
    btn.title = meta.n;
    btn.innerHTML = `<span class="sw" style="background:${meta.col}"></span><span>${meta.s}</span>`;
    btn.addEventListener('click', () => {
      const t = parseFloat($('#qlTop').value);
      const b = parseFloat($('#qlBase').value);
      if (isFinite(t) && isFinite(b) && b > t + 0.03) {
        applyRangeInterval(t, b, c, $('#qlQual').value);
      }
    });
    chipsBox.appendChild(btn);
  });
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
    if (!onTable) row.style.opacity = '0.56';

    const label = iv.code === 'UNLOGGED' ? 'Unlogged' : `${meta.s}${iv.qual || ''} · ${meta.n}`;
    row.innerHTML = `
      <span class="sw" style="background:${meta.col}"></span>
      <span class="d">${iv.top.toFixed(2)}-${iv.base.toFixed(2)}</span>
      <div>
        <div class="t">${label}</div>
        <div class="s">${iv.desc ? iv.desc.split('\n')[0] : (onTable ? 'Visible on bench' : 'Other tube set')}</div>
      </div>
    `;
    row.addEventListener('click', () => selectIntervalByIndex(idx));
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
  $('#edTitle').textContent = iv.code === 'UNLOGGED' ? 'Edit Interval' : `${meta.s}${iv.qual || ''} - ${meta.n}`;
  $('#edRange').textContent = `${iv.top.toFixed(2)} - ${iv.base.toFixed(2)} m (${(iv.base - iv.top).toFixed(2)} m)`;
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
          <div><b>${f.s}</b> - ${f.n}</div>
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
        toast(`Assigned ${f.s} (${f.n}) to ${iv.top.toFixed(2)}-${iv.base.toFixed(2)} m`);
      });
      box.appendChild(r);
    });
  });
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
        toast(`Reading core file ${f.name}...`);
        loadedCore = await parseCoreWorkbook(f);
        holeName = holeName || loadedCore.name;
      } else if (/\.(pdf|png|jpe?g)$/i.test(f.name)) {
        loadedCurves = await parseMiniplotFile(f, (msg) => toast(msg));
        holeName = loadedCurves.name;
      } else if (/\.las$/i.test(f.name)) {
        toast(`Reading LAS file ${f.name}...`);
        loadedCurves = parseLasText(await f.text(), f.name);
        holeName = loadedCurves.name;
      }
    } catch (err) {
      toast(`${f.name}: ${err.message}`, true);
    }
  }

  if (!loadedCurves && !loadedCore) return;

  const truth = loadedCore ? loadedCore.truth : autoPickFromCurves(loadedCurves.curves);
  const curves = loadedCurves ? loadedCurves.curves : synthesizeCurvesFromCore(truth);
  const fullStart = +(Math.floor((loadedCore ? loadedCore.zMin : loadedCurves.zMin) * 2) / 2).toFixed(2);
  const fullEnd = +(Math.ceil((loadedCore ? loadedCore.zMax : loadedCurves.zMax) * 2) / 2).toFixed(2);
  const id = holeName || `Imported_${Date.now().toString().slice(-4)}`;

  const simShift = loadedCurves && loadedCore ? 0.35 : 0.45;
  state.customHoles.set(id, {
    curves,
    truth,
    scheme: 'suncor',
    fullStart,
    fullEnd,
    trueShift: simShift
  });

  const existingIdx = state.holes.findIndex(h => h.id === id);
  const holeInfo = {
    id,
    scheme: 'suncor',
    isCustom: true,
    label: `${id} (Loaded)`,
    minZ: fullStart,
    maxZ: fullEnd,
    focusZ: fullStart,
    simShift
  };
  if (existingIdx >= 0) state.holes[existingIdx] = holeInfo;
  else state.holes.unshift(holeInfo);

  rebuildHoleDropdown(id);
  loadSession(id);
  // When user opens a miniplot, pull up the geophysics clipboard right away so they can review it!
  if (loadedCurves) setClipboardOpen(true);
}

function openDebrief() {
  const res = evaluateSession(state.dataset, state.intervals, visibleTubes());
  $('#debriefSub').textContent = `${state.dataset.hole.id} · ${res.z0.toFixed(2)} - ${res.z1.toFixed(2)} m · Shift ${res.userShift >= 0 ? '+' : ''}${res.userShift.toFixed(2)}m (Reference ${res.trueShift >= 0 ? '+' : ''}${res.trueShift.toFixed(2)}m)`;

  $('#scoreGrid').innerHTML = `
    <div class="sc-card"><b>${Math.round(res.exactPct * 100)}%</b><span>Exact Facies Match</span></div>
    <div class="sc-card"><b>${Math.round(res.groupPct * 100)}%</b><span>Clay / Lithology Group</span></div>
    <div class="sc-card"><b>${res.avgContactErrCm !== null ? '+/-' + res.avgContactErrCm + ' cm' : '--'}</b><span>Contact Accuracy</span></div>
    <div class="sc-card"><b>+/-${res.shiftErrCm} cm</b><span>Depth Shift Error</span></div>
    <div class="sc-card"><b>${Math.round(res.prepPct * 100)}%</b><span>Cut &amp; 2/3 Slab Prep</span></div>
  `;

  renderDebriefCanvas($('#debriefCanvas'), state.dataset, state.intervals, res.z0, res.z1);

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
        ? '<span class="badge ok">Group Match</span>'
        : '<span class="badge diff">Differs</span>';
    div.innerHTML = `
      <div class="db-top">
        <span class="mono"><b>${r.top.toFixed(2)} - ${r.base.toFixed(2)} m</b></span>
        ${badge}
      </div>
      <div class="small" style="margin-bottom:4px">
        Your Pick: <b>${r.userMainCode === 'UNLOGGED' ? 'Unlogged' : uMeta.s}</b> &nbsp;|&nbsp;
        Reference: <b>${tMeta.s}${r.truth.qual || ''}</b> (${tMeta.n})
      </div>
      <div class="muted small" style="white-space:pre-wrap">${r.truth.desc || tMeta.l || ''}</div>
    `;
    list.appendChild(div);
  });

  $('#debriefTip').textContent = res.shiftErrCm > 10 && state.dataset.shiftSimEnabled
    ? `Depth shift: reference offset was ${res.trueShift >= 0 ? '+' : ''}${res.trueShift.toFixed(2)} m (your shift: ${res.userShift >= 0 ? '+' : ''}${res.userShift.toFixed(2)} m).`
    : 'Compare your logged intervals and descriptions against the reference log above.';

  $('#debriefModal').style.display = 'flex';
}

function setAppView(view) {
  const isInsp = view === 'inspector';
  $('#workspace').style.display = isInsp ? 'none' : 'flex';
  $('#inspectorView').style.display = isInsp ? 'flex' : 'none';
  document.querySelectorAll('.bench-only').forEach(el => { el.style.display = isInsp ? 'none' : 'flex'; });
  document.querySelectorAll('#appViewSeg span').forEach(sp => {
    sp.classList.toggle('on', sp.dataset.view === view);
  });
  if (faciesInspector) faciesInspector.setActive(isInsp);
}

function wireUI() {
  rebuildHoleDropdown();

  document.querySelectorAll('#appViewSeg span').forEach(sp => {
    sp.addEventListener('click', () => setAppView(sp.dataset.view));
  });

  $('#holeSelect').addEventListener('change', (e) => loadSession(e.target.value));
  $('#setJump').addEventListener('change', (e) => switchSet(parseInt(e.target.value, 10)));

  // File input & global drag-and-drop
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

  // Pull-up Geophysics Clipboard
  const toggleClip = () => setClipboardOpen(!state.clipboardOpen);
  $('#btnPullGeophys').addEventListener('click', toggleClip);
  $('#btnDockGeophys').addEventListener('click', toggleClip);
  $('#btnCloseClip').addEventListener('click', () => setClipboardOpen(false));

  // Depth Shift Controls (synced between sidebar & pull-up clipboard)
  const setUserShift = (val) => {
    if (!state.dataset) return;
    state.dataset.userShift = +Math.max(-1.5, Math.min(1.5, val)).toFixed(2);
    syncShiftControls();
    redrawGeophysics();
  };
  const setShiftSim = (enabled) => {
    if (!state.dataset) return;
    state.dataset.shiftSimEnabled = enabled;
    syncShiftControls();
    redrawGeophysics();
  };
  $('#chkShiftSim').addEventListener('change', (e) => setShiftSim(e.target.checked));
  $('#chkClipShift').addEventListener('change', (e) => setShiftSim(e.target.checked));
  $('#shiftSlider').addEventListener('input', (e) => setUserShift(parseFloat(e.target.value)));
  $('#clipShiftSlider').addEventListener('input', (e) => setUserShift(parseFloat(e.target.value)));
  $('#btnShiftDown').addEventListener('click', () => setUserShift((state.dataset?.userShift || 0) - 0.05));
  $('#btnShiftUp').addEventListener('click', () => setUserShift((state.dataset?.userShift || 0) + 0.05));
  $('#clipShiftDown').addEventListener('click', () => setUserShift((state.dataset?.userShift || 0) - 0.05));
  $('#clipShiftUp').addEventListener('click', () => setUserShift((state.dataset?.userShift || 0) + 0.05));
  $('#btnShiftZero').addEventListener('click', () => setUserShift(0));

  // Quick-Log "Here to Here" Popover controls
  const updQlThk = () => {
    const t = parseFloat($('#qlTop').value), b = parseFloat($('#qlBase').value);
    if (isFinite(t) && isFinite(b) && b > t) {
      $('#qlThk').textContent = `${(b - t).toFixed(2)} m`;
      const slot = coreScene.getActiveSlot();
      if (slot) coreScene.showRangeBracket(slot, t, b);
    }
  };
  $('#qlTop').addEventListener('input', updQlThk);
  $('#qlBase').addEventListener('input', updQlThk);
  $('#qlCancel').addEventListener('click', closeQuickLog);
  $('#qlApply').addEventListener('click', () => {
    const t = parseFloat($('#qlTop').value), b = parseFloat($('#qlBase').value);
    if (!isFinite(t) || !isFinite(b) || b <= t + 0.03) {
      toast('Base depth must be deeper than Top depth.', true);
      return;
    }
    applyRangeInterval(t, b, $('#qlFacies').value, $('#qlQual').value);
  });

  // 3-tube pagination & Prep All 3
  $('#prevSet').addEventListener('click', () => switchSet(state.setIndex - 1));
  $('#nextSet').addEventListener('click', () => switchSet(state.setIndex + 1));
  $('#btnQuickPrep').addEventListener('click', () => {
    coreScene.quickPrepTube(true);
    setTool('range');
    toast('All 3 tubes opened and 2/3-slabbed. Drag along any tube with Log Range to log intervals.');
  });

  // Zoom controls
  $('#btnZoomIn').addEventListener('click', () => coreScene.zoomBy(0.78));
  $('#btnZoomOut').addEventListener('click', () => coreScene.zoomBy(1.28));
  $('#btnFitTable').addEventListener('click', () => coreScene.fitTable());

  // Icon Toolbar
  document.querySelectorAll('#toolDock .tool-btn[data-tool]').forEach(btn => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });
  $('#btnPeelLid').addEventListener('click', () => {
    const ready = coreScene.slots.find(s => !s.tube.lidRemoved && s.tube.cutLeft >= 0.85 && s.tube.cutRight >= 0.85);
    if (ready) {
      coreScene.peelLid(ready);
      setTool('scrape');
    }
  });
  $('#btnRotateCore').addEventListener('click', () => coreScene.rollCore(Math.PI / 2));

  // Sidebar tabs
  document.querySelectorAll('#sideTabs button').forEach(b => {
    b.addEventListener('click', () => {
      document.querySelectorAll('#sideTabs button').forEach(x => x.classList.remove('on'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      b.classList.add('on');
      $('#pane-' + b.dataset.tab).classList.add('active');
      if (b.dataset.tab === 'geophys') redrawGeophysics();
    });
  });

  // Sidebar Editor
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
    if (!iv) return;
    const mid = +((iv.top + iv.base) / 2).toFixed(2);
    if (mid - iv.top < 0.04) return;
    const lower = { top: mid, base: iv.base, code: 'UNLOGGED', qual: '', bitumen: '', desc: '' };
    iv.base = mid;
    state.intervals.splice(state.selectedInterval + 1, 0, lower);
    state.selectedInterval++;
    renderIntervalList();
    renderEditor();
    coreScene.renderContacts(state.intervals, state.selectedInterval);
    redrawGeophysics();
  });

  $('#chartSearch').addEventListener('input', (e) => renderFaciesChart(e.target.value));

  // Audio toggle (SVG icon swap, no emojis)
  $('#btnAudio').addEventListener('click', () => {
    const muted = soundEngine.toggleMute();
    $('#audioIconOn').style.display = muted ? 'none' : 'block';
    $('#audioIconOff').style.display = muted ? 'block' : 'none';
  });

  // Debrief
  $('#btnDebrief').addEventListener('click', openDebrief);
  $('#closeDebrief').addEventListener('click', () => { $('#debriefModal').style.display = 'none'; });
  $('#debriefModal').addEventListener('click', (e) => {
    if (e.target.id === 'debriefModal') $('#debriefModal').style.display = 'none';
  });
  $('#btnExportCsv').addEventListener('click', () => exportLogCsv(state.dataset, state.intervals, false));
  $('#btnExportOGC').addEventListener('click', () => exportLogCsv(state.dataset, state.intervals, true));

  // Clean utility shortcuts (no numbered 1-5 steps)
  window.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    const k = e.key.toLowerCase();
    if (k === 'g') toggleClip();
    else if (k === 'r') coreScene.rollCore(Math.PI / 2);
    else if (k === 'p') {
      const ready = coreScene.slots.find(s => !s.tube.lidRemoved && s.tube.cutLeft >= 0.85 && s.tube.cutRight >= 0.85);
      if (ready) { coreScene.peelLid(ready); setTool('scrape'); }
    } else if (e.key === '[') switchSet(state.setIndex - 1);
    else if (e.key === ']') switchSet(state.setIndex + 1);
    else if (e.key === 'Escape') {
      $('#debriefModal').style.display = 'none';
      closeQuickLog();
      if (state.clipboardOpen) setClipboardOpen(false);
    }
  });
}

// Boot
initScene();
faciesInspector = new FaciesInspector($('#inspectorView'));
wireUI();
loadSession(state.holes[0].id);
