// Parametric, frame-based hull (port of the Python model).
//
// The hull is defined by master curves along the length (keel/rocker line, sheer line,
// deck half-breadth), a section shape from 6 control points P0..P5 generated from the
// shape sliders, and hand edits at frames: offsets of P1..P4 in normalised section units,
// blended between frames with PCHIP. Each section is a C2 not-a-knot cubic spline through
// its control points, mirrored about the centreline.

export const RHO_SW = 1025.0;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const rad = (d) => (d * Math.PI) / 180;

// ---------- interpolation helpers ----------
// PCHIP (same derivative rules as scipy.interpolate.PchipInterpolator), many columns at once.
export function makePchip(x, Y) {
  // x: n knots; Y: n rows of m values
  const n = x.length, m = Y[0].length;
  if (n === 1) return () => Y[0].slice();
  const h = [], del = [];
  for (let k = 0; k < n - 1; k++) {
    h.push(x[k + 1] - x[k]);
    del.push(Y[k].map((v, j) => (Y[k + 1][j] - v) / h[k]));
  }
  const D = Array.from({ length: n }, () => new Array(m).fill(0));
  for (let j = 0; j < m; j++) {
    if (n === 2) { D[0][j] = D[1][j] = del[0][j]; continue; }
    for (let k = 1; k < n - 1; k++) {
      const m0 = del[k - 1][j], m1 = del[k][j];
      if (m0 === 0 || m1 === 0 || Math.sign(m0) !== Math.sign(m1)) D[k][j] = 0;
      else {
        const w1 = 2 * h[k] + h[k - 1], w2 = h[k] + 2 * h[k - 1];
        D[k][j] = (w1 + w2) / (w1 / m0 + w2 / m1);
      }
    }
    const edge = (h0, h1, m0, m1) => {
      let d = ((2 * h0 + h1) * m0 - h0 * m1) / (h0 + h1);
      if (Math.sign(d) !== Math.sign(m0)) d = 0;
      else if (Math.sign(m0) !== Math.sign(m1) && Math.abs(d) > 3 * Math.abs(m0)) d = 3 * m0;
      return d;
    };
    D[0][j] = edge(h[0], h[1], del[0][j], del[1][j]);
    D[n - 1][j] = edge(h[n - 2], h[n - 3], del[n - 2][j], del[n - 3][j]);
  }
  return (t) => {
    t = clamp(t, x[0], x[n - 1]);
    let k = 0;
    while (k < n - 2 && t > x[k + 1]) k++;
    const hk = h[k], s = (t - x[k]) / hk;
    const h00 = (1 + 2 * s) * (1 - s) ** 2, h10 = s * (1 - s) ** 2, h01 = s * s * (3 - 2 * s), h11 = s * s * (s - 1);
    return Y[k].map((y0, j) => h00 * y0 + h10 * hk * D[k][j] + h01 * Y[k + 1][j] + h11 * hk * D[k + 1][j]);
  };
}

// Not-a-knot cubic spline through 2D points (same end conditions as scipy CubicSpline).
function splineSlopes(t, P) {
  const n = t.length, dx = [], sl = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(t[i + 1] - t[i]);
    sl.push([(P[i + 1][0] - P[i][0]) / dx[i], (P[i + 1][1] - P[i][1]) / dx[i]]);
  }
  // tridiagonal: sub a, diag b, super c, rhs r (2 columns)
  const a = new Array(n).fill(0), b = new Array(n).fill(0), c = new Array(n).fill(0), r = Array.from({ length: n }, () => [0, 0]);
  b[0] = dx[1]; c[0] = t[2] - t[0];
  { const d = t[2] - t[0]; for (let q = 0; q < 2; q++) r[0][q] = ((dx[0] + 2 * d) * dx[1] * sl[0][q] + dx[0] ** 2 * sl[1][q]) / d; }
  for (let i = 1; i < n - 1; i++) {
    a[i] = dx[i]; b[i] = 2 * (dx[i - 1] + dx[i]); c[i] = dx[i - 1];
    for (let q = 0; q < 2; q++) r[i][q] = 3 * (dx[i] * sl[i - 1][q] + dx[i - 1] * sl[i][q]);
  }
  b[n - 1] = dx[n - 3]; a[n - 1] = t[n - 1] - t[n - 3];
  { const d = t[n - 1] - t[n - 3]; for (let q = 0; q < 2; q++) r[n - 1][q] = (dx[n - 2] ** 2 * sl[n - 3][q] + (2 * d + dx[n - 2]) * dx[n - 3] * sl[n - 2][q]) / d; }
  // Thomas algorithm
  for (let i = 1; i < n; i++) {
    const w = a[i] / b[i - 1];
    b[i] -= w * c[i - 1];
    for (let q = 0; q < 2; q++) r[i][q] -= w * r[i - 1][q];
  }
  const s = Array.from({ length: n }, () => [0, 0]);
  for (let q = 0; q < 2; q++) {
    s[n - 1][q] = r[n - 1][q] / b[n - 1];
    for (let i = n - 2; i >= 0; i--) s[i][q] = (r[i][q] - c[i] * s[i + 1][q]) / b[i];
  }
  return s;
}

const trapz = (y, x) => { let s = 0; for (let i = 1; i < x.length; i++) s += (y[i] + y[i - 1]) * (x[i] - x[i - 1]) / 2; return s; };
export { trapz };

export class Hull {
  constructor(design) {
    this.d = design;
    this.h = design.hull;
    this.L = +this.h.loa;
    this.stations = design.stations;
    this.spos = this.stations.map((s) => s.pos);
    this._delta = this.spos.length >= 2 ? makePchip(this.spos, this.stations.map((s) => s.d.flat())) : null;
    // deck plan edits: relative change of the deck-edge half-breadth at chosen points, blended with PCHIP
    const dp = design.deck_plan || [];
    this._plan = dp.length >= 2 && dp.some((k) => k.w) ? makePchip(dp.map((k) => k.pos), dp.map((k) => [k.w])) : null;
  }

  // ---------- master curves (t = x / LOA) ----------
  keelZ(t) {
    const h = this.h, tl = clamp(h.keel_low_pos, 0.05, 0.95);
    const kl = h.keel_low_z, kt = h.keel_transom_z, kb0 = h.keel_fwd_z;
    let z = t < tl ? kl + (kt - kl) * ((tl - t) / tl) ** 2 : kl + (kb0 - kl) * ((t - tl) / (1 - tl)) ** 2;
    const ts = clamp(h.bow_rise_start, 0.5, 0.995), n = Math.max(h.bow_bluntness, 1.05);
    const s = clamp((t - ts) / (1 - ts), 0, 1);
    const f = 1 - (1 - s ** n) ** (1 / n);
    return z + (h.bow_keel_z - kb0) * f;
  }
  sheerZ(t) { const h = this.h; return h.fb_transom + (h.fb_bow - h.fb_transom) * t - h.sheer_sag * 4 * t * (1 - t); }
  halfBeam(t) { return this.baseHalfBeam(t) * this.planScale(t); }
  planScale(t) { return this._plan ? Math.max(0.05, 1 + this._plan(clamp(t, 0, 1))[0]) : 1; }
  baseHalfBeam(t) {
    const h = this.h, tm = clamp(h.beam_pos, 0.05, 0.95);
    const Bm = h.beam / 2, Bt = h.transom_beam / 2, Bb = h.bow_beam / 2;
    const pa = Math.max(h.plan_aft_exp, 1), n = Math.max(h.plan_bow_fullness, 1.05);
    let y;
    if (t < tm) y = Bm - (Bm - Bt) * clamp((tm - t) / tm, 0, 1) ** pa;
    else { const s = clamp((t - tm) / (1 - tm), 0, 1); y = Bb + (Bm - Bb) * (1 - s ** n) ** (1 / n); }
    return Math.max(y, 0.02);
  }
  deadrise(t) {
    const h = this.h, tm = clamp(h.beam_pos, 0.05, 0.95);
    const a = clamp((tm - t) / tm, 0, 1) ** 2, f = clamp((t - tm) / (1 - tm), 0, 1) ** 2;
    return h.deadrise_mid + (h.deadrise_transom - h.deadrise_mid) * a + (h.deadrise_bow - h.deadrise_mid) * f;
  }
  deckCrown(t) { return this.h.deck_crown * this.halfBeam(t) / (this.h.beam / 2); }
  frame(t) {
    const Y = this.halfBeam(t), zk = this.keelZ(t), zs = this.sheerZ(t);
    return { Y, zk, zs, D: Math.max(zs - zk, 1e-3) };
  }

  // ---------- section control points ----------
  baseNorm(t) {
    const { Y, zk, zs, D } = this.frame(t);
    const tb = Math.tan(rad(this.deadrise(t))), tf = Math.tan(rad(this.h.flare));
    const hgt = clamp((D - Y * tb) / (1 - tf * tb), 0.08 * D, 0.92 * D);
    const C = [Math.max(Y - hgt * tf, 0.15 * Y), zs - hgt];
    const P0 = [0, zk], S = [Y, zs], r = clamp(this.h.bilge_round, 0, 1);
    const lerp = (A, B, f) => [A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f];
    const P1 = lerp(P0, C, 0.45);
    const P2 = lerp(C, P0, 0.08 + 0.35 * r);
    const P4 = lerp(C, S, 0.08 + 0.45 * r);
    const P3 = lerp(C, [(P2[0] + P4[0]) / 2, (P2[1] + P4[1]) / 2], 0.25 + 0.55 * r);
    return [P0, P1, P2, P3, P4, S].map(([y, z]) => [y / Y, (z - zk) / D]);
  }
  delta(t) {
    const out = [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]];
    if (this._delta) { const v = this._delta(t); for (let j = 0; j < 4; j++) out[j + 1] = [v[2 * j], v[2 * j + 1]]; }
    return out;
  }
  points(t) {
    const { Y, zk, D } = this.frame(t), b = this.baseNorm(t), d = this.delta(t);
    return b.map(([u, v], j) => [(u + d[j][0]) * Y, zk + (v + d[j][1]) * D]);
  }
  static sectionCurve(P, m = 32) {
    const full = [];
    for (let j = 5; j >= 1; j--) full.push([-P[j][0], P[j][1]]);
    for (let j = 0; j <= 5; j++) full.push(P[j]);
    const t = [0];
    for (let i = 1; i < full.length; i++) t.push(t[i - 1] + Math.sqrt(Math.max(Math.hypot(full[i][0] - full[i - 1][0], full[i][1] - full[i - 1][1]), 1e-9)));
    const s = splineSlopes(t, full), out = [];
    let k = 5;
    for (let i = 0; i < m; i++) {
      const u = t[5] + (t[10] - t[5]) * i / (m - 1);
      while (k < 9 && u > t[k + 1]) k++;
      const hk = t[k + 1] - t[k], q = (u - t[k]) / hk;
      const h00 = (1 + 2 * q) * (1 - q) ** 2, h10 = q * (1 - q) ** 2, h01 = q * q * (3 - 2 * q), h11 = q * q * (q - 1);
      out.push([0, 1].map((c) => h00 * full[k][c] + h10 * hk * s[k][c] + h01 * full[k + 1][c] + h11 * hk * s[k + 1][c]));
    }
    return out;
  }
  sampleT(n = 150) {
    const ts = [];
    for (let i = 0; i < n; i++) { const s = i / (n - 1); ts.push(clamp(s - 0.6 * Math.sin(2 * Math.PI * s) / (2 * Math.PI), 0, 1)); }
    for (let i = 0; i < 25; i++) { const v = 0.9 + 0.1 * i / 24; ts.push(1 - (1 - v) ** 1.5 * (0.1 / 0.1 ** 1.5)); }
    ts.push(...this.spos);
    return [...new Set(ts.map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b);
  }
  curves(ts, m = 32) {
    const P = ts.map((t) => this.points(t));
    return { P, C: P.map((p) => Hull.sectionCurve(p, m)) };
  }

  build(nx = 150, m = 32, deckCols = 17) {
    const t = this.sampleT(nx), x = t.map((v) => v * this.L);
    const { P, C } = this.curves(t, m);
    const n = t.length, cols = 2 * m - 1;
    const hull = new Float64Array(n * cols * 3), deck = new Float64Array(n * deckCols * 3);
    const ends = [];
    for (let i = 0; i < n; i++) {
      const c = C[i];
      let o = i * cols * 3;
      for (let k = m - 1; k >= 1; k--) { hull[o++] = x[i]; hull[o++] = -c[k][0]; hull[o++] = c[k][1]; }
      for (let k = 0; k < m; k++) { hull[o++] = x[i]; hull[o++] = c[k][0]; hull[o++] = c[k][1]; }
      const { Y, zs } = this.frame(t[i]), cr = this.deckCrown(t[i]);
      let od = i * deckCols * 3;
      for (let q = 0; q < deckCols; q++) {
        const u = -1 + 2 * q / (deckCols - 1);
        deck[od++] = x[i]; deck[od++] = Y * u; deck[od++] = zs + cr * (1 - u * u);
      }
      if (i === 0 || i === n - 1) {
        const ring = Array.from(hull.slice(i * cols * 3, (i + 1) * cols * 3));
        for (let q = deckCols - 2; q >= 1; q--) ring.push(...deck.slice((i * deckCols + q) * 3, (i * deckCols + q) * 3 + 3));
        ends.push(ring);
      }
    }
    return { t, x, P, C, hull, deck, cols, rows: n, deckCols, ends, hydro: this.hydrostatics(t, C) };
  }

  // ---------- hydrostatics at the DWL (z = 0) ----------
  static clipBelow(poly, z0 = 0) {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const ia = a[1] <= z0, ib = b[1] <= z0;
      if (ia) out.push(a);
      if (ia !== ib) { const f = (z0 - a[1]) / (b[1] - a[1]); out.push([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]); }
    }
    return out;
  }
  static areaCentroid(poly) {
    if (poly.length < 3) return [0, 0, 0];
    let A = 0, cy = 0, cz = 0;
    for (let i = 0; i < poly.length; i++) {
      const [y, z] = poly[i], [y1, z1] = poly[(i + 1) % poly.length], cr = y * z1 - y1 * z;
      A += cr; cy += (y + y1) * cr; cz += (z + z1) * cr;
    }
    A /= 2;
    if (Math.abs(A) < 1e-12) return [0, 0, 0];
    return [Math.abs(A), cy / (6 * A), cz / (6 * A)];
  }
  // Waterline: z_w(x) = h + th * (x - xr). Defaults give the sketch DWL (z = 0).
  waterZ(x, wl) { return wl ? wl.h + wl.th * (x - wl.xr) : 0; }
  hydrostatics(t, C0, wl = null) {
    const x = t.map((v) => v * this.L), n = t.length;
    const zw = x.map((xi) => this.waterZ(xi, wl));
    const C = C0.map((c, i) => c.map(([y, z]) => [y, z - zw[i]])); // heights measured from the local waterline
    const A = new Array(n).fill(0), zc = new Array(n).fill(0), ywl = new Array(n).fill(0), girth = new Array(n).fill(0);
    C.forEach((c, i) => {
      const poly = [...c, [0, c[c.length - 1][1]]];
      const [a, , cz] = Hull.areaCentroid(Hull.clipBelow(poly));
      A[i] = 2 * a; zc[i] = cz + zw[i];
      if (c[0][1] <= 0) {
        let k = c.findIndex((p) => p[1] > 0);
        let seg = 0;
        if (k > 0) {
          const a0 = c[k - 1], b0 = c[k], f = (0 - a0[1]) / (b0[1] - a0[1]);
          ywl[i] = a0[0] + f * (b0[0] - a0[0]);
          for (let j = 1; j < k; j++) seg += Math.hypot(c[j][0] - c[j - 1][0], c[j][1] - c[j - 1][1]);
          seg += f * Math.hypot(b0[0] - a0[0], b0[1] - a0[1]);
        } else {
          k = c.length - 1; ywl[i] = c[k][0];
          for (let j = 1; j <= k; j++) seg += Math.hypot(c[j][0] - c[j - 1][0], c[j][1] - c[j - 1][1]);
        }
        girth[i] = 2 * seg;
      }
    });
    const V = trapz(A, x);
    const res = { volume: V, mass: V * RHO_SW };
    if (V <= 1e-6) return res;
    const wet = A.map((a, i) => (a > 1e-6 ? i : -1)).filter((i) => i >= 0);
    const ia = Math.max(wet[0] - 1, 0), iff = Math.min(wet[wet.length - 1] + 1, n - 1);
    const xa = x[ia], xf = x[iff], lwl = xf - xa, bwl = 2 * Math.max(...ywl);
    const T = Math.max(...t.map((v, i) => zw[i] - this.keelZ(v))), amax = Math.max(...A);
    const swl = trapz(ywl, x);
    Object.assign(res, {
      lcb: trapz(A.map((a, i) => a * x[i]), x) / V,
      vcb: trapz(A.map((a, i) => a * zc[i]), x) / V,
      lwl, x_wl_aft: xa, x_wl_fwd: xf, bwl, t_canoe: T,
      awp: 2 * swl, lcf: trapz(ywl.map((y, i) => y * x[i]), x) / Math.max(swl, 1e-9),
      wetted: trapz(girth, x), amax, x_amax: x[A.indexOf(amax)],
      cb: V / Math.max(lwl * bwl * T, 1e-9), cp: V / Math.max(amax * lwl, 1e-9),
      cwp: 2 * swl / Math.max(lwl * bwl, 1e-9),
      it: (2 / 3) * trapz(ywl.map((y) => y ** 3), x),
    });
    res.bm = res.it / V;
    res.km = res.vcb + res.bm;
    res.sac = [x, A];
    res.wl = wl || { h: 0, th: 0, xr: 0 };
    return res;
  }

  // Lean volume and longitudinal moment below a waterline (used by the flotation solver).
  // Allocation-free: area of each half-section below its waterline via a clipped shoelace sum.
  static volMoment(x, C, h, th, xr) {
    let V = 0, M = 0, pa = 0;
    for (let i = 0; i < x.length; i++) {
      const zw = h + th * (x[i] - xr), c = C[i], n = c.length;
      let A2 = 0, py = 0, pz = 0, first = true, fy = 0, fz = 0;
      const emit = (y, z) => { if (first) { fy = y; fz = z; first = false; } else A2 += py * z - y * pz; py = y; pz = z; };
      // closed polygon: curve points, then (0, sheer) back to the keel
      for (let k = 0; k <= n; k++) {
        const a = k < n ? c[k] : [0, c[n - 1][1]];
        const b = k + 1 < n ? c[k + 1] : (k + 1 === n ? [0, c[n - 1][1]] : c[0]);
        const za = a[1] - zw, zb = b[1] - zw;
        if (za <= 0) emit(a[0], za);
        if ((za <= 0) !== (zb <= 0)) { const f = za / (za - zb); emit(a[0] + f * (b[0] - a[0]), 0); }
      }
      if (!first) A2 += py * fz - fy * pz;
      const area = Math.abs(A2); // = 2 x half-area = full section area
      if (i) { const dx = x[i] - x[i - 1]; V += (area + pa) * dx / 2; M += (area * x[i] + pa * x[i - 1]) * dx / 2; }
      pa = area;
    }
    return [V, M];
  }

  // ---------- 2D fairing lines ----------
  static waterline(C, z0) {
    return C.map((c) => {
      for (let k = 0; k < c.length - 1; k++) {
        const a = c[k][1] - z0, b = c[k + 1][1] - z0;
        if (Math.sign(a) !== Math.sign(b)) { const f = a / (a - b); return c[k][0] + f * (c[k + 1][0] - c[k][0]); }
      }
      return null;
    });
  }
  static buttock(C, y0) {
    return C.map((c) => {
      for (let k = 0; k < c.length - 1; k++) {
        const a = c[k][0] - y0, b = c[k + 1][0] - y0;
        if (Math.sign(a) !== Math.sign(b)) { const f = a / (a - b); return c[k][1] + f * (c[k + 1][1] - c[k][1]); }
      }
      return null;
    });
  }
}
