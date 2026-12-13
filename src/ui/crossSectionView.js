import {
  getFaciesMeta,
  sampleCurveAt,
  getHoleLocation,
  getFormationTops
} from '../sim/coreRuns.js';

const FM_LIST = [
  { key: 'Q', label: 'Quaternary', color: '#4d7c42', fill: 'rgba(243,232,107,0.12)' },
  { key: 'KGR', label: 'Grand Rapids', color: '#2b7a78', fill: 'rgba(182,211,158,0.14)' },
  { key: 'KC', label: 'Clearwater', color: '#2b6cb0', fill: 'rgba(125,155,148,0.14)' },
  { key: 'KM', label: 'McMurray', color: '#b45309', fill: 'rgba(240,176,58,0.14)' },
  { key: 'DW', label: 'Devonian', color: '#6b46c1', fill: 'rgba(127,166,212,0.16)' }
];

/**
 * Multi-hole Stratigraphic Cross-Section View (A -> A'):
 * Correlates formation tops across Fort Hills / Syncrude holes with Elevation / Depth / Flattened datums,
 * true UTM spacing or equal spacing, optional GR curves, and interactive hole selection.
 */
export class CrossSectionView {
  constructor(rootEl, callbacks) {
    this.root = rootEl;
    this.cb = callbacks || {};
    this.canvas = rootEl.querySelector('#secCanvas');
    this.scrollEl = rootEl.querySelector('#secScroll');
    this.holeListEl = rootEl.querySelector('#secHoleList');

    this.active = false;
    this.allHoles = [];       // [{ id, label, scheme, dataset, loc, tops }]
    this.selectedIds = [];    // ordered array of hole IDs in section
    this.datum = 'elev';      // 'elev' | 'depth' | 'KM' | 'DW' | 'KC'
    this.spacing = 'true';    // 'true' | 'equal'
    this.showGR = true;
    this.showCorr = true;
    this.pxPerM = 4.2;
    this.hitHeaders = [];     // [{ x0, x1, id }]

    this.bindEvents();
  }

  setHoles(holeEntries) {
    this.allHoles = holeEntries;
    if (!this.selectedIds.length) {
      // Default: pick up to 5 Fort Hills holes with collar coordinates, ordered west-to-east
      const fh = holeEntries
        .filter(h => h.scheme === 'suncor' && !h.isMockAll && h.loc)
        .sort((a, b) => a.loc.e - b.loc.e)
        .slice(0, 5);
      this.selectedIds = fh.map(h => h.id);
    }
    this.renderHoleChecklist();
    if (this.active) this.render();
  }

  setSectionOrder(ids) {
    if (!ids || !ids.length) return;
    this.selectedIds = ids.filter(id => this.allHoles.some(h => h.id === id));
    this.renderHoleChecklist();
    if (this.active) this.render();
  }

  setActive(active) {
    this.active = active;
    if (active) {
      this.renderHoleChecklist();
      requestAnimationFrame(() => this.render());
    }
  }

  bindEvents() {
    this.root.querySelector('#secDatum')?.addEventListener('change', (e) => {
      this.datum = e.target.value;
      this.render();
    });
    this.root.querySelector('#secSpacing')?.addEventListener('change', (e) => {
      this.spacing = e.target.value;
      this.render();
    });
    this.root.querySelector('#secShowGR')?.addEventListener('change', (e) => {
      this.showGR = e.target.checked;
      this.render();
    });
    this.root.querySelector('#secShowCorr')?.addEventListener('change', (e) => {
      this.showCorr = e.target.checked;
      this.render();
    });
    this.root.querySelector('#secZoomIn')?.addEventListener('click', () => {
      this.pxPerM = Math.min(16, this.pxPerM * 1.25);
      this.render();
    });
    this.root.querySelector('#secZoomOut')?.addEventListener('click', () => {
      this.pxPerM = Math.max(1.8, this.pxPerM * 0.8);
      this.render();
    });
    this.root.querySelector('#secPresetFH')?.addEventListener('click', () => {
      const fh = this.allHoles
        .filter(h => h.scheme === 'suncor' && !h.isMockAll && h.loc)
        .sort((a, b) => a.loc.e - b.loc.e);
      this.setSectionOrder(fh.map(h => h.id));
    });
    this.root.querySelector('#secPresetSyn')?.addEventListener('click', () => {
      const syn = this.allHoles
        .filter(h => h.scheme === 'syncrude' && !h.isMockAll && h.loc)
        .sort((a, b) => a.loc.e - b.loc.e);
      this.setSectionOrder(syn.map(h => h.id));
    });

    this.canvas?.addEventListener('pointermove', (e) => {
      const r = this.canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const onHdr = y <= 64 && this.hitHeaders.some(h => x >= h.x0 && x <= h.x1);
      this.canvas.style.cursor = onHdr ? 'pointer' : 'default';
    });

    this.canvas?.addEventListener('click', (e) => {
      const r = this.canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      if (y <= 64) {
        const hit = this.hitHeaders.find(h => x >= h.x0 && x <= h.x1);
        if (hit && this.cb.onOpenHole) this.cb.onOpenHole(hit.id);
      }
    });

    this.resizeObs = new ResizeObserver(() => {
      if (this.active) {
        requestAnimationFrame(() => { if (this.active) this.render(); });
      }
    });
    if (this.scrollEl) this.resizeObs.observe(this.scrollEl);
  }

  renderHoleChecklist() {
    if (!this.holeListEl) return;
    this.holeListEl.innerHTML = '';

    // Show selected holes first (in section order, with up/down reorder arrows), then unselected holes
    const selectedEntries = this.selectedIds
      .map(id => this.allHoles.find(h => h.id === id))
      .filter(Boolean);
    const unselectedEntries = this.allHoles.filter(h => !h.isMockAll && !this.selectedIds.includes(h.id));

    const makeRow = (h, checked, idx) => {
      const row = document.createElement('div');
      row.className = 'sec-hrow' + (checked ? ' on' : '');
      const elev = h.loc ? `${h.loc.z.toFixed(1)}m` : 'No loc';
      const disp = h.displayName || h.id;
      row.innerHTML = `
        <input type="checkbox" ${checked ? 'checked' : ''} />
        <div class="sec-hinfo">
          <div class="sec-hid">${disp}</div>
          <div class="sec-hmeta">${h.scheme === 'syncrude' ? 'Syncrude' : 'Suncor'} · ${elev}</div>
        </div>
        ${checked ? `
          <div class="sec-arrows">
            <button type="button" class="btn-xs ghost up" title="Move left">↑</button>
            <button type="button" class="btn-xs ghost dn" title="Move right">↓</button>
          </div>
        ` : ''}
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        if (e.target.checked) this.selectedIds.push(h.id);
        else this.selectedIds = this.selectedIds.filter(id => id !== h.id);
        this.renderHoleChecklist();
        this.render();
      });
      if (checked) {
        row.querySelector('.up')?.addEventListener('click', () => {
          if (idx > 0) {
            [this.selectedIds[idx - 1], this.selectedIds[idx]] = [this.selectedIds[idx], this.selectedIds[idx - 1]];
            this.renderHoleChecklist();
            this.render();
          }
        });
        row.querySelector('.dn')?.addEventListener('click', () => {
          if (idx < this.selectedIds.length - 1) {
            [this.selectedIds[idx + 1], this.selectedIds[idx]] = [this.selectedIds[idx], this.selectedIds[idx + 1]];
            this.renderHoleChecklist();
            this.render();
          }
        });
      }
      this.holeListEl.appendChild(row);
    };

    selectedEntries.forEach((h, i) => makeRow(h, true, i));
    unselectedEntries.forEach((h) => makeRow(h, false, -1));
  }

  getVerticalCoord(hole, depth) {
    if (this.datum === 'depth') return -depth; // negative so deeper is lower
    if (this.datum === 'elev') {
      const zCollar = hole.loc ? hole.loc.z : 300;
      return zCollar - depth;
    }
    // Flatten on formation top ('KM', 'DW', 'KC')
    const topD = hole.tops?.[this.datum];
    const refD = isFinite(topD) ? topD : 0;
    return refD - depth;
  }

  render() {
    if (!this.canvas || !this.scrollEl) return;
    const holes = this.selectedIds
      .map(id => this.allHoles.find(h => h.id === id))
      .filter(Boolean);

    const viewW = Math.max(640, this.scrollEl.clientWidth - 8);
    const viewH = Math.max(460, this.scrollEl.clientHeight - 8);

    const g = this.canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (!holes.length) {
      this.canvas.width = viewW * dpr;
      this.canvas.height = viewH * dpr;
      this.canvas.style.width = `${viewW}px`;
      this.canvas.style.height = `${viewH}px`;
      g.save();
      g.scale(dpr, dpr);
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, viewW, viewH);
      g.fillStyle = '#6b6a63';
      g.font = '500 14px Inter, sans-serif';
      g.textAlign = 'center';
      g.fillText('Select 2 or more drillholes in the sidebar to build a cross-section.', viewW / 2, viewH / 2);
      g.restore();
      return;
    }

    // Compute cumulative horizontal distances along section A -> A'
    const dists = [0];
    for (let i = 1; i < holes.length; i++) {
      const a = holes[i - 1].loc, b = holes[i].loc;
      const d = (a && b) ? Math.hypot(b.e - a.e, b.n - a.n) : 350;
      dists.push(dists[i - 1] + Math.max(80, d));
    }
    const totalDist = dists[dists.length - 1] || 1;

    // Vertical bounds
    let vMax = -1e9, vMin = 1e9;
    holes.forEach(h => {
      const topV = this.getVerticalCoord(h, h.dataset.zStart);
      const botV = this.getVerticalCoord(h, h.dataset.zEnd);
      vMax = Math.max(vMax, topV);
      vMin = Math.min(vMin, botV);
    });
    vMax += 8;
    vMin -= 8;

    const headH = 68;
    const padL = 68;
    const padR = 72;
    const colW = this.showGR ? 66 : 36;
    const minW = Math.max(viewW, padL + padR + holes.length * 165);
    const W = minW;
    const H = Math.max(viewH, headH + Math.ceil((vMax - vMin) * this.pxPerM) + 34);

    this.canvas.width = Math.round(W * dpr);
    this.canvas.height = Math.round(H * dpr);
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;

    g.save();
    g.scale(dpr, dpr);
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);

    const yOfV = (v) => headH + (vMax - v) * this.pxPerM;
    const usableW = W - padL - padR - colW;
    const rawX = holes.map((_, i) => {
      if (holes.length === 1) return padL + usableW / 2 + colW / 2;
      const f = (this.spacing === 'true' && totalDist > 1) ? (dists[i] / totalDist) : (i / (holes.length - 1));
      return padL + colW / 2 + f * usableW;
    });
    // Enforce minimum 122px gap between adjacent hole columns so header labels never overlap
    const minGap = 122;
    const xCenters = rawX.slice();
    for (let i = 1; i < xCenters.length; i++) {
      if (xCenters[i] - xCenters[i - 1] < minGap) {
        xCenters[i] = xCenters[i - 1] + minGap;
      }
    }
    const rightMost = xCenters[xCenters.length - 1] + colW / 2 + padR + 40;
    if (rightMost > W) {
      const shiftScale = (W - padL - padR - colW) / Math.max(1, xCenters[xCenters.length - 1] - xCenters[0]);
      if (shiftScale < 1 && holes.length > 1) {
        // Keep minimum spacing by widening canvas cleanly for horizontal scroll
        const nextW = Math.ceil(rightMost);
        this.canvas.width = Math.round(nextW * dpr);
        this.canvas.style.width = `${nextW}px`;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, nextW, H);
      }
    }

    // Horizontal datum grid lines
    const vStep = this.pxPerM >= 6 ? 10 : 20;
    g.font = '500 10px "JetBrains Mono", monospace';
    g.textAlign = 'right';
    for (let v = Math.floor(vMin / vStep) * vStep; v <= vMax; v += vStep) {
      const y = yOfV(v);
      if (y < headH) continue;
      g.strokeStyle = '#efece4';
      g.lineWidth = 0.8;
      g.beginPath();
      g.moveTo(padL - 8, y); g.lineTo(W - 14, y);
      g.stroke();
      g.fillStyle = '#6b6a63';
      const lbl = this.datum === 'depth' ? `${(-v).toFixed(0)}m` : `${v.toFixed(0)}m`;
      g.fillText(lbl, padL - 12, y + 3.5);
    }

    // Header band + A / A' markers
    g.fillStyle = '#faf9f5';
    g.fillRect(0, 0, W, headH);
    g.strokeStyle = '#dcd7cc';
    g.beginPath();
    g.moveTo(0, headH); g.lineTo(W, headH);
    g.stroke();

    g.fillStyle = '#c15f3c';
    g.font = '700 15px "Source Serif 4", Georgia, serif';
    g.textAlign = 'left';
    g.fillText('A', 16, 26);
    g.textAlign = 'right';
    g.fillText("A'", W - 16, 26);
    g.fillStyle = '#7a776e';
    g.font = '500 10px "JetBrains Mono", monospace';
    g.textAlign = 'left';
    g.fillText(this.datum === 'elev' ? 'm ASL' : this.datum === 'depth' ? 'Depth' : `Flat ${this.datum}`, 10, headH - 8);

    // Draw correlated formation ribbons between holes
    if (this.showCorr && holes.length >= 2) {
      FM_LIST.forEach((fm) => {
        const pts = [];
        holes.forEach((h, i) => {
          const d = h.tops?.[fm.key];
          if (isFinite(d)) pts.push({ x: xCenters[i], y: yOfV(this.getVerticalCoord(h, d)) });
        });
        if (pts.length < 2) return;
        g.save();
        g.strokeStyle = fm.color;
        g.lineWidth = 1.8;
        g.setLineDash([6, 4]);
        g.beginPath();
        pts.forEach((p, idx) => idx === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y));
        g.stroke();
        g.setLineDash([]);
        // Label on right end
        const last = pts[pts.length - 1];
        g.fillStyle = fm.color;
        g.font = '700 9.5px Inter, sans-serif';
        g.textAlign = 'left';
        g.fillText(fm.label, last.x + colW / 2 + 6, last.y + 3);
        g.restore();
      });
    }

    // Distance annotations between adjacent holes
    g.font = '500 9.5px "JetBrains Mono", monospace';
    g.fillStyle = '#8a867c';
    g.textAlign = 'center';
    for (let i = 1; i < holes.length; i++) {
      const segD = Math.round(dists[i] - dists[i - 1]);
      const mx = (xCenters[i - 1] + xCenters[i]) / 2;
      g.fillText(`${segD} m`, mx, headH - 8);
    }

    // Draw each drillhole column (facies + optional GR)
    this.hitHeaders = [];
    holes.forEach((h, i) => {
      const cx = xCenters[i];
      const grW = this.showGR ? 30 : 0;
      const facW = 32;
      const xLeft = cx - (grW + facW) / 2;
      const xFac = xLeft + grW;

      this.hitHeaders.push({ x0: cx - 55, x1: cx + 55, id: h.id });

      // Hole title header
      g.fillStyle = '#1f1e1d';
      g.font = '700 11px "JetBrains Mono", monospace';
      g.textAlign = 'center';
      g.fillText(h.displayName || h.id, cx, 24);
      g.fillStyle = '#6b6a63';
      g.font = '400 9.5px "JetBrains Mono", monospace';
      const elStr = h.loc ? `EL ${h.loc.z.toFixed(1)}m · ` : '';
      g.fillText(`${elStr}TD ${h.dataset.zEnd.toFixed(0)}m`, cx, 39);

      const yTop = yOfV(this.getVerticalCoord(h, h.dataset.zStart));
      const yBot = yOfV(this.getVerticalCoord(h, h.dataset.zEnd));

      // Ground collar triangle
      g.fillStyle = '#c15f3c';
      g.beginPath();
      g.moveTo(cx, yTop);
      g.lineTo(cx - 5, yTop - 7);
      g.lineTo(cx + 5, yTop - 7);
      g.closePath();
      g.fill();

      // GR curve track
      if (this.showGR) {
        g.fillStyle = '#faf9f5';
        g.fillRect(xLeft, yTop, grW, yBot - yTop);
        g.strokeStyle = '#d8d3c8';
        g.lineWidth = 0.8;
        g.strokeRect(xLeft, yTop, grW, yBot - yTop);

        g.strokeStyle = '#1f8a3b';
        g.lineWidth = 1.2;
        g.beginPath();
        let st = false;
        for (let z = h.dataset.zStart; z <= h.dataset.zEnd; z += 0.2) {
          const v = sampleCurveAt(h.dataset.curves, 'GRGM', z);
          if (!isFinite(v)) { st = false; continue; }
          const x = xLeft + 1 + Math.max(0, Math.min(1, v / 150)) * (grW - 2);
          const y = yOfV(this.getVerticalCoord(h, z));
          if (!st) { g.moveTo(x, y); st = true; } else g.lineTo(x, y);
        }
        g.stroke();
      }

      // Facies column (prefer user's saved log if logged, else hole reference log)
      const ivs = (h.userIntervals && h.userIntervals.some(iv => iv.code && iv.code !== 'UNLOGGED'))
        ? h.userIntervals
        : h.dataset.truth;

      ivs.forEach(iv => {
        const y0 = yOfV(this.getVerticalCoord(h, iv.top));
        const y1 = yOfV(this.getVerticalCoord(h, iv.base));
        const bh = Math.max(1, y1 - y0);
        const meta = getFaciesMeta(iv.code, h.scheme);
        g.fillStyle = iv.code === 'UNLOGGED' ? '#f2f0ea' : (meta.col || '#ccc');
        g.fillRect(xFac, y0, facW, bh);
        g.strokeStyle = 'rgba(0,0,0,0.22)';
        g.lineWidth = 0.5;
        g.strokeRect(xFac, y0, facW, bh);

        if (bh >= 11 && iv.code !== 'UNLOGGED') {
          const hex = (meta.col || '#cccccc').replace('#', '');
          const r = parseInt(hex.slice(0, 2), 16) || 200;
          const gr = parseInt(hex.slice(2, 4), 16) || 200;
          const bl = parseInt(hex.slice(4, 6), 16) || 200;
          const lum = 0.299 * r + 0.587 * gr + 0.114 * bl;
          g.fillStyle = lum > 138 ? '#181715' : '#ffffff';
          g.font = '700 8px "JetBrains Mono", monospace';
          g.textAlign = 'center';
          g.fillText(meta.s || iv.code, xFac + facW / 2, y0 + bh / 2 + 3);
        }
      });

      g.strokeStyle = '#44413c';
      g.lineWidth = 1;
      g.strokeRect(xFac, yTop, facW, yBot - yTop);
    });

    g.restore();
  }
}
