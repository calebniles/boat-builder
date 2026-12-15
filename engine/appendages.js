// Keel (fin + bulb), rudder and rig as simple meshes, plus balance numbers.
// Melges 32 placeholders: real fin/bulb/rudder shapes replace these later.
import { trapz } from './hull.js';

export const LEAD = 11340.0;
const rad = (d) => (d * Math.PI) / 180;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(...a);
const mean = (pts) => mul(pts.reduce(add, [0, 0, 0]), 1 / pts.length);

export const nacaHalf = (xc, tc) => 5 * tc * (0.2969 * Math.sqrt(xc) - 0.1260 * xc - 0.3516 * xc ** 2 + 0.2843 * xc ** 3 - 0.1036 * xc ** 4);

// Closed foil outline [x from LE, y], LE first, upper then lower.
export function foilLoop(chord, tc, n = 24) {
  const xc = Array.from({ length: n }, (_, i) => (1 - Math.cos(Math.PI * i / (n - 1))) / 2);
  const upper = xc.map((x) => [x * chord, nacaHalf(x, tc) * chord]);
  const lower = [];
  for (let i = n - 2; i >= 1; i--) lower.push([xc[i] * chord, -nacaHalf(xc[i], tc) * chord]);
  return [...upper, ...lower];
}

// rings: closed loops with equal point counts -> {pos: flat, idx: flat}; walls and caps face outward.
export function meshFromRings(R, cap = true) {
  const nr = R.length, k = R[0].length;
  const pos = R.flat();
  let tri = [];
  for (let i = 0; i < nr - 1; i++) for (let j = 0; j < k; j++) {
    const a = i * k + j, b = i * k + (j + 1) % k, c = (i + 1) * k + j, d = (i + 1) * k + (j + 1) % k;
    tri.push([a, c, b], [b, c, d]);
  }
  {
    const c0 = mean(R[0]), [a, b, c] = tri[0].map((q) => pos[q]);
    if (dot(cross(sub(b, a), sub(c, a)), sub(mean([a, b, c]), c0)) < 0) tri = tri.map(([p, q, r]) => [p, r, q]);
  }
  if (cap) {
    for (const [i, nb] of [[0, 1], [nr - 1, nr - 2]]) {
      const cidx = pos.length, cen = mean(R[i]);
      pos.push(cen);
      const out = sub(cen, mean(R[nb]));
      const flip = dot(cross(sub(R[i][0], cen), sub(R[i][1], cen)), out) < 0;
      for (let j = 0; j < k; j++) {
        const a = i * k + j, b = i * k + (j + 1) % k;
        tri.push(flip ? [cidx, b, a] : [cidx, a, b]);
      }
    }
  }
  return { pos: pos.flat(), idx: tri.flat() };
}

export function meshVolume(m) {
  const P = (i) => [m.pos[3 * i], m.pos[3 * i + 1], m.pos[3 * i + 2]];
  let v = 0, cen = [0, 0, 0];
  for (let i = 0; i < m.idx.length; i += 3) {
    const a = P(m.idx[i]), b = P(m.idx[i + 1]), c = P(m.idx[i + 2]);
    const dv = dot(a, cross(b, c)) / 6;
    v += dv; cen = add(cen, mul(add(add(a, b), c), dv / 4));
  }
  return { vol: Math.abs(v), centroid: Math.abs(v) > 1e-12 ? mul(cen, 1 / v) : [0, 0, 0] };
}

// Fin/blade: reference line at fracAhead of chord, swept aft by rake toward the tip.
export function foilRings(xRef, zRoot, zTip, c0, c1, tc, rakeDeg, fracAhead = 0.25, nSpan = 6, nFoil = 24) {
  const rings = [], span = zRoot - zTip;
  for (let i = 0; i < nSpan; i++) {
    const s = i / (nSpan - 1), z = zRoot - s * span, c = c0 + (c1 - c0) * s;
    const xr = xRef - Math.tan(rad(rakeDeg)) * s * span, xle = xr + fracAhead * c;
    rings.push(foilLoop(c, tc, nFoil).map(([a, b]) => [xle - a, b, z]));
  }
  return rings;
}
export function bulbProfile(length, dia, n = 28) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const s = (1 - Math.cos(Math.PI * i / (n - 1))) / 2;
    out.push([s, Math.max(nacaHalf(s, 0.2) / nacaHalf(0.3, 0.2) * dia / 2, 0.004)]);
  }
  return out;
}
function bulbMesh(xc, zc, length, dia, nLen = 28, nRad = 20) {
  const rings = bulbProfile(length, dia, nLen).map(([s, r]) => {
    const x = xc + length / 2 - s * length;
    return Array.from({ length: nRad }, (_, j) => { const th = 2 * Math.PI * j / nRad; return [x, r * Math.cos(th), zc + r * Math.sin(th)]; });
  });
  return meshFromRings(rings);
}
function tubeMesh(p0, p1, a, b, n = 14) {
  let ax = sub(p1, p0); ax = mul(ax, 1 / norm(ax));
  const side = [0, 1, 0];
  let fa = cross(side, ax); fa = mul(fa, 1 / norm(fa));
  const ring = (p) => Array.from({ length: n }, (_, j) => { const th = 2 * Math.PI * j / n; return add(add(p, mul(fa, Math.cos(th) * a)), mul(side, Math.sin(th) * b)); });
  return meshFromRings([ring(p0), ring(p1)]);
}

export function keelGeometry(hull, design) {
  const k = design.keel, L = hull.L;
  const kzRoot = hull.keelZ(k.pos / L) + 0.06, zBulb = -k.draft + k.bulb_dia / 2;
  const span = kzRoot - zBulb, xTipQc = k.pos - Math.tan(rad(k.rake)) * span;
  return { kzRoot, zBulb, xBulb: xTipQc + k.bulb_offset };
}
export function rudderRoot(hull, design) {
  const r = design.rudder;
  return hull.keelZ(Math.min(Math.max(r.pos / hull.L, 0), 1)) + 0.04;
}

export function buildAppendages(hull, design) {
  const k = design.keel, r = design.rudder, rig = design.rig, L = hull.L;
  const out = {};
  const { kzRoot, zBulb, xBulb } = keelGeometry(hull, design);
  out.keel_fin = meshFromRings(foilRings(k.pos, kzRoot, zBulb, k.root_chord, k.tip_chord, k.thickness, k.rake));
  out.keel_bulb = bulbMesh(xBulb, zBulb, k.bulb_length, k.bulb_dia);
  const rzRoot = rudderRoot(hull, design);
  out.rudder = meshFromRings(foilRings(r.pos, rzRoot, -r.draft, r.root_chord, r.tip_chord, r.thickness, r.rake, r.balance));

  // rig
  const tm = Math.min(Math.max(rig.mast_pos / L, 0), 1);
  const deckZ = hull.sheerZ(tm) + hull.deckCrown(tm);
  const rk = rad(rig.mast_rake), mastDir = [-Math.sin(rk), 0, Math.cos(rk)];
  const base = [rig.mast_pos, 0, deckZ], top = add(base, mul(mastDir, rig.mast_height));
  out.mast = tubeMesh(base, top, 0.09, 0.05);
  const goose = add(add(base, mul(mastDir, rig.boom_height)), [-0.09, 0, 0]);
  const bd = rad(rig.boom_droop), boomDir = [-Math.cos(bd), 0, -Math.sin(bd)];
  out.boom = tubeMesh(goose, add(goose, mul(boomDir, rig.boom_length)), 0.06, 0.04);

  const lines = {};
  const tackX = rig.mast_pos + rig.J, tt = Math.min(Math.max(tackX / L, 0), 1);
  const tack = [tackX, 0, hull.sheerZ(tt) + hull.deckCrown(tt)];
  const hound = add(add(base, mul(mastDir, rig.I)), [0.09, 0, 0]);
  lines.forestay = [tack, hound];
  const cpx = rig.mast_pos - 0.25, yb = hull.halfBeam(cpx / L) - 0.06, zc = hull.sheerZ(cpx / L);
  lines.shroud_s = [[cpx, yb, zc], hound];
  lines.shroud_p = [[cpx, -yb, zc], hound];

  const sails = {};
  sails.main = [goose, add(goose, mul(mastDir, rig.P)), add(goose, mul(boomDir, rig.E))];
  sails.jib = [tack, add(tack, mul(sub(hound, tack), 0.97)), add(add(base, mul(mastDir, 0.55)), [-0.15, 0, 0])];

  // ---- volumes, balance ----
  const vf = meshVolume(out.keel_fin).vol, vb = meshVolume(out.keel_bulb).vol, vr = meshVolume(out.rudder).vol;
  const triArea = (p) => [0.5 * norm(cross(sub(p[1], p[0]), sub(p[2], p[0]))), mean(p)];
  const [am, cm] = triArea(sails.main), [aj, cj] = triArea(sails.jib);
  const ce = mul(add(mul(cm, am), mul(cj, aj)), 1 / (am + aj));
  const foilLat = (xRef, zr, zt, c0, c1, rake, fa) => {
    const span = zr - zt, a = (c0 + c1) / 2 * span;
    const xm = xRef - Math.tan(rad(rake)) * span / 2 + fa * (c0 + c1) / 2 - (c0 + c1) / 4;
    return [a, [xm, (zr + zt) / 2]];
  };
  const [afin, cfin] = foilLat(k.pos, Math.min(kzRoot, 0), zBulb, k.root_chord, k.tip_chord, k.rake, 0.25);
  const [arud, crud] = foilLat(r.pos, Math.min(rzRoot, 0), -r.draft, r.root_chord, r.tip_chord, r.rake, r.balance);
  const xs = Array.from({ length: 200 }, (_, i) => L * i / 199);
  const depth = xs.map((x) => Math.max(-hull.keelZ(x / L), 0));
  const acb = trapz(depth, xs);
  const ccb = [trapz(depth.map((d, i) => d * xs[i]), xs) / Math.max(acb, 1e-9), -trapz(depth.map((d) => d * d / 2), xs) / Math.max(acb, 1e-9)];
  const alat = afin + arud + acb;
  const clr = [(afin * cfin[0] + arud * crud[0] + acb * ccb[0]) / alat, (afin * cfin[1] + arud * crud[1] + acb * ccb[1]) / alat];
  const bal = {
    sail_main: am, sail_jib: aj, sail_total: am + aj,
    ce_x: ce[0], ce_z: ce[2], clr_x: clr[0], clr_z: clr[1], lat_area: alat,
    vol_fin: vf, vol_bulb: vb, vol_rudder: vr, bulb_mass_from_volume: vb * LEAD,
  };
  return { parts: out, lines, sails, bal };
}
