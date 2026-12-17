// Every form lives in a unit box (-0.5..0.5 on each axis) and is sized by scaling.
// Each shape supplies: a mesh, feature edges, a smooth surface grid (for true
// silhouettes), cross-contours, and an inside test that the shaders repeat exactly.

export const SHAPES = {
  plane:    { id: 0,  label: 'Plane',    size: [2.4, 1, 2.4], flat: true },
  disc:     { id: 1,  label: 'Disc',     size: [2.2, 1, 2.2], flat: true },
  box:      { id: 2,  label: 'Box',      size: [1.5, 1.5, 1.5] },
  cylinder: { id: 3,  label: 'Cylinder', size: [1.2, 2.2, 1.2] },
  sphere:   { id: 4,  label: 'Sphere',   size: [1.8, 1.8, 1.8] },
  cone:     { id: 5,  label: 'Cone',     size: [1.6, 2.1, 1.6] },
  pyramid:  { id: 6,  label: 'Pyramid',  size: [1.7, 1.9, 1.7] },
  wedge:    { id: 7,  label: 'Wedge',    size: [1.6, 1.4, 1.9] },
  frustum:  { id: 8,  label: 'Tapered',  size: [1.6, 1.8, 1.6] },
  capsule:  { id: 9,  label: 'Sausage',  size: [1.1, 2.2, 1.1] },
  egg:      { id: 10, label: 'Egg',      size: [1.6, 2.1, 1.6] },
  torus:    { id: 11, label: 'Ring',     size: [2.2, 0.66, 2.2] },
};

const SEGS = 96;
const TAU = Math.PI * 2;

// Radius at height y for the forms that are turned on a lathe.
const PROFILE = {
  cylinder: () => 0.5,
  frustum: (y) => 0.39 - 0.22 * y,
  cone: (y) => 0.5 * (0.5 - y),
  sphere: (y) => Math.sqrt(Math.max(0, 0.25 - y * y)),
  egg: (y) => 0.985 * Math.sqrt(Math.max(0, 0.25 - y * y)) * (1 - 0.35 * y),
  capsule: (y) => {
    const t = Math.max(0, Math.abs(y) - 0.25) / 0.25;
    return 0.5 * Math.sqrt(Math.max(0, 1 - t * t));
  },
};
export const isRound = (type) => type in PROFILE || type === 'disc' || type === 'torus';

export function inside(type, x, y, z) {
  if (SHAPES[type].flat || Math.abs(y) > 0.5) return false;
  if (type === 'box') return Math.abs(x) < 0.5 && Math.abs(z) < 0.5;
  if (type === 'pyramid') return Math.max(Math.abs(x), Math.abs(z)) < 0.5 * (0.5 - y);
  if (type === 'wedge') return Math.abs(z) < 0.5 && Math.abs(x) < 0.5 * (0.5 - y);
  if (type === 'torus') {
    const q = Math.hypot(x, z) - 0.35;
    return q * q + 0.09 * y * y < 0.0225;
  }
  const r = PROFILE[type](y);
  return x * x + z * z < r * r;
}

export const INSIDE_GLSL = /* glsl */ `
uniform mat4 uOtherInv; uniform int uOtherType; uniform int uClip;
bool insideOther(vec3 w){
  if (uOtherType < 2) return false;
  vec3 p = (uOtherInv * vec4(w, 1.0)).xyz;
  float y = p.y;
  if (abs(y) > 0.5) return false;
  if (uOtherType == 2) return abs(p.x) < 0.5 && abs(p.z) < 0.5;
  if (uOtherType == 6) return max(abs(p.x), abs(p.z)) < 0.5 * (0.5 - y);
  if (uOtherType == 7) return abs(p.z) < 0.5 && abs(p.x) < 0.5 * (0.5 - y);
  float d = dot(p.xz, p.xz);
  if (uOtherType == 11) { float q = sqrt(d) - 0.35; return q*q + 0.09*y*y < 0.0225; }
  float r = 0.5;
  if (uOtherType == 4) r = sqrt(max(0.0, 0.25 - y*y));
  else if (uOtherType == 5) r = 0.5 * (0.5 - y);
  else if (uOtherType == 8) r = 0.39 - 0.22 * y;
  else if (uOtherType == 9) { float t = max(0.0, abs(y) - 0.25) / 0.25; r = 0.5 * sqrt(max(0.0, 1.0 - t*t)); }
  else if (uOtherType == 10) r = 0.985 * sqrt(max(0.0, 0.25 - y*y)) * (1.0 - 0.35 * y);
  return d < r*r;
}
// uClip: 0 keeps everything, 1 keeps what is outside the other form, 2 keeps what is inside.
void clipToOther(vec3 w){
  if (uClip == 0) return;
  bool i = insideOther(w);
  if ((uClip == 1 && i) || (uClip == 2 && !i)) discard;
}`;

const ring = (r, y, n = SEGS) => {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = ((i % n) / n) * TAU;
    out.push(r * Math.cos(a), y, r * Math.sin(a));
  }
  return out;
};

// Rows of points (and normals) covering the curved part of a form.
function lathe(type) {
  const f = PROFILE[type];
  let ys;
  if (type === 'sphere' || type === 'egg') {
    ys = Array.from({ length: 49 }, (_, i) => -0.5 * Math.cos((i / 48) * Math.PI));
  } else if (type === 'capsule') {
    const cap = Array.from({ length: 17 }, (_, i) => 0.25 + 0.25 * Math.sin((i / 16) * (Math.PI / 2)));
    ys = [...cap.slice().reverse().map((y) => -y), ...cap];
  } else ys = [-0.5, 0.5];
  const rows = ys.map((y) => {
    const r = f(y);
    // Normal in the (radius, y) half-plane.
    let nr, ny;
    if (type === 'sphere' || type === 'egg' || type === 'capsule') {
      const h = 1e-5;
      const a = Math.max(-0.5, y - h), b = Math.min(0.5, y + h);
      if (Math.abs(y) > 0.49999) { nr = 0; ny = Math.sign(y); } else { nr = b - a; ny = -(f(b) - f(a)); }
    } else { nr = 1; ny = -(f(0.5) - f(-0.5)); }
    const l = Math.hypot(nr, ny);
    return { r, y, nr: nr / l, ny: ny / l };
  });
  const p = [], n = [];
  for (const row of rows) for (let i = 0; i <= SEGS; i++) {
    const a = ((i % SEGS) / SEGS) * TAU, c = Math.cos(a), s = Math.sin(a);
    p.push(row.r * c, row.y, row.r * s);
    n.push(row.nr * c, row.ny, row.nr * s);
  }
  return { p, n, rows: rows.length, cols: SEGS + 1 };
}

function torusGrid() {
  const U = 48, p = [], n = [];
  for (let j = 0; j <= U; j++) {
    const b = -((j % U) / U) * TAU, cr = Math.cos(b), sr = Math.sin(b);
    for (let i = 0; i <= SEGS; i++) {
      const a = ((i % SEGS) / SEGS) * TAU, c = Math.cos(a), s = Math.sin(a);
      const r = 0.35 + 0.15 * cr;
      p.push(r * c, 0.5 * sr, r * s);
      const l = Math.hypot(cr, 0.3 * sr);
      n.push((cr * c) / l, (0.3 * sr) / l, (cr * s) / l);
    }
  }
  return { p, n, rows: U + 1, cols: SEGS + 1, flip: true };
}

const cache = {};
export function shapeData(type) {
  if (cache[type]) return cache[type];
  const pos = [], nor = [], idx = [], edges = [];
  let grid = null;
  const tri = (a, b, c) => {
    // Outward-facing: every solid face here is convex around the origin.
    const u = [b[0]-a[0], b[1]-a[1], b[2]-a[2]], v = [c[0]-a[0], c[1]-a[1], c[2]-a[2]];
    let n = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]];
    const l = Math.hypot(...n);
    n = n.map((k) => k / l);
    const side = n[0]*a[0] + n[1]*a[1] + n[2]*a[2];
    if (side < 0 || (side === 0 && n[1] < 0)) { [b, c] = [c, b]; n = n.map((k) => -k); }
    const base = pos.length / 3;
    pos.push(...a, ...b, ...c); nor.push(...n, ...n, ...n); idx.push(base, base + 1, base + 2);
  };
  const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
  const fan = (pts, y) => {
    for (let i = 0; i + 5 < pts.length; i += 3) tri([0, y, 0], pts.slice(i, i + 3), pts.slice(i + 3, i + 6));
  };
  const line = (...pts) => edges.push(pts.flat());
  const h = 0.5;

  if (type === 'plane') {
    const c = [[-h,0,-h],[h,0,-h],[h,0,h],[-h,0,h]];
    quad(...c); line(...c, c[0]);
  } else if (type === 'disc') {
    const r = ring(h, 0); fan(r, 0); edges.push(r);
  } else if (type === 'box') {
    const b = [[-h,-h,-h],[h,-h,-h],[h,-h,h],[-h,-h,h]], t = b.map(([x,,z]) => [x, h, z]);
    quad(...b); quad(...t);
    for (let i = 0; i < 4; i++) { const j = (i+1)%4; quad(b[i], b[j], t[j], t[i]); line(b[i], b[j]); line(t[i], t[j]); line(b[i], t[i]); }
  } else if (type === 'pyramid') {
    const b = [[-h,-h,-h],[h,-h,-h],[h,-h,h],[-h,-h,h]], a = [0,h,0];
    quad(...b);
    for (let i = 0; i < 4; i++) { const j = (i+1)%4; tri(b[i], b[j], a); line(b[i], b[j]); line(b[i], a); }
  } else if (type === 'wedge') {
    const f = [[-h,-h,h],[h,-h,h],[0,h,h]], k = f.map(([x,y]) => [x, y, -h]);
    tri(...f); tri(...k);
    for (let i = 0; i < 3; i++) { const j = (i+1)%3; quad(f[i], f[j], k[j], k[i]); line(f[i], f[j]); line(k[i], k[j]); line(f[i], k[i]); }
  } else {
    grid = type === 'torus' ? torusGrid() : lathe(type);
    pos.push(...grid.p); nor.push(...grid.n);
    const { rows, cols, flip } = grid;
    const same = (a, b) => Math.hypot(pos[a*3]-pos[b*3], pos[a*3+1]-pos[b*3+1], pos[a*3+2]-pos[b*3+2]) < 1e-9;
    const put = (a, b, c) => { if (!same(a, b) && !same(b, c) && !same(a, c)) idx.push(a, b, c); };
    for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
      const a = j*cols + i, b = a + 1, c = a + cols, d = c + 1;
      flip ? (put(a, b, c), put(b, d, c)) : (put(a, c, b), put(b, c, d));
    }
    if (type === 'cylinder' || type === 'frustum' || type === 'cone') {
      for (const y of type === 'cone' ? [-h] : [-h, h]) { const r = ring(PROFILE[type](y), y); fan(r, y); edges.push(r); }
    }
  }
  return (cache[type] = {
    position: new Float32Array(pos), normal: new Float32Array(nor), index: new Uint32Array(idx),
    soup: Float64Array.from(idx.flatMap((i) => [pos[i*3], pos[i*3+1], pos[i*3+2]])),
    edges, grid,
  });
}

// Lines that wrap across the surface. n controls how many.
export function contours(type, n) {
  const out = [], h = 0.5;
  const at = Array.from({ length: n }, (_, i) => -h + (i + 1) / (n + 1));
  if (type === 'plane') {
    for (const t of at) out.push([t,0,-h, t,0,h], [-h,0,t, h,0,t]);
  } else if (type === 'disc') {
    out.push([-h,0,0, h,0,0], [0,0,-h, 0,0,h]);
    for (let i = 1; i <= n; i++) out.push(ring((h * i) / (n + 1), 0));
  } else if (type === 'box') {
    for (const t of at) out.push(
      [t,-h,-h, t,h,-h, t,h,h, t,-h,h, t,-h,-h],
      [-h,t,-h, h,t,-h, h,t,h, -h,t,h, -h,t,-h],
      [-h,-h,t, h,-h,t, h,h,t, -h,h,t, -h,-h,t]);
  } else if (type === 'pyramid') {
    for (const y of at) { const r = h * (h - y); out.push([-r,y,-r, r,y,-r, r,y,r, -r,y,r, -r,y,-r]); }
    for (const [x, z] of [[h,0],[-h,0],[0,h],[0,-h]]) out.push([x,-h,z, 0,h,0]);
  } else if (type === 'wedge') {
    for (const z of at) out.push([-h,-h,z, h,-h,z, 0,h,z, -h,-h,z]);
    for (const y of at) { const r = h * (h - y); out.push([r,y,-h, r,y,h], [-r,y,-h, -r,y,h]); }
  } else if (type === 'torus') {
    const tubes = 4 * (n + 1);
    for (let i = 0; i < tubes; i++) {
      const a = (i / tubes) * TAU, c = Math.cos(a), s = Math.sin(a), p = [];
      for (let j = 0; j <= 48; j++) { const b = ((j % 48) / 48) * TAU, r = 0.35 + 0.15 * Math.cos(b); p.push(r*c, h*Math.sin(b), r*s); }
      out.push(p);
    }
    out.push(ring(0.35, h), ring(0.35, -h), ring(0.5, 0), ring(0.2, 0));
  } else {
    const f = PROFILE[type];
    for (const y of at) out.push(ring(f(y), y));
    const m = n <= 2 ? 4 : 8;
    for (let i = 0; i < m; i++) {
      const a = (i / m) * TAU, c = Math.cos(a), s = Math.sin(a), p = [];
      for (let j = 0; j <= 48; j++) { const y = -0.5 * Math.cos((j / 48) * Math.PI), r = f(y); p.push(r*c, y, r*s); }
      out.push(p);
    }
  }
  return out;
}

export function centreAxes(type) {
  const e = 0.72, y = [0,-e,0, 0,e,0];
  if (SHAPES[type].flat) return [[0,0,0, 0,0.4,0]];
  return isRound(type) ? [y] : [y, [-e,0,0, e,0,0], [0,0,-e, 0,0,e]];
}
export const boundingBox = (type) => SHAPES[type].flat ? shapeData('plane').edges : shapeData('box').edges;
