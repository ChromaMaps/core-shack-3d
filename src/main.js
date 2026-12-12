import './style.css';
import {
  ZONES,
  getAvailableHoles,
  loadHoleDataset,
  getFaciesList,
  getFaciesMeta,
  getKnifeFaciesReadout,
  draftDescription,
  getHoleLocation,
  getFormationTops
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
import { renderGeophysicsStrip, depthFromGeophysicsEvent } from './ui/geophysicsStrip.js';
import { evaluateSession, renderDebriefCanvas, exportLogCsv } from './ui/scoring.js';
import { FaciesInspector } from './ui/faciesInspector.js';
import { Log2DView } from './ui/log2dView.js';
import { CrossSectionView } from './ui/crossSectionView.js';
import { EsriMapView } from './ui/esriMapView.js';

const $ = (sel) => document.querySelector(sel);

const QUICK_CHIPS_SUNCOR = ['TCS', 'TCTF', 'TFS', 'TFM', 'TCB', 'FCF', 'FCPBS', 'FCPBM', 'FP', 'PM', 'SMS', 'COAL', 'ARG', 'MIC', 'NR'];
const QUICK_CHIPS_QUAT = ['HO', 'HC', 'HA', 'HD', 'PLLB', 'PLLS', 'PFS', 'PFSG', 'PFG', 'PGTS', 'PGT', 'PGTC', 'PGC', 'KGR', 'NR'];
const QUICK_CHIPS_KC = ['KCG', 'KCF', 'KCD', 'KCC6', 'KCC5', 'KCC4', 'KCC3', 'KCC2', 'KCC1', 'KCB3', 'KCB2', 'KCB1', 'KCA', 'KCW', 'NR'];
const QUICK_CHIPS_DW = ['MIC', 'BIOMIC', 'ARG', 'CLAY', 'MARL', 'COL', 'NR'];
const QUICK_CHIPS_SYNCRUDE = ['11', '7', '10', '12', '21', '41', '1', '63', '26', '95', '96', 'NR'];
const STORAGE_PREFIX = 'coreShack3d_log_v1_';

const state = {
  holes: getAvailableHoles(),
  customHoles: new Map(),
  dataset: null,
  tubesPerSet: 3,
  preppedView: false,
  loupeOn: false,
  geoScale: 'fit', // 'fit' | '100' | '50'
  geoCenterZ: null,
  appView: 'bench', // 'bench' | 'log2d' | 'section' | 'map' | 'inspector'
  setIndex: 0,
  activeTubeIndex: 0,
  tool: 'cut',
  intervals: [],
  selectedInterval: 0,
  logFilter: 'set', // 'set' | 'all'
  hoverDepth: null,
  clipboardOpen: false,
  pendingRange: null, // { top, base }
  qlZone: 'AUTO',
  recentFacies: [],
  undoStack: [],
  redoStack: [],
  _contactDragSaved: false
};

let coreScene = null;
let faciesInspector = null;
let log2dView = null;
let crossSectionView = null;
let esriMapView = null;
let toastTimer = 0;
let knifeTimer = 0;

function toast(msg, bad = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 3800);
}

function totalSets() {
  if (!state.dataset) return 1;
  return Math.max(1, Math.ceil(state.dataset.tubes.length / state.tubesPerSet));
}

function visibleTubes() {
  if (!state.dataset) return [];
  const start = state.setIndex * state.tubesPerSet;
  return state.dataset.tubes.slice(start, start + state.tubesPerSet);
}

function activeTube() {
  if (!state.dataset) return null;
  return state.dataset.tubes[state.activeTubeIndex] || visibleTubes()[0] || null;
}

function getGeoOpts() {
  return { scale: state.geoScale, centerZ: state.geoCenterZ };
}

function sync2DLog() {
  if (log2dView && state.dataset) {
    log2dView.setData(state.dataset, state.intervals, state.selectedInterval);
  }
}

function buildMultiHoleEntries() {
  return state.holes
    .filter(h => !h.isMockAll)
    .map(h => {
      const customStore = h.isCustom ? state.customHoles.get(h.id) : null;
      const ds = (state.dataset && state.dataset.hole.id === h.id)
        ? state.dataset
        : loadHoleDataset(h, customStore);
      const saved = (state.dataset && state.dataset.hole.id === h.id)
        ? state.intervals
        : loadIntervalsFromStorage(h.id);
      return {
        id: h.id,
        label: h.label,
        scheme: h.scheme,
        isMockAll: !!h.isMockAll,
        dataset: ds,
        userIntervals: saved,
        loc: getHoleLocation(h.id),
        tops: getFormationTops(ds)
      };
    });
}

function redrawGeophysics() {
  if (!state.dataset) return;
  sync2DLog();
  const vis = visibleTubes();
  const act = activeTube();
  const opts = getGeoOpts();
  if ($('#pane-geophys').classList.contains('active')) {
    renderGeophysicsStrip($('#geophysCanvas'), state.dataset, vis, act, state.hoverDepth, state.intervals, opts);
  }
  if (state.clipboardOpen && vis.length) {
    $('#clipRange').textContent = `${vis[0].top.toFixed(2)} - ${vis[vis.length - 1].base.toFixed(2)} m`;
    renderGeophysicsStrip($('#clipGeophysCanvas'), state.dataset, vis, act, state.hoverDepth, state.intervals, opts);
  }
}

function setClipboardOpen(open) {
  state.clipboardOpen = open;
  $('#geophysClipboard').style.display = open ? 'flex' : 'none';
  $('#btnDockGeophys')?.classList.toggle('active', open);
  if (open) redrawGeophysics();
}

function cloneIntervals(list) {
  return (list || []).map(iv => ({ ...iv }));
}

function updateUndoButtons() {
  const u = $('#btnUndoLog');
  const r = $('#btnRedoLog');
  if (u) u.disabled = state.undoStack.length === 0;
  if (r) r.disabled = state.redoStack.length === 0;
}

function saveIntervalsToStorage() {
  if (!state.dataset || state.dataset.isMockAll) return;
  try {
    localStorage.setItem(STORAGE_PREFIX + state.dataset.hole.id, JSON.stringify(state.intervals));
  } catch { /* ignore storage quota errors */ }
}

function loadIntervalsFromStorage(holeId) {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + holeId);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length && parsed.every(iv => isFinite(iv.top) && isFinite(iv.base))) {
      return parsed;
    }
  } catch { /* ignore corrupt storage */ }
  return null;
}

function pushUndoSnapshot() {
  state.undoStack.push({
    intervals: cloneIntervals(state.intervals),
    selectedInterval: state.selectedInterval
  });
  if (state.undoStack.length > 50) state.undoStack.shift();
  state.redoStack = [];
  updateUndoButtons();
}

function undoLog() {
  if (!state.undoStack.length) return;
  state.redoStack.push({
    intervals: cloneIntervals(state.intervals),
    selectedInterval: state.selectedInterval
  });
  const snap = state.undoStack.pop();
  state.intervals = snap.intervals;
  state.selectedInterval = Math.min(snap.selectedInterval, Math.max(0, state.intervals.length - 1));
  saveIntervalsToStorage();
  updateUndoButtons();
  renderIntervalList();
  renderEditor();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
  toast('Undid last log change');
}

function redoLog() {
  if (!state.redoStack.length) return;
  state.undoStack.push({
    intervals: cloneIntervals(state.intervals),
    selectedInterval: state.selectedInterval
  });
  const snap = state.redoStack.pop();
  state.intervals = snap.intervals;
  state.selectedInterval = Math.min(snap.selectedInterval, Math.max(0, state.intervals.length - 1));
  saveIntervalsToStorage();
  updateUndoButtons();
  renderIntervalList();
  renderEditor();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
  toast('Redid log change');
}

function resetHoleLog() {
  if (!state.dataset) return;
  pushUndoSnapshot();
  state.intervals = [{
    top: state.dataset.zStart,
    base: state.dataset.zEnd,
    code: 'UNLOGGED',
    qual: '',
    bitumen: '',
    desc: ''
  }];
  state.selectedInterval = 0;
  try { localStorage.removeItem(STORAGE_PREFIX + state.dataset.hole.id); } catch {}
  renderIntervalList();
  renderEditor();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
  toast('Cleared log for this hole (Ctrl+Z to undo)');
}

function recordRecentFacies(code) {
  if (!code || code === 'UNLOGGED') return;
  state.recentFacies = [code, ...state.recentFacies.filter(c => c !== code)].slice(0, 6);
}

/**
 * Cleanly writes a logged interval [top, base] into state.intervals,
 * trimming/splitting any overlapping intervals so depths stay contiguous and non-overlapping.
 */
function applyRangeInterval(top, base, code, qual = '', bitumen = '') {
  const d0 = +Math.min(top, base).toFixed(2);
  const d1 = +Math.max(top, base).toFixed(2);
  if (d1 - d0 < 0.04) return;
  pushUndoSnapshot();
  recordRecentFacies(code);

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

  // Merge adjacent identical intervals (unlogged OR identical facies+qual+bitumen)
  const clean = [];
  for (const iv of next) {
    const prev = clean[clean.length - 1];
    if (prev
      && prev.code === iv.code
      && (prev.qual || '') === (iv.qual || '')
      && (prev.bitumen || '') === (iv.bitumen || '')
      && Math.abs(prev.base - iv.top) < 0.02) {
      prev.base = iv.base;
    } else {
      clean.push(iv);
    }
  }

  state.intervals = clean;
  state.selectedInterval = state.intervals.findIndex(iv => d0 >= iv.top - 0.01 && d1 <= iv.base + 0.01);
  if (state.selectedInterval < 0) state.selectedInterval = 0;
  saveIntervalsToStorage();

  closeQuickLog();
  renderIntervalList();
  renderEditor();
  updateTubeBar();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
}

function showRangeFloatTag(html, clientX, clientY) {
  const tag = $('#rangeFloatTag');
  const stage = $('#stageWrap');
  if (!tag || !stage || !isFinite(clientX) || !isFinite(clientY)) return;
  const rect = stage.getBoundingClientRect();
  const x = Math.max(96, Math.min(rect.width - 96, clientX - rect.left));
  const y = Math.max(46, Math.min(rect.height - 24, clientY - rect.top - 16));
  tag.innerHTML = html;
  tag.style.left = `${x}px`;
  tag.style.top = `${y}px`;
  tag.style.display = 'block';
}

function hideRangeFloatTag() {
  const tag = $('#rangeFloatTag');
  if (tag) tag.style.display = 'none';
}

function openQuickLog(top, base) {
  hideRangeFloatTag();
  state.pendingRange = { top, base };
  $('#qlTop').value = top.toFixed(2);
  $('#qlBase').value = base.toFixed(2);
  $('#qlThk').textContent = `${(base - top).toFixed(2)} m`;
  $('#qlQual').value = '';
  $('#qlSearch').value = '';

  // Pre-fill dropdown with existing facies if the range falls inside an already-logged interval
  const mid = (top + base) / 2;
  const existing = state.intervals.find(iv => mid >= iv.top && mid <= iv.base);
  const fallbackCode = state.recentFacies[0] || (state.dataset.scheme === 'syncrude' ? '11' : 'TCS');
  $('#qlFacies').value = existing && existing.code !== 'UNLOGGED' ? existing.code : fallbackCode;
  if (existing && existing.qual) $('#qlQual').value = existing.qual;

  // Smart placement: dock near top when dragging a bottom-row tube so the selected core stays visible!
  const pop = $('#quickLogPop');
  const slotIdx = coreScene ? coreScene.getSlotIndexForDepth(mid) : -1;
  const visCount = visibleTubes().length;
  const isBottomRow = visCount >= 3 && slotIdx >= visCount - (visCount >= 5 ? 2 : 1);
  pop.classList.toggle('dock-top', isBottomRow);

  renderQuickLogChips();
  if (coreScene) coreScene.showRangeBracket(top, base);
  pop.style.display = 'block';
}

function closeQuickLog() {
  state.pendingRange = null;
  hideRangeFloatTag();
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
      if (t && t.lidRemoved && !t._notifiedOpen) {
        t._notifiedOpen = true;
        toast(`Tube ${t.index + 1} opened. Use Scrape to clean the core.`);
      }
    },
    onKnifeHit: (depth) => {
      const info = getKnifeFaciesReadout(state.dataset, depth);
      const card = $('#knifeCard');
      card.innerHTML = `
        <div class="kn-head">
          <span class="sw" style="background:${info.color}"></span>
          <span class="kn-title">${info.symbol} - ${info.name}</span>
          <span class="kn-depth">${info.depth.toFixed(2)} m</span>
        </div>
        ${info.zone ? `<div class="kn-zone">${info.zone}</div>` : ''}
        <div class="kn-note">${info.note}</div>
      `;
      card.style.display = 'block';
      clearTimeout(knifeTimer);
      knifeTimer = setTimeout(() => { card.style.display = 'none'; }, 6000);
    },
    onRangePreview: (d0, d1, clientX, clientY) => {
      const thk = Math.max(0, d1 - d0);
      $('#hudDepth').textContent = `Range: ${d0.toFixed(2)} - ${d1.toFixed(2)} m (${thk.toFixed(2)} m)`;
      showRangeFloatTag(
        `${d0.toFixed(2)} → ${d1.toFixed(2)} m<span class="rf-thk">${thk.toFixed(2)} m</span><span class="rf-sub">Shift: 1cm</span>`,
        clientX,
        clientY
      );
    },
    onRangeSelected: (top, base) => {
      openQuickLog(top, base);
    },
    onSelectInterval: (idx) => {
      // Never jump away from the current 3-tube set when clicking directly on the bench!
      selectIntervalByIndex(idx, false);
    },
    onEditInterval: (idx) => {
      const iv = state.intervals[idx];
      if (!iv) return;
      selectIntervalByIndex(idx, false);
      openQuickLog(iv.top, iv.base);
    },
    onContactDrag: (contactIndex, newDepth, clientX, clientY) => {
      const iv = state.intervals[contactIndex];
      const nextIv = state.intervals[contactIndex + 1];
      if (!iv || !nextIv) return;
      if (!state._contactDragSaved) {
        pushUndoSnapshot();
        state._contactDragSaved = true;
      }
      iv.base = newDepth;
      nextIv.top = newDepth;
      const mA = getFaciesMeta(iv.code, state.dataset.scheme);
      const mB = getFaciesMeta(nextIv.code, state.dataset.scheme);
      const sA = iv.code === 'UNLOGGED' ? 'Unlogged' : mA.s;
      const sB = nextIv.code === 'UNLOGGED' ? 'Unlogged' : mB.s;
      $('#hudDepth').textContent = `Contact: ${newDepth.toFixed(2)} m (${sA} | ${sB})`;
      showRangeFloatTag(
        `Contact ${newDepth.toFixed(2)} m<span class="rf-thk">${sA} | ${sB}</span>`,
        clientX,
        clientY
      );
      if (state.selectedInterval === contactIndex || state.selectedInterval === contactIndex + 1) {
        renderEditor();
      }
      redrawGeophysics();
    },
    onContactDragEnd: (contactIndex, newDepth) => {
      state._contactDragSaved = false;
      hideRangeFloatTag();
      const iv = state.intervals[contactIndex];
      const nextIv = state.intervals[contactIndex + 1];
      if (iv && nextIv) {
        iv.base = newDepth;
        nextIv.top = newDepth;
      }
      saveIntervalsToStorage();
      renderIntervalList();
      renderEditor();
      coreScene.renderContacts(state.intervals, state.selectedInterval);
      redrawGeophysics();
    },
    onClickDepthInRange: (depth) => {
      hideRangeFloatTag();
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
      const targetSet = Math.floor(ti / state.tubesPerSet);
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
    const chunk = state.dataset.tubes.slice(s * state.tubesPerSet, (s + 1) * state.tubesPerSet);
    if (!chunk.length) continue;
    const first = chunk[0], last = chunk[chunk.length - 1];
    const o = document.createElement('option');
    o.value = String(s);
    const tSpan = first.index === last.index ? `T${first.index + 1}` : `T${first.index + 1}-T${last.index + 1}`;
    o.textContent = `Set ${s + 1}/${nSets}: ${first.top.toFixed(1)}-${last.base.toFixed(1)} m (${tSpan})`;
    sel.appendChild(o);
  }
  sel.value = String(state.setIndex);
}

function loadSession(holeId) {
  const info = state.holes.find(h => h.id === holeId) || state.holes[0];
  const customStore = info.isCustom ? state.customHoles.get(info.id) : null;
  state.dataset = loadHoleDataset(info, customStore);
  closeQuickLog();

  state.undoStack = [];
  state.redoStack = [];
  updateUndoButtons();

  // For the Mock All-Facies Atlas, pre-populate labeled intervals so every facies badge shows on the bench!
  let restoredCount = 0;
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
    const saved = loadIntervalsFromStorage(info.id);
    if (saved) {
      state.intervals = saved;
      restoredCount = saved.filter(iv => iv.code && iv.code !== 'UNLOGGED').length;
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
  }
  state.selectedInterval = 0;

  populateFaciesControls();
  renderFaciesChart();
  const focusTubeIdx = Math.min(state.dataset.tubes.length - 1, (state.dataset.initialSetIndex || 0) * 3);
  state.setIndex = Math.floor(focusTubeIdx / state.tubesPerSet);
  rebuildSetJumpDropdown();
  switchSet(state.setIndex);
  setTool(state.dataset.isMockAll ? 'pan' : 'cut');
  toast(restoredCount
    ? `${info.id}: Restored ${restoredCount} saved interval${restoredCount === 1 ? '' : 's'}`
    : `${info.id}: ${state.dataset.tubes.length} tubes (${state.dataset.zStart.toFixed(1)} - ${state.dataset.zEnd.toFixed(1)} m)`);
}

function switchSet(setIdx, forceActiveTube = null) {
  if (!state.dataset) return;
  const maxSet = totalSets() - 1;
  state.setIndex = Math.max(0, Math.min(maxSet, setIdx));
  state.hoverDepth = null;
  state.geoCenterZ = null;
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

  // Pre-warm next and previous sets during idle time so Prev / Next is instant!
  const nextStart = (state.setIndex + 1) * state.tubesPerSet;
  const prevStart = Math.max(0, (state.setIndex - 1) * state.tubesPerSet);
  const preList = [
    ...state.dataset.tubes.slice(nextStart, nextStart + state.tubesPerSet),
    ...(state.setIndex > 0 ? state.dataset.tubes.slice(prevStart, prevStart + state.tubesPerSet) : [])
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
  $('#prevSet').disabled = state.setIndex === 0;
  $('#nextSet').disabled = state.setIndex >= nSets - 1;

  const slotsBox = $('#tubeSlots');
  slotsBox.innerHTML = '';
  vis.forEach(t => {
    const isAct = t.index === state.activeTubeIndex;
    const isPrep = state.preppedView || t.lidRemoved;
    const cutPct = isPrep ? 100 : Math.round(((t.cutLeft + t.cutRight) / 2) * 100);
    const scrPct = state.preppedView ? 100 : Math.round(t.scrapeProgress * 100);
    const donePrep = isPrep && scrPct >= 75;
    const pill = document.createElement('span');
    pill.className = 'pill' + (donePrep ? ' done' : '') + (isAct ? ' active-slot' : '');
    const recStr = (typeof t.recoveryPct === 'number' && t.recoveryPct < 99) ? ` · Rec ${t.recoveryPct}%` : '';
    pill.textContent = `T${t.index + 1}: ${isPrep ? `${scrPct}%` : `Cut ${cutPct}%`}${recStr}`;
    pill.title = `Tube ${t.index + 1} (${t.top.toFixed(2)} - ${t.base.toFixed(2)} m${recStr})`;
    pill.addEventListener('click', () => {
      state.activeTubeIndex = t.index;
      coreScene.setActiveTube(t.index);
      updateTubeBar();
      updateHudReadout();
      redrawGeophysics();
    });
    slotsBox.appendChild(pill);
  });
}

function updateHudReadout() {
  $('#hudDepth').textContent = state.hoverDepth !== null
    ? `${state.hoverDepth.toFixed(2)} m`
    : '-- m';

  const toolNames = {
    pan: 'Pan',
    orbit: 'Orbit',
    cut: 'Cut PVC',
    scrape: 'Scrape',
    poke: 'Knife',
    range: 'Log Range'
  };
  const hudTool = $('#hudTool');
  if (hudTool) hudTool.textContent = toolNames[state.tool] || state.tool;
}

function mergeSelectedInterval() {
  if (state.intervals.length <= 1) return;
  pushUndoSnapshot();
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
  saveIntervalsToStorage();
  renderIntervalList();
  renderEditor();
  updateTubeBar();
  coreScene.renderContacts(state.intervals, state.selectedInterval);
  redrawGeophysics();
}

function getSmartChipCodes() {
  if (!state.dataset) return QUICK_CHIPS_SUNCOR;
  if (state.dataset.scheme === 'syncrude') return QUICK_CHIPS_SYNCRUDE;

  const q = ($('#qlSearch')?.value || '').trim().toLowerCase();
  if (q) {
    const all = getFaciesList('suncor');
    const hits = all
      .filter(f => f.c.toLowerCase().includes(q) || f.s.toLowerCase().includes(q) || f.n.toLowerCase().includes(q))
      .slice(0, 16)
      .map(f => f.c);
    if ('nr'.includes(q) || 'no recovery'.includes(q)) hits.push('NR');
    return hits;
  }

  if (state.qlZone === 'Q') return QUICK_CHIPS_QUAT;
  if (state.qlZone === 'KC') return QUICK_CHIPS_KC;
  if (state.qlZone === 'KM') return QUICK_CHIPS_SUNCOR;
  if (state.qlZone === 'DW') return QUICK_CHIPS_DW;

  // AUTO / Smart: combine recently used facies + formation-matched chips based on current depth
  let baseList = QUICK_CHIPS_SUNCOR;
  if (state.pendingRange && state.dataset.truth) {
    const mid = (state.pendingRange.top + state.pendingRange.base) / 2;
    const tr = state.dataset.truth.find(t => mid >= t.top - 0.01 && mid <= t.base + 0.01);
    const z = tr ? getFaciesMeta(tr.code, 'suncor').z : '';
    if (z === 'Q' || z === 'KGR') baseList = QUICK_CHIPS_QUAT;
    else if (z === 'KC') baseList = QUICK_CHIPS_KC;
    else if (z === 'DW') baseList = QUICK_CHIPS_DW;
  }
  const merged = [];
  for (const c of [...state.recentFacies, ...baseList]) {
    if (!merged.includes(c)) merged.push(c);
    if (merged.length >= 16) break;
  }
  return merged;
}

function renderQuickLogChips() {
  const chipsBox = $('#qlChips');
  if (!chipsBox || !state.dataset) return;
  chipsBox.innerHTML = '';
  const codes = getSmartChipCodes();
  if (!codes.length) {
    chipsBox.innerHTML = '<span class="muted small">No matching facies</span>';
    return;
  }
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
  const zoneBar = $('#qlZoneTabs');
  if (zoneBar) zoneBar.style.display = state.dataset.scheme === 'syncrude' ? 'none' : 'flex';
  renderQuickLogChips();
}

function renderIntervalList() {
  const listEl = $('#intervalList');
  listEl.innerHTML = '';
  const vis = visibleTubes();
  const rTop = vis.length ? vis[0].top : 0;
  const rBase = vis.length ? vis[vis.length - 1].base : 0;

  let shown = 0;
  state.intervals.forEach((iv, idx) => {
    const onTable = iv.base > rTop + 0.01 && iv.top < rBase - 0.01;
    if (state.logFilter === 'set' && !onTable) return;
    shown++;

    const meta = getFaciesMeta(iv.code, state.dataset.scheme);
    const row = document.createElement('div');
    row.className = 'irow' + (idx === state.selectedInterval ? ' on' : '');
    if (!onTable) row.style.opacity = '0.56';

    const label = iv.code === 'UNLOGGED' ? 'Unlogged' : `${meta.s}${iv.qual || ''} · ${meta.n}`;
    const thk = Math.max(0, iv.base - iv.top).toFixed(2);
    row.innerHTML = `
      <span class="ibar" style="background:${meta.col}"></span>
      <span class="d">${iv.top.toFixed(2)}-${iv.base.toFixed(2)}</span>
      <div>
        <div class="t">${label}</div>
        <div class="s">${iv.desc ? iv.desc.split('\n')[0] : (onTable ? 'On bench' : 'Other tube set')}</div>
      </div>
      <span class="thk">${thk}m</span>
    `;
    row.addEventListener('click', () => selectIntervalByIndex(idx));
    listEl.appendChild(row);
  });

  if (!shown) {
    listEl.innerHTML = '<div class="muted small" style="padding:10px">No intervals in this set yet.</div>';
  }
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
  const showBitumen = iv.code === 'UNLOGGED'
    || ((meta.z === 'UKM' || meta.z === 'MKM' || meta.z === 'LKM') && (meta.g === 'S' || meta.g === 'SH' || meta.g === 'MH'));
  const bitWrap = $('#edBitumenWrap');
  if (bitWrap) bitWrap.style.display = showBitumen ? '' : 'none';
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
        pushUndoSnapshot();
        recordRecentFacies(f.c);
        iv.code = f.c;
        if (!iv.desc) iv.desc = draftDescription(iv, state.dataset.scheme);
        saveIntervalsToStorage();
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

  state.customHoles.set(id, {
    curves,
    truth,
    scheme: 'suncor',
    fullStart,
    fullEnd
  });

  const existingIdx = state.holes.findIndex(h => h.id === id);
  const holeInfo = {
    id,
    scheme: 'suncor',
    isCustom: true,
    label: `${id} (Loaded)`,
    minZ: fullStart,
    maxZ: fullEnd,
    focusZ: fullStart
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
  $('#debriefSub').textContent = `${state.dataset.hole.id} · ${res.z0.toFixed(2)} - ${res.z1.toFixed(2)} m`;

  $('#scoreGrid').innerHTML = `
    <div class="sc-card"><b>${Math.round(res.exactPct * 100)}%</b><span>Exact Facies Match</span></div>
    <div class="sc-card"><b>${Math.round(res.groupPct * 100)}%</b><span>Clay / Lithology Group</span></div>
    <div class="sc-card"><b>${res.avgContactErrCm !== null ? '+/-' + res.avgContactErrCm + ' cm' : '--'}</b><span>Contact Accuracy</span></div>
    <div class="sc-card"><b>${Math.round(res.prepPct * 100)}%</b><span>Cut &amp; Scrape Prep</span></div>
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

  $('#debriefTip').textContent = 'Compare your logged intervals and descriptions against the reference log above.';
  $('#debriefModal').style.display = 'flex';
}

function setAppView(view) {
  state.appView = view;
  const isBench = view === 'bench';
  const is2D = view === 'log2d';
  const isSec = view === 'section';
  const isMap = view === 'map';
  const isInsp = view === 'inspector';

  $('#workspace').style.display = (isBench || is2D) ? 'flex' : 'none';
  $('#stageWrap').style.display = isBench ? 'block' : 'none';
  $('#log2dWrap').style.display = is2D ? 'flex' : 'none';
  $('#sectionView').style.display = isSec ? 'flex' : 'none';
  $('#mapView').style.display = isMap ? 'flex' : 'none';
  $('#inspectorView').style.display = isInsp ? 'flex' : 'none';

  document.querySelectorAll('.hole-only').forEach(el => {
    el.style.display = (isBench || is2D) ? 'flex' : 'none';
  });
  document.querySelectorAll('#appViewSeg span').forEach(sp => {
    sp.classList.toggle('on', sp.dataset.view === view);
  });

  if (faciesInspector) faciesInspector.setActive(isInsp);
  if (log2dView) {
    log2dView.setActive(is2D);
    if (is2D && state.dataset) {
      log2dView.setData(state.dataset, state.intervals, state.selectedInterval);
      const act = activeTube();
      if (act) log2dView.scrollToDepth(act.top);
    }
  }
  if (isSec && crossSectionView) {
    crossSectionView.setHoles(buildMultiHoleEntries());
    crossSectionView.setActive(true);
  } else if (crossSectionView) {
    crossSectionView.setActive(false);
  }
  if (isMap && esriMapView) {
    esriMapView.setHoles(buildMultiHoleEntries(), state.dataset?.hole.id);
    esriMapView.setActive(true);
  } else if (esriMapView) {
    esriMapView.setActive(false);
  }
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
  $('#btnDockGeophys').addEventListener('click', toggleClip);
  $('#btnCloseClip').addEventListener('click', () => setClipboardOpen(false));

  // Theme toggle (Unified Dark Studio default + optional Light mode)
  const applyTheme = (theme) => {
    const isLight = theme === 'light';
    if (isLight) document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
    $('#themeIconLight').style.display = isLight ? 'none' : 'block';
    $('#themeIconDark').style.display = isLight ? 'block' : 'none';
    try { localStorage.setItem('coreShack3d_theme', isLight ? 'light' : 'dark'); } catch {}
  };
  try {
    const savedTheme = localStorage.getItem('coreShack3d_theme');
    if (savedTheme === 'light') applyTheme('light');
  } catch {}
  $('#btnTheme').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    applyTheme(cur === 'light' ? 'dark' : 'light');
  });

  // Collapsible right sidebar
  $('#btnToggleSidebar').addEventListener('click', () => {
    $('#workspace').classList.toggle('side-collapsed');
  });

  // Wet/Dry core surface & Overhead Inspection Lamp toggles
  let wetOn = false;
  $('#btnWetCore').addEventListener('click', () => {
    wetOn = !wetOn;
    coreScene.setWetCore(wetOn);
    const btn = $('#btnWetCore');
    btn.classList.toggle('on', wetOn);
    btn.textContent = wetOn ? 'Wet' : 'Dry';
    toast(wetOn ? 'Wet core mode — subtle laminations & speckles enhanced' : 'Dry core mode');
  });
  let lampOn = false;
  $('#btnLamp').addEventListener('click', () => {
    lampOn = !lampOn;
    coreScene.setLampBoost(lampOn);
    $('#btnLamp').classList.toggle('on', lampOn);
  });

  // Help / Shortcuts popover
  $('#btnHelp').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('#helpPop');
    const open = pop.style.display !== 'block';
    pop.style.display = open ? 'block' : 'none';
    $('#btnHelp').classList.toggle('on', open);
  });
  window.addEventListener('click', (e) => {
    if (!e.target.closest('#helpWrap')) {
      $('#helpPop').style.display = 'none';
      $('#btnHelp').classList.remove('on');
    }
  });

  // Quick-Log "Here to Here" Popover controls
  const updQlThk = () => {
    const t = parseFloat($('#qlTop').value), b = parseFloat($('#qlBase').value);
    if (isFinite(t) && isFinite(b) && b > t) {
      $('#qlThk').textContent = `${(b - t).toFixed(2)} m`;
      coreScene.showRangeBracket(t, b);
    }
  };
  const submitQuickLog = () => {
    const t = parseFloat($('#qlTop').value), b = parseFloat($('#qlBase').value);
    if (!isFinite(t) || !isFinite(b) || b <= t + 0.03) {
      toast('Base depth must be deeper than Top depth.', true);
      return;
    }
    applyRangeInterval(t, b, $('#qlFacies').value, $('#qlQual').value);
  };
  $('#qlTop').addEventListener('input', updQlThk);
  $('#qlBase').addEventListener('input', updQlThk);
  $('#qlCancel').addEventListener('click', closeQuickLog);
  $('#qlApply').addEventListener('click', submitQuickLog);
  $('#qlUnlog').addEventListener('click', () => {
    const t = parseFloat($('#qlTop').value), b = parseFloat($('#qlBase').value);
    if (isFinite(t) && isFinite(b) && b > t + 0.03) {
      applyRangeInterval(t, b, 'UNLOGGED', '');
    }
  });
  $('#quickLogPop').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitQuickLog();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeQuickLog();
    }
  });

  // Quick-Log zone tabs & search filter
  document.querySelectorAll('#qlZoneTabs .qzt').forEach(btn => {
    btn.addEventListener('click', () => {
      state.qlZone = btn.dataset.z;
      document.querySelectorAll('#qlZoneTabs .qzt').forEach(b => b.classList.toggle('on', b.dataset.z === state.qlZone));
      renderQuickLogChips();
    });
  });
  $('#qlSearch').addEventListener('input', renderQuickLogChips);

  // Undo / Redo / Reset / Export log buttons
  $('#btnUndoLog').addEventListener('click', undoLog);
  $('#btnRedoLog').addEventListener('click', redoLog);
  $('#btnResetLog').addEventListener('click', resetHoleLog);
  $('#btnExportCsvQuick')?.addEventListener('click', () => exportLogCsv(state.dataset, state.intervals, false));

  // Geophysics vertical scale (Fit | 1:100 | 1:50) + scroll-wheel pan when zoomed
  document.querySelectorAll('[data-geo-scale] .gsb').forEach(btn => {
    btn.addEventListener('click', () => {
      state.geoScale = btn.dataset.s;
      const vis = visibleTubes();
      if (state.geoScale === 'fit') state.geoCenterZ = null;
      else if (!isFinite(state.geoCenterZ) && vis.length) {
        const act = activeTube() || vis[0];
        state.geoCenterZ = (act.top + act.base) / 2;
      }
      document.querySelectorAll('[data-geo-scale] .gsb').forEach(b => b.classList.toggle('on', b.dataset.s === state.geoScale));
      redrawGeophysics();
    });
  });

  // Bidirectional Geophysics Hover, Click & Wheel Pan
  const bindGeophysCanvas = (canvas) => {
    if (!canvas) return;
    canvas.addEventListener('pointermove', (e) => {
      const vis = visibleTubes();
      const z = depthFromGeophysicsEvent(canvas, vis, e.clientY, getGeoOpts());
      state.hoverDepth = z;
      updateHudReadout();
      redrawGeophysics();
      if (coreScene) coreScene.setExternalHoverDepth(z);
    });
    canvas.addEventListener('pointerleave', () => {
      state.hoverDepth = null;
      updateHudReadout();
      redrawGeophysics();
      if (coreScene) coreScene.setExternalHoverDepth(null);
    });
    canvas.addEventListener('click', (e) => {
      const vis = visibleTubes();
      const z = depthFromGeophysicsEvent(canvas, vis, e.clientY, getGeoOpts());
      if (z === null) return;
      const tb = vis.find(t => z >= t.top - 0.01 && z <= t.base + 0.01);
      if (tb) {
        state.activeTubeIndex = tb.index;
        coreScene.setActiveTube(tb.index);
        updateTubeBar();
      }
      const idx = state.intervals.findIndex(iv => z >= iv.top - 0.01 && z <= iv.base + 0.01);
      if (idx >= 0) selectIntervalByIndex(idx, false);
    });
    canvas.addEventListener('wheel', (e) => {
      if (state.geoScale === 'fit') return;
      e.preventDefault();
      const vis = visibleTubes();
      if (!vis.length) return;
      const cur = isFinite(state.geoCenterZ) ? state.geoCenterZ : (vis[0].top + vis[vis.length - 1].base) / 2;
      const step = state.geoScale === '50' ? 0.35 : 0.65;
      state.geoCenterZ = Math.max(vis[0].top, Math.min(vis[vis.length - 1].base, cur + (e.deltaY > 0 ? step : -step)));
      redrawGeophysics();
    }, { passive: false });
  };
  bindGeophysCanvas($('#geophysCanvas'));
  bindGeophysCanvas($('#clipGeophysCanvas'));

  // Tube pagination, 1-6 tube count selector & Prepped toggle
  $('#prevSet').addEventListener('click', () => switchSet(state.setIndex - 1));
  $('#nextSet').addEventListener('click', () => switchSet(state.setIndex + 1));
  $('#tubeCountSelect').addEventListener('change', (e) => {
    const n = Math.max(1, Math.min(6, parseInt(e.target.value, 10) || 3));
    state.tubesPerSet = n;
    const targetSet = Math.floor(state.activeTubeIndex / n);
    rebuildSetJumpDropdown();
    switchSet(targetSet, state.activeTubeIndex);
  });
  $('#btnPreppedToggle').addEventListener('click', () => {
    state.preppedView = !state.preppedView;
    coreScene.setPreppedView(state.preppedView);
    $('#btnPreppedToggle').classList.toggle('on', state.preppedView);
    updateTubeBar();
    if (state.preppedView && state.tool === 'cut') setTool('range');
    toast(state.preppedView ? 'Prepped view ON — all tubes shown open & slabbed' : 'Prepped view OFF — showing actual tube prep state');
  });

  // Core Log filter (This Set vs Full Hole)
  document.querySelectorAll('#logFilterSeg span').forEach(sp => {
    sp.addEventListener('click', () => {
      state.logFilter = sp.dataset.f;
      document.querySelectorAll('#logFilterSeg span').forEach(x => x.classList.toggle('on', x.dataset.f === state.logFilter));
      renderIntervalList();
    });
  });

  // Zoom controls
  $('#btnZoomIn').addEventListener('click', () => coreScene.zoomBy(0.78));
  $('#btnZoomOut').addEventListener('click', () => coreScene.zoomBy(1.28));
  $('#btnFitTable').addEventListener('click', () => coreScene.fitTable());

  // Icon Toolbar & Hand Lens Loupe
  document.querySelectorAll('#toolDock .tool-btn[data-tool]').forEach(btn => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });
  const toggleLoupe = () => {
    state.loupeOn = !state.loupeOn;
    coreScene.setLoupe(state.loupeOn);
    $('#btnLoupe')?.classList.toggle('active', state.loupeOn);
  };
  $('#btnLoupe')?.addEventListener('click', toggleLoupe);
  $('#btnRotateCore').addEventListener('click', () => coreScene.rollCore(Math.PI / 2));
  $('#knifeCard').addEventListener('click', () => { $('#knifeCard').style.display = 'none'; });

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
  const applyEdit = (recordUndo = true) => {
    const iv = state.intervals[state.selectedInterval];
    if (!iv) return;
    if (recordUndo) pushUndoSnapshot();
    iv.code = $('#edFacies').value;
    iv.qual = $('#edQual').value;
    iv.bitumen = $('#edBitumen').value;
    iv.desc = $('#edDesc').value;
    recordRecentFacies(iv.code);
    saveIntervalsToStorage();
    renderIntervalList();
    renderEditor();
    updateTubeBar();
    coreScene.renderContacts(state.intervals, state.selectedInterval);
    redrawGeophysics();
  };
  $('#edFacies').addEventListener('change', () => {
    const iv = state.intervals[state.selectedInterval];
    if (iv) {
      pushUndoSnapshot();
      iv.code = $('#edFacies').value;
      if (iv.code !== 'UNLOGGED') iv.desc = draftDescription(iv, state.dataset.scheme);
    }
    applyEdit(false);
  });
  $('#edQual').addEventListener('change', () => applyEdit(true));
  $('#edBitumen').addEventListener('change', () => applyEdit(true));
  $('#edDesc').addEventListener('input', () => {
    const iv = state.intervals[state.selectedInterval];
    if (iv) iv.desc = $('#edDesc').value;
    saveIntervalsToStorage();
    renderIntervalList();
  });

  const applyDepthEdit = () => {
    const i = state.selectedInterval;
    const iv = state.intervals[i];
    if (!iv) return;
    const nt = parseFloat($('#edTop').value);
    const nb = parseFloat($('#edBase').value);
    if (isFinite(nt) && isFinite(nb) && nb > nt + 0.04) {
      pushUndoSnapshot();
      iv.top = +nt.toFixed(2);
      iv.base = +nb.toFixed(2);
      if (i > 0) state.intervals[i - 1].base = iv.top;
      if (i < state.intervals.length - 1) state.intervals[i + 1].top = iv.base;
      saveIntervalsToStorage();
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
    pushUndoSnapshot();
    iv.desc = draftDescription(iv, state.dataset.scheme);
    saveIntervalsToStorage();
    renderEditor();
    renderIntervalList();
  });
  $('#edSplit').addEventListener('click', () => {
    const iv = state.intervals[state.selectedInterval];
    if (!iv) return;
    const mid = +((iv.top + iv.base) / 2).toFixed(2);
    if (mid - iv.top < 0.04) return;
    pushUndoSnapshot();
    const lower = { top: mid, base: iv.base, code: 'UNLOGGED', qual: '', bitumen: '', desc: '' };
    iv.base = mid;
    state.intervals.splice(state.selectedInterval + 1, 0, lower);
    state.selectedInterval++;
    saveIntervalsToStorage();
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

  // Debrief (modal kept available if re-enabled later)
  $('#btnDebrief')?.addEventListener('click', openDebrief);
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
    if ((e.ctrlKey || e.metaKey) && k === 'z') {
      e.preventDefault();
      if (e.shiftKey) redoLog();
      else undoLog();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && k === 'y') {
      e.preventDefault();
      redoLog();
      return;
    }
    if (k === '1') setTool('pan');
    else if (k === '2') setTool('orbit');
    else if (k === '3') setTool('cut');
    else if (k === '4') setTool('scrape');
    else if (k === '5') setTool('poke');
    else if (k === '6') setTool('range');
    else if (k === 'm') toggleLoupe();
    else if (k === 'f') coreScene.fitTable();
    else if (k === 'g') toggleClip();
    else if (k === 'r') coreScene.rollCore(Math.PI / 2);
    else if (e.key === '[') switchSet(state.setIndex - 1);
    else if (e.key === ']') switchSet(state.setIndex + 1);
    else if (e.key === 'Enter' && state.pendingRange && $('#quickLogPop').style.display !== 'none') {
      e.preventDefault();
      $('#qlApply').click();
    } else if (e.key === 'Escape') {
      $('#debriefModal').style.display = 'none';
      $('#knifeCard').style.display = 'none';
      $('#helpPop').style.display = 'none';
      $('#btnHelp').classList.remove('on');
      closeQuickLog();
      if (state.clipboardOpen) setClipboardOpen(false);
    }
  });
}

// Boot
initScene();
faciesInspector = new FaciesInspector($('#inspectorView'));
log2dView = new Log2DView($('#log2dWrap'), {
  onRangeSelected: (top, base) => {
    // Move Quick-Log popover cleanly into fixed viewport center-bottom when logging in 2D mode
    openQuickLog(top, base);
  },
  onSelectInterval: (idx) => selectIntervalByIndex(idx, false),
  onContactDrag: (idx, depth) => {
    const iv = state.intervals[idx];
    const nx = state.intervals[idx + 1];
    if (!iv || !nx) return;
    if (!state._contactDragSaved) {
      pushUndoSnapshot();
      state._contactDragSaved = true;
    }
    iv.base = depth;
    nx.top = depth;
    if (state.selectedInterval === idx || state.selectedInterval === idx + 1) renderEditor();
  },
  onContactDragEnd: (idx, depth) => {
    state._contactDragSaved = false;
    const iv = state.intervals[idx];
    const nx = state.intervals[idx + 1];
    if (iv && nx) { iv.base = depth; nx.top = depth; }
    saveIntervalsToStorage();
    renderIntervalList();
    renderEditor();
    coreScene.renderContacts(state.intervals, state.selectedInterval);
    redrawGeophysics();
  },
  onJumpTo3D: (z) => {
    const ti = state.dataset.tubes.findIndex(tb => z >= tb.top - 0.01 && z <= tb.base + 0.01);
    setAppView('bench');
    if (ti >= 0) switchSet(Math.floor(ti / state.tubesPerSet), ti);
  }
});
crossSectionView = new CrossSectionView($('#sectionView'), {
  onOpenHole: (holeId) => {
    $('#holeSelect').value = holeId;
    loadSession(holeId);
    setAppView('bench');
  }
});
esriMapView = new EsriMapView($('#mapView'), {
  onOpenHole: (holeId, targetView) => {
    $('#holeSelect').value = holeId;
    loadSession(holeId);
    setAppView(targetView || 'bench');
  },
  onOpenSectionLine: (ids) => {
    crossSectionView.setHoles(buildMultiHoleEntries());
    crossSectionView.setSectionOrder(ids);
    setAppView('section');
  },
  onToast: (msg, bad) => toast(msg, bad)
});
wireUI();
loadSession(state.holes[0].id);
