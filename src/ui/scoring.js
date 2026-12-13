import { getFaciesMeta, sampleCurveAt } from '../sim/coreRuns.js';

/**
 * Scores the user's logged intervals against the ground-truth geologist core log
 * across the session's depth range [zStart, zEnd].
 */
export function evaluateSession(dataset, userIntervals, fallbackTubes = null) {
  const step = 0.05;
  // Focus evaluation & debrief view on the depth window the user actually logged (or active bench tubes)
  const loggedIvs = userIntervals.filter(iv => iv.code && iv.code !== 'UNLOGGED');
  let z0 = dataset.zStart;
  let z1 = dataset.zEnd;
  if (loggedIvs.length) {
    z0 = Math.max(dataset.zStart, Math.min(...loggedIvs.map(iv => iv.top)) - 0.5);
    z1 = Math.min(dataset.zEnd, Math.max(...loggedIvs.map(iv => iv.base)) + 0.5);
  } else if (fallbackTubes && fallbackTubes.length) {
    z0 = fallbackTubes[0].top;
    z1 = fallbackTubes[fallbackTubes.length - 1].base;
  }
  z0 = +z0.toFixed(2);
  z1 = +z1.toFixed(2);

  const findAt = (arr, z) => arr.find(b => z >= b.top - 1e-4 && z < b.base + 1e-4);

  let totalSamples = 0;
  let loggedSamples = 0;
  let exactHits = 0;
  let groupHits = 0;

  for (let z = z0 + step / 2; z < z1; z += step) {
    const tr = findAt(dataset.truth, z);
    if (!tr || tr.code === 'NR') continue;
    totalSamples++;

    const u = findAt(userIntervals, z);
    if (!u || !u.code || u.code === 'UNLOGGED') continue;
    loggedSamples++;

    if (u.code === tr.code) exactHits++;
    const gT = getFaciesMeta(tr.code, dataset.scheme).g;
    const gU = getFaciesMeta(u.code, dataset.scheme).g;
    if (gT && gT === gU) groupHits++;
  }

  // Contact accuracy: for each true interior contact in [z0, z1], distance to nearest user contact
  const trueContacts = [];
  for (let i = 0; i < dataset.truth.length; i++) {
    const b = dataset.truth[i].base;
    if (b > z0 + 0.05 && b < z1 - 0.05) trueContacts.push(b);
  }
  const userContacts = userIntervals
    .map(iv => iv.base)
    .filter(b => b > z0 + 0.05 && b < z1 - 0.05);

  let contactErrSum = 0;
  let contactCount = 0;
  for (const tc of trueContacts) {
    if (!userContacts.length) break;
    const best = Math.min(...userContacts.map(uc => Math.abs(uc - tc)));
    contactErrSum += best;
    contactCount++;
  }

  // Core prep completion (evaluated only on tubes overlapping the logged/active depth window [z0, z1])
  const scopedTubes = dataset.tubes.filter(t => t.base > z0 + 0.01 && t.top < z1 - 0.01);
  const prepPool = scopedTubes.length ? scopedTubes : (fallbackTubes && fallbackTubes.length ? fallbackTubes : dataset.tubes);
  const prepAvg = prepPool.reduce((acc, t) => {
    const cut = t.lidRemoved ? 1 : (t.cutLeft + t.cutRight) * 0.4;
    return acc + (cut * 0.4 + t.scrapeProgress * 0.6);
  }, 0) / Math.max(1, prepPool.length);

  // Per truth-interval breakdown
  const truthInRange = dataset.truth
    .filter(t => t.base > z0 + 0.01 && t.top < z1 - 0.01)
    .map(t => {
      const a = Math.max(z0, t.top);
      const b = Math.min(z1, t.base);
      const overlaps = userIntervals.filter(u => u.base > a + 0.01 && u.top < b - 0.01);
      const cov = {};
      overlaps.forEach(u => {
        const len = Math.min(b, u.base) - Math.max(a, u.top);
        const k = u.code || 'UNLOGGED';
        cov[k] = (cov[k] || 0) + len;
      });
      const main = Object.entries(cov).sort((x, y) => y[1] - x[1])[0];
      const userMainCode = main ? main[0] : 'UNLOGGED';
      const exact = t.code === 'NR' ? userMainCode === 'NR' : userMainCode === t.code;
      const gT = getFaciesMeta(t.code, dataset.scheme).g;
      const gU = getFaciesMeta(userMainCode, dataset.scheme).g;
      const groupMatch = gT && gT === gU;
      return {
        top: a,
        base: b,
        truth: t,
        userMainCode,
        exact,
        groupMatch
      };
    });

  return {
    z0,
    z1,
    totalM: +(totalSamples * step).toFixed(2),
    loggedPct: totalSamples ? loggedSamples / totalSamples : 0,
    exactPct: totalSamples ? exactHits / totalSamples : 0,
    groupPct: totalSamples ? groupHits / totalSamples : 0,
    avgContactErrCm: contactCount ? Math.round((contactErrSum / contactCount) * 100) : null,
    prepPct: prepAvg,
    rows: truthInRange
  };
}

/**
 * Draws a crisp side-by-side comparison canvas inside the Debrief modal:
 * Depth | GR | Rt | Your Log | Geologist Truth
 */
export function renderDebriefCanvas(canvas, dataset, userIntervals, z0Override = null, z1Override = null) {
  if (!canvas || !dataset) return;
  const W = 310;
  const H = 360;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.save();
  g.scale(dpr, dpr);

  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);

  const headH = 30;
  const bodyH = H - headH - 8;
  const z0 = z0Override !== null ? z0Override : dataset.zStart;
  const z1 = z1Override !== null ? z1Override : dataset.zEnd;
  const yOf = (z) => headH + ((z - z0) / (z1 - z0)) * bodyH;

  const cols = [42, 108, 174, 240, 306];
  g.fillStyle = '#faf9f5';
  g.fillRect(0, 0, W, headH);
  g.strokeStyle = '#e2ded4';
  g.beginPath();
  g.moveTo(0, headH); g.lineTo(W, headH);
  cols.forEach(x => { g.moveTo(x, 0); g.lineTo(x, H); });
  g.stroke();

  g.font = '600 10px Inter, sans-serif';
  g.textAlign = 'center';
  g.fillStyle = '#6b6a63';
  g.fillText('DEPTH', 21, 19);
  g.fillStyle = '#1f8a3b';
  g.fillText('GR', 75, 19);
  g.fillStyle = '#c92a2a';
  g.fillText('Rt', 141, 19);
  g.fillStyle = '#c15f3c';
  g.fillText('YOUR LOG', 207, 19);
  g.fillStyle = '#1f1e1d';
  g.fillText('TRUTH', 273, 19);

  // Depth ticks
  g.font = '500 9.5px "JetBrains Mono", monospace';
  g.textAlign = 'right';
  for (let z = Math.ceil(z0); z <= z1; z += 1) {
    const y = yOf(z);
    g.strokeStyle = '#efece4';
    g.beginPath();
    g.moveTo(42, y); g.lineTo(W, y);
    g.stroke();
    g.fillStyle = '#6b6a63';
    g.fillText(z.toFixed(0), 38, y + 3);
  }

  // Curves
  const drawC = (name, x0, x1, color, mapX) => {
    g.strokeStyle = color;
    g.lineWidth = 1.4;
    g.beginPath();
    let st = false;
    for (let z = z0; z <= z1; z += 0.05) {
      const v = sampleCurveAt(dataset.curves, name, z);
      if (!isFinite(v)) { st = false; continue; }
      const x = x0 + Math.max(0, Math.min(1, mapX(v))) * (x1 - x0);
      const y = yOf(z);
      if (!st) { g.moveTo(x, y); st = true; } else g.lineTo(x, y);
    }
    g.stroke();
  };
  drawC('GRGM', 44, 106, '#1f8a3b', v => v / 150);
  drawC('RTAO', 110, 172, '#c92a2a', v => v > 0 ? (Math.log10(v) - Math.log10(0.2)) / 4 : 0);

  // Facies column helper
  const drawBlocks = (arr, x0, x1) => {
    arr.forEach(b => {
      const a = Math.max(z0, b.top), bb = Math.min(z1, b.base);
      if (bb <= a) return;
      const y0 = yOf(a), y1 = yOf(bb);
      const meta = getFaciesMeta(b.code, dataset.scheme);
      g.fillStyle = b.code === 'UNLOGGED' ? '#f2f0ea' : (meta.col || '#d4d0c5');
      g.fillRect(x0 + 1, y0, x1 - x0 - 2, Math.max(1, y1 - y0));
      g.strokeStyle = 'rgba(0,0,0,0.22)';
      g.lineWidth = 0.6;
      g.strokeRect(x0 + 1, y0, x1 - x0 - 2, Math.max(1, y1 - y0));

      if (y1 - y0 >= 11) {
        g.fillStyle = (meta.g === 'C' || b.code === 'SMS' || b.code === 'OFM') ? '#ffffff' : '#1f1e1d';
        g.textAlign = 'center';
        g.font = '600 9.5px "JetBrains Mono", monospace';
        const lbl = b.code === 'UNLOGGED' ? '—' : (meta.s || b.code) + (b.qual || '');
        g.fillText(lbl, (x0 + x1) / 2, (y0 + y1) / 2 + 3.5);
      }
    });
  };

  drawBlocks(userIntervals, 174, 240);
  drawBlocks(dataset.truth, 240, 306);
  g.restore();
}

export function exportLogCsv(dataset, userIntervals, openGroundStyle = false) {
  const esc = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const holeName = dataset.hole.displayName || dataset.hole.id;
  let rows;
  if (openGroundStyle) {
    rows = [
      ['Location ID', 'Depth Top', 'Depth Base', 'Geology Code', 'Geology Code2', 'Description'],
      ...userIntervals.map(iv => [
        holeName,
        iv.top.toFixed(2),
        iv.base.toFixed(2),
        iv.code === 'UNLOGGED' ? '' : iv.code + (iv.qual || ''),
        getFaciesMeta(iv.code, dataset.scheme).z || '',
        (iv.desc || '').replace(/\n/g, ' — ')
      ])
    ];
  } else {
    rows = [
      ['Hole_ID', 'Top_m', 'Base_m', 'Facies', 'Qualifier', 'Bitumen', 'Description'],
      ...userIntervals.map(iv => [
        holeName,
        iv.top.toFixed(2),
        iv.base.toFixed(2),
        iv.code,
        iv.qual || '',
        iv.bitumen || '',
        iv.desc || ''
      ])
    ];
  }

  const csv = rows.map(r => r.map(esc).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${holeName.replace(/\s+/g, '_')}_${openGroundStyle ? 'OpenGround' : 'core_log'}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
