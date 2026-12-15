// Floating at the real weight (sinkage + trim) and the large-angle stability (GZ) curve.
import { Hull, RHO_SW } from './hull.js';
import { meshVolume } from './appendages.js';

function appendageVolumes(parts) {
  return ['keel_fin', 'keel_bulb', 'rudder'].map((k) => { const m = meshVolume(parts[k]); return { vol: m.vol, c: m.centroid }; });
}

// Find waterline height h (at x = L/2) and slope th so that displacement = W and LCB = LCG.
export function solveFloat(hull, geo, parts, W, LCG) {
  const xr = hull.L / 2, x = geo.x, C = geo.C;
  const app = appendageVolumes(parts);
  const aV = app.reduce((s, a) => s + a.vol, 0), aM = app.reduce((s, a) => s + a.vol * a.c[0], 0);
  const target = W / RHO_SW;
  const F = (h, th) => { const [V, M] = Hull.volMoment(x, C, h, th, xr); return [V + aV - target, M + aM - LCG * target]; };
  let h = 0, th = 0, f = F(h, th), it = 0;
  for (; it < 40; it++) {
    if (Math.abs(f[0]) < 1e-5 && Math.abs(f[1]) < 1e-5) break;
    const e1 = 1e-4, e2 = 1e-5;
    const fh = F(h + e1, th), ft = F(h, th + e2);
    const J = [[(fh[0] - f[0]) / e1, (ft[0] - f[0]) / e2], [(fh[1] - f[1]) / e1, (ft[1] - f[1]) / e2]];
    const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
    if (!isFinite(det) || Math.abs(det) < 1e-12) break;
    let dh = -(J[1][1] * f[0] - J[0][1] * f[1]) / det, dt = -(-J[1][0] * f[0] + J[0][0] * f[1]) / det;
    const sc = Math.min(1, 0.15 / Math.max(Math.abs(dh), 1e-12), 0.03 / Math.max(Math.abs(dt), 1e-12));
    h += dh * sc; th += dt * sc;
    f = F(h, th);
  }
  const converged = Math.abs(f[0]) < 1e-4 && Math.abs(f[1]) < 1e-3;
  return { h, th, xr, converged, iterations: it, appVol: aV };
}

// Closed section polygons (hull both sides + crowned deck) at a subset of stations.
function closedSections(hull, geo, step = 2) {
  const out = [];
  for (let i = 0; i < geo.t.length; i += step) out.push(i);
  if (out[out.length - 1] !== geo.t.length - 1) out.push(geo.t.length - 1);
  return out.map((i) => {
    const c = geo.C[i], t = geo.t[i], { Y, zs } = hull.frame(t), cr = hull.deckCrown(t), poly = [];
    for (let k = c.length - 1; k >= 1; k--) poly.push([-c[k][0], c[k][1]]);
    for (let k = 0; k < c.length; k++) poly.push(c[k]);
    for (let q = 7; q >= -7; q--) { const u = q / 8; poly.push([Y * u, zs + cr * (1 - u * u)]); }
    return { x: geo.x[i], poly };
  });
}

function clipHalf(poly, f) { // keep points with f(p) <= 0
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa <= 0) out.push(a);
    if ((fa <= 0) !== (fb <= 0)) { const s = fa / (fa - fb); out.push([a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])]); }
  }
  return out;
}

// GZ curve, heeling to starboard with the upright trim held. G on the centreline at (lcg, vcg).
export function gzCurve(hull, geo, parts, W, vcg, wl, angles = null) {
  angles = angles || [0, 2, ...Array.from({ length: 36 }, (_, i) => 5 * (i + 1))];
  const secs = closedSections(hull, geo);
  const app = appendageVolumes(parts);
  const target = W / RHO_SW;
  const trimZ = (x) => wl.th * (x - wl.xr);
  const res = [];
  for (const deg of angles) {
    const ph = deg * Math.PI / 180, sn = Math.sin(ph), cs = Math.cos(ph);
    const s = (y, z, x) => -y * sn + (z - trimZ(x)) * cs;
    let lo = Infinity, hi = -Infinity;
    for (const { x, poly } of secs) for (const [y, z] of poly) { const v = s(y, z, x); lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (const a of app) { const v = s(a.c[1], a.c[2], a.c[0]); lo = Math.min(lo, v); hi = Math.max(hi, v); }
    lo -= 0.01; hi += 0.01;
    const immersed = (c) => {
      let V = 0, Vy = 0, Vz = 0, prev = null;
      for (const { x, poly } of secs) {
        const sub = clipHalf(poly, ([y, z]) => s(y, z, x) - c);
        const [A, cy, cz] = sub.length >= 3 ? signedAC(sub) : [0, 0, 0];
        if (prev) { const dx = x - prev.x; V += (A + prev.A) * dx / 2; Vy += (A * cy + prev.A * prev.cy) * dx / 2; Vz += (A * cz + prev.A * prev.cz) * dx / 2; }
        prev = { x, A, cy, cz };
      }
      for (const a of app) if (s(a.c[1], a.c[2], a.c[0]) <= c) { V += a.vol; Vy += a.vol * a.c[1]; Vz += a.vol * a.c[2]; }
      return [V, Vy, Vz];
    };
    for (let k = 0; k < 44; k++) { const m = (lo + hi) / 2; if (immersed(m)[0] < target) lo = m; else hi = m; }
    const [V, Vy, Vz] = immersed((lo + hi) / 2);
    const yB = Vy / V, zB = Vz / V;
    res.push({ deg, gz: yB * cs + (zB - vcg) * sn });
  }
  const pts = res.filter((r) => r.deg !== 2);
  const g2 = res.find((r) => r.deg === 2);
  let max = pts[0];
  for (const p of pts) if (p.gz > max.gz) max = p;
  let avs = null;
  for (let i = 1; i < pts.length; i++) if (pts[i - 1].deg >= max.deg && pts[i - 1].gz > 0 && pts[i].gz <= 0) {
    avs = pts[i - 1].deg + 5 * pts[i - 1].gz / (pts[i - 1].gz - pts[i].gz); break;
  }
  const at = (d) => pts.find((p) => p.deg === d)?.gz;
  return {
    points: pts, gm: g2 ? g2.gz / Math.sin(2 * Math.PI / 180) : null,
    max_gz: max.gz, max_deg: max.deg, avs: avs ?? (pts[pts.length - 1].gz > 0 ? 180 : null),
    rm30: (at(30) || 0) * W, rm1: (g2 ? g2.gz / 2 : 0) * W,
  };
}
function signedAC(poly) {
  let A = 0, cy = 0, cz = 0;
  for (let i = 0; i < poly.length; i++) {
    const [y, z] = poly[i], [y1, z1] = poly[(i + 1) % poly.length], cr = y * z1 - y1 * z;
    A += cr; cy += (y + y1) * cr; cz += (z + z1) * cr;
  }
  A /= 2;
  if (Math.abs(A) < 1e-12) return [0, 0, 0];
  return [Math.abs(A), cy / (6 * A), cz / (6 * A)];
}
