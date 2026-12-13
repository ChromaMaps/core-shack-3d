const ESRI_URL = (z, x, y) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;

function lonToX(lon, z) { return ((lon + 180) / 360) * 256 * Math.pow(2, z); }
function latToY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 256 * Math.pow(2, z);
}
function xToLon(px, z) { return (px / (256 * Math.pow(2, z))) * 360 - 180; }
function yToLat(py, z) {
  const n = Math.PI - (2 * Math.PI * py) / (256 * Math.pow(2, z));
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/**
 * High-performance Interactive Esri World Imagery Satellite Map View:
 * - Persistent SVG collar nodes (zero DOM rebuild during pan -> locked 60fps!)
 * - LRU tile cache with async decoding for instant pan/zoom
 * - Interactive A -> A' section line tool linked directly to Cross-Section
 */
export class EsriMapView {
  constructor(rootEl, callbacks) {
    this.root = rootEl;
    this.cb = callbacks || {};
    this.box = rootEl.querySelector('#mapBox');
    this.tilesEl = rootEl.querySelector('#mapTiles');
    this.svgEl = rootEl.querySelector('#mapSvg');
    this.cardEl = rootEl.querySelector('#mapHoleCard');

    this.active = false;
    this.holes = [];
    this.activeHoleId = null;
    this.centerLat = 57.412;
    this.centerLon = -111.561;
    this.zoom = 13;
    this.tileCache = new Map();
    this.collarNodes = new Map();
    this.lineNodes = null;
    this._rafPending = false;

    this.panDrag = null;
    this.drawLineMode = false;
    this.sectionLine = null;
    this.drawingLine = false;

    this.bindEvents();
  }

  setHoles(holeEntries, activeHoleId) {
    this.holes = holeEntries.filter(h => !h.isMockAll && h.loc && isFinite(h.loc.lat) && isFinite(h.loc.lon));
    this.activeHoleId = activeHoleId;
    this.rebuildOverlayNodes();
    if (this.active) this.scheduleRender();
  }

  setActive(active) {
    this.active = active;
    if (active) {
      requestAnimationFrame(() => this.render());
    }
  }

  scheduleRender() {
    if (this._rafPending) return;
    this._rafPending = true;
    requestAnimationFrame(() => {
      this._rafPending = false;
      if (this.active) this.render();
    });
  }

  fitHoles(list) {
    const pts = (list && list.length) ? list : this.holes;
    if (!pts.length || !this.box) return;
    const lats = pts.map(h => h.loc.lat);
    const lons = pts.map(h => h.loc.lon);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLon = Math.min(...lons), maxLon = Math.max(...lons);
    this.centerLat = (minLat + maxLat) / 2;
    this.centerLon = (minLon + maxLon) / 2;

    const W = Math.max(400, this.box.clientWidth || 800) * 0.72;
    const H = Math.max(300, this.box.clientHeight || 600) * 0.72;
    for (let z = 16; z >= 9; z--) {
      const dx = Math.abs(lonToX(maxLon, z) - lonToX(minLon, z));
      const dy = Math.abs(latToY(minLat, z) - latToY(maxLat, z));
      if (dx <= W && dy <= H) { this.zoom = z; break; }
    }
    this.scheduleRender();
  }

  screenToLatLon(sx, sy) {
    const W = this.box.clientWidth || 800;
    const H = this.box.clientHeight || 600;
    const cx = lonToX(this.centerLon, this.zoom);
    const cy = latToY(this.centerLat, this.zoom);
    return {
      lat: yToLat(cy + (sy - H / 2), this.zoom),
      lon: xToLon(cx + (sx - W / 2), this.zoom)
    };
  }

  latLonToScreen(lat, lon) {
    const W = this.box.clientWidth || 800;
    const H = this.box.clientHeight || 600;
    const cx = lonToX(this.centerLon, this.zoom);
    const cy = latToY(this.centerLat, this.zoom);
    return {
      x: W / 2 + (lonToX(lon, this.zoom) - cx),
      y: H / 2 + (latToY(lat, this.zoom) - cy)
    };
  }

  computeHolesAlongLine() {
    if (!this.sectionLine || !this.holes.length) return [];
    const pA = this.latLonToScreen(this.sectionLine.a.lat, this.sectionLine.a.lon);
    const pB = this.latLonToScreen(this.sectionLine.b.lat, this.sectionLine.b.lon);
    const vx = pB.x - pA.x, vy = pB.y - pA.y;
    const len2 = vx * vx + vy * vy;
    if (len2 < 100) return [];
    const len = Math.sqrt(len2);

    const hits = [];
    this.holes.forEach(h => {
      const p = this.latLonToScreen(h.loc.lat, h.loc.lon);
      const t = ((p.x - pA.x) * vx + (p.y - pA.y) * vy) / len2;
      if (t < -0.15 || t > 1.15) return;
      const px = pA.x + t * vx, py = pA.y + t * vy;
      const perp = Math.hypot(p.x - px, p.y - py);
      if (perp <= Math.max(95, len * 0.28)) {
        hits.push({ id: h.id, t });
      }
    });
    hits.sort((a, b) => a.t - b.t);
    return hits.map(x => x.id);
  }

  bindEvents() {
    this.root.querySelector('#mapFitFH')?.addEventListener('click', () => {
      this.fitHoles(this.holes.filter(h => h.scheme === 'suncor'));
    });
    this.root.querySelector('#mapFitSyn')?.addEventListener('click', () => {
      this.fitHoles(this.holes.filter(h => h.scheme === 'syncrude'));
    });
    this.root.querySelector('#mapFitAll')?.addEventListener('click', () => this.fitHoles(this.holes));

    const btnDraw = this.root.querySelector('#mapDrawLine');
    btnDraw?.addEventListener('click', () => {
      this.drawLineMode = !this.drawLineMode;
      btnDraw.classList.toggle('on', this.drawLineMode);
      this.box.style.cursor = this.drawLineMode ? 'crosshair' : 'grab';
    });

    this.root.querySelector('#mapOpenSec')?.addEventListener('click', () => {
      const ids = this.computeHolesAlongLine();
      if (ids.length >= 2 && this.cb.onOpenSectionLine) {
        this.cb.onOpenSectionLine(ids);
      } else if (this.cb.onToast) {
        this.cb.onToast('Draw an A–A′ line near at least 2 drillholes first.', true);
      }
    });

    this.box.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('#mapHoleCard')) return;
      const r = this.box.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;

      if (this.drawLineMode) {
        const pt = this.screenToLatLon(sx, sy);
        this.sectionLine = { a: pt, b: pt };
        this.drawingLine = true;
        this.updateOverlayPositions();
        return;
      }

      this.panDrag = {
        sx: e.clientX,
        sy: e.clientY,
        cx: lonToX(this.centerLon, this.zoom),
        cy: latToY(this.centerLat, this.zoom)
      };
      this.box.style.cursor = 'grabbing';
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.active) return;
      if (this.drawingLine && this.sectionLine) {
        const r = this.box.getBoundingClientRect();
        this.sectionLine.b = this.screenToLatLon(e.clientX - r.left, e.clientY - r.top);
        this.updateOverlayPositions();
        return;
      }
      if (!this.panDrag) return;
      const dx = e.clientX - this.panDrag.sx;
      const dy = e.clientY - this.panDrag.sy;
      this.centerLon = xToLon(this.panDrag.cx - dx, this.zoom);
      this.centerLat = yToLat(this.panDrag.cy - dy, this.zoom);
      this.scheduleRender();
    });

    window.addEventListener('pointerup', () => {
      if (this.drawingLine) {
        this.drawingLine = false;
        this.drawLineMode = false;
        this.root.querySelector('#mapDrawLine')?.classList.remove('on');
        this.box.style.cursor = 'grab';
        this.updateOverlayPositions();
      }
      if (this.panDrag) {
        this.panDrag = null;
        this.box.style.cursor = this.drawLineMode ? 'crosshair' : 'grab';
      }
    });

    this.box.addEventListener('wheel', (e) => {
      e.preventDefault();
      const nextZ = Math.max(9, Math.min(17, this.zoom + (e.deltaY < 0 ? 1 : -1)));
      if (nextZ !== this.zoom) {
        this.zoom = nextZ;
        this.scheduleRender();
      }
    }, { passive: false });

    this.resizeObs = new ResizeObserver(() => {
      if (this.active) this.scheduleRender();
    });
    this.resizeObs.observe(this.box);
  }

  rebuildOverlayNodes() {
    if (!this.svgEl) return;
    this.svgEl.innerHTML = '';
    this.collarNodes.clear();

    const ns = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs) => {
      const el = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      return el;
    };

    // Persistent A -> A' line group
    const lineGrp = mk('g', { style: 'display:none' });
    const line = mk('line', { stroke: '#ffd166', 'stroke-width': 3, 'stroke-dasharray': '8,5' });
    const lblA = mk('text', { class: 'map-end-lbl' });
    lblA.textContent = 'A';
    const lblB = mk('text', { class: 'map-end-lbl' });
    lblB.textContent = "A'";
    lineGrp.append(line, lblA, lblB);
    this.svgEl.appendChild(lineGrp);
    this.lineNodes = { lineGrp, line, lblA, lblB };

    // Persistent collar nodes (repositioned with CSS/SVG transform — zero DOM churn on pan!)
    this.holes.forEach(h => {
      const g = mk('g', { class: 'map-collar', style: 'cursor:pointer' });
      const circle = mk('circle', { cx: 0, cy: 0, r: 5.5, stroke: '#141518', 'stroke-width': 2 });
      const txt = mk('text', { x: 10, y: 4, class: 'map-lab' });
      txt.textContent = `${h.displayName || h.id} (${h.loc.z.toFixed(0)}m)`;
      g.append(circle, txt);
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        this.showHoleCard(h);
      });
      this.svgEl.appendChild(g);
      this.collarNodes.set(h.id, { g, circle, txt, hole: h });
    });
  }

  showHoleCard(h) {
    if (!this.cardEl) return;
    const topsStr = Object.entries(h.tops || {})
      .map(([k, d]) => `${k}: ${d.toFixed(1)}m`)
      .join(' · ');
    const td = isFinite(h.zEnd) ? h.zEnd : (h.dataset ? h.dataset.zEnd : 0);
    const disp = h.displayName || h.id;
    this.cardEl.innerHTML = `
      <div class="mhc-head">
        <div>
          <div class="mhc-id">${disp}</div>
          <div class="mhc-sub">${h.scheme === 'syncrude' ? 'Syncrude' : 'Suncor'} · EL ${h.loc.z.toFixed(1)} m ASL · TD ${td.toFixed(1)} m</div>
        </div>
        <button class="mini-x" id="mhcClose">x</button>
      </div>
      <div class="mhc-coords mono">UTM 12N: ${Math.round(h.loc.e)} E, ${Math.round(h.loc.n)} N</div>
      ${topsStr ? `<div class="mhc-tops mono">${topsStr}</div>` : ''}
      <div class="mhc-btns">
        <button class="btn small" id="mhcOpen3D">Open in 3D Bench</button>
        <button class="btn ghost small" id="mhcOpen2D">Open in 2D Log</button>
      </div>
    `;
    this.cardEl.style.display = 'block';
    this.cardEl.querySelector('#mhcClose')?.addEventListener('click', () => { this.cardEl.style.display = 'none'; });
    this.cardEl.querySelector('#mhcOpen3D')?.addEventListener('click', () => {
      if (this.cb.onOpenHole) this.cb.onOpenHole(h.id, 'bench');
    });
    this.cardEl.querySelector('#mhcOpen2D')?.addEventListener('click', () => {
      if (this.cb.onOpenHole) this.cb.onOpenHole(h.id, 'log2d');
    });
  }

  render() {
    if (!this.box || !this.tilesEl) return;
    const W = this.box.clientWidth || 800;
    const H = this.box.clientHeight || 600;
    const z = this.zoom;
    const cx = lonToX(this.centerLon, z);
    const cy = latToY(this.centerLat, z);
    const left = cx - W / 2;
    const top = cy - H / 2;

    const tx0 = Math.floor(left / 256);
    const ty0 = Math.floor(top / 256);
    const tx1 = Math.floor((left + W) / 256);
    const ty1 = Math.floor((top + H) / 256);
    const maxT = Math.pow(2, z);

    const visibleKeys = new Set();
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        if (ty < 0 || ty >= maxT) continue;
        const wx = ((tx % maxT) + maxT) % maxT;
        const key = `${z}/${wx}/${ty}`;
        visibleKeys.add(key);
        let img = this.tileCache.get(key);
        if (!img) {
          img = document.createElement('img');
          img.alt = '';
          img.decoding = 'async';
          img.src = ESRI_URL(z, wx, ty);
          this.tileCache.set(key, img);
          this.tilesEl.appendChild(img);
        }
        img.style.display = 'block';
        img.style.transform = `translate3d(${Math.round(tx * 256 - left)}px, ${Math.round(ty * 256 - top)}px, 0)`;
      }
    }

    // Hide off-screen tiles & keep LRU cache capped at 96 tiles (fast zoom back without reload!)
    for (const [key, img] of this.tileCache.entries()) {
      if (!visibleKeys.has(key)) {
        if (this.tileCache.size > 96) {
          img.remove();
          this.tileCache.delete(key);
        } else {
          img.style.display = 'none';
        }
      }
    }

    this.updateOverlayPositions();
  }

  updateOverlayPositions() {
    if (!this.svgEl || !this.box) return;
    const W = this.box.clientWidth || 800;
    const H = this.box.clientHeight || 600;
    this.svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);

    const alongIds = new Set(this.computeHolesAlongLine());
    if (this.lineNodes) {
      if (this.sectionLine) {
        const pA = this.latLonToScreen(this.sectionLine.a.lat, this.sectionLine.a.lon);
        const pB = this.latLonToScreen(this.sectionLine.b.lat, this.sectionLine.b.lon);
        this.lineNodes.lineGrp.style.display = '';
        this.lineNodes.line.setAttribute('x1', pA.x);
        this.lineNodes.line.setAttribute('y1', pA.y);
        this.lineNodes.line.setAttribute('x2', pB.x);
        this.lineNodes.line.setAttribute('y2', pB.y);
        this.lineNodes.lblA.setAttribute('x', pA.x - 10);
        this.lineNodes.lblA.setAttribute('y', pA.y - 8);
        this.lineNodes.lblB.setAttribute('x', pB.x + 8);
        this.lineNodes.lblB.setAttribute('y', pB.y - 8);
      } else {
        this.lineNodes.lineGrp.style.display = 'none';
      }
    }

    // Collision-free label placement (always shows active & section-line labels first, hides overlapping labels at wide zoom)
    const placedLabels = [];
    const entries = [...this.collarNodes.values()].sort((a, b) => {
      const pa = (a.hole.id === this.activeHoleId ? 2 : 0) + (alongIds.has(a.hole.id) ? 1 : 0);
      const pb = (b.hole.id === this.activeHoleId ? 2 : 0) + (alongIds.has(b.hole.id) ? 1 : 0);
      return pb - pa;
    });

    for (const { g, circle, txt, hole } of entries) {
      const p = this.latLonToScreen(hole.loc.lat, hole.loc.lon);
      if (p.x < -80 || p.x > W + 80 || p.y < -40 || p.y > H + 40) {
        g.style.display = 'none';
        continue;
      }
      g.style.display = '';
      g.setAttribute('transform', `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`);
      const isAct = hole.id === this.activeHoleId;
      const inSec = alongIds.has(hole.id);
      circle.setAttribute('r', isAct ? 8 : inSec ? 7 : 5.5);
      circle.setAttribute('fill', isAct ? '#d97757' : inSec ? '#ffd166' : (hole.scheme === 'syncrude' ? '#58a6ff' : '#f0eee8'));

      const lx0 = p.x + 10, ly0 = p.y - 10, lx1 = p.x + 152, ly1 = p.y + 8;
      const collides = !isAct && placedLabels.some(b => !(lx1 < b[0] || lx0 > b[2] || ly1 < b[1] || ly0 > b[3]));
      if (txt) txt.style.display = collides ? 'none' : '';
      if (!collides) placedLabels.push([lx0, ly0, lx1, ly1]);
    }
  }
}
