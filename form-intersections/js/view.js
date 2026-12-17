// Draws the scene. Nothing here knows about the panel; it takes plain settings.
import * as THREE from 'three';
import { SHAPES, shapeData, contours, centreAxes, boundingBox, INSIDE_GLSL } from './shapes.js';
import { intersectionCurve, smoothSilhouette, clipLines, apply } from './geometry.js';
import { LineBatch } from './lines.js';

export const THEMES = {
  light: { paper: '#faf7f2', ink: '#232019', faint: '#a59f90', grid: '#ddd5c4', mark: '#c4322b', fill: '#232019', axes: ['#c4553d', '#4f8a4c', '#3f6ea8'] },
  dark:  { paper: '#1a1815', ink: '#f1ece2', faint: '#7a7466', grid: '#37322a', mark: '#ff7d6b', fill: '#f1ece2', axes: ['#e08a72', '#8cc088', '#86aedd'] },
};
const raw = (hex) => new THREE.Vector3(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));

// Which part of each form survives in each combination: 0 all, 1 outside, 2 inside, null none.
const CLIP = { both: [0, 0], union: [1, 1], overlap: [2, 2], aMinusB: [1, 2], bMinusA: [2, 1] };

const worldVertex = /* glsl */ `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

export class View {
  constructor(canvas, guides) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, stencil: false });
    this.renderer.autoClear = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.setClearColor(0, 0);
    this.guides = guides;
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.1, 500);
    this.target = new THREE.Vector3(0, 1, 0);
    this.size = { w: 1, h: 1, dpr: 1 };

    this.main = new THREE.Scene(); this.depth = new THREE.Scene(); this.tint = new THREE.Scene();
    this.mask = new THREE.Scene(); this.lines = [new THREE.Scene(), new THREE.Scene(), new THREE.Scene()];
    this.gizmos = new THREE.Scene();

    this.sun = new THREE.DirectionalLight(0xffffff, Math.PI);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.normalBias = 0.02; this.sun.shadow.bias = -0.0005; this.sun.shadow.radius = 2;
    this.main.add(this.sun, this.sun.target);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }));
    this.ground.rotation.x = -Math.PI / 2; this.ground.receiveShadow = true; this.ground.renderOrder = -2;
    this.grid = new THREE.GridHelper(24, 24);
    this.grid.material.depthWrite = false; this.grid.renderOrder = -3;
    this.gridTheme = null;
    this.main.add(this.ground, this.grid);

    this.forms = [0, 1].map((i) => this.#makeForm(i));
    this.curve = new LineBatch(this.lines[2], 5);
    this.#makeOutliner();
  }

  #makeForm(i) {
    const shared = { uOtherInv: { value: new THREE.Matrix4() }, uOtherType: { value: 0 }, uClip: { value: 0 } };
    const tones = { uTones: { value: 0 } };
    const surface = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
    const addClip = (shader) => {
      Object.assign(shader.uniforms, shared, tones);
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', 'varying vec3 vW;\nvoid main() {')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', `varying vec3 vW;\nuniform int uTones;\n${INSIDE_GLSL}\nvoid main() {\nclipToOther(vW);`);
    };
    // uTones: -1 flat colour, 0 smooth shading, n = that many value steps.
    surface.onBeforeCompile = (shader) => {
      addClip(shader);
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', /* glsl */ `
        float lit = reflectedLight.directDiffuse.g / max(diffuseColor.g, 1e-4);
        if (uTones > 1) lit = min(floor(pow(clamp(lit, 0.0, 1.0), 0.7) * float(uTones)), float(uTones - 1)) / float(uTones - 1);
        else lit = pow(clamp(lit, 0.0, 1.0), 0.7);
        outgoingLight = diffuseColor.rgb * (uTones < 0 ? 1.0 : pow(mix(0.6, 1.1, lit), 2.2));
        #include <opaque_fragment>`);
    };
    const shadow = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
    shadow.onBeforeCompile = addClip;

    const simple = (body, extra = {}, uniforms = {}) => new THREE.ShaderMaterial({
      vertexShader: worldVertex, side: THREE.DoubleSide, uniforms: { ...shared, ...uniforms },
      fragmentShader: `varying vec3 vW; ${INSIDE_GLSL} ${Object.keys(uniforms).map((u) => `uniform vec3 ${u};`).join('')} void main(){ ${body} }`, ...extra,
    });
    const depth = simple('clipToOther(vW); gl_FragColor = vec4(0.0);', { colorWrite: false, polygonOffset: true, polygonOffsetFactor: 2.5, polygonOffsetUnits: 4 });
    const mask = simple(`clipToOther(vW); gl_FragColor = vec4(${i === 0 ? '1.0, 0.0' : '0.0, 1.0'}, insideOther(vW) ? 1.0 : 0.0, 1.0);`, {
      depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    const tint = simple(`if (!insideOther(vW)) discard;
      vec3 n = normalize(cross(dFdx(vW), dFdy(vW)));
      gl_FragColor = vec4(uTint * (0.8 + 0.2 * abs(n.y)), 0.42);`, { transparent: true, depthTest: false, depthWrite: false }, { uTint: { value: new THREE.Vector3() } });

    const mesh = (scene, material) => {
      const m = new THREE.Mesh(new THREE.BufferGeometry(), material);
      m.matrixAutoUpdate = false; m.frustumCulled = false; scene.add(m); return m;
    };
    const f = {
      object: new THREE.Object3D(), type: null, shared, tones,
      surface: mesh(this.main, surface), depth: mesh(this.depth, depth), mask: mesh(this.mask, mask), tint: mesh(this.tint, tint),
      edges: new LineBatch(this.lines[i], 3), contour: new LineBatch(this.lines[i], 2), axis: new LineBatch(this.lines[i], 1), box: new LineBatch(this.lines[i], 0),
    };
    f.object.rotation.order = 'YXZ';
    f.surface.castShadow = f.surface.receiveShadow = true;
    f.surface.customDepthMaterial = shadow;
    this.gizmos.add(f.object);
    return f;
  }

  #makeOutliner() {
    this.maskTarget = new THREE.WebGLRenderTarget(1, 1, { samples: 4, depthBuffer: false });
    const u = { uMask: { value: this.maskTarget.texture }, uPx: { value: new THREE.Vector2() }, uFlags: { value: new THREE.Vector4() }, uWidth: { value: 2 } };
    for (const n of ['uA', 'uB', 'uInk', 'uMark']) u[n] = { value: new THREE.Vector3() };
    this.outline = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: u, transparent: true, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      // Outline = the band where a silhouette's coverage changes within the pen radius.
      fragmentShader: /* glsl */ `
        varying vec2 vUv; uniform sampler2D uMask; uniform vec2 uPx; uniform vec4 uFlags; uniform float uWidth;
        uniform vec3 uA, uB, uInk, uMark;
        vec4 look(vec2 o){ vec4 m = texture2D(uMask, vUv + o * uPx); return vec4(m.rgb, min(1.0, m.r + m.g)); }
        vec4 band(float r){
          vec4 lo = look(vec2(0.0)), hi = lo;
          for (int i = 0; i < 24; i++) {
            float a = float(i) * 0.2617994;
            vec2 d = vec2(cos(a), sin(a)) * r;
            vec4 p = look(d), q = look(d * 0.5);
            lo = min(lo, min(p, q)); hi = max(hi, max(p, q));
          }
          return hi - lo;
        }
        vec4 over(vec4 base, vec3 c, float a){ float o = a + base.a * (1.0 - a); return vec4(o > 0.0 ? (c * a + base.rgb * base.a * (1.0 - a)) / o : c, o); }
        void main(){
          vec4 each = band(uWidth * 0.5), all = band(uWidth * 0.62), c = vec4(uInk, 0.0);
          if (uFlags.w > 0.5) c = over(c, uInk, look(vec2(0.0)).w);
          if (uFlags.y > 0.5) c = over(c, uInk, all.w);
          if (uFlags.x > 0.5) { c = over(c, uA, each.r); c = over(c, uB, each.g); }
          if (uFlags.z > 0.5) c = over(c, uMark, each.b);
          if (c.a < 0.004) discard;
          gl_FragColor = c;
        }`,
    }));
    this.outline.frustumCulled = false;
    this.outlineScene = new THREE.Scene(); this.outlineScene.add(this.outline);
  }

  resize(w, h, dpr) {
    this.size = { w, h, dpr };
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.maskTarget.setSize(Math.round(w * dpr), Math.round(h * dpr));
    this.guides.width = Math.round(w * dpr); this.guides.height = Math.round(h * dpr);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  // Copy form settings onto the 3D objects and refresh the intersection curve if needed.
  sync(forms, two) {
    this.two = two;
    this.specs = forms;
    this.forms.forEach((f, i) => {
      const s = forms[i];
      if (f.type !== s.type) {
        f.type = s.type;
        const d = shapeData(s.type), g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(d.position, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3));
        g.setIndex(new THREE.BufferAttribute(d.index, 1));
        f.surface.geometry.dispose();
        for (const m of [f.surface, f.depth, f.mask, f.tint]) m.geometry = g;
        f.tint.material.side = SHAPES[s.type].flat ? THREE.DoubleSide : THREE.FrontSide;
        f.tint.material.needsUpdate = true;
      }
      f.object.position.fromArray(s.pos);
      f.object.rotation.set(...s.rot.map(THREE.MathUtils.degToRad), 'YXZ');
      f.object.scale.fromArray(s.size);
      f.object.updateMatrixWorld();
      f.matrix = f.object.matrixWorld.clone(); f.inverse = f.matrix.clone().invert();
      for (const m of [f.surface, f.depth, f.mask, f.tint]) { m.matrix.copy(f.matrix); m.matrixWorldNeedsUpdate = true; }
    });
    this.forms.forEach((f, i) => {
      const o = this.forms[1 - i];
      f.shared.uOtherInv.value.copy(o.inverse);
      f.shared.uOtherType.value = two ? SHAPES[o.type].id : 0;
    });
    const key = two && JSON.stringify(forms.map((s) => [s.type, s.pos, s.rot, s.size]));
    if (key !== this.curveKey) {
      this.curveKey = key;
      const [a, b] = this.forms;
      this.curveLines = two ? intersectionCurve(a.type, a.matrix, b.type, b.matrix) : [];
    }
  }

  project = (x, y, z) => {
    const e = this.viewProjection.elements, w = Math.max(0.01, e[3]*x + e[7]*y + e[11]*z + e[15]);
    return [(e[0]*x + e[4]*y + e[8]*z + e[12]) / w * 0.5 * this.size.w * this.size.dpr, (e[1]*x + e[5]*y + e[9]*z + e[13]) / w * 0.5 * this.size.h * this.size.dpr];
  };

  // v: view settings. sealed: practice mode, where nothing may give the intersection away.
  render(v, { theme, sealed = false, gizmos = true, selected = 0 }) {
    const T = THEMES[theme], r = this.renderer, cam = this.camera, two = this.two;
    const { w, h, dpr } = this.size, res = new THREE.Vector2(Math.round(w * dpr), Math.round(h * dpr));
    const dist = cam.position.distanceTo(this.target);
    cam.near = Math.max(0.02, dist * 0.02); cam.far = dist + 80; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    this.viewProjection = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

    const clip = two && !sealed ? CLIP[v.combine] : [0, 0];
    const solid = v.silFill && !sealed, ink = raw(T.ink), faint = raw(T.faint), mark = raw(T.mark);
    const centre = new THREE.Vector3();

    this.forms.forEach((f, i) => {
      const on = i === 0 || two, s = this.specs[i], m = f.surface.material;
      for (const k of [f.surface, f.depth, f.mask, f.tint]) k.visible = on;
      f.shared.uClip.value = clip[i];
      f.tones.uTones.value = { none: -1, smooth: 0 }[v.shading] ?? Number(v.shading);
      const opacity = sealed ? Math.min(0.35, 1 - s.clear) : 1 - s.clear;
      const see = opacity < 0.995;
      if (m.transparent !== see) { m.transparent = see; m.needsUpdate = true; }
      m.opacity = opacity; m.depthWrite = !see; m.color.set(s.color);
      f.surface.visible = on && opacity > 0.004;
      f.surface.castShadow = on && v.shadows; f.surface.receiveShadow = v.shadows && !sealed && v.shading !== 'none';
      f.tint.material.uniforms.uTint.value.copy(mark);
      if (on) centre.addScaledVector(f.object.position, two ? 0.5 : 1);
    });
    const az = THREE.MathUtils.degToRad(v.lightAngle), el = THREE.MathUtils.degToRad(v.lightHeight);
    this.sun.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).multiplyScalar(20).add(centre);
    this.sun.target.position.copy(centre);
    let reach = 2;
    for (const f of this.forms) if (f === this.forms[0] || two) reach = Math.max(reach, f.object.position.distanceTo(centre) + f.object.scale.length() / 2);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -reach; sc.right = sc.top = reach; sc.near = 1; sc.far = 45; sc.updateProjectionMatrix();
    this.ground.visible = v.shadows && !solid && cam.position.y > 0;
    this.grid.visible = v.grid && !solid;
    if (this.gridTheme !== theme) {
      this.gridTheme = theme;
      const c = new THREE.Color(T.grid), a = this.grid.geometry.attributes.color;
      for (let i = 0; i < a.count; i++) a.setXYZ(i, c.r, c.g, c.b);
      a.needsUpdate = true;
    }

    r.setRenderTarget(null); r.clear();
    if (!solid || v.grid) {
      if (solid) for (const f of this.forms) f.surface.visible = false;
      r.render(this.main, cam);
    }
    if (!solid) {
      if (two && v.overlapTint && v.combine === 'both' && !sealed) r.render(this.tint, cam);
      this.#updateLines(v, { T, ink, faint, mark, res, dpr, clip, two, sealed });
      if (sealed) {
        // Each form is only ever hidden by itself, so nothing hints at where they meet.
        for (const i of two ? [0, 1] : [0]) {
          r.clearDepth();
          this.forms.forEach((f, k) => { f.depth.visible = k === i; });
          r.render(this.depth, cam); r.render(this.lines[i], cam);
        }
      } else {
        r.clearDepth(); r.render(this.depth, cam);
        for (const s of two ? this.lines : [this.lines[0]]) r.render(s, cam);
      }
    }
    if (v.silEach || v.silAll || (v.silOverlap && two && !sealed) || solid) {
      r.setRenderTarget(this.maskTarget); r.clear(); r.render(this.mask, cam); r.setRenderTarget(null);
      const u = this.outline.material.uniforms;
      u.uPx.value.set(1 / res.x, 1 / res.y);
      u.uFlags.value.set(+v.silEach, +v.silAll, +(v.silOverlap && two && !sealed), +solid);
      u.uWidth.value = Math.max(1.5, v.weight * 1.5) * dpr;
      u.uA.value.copy(raw(this.specs[0].color)); u.uB.value.copy(raw(this.specs[1].color)); u.uInk.value.copy(raw(T.fill)); u.uMark.value.copy(mark);
      r.render(this.outlineScene, cam);
    }
    if (gizmos) { r.clearDepth(); r.render(this.gizmos, cam); }
    this.#drawGuides(v, T, selected);
  }

  #updateLines(v, { ink, faint, mark, res, dpr, clip, two, sealed }) {
    const look = { res, dpr, showHidden: v.hidden };
    this.forms.forEach((f, i) => {
      if (i === 1 && !two) return;
      const o = this.forms[1 - i], colour = raw(this.specs[i].color);
      const place = (lines) => {
        const world = lines.map((l) => apply(f.matrix, l));
        return clip[i] ? clipLines(world, o.type, o.inverse, clip[i] === 2) : world;
      };
      const eye = this.camera.position.clone().applyMatrix4(f.inverse);
      f.edges.set(v.edges ? place([...shapeData(f.type).edges, ...smoothSilhouette(f.type, eye)]) : [], this.project);
      f.edges.style({ ...look, color: ink, hiddenColor: faint, width: v.weight });
      f.contour.set(v.contours ? place(contours(f.type, v.contourCount)) : [], this.project);
      f.contour.style({ ...look, color: colour.clone().lerp(ink, 0.45), hiddenColor: faint.clone().lerp(colour, 0.35), width: Math.max(0.9, v.weight * 0.55) });
      f.axis.set(v.axes ? centreAxes(f.type).map((l) => apply(f.matrix, l)) : [], this.project);
      f.axis.style({ ...look, color: colour, hiddenColor: colour, width: Math.max(1, v.weight * 0.6), showHidden: true, dash: 14 });
      f.box.set(v.boxes ? boundingBox(f.type).map((l) => apply(f.matrix, l)) : [], this.project);
      f.box.style({ ...look, color: faint, hiddenColor: faint, width: 1 });
    });
    this.curve.set(two && v.curve && !sealed ? this.curveLines : [], this.project);
    this.curve.style({ ...look, color: mark, hiddenColor: mark, width: v.weight * 1.35, showHidden: true });
  }

  // Horizon and vanishing points are flat drawing aids, so they go on a 2D layer.
  #drawGuides(v, T, selected) {
    const { w, h, dpr } = this.size, g = this.guides.getContext('2d'), cam = this.camera;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    g.font = '500 12px "IBM Plex Mono", monospace';
    const toScreen = (q) => [(q.x * cam.projectionMatrix.elements[0] / -q.z + 1) * w / 2, (1 - q.y * cam.projectionMatrix.elements[5] / -q.z) * h / 2];
    const turn = new THREE.Matrix4().extractRotation(cam.matrixWorldInverse);
    if (v.horizon) {
      const f = cam.getWorldDirection(new THREE.Vector3()).setY(0);
      if (f.lengthSq() > 1e-4) {
        const y = toScreen(f.normalize().applyMatrix4(turn))[1];
        g.strokeStyle = T.ink; g.globalAlpha = 0.75; g.lineWidth = 1.25;
        g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
        if (y > 14 && y < h) { g.fillStyle = T.ink; g.fillText('horizon', 12, y - 6); }
      }
    }
    if (v.vanishing) {
      const f = this.forms[this.two ? selected : 0], flat = SHAPES[f.type].flat;
      [0, 1, 2].forEach((axis) => {
        const d = new THREE.Vector3().setFromMatrixColumn(f.matrix, axis).normalize().applyMatrix4(turn);
        if (d.z > 0) d.negate();
        const parallel = -d.z < 1e-3, vp = parallel ? null : toScreen(d);
        g.strokeStyle = g.fillStyle = T.axes[axis]; g.globalAlpha = 0.6; g.lineWidth = 1;
        if (flat && axis === 1) return;
        for (const a of [-0.5, 0.5]) for (const b of flat ? [0] : [-0.5, 0.5]) {
          const ends = [-0.5, 0.5].map((t) => {
            const p = [0, 0, 0]; p[axis] = t;
            if (flat) p[axis === 0 ? 2 : 0] = a; else { p[(axis + 1) % 3] = a; p[(axis + 2) % 3] = b; }
            return new THREE.Vector3(...p).applyMatrix4(f.matrix).applyMatrix4(cam.matrixWorldInverse);
          });
          if (ends.some((q) => q.z > -cam.near)) continue;
          const [p, q] = ends.map(toScreen);
          let dx, dy, reach;
          const far = !vp || Math.hypot(vp[0] - p[0], vp[1] - p[1]) > 1e5;
          const from = far ? p : Math.hypot(vp[0]-p[0], vp[1]-p[1]) > Math.hypot(vp[0]-q[0], vp[1]-q[1]) ? p : q;
          if (far) { dx = q[0] - p[0]; dy = q[1] - p[1]; reach = 1e4 / Math.max(1e-3, Math.hypot(dx, dy)); }
          else { dx = vp[0] - from[0]; dy = vp[1] - from[1]; reach = 1; }
          g.beginPath(); g.moveTo(far ? from[0] - dx * reach : from[0], far ? from[1] - dy * reach : from[1]); g.lineTo(from[0] + dx * reach, from[1] + dy * reach); g.stroke();
        }
        if (vp && vp[0] > 0 && vp[0] < w && vp[1] > 0 && vp[1] < h) {
          g.globalAlpha = 1; g.beginPath(); g.arc(vp[0], vp[1], 4, 0, 7); g.fill();
          g.fillText('VP ' + 'XYZ'[axis], vp[0] + 8, vp[1] - 8);
        }
      });
    }
    g.globalAlpha = 1;
  }

  // World-space bounds of everything on show, or of one form.
  bounds(only) {
    const box = new THREE.Box3(), p = new THREE.Vector3();
    this.forms.forEach((f, i) => {
      if ((i === 1 && !this.two) || (only !== undefined && i !== only)) return;
      const a = shapeData(f.type).position;
      for (let k = 0; k < a.length; k += 3) box.expandByPoint(p.set(a[k], a[k+1], a[k+2]).applyMatrix4(f.matrix));
    });
    return box;
  }
}
