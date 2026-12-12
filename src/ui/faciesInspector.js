import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ZONES, getFaciesList, getKnifePhysicsAt } from '../sim/coreRuns.js';
import { generateTubeTextures, renderFaciesSwatchCanvas } from '../sim/geologyTextures.js';
import { soundEngine } from '../sim/soundEngine.js';

const CORE_R = 0.052;
const SLAB_Y = CORE_R * 0.32;

export class FaciesInspector {
  constructor(rootEl) {
    this.root = rootEl;
    this.scheme = 'suncor';
    this.selectedFacies = null;
    this.mods = { rich: true, isWater: false, isInd: false, slabbed: true };
    this.initialized = false;
    this.active = false;
    this.swatchCache = new Map();
    this.specimenMesh = null;
    this.mudMesh = null;
    this.rollTarget = 0;
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    this.stageEl = this.root.querySelector('#fiCanvasHost');
    this.gridEl = this.root.querySelector('#fiGrid');
    this.searchEl = this.root.querySelector('#fiSearch');

    // Setup dedicated crisp 3D specimen viewer
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1b1c1f);

    const w = this.stageEl.clientWidth || 420;
    const h = this.stageEl.clientHeight || 300;
    this.camera = new THREE.PerspectiveCamera(34, w / h, 0.02, 12);
    this.camera.position.set(0, 0.36, 0.44);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.stageEl.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 0, 0);
    this.controls.minDistance = 0.14;
    this.controls.maxDistance = 1.4;
    this.controls.update();

    const hemi = new THREE.HemisphereLight(0xf7f9ff, 0x3b332b, 0.95);
    const key = new THREE.DirectionalLight(0xfffaf0, 1.45);
    key.position.set(0.3, 1.6, 0.7);
    const rim = new THREE.DirectionalLight(0xc8dcf8, 0.65);
    rim.position.set(-0.5, 0.9, -1.0);
    this.scene.add(hemi, key, rim);

    // Sample cradle tray
    const tray = new THREE.Mesh(
      new THREE.CylinderGeometry(CORE_R + 0.005, CORE_R + 0.005, 0.64, 36, 1, true, 0, Math.PI),
      new THREE.MeshStandardMaterial({ color: 0xd7d4cb, roughness: 0.55, side: THREE.DoubleSide })
    );
    tray.rotation.z = -Math.PI / 2;
    this.scene.add(tray);

    this.specimenGroup = new THREE.Group();
    this.scene.add(this.specimenGroup);

    // Wire UI controls
    this.root.querySelectorAll('#fiSchemeSeg span').forEach(sp => {
      sp.addEventListener('click', () => {
        this.scheme = sp.dataset.k;
        this.root.querySelectorAll('#fiSchemeSeg span').forEach(x => x.classList.toggle('on', x.dataset.k === this.scheme));
        this.renderGrid(this.searchEl.value);
        const list = getFaciesList(this.scheme);
        if (list.length) this.selectFacies(list[0]);
      });
    });

    this.searchEl.addEventListener('input', () => this.renderGrid(this.searchEl.value));

    const bindMod = (id, fn) => {
      const btn = this.root.querySelector(id);
      if (btn) btn.addEventListener('click', () => { fn(); this.syncModButtons(); this.rebuildSpecimen(); });
    };
    bindMod('#fiModRich', () => { this.mods.rich = true; this.mods.isWater = false; this.mods.isInd = false; });
    bindMod('#fiModLean', () => { this.mods.rich = false; this.mods.isWater = false; this.mods.isInd = false; });
    bindMod('#fiModWater', () => { this.mods.isWater = !this.mods.isWater; if (this.mods.isWater) this.mods.isInd = false; });
    bindMod('#fiModInd', () => { this.mods.isInd = !this.mods.isInd; if (this.mods.isInd) this.mods.isWater = false; });
    bindMod('#fiModSlab', () => { this.mods.slabbed = !this.mods.slabbed; });

    this.root.querySelector('#fiBtnRoll').addEventListener('click', () => {
      this.rollTarget += Math.PI / 2;
    });
    this.root.querySelector('#fiBtnKnife').addEventListener('click', () => {
      if (!this.selectedFacies) return;
      const mockDs = this.makeMockDataset(this.selectedFacies);
      const phys = getKnifePhysicsAt(mockDs, 0.3);
      soundEngine.playPoke(phys.sound);
    });

    this.resizeObs = new ResizeObserver(() => {
      if (!this.active) return;
      const cw = this.stageEl.clientWidth || 420;
      const ch = this.stageEl.clientHeight || 300;
      this.camera.aspect = cw / ch;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(cw, ch);
    });
    this.resizeObs.observe(this.stageEl);

    this.syncModButtons();
    this.renderGrid('');
    const list = getFaciesList(this.scheme);
    const tcs = list.find(f => f.c === 'TCS') || list[0];
    if (tcs) this.selectFacies(tcs);
    this.animate();
  }

  setActive(active) {
    this.active = active;
    if (active) {
      this.init();
      const cw = this.stageEl.clientWidth || 420;
      const ch = this.stageEl.clientHeight || 300;
      this.camera.aspect = cw / ch;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(cw, ch);
    }
  }

  syncModButtons() {
    this.root.querySelector('#fiModRich').classList.toggle('on', this.mods.rich && !this.mods.isWater && !this.mods.isInd);
    this.root.querySelector('#fiModLean').classList.toggle('on', !this.mods.rich && !this.mods.isWater && !this.mods.isInd);
    this.root.querySelector('#fiModWater').classList.toggle('on', this.mods.isWater);
    this.root.querySelector('#fiModInd').classList.toggle('on', this.mods.isInd);
    this.root.querySelector('#fiModSlab').classList.toggle('on', this.mods.slabbed);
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

  selectFacies(facies) {
    this.selectedFacies = facies;
    this.root.querySelector('#fiSpecSwatch').style.background = facies.col;
    this.root.querySelector('#fiSpecTitle').textContent = `${facies.s} - ${facies.n}`;
    const zObj = ZONES.find(z => z.key === facies.z);
    const grpNames = { S: 'Sand (<10% clay)', SH: 'Sand-dom Heterolithic (10-35% clay)', MH: 'Mud-dom Heterolithic (35-65% clay)', M: 'Mud / Clay (>65% clay)', C: 'Coal / Carbonaceous', L: 'Limestone', T: 'Till / Glacial', X: 'Other' };
    this.root.querySelector('#fiSpecMeta').textContent = `${zObj ? zObj.name : 'General'} · ${grpNames[facies.g] || facies.g}`;
    this.root.querySelector('#fiSpecDesc').textContent = facies.l || '';

    this.root.querySelectorAll('.fi-card').forEach(c => {
      c.classList.toggle('on', c.dataset.code === facies.c);
    });
    this.rebuildSpecimen();
  }

  rebuildSpecimen() {
    if (!this.selectedFacies || !this.specimenGroup) return;
    while (this.specimenGroup.children.length) {
      const ch = this.specimenGroup.children.pop();
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) {
        ['map', 'bumpMap', 'roughnessMap'].forEach(k => ch.material[k]?.dispose());
        ch.material.dispose();
      }
    }

    const mockDs = this.makeMockDataset(this.selectedFacies);
    const tube = { top: 0, base: 0.60, length: 0.60 };
    const pack = generateTubeTextures(mockDs, tube);

    const makeTex = (cv, isCol = false) => {
      const t = new THREE.CanvasTexture(cv);
      t.flipY = false;
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.ClampToEdgeWrapping;
      if (isCol) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      return t;
    };

    const gCyl = new THREE.CylinderGeometry(CORE_R, CORE_R, 0.60, 56, 32, false);
    if (this.mods.slabbed) {
      const pos = gCyl.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const ox = pos.getX(i);
        if (ox < -SLAB_Y) pos.setX(i, -SLAB_Y);
      }
      pos.needsUpdate = true;
      gCyl.computeVertexNormals();
    }

    const mat = this.mods.slabbed
      ? new THREE.MeshStandardMaterial({
          map: makeTex(pack.geoDiff, true),
          bumpMap: makeTex(pack.geoBump, false),
          bumpScale: 0.0048,
          roughnessMap: makeTex(pack.geoRough, false),
          roughness: 1.0,
          metalness: 0.04
        })
      : new THREE.MeshStandardMaterial({
          map: makeTex(pack.mudDiff, true),
          bumpMap: makeTex(pack.mudBump, false),
          bumpScale: 0.0055,
          roughness: 0.94
        });

    const mesh = new THREE.Mesh(gCyl, mat);
    mesh.rotation.z = -Math.PI / 2;
    this.specimenGroup.add(mesh);
  }

  renderGrid(filter = '') {
    this.gridEl.innerHTML = '';
    const q = filter.trim().toLowerCase();
    const list = getFaciesList(this.scheme);

    const groups = [...ZONES, { key: '', name: 'Other / No Recovery' }];
    groups.forEach(z => {
      const items = list.filter(f => (f.z || '') === z.key && (
        !q ||
        f.c.toLowerCase().includes(q) ||
        f.s.toLowerCase().includes(q) ||
        f.n.toLowerCase().includes(q) ||
        (f.l || '').toLowerCase().includes(q)
      ));
      if (!items.length) return;

      const sec = document.createElement('div');
      sec.className = 'fi-zone-sec';
      sec.innerHTML = `<div class="fi-zhead"><span class="sw" style="background:${z.color || '#ccc'}"></span><b>${z.name}</b> <span class="muted small">(${items.length})</span></div>`;
      const grid = document.createElement('div');
      grid.className = 'fi-cards';

      items.forEach(f => {
        const card = document.createElement('div');
        card.className = 'fi-card' + (this.selectedFacies && this.selectedFacies.c === f.c ? ' on' : '');
        card.dataset.code = f.c;

        const cacheKey = `${this.scheme}_${f.c}`;
        let dataUrl = this.swatchCache.get(cacheKey);
        if (!dataUrl) {
          const sw = renderFaciesSwatchCanvas(f, { rich: true });
          dataUrl = sw.toDataURL();
          this.swatchCache.set(cacheKey, dataUrl);
        }

        card.innerHTML = `
          <img class="fi-thumb" src="${dataUrl}" alt="${f.s}" />
          <div class="fi-card-meta">
            <div class="fi-card-top">
              <span class="sw" style="background:${f.col}"></span>
              <b>${f.s}</b>
              <span class="fi-grp">${f.g}</span>
            </div>
            <div class="fi-card-name">${f.n}</div>
          </div>
        `;
        card.addEventListener('click', () => this.selectFacies(f));
        grid.appendChild(card);
      });

      sec.appendChild(grid);
      this.gridEl.appendChild(sec);
    });
  }

  animate = () => {
    requestAnimationFrame(this.animate);
    if (!this.active || !this.renderer) return;
    if (this.specimenGroup) {
      this.specimenGroup.rotation.x += (this.rollTarget - this.specimenGroup.rotation.x) * 0.14;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };
}
