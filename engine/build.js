// Everything the viewer needs for one design: meshes, frames, 2D lines, hydrostatics, balance.
import { normalise } from './defaults.js';
import { Hull } from './hull.js';
import { buildAppendages } from './appendages.js';
import { weightEstimate } from './weights.js';
import { solveFloat, gzCurve } from './flotation.js';

export function buildPayload(input) {
  const design = normalise(input);
  const hull = new Hull(design);
  const g = hull.build();
  const { parts, lines, sails, bal } = buildAppendages(hull, design);

  const stations = design.stations.map((s) => {
    const P = hull.points(s.pos), C = Hull.sectionCurve(P, 48), f = hull.frame(s.pos);
    return {
      pos: s.pos, x: s.pos * hull.L, curve: C.flat(), pts: P.flat(), base: hull.baseNorm(s.pos).flat(), d: s.d,
      Y: f.Y, zk: f.zk, zs: f.zs, D: f.D, crown: hull.deckCrown(s.pos),
    };
  });
  const t = g.t;
  const lines2d = {
    x: g.x,
    keel: t.map((v) => hull.keelZ(v)),
    sheer: t.map((v) => hull.sheerZ(v)),
    deck_cl: t.map((v) => hull.sheerZ(v) + hull.deckCrown(v)),
    half_beam: t.map((v) => hull.halfBeam(v)),
    half_beam_base: t.map((v) => hull.baseHalfBeam(v)),
    deck_plan: design.deck_plan.map((k) => ({ pos: k.pos, w: k.w, x: k.pos * hull.L, y: hull.halfBeam(k.pos), base: hull.baseHalfBeam(k.pos) })),
    waterlines: [-0.10, 0.0, 0.10, 0.20, 0.30].map((z) => ({ z, y: Hull.waterline(g.C, z) })),
    buttocks: [0.3, 0.6, 0.9, 1.2].map((y) => ({ y, z: Hull.buttock(g.C, y) })),
  };
  const hy = { ...g.hydro };
  const appVol = bal.vol_fin + bal.vol_bulb + bal.vol_rudder;
  hy.appendage_volume = appVol;
  hy.total_mass = ((hy.volume || 0) + appVol) * 1025.0;

  // weight estimate and floating condition at that weight
  const wt = weightEstimate(design, hull, g, parts, sails);
  const fl = solveFloat(hull, g, parts, wt.total, wt.lcg);
  const fh = hull.hydrostatics(g.t, g.C, fl);
  const flo = {
    ...fh, weight: wt.total, lcg: wt.lcg, vcg: wt.vcg, h: fl.h, th: fl.th, xr: fl.xr, converged: fl.converged,
    trim_deg: Math.atan(fl.th) * 180 / Math.PI,
    z_transom: fl.h + fl.th * (0 - fl.xr), z_bow: fl.h + fl.th * (hull.L - fl.xr),
    draft: design.keel.draft + fl.h + fl.th * (design.keel.pos - fl.xr),
    freeboard_min: Math.min(...g.t.map((t, i) => hull.sheerZ(t) - (fl.h + fl.th * (g.x[i] - fl.xr)))),
    total_mass: wt.total, appendage_volume: appVol,
  };
  flo.km = (fh.vcb || 0) + (fh.bm || 0);
  flo.gm_small = flo.km - wt.vcg;
  const lwl = flo.lwl || hy.lwl || hull.L;
  bal.lead = bal.ce_x - bal.clr_x;
  bal.lead_pct = 100 * bal.lead / Math.max(lwl, 1e-6);
  bal.sa_disp = bal.sail_total / Math.max(wt.total / 1025.0, 1e-6) ** (2 / 3);
  hy.disp_len = hy.lwl > 0 ? (hy.total_mass / 1016.05) / ((hy.lwl / 0.3048) / 100) ** 3 : 0;
  flo.disp_len = (wt.total / 1016.05) / ((lwl / 0.3048) / 100) ** 3;
  return {
    design, hullModel: hull, geo: g,
    hull: { rows: g.rows, cols: g.cols, pos: g.hull },
    deck: { rows: g.rows, cols: g.deckCols, pos: g.deck },
    ends: g.ends, parts, rig_lines: lines, sails, stations, lines: lines2d, hydro: hy, balance: bal, weights: wt, float: flo,
  };
}

// Large-angle stability for a built payload (slower, ~30-60 ms: call when needed).
export function stability(payload) {
  const f = payload.float;
  return gzCurve(payload.hullModel, payload.geo, payload.parts, f.weight, f.vcg, { h: f.h, th: f.th, xr: f.xr });
}
