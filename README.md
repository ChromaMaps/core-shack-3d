# Core Shack 3D — Oil Sands Core Logging Simulator

Interactive Three.js oil sands core-logging simulator featuring a 3-tube core bench, PVC liner cutting, physical 2/3-slab scraping, realistic procedural Suncor/Syncrude facies textures, tactile knife sound/feel testing, drag-to-log depth intervals, a pull-up wireline geophysics clipboard with depth-shift alignment, and real miniplot PDF / LAS / OpenGround & gINT Excel loading.

**Live Web App:** https://chromamaps.github.io/core-shack-3d/

## Features
- **3-Tube Core Shack Bench (Full Hole):** View 3 parallel 1.5 m PVC core tubes (`4.5 m`) on the bench at once and toggle across **all** tubes in the hole via `Prev 3` / `Next 3` or the `Tube Set` jump selector.
- **Cut, Peel & 2/3 Slab Scrape:** Slice both seams of the PVC liner, peel off the top half-shell, and drag the putty knife to carve off the top ~1/3 mud crust into a flat 2/3 geological slab face.
- **Procedural Oil Sands Facies:** Distinct sedimentary textures for rich oil sands (`TCS`, `FCF`, `MC`), flaser/wavy/lenticular heterolithics (`TCTF`, `TFS`, `FCPBs`, `FCPBm`) with burrows and silt laminae, clays (`TFM`, `FP`, `PM`, `SMS`), coal cleats (`COAL`), mud-clast breccias (`TCB`), indurated sandstones (`IND`), Devonian nodular/micritic limestones (`ARG`, `ARGMIC`, `MIC`), and glacial tills (`PGTC`, `PGTS`).
- **Pure Tactile Knife Test:** Sound + physical chip/stain/recoil feedback by lithology — no interpretive text spoilers.
- **Here-to-Here Drag Logging:** Select **Log Range** in the icon toolbar, drag directly along any core tube from depth A to depth B, and assign facies in one click.
- **Pull-Up Wireline Geophysics Clipboard:** Press `G` or click **Geophysics Log** to pull up the synced GR / Density / Neutron / Resistivity log beside the bench and practice core-to-log depth-shift marker alignment.
- **Load Real Holes:** Open or drag-and-drop Weatherford 1:240 miniplot PDFs/images, LAS curve files, or OpenGround (`.xlsm`/`.xlsx`) & gINT (`.xlsx`) / CSV core logs.
- **Smooth Bench Navigation:** Dedicated **Pan** and **Orbit** tools, plus **Space + Left-Drag**, **Middle-Click Drag**, or **WASD / Arrow keys** to pan while cutting or scraping; scroll wheel zooms anytime.

## Local Development
```bash
npm install
npm run dev
```

To rebuild the single-file GitHub Pages bundle (`docs/index.html`):
```bash
npm run build
```
