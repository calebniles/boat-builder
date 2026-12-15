// STEP export in the browser with OpenCascade (replicad-opencascadejs build, loaded on demand).
// Hull: B-spline surfaces for the hull and deck, planar transom and bow faces, sewn into a
// closed solid. Keel fin and rudder: lofted solids through B-spline foil sections.
// Bulb: revolved B-spline profile. Units: millimetres, schema AP214.
import { Hull } from './hull.js';
import { foilLoop, bulbProfile, keelGeometry, rudderRoot } from './appendages.js';

let ocPromise = null;
export function loadOC() {
  if (!ocPromise) {
    const base = new URL('../vendor/occt/', import.meta.url);
    ocPromise = import(new URL('replicad_single.js', base).href)
      .then((m) => m.default({ locateFile: (f) => new URL(f, base).href }))
      .catch((e) => { ocPromise = null; throw e; });
  }
  return ocPromise;
}

const MM = 1000;
const rad = (d) => (d * Math.PI) / 180;

function pnt(oc, p) { return new oc.gp_Pnt(p[0] * MM, p[1] * MM, p[2] * MM); }

function surfaceFace(oc, grid, tol = 0.05) {
  const nu = grid.length, nv = grid[0].length;
  const arr = new oc.NCollection_Array2_gp_Pnt(1, nu, 1, nv);
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) arr.SetValue(i + 1, j + 1, pnt(oc, grid[i][j]));
  const api = new oc.GeomAPI_PointsToBSplineSurface();
  api.Init(arr, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, tol);
  return new oc.BRepBuilderAPI_MakeFace(api.Surface(), 1e-6).Face();
}

function curveEdge(oc, pts, tol = 0.02) {
  const arr = new oc.NCollection_Array1_gp_Pnt(1, pts.length);
  pts.forEach((p, i) => arr.SetValue(i + 1, pnt(oc, p)));
  const api = new oc.GeomAPI_PointsToBSpline(arr, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, tol);
  return new oc.BRepBuilderAPI_MakeEdge(api.Curve()).Edge();
}

function children(oc, shape, kind) {
  const out = [], ex = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum[kind], oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; ex.More(); ex.Next()) out.push(ex.Current());
  return out;
}
function edgeEnds(oc, edge) {
  return children(oc, edge, 'TopAbs_VERTEX').map((v) => { const p = oc.BRep_Tool.Pnt(oc.TopoDS.Vertex(v)); return [p.X(), p.Y(), p.Z()]; });
}

function hullSolid(oc, hull, design, log) {
  // surface grid: ~40 sections plus every frame, port sheer -> stbd sheer
  let t = Array.from({ length: 41 }, (_, i) => i / 40);
  for (let i = 0; i < 8; i++) { const v = 0.9 + 0.1 * i / 7; t.push(1 - (1 - v) ** 1.5 * (0.1 / 0.1 ** 1.5)); }
  t.push(...design.stations.map((s) => s.pos));
  t = [...new Set(t.map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b);
  const { C } = hull.curves(t, 21);
  const L = hull.L;
  const hullGrid = t.map((ti, i) => {
    const c = C[i], row = [];
    for (let k = c.length - 1; k >= 1; k--) row.push([ti * L, -c[k][0], c[k][1]]);
    for (let k = 0; k < c.length; k++) row.push([ti * L, c[k][0], c[k][1]]);
    return row;
  });
  const deckGrid = t.map((ti) => {
    const { Y, zs } = hull.frame(ti), cr = hull.deckCrown(ti);
    return Array.from({ length: 13 }, (_, q) => { const u = -1 + 2 * q / 12; return [ti * L, Y * u, zs + cr * (1 - u * u)]; });
  });
  const faces = [surfaceFace(oc, hullGrid), surfaceFace(oc, deckGrid)];
  // transom and bow: planar faces bounded by the real end edges of the two surfaces
  for (const xe of [0, L * MM]) {
    const edges = [];
    for (const f of faces.slice(0, 2)) for (const e of children(oc, f, 'TopAbs_EDGE')) {
      const ends = edgeEnds(oc, oc.TopoDS.Edge(e));
      if (ends.length && ends.every((p) => Math.abs(p[0] - xe) < 0.01)) edges.push(oc.TopoDS.Edge(e));
    }
    if (edges.length !== 2) { log(`end face at x=${xe}: found ${edges.length} edges`); continue; }
    const w = new oc.BRepBuilderAPI_MakeWire(edges[0], edges[1]).Wire();
    faces.push(new oc.BRepBuilderAPI_MakeFace(w, true).Face());
  }
  const sew = new oc.BRepBuilderAPI_Sewing(1.0, true, true, true, false);
  faces.forEach((f) => sew.Add(f));
  sew.Perform(new oc.Message_ProgressRange());
  const sewed = sew.SewedShape();
  if (sewed.ShapeType() !== oc.TopAbs_ShapeEnum.TopAbs_SHELL) { log('hull did not close into a shell; exporting surfaces'); return sewed; }
  let solid = new oc.BRepBuilderAPI_MakeSolid(oc.TopoDS.Shell(sewed)).Solid();
  if (volumeOf(oc, solid) < 0) solid = oc.TopoDS.Solid(solid.Reversed()); // make the normals point outward
  return solid;
}

function volumeOf(oc, s) { const g = new oc.GProp_GProps(); oc.BRepGProp.VolumeProperties(s, g, false, false, false); return g.Mass() / 1e9; }

function foilSolid(oc, xRef, zRoot, zTip, c0, c1, tc, rake, fa) {
  const loft = new oc.BRepOffsetAPI_ThruSections(true, false, 1e-6);
  const span = zRoot - zTip;
  for (const s of [0, 1]) {
    const z = zRoot - s * span, c = c0 + (c1 - c0) * s;
    const xr = xRef - Math.tan(rad(rake)) * s * span, xle = xr + fa * c;
    const loop = foilLoop(c, tc, 40);
    const te = 39; // start and end at the trailing edge (the only sharp point)
    const ordered = [...loop.slice(te), ...loop.slice(0, te), loop[te]].map(([a, b]) => [xle - a, b, z]);
    loft.AddWire(new oc.BRepBuilderAPI_MakeWire(curveEdge(oc, ordered, 0.005)).Wire());
  }
  loft.Build(new oc.Message_ProgressRange());
  return loft.Shape();
}

function bulbSolid(oc, design, hull) {
  const k = design.keel, { zBulb, xBulb } = keelGeometry(hull, design);
  const prof = bulbProfile(k.bulb_length, k.bulb_dia, 24).slice(1, -1);
  const nose = [xBulb + k.bulb_length / 2, 0, zBulb], tail = [xBulb - k.bulb_length / 2, 0, zBulb];
  const pts = [nose, ...prof.map(([s, r]) => [xBulb + k.bulb_length / 2 - s * k.bulb_length, r, zBulb]), tail];
  const e1 = curveEdge(oc, pts, 0.01);
  const e2 = new oc.BRepBuilderAPI_MakeEdge(pnt(oc, tail), pnt(oc, nose)).Edge();
  const face = new oc.BRepBuilderAPI_MakeFace(new oc.BRepBuilderAPI_MakeWire(e1, e2).Wire(), true).Face();
  const axis = new oc.gp_Ax1(pnt(oc, [0, 0, zBulb]), new oc.gp_Dir(1, 0, 0));
  return new oc.BRepPrimAPI_MakeRevol(face, axis, 2 * Math.PI, false).Shape();
}

export async function exportStep(design, log = console.log) {
  const oc = await loadOC();
  const hull = new Hull(design);
  const k = design.keel, r = design.rudder;
  const shapes = [];
  const attempt = (name, fn) => { try { shapes.push(fn()); } catch (e) { log(`${name} failed: ${e.message || e}`); } };
  attempt('hull', () => hullSolid(oc, hull, design, log));
  const { kzRoot, zBulb } = keelGeometry(hull, design);
  attempt('keel fin', () => foilSolid(oc, k.pos, kzRoot, zBulb, k.root_chord, k.tip_chord, k.thickness, k.rake, 0.25));
  attempt('rudder', () => foilSolid(oc, r.pos, rudderRoot(hull, design), -r.draft, r.root_chord, r.tip_chord, r.thickness, r.rake, r.balance));
  attempt('bulb', () => bulbSolid(oc, design, hull));
  const builder = new oc.TopoDS_Builder(), comp = new oc.TopoDS_Compound();
  builder.MakeCompound(comp);
  shapes.forEach((s) => builder.Add(comp, s));
  oc.Interface_Static.SetCVal('write.step.schema', 'AP214IS');
  const writer = new oc.STEPControl_Writer();
  writer.Transfer(comp, oc.STEPControl_StepModelType.STEPControl_AsIs, true, new oc.Message_ProgressRange());
  const path = '/export.step';
  writer.Write(path);
  const text = oc.FS.readFile(path, { encoding: 'utf8' });
  oc.FS.unlink(path);
  const volumes = shapes.map((s) => volumeOf(oc, s));
  return { text, parts: shapes.length, volumes };
}
