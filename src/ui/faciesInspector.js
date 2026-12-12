import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ZONES, getFaciesList, getKnifePhysicsAt } from '../sim/coreRuns.js';
import {
  generateTubeTextures,
  renderFaciesSwatchCanvas,
  generateRulerCanvas,
  generateFractureTextures
} from '../sim/geologyTextures.js';
import { soundEngine } from '../sim/soundEngine.js';

const CORE_R = 0.050;
const SLAB_Y = CORE_R * 0.32;
const SPECIMEN_LEN = 0.80;

// Build a clean D-shaped (2/3 slabbed) cross-section Shape for the broken fracture end faces!
function buildSlabCrossSectionGeometry() {
  const shape = new THREE.Shape();
  const steps = 48;
  // Angle on circle where y == SLAB_Y: sin(a) = SLAB_Y / CORE_R
  const aTop = Math.asin(SLAB_Y / CORE_R);
  // Start on right edge of flat top chord, trace counter-clockwise along bottom curved arc to left edge
  const startA = Math.PI - aTop;
  const endA = Math.PI * 2 + aTop;
  for (let i = 0; i <= steps; i++) {
    const a = startA + (i / steps) * (endA - startA);
    const x = Math.cos(a) * CORE_R;
    const y = Math.sin(a) * CORE_R;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();

  const geom = new THREE.ShapeGeometry(shape, 16);
  // Normalize UVs into [0..1] across [-CORE_R..+CORE_R]
  const pos = geom.attributes.position;
  const uv = geom.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) / (CORE_R * 2)) + 0.5, (pos.getY(i) / (CORE_R * 2)) + 0.5);
  }
  uv.needsUpdate = true;
  return geom;
}

export class FaciesInspector {
  constructor(rootEl) {
    this.root = rootEl;
    this.scheme = 'suncor';
    this.zoneFilter = 'ALL';
    this.filteredList = [];
    this.selectedFacies = null;
    this.mods = { rich: true, isWater: false, isInd: false };
    this.initialized = false;
    this.active = false;
    this.swatchCache = new Map();
    this.thumbQueueId = 0;
    this.rollTarget = 0;
    this.broken = false;
    this.breakAnim = 0; // 0 = joined, 1 = snapped open showing fracture/slickenside faces!
    this.leftPivot = null;
    this.rightPivot = null;
    this.isCurrentSlick = false;
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    this.stageEl = this.root.querySelector('#fiCanvasHost');
    this.listEl = this.root.querySelector('#fiList');
    this.searchEl = this.root.querySelector('#fiSearch');
    this.zoneBarEl = this.root.querySelector('#fiZonePills');

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1b1c1f);

    const w = this.stageEl.clientWidth || 800;
    const h = this.stageEl.clientHeight || 600;
    this.camera = new THREE.PerspectiveCamera(34, w / h, 0.02, 14);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.stageEl.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = false;
    this.controls.minDistance = 0.14;
    this.controls.maxDistance = 2.6;
    this.controls.maxPolarAngle = Math.PI * 0.48;

    const hemi = new THREE.HemisphereLight(0xf8faff, 0x3b332b, 0.96);
    const key = new THREE.DirectionalLight(0xfffaf0, 1.5);
    key.position.set(0.35, 1.8, 0.65);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const rim = new THREE.DirectionalLight(0xc8dcf8, 0.72);
    rim.position.set(-0.55, 0.95, -0.85);
    // Low front glint light so shiny KCB2 sheen & slickenside fracture faces gleam clearly!
    const glint = new THREE.PointLight(0xfff4e0, 0.65, 1.8, 1.4);
    glint.position.set(0.08, 0.22, 0.42);
    this.scene.add(hemi, key, rim, glint);

    // Bench top + steel cradle + PVC tray + realistic steel metric tape measure
    const bench = new THREE.Mesh(
      new THREE.BoxGeometry(2.4, 0.06, 1.2),
      new THREE.MeshStandardMaterial({ color: 0x37322d, roughness: 0.9 })
    );
    bench.position.set(0, -0.09, 0);
    bench.receiveShadow = true;
    this.scene.add(bench);

    const railMat = new THREE.MeshStandardMaterial({ color: 0x52575f, roughness: 0.45, metalness: 0.65 });
    for (const zOff of [-0.048, 0.048]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(SPECIMEN_LEN + 0.06, 0.022, 0.013), railMat);
      rail.position.set(0, -0.048, zOff);
      this.scene.add(rail);
    }

    const tray = new THREE.Mesh(
      new THREE.CylinderGeometry(CORE_R + 0.0045, CORE_R + 0.0045, SPECIMEN_LEN + 0.015, 36, 1, true, 0, Math.PI),
      new THREE.MeshStandardMaterial({ color: 0xd7d4cb, roughness: 0.55, side: THREE.DoubleSide })
    );
    tray.rotation.z = -Math.PI / 2;
    this.scene.add(tray);

    const rulerH = 0.054;
    const rulerCanvas = generateRulerCanvas({ top: 0, base: SPECIMEN_LEN, length: SPECIMEN_LEN }, SPECIMEN_LEN, rulerH);
    const rulerTex = new THREE.CanvasTexture(rulerCanvas);
    rulerTex.colorSpace = THREE.SRGBColorSpace;
    rulerTex.anisotropy = Math.min(16, this.renderer.capabilities.getMaxAnisotropy() || 8);
    const ruler = new THREE.Mesh(
      new THREE.PlaneGeometry(SPECIMEN_LEN, rulerH),
      new THREE.MeshStandardMaterial({
        map: rulerTex,
        roughness: 0.74,
        metalness: 0.04,
        emissive: new THREE.Color(0x282209),
        emissiveIntensity: 0.35
      })
    );
    ruler.rotation.x = -Math.PI / 2 + 0.14;
    ruler.position.set(0, -0.053, 0.094);
    this.scene.add(ruler);

    this.specimenGroup = new THREE.Group();
    this.scene.add(this.specimenGroup);
    this.capGeom = buildSlabCrossSectionGeometry();

    // Scheme switch
    this.root.querySelectorAll('#fiSchemeSeg span').forEach(sp => {
      sp.addEventListener('click', () => {
        this.scheme = sp.dataset.k;
        this.zoneFilter = 'ALL';
        this.root.querySelectorAll('#fiSchemeSeg span').forEach(x => x.classList.toggle('on', x.dataset.k === this.scheme));
        this.renderZonePills();
        this.renderList();
        if (this.filteredList.length) this.selectFacies(this.filteredList[0]);
      });
    });

    this.searchEl.addEventListener('input', () => this.renderList());
    this.root.querySelector('#fiPrev').addEventListener('click', () => this.stepFacies(-1));
    this.root.querySelector('#fiNext').addEventListener('click', () => this.stepFacies(1));

    const bindMod = (id, fn) => {
      const btn = this.root.querySelector(id);
      if (btn) btn.addEventListener('click', () => { fn(); this.syncModButtons(); this.rebuildSpecimen(); });
    };
    bindMod('#fiModRich', () => { this.mods.rich = true; this.mods.isWater = false; this.mods.isInd = false; });
    bindMod('#fiModLean', () => { this.mods.rich = false; this.mods.isWater = false; this.mods.isInd = false; });
    bindMod('#fiModWater', () => { this.mods.isWater = !this.mods.isWater; if (this.mods.isWater) this.mods.isInd = false; });
    bindMod('#fiModInd', () => { this.mods.isInd = !this.mods.isInd; if (this.mods.isInd) this.mods.isWater = false; });

    // Break Core snap-in-half toggle (reveals slickenside / fresh fracture cross-section!)
    this.root.querySelector('#fiBtnBreak').addEventListener('click', () => {
      if (!this.selectedFacies || this.selectedFacies.c === 'NR') return;
      this.broken = !this.broken;
      if (this.broken) {
        soundEngine.playBreakCore(this.isCurrentSlick);
        // Zoom slightly closer to inspect the broken fracture / slickenside surface cleanly
        this.camera.position.set(0, 0.34, 0.44);
        this.controls.target.set(0, 0.02, 0.02);
        this.controls.update();
      } else {
        this.fitSpecimenCamera();
      }
      this.syncBreakButton();
    });

    this.root.querySelector('#fiBtnRoll').addEventListener('click', () => {
      this.rollTarget += Math.PI / 2;
    });
    this.root.querySelector('#fiBtnResetCam').addEventListener('click', () => {
      this.rollTarget = 0;
      this.broken = false;
      this.syncBreakButton();
      this.fitSpecimenCamera();
    });
    this.root.querySelector('#fiBtnKnife').addEventListener('click', () => {
      if (!this.selectedFacies) return;
      const mockDs = this.makeMockDataset(this.selectedFacies);
      const phys = getKnifePhysicsAt(mockDs, 0.4);
      soundEngine.playPoke(phys.sound);
    });

    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); this.stepFacies(1); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); this.stepFacies(-1); }
      else if (e.key.toLowerCase() === 'b') { this.root.querySelector('#fiBtnBreak').click(); }
    });

    this.resizeObs = new ResizeObserver(() => {
      if (!this.active) return;
      const cw = this.stageEl.clientWidth || 800;
      const ch = this.stageEl.clientHeight || 600;
      this.camera.aspect = cw / ch;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(cw, ch);
      if (!this.broken) this.fitSpecimenCamera();
    });
    this.resizeObs.observe(this.stageEl);

    this.fitSpecimenCamera();
    this.renderZonePills();
    this.renderList();
    const list = getFaciesList(this.scheme);
    const tcs = list.find(f => f.c === 'TCS') || list[0];
    if (tcs) this.selectFacies(tcs);
    this.animate();
  }

  /**
   * Computes exact aspect-aware camera distance so the ENTIRE 0.00-0.80 m specimen
   * and full tape measure fit cleanly on screen with side margins at any window size!
   */
  fitSpecimenCamera() {
    if (!this.camera || !this.stageEl) return;
    const cw = Math.max(320, this.stageEl.clientWidth || 800);
    const ch = Math.max(240, this.stageEl.clientHeight || 600);
    const aspect = cw / ch;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();

    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const hHalfTan = Math.tan(vFovRad / 2) * aspect;
    const halfWidthNeeded = SPECIMEN_LEN * 0.56; // 0.80m specimen + clean margins on both ends
    const dist = Math.max(0.95, (halfWidthNeeded / hHalfTan) * 1.08);
    this.camera.position.set(0, dist * 0.72, dist * 0.70);
    this.controls.target.set(0, -0.01, 0.03);
    this.controls.update();
  }

  setActive(active) {
    this.active = active;
    if (active) {
      this.init();
      const cw = this.stageEl.clientWidth || 800;
      const ch = this.stageEl.clientHeight || 600;
      this.renderer.setSize(cw, ch);
      if (!this.broken) this.fitSpecimenCamera();
    }
  }

  syncBreakButton() {
    const btn = this.root.querySelector('#fiBtnBreak');
    if (!btn) return;
    btn.classList.toggle('on', this.broken);
    btn.textContent = this.broken ? 'Rejoin Core' : 'Break Core';
  }

  stepFacies(delta) {
    if (!this.filteredList.length) return;
    const cur = this.selectedFacies ? this.filteredList.findIndex(f => f.c === this.selectedFacies.c) : 0;
    const next = (cur + delta + this.filteredList.length) % this.filteredList.length;
    this.selectFacies(this.filteredList[next], true);
  }

  getApplicableMods(facies) {
    if (!facies || facies.c === 'NR') return { bitumen: false, water: false, ind: false };
    const isKm = facies.z === 'UKM' || facies.z === 'MKM' || facies.z === 'LKM';
    const isSandOrHet = facies.g === 'S' || facies.g === 'SH' || facies.g === 'MH';
    const isKc = facies.z === 'KC';
    return {
      bitumen: isKm && isSandOrHet,
      water: isKm && isSandOrHet,
      ind: (isKm && isSandOrHet) || isKc || facies.z === 'KGR'
    };
  }

  syncModButtons() {
    const app = this.getApplicableMods(this.selectedFacies);
    if (!app.bitumen) this.mods.rich = true;
    if (!app.water) this.mods.isWater = false;
    if (!app.ind) this.mods.isInd = false;

    const btnRich = this.root.querySelector('#fiModRich');
    const btnLean = this.root.querySelector('#fiModLean');
    const btnWater = this.root.querySelector('#fiModWater');
    const btnInd = this.root.querySelector('#fiModInd');
    const sep = this.root.querySelector('#fiModSep');

    btnRich.style.display = app.bitumen ? '' : 'none';
    btnLean.style.display = app.bitumen ? '' : 'none';
    btnWater.style.display = app.water ? '' : 'none';
    btnInd.style.display = app.ind ? '' : 'none';
    if (sep) sep.style.display = (app.bitumen || app.water || app.ind) ? '' : 'none';

    btnRich.classList.toggle('on', this.mods.rich && !this.mods.isWater && !this.mods.isInd);
    btnLean.classList.toggle('on', !this.mods.rich && !this.mods.isWater && !this.mods.isInd);
    btnWater.classList.toggle('on', this.mods.isWater);
    btnInd.classList.toggle('on', this.mods.isInd);
  }

  makeMockDataset(facies) {
    const qual = this.mods.isInd ? 'IND' : this.mods.isWater ? 'W' : '';
    const legend = this.mods.isWater ? 'SP' : this.mods.isInd ? 'SS' : this.mods.rich ? 'ROS' : 'LOS';
    const rt = this.mods.isWater ? 5 : this.mods.rich ? 180 : 35;
    return {
      hole: { id: 'SPECIMEN' },
      scheme: this.scheme,
      truth: [{ top: 0, base: 1, code: facies.c, qual, legend, desc: facies.l || '' }],
      curves: { z0: 0, step: 0.05, GRGM: new Array(25).fill(50), DEN: new Array(25).fill(2.1), NPRS: new Array(25).fill(0.35), RTAO: new Array(25).fill(rt) }
    };
  }

  selectFacies(facies, scrollIntoView = false) {
    this.selectedFacies = facies;
    this.root.querySelector('#fiSpecSwatch').style.background = facies.col;
    this.root.querySelector('#fiSpecTitle').textContent = `${facies.s} - ${facies.n}`;
    const zObj = ZONES.find(z => z.key === facies.z);
    const grpNames = { S: 'Sand (<10% clay)', SH: 'Sand-dom Heterolithic (10-35%)', MH: 'Mud-dom Heterolithic (35-65%)', M: 'Mud / Clay (>65%)', C: 'Coal / Carbonaceous', L: 'Limestone', T: 'Till / Glacial', X: 'Other' };
    this.root.querySelector('#fiSpecMeta').textContent = `${zObj ? zObj.name : 'Other'} · ${grpNames[facies.g] || facies.g}`;
    this.root.querySelector('#fiSpecDesc').textContent = facies.l || '';

    const idx = this.filteredList.findIndex(f => f.c === facies.c);
    this.root.querySelector('#fiCounter').textContent = idx >= 0
      ? `${idx + 1} / ${this.filteredList.length}`
      : `-- / ${this.filteredList.length}`;

    this.root.querySelectorAll('.fi-row').forEach(r => {
      const on = r.dataset.code === facies.c;
      r.classList.toggle('on', on);
      if (on && scrollIntoView) r.scrollIntoView({ block: 'nearest' });
    });
    this.syncModButtons();
    this.rebuildSpecimen();
  }

  rebuildSpecimen() {
    if (!this.selectedFacies || !this.specimenGroup) return;
    while (this.specimenGroup.children.length) {
      const ch = this.specimenGroup.children.pop();
      ch.traverse(n => {
        if (n.geometry && n.geometry !== this.capGeom) n.geometry.dispose();
        if (n.material) {
          ['map', 'bumpMap', 'roughnessMap'].forEach(k => n.material[k]?.dispose());
          n.material.dispose();
        }
      });
    }
    this.leftPivot = null;
    this.rightPivot = null;

    if (this.selectedFacies.c === 'NR') return;

    const mockDs = this.makeMockDataset(this.selectedFacies);
    const tube = { top: 0, base: SPECIMEN_LEN, length: SPECIMEN_LEN };
    const pack = generateTubeTextures(mockDs, tube);
    const fracPack = generateFractureTextures(this.selectedFacies, this.mods);
    this.isCurrentSlick = fracPack.isSlick;

    const makeTex = (cv, isCol = false) => {
      const t = new THREE.CanvasTexture(cv);
      t.flipY = false;
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.ClampToEdgeWrapping;
      if (isCol) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      return t;
    };

    const bodyMat = new THREE.MeshStandardMaterial({
      map: makeTex(pack.geoDiff, true),
      bumpMap: makeTex(pack.geoBump, false),
      bumpScale: 0.0046,
      roughnessMap: makeTex(pack.geoRough, false),
      roughness: 1.0,
      metalness: 0.04
    });

    const fracMat = new THREE.MeshStandardMaterial({
      map: makeTex(fracPack.diff, true),
      bumpMap: makeTex(fracPack.bump, false),
      bumpScale: fracPack.isSlick ? 0.0032 : 0.0065,
      roughnessMap: makeTex(fracPack.rough, false),
      roughness: 1.0,
      metalness: fracPack.isSlick ? 0.16 : 0.03,
      side: THREE.DoubleSide
    });

    // Build TWO seamless 0.40m slabbed halves meeting at x=0 so Break Core snaps them apart cleanly!
    const halfLen = SPECIMEN_LEN / 2;
    const makeHalf = (v0, v1, isLeft) => {
      const gCyl = new THREE.CylinderGeometry(CORE_R, CORE_R, halfLen, 56, 28, false);
      const pos = gCyl.attributes.position;
      const uv = gCyl.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        const ox = pos.getX(i);
        if (ox < -SLAB_Y) pos.setX(i, -SLAB_Y);
        uv.setY(i, v0 + uv.getY(i) * (v1 - v0));
      }
      pos.needsUpdate = true;
      uv.needsUpdate = true;
      gCyl.computeVertexNormals();

      const pivot = new THREE.Group();
      const cylMesh = new THREE.Mesh(gCyl, bodyMat);
      cylMesh.rotation.z = -Math.PI / 2;
      cylMesh.position.x = isLeft ? -halfLen / 2 : halfLen / 2;
      cylMesh.castShadow = true;
      cylMesh.receiveShadow = true;
      pivot.add(cylMesh);

      // Fresh fracture / slickenside end cap right at the interior break plane (x = 0)!
      const cap = new THREE.Mesh(this.capGeom, fracMat);
      cap.rotation.y = isLeft ? Math.PI / 2 : -Math.PI / 2;
      cap.position.x = isLeft ? -0.0005 : 0.0005;
      pivot.add(cap);

      return pivot;
    };

    this.leftPivot = makeHalf(0, 0.5, true);
    this.rightPivot = makeHalf(0.5, 1, false);
    this.specimenGroup.add(this.leftPivot, this.rightPivot);
  }

  renderZonePills() {
    this.zoneBarEl.innerHTML = '';
    const list = getFaciesList(this.scheme);
    const pills = [{ key: 'ALL', label: 'All' }, ...ZONES.filter(z => list.some(f => f.z === z.key)).map(z => ({ key: z.key, label: z.key }))];

    pills.forEach(p => {
      const btn = document.createElement('button');
      btn.className = 'zpill' + (this.zoneFilter === p.key ? ' on' : '');
      btn.textContent = p.label;
      btn.addEventListener('click', () => {
        this.zoneFilter = p.key;
        this.renderZonePills();
        this.renderList();
        if (this.filteredList.length && (!this.selectedFacies || !this.filteredList.some(f => f.c === this.selectedFacies.c))) {
          this.selectFacies(this.filteredList[0]);
        }
      });
      this.zoneBarEl.appendChild(btn);
    });
  }

  /**
   * Instant non-blocking list render: populates all rows immediately and streams slab thumbnails 4-per-frame!
   */
  renderList() {
    this.listEl.innerHTML = '';
    const q = (this.searchEl.value || '').trim().toLowerCase();
    const list = getFaciesList(this.scheme);

    this.filteredList = list.filter(f => {
      if (this.zoneFilter !== 'ALL' && (f.z || '') !== this.zoneFilter) return false;
      if (!q) return true;
      return f.c.toLowerCase().includes(q)
        || f.s.toLowerCase().includes(q)
        || f.n.toLowerCase().includes(q)
        || (f.l || '').toLowerCase().includes(q);
    });

    const pendingThumbs = [];

    this.filteredList.forEach(f => {
      const row = document.createElement('div');
      row.className = 'fi-row' + (this.selectedFacies && this.selectedFacies.c === f.c ? ' on' : '');
      row.dataset.code = f.c;

      const cacheKey = `${this.scheme}_${f.c}`;
      const cachedUrl = this.swatchCache.get(cacheKey);

      row.innerHTML = `
        <img class="fi-row-thumb" style="background:${f.col}" ${cachedUrl ? `src="${cachedUrl}"` : ''} alt="${f.s}" />
        <div class="fi-row-info">
          <div class="fi-row-top">
            <span class="sw" style="background:${f.col}"></span>
            <b>${f.s}</b>
            <span class="fi-grp">${f.z || 'NR'} · ${f.g}</span>
          </div>
          <div class="fi-row-name">${f.n}</div>
        </div>
      `;
      row.addEventListener('click', () => this.selectFacies(f));
      this.listEl.appendChild(row);

      if (!cachedUrl) {
        pendingThumbs.push({ facies: f, cacheKey, imgEl: row.querySelector('.fi-row-thumb') });
      }
    });

    if (this.selectedFacies) {
      const idx = this.filteredList.findIndex(f => f.c === this.selectedFacies.c);
      this.root.querySelector('#fiCounter').textContent = idx >= 0
        ? `${idx + 1} / ${this.filteredList.length}`
        : `-- / ${this.filteredList.length}`;
    }

    // Stream remaining thumbnails lazily in tiny non-blocking batches (4 per frame!)
    const myQueueId = ++this.thumbQueueId;
    let cursor = 0;
    const pump = () => {
      if (myQueueId !== this.thumbQueueId) return;
      const end = Math.min(pendingThumbs.length, cursor + 4);
      for (; cursor < end; cursor++) {
        const item = pendingThumbs[cursor];
        let url = this.swatchCache.get(item.cacheKey);
        if (!url) {
          url = renderFaciesSwatchCanvas(item.facies, { rich: true }).toDataURL();
          this.swatchCache.set(item.cacheKey, url);
        }
        item.imgEl.src = url;
      }
      if (cursor < pendingThumbs.length) {
        requestAnimationFrame(pump);
      }
    };
    if (pendingThumbs.length) requestAnimationFrame(pump);
  }

  animate = () => {
    requestAnimationFrame(this.animate);
    if (!this.active || !this.renderer) return;

    if (this.specimenGroup) {
      this.specimenGroup.rotation.x += (this.rollTarget - this.specimenGroup.rotation.x) * 0.14;
    }

    // Smooth Break Core snap-apart & hinge-open animation!
    const targetBreak = this.broken ? 1 : 0;
    this.breakAnim += (targetBreak - this.breakAnim) * 0.14;
    if (this.leftPivot && this.rightPivot) {
      const b = this.breakAnim;
      this.leftPivot.position.set(-b * 0.055, b * 0.022, b * 0.015);
      this.leftPivot.rotation.y = b * 0.56;
      this.leftPivot.rotation.z = b * 0.08;

      this.rightPivot.position.set(b * 0.055, b * 0.022, b * 0.015);
      this.rightPivot.rotation.y = -b * 0.56;
      this.rightPivot.rotation.z = -b * 0.08;
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };
}
