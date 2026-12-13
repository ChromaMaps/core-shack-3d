import * as XLSX from 'xlsx';
import { normalizeFaciesCode, getFaciesMeta, draftDescription } from './coreRuns.js';

const NULLS = [-999.25, -9999, -999, 999.25, 9999, -999.2500];

const GLYPHS = {
  '0': '00111111000111011110111000011111100001111110000111111000011111100001111110000111111000011111100001111110000111111110011101111111100011111100',
  '1': '00000111110000111111000111111111111111111111111111000001111100000111110000011111000001111100000111110000011111000001111100000111110000011111',
  '2': '01111111100111111110111000011111100001111100000111000000011100000011100000011100000111100000111100000111100000111100000011111111111111111111',
  '3': '01111111100111111110111000111000000001110000000111000000111000011111100001111110000000011100000001110000000111111000011101111111100111111110',
  '4': '00000011100000011110000011111000011111100011111110011111111001111111100111001110111000111011111111111111111111000000111000000011100000001110',
  '5': '01111111100110000000011000000001100000000111000000111111110011100001100000000111000000011100000001111110000111111000011111100001100011111100',
  '6': '01111111100111111110011100111111100000001110000000111111111011111111111111001111111000011111100001111110000111011100111001111111100111111110',
  '7': '11111111111111111111000000111000000011100000011100000011100000011110000001111000000111000000011100000001110000000111000000111000000111000000',
  '8': '00111111000111111110111000011111100001111110000111111000011101111111100111111110111000011111100001111110000111111000011101111111100011111100',
  '9': '01111111100111111110111100111011100001111110000111111000011111110011111111111111011111111100000001110000000111111000111001111111000111111000'
};

const MP = {
  W: 1696,
  borders: [21, 267, 343, 837, 854, 1224],
  pxPerM: 16.4,
  tr: { GR: [22, 266], DEN: [344, 836], NPHI: [344, 836], PE: [344, 600], RES: [855, 1223] },
  depthCol: [270, 340]
};

const MAP_RULES = {
  GR: [/^(GR|GRC|GRGC|GRGM|GRD|GRS|SGR|CGR|GAM|GAMMA|GR_?EDTC|GRN|GRCO|HGR|ECGR)$/i, /GR|GAM/i],
  DEN: [/^(RHOB|RHOZ|DEN|DENS|DENC|ZDEN|ZDNC|CDEN|BDEN|DENB|DNC|HDEN|RHO8)$/i, /^(RHO|DEN)/i],
  NPHI: [/^(NPHI|NPOR|TNPH|CNC|CNCF|NPRS|NPSS|SNP|NPHS|NPL|NPHI_SS|CNPOR|NPRL|NPRF|SNPH)$/i, /^(NP|NEU|CN)/i],
  RES: [/^(ILD|RILD|AT90|AF90|AO90|AI90|RT|RT90|RD|RDEP|LLD|R60|AT60|RES_?D|IND|RILM|RDEEP|M2R9|M2RX|HDRS|RTAO)$/i, /(DEEP|ILD|90|60|RT|RES)/i],
  PE: [/^(PE|PEF|PEFZ|PDPE|PEB|PEFL)$/i, /^PE/i]
};

function mpMask(k, r, g, b) {
  switch (k) {
    case 'GR': return r < 70 && g > 110 && g < 210 && b < 70;
    case 'DEN': return r > 90 && g < 70 && b > 120;
    case 'NPHI': return r < 60 && g < 60 && b > 180;
    case 'PE': return r < 60 && g > 110 && g < 200 && b > 90 && b < 170;
    case 'RES': return r > 180 && g < 70 && b < 70;
  }
}

function mpInterp(a, maxgap) {
  const o = a.slice();
  let last = -1;
  for (let i = 0; i < o.length; i++) {
    if (!isFinite(o[i])) continue;
    if (last >= 0 && i - last > 1 && i - last <= maxgap) {
      for (let j = last + 1; j < i; j++) o[j] = o[last] + (o[i] - o[last]) * (j - last) / (i - last);
    }
    last = i;
  }
  return o;
}

function mpTrack(img, k, x0, x1, y0, y1, wrap) {
  const W = img.width, D = img.data, n = y1 - y0, xs = new Array(n).fill(NaN), wr = new Array(n).fill(false);
  let prev = null, wflag = false, miss = 0, wStart = 0;
  for (let y = y0; y < y1; y++) {
    const runs = [];
    let s = -1, p = -9;
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4;
      if (mpMask(k, D[i], D[i + 1], D[i + 2])) {
        if (x > p + 3) { if (s >= 0) runs.push([s, p]); s = x; }
        p = x;
      }
    }
    if (s >= 0) runs.push([s, p]);
    if (!runs.length) { miss++; continue; }
    const cands = runs.map(r => [(r[0] + r[1]) / 2, r[1] - r[0]]);
    let c;
    if (prev === null) c = cands.reduce((a, b) => Math.abs(b[1] - 3) < Math.abs(a[1] - 3) ? b : a);
    else {
      c = cands.reduce((a, b) => Math.abs(b[0] - prev) < Math.abs(a[0] - prev) ? b : a);
      const jump = Math.abs(c[0] - prev), Wd = x1 - x0;
      if (wrap) {
        if (!wflag && prev > x1 - 0.12 * Wd && c[0] < x0 + 0.25 * Wd && jump > 0.5 * Wd) { wflag = true; wStart = y; }
        else if (wflag && prev < x0 + 0.12 * Wd && c[0] > x1 - 0.25 * Wd && jump > 0.5 * Wd) wflag = false;
        if (wflag && y - wStart > 1.5 * MP.pxPerM) wflag = false;
      } else if (jump > 45 * (1 + miss)) { miss++; continue; }
    }
    prev = c[0]; xs[y - y0] = c[0]; wr[y - y0] = wflag; miss = 0;
  }
  return { x: xs, w: wr };
}

function mpReadNumber(img, ty, X) {
  const W = img.width, D = img.data, cx0 = X(MP.depthCol[0]), cx1 = X(MP.depthCol[1]);
  const yA = Math.max(0, ty - 14), yB = Math.min(img.height - 1, ty + 12);
  const w = cx1 - cx0, h = yB - yA, on = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((y + yA) * W + x + cx0) * 4;
    on[y * w + x] = (D[i] + D[i + 1] + D[i + 2]) / 3 < 140 ? 1 : 0;
  }
  const lab = new Int32Array(w * h), comps = [];
  let id = 0;
  for (let i = 0; i < w * h; i++) {
    if (!on[i] || lab[i]) continue;
    id++; const st = [i]; lab[i] = id;
    let mnx = 1e9, mxx = -1, mny = 1e9, mxy = -1;
    while (st.length) {
      const q = st.pop(), x = q % w, y = (q / w) | 0;
      mnx = Math.min(mnx, x); mxx = Math.max(mxx, x); mny = Math.min(mny, y); mxy = Math.max(mxy, y);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (on[k] && !lab[k]) { lab[k] = id; st.push(k); }
      }
    }
    comps.push({ id, mnx, mxx, mny, mxy });
  }
  const gl = comps.filter(c => {
    const hh = c.mxy - c.mny + 1, ww = c.mxx - c.mnx + 1;
    return hh >= 7 && hh <= 20 && ww <= 14 && ww >= 2;
  }).sort((a, b) => a.mnx - b.mnx);
  if (!gl.length || gl.length > 3) return null;
  if (gl.some(g => Math.abs(g.mxy - gl[0].mxy) > 2)) return null;
  let s = '';
  for (const g of gl) {
    const gw = g.mxx - g.mnx + 1, gh = g.mxy - g.mny + 1, v = new Array(140);
    for (let yy = 0; yy < 14; yy++) for (let xx = 0; xx < 10; xx++) {
      const sx = g.mnx + Math.min(gw - 1, Math.floor((xx + 0.5) * gw / 10));
      const sy = g.mny + Math.min(gh - 1, Math.floor((yy + 0.5) * gh / 14));
      v[yy * 10 + xx] = lab[sy * w + sx] === g.id ? 1 : 0;
    }
    let best = null, bd = 1e9;
    for (const d in GLYPHS) {
      const t = GLYPHS[d]; let e = 0;
      for (let k = 0; k < 140; k++) if ((+t[k]) !== v[k]) e++;
      if (e < bd) { bd = e; best = d; }
    }
    if (bd > 30) return null;
    s += best;
  }
  const n = parseInt(s, 10);
  return isFinite(n) && n % 5 === 0 ? n : null;
}

function mpPage(img) {
  const W = img.width, H = img.height, D = img.data;
  const grey = (x, y) => { const i = (y * W + x) * 4; return D[i] + D[i + 1] + D[i + 2] < 450; };
  const rowFrac = y => { let c = 0; for (let x = 360; x < 820; x += 2) if (grey(x, y)) c++; return c / 230; };
  const lines = [];
  for (let y = 0; y < H; y++) if (rowFrac(y) > 0.6) lines.push(y);
  const cent = [];
  for (let i = 0; i < lines.length;) {
    let j = i;
    while (j + 1 < lines.length && lines[j + 1] === lines[j] + 1) j++;
    cent.push((lines[i] + lines[j]) / 2);
    i = j + 1;
  }
  let best = [0, -1], s = 0;
  for (let i = 1; i <= cent.length; i++) {
    const gap = i < cent.length ? cent[i] - cent[i - 1] : 0;
    const kk = Math.round(gap / MP.pxPerM);
    const ok = i < cent.length && kk >= 1 && kk <= 3 && Math.abs(gap - kk * MP.pxPerM) < 2.5;
    if (!ok) { if (i - 1 - s > best[1] - best[0]) best = [s, i - 1]; s = i; }
  }
  if (best[1] - best[0] < 10) return null;
  const y0 = Math.round(cent[best[0]]), y1 = Math.round(cent[best[1]]);
  const B = MP.borders.map(bx => {
    let bi = -1, bv = 0;
    for (let x = Math.max(1, bx - 14); x <= Math.min(W - 2, bx + 14); x++) {
      let c = 0; for (let y = y0; y < y1; y += 3) if (grey(x, y)) c++;
      if (c > bv) { bv = c; bi = x; }
    }
    return { x: bi, f: bv / ((y1 - y0) / 3) };
  });
  if (B.some(b => b.f < 0.85)) return null;
  const n6 = 6, mx = MP.borders.reduce((a, b) => a + b, 0) / n6, my = B.reduce((a, b) => a + b.x, 0) / n6;
  let sxy = 0, sxx = 0;
  MP.borders.forEach((bx, i) => { sxy += (bx - mx) * (B[i].x - my); sxx += (bx - mx) ** 2; });
  const sx = sxy / sxx, ox = my - sx * mx;
  const X = x => Math.round(sx * x + ox);
  const Bx = MP.borders.map(X);

  const labels = [];
  for (let i = best[0]; i <= best[1]; i++) {
    const ty = Math.round(cent[i]);
    const v = mpReadNumber(img, ty, X);
    if (v !== null && v % 10 === 0) labels.push([v, cent[i]]);
  }
  let fit = null;
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
    const a = (labels[j][0] - labels[i][0]) / (labels[j][1] - labels[i][1]);
    if (!(a > 0.9 / MP.pxPerM && a < 1.1 / MP.pxPerM)) continue;
    const b = labels[i][0] - a * labels[i][1];
    const inl = labels.filter(l => Math.abs(a * l[1] + b - l[0]) < 0.4);
    if (!fit || inl.length > fit.inl.length) fit = { a, b, inl };
  }
  if (fit && fit.inl.length >= 2) {
    const n = fit.inl.length;
    const mx2 = fit.inl.reduce((ss, l) => ss + l[1], 0) / n;
    const my2 = fit.inl.reduce((ss, l) => ss + l[0], 0) / n;
    let sxy2 = 0, sxx2 = 0;
    fit.inl.forEach(l => { sxy2 += (l[1] - mx2) * (l[0] - my2); sxx2 += (l[1] - mx2) ** 2; });
    fit.a = sxy2 / sxx2; fit.b = my2 - fit.a * mx2;
  } else fit = null;

  const curves = {};
  for (const k of Object.keys(MP.tr)) {
    const x0 = X(MP.tr[k][0]), x1 = X(MP.tr[k][1]);
    const xs = mpTrack(img, k, x0, x1 + 1, y0, y1, k === 'GR');
    curves[k] = mpInterp(xs.x, k === 'NPHI' || k === 'PE' ? 14 : 6).map((x, i) => {
      if (!isFinite(x)) return NaN;
      if (k === 'GR') return (x - Bx[0]) / (Bx[1] - Bx[0]) * 150 + (xs.w[i] ? 150 : 0);
      if (k === 'DEN') return 1.65 + (x - Bx[2]) / (Bx[3] - Bx[2]);
      if (k === 'NPHI') return 0.60 * (Bx[3] - x) / (Bx[3] - Bx[2]);
      if (k === 'PE') return 10 * (x - Bx[2]) / (X(590) - Bx[2]);
      if (k === 'RES') return 0.2 * Math.pow(10, (x - Bx[4]) / (Bx[5] - Bx[4]) * 4);
    });
  }
  return { y0, y1, fit, curves };
}

export async function parseMiniplotFile(file, onProgress) {
  let imgs = [];
  if (/\.pdf$/i.test(file.name)) {
    const pdfjsLib = window.pdfjsLib;
    if (!pdfjsLib) throw new Error('PDF.js did not load — check your internet connection.');
    try {
      pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    } catch {}
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf, isEvalSupported: false }).promise;
    for (let p = 1; p <= pdf.numPages; p++) {
      if (onProgress) onProgress(`Reading miniplot page ${p}/${pdf.numPages}…`);
      const page = await pdf.getPage(p);
      const vp0 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: MP.W / vp0.width });
      const cv = document.createElement('canvas');
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      const g = cv.getContext('2d', { willReadFrequently: true });
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      imgs.push(g.getImageData(0, 0, cv.width, cv.height));
    }
  } else {
    const url = URL.createObjectURL(file);
    const im = new Image();
    await new Promise((ok, bad) => { im.onload = ok; im.onerror = bad; im.src = url; });
    const s = MP.W / im.width;
    const cv = document.createElement('canvas');
    cv.width = MP.W; cv.height = Math.round(im.height * s);
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0, cv.width, cv.height);
    URL.revokeObjectURL(url);
    imgs = [g.getImageData(0, 0, cv.width, cv.height)];
  }

  const pts = [];
  const covered = [];
  for (let i = 0; i < imgs.length; i++) {
    if (onProgress) onProgress(`Digitizing curves page ${i + 1}/${imgs.length}…`);
    const pg = mpPage(imgs[i]);
    if (!pg || !pg.fit) continue;
    const { a, b } = pg.fit;
    const zA = a * pg.y0 + b, zB = a * pg.y1 + b;
    const inside = z => covered.some(c => z >= c[0] - 0.05 && z <= c[1] + 0.05);
    for (let k = 0; k < pg.y1 - pg.y0; k++) {
      const z = a * (pg.y0 + k) + b;
      if (inside(z)) continue;
      pts.push([z, pg.curves.GR[k], pg.curves.DEN[k], pg.curves.NPHI[k], pg.curves.PE[k], pg.curves.RES[k]]);
    }
    covered.push([zA, zB]);
  }
  if (pts.length < 40) throw new Error('Could not find Weatherford 1:240 miniplot tracks in ' + file.name);
  pts.sort((p, q) => p[0] - q[0]);

  const z0 = Math.ceil(Math.max(0, pts[0][0]) * 20) / 20;
  const z1 = pts[pts.length - 1][0];
  const step = 0.05;
  const GRGM = [], DEN = [], NPRS = [], PDPE = [], RTAO = [];
  let j = 0;
  for (let z = z0; z <= z1; z = +(z + step).toFixed(3)) {
    while (j < pts.length - 2 && pts[j + 1][0] < z) j++;
    const A = pts[j], B = pts[j + 1];
    const t = B[0] > A[0] ? (z - A[0]) / (B[0] - A[0]) : 0;
    const interp = (idx) => isFinite(A[idx]) && isFinite(B[idx]) && (B[0] - A[0]) < 0.5 ? A[idx] + (B[idx] - A[idx]) * t : null;
    GRGM.push(interp(1)); DEN.push(interp(2)); NPRS.push(interp(3)); PDPE.push(interp(4)); RTAO.push(interp(5));
  }

  const name = file.name.replace(/\.\w+$/, '').replace(/^WL_/i, '').replace(/_?MINIPLOT$/i, '');
  return { name, curves: { z0, step, GRGM, DEN, NPRS, PDPE, RTAO }, zMin: z0, zMax: z1 };
}

export function parseLasText(text, fileName = 'LAS_Hole') {
  const lines = text.split(/\r?\n/);
  let sec = '', nullv = -999.25, curves = [], well = {}, dataTok = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    if (line[0] === '~') { sec = line[1].toUpperCase(); continue; }
    if (sec === 'A') { dataTok.push(...line.split(/[\s,]+/).filter(Boolean)); continue; }
    const m = line.match(/^([^.]*)\.(\S*)\s*(.*?):(.*)$/);
    if (!m) continue;
    const mn = m[1].trim(), unit = m[2].trim(), val = m[3].trim(), desc = m[4].trim();
    if (sec === 'W') { well[mn.toUpperCase()] = val || desc; if (/^NULL$/i.test(mn)) nullv = parseFloat(val); }
    if (sec === 'C') curves.push({ mn, unit, desc });
  }
  if (!curves.length) throw new Error('No ~Curve section found in LAS file.');
  const n = curves.length, cols = curves.map(() => []);
  for (let i = 0; i + n <= dataTok.length; i += n) {
    for (let j = 0; j < n; j++) {
      let v = parseFloat(dataTok[i + j]);
      if (!isFinite(v) || v === nullv || NULLS.includes(v)) v = NaN;
      cols[j].push(v);
    }
  }
  const unit = (curves[0].unit || '').toUpperCase();
  const depth = /^F(T|EET)?$/.test(unit) ? cols[0].map(d => d * 0.3048) : cols[0];
  const names = curves.slice(1).map(c => c.mn);

  const findCol = (key) => {
    for (const re of MAP_RULES[key]) {
      const idx = names.findIndex(nm => re.test(nm) && !/COR|CORR|DRHO|QUAL|FLAG/i.test(nm));
      if (idx >= 0) return cols[idx + 1];
    }
    return null;
  };
  let gr = findCol('GR'), den = findCol('DEN'), nphi = findCol('NPHI'), res = findCol('RES'), pe = findCol('PE');
  if (den) { const fin = den.filter(isFinite); if (fin.length && fin[fin.length >> 1] > 100) den = den.map(v => v / 1000); }
  if (nphi) { const fin = nphi.filter(isFinite); if (fin.length && fin[fin.length >> 1] > 1.5) nphi = nphi.map(v => v / 100); }

  const pts = depth.map((z, i) => [z, gr ? gr[i] : NaN, den ? den[i] : NaN, nphi ? nphi[i] : NaN, pe ? pe[i] : NaN, res ? res[i] : NaN])
    .filter(p => isFinite(p[0])).sort((a, b) => a[0] - b[0]);
  if (pts.length < 20) throw new Error('LAS file has too few depth rows.');

  const z0 = Math.ceil(Math.max(0, pts[0][0]) * 20) / 20;
  const z1 = pts[pts.length - 1][0];
  const step = 0.05;
  const GRGM = [], DEN = [], NPRS = [], PDPE = [], RTAO = [];
  let j = 0;
  for (let z = z0; z <= z1; z = +(z + step).toFixed(3)) {
    while (j < pts.length - 2 && pts[j + 1][0] < z) j++;
    const A = pts[j], B = pts[j + 1];
    const t = B[0] > A[0] ? (z - A[0]) / (B[0] - A[0]) : 0;
    const interp = (idx) => isFinite(A[idx]) && isFinite(B[idx]) ? A[idx] + (B[idx] - A[idx]) * t : null;
    GRGM.push(interp(1)); DEN.push(interp(2)); NPRS.push(interp(3)); PDPE.push(interp(4)); RTAO.push(interp(5));
  }
  const name = (well.WELL && well.WELL !== 'LAS well' ? well.WELL : fileName.replace(/\.\w+$/, ''));
  return { name, curves: { z0, step, GRGM, DEN, NPRS, PDPE, RTAO }, zMin: z0, zMax: z1 };
}

/**
 * Parses an OpenGround (.xlsm/.xlsx), gINT (.xlsx), or CSV core log file into ground-truth intervals.
 */
export async function parseCoreWorkbook(file) {
  let rows;
  if (/\.(xlsm|xlsx|xls)$/i.test(file.name)) {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sh = wb.Sheets['Descriptions']
      || wb.Sheets['SOIL']
      || wb.Sheets['Field Geological Descriptions']
      || wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(sh, { header: 1, raw: true, defval: null });
  } else {
    const txt = await file.text();
    rows = txt.split(/\r?\n/).map(r => r.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.replace(/^"|"$/g, '')));
  }

  const hi = rows.findIndex(r => r
    && r.some(c => /^(depth top|top|from|top_m|depth)$/i.test(String(c || '').trim()))
    && r.some(c => /^(depth base|base|to|base_m|bottom)$/i.test(String(c || '').trim())));
  if (hi < 0) throw new Error('Could not find Depth Top / Depth Base columns in ' + file.name);

  const H = rows[hi].map(c => String(c || '').trim().toLowerCase());
  const col = (...names) => { for (const n of names) { const i = H.indexOf(n); if (i >= 0) return i; } return -1; };
  const cT = col('depth top', 'top_m', 'top', 'from', 'depth');
  const cB = col('depth base', 'base_m', 'base', 'to', 'bottom');
  const cL = col('legend code', 'material symbol', 'legend');
  const cG = col('geology code 2', 'facies', 'geology code', 'code');
  const cTy = col('type of description');
  const cD = col('description');

  const truth = [];
  for (const r of rows.slice(hi + 1)) {
    if (!r) continue;
    if (cTy >= 0 && r[cTy] && !/geolog/i.test(String(r[cTy]))) continue;
    const top = parseFloat(r[cT]), base = parseFloat(r[cB]);
    if (!isFinite(top) || !isFinite(base) || base <= top) continue;

    const desc = cD >= 0 && r[cD] ? String(r[cD]).replace(/<<B>>/g, '').trim() : '';
    let rawCode = cG >= 0 && r[cG] ? String(r[cG]).trim() : '';
    if (!rawCode && desc) {
      const head = desc.split('\n')[0].trim();
      const m = head.match(/\(([A-Za-z0-9_?]+)\)\s*$/);
      rawCode = m ? m[1] : (/NO RECOVERY/i.test(head) ? 'NR' : '');
    }
    if (!rawCode) continue;
    if (/^slough$/i.test(rawCode)) rawCode = 'NR';
    const norm = normalizeFaciesCode(rawCode, 'suncor');
    truth.push({
      top: +top.toFixed(2),
      base: +base.toFixed(2),
      legend: cL >= 0 && r[cL] ? String(r[cL]).trim() : '',
      code: norm.code,
      qual: norm.qual,
      rawCode,
      desc
    });
  }
  if (!truth.length) throw new Error('No geological intervals found in ' + file.name);
  truth.sort((a, b) => a.top - b.top);
  const name = file.name.replace(/\.\w+$/, '').replace(/^WL_/i, '');
  return { name, truth, zMin: truth[0].top, zMax: truth[truth.length - 1].base };
}

/**
 * Scheme-aware Wireline Auto-Logger for the 2D Log & Core Bench:
 * Picks facies across [zStart, zEnd] from GR, DEN, NPHI, PE, and Rt curves,
 * merges thin noise spikes (<0.30m), and auto-drafts geological descriptions.
 */
export function autoLogFromCurves(dataset) {
  const curves = dataset?.curves;
  if (!curves || !curves.GRGM || !curves.GRGM.length) return [];
  const scheme = dataset.scheme || 'suncor';
  const isSyn = scheme === 'syncrude';
  const zStart = dataset.zStart;
  const zEnd = dataset.zEnd;
  const step = curves.step || 0.05;

  const sample = (arr, z) => {
    if (!arr) return NaN;
    const i = Math.round((z - curves.z0) / step);
    if (i < 0 || i >= arr.length) return NaN;
    const v = arr[i];
    return v === null || v === undefined ? NaN : v;
  };

  // Detect Devonian top (first sustained dense carbonate DEN > 2.44 or PE > 4.0 in lower 35% of hole)
  let dwTop = Infinity;
  const dwSearchStart = zStart + (zEnd - zStart) * 0.55;
  let dwRun = 0;
  for (let z = dwSearchStart; z <= zEnd; z = +(z + step).toFixed(2)) {
    const den = sample(curves.DEN, z);
    const pe = sample(curves.PDPE, z);
    if ((isFinite(den) && den > 2.44) || (isFinite(pe) && pe > 4.0)) {
      dwRun++;
      if (dwRun >= 6) { dwTop = +(z - 5 * step).toFixed(2); break; }
    } else {
      dwRun = 0;
    }
  }

  const raw = [];
  for (let z = zStart; z < zEnd - 0.001; z = +(z + step).toFixed(2)) {
    const gr = sample(curves.GRGM, z);
    const den = sample(curves.DEN, z);
    const res = sample(curves.RTAO, z);
    const pe = sample(curves.PDPE, z);

    let code = isSyn ? '11' : 'TCS';
    let qual = '';
    let bitumen = '';

    if (z >= dwTop || (isFinite(den) && den > 2.48) || (isFinite(pe) && pe > 4.2)) {
      if (isSyn) code = (isFinite(gr) && gr < 48) ? '33' : '31';
      else code = (isFinite(gr) && gr < 48) ? 'MIC' : 'ARG';
    } else if (isFinite(den) && den < 1.72) {
      code = isSyn ? '95' : 'COAL';
    } else if (isFinite(gr)) {
      const vcl = Math.max(0, Math.min(1, (gr - 26) / 86));
      if (vcl < 0.24) {
        code = isSyn ? '11' : 'TCS';
        if (isFinite(res) && res < 16) { qual = 'W'; bitumen = 'water saturated'; }
        else if (isFinite(den) && den > 2.34) { qual = 'IND'; }
        else bitumen = (isFinite(res) && res > 75) ? 'rich bitumen' : 'moderate to rich bitumen';
      } else if (vcl < 0.46) {
        code = isSyn ? '7' : 'TCTF';
        if (isFinite(res) && res < 14) { qual = 'W'; bitumen = 'water saturated'; }
        else bitumen = (isFinite(res) && res > 55) ? 'moderate to rich bitumen' : 'lean bitumen';
      } else if (vcl < 0.72) {
        code = isSyn ? '10' : 'TFS';
        bitumen = 'lean bitumen';
      } else {
        if (isSyn) code = (isFinite(den) && den < 2.08) ? '26' : '1';
        else code = (isFinite(den) && den < 2.08) ? 'SMS' : 'TFM';
      }
    }
    raw.push({ z, code, qual, bitumen });
  }

  // Group contiguous samples into beds
  const beds = [];
  let cur = null;
  for (const r of raw) {
    const key = `${r.code}|${r.qual}`;
    if (!cur || cur.key !== key) {
      if (cur) beds.push(cur);
      cur = { key, top: r.z, base: +Math.min(zEnd, r.z + step).toFixed(2), code: r.code, qual: r.qual, bitumen: r.bitumen };
    } else {
      cur.base = +Math.min(zEnd, r.z + step).toFixed(2);
    }
  }
  if (cur) beds.push(cur);

  // Merge tiny <0.30m noise spikes into neighbour (preserve COAL and IND)
  const merged = [];
  for (const b of beds) {
    const isSpecial = b.code === 'COAL' || b.code === '95' || b.qual === 'IND';
    if (merged.length && (b.base - b.top) < 0.30 && !isSpecial) {
      merged[merged.length - 1].base = b.base;
    } else {
      merged.push(b);
    }
  }

  // Final pass: merge adjacent identical beds and draft descriptions
  const out = [];
  for (const b of merged) {
    const prev = out[out.length - 1];
    if (prev && prev.code === b.code && prev.qual === b.qual) {
      prev.base = b.base;
    } else {
      const iv = { top: b.top, base: b.base, code: b.code, qual: b.qual, bitumen: b.bitumen, desc: '' };
      iv.desc = draftDescription(iv, scheme);
      out.push(iv);
    }
  }
  if (out.length) {
    out[0].top = zStart;
    out[out.length - 1].base = zEnd;
  }
  return out;
}

/**
 * Generates realistic synthetic core truth intervals from wireline curves when only a PDF miniplot or LAS is dropped.
 */
export function autoPickFromCurves(curves) {
  const n = curves.GRGM.length;
  const raw = [];
  for (let i = 0; i < n; i++) {
    const gr = curves.GRGM[i];
    const den = curves.DEN[i];
    const res = curves.RTAO[i];
    const pe = curves.PDPE ? curves.PDPE[i] : null;

    let code = 'TCS', qual = '', legend = 'ROS';
    if (isFinite(den) && den < 1.72) {
      code = 'COAL'; legend = 'CO';
    } else if ((isFinite(den) && den > 2.45) || (isFinite(pe) && pe > 4.0)) {
      code = isFinite(gr) && gr < 45 ? 'MIC' : 'ARG'; legend = 'LI';
    } else if (isFinite(gr)) {
      const vcl = Math.max(0, Math.min(1, (gr - 25) / 85));
      if (vcl < 0.25) {
        code = 'TCS';
        if (isFinite(res) && res < 18) { qual = 'W'; legend = 'SP'; }
        else if (isFinite(den) && den > 2.34) { qual = 'IND'; legend = 'SS'; }
        else legend = (isFinite(res) && res > 70) ? 'ROS' : 'LOS';
      } else if (vcl < 0.48) {
        code = 'TCTF'; legend = 'LOS';
      } else if (vcl < 0.74) {
        code = 'TFS'; legend = 'LOS';
      } else {
        code = (isFinite(den) && den < 2.08) ? 'SMS' : 'TFM';
        legend = 'CI';
      }
    }
    raw.push({ z: +(curves.z0 + i * curves.step).toFixed(2), code, qual, legend });
  }

  // Smooth & merge beds >= 0.35 m
  const beds = [];
  let cur = null;
  for (const r of raw) {
    const key = r.code + '|' + r.qual;
    if (!cur || cur.key !== key) {
      if (cur) beds.push(cur);
      cur = { key, top: r.z, base: +(r.z + curves.step).toFixed(2), code: r.code, qual: r.qual, legend: r.legend, rawCode: r.code + r.qual, desc: 'Auto-synthesized from uploaded wireline curves.' };
    } else {
      cur.base = +(r.z + curves.step).toFixed(2);
    }
  }
  if (cur) beds.push(cur);

  // Merge tiny <0.30m spikes into neighbour
  const merged = [];
  for (const b of beds) {
    if (merged.length && (b.base - b.top) < 0.30 && b.code !== 'COAL') {
      merged[merged.length - 1].base = b.base;
    } else {
      merged.push(b);
    }
  }
  return merged;
}

/**
 * Generates realistic synthetic GR / DEN / NPRS / RTAO curves when ONLY an Excel core log is dropped.
 */
export function synthesizeCurvesFromCore(truth) {
  const z0 = Math.max(0, Math.floor(truth[0].top) - 1);
  const z1 = Math.ceil(truth[truth.length - 1].base) + 1;
  const step = 0.05;
  const GRGM = [], DEN = [], NPRS = [], PDPE = [], RTAO = [];

  for (let z = z0; z <= z1; z = +(z + step).toFixed(3)) {
    const seg = truth.find(t => z >= t.top && z < t.base);
    const meta = seg ? getFaciesMeta(seg.code, 'suncor') : { g: 'S', z: 'MKM' };
    const jitter = Math.sin(z * 19.3) * 0.5 + Math.cos(z * 7.1) * 0.5;
    let gr = 35, den = 2.08, nphi = 0.35, pe = 2.1, rt = 120;

    if (meta.g === 'C') { gr = 55 + jitter * 8; den = 1.48 + jitter * 0.06; nphi = 0.52; rt = 45; }
    else if (meta.g === 'L' || meta.z === 'DW') { gr = (seg?.code === 'MIC' ? 32 : 68) + jitter * 10; den = 2.58 + jitter * 0.05; nphi = 0.14; pe = 4.5; rt = 65; }
    else if (seg?.qual === 'IND') { gr = 38 + jitter * 6; den = 2.42 + jitter * 0.04; nphi = 0.19; rt = 260; }
    else if (meta.g === 'M') { gr = 105 + jitter * 12; den = 2.24 + jitter * 0.04; nphi = 0.42; rt = 8 + jitter * 2; }
    else if (meta.g === 'MH') { gr = 78 + jitter * 10; den = 2.16 + jitter * 0.04; nphi = 0.38; rt = 24 + jitter * 6; }
    else if (meta.g === 'SH') { gr = 52 + jitter * 9; den = 2.11 + jitter * 0.03; nphi = 0.36; rt = 55 + jitter * 14; }
    else if (seg?.qual === 'W') { gr = 28 + jitter * 5; den = 2.06 + jitter * 0.03; nphi = 0.36; rt = 7 + jitter * 2; }
    else { gr = 28 + jitter * 6; den = 2.05 + jitter * 0.03; nphi = 0.34; rt = 220 + jitter * 60; }

    GRGM.push(+gr.toFixed(1));
    DEN.push(+den.toFixed(3));
    NPRS.push(+nphi.toFixed(3));
    PDPE.push(+pe.toFixed(2));
    RTAO.push(+Math.max(0.5, rt).toFixed(1));
  }
  return { z0, step, GRGM, DEN, NPRS, PDPE, RTAO };
}
