import { getFaciesMeta, sampleCurveAt, getFormationTops } from '../sim/coreRuns.js';

const FM_META = {
  Q: { label: 'Top Quaternary', color: '#4d7c42' },
  KGR: { label: 'Top Grand Rapids', color: '#2b7a78' },
  KC: { label: 'Top Clearwater', color: '#2b6cb0' },
  KM: { label: 'Top McMurray', color: '#b45309' },
  DW: { label: 'Top Devonian', color: '#6b46c1' }
};

/**
 * Non-3D 2D Strip-Log Mode (inspired by Facies Auto Logger):
 * Full-hole scrollable vertical wireline + interactive click-and-drag core log strip
 * synced live with the same state.intervals as the 3D Core Bench.
 */
export class Log2DView {
  constructor(rootEl, callbacks) {
    this.root = rootEl;
    this.cb = callbacks || {};
    this.scrollEl = rootEl.querySelector('#log2dScroll');
    this.headCanvas = rootEl.querySelector('#log2dHead');
    this.bodyCanvas = rootEl.querySelector('#log2dBody');
    this.readoutEl = rootEl.querySelector('#log2dReadout');
    this.scaleLabelEl = rootEl.querySelector('#log2dScaleLbl');

    this.dataset = null;
    this.intervals = [];
    this.selectedIndex = 0;
    this.pxPerM = 24; // 10..90 px/m
    this.showTruth = false;
    this.hoverDepth = null;
    this.dragRange = null;   // { z0, z1 }
    this.dragContact = null; // { idx, depth, minD, maxD }
    this.active = false;
    this.staticCanvas = document.createElement('canvas');
    this._staticDirty = true;

    this.bindEvents();
  }

  getLayout(W) {
    const depthW = 54;
    const grW = Math.round(Math.min(130, W * 0.14));
    const dnW = Math.round(Math.min(170, W * 0.18));
    const rtW = Math.round(Math.min(130, W * 0.14));
    const logW = 92;
    const refW = this.showTruth ? 76 : 0;
    const xDepth = 0;
    const xGr = depthW;
    const xDn = xGr + grW;
    const xRt = xDn + dnW;
    const xLog = xRt + rtW;
    const xRef = xLog + logW;
    const xDesc = xRef + refW;
    const descW = Math.max(120, W - xDesc);
    return { W, depthW, grW, dnW, rtW, logW, refW, descW, xDepth, xGr, xDn, xRt, xLog, xRef, xDesc };
  }

  setActive(active) {
    this.active = active;
    if (active) {
      requestAnimationFrame(() => this.render());
    }
  }

  setData(dataset, intervals, selectedIndex) {
    this.dataset = dataset;
    this.intervals = intervals || [];
    this.selectedIndex = selectedIndex || 0;
    this._staticDirty = true;
    if (this.active) this.render();
  }

  scrollToDepth(z) {
    if (!this.dataset || !this.scrollEl) return;
    const y = (z - this.dataset.zStart) * this.pxPerM;
    this.scrollEl.scrollTop = Math.max(0, y - this.scrollEl.clientHeight * 0.35);
  }

  zoom(factor) {
    const midZ = this.dataset
      ? this.dataset.zStart + (this.scrollEl.scrollTop + this.scrollEl.clientHeight * 0.4) / this.pxPerM
      : 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const spanM = this.dataset ? Math.max(1, this.dataset.zEnd - this.dataset.zStart) : 100;
    // Stay safely under browser 16384px max 2D canvas height
    const maxSafePxPerM = Math.max(12, Math.floor(15200 / (spanM * dpr)));
    this.pxPerM = Math.max(8, Math.min(Math.min(96, maxSafePxPerM), +(this.pxPerM * factor).toFixed(1)));
    this._staticDirty = true;
    if (this.scaleLabelEl) this.scaleLabelEl.textContent = `${Math.round(this.pxPerM)} px/m`;
    this.render();
    if (this.dataset) this.scrollToDepth(midZ);
  }

  setShowTruth(on) {
    this.showTruth = !!on;
    this._staticDirty = true;
    this.render();
  }

  depthFromY(y) {
    if (!this.dataset) return 0;
    const z = this.dataset.zStart + y / this.pxPerM;
    return Math.max(this.dataset.zStart, Math.min(this.dataset.zEnd, z));
  }

  snap(z, fine = false) {
    const step = fine ? 0.01 : 0.05;
    return +(Math.round(z / step) * step).toFixed(2);
  }

  findContactNear(y) {
    if (!this.dataset || !this.intervals.length) return -1;
    const tolPx = 6;
    for (let i = 0; i < this.intervals.length - 1; i++) {
      const cy = (this.intervals[i].base - this.dataset.zStart) * this.pxPerM;
      if (Math.abs(y - cy) <= tolPx) return i;
    }
    return -1;
  }

  bindEvents() {
    this.root.querySelector('#log2dZoomIn')?.addEventListener('click', () => this.zoom(1.3));
    this.root.querySelector('#log2dZoomOut')?.addEventListener('click', () => this.zoom(0.77));
    this.root.querySelector('#log2dTruthChk')?.addEventListener('change', (e) => {
      this.setShowTruth(e.target.checked);
    });

    const cv = this.bodyCanvas;
    const getPos = (e) => {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top, W: r.width };
    };

    cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.dataset) return;
      const { x, y, W } = getPos(e);
      const L = this.getLayout(W);
      const inLogCol = x >= L.xLog && x <= L.xLog + L.logW;

      if (inLogCol) {
        const ci = this.findContactNear(y);
        if (ci >= 0) {
          const iv = this.intervals[ci];
          const nx = this.intervals[ci + 1];
          this.dragContact = {
            idx: ci,
            depth: iv.base,
            minD: +(iv.top + 0.05).toFixed(2),
            maxD: +(nx.base - 0.05).toFixed(2)
          };
          cv.setPointerCapture(e.pointerId);
          return;
        }
        const z = this.snap(this.depthFromY(y), e.shiftKey);
        this.dragRange = { z0: z, z1: z };
        cv.setPointerCapture(e.pointerId);
        this.renderBody();
      }
    });

    cv.addEventListener('pointermove', (e) => {
      if (!this.dataset) return;
      const { x, y, W } = getPos(e);
      const L = this.getLayout(W);
      const zRaw = this.depthFromY(y);
      this.hoverDepth = +zRaw.toFixed(2);
      this.updateReadout(this.hoverDepth);

      if (this.dragContact) {
        const z = this.snap(zRaw, e.shiftKey);
        const clamped = +Math.max(this.dragContact.minD, Math.min(this.dragContact.maxD, z)).toFixed(2);
        this.dragContact.depth = clamped;
        this._staticDirty = true;
        if (this.cb.onContactDrag) {
          this.cb.onContactDrag(this.dragContact.idx, clamped, e.clientX, e.clientY);
        }
        this.renderBody();
        return;
      }

      if (this.dragRange) {
        this.dragRange.z1 = this.snap(zRaw, e.shiftKey);
        this.renderOverlayOnly();
        return;
      }

      const inLogCol = x >= L.xLog && x <= L.xLog + L.logW;
      if (inLogCol && this.findContactNear(y) >= 0) cv.style.cursor = 'ns-resize';
      else if (inLogCol) cv.style.cursor = 'crosshair';
      else cv.style.cursor = 'default';

      this.renderOverlayOnly();
    });

    cv.addEventListener('pointerleave', () => {
      if (!this.dragRange && !this.dragContact) {
        this.hoverDepth = null;
        if (this.readoutEl) this.readoutEl.textContent = 'Hover log to inspect curves · Drag on Your Log column to log range';
        this.renderOverlayOnly();
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (this.dragContact) {
        const dc = this.dragContact;
        this.dragContact = null;
        if (this.cb.onContactDragEnd) this.cb.onContactDragEnd(dc.idx, dc.depth);
        this.renderBody();
        return;
      }
      if (this.dragRange) {
        const dr = this.dragRange;
        this.dragRange = null;
        const top = Math.min(dr.z0, dr.z1);
        const base = Math.max(dr.z0, dr.z1);
        if (base - top >= 0.04) {
          if (this.cb.onRangeSelected) this.cb.onRangeSelected(top, base);
        } else {
          const idx = this.intervals.findIndex(iv => top >= iv.top - 0.01 && top <= iv.base + 0.01);
          if (idx >= 0 && this.cb.onSelectInterval) this.cb.onSelectInterval(idx);
        }
        this.renderBody();
      }
    });

    cv.addEventListener('dblclick', (e) => {
      if (!this.dataset) return;
      const { y } = getPos(e);
      const z = +this.depthFromY(y).toFixed(2);
      if (this.cb.onJumpTo3D) this.cb.onJumpTo3D(z);
    });

    this.scrollEl?.addEventListener('scroll', () => {
      if (this.headCanvas) {
        this.headCanvas.style.transform = `translateX(${-this.scrollEl.scrollLeft}px)`;
      }
    });

    this.resizeObs = new ResizeObserver(() => {
      if (this.active) {
        this._staticDirty = true;
        requestAnimationFrame(() => { if (this.active) this.render(); });
      }
    });
    if (this.scrollEl) this.resizeObs.observe(this.scrollEl);
  }

  updateReadout(z) {
    if (!this.readoutEl || !this.dataset) return;
    const gr = sampleCurveAt(this.dataset.curves, 'GRGM', z);
    const den = sampleCurveAt(this.dataset.curves, 'DEN', z);
    const np = sampleCurveAt(this.dataset.curves, 'NPRS', z);
    const rt = sampleCurveAt(this.dataset.curves, 'RTAO', z);
    this.readoutEl.textContent =
      `${z.toFixed(2)} m  ·  GR ${isFinite(gr) ? Math.round(gr) : '--'}  ·  DEN ${isFinite(den) ? den.toFixed(2) : '--'}  ·  NPHI ${isFinite(np) ? np.toFixed(2) : '--'}  ·  Rt ${isFinite(rt) ? (rt >= 100 ? Math.round(rt) : rt.toFixed(1)) : '--'}`;
  }

  render() {
    if (!this.dataset || !this.scrollEl) return;
    this.renderHeader();
    this.renderBody();
  }

  renderHeader() {
    const W = Math.max(540, this.scrollEl.clientWidth - 16);
    const H = 44;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.headCanvas.width = Math.round(W * dpr);
    this.headCanvas.height = Math.round(H * dpr);
    this.headCanvas.style.width = `${W}px`;
    this.headCanvas.style.height = `${H}px`;

    const g = this.headCanvas.getContext('2d');
    g.save();
    g.scale(dpr, dpr);
    const L = this.getLayout(W);

    g.fillStyle = '#faf9f5';
    g.fillRect(0, 0, W, H);
    g.strokeStyle = '#d8d3c8';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, H - 0.5); g.lineTo(W, H - 0.5);
    [L.xGr, L.xDn, L.xRt, L.xLog, L.xRef, L.xDesc].forEach(x => { g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, H); });
    g.stroke();

    g.textAlign = 'center';
    g.font = '700 10.5px Inter, sans-serif';
    g.fillStyle = '#55524b';
    g.fillText('DEPTH', L.depthW / 2, 26);

    g.fillStyle = '#1f8a3b';
    g.fillText('GR (API)', L.xGr + L.grW / 2, 17);
    g.font = '500 9px "JetBrains Mono", monospace';
    g.fillText('0           150', L.xGr + L.grW / 2, 34);

    g.font = '700 10.5px Inter, sans-serif';
    g.fillStyle = '#7e2299';
    g.fillText('DEN', L.xDn + L.dnW * 0.34, 17);
    g.fillStyle = '#2563eb';
    g.fillText('NPHI', L.xDn + L.dnW * 0.68, 17);
    g.font = '500 9px "JetBrains Mono", monospace';
    g.fillStyle = '#6b6a63';
    g.fillText('1.65 — 2.65 | 0.6 — 0', L.xDn + L.dnW / 2, 34);

    g.font = '700 10.5px Inter, sans-serif';
    g.fillStyle = '#c92a2a';
    g.fillText('Rt (Ω·m)', L.xRt + L.rtW / 2, 17);
    g.font = '500 9px "JetBrains Mono", monospace';
    g.fillText('0.2         2000', L.xRt + L.rtW / 2, 34);

    g.font = '700 10.5px Inter, sans-serif';
    g.fillStyle = '#c15f3c';
    g.fillText('YOUR LOG', L.xLog + L.logW / 2, 26);

    if (this.showTruth) {
      g.fillStyle = '#33312e';
      g.fillText('REF LOG', L.xRef + L.refW / 2, 26);
    }

    g.textAlign = 'left';
    g.fillStyle = '#55524b';
    g.fillText('FIELD DESCRIPTION (double-click any depth to open in 3D)', L.xDesc + 10, 26);
    g.restore();
  }

  renderBody() {
    if (!this.dataset || !this.scrollEl) return;
    const W = Math.max(540, this.scrollEl.clientWidth - 16);
    const z0 = this.dataset.zStart;
    const z1 = this.dataset.zEnd;
    const H = Math.max(400, Math.ceil((z1 - z0) * this.pxPerM) + 20);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(W * dpr);
    const ph = Math.round(H * dpr);

    if (this.bodyCanvas.width !== pw || this.bodyCanvas.height !== ph) {
      this.bodyCanvas.width = pw;
      this.bodyCanvas.height = ph;
      this.bodyCanvas.style.width = `${W}px`;
      this.bodyCanvas.style.height = `${H}px`;
      this._staticDirty = true;
    }

    if (this._staticDirty || this.staticCanvas.width !== pw || this.staticCanvas.height !== ph) {
      this.staticCanvas.width = pw;
      this.staticCanvas.height = ph;
      const g = this.staticCanvas.getContext('2d');
      g.save();
      g.scale(dpr, dpr);
      this.drawStaticLayer(g, W, H, z0, z1);
      g.restore();
      this._staticDirty = false;
    }

    this.renderOverlayOnly();
  }

  renderOverlayOnly() {
    if (!this.dataset || !this.scrollEl || !this.staticCanvas.width) return;
    const W = Math.max(540, this.scrollEl.clientWidth - 16);
    const z0 = this.dataset.zStart;
    const z1 = this.dataset.zEnd;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const L = this.getLayout(W);
    const yOf = (z) => (z - z0) * this.pxPerM;

    const g = this.bodyCanvas.getContext('2d');
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.staticCanvas, 0, 0);
    g.scale(dpr, dpr);

    // Live drag-range highlight on YOUR LOG column
    if (this.dragRange) {
      const top = Math.min(this.dragRange.z0, this.dragRange.z1);
      const base = Math.max(this.dragRange.z0, this.dragRange.z1);
      const y0 = yOf(top), y1 = yOf(base);
      g.fillStyle = 'rgba(217, 119, 87, 0.28)';
      g.fillRect(L.xLog, y0, L.logW, Math.max(2, y1 - y0));
      g.strokeStyle = '#d97757';
      g.lineWidth = 2;
      g.strokeRect(L.xLog + 1, y0, L.logW - 2, Math.max(2, y1 - y0));
    }

    // Hover crosshair
    if (this.hoverDepth !== null && this.hoverDepth >= z0 && this.hoverDepth <= z1) {
      const y = yOf(this.hoverDepth);
      g.strokeStyle = 'rgba(217, 119, 87, 0.85)';
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(0, y); g.lineTo(W, y);
      g.stroke();
    }

    g.restore();
  }

  drawStaticLayer(g, W, H, z0, z1) {
    const L = this.getLayout(W);
    const yOf = (z) => (z - z0) * this.pxPerM;

    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);

    // Depth grid lines
    const stepM = this.pxPerM >= 36 ? 0.5 : this.pxPerM >= 16 ? 1 : 2;
    g.font = '500 10px "JetBrains Mono", monospace';
    g.textAlign = 'right';
    for (let z = Math.ceil(z0 / stepM) * stepM; z <= z1 + 0.01; z = +(z + stepM).toFixed(2)) {
      const y = yOf(z);
      const isMajor = Math.abs(z % 5) < 0.01;
      g.strokeStyle = isMajor ? '#d2cdc2' : '#efece4';
      g.lineWidth = isMajor ? 1.1 : 0.7;
      g.beginPath();
      g.moveTo(L.xGr, y); g.lineTo(W, y);
      g.stroke();
      g.fillStyle = isMajor ? '#1f1e1d' : '#7b7870';
      g.fillText(z.toFixed(stepM < 1 ? 1 : 0), L.depthW - 6, y + 3.5);
    }

    // Track column dividers
    g.strokeStyle = '#dedad0';
    g.lineWidth = 1;
    g.beginPath();
    [L.xGr, L.xDn, L.xRt, L.xLog, L.xRef, L.xDesc].forEach(x => { g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, H); });
    g.stroke();

    // Wireline curves
    const drawCurve = (name, x0, w, color, mapX, dash = []) => {
      g.save();
      g.strokeStyle = color;
      g.lineWidth = 1.5;
      g.setLineDash(dash);
      g.beginPath();
      let st = false;
      for (let z = z0; z <= z1; z += 0.05) {
        const v = sampleCurveAt(this.dataset.curves, name, z);
        if (!isFinite(v)) { st = false; continue; }
        const f = Math.max(0, Math.min(1, mapX(v)));
        const x = x0 + 2 + f * (w - 4);
        const y = yOf(z);
        if (!st) { g.moveTo(x, y); st = true; } else g.lineTo(x, y);
      }
      g.stroke();
      g.restore();
    };
    drawCurve('GRGM', L.xGr, L.grW, '#1f8a3b', v => v / 150);
    drawCurve('DEN', L.xDn, L.dnW, '#7e2299', v => (v - 1.65) / 1.0);
    drawCurve('NPRS', L.xDn, L.dnW, '#2563eb', v => (0.60 - v) / 0.60, [4, 3]);
    drawCurve('RTAO', L.xRt, L.rtW, '#c92a2a', v => v > 0 ? (Math.log10(v) - Math.log10(0.2)) / 4 : 0);

    // Draw facies blocks helper
    const drawBlocks = (arr, x0, w, isUser) => {
      arr.forEach((iv, idx) => {
        const a = Math.max(z0, iv.top), b = Math.min(z1, iv.base);
        if (b <= a) return;
        const y0 = yOf(a), y1 = yOf(b), bh = Math.max(1, y1 - y0);
        const meta = getFaciesMeta(iv.code, this.dataset.scheme);
        const isSel = isUser && idx === this.selectedIndex;

        g.fillStyle = iv.code === 'UNLOGGED' ? '#f4f2ec' : (meta.col || '#ccc');
        g.fillRect(x0 + 1, y0, w - 2, bh);

        g.strokeStyle = isSel ? '#c15f3c' : 'rgba(0,0,0,0.28)';
        g.lineWidth = isSel ? 2.2 : 0.8;
        g.strokeRect(x0 + 1.5, y0 + 0.5, w - 3, Math.max(1, bh - 1));

        if (bh >= 12) {
          const hex = (meta.col || '#cccccc').replace('#', '');
          const r = parseInt(hex.slice(0, 2), 16) || 200;
          const gr = parseInt(hex.slice(2, 4), 16) || 200;
          const bl = parseInt(hex.slice(4, 6), 16) || 200;
          const lum = 0.299 * r + 0.587 * gr + 0.114 * bl;
          g.fillStyle = iv.code === 'UNLOGGED' ? '#8c8980' : (lum > 138 ? '#181715' : '#ffffff');
          g.textAlign = 'center';
          g.font = '700 10.5px "JetBrains Mono", monospace';
          const lbl = iv.code === 'UNLOGGED' ? '—' : `${meta.s || iv.code}${iv.qual || ''}`;
          g.fillText(lbl, x0 + w / 2, y0 + bh / 2 + 3.5);
        }

        // Field description text in the right column
        if (isUser && bh >= 14 && iv.code !== 'UNLOGGED') {
          g.save();
          g.beginPath();
          g.rect(L.xDesc + 6, y0 + 1, L.descW - 12, bh - 2);
          g.clip();
          g.fillStyle = isSel ? '#c15f3c' : '#262522';
          g.textAlign = 'left';
          g.font = '600 10.5px Inter, sans-serif';
          const firstLine = (iv.desc || `${meta.s} — ${meta.n}`).split('\n')[0];
          g.fillText(firstLine, L.xDesc + 8, y0 + 12);
          if (bh >= 28 && iv.desc && iv.desc.includes('\n')) {
            g.fillStyle = '#6b6a63';
            g.font = '400 10px Inter, sans-serif';
            g.fillText(iv.desc.split('\n').slice(1).join(' '), L.xDesc + 8, y0 + 25);
          }
          g.restore();
        }
      });
    };

    drawBlocks(this.intervals, L.xLog, L.logW, true);
    if (this.showTruth && this.dataset.truth) {
      drawBlocks(this.dataset.truth, L.xRef, L.refW, false);
    }

    // Formation Top Markers
    const fmTops = getFormationTops(this.dataset);
    Object.entries(fmTops).forEach(([k, depth]) => {
      if (depth <= z0 + 0.05 || depth >= z1 - 0.05) return;
      const fm = FM_META[k];
      if (!fm) return;
      const y = yOf(depth);
      g.save();
      g.strokeStyle = fm.color;
      g.lineWidth = 1.4;
      g.setLineDash([6, 4]);
      g.beginPath();
      g.moveTo(L.xGr, y); g.lineTo(W, y);
      g.stroke();
      g.setLineDash([]);
      g.font = '700 9.5px Inter, sans-serif';
      const tw = g.measureText(fm.label).width + 10;
      g.fillStyle = fm.color;
      g.fillRect(L.xLog - tw - 4, y - 14, tw, 14);
      g.fillStyle = '#ffffff';
      g.textAlign = 'left';
      g.fillText(fm.label, L.xLog - tw + 1, y - 4);
      g.restore();
    });
  }
}
