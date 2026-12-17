// Pixel-width lines with a solid look where visible and dashes where hidden.
import * as THREE from 'three';

const vertexShader = /* glsl */ `
attribute vec3 iA; attribute vec3 iB; attribute vec2 iD;
uniform vec2 uRes; uniform float uWidth, uDash;
varying vec4 vLine; varying float vDist;
void main(){
  mat4 m = projectionMatrix * viewMatrix;
  vec4 a = m * vec4(iA, 1.0), b = m * vec4(iB, 1.0);
  float n = 0.01;
  if (a.w < n && b.w < n) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (a.w < n) a = mix(a, b, (n - a.w) / (b.w - a.w));
  if (b.w < n) b = mix(b, a, (n - b.w) / (a.w - b.w));
  vec2 pa = a.xy / a.w * 0.5 * uRes, pb = b.xy / b.w * 0.5 * uRes, d = pb - pa;
  float len = length(d);
  d = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  float r = uWidth * 0.5 + 1.0, end = position.x * 2.0 - 1.0, cap = uDash > 0.0 ? 0.0 : r;
  vec2 p = mix(pa, pb, position.x) + d * end * cap + vec2(-d.y, d.x) * position.y * r;
  gl_Position = vec4(p / (0.5 * uRes), mix(a.z / a.w, b.z / b.w, position.x), 1.0);
  vLine = vec4(position.x * len + end * cap, position.y * r, len, 0.0);
  vDist = mix(iD.x, iD.y, position.x);
}`;
const fragmentShader = /* glsl */ `
uniform vec3 uColor; uniform float uWidth, uDash;
varying vec4 vLine; varying float vDist;
void main(){
  if (uDash > 0.0 && mod(vDist, uDash) > uDash * 0.55) discard;
  float past = max(max(-vLine.x, vLine.x - vLine.z), 0.0);
  float alpha = clamp(uWidth * 0.5 - length(vec2(past, vLine.y)) + 0.5, 0.0, 1.0);
  if (alpha <= 0.0) discard;
  gl_FragColor = vec4(uColor, alpha);
}`;

const corners = new THREE.Float32BufferAttribute([0,-1,0, 1,-1,0, 1,1,0, 0,1,0], 3);

export class LineBatch {
  constructor(scene, order) {
    this.capacity = 0;
    const material = (hidden) => new THREE.ShaderMaterial({
      vertexShader, fragmentShader, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      depthFunc: hidden ? THREE.GreaterDepth : THREE.LessEqualDepth,
      uniforms: { uRes: { value: new THREE.Vector2() }, uColor: { value: new THREE.Vector3() }, uWidth: { value: 1 }, uDash: { value: 0 } },
    });
    this.front = new THREE.Mesh(new THREE.BufferGeometry(), material(false));
    this.back = new THREE.Mesh(this.front.geometry, material(true));
    this.front.renderOrder = order + 100; this.back.renderOrder = order;
    for (const m of [this.front, this.back]) { m.frustumCulled = false; scene.add(m); }
  }
  // lines: world polylines. project(x,y,z) -> screen pixels, used to space dashes evenly.
  set(lines, project) {
    let n = 0;
    for (const l of lines) n += l.length / 3 - 1;
    if (n > this.capacity) {
      this.capacity = Math.ceil(n * 1.5);
      this.front.geometry.dispose();
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', corners); g.setIndex([0, 1, 2, 0, 2, 3]);
      for (const [name, size] of [['iA', 3], ['iB', 3], ['iD', 2]]) {
        g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * size), size).setUsage(THREE.DynamicDrawUsage));
      }
      this.front.geometry = this.back.geometry = g;
    }
    this.count = n;
    if (!n) return;
    const g = this.front.geometry, { iA, iB, iD } = g.attributes;
    let i = 0;
    for (const l of lines) {
      let dist = 0, prev = project(l[0], l[1], l[2]);
      for (let k = 3; k < l.length; k += 3, i++) {
        const p = project(l[k], l[k+1], l[k+2]), step = Math.min(1e5, Math.hypot(p[0]-prev[0], p[1]-prev[1]));
        iA.array.set([l[k-3], l[k-2], l[k-1]], i*3); iB.array.set([l[k], l[k+1], l[k+2]], i*3);
        iD.array.set([dist, dist + step], i*2);
        dist += step; prev = p;
      }
    }
    iA.needsUpdate = iB.needsUpdate = iD.needsUpdate = true;
    g.instanceCount = n;
  }
  style({ res, dpr, color, hiddenColor, width, showHidden, dash = 0 }) {
    this.front.visible = this.count > 0;
    this.back.visible = this.count > 0 && showHidden;
    const put = (m, c, w, d) => {
      const u = m.material.uniforms;
      u.uRes.value.copy(res); u.uColor.value.copy(c); u.uWidth.value = w * dpr; u.uDash.value = d * dpr;
    };
    put(this.front, color, width, dash);
    put(this.back, hiddenColor, Math.max(0.8, width * 0.7), dash || 8);
  }
}
