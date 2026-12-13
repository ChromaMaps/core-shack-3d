/**
 * Renders the circular 3.4x optical Hand Lens / Magnifier Loupe over the 3D core bench.
 * Called immediately after WebGL render() so no preserveDrawingBuffer overhead is needed.
 */
export function renderOpticalLoupe(domElement, pointerPx, enabled) {
  const wrap = document.getElementById('loupeWrap');
  const cv = document.getElementById('loupeCanvas');
  if (!wrap || !cv) return;
  if (!enabled || !pointerPx || !pointerPx.inside) {
    wrap.style.display = 'none';
    return;
  }

  const rect = domElement.getBoundingClientRect();
  const dprX = domElement.width / Math.max(1, rect.width);
  const dprY = domElement.height / Math.max(1, rect.height);
  const size = 168;
  const zoom = 2.6;

  if (cv.width !== size || cv.height !== size) {
    cv.width = size;
    cv.height = size;
  }
  const g = cv.getContext('2d');
  const srcW = (size / zoom) * dprX;
  const srcH = (size / zoom) * dprY;
  const sx = pointerPx.x * dprX - srcW / 2;
  const sy = pointerPx.y * dprY - srcH / 2;

  g.clearRect(0, 0, size, size);
  g.save();
  g.beginPath();
  g.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
  g.clip();
  g.fillStyle = '#141518';
  g.fillRect(0, 0, size, size);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(domElement, sx, sy, srcW, srcH, 0, 0, size, size);

  // Geological reticle crosshair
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

  const lx = Math.max(size / 2 + 8, Math.min(rect.width - size / 2 - 8, pointerPx.x));
  const ly = Math.max(size / 2 + 8, Math.min(rect.height - size / 2 - 8, pointerPx.y));
  wrap.style.left = `${lx}px`;
  wrap.style.top = `${ly}px`;
  wrap.style.display = 'block';
}
