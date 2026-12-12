import { sampleCurveAt, getFaciesMeta } from '../sim/coreRuns.js';

/**
 * Maps a pointer clientY on a rendered Geophysics canvas back to depth (m).
 */
export function depthFromGeophysicsEvent(canvas, visibleTubes, clientY) {
  if (!canvas || !visibleTubes || !visibleTubes.length) return null;
  const rect = canvas.getBoundingClientRect();
  const y = clientY - rect.top;
  const headH = 42;
  const bodyH = Math.max(1, rect.height - headH - 10);
  if (y < headH || y > rect.height - 6) return null;
  const rackTop = visibleTubes[0].top;
  const rackBase = visibleTubes[visibleTubes.length - 1].base;
  const padZ = 0.8;
  const zMin = Math.max(0, rackTop - padZ);
  const zMax = rackBase + padZ;
  const frac = Math.max(0, Math.min(1, (y - headH) / bodyH));
  return +(zMin + frac * (zMax - zMin)).toFixed(2);
}

/**
 * Renders the Weatherford-style wireline geophysics strip (GR, DEN+NPHI, Resistivity)
 * synced to the current 3-tube rack window on the core bench.
 */
export function renderGeophysicsStrip(canvas, dataset, visibleTubes, activeTube, hoverDepth, userIntervals) {
  if (!canvas || !dataset || !visibleTubes || !visibleTubes.length) return;
  const parent = canvas.parentElement;
  const W = Math.max(260, parent.clientWidth || 330);
  const H = Math.max(360, parent.clientHeight || 420);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const g = canvas.getContext('2d');
  g.save();
  g.scale(dpr, dpr);

  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);

  const headH = 42;
  const bodyH = H - headH - 10;
  const rackTop = visibleTubes[0].top;
  const rackBase = visibleTubes[visibleTubes.length - 1].base;
  const padZ = 0.8;
  const zMin = Math.max(0, rackTop - padZ);
  const zMax = rackBase + padZ;
  const yOf = (z) => headH + ((z - zMin) / (zMax - zMin)) * bodyH;

  // Track layout: Depth | Your Core Strip | GR | DEN/NPHI | RES
  const depthW = 42;
  const coreW = 24;
  const xStart = depthW + coreW;
  const rem = W - xStart - 4;
  const t1 = [xStart, xStart + rem * 0.29];
  const t2 = [t1[1], t1[1] + rem * 0.39];
  const t3 = [t2[1], W - 4];

  // Header band
  g.fillStyle = '#faf9f5';
  g.fillRect(0, 0, W, headH);
  g.strokeStyle = '#e2ded4';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, headH); g.lineTo(W, headH);
  [depthW, xStart, t1[1], t2[1], t3[1]].forEach(x => { g.moveTo(x, 0); g.lineTo(x, H); });
  g.stroke();

  g.textAlign = 'center';
  g.font = '600 9.5px Inter, sans-serif';
  g.fillStyle = '#6b6a63';
  g.fillText('DEPTH', depthW / 2, 24);
  g.fillStyle = '#c15f3c';
  g.fillText('LOG', depthW + coreW / 2, 24);

  g.fillStyle = '#1f8a3b';
  g.fillText('GR', (t1[0] + t1[1]) / 2, 16);
  g.font = '400 8.5px "JetBrains Mono", monospace';
  g.fillText('0    150', (t1[0] + t1[1]) / 2, 32);

  g.font = '600 9.5px Inter, sans-serif';
  g.fillStyle = '#7e2299';
  g.fillText('DEN', (t2[0] + t2[1]) / 2 - 19, 16);
  g.fillStyle = '#2563eb';
  g.fillText('NPHI', (t2[0] + t2[1]) / 2 + 19, 16);
  g.font = '400 8.5px "JetBrains Mono", monospace';
  g.fillStyle = '#6b6a63';
  g.fillText('1.65—2.65', (t2[0] + t2[1]) / 2, 32);

  g.font = '600 9.5px Inter, sans-serif';
  g.fillStyle = '#c92a2a';
  g.fillText('Rt (Ω·m)', (t3[0] + t3[1]) / 2, 16);
  g.font = '400 8.5px "JetBrains Mono", monospace';
  g.fillText('0.2  2000', (t3[0] + t3[1]) / 2, 32);

  // Shade active tube vs other 2 tubes on table
  visibleTubes.forEach(tb => {
    const y0 = yOf(tb.top), y1 = yOf(tb.base);
    const isAct = activeTube && tb.index === activeTube.index;
    g.fillStyle = isAct ? 'rgba(241, 201, 139, 0.22)' : 'rgba(241, 201, 139, 0.08)';
    g.fillRect(xStart, y0, W - xStart - 4, y1 - y0);
  });

  // Draw user's logged core intervals in the slim LOG strip
  if (userIntervals) {
    userIntervals.forEach(iv => {
      const a = Math.max(zMin, iv.top), b = Math.min(zMax, iv.base);
      if (b <= a) return;
      const y0 = yOf(a), y1 = yOf(b);
      const meta = getFaciesMeta(iv.code, dataset.scheme);
      g.fillStyle = iv.code === 'UNLOGGED' ? '#f3f1ea' : (meta.col || '#ccc');
      g.fillRect(depthW + 1, y0, coreW - 2, Math.max(1, y1 - y0));
      g.strokeStyle = 'rgba(0,0,0,0.22)';
      g.lineWidth = 0.6;
      g.strokeRect(depthW + 1, y0, coreW - 2, Math.max(1, y1 - y0));
    });
  }

  // Depth grid lines every 0.5m
  g.font = '500 9.5px "JetBrains Mono", monospace';
  g.textAlign = 'right';
  const zTickStart = Math.ceil(zMin * 2) / 2;
  for (let z = zTickStart; z <= zMax; z = +(z + 0.5).toFixed(2)) {
    const y = yOf(z);
    const isWhole = Math.abs(z - Math.round(z)) < 0.01;
    g.strokeStyle = isWhole ? '#dcd8ce' : '#f1eee7';
    g.lineWidth = isWhole ? 1 : 0.7;
    g.beginPath();
    g.moveTo(xStart, y); g.lineTo(W - 4, y);
    g.stroke();
    if (isWhole || visibleTubes.length <= 2) {
      g.fillStyle = (z >= rackTop && z <= rackBase) ? '#1f1e1d' : '#a09d95';
      g.fillText(z.toFixed(1), depthW - 4, y + 3);
    }
  }

  // Draw wireline curves at true depth
  const drawCurve = (name, x0, x1, color, mapX, dash = []) => {
    g.save();
    g.strokeStyle = color;
    g.lineWidth = 1.6;
    g.setLineDash(dash);
    g.beginPath();
    let started = false;
    for (let z = zMin; z <= zMax; z += 0.05) {
      const v = sampleCurveAt(dataset.curves, name, z);
      if (!isFinite(v)) { started = false; continue; }
      const frac = Math.max(0, Math.min(1, mapX(v)));
      const x = x0 + frac * (x1 - x0);
      const y = yOf(z);
      if (!started) { g.moveTo(x, y); started = true; }
      else g.lineTo(x, y);
    }
    g.stroke();
    g.restore();
  };

  drawCurve('GRGM', t1[0] + 2, t1[1] - 2, '#1f8a3b', v => v / 150);
  drawCurve('DEN', t2[0] + 2, t2[1] - 2, '#7e2299', v => (v - 1.65) / 1.0);
  drawCurve('NPRS', t2[0] + 2, t2[1] - 2, '#2563eb', v => (0.60 - v) / 0.60, [4, 3]);
  drawCurve('RTAO', t3[0] + 2, t3[1] - 2, '#c92a2a', v => v > 0 ? (Math.log10(v) - Math.log10(0.2)) / 4 : 0);

  // Tube divider lines
  visibleTubes.forEach(tb => {
    const y0 = yOf(tb.top), y1 = yOf(tb.base);
    g.strokeStyle = activeTube && tb.index === activeTube.index ? '#c15f3c' : 'rgba(193,95,60,0.45)';
    g.lineWidth = activeTube && tb.index === activeTube.index ? 1.5 : 1;
    g.beginPath();
    g.moveTo(xStart, y0); g.lineTo(W - 4, y0);
    g.moveTo(xStart, y1); g.lineTo(W - 4, y1);
    g.stroke();

    // Small Tube badge
    g.fillStyle = activeTube && tb.index === activeTube.index ? '#c15f3c' : '#8a867c';
    g.font = '600 9px "JetBrains Mono", monospace';
    g.textAlign = 'left';
    g.fillText(`T${tb.index + 1}`, xStart + 3, y0 + 10);
  });

  // User picked contacts as subtle dashed tie lines
  if (userIntervals) {
    g.strokeStyle = 'rgba(193, 95, 60, 0.55)';
    g.lineWidth = 1;
    g.setLineDash([3, 3]);
    userIntervals.forEach(iv => {
      if (iv.base > zMin && iv.base < zMax) {
        const y = yOf(iv.base);
        g.beginPath();
        g.moveTo(depthW, y); g.lineTo(W - 4, y);
        g.stroke();
      }
    });
    g.setLineDash([]);
  }

  // Live hover depth crosshair synced with the 3D core bench
  if (hoverDepth !== null && hoverDepth >= zMin && hoverDepth <= zMax) {
    const y = yOf(hoverDepth);
    g.strokeStyle = '#d97757';
    g.lineWidth = 1.8;
    g.beginPath();
    g.moveTo(0, y); g.lineTo(W, y);
    g.stroke();

    const gr = sampleCurveAt(dataset.curves, 'GRGM', hoverDepth);
    const den = sampleCurveAt(dataset.curves, 'DEN', hoverDepth);
    const res = sampleCurveAt(dataset.curves, 'RTAO', hoverDepth);
    const tag = `${hoverDepth.toFixed(2)}m · GR ${isFinite(gr) ? Math.round(gr) : '—'} · ρ ${isFinite(den) ? den.toFixed(2) : '—'} · Rt ${isFinite(res) ? (res >= 100 ? Math.round(res) : res.toFixed(1)) : '—'}`;
    g.fillStyle = 'rgba(31,30,29,0.92)';
    const boxY = Math.max(headH + 2, y - 18);
    g.fillRect(depthW + 2, boxY, W - depthW - 8, 16);
    g.fillStyle = '#ffd494';
    g.textAlign = 'left';
    g.font = '500 9.5px "JetBrains Mono", monospace';
    g.fillText(tag, depthW + 6, boxY + 11);
  }

  g.restore();
}
