// Everything the viewer needs for one design: meshes, frames, 2D lines, hydrostatics, balance.
import { normalise } from './defaults.js';
import { Hull } from './hull.js';
import { buildAppendages } from './appendages.js';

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
    waterlines: [-0.10, 0.0, 0.10, 0.20, 0.30].map((z) => ({ z, y: Hull.waterline(g.C, z) })),
    buttocks: [0.3, 0.6, 0.9, 1.2].map((y) => ({ y, z: Hull.buttock(g.C, y) })),
  };
  const hy = { ...g.hydro };
  const appVol = bal.vol_fin + bal.vol_bulb + bal.vol_rudder;
  hy.appendage_volume = appVol;
  hy.total_mass = ((hy.volume || 0) + appVol) * 1025.0;
  const lwl = hy.lwl || hull.L;
  bal.lead = bal.ce_x - bal.clr_x;
  bal.lead_pct = 100 * bal.lead / Math.max(lwl, 1e-6);
  bal.sa_disp = bal.sail_total / Math.max(hy.total_mass / 1025.0, 1e-6) ** (2 / 3);
  hy.disp_len = lwl > 0 ? (hy.total_mass / 1016.05) / ((lwl / 0.3048) / 100) ** 3 : 0;
  return {
    design, hullModel: hull, geo: g,
    hull: { rows: g.rows, cols: g.cols, pos: g.hull },
    deck: { rows: g.rows, cols: g.deckCols, pos: g.deck },
    ends: g.ends, parts, rig_lines: lines, sails, stations, lines: lines2d, hydro: hy, balance: bal,
  };
}
