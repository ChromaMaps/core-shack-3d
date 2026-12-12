import * as THREE from 'three';

/**
 * Generates the printed PVC tube liner label canvas (Hole ID, Tube #, TOP -> BASE, DOWNHOLE arrow).
 */
export function generatePvcLabelCanvas(holeId, tube) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 256;
  const g = c.getContext('2d');

  g.fillStyle = '#e7e4db';
  g.fillRect(0, 0, c.width, c.height);

  for (let i = 0; i < 120; i++) {
    g.fillStyle = i % 2 === 0 ? 'rgba(95,86,72,0.055)' : 'rgba(255,255,255,0.12)';
    g.fillRect(Math.random() * c.width, Math.random() * c.height, 40 + Math.random() * 140, 2 + Math.random() * 5);
  }

  g.fillStyle = '#1f2329';
  g.font = 'bold 28px "JetBrains Mono", monospace';
  g.fillText(`${holeId}   TUBE ${tube.index + 1}`, 42, 118);
  g.font = 'bold 34px "JetBrains Mono", monospace';
  g.fillText(`TOP ${tube.top.toFixed(2)} m  ──────>  BASE ${tube.base.toFixed(2)} m`, 42, 164);

  g.strokeStyle = '#c15f3c';
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(860, 110); g.lineTo(960, 110); g.lineTo(938, 92);
  g.moveTo(960, 110); g.lineTo(938, 128);
  g.stroke();
  g.fillStyle = '#c15f3c';
  g.font = 'bold 20px Inter, sans-serif';
  g.fillText('DOWNHOLE', 855, 84);

  return c;
}

/**
 * High-legibility Lufkin / Stanley steel metric core-shack tape measure texture.
 * Aspect-compensated crisp digits, high-contrast TOP/BASE end depth badges,
 * and proportional 5mm / 1cm / 5cm / 10cm / 1m ticks.
 */
export function generateRulerCanvas(tube, planeW = null, planeH = 0.052) {
  const c = document.createElement('canvas');
  c.width = 3072;
  c.height = 160;
  const g = c.getContext('2d');

  const physW = planeW || Math.max(0.2, tube.length || 1.5);
  const physH = planeH || 0.052;
  const textScaleX = Math.min(1.15, Math.max(0.55, (c.width / c.height) / (physW / physH)));

  const bg = g.createLinearGradient(0, 0, 0, c.height);
  bg.addColorStop(0.0, '#d8b738');
  bg.addColorStop(0.06, '#f6e068');
  bg.addColorStop(0.30, '#fff094');
  bg.addColorStop(0.72, '#f5dc62');
  bg.addColorStop(0.94, '#e5c644');
  bg.addColorStop(1.0, '#b59424');
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);

  g.fillStyle = 'rgba(255,255,255,0.10)';
  for (let y = 16; y < c.height - 16; y += 8) g.fillRect(0, y, c.width, 1.5);

  g.fillStyle = '#2d2718';
  g.fillRect(0, 0, c.width, 4);
  g.fillRect(0, c.height - 4, c.width, 4);

  const cmCount = Math.max(1, Math.round(tube.length * 100));
  const stepMm = cmCount <= 160 ? 5 : 10;
  const totalMm = cmCount * 10;
  const pxPerMm = c.width / totalMm;

  const topLabel = `${tube.top.toFixed(2)}m`;
  const baseLabel = `${tube.base.toFixed(2)}m`;
  g.font = '800 44px "JetBrains Mono", monospace';
  const topBadgeW = Math.ceil((g.measureText(topLabel).width + 36) * textScaleX);
  const baseBadgeW = Math.ceil((g.measureText(baseLabel).width + 36) * textScaleX);
  const safeLeftPx = topBadgeW + 24;
  const safeRightPx = c.width - baseBadgeW - 24;

  for (let mm = 0; mm <= totalMm; mm += stepMm) {
    const x = mm * pxPerMm;
    const absMm = Math.round(tube.top * 1000) + mm;
    const is1000 = absMm % 1000 === 0;
    const is100 = absMm % 100 === 0;
    const is50 = absMm % 50 === 0;
    const is10 = absMm % 10 === 0;

    let tickH = 16, lw = 1.4, col = '#1b1812';
    if (is1000) { tickH = 62; lw = 4.4; col = '#b91c1c'; }
    else if (is100) { tickH = 52; lw = 3.4; col = '#14120e'; }
    else if (is50) { tickH = 38; lw = 2.6; col = '#1a1712'; }
    else if (is10) { tickH = 26; lw = 1.8; col = '#262219'; }
    else { tickH = 15; lw = 1.1; col = 'rgba(28,24,16,0.58)'; }

    g.strokeStyle = col;
    g.lineWidth = lw;
    g.beginPath();
    g.moveTo(x, 4);
    g.lineTo(x, 4 + tickH);
    g.stroke();

    if (is100) {
      g.beginPath();
      g.moveTo(x, c.height - 4);
      g.lineTo(x, c.height - 18);
      g.stroke();
    }

    if (is100 && x > safeLeftPx + 36 && x < safeRightPx - 36) {
      const meters = absMm / 1000;
      g.save();
      g.translate(x, 0);
      g.scale(textScaleX, 1.0);
      g.textAlign = 'center';
      if (is1000) {
        const txt = `${meters.toFixed(0)}.0m`;
        g.font = '800 42px "JetBrains Mono", monospace';
        const bw = g.measureText(txt).width + 26;
        g.fillStyle = '#b91c1c';
        g.fillRect(-bw / 2, 72, bw, 58);
        g.strokeStyle = '#ffffff';
        g.lineWidth = 2.5;
        g.strokeRect(-bw / 2 + 1.5, 73.5, bw - 3, 55);
        g.fillStyle = '#ffffff';
        g.fillText(txt, 0, 115);
      } else {
        const cmPart = Math.round((absMm % 1000) / 10);
        if (cmPart % 20 === 0) {
          g.fillStyle = '#11100d';
          g.font = '800 40px "JetBrains Mono", monospace';
          g.fillText(meters.toFixed(2), 0, 116);
        } else {
          g.fillStyle = '#991b1b';
          g.font = '700 34px "JetBrains Mono", monospace';
          g.fillText(`.${String(cmPart).padStart(2, '0')}`, 0, 113);
        }
      }
      g.restore();
    }
  }

  // High-contrast TOP (left) end badge
  g.save();
  g.fillStyle = '#181a1f';
  g.fillRect(0, 62, topBadgeW, 88);
  g.fillStyle = '#47945e';
  g.fillRect(0, 62, 10, 88);
  g.fillStyle = '#ffd866';
  g.fillRect(0, 62, topBadgeW, 3);
  g.translate(18, 0);
  g.scale(textScaleX, 1.0);
  g.textAlign = 'left';
  g.fillStyle = '#ffffff';
  g.font = '800 44px "JetBrains Mono", monospace';
  g.fillText(topLabel, 0, 121);
  g.restore();

  // High-contrast BASE (right) end badge
  g.save();
  g.fillStyle = '#181a1f';
  g.fillRect(c.width - baseBadgeW, 62, baseBadgeW, 88);
  g.fillStyle = '#cc4b37';
  g.fillRect(c.width - 10, 62, 10, 88);
  g.fillStyle = '#ffd866';
  g.fillRect(c.width - baseBadgeW, 62, baseBadgeW, 3);
  g.translate(c.width - 18, 0);
  g.scale(textScaleX, 1.0);
  g.textAlign = 'right';
  g.fillStyle = '#ffffff';
  g.font = '800 44px "JetBrains Mono", monospace';
  g.fillText(baseLabel, 0, 121);
  g.restore();

  return c;
}

/**
 * Generates a stamped pine-wood NR (No Recovery) core spacer block CanvasTexture.
 */
export function makeSpacerBlockTexture(gapLen) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 96;
  const g = c.getContext('2d');

  g.fillStyle = '#cfa971';
  g.fillRect(0, 0, c.width, c.height);
  for (let y = 0; y < c.height; y += 3) {
    g.fillStyle = (y % 6 === 0) ? 'rgba(95,62,28,0.14)' : 'rgba(255,238,200,0.10)';
    g.fillRect(0, y, c.width, 2);
  }
  g.strokeStyle = 'rgba(70,45,20,0.45)';
  g.lineWidth = 4;
  g.strokeRect(2, 2, c.width - 4, c.height - 4);

  g.fillStyle = '#1b1610';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const label = gapLen >= 0.22 ? `NR · ${gapLen.toFixed(2)}m` : 'NR';
  g.font = 'bold 34px "JetBrains Mono", monospace';
  g.fillText(label, c.width / 2, c.height / 2 + 1);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
