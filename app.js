import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { DEFAULT_DESIGN, normalise } from './engine/defaults.js';
import { buildPayload, stability } from './engine/build.js';
import { makeSTL, makeOffsetsCSV, makeJSON, download } from './engine/exporters.js';
import { structureChecks, METALS } from './engine/structure.js';
import { linesPlan, frameMolds, sheetToDXF, sheetToSVG, laminateThickness } from './engine/drawings.js';

const $ = (s) => document.querySelector(s);
const IN = 0.0254, LB = 0.45359237, FT2 = 0.09290304;

let units = localStorage.getItem('boatbuilder.units') || 'imperial';
let design = null;     // the design being edited (source of truth)
let data = null;       // last geometry payload from the server
let sel = 5;           // selected frame index
let tab = 'section';
let planSel = -1;       // selected deck-plan point
const hist = [];
const redoStack = [];

// ------------------------------------------------------------------ units
function ftin(m) {
  const neg = m < 0;
  let e = Math.round(Math.abs(m) / IN * 8);
  const ft = Math.floor(e / 96); e -= ft * 96;
  const whole = Math.floor(e / 8); let n = e % 8, d = 8, fs = '';
  if (n) { while (n % 2 === 0) { n /= 2; d /= 2; } fs = ` ${n}/${d}`; }
  return ft ? `${neg ? '-' : ''}${ft}' ${whole}${fs}"` : `${neg ? '-' : ''}${whole}${fs}"`;
}
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const fmtLen = (m) => units === 'imperial' ? ftin(m) : `${m.toFixed(3)} m`;
const fmtLenU = (m, u) => {
  if (u === 'metric') return Math.abs(m) < 0.1 ? `${(m * 1000).toFixed(1)} mm` : `${m.toFixed(3)} m`;
  if (Math.abs(m) >= 0.3) return ftin(m);
  let e = Math.round(Math.abs(m) / 0.0254 * 16), w = Math.floor(e / 16), n = e % 16, dd = 16;
  while (n && n % 2 === 0) { n /= 2; dd /= 2; }
  return `${m < 0 ? '-' : ''}${w || !n ? w : ''}${n ? `${w ? ' ' : ''}${n}/${dd}` : ''}"`;
};
const fmtArea = (a) => units === 'imperial' ? `${(a / FT2).toFixed(0)} ft²` : `${a.toFixed(2)} m²`;
const fmtMass = (kg) => units === 'imperial' ? `${Math.round(kg / LB).toLocaleString()} lb` : `${Math.round(kg).toLocaleString()} kg`;
function parseInches(s) {
  s = s.replace(/("|in)\s*$/, '').trim();
  if (!s) return 0;
  let m = s.match(/^([\d.]+)(?:\s+(\d+)\/(\d+))?$/);
  if (m) return +m[1] + (m[2] ? m[2] / m[3] : 0);
  m = s.match(/^(\d+)\/(\d+)$/);
  return m ? m[1] / m[2] : NaN;
}
function parseLen(s) {
  s = String(s).trim().replace(/[″”]/g, '"').replace(/[′’]/g, "'");
  if (units === 'metric') {
    const m = s.match(/^(-?[\d.]+)\s*(mm|cm|m)?$/i);
    if (!m) return NaN;
    const u = (m[2] || 'm').toLowerCase();
    return u === 'mm' ? m[1] / 1000 : u === 'cm' ? m[1] / 100 : +m[1];
  }
  const neg = s.startsWith('-'); if (neg) s = s.slice(1).trim();
  let ft = 0, inch = 0, m;
  if ((m = s.match(/^([\d.]+)\s*'\s*(.*)$/))) { ft = +m[1]; if (m[2].trim()) inch = parseInches(m[2].trim()); }
  else if (/("|in)\s*$/.test(s)) inch = parseInches(s);
  else { ft = parseFloat(s); if (isNaN(ft)) return NaN; }
  if (isNaN(inch)) return NaN;
  const r = (ft * 12 + inch) * IN;
  return neg ? -r : r;
}

// ------------------------------------------------------------------ parameters
// kind: len (m), frac (fraction of LOA), deg, num, kg, bool
const GROUPS = [
  { title: 'Main dimensions', open: true, items: [
    ['hull.loa', 'Length overall (LOA)', 'len', 6, 14, 'Everything along the length scales with LOA.'],
    ['hull.beam', 'Max beam (deck)', 'len', 1.8, 4.5],
    ['hull.beam_pos', 'Max beam position', 'frac', 0.3, 0.8, 'From the transom.'],
    ['hull.transom_beam', 'Transom width', 'len', 0.5, 4.0],
    ['hull.bow_beam', 'Bow width', 'len', 0.05, 2.5, 'Wide = A scow bow, narrow = Sonder bow.'],
    ['hull.plan_bow_fullness', 'Bow plan bluntness', 'num', 1.1, 5, 'Higher = fuller, squarer bow in plan.'],
    ['hull.plan_aft_exp', 'Aft plan fullness', 'num', 1, 4, 'Higher = beam carried further aft.'],
  ]},
  { title: 'Freeboard & sheer', open: true, items: [
    ['hull.fb_transom', 'Freeboard at transom', 'len', 0.1, 1.2, 'Deck edge above the design waterline.'],
    ['hull.fb_bow', 'Freeboard at bow', 'len', 0.1, 1.5],
    ['hull.sheer_sag', 'Sheer spring', 'len', -0.2, 0.3, 'How much the sheer dips amidships.'],
    ['hull.deck_crown', 'Deck crown', 'len', 0, 0.25, 'Camber at max beam.'],
  ]},
  { title: 'Rocker & bow profile', open: false, items: [
    ['hull.keel_low_z', 'Canoe body draft', 'len', -0.6, 0, 'Lowest point of the hull bottom (negative = below DWL).'],
    ['hull.keel_low_pos', 'Low point position', 'frac', 0.2, 0.8],
    ['hull.keel_transom_z', 'Bottom height at transom', 'len', -0.4, 0.3, 'Negative = immersed transom.'],
    ['hull.keel_fwd_z', 'Forward rocker', 'len', -0.3, 0.6, 'Bottom height at the bow before the upturn.'],
    ['hull.bow_rise_start', 'Bow upturn starts', 'frac', 0.6, 0.99],
    ['hull.bow_keel_z', 'Bottom of bow (stem foot)', 'len', -0.2, 1.2],
    ['hull.bow_bluntness', 'Forefoot tightness', 'num', 1.1, 6, 'Higher = tighter radius into a vertical bow face.'],
  ]},
  { title: 'Section shape', open: false, items: [
    ['hull.deadrise_transom', 'Deadrise at transom', 'deg', 0, 30],
    ['hull.deadrise_mid', 'Deadrise amidships', 'deg', 0, 30],
    ['hull.deadrise_bow', 'Deadrise forward', 'deg', 0, 45],
    ['hull.flare', 'Topside flare', 'deg', -10, 50, 'Degrees from vertical; positive flares outward.'],
    ['hull.bilge_round', 'Bilge roundness', 'num', 0, 1, '0 = hard chine, 1 = soft round bilge.'],
  ]},
  { title: 'Keel — Melges 32 (placeholder shape)', open: true, items: [
    ['keel.pos', 'Keel position (¼ chord at root)', 'len', 2, 8, 'From the transom.'],
    ['keel.draft', 'Draft', 'len', 1.0, 3.0],
    ['keel.rake', 'Fin sweep', 'deg', -10, 30, 'Positive = tip aft.'],
    ['keel.root_chord', 'Fin root chord', 'len', 0.3, 1.2],
    ['keel.tip_chord', 'Fin tip chord', 'len', 0.2, 1.0],
    ['keel.thickness', 'Fin thickness (t/c)', 'num', 0.06, 0.2],
    ['keel.bulb_length', 'Bulb length', 'len', 0.8, 2.8],
    ['keel.bulb_dia', 'Bulb diameter', 'len', 0.15, 0.5],
    ['keel.bulb_offset', 'Bulb fore/aft offset', 'len', -0.8, 0.8],
    ['keel.bulb_mass', 'Bulb mass (spec)', 'kg', 300, 1200],
  ]},
  { title: 'Rudder', open: true, items: [
    ['rudder.pos', 'Rudder stock position', 'len', -0.3, 3, 'From the transom.'],
    ['rudder.draft', 'Rudder tip below DWL', 'len', 0.6, 2.2],
    ['rudder.rake', 'Rudder rake', 'deg', -10, 20],
    ['rudder.root_chord', 'Root chord', 'len', 0.2, 0.7],
    ['rudder.tip_chord', 'Tip chord', 'len', 0.1, 0.6],
    ['rudder.thickness', 'Thickness (t/c)', 'num', 0.08, 0.18],
    ['rudder.balance', 'Balance (chord ahead of stock)', 'num', 0, 0.4],
  ]},
  { title: 'Rig — Melges 32', open: false, items: [
    ['rig.mast_pos', 'Mast position', 'len', 2, 8, 'From the transom.'],
    ['rig.mast_rake', 'Mast rake', 'deg', -3, 6],
    ['rig.mast_height', 'Mast height above deck', 'len', 8, 18],
    ['rig.boom_height', 'Gooseneck above deck', 'len', 0.3, 2],
    ['rig.boom_length', 'Boom length', 'len', 2, 7],
    ['rig.boom_droop', 'Boom angle (aft end down)', 'deg', -5, 10],
    ['rig.I', 'I (foretriangle height)', 'len', 6, 16],
    ['rig.J', 'J (foretriangle base)', 'len', 1.5, 5],
    ['rig.P', 'P (main luff)', 'len', 6, 17],
    ['rig.E', 'E (main foot)', 'len', 2, 7],
  ]},
];

const getP = (path) => path.split('.').reduce((o, k) => o[k], design);
function setP(path, v) { const ks = path.split('.'); const last = ks.pop(); ks.reduce((o, k) => o[k], design)[last] = v; }
function showVal(kind, v) {
  if (kind === 'len') return fmtLen(v);
  if (kind === 'frac') return `${(v * 100).toFixed(1)}%`;
  if (kind === 'deg') return `${v.toFixed(1)}°`;
  if (kind === 'kg') return fmtMass(v);
  return v.toFixed(2);
}
function parseVal(kind, s) {
  if (kind === 'len') return parseLen(s);
  const n = parseFloat(String(s).replace(/[%°a-z,\s]/gi, ''));
  if (isNaN(n)) return NaN;
  if (kind === 'frac') return n / 100;
  if (kind === 'kg') return units === 'imperial' ? n * LB : n;
  return n;
}
const controls = [];
function buildParams() {
  const root = $('#params'); root.innerHTML = '';
  for (const g of GROUPS) {
    const det = document.createElement('details'); det.className = 'grp'; det.open = g.open;
    det.innerHTML = `<summary>${g.title}</summary>`;
    for (const [path, label, kind, min, max, help] of g.items) {
      const div = document.createElement('div'); div.className = 'prm';
      const step = kind === 'deg' ? 0.5 : kind === 'kg' ? 1 : (max - min) / 400;
      div.innerHTML = `<div class="top"><label>${label}</label><input class="val" spellcheck="false"></div>
        <input type="range" min="${min}" max="${max}" step="${step}">${help ? `<div class="help">${help}</div>` : ''}`;
      const val = div.querySelector('.val'), rng = div.querySelector('input[type=range]'), hl = div.querySelector('.help');
      const c = { path, kind, val, rng, hl, help, min, max };
      rng.addEventListener('input', () => { setP(path, +rng.value); refreshOne(c); scheduleBuild(); });
      rng.addEventListener('change', commit);
      val.addEventListener('change', () => {
        const v = parseVal(kind, val.value);
        if (isNaN(v)) { toast('Could not read that value'); refreshOne(c); return; }
        setP(path, v); refreshOne(c); scheduleBuild(); commit();
      });
      val.addEventListener('keydown', (e) => { if (e.key === 'Enter') val.blur(); });
      controls.push(c); det.appendChild(div);
    }
    root.appendChild(det);
  }
  const extra = document.createElement('div'); extra.className = 'note';
  extra.innerHTML = `Lengths accept <b>32' 6"</b>, <b>32.5</b> (ft), <b>14"</b> or metres when metric is on.<br><br>
    Keel fin, bulb, rudder and mast-section shapes are placeholders sized from published Melges 32 data (draft 2.13 m, ~712 kg bulb, I/J/P/E). Real profiles come in step 2.`;
  root.appendChild(extra);
}
function refreshOne(c) {
  const v = getP(c.path);
  if (document.activeElement !== c.val) c.val.value = showVal(c.kind, v);
  if (v < +c.rng.min) c.rng.min = v; if (v > +c.rng.max) c.rng.max = v;
  c.rng.value = v;
  if (c.kind === 'frac' && c.hl) c.hl.textContent = `${c.help || ''} = ${fmtLen(v * design.hull.loa)}`.trim();
}
const refreshParams = () => controls.forEach(refreshOne);

// ------------------------------------------------------------------ history / build
function commit() {
  const s = JSON.stringify(design);
  if (hist[hist.length - 1] !== s) { hist.push(s); if (hist.length > 200) hist.shift(); redoStack.length = 0; }
  localStorage.setItem('boatbuilder.autosave', s);
  updateUndo();
}
function updateUndo() { $('#undoBtn').disabled = hist.length < 2; $('#redoBtn').disabled = !redoStack.length; }
function undo() { if (hist.length < 2) return; redoStack.push(hist.pop()); restore(hist[hist.length - 1]); }
function redo() { if (!redoStack.length) return; const s = redoStack.pop(); hist.push(s); restore(s); }
function restore(s) { design = JSON.parse(s); localStorage.setItem('boatbuilder.autosave', s); afterDesignChange(); updateUndo(); }
function afterDesignChange() {
  $('#designName').value = design.name || '';
  sel = Math.min(sel, design.stations.length - 1);
  refreshParams(); scheduleBuild();
}

// The whole design is rebuilt in the browser (~20 ms); slider drags coalesce to one build per frame.
let buildQueued = false;
function scheduleBuild() {
  if (buildQueued) return;
  buildQueued = true;
  requestAnimationFrame(() => {
    buildQueued = false;
    try { data = buildPayload(design); onData(); status(''); }
    catch (e) { console.error(e); status('⚠ ' + e.message); }
  });
}
let statusTimer;
function status(s) { $('#status').textContent = s; }
function toast(s, ms = 2600) { const t = $('#toast'); t.textContent = s; t.classList.add('show'); clearTimeout(statusTimer); statusTimer = setTimeout(() => t.classList.remove('show'), ms); }

// ------------------------------------------------------------------ 3D view
const v3 = $('#view3d');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(window.devicePixelRatio);
v3.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 800);
camera.up.set(0, 0, 1);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true; orbit.dampingFactor = 0.12;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f96, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-6, -10, 14); scene.add(sun);
const sun2 = new THREE.DirectionalLight(0xffffff, 0.6); sun2.position.set(10, 8, 4); scene.add(sun2);
const G = { hull: new THREE.Group(), rig: new THREE.Group(), sails: new THREE.Group(), frames: new THREE.Group(), water: new THREE.Group() };
Object.values(G).forEach((g) => scene.add(g));
const MAT = {
  hull: new THREE.MeshStandardMaterial({ color: 0x8c4a2b, roughness: 0.32, metalness: 0.05, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
  deck: new THREE.MeshStandardMaterial({ color: 0xd8c39a, roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
  lead: new THREE.MeshStandardMaterial({ color: 0x55595e, roughness: 0.5, metalness: 0.3 }),
  foil: new THREE.MeshStandardMaterial({ color: 0x24282d, roughness: 0.35 }),
  spar: new THREE.MeshStandardMaterial({ color: 0x1a1c1f, roughness: 0.45 }),
  sail: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }),
  water: new THREE.MeshBasicMaterial({ color: 0x3d8cc4, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
  frame: new THREE.LineBasicMaterial({ color: 0xf7efe2, transparent: true, opacity: 0.85 }),
  frameSel: new THREE.LineBasicMaterial({ color: 0xff7a1a }),
  wire: new THREE.LineBasicMaterial({ color: 0x333333 }),
  dwl: new THREE.LineBasicMaterial({ color: 0x1f6fa8 }),
};
function clearGroup(g) { while (g.children.length) { const o = g.children.pop(); o.geometry?.dispose(); } }
function gridGeom(rows, cols, pos) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const idx = [];
  for (let i = 0; i < rows - 1; i++) for (let j = 0; j < cols - 1; j++) {
    const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  geo.setIndex(idx); geo.computeVertexNormals(); return geo;
}
function fanGeom(ring) {
  const n = ring.length / 3; let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += ring[3 * i]; cy += ring[3 * i + 1]; cz += ring[3 * i + 2]; }
  const pos = [...ring, cx / n, cy / n, cz / n], idx = [];
  for (let i = 0; i < n; i++) idx.push(n, i, (i + 1) % n);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals(); return geo;
}
function meshGeom(p) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p.pos, 3)); geo.setIndex(p.idx); geo.computeVertexNormals(); return geo;
}
const line = (pts, mat) => new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(...p))), mat);

function build3D() {
  Object.values(G).forEach(clearGroup);
  const d = data;
  G.hull.add(new THREE.Mesh(gridGeom(d.hull.rows, d.hull.cols, d.hull.pos), MAT.hull));
  G.hull.add(new THREE.Mesh(gridGeom(d.deck.rows, d.deck.cols, d.deck.pos), MAT.deck));
  d.ends.forEach((r) => G.hull.add(new THREE.Mesh(fanGeom(r), MAT.hull)));
  G.hull.add(new THREE.Mesh(meshGeom(d.parts.keel_fin), MAT.foil));
  G.hull.add(new THREE.Mesh(meshGeom(d.parts.keel_bulb), MAT.lead));
  G.hull.add(new THREE.Mesh(meshGeom(d.parts.rudder), MAT.foil));
  G.rig.add(new THREE.Mesh(meshGeom(d.parts.mast), MAT.spar));
  G.rig.add(new THREE.Mesh(meshGeom(d.parts.boom), MAT.spar));
  Object.values(d.rig_lines).forEach((l) => G.rig.add(line(l, MAT.wire)));
  for (const s of Object.values(d.sails)) {
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(s.flat(), 3)); geo.computeVertexNormals();
    G.sails.add(new THREE.Mesh(geo, MAT.sail));
  }
  // frames
  d.stations.forEach((st, i) => {
    const c = st.curve, pts = [];
    for (let k = c.length / 2 - 1; k >= 0; k--) pts.push([st.x, -c[2 * k], c[2 * k + 1]]);
    for (let k = 1; k < c.length / 2; k++) pts.push([st.x, c[2 * k], c[2 * k + 1]]);
    for (let q = 1; q >= -1; q -= 0.125) pts.push([st.x, st.Y * q, st.zs + st.crown * (1 - q * q)]);
    const l = line(pts, i === sel ? MAT.frameSel : MAT.frame); l.renderOrder = 2; G.frames.add(l);
  });
  // water
  const L = design.hull.loa;
  const F = d.float, wp = new THREE.Mesh(new THREE.PlaneGeometry(L * 2.2, L * 1.4), MAT.water);
  wp.position.set(F.xr, 0, F.h); wp.rotation.y = -Math.atan(F.th); G.water.add(wp);
  applyToggles();
}
function applyToggles() {
  G.sails.visible = $('#showSails').checked;
  G.water.visible = $('#showWater').checked;
  G.frames.visible = $('#showFrames').checked;
}
['#showSails', '#showWater', '#showFrames'].forEach((s) => $(s).addEventListener('change', applyToggles));

function setView(v) {
  const L = design.hull.loa, tgt = new THREE.Vector3(L / 2, 0, -0.2), dist = L * 1.75;
  const dirs = { iso: [0.55, -0.95, 0.5], profile: [0, -1, 0.0001], plan: [0, -0.0001, 1], bow: [1, 0, 0.12], stern: [-1, 0, 0.12] };
  const dv = new THREE.Vector3(...dirs[v]).normalize();
  orbit.target.copy(tgt); camera.position.copy(tgt).addScaledVector(dv, dist); orbit.update();
}
document.querySelectorAll('#viewBtns button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.v)));
function resize3D() {
  const w = v3.clientWidth, h = v3.clientHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}
(function loop() { requestAnimationFrame(loop); orbit.update(); renderer.render(scene, camera); })();

// ------------------------------------------------------------------ readout
function kv(k, v, warn) { return `<div class="kv${warn ? ' warn' : ''}"><span>${k}</span><span>${v}</span></div>`; }
function updateReadout() {
  const h = data.hydro, b = data.balance, k = design.keel, F = data.float;
  const lead = b.lead_pct, leadWarn = lead < 3 || lead > 20;
  const bulbErr = Math.abs(b.bulb_mass_from_volume - k.bulb_mass) / k.bulb_mass > 0.1;
  const sink = F.h + F.th * (design.hull.loa / 2 - F.xr);
  const trim = F.trim_deg, trimTxt = Math.abs(trim) < 0.05 ? 'level' : `${Math.abs(trim).toFixed(2)}° ${trim > 0 ? 'bow up' : 'bow down'}`;
  $('#readout').innerHTML = `
    <h4>Floating at the estimated weight · ${design.weights.condition === 'sailing' ? 'sailing' : 'light ship'}</h4>
    ${kv('Weight (see Weights tab)', fmtMass(F.weight))}
    ${kv(sink >= 0 ? 'Sits deeper than sketch' : 'Sits higher than sketch', fmtLen(Math.abs(sink)))}
    ${kv('Trim', trimTxt)}
    ${kv('Lowest freeboard', fmtLen(F.freeboard_min), F.freeboard_min < 0.15)}
    ${kv('Draft (keel)', fmtLen(F.draft))}
    ${kv('LWL', fmtLen(F.lwl || 0))}
    ${kv('Beam at waterline', fmtLen(F.bwl || 0))}
    ${kv('Prismatic Cp', (F.cp || 0).toFixed(3))}
    ${kv('Wetted surface (canoe)', fmtArea(F.wetted || 0))}
    ${kv('LCB = LCG from transom', fmtLen(F.lcb || 0))}
    ${kv('GM (initial)', fmtLen(F.gm_small || 0))}
    ${kv('Disp/length ratio', (F.disp_len || 0).toFixed(0))}
    ${F.converged ? '' : '<div class="warn">Could not find a floating position: the boat may be too heavy for this hull.</div>'}
    <h4>Rig & balance</h4>
    ${kv('Sail area (main + jib)', fmtArea(b.sail_total))}
    ${kv('SA / displacement', b.sa_disp.toFixed(1))}
    ${kv('CE from transom', fmtLen(b.ce_x))}
    ${kv('CLR from transom', fmtLen(b.clr_x))}
    ${kv('Lead (CE ahead of CLR)', `${fmtLen(b.lead)} · ${lead.toFixed(1)}% LWL`, leadWarn)}
    <h4>Keel</h4>
    ${kv('Bulb mass (lead, from shape)', fmtMass(b.bulb_mass_from_volume), bulbErr)}
    ${kv('Bulb mass (spec)', fmtMass(k.bulb_mass))}
    <h4>At the sketch waterline</h4>
    ${kv('Displacement', fmtMass(h.total_mass || 0))}
    ${kv('LWL', fmtLen(h.lwl || 0))}`;
}

// ------------------------------------------------------------------ 2D views
const cv = $('#c2d');
let ctx = cv.getContext('2d');
const off = document.createElement('canvas');
function offCtx() {
  off.width = cv.width; off.height = cv.height;
  const c = off.getContext('2d'), dpr = window.devicePixelRatio;
  c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, off.width, off.height); return c;
}
const V = {}; // per-tab view transforms {s, ox, oy}
const sketchImg = new Image(); sketchImg.src = 'sketch.jpg'; sketchImg.onload = () => draw2D();
const W2S = (v, x, z) => [v.ox + x * v.s, v.oy - z * v.s];
const S2W = (v, X, Y) => [(X - v.ox) / v.s, (v.oy - Y) / v.s];
function size2D() {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio;
  cv.width = Math.max(1, r.width * dpr); cv.height = Math.max(1, r.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function fit(t, x0, x1, z0, z1, pad = 30) {
  const r = cv.getBoundingClientRect();
  const s = Math.min((r.width - 2 * pad) / (x1 - x0), (r.height - 2 * pad) / (z1 - z0));
  V[t] = { s, ox: r.width / 2 - s * (x0 + x1) / 2, oy: r.height / 2 + s * (z0 + z1) / 2 };
}
function bounds(t) {
  const L = design.hull.loa, d = data;
  const sheerMax = Math.max(...d.lines.deck_cl), Ymax = Math.max(...d.stations.map((s) => s.Y));
  const zmin = Math.min(...d.lines.keel);
  if (t === 'section' || t === 'body') return [-Ymax * 1.08, Ymax * 1.08, zmin - 0.08, sheerMax + 0.1];
  if (t === 'profile') return [-0.4, L + 0.4, -design.keel.draft - 0.15, sheerMax + 0.5];
  if (t === 'profile_all') return [-0.6, L + 0.6, -design.keel.draft - 0.2, sheerMax + design.rig.mast_height + 0.3];
  if (t === 'plan') return [-0.4, L + 0.4, -Ymax * 1.1, Ymax * 1.1];
}
function ensureFit(t) { if (!V[t]) { const b = bounds(t); fit(t, ...b); } }

function gridLines(v) {
  const r = cv.getBoundingClientRect();
  const step = units === 'imperial' ? 0.3048 : 0.5;
  let st = step; while (st * v.s < 22) st *= 2; while (st * v.s > 140) st /= 2;
  const [x0, z1] = S2W(v, 0, 0), [x1, z0] = S2W(v, r.width, r.height);
  ctx.strokeStyle = '#efece6'; ctx.lineWidth = 1; ctx.beginPath();
  for (let x = Math.ceil(x0 / st) * st; x < x1; x += st) { const X = W2S(v, x, 0)[0]; ctx.moveTo(X, 0); ctx.lineTo(X, r.height); }
  for (let z = Math.ceil(z0 / st) * st; z < z1; z += st) { const Y = W2S(v, 0, z)[1]; ctx.moveTo(0, Y); ctx.lineTo(r.width, Y); }
  ctx.stroke();
  ctx.fillStyle = '#8a8f96'; ctx.font = '11px -apple-system, sans-serif';
  ctx.fillText(`grid ${units === 'imperial' ? ftin(st) : st.toFixed(st < 0.1 ? 3 : 2) + ' m'}`, 8, r.height - 8);
}
function poly(v, pts, close, stroke, width = 1, dash = null, fill = null) {
  if (pts.length < 2) return;
  ctx.beginPath();
  pts.forEach(([x, z], i) => { const [X, Y] = W2S(v, x, z); i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
  if (close) ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.setLineDash(dash || []); ctx.stroke(); ctx.setLineDash([]); }
}
const pairs = (flat) => { const o = []; for (let i = 0; i < flat.length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
function hline(v, z, color, dash) { const r = cv.getBoundingClientRect(); const Y = W2S(v, 0, z)[1]; ctx.strokeStyle = color; ctx.setLineDash(dash || []); ctx.beginPath(); ctx.moveTo(0, Y); ctx.lineTo(r.width, Y); ctx.stroke(); ctx.setLineDash([]); }
function vline(v, x, color, dash) { const r = cv.getBoundingClientRect(); const X = W2S(v, x, 0)[0]; ctx.strokeStyle = color; ctx.setLineDash(dash || []); ctx.beginPath(); ctx.moveTo(X, 0); ctx.lineTo(X, r.height); ctx.stroke(); ctx.setLineDash([]); }
function dot(v, x, z, r, fill, stroke) { const [X, Y] = W2S(v, x, z); ctx.beginPath(); ctx.arc(X, Y, r, 0, Math.PI * 2); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke(); } }
function label(v, x, z, text, color = '#555', dx = 4, dy = -4) { const [X, Y] = W2S(v, x, z); ctx.fillStyle = color; ctx.font = '11px -apple-system, sans-serif'; ctx.fillText(text, X + dx, Y + dy); }

function sectionPts(st) {
  const c = pairs(st.curve);
  return { stbd: c, port: c.map(([y, z]) => [-y, z]) };
}
function draw2D() {
  if (!data || tab === 'weights' || tab === 'strength') return;
  const r = cv.getBoundingClientRect();
  ctx.clearRect(0, 0, r.width, r.height);
  ensureFit(tab);
  const v = V[tab];
  gridLines(v);
  if (tab === 'section') drawSection(v);
  else if (tab === 'profile') drawProfile(v);
  else if (tab === 'plan') drawPlan(v);
  else drawBody(v);
}

function drawSection(v) {
  const st = data.stations[sel];
  hline(v, 0, '#2f7fb5'); vline(v, 0, '#c8c3b8', [4, 4]);
  data.stations.forEach((o, i) => {
    if (i === sel) return;
    const { stbd, port } = sectionPts(o), near = Math.abs(i - sel) === 1;
    poly(v, port, false, near ? '#b7b2a8' : '#e3dfd7', 1); poly(v, stbd, false, near ? '#b7b2a8' : '#e3dfd7', 1);
  });
  const { stbd, port } = sectionPts(st);
  const deck = []; for (let q = -1; q <= 1.0001; q += 0.05) deck.push([st.Y * q, st.zs + st.crown * (1 - q * q)]);
  poly(v, [...port.slice().reverse(), ...stbd.slice(1), ...deck.slice().reverse()], true, null, 1, null, 'rgba(140,74,43,0.08)');
  poly(v, port, false, '#1d232b', 2); poly(v, stbd, false, '#1d232b', 2); poly(v, deck, false, '#8a6d3b', 1.2, [5, 4]);
  const P = pairs(st.pts), B = pairs(st.base);
  for (let j = 0; j < 6; j++) {
    const [y, z] = P[j];
    if (j === 0 || j === 5) { const [X, Y] = W2S(v, y, z); ctx.fillStyle = '#6b7280'; ctx.fillRect(X - 4, Y - 4, 8, 8); continue; }
    const [du, dv] = st.d[j - 1];
    if (Math.abs(du) + Math.abs(dv) > 1e-4) {
      const by = B[j][0] * st.Y, bz = st.zk + B[j][1] * st.D;
      dot(v, by, bz, 3.5, null, '#c9a27f'); poly(v, [[by, bz], [y, z]], false, '#c9a27f', 1, [2, 3]);
    }
    dot(v, y, z, drag && drag.j === j ? 7 : 6, '#ff7a1a', '#7a2d05');
    dot(v, -y, z, 3, '#ffb27a');
    label(v, y, z, `P${j}`, '#7a2d05', 8, -6);
  }
  label(v, -st.Y, 0, 'DWL', '#2f7fb5', -2, -5);
  const r = cv.getBoundingClientRect();
  ctx.fillStyle = '#1d232b'; ctx.font = '600 13px -apple-system, sans-serif';
  ctx.fillText(`Frame ${sel} · ${fmtLen(st.x)} from transom (${(st.pos * 100).toFixed(1)}% LOA)`, 12, 20);
  ctx.font = '11px -apple-system, sans-serif'; ctx.fillStyle = '#6b7280';
  ctx.fillText('Looking forward: port on the left. Grey = other frames.', 12, 36);
}

function sketchTransform() {
  const s = design.sketch, k = sketchImg.naturalWidth / s.ref_width;
  const [ax, ay] = s.transom_px, [bx, by] = s.bow_px;
  const qx = bx - ax, qz = -(by - ay), lp = Math.hypot(qx, qz), th = Math.atan2(qz, qx);
  const Lt = s.stretch_to_loa ? design.hull.loa : s.sketch_loa, sc = Lt / lp;
  const c = Math.cos(-th), sn = Math.sin(-th);
  // design = sc * R(-th) * (q - qA),  q = (px, -py)
  // x = sc*(c*(px-ax) - sn*(-(py-ay)));  z = sc*(sn*(px-ax) + c*(-(py-ay)))
  return { k, a: sc * c, b: sc * sn, cc: sc * sn, d: -sc * c, ax, ay, nx: s.nudge_x, nz: s.nudge_z };
}
function drawSketch(v) {
  const s = design.sketch;
  if (!s.show || !sketchImg.complete || !sketchImg.naturalWidth) return;
  const T = sketchTransform(), dpr = window.devicePixelRatio;
  ctx.save();
  ctx.globalAlpha = s.opacity;
  // screen = W2S(design(pixel)); compose affine
  // x = a*(px-ax) + cc*(py-ay) + nx ; z = b*(px-ax) + d*(py-ay) + nz   (with b = sc*sn, cc = sc*sn, d = -sc*c)
  const a = T.a, cc = T.cc, b = T.b, d = T.d;
  const X = (px, py) => v.ox + v.s * (a * (px - T.ax) + cc * (py - T.ay) + T.nx);
  const Y = (px, py) => v.oy - v.s * (b * (px - T.ax) + d * (py - T.ay) + T.nz);
  const e = X(0, 0), f = Y(0, 0);
  ctx.setTransform(dpr * (X(1, 0) - e), dpr * (Y(1, 0) - f), dpr * (X(0, 1) - e), dpr * (Y(0, 1) - f), dpr * e, dpr * f);
  ctx.scale(1 / T.k, 1 / T.k);
  ctx.drawImage(sketchImg, 0, 0);
  ctx.restore();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function projFill(v, part, axisA, axisB, fill) {
  // fill each projected triangle on its own: front and back faces would cancel in one path
  const p = part.pos, idx = part.idx; ctx.fillStyle = fill; ctx.strokeStyle = fill; ctx.lineWidth = 0.5;
  for (let i = 0; i < idx.length; i += 3) {
    ctx.beginPath();
    for (let k = 0; k < 3; k++) { const n = idx[i + k] * 3; const [X, Y] = W2S(v, p[n + axisA], p[n + axisB]); k ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); }
    ctx.closePath(); ctx.fill(); ctx.stroke();
  }
}
function drawProfile(v) {
  drawSketch(v);
  const l = data.lines, x = l.x, L = design.hull.loa, F = data.float;
  hline(v, 0, '#9ec2dc', [6, 4]);
  poly(v, [[-1, F.h + F.th * (-1 - F.xr)], [L + 1, F.h + F.th * (L + 1 - F.xr)]], false, '#2f7fb5', 1.6);
  label(v, L + 0.3, F.h + F.th * (L + 0.3 - F.xr), 'floating WL', '#2f7fb5', 4, -5);
  const keel = x.map((xi, i) => [xi, l.keel[i]]), sheer = x.map((xi, i) => [xi, l.sheer[i]]), dcl = x.map((xi, i) => [xi, l.deck_cl[i]]);
  poly(v, [...keel, ...dcl.slice().reverse()], true, null, 1, null, 'rgba(140,74,43,0.05)');
  l.buttocks.forEach((b) => poly(v, x.map((xi, i) => b.z[i] == null ? null : [xi, b.z[i]]).filter(Boolean), false, '#b9a48a', 1, [5, 4]));
  data.stations.forEach((st, i) => {
    poly(v, [[st.x, st.zk], [st.x, st.zs + st.crown]], false, i === sel ? '#ff7a1a' : '#cfc7b8', i === sel ? 2 : 1);
    label(v, st.x, st.zs + st.crown, `${i}`, i === sel ? '#c2410c' : '#9a9384', -3, -6);
  });
  poly(v, keel, false, '#1d232b', 2); poly(v, sheer, false, '#1d232b', 1.6); poly(v, dcl, false, '#8a6d3b', 1, [5, 4]);
  poly(v, [keel[0], dcl[0]], false, '#1d232b', 2); poly(v, [keel[keel.length - 1], dcl[dcl.length - 1]], false, '#1d232b', 2);
  // appendages + spars drawn opaque off-screen, then laid over at 70% so the sketch shows through
  const main = ctx; ctx = offCtx();
  projFill(v, data.parts.keel_fin, 0, 2, '#2a2e33');
  projFill(v, data.parts.keel_bulb, 0, 2, '#5b6066');
  projFill(v, data.parts.rudder, 0, 2, '#2a2e33');
  projFill(v, data.parts.mast, 0, 2, '#1a1c1f');
  projFill(v, data.parts.boom, 0, 2, '#1a1c1f');
  ctx = main; ctx.save(); ctx.globalAlpha = 0.7; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(off, 0, 0); ctx.restore();
  if (design.rig.show_sails !== false && $('#showSails').checked) Object.values(data.sails).forEach((s) => poly(v, s.map((p) => [p[0], p[2]]), true, '#9aa3ad', 1, null, 'rgba(160,175,190,0.12)'));
  poly(v, data.rig_lines.forestay.map((p) => [p[0], p[2]]), false, '#555', 1);
  const b = data.balance;
  dot(v, b.ce_x, b.ce_z, 5, '#fff', '#0f5e8c'); label(v, b.ce_x, b.ce_z, 'CE', '#0f5e8c', 8, 4);
  dot(v, b.clr_x, b.clr_z, 5, '#fff', '#c2410c'); label(v, b.clr_x, b.clr_z, 'CLR', '#c2410c', 8, 4);
  label(v, -0.3, 0, 'DWL', '#2f7fb5', 0, -5);
  ctx.fillStyle = '#1d232b'; ctx.font = '600 13px -apple-system, sans-serif';
  ctx.fillText(`Profile · LOA ${fmtLen(L)} · dashed = buttocks`, 12, 20);
}
function drawPlan(v) {
  const l = data.lines, x = l.x;
  vline(v, 0, '#eee'); hline(v, 0, '#c8c3b8', [4, 4]);
  const hb = x.map((xi, i) => [xi, l.half_beam[i]]);
  if (design.deck_plan.some((k) => k.w)) poly(v, x.map((xi, i) => [xi, l.half_beam_base[i]]), false, '#a89f90', 1, [5, 4]);
  poly(v, [...hb, ...hb.slice().reverse().map(([a, b]) => [a, -b])], true, '#1d232b', 1.8, null, 'rgba(216,195,154,0.25)');
  l.waterlines.forEach((w) => {
    const pts = x.map((xi, i) => w.y[i] == null ? null : [xi, -w.y[i]]).filter(Boolean);
    poly(v, pts, false, w.z === 0 ? '#2f7fb5' : '#9ec2dc', w.z === 0 ? 1.8 : 1, w.z === 0 ? null : [5, 4]);
  });
  data.stations.forEach((st, i) => poly(v, [[st.x, -st.Y], [st.x, st.Y]], false, i === sel ? '#ff7a1a' : '#cfc7b8', i === sel ? 2 : 1));
  const k = design.keel, r = design.rudder, m = design.rig;
  poly(v, [[k.pos + k.root_chord * 0.25, 0], [k.pos - k.root_chord * 0.75, 0]], false, '#24282d', 5);
  poly(v, [[r.pos + r.root_chord * r.balance, 0], [r.pos - r.root_chord * (1 - r.balance), 0]], false, '#24282d', 4);
  dot(v, m.mast_pos, 0, 5, '#1a1c1f');
  label(v, m.mast_pos, 0, 'mast', '#333', 7, -7); label(v, k.pos, 0, 'keel', '#333', -12, 16); label(v, r.pos, 0, 'rudder', '#333', -16, 16);
  ctx.fillStyle = '#1d232b'; ctx.font = '600 13px -apple-system, sans-serif';
  data.lines.deck_plan.forEach((k, i) => {
    poly(v, [[k.x, k.base], [k.x, k.y]], false, '#ffb37a', 1);
    dot(v, k.x, k.y, i === planSel ? 7 : 5.5, i === planSel ? '#ff7a1a' : '#fff', '#ff7a1a');
  });
  ctx.fillText('Plan · deck edge: drag the orange points, double-click the edge to add one · waterlines on the lower half (blue = DWL)', 12, 20);
}
function drawBody(v) {
  hline(v, 0, '#2f7fb5'); vline(v, 0, '#c8c3b8');
  const l = data.lines;
  l.waterlines.forEach((w) => w.z !== 0 && hline(v, w.z, '#e1eef7', [3, 4]));
  data.stations.forEach((st, i) => {
    const c = pairs(st.curve), fwd = st.pos >= 0.5;
    const pts = fwd ? c : c.map(([y, z]) => [-y, z]);
    poly(v, pts, false, i === sel ? '#ff7a1a' : '#1d232b', i === sel ? 2.2 : 1.1);
    const e = pts[pts.length - 1]; label(v, e[0], e[1], `${i}`, '#888', fwd ? 4 : -12, -3);
  });
  ctx.fillStyle = '#1d232b'; ctx.font = '600 13px -apple-system, sans-serif';
  ctx.fillText('Body plan · aft frames left, forward frames right', 12, 20);
}

// ---- 2D interaction
let drag = null, pan = null;
function mouseW(e) { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
cv.addEventListener('wheel', (e) => {
  e.preventDefault(); const v = V[tab]; if (!v) return;
  const [X, Y] = mouseW(e), f = Math.exp(-e.deltaY * 0.0015);
  v.ox = X - (X - v.ox) * f; v.oy = Y - (Y - v.oy) * f; v.s *= f; draw2D();
}, { passive: false });
cv.addEventListener('pointerdown', (e) => {
  cv.setPointerCapture?.(e.pointerId);
  const v = V[tab]; if (!v || !data) return;
  const [X, Y] = mouseW(e);
  if (tab === 'plan' && e.button === 0) {
    const i = data.lines.deck_plan.findIndex((k) => { const [sx, sy] = W2S(v, k.x, k.y); return Math.hypot(sx - X, sy - Y) < 11; });
    if (i >= 0) { drag = { plan: i }; planSel = i; draw2D(); renderSide(); return; }
  }
  if (tab === 'section' && e.button === 0) {
    const P = pairs(data.stations[sel].pts);
    for (let j = 1; j <= 4; j++) for (const sgn of [1, -1]) {
      const [sx, sy] = W2S(v, sgn * P[j][0], P[j][1]);
      if (Math.hypot(sx - X, sy - Y) < 10) { drag = { j }; return; }
    }
  }
  pan = { X, Y, ox: v.ox, oy: v.oy, moved: false };
});
window.addEventListener('pointermove', (e) => {
  const v = V[tab]; if (!v) return;
  const [X, Y] = mouseW(e);
  if (drag && drag.plan != null) {
    const [x, y] = S2W(v, X, Y), K = design.deck_plan, i = drag.plan, n = K.length;
    if (i > 0 && i < n - 1) K[i].pos = +Math.min(K[i + 1].pos - 0.01, Math.max(K[i - 1].pos + 0.01, x / design.hull.loa)).toFixed(5);
    const base = data.hullModel.baseHalfBeam(K[i].pos);
    K[i].w = +Math.min(2, Math.max(-0.9, Math.abs(y) / base - 1)).toFixed(5);
    scheduleBuild(); return;
  }
  if (drag) {
    const st = data.stations[sel], [y, z] = S2W(v, X, Y);
    const B = pairs(st.base)[drag.j];
    const u = Math.max(0, Math.abs(y)) / st.Y, w = (z - st.zk) / st.D;
    const dd = [+(u - B[0]).toFixed(5), +(w - B[1]).toFixed(5)];
    design.stations[sel].d[drag.j - 1] = dd; st.d[drag.j - 1] = dd;
    st.pts[2 * drag.j] = Math.abs(y); st.pts[2 * drag.j + 1] = z;
    draw2D(); scheduleBuild(); return;
  }
  if (pan) {
    if (Math.hypot(X - pan.X, Y - pan.Y) > 3) pan.moved = true;
    v.ox = pan.ox + X - pan.X; v.oy = pan.oy + Y - pan.Y; draw2D();
  }
});
window.addEventListener('pointerup', (e) => {
  if (drag) { drag = null; commit(); renderSide(); return; }
  if (pan && !pan.moved && (tab === 'profile' || tab === 'plan' || tab === 'body')) pickStation(e);
  pan = null;
});
cv.addEventListener('dblclick', (e) => {
  if (tab !== 'plan' || !data) return;
  const v = V.plan, [X, Y] = mouseW(e), [x] = S2W(v, X, Y), t = x / design.hull.loa;
  if (!(t > 0.005 && t < 0.995)) return;
  const y = data.hullModel.halfBeam(t), [, sy] = W2S(v, x, y);
  if (Math.abs(sy - Y) > 14) { toast('Double-click on the deck edge (the upper outline) to add a point there'); return; }
  addPlanPoint(t);
});
function addPlanPoint(t) {
  const K = design.deck_plan;
  if (K.some((k) => Math.abs(k.pos - t) < 0.01)) { toast('There is already a deck point there'); return; }
  K.push({ pos: +t.toFixed(5), w: +(data.hullModel.planScale(t) - 1).toFixed(5) });
  K.sort((a, b) => a.pos - b.pos); planSel = K.findIndex((k) => Math.abs(k.pos - t) < 1e-5);
  commit(); scheduleBuild();
}
function deletePlanPoint(i) {
  const K = design.deck_plan;
  if (i <= 0 || i >= K.length - 1) { toast('The transom and bow points stay; set them to the slider shape with Reset'); return; }
  K.splice(i, 1); planSel = -1; commit(); scheduleBuild();
}
function pickStation(e) {
  const v = V[tab], [X, Y] = mouseW(e); let best = -1, bd = 8;
  data.stations.forEach((st, i) => {
    if (tab === 'body') {
      const fwd = st.pos >= 0.5;
      pairs(st.curve).forEach(([y, z]) => { const [sx, sy] = W2S(v, fwd ? y : -y, z); const dd = Math.hypot(sx - X, sy - Y); if (dd < bd) { bd = dd; best = i; } });
    } else { const dd = Math.abs(W2S(v, st.x, 0)[0] - X); if (dd < bd) { bd = dd; best = i; } }
  });
  if (best >= 0) selectStation(best);
}
function selectStation(i) { sel = Math.max(0, Math.min(design.stations.length - 1, i)); build3D(); draw2D(); renderSide(); }

// ---- side panel
function renderSide() {
  const side = $('#side2d');
  if (!data) return;
  if (tab === 'section' || tab === 'body') {
    const st = data.stations[sel], ds = design.stations[sel], n = design.stations.length;
    const P = pairs(st.pts), end = sel === 0 || sel === n - 1;
    side.innerHTML = `<h4>Frame</h4>
      <div class="row"><button id="fPrev">◀</button><select id="fSel">${design.stations.map((s, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>Frame ${i} · ${(s.pos * 100).toFixed(1)}%</option>`).join('')}</select><button id="fNext">▶</button></div>
      <div class="row">At <input id="fPos" value="${esc(fmtLen(st.x))}" ${end ? 'disabled' : ''} style="width:100px"> from transom</div>
      <table><tr><th></th><th>half-breadth</th><th>height</th></tr>
      ${P.map(([y, z], j) => `<tr><td>P${j}</td>${j === 0 || j === 5
        ? `<td>${fmtLen(y)}</td><td>${fmtLen(z)}</td>`
        : `<td><input data-j="${j}" data-a="0" value="${esc(fmtLen(y))}"></td><td><input data-j="${j}" data-a="1" value="${esc(fmtLen(z))}"></td>`}</tr>`).join('')}
      </table>
      <div class="muted">P0 is set by the rocker line and P5 by the sheer and beam. Drag the orange points or type values. Heights are from the DWL.</div>
      <h4 style="margin-top:10px">Frames</h4>
      <div class="row"><button id="fReset">Reset this frame</button><button id="fDel" ${end ? 'disabled' : ''}>Delete</button></div>
      <div class="row">Add at <input id="fAddPos" placeholder="${esc(units === 'imperial' ? "e.g. 7' 6\"" : 'e.g. 2.3')}" style="width:90px"><button id="fAdd">Add</button></div>
      <div class="row"><button id="fMid" title="Insert a frame halfway between every pair">Add midway frames</button></div>
      <div class="row"><button id="fResetAll">Reset all frame edits</button></div>
      <div class="muted">Edits are stored relative to the slider shape, so they move with LOA and beam changes, and blend smoothly into the neighbouring frames. ← → keys change frame.</div>`;
    $('#fPrev').onclick = () => selectStation(sel - 1);
    $('#fNext').onclick = () => selectStation(sel + 1);
    $('#fSel').onchange = (e) => selectStation(+e.target.value);
    $('#fPos').onchange = (e) => {
      const x = parseLen(e.target.value), L = design.hull.loa;
      const lo = design.stations[sel - 1].pos, hi = design.stations[sel + 1].pos, p = x / L;
      if (isNaN(x) || p <= lo + 1e-4 || p >= hi - 1e-4) { toast('A frame has to stay between its neighbours. Add a new frame instead.'); renderSide(); return; }
      ds.pos = +p.toFixed(6); commit(); scheduleBuild();
    };
    side.querySelectorAll('td input').forEach((inp) => inp.onchange = () => {
      const j = +inp.dataset.j, a = +inp.dataset.a, val = parseLen(inp.value);
      if (isNaN(val)) { toast('Could not read that value'); renderSide(); return; }
      const B = pairs(st.base)[j], cur = P[j].slice(); cur[a] = val;
      ds.d[j - 1] = [cur[0] / st.Y - B[0], (cur[1] - st.zk) / st.D - B[1]];
      commit(); scheduleBuild();
    });
    $('#fReset').onclick = () => { ds.d = [[0, 0], [0, 0], [0, 0], [0, 0]]; commit(); scheduleBuild(); };
    $('#fResetAll').onclick = () => { design.stations.forEach((s) => s.d = [[0, 0], [0, 0], [0, 0], [0, 0]]); commit(); scheduleBuild(); };
    if (!end) $('#fDel').onclick = () => { design.stations.splice(sel, 1); sel = Math.min(sel, design.stations.length - 1); commit(); scheduleBuild(); };
    $('#fAdd').onclick = () => { const x = parseLen($('#fAddPos').value); if (isNaN(x)) { toast('Type a distance from the transom'); return; } addStation(x / design.hull.loa); };
    $('#fMid').onclick = () => {
      const S = design.stations, out = [];
      for (let i = 0; i < S.length; i++) { out.push(S[i]); if (i < S.length - 1) out.push(interpStation(S[i], S[i + 1], (S[i].pos + S[i + 1].pos) / 2)); }
      design.stations = out; sel *= 2; commit(); scheduleBuild();
    };
  } else if (tab === 'profile') {
    const s = design.sketch;
    side.innerHTML = `<h4>Sketch overlay</h4>
      <div class="row"><label><input type="checkbox" id="skShow" ${s.show ? 'checked' : ''}> Show sketch</label></div>
      <div class="row">Opacity <input type="range" id="skOp" min="0.05" max="1" step="0.05" value="${s.opacity}"></div>
      <div class="row"><label><input type="checkbox" id="skStretch" ${s.stretch_to_loa ? 'checked' : ''}> Scale sketch with LOA</label></div>
      <div class="row">Nudge fore/aft <input id="skNx" value="${esc(fmtLen(s.nudge_x))}" style="width:80px"></div>
      <div class="row">Nudge up/down <input id="skNz" value="${esc(fmtLen(s.nudge_z))}" style="width:80px"></div>
      <div class="muted">The sketch is pinned at the transom on its waterline and at the bow. With scaling on it stretches to the current LOA so you can compare proportions; off, it stays at 32'.</div>
      <h4 style="margin-top:10px">View</h4>
      <div class="row"><button id="fitHull">Fit hull</button><button id="fitAll">Fit with rig</button></div>
      <div class="muted">Click a frame line to select it. Scroll to zoom, drag to pan.</div>`;
    const upd = () => { commit(); draw2D(); };
    $('#skShow').onchange = (e) => { s.show = e.target.checked; upd(); };
    $('#skOp').oninput = (e) => { s.opacity = +e.target.value; draw2D(); };
    $('#skOp').onchange = upd;
    $('#skStretch').onchange = (e) => { s.stretch_to_loa = e.target.checked; upd(); };
    $('#skNx').onchange = (e) => { const x = parseLen(e.target.value); if (!isNaN(x)) s.nudge_x = x; upd(); renderSide(); };
    $('#skNz').onchange = (e) => { const x = parseLen(e.target.value); if (!isNaN(x)) s.nudge_z = x; upd(); renderSide(); };
    $('#fitHull').onclick = () => { fit('profile', ...bounds('profile')); draw2D(); };
    $('#fitAll').onclick = () => { fit('profile', ...bounds('profile_all')); draw2D(); };
  } else {
    const K = design.deck_plan, P = data.lines.deck_plan, n = K.length;
    side.innerHTML = `<h4>Deck edge in plan</h4>
      <table class="dp"><tr><th></th><th>From transom</th><th>Half-breadth</th><th></th></tr>
      ${P.map((k, i) => `<tr class="${i === planSel ? 'on' : ''}" data-i="${i}"><td>${i === 0 ? 'Transom' : i === n - 1 ? 'Bow' : i}</td>
        <td>${i === 0 || i === n - 1 ? fmtLen(k.x) : `<input data-f="x" value="${esc(fmtLen(k.x))}">`}</td>
        <td><input data-f="y" value="${esc(fmtLen(k.y))}"></td>
        <td>${i === 0 || i === n - 1 ? '' : `<button class="x" data-del="${i}" title="Remove this point">×</button>`}</td></tr>`).join('')}</table>
      <div class="muted">Widest deck: ${(() => { const hb = data.lines.half_beam; let i = 0; hb.forEach((v, k) => { if (v > hb[i]) i = k; }); return `${fmtLen(2 * hb[i])} at ${fmtLen(data.lines.x[i])} from the transom`; })()}${design.deck_plan.some((k) => k.w) ? ` (the beam slider gives ${fmtLen(design.hull.beam)})` : ''}.</div>
      <div class="row">Add at <input id="dpAdd" placeholder="${esc(units === 'imperial' ? "e.g. 27' 0\"" : 'e.g. 8.2')}" style="width:90px"><button id="dpAddB">Add</button></div>
      <div class="row"><button id="dpReset">Reset deck plan to the sliders</button></div>
      <div class="muted">Drag an orange point sideways to widen or narrow the deck there, or fore and aft to move it. The edge blends smoothly between points; the dashed line is the shape from the sliders. Each frame widens or narrows in proportion, so the frame shapes you drew keep their form. Changes are stored as a percentage, so they follow beam and LOA changes. Select a point and press Delete to remove it.</div>
      <h4 style="margin-top:10px">Waterlines</h4><div class="muted">Lower half: design waterline in blue, others dashed every ${units === 'imperial' ? '≈4"' : '10 cm'}. Click a frame line to select it.</div>`;
    side.querySelectorAll('tr[data-i]').forEach((tr) => tr.onclick = (e) => { if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'BUTTON') { planSel = +tr.dataset.i; draw2D(); renderSide(); } });
    side.querySelectorAll('.dp input').forEach((inp) => inp.onchange = () => {
      const i = +inp.closest('tr').dataset.i, val = parseLen(inp.value);
      if (isNaN(val) || val < 0) { toast('Could not read that value'); renderSide(); return; }
      if (inp.dataset.f === 'x') {
        const t = val / design.hull.loa;
        if (t <= K[i - 1].pos + 0.005 || t >= K[i + 1].pos - 0.005) { toast('A point has to stay between its neighbours. Add a new point instead.'); renderSide(); return; }
        K[i].pos = +t.toFixed(5);
      } else K[i].w = +Math.min(2, Math.max(-0.9, val / data.hullModel.baseHalfBeam(K[i].pos) - 1)).toFixed(5);
      planSel = i; commit(); scheduleBuild();
    });
    side.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => deletePlanPoint(+b.dataset.del));
    $('#dpAddB').onclick = () => { const x = parseLen($('#dpAdd').value); if (isNaN(x) || !(x > 0 && x < design.hull.loa)) { toast('Type a distance from the transom, inside the hull'); return; } addPlanPoint(x / design.hull.loa); };
    $('#dpReset').onclick = () => { design.deck_plan.forEach((k) => k.w = 0); commit(); scheduleBuild(); };
  }
}
function interpStation(a, b, p) {
  const f = (p - a.pos) / (b.pos - a.pos);
  return { pos: +p.toFixed(6), d: a.d.map((da, k) => [da[0] + f * (b.d[k][0] - da[0]), da[1] + f * (b.d[k][1] - da[1])]) };
}
function addStation(p) {
  const S = design.stations;
  if (!(p > 0 && p < 1)) { toast('That is outside the hull'); return; }
  let i = S.findIndex((s) => s.pos > p);
  if (Math.abs(S[i].pos - p) < 1e-4 || Math.abs(S[i - 1].pos - p) < 1e-4) { toast('There is already a frame there'); return; }
  S.splice(i, 0, interpStation(S[i - 1], S[i], p)); sel = i; commit(); scheduleBuild();
}

// tabs + splitter
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  tab = b.dataset.t;
  const w = tab === 'weights' || tab === 'strength';
  $('#c2d').classList.toggle('hidden', w); $('#side2d').classList.toggle('hidden', w);
  $('#wpane').classList.toggle('hidden', tab !== 'weights'); $('#spane').classList.toggle('hidden', tab !== 'strength');
  $('#hint2d').textContent = tab === 'strength' ? 'Preliminary checks: green = meets your target factor of safety' : w ? 'Masses are estimates: edit any of them · stability assumes a watertight deck and cockpit'
    : tab === 'section' ? 'Drag orange points · scroll to zoom · drag background to pan' : tab === 'plan' ? 'Drag the orange deck-edge points · double-click the edge to add one · scroll to zoom' : 'Scroll to zoom · drag to pan · click a frame to select';
  if (tab === 'weights') renderWeights(true); else if (tab === 'strength') renderStrength(true); else { size2D(); draw2D(); renderSide(); }
}));
$('#hint2d').textContent = 'Drag orange points · scroll to zoom · drag background to pan';
(() => {
  let s = null;
  $('#split').addEventListener('mousedown', (e) => { s = { y: e.clientY, h: v3.getBoundingClientRect().height }; e.preventDefault(); });
  window.addEventListener('mousemove', (e) => { if (!s) return; v3.style.flex = `0 0 ${Math.max(120, s.h + e.clientY - s.y)}px`; onResize(); });
  window.addEventListener('mouseup', () => { s = null; });
})();
function onResize() { resize3D(); size2D(); Object.keys(V).forEach((k) => delete V[k]); draw2D(); }
window.addEventListener('resize', onResize);


// ------------------------------------------------------------------ weights & stability
const LAM = [
  ['outer_mm', 'Mahogany (outer)', 'len'], ['carbon_plies', 'Carbon plies', 'int'],
  ['carbon_gsm', 'Carbon g/m² per ply', 'num'], ['inner_mm', 'Cedar (inner)', 'len'],
];
const LAM2 = [
  ['outer_density', 'Mahogany density', 'kg/m³'], ['inner_density', 'Cedar density', 'kg/m³'],
  ['fibre_fraction', 'Carbon fibre fraction', ''], ['glue_kgm2', 'Epoxy per glue line', 'kg/m²'],
  ['finish_kgm2', 'Fairing and finish', 'kg/m²'], ['framing_pct', 'Framing (% of shell)', '%'],
];
const fmtLam = (kind, v) => kind === 'len' ? (units === 'imperial' ? `${(v / 25.4).toFixed(3)}"` : `${v.toFixed(1)} mm`) : kind === 'int' ? String(v) : String(v);
const parseLam = (kind, str) => {
  if (kind === 'len') { const m = parseLen(units === 'imperial' && !/["']/.test(str) ? str + '"' : str); return m * 1000; }
  return parseFloat(str);
};
const fmtAreal = (kgm2) => units === 'imperial' ? `${(kgm2 / LB * FT2).toFixed(2)} lb/ft²` : `${kgm2.toFixed(2)} kg/m²`;
let stabTimer = null, stabCache = null;
// stability is slower (~50-120 ms): compute it shortly after edits settle, once per build
function needStability(then) {
  if (stabCache) { then(); return; }
  clearTimeout(stabTimer);
  stabTimer = setTimeout(() => { if (!stabCache) stabCache = stability(data); then(); }, 120);
}
function renderWeights(full) {
  if (!data) return;
  const pane = $('#wpane'), W = data.weights, F = data.float, lam = design.laminate, wd = design.weights;
  if (full || !pane.dataset.built) {
    const items = wd.items;
    pane.dataset.built = '1';
    pane.innerHTML = `
      <div class="col left">
        <h4 id="wHead"></h4>
        <table id="wtab"><thead><tr><th>Item</th><th>Mass</th><th>From transom</th><th>Above DWL</th><th>Basis</th><th></th></tr></thead><tbody></tbody></table>
        <div class="row" style="margin-top:6px;display:flex;gap:8px"><button id="wAdd">Add item</button><span class="muted">Positions marked “auto” follow their part. Type a position to place it by hand.</span></div>
      </div>
      <div class="col right">
        <h4>Condition</h4>
        <div class="grid2">
          <span>Load case</span><select id="wCond"><option value="sailing">Sailing (with crew)</option><option value="light">Light ship</option></select><span></span>
          <span>Crew</span><input id="crewN" value="${wd.crew.count}"><span class="hd">people</span>
          <span>Each</span><input id="crewM" value="${esc(fmtMass(wd.crew.mass))}"><span></span>
          <span>Crew position</span><input id="crewX" value="${esc(fmtLen(wd.crew.x))}"><span class="hd">from transom</span>
        </div>
        <h4>Construction (outside → inside)</h4>
        <div class="grid2"><span class="hd"></span><span class="hd">Hull</span><span class="hd">Deck</span>
          ${LAM.map(([k, l, kind]) => `<span>${l}</span><input data-lam="hull.${k}" data-kind="${kind}" value="${esc(fmtLam(kind, lam.hull[k]))}"><input data-lam="deck.${k}" data-kind="${kind}" value="${esc(fmtLam(kind, lam.deck[k]))}">`).join('')}
          <span>Skin weight</span><span id="arHull"></span><span id="arDeck"></span>
        </div>
        <div class="grid2">${LAM2.map(([k, l, u]) => `<span>${l}</span><input data-lam="${k}" data-kind="num" value="${lam[k]}"><span class="hd">${u}</span>`).join('')}</div>
        <h4>Stability (righting arm GZ vs heel)</h4>
        <div id="gzWrap"><canvas id="gzCanvas"></canvas><div id="gzTip"></div></div>
        <div id="stabStats"></div>
        <div class="muted">Heel to starboard at the floating trim, with G on the centreline. Assumes the deck and cockpit stay watertight (no downflooding). Preliminary, not a substitute for an ISO 12217 stability assessment.</div>
      </div>`;
    $('#wCond').value = wd.condition;
    $('#wCond').onchange = (e) => { wd.condition = e.target.value; commit(); scheduleBuild(); };
    $('#crewN').onchange = (e) => { const v = parseInt(e.target.value, 10); if (v >= 0) wd.crew.count = v; commit(); scheduleBuild(); };
    $('#crewM').onchange = (e) => { const v = parseVal('kg', e.target.value); if (v > 0) wd.crew.mass = v; e.target.value = fmtMass(wd.crew.mass); commit(); scheduleBuild(); };
    $('#crewX').onchange = (e) => { const v = parseLen(e.target.value); if (!isNaN(v)) wd.crew.x = v; e.target.value = fmtLen(wd.crew.x); commit(); scheduleBuild(); };
    pane.querySelectorAll('[data-lam]').forEach((inp) => inp.onchange = () => {
      const path = inp.dataset.lam.split('.'), kind = inp.dataset.kind, v = parseLam(kind, inp.value);
      if (isNaN(v) || v < 0) { toast('Could not read that value'); }
      else { if (path.length === 2) lam[path[0]][path[1]] = kind === 'int' ? Math.round(v) : v; else lam[path[0]] = v; commit(); scheduleBuild(); }
      inp.value = path.length === 2 ? fmtLam(kind, lam[path[0]][path[1]]) : lam[path[0]];
    });
    $('#wAdd').onclick = () => { items.push({ name: 'New item', mass: 10, at: null, x: design.hull.loa / 2, z: 0.3 }); commit(); scheduleBuild(); setTimeout(() => renderWeights(true), 0); };
    const cvg = $('#gzCanvas');
    cvg.onpointermove = (e) => gzHover(e); cvg.onpointerleave = () => { $('#gzTip').style.display = 'none'; drawGZ(); };
  }
  // table body (rebuilt each time, but inputs keep focus by skipping a rebuild while typing in the table)
  const tb = $('#wtab tbody');
  if (!tb.contains(document.activeElement)) {
    tb.innerHTML = W.rows.map((r) => {
      if (r.auto) return `<tr><td>${esc(r.name)}</td><td>${fmtMass(r.mass)}</td><td>${fmtLen(r.x)}</td><td>${fmtLen(r.z)}</td><td class="basis">${esc(r.basis)}</td><td></td></tr>`;
      const it = design.weights.items[r.index];
      return `<tr data-i="${r.index}"><td><input class="nm" data-f="name" value="${esc(it.name)}"></td><td><input data-f="mass" value="${esc(fmtMass(it.mass))}"></td>
        <td><input data-f="x" value="${esc(fmtLen(r.x))}"></td><td><input data-f="z" value="${esc(fmtLen(r.z))}"></td>
        <td class="basis">${it.at ? 'auto' : (it.was_at ? `by hand · <a href="#" data-reset="${r.index}">auto</a>` : 'by hand')}</td><td><button class="x" title="Remove" data-del="${r.index}">×</button></td></tr>`;
    }).join('') + `<tr class="total"><td>Total</td><td>${fmtMass(W.total)}</td><td>${fmtLen(W.lcg)}</td><td>${fmtLen(W.vcg)}</td><td class="basis">LCG, VCG</td><td></td></tr>`;
    tb.querySelectorAll('input').forEach((inp) => {
      inp.onchange = () => {
        const it = design.weights.items[+inp.closest('tr').dataset.i], f = inp.dataset.f;
        if (f === 'name') it.name = inp.value;
        else if (f === 'mass') { const v = parseVal('kg', inp.value); if (v >= 0) it.mass = v; }
        else {
          const v = parseLen(inp.value);
          if (!isNaN(v)) { if (it.at) { const r = W.rows.find((q) => q.index === design.weights.items.indexOf(it)); it.was_at = it.at; it.at = null; it.x = r.x; it.z = r.z; } it[f] = v; }
        }
        inp.blur(); commit(); scheduleBuild();
      };
      inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
    });
    tb.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => { design.weights.items.splice(+b.dataset.del, 1); commit(); scheduleBuild(); });
    tb.querySelectorAll('[data-reset]').forEach((a) => a.onclick = (e) => { e.preventDefault(); const it = design.weights.items[+a.dataset.reset]; it.at = it.was_at; delete it.was_at; commit(); scheduleBuild(); });
  }
  $('#wHead').textContent = `Weight estimate · ${wd.condition === 'sailing' ? 'sailing, with crew' : 'light ship'}`;
  $('#arHull').textContent = fmtAreal(W.areal.hull.total); $('#arDeck').textContent = fmtAreal(W.areal.deck.total);
  // stability is slower (~50-120 ms): run it shortly after edits settle
  needStability(() => { drawGZ(); renderStabStats(); });
}
function renderStabStats() {
  const S = stabCache, F = data.float; if (!S) return;
  const st = (k, v) => `<div class="stat"><span>${k}</span><span>${v}</span></div>`;
  const deg = (d) => d == null ? '—' : `${d.toFixed(0)}°`;
  const rm = (kgm) => units === 'imperial' ? `${Math.round(kgm / LB / 0.3048).toLocaleString()} ft·lb` : `${Math.round(kgm).toLocaleString()} kg·m`;
  $('#stabStats').innerHTML = st('Displacement', fmtMass(F.weight)) +
    st('Max righting arm', `${fmtLen(S.max_gz)} at ${deg(S.max_deg)}`) + st('Righting moment at 30°', rm(S.rm30)) +
    st('Righting moment per degree (small angles)', rm(S.rm1)) + st('Angle of vanishing stability', deg(S.avs));
}
let gzHoverDeg = null;
function gzGeom() {
  const c = $('#gzCanvas'), r = c.getBoundingClientRect(), dpr = window.devicePixelRatio;
  if (c.width !== Math.round(r.width * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pts = stabCache.points, conv = (v) => units === 'imperial' ? v / 0.3048 : v;
  const ys = pts.map((p) => conv(p.gz)), ymax = Math.max(...ys) * 1.12, ymin = Math.min(0, ...ys) * 1.12;
  const pad = { l: 44, r: 10, t: 10, b: 24 }, w = r.width - pad.l - pad.r, h = r.height - pad.t - pad.b;
  const X = (d) => pad.l + d / 180 * w, Y = (v) => pad.t + (ymax - v) / (ymax - ymin) * h;
  return { g, r, pts, ys, ymin, ymax, X, Y, pad, w, h };
}
function drawGZ() {
  if (!stabCache || tab !== 'weights') return;
  const { g, r, pts, ys, ymin, ymax, X, Y, pad, h } = gzGeom();
  g.clearRect(0, 0, r.width, r.height);
  g.font = '11px -apple-system, sans-serif'; g.fillStyle = '#6b7280'; g.strokeStyle = '#ece8e1'; g.lineWidth = 1;
  const unit = units === 'imperial' ? 'ft' : 'm';
  const step = (ymax - ymin) > 4 ? 1 : (ymax - ymin) > 1.5 ? 0.5 : 0.2;
  for (let v = Math.ceil(ymin / step) * step; v <= ymax; v += step) {
    g.beginPath(); g.moveTo(pad.l, Y(v)); g.lineTo(r.width - pad.r, Y(v)); g.stroke();
    g.fillText(`${+v.toFixed(1)}`, 6, Y(v) + 4);
  }
  for (let d = 0; d <= 180; d += 30) { g.fillText(`${d}°`, X(d) - 8, pad.t + h + 16); }
  g.fillText(unit, 6, pad.t + 2);
  g.strokeStyle = '#9aa0a6'; g.beginPath(); g.moveTo(pad.l, Y(0)); g.lineTo(r.width - pad.r, Y(0)); g.stroke();
  g.strokeStyle = '#0f5e8c'; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(X(p.deg), Y(ys[i])) : g.moveTo(X(p.deg), Y(ys[i])))); g.stroke();
  const S = stabCache, conv = (v) => units === 'imperial' ? v / 0.3048 : v;
  const mark = (d, v, label, dy) => { g.fillStyle = '#fff'; g.strokeStyle = '#0f5e8c'; g.lineWidth = 2; g.beginPath(); g.arc(X(d), Y(v), 4, 0, 7); g.fill(); g.stroke(); g.fillStyle = '#1d232b'; g.fillText(label, X(d) + 6, Y(v) + dy); };
  mark(S.max_deg, conv(S.max_gz), `max ${S.max_deg}°`, -6);
  if (S.avs != null && S.avs < 180) mark(S.avs, 0, `AVS ${S.avs.toFixed(0)}°`, -8);
  if (gzHoverDeg != null) {
    const i = pts.reduce((b, p, k) => Math.abs(p.deg - gzHoverDeg) < Math.abs(pts[b].deg - gzHoverDeg) ? k : b, 0);
    g.strokeStyle = '#c8c3b8'; g.lineWidth = 1; g.beginPath(); g.moveTo(X(pts[i].deg), pad.t); g.lineTo(X(pts[i].deg), pad.t + h); g.stroke();
    g.fillStyle = '#0f5e8c'; g.beginPath(); g.arc(X(pts[i].deg), Y(ys[i]), 4, 0, 7); g.fill();
  }
}
function gzHover(e) {
  if (!stabCache) return;
  const { r, pts, X, pad, w } = gzGeom(), mx = e.clientX - r.left;
  gzHoverDeg = Math.max(0, Math.min(180, (mx - pad.l) / w * 180));
  const p = pts.reduce((b, q) => Math.abs(q.deg - gzHoverDeg) < Math.abs(b.deg - gzHoverDeg) ? q : b, pts[0]);
  const tip = $('#gzTip'), rm = p.gz * data.float.weight;
  tip.innerHTML = `<b>${p.deg}°</b> · GZ ${fmtLen(p.gz)} · RM ${units === 'imperial' ? Math.round(rm / LB / 0.3048).toLocaleString() + ' ft·lb' : Math.round(rm).toLocaleString() + ' kg·m'}`;
  tip.style.display = 'block';
  tip.style.left = `${Math.min(X(p.deg) + 10, r.width - tip.offsetWidth - 4)}px`; tip.style.top = '6px';
  drawGZ();
}


// ------------------------------------------------------------------ strength
const mmFmt = (v) => units === 'imperial' ? `${(v / 25.4).toFixed(3)}"` : `${(+v).toFixed(1)} mm`;
const mmParse = (str) => { const m = parseLen(units === 'imperial' && !/["']/.test(str) ? str + '"' : (units === 'metric' && !/m$/.test(str.trim()) ? str + ' mm' : str)); return m * 1000; };
const fmtForce = (n) => units === 'imperial' ? `${Math.round(n / 4.44822).toLocaleString()} lbf` : `${(n / 1000).toFixed(1)} kN`;
const fmtMoment = (nm) => units === 'imperial' ? `${Math.round(nm / 1.35582).toLocaleString()} ft·lbf` : `${(nm / 1000).toFixed(2)} kN·m`;
const fmtPress = (kpa) => units === 'imperial' ? `${(kpa * 0.145038).toFixed(2)} psi` : `${kpa.toFixed(1)} kN/m²`;
const fmtStress = (mpa) => units === 'imperial' ? `${Math.round(mpa * 145.038).toLocaleString()} psi` : `${mpa.toFixed(0)} MPa`;
const metalOpts = (sel) => Object.entries(METALS).map(([k, m]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${m.name}</option>`).join('');
const SFIELDS = [
  ['Framing', [['frame_spacing', 'Frame spacing', 'm'], ['stringer_spacing', 'Stringer spacing (0 = none)', 'm'], ['deck_beam_spacing', 'Deck beam spacing', 'm']]],
  ['Target factors of safety', [['fos.panels', 'Hull and deck panels', 'num'], ['fos.keel', 'Keel attachment', 'num'], ['fos.rudder', 'Rudder stock', 'num'], ['fos.rig', 'Chainplates', 'num']]],
  ['Keel (90° knockdown)', [['keel.attach', 'Attachment', 'sel:lifting=Lifting keel in a trunk,bolted=Bolted fin'], ['keel.bearing_sep', 'Trunk bearing separation', 'm'],
    ['keel.bolts', 'Number of keel bolts', 'num'], ['keel.bolt_d', 'Bolt diameter', 'mm'], ['keel.bolt_lever', 'Bolt lever arm', 'm'], ['keel.bolt_mat', 'Bolt material', 'metal'], ['keel.dyn', 'Load factor', 'num']]],
  ['Rudder stock (full lift)', [['rudder.speed_kn', 'Design speed (knots)', 'num'], ['rudder.cl', 'Lift coefficient', 'num'], ['rudder.D', 'Stock outside diameter', 'mm'],
    ['rudder.wall', 'Wall thickness (0 = solid)', 'mm'], ['rudder.mat', 'Material', 'metal'], ['rudder.bearing_gap', 'Hull to lower bearing', 'm']]],
  ['Chainplates (max righting moment)', [['rig.factor', 'Rig load factor', 'num'], ['rig.cp_w', 'Plate width', 'mm'], ['rig.cp_t', 'Plate thickness', 'mm'], ['rig.pin', 'Pin hole diameter', 'mm'], ['rig.mat', 'Material', 'metal']]],
  ['Materials (E in GPa, strength in MPa)', [['materials.outer.E', 'Mahogany E', 'num'], ['materials.outer.s', 'Mahogany strength', 'num'], ['materials.carbon.E', 'Carbon ±45 E', 'num'],
    ['materials.carbon.s', 'Carbon ±45 strength', 'num'], ['materials.inner.E', 'Cedar E', 'num'], ['materials.inner.s', 'Cedar strength', 'num']]],
];
const sGet = (path) => path.split('.').reduce((o, k) => o[k], design.structure);
const sSet = (path, v) => { const ks = path.split('.'), last = ks.pop(); ks.reduce((o, k) => o[k], design.structure)[last] = v; };
function sFieldHTML([path, label, kind]) {
  const v = sGet(path);
  let input;
  if (kind === 'metal') input = `<select data-s="${path}" data-k="sel">${metalOpts(v)}</select>`;
  else if (kind.startsWith('sel:')) input = `<select data-s="${path}" data-k="sel">${kind.slice(4).split(',').map((o) => { const [a, b] = o.split('='); return `<option value="${a}" ${a === v ? 'selected' : ''}>${b}</option>`; }).join('')}</select>`;
  else input = `<input data-s="${path}" data-k="${kind}" value="${esc(kind === 'm' ? fmtLen(v) : kind === 'mm' ? mmFmt(v) : v)}">`;
  return `<span>${label}</span>${input}<span></span>`;
}
function renderStrength(full) {
  if (!data) return;
  const pane = $('#spane'), S = design.structure;
  if (full || !pane.dataset.built) {
    pane.dataset.built = '1';
    pane.innerHTML = `<div class="col left">
        <h4>Results</h4><div id="sres"></div>
        <p class="muted">Preliminary sizing aid. Panel pressures follow the form of ISO 12215-5 (sailing mode, design category ${S.category}); panel checks cover pressure only, not impact, point loads or minimum-thickness rules. Keel, rudder and chainplate checks use the single load cases named above. Have a structural engineer or naval architect check the keel attachment, rudder and rig before building.</p>
      </div>
      <div class="col right">
        <h4>Design category</h4>
        <div class="grid2"><span>Category</span><select id="sCat">${['A', 'B', 'C', 'D'].map((c) => `<option ${c === S.category ? 'selected' : ''}>${c}</option>`).join('')}</select><span class="hd">C = coastal</span></div>
        ${SFIELDS.map(([title, fields]) => `<h4>${title}</h4><div class="grid2">${fields.map(sFieldHTML).join('')}</div>`).join('')}
      </div>`;
    $('#sCat').onchange = (e) => { S.category = e.target.value; commit(); scheduleBuild(); setTimeout(() => renderStrength(true), 0); };
    pane.querySelectorAll('[data-s]').forEach((el) => el.onchange = () => {
      const path = el.dataset.s, k = el.dataset.k;
      let v = k === 'sel' ? el.value : k === 'm' ? parseLen(el.value) : k === 'mm' ? mmParse(el.value) : parseFloat(el.value);
      if (k !== 'sel' && (isNaN(v) || v < 0)) { toast('Could not read that value'); }
      else { sSet(path, v); commit(); scheduleBuild(); }
      if (k !== 'sel') el.value = k === 'm' ? fmtLen(sGet(path)) : k === 'mm' ? mmFmt(sGet(path)) : sGet(path);
    });
  }
  needStability(renderStrengthResults);
}
function renderStrengthResults() {
  if (tab !== 'strength') return;
  const c = structureChecks(normalise(design), data, stabCache);
  const status = (fos, target) => fos == null ? '<span class="muted">loads only</span>' : fos >= target ? '<span class="ok">OK</span>' : '<span class="bad">Below target</span>';
  const fosTxt = (f) => f == null ? '—' : f >= 100 ? '>100' : f.toFixed(2);
  const rows = [];
  for (const p of c.panels) {
    rows.push(`<tr><td>${p.name}</td><td>${fmtPress(p.P)}</td><td>${fmtStress(p.critical.sigma)} in ${p.critical.name}</td><td>${fosTxt(p.fos)}</td><td>${p.target}</td><td>${status(p.fos, p.target)}</td></tr>
      <tr><td class="sm" colspan="6">Span ${fmtLen(p.b)} × ${p.l > 50 ? 'long' : fmtLen(p.l)}, k2 ${p.k2.toFixed(2)}, skin ${mmFmt(p.thickness)} (${mmFmt(p.carbon_mm)} carbon). ${p.note}.</td></tr>`);
  }
  const k = c.keel;
  if (k.attach === 'bolted') {
    rows.push(`<tr><td>Keel bolts</td><td>${fmtForce(k.Fb)} per bolt</td><td>${fmtStress(k.sigma)}</td><td>${fosTxt(k.fos)}</td><td>${k.target}</td><td>${status(k.fos, k.target)}</td></tr>
      <tr><td class="sm" colspan="6">Keel horizontal (90° knockdown): root moment ${fmtMoment(k.Mroot)} from the ${fmtMass(design.keel.bulb_mass)} bulb ${fmtLen(k.dBulb)} below the root and the fin. ${k.nT} bolts in tension, lever arm ${fmtLen(design.structure.keel.bolt_lever)}. Factor of safety against bolt yield.</td></tr>`);
  } else {
    rows.push(`<tr><td>Keel trunk bearings</td><td>${fmtForce(k.Fbear)} each</td><td>—</td><td>—</td><td>${k.target}</td><td>${status(null)}</td></tr>
      <tr><td class="sm" colspan="6">Keel horizontal (90° knockdown): root moment ${fmtMoment(k.Mroot)}. With bearings ${fmtLen(design.structure.keel.bearing_sep)} apart, the upper and lower trunk bearings each carry this load. Design the trunk, bearing blocks and hull floors for it at the target factor of safety.</td></tr>`);
  }
  const r = c.rudder;
  rows.push(`<tr><td>Rudder stock</td><td>${fmtForce(r.F)} lift</td><td>${fmtStress(r.seq)}</td><td>${fosTxt(r.fos)}</td><td>${r.target}</td><td>${status(r.fos, r.target)}</td></tr>
    <tr><td class="sm" colspan="6">Full lift (CL ${design.structure.rudder.cl}) at ${design.structure.rudder.speed_kn} knots on ${fmtArea(r.area)} of blade: bending ${fmtMoment(r.Mb)} at the lower bearing plus torque ${fmtMoment(r.Tq)}. Combined (von Mises) stress against ${METALS[design.structure.rudder.mat].name}.</td></tr>`);
  const g = c.rig;
  if (g.fos != null) rows.push(`<tr><td>Chainplates</td><td>${fmtForce(g.Tsh)} shroud</td><td>${fmtStress(g.sig)}</td><td>${fosTxt(g.fos)}</td><td>${g.target}</td><td>${status(g.fos, g.target)}</td></tr>
    <tr><td class="sm" colspan="6">Maximum righting moment ${fmtMoment(g.RM)} ÷ chainplate offset ${fmtLen(g.yb)} × load factor ${design.structure.rig.factor}. Net section of the plate at the pin hole, against yield.</td></tr>`);
  else rows.push('<tr><td>Chainplates</td><td colspan="5" class="sm">Working out the righting moment…</td></tr>');
  $('#sres').innerHTML = `<table><thead><tr><th>Check</th><th>Load</th><th>Peak stress</th><th>Safety factor</th><th>Target</th><th>Status</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}


// ------------------------------------------------------------------ drawings & spec sheet (printable page)
function specSheetHTML() {
  const d = normalise(design), F = data.float, W = data.weights, b = data.balance, h = d.hull, k = d.keel, r = d.rudder, rg = d.rig;
  if (!stabCache) stabCache = stability(data);
  const S = stabCache, C = structureChecks(d, data, S);
  const lines = sheetToSVG(linesPlan(data, { sails: false, rig: false }), 1000, 560).svg;
  const sail = sheetToSVG(linesPlan(data, { body: false, plan: false }), 420, 520).svg;
  const tr = (a, v) => `<tr><td>${a}</td><td>${v}</td></tr>`;
  const both = (m) => `${fmtLenU(m, 'imperial')} <span class="m">${fmtLenU(m, 'metric')}</span>`;
  const mass = (kg) => `${Math.round(kg / LB).toLocaleString()} lb <span class="m">${Math.round(kg).toLocaleString()} kg</span>`;
  const area = (m2) => `${Math.round(m2 / FT2).toLocaleString()} ft² <span class="m">${m2.toFixed(1)} m²</span>`;
  const today = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const pts = S.points, gmax = Math.max(...pts.map((p) => p.gz)), gmin = Math.min(0, ...pts.map((p) => p.gz));
  const gx = (deg) => 30 + deg / 180 * 360, gy = (v) => 10 + (gmax * 1.1 - v) / (gmax * 1.1 - gmin * 1.1) * 150;
  const gz = `<svg viewBox="0 0 400 185" width="100%"><g stroke="#e5e1d8">${[0, 30, 60, 90, 120, 150, 180].map((a) => `<line x1="${gx(a)}" x2="${gx(a)}" y1="10" y2="160"/>`).join('')}</g>
    <line x1="30" x2="390" y1="${gy(0)}" y2="${gy(0)}" stroke="#9aa0a6"/>
    <path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${gx(p.deg).toFixed(1)} ${gy(p.gz).toFixed(1)}`).join('')}" fill="none" stroke="#0f5e8c" stroke-width="2"/>
    <g font-size="9" fill="#555">${[0, 30, 60, 90, 120, 150, 180].map((a) => `<text x="${gx(a)}" y="175" text-anchor="middle">${a}°</text>`).join('')}
    <text x="26" y="${gy(0) + 3}" text-anchor="end">0</text><text x="26" y="${gy(gmax) + 3}" text-anchor="end">${fmtLenU(gmax, units)}</text></g></svg>`;
  const th = laminateThickness(d.laminate, 'hull', d.structure.materials.carbon.vf), td = laminateThickness(d.laminate, 'deck', d.structure.materials.carbon.vf);
  const lamRow = (part) => { const p = d.laminate[part]; return `${fmtLenU(p.outer_mm / 1000, 'imperial')} mahogany · ${p.carbon_plies} × ${p.carbon_gsm} g/m² carbon · ${fmtLenU(p.inner_mm / 1000, 'imperial')} cedar`; };
  const fosRow = (name, f, t) => `<tr><td>${name}</td><td>${f == null ? 'loads only' : (f >= 100 ? '>100' : f.toFixed(2))}</td><td>${t}</td><td>${f == null ? '—' : f >= t ? 'OK' : '<b class="bad">below target</b>'}</td></tr>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(d.name || 'Design')}: drawings and specifications</title>
<style>
  @page { size: letter landscape; margin: 0.4in; }
  body { font: 11px/1.35 -apple-system, Helvetica, sans-serif; color: #1d232b; margin: 0; background: #f4f1ea; }
  .page { background: #fff; width: 10.2in; min-height: 7.6in; margin: 16px auto; padding: 0.3in; box-sizing: border-box; page-break-after: always; position: relative; }
  .page:last-child { page-break-after: auto; }
  h1 { font-size: 18px; margin: 0; } h2 { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #555; margin: 10px 0 4px; border-bottom: 1px solid #ddd; padding-bottom: 2px; }
  .tb { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #1d232b; padding-bottom: 4px; margin-bottom: 6px; }
  .tb .r { color: #555; text-align: right; }
  table { border-collapse: collapse; width: 100%; } td, th { padding: 1.5px 4px; border-bottom: 1px solid #eee; text-align: left; vertical-align: top; }
  td:not(:first-child), th:not(:first-child) { text-align: right; white-space: nowrap; } th { color: #555; font-weight: 600; }
  .m { color: #777; margin-left: 4px; font-size: 10px; } .grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 0 18px; }
  .two { display: grid; grid-template-columns: 420px 1fr; gap: 18px; } .bad { color: #a3361c; }
  .note { color: #666; font-size: 9.5px; margin-top: 8px; }
  .bar { text-align: center; padding: 10px; } .bar button { font: inherit; font-size: 13px; padding: 6px 16px; }
  @media print { body { background: #fff; } .page { margin: 0; width: auto; min-height: 0; padding: 0; } .bar { display: none; } }
</style></head><body>
<div class="bar"><button onclick="print()">Print or save as PDF</button></div>
<div class="page">
  <div class="tb"><div><h1>${esc(d.name || 'Design')}</h1>Lines plan</div><div class="r">LOA ${both(h.loa)} · Beam ${both(h.beam)}<br>${today} · Boat Builder</div></div>
  ${lines}
  <div class="note">Profile with buttocks (dashed), stations and the floating waterline at the estimated sailing weight (blue dashed). Plan: deck edge and waterlines every 100 mm. Body plan: aft frames left, forward frames right. Not to scale on paper: use the DXF for full-size work.</div>
</div>
<div class="page">
  <div class="tb"><div><h1>${esc(d.name || 'Design')}</h1>Sail plan and principal particulars</div><div class="r">${today}</div></div>
  <div class="two"><div>${sail}</div><div class="grid" style="grid-template-columns:1fr 1fr">
    <div><h2>Hull</h2><table>
      ${tr('Length overall', both(h.loa))}${tr('Waterline length (sailing)', both(F.lwl || 0))}${tr('Beam (deck)', both(h.beam))}${tr('Beam at waterline', both(F.bwl || 0))}
      ${tr('Draft', both(F.draft))}${tr('Lowest freeboard', both(F.freeboard_min))}${tr('Wetted surface (canoe)', area(F.wetted || 0))}${tr('Prismatic coefficient', (F.cp || 0).toFixed(3))}
      ${tr('Displacement / length', (F.disp_len || 0).toFixed(0))}</table>
    <h2>Weights</h2><table>${tr('Light ship', mass(W.light))}${tr(d.weights.condition === 'sailing' ? `Sailing, ${d.weights.crew.count} crew` : 'As loaded', mass(W.total))}
      ${tr('Keel bulb (lead)', mass(k.bulb_mass))}${tr('Ballast ratio (bulb / light ship)', `${(100 * k.bulb_mass / W.light).toFixed(0)}%`)}${tr('LCG from transom', both(W.lcg))}${tr('VCG above DWL', both(W.vcg))}</table></div>
    <div><h2>Rig and sails</h2><table>
      ${tr('I', both(rg.I))}${tr('J', both(rg.J))}${tr('P', both(rg.P))}${tr('E', both(rg.E))}${tr('Mainsail', area(b.sail_main))}${tr('Jib', area(b.sail_jib))}${tr('Total upwind sail area', area(b.sail_total))}
      ${tr('Sail area / displacement', b.sa_disp.toFixed(1))}${tr('Lead, CE ahead of CLR', `${fmtLenU(b.lead, units)} · ${b.lead_pct.toFixed(1)}% LWL`)}</table>
    <h2>Appendages</h2><table>
      ${tr('Keel ¼ chord, from transom', both(k.pos))}${tr('Keel fin chord, root / tip', `${fmtLenU(k.root_chord, units)} / ${fmtLenU(k.tip_chord, units)}`)}
      ${tr('Bulb length × diameter', `${fmtLenU(k.bulb_length, units)} × ${fmtLenU(k.bulb_dia, units)}`)}${tr('Rudder stock, from transom', both(r.pos))}${tr('Rudder depth below hull', both(r.draft))}</table></div>
  </div></div>
</div>
<div class="page">
  <div class="tb"><div><h1>${esc(d.name || 'Design')}</h1>Construction, stability and strength</div><div class="r">${today}</div></div>
  <div class="grid">
    <div><h2>Laminate (outside to inside)</h2><table>${tr('Hull', lamRow('hull'))}${tr('', `${fmtLenU(th, 'imperial')} total · ${(W.areal.hull.total).toFixed(2)} kg/m²`)}${tr('Deck', lamRow('deck'))}${tr('', `${fmtLenU(td, 'imperial')} total · ${(W.areal.deck.total).toFixed(2)} kg/m²`)}
      ${tr('Frame spacing', both(d.structure.frame_spacing))}${tr('Framing allowance', `${d.laminate.framing_pct}% of shell`)}</table>
    <h2>Weight schedule</h2><table><tr><th>Item</th><th>Mass</th><th>From transom</th></tr>${W.rows.map((q) => `<tr><td>${esc(q.name)}</td><td>${Math.round(q.mass / LB).toLocaleString()} lb</td><td>${fmtLenU(q.x, 'imperial')}</td></tr>`).join('')}
      <tr><td><b>Total</b></td><td><b>${Math.round(W.total / LB).toLocaleString()} lb</b></td><td><b>${fmtLenU(W.lcg, 'imperial')}</b></td></tr></table></div>
    <div><h2>Stability at ${d.weights.condition === 'sailing' ? 'sailing' : 'light ship'} weight</h2>${gz}<table>
      ${tr('GM (initial)', both(F.gm_small))}${tr('Maximum righting arm', `${both(S.max_gz)} at ${S.max_deg}°`)}${tr('Angle of vanishing stability', `${S.avs == null ? '—' : S.avs.toFixed(0) + '°'}`)}
      ${tr('Righting moment at 30°', `${Math.round(S.rm30 / LB / 0.3048).toLocaleString()} ft·lb`)}${tr('Righting moment per degree', `${Math.round(S.rm1 / LB / 0.3048).toLocaleString()} ft·lb`)}</table>
      <div class="note">Fixed trim, centreline G, deck and cockpit assumed watertight. Not an ISO 12217 assessment.</div></div>
    <div><h2>Strength checks (design category ${d.structure.category})</h2><table><tr><th>Check</th><th>Safety factor</th><th>Target</th><th></th></tr>
      ${C.panels.map((p) => fosRow(p.name, p.fos, p.target)).join('')}
      ${fosRow(C.keel.attach === 'bolted' ? 'Keel bolts' : 'Keel trunk (bearing load ' + Math.round(C.keel.Fbear / 4.44822).toLocaleString() + ' lbf)', C.keel.fos, C.keel.target)}
      ${fosRow('Rudder stock', C.rudder.fos, C.rudder.target)}${fosRow('Chainplates', C.rig.fos, C.rig.target)}</table>
      <div class="note">Panel pressures in the form of ISO 12215-5 (sailing mode); pressure loads only. Keel at a 90° knockdown, rudder at full lift at ${d.structure.rudder.speed_kn} knots, chainplates at maximum righting moment × ${d.structure.rig.factor}. Preliminary: have a naval architect or structural engineer review the keel attachment, rudder and rig before building.</div></div>
  </div>
</div>
</body></html>`;
}

// ------------------------------------------------------------------ data arrival
let firstView = true;
function onData() {
  build3D();
  if (firstView) { setView('iso'); firstView = false; }
  updateReadout();
  stabCache = null;
  if (tab === 'weights') renderWeights(false);
  else if (tab === 'strength') renderStrength(false);
  else { draw2D(); if (!drag) renderSide(); }
}

// ------------------------------------------------------------------ toolbar
// Saved designs live in this browser (localStorage); files can be downloaded and opened.
const LIB = 'boatbuilder.designs';
const library = () => { try { return JSON.parse(localStorage.getItem(LIB)) || {}; } catch { return {}; } };
const safeName = (n) => (n || '').replace(/[^A-Za-z0-9_\- ]/g, '').trim().replace(/ +/g, '-') || 'untitled';
function refreshDesignList() {
  const names = Object.keys(library()).sort();
  $('#loadSel').innerHTML = '<option value="">Open…</option>' +
    (names.length ? `<optgroup label="Saved in this browser">${names.map((n) => `<option value="lib:${esc(n)}">${esc(n)}</option>`).join('')}</optgroup>` : '') +
    '<option value="__file">Open a design file…</option><option value="__default">Baseline from the sketch (fresh)</option>';
}
function openDesign(d, label) {
  design = normalise(d); sel = Math.min(5, design.stations.length - 1);
  Object.keys(V).forEach((k) => delete V[k]); firstView = true;
  commit(); afterDesignChange(); toast(`Opened ${label || design.name}`);
}
const fileIn = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
fileIn.addEventListener('change', async () => {
  const f = fileIn.files[0]; fileIn.value = ''; if (!f) return;
  try { openDesign(JSON.parse(await f.text()), f.name); } catch (e) { toast('That file is not a design file'); }
});
$('#loadSel').addEventListener('change', (e) => {
  const n = e.target.value; e.target.value = ''; if (!n) return;
  if (n === '__file') return fileIn.click();
  if (n === '__default') return openDesign(DEFAULT_DESIGN, 'the baseline from the sketch');
  const d = library()[n.slice(4)]; if (d) openDesign(d);
});
function save() {
  design.name = safeName($('#designName').value);
  $('#designName').value = design.name;
  const lib = library(); lib[design.name] = design;
  try { localStorage.setItem(LIB, JSON.stringify(lib)); } catch { toast('Browser storage is full. Download the design file instead.'); return; }
  commit(); refreshDesignList(); toast(`Saved "${design.name}" in this browser`);
}
$('#saveBtn').addEventListener('click', save);
$('#designName').addEventListener('change', () => { design.name = safeName($('#designName').value); commit(); });
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);
document.querySelectorAll('#unitSeg button').forEach((b) => {
  b.classList.toggle('on', b.dataset.u === units);
  b.addEventListener('click', () => {
    units = b.dataset.u; localStorage.setItem('boatbuilder.units', units);
    document.querySelectorAll('#unitSeg button').forEach((x) => x.classList.toggle('on', x === b));
    refreshParams(); updateReadout(); draw2D(); renderSide();
  });
});
$('#exportBtn').addEventListener('click', () => $('#exportDlg').classList.toggle('hidden'));
$('#exCancel').addEventListener('click', () => $('#exportDlg').classList.add('hidden'));
const stamp = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };
document.querySelectorAll('#exportDlg [data-fmt]').forEach((btn) => btn.addEventListener('click', async () => {
  const fmt = btn.dataset.fmt, base = `${safeName(design.name)}_${stamp()}`;
  try {
    if (fmt === 'stl') download(makeSTL(data), `${base}.stl`);
    if (fmt === 'csv') download(makeOffsetsCSV(normalise(design)), `${base}_offsets.csv`);
    if (fmt === 'json') download(makeJSON(normalise(design)), `${safeName(design.name)}.json`);
    if (fmt === 'dxf') download(new Blob([sheetToDXF(linesPlan(data))], { type: 'application/dxf' }), `${base}_lines.dxf`);
    if (fmt === 'molds') download(new Blob([sheetToDXF(frameMolds(normalise(design), data).sheet)], { type: 'application/dxf' }), `${base}_frame_molds.dxf`);
    if (fmt === 'sheet') {
      const w = window.open('', '_blank');
      const html = specSheetHTML();
      if (w) { w.document.open(); w.document.write(html); w.document.close(); }
      else download(new Blob([html], { type: 'text/html' }), `${base}_drawings.html`);
    }
    if (fmt === 'step') {
      btn.disabled = true; status('Loading the CAD engine (first time only)…');
      const { exportStep } = await import('./engine/step.js');
      const problems = [];
      const out = await exportStep(normalise(design), (m) => problems.push(m));
      download(new Blob([out.text], { type: 'application/step' }), `${base}.step`);
      status('');
      if (problems.length) toast('STEP saved with warnings: ' + problems.join('; '), 6000);
    }
  } catch (e) { console.error(e); status(''); toast('Export failed: ' + (e.message || e), 6000); }
  btn.disabled = false;
}));
window.addEventListener('keydown', (e) => {
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName);
  if (e.metaKey && e.key.toLowerCase() === 'z') { if (typing) return; e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (e.metaKey && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  else if (!typing && tab === 'plan' && planSel >= 0 && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); deletePlanPoint(planSel); }
  else if (!typing && (tab === 'section' || tab === 'body') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) selectStation(sel + (e.key === 'ArrowRight' ? 1 : -1));
});

// ------------------------------------------------------------------ start
(function start() {
  buildParams();
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('boatbuilder.autosave')); } catch { saved = null; }
  design = normalise(saved || DEFAULT_DESIGN);
  commit(); refreshParams(); $('#designName').value = design.name || '';
  onResize(); updateUndo(); refreshDesignList();
  scheduleBuild();
  const ht = (location.hash.match(/tab=(\w+)/) || [])[1];
  if (ht) document.querySelector(`#tabs button[data-t=${ht}]`)?.click();
})();

// debug hook (read-only helpers for automated checks)
window.__boat = {
  get design() { return design; }, get data() { return data; }, get sel() { return sel; },
  worldScreen(x, y) { const v = V[tab], r = cv.getBoundingClientRect(); const [X, Y] = W2S(v, x, y); return [r.left + X, r.top + Y]; },
  pointScreen(j) { const v = V[tab], st = data.stations[sel], P = pairs(st.pts)[j], r = cv.getBoundingClientRect(); const [X, Y] = W2S(v, P[0], P[1]); return [r.left + X, r.top + Y]; },
};
