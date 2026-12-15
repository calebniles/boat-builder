// STL, offsets CSV and design JSON, made in the browser.
import { Hull } from './hull.js';

export function ftIn(m) {
  const neg = m < 0;
  let e = Math.round(Math.abs(m) / 0.0254 * 8);
  const ft = Math.floor(e / 96); e -= ft * 96;
  const whole = Math.floor(e / 8); let n = e % 8, d = 8, fs = '';
  if (n) { while (n % 2 === 0) { n /= 2; d /= 2; } fs = ` ${n}/${d}`; }
  return `${neg ? '-' : ''}${ft}' ${whole}${fs}"`;
}

function gridTris(pos, rows, cols) {
  const idx = [];
  for (let i = 0; i < rows - 1; i++) for (let j = 0; j < cols - 1; j++) {
    const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  return { pos, idx };
}
function fan(ring) {
  const n = ring.length / 3; let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += ring[3 * i]; cy += ring[3 * i + 1]; cz += ring[3 * i + 2]; }
  const idx = [];
  for (let i = 0; i < n; i++) idx.push(n, i, (i + 1) % n);
  return { pos: [...ring, cx / n, cy / n, cz / n], idx };
}

// Binary STL in millimetres: hull, deck, end faces, keel fin, bulb, rudder.
export function makeSTL(payload) {
  const parts = [
    gridTris(payload.hull.pos, payload.hull.rows, payload.hull.cols),
    gridTris(payload.deck.pos, payload.deck.rows, payload.deck.cols),
    ...payload.ends.map(fan),
    payload.parts.keel_fin, payload.parts.keel_bulb, payload.parts.rudder,
  ];
  const nTri = parts.reduce((s, p) => s + p.idx.length / 3, 0);
  const buf = new ArrayBuffer(84 + 50 * nTri), dv = new DataView(buf);
  const head = 'Boat Builder STL (mm)';
  for (let i = 0; i < 80; i++) dv.setUint8(i, i < head.length ? head.charCodeAt(i) : 32);
  dv.setUint32(80, nTri, true);
  let o = 84;
  for (const { pos, idx } of parts) {
    for (let i = 0; i < idx.length; i += 3) {
      const v = [0, 1, 2].map((k) => [pos[3 * idx[i + k]] * 1000, pos[3 * idx[i + k] + 1] * 1000, pos[3 * idx[i + k] + 2] * 1000]);
      const u = v[1].map((x, k) => x - v[0][k]), w = v[2].map((x, k) => x - v[0][k]);
      let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const ln = Math.hypot(...n) || 1; n = n.map((x) => x / ln);
      for (const x of n) { dv.setFloat32(o, x, true); o += 4; }
      for (const p of v) for (const x of p) { dv.setFloat32(o, x, true); o += 4; }
      dv.setUint16(o, 0, true); o += 2;
    }
  }
  return new Blob([buf], { type: 'model/stl' });
}

// Offsets at every frame: keel, sheer, and evenly spaced points around the section.
export function makeOffsetsCSV(design, nPts = 13) {
  const hull = new Hull(design);
  const rows = [
    ['Offsets in metres: x from transom, y from centreline, z from DWL. Hull outside skin.'],
    ['frame', 'x_m', 'x_ft_in', 'keel_z_m', 'sheer_z_m', 'sheer_halfbreadth_m', ...Array.from({ length: nPts }, (_, i) => [`pt${i}_y`, `pt${i}_z`]).flat()],
  ];
  design.stations.forEach((s, i) => {
    const c = Hull.sectionCurve(hull.points(s.pos), 61), f = hull.frame(s.pos);
    const seg = [0];
    for (let k = 1; k < c.length; k++) seg.push(seg[k - 1] + Math.hypot(c[k][0] - c[k - 1][0], c[k][1] - c[k - 1][1]));
    const row = [i, (s.pos * hull.L).toFixed(4), ftIn(s.pos * hull.L), f.zk.toFixed(4), f.zs.toFixed(4), f.Y.toFixed(4)];
    for (let q = 0; q < nPts; q++) {
      const g = seg[seg.length - 1] * q / (nPts - 1);
      let k = 0; while (k < seg.length - 2 && seg[k + 1] < g) k++;
      const f2 = (g - seg[k]) / Math.max(seg[k + 1] - seg[k], 1e-12);
      row.push((c[k][0] + f2 * (c[k + 1][0] - c[k][0])).toFixed(4), (c[k][1] + f2 * (c[k + 1][1] - c[k][1])).toFixed(4));
    }
    rows.push(row);
  });
  return new Blob([rows.map((r) => r.map((v) => (/[,"]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n'], { type: 'text/csv' });
}

export const makeJSON = (design) => new Blob([JSON.stringify(design, null, 1)], { type: 'application/json' });

export function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
