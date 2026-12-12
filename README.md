# Core Shack 3D — Virtual Oil Sands Core Logging Simulator

Interactive Three.js oil sands core-logging simulator with built-in webcam off-axis head tracking, 3-tube core table racks, PVC liner cutting, physical 2/3-slab scraping, wireline geophysics depth-shift marker alignment, and real miniplot PDF / LAS / OpenGround & gINT Excel loading.

**Live Web App:** https://chromamaps.github.io/core-shack-3d/

## Features
- **3-Tube Core Shack Bench:** View 3 parallel 1.5 m PVC core tubes (`4.5 m`) on the table at once and toggle between sets (`◀ Prev 3` / `Next 3 ▶`).
- **Cut, Peel & 2/3 Slab Scrape:** Slice both seams of the PVC liner, peel off the top half-shell, and drag the putty knife to physically carve off the top ~1/3 mud crust into a flat 2/3 geological slab face.
- **Always-On Mouse Zoom & Camera Controls:** Scroll wheel zooms in/out in any tool mode (right-drag pans, middle-drag orbits), plus `+` / `−` / `Fit 3` buttons.
- **Built-in Webcam Head Tracking:** Local MediaPipe Face Landmarker + Three.js off-axis asymmetric frustum ("fish-tank VR window") — runs directly over HTTPS on GitHub Pages with no video uploaded anywhere.
- **Load Real Holes:** Drag & drop or open Weatherford 1:240 miniplot PDFs/images, LAS curve files, or OpenGround (`.xlsm`/`.xlsx`) & gINT (`.xlsx`) core logs.
- **Training Mode & Depth Shift Simulation:** Practice blind core logging, read wireline GR / Density / Neutron / Resistivity markers to dial in core-to-log depth corrections, and score your log at Debrief against real Fort Hills & Syncrude geologist logs.

## Local Development
```bash
npm install
npm run dev
```

To rebuild the single-file GitHub Pages bundle (`docs/index.html`):
```bash
npm run build
```
