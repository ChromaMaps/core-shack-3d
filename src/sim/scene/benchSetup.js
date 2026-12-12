import * as THREE from 'three';

/**
 * Builds the heavy-duty brushed stainless/galvanized core-shack inspection table
 * with perimeter steel rails, aluminum lip trim, and recessed floor.
 */
export function createBenchGroup(maxAnisotropy = 8) {
  const benchCanvas = document.createElement('canvas');
  benchCanvas.width = 1024;
  benchCanvas.height = 1024;
  const g = benchCanvas.getContext('2d');

  const bg = g.createLinearGradient(0, 0, 0, 1024);
  bg.addColorStop(0.0, '#2a2d33');
  bg.addColorStop(0.25, '#343840');
  bg.addColorStop(0.5, '#3a3f48');
  bg.addColorStop(0.75, '#33373f');
  bg.addColorStop(1.0, '#272a30');
  g.fillStyle = bg;
  g.fillRect(0, 0, 1024, 1024);

  for (let i = 0; i < 1800; i++) {
    g.fillStyle = i % 2 ? 'rgba(255,255,255,0.022)' : 'rgba(0,0,0,0.038)';
    g.fillRect(Math.random() * 1024, Math.random() * 1024, 60 + Math.random() * 240, 1.5);
  }

  g.fillStyle = 'rgba(0,0,0,0.24)';
  for (let y = 128; y < 1024; y += 128) {
    g.fillRect(0, y, 1024, 2);
    g.fillStyle = 'rgba(255,255,255,0.04)';
    g.fillRect(0, y + 2, 1024, 1);
    g.fillStyle = 'rgba(0,0,0,0.24)';
  }
  g.strokeStyle = 'rgba(255,255,255,0.06)';
  g.lineWidth = 4;
  g.strokeRect(20, 20, 984, 984);

  const benchTex = new THREE.CanvasTexture(benchCanvas);
  benchTex.colorSpace = THREE.SRGBColorSpace;
  benchTex.anisotropy = Math.min(8, maxAnisotropy || 4);

  const deckW = 2.15;
  const deckD = 1.78;
  const group = new THREE.Group();

  const bench = new THREE.Mesh(
    new THREE.BoxGeometry(deckW, 0.065, deckD),
    new THREE.MeshStandardMaterial({ map: benchTex, roughness: 0.56, metalness: 0.36 })
  );
  bench.position.set(0, -0.090, 0);
  bench.receiveShadow = true;
  group.add(bench);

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

  const accentFB = new THREE.BoxGeometry(deckW + 0.052, 0.008, 0.034);
  const frontTrim = new THREE.Mesh(accentFB, trimMat);
  frontTrim.position.set(0, -0.046, deckD / 2 + 0.012);
  const backTrim = new THREE.Mesh(accentFB, trimMat);
  backTrim.position.set(0, -0.046, -deckD / 2 - 0.012);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 8),
    new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.96, metalness: 0.02 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.22, 0);

  group.add(frontRim, backRim, leftRim, rightRim, frontTrim, backTrim, floor);
  return group;
}

/**
 * Builds the 3D Scraper, PVC Saw, and Geologist's Pocket Knife meshes.
 */
export function create3DTools() {
  const toolMeshGroup = new THREE.Group();
  toolMeshGroup.visible = false;

  // 1. Wide Putty Knife / Core Slabbing Scraper
  const scraperMesh = new THREE.Group();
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
  scraperMesh.add(blade, edgeGlow, handle);
  toolMeshGroup.add(scraperMesh);

  // 2. PVC Liner Saw
  const sawMesh = new THREE.Group();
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
  sawMesh.add(sawDisc, sawBody);
  toolMeshGroup.add(sawMesh);

  // 3. Geologist's Pocket Knife
  const knifeMesh = new THREE.Group();
  const knifeBladeMat = new THREE.MeshStandardMaterial({ color: 0xe2e6eb, metalness: 0.9, roughness: 0.18 });
  const kBlade = new THREE.Mesh(new THREE.ConeGeometry(0.0048, 0.054, 6), knifeBladeMat);
  kBlade.rotation.x = Math.PI;
  kBlade.position.set(0, 0.027, 0);
  const kHandle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0085, 0.0095, 0.068, 12),
    new THREE.MeshStandardMaterial({ color: 0x2d333b, roughness: 0.6 })
  );
  kHandle.position.set(0, 0.085, 0);
  knifeMesh.add(kBlade, kHandle);
  toolMeshGroup.add(knifeMesh);

  return { toolMeshGroup, scraperMesh, sawMesh, knifeMesh, knifeBladeMat };
}

/**
 * Builds 6 reusable Log Range caliper brackets + alignment hairline (zero GPU allocation during drag).
 */
export function createRangeBrackets(coreRadius) {
  const rangeGroup = new THREE.Group();
  rangeGroup.visible = false;
  const rangeSlotBrackets = [];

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

  for (let i = 0; i < 6; i++) {
    const grp = new THREE.Group();
    grp.visible = false;
    const sleeve = new THREE.Mesh(
      new THREE.BoxGeometry(1, coreRadius * 2.15, coreRadius * 2.35),
      sleeveMat
    );
    const frontRail = new THREE.Mesh(new THREE.BoxGeometry(1, 0.004, 0.004), railMat);
    frontRail.position.set(0, coreRadius * 1.08, coreRadius * 1.16);
    const backRail = new THREE.Mesh(new THREE.BoxGeometry(1, 0.004, 0.004), railMat);
    backRail.position.set(0, coreRadius * 1.08, -coreRadius * 1.16);

    const edgeA = new THREE.Mesh(new THREE.BoxGeometry(0.0055, coreRadius * 2.45, coreRadius * 2.5), gateMat);
    const edgeB = new THREE.Mesh(new THREE.BoxGeometry(0.0055, coreRadius * 2.45, coreRadius * 2.5), gateMat);
    const tickA = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.003, 0.075), rulerTickMat);
    tickA.position.set(0, -0.050, 0.068);
    const tickB = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.003, 0.075), rulerTickMat);
    tickB.position.set(0, -0.050, 0.068);

    grp.add(sleeve, frontRail, backRail, edgeA, edgeB, tickA, tickB);
    rangeGroup.add(grp);
    rangeSlotBrackets.push({ grp, sleeve, frontRail, backRail, edgeA, edgeB, tickA, tickB });
  }

  const rangeHairline = new THREE.Group();
  rangeHairline.visible = false;
  const hairMat = new THREE.MeshBasicMaterial({ color: 0xffd479, transparent: true, opacity: 0.88 });
  const hairCore = new THREE.Mesh(new THREE.BoxGeometry(0.003, coreRadius * 2.35, coreRadius * 2.35), hairMat);
  const hairTape = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.003, 0.085), hairMat);
  hairTape.position.set(0, -0.050, 0.062);
  rangeHairline.add(hairCore, hairTape);

  return { rangeGroup, rangeSlotBrackets, rangeHairline };
}
