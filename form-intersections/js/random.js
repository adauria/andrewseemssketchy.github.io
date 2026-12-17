// Finds random pairs of forms that overlap in a way worth drawing.
import * as THREE from 'three';
import { SHAPES } from './shapes.js';
import { intersectionCurve, buriedShare, lineLength } from './geometry.js';

const SOLIDS = ['box', 'cylinder', 'sphere', 'cone', 'pyramid', 'wedge', 'frustum', 'capsule', 'egg', 'torus'];
export const POOLS = {
  boxes: ['box'],
  flat: ['box', 'box', 'pyramid', 'wedge'],
  solids: SOLIDS,
  all: [...SOLIDS, 'plane', 'plane', 'disc'],
};

const R = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const matrixOf = (f) => new THREE.Matrix4().compose(
  new THREE.Vector3(...f.pos),
  new THREE.Quaternion().setFromEuler(new THREE.Euler(...f.rot.map(THREE.MathUtils.degToRad), 'YXZ')),
  new THREE.Vector3(...f.size));

function make(type) {
  const scale = R(0.8, 1.2);
  const size = SHAPES[type].size.map((s) => s * scale);
  if (type === 'box' || type === 'wedge') for (let i = 0; i < 3; i++) size[i] *= R(0.65, 1.45);
  else if (!SHAPES[type].flat && type !== 'sphere' && type !== 'torus') size[1] *= R(0.8, 1.3);
  return {
    type, size: size.map((s) => +s.toFixed(2)), pos: [0, 0, 0],
    rot: [Math.round(R(-60, 60)), Math.round(R(-180, 180)), Math.round(R(-60, 60))],
  };
}

export function randomPair(poolName) {
  const pool = POOLS[poolName] || SOLIDS;
  let a, b;
  for (let attempt = 0; attempt < 200; attempt++) {
    a = make(pick(pool)); b = make(pick(pool));
    if (SHAPES[a.type].flat && SHAPES[b.type].flat) continue;
    const reach = (Math.hypot(...a.size) + Math.hypot(...b.size)) / 2;
    b.pos = new THREE.Vector3().randomDirection().multiplyScalar(reach * R(0.25, 0.6)).toArray().map((n) => +n.toFixed(2));
    const A = matrixOf(a), B = matrixOf(b);
    const buried = Math.max(
      buriedShare(a.type, A, b.type, B.clone().invert()),
      buriedShare(b.type, B, a.type, A.clone().invert()));
    if (buried > 0.5) continue;
    const length = lineLength(intersectionCurve(a.type, A, b.type, B));
    if (length > 2 && length < 9) break;
  }
  return [a, b];
}
