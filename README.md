# Boat Builder

An interactive sailboat design tool that runs entirely in the browser. It is set up for a 32' A-scow × Sonderklasse daysailer with a Melges 32 keel and rig.

- **Hull:** a frame-based parametric hull. You can drag control points on any frame, and the app blends smoothly between frames.
- **Numbers:** hydrostatics and rig balance update live as you edit.
- **Export:** STEP (via OpenCascade compiled to WebAssembly), STL, an offsets CSV and the design JSON.

There's no server. It's static files, so it runs locally or on GitHub Pages.

## Run locally

    python3 -m http.server 8732 --bind 127.0.0.1
    # then open http://127.0.0.1:8732/

## Layout

- `engine/`: hull model, appendages, hydrostatics and exporters (`step.js` loads OpenCascade on demand).
- `app.js`, `index.html`, `style.css`: the viewer (three.js is stored in `vendor/`).
- `vendor/occt/`: replicad-opencascadejs 1.2.1 (LGPL-2.1, see its LICENSE).
