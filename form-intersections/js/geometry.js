// Pure geometry: surface-surface intersection, silhouettes of curved forms, and
// polyline utilities. Polylines are flat arrays: [x,y,z, x,y,z, ...].
import { shapeData, inside } from './shapes.js';

// ---------- Bounding-volume tree over a shape's triangles (built once per shape) ----------
const trees = {};
function tree(type) {
  if (trees[type]) return trees[type];
  const t = shapeData(type).soup, count = t.length / 9;
  const lo = new Float64Array(count * 3), hi = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) {
    lo[i*3+k] = Math.min(t[i*9+k], t[i*9+3+k], t[i*9+6+k]);
    hi[i*3+k] = Math.max(t[i*9+k], t[i*9+3+k], t[i*9+6+k]);
  }
  const build = (items) => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const i of items) for (let k = 0; k < 3; k++) {
      box[k] = Math.min(box[k], lo[i*3+k]); box[k+3] = Math.max(box[k+3], hi[i*3+k]);
    }
    if (items.length <= 4) return { box, items };
    let axis = 0;
    for (let k = 1; k < 3; k++) if (box[k+3] - box[k] > box[axis+3] - box[axis]) axis = k;
    items.sort((a, b) => lo[a*3+axis] + hi[a*3+axis] - lo[b*3+axis] - hi[b*3+axis]);
    const m = items.length >> 1;
    return { box, l: build(items.slice(0, m)), r: build(items.slice(m)) };
  };
  return (trees[type] = { t, root: build(Array.from({ length: count }, (_, i) => i)) });
}

// Where triangle P (distances d to the other plane) crosses that plane: two points.
function cross(P, o, d, out) {
  let n = 0;
  for (let i = 0; i < 3 && n < 2; i++) {
    const j = (i + 1) % 3;
    if ((d[i] < 0) === (d[j] < 0)) continue;
    const s = d[i] / (d[i] - d[j]);
    for (let k = 0; k < 3; k++) out[n*3+k] = P[o+i*3+k] + s * (P[o+j*3+k] - P[o+i*3+k]);
    n++;
  }
  return n === 2;
}
const d1 = [0,0,0], d2 = [0,0,0], s1 = new Float64Array(6), s2 = new Float64Array(6);
function normal(P, o) {
  const ax = P[o+3]-P[o], ay = P[o+4]-P[o+1], az = P[o+5]-P[o+2];
  const bx = P[o+6]-P[o], by = P[o+7]-P[o+1], bz = P[o+8]-P[o+2];
  return [ay*bz - az*by, az*bx - ax*bz, ax*by - ay*bx];
}
function sides(P, o, n, Q, q, d) {
  let neg = 0;
  for (let i = 0; i < 3; i++) {
    d[i] = n[0]*(P[o+i*3]-Q[q]) + n[1]*(P[o+i*3+1]-Q[q+1]) + n[2]*(P[o+i*3+2]-Q[q+2]);
    if (d[i] < 0) neg++;
  }
  return neg > 0 && neg < 3;
}
function triTri(A, a, B, b, nB, out) {
  if (!sides(A, a, nB, B, b, d1)) return;
  const nA = normal(A, a);
  if (!sides(B, b, nA, A, a, d2)) return;
  if (!cross(A, a, d1, s1) || !cross(B, b, d2, s2)) return;
  const D = [nA[1]*nB[2]-nA[2]*nB[1], nA[2]*nB[0]-nA[0]*nB[2], nA[0]*nB[1]-nA[1]*nB[0]];
  const t = (s, i) => D[0]*s[i] + D[1]*s[i+1] + D[2]*s[i+2];
  let [p, pi, q, qi] = [t(s1,0), 0, t(s1,3), 3]; if (p > q) [p, pi, q, qi] = [q, qi, p, pi];
  let [u, ui, v, vi] = [t(s2,0), 0, t(s2,3), 3]; if (u > v) [u, ui, v, vi] = [v, vi, u, ui];
  if (q <= u || v <= p) return;
  const [m, mi] = p > u ? [s1, pi] : [s2, ui], [e, ei] = q < v ? [s1, qi] : [s2, vi];
  out.push([m[mi], m[mi+1], m[mi+2], e[ei], e[ei+1], e[ei+2]]);
}

export function apply(m, p) {
  const e = m.elements, out = new Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i+1], z = p[i+2];
    out[i]   = e[0]*x + e[4]*y + e[8]*z + e[12];
    out[i+1] = e[1]*x + e[5]*y + e[9]*z + e[13];
    out[i+2] = e[2]*x + e[6]*y + e[10]*z + e[14];
  }
  return out;
}

// Curve where two forms' surfaces meet, as world-space polylines.
// Works in form A's own space: straight lines and planes survive the transform.
export function intersectionCurve(typeA, matA, typeB, matB) {
  const toA = matA.clone().invert().multiply(matB);
  // A hair of offset sidesteps exactly coplanar faces and edge-on-edge contact.
  toA.elements[12] += 1.37e-6; toA.elements[13] += 2.11e-6; toA.elements[14] += 1.73e-6;
  const { t: A, root } = tree(typeA), B = apply(toA, shapeData(typeB).soup), segs = [];
  const stack = [];
  for (let b = 0; b < B.length; b += 9) {
    const x0 = Math.min(B[b], B[b+3], B[b+6]), x1 = Math.max(B[b], B[b+3], B[b+6]);
    const y0 = Math.min(B[b+1], B[b+4], B[b+7]), y1 = Math.max(B[b+1], B[b+4], B[b+7]);
    const z0 = Math.min(B[b+2], B[b+5], B[b+8]), z1 = Math.max(B[b+2], B[b+5], B[b+8]);
    let nB = null;
    stack.length = 0; stack.push(root);
    while (stack.length) {
      const n = stack.pop(), k = n.box;
      if (x0 > k[3] || x1 < k[0] || y0 > k[4] || y1 < k[1] || z0 > k[5] || z1 < k[2]) continue;
      if (n.items) { nB ||= normal(B, b); for (const i of n.items) triTri(A, i * 9, B, b, nB, segs); }
      else stack.push(n.l, n.r);
    }
  }
  return chain(segs).map((p) => apply(matA, p));
}

// Join loose segments end to end so dashes and joins run along the whole curve.
export function chain(segs) {
  const key = (s, o) => `${Math.round(s[o]*1e6)},${Math.round(s[o+1]*1e6)},${Math.round(s[o+2]*1e6)}`;
  const ends = new Map(), used = new Uint8Array(segs.length);
  const keys = segs.map((s, i) => {
    const pair = [key(s, 0), key(s, 3)];
    if (pair[0] === pair[1]) { used[i] = 1; return pair; }
    for (const k of pair) ends.has(k) ? ends.get(k).push(i) : ends.set(k, [i]);
    return pair;
  });
  const walk = (k, line) => {
    for (;;) {
      const i = ends.get(k).find((j) => !used[j]);
      if (i === undefined) return line;
      used[i] = 1;
      const o = keys[i][0] === k ? 3 : 0;
      line.push(segs[i].slice(o, o + 3));
      k = keys[i][o / 3];
    }
  };
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const fwd = walk(keys[i][1], [segs[i].slice(3, 6)]), back = walk(keys[i][0], [segs[i].slice(0, 3)]);
    out.push([...back.reverse(), ...fwd].flat());
  }
  return out;
}

// Outline of a curved surface as seen from the eye (in the form's own space):
// the line where the surface turns from facing the viewer to facing away.
export function smoothSilhouette(type, eye) {
  const g = shapeData(type).grid;
  if (!g) return [];
  const { p, n, rows, cols } = g, f = new Float64Array(rows * cols);
  for (let i = 0; i < f.length; i++) {
    const k = i * 3;
    f[i] = n[k]*(eye.x-p[k]) + n[k+1]*(eye.y-p[k+1]) + n[k+2]*(eye.z-p[k+2]);
  }
  const at = (a, b) => {
    const s = f[a] / (f[a] - f[b]);
    return [0, 1, 2].map((k) => p[a*3+k] + s * (p[b*3+k] - p[a*3+k]));
  };
  const segs = [];
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
    const a = j*cols + i, b = a + 1, d = a + cols, c = d + 1;
    const A = f[a] < 0, B = f[b] < 0, C = f[c] < 0, D = f[d] < 0;
    if (A === B && B === C && C === D) continue;
    const pts = [];
    if (A !== B) pts.push(at(a, b));
    if (B !== C) pts.push(at(b, c));
    if (D !== C) pts.push(at(d, c));
    if (A !== D) pts.push(at(a, d));
    for (let k = 0; k + 1 < pts.length; k += 2) segs.push([...pts[k], ...pts[k+1]]);
  }
  return chain(segs);
}

// Keep only the parts of world-space lines inside (or outside) another form.
export function clipLines(lines, type, inverse, keepInside) {
  const e = inverse.elements;
  const ok = (p) => inside(type,
    e[0]*p[0] + e[4]*p[1] + e[8]*p[2] + e[12],
    e[1]*p[0] + e[5]*p[1] + e[9]*p[2] + e[13],
    e[2]*p[0] + e[6]*p[1] + e[10]*p[2] + e[14]) === keepInside;
  const mix = (a, b, t) => [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t];
  const out = [];
  for (const l of lines) {
    const steps = l.length > 30 ? 1 : 48;
    let prev = l.slice(0, 3), was = ok(prev), cur = was ? [...prev] : null;
    for (let i = 3; i < l.length; i += 3) {
      const a = l.slice(i - 3, i), b = l.slice(i, i + 3);
      for (let s = 1; s <= steps; s++) {
        const p = mix(a, b, s / steps), now = ok(p);
        if (now !== was) {
          let lo = prev, hi = p;
          for (let k = 0; k < 14; k++) { const m = mix(lo, hi, 0.5); ok(m) === was ? (lo = m) : (hi = m); }
          if (was) { cur.push(...lo); out.push(cur); cur = null; } else cur = [...hi];
        }
        if (now) cur.push(...p);
        prev = p; was = now;
      }
    }
    if (cur && cur.length > 3) out.push(cur);
  }
  return out;
}

export const lineLength = (lines) => lines.reduce((sum, l) => {
  for (let i = 3; i < l.length; i += 3) sum += Math.hypot(l[i]-l[i-3], l[i+1]-l[i-2], l[i+2]-l[i-1]);
  return sum;
}, 0);

// Share of one form's surface points that sit inside the other.
export function buriedShare(type, mat, otherType, otherInverse) {
  const q = apply(otherInverse, apply(mat, Array.from(shapeData(type).position)));
  let n = 0;
  for (let i = 0; i < q.length; i += 3) if (inside(otherType, q[i], q[i+1], q[i+2])) n++;
  return n / (q.length / 3);
}
