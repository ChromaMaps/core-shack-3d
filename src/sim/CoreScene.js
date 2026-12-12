import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  generateTubeTextures,
  generatePvcLabelCanvas,
  generateRulerCanvas
} from './geologyTextures.js';
import { getFaciesMeta, getTruthAt } from './coreRuns.js';
import { soundEngine } from './soundEngine.js';

const CORE_RADIUS = 0.045;
const MUD_RADIUS = 0.0462;
const PVC_RADIUS = 0.0495;
const SEAM_SEGMENTS = 32;
const SLAB_BINS = 120;
// Carve off top ~1/3 of diameter, leaving ~2/3 flat slabbed geological face:
// Cylinder spans [-R, +R] (height 2R). Leaving 2/3 => top flat plane at y = -R + (2/3)*(2R) = +0.333*R.
const SLAB_TOP_Y = CORE_RADIUS * 0.32;
const ROW_SPACING = 0.24;

export class CoreScene {
  constructor(container, callbacks) {
    this.container = container;
    this.cb = callbacks || {};

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1b1c1f);
    this.scene.fog = new THREE.Fog(0x1b1c1f, 3.8, 9.5);

    const w = container.clientWidth || 800;
    const h = container.clientHeight || 600;
    this.camera = new THREE.PerspectiveCamera(37, w / h, 0.03, 25);
    this.camera.position.set(0, 0.82, 0.92);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enableZoom = true;
    this.controls.zoomSpeed = 1.15;
    this.controls.enablePan = true;
    this.controls.target.set(0, -0.01, 0.02);
    this.controls.minDistance = 0.14;
    this.controls.maxDistance = 3.4;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.update();

    this.tool = 'cut';
    this.dataset = null;
    this.slots = []; // up to 3 visible tubes on the logging bench
    this.activeTubeIndex = 0;
    this.textureCache = new Map();

    // Head tracking off-axis state
    this.headTrackActive = false;
    this.headPose = { x: 0, y: 0, z: 0 };
    this.baseCamPos = this.camera.position.clone();
    this.baseTarget = this.controls.target.clone();

    // Pointer & interaction state
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.isPointerDown = false;
    this.lastCutState = { slotIdx: -1, side: null, idx: -1 };
    this.lastScrapeState = { slotIdx: -1, frac: -1 };
    this.lastMoveTime = 0;

    // Scene groups
    this.rackGroup = new THREE.Group();
    this.scene.add(this.rackGroup);
    this.contactGroup = new THREE.Group();
    this.scene.add(this.contactGroup);

    // Particles (PVC shavings + curled mud/bitumen slab parings)
    this.particles = [];
    this.chipGeo = new THREE.BoxGeometry(0.0055, 0.0032, 0.0075);

    this.setupLighting();
    this.setupBench();
    this.setup3DTools();
    this.setupEvents();

    this.clock = new THREE.Clock();
    this.animate();
  }

  setupLighting() {
    const hemi = new THREE.HemisphereLight(0xf7f9ff, 0x3b332b, 0.9);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfffaf0, 1.38);
    key.position.set(0.35, 2.2, 0.75);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -1.4;
    key.shadow.camera.right = 1.4;
    key.shadow.camera.top = 1.0;
    key.shadow.camera.bottom = -1.0;
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 5.0;
    key.shadow.bias = -0.0005;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0xc8dcf8, 0.58);
    rim.position.set(-0.6, 1.1, -1.3);
    this.scene.add(rim);

    // Raking inspection lamp that tracks cursor across the 3-tube bench
    this.inspectLight = new THREE.PointLight(0xffe7c2, 0.52, 0.85, 1.5);
    this.inspectLight.position.set(0, 0.25, 0.14);
    this.scene.add(this.inspectLight);
  }

  setupBench() {
    const benchCanvas = document.createElement('canvas');
    benchCanvas.width = 512; benchCanvas.height = 512;
    const g = benchCanvas.getContext('2d');
    g.fillStyle = '#3b352f';
    g.fillRect(0, 0, 512, 512);
    for (let y = 0; y < 512; y += 64) {
      g.fillStyle = y % 128 === 0 ? 'rgba(255,255,255,0.032)' : 'rgba(0,0,0,0.05)';
      g.fillRect(0, y, 512, 62);
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(0, y + 62, 512, 2);
    }
    for (let i = 0; i < 650; i++) {
      g.fillStyle = i % 2 ? 'rgba(20,16,12,0.08)' : 'rgba(210,190,165,0.04)';
      g.fillRect(Math.random() * 512, Math.random() * 512, 30 + Math.random() * 120, 2);
    }
    const benchTex = new THREE.CanvasTexture(benchCanvas);
    benchTex.wrapS = benchTex.wrapT = THREE.RepeatWrapping;
    benchTex.repeat.set(3, 2);

    // Wide 3-tube core logging table
    const bench = new THREE.Mesh(
      new THREE.BoxGeometry(3.4, 0.08, 1.85),
      new THREE.MeshStandardMaterial({ map: benchTex, roughness: 0.88, metalness: 0.05 })
    );
    bench.position.set(0, -0.095, 0);
    bench.receiveShadow = true;
    this.scene.add(bench);

    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(5.2, 2.6),
      new THREE.MeshStandardMaterial({ color: 0x25272b, roughness: 0.95 })
    );
    wall.position.set(0, 0.95, -0.94);
    this.scene.add(wall);

    // Laser depth cursor ring (follows hover depth on whichever of the 3 tubes you point at)
    const cursorGeo = new THREE.RingGeometry(CORE_RADIUS + 0.005, CORE_RADIUS + 0.0085, 40);
    const cursorMat = new THREE.MeshBasicMaterial({ color: 0xffd479, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
    this.depthCursor = new THREE.Mesh(cursorGeo, cursorMat);
    this.depthCursor.rotation.y = Math.PI / 2;
    this.depthCursor.visible = false;
    this.scene.add(this.depthCursor);
  }

  setup3DTools() {
    this.toolMeshGroup = new THREE.Group();
    this.toolMeshGroup.visible = false;
    this.scene.add(this.toolMeshGroup);

    // 1. Wide Putty Knife / Core Slabbing Scraper
    this.scraperMesh = new THREE.Group();
    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(0.052, 0.0028, 0.072),
      new THREE.MeshStandardMaterial({ color: 0xdde2e7, metalness: 0.88, roughness: 0.22 })
    );
    blade.position.set(0, 0.014, 0.028);
    blade.rotation.x = -0.48;
    const edgeGlow = new THREE.Mesh(
      new THREE.BoxGeometry(0.053, 0.0035, 0.004),
      new THREE.MeshBasicMaterial({ color: 0xffd18c })
    );
    edgeGlow.position.set(0, 0.001, -0.003);
    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.010, 0.012, 0.085, 14),
      new THREE.MeshStandardMaterial({ color: 0xc15f3c, roughness: 0.48 })
    );
    handle.rotation.x = Math.PI / 2 - 0.48;
    handle.position.set(0, 0.058, 0.078);
    this.scraperMesh.add(blade, edgeGlow, handle);
    this.toolMeshGroup.add(this.scraperMesh);

    // 2. PVC Liner Saw
    this.sawMesh = new THREE.Group();
    const sawDisc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.025, 0.003, 24),
      new THREE.MeshStandardMaterial({ color: 0xd2d7dd, metalness: 0.9, roughness: 0.2 })
    );
    sawDisc.rotation.x = Math.PI / 2;
    sawDisc.position.set(0, 0.018, 0);
    const sawBody = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.028, 0.03),
      new THREE.MeshStandardMaterial({ color: 0xd96b27, roughness: 0.45 })
    );
    sawBody.position.set(0, 0.046, 0);
    this.sawMesh.add(sawDisc, sawBody);
    this.toolMeshGroup.add(this.sawMesh);

    // 3. Geologist's Pocket Knife (Poke Test)
    this.knifeMesh = new THREE.Group();
    const kBlade = new THREE.Mesh(
      new THREE.ConeGeometry(0.0048, 0.054, 6),
      new THREE.MeshStandardMaterial({ color: 0xe2e6eb, metalness: 0.9, roughness: 0.18 })
    );
    kBlade.rotation.x = Math.PI;
    kBlade.position.set(0, 0.027, 0);
    const kHandle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0085, 0.0095, 0.068, 12),
      new THREE.MeshStandardMaterial({ color: 0x2d333b, roughness: 0.6 })
    );
    kHandle.position.set(0, 0.085, 0);
    this.knifeMesh.add(kBlade, kHandle);
    this.toolMeshGroup.add(this.knifeMesh);
  }

  setTool(tool) {
    this.tool = tool;
    this.updateControlsMode();
    this.scraperMesh.visible = tool === 'scrape';
    this.sawMesh.visible = tool === 'cut';
    this.knifeMesh.visible = tool === 'poke';
    if (tool === 'orbit' || tool === 'contact') {
      this.toolMeshGroup.visible = false;
    }
    const cursorMap = {
      orbit: 'grab',
      cut: 'crosshair',
      scrape: 'none',
      poke: 'crosshair',
      contact: 'cell'
    };
    this.renderer.domElement.style.cursor = cursorMap[tool] || 'default';
  }

  updateControlsMode() {
    if (this.headTrackActive) {
      this.controls.enabled = false;
      return;
    }
    // Always keep OrbitControls enabled so mouse wheel zoom & right-drag pan work in EVERY tool!
    this.controls.enabled = true;
    this.controls.enableZoom = true;
    if (this.tool === 'orbit') {
      this.controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.PAN
      };
    } else {
      // Left-click operates the active core tool; Middle rotates; Right pans; Wheel zooms!
      this.controls.mouseButtons = {
        LEFT: null,
        MIDDLE: THREE.MOUSE.ROTATE,
        RIGHT: THREE.MOUSE.PAN
      };
    }
  }

  setHeadTracking(enabled) {
    this.headTrackActive = enabled;
    if (enabled) {
      this.baseCamPos.copy(this.camera.position);
      this.baseTarget.copy(this.controls.target);
    } else {
      this.camera.position.copy(this.baseCamPos);
      this.camera.lookAt(this.baseTarget);
      this.camera.updateProjectionMatrix();
    }
    this.updateControlsMode();
  }

  updateHeadPose(pose) {
    this.headPose = pose;
  }

  zoomBy(factor) {
    if (this.headTrackActive) {
      const dir = this.baseCamPos.clone().sub(this.baseTarget);
      const next = Math.max(0.16, Math.min(3.2, dir.length() * factor));
      dir.setLength(next);
      this.baseCamPos.copy(this.baseTarget).add(dir);
    } else {
      const dir = this.camera.position.clone().sub(this.controls.target);
      const next = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, dir.length() * factor));
      dir.setLength(next);
      this.camera.position.copy(this.controls.target).add(dir);
      this.controls.update();
    }
  }

  fitTable() {
    this.baseCamPos.set(0, 0.82, 0.92);
    this.baseTarget.set(0, -0.01, 0.02);
    this.camera.position.copy(this.baseCamPos);
    this.controls.target.copy(this.baseTarget);
    this.controls.update();
  }

  recenterCamera() {
    this.fitTable();
  }

  getActiveSlot() {
    return this.slots.find(s => s.tube.index === this.activeTubeIndex) || this.slots[0] || null;
  }

  setActiveTube(tubeIndex) {
    this.activeTubeIndex = tubeIndex;
    this.slots.forEach(s => {
      if (s.activeLedMat) {
        const isAct = s.tube.index === tubeIndex;
        s.activeLedMat.color.setHex(isAct ? 0xd97757 : 0x454950);
        s.activeLedMat.emissive.setHex(isAct ? 0x6b2810 : 0x000000);
      }
    });
  }

  /**
   * Loads a rack of up to 3 tubes onto the core shack table simultaneously!
   */
  loadTubeSet(dataset, tubesSubset, activeTubeIndex) {
    this.dataset = dataset;
    this.activeTubeIndex = activeTubeIndex;

    // Dispose previous rack
    while (this.rackGroup.children.length) {
      const obj = this.rackGroup.children.pop();
      obj.traverse(n => { if (n.geometry) n.geometry.dispose(); });
    }
    this.slots = [];

    const count = tubesSubset.length;
    const zOffsets = count === 1 ? [0] : count === 2 ? [-ROW_SPACING * 0.55, ROW_SPACING * 0.55] : [-ROW_SPACING, 0, ROW_SPACING];

    tubesSubset.forEach((tube, slotIdx) => {
      const zRow = zOffsets[slotIdx];
      const slot = this.buildTubeSlot(dataset, tube, slotIdx, zRow);
      this.slots.push(slot);
      this.rackGroup.add(slot.group);
    });

    this.setActiveTube(activeTubeIndex);
  }

  buildTubeSlot(dataset, tube, slotIdx, zRow) {
    const group = new THREE.Group();
    group.position.set(0, 0, zRow);

    const L = tube.length;
    const cacheKey = `${dataset.hole.id}_${tube.top.toFixed(2)}_${tube.base.toFixed(2)}`;
    let texPack = this.textureCache.get(cacheKey);
    if (!texPack) {
      texPack = generateTubeTextures(dataset, tube);
      this.textureCache.set(cacheKey, texPack);
    }

    if (!tube.scrapeMask) {
      const mc = document.createElement('canvas');
      mc.width = 512;
      mc.height = 256;
      const mg = mc.getContext('2d', { willReadFrequently: true });
      mg.fillStyle = '#ffffff';
      mg.fillRect(0, 0, mc.width, mc.height);
      tube.scrapeMask = mc;
    }
    if (!tube.slabProfile) {
      tube.slabProfile = new Float32Array(SLAB_BINS);
    }

    const makeTex = (canvas, isColor = false) => {
      const t = new THREE.CanvasTexture(canvas);
      t.flipY = false;
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.ClampToEdgeWrapping;
      if (isColor) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      return t;
    };

    const geoDiffTex = makeTex(texPack.geoDiff, true);
    const geoBumpTex = makeTex(texPack.geoBump, false);
    const geoRoughTex = makeTex(texPack.geoRough, false);
    const mudDiffTex = makeTex(texPack.mudDiff, true);
    const mudBumpTex = makeTex(texPack.mudBump, false);
    const scrapeAlphaTex = makeTex(tube.scrapeMask, false);

    // Steel V-cradle rails for this row
    const railMat = new THREE.MeshStandardMaterial({ color: 0x50555d, roughness: 0.45, metalness: 0.65 });
    for (const zOff of [-0.044, 0.044]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(L + 0.06, 0.022, 0.013), railMat);
      rail.position.set(0, -0.044, zOff);
      rail.castShadow = true;
      rail.receiveShadow = true;
      group.add(rail);
    }

    // Active row indicator bar on left end of cradle
    const activeLedMat = new THREE.MeshStandardMaterial({ color: 0x454950, roughness: 0.4 });
    const ledBar = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.012, 0.11), activeLedMat);
    ledBar.position.set(-L / 2 - 0.036, -0.044, 0);
    group.add(ledBar);

    // Metric yellow steel tape ruler right in front of this tube
    const rulerCanvas = generateRulerCanvas(tube);
    const rulerTex = new THREE.CanvasTexture(rulerCanvas);
    rulerTex.colorSpace = THREE.SRGBColorSpace;
    rulerTex.anisotropy = 8;
    const rulerMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(L, 0.040),
      new THREE.MeshStandardMaterial({ map: rulerTex, roughness: 0.45, metalness: 0.2 })
    );
    rulerMesh.rotation.x = -Math.PI / 2;
    rulerMesh.position.set(0, -0.053, 0.080);
    rulerMesh.receiveShadow = true;
    group.add(rulerMesh);

    // Bottom PVC Half-Liner (Y_world <= 0)
    const pvcBottomMat = new THREE.MeshStandardMaterial({
      color: 0xd7d4cb,
      roughness: 0.55,
      metalness: 0.05,
      side: THREE.DoubleSide
    });
    const pvcBottomGeo = new THREE.CylinderGeometry(PVC_RADIUS, PVC_RADIUS, L + 0.012, 40, 1, true, 0, Math.PI);
    const pvcBottom = new THREE.Mesh(pvcBottomGeo, pvcBottomMat);
    pvcBottom.rotation.z = -Math.PI / 2;
    pvcBottom.receiveShadow = true;
    pvcBottom.castShadow = true;
    group.add(pvcBottom);

    // End caps (Green = TOP, Red = BASE)
    const capGeo = new THREE.CylinderGeometry(PVC_RADIUS + 0.002, PVC_RADIUS + 0.002, 0.014, 28);
    const topCap = new THREE.Mesh(capGeo, new THREE.MeshStandardMaterial({ color: 0x3b6e4c, roughness: 0.5 }));
    topCap.rotation.z = -Math.PI / 2;
    topCap.position.x = -L / 2 - 0.008;
    const baseCap = new THREE.Mesh(capGeo, new THREE.MeshStandardMaterial({ color: 0xa83c2c, roughness: 0.5 }));
    baseCap.rotation.z = -Math.PI / 2;
    baseCap.position.x = L / 2 + 0.008;
    group.add(topCap, baseCap);

    // Rotatable Carvable Core Assembly
    const coreRollGroup = new THREE.Group();
    coreRollGroup.rotation.x = tube.rotationAngle || 0;
    group.add(coreRollGroup);

    const geoMat = new THREE.MeshStandardMaterial({
      map: geoDiffTex,
      bumpMap: geoBumpTex,
      bumpScale: 0.0042,
      roughnessMap: geoRoughTex,
      roughness: 1.0,
      metalness: 0.04
    });

    const mudMat = new THREE.MeshStandardMaterial({
      map: mudDiffTex,
      bumpMap: mudBumpTex,
      bumpScale: 0.0055,
      alphaMap: scrapeAlphaTex,
      transparent: true,
      roughness: 0.94,
      metalness: 0.0,
      depthWrite: false
    });

    const coreHitMeshes = [];
    const carvableMeshes = [];

    const spans = this.computeSolidSpans(dataset, tube);
    for (const [z0, z1] of spans) {
      const segLen = z1 - z0;
      if (segLen < 0.015) continue;
      const midX = ((z0 + z1) / 2 - tube.top) - L / 2;
      const v0 = (z0 - tube.top) / L;
      const v1 = (z1 - tube.top) / L;
      const axialSegs = Math.max(12, Math.round((segLen / L) * SLAB_BINS));

      const remapAndStore = (geom) => {
        const uv = geom.attributes.uv;
        for (let i = 0; i < uv.count; i++) {
          uv.setY(i, v0 + uv.getY(i) * (v1 - v0));
        }
        uv.needsUpdate = true;
        geom.userData.origPos = new Float32Array(geom.attributes.position.array);
        geom.userData.v0 = v0;
        geom.userData.v1 = v1;
        geom.userData.segLen = segLen;
      };

      const gCyl = new THREE.CylinderGeometry(CORE_RADIUS, CORE_RADIUS, segLen, 48, axialSegs, false);
      remapAndStore(gCyl);
      const geoMesh = new THREE.Mesh(gCyl, geoMat);
      geoMesh.rotation.z = -Math.PI / 2;
      geoMesh.position.x = midX;
      geoMesh.castShadow = true;
      geoMesh.receiveShadow = true;
      geoMesh.userData.slotIdx = slotIdx;
      coreRollGroup.add(geoMesh);
      carvableMeshes.push(geoMesh);

      const mCyl = new THREE.CylinderGeometry(MUD_RADIUS, MUD_RADIUS, segLen + 0.0005, 48, axialSegs, true);
      remapAndStore(mCyl);
      const mudMesh = new THREE.Mesh(mCyl, mudMat);
      mudMesh.rotation.z = -Math.PI / 2;
      mudMesh.position.x = midX;
      mudMesh.userData.isCore = true;
      mudMesh.userData.slotIdx = slotIdx;
      coreRollGroup.add(mudMesh);
      coreHitMeshes.push(mudMesh);
      carvableMeshes.push(mudMesh);
    }

    // Invisible full-length hit cylinder (covers NR voids too)
    const fullHitGeo = new THREE.CylinderGeometry(MUD_RADIUS + 0.002, MUD_RADIUS + 0.002, L, 24, 1, true);
    const nrHitMesh = new THREE.Mesh(fullHitGeo, new THREE.MeshBasicMaterial({ visible: false }));
    nrHitMesh.rotation.z = -Math.PI / 2;
    nrHitMesh.userData.slotIdx = slotIdx;
    group.add(nrHitMesh);

    // Removable Top PVC Half-Liner (Y_world >= 0) + Cut Seams
    const topLidGroup = new THREE.Group();
    const labelCanvas = generatePvcLabelCanvas(dataset.hole.id, tube);
    const labelTex = new THREE.CanvasTexture(labelCanvas);
    labelTex.colorSpace = THREE.SRGBColorSpace;
    labelTex.anisotropy = 8;

    const pvcTopMat = new THREE.MeshStandardMaterial({
      map: labelTex,
      roughness: 0.36,
      metalness: 0.04,
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide
    });
    const pvcTopGeo = new THREE.CylinderGeometry(PVC_RADIUS + 0.0006, PVC_RADIUS + 0.0006, L + 0.008, 40, 1, true, Math.PI, Math.PI);
    const uvAttr = pvcTopGeo.attributes.uv;
    for (let i = 0; i < uvAttr.count; i++) {
      const u = uvAttr.getX(i);
      const v = uvAttr.getY(i);
      uvAttr.setXY(i, v, u);
    }
    const pvcTopMesh = new THREE.Mesh(pvcTopGeo, pvcTopMat);
    pvcTopMesh.rotation.z = -Math.PI / 2;
    pvcTopMesh.castShadow = true;
    pvcTopMesh.receiveShadow = true;
    pvcTopMesh.userData.slotIdx = slotIdx;
    topLidGroup.add(pvcTopMesh);

    const seamMeshes = { left: [], right: [] };
    const seamHitMeshes = [];
    const segW = L / SEAM_SEGMENTS;

    const buildSeam = (side, zPos) => {
      for (let i = 0; i < SEAM_SEGMENTS; i++) {
        const isCut = (side === 'left' ? tube.cutSegmentsLeft[i] : tube.cutSegmentsRight[i]) === 1;
        const m = new THREE.Mesh(
          new THREE.BoxGeometry(segW * 0.92, 0.0055, 0.0055),
          new THREE.MeshStandardMaterial({
            color: isCut ? 0x161616 : 0xe05232,
            emissive: isCut ? 0x000000 : 0x5c190a,
            roughness: 0.5
          })
        );
        m.position.set(-L / 2 + (i + 0.5) * segW, 0.002, zPos);
        topLidGroup.add(m);
        seamMeshes[side].push(m);
      }
      const hitBox = new THREE.Mesh(
        new THREE.BoxGeometry(L + 0.04, 0.042, 0.044),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hitBox.position.set(0, 0.006, zPos);
      hitBox.userData.seamSide = side;
      hitBox.userData.slotIdx = slotIdx;
      topLidGroup.add(hitBox);
      seamHitMeshes.push(hitBox);
    };

    buildSeam('left', PVC_RADIUS + 0.0015);
    buildSeam('right', -(PVC_RADIUS + 0.0015));

    if (tube.lidRemoved) topLidGroup.visible = false;
    group.add(topLidGroup);

    const slot = {
      slotIdx,
      zRow,
      tube,
      group,
      coreRollGroup,
      topLidGroup,
      pvcTopMesh,
      seamMeshes,
      seamHitMeshes,
      coreHitMeshes,
      carvableMeshes,
      nrHitMesh,
      scrapeAlphaTex,
      activeLedMat,
      lidAnim: tube.lidRemoved ? 1 : 0,
      targetRotX: tube.rotationAngle || 0
    };

    // Reapply any previously carved 2/3 slab geometry for this tube!
    this.updateSlabGeometry(slot);
    return slot;
  }

  /**
   * Physically carves the top ~1/3 off the cylinder geometry wherever tube.slabProfile[bin] > 0,
   * leaving a crisp flat 2/3-height slabbed geological face!
   */
  updateSlabGeometry(slot) {
    const prof = slot.tube.slabProfile;
    if (!prof) return;

    for (const mesh of slot.carvableMeshes) {
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      const orig = geom.userData.origPos;
      const v0 = geom.userData.v0;
      const v1 = geom.userData.v1;
      const segLen = geom.userData.segLen;
      const isMud = !!mesh.userData.isCore;
      const cutLimit = -(SLAB_TOP_Y + (isMud ? 0.0008 : 0)); // local -X == world +Y

      let changed = false;
      for (let i = 0; i < pos.count; i++) {
        const i3 = i * 3;
        const ox = orig[i3];
        const oy = orig[i3 + 1];
        const oz = orig[i3 + 2];

        // Map local Y (-segLen/2..+segLen/2) to tube fraction (0..1)
        const localFrac = Math.max(0, Math.min(1, (oy + segLen / 2) / segLen));
        const tubeFrac = v0 + localFrac * (v1 - v0);
        const bin = Math.min(SLAB_BINS - 1, Math.max(0, Math.floor(tubeFrac * SLAB_BINS)));
        const carve = prof[bin];

        if (carve > 0.001 && ox < cutLimit) {
          // Flatten top arch smoothly down to the flat 2/3 slab chord plane!
          const newX = ox + (cutLimit - ox) * carve;
          pos.setXYZ(i, newX, oy, oz);
          changed = true;
        } else {
          pos.setXYZ(i, ox, oy, oz);
        }
      }
      if (changed) {
        pos.needsUpdate = true;
        geom.computeVertexNormals();
      }
    }
  }

  computeSolidSpans(dataset, tube) {
    const step = 0.02;
    const spans = [];
    let curStart = null;
    for (let z = tube.top; z <= tube.base + 0.001; z += step) {
      const zc = Math.min(tube.base, z);
      const seg = getTruthAt(dataset, zc + 0.005);
      const isNR = seg && seg.code === 'NR';
      if (!isNR && curStart === null) curStart = zc;
      if ((isNR || zc >= tube.base - 0.001) && curStart !== null) {
        const end = isNR ? zc : tube.base;
        if (end - curStart > 0.02) spans.push([curStart, end]);
        curStart = null;
      }
    }
    return spans.length ? spans : [[tube.top, tube.base]];
  }

  peelLid(slot = null) {
    const s = slot || this.getActiveSlot();
    if (!s || s.tube.lidRemoved) return;
    s.tube.lidRemoved = true;
    soundEngine.playPeelLid();
    if (this.cb.onTubeChanged) this.cb.onTubeChanged(s.tube.index);
  }

  quickPrepTube(allOnTable = false) {
    const targets = allOnTable ? this.slots : [this.getActiveSlot()].filter(Boolean);
    targets.forEach(s => {
      const t = s.tube;
      t.cutSegmentsLeft.fill(1);
      t.cutSegmentsRight.fill(1);
      t.cutLeft = 1;
      t.cutRight = 1;
      t.lidRemoved = true;
      s.lidAnim = 1;
      s.topLidGroup.visible = false;

      // Carve full 2/3 flat slab across tube + clear top mud cake
      t.slabProfile.fill(1);
      this.updateSlabGeometry(s);

      const g = t.scrapeMask.getContext('2d');
      g.fillStyle = '#000000';
      g.fillRect(0, 0, t.scrapeMask.width, t.scrapeMask.height);
      s.scrapeAlphaTex.needsUpdate = true;
      t.scrapeProgress = 1;
    });
    soundEngine.playPeelLid();
    if (this.cb.onTubeChanged) this.cb.onTubeChanged(this.activeTubeIndex);
  }

  rollCore(deltaRad = Math.PI / 2) {
    const s = this.getActiveSlot();
    if (!s) return;
    s.targetRotX += deltaRad;
    s.tube.rotationAngle = s.targetRotX;
  }

  renderContacts(intervals, selectedIndex) {
    while (this.contactGroup.children.length) {
      const c = this.contactGroup.children.pop();
      if (c.geometry) c.geometry.dispose();
    }
    if (!this.slots.length || !intervals) return;

    this.slots.forEach(slot => {
      const tube = slot.tube;
      const L = tube.length;
      const zRow = slot.zRow;

      intervals.forEach((iv, idx) => {
        if (iv.base > tube.top + 0.01 && iv.base < tube.base - 0.01) {
          const x = (iv.base - tube.top) - L / 2;
          const ring = new THREE.Mesh(
            new THREE.TorusGeometry(CORE_RADIUS + 0.003, 0.0018, 10, 40),
            new THREE.MeshBasicMaterial({ color: 0xd97757 })
          );
          ring.rotation.y = Math.PI / 2;
          ring.position.set(x, 0, zRow);
          this.contactGroup.add(ring);

          const pin = new THREE.Mesh(
            new THREE.CylinderGeometry(0.0012, 0.0012, 0.042, 8),
            new THREE.MeshStandardMaterial({ color: 0xf4f1ea, metalness: 0.4, roughness: 0.4 })
          );
          pin.position.set(x, CORE_RADIUS + 0.020, zRow);
          const head = new THREE.Mesh(
            new THREE.SphereGeometry(0.0052, 12, 12),
            new THREE.MeshStandardMaterial({ color: 0xc15f3c, roughness: 0.3 })
          );
          head.position.set(x, CORE_RADIUS + 0.042, zRow);
          this.contactGroup.add(pin, head);
        }

        // Color-coded interval ribbon along back edge of each tube cradle
        const a = Math.max(tube.top, iv.top);
        const b = Math.min(tube.base, iv.base);
        if (b - a > 0.005) {
          const meta = getFaciesMeta(iv.code, this.dataset.scheme);
          const w = b - a;
          const x = ((a + b) / 2 - tube.top) - L / 2;
          const isSel = idx === selectedIndex;
          const bar = new THREE.Mesh(
            new THREE.BoxGeometry(w - 0.003, isSel ? 0.009 : 0.005, isSel ? 0.020 : 0.013),
            new THREE.MeshStandardMaterial({
              color: new THREE.Color(meta.col || '#ccc'),
              emissive: isSel ? new THREE.Color(0x4a2414) : new THREE.Color(0x000000),
              roughness: 0.6
            })
          );
          bar.position.set(x, -0.048, zRow - 0.068);
          this.contactGroup.add(bar);
        }
      });
    });
  }

  setupEvents() {
    const dom = this.renderer.domElement;

    const updatePointer = (e) => {
      const rect = dom.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    dom.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return; // Right/Middle buttons handled natively by OrbitControls!
      updatePointer(e);
      this.isPointerDown = true;
      this.lastCutState = { slotIdx: -1, side: null, idx: -1 };
      this.lastScrapeState = { slotIdx: -1, frac: -1 };

      if (this.tool === 'cut') this.handleCutDrag();
      else if (this.tool === 'scrape') this.handleScrapeDrag();
      else if (this.tool === 'poke') this.handlePokeClick();
      else if (this.tool === 'contact') this.handleContactClick();
    });

    window.addEventListener('pointerup', () => {
      this.isPointerDown = false;
      this.lastCutState = { slotIdx: -1, side: null, idx: -1 };
      this.lastScrapeState = { slotIdx: -1, frac: -1 };
    });

    dom.addEventListener('pointermove', (e) => {
      updatePointer(e);
      this.handleHover();
      if (!this.isPointerDown) return;
      if (this.tool === 'cut') this.handleCutDrag();
      else if (this.tool === 'scrape') this.handleScrapeDrag();
    });

    dom.addEventListener('wheel', (e) => {
      // Allow smooth mouse-wheel zoom in Head Tracking mode too
      if (this.headTrackActive) {
        e.preventDefault();
        this.zoomBy(e.deltaY > 0 ? 1.09 : 0.91);
      }
    }, { passive: false });

    this.resizeObs = new ResizeObserver(() => {
      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 600;
      this.camera.aspect = w / h;
      if (!this.headTrackActive) this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    });
    this.resizeObs.observe(this.container);
  }

  handleHover() {
    if (!this.slots.length) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    const targets = [];
    this.slots.forEach(s => {
      if (!s.tube.lidRemoved && this.tool === 'cut') {
        targets.push(...s.seamHitMeshes, s.pvcTopMesh);
      } else {
        targets.push(s.nrHitMesh, ...s.coreHitMeshes);
      }
    });

    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length) {
      const hit = hits[0];
      const slot = this.slots[hit.object.userData.slotIdx];
      if (!slot) return;
      const pt = hit.point;
      const L = slot.tube.length;
      const frac = Math.max(0, Math.min(1, (pt.x + L / 2) / L));
      const depth = +(slot.tube.top + frac * L).toFixed(2);

      this.depthCursor.visible = true;
      this.depthCursor.position.set(pt.x, 0, slot.zRow);
      this.inspectLight.position.set(pt.x, 0.24, slot.zRow + 0.14);

      if (this.tool === 'cut' || this.tool === 'scrape' || this.tool === 'poke') {
        this.toolMeshGroup.visible = true;
        this.toolMeshGroup.position.copy(pt);
        if (this.tool === 'scrape') {
          // Press putty knife into a realistic 2/3 slab shaving angle when dragging!
          this.toolMeshGroup.position.y = Math.max(SLAB_TOP_Y, pt.y);
          this.toolMeshGroup.rotation.set(this.isPointerDown ? 0.34 : 0.08, 0, this.isPointerDown ? -0.18 : 0);
        } else if (this.tool === 'cut') {
          this.toolMeshGroup.rotation.set(0, 0, this.isPointerDown ? -0.16 : 0);
        } else {
          this.toolMeshGroup.rotation.set(0, 0, 0);
        }
      }

      if (this.cb.onHoverDepth) this.cb.onHoverDepth(depth, slot.tube.index);
    } else {
      this.depthCursor.visible = false;
      this.toolMeshGroup.visible = false;
      if (this.cb.onHoverDepth) this.cb.onHoverDepth(null, null);
    }
  }

  handleCutDrag() {
    if (!this.slots.length) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    const allSeams = this.slots.filter(s => !s.tube.lidRemoved).flatMap(s => s.seamHitMeshes);
    const hits = this.raycaster.intersectObjects(allSeams, false);

    if (!hits.length) {
      // Check if clicking a ready-to-peel top PVC shell
      const readyTops = this.slots
        .filter(s => !s.tube.lidRemoved && s.tube.cutLeft >= 0.85 && s.tube.cutRight >= 0.85)
        .map(s => s.pvcTopMesh);
      const topHits = this.raycaster.intersectObjects(readyTops, false);
      if (topHits.length) {
        const slot = this.slots[topHits[0].object.userData.slotIdx];
        if (slot) {
          this.selectSlot(slot);
          this.peelLid(slot);
        }
      }
      return;
    }

    const hit = hits[0];
    const slot = this.slots[hit.object.userData.slotIdx];
    if (!slot || slot.tube.lidRemoved) return;
    this.selectSlot(slot);

    const side = hit.object.userData.seamSide;
    const L = slot.tube.length;
    const frac = Math.max(0, Math.min(0.999, (hit.point.x + L / 2) / L));
    const idx = Math.floor(frac * SEAM_SEGMENTS);

    const arr = side === 'left' ? slot.tube.cutSegmentsLeft : slot.tube.cutSegmentsRight;
    const sameTrack = this.lastCutState.slotIdx === slot.slotIdx && this.lastCutState.side === side;
    const prev = sameTrack ? this.lastCutState.idx : -1;
    const start = prev >= 0 ? Math.min(prev, idx) : idx;
    const end = prev >= 0 ? Math.max(prev, idx) : idx;

    let newlyCut = 0;
    for (let i = Math.max(0, start - 1); i <= Math.min(SEAM_SEGMENTS - 1, end + 1); i++) {
      if (arr[i] === 0) {
        arr[i] = 1;
        newlyCut++;
        const mesh = slot.seamMeshes[side][i];
        if (mesh) {
          mesh.material.color.setHex(0x161616);
          mesh.material.emissive.setHex(0x000000);
          mesh.scale.set(1, 0.5, 0.5);
        }
      }
    }
    this.lastCutState = { slotIdx: slot.slotIdx, side, idx };

    if (newlyCut > 0) {
      this.spawnParticles(hit.point, 0xf2efe6, 5);
      soundEngine.playSawGrain(newlyCut);
      const count = (a) => a.reduce((s, v) => s + v, 0) / SEAM_SEGMENTS;
      slot.tube.cutLeft = count(slot.tube.cutSegmentsLeft);
      slot.tube.cutRight = count(slot.tube.cutSegmentsRight);
      if (this.cb.onTubeChanged) this.cb.onTubeChanged(slot.tube.index);
    }
  }

  handleScrapeDrag() {
    if (!this.slots.length) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    const openMeshes = this.slots.filter(s => s.tube.lidRemoved).flatMap(s => s.coreHitMeshes);
    const hits = this.raycaster.intersectObjects(openMeshes, false);

    if (!hits.length) {
      // Check if trying to scrape a closed PVC tube
      const closedTops = this.slots.filter(s => !s.tube.lidRemoved).map(s => s.pvcTopMesh);
      if (this.raycaster.intersectObjects(closedTops, false).length && this.cb.onToast) {
        this.cb.onToast('Cut both PVC seams and peel the lid off this tube first!', true);
      }
      return;
    }

    const hit = hits[0];
    const slot = this.slots[hit.object.userData.slotIdx];
    if (!slot || !hit.uv) return;
    this.selectSlot(slot);

    const L = slot.tube.length;
    const frac = Math.max(0, Math.min(1, (hit.point.x + L / 2) / L));
    const prevFrac = this.lastScrapeState.slotIdx === slot.slotIdx ? this.lastScrapeState.frac : frac;
    const f0 = Math.min(prevFrac, frac);
    const f1 = Math.max(prevFrac, frac);
    this.lastScrapeState = { slotIdx: slot.slotIdx, frac };

    // 1. Physically carve the top 1/3 off the 3D core cylinder along [f0, f1] (leaving crisp flat 2/3 slab!)
    const prof = slot.tube.slabProfile;
    const b0 = Math.max(0, Math.floor((f0 - 0.022) * SLAB_BINS));
    const b1 = Math.min(SLAB_BINS - 1, Math.ceil((f1 + 0.022) * SLAB_BINS));
    let carvedDelta = 0;
    for (let b = b0; b <= b1; b++) {
      const before = prof[b];
      // Smooth 2-pass shaving or crisp single-stroke slab cut
      const next = Math.min(1, before + 0.58);
      if (next > before) {
        prof[b] = next;
        carvedDelta += (next - before);
      }
    }
    if (carvedDelta > 0) {
      this.updateSlabGeometry(slot);
    }

    // 2. Simultaneously strip the mud-cake alpha mask cleanly across the top carved arch!
    const mc = slot.tube.scrapeMask;
    const g = mc.getContext('2d', { willReadFrequently: true });
    const mw = mc.width, mh = mc.height;
    const y0 = Math.max(0, Math.floor((f0 - 0.024) * mh));
    const y1 = Math.min(mh, Math.ceil((f1 + 0.024) * mh));

    // Top 1/3 arch of the cylinder in u corresponds to centered around hit.uv.x (and full top face ~55% width)
    const cx = hit.uv.x * mw;
    const bandHalfW = mw * 0.24;
    for (const ox of [0, -mw, mw]) {
      const grad = g.createLinearGradient(cx + ox - bandHalfW, 0, cx + ox + bandHalfW, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.18, 'rgba(0,0,0,0.92)');
      grad.addColorStop(0.82, 'rgba(0,0,0,0.92)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.fillRect(cx + ox - bandHalfW, y0, bandHalfW * 2, Math.max(6, y1 - y0));
    }
    slot.scrapeAlphaTex.needsUpdate = true;

    // 3. Recompute tube scrape progress from slabProfile average!
    let sum = 0;
    for (let i = 0; i < SLAB_BINS; i++) sum += prof[i];
    slot.tube.scrapeProgress = Math.min(1, sum / (SLAB_BINS * 0.92));

    // 4. Spawn chunky curled mud + bitumen shavings peeling off the putty knife blade!
    const depth = slot.tube.top + frac * L;
    const seg = getTruthAt(this.dataset, depth);
    const meta = seg ? getFaciesMeta(seg.code, this.dataset.scheme) : { g: 'S' };
    const hardness = (seg && seg.qual === 'IND') || meta.g === 'L' ? 'hard' : meta.g === 'M' ? 'clay' : 'sand';
    const speed = Math.min(2, (performance.now() - this.lastMoveTime) < 40 ? 1.5 : 0.8);
    this.lastMoveTime = performance.now();
    soundEngine.playScrapeGrain(hardness, speed);

    const shaveColor = carvedDelta > 0.05 ? 0x6b5d4c : (meta.g === 'S' ? 0x261c14 : 0x85847e);
    this.spawnParticles(hit.point, shaveColor, carvedDelta > 0.05 ? 6 : 3);

    if (this.cb.onTubeChanged) this.cb.onTubeChanged(slot.tube.index);
  }

  handlePokeClick() {
    if (!this.slots.length) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.slots.map(s => s.nrHitMesh), false);
    if (!hits.length) return;

    const hit = hits[0];
    const slot = this.slots[hit.object.userData.slotIdx];
    if (!slot) return;
    this.selectSlot(slot);

    if (!slot.tube.lidRemoved) {
      if (this.cb.onToast) this.cb.onToast('Open this PVC tube first to knife-test the core!', true);
      return;
    }

    const L = slot.tube.length;
    const frac = Math.max(0, Math.min(1, (hit.point.x + L / 2) / L));
    const depth = +(slot.tube.top + frac * L).toFixed(2);
    this.spawnParticles(hit.point, 0xe8dfd0, 6);
    if (this.cb.onPokeDepth) this.cb.onPokeDepth(depth, slot.tube.index);
  }

  handleContactClick() {
    if (!this.slots.length) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.slots.map(s => s.nrHitMesh), false);
    if (!hits.length) return;

    const hit = hits[0];
    const slot = this.slots[hit.object.userData.slotIdx];
    if (!slot) return;
    this.selectSlot(slot);

    const L = slot.tube.length;
    const frac = Math.max(0, Math.min(1, (hit.point.x + L / 2) / L));
    const depth = +(slot.tube.top + frac * L).toFixed(2);
    soundEngine.playPinPop();
    if (this.cb.onAddContact) this.cb.onAddContact(depth, slot.tube.index);
  }

  selectSlot(slot) {
    if (slot.tube.index !== this.activeTubeIndex) {
      this.setActiveTube(slot.tube.index);
      if (this.cb.onActiveTubeChanged) this.cb.onActiveTubeChanged(slot.tube.index);
    }
  }

  spawnParticles(pos, hexColor, count = 4) {
    const mat = new THREE.MeshStandardMaterial({ color: hexColor, roughness: 0.85 });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(this.chipGeo, mat);
      m.position.copy(pos);
      m.position.y += 0.008;
      m.scale.set(0.7 + Math.random() * 1.3, 0.5 + Math.random() * 0.9, 0.7 + Math.random() * 1.4);
      this.scene.add(m);
      this.particles.push({
        mesh: m,
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 0.32,
          0.16 + Math.random() * 0.28,
          0.08 + (Math.random() - 0.3) * 0.28
        ),
        life: 0.5 + Math.random() * 0.38
      });
    }
  }

  applyHeadTrackedProjection() {
    const forward = new THREE.Vector3().subVectors(this.baseTarget, this.baseCamPos).normalize();
    const worldUp = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(forward, worldUp).normalize();
    const up = new THREE.Vector3().crossVectors(right, forward).normalize();

    const baseDist = this.baseCamPos.distanceTo(this.baseTarget);
    const eyeOffset = new THREE.Vector3()
      .addScaledVector(right, this.headPose.x * baseDist * 0.65)
      .addScaledVector(up, this.headPose.y * baseDist * 0.55)
      .addScaledVector(forward, -this.headPose.z * baseDist * 0.72);

    const eyePos = this.baseCamPos.clone().add(eyeOffset);
    this.camera.position.copy(eyePos);

    const lookPoint = eyePos.clone().add(forward);
    this.camera.up.copy(up);
    this.camera.lookAt(lookPoint);

    const toScreen = new THREE.Vector3().subVectors(this.baseTarget, eyePos);
    const d = Math.max(0.12, toScreen.dot(forward));
    const sx = toScreen.dot(right);
    const sy = toScreen.dot(up);

    const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) * baseDist;
    const halfW = halfH * this.camera.aspect;

    const near = 0.03;
    const far = 25.0;
    const scale = near / d;

    const left = (sx - halfW) * scale;
    const rightP = (sx + halfW) * scale;
    const top = (sy + halfH) * scale;
    const bottom = (sy - halfH) * scale;

    this.camera.projectionMatrix.makePerspective(left, rightP, top, bottom, near, far);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
  }

  animate = () => {
    this.rafId = requestAnimationFrame(this.animate);
    const dt = Math.min(0.05, this.clock.getDelta());

    this.slots.forEach(s => {
      if (s.coreRollGroup) {
        s.coreRollGroup.rotation.x += (s.targetRotX - s.coreRollGroup.rotation.x) * Math.min(1, dt * 10);
      }
      if (s.tube.lidRemoved && s.topLidGroup && s.lidAnim < 1) {
        s.lidAnim = Math.min(1, s.lidAnim + dt * 2.5);
        const ease = 1 - Math.pow(1 - s.lidAnim, 3);
        s.topLidGroup.position.set(0, ease * 0.28, -ease * 0.22);
        s.topLidGroup.rotation.x = -ease * 0.65;
        if (s.pvcTopMesh) s.pvcTopMesh.material.opacity = Math.max(0, 0.96 * (1 - ease));
        if (s.lidAnim >= 1) s.topLidGroup.visible = false;
      }
    });

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        this.particles.splice(i, 1);
      } else {
        p.vel.y -= 1.35 * dt;
        p.mesh.position.addScaledVector(p.vel, dt);
        p.mesh.rotation.x += 7 * dt;
        p.mesh.rotation.z += 6 * dt;
      }
    }

    if (this.headTrackActive) {
      this.applyHeadTrackedProjection();
    } else {
      this.controls.update();
    }

    this.renderer.render(this.scene, this.camera);
  };
}
