// 2D drawings: lines plan, sail plan and full-size frame molds.
// Geometry is collected as a neutral sheet (polylines + text, in metres) and written out as
// DXF (millimetres, 1:1) or SVG (scaled to fit, for the printable drawing sheet).
import { Hull } from './hull.js';
import { ftIn } from './exporters.js';

const LAYERS = {
  HULL: 7, DECK: 30, WATERLINES: 5, BUTTOCKS: 42, STATIONS: 8, APPENDAGES: 250, RIG: 251, SAILS: 9,
  DWL: 5, CENTRELINE: 1, OUTSIDE_SKIN: 8, MOLD: 7, SETUP: 3, TEXT: 7,
};
const STROKE = {
  HULL: ['#1d232b', 1.4], DECK: ['#8a6d3b', 0.8, '4 3'], WATERLINES: ['#5b8fb6', 0.6, '4 3'], BUTTOCKS: ['#b9a48a', 0.6, '4 3'],
  STATIONS: ['#b8b2a6', 0.5], APPENDAGES: ['#2a2e33', 1.1], RIG: ['#2a2e33', 1.1], SAILS: ['#6b7280', 0.8], DWL: ['#2f7fb5', 0.9],
  CENTRELINE: ['#c0392b', 0.5, '8 3 2 3'], OUTSIDE_SKIN: ['#9aa0a6', 0.6, '4 3'], MOLD: ['#1d232b', 1.2], SETUP: ['#2f9e5b', 0.7],
};

class Sheet {
  constructor() { this.polys = []; this.texts = []; }
  line(layer, pts, closed = false) {
    const p = pts.filter((q) => q && isFinite(q[0]) && isFinite(q[1]));
    if (p.length >= 2) this.polys.push({ layer, pts: p, closed });
  }
  text(layer, x, y, s, h = 0.08, anchor = 'start') { this.texts.push({ layer, x, y, s, h, anchor }); }
  bounds() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of this.polys) for (const [x, y] of p.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    for (const t of this.texts) {
      const w = t.s.length * t.h * 0.6, left = t.anchor === 'end' ? t.x - w : t.anchor === 'middle' ? t.x - w / 2 : t.x;
      x0 = Math.min(x0, left); x1 = Math.max(x1, left + w); y0 = Math.min(y0, t.y); y1 = Math.max(y1, t.y + t.h);
    }
    return { x0, y0, x1, y1 };
  }
}

// ---------------------------------------------------------------- DXF (R12, mm)
export function sheetToDXF(sheet) {
  const o = [];
  const g = (c, v) => o.push(String(c), String(v));
  const mm = (v) => (v * 1000).toFixed(2);
  g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1009'); g(9, '$INSUNITS'); g(70, 4); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 2);
  g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0);
  g(0, 'LTYPE'); g(2, 'DASHED'); g(70, 0); g(3, '__ __ __'); g(72, 65); g(73, 2); g(40, 15); g(49, 10); g(49, -5);
  g(0, 'ENDTAB');
  const names = Object.keys(LAYERS);
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, names.length);
  for (const n of names) { g(0, 'LAYER'); g(2, n); g(70, 0); g(62, LAYERS[n]); g(6, STROKE[n]?.[2] ? 'DASHED' : 'CONTINUOUS'); }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  for (const p of sheet.polys) {
    g(0, 'POLYLINE'); g(8, p.layer); g(66, 1); g(70, p.closed ? 1 : 0); g(10, 0); g(20, 0); g(30, 0);
    for (const [x, y] of p.pts) { g(0, 'VERTEX'); g(8, p.layer); g(10, mm(x)); g(20, mm(y)); g(30, 0); }
    g(0, 'SEQEND'); g(8, p.layer);
  }
  for (const t of sheet.texts) {
    g(0, 'TEXT'); g(8, t.layer); g(10, mm(t.x)); g(20, mm(t.y)); g(30, 0); g(40, mm(t.h)); g(1, t.s.replace(/[\r\n]/g, ' '));
  }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return o.join('\n') + '\n';
}

// ---------------------------------------------------------------- SVG (fit into w × h px)
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function sheetToSVG(sheet, w, h, pad = 12) {
  const b = sheet.bounds(), s = Math.min((w - 2 * pad) / (b.x1 - b.x0), (h - 2 * pad) / (b.y1 - b.y0));
  const X = (x) => (pad + (x - b.x0) * s).toFixed(1), Y = (y) => (h - pad - (y - b.y0) * s).toFixed(1);
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="100%" style="display:block">`];
  for (const p of sheet.polys) {
    const [c, lw, dash] = STROKE[p.layer] || ['#000', 1];
    const d = p.pts.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x)} ${Y(y)}`).join('') + (p.closed ? 'Z' : '');
    parts.push(`<path d="${d}" fill="none" stroke="${c}" stroke-width="${lw}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-linejoin="round"/>`);
  }
  for (const t of sheet.texts) {
    parts.push(`<text x="${X(t.x)}" y="${Y(t.y)}" font-size="${Math.max(7, Math.min(11, t.h * s))}" text-anchor="${t.anchor}" fill="#374151" font-family="-apple-system, Helvetica, sans-serif">${xmlEsc(t.s)}</text>`);
  }
  parts.push('</svg>');
  return { svg: parts.join(''), scale: s };
}

// ---------------------------------------------------------------- helpers
function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
const project = (mesh, a, b) => { const out = []; for (let i = 0; i < mesh.pos.length; i += 3) out.push([mesh.pos[i + a], mesh.pos[i + b]]); return out; };

// ---------------------------------------------------------------- lines plan + sail plan
export function linesPlan(payload, { sails = true, rig = true, body = true, plan = true } = {}) {
  const S = new Sheet(), d = payload.design, l = payload.lines, x = l.x, L = d.hull.loa, F = payload.float;
  const B = d.hull.beam;
  // profile (x, z)
  const keel = x.map((xi, i) => [xi, l.keel[i]]), sheer = x.map((xi, i) => [xi, l.sheer[i]]), dcl = x.map((xi, i) => [xi, l.deck_cl[i]]);
  S.line('HULL', keel); S.line('HULL', sheer); S.line('DECK', dcl);
  S.line('HULL', [keel[0], dcl[0]]); S.line('HULL', [keel[keel.length - 1], dcl[dcl.length - 1]]);
  l.buttocks.forEach((b) => S.line('BUTTOCKS', x.map((xi, i) => (b.z[i] == null ? null : [xi, b.z[i]]))));
  S.line('DWL', [[-0.3, 0], [L + 0.3, 0]]); S.text('TEXT', -0.35, -0.03, 'DWL', 0.09, 'end');
  if (F) S.line('WATERLINES', [[0, F.h + F.th * (0 - F.xr)], [L, F.h + F.th * (L - F.xr)]]);
  payload.stations.forEach((st, i) => { S.line('STATIONS', [[st.x, st.zk], [st.x, st.zs + st.crown]]); S.text('TEXT', st.x, st.zs + st.crown + 0.06, String(i), 0.08, 'middle'); });
  for (const k of ['keel_fin', 'keel_bulb', 'rudder']) S.line('APPENDAGES', convexHull(project(payload.parts[k], 0, 2)), true);
  if (rig) {
    for (const k of ['mast', 'boom']) S.line('RIG', convexHull(project(payload.parts[k], 0, 2)), true);
    S.line('RIG', payload.rig_lines.forestay.map((p) => [p[0], p[2]]));
  }
  if (sails) Object.values(payload.sails).forEach((s) => S.line('SAILS', s.map((p) => [p[0], p[2]]), true));
  // plan (x, y) placed below the profile
  const zMin = Math.min(...l.keel, -d.keel.draft - d.keel.bulb_dia);
  const py = zMin - 0.6 - B / 2;
  if (plan) {
  const hb = x.map((xi, i) => [xi, py + l.half_beam[i]]), hbP = x.map((xi, i) => [xi, py - l.half_beam[i]]);
  S.line('HULL', [...hb, ...hbP.slice().reverse()], true);
  S.line('CENTRELINE', [[-0.3, py], [L + 0.3, py]]);
  l.waterlines.forEach((w) => S.line(w.z === 0 ? 'DWL' : 'WATERLINES', x.map((xi, i) => (w.y[i] == null ? null : [xi, py - w.y[i]]))));
  payload.stations.forEach((st) => S.line('STATIONS', [[st.x, py - st.Y], [st.x, py + st.Y]]));
  S.text('TEXT', 0, py - B / 2 - 0.25, 'PLAN: deck edge above the centreline, waterlines below (every 100 mm, DWL solid)', 0.09);
  }
  if (body) {
  // body plan to the right of the profile (y, z)
  const bx = L + 1.2 + B / 2;
  S.line('CENTRELINE', [[bx, zMin * 0 + Math.min(...l.keel) - 0.1], [bx, Math.max(...l.deck_cl) + 0.15]]);
  S.line('DWL', [[bx - B / 2 - 0.1, 0], [bx + B / 2 + 0.1, 0]]);
  payload.stations.forEach((st, i) => {
    const c = []; for (let k = 0; k < st.curve.length; k += 2) c.push([st.curve[k], st.curve[k + 1]]);
    const sgn = st.pos >= 0.5 ? 1 : -1;
    S.line('HULL', c.map(([y, z]) => [bx + sgn * y, z]));
    const e = c[c.length - 1]; S.text('TEXT', bx + sgn * (e[0] + 0.04), e[1], String(i), 0.07, sgn > 0 ? 'start' : 'end');
  });
  S.text('TEXT', bx, Math.min(...l.keel) - 0.3, 'BODY PLAN: aft frames left, forward frames right', 0.09, 'middle');
  }
  return S;
}

// ---------------------------------------------------------------- frame molds
// Full section at each frame (both sides plus the crowned deck), and the mold line
// inside it: the outside skin moved in by the hull laminate on the sides and bottom
// and by the deck laminate under the deck.
export function laminateThickness(lam, part, vf = 0.5) {
  const p = lam[part];
  return (p.outer_mm + p.inner_mm + p.carbon_plies * p.carbon_gsm / 1800 / Math.max(vf, 0.2)) / 1000; // m
}
function offsetPolygon(P, T) {
  // P closed, counter-clockwise; T[i] = inward offset of segment P[i] -> P[i+1]
  const n = P.length, lines = [];
  for (let i = 0; i < n; i++) {
    const a = P[i], b = P[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len; // left normal = inward for CCW
    lines.push({ p: [a[0] + nx * T[i], a[1] + ny * T[i]], d: [dx / len, dy / len], n: [nx, ny], t: T[i] });
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const A = lines[(i - 1 + n) % n], Bl = lines[i];
    const den = A.d[0] * Bl.d[1] - A.d[1] * Bl.d[0];
    if (Math.abs(den) < 1e-6) { out.push([P[i][0] + Bl.n[0] * Bl.t, P[i][1] + Bl.n[1] * Bl.t]); continue; }
    const s = ((Bl.p[0] - A.p[0]) * Bl.d[1] - (Bl.p[1] - A.p[1]) * Bl.d[0]) / den;
    const q = [A.p[0] + A.d[0] * s, A.p[1] + A.d[1] * s];
    const lim = 4 * Math.max(A.t, Bl.t);
    if (Math.hypot(q[0] - P[i][0], q[1] - P[i][1]) > lim) out.push([P[i][0] + (A.n[0] + Bl.n[0]) / 2 * Bl.t, P[i][1] + (A.n[1] + Bl.n[1]) / 2 * Bl.t]);
    else out.push(q);
  }
  return out;
}
export function frameMolds(design, payload) {
  const S = new Sheet(), hull = new Hull(design), lam = design.laminate;
  const vf = design.structure?.materials?.carbon?.vf ?? 0.5;
  const th = laminateThickness(lam, 'hull', vf), td = laminateThickness(lam, 'deck', vf);
  const sheerTop = Math.max(...payload.lines.deck_cl) + 0.10; // common set-up line for all frames
  const B = design.hull.beam, gap = 0.35, perRow = 4;
  const info = [];
  design.stations.forEach((s, i) => {
    const C = Hull.sectionCurve(hull.points(s.pos), 72), f = hull.frame(s.pos), cr = hull.deckCrown(s.pos);
    // CCW in (y, z): port side from sheer down to keel, starboard from keel up to sheer, deck back across
    const port = C.slice().reverse().map(([y, z]) => [-y, z]);
    const stbd = C.slice(1);
    const nd = 16, deck = [];
    for (let q = 1; q < nd; q++) { const u = 1 - 2 * q / nd; deck.push([f.Y * u, f.zs + cr * (1 - u * u)]); }
    const P = [...port, ...stbd, ...deck];
    const T = P.map((_, k) => (k >= port.length + stbd.length - 1 ? td : th));
    const mold = offsetPolygon(P, T);
    const col = i % perRow, row = Math.floor(i / perRow);
    const ox = col * (B + gap) + B / 2, oz = -row * (sheerTop - Math.min(...payload.lines.keel) + 0.6);
    const tr = (pts) => pts.map(([y, z]) => [ox + y, oz + z]);
    S.line('OUTSIDE_SKIN', tr(P), true);
    S.line('MOLD', tr(mold), true);
    S.line('CENTRELINE', tr([[0, f.zk - 0.08], [0, sheerTop + 0.04]]));
    S.line('DWL', tr([[-f.Y - 0.05, 0], [-f.Y + 0.08, 0]])); S.line('DWL', tr([[f.Y - 0.08, 0], [f.Y + 0.05, 0]]));
    S.line('SETUP', tr([[-f.Y, sheerTop], [f.Y, sheerTop]]));
    S.text('TEXT', ox, oz + sheerTop + 0.08, `Frame ${i} · ${ftIn(s.pos * design.hull.loa)} from transom`, 0.05, 'middle');
    S.text('TEXT', ox + f.Y + 0.06, oz - 0.015, 'DWL', 0.035);
    info.push({ i, x: s.pos * design.hull.loa, Y: f.Y, zk: f.zk, zs: f.zs });
  });
  S.text('TEXT', 0, 0.35 + sheerTop, `Frame molds, full size (mm). Solid = mold line: outside skin less ${(th * 1000).toFixed(1)} mm hull laminate and ${(td * 1000).toFixed(1)} mm deck laminate. Dashed = outside skin. Green = set-up line, ${ftIn(sheerTop)} above DWL on every frame. Red = centreline.`, 0.05);
  return { sheet: S, th, td, sheerTop, info };
}
