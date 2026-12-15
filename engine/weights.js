// Weight estimate: the shell from the laminate and surface areas, plus listed items, plus crew.
import { keelGeometry, meshVolume } from './appendages.js';

// Areal weight (kg/m2) of a mahogany/carbon/cedar skin.
export function arealWeight(lam, part) {
  const p = lam[part];
  const outer = p.outer_mm / 1000 * lam.outer_density;
  const inner = p.inner_mm / 1000 * lam.inner_density;
  const carbon = p.carbon_plies * p.carbon_gsm / 1000 / Math.max(lam.fibre_fraction, 0.2);
  const glue = (p.carbon_plies > 0 ? 2 : 1) * lam.glue_kgm2;
  return { outer, inner, carbon, glue, finish: lam.finish_kgm2, total: outer + inner + carbon + glue + lam.finish_kgm2 };
}

// Area and centroid of a quad grid (rows x cols x 3, flat).
function gridArea(pos, rows, cols) {
  let A = 0, cx = 0, cz = 0;
  const P = (i, j) => { const k = 3 * (i * cols + j); return [pos[k], pos[k + 1], pos[k + 2]]; };
  const tri = (a, b, c) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const ar = 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    A += ar; cx += ar * (a[0] + b[0] + c[0]) / 3; cz += ar * (a[2] + b[2] + c[2]) / 3;
  };
  for (let i = 0; i < rows - 1; i++) for (let j = 0; j < cols - 1; j++) {
    const a = P(i, j), b = P(i, j + 1), c = P(i + 1, j), d = P(i + 1, j + 1);
    tri(a, c, b); tri(b, c, d);
  }
  return { area: A, x: cx / A, z: cz / A };
}
function ringArea(ring) {
  // planar end face (constant x): polygon in y-z
  let A = 0, cz = 0;
  const n = ring.length / 3;
  for (let i = 0; i < n; i++) {
    const y = ring[3 * i + 1], z = ring[3 * i + 2], y1 = ring[3 * ((i + 1) % n) + 1], z1 = ring[3 * ((i + 1) % n) + 2];
    const cr = y * z1 - y1 * z; A += cr; cz += (z + z1) * cr;
  }
  A /= 2;
  return { area: Math.abs(A), x: ring[0], z: A ? cz / (6 * A) : 0 };
}

export function weightEstimate(design, hull, geo, parts, sails) {
  const lam = design.laminate, w = design.weights, k = design.keel, rig = design.rig, L = hull.L;
  const rows = [];
  const add = (name, mass, x, z, basis, auto = true, index = null) => rows.push({ name, mass, x, z, basis, auto, index });

  // shell
  const hullA = gridArea(geo.hull, geo.rows, geo.cols);
  const ends = geo.ends.map(ringArea);
  const deckA = gridArea(geo.deck, geo.rows, geo.deckCols);
  const aw = arealWeight(lam, 'hull'), ad = arealWeight(lam, 'deck');
  add('Hull shell', hullA.area * aw.total, hullA.x, hullA.z, `${hullA.area.toFixed(1)} m² × ${aw.total.toFixed(2)} kg/m²`);
  const endArea = ends.reduce((s, e) => s + e.area, 0);
  add('Transom and bow faces', endArea * aw.total, (ends[0].x * ends[0].area + ends[1].x * ends[1].area) / Math.max(endArea, 1e-9),
    (ends[0].z * ends[0].area + ends[1].z * ends[1].area) / Math.max(endArea, 1e-9), `${endArea.toFixed(2)} m² × ${aw.total.toFixed(2)} kg/m²`);
  add('Deck', deckA.area * ad.total, deckA.x, deckA.z, `${deckA.area.toFixed(1)} m² × ${ad.total.toFixed(2)} kg/m²`);
  const shell = rows.reduce((s, r) => s + r.mass, 0);
  add('Framing: frames, bulkheads, stringers, floors', shell * lam.framing_pct / 100, hullA.x, (hullA.z + deckA.z) / 2,
    `${lam.framing_pct}% of shell`);

  // keel bulb from the spec mass, at the bulb centroid
  const bc = meshVolume(parts.keel_bulb).centroid;
  add('Keel bulb (lead)', k.bulb_mass, bc[0], bc[2], 'Melges 32 spec');

  // placed items
  const { kzRoot } = keelGeometry(hull, design);
  const fc = meshVolume(parts.keel_fin).centroid, rc = meshVolume(parts.rudder).centroid;
  const tm = Math.min(Math.max(rig.mast_pos / L, 0), 1), deckZ = hull.sheerZ(tm) + hull.deckCrown(tm);
  const ceX = sails.main.concat(sails.jib).reduce((s, p) => s + p[0], 0) / 6;
  const ceZ = sails.main.concat(sails.jib).reduce((s, p) => s + p[2], 0) / 6;
  const where = {
    fin: [fc[0], fc[2]],
    fin_root: [k.pos, kzRoot + 0.15],
    rudder: [rc[0], rc[2]],
    mast: [rig.mast_pos - Math.sin(rig.mast_rake * Math.PI / 180) * rig.mast_height * 0.45, deckZ + rig.mast_height * 0.45],
    boom: [rig.mast_pos - rig.boom_length / 2, deckZ + rig.boom_height],
    rigging: [rig.mast_pos, deckZ + rig.I * 0.4],
    sails: [ceX, ceZ],
    deck: [L * 0.45, deckA.z + 0.1],
    cockpit: [L * 0.3, hull.sheerZ(0.3) - 0.1],
  };
  (w.items || []).forEach((it, i) => {
    const pos = it.at && where[it.at] ? where[it.at] : [it.x ?? L / 2, it.z ?? 0.3];
    add(it.name, +it.mass || 0, pos[0], pos[1], it.at ? 'placed automatically' : 'placed by hand', false, i);
  });

  const light = rows.reduce((s, r) => s + r.mass, 0);
  if (w.condition === 'sailing' && w.crew.count > 0) add(`Crew (${w.crew.count} × ${w.crew.mass} kg)`, w.crew.count * w.crew.mass, w.crew.x, w.crew.z, 'sailing condition', true, 'crew');
  const total = rows.reduce((s, r) => s + r.mass, 0);
  const lcg = rows.reduce((s, r) => s + r.mass * r.x, 0) / total;
  const vcg = rows.reduce((s, r) => s + r.mass * r.z, 0) / total;
  return { rows, light, total, lcg, vcg, areal: { hull: aw, deck: ad }, areas: { hull: hullA.area, deck: deckA.area, ends: endArea } };
}
