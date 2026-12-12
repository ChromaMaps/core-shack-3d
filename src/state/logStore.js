import { draftDescription } from '../sim/coreRuns.js';

const STORAGE_PREFIX = 'coreShack3d_log_v1_';

export function cloneIntervals(list) {
  return (list || []).map(iv => ({ ...iv }));
}

export function saveIntervalsToStorage(holeId, intervals, isMockAll = false) {
  if (!holeId || isMockAll) return;
  try {
    localStorage.setItem(STORAGE_PREFIX + holeId, JSON.stringify(intervals));
  } catch { /* ignore storage quota errors */ }
}

export function loadIntervalsFromStorage(holeId) {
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

export function clearHoleStorage(holeId) {
  try { localStorage.removeItem(STORAGE_PREFIX + holeId); } catch {}
}

/**
 * Pure interval writer: inserts [top, base] with `code`, trimming/splitting overlapping
 * intervals and auto-merging adjacent identical intervals so depths stay contiguous.
 */
export function writeIntervalRange(intervals, top, base, code, qual = '', bitumen = '', scheme = 'suncor') {
  const d0 = +Math.min(top, base).toFixed(2);
  const d1 = +Math.max(top, base).toFixed(2);
  if (d1 - d0 < 0.04) return null;

  const next = [];
  for (const iv of intervals) {
    if (iv.base <= d0 + 0.001 || iv.top >= d1 - 0.001) {
      next.push(iv);
    } else {
      if (iv.top < d0 - 0.01) next.push({ ...iv, base: d0 });
      if (iv.base > d1 + 0.01) next.push({ ...iv, top: d1 });
    }
  }
  const newIv = { top: d0, base: d1, code, qual, bitumen, desc: '' };
  if (code && code !== 'UNLOGGED') {
    newIv.desc = draftDescription(newIv, scheme);
  }
  next.push(newIv);
  next.sort((a, b) => a.top - b.top);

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

  let selectedIndex = clean.findIndex(iv => d0 >= iv.top - 0.01 && d1 <= iv.base + 0.01);
  if (selectedIndex < 0) selectedIndex = 0;
  return { intervals: clean, selectedIndex };
}
