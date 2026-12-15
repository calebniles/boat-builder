// Preliminary strength checks with factors of safety.
//
// Panel pressures follow the shape of ISO 12215-5 (sailing mode): base pressures from the
// loaded displacement, a design-category factor and a panel-area factor. Panel stress uses
// layered (mahogany / carbon / cedar) plate bending with the ISO aspect-ratio factor k2.
// Keel, rudder stock and chainplate loads use simple, stated load cases. All of this is a
// design aid for sizing, not a certified scantling or a substitute for an engineer's review.
import { meshVolume, keelGeometry, rudderRoot } from './appendages.js';

export const METALS = {
  '316': { name: '316 stainless', sy: 205 },
  '2205': { name: '2205 duplex stainless', sy: 450 },
  '6061': { name: '6061-T6 aluminium', sy: 240 },
  'ti5': { name: 'Titanium grade 5', sy: 830 },
  'carbon': { name: 'Carbon tube (ultimate)', sy: 600 },
};
export const CATEGORY_K = { A: 1.0, B: 0.8, C: 0.6, D: 0.4 };
const G = 9.81;

// ISO 12215-5 panel aspect-ratio factor (bending moment coefficient), capped at 0.5.
export function k2(ar) {
  ar = Math.max(1, ar);
  return Math.min(0.5, (0.271 * ar * ar + 0.910 * ar - 0.554) / (ar * ar - 0.313 * ar + 1.351));
}

// Layered skin: per-unit-width bending stiffness and the peak stress in each layer.
export function laminateBending(lam, part, mat, M) {
  const p = lam[part];
  const tc = p.carbon_plies * p.carbon_gsm / 1000 / (1.8 * 1000) / Math.max(mat.carbon.vf, 0.2) * 1000; // mm
  const layers = [
    { name: 'mahogany', t: p.outer_mm, E: mat.outer.E, s: mat.outer.s },
    { name: 'carbon', t: tc, E: mat.carbon.E, s: mat.carbon.s },
    { name: 'cedar', t: p.inner_mm, E: mat.inner.E, s: mat.inner.s },
  ].filter((l) => l.t > 0);
  let z = 0;
  for (const l of layers) { l.z0 = z; l.z1 = z + l.t; z += l.t; }
  const T = z;
  const EA = layers.reduce((s, l) => s + l.E * l.t, 0);
  const zn = layers.reduce((s, l) => s + l.E * l.t * (l.z0 + l.z1) / 2, 0) / EA;
  const EI = layers.reduce((s, l) => s + l.E * (l.t ** 3 / 12 + l.t * ((l.z0 + l.z1) / 2 - zn) ** 2), 0); // GPa·mm³ per mm
  // M in N·mm per mm of width; stress (MPa) = M * E * y / EI with E in GPa cancels units
  const out = layers.map((l) => {
    const y = Math.max(Math.abs(l.z0 - zn), Math.abs(l.z1 - zn));
    const sigma = M * l.E * y / EI;
    return { ...l, sigma, fos: l.s / Math.max(sigma, 1e-9) };
  });
  return { layers: out, thickness: T, carbon_mm: tc, fos: Math.min(...out.map((l) => l.fos)), critical: out.reduce((a, b) => (a.fos < b.fos ? a : b)) };
}

export function structureChecks(design, payload, stab) {
  const S = design.structure, lam = design.laminate, W = payload.weights, F = payload.float, hull = payload.hullModel;
  const mLDC = W.total, kDC = CATEGORY_K[S.category] ?? 0.6, lwl = F.lwl || hull.L;
  const kAR = (b, l) => {
    const AD = Math.min(b * l, 2.5 * b * b);
    return Math.min(1, Math.max(0.25, 0.1 * mLDC ** 0.15 / AD ** 0.3));
  };
  const panels = [];
  const panel = (name, part, P_kpa, b, l, target, note) => {
    const ar = l / b, kk = k2(ar);
    const M = kk * (P_kpa / 1000) * (b * 1000) ** 2 / 6; // N·mm/mm  (P in N/mm², b in mm)
    const r = laminateBending(lam, part, S.materials, M);
    panels.push({ name, part, P: P_kpa, b, l, k2: kk, M, ...r, target, note });
  };
  // panel spans: short side b, long side l
  const fs = S.frame_spacing, ss = S.stringer_spacing > 0 ? S.stringer_spacing : 99, db = S.deck_beam_spacing;
  const hb = [Math.min(fs, ss), Math.max(fs, ss)];
  const PbsBase = 2 * mLDC ** 0.33 + 18;
  const Pb = Math.max(5, PbsBase * kDC * kAR(...hb));
  const fb = Math.max(0.1, F.freeboard_min || 0.3);
  const Ps = Math.max(5, 5 + 0.5 * (Pb - 5)); // side panel at mid-freeboard: kZ = 0.5
  const PdBase = 0.35 * lwl + 14.6;
  const db2 = [Math.min(db, fs * 2), Math.max(db, fs * 2)];
  const Pd = Math.max(5, PdBase * kDC * kAR(...db2));
  panel('Hull bottom panel', 'hull', Pb, ...hb, S.fos.panels, `base ${PbsBase.toFixed(1)} kN/m² × category ${kDC} × area factor`);
  panel('Hull side panel', 'hull', Ps, ...hb, S.fos.panels, "halfway between the deck minimum and the bottom pressure");
  panel('Deck panel', 'deck', Pd, ...db2, S.fos.panels, `base ${PdBase.toFixed(1)} kN/m² × category ${kDC} × area factor`);

  // ---- keel: 90° knockdown, keel horizontal ----
  const k = design.keel, K = S.keel;
  const { kzRoot, zBulb } = keelGeometry(hull, design);
  const finItem = W.rows.find((r) => /keel fin/i.test(r.name));
  const mFin = finItem ? finItem.mass : 0;
  const finC = meshVolume(payload.parts.keel_fin).centroid;
  const dBulb = kzRoot - zBulb, dFin = kzRoot - finC[2];
  const Mroot = G * (k.bulb_mass * dBulb + mFin * dFin) * K.dyn; // N·m
  const keel = { Mroot, dBulb, mFin, target: S.fos.keel, attach: K.attach };
  if (K.attach === 'bolted') {
    const As = 0.78 * Math.PI * K.bolt_d ** 2 / 4; // mm², tensile stress area
    const nT = Math.max(1, Math.floor(K.bolts / 2));
    const Fb = Mroot / (nT * K.bolt_lever); // N
    const sigma = Fb / As;
    Object.assign(keel, { Fb, sigma, fos: METALS[K.bolt_mat].sy / sigma, As, nT });
  } else {
    const Fbear = Mroot / K.bearing_sep;
    Object.assign(keel, { Fbear, fos: null });
  }

  // ---- rudder stock: max lift at design speed, bending at the lower bearing + torque ----
  const r = design.rudder, R = S.rudder;
  const span = rudderRoot(hull, design) + r.draft, cm = (r.root_chord + r.tip_chord) / 2, area = span * cm;
  const V = R.speed_kn * 0.5144;
  const Fr = 0.5 * 1025 * V * V * area * R.cl; // N
  const hcp = span * (r.root_chord + 2 * r.tip_chord) / (3 * (r.root_chord + r.tip_chord)) ; // centroid of the trapezoid from the root
  const Mb = Fr * (hcp + R.bearing_gap); // N·m at the lower bearing
  const arm = Math.max(Math.abs(0.25 - r.balance), 0.05) * cm;
  const Tq = Fr * arm;
  const D = R.D, di = R.wall > 0 && R.wall < D / 2 ? D - 2 * R.wall : 0;
  const Zb = Math.PI * (D ** 4 - di ** 4) / (32 * D), Zt = 2 * Zb; // mm³
  const sb = Mb * 1000 / Zb, tq = Tq * 1000 / Zt, seq = Math.sqrt(sb * sb + 3 * tq * tq);
  const rudder = { F: Fr, area, Mb, Tq, sb, tq, seq, fos: METALS[R.mat].sy / seq, target: S.fos.rudder };

  // ---- chainplates: righting moment at max GZ (with load factor) over the chainplate offset ----
  const Rg = S.rig, mastT = design.rig.mast_pos / hull.L;
  const yb = hull.halfBeam(Math.min(Math.max(mastT - 0.25 / hull.L, 0), 1)) - 0.06;
  const RM = stab ? stab.max_gz * F.weight * G : null; // N·m
  let rig = { target: S.fos.rig, fos: null };
  if (RM) {
    const Tsh = RM / yb * Rg.factor; // N
    const net = (Rg.cp_w - Rg.pin) * Rg.cp_t; // mm²
    const sig = Tsh / Math.max(net, 1);
    rig = { ...rig, RM, yb, Tsh, sig, fos: METALS[Rg.mat].sy / sig };
  }
  return { pressures: { bottom: Pb, side: Ps, deck: Pd, kDC, mLDC }, panels, keel, rudder, rig };
}
