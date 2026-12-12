import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

// Lightweight One-Euro filter for silky-smooth, low-latency head tracking
class OneEuroFilter {
  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }

  alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(x, tSec) {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.tPrev = tSec;
      return x;
    }
    const dt = Math.max(1 / 120, tSec - this.tPrev);
    this.tPrev = tSec;

    const dx = (x - this.xPrev) / dt;
    const aD = this.alpha(this.dCutoff, dt);
    const dxHat = this.dxPrev + aD * (dx - this.dxPrev);
    this.dxPrev = dxHat;

    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = this.alpha(cutoff, dt);
    const xHat = this.xPrev + a * (x - this.xPrev);
    this.xPrev = xHat;
    return xHat;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }
}

export class HeadTracker {
  constructor({ videoEl, overlayCanvas, onPose, onStatus }) {
    this.video = videoEl;
    this.overlay = overlayCanvas;
    this.ctx = overlayCanvas ? overlayCanvas.getContext('2d') : null;
    this.onPose = onPose;
    this.onStatus = onStatus || (() => {});

    this.landmarker = null;
    this.stream = null;
    this.running = false;
    this.rafId = 0;
    this.lastVideoTime = -1;

    this.fx = new OneEuroFilter(1.4, 0.06);
    this.fy = new OneEuroFilter(1.4, 0.06);
    this.fz = new OneEuroFilter(1.0, 0.04);

    // Calibrated neutral head reference
    this.neutral = { x: 0, y: 0, z: 0.62 };
    this.raw = { x: 0, y: 0, z: 0.62 };
    this.hasFace = false;
    this.gain = 1.2;
  }

  setGain(g) {
    this.gain = g;
  }

  recenter() {
    if (this.hasFace) {
      this.neutral = { ...this.raw };
      this.onStatus('Calibrated neutral head position.');
    }
  }

  async start() {
    if (this.running) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Webcam access requires localhost or HTTPS (not file://). Run open-sim.bat or npm run dev.');
    }

    this.onStatus('Requesting webcam…');
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false
    });
    this.video.srcObject = this.stream;
    await new Promise(res => {
      this.video.onloadedmetadata = () => {
        this.video.play().then(res).catch(res);
      };
    });

    if (!this.landmarker) {
      this.onStatus('Loading MediaPipe Face Landmarker…');
      const vision = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm'
      );
      this.landmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        numFaces: 1
      });
    }

    this.running = true;
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
    this.hasFace = false;
    this.calibratedOnce = false;
    this.onStatus('Tracking active — lean in or shift side to side!');
    this.loop();
    return true;
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
    if (this.ctx && this.overlay) {
      this.ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    }
    this.hasFace = false;
  }

  loop = () => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.loop);

    if (!this.video || this.video.readyState < 2 || !this.landmarker) return;
    if (this.video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = this.video.currentTime;

    const nowMs = performance.now();
    let res;
    try {
      res = this.landmarker.detectForVideo(this.video, nowMs);
    } catch {
      return;
    }

    if (this.ctx && this.overlay) {
      this.ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    }

    const lm = res && res.faceLandmarks && res.faceLandmarks[0];
    if (!lm) {
      this.hasFace = false;
      this.onStatus('No face detected — face the camera.');
      return;
    }

    // Outer eye corners (33 = right eye outer, 263 = left eye outer) + nose bridge (168)
    const rEye = lm[33];
    const lEye = lm[263];
    const nose = lm[168];

    // Mirror X so moving your head right shifts camera right
    const cx = 0.5 - (rEye.x + lEye.x) * 0.5;
    const cy = 0.5 - (rEye.y + lEye.y) * 0.5;
    const iod = Math.hypot(lEye.x - rEye.x, lEye.y - rEye.y); // normalized inter-ocular distance (~0.14 at 60cm)

    // Estimate viewing distance in meters (~0.088 / iod)
    const estZ = Math.max(0.28, Math.min(1.15, 0.088 / Math.max(0.05, iod)));

    this.raw = { x: cx, y: cy, z: estZ };
    if (!this.calibratedOnce) {
      this.neutral = { ...this.raw };
      this.calibratedOnce = true;
      this.onStatus('Face locked — lean in to inspect grains!');
    }
    this.hasFace = true;

    const tSec = nowMs / 1000;
    const dx = this.fx.filter((cx - this.neutral.x) * 0.85 * this.gain, tSec);
    const dy = this.fy.filter((cy - this.neutral.y) * 0.65 * this.gain, tSec);
    const dz = this.fz.filter((estZ - this.neutral.z) * 0.9 * this.gain, tSec);

    // Draw minimalist face lock reticle on mini preview canvas
    if (this.ctx && this.overlay) {
      const w = this.overlay.width;
      const h = this.overlay.height;
      const rx = (1 - rEye.x) * w, ry = rEye.y * h;
      const lx = (1 - lEye.x) * w, ly = lEye.y * h;
      const nx = (1 - nose.x) * w, ny = nose.y * h;

      this.ctx.strokeStyle = '#77e268';
      this.ctx.lineWidth = 1.5;
      this.ctx.beginPath();
      this.ctx.arc(rx, ry, 4, 0, Math.PI * 2);
      this.ctx.arc(lx, ly, 4, 0, Math.PI * 2);
      this.ctx.moveTo(rx, ry);
      this.ctx.lineTo(lx, ly);
      this.ctx.stroke();

      this.ctx.fillStyle = '#ffd494';
      this.ctx.beginPath();
      this.ctx.arc(nx, ny, 3, 0, Math.PI * 2);
      this.ctx.fill();
    }

    if (this.onPose) {
      this.onPose({ x: dx, y: dy, z: dz, dist: estZ });
    }
  };
}
