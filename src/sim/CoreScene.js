import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  generateTubeTextures,
  generatePvcLabelCanvas,
  generateRulerCanvas
} from './geologyTextures.js';
import { getFaciesMeta, getTruthAt, getKnifePhysicsAt } from './coreRuns.js';
import { soundEngine } from './soundEngine.js';

const CORE_RADIUS = 0.045;
const MUD_RADIUS = 0.0462;
const PVC_RADIUS = 0.0495;
const SEAM_SEGMENTS = 32;
const SLAB_BINS = 120;
const SLAB_TOP_Y = CORE_RADIUS * 0.32; // Carves off top ~1/3, leaving crisp flat 2/3 slab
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
    this.renderer.toneMappingExposure = 1.15;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enableZoom = true;
    this.controls.zoomSpeed = 1.15;
    this.controls.enablePan = true;
    this.controls.panSpeed = 1.1;
    // Pan strictly parallel to the core bench surface (feels rock-solid!)
    this.controls.screenSpacePanning = false;
    this.controls.target.set(0, -0.01, 0.02);
    this.controls.minDistance = 0.14;
    this.controls.maxDistance = 3.6;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.fitTable();

    this.tool = 'cut';
    this.spacePanning = false;
    this.keysDown = new Set();
    this.wetCore = false;
    this.lampBoost = false;
    this.preppedView = false;
    this.loupeEnabled = false;
    this.pointerPx = { x: 0, y: 0, inside: false };
    this.dataset = null;
    this.slots = [];
    this.activeTubeIndex = 0;
    this.textureCache = new Map();

    // Pointer & interaction state
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.isPointerDown = false;
    this.lastCutState = { slotIdx: -1, side: null, idx: -1 };
    this.lastScrapeState = { slotIdx: -1, frac: -1 };
    this.rangeDrag = null; // { startSlotIdx, startDepth, curDepth }
    this.contactDrag = null; // { contactIndex, slotIdx, depth, minDepth, maxDepth }
    this.hoveredContact = null;
    this.lastMoveTime = 0;
    this.knifeRecoil = 0;
    this.knifeStainTimer = 0;

    // Scene groups
    this.rackGroup = new THREE.Group();
    this.scene.add(this.rackGroup);
    this.contactGroup = new THREE.Group();
    this.scene.add(this.contactGroup);
    this.intervalBarMeshes = [];
    this.contactHandleMeshes = [];
    this._currentIntervals = [];

    // Particles (cached materials by hex color to prevent GPU material leaks)
    this.particles = [];
    this.particleMatCache = new Map();
    this.chipGeo = new THREE.BoxGeometry(0.0055, 0.0032, 0.0075);

    // Shared static materials & geometries (avoids creating 192+ materials on every tube-set switch!)
    this.sharedMats = {
      rail: new THREE.MeshStandardMaterial({ color: 0x50555d, roughness: 0.45, metalness: 0.65 }),
      pvcBottom: new THREE.MeshStandardMaterial({ color: 0xd7d4cb, roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide }),
      topCap: new THREE.MeshStandardMaterial({ color: 0x3b6e4c, roughness: 0.5 }),
      baseCap: new THREE.MeshStandardMaterial({ color: 0xa83c2c, roughness: 0.5 }),
      seamUncut: new THREE.MeshStandardMaterial({ color: 0xe05232, emissive: 0x5c190a, roughness: 0.5 }),
      seamCut: new THREE.MeshStandardMaterial({ color: 0x161616, emissive: 0x000000, roughness: 0.6 }),
      invisible: new THREE.MeshBasicMaterial({ visible: false }),
      pinShaft: new THREE.MeshStandardMaterial({ color: 0xf4f1ea, metalness: 0.4, roughness: 0.4 }),
      pinHead: new THREE.MeshStandardMaterial({ color: 0xc15f3c, roughness: 0.3 }),
      pinHeadHover: new THREE.MeshStandardMaterial({ color: 0xffd166, emissive: 0x7a4b00, roughness: 0.25 }),
      ring: new THREE.MeshBasicMaterial({ color: 0xd97757 }),
      ringHover: new THREE.MeshBasicMaterial({ color: 0xffd166 })
    };
    this.sharedGeos = {
      seamBox: new THREE.BoxGeometry(1, 0.0055, 0.0055),
      cap: new THREE.CylinderGeometry(PVC_RADIUS + 0.002, PVC_RADIUS + 0.002, 0.014, 24),
      led: new THREE.BoxGeometry(0.014, 0.012, 0.11),
      ring: new THREE.TorusGeometry(CORE_RADIUS + 0.003, 0.0018, 8, 32),
      pinShaft: new THREE.CylinderGeometry(0.0014, 0.0014, 0.040, 6),
      pinHead: new THREE.SphereGeometry(0.0058, 12, 12),
      contactHit: new THREE.BoxGeometry(0.036, 0.13, 0.16)
    };
    this._sharedMatSet = new Set(Object.values(this.sharedMats));
    this._sharedGeoSet = new Set(Object.values(this.sharedGeos));

    this.setupLighting();
    this.setupBench();
    this.setup3DTools();
    this.setupRangeBracket();
    this.setupEvents();

    this.clock = new THREE.Clock();
    this.animate();
  }

  setupLighting() {
    const hemi = new THREE.HemisphereLight(0xf7f9ff, 0x3b332b, 0.92);
    this.hemiLight = hemi;
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfffaf0, 1.4);
    this.keyLight = key;
    key.position.set(0.35, 2.2, 0.75);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -1.5;
    key.shadow.camera.right = 1.5;
    key.shadow.camera.top = 1.35;
    key.shadow.camera.bottom = -1.35;
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 5.0;
    key.shadow.bias = -0.0005;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0xc8dcf8, 0.6);
    rim.position.set(-0.6, 1.1, -1.3);
    this.scene.add(rim);

    this.inspectLight = new THREE.PointLight(0xffe7c2, 0.55, 0.9, 1.5);
    this.inspectLight.position.set(0, 0.25, 0.14);
    this.scene.add(this.inspectLight);
  }

  setupBench() {
    // Realistic heavy-duty brushed stainless/galvanized core-shack inspection table
    const benchCanvas = document.createElement('canvas');
    benchCanvas.width = 1024; benchCanvas.height = 1024;
    const g = benchCanvas.getContext('2d');

    // Satin brushed steel base gradient
    const bg = g.createLinearGradient(0, 0, 0, 1024);
    bg.addColorStop(0.0, '#2a2d33');
    bg.addColorStop(0.25, '#343840');
    bg.addColorStop(0.5, '#3a3f48');
    bg.addColorStop(0.75, '#33373f');
    bg.addColorStop(1.0, '#272a30');
    g.fillStyle = bg;
    g.fillRect(0, 0, 1024, 1024);

    // Fine directional brushed-metal streaks
    for (let i = 0; i < 1800; i++) {
      g.fillStyle = i % 2 ? 'rgba(255,255,255,0.022)' : 'rgba(0,0,0,0.038)';
      g.fillRect(Math.random() * 1024, Math.random() * 1024, 60 + Math.random() * 240, 1.5);
    }

    // Subtle steel table panel seams & drainage grooves
    g.fillStyle = 'rgba(0,0,0,0.24)';
    for (let y = 128; y < 1024; y += 128) {
      g.fillRect(0, y, 1024, 2);
      g.fillStyle = 'rgba(255,255,255,0.04)';
      g.fillRect(0, y + 2, 1024, 1);
      g.fillStyle = 'rgba(0,0,0,0.24)';
    }
    // Subtle dark rubberized mat border inset
    g.strokeStyle = 'rgba(255,255,255,0.06)';
    g.lineWidth = 4;
    g.strokeRect(20, 20, 984, 984);

    const benchTex = new THREE.CanvasTexture(benchCanvas);
    benchTex.colorSpace = THREE.SRGBColorSpace;
    benchTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 4);

    // Main steel table deck (wide & deep enough for up to 6 parallel core tubes!)
    const deckW = 2.15;
    const deckD = 1.78;
    this.benchGroup = new THREE.Group();
    const bench = new THREE.Mesh(
      new THREE.BoxGeometry(deckW, 0.065, deckD),
      new THREE.MeshStandardMaterial({ map: benchTex, roughness: 0.56, metalness: 0.36 })
    );
    bench.position.set(0, -0.090, 0);
    bench.receiveShadow = true;
    this.benchGroup.add(bench);

    // Powder-coated dark steel perimeter frame & lip rails
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x1d2026, roughness: 0.48, metalness: 0.62 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x5c6370, roughness: 0.38, metalness: 0.72 });
    const fbGeo = new THREE.BoxGeometry(deckW + 0.05, 0.082, 0.032);
    const lrGeo = new THREE.BoxGeometry(0.032, 0.082, deckD + 0.05);
    const frontRim = new THREE.Mesh(fbGeo, frameMat);
    frontRim.position.set(0, -0.088, deckD / 2 + 0.012);
    const backRim = new THREE.Mesh(fbGeo, frameMat);
    backRim.position.set(0, -0.088, -deckD / 2 - 0.012);
    const leftRim = new THREE.Mesh(lrGeo, frameMat);
    leftRim.position.set(-deckW / 2 - 0.012, -0.088, 0);
    const rightRim = new THREE.Mesh(lrGeo, frameMat);
    rightRim.position.set(deckW / 2 + 0.012, -0.088, 0);

    // Brushed aluminum top edge accent strips
    const accentFB = new THREE.BoxGeometry(deckW + 0.052, 0.008, 0.034);
    const frontTrim = new THREE.Mesh(accentFB, trimMat);
    frontTrim.position.set(0, -0.046, deckD / 2 + 0.012);
    const backTrim = new THREE.Mesh(accentFB, trimMat);
    backTrim.position.set(0, -0.046, -deckD / 2 - 0.012);

    // Recessed concrete core-shack floor below the table
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 8),
      new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.96, metalness: 0.02 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -0.22, 0);

    this.benchGroup.add(frontRim, backRim, leftRim, rightRim, frontTrim, backTrim, floor);
    this.scene.add(this.benchGroup);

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

    // 3. Geologist's Pocket Knife (Physical test — tip visibly stains with bitumen/clay!)
    this.knifeMesh = new THREE.Group();
    this.knifeBladeMat = new THREE.MeshStandardMaterial({ color: 0xe2e6eb, metalness: 0.9, roughness: 0.18 });
    const kBlade = new THREE.Mesh(new THREE.ConeGeometry(0.0048, 0.054, 6), this.knifeBladeMat);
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

  setupRangeBracket() {
    this.rangeGroup = new THREE.Group();
    this.rangeGroup.visible = false;
    this.rangeSlotBrackets = [];

    const sleeveMat = new THREE.MeshBasicMaterial({
      color: 0xe67e45,
      transparent: true,
      opacity: 0.24,
      depthWrite: false
    });
    const railMat = new THREE.MeshBasicMaterial({
      color: 0xffb86c,
      transparent: true,
      opacity: 0.92
    });
    const gateMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });
    const rulerTickMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });

    // Pre-allocate 6 reusable slot brackets (supports 1-6 tubes with zero GPU allocation during drag!)
    for (let i = 0; i < 6; i++) {
      const grp = new THREE.Group();
      grp.visible = false;
      const sleeve = new THREE.Mesh(
        new THREE.BoxGeometry(1, CORE_RADIUS * 2.15, CORE_RADIUS * 2.35),
        sleeveMat
      );
      const frontRail = new THREE.Mesh(new THREE.BoxGeometry(1, 0.004, 0.004), railMat);
      frontRail.position.set(0, CORE_RADIUS * 1.08, CORE_RADIUS * 1.16);
      const backRail = new THREE.Mesh(new THREE.BoxGeometry(1, 0.004, 0.004), railMat);
      backRail.position.set(0, CORE_RADIUS * 1.08, -CORE_RADIUS * 1.16);

      const edgeA = new THREE.Mesh(new THREE.BoxGeometry(0.0055, CORE_RADIUS * 2.45, CORE_RADIUS * 2.5), gateMat);
      const edgeB = new THREE.Mesh(new THREE.BoxGeometry(0.0055, CORE_RADIUS * 2.45, CORE_RADIUS * 2.5), gateMat);
      // Ruler alignment pointers extending from the core to the yellow tape measure
      const tickA = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.003, 0.075), rulerTickMat);
      tickA.position.set(0, -0.050, 0.068);
      const tickB = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.003, 0.075), rulerTickMat);
      tickB.position.set(0, -0.050, 0.068);

      grp.add(sleeve, frontRail, backRail, edgeA, edgeB, tickA, tickB);
      this.rangeGroup.add(grp);
      this.rangeSlotBrackets.push({ grp, sleeve, frontRail, backRail, edgeA, edgeB, tickA, tickB });
    }
    this.scene.add(this.rangeGroup);

    // Crisp vertical hover hairline that aligns core + tape measure in Log Range mode
    this.rangeHairline = new THREE.Group();
    this.rangeHairline.visible = false;
    const hairMat = new THREE.MeshBasicMaterial({ color: 0xffd479, transparent: true, opacity: 0.88 });
    const hairCore = new THREE.Mesh(new THREE.BoxGeometry(0.003, CORE_RADIUS * 2.35, CORE_RADIUS * 2.35), hairMat);
    const hairTape = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.003, 0.085), hairMat);
    hairTape.position.set(0, -0.050, 0.062);
    this.rangeHairline.add(hairCore, hairTape);
    this.scene.add(this.rangeHairline);
  }

  showRangeBracket(slotOrDepthA, depthAOrB, maybeDepthB) {
    let dA, dB;
    if (typeof slotOrDepthA === 'object' && slotOrDepthA !== null) {
      dA = depthAOrB;
      dB = maybeDepthB;
    } else {
      dA = slotOrDepthA;
      dB = depthAOrB;
    }
    if (!isFinite(dA) || !isFinite(dB) || !this.slots.length) {
      this.clearRangeBracket();
      return;
    }
    const minD = Math.min(dA, dB);
    const maxD = Math.max(dA, dB);

    let anyVisible = false;
    this.rangeSlotBrackets.forEach((b, i) => {
      const slot = this.slots[i];
      if (!slot) { b.grp.visible = false; return; }
      const tTop = slot.tube.top;
      const tBase = slot.tube.base;
      if (maxD < tTop - 0.001 || minD > tBase + 0.001) {
        b.grp.visible = false;
        return;
      }
      const d0 = Math.max(tTop, minD);
      const d1 = Math.min(tBase, maxD);
      const L = slot.tube.length;
      const x0 = (d0 - tTop) - L / 2;
      const x1 = (d1 - tTop) - L / 2;
      const w = Math.max(0.008, x1 - x0);
      const mid = (x0 + x1) / 2;

      b.grp.visible = true;
      b.grp.position.set(0, 0.004, slot.zRow);
      b.sleeve.scale.set(w, 1, 1);
      b.sleeve.position.set(mid, 0, 0);
      b.frontRail.scale.set(w, 1, 1);
      b.frontRail.position.x = mid;
      b.backRail.scale.set(w, 1, 1);
      b.backRail.position.x = mid;

      const showStart = minD >= tTop - 0.005 && minD <= tBase + 0.005;
      const showEnd = maxD >= tTop - 0.005 && maxD <= tBase + 0.005;
      b.edgeA.visible = showStart;
      b.tickA.visible = showStart;
      b.edgeA.position.set(x0, 0, 0);
      b.tickA.position.x = x0;
      b.edgeB.visible = showEnd;
      b.tickB.visible = showEnd;
      b.edgeB.position.set(x1, 0, 0);
      b.tickB.position.x = x1;
      anyVisible = true;
    });
    this.rangeGroup.visible = anyVisible;
  }

  clearRangeBracket() {
    this.rangeGroup.visible = false;
    if (this.rangeSlotBrackets) {
      this.rangeSlotBrackets.forEach(b => { b.grp.visible = false; });
    }
  }

  setTool(tool) {
    this.tool = tool;
    this.updateControlsMode();
    this.scraperMesh.visible = tool === 'scrape';
    this.sawMesh.visible = tool === 'cut';
    this.knifeMesh.visible = tool === 'poke';
    if (tool === 'orbit' || tool === 'pan' || tool === 'range') {
      this.toolMeshGroup.visible = false;
    }
    if (tool !== 'range') {
      this.clearRangeBracket();
      if (this.rangeHairline) this.rangeHairline.visible = false;
    }
    this.updateCursor();
  }

  updateCursor() {
    if (this.spacePanning || this.tool === 'pan') {
      this.renderer.domElement.style.cursor = this.isPointerDown ? 'grabbing' : 'grab';
      return;
    }
    const cursorMap = {
      orbit: 'grab',
      cut: 'crosshair',
      scrape: 'crosshair',
      poke: 'crosshair',
      range: (this.contactDrag || this.hoveredContact) ? 'ew-resize' : 'crosshair'
    };
    this.renderer.domElement.style.cursor = cursorMap[this.tool] || 'default';
  }

  updateControlsMode() {
    this.controls.enabled = true;
    this.controls.enableZoom = true;

    if (this.spacePanning || this.tool === 'pan') {
      this.controls.mouseButtons = {
        LEFT: THREE.MOUSE.PAN,
        MIDDLE: THREE.MOUSE.ROTATE,
        RIGHT: THREE.MOUSE.ROTATE
      };
    } else if (this.tool === 'orbit') {
      this.controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.PAN
      };
    } else {
      // Tool active on Left-click; Middle-drag pans naturally; Space+Left pans naturally; Wheel always zooms!
      this.controls.mouseButtons = {
        LEFT: null,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.ROTATE
      };
    }
  }

  zoomBy(factor) {
    const dir = this.camera.position.clone().sub(this.controls.target);
    const next = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, dir.length() * factor));
    dir.setLength(next);
    this.camera.position.copy(this.controls.target).add(dir);
    this.controls.update();
  }

  fitTable() {
    const aspect = Math.max(0.75, this.camera.aspect || 1.33);
    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const vHalfTan = Math.tan(vFovRad / 2);
    const hHalfTan = vHalfTan * aspect;
    const count = Math.max(1, this.slots.length || 3);
    // Horizontal fit: full 1.50m tube + end caps + frontmost row perspective offset
    const frontOffset = ((count - 1) / 2) * ROW_SPACING;
    const distH = (0.83 / hHalfTan) + Math.max(0.18, frontOffset * 0.92);
    // Vertical fit: all rows from 1 to 6 tubes cleanly visible with HUD clearance
    const depthSpanHalf = Math.max(0.16, ((count - 1) * ROW_SPACING + 0.24) * 0.56);
    const distV = (depthSpanHalf / vHalfTan) * 1.18;
    const dist = Math.max(count === 1 ? 0.96 : 1.24, distH, distV);
    const yRatio = count >= 5 ? 0.78 : 0.70;
    const zRatio = Math.sqrt(Math.max(0.15, 1 - yRatio * yRatio));
    this.camera.position.set(0, dist * yRatio, dist * zRatio);
    this.controls.target.set(0, -0.01, 0.02);
    this.controls.update();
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

  disposeObject3D(root) {
    root.traverse((obj) => {
      if (obj.geometry && !this._sharedGeoSet.has(obj.geometry)) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          if (this._sharedMatSet.has(m)) return;
          ['map', 'bumpMap', 'roughnessMap', 'alphaMap'].forEach((k) => {
            if (m[k] && !m[k].userData?.cached) m[k].dispose();
          });
          m.dispose();
        });
      }
    });
  }

  makeCachedTextures(pack) {
    const mk = (canvas, isColor = false) => {
      const t = new THREE.CanvasTexture(canvas);
      t.flipY = false;
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.ClampToEdgeWrapping;
      if (isColor) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      t.userData.cached = true;
      return t;
    };
    return {
      geoDiffTex: mk(pack.geoDiff, true),
      geoBumpTex: mk(pack.geoBump, false),
      geoRoughTex: mk(pack.geoRough, false),
      mudDiffTex: mk(pack.mudDiff, true),
      mudBumpTex: mk(pack.mudBump, false)
    };
  }

  prewarmTubes(dataset, tubesList) {
    if (!dataset || !tubesList || !tubesList.length) return;
    if (this._prewarmTimer) clearTimeout(this._prewarmTimer);
    let idx = 0;
    const step = () => {
      if (idx >= tubesList.length) return;
      const t = tubesList[idx++];
      const key = `${dataset.hole.id}_${t.top.toFixed(2)}_${t.base.toFixed(2)}`;
      if (!this.textureCache.has(key)) {
        const pack = generateTubeTextures(dataset, t);
        this.cacheTexturePack(key, this.makeCachedTextures(pack));
      }
      this._prewarmTimer = setTimeout(step, 40);
    };
    this._prewarmTimer = setTimeout(step, 120);
  }

  cacheTexturePack(key, texObj) {
    if (this.textureCache.size >= 24) {
      const oldestKey = this.textureCache.keys().next().value;
      const old = this.textureCache.get(oldestKey);
      if (old) Object.values(old).forEach(t => t?.dispose?.());
      this.textureCache.delete(oldestKey);
    }
    this.textureCache.set(key, texObj);
  }

  loadTubeSet(dataset, tubesSubset, activeTubeIndex) {
    this.dataset = dataset;
    this.activeTubeIndex = activeTubeIndex;
    this.clearRangeBracket();

    while (this.rackGroup.children.length) {
      const obj = this.rackGroup.children.pop();
      this.disposeObject3D(obj);
    }
    this.slots = [];

    const count = tubesSubset.length;
    const zOffsets = [];
    for (let i = 0; i < count; i++) {
      zOffsets.push((i - (count - 1) / 2) * ROW_SPACING);
    }

    tubesSubset.forEach((tube, slotIdx) => {
      const zRow = zOffsets[slotIdx];
      const slot = this.buildTubeSlot(dataset, tube, slotIdx, zRow);
      this.slots.push(slot);
      this.rackGroup.add(slot.group);
    });

    this.setActiveTube(activeTubeIndex);
    this.fitTable();
  }

  buildTubeSlot(dataset, tube, slotIdx, zRow) {
    const group = new THREE.Group();
    group.position.set(0, 0, zRow);

    const L = tube.length;
    const cacheKey = `${dataset.hole.id}_${tube.top.toFixed(2)}_${tube.base.toFixed(2)}`;
    let texObj = this.textureCache.get(cacheKey);
    if (!texObj) {
      texObj = this.makeCachedTextures(generateTubeTextures(dataset, tube));
      this.cacheTexturePack(cacheKey, texObj);
    }

    if (!tube.scrapeMask) {
      const mc = document.createElement('canvas');
      mc.width = 256;
      mc.height = 128;
      const mg = mc.getContext('2d', { willReadFrequently: true });
      mg.fillStyle = tube.scrapeProgress >= 0.99 ? '#000000' : '#ffffff';
      mg.fillRect(0, 0, mc.width, mc.height);
      tube.scrapeMask = mc;
    }
    if (!tube.slabProfile) {
      tube.slabProfile = new Float32Array(SLAB_BINS);
    }

    const { geoDiffTex, geoBumpTex, geoRoughTex, mudDiffTex, mudBumpTex } = texObj;
    const scrapeAlphaTex = new THREE.CanvasTexture(tube.scrapeMask);
    scrapeAlphaTex.flipY = false;
    scrapeAlphaTex.wrapS = THREE.RepeatWrapping;
    scrapeAlphaTex.wrapT = THREE.ClampToEdgeWrapping;

    // Steel V-cradle rails (shared material!)
    for (const zOff of [-0.044, 0.044]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(L + 0.06, 0.022, 0.013), this.sharedMats.rail);
      rail.position.set(0, -0.044, zOff);
      rail.castShadow = true;
      rail.receiveShadow = true;
      group.add(rail);
    }

    // Active row indicator bar
    const activeLedMat = new THREE.MeshStandardMaterial({ color: 0x454950, roughness: 0.4 });
    const ledBar = new THREE.Mesh(this.sharedGeos.led, activeLedMat);
    ledBar.position.set(-L / 2 - 0.036, -0.044, 0);
    group.add(ledBar);

    // High-legibility angled yellow steel tape ruler aligned accurately to [tube.top, tube.base]
    const rulerH = 0.052;
    const rulerCanvas = generateRulerCanvas(tube, L, rulerH);
    const rulerTex = new THREE.CanvasTexture(rulerCanvas);
    rulerTex.colorSpace = THREE.SRGBColorSpace;
    rulerTex.anisotropy = Math.min(16, this.renderer.capabilities.getMaxAnisotropy() || 8);
    const rulerMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(L, rulerH),
      new THREE.MeshStandardMaterial({
        map: rulerTex,
        roughness: 0.74,
        metalness: 0.04,
        emissive: new THREE.Color(0x282209),
        emissiveIntensity: 0.35
      })
    );
    // Gentle 9-degree tilt toward the viewer keeps digits crisp from center to both ends
    rulerMesh.rotation.x = -Math.PI / 2 + 0.16;
    rulerMesh.position.set(0, -0.049, 0.086);
    rulerMesh.receiveShadow = true;
    group.add(rulerMesh);

    // Bottom PVC Half-Liner (shared material!)
    const pvcBottomGeo = new THREE.CylinderGeometry(PVC_RADIUS, PVC_RADIUS, L + 0.012, 32, 1, true, 0, Math.PI);
    const pvcBottom = new THREE.Mesh(pvcBottomGeo, this.sharedMats.pvcBottom);
    pvcBottom.rotation.z = -Math.PI / 2;
    pvcBottom.receiveShadow = true;
    pvcBottom.castShadow = true;
    group.add(pvcBottom);

    // End caps (shared geometry & materials!)
    const topCap = new THREE.Mesh(this.sharedGeos.cap, this.sharedMats.topCap);
    topCap.rotation.z = -Math.PI / 2;
    topCap.position.x = -L / 2 - 0.008;
    const baseCap = new THREE.Mesh(this.sharedGeos.cap, this.sharedMats.baseCap);
    baseCap.rotation.z = -Math.PI / 2;
    baseCap.position.x = L / 2 + 0.008;
    group.add(topCap, baseCap);

    // Carvable 2/3-Slab Core Cylinder Assembly
    const coreRollGroup = new THREE.Group();
    coreRollGroup.rotation.x = tube.rotationAngle || 0;
    group.add(coreRollGroup);

    const geoMat = new THREE.MeshStandardMaterial({
      map: geoDiffTex,
      bumpMap: geoBumpTex,
      bumpScale: 0.0044,
      roughnessMap: geoRoughTex,
      roughness: this.wetCore ? 0.36 : 1.0,
      metalness: this.wetCore ? 0.14 : 0.04,
      color: new THREE.Color(this.wetCore ? 0xd2cec6 : 0xffffff)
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
    const mudMeshes = [];
    const carvableMeshes = [];

    const spans = this.computeSolidSpans(dataset, tube);
    let solidLen = 0;
    for (const [z0, z1] of spans) {
      const segLen = z1 - z0;
      if (segLen < 0.015) continue;
      solidLen += segLen;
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
      mudMesh.visible = !this.preppedView;
      coreRollGroup.add(mudMesh);
      coreHitMeshes.push(mudMesh);
      mudMeshes.push(mudMesh);
      carvableMeshes.push(mudMesh);
    }

    // Compute recovery % and place realistic stamped wooden NR core spacer blocks in no-recovery gaps!
    tube.recoveryPct = Math.max(0, Math.min(100, Math.round((solidLen / Math.max(0.05, L)) * 100)));
    const nrSpans = this.computeNrSpans(dataset, tube);
    for (const [g0, g1] of nrSpans) {
      const gapLen = g1 - g0;
      if (gapLen < 0.03) continue;
      const midX = ((g0 + g1) / 2 - tube.top) - L / 2;
      const blockW = Math.max(0.022, gapLen - 0.008);
      const tex = this.makeSpacerBlockTexture(gapLen);
      const woodMat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.86,
        metalness: 0.02
      });
      const sideMat = new THREE.MeshStandardMaterial({ color: 0xc29e68, roughness: 0.88 });
      const block = new THREE.Mesh(
        new THREE.BoxGeometry(blockW, 0.034, 0.054),
        [sideMat, sideMat, woodMat, sideMat, sideMat, sideMat]
      );
      block.position.set(midX, -0.014, 0);
      block.castShadow = true;
      block.receiveShadow = true;
      group.add(block);
    }

    const fullHitGeo = new THREE.CylinderGeometry(MUD_RADIUS + 0.002, MUD_RADIUS + 0.002, L, 20, 1, true);
    const nrHitMesh = new THREE.Mesh(fullHitGeo, this.sharedMats.invisible);
    nrHitMesh.rotation.z = -Math.PI / 2;
    nrHitMesh.userData.slotIdx = slotIdx;
    group.add(nrHitMesh);

    // Wide, forgiving hit zone covering core + cradle + yellow tape measure for effortless Log Range dragging
    const rangeHitBox = new THREE.Mesh(
      new THREE.BoxGeometry(L + 0.06, 0.14, 0.21),
      this.sharedMats.invisible
    );
    rangeHitBox.position.set(0, 0, 0.015);
    rangeHitBox.userData.slotIdx = slotIdx;
    group.add(rangeHitBox);

    // Top PVC Half-Liner + Cut Seams (skip building top lid completely if already peeled!)
    const topLidGroup = new THREE.Group();
    let pvcTopMesh = null;
    const seamMeshes = { left: [], right: [] };
    const seamHitMeshes = [];

    if (!tube.lidRemoved) {
      const labelCanvas = generatePvcLabelCanvas(dataset.hole.id, tube);
      const labelTex = new THREE.CanvasTexture(labelCanvas);
      labelTex.colorSpace = THREE.SRGBColorSpace;
      labelTex.anisotropy = 4;

      const pvcTopMat = new THREE.MeshStandardMaterial({
        map: labelTex,
        roughness: 0.36,
        metalness: 0.04,
        transparent: true,
        opacity: 0.96,
        side: THREE.DoubleSide
      });
      const pvcTopGeo = new THREE.CylinderGeometry(PVC_RADIUS + 0.0006, PVC_RADIUS + 0.0006, L + 0.008, 32, 1, true, Math.PI, Math.PI);
      const uvAttr = pvcTopGeo.attributes.uv;
      for (let i = 0; i < uvAttr.count; i++) {
        const u = uvAttr.getX(i);
        const v = uvAttr.getY(i);
        uvAttr.setXY(i, v, u);
      }
      pvcTopMesh = new THREE.Mesh(pvcTopGeo, pvcTopMat);
      pvcTopMesh.rotation.z = -Math.PI / 2;
      pvcTopMesh.castShadow = true;
      pvcTopMesh.receiveShadow = true;
      pvcTopMesh.userData.slotIdx = slotIdx;
      topLidGroup.add(pvcTopMesh);

      const segW = L / SEAM_SEGMENTS;
      const buildSeam = (side, zPos) => {
        for (let i = 0; i < SEAM_SEGMENTS; i++) {
          const isCut = (side === 'left' ? tube.cutSegmentsLeft[i] : tube.cutSegmentsRight[i]) === 1;
          const m = new THREE.Mesh(
            this.sharedGeos.seamBox,
            isCut ? this.sharedMats.seamCut : this.sharedMats.seamUncut
          );
          m.scale.set(segW * 0.90, isCut ? 0.5 : 1, isCut ? 0.5 : 1);
          m.position.set(-L / 2 + (i + 0.5) * segW, 0.002, zPos);
          topLidGroup.add(m);
          seamMeshes[side].push(m);
        }
        const hitBox = new THREE.Mesh(
          new THREE.BoxGeometry(L + 0.04, 0.042, 0.044),
          this.sharedMats.invisible
        );
        hitBox.position.set(0, 0.006, zPos);
        hitBox.userData.seamSide = side;
        hitBox.userData.slotIdx = slotIdx;
        topLidGroup.add(hitBox);
        seamHitMeshes.push(hitBox);
      };

      buildSeam('left', PVC_RADIUS + 0.0015);
      buildSeam('right', -(PVC_RADIUS + 0.0015));
      if (this.preppedView) topLidGroup.visible = false;
    } else {
      topLidGroup.visible = false;
    }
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
      mudMeshes,
      carvableMeshes,
      geoMat,
      nrHitMesh,
      rangeHitBox,
      scrapeAlphaTex,
      activeLedMat,
      lidAnim: tube.lidRemoved ? 1 : 0,
      targetRotX: tube.rotationAngle || 0
    };

    this.updateSlabGeometry(slot);
    return slot;
  }

  updateSlabGeometry(slot, forceUpdate = false) {
    const prof = slot.tube.slabProfile;
    if (!prof) return;
    const isPrepped = this.preppedView;
    if (!isPrepped && !forceUpdate) {
      let hasAny = false;
      for (let i = 0; i < prof.length; i++) { if (prof[i] > 0.001) { hasAny = true; break; } }
      if (!hasAny) return;
    }

    for (const mesh of slot.carvableMeshes) {
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      const orig = geom.userData.origPos;
      const v0 = geom.userData.v0;
      const v1 = geom.userData.v1;
      const segLen = geom.userData.segLen;
      const isMud = !!mesh.userData.isCore;
      const cutLimit = -(SLAB_TOP_Y + (isMud ? 0.0008 : 0));

      let changed = forceUpdate;
      for (let i = 0; i < pos.count; i++) {
        const i3 = i * 3;
        const ox = orig[i3], oy = orig[i3 + 1], oz = orig[i3 + 2];
        const localFrac = Math.max(0, Math.min(1, (oy + segLen / 2) / segLen));
        const tubeFrac = v0 + localFrac * (v1 - v0);
        const bin = Math.min(SLAB_BINS - 1, Math.max(0, Math.floor(tubeFrac * SLAB_BINS)));
        const carve = isPrepped ? 1 : prof[bin];

        if (carve > 0.001 && ox < cutLimit) {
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

  setPreppedView(on) {
    this.preppedView = !!on;
    this.slots.forEach(s => {
      if (s.topLidGroup) s.topLidGroup.visible = !this.preppedView && !s.tube.lidRemoved;
      if (s.mudMeshes) s.mudMeshes.forEach(m => { m.visible = !this.preppedView; });
      this.updateSlabGeometry(s, true);
    });
  }

  makeSpacerBlockTexture(gapLen) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 96;
    const g = c.getContext('2d');
    // Warm pine-wood core spacer block grain
    g.fillStyle = '#cfa971';
    g.fillRect(0, 0, c.width, c.height);
    for (let y = 0; y < c.height; y += 3) {
      g.fillStyle = (y % 6 === 0) ? 'rgba(95,62,28,0.14)' : 'rgba(255,238,200,0.10)';
      g.fillRect(0, y, c.width, 2);
    }
    g.strokeStyle = 'rgba(70,45,20,0.45)';
    g.lineWidth = 4;
    g.strokeRect(2, 2, c.width - 4, c.height - 4);

    // Bold black core-shack marker stencil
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

  computeNrSpans(dataset, tube) {
    const step = 0.02;
    const gaps = [];
    let curStart = null;
    for (let z = tube.top; z <= tube.base + 0.001; z += step) {
      const zc = Math.min(tube.base, z);
      const seg = getTruthAt(dataset, zc + 0.005);
      const isNR = seg && seg.code === 'NR';
      if (isNR && curStart === null) curStart = zc;
      if ((!isNR || zc >= tube.base - 0.001) && curStart !== null) {
        const end = !isNR ? zc : tube.base;
        if (end - curStart >= 0.03) gaps.push([curStart, end]);
        curStart = null;
      }
    }
    return gaps;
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
    return spans;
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

  setWetCore(wet) {
    this.wetCore = !!wet;
    this.slots.forEach(s => {
      if (!s.geoMat) return;
      s.geoMat.roughness = this.wetCore ? 0.36 : 1.0;
      s.geoMat.metalness = this.wetCore ? 0.14 : 0.04;
      s.geoMat.color.setHex(this.wetCore ? 0xd2cec6 : 0xffffff);
      s.geoMat.needsUpdate = true;
    });
  }

  setLampBoost(on) {
    this.lampBoost = !!on;
    this.renderer.toneMappingExposure = this.lampBoost ? 1.38 : 1.15;
    if (this.keyLight) this.keyLight.intensity = this.lampBoost ? 1.75 : 1.4;
    if (this.inspectLight) this.inspectLight.intensity = this.lampBoost ? 0.95 : 0.55;
  }

  setLoupe(on) {
    this.loupeEnabled = !!on;
    const wrap = document.getElementById('loupeWrap');
    if (wrap && !this.loupeEnabled) wrap.style.display = 'none';
  }

  renderLoupe() {
    const wrap = document.getElementById('loupeWrap');
    const cv = document.getElementById('loupeCanvas');
    if (!wrap || !cv) return;
    if (!this.loupeEnabled || !this.pointerPx.inside) {
      wrap.style.display = 'none';
      return;
    }
    const dom = this.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const dprX = dom.width / Math.max(1, rect.width);
    const dprY = dom.height / Math.max(1, rect.height);
    const size = 168;
    const zoom = 3.4;
    if (cv.width !== size || cv.height !== size) {
      cv.width = size;
      cv.height = size;
    }
    const g = cv.getContext('2d');
    const srcW = (size / zoom) * dprX;
    const srcH = (size / zoom) * dprY;
    const sx = this.pointerPx.x * dprX - srcW / 2;
    const sy = this.pointerPx.y * dprY - srcH / 2;

    g.clearRect(0, 0, size, size);
    g.save();
    g.beginPath();
    g.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#141518';
    g.fillRect(0, 0, size, size);
    g.imageSmoothingEnabled = true;
    g.drawImage(dom, sx, sy, srcW, srcH, 0, 0, size, size);

    // Subtle geological reticle crosshair + 3.4x stamp
    g.strokeStyle = 'rgba(255, 212, 121, 0.55)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(size / 2 - 14, size / 2); g.lineTo(size / 2 - 4, size / 2);
    g.moveTo(size / 2 + 4, size / 2); g.lineTo(size / 2 + 14, size / 2);
    g.moveTo(size / 2, size / 2 - 14); g.lineTo(size / 2, size / 2 - 4);
    g.moveTo(size / 2, size / 2 + 4); g.lineTo(size / 2, size / 2 + 14);
    g.stroke();

    // Subtle glass reflection highlight
    const grad = g.createRadialGradient(size * 0.34, size * 0.28, 6, size / 2, size / 2, size * 0.52);
    grad.addColorStop(0, 'rgba(255,255,255,0.14)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.22)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    g.restore();

    // Position cleanly centered over the cursor (clamped inside stage)
    const lx = Math.max(size / 2 + 8, Math.min(rect.width - size / 2 - 8, this.pointerPx.x));
    const ly = Math.max(size / 2 + 8, Math.min(rect.height - size / 2 - 8, this.pointerPx.y));
    wrap.style.left = `${lx}px`;
    wrap.style.top = `${ly}px`;
    wrap.style.display = 'block';
  }

  rollCore(deltaRad = Math.PI / 2) {
    const s = this.getActiveSlot();
    if (!s) return;
    s.targetRotX += deltaRad;
    s.tube.rotationAngle = s.targetRotX;
  }

  makeIntervalBarTexture(label, bgHex, isSelected) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 48;
    const g = c.getContext('2d');
    g.fillStyle = bgHex || '#cccccc';
    g.fillRect(0, 0, c.width, c.height);

    // Subtle top highlight / selection border
    g.fillStyle = isSelected ? 'rgba(255,220,130,0.45)' : 'rgba(255,255,255,0.16)';
    g.fillRect(0, 0, c.width, 6);
    g.fillStyle = 'rgba(0,0,0,0.22)';
    g.fillRect(0, c.height - 5, c.width, 5);

    if (label) {
      // Pick dark or light ink based on background luminance
      const hex = (bgHex || '#cccccc').replace('#', '');
      const r = parseInt(hex.slice(0, 2), 16) || 180;
      const gr = parseInt(hex.slice(2, 4), 16) || 180;
      const b = parseInt(hex.slice(4, 6), 16) || 180;
      const lum = 0.299 * r + 0.587 * gr + 0.114 * b;
      g.fillStyle = lum > 142 ? '#1a1917' : '#ffffff';
      g.font = 'bold 26px "JetBrains Mono", monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(label, c.width / 2, c.height / 2 + 1);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  renderContacts(intervals, selectedIndex) {
    while (this.contactGroup.children.length) {
      const c = this.contactGroup.children.pop();
      this.disposeObject3D(c);
    }
    this.intervalBarMeshes = [];
    this.contactHandleMeshes = [];
    this.hoveredContact = null;
    this._currentIntervals = intervals || [];
    if (!this.slots.length || !intervals) return;

    this.slots.forEach(slot => {
      const tube = slot.tube;
      const L = tube.length;
      const zRow = slot.zRow;

      intervals.forEach((iv, idx) => {
        // Draggable contact boundary pin (between iv and intervals[idx + 1])
        if (idx < intervals.length - 1 && iv.base > tube.top + 0.01 && iv.base < tube.base - 0.01) {
          const x = (iv.base - tube.top) - L / 2;
          const pinGroup = new THREE.Group();
          pinGroup.position.set(x, 0, zRow);

          const ring = new THREE.Mesh(this.sharedGeos.ring, this.sharedMats.ring);
          ring.rotation.y = Math.PI / 2;
          pinGroup.add(ring);

          const pin = new THREE.Mesh(this.sharedGeos.pinShaft, this.sharedMats.pinShaft);
          pin.position.set(0, CORE_RADIUS + 0.019, 0);
          const head = new THREE.Mesh(this.sharedGeos.pinHead, this.sharedMats.pinHead);
          head.position.set(0, CORE_RADIUS + 0.041, 0);
          pinGroup.add(pin, head);

          const hit = new THREE.Mesh(this.sharedGeos.contactHit, this.sharedMats.invisible);
          hit.position.set(0, 0.015, 0);
          hit.userData = {
            contactIndex: idx,
            slotIdx: slot.slotIdx,
            pinGroup,
            ring,
            head
          };
          pinGroup.add(hit);
          this.contactGroup.add(pinGroup);
          this.contactHandleMeshes.push(hit);
        }

        // Clickable color-coded interval ribbon along back edge of each tube cradle
        const a = Math.max(tube.top, iv.top);
        const b = Math.min(tube.base, iv.base);
        if (b - a > 0.005) {
          const meta = getFaciesMeta(iv.code, this.dataset.scheme);
          const w = b - a;
          const x = ((a + b) / 2 - tube.top) - L / 2;
          const isSel = idx === selectedIndex;
          const isLogged = iv.code && iv.code !== 'UNLOGGED';
          const barW = Math.max(0.008, w - 0.003);
          const barD = isSel ? 0.032 : 0.025;
          const barH = isSel ? 0.011 : 0.007;

          let mat;
          if (isLogged && w >= 0.07) {
            const tag = `${meta.s}${iv.qual || ''}`;
            const tex = this.makeIntervalBarTexture(tag, meta.col || '#ccc', isSel);
            mat = new THREE.MeshStandardMaterial({
              map: tex,
              emissive: isSel ? new THREE.Color(0x3a1c0e) : new THREE.Color(0x000000),
              roughness: 0.48
            });
          } else {
            mat = new THREE.MeshStandardMaterial({
              color: new THREE.Color(meta.col || '#ccc'),
              emissive: isSel ? new THREE.Color(0x4a2414) : new THREE.Color(0x000000),
              roughness: 0.55
            });
          }

          const bar = new THREE.Mesh(new THREE.BoxGeometry(barW, barH, barD), mat);
          bar.position.set(x, -0.047, zRow - 0.072);
          bar.userData.intervalIndex = idx;
          bar.userData.slotIdx = slot.slotIdx;
          this.contactGroup.add(bar);
          this.intervalBarMeshes.push(bar);
        }
      });
    });
  }

  setupEvents() {
    const dom = this.renderer.domElement;

    const updatePointer = (e) => {
      const rect = dom.getBoundingClientRect();
      this.pointerPx.x = e.clientX - rect.left;
      this.pointerPx.y = e.clientY - rect.top;
      this.pointerPx.inside = true;
      this.pointer.x = (this.pointerPx.x / rect.width) * 2 - 1;
      this.pointer.y = -(this.pointerPx.y / rect.height) * 2 + 1;
    };
    dom.addEventListener('pointerleave', () => {
      this.pointerPx.inside = false;
      const wrap = document.getElementById('loupeWrap');
      if (wrap) wrap.style.display = 'none';
    });

    dom.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      updatePointer(e);
      this.isPointerDown = true;
      this.updateCursor();
      if (this.spacePanning || this.tool === 'pan' || this.tool === 'orbit') return;

      this.lastCutState = { slotIdx: -1, side: null, idx: -1 };
      this.lastScrapeState = { slotIdx: -1, frac: -1 };

      // Log Range: 1) drag contact pin, 2) click interval bar, or 3) click-and-drag new range
      if (this.tool === 'range') {
        this.raycaster.setFromCamera(this.pointer, this.camera);
        if (this.contactHandleMeshes.length) {
          const cHit = this.raycaster.intersectObjects(this.contactHandleMeshes, false);
          if (cHit.length) {
            this.startContactDrag(cHit[0].object, e);
            return;
          }
        }
        const barHit = this.raycaster.intersectObjects(this.intervalBarMeshes, false);
        if (barHit.length && this.cb.onSelectInterval) {
          this.cb.onSelectInterval(barHit[0].object.userData.intervalIndex, e.clientX, e.clientY);
          return;
        }
        this.handleRangeDown(e);
        return;
      }

      if (this.tool === 'cut') this.handleCutDrag();
      else if (this.tool === 'scrape') this.handleScrapeDrag();
      else if (this.tool === 'poke') this.handlePokeClick();
    });

    dom.addEventListener('dblclick', (e) => {
      if (this.tool !== 'range') return;
      updatePointer(e);
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const barHit = this.raycaster.intersectObjects(this.intervalBarMeshes, false);
      if (barHit.length && this.cb.onEditInterval) {
        this.cb.onEditInterval(barHit[0].object.userData.intervalIndex, e.clientX, e.clientY);
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (this.contactDrag) {
        this.handleContactDragUp(e);
      }
      if (this.rangeDrag) {
        this.handleRangeUp(e);
      }
      this.isPointerDown = false;
      this.lastCutState = { slotIdx: -1, side: null, idx: -1 };
      this.lastScrapeState = { slotIdx: -1, frac: -1 };
      this.updateCursor();
    });

    dom.addEventListener('pointermove', (e) => {
      updatePointer(e);
      if (this.contactDrag && this.isPointerDown && !this.spacePanning) {
        this.handleContactDragMove(e);
        return;
      }
      if (this.tool === 'range' && this.rangeDrag && this.isPointerDown && !this.spacePanning) {
        this.handleRangeMove(e);
        return;
      }
      this.handleHover();
      if (!this.isPointerDown || this.spacePanning) return;
      if (this.tool === 'cut') this.handleCutDrag();
      else if (this.tool === 'scrape') this.handleScrapeDrag();
    });

    // Spacebar hold = instant Pan in ANY tool! WASD / Arrows = smooth glide pan!
    window.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space' && !this.spacePanning) {
        e.preventDefault();
        this.spacePanning = true;
        this.updateControlsMode();
        this.updateCursor();
      }
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        this.keysDown.add(e.code);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spacePanning = false;
        this.updateControlsMode();
        this.updateCursor();
      }
      this.keysDown.delete(e.code);
    });

    this.resizeObs = new ResizeObserver(() => {
      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 600;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    });
    this.resizeObs.observe(this.container);
  }

  snapDepth(z, fine = false) {
    const step = fine ? 0.01 : 0.05;
    return +(Math.round(z / step) * step).toFixed(2);
  }

  projectBenchPoint() {
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const pt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, pt)) return null;
    return pt;
  }

  findClosestSlot(zCoord, maxDist = 0.145) {
    let best = null;
    let bestDist = maxDist;
    for (const s of this.slots) {
      const d = Math.abs(zCoord - s.zRow);
      if (d < bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  }

  setHoveredContact(handle) {
    if (this.hoveredContact === handle) return;
    if (this.hoveredContact) {
      const prev = this.hoveredContact.userData;
      if (prev.ring) prev.ring.material = this.sharedMats.ring;
      if (prev.head) {
        prev.head.material = this.sharedMats.pinHead;
        prev.head.scale.set(1, 1, 1);
      }
    }
    this.hoveredContact = handle;
    if (handle) {
      const cur = handle.userData;
      if (cur.ring) cur.ring.material = this.sharedMats.ringHover;
      if (cur.head) {
        cur.head.material = this.sharedMats.pinHeadHover;
        cur.head.scale.set(1.32, 1.32, 1.32);
      }
    }
    this.updateCursor();
  }

  startContactDrag(handle, e) {
    const { contactIndex, slotIdx, pinGroup } = handle.userData;
    const slot = this.slots[slotIdx];
    const iv = this._currentIntervals[contactIndex];
    const nextIv = this._currentIntervals[contactIndex + 1];
    if (!slot || !iv || !nextIv) return;

    this.selectSlot(slot);
    this.setHoveredContact(handle);
    if (this.rangeHairline) this.rangeHairline.visible = false;

    const minDepth = Math.max(slot.tube.top + 0.02, iv.top + 0.05);
    const maxDepth = Math.min(slot.tube.base - 0.02, nextIv.base - 0.05);
    this.contactDrag = {
      contactIndex,
      slotIdx,
      pinGroup,
      depth: iv.base,
      minDepth,
      maxDepth
    };
    this.updateCursor();
    if (this.cb.onContactDrag) {
      this.cb.onContactDrag(contactIndex, iv.base, e.clientX, e.clientY);
    }
  }

  handleContactDragMove(e) {
    const cd = this.contactDrag;
    const slot = this.slots[cd.slotIdx];
    if (!slot) return;
    const pt = this.projectBenchPoint();
    if (!pt) return;

    const L = slot.tube.length;
    const frac = Math.max(0, Math.min(1, (pt.x + L / 2) / L));
    const raw = this.snapDepth(slot.tube.top + frac * L, e.shiftKey);
    const d = +Math.max(cd.minDepth, Math.min(cd.maxDepth, raw)).toFixed(2);
    if (d !== cd.depth) {
      cd.depth = d;
      const x = (d - slot.tube.top) - L / 2;
      if (cd.pinGroup) cd.pinGroup.position.x = x;
    }
    if (this.cb.onContactDrag) {
      this.cb.onContactDrag(cd.contactIndex, cd.depth, e.clientX, e.clientY);
    }
  }

  handleContactDragUp() {
    const cd = this.contactDrag;
    this.contactDrag = null;
    if (!cd) return;
    soundEngine.playPinPop();
    if (this.cb.onContactDragEnd) {
      this.cb.onContactDragEnd(cd.contactIndex, cd.depth);
    }
  }

  handleRangeDown(e) {
    if (!this.slots.length) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    let slot = null;
    let hitX = 0;

    // 1. Generous hit box covering core + cradle + yellow tape measure
    const hits = this.raycaster.intersectObjects(this.slots.map(s => s.rangeHitBox), false);
    if (hits.length) {
      slot = this.slots[hits[0].object.userData.slotIdx];
      hitX = hits[0].point.x;
    } else {
      // 2. Fallback: project onto bench plane and pick nearest tube row if within bench bounds
      const pt = this.projectBenchPoint();
      if (pt) {
        const near = this.findClosestSlot(pt.z, 0.14);
        if (near && Math.abs(pt.x) <= near.tube.length / 2 + 0.08) {
          slot = near;
          hitX = pt.x;
        }
      }
    }
    if (!slot) return;

    this.selectSlot(slot);
    if (this.rangeHairline) this.rangeHairline.visible = false;

    const L = slot.tube.length;
    const frac = Math.max(0, Math.min(1, (hitX + L / 2) / L));
    const d = this.snapDepth(slot.tube.top + frac * L, e.shiftKey);
    this.rangeDrag = { startSlotIdx: slot.slotIdx, startDepth: d, curDepth: d };
    this.showRangeBracket(d, d);
    if (this.cb.onRangePreview) this.cb.onRangePreview(d, d, e.clientX, e.clientY);
  }

  handleRangeMove(e) {
    if (!this.rangeDrag || !this.slots.length) return;
    const pt = this.projectBenchPoint();
    if (!pt) return;

    // Allow seamless cross-tube dragging across any visible tube in the 3-tube set!
    const slot = this.findClosestSlot(pt.z, 10) || this.slots[this.rangeDrag.startSlotIdx];
    if (!slot) return;

    const L = slot.tube.length;
    const frac = Math.max(0, Math.min(1, (pt.x + L / 2) / L));
    const d = this.snapDepth(slot.tube.top + frac * L, e.shiftKey);
    this.rangeDrag.curDepth = d;
    this.showRangeBracket(this.rangeDrag.startDepth, d);
    if (this.cb.onRangePreview) {
      this.cb.onRangePreview(
        Math.min(this.rangeDrag.startDepth, d),
        Math.max(this.rangeDrag.startDepth, d),
        e.clientX,
        e.clientY
      );
    }
  }

  handleRangeUp(e) {
    const drag = this.rangeDrag;
    this.rangeDrag = null;
    if (!drag) return;
    const top = Math.min(drag.startDepth, drag.curDepth);
    const base = Math.max(drag.startDepth, drag.curDepth);
    if (base - top >= 0.04) {
      soundEngine.playPinPop();
      if (this.cb.onRangeSelected) {
        this.cb.onRangeSelected(top, base, e.clientX, e.clientY);
      }
    } else {
      // Single click on a tube in Log Range mode -> select existing interval at that depth!
      this.clearRangeBracket();
      if (this.cb.onClickDepthInRange) {
        this.cb.onClickDepthInRange(top, e.clientX, e.clientY);
      }
    }
  }

  handleHover() {
    if (!this.slots.length) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    // Highlight draggable contact pin when hovering in Log Range mode
    if (this.tool === 'range' && !this.spacePanning && this.contactHandleMeshes.length) {
      const cHit = this.raycaster.intersectObjects(this.contactHandleMeshes, false);
      if (cHit.length) {
        this.setHoveredContact(cHit[0].object);
        if (this.rangeHairline) this.rangeHairline.visible = false;
        this.depthCursor.visible = false;
        const iv = this._currentIntervals[cHit[0].object.userData.contactIndex];
        if (iv && this.cb.onHoverDepth) this.cb.onHoverDepth(iv.base, this.slots[cHit[0].object.userData.slotIdx]?.tube.index);
        return;
      }
    }
    this.setHoveredContact(null);

    const targets = [];
    this.slots.forEach(s => {
      if (!s.tube.lidRemoved && this.tool === 'cut') {
        targets.push(...s.seamHitMeshes);
        if (s.pvcTopMesh) targets.push(s.pvcTopMesh);
      } else if (this.tool === 'range') {
        targets.push(s.rangeHitBox);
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

      if (this.tool === 'range' && !this.spacePanning) {
        const snapped = this.snapDepth(depth, false);
        const sx = (snapped - slot.tube.top) - L / 2;
        this.rangeHairline.visible = true;
        this.rangeHairline.position.set(sx, 0.004, slot.zRow);
        this.depthCursor.visible = false;
      } else {
        if (this.rangeHairline) this.rangeHairline.visible = false;
        this.depthCursor.visible = true;
        this.depthCursor.position.set(pt.x, 0, slot.zRow);
      }
      this.inspectLight.position.set(pt.x, 0.24, slot.zRow + 0.14);

      if (!this.spacePanning && (this.tool === 'cut' || this.tool === 'scrape' || this.tool === 'poke')) {
        this.toolMeshGroup.visible = true;
        this.toolMeshGroup.position.copy(pt);
        if (this.tool === 'scrape') {
          this.toolMeshGroup.position.y = Math.max(SLAB_TOP_Y, pt.y);
          this.toolMeshGroup.rotation.set(this.isPointerDown ? 0.34 : 0.08, 0, this.isPointerDown ? -0.18 : 0);
        } else if (this.tool === 'cut') {
          this.toolMeshGroup.rotation.set(0, 0, this.isPointerDown ? -0.16 : 0);
        } else if (this.tool === 'poke') {
          this.toolMeshGroup.position.y += this.knifeRecoil;
          this.toolMeshGroup.rotation.set(0, 0, 0);
        }
      } else {
        this.toolMeshGroup.visible = false;
      }

      if (this.cb.onHoverDepth) this.cb.onHoverDepth(depth, slot.tube.index);
    } else {
      this.depthCursor.visible = false;
      if (this.rangeHairline) this.rangeHairline.visible = false;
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
      const readyTops = this.slots
        .filter(s => !s.tube.lidRemoved && s.pvcTopMesh && s.tube.cutLeft >= 0.85 && s.tube.cutRight >= 0.85)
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
    const segW = L / SEAM_SEGMENTS;
    for (let i = Math.max(0, start - 1); i <= Math.min(SEAM_SEGMENTS - 1, end + 1); i++) {
      if (arr[i] === 0) {
        arr[i] = 1;
        newlyCut++;
        const mesh = slot.seamMeshes[side][i];
        if (mesh) {
          mesh.material = this.sharedMats.seamCut;
          mesh.scale.set(segW * 0.90, 0.5, 0.5);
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
      // Automatically peel top PVC half-shell as soon as both seams are sliced!
      if (!slot.tube.lidRemoved && slot.tube.cutLeft >= 0.85 && slot.tube.cutRight >= 0.85) {
        this.peelLid(slot);
      } else if (this.cb.onTubeChanged) {
        this.cb.onTubeChanged(slot.tube.index);
      }
    }
  }

  handleScrapeDrag() {
    if (!this.slots.length) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    const openMeshes = this.slots.filter(s => s.tube.lidRemoved).flatMap(s => s.coreHitMeshes);
    const hits = this.raycaster.intersectObjects(openMeshes, false);

    if (!hits.length) {
      const closedTops = this.slots.filter(s => !s.tube.lidRemoved && s.pvcTopMesh).map(s => s.pvcTopMesh);
      if (this.raycaster.intersectObjects(closedTops, false).length && this.cb.onToast) {
        this.cb.onToast('Cut both PVC seams and peel the lid off this tube first.', true);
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

    // Carve top ~1/3 off into flat 2/3 geological slab face
    const prof = slot.tube.slabProfile;
    const b0 = Math.max(0, Math.floor((f0 - 0.022) * SLAB_BINS));
    const b1 = Math.min(SLAB_BINS - 1, Math.ceil((f1 + 0.022) * SLAB_BINS));
    let carvedDelta = 0;
    for (let b = b0; b <= b1; b++) {
      const before = prof[b];
      const next = Math.min(1, before + 0.58);
      if (next > before) {
        prof[b] = next;
        carvedDelta += (next - before);
      }
    }
    if (carvedDelta > 0) this.updateSlabGeometry(slot);

    const mc = slot.tube.scrapeMask;
    const g = mc.getContext('2d', { willReadFrequently: true });
    const mw = mc.width, mh = mc.height;
    const y0 = Math.max(0, Math.floor((f0 - 0.024) * mh));
    const y1 = Math.min(mh, Math.ceil((f1 + 0.024) * mh));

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

    let sum = 0;
    for (let i = 0; i < SLAB_BINS; i++) sum += prof[i];
    slot.tube.scrapeProgress = Math.min(1, sum / (SLAB_BINS * 0.92));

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

    if (!slot.tube.lidRemoved && !this.preppedView) {
      soundEngine.playPoke('hollow');
      return;
    }

    const L = slot.tube.length;
    const frac = Math.max(0, Math.min(1, (hit.point.x + L / 2) / L));
    const depth = +(slot.tube.top + frac * L).toFixed(2);
    const phys = getKnifePhysicsAt(this.dataset, depth);
    soundEngine.playPoke(phys.sound);
    this.spawnParticles(hit.point, phys.particleColor, phys.particleCount);
    this.knifeRecoil = phys.recoil;
    if (phys.bladeStain !== null) {
      this.knifeBladeMat.color.setHex(phys.bladeStain);
      this.knifeStainTimer = 1.6;
    } else {
      this.knifeBladeMat.color.setHex(0xe2e6eb);
      this.knifeStainTimer = 0;
    }
    if (this.cb.onKnifeHit) this.cb.onKnifeHit(depth, slot.tube.index);
  }

  selectSlot(slot) {
    if (slot.tube.index !== this.activeTubeIndex) {
      this.setActiveTube(slot.tube.index);
      if (this.cb.onActiveTubeChanged) this.cb.onActiveTubeChanged(slot.tube.index);
    }
  }

  getSlotIndexForDepth(depth) {
    if (!isFinite(depth)) return -1;
    return this.slots.findIndex(s => depth >= s.tube.top - 0.01 && depth <= s.tube.base + 0.01);
  }

  setExternalHoverDepth(depth) {
    if (depth === null || !isFinite(depth)) {
      this.depthCursor.visible = false;
      if (this.rangeHairline) this.rangeHairline.visible = false;
      return;
    }
    const slot = this.slots.find(s => depth >= s.tube.top - 0.01 && depth <= s.tube.base + 0.01);
    if (!slot) {
      this.depthCursor.visible = false;
      if (this.rangeHairline) this.rangeHairline.visible = false;
      return;
    }
    const L = slot.tube.length;
    const x = Math.max(-L / 2, Math.min(L / 2, (depth - slot.tube.top) - L / 2));
    if (this.rangeHairline) {
      this.rangeHairline.visible = true;
      this.rangeHairline.position.set(x, 0.004, slot.zRow);
    }
    this.depthCursor.visible = true;
    this.depthCursor.position.set(x, 0, slot.zRow);
    this.inspectLight.position.set(x, 0.24, slot.zRow + 0.14);
  }

  spawnParticles(pos, hexColor, count = 4) {
    let mat = this.particleMatCache.get(hexColor);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({ color: hexColor, roughness: 0.85 });
      this.particleMatCache.set(hexColor, mat);
    }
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

  applyKeyboardPan(dt) {
    if (!this.keysDown.size) return;
    let dx = 0, dz = 0;
    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) dx -= 1;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) dx += 1;
    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) dz -= 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) dz += 1;
    if (!dx && !dz) return;

    const dist = this.camera.position.distanceTo(this.controls.target);
    const speed = Math.max(0.28, dist * 0.75) * dt;
    const shift = new THREE.Vector3(dx * speed, 0, dz * speed);
    this.camera.position.add(shift);
    this.controls.target.add(shift);
  }

  animate = () => {
    this.rafId = requestAnimationFrame(this.animate);
    const dt = Math.min(0.05, this.clock.getDelta());

    this.applyKeyboardPan(dt);

    if (this.knifeRecoil > 0.0005) {
      this.knifeRecoil = Math.max(0, this.knifeRecoil - dt * 0.08);
    }
    if (this.knifeStainTimer > 0) {
      this.knifeStainTimer -= dt;
      if (this.knifeStainTimer <= 0) this.knifeBladeMat.color.setHex(0xe2e6eb);
    }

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

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    if (this.loupeEnabled) this.renderLoupe();
  };
}
