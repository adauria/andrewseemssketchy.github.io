import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/OrbitControls.js';
import { TransformControls } from '../vendor/three/TransformControls.js';
import { SHAPES } from './shapes.js';
import { View } from './view.js';
import { randomPair, POOLS } from './random.js';

const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const round = (n, d = 3) => +n.toFixed(d);

// ---------- Settings ----------
const COLORS = ['#6aa9a0', '#d9954f'];
const form = (type, pos, rot, color) => ({ type, pos, rot, size: [...SHAPES[type].size], color, clear: 0.3 });
const DEFAULTS = () => ({
  two: true, sel: 1,
  forms: [form('box', [0, 0.75, 0], [0, 28, 0], COLORS[0]), form('cylinder', [0.6, 1.35, 0.45], [12, 20, -58], COLORS[1])],
  view: {
    snap: false, local: true, handles: true,
    curve: true, overlapTint: true, combine: 'both',
    silEach: false, silAll: true, silOverlap: false, silFill: false,
    edges: true, hidden: true, contours: false, contourCount: 3, axes: false, boxes: false, weight: 2.5,
    horizon: false, vanishing: false, grid: true,
    shading: 'smooth', lightAngle: -50, lightHeight: 50, shadows: true,
  },
  camera: { pos: [3.2, 4.4, 8], target: [0.35, 0.95, 0.1], fov: 30 },
});
const CHOICES = { combine: ['both', 'union', 'overlap', 'aMinusB', 'bMinusA'], shading: ['none', 'smooth', '2', '3', '5'] };
const RANGES = { contourCount: [1, 7], weight: [1, 6], lightAngle: [-180, 180], lightHeight: [8, 88] };

// Saved setups and shared links are outside input: accept only known fields and sane values.
function tidy(input) {
  const base = DEFAULTS(), s = input && typeof input === 'object' ? input : {};
  const num = (v, d, a, b) => (Number.isFinite(v) ? clamp(v, a, b) : d);
  const trio = (v, d, a, b) => d.map((x, i) => num(v?.[i], x, a, b));
  base.two = typeof s.two === 'boolean' ? s.two : true;
  base.sel = base.two && s.sel !== 0 ? 1 : 0;
  base.forms = base.forms.map((f, i) => {
    const q = s.forms?.[i] ?? {}, type = Object.hasOwn(SHAPES, q.type) ? q.type : f.type;
    return {
      type, pos: trio(q.pos, f.pos, -10, 10), rot: trio(q.rot, f.rot, -180, 180), size: trio(q.size, SHAPES[type].size, 0.1, 8),
      color: /^#[0-9a-f]{6}$/i.test(q.color) ? q.color : f.color, clear: num(q.clear, f.clear, 0, 1),
    };
  });
  for (const [k, d] of Object.entries(base.view)) {
    const v = s.view?.[k];
    if (CHOICES[k]) { if (CHOICES[k].includes(v)) base.view[k] = v; }
    else if (RANGES[k]) base.view[k] = num(v, d, ...RANGES[k]);
    else if (typeof v === 'boolean') base.view[k] = v;
  }
  const c = s.camera ?? {};
  base.camera = { pos: trio(c.pos, base.camera.pos, -400, 400), target: trio(c.target, base.camera.target, -50, 50), fov: num(c.fov, 30, 4, 100) };
  return base;
}

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('form-intersections.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('form-intersections.' + k, JSON.stringify(v)); return true; } catch { return false; } },
};
const encode = (s) => btoa(JSON.stringify(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = (t) => JSON.parse(atob(t.replace(/-/g, '+').replace(/_/g, '/')));

// A setup carried in the address (from Copy link), or null.
function linkedState() {
  const m = location.hash.match(/^#s=(.+)$/);
  if (!m) return null;
  history.replaceState(null, '', location.pathname + location.search);
  try { return tidy(decode(m[1])); } catch { setTimeout(() => toast('That link is damaged, so it was not opened.')); return null; }
}
let state = linkedState() ?? tidy(store.get('last', null));
let practice = null; // while practicing: { sealed, started, limit }
let tool = 'translate', locked = false;

// ---------- 3D ----------
const canvas = $('#canvas');
const view = new View(canvas, $('#guides'));
const gizmo = new TransformControls(view.camera, canvas); // made before orbit, so handles win the drag
const orbit = new OrbitControls(view.camera, canvas);
gizmo.size = matchMedia('(pointer:coarse)').matches ? 1.15 : 0.85;
view.gizmos.add(gizmo.getHelper());
const dark = matchMedia('(prefers-color-scheme: dark)');

let queued = false;
function draw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; paint(); });
}
const sealed = () => !!practice?.sealed;
const settings = () => (practice && !practice.sealed ? { ...state.view, curve: true, silFill: false } : state.view);
function paint() {
  const handles = state.view.handles && !practice && !state.view.silFill;
  gizmo.enabled = handles; gizmo.getHelper().visible = handles;
  view.render(settings(), { theme: dark.matches ? 'dark' : 'light', sealed: sealed(), gizmos: handles, selected: state.sel });
}
function readCamera() {
  state.camera = { pos: view.camera.position.toArray().map((n) => round(n)), target: orbit.target.toArray().map((n) => round(n)), fov: view.camera.fov };
}
function applyCamera() {
  const c = state.camera;
  view.camera.fov = c.fov; view.camera.position.fromArray(c.pos); orbit.target.fromArray(c.target);
  view.camera.updateProjectionMatrix(); orbit.update(); view.target.copy(orbit.target);
}
orbit.maxDistance = 350; orbit.minDistance = 0.5;
orbit.addEventListener('change', () => { view.target.copy(orbit.target); draw(); });
orbit.addEventListener('end', () => { readCamera(); remember(); });
gizmo.addEventListener('change', draw);
gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value && !locked; if (!e.value) { refresh(); commit(); } });
gizmo.addEventListener('objectChange', () => {
  const f = state.forms[state.sel], o = view.forms[state.sel].object;
  if (tool === 'translate') f.pos = o.position.toArray().map((n) => round(clamp(n, -10, 10)));
  if (tool === 'rotate') f.rot = [o.rotation.x, o.rotation.y, o.rotation.z].map((n) => round(THREE.MathUtils.radToDeg(n), 1));
  if (tool === 'scale') f.size = o.scale.toArray().map((n, i) => (SHAPES[f.type].flat && i === 1 ? f.size[1] : round(clamp(n, 0.1, 8))));
  changed();
});

function aim(direction) {
  const sphere = view.bounds().getBoundingSphere(new THREE.Sphere()), cam = view.camera;
  const tall = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)), half = Math.atan(Math.min(tall, tall * cam.aspect));
  // Practice leaves room for its card at the bottom: stand further back and look a little lower.
  const distance = (sphere.radius * (practice ? 1.55 : 1.2)) / Math.sin(half);
  orbit.target.copy(sphere.center);
  cam.position.copy(sphere.center).addScaledVector(direction.normalize(), distance);
  orbit.update();
  if (practice) {
    const shift = new THREE.Vector3(0, -0.22 * distance * tall, 0).applyQuaternion(cam.quaternion);
    cam.position.add(shift); orbit.target.add(shift); orbit.update();
  }
  view.target.copy(orbit.target); readCamera(); remember(); draw();
}

// ---------- Undo ----------
const snapshot = () => { const { camera, ...rest } = state; return JSON.stringify(rest); };
let past = [], future = [], current;
function remember() { if (!practice) store.set('last', state); }
function commit() {
  if (practice) return;
  const now = snapshot();
  if (now !== current) { past.push(current); if (past.length > 100) past.shift(); future = []; current = now; }
  remember(); showHistory();
}
function travel(from, to) {
  if (!from.length || practice) return;
  to.push(current); current = from.pop();
  state = { ...JSON.parse(current), camera: state.camera };
  refresh(); remember(); showHistory();
}
function showHistory() {
  $('[data-act=undo]').disabled = !past.length || !!practice;
  $('[data-act=redo]').disabled = !future.length || !!practice;
}

// ---------- Panel ----------
const ICONS = {
  plane: '<path d="M3 15 10 8h11l-7 7z"/>',
  disc: '<ellipse cx="12" cy="12" rx="9" ry="4"/>',
  box: '<path d="m12 3 8 4v10l-8 4-8-4V7zM4 7l8 4 8-4M12 11v10"/>',
  cylinder: '<ellipse cx="12" cy="5" rx="6" ry="2.3"/><path d="M6 5v14c0 1.300 2.700 2.300 6 2.300s6-1 6-2.300V5"/>',
  sphere: '<circle cx="12" cy="12" r="9"/><path d="M3 12c0 2 4 3.400 9 3.400s9-1.400 9-3.400"/>',
  cone: '<path d="M5 18.500 12 3l7 15.500"/><ellipse cx="12" cy="18.500" rx="7" ry="2.500"/>',
  pyramid: '<path d="M12 3 3 17l9 4 9-4zM12 3v18"/>',
  wedge: '<path d="m3 20 4-12 5 12zM7 8l9-4 5 12-9 4"/>',
  frustum: '<ellipse cx="12" cy="5" rx="4" ry="1.600"/><path d="M8 5 5 19c0 1.300 3 2.300 7 2.300s7-1 7-2.300L16 5"/>',
  capsule: '<rect x="7" y="2.500" width="10" height="19" rx="5"/><path d="M7 12c0 1.200 2.200 2 5 2s5-.800 5-2"/>',
  egg: '<path d="M12 3c3.600 0 6.800 5.600 6.800 10.500S15.800 21 12 21s-6.800-2.600-6.800-7.500S8.400 3 12 3z"/>',
  torus: '<ellipse cx="12" cy="12" rx="9.500" ry="6.500"/><path d="M7.500 11c1 1.700 2.600 2.500 4.500 2.500s3.500-.800 4.500-2.500M8.600 12.300c.8-1 2-1.500 3.400-1.500s2.600.5 3.400 1.500"/>',
};
$('#shapes').innerHTML = Object.entries(SHAPES).map(([k, s]) => `<button data-shape="${k}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>${s.label}</button>`).join('');

const TOOLS = {
  translate: { key: 'pos', names: ['Side', 'Height', 'Depth'], min: -5, max: 5, step: 0.05 },
  rotate: { key: 'rot', names: ['Tip', 'Turn', 'Lean'], min: -180, max: 180, step: 1 },
  scale: { key: 'size', names: ['Width', 'Height', 'Depth'], min: 0.1, max: 5, step: 0.05 },
};
$('#sliders').innerHTML = [0, 1, 2].map((i) => `<div class="slide"><label for="s${i}"></label><input type="range" id="s${i}" data-i="${i}"><input type="number" data-i="${i}"></div>`).join('');
function showSliders() {
  const t = TOOLS[tool], f = state.forms[state.sel];
  $$('#sliders .slide').forEach((row, i) => {
    const [label, range, number] = row.children;
    row.hidden = tool === 'scale' && i === 1 && !!SHAPES[f.type].flat;
    label.textContent = t.names[i]; number.setAttribute('aria-label', t.names[i]);
    range.min = t.min; range.max = t.max; range.step = t.step; number.step = 'any';
    range.value = f[t.key][i];
    if (document.activeElement !== number) number.value = round(f[t.key][i], 2);
  });
}
$('#sliders').addEventListener('input', (e) => {
  const t = TOOLS[tool], i = +e.target.dataset.i, f = state.forms[state.sel], typed = +e.target.value;
  if (e.target.value === '' || !Number.isFinite(typed)) return;
  if (tool === 'scale' && typed <= 0) return;
  const v = clamp(typed, t.min, t.max), old = f[t.key][i];
  if (tool === 'scale' && $('#uniform').checked) {
    const k = v / old; // the whole form stops growing when one side reaches its limit
    if (f.size.every((s) => s * k >= 0.1 && s * k <= 8)) f.size = f.size.map((s) => s * k);
  } else f[t.key][i] = v;
  changed();
});
$('#sliders').addEventListener('change', (e) => {
  if (e.target.type === 'number') e.target.value = round(state.forms[state.sel][TOOLS[tool].key][+e.target.dataset.i], 2);
  commit();
});

// Push form changes to the screen without touching undo history.
function changed() { view.sync(state.forms, state.two); showSliders(); draw(); }
function refresh() {
  const f = state.forms[state.sel], press = (el, on) => el.setAttribute('aria-pressed', on);
  $$('[data-two]').forEach((b) => { press(b, !!+b.dataset.two === state.two); b.disabled = !!practice; });
  $$('[data-sel]').forEach((b, i) => { press(b, i === state.sel); b.disabled = i === 1 && !state.two; b.firstChild.style.background = state.forms[i].color; });
  $$('[data-shape]').forEach((b) => press(b, b.dataset.shape === f.type));
  $$('[data-tool]').forEach((b) => press(b, b.dataset.tool === tool));
  $('#uniformRow').hidden = tool !== 'scale';
  $('#clear').value = f.clear * 100; $('#clearOut').textContent = Math.round(f.clear * 100) + '%';
  $('#color').value = f.color;
  $$('[data-view]').forEach((el) => {
    const v = state.view[el.dataset.view];
    if (el.type === 'checkbox') el.checked = v; else el.value = v;
    if (el.type === 'range') el.nextElementSibling.textContent = v + (el.dataset.view.startsWith('light') ? '°' : '');
  });
  const off = !state.two || sealed();
  for (const k of ['curve', 'overlapTint', 'combine', 'silOverlap']) $(`[data-view=${k}]`).disabled = off;
  $('[data-view=overlapTint]').disabled ||= state.view.combine !== 'both';
  $('[data-view=silFill]').disabled = !!practice;
  $('[data-act=surprise]').disabled = $('[data-act=practice]').disabled = !!practice;
  $('#fov').value = view.camera.fov; $('#fovOut').textContent = Math.round(view.camera.fov) + '°';
  view.sync(state.forms, state.two);
  gizmo.attach(view.forms[state.sel].object);
  gizmo.setMode(tool); gizmo.setSpace(state.view.local ? 'local' : 'world');
  gizmo.showY = !(tool === 'scale' && SHAPES[f.type].flat);
  const { snap } = state.view;
  gizmo.setTranslationSnap(snap ? 0.25 : null); gizmo.setRotationSnap(snap ? Math.PI / 12 : null); gizmo.setScaleSnap(snap ? 0.25 : null);
  showSliders(); draw();
}

$$('[data-view]').forEach((el) => {
  const set = () => {
    state.view[el.dataset.view] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
    refresh();
  };
  el.addEventListener('input', set);
  el.addEventListener('change', () => { set(); commit(); });
});
$('#clear').addEventListener('input', (e) => { state.forms[state.sel].clear = e.target.value / 100; refresh(); });
$('#color').addEventListener('input', (e) => { state.forms[state.sel].color = e.target.value; refresh(); });
for (const id of ['#clear', '#color']) $(id).addEventListener('change', commit);
$('#fov').addEventListener('input', (e) => {
  // Move the camera as the lens changes so the forms stay the same size on the page.
  const old = view.camera.fov, fov = +e.target.value, half = (d) => Math.tan(THREE.MathUtils.degToRad(d / 2));
  view.camera.position.sub(orbit.target).multiplyScalar(half(old) / half(fov)).add(orbit.target);
  view.camera.fov = fov; view.camera.updateProjectionMatrix(); orbit.update();
  readCamera(); remember(); refresh();
});
const choose = (i) => { if (i === 0 || state.two) { state.sel = i; refresh(); commit(); } };
const setTool = (t) => { tool = t; refresh(); };

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3200);
}

// ---------- Random pairs and practice ----------
const look = (elevation, turn) => new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - elevation, turn);
function deal(pool) {
  state.two = true; state.sel = 0;
  randomPair(pool).forEach((f, i) => Object.assign(state.forms[i], f));
  view.sync(state.forms, true);
  // Centre the pair and rest it on the ground.
  const box = view.bounds(), c = box.getCenter(new THREE.Vector3());
  for (const f of state.forms) f.pos = [round(f.pos[0] - c.x), round(f.pos[1] - box.min.y), round(f.pos[2] - c.z)];
  refresh();
  aim(look(0.15 + Math.random() * 0.55, Math.random() * Math.PI * 2));
}
let ticking;
function tick() {
  const passed = Math.floor((Date.now() - practice.started) / 1000), left = practice.limit - passed;
  const s = practice.limit ? Math.max(0, left) : passed;
  $('#clock').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  if (practice.limit && left <= 0) { clearInterval(ticking); $('#prompt').textContent = 'Time is up. Finish your line, then reveal to check it.'; }
}
function nextPair() {
  practice = { sealed: true, started: Date.now(), limit: +$('#limit').value };
  deal($('#pool').value);
  $('#prompt').textContent = 'Draw both forms, then work out where they meet.';
  $('[data-act=reveal]').hidden = false;
  clearInterval(ticking); ticking = setInterval(tick, 250); tick();
}
function reveal() {
  practice.sealed = false; clearInterval(ticking);
  $('#prompt').textContent = 'Compare this with your drawing. Orbit to see why the line turns.';
  $('[data-act=reveal]').hidden = true;
  refresh();
}
function endPractice() {
  clearInterval(ticking); practice = null; $('#practice').hidden = true;
  refresh(); commit();
}

// ---------- Pictures ----------
function picture({ width = 2400, paper = null, overrides = {} } = {}) {
  const { w, h, dpr } = view.size, out = document.createElement('canvas');
  const limit = Math.min(4096, view.renderer.capabilities.maxTextureSize), scale = Math.min(width / w, limit / w, limit / h);
  try {
    view.resize(w, h, scale);
    view.render({ ...settings(), ...overrides }, { theme: 'light', sealed: sealed(), gizmos: false, selected: state.sel });
    out.width = canvas.width; out.height = canvas.height;
    const g = out.getContext('2d');
    if (paper) { g.fillStyle = paper; g.fillRect(0, 0, out.width, out.height); }
    g.drawImage(canvas, 0, 0); g.drawImage(view.guides, 0, 0);
  } finally { view.resize(w, h, dpr); paint(); }
  return out;
}
async function printSheet() {
  const bare = { silFill: false, silAll: false, silEach: false, silOverlap: false, overlapTint: false, grid: false, horizon: false, vanishing: false, shadows: false };
  const line = { ...bare, shading: 'none', edges: true, silAll: true };
  const shots = sealed()
    ? [['', {}], ['Cross-contours', { ...line, contours: true }], ['Silhouettes', { ...bare, edges: false, contours: false, axes: false, boxes: false, silAll: true }]]
    : [['', {}], ['Line', line, 1], ['Values', { ...bare, shading: '3', shadows: true, edges: false, contours: false, axes: false, boxes: false, curve: false }, 0], ['Silhouette', { ...bare, silFill: true }]];
  const clear = state.forms.map((f) => f.clear);
  const figures = shots.map(([name, overrides, see], i) => {
    state.forms.forEach((f, k) => { f.clear = see ?? clear[k]; });
    const fig = document.createElement('figure'), img = new Image(), cap = document.createElement('figcaption');
    img.src = picture({ width: i ? 1000 : 2200, paper: '#ffffff', overrides }).toDataURL('image/png');
    img.className = i ? '' : 'big'; cap.textContent = name;
    fig.append(img, cap);
    return fig;
  });
  state.forms.forEach((f, k) => { f.clear = clear[k]; });
  paint();
  const title = document.createElement('h2'), small = document.createElement('div');
  title.textContent = defaultName(); small.className = 'small'; small.append(...figures.slice(1));
  $('#sheet').replaceChildren(title, figures[0], small);
  await Promise.all($$('#sheet img').map((i) => i.decode()));
  window.print();
}

// ---------- Saved setups ----------
const defaultName = () => state.forms.slice(0, state.two ? 2 : 1).map((f) => SHAPES[f.type].label).join(' and ');
let saves = store.get('saves', []);
if (!Array.isArray(saves)) saves = [];
function showSaves() {
  $('#saves').replaceChildren(...saves.map((s, i) => {
    const li = document.createElement('li'), img = new Image(), open = document.createElement('button'), del = document.createElement('button');
    img.alt = ''; img.src = s.thumb;
    open.className = 'open'; open.textContent = s.name; open.onclick = () => load(s.state);
    del.textContent = 'Delete'; del.setAttribute('aria-label', 'Delete ' + s.name);
    del.onclick = () => {
      if (!confirm(`Delete the saved setup "${s.name}"?`)) return;
      saves.splice(i, 1); store.set('saves', saves); showSaves();
    };
    li.append(img, open, del);
    return li;
  }));
}
function load(data) {
  if (practice) endPractice();
  state = tidy(data); applyCamera(); refresh(); commit();
}
$('#saveForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#saveName').value.trim() || defaultName(), big = picture({ width: 400 }), thumb = document.createElement('canvas');
  thumb.width = 168; thumb.height = Math.round((168 * big.height) / big.width);
  thumb.getContext('2d').drawImage(big, 0, 0, thumb.width, thumb.height);
  readCamera();
  const next = [{ name, state: tidy(state), thumb: thumb.toDataURL('image/png') }, ...saves];
  if (!store.set('saves', next)) return toast('Could not save. Browser storage is blocked or full.');
  saves = next; $('#saveName').value = ''; showSaves(); toast(`Saved "${name}"`);
});

// ---------- Buttons and keys ----------
const ACTIONS = {
  frame: () => aim(view.camera.position.clone().sub(orbit.target)),
  lock: () => { locked = !locked; orbit.enabled = !locked; $('[data-act=lock]').setAttribute('aria-pressed', locked); },
  undo: () => travel(past, future),
  redo: () => travel(future, past),
  surprise: () => { deal('solids'); commit(); },
  drop: () => { const f = state.forms[state.sel]; f.pos[1] = round(f.pos[1] - view.bounds(state.sel).min.y); refresh(); commit(); },
  resetForm: () => { const f = state.forms[state.sel]; Object.assign(f, { size: [...SHAPES[f.type].size], rot: [0, 0, 0], clear: 0.3 }); refresh(); commit(); },
  practice: () => { $('#practice').hidden = false; nextPair(); showHistory(); },
  nextPair, endPractice, reveal,
  png: () => picture({ paper: $('#clearBg').checked ? null : '#ffffff' }).toBlob((blob) => {
    if (!blob) return toast('The picture could not be created.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'form-intersections.png'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }),
  print: printSheet,
  link: async () => {
    readCamera();
    const url = location.href.split('#')[0] + '#s=' + encode(state);
    try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { prompt('Copy this link:', url); }
  },
};
const VIEWS = { persp: look(0.45, 0.57), front: look(0, 0), side: look(0, Math.PI / 2), top: look(Math.PI / 2 - 0.001, 0) };
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.act) ACTIONS[d.act]();
  else if (d.cam) aim(VIEWS[d.cam].clone());
  else if (d.two) { state.two = !!+d.two; if (!state.two) state.sel = 0; refresh(); commit(); }
  else if (d.sel) choose(+d.sel);
  else if (d.tool) setTool(d.tool);
  else if (d.shape) { const f = state.forms[state.sel]; f.type = d.shape; f.size = [...SHAPES[d.shape].size]; refresh(); commit(); }
});
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input:not([type=checkbox]):not([type=range]), select')) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (k === 'z' || k === 'y') { e.preventDefault(); k === 'y' || e.shiftKey ? ACTIONS.redo() : ACTIONS.undo(); }
    return;
  }
  if (e.altKey) return;
  const run = { 1: () => choose(0), 2: () => choose(1), w: () => setTool('translate'), e: () => setTool('rotate'), r: () => setTool('scale'), f: ACTIONS.frame, l: ACTIONS.lock }[k];
  if (run) { e.preventDefault(); run(); }
});

// Tap a form to select it.
let down = null;
canvas.addEventListener('pointerdown', (e) => { down = gizmo.dragging ? null : [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', (e) => {
  if (!down || practice || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
  const box = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2), view.camera);
  const hits = view.forms.slice(0, state.two ? 2 : 1)
    .map((f, i) => ({ i, at: ray.intersectObject(f.surface)[0]?.distance ?? Infinity }))
    .sort((a, b) => a.at - b.at);
  if (hits[0].at < Infinity && hits[0].i !== state.sel) choose(hits[0].i);
});

const pool = store.get('pool', 'solids');
$('#pool').value = Object.hasOwn(POOLS, pool) ? pool : 'solids';
$('#limit').value = store.get('limit', '0');
if (!$('#limit').value) $('#limit').value = '0';
for (const id of ['pool', 'limit']) $('#' + id).addEventListener('change', (e) => store.set(id, e.target.value));

function fit() {
  const box = $('#stage').getBoundingClientRect();
  if (box.width && box.height) { view.resize(box.width, box.height, Math.min(devicePixelRatio, 2)); paint(); }
}
addEventListener('hashchange', () => { const s = linkedState(); if (s) load(s); });
dark.addEventListener('change', draw);
applyCamera(); refresh(); current = snapshot(); showHistory(); showSaves();
new ResizeObserver(fit).observe($('#stage'));
