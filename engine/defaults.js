// Baseline design: the "Tilly Scow" sketch, measured from the photo.
// Coordinates (metres): x forward from the transom, y to starboard, z up from the
// design waterline (DWL). Frame positions are fractions of LOA (0 = transom, 1 = bow).
//
// Melges 32 published data: draft 2.13 m, lead bulb ~712 kg, I 12.16, J 3.29,
// P 13.41, E 4.69. Fin/bulb/rudder shapes are placeholders until real drawings.

export const FT = 0.3048;
const zero4 = () => [[0, 0], [0, 0], [0, 0], [0, 0]];

export const DEFAULT_DESIGN = {
  name: 'tilly-baseline',
  notes: 'A scow x Sonderklasse. Baseline traced from the pencil sketch.',
  hull: {
    loa: 32 * FT, beam: 3.0, beam_pos: 0.55, transom_beam: 2.3, bow_beam: 0.9,
    plan_aft_exp: 2.0, plan_bow_fullness: 2.0,
    fb_transom: 0.37, fb_bow: 0.63, sheer_sag: 0.06,
    keel_transom_z: -0.01, keel_low_z: -0.14, keel_low_pos: 0.55, keel_fwd_z: 0.105,
    bow_rise_start: 0.95, bow_keel_z: 0.28, bow_bluntness: 2.5,
    deadrise_transom: 5.0, deadrise_mid: 7.0, deadrise_bow: 14.0, flare: 30.0, bilge_round: 0.45,
    deck_crown: 0.05,
  },
  // d = hand edits (du, dv) for control points P1..P4 in section-normalised units
  // Deck plan (deck edge at the hull-deck joint): points along the length, each a fractional change
  // of the half-breadth from the slider shape (w = 0.05 is 5% wider). Blended smoothly between points.
  deck_plan: [0, 0.25, 0.5, 0.75, 0.9, 1].map((pos) => ({ pos, w: 0 })),
  stations: Array.from({ length: 11 }, (_, i) => ({ pos: i / 10, d: zero4() })),
  keel: {
    pos: 5.13, draft: 2.13, root_chord: 0.56, tip_chord: 0.45, thickness: 0.12, rake: 0.0,
    bulb_length: 1.80, bulb_dia: 0.30, bulb_offset: -0.24, bulb_mass: 712.0,
  },
  rudder: { pos: 1.26, draft: 1.30, root_chord: 0.38, tip_chord: 0.21, thickness: 0.12, rake: 6.5, balance: 0.18 },
  rig: {
    mast_pos: 5.25, mast_rake: 1.0, mast_height: 14.6, boom_height: 0.85, boom_length: 5.0, boom_droop: 3.5,
    I: 12.16, J: 3.29, P: 13.41, E: 4.69, show_sails: true,
  },
  // Construction, outside to inside: mahogany, carbon, cedar (sketch notes: 1/4" cedar, +/-45 UD, 1/4" mahogany).
  laminate: {
    hull: { outer_mm: 6.35, carbon_plies: 2, carbon_gsm: 300, inner_mm: 6.35 },
    deck: { outer_mm: 4.0, carbon_plies: 1, carbon_gsm: 300, inner_mm: 6.35 },
    outer_density: 545,   // kg/m3, Honduras/khaya mahogany
    inner_density: 370,   // kg/m3, western red cedar
    fibre_fraction: 0.55, // carbon fibre mass fraction in the wet-out plies
    glue_kgm2: 0.25,      // epoxy per glue line (two lines: wood/carbon/wood)
    finish_kgm2: 0.35,    // fairing, varnish, paint
    framing_pct: 30,      // frames, bulkheads, stringers, keel floors, as % of shell weight
  },
  // Weight items. `at` places an item automatically on the part it belongs to; set at: null
  // and give x (from transom) and z (above DWL) to place it by hand. Masses are estimates.
  weights: {
    condition: 'sailing',  // 'sailing' (with crew) or 'light' (light ship)
    crew: { count: 4, mass: 85, x: 3.2, z: 0.9 },
    items: [
      { name: 'Keel fin (carbon)', mass: 70, at: 'fin' },
      { name: 'Keel trunk, lifting gear, keel bolts', mass: 45, at: 'fin_root' },
      { name: 'Rudder, stock and bearings', mass: 20, at: 'rudder' },
      { name: 'Mast (carbon)', mass: 55, at: 'mast' },
      { name: 'Boom', mass: 12, at: 'boom' },
      { name: 'Standing and running rigging', mass: 30, at: 'rigging' },
      { name: 'Sails (main and jib)', mass: 30, at: 'sails' },
      { name: 'Deck hardware and winches', mass: 45, at: 'deck' },
      { name: 'Safety gear, electronics, misc', mass: 40, at: 'cockpit' },
    ],
  },
  // Strength checks (preliminary). Moduli E in GPa, strengths s in MPa (along the grain / fibre direction).
  structure: {
    category: 'C',            // ISO design category: coastal day sailing
    fos: { panels: 2.0, keel: 3.0, rudder: 2.5, rig: 2.5 },
    frame_spacing: 0.50,      // m
    stringer_spacing: 0,      // m, 0 = no stringers
    deck_beam_spacing: 0.45,  // m
    materials: {
      outer: { E: 9.5, s: 75 },          // mahogany
      carbon: { E: 16, s: 180, vf: 0.5 }, // +/-45 carbon, in the panel's span direction
      inner: { E: 7.7, s: 51 },          // western red cedar
    },
    keel: { attach: 'lifting', bearing_sep: 0.60, bolts: 8, bolt_d: 20, bolt_lever: 0.12, bolt_mat: '316', dyn: 1.0 },
    rudder: { speed_kn: 12, cl: 1.0, bearing_gap: 0.05, D: 70, wall: 8, mat: 'carbon' },
    rig: { factor: 1.5, cp_w: 50, cp_t: 8, pin: 14, mat: '316' },
  },
  sketch: {
    image: 'sketch.jpg', ref_width: 1600, transom_px: [107.5, 767.0], bow_px: [1516.0, 751.8],
    sketch_loa: 32 * FT, stretch_to_loa: true, opacity: 0.5, show: true, nudge_x: 0.0, nudge_z: 0.0,
  },
};

const clone = (o) => JSON.parse(JSON.stringify(o));
function merge(base, over) {
  const out = clone(base);
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) out[k] = merge(out[k], v);
    else out[k] = clone(v);
  }
  return out;
}

// Fill missing keys from the defaults and tidy the frame list (sorted, unique, ends present).
export function normalise(design) {
  const d = merge(DEFAULT_DESIGN, design);
  const seen = new Set(), st = [];
  for (const s of d.stations || []) {
    const p = Math.round(Math.min(1, Math.max(0, +s.pos || 0)) * 1e6) / 1e6;
    if (seen.has(p)) continue;
    seen.add(p);
    const dd = (s.d || []).slice(0, 4).map((x) => [+x[0] || 0, +x[1] || 0]);
    while (dd.length < 4) dd.push([0, 0]);
    st.push({ pos: p, d: dd, ...(s.name ? { name: s.name } : {}) });
  }
  for (const e of [0, 1]) if (!seen.has(e)) st.push({ pos: e, d: zero4() });
  d.stations = st.sort((a, b) => a.pos - b.pos);
  const ps = new Map();
  for (const k of d.deck_plan || []) {
    const p = Math.round(Math.min(1, Math.max(0, +k.pos || 0)) * 1e6) / 1e6;
    if (!ps.has(p)) ps.set(p, Math.min(2, Math.max(-0.9, +k.w || 0)));
  }
  for (const e of [0, 1]) if (!ps.has(e)) ps.set(e, 0);
  d.deck_plan = [...ps].sort((a, b) => a[0] - b[0]).map(([pos, w]) => ({ pos, w }));
  return d;
}
