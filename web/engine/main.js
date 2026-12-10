// TriGame Ascendant browser runtime: unified perspectives over ONE
// persistent Sanctum world. Switching mode changes only the camera /
// controller — entities, agents, particles and ship state are never reset.

import { Renderer } from './renderer.js';
import { buildSanctumWorld, updateSanctum, SANCTUM_GRID, worldToCell } from './world.js';
import { castRayDDA, isBlocked } from './nav.js';
import { createSlice } from './slice.js';
import {
  clamp, lerp, mPerspective, mOrtho, mLookAt, mMultiply, mTransformPoint,
  qAxisAngle, qMul, qNormalize, qRotateVec, add, sub, scale, normalize, length,
} from './math.js';

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('gl');
const raycastCanvas = document.getElementById('raycast');
const statsEl = document.getElementById('stats');
const helpEl = document.getElementById('help');
const shipHud = document.getElementById('shiphud');
const targetBox = document.getElementById('target-box');

let renderer;
try {
  renderer = new Renderer(canvas);
} catch (err) {
  document.getElementById('fallback').style.display = 'grid';
  statsEl.textContent = String(err.message || err);
  throw err;
}

const sim = buildSanctumWorld();
const world = sim.world;
let slice = null;

// Pre-advance for deterministic screenshots / verification (?simTime=4).
const preAdvance = parseFloat(params.get('simTime') || '0');
if (preAdvance > 0) {
  for (let t = 0; t < preAdvance; t += 1 / 60) updateSanctum(sim, 1 / 60);
}

// --- Quality profiles + adaptive resolution ---
const PROFILES = {
  low:       { scale: 0.65, dprCap: 1.0,  shadowSize: 512,  bloom: false, exposure: 1.05, msaaSamples: 2, shadowRadius: 1.2, grainStrength: 0, maxTextureDimension: 512, textureBudgetBytes: 32 * 1024 * 1024 },
  balanced:  { scale: 0.85, dprCap: 1.25, shadowSize: 1024, bloom: true,  exposure: 1.10, msaaSamples: 4, shadowRadius: 1.6, grainStrength: 0.010, maxTextureDimension: 1024, textureBudgetBytes: 128 * 1024 * 1024 },
  high:      { scale: 1.0,  dprCap: 1.5,  shadowSize: 2048, bloom: true,  exposure: 1.12, msaaSamples: 4, shadowRadius: 1.9, grainStrength: 0.012, maxTextureDimension: 2048, textureBudgetBytes: 256 * 1024 * 1024 },
  cinematic: { scale: 1.15, dprCap: 2.0,  shadowSize: 2048, bloom: true,  exposure: 1.05, msaaSamples: 4, shadowRadius: 2.2, grainStrength: 0.014, maxTextureDimension: 4096, textureBudgetBytes: 512 * 1024 * 1024 },
};
const options = {
  profile: PROFILES[params.get('profile')] ? params.get('profile') : 'balanced',
  outlines: params.get('outlines') !== '0',
  shadows: params.get('shadows') !== '0',
  bloom: params.get('bloom') !== '0',
  adaptive: params.get('adaptive') !== '0',
  paused: params.get('paused') === '1',
};
let adaptiveFactor = 1;

const profileSelect = document.getElementById('profile');
profileSelect.value = options.profile;
const checkboxes = {
  outlines: document.getElementById('opt-outlines'),
  shadows: document.getElementById('opt-shadows'),
  bloom: document.getElementById('opt-bloom'),
  adaptive: document.getElementById('opt-adaptive'),
};
function syncControls() {
  profileSelect.value = options.profile;
  for (const [key, el] of Object.entries(checkboxes)) el.checked = options[key];
  document.getElementById('btn-pause').textContent = options.paused ? 'Resume sim' : 'Pause sim';
}
profileSelect.addEventListener('change', () => {
  options.profile = profileSelect.value;
  options.bloom = PROFILES[options.profile].bloom;
  adaptiveFactor = 1;
  syncControls();
});
for (const [key, el] of Object.entries(checkboxes)) {
  el.addEventListener('change', () => { options[key] = el.checked; });
}
document.getElementById('btn-pause').addEventListener('click', () => {
  options.paused = !options.paused; syncControls();
});

// --- Unified input manager ---
const input = { keys: new Set(), dragDX: 0, dragDY: 0, dragging: false, wheel: 0,
  pointerX: -1, pointerY: -1 };
addEventListener('keydown', (e) => {
  if (e.code === 'Space') e.preventDefault();
  input.keys.add(e.code);
  const modes = ['orbit', 'fp', 'tp', 'iso', 'ship', 'cinematic', 'raycast'];
  const digit = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7'].indexOf(e.code);
  if (digit >= 0) setMode(modes[digit]);
  if (!e.repeat && slice) {
    if (e.code === 'KeyE' && mode !== 'orbit') slice.interact();
    if (e.code === 'KeyF' && (mode === 'fp' || mode === 'tp')) slice.attack();
    if (e.code === 'KeyB') slice.build();
    if (e.code === 'KeyH') slice.useTonic();
    if (e.code === 'KeyV') {
      document.getElementById('opt-dev').checked = slice.toggleDev();
    }
  }
});
addEventListener('keyup', (e) => input.keys.delete(e.code));
for (const el of [canvas, raycastCanvas]) {
  el.addEventListener('pointerdown', (e) => {
    input.dragging = true; el.setPointerCapture(e.pointerId);
    input.downX = e.clientX; input.downY = e.clientY;
    input.pointerX = e.clientX; input.pointerY = e.clientY;
  });
  el.addEventListener('pointermove', (e) => {
    input.pointerX = e.clientX; input.pointerY = e.clientY;
    if (input.dragging) {
      input.dragDX += e.movementX || 0;
      input.dragDY += e.movementY || 0;
    }
  });
  el.addEventListener('pointerup', (e) => {
    input.dragging = false;
    if (mode === 'iso' && slice &&
        Math.hypot(e.clientX - (input.downX || 0), e.clientY - (input.downY || 0)) < 6) {
      const cam = cameraFor(canvas.clientWidth / canvas.clientHeight);
      const picked = isoPointerWorld(cam);
      if (picked) slice.orderSquadAt(picked, e.shiftKey);
    }
  });
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    input.wheel += Math.sign(e.deltaY);
  }, { passive: false });
}
const key = (...codes) => codes.some((c) => input.keys.has(c));

// --- Persistent controller state (survives mode switches) ---
const orbit = { target: [0, 3.0, 0], yaw: 0.38, pitch: 0.27, dist: 21 };
const fp = { pos: [0, 2.1, 10.5], yaw: 0, pitch: -0.06 };
const iso = { center: [0, 0, 0], halfHeight: 13 };
const shipState = {
  pos: [...sim.ship.position], quat: [0, 0, 0, 1],
  vel: [0, 0, 0], angVel: [0, 0, 0], // body-frame angular velocity
  energy: 100, shield: 100, hull: 100,
};
let cinematicT = 0;
let mode = 'orbit';

const HELP = {
  orbit: '<b>Orbit / free-flight.</b> Drag to orbit, wheel to zoom, ' +
    '<b>WASD/QE</b> pan the focus. Keys <b>1–7</b> switch perspective — ' +
    'the world never resets.',
  fp: '<b>First-person.</b> Drag to look, <b>WASD</b> move, <b>Shift</b> sprint, ' +
    '<b>E</b> interact, <b>F</b> fire. Hall walls and the closed door block movement.',
  tp: '<b>Third-person.</b> Drag to look, <b>WASD</b> move, <b>E</b> interact, ' +
    '<b>F</b> fire, <b>B</b> build at settlement, <b>H</b> tonic, <b>V</b> developer mode.',
  iso: '<b>Isometric tactical.</b> Drag to pan, wheel to zoom, <b>click</b> orders ' +
    'the squad to move, <b>Shift+click</b> attack order. Pointer shows world position.',
  ship: '<b>Spacecraft 6DOF.</b> <b>W/S</b> thrust, <b>A/D</b> strafe, ' +
    '<b>R/F</b> rise/sink, <b>Q/E</b> roll, drag to pitch/yaw. ' +
    'Momentum persists; radar forward is up.',
  cinematic: '<b>Cinematic.</b> Scripted camera path through the Sanctum. ' +
    'The simulation keeps running underneath.',
  raycast: '<b>Raycast 2.5D diagnostic.</b> DDA grid raycaster over the hall ' +
    'plan (all quadrants). <b>WASD</b> move, drag to turn.',
};

function setMode(next) {
  mode = next;
  document.querySelectorAll('#modes button').forEach((b) =>
    b.classList.toggle('active', b.dataset.mode === mode));
  helpEl.innerHTML = HELP[mode];
  shipHud.style.display = mode === 'ship' ? 'flex' : 'none';
  raycastCanvas.style.display = mode === 'raycast' ? 'block' : 'none';
  if (mode !== 'ship') targetBox.style.display = 'none';
  if (mode === 'raycast') {
    // Raycast diagnostic lives inside the hall grid plan.
    const cell = worldToCell(fp.pos[0], fp.pos[2]);
    const inside = cell[0] > 0 && cell[1] > 0 &&
      cell[0] < SANCTUM_GRID[0].length - 1 && cell[1] < SANCTUM_GRID.length - 1 &&
      !isBlocked(SANCTUM_GRID, cell[0], cell[1]);
    if (!inside) { fp.pos = [0, 2.1, 3.6]; fp.yaw = 0; fp.pitch = 0; }
  }
}
document.querySelectorAll('#modes button').forEach((b) =>
  b.addEventListener('click', () => setMode(b.dataset.mode)));
document.getElementById('btn-reset-view').addEventListener('click', () => {
  if (mode === 'orbit') Object.assign(orbit, { target: [0, 3.0, 0], yaw: 0.38, pitch: 0.27, dist: 21 });
  if (mode === 'fp' || mode === 'tp' || mode === 'raycast') Object.assign(fp, { pos: [0, 2.1, 10.5], yaw: 0, pitch: -0.06 });
  if (mode === 'iso') Object.assign(iso, { center: [0, 0, 0], halfHeight: 13 });
  if (mode === 'ship') {
    shipState.pos = [15.5, 1.7, 6.5]; shipState.quat = [0, 0, 0, 1];
    shipState.vel = [0, 0, 0]; shipState.angVel = [0, 0, 0];
  }
  if (mode === 'cinematic') cinematicT = 0;
});
syncControls();
setMode(['orbit', 'fp', 'tp', 'iso', 'ship', 'cinematic', 'raycast'].includes(params.get('mode'))
  ? params.get('mode') : 'orbit');

// --- Wave 4 vertical slice ---
slice = createSlice({
  world, sim, fp, shipState, setMode, getMode: () => mode,
  els: {
    quest: document.getElementById('quest'),
    playerhud: document.getElementById('playerhud'),
    dialogue: document.getElementById('dialogue'),
    prompt: document.getElementById('prompt'),
    dev: document.getElementById('dev'),
  },
});
document.getElementById('opt-dev').addEventListener('change', (e) => {
  if (e.target.checked !== slice.devMode) slice.toggleDev();
});
document.getElementById('opt-combat').addEventListener('change', (e) =>
  slice.setSystem('combat', e.target.checked));
document.getElementById('opt-economy').addEventListener('change', (e) =>
  slice.setSystem('economy', e.target.checked));
document.getElementById('btn-save-game').addEventListener('click', () => slice.save());
document.getElementById('btn-load-game').addEventListener('click', () => slice.load());
if (params.get('scene')) slice.preset(params.get('scene'));
if (params.get('dev') === '1') {
  document.getElementById('opt-dev').checked = slice.toggleDev();
}

const CINEMATIC_KEYS = [
  { pos: [16, 7, 18], target: [0, 3.4, 0] },
  { pos: [7.5, 2.2, 9], target: [0, 3.6, 0] },
  { pos: [-5.5, 1.8, 4.5], target: [0, 3.8, 0] },
  { pos: [-11, 5.5, -3], target: [0, 3.2, 0] },
  { pos: [-4, 9.5, -13], target: [2, 2.5, 2] },
  { pos: [13, 4.5, -9], target: [0, 3.4, 0] },
];
const smoothstep = (t) => t * t * (3 - 2 * t);

function updateControllers(dt) {
  const dragX = input.dragDX, dragY = input.dragDY;
  input.dragDX = 0; input.dragDY = 0;
  const wheel = input.wheel; input.wheel = 0;

  if (mode === 'orbit') {
    orbit.yaw -= dragX * 0.005;
    orbit.pitch = clamp(orbit.pitch + dragY * 0.005, -0.15, 1.35);
    orbit.dist = clamp(orbit.dist * (1 + wheel * 0.09), 5, 70);
    const speed = 9 * dt;
    const fwd = [-Math.sin(orbit.yaw), 0, -Math.cos(orbit.yaw)];
    const right = [Math.cos(orbit.yaw), 0, -Math.sin(orbit.yaw)];
    if (key('KeyW')) orbit.target = add(orbit.target, scale(fwd, speed));
    if (key('KeyS')) orbit.target = add(orbit.target, scale(fwd, -speed));
    if (key('KeyD')) orbit.target = add(orbit.target, scale(right, speed));
    if (key('KeyA')) orbit.target = add(orbit.target, scale(right, -speed));
    if (key('KeyE')) orbit.target[1] += speed;
    if (key('KeyQ')) orbit.target[1] -= speed;
  } else if (mode === 'fp' || mode === 'tp' || mode === 'raycast') {
    fp.yaw -= dragX * 0.0042;
    fp.pitch = clamp(fp.pitch - dragY * 0.0042, -1.25, 1.25);
    const speed = (key('ShiftLeft', 'ShiftRight') ? 8.5 : 4.2) * dt;
    const fwd = [-Math.sin(fp.yaw), 0, -Math.cos(fp.yaw)];
    const right = [Math.cos(fp.yaw), 0, -Math.sin(fp.yaw)];
    let move = [0, 0, 0];
    if (key('KeyW')) move = add(move, scale(fwd, speed));
    if (key('KeyS')) move = add(move, scale(fwd, -speed));
    if (key('KeyD')) move = add(move, scale(right, speed));
    if (key('KeyA')) move = add(move, scale(right, -speed));
    // Axis-separated grid collision inside the hall plan.
    for (const axis of [0, 2]) {
      const next = [...fp.pos];
      next[axis] += move[axis];
      const cell = worldToCell(next[0], next[2]);
      const inGrid = cell[0] >= 0 && cell[1] >= 0 &&
        cell[0] < SANCTUM_GRID[0].length && cell[1] < SANCTUM_GRID.length;
      const blocked = inGrid && isBlocked(SANCTUM_GRID, cell[0], cell[1]);
      if (!blocked && !(slice && slice.doorBlocksAt(next))) fp.pos = next;
    }
    fp.pos[0] = clamp(fp.pos[0], -26, 26);
    fp.pos[2] = clamp(fp.pos[2], -26, 26);
    fp.pos[1] = 2.1;
  } else if (mode === 'iso') {
    iso.halfHeight = clamp(iso.halfHeight * (1 + wheel * 0.08), 4, 30);
    const panScale = iso.halfHeight * 0.0016;
    // Screen-right on the ground is (+x,-z)/sqrt2; screen-up is (-x,-z)/sqrt2.
    const right = [0.7071, 0, -0.7071], upGround = [-0.7071, 0, -0.7071];
    iso.center = add(iso.center, scale(right, -dragX * panScale * 2));
    iso.center = add(iso.center, scale(upGround, dragY * panScale * 2));
  } else if (mode === 'ship') {
    updateShip(dt, dragX, dragY);
  } else if (mode === 'cinematic') {
    cinematicT += dt;
  }
  // Ship entity always reflects ship state, in every perspective.
  sim.ship.position = [...shipState.pos];
  sim.ship.quaternion = [...shipState.quat];
}

function updateShip(dt, dragX, dragY) {
  const s = shipState;
  // Angular: drag + roll keys feed body-frame angular velocity (momentum).
  s.angVel[1] -= dragX * 0.00045;
  s.angVel[0] -= dragY * 0.00045;
  if (key('KeyQ')) s.angVel[2] += 1.7 * dt;
  if (key('KeyE')) s.angVel[2] -= 1.7 * dt;
  const angDamp = Math.exp(-1.15 * dt);
  s.angVel = s.angVel.map((v) => clamp(v * angDamp, -1.6, 1.6));
  const angSpeed = length(s.angVel);
  if (angSpeed > 1e-5) {
    const dq = qAxisAngle(scale(s.angVel, 1 / angSpeed), angSpeed * dt);
    s.quat = qNormalize(qMul(s.quat, dq));
  }
  // Linear thrust in ship frame; energy gates thrust.
  const thrust = [0, 0, 0];
  if (key('KeyW')) thrust[2] -= 1;
  if (key('KeyS')) thrust[2] += 1;
  if (key('KeyA')) thrust[0] -= 1;
  if (key('KeyD')) thrust[0] += 1;
  if (key('KeyR')) thrust[1] += 1;
  if (key('KeyF')) thrust[1] -= 1;
  const thrusting = length(thrust) > 0 && s.energy > 0.5;
  if (thrusting) {
    const accel = qRotateVec(s.quat, scale(normalize(thrust), 11));
    s.vel = add(s.vel, scale(accel, dt));
    s.energy = Math.max(0, s.energy - 9 * dt);
  } else {
    s.energy = Math.min(100, s.energy + 6.5 * dt);
  }
  s.vel = scale(s.vel, Math.exp(-0.22 * dt)); // gentle drag, momentum persists
  s.pos = add(s.pos, scale(s.vel, dt));
  if (s.pos[1] < 1.25) { // ground contact: shield absorbs, hull takes overflow
    const impact = Math.abs(s.vel[1]);
    if (impact > 2.2) {
      const damage = (impact - 2.2) * 4;
      const absorbed = Math.min(s.shield, damage);
      s.shield -= absorbed;
      s.hull = Math.max(0, s.hull - (damage - absorbed) * 1.2);
    }
    s.pos[1] = 1.25;
    s.vel[1] = Math.abs(s.vel[1]) * 0.25;
  }
  s.pos[0] = clamp(s.pos[0], -55, 55);
  s.pos[2] = clamp(s.pos[2], -55, 55);
  s.pos[1] = Math.min(s.pos[1], 45);
  s.shield = Math.min(100, s.shield + 3.2 * dt);
}

function cameraFor(aspect) {
  const persp = (fov = 1.02) => mPerspective(fov, aspect, 0.1, 260);
  if (mode === 'orbit' || mode === 'raycast') {
    const eye = [
      orbit.target[0] + Math.sin(orbit.yaw) * Math.cos(orbit.pitch) * orbit.dist,
      orbit.target[1] + Math.sin(orbit.pitch) * orbit.dist,
      orbit.target[2] + Math.cos(orbit.yaw) * Math.cos(orbit.pitch) * orbit.dist,
    ];
    return { pos: eye, view: mLookAt(eye, orbit.target, [0, 1, 0]), proj: persp() };
  }
  if (mode === 'fp') {
    const dir = qRotateVec(
      qMul(qAxisAngle([0, 1, 0], fp.yaw), qAxisAngle([1, 0, 0], fp.pitch)), [0, 0, -1]);
    const target = add(fp.pos, dir);
    return { pos: [...fp.pos], view: mLookAt(fp.pos, target, [0, 1, 0]), proj: persp(1.12) };
  }
  if (mode === 'tp') {
    const back = [Math.sin(fp.yaw) * Math.cos(fp.pitch), -Math.sin(fp.pitch) + 0.42,
      Math.cos(fp.yaw) * Math.cos(fp.pitch)];
    const eye = add([fp.pos[0], 1.6, fp.pos[2]], scale(back, 6.4));
    const target = [fp.pos[0], 1.7, fp.pos[2]];
    return { pos: eye, view: mLookAt(eye, target, [0, 1, 0]), proj: persp(1.05) };
  }
  if (mode === 'iso') {
    // 45° yaw, 30° pitch => exact 2:1 isometric diamond.
    const dir = [Math.sin(Math.PI / 4) * Math.cos(Math.PI / 6),
      Math.sin(Math.PI / 6), Math.cos(Math.PI / 4) * Math.cos(Math.PI / 6)];
    const eye = add(iso.center, scale(dir, 70));
    const halfH = iso.halfHeight, halfW = halfH * aspect;
    return { pos: eye, view: mLookAt(eye, iso.center, [0, 1, 0]),
      proj: mOrtho(-halfW, halfW, -halfH, halfH, 1, 180),
      ortho: { halfW, halfH, eye, forward: scale(dir, -1) } };
  }
  if (mode === 'ship') {
    const back = qRotateVec(shipState.quat, [0, 2.1, 7.6]);
    const eye = add(shipState.pos, back);
    const ahead = add(shipState.pos, qRotateVec(shipState.quat, [0, 0.7, -9]));
    const up = qRotateVec(shipState.quat, [0, 1, 0]);
    return { pos: eye, view: mLookAt(eye, ahead, up), proj: persp(1.08) };
  }
  // Cinematic scripted path (looping, smoothstep between keyframes).
  const segment = 4.5;
  const total = segment * CINEMATIC_KEYS.length;
  const t = cinematicT % total;
  const i = Math.floor(t / segment);
  const a = CINEMATIC_KEYS[i], b = CINEMATIC_KEYS[(i + 1) % CINEMATIC_KEYS.length];
  const f = smoothstep((t - i * segment) / segment);
  const eye = a.pos.map((v, j) => lerp(v, b.pos[j], f));
  const target = a.target.map((v, j) => lerp(v, b.target[j], f));
  return { pos: eye, view: mLookAt(eye, target, [0, 1, 0]), proj: persp(0.94) };
}

function isoPointerWorld(camera) {
  if (!camera.ortho) return null;
  const rect = canvas.getBoundingClientRect();
  const ndcX = ((input.pointerX - rect.left) / rect.width) * 2 - 1;
  const ndcY = 1 - ((input.pointerY - rect.top) / rect.height) * 2;
  const { halfW, halfH, eye, forward } = camera.ortho;
  const right = normalize([forward[2] * -1, 0, forward[0]]); // approx ground-right
  const camRight = normalize([0.7071, 0, -0.7071]);
  const camUp = normalize([
    camRight[1] * forward[2] - camRight[2] * forward[1],
    camRight[2] * forward[0] - camRight[0] * forward[2],
    camRight[0] * forward[1] - camRight[1] * forward[0],
  ]);
  void right;
  const origin = add(add(eye, scale(camRight, ndcX * halfW)), scale(camUp, ndcY * halfH));
  if (Math.abs(forward[1]) < 1e-6) return null;
  const t = -origin[1] / forward[1];
  return add(origin, scale(forward, t));
}

// --- Ship HUD: bars, radar (forward = up), targeting bracket ---
const radarCtx = document.getElementById('radar').getContext('2d');
function updateShipHud(camera) {
  const s = shipState;
  const setBar = (id, value) => {
    document.getElementById(id).style.width = `${clamp(value, 0, 100)}%`;
    document.getElementById(id + '-v').textContent = `${Math.round(value)}`;
  };
  setBar('ship-energy', s.energy);
  setBar('ship-shield', s.shield);
  setBar('ship-hull', s.hull);
  document.getElementById('ship-speed').textContent =
    `speed ${length(s.vel).toFixed(1)} m/s · alt ${s.pos[1].toFixed(1)} m`;

  const ctx = radarCtx, cx = 59, cy = 59, range = 46;
  ctx.clearRect(0, 0, 118, 118);
  ctx.strokeStyle = 'rgba(87,200,220,0.5)';
  for (const r of [18, 36, 54]) {
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(cx, 4); ctx.lineTo(cx, 114);
  ctx.moveTo(4, cy); ctx.lineTo(114, cy); ctx.stroke();
  const invQuat = [-s.quat[0], -s.quat[1], -s.quat[2], s.quat[3]];
  const blip = (worldPos, color, size = 3) => {
    const rel = qRotateVec(invQuat, sub(worldPos, s.pos));
    const x = cx + clamp(rel[0] / range, -1, 1) * 54;
    const y = cy + clamp(rel[2] / range, -1, 1) * 54; // forward (-Z) plots up
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, size, 0, Math.PI * 2); ctx.fill();
  };
  blip([0, 3.6, 0], '#e3b341', 4);
  for (const agent of sim.agents) blip(agent.entity.position, '#57c8dc');
  blip([-18.5, 2, 3], '#8b6fd8');
  blip([-10.5, 6, -6.5], '#a79fc0', 2.5);
  blip([10.5, 6, -6.5], '#a79fc0', 2.5);
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 6); ctx.lineTo(cx - 4, cy + 5); ctx.lineTo(cx + 4, cy + 5);
  ctx.closePath(); ctx.fill();

  // Nearest target + screen bracket (correct -Z-forward projection).
  const candidates = [
    { name: 'Energy core', pos: [0, 3.6, 0] },
    ...sim.agents.map((a, i) => ({ name: `Agent ${i + 1}`, pos: a.entity.position })),
    { name: 'Settlement', pos: [-18.5, 2, 3] },
  ];
  let best = null;
  for (const c of candidates) {
    const d = length(sub(c.pos, s.pos));
    if (!best || d < best.d) best = { ...c, d };
  }
  document.getElementById('ship-target').textContent =
    `Target: ${best.name} · ${best.d.toFixed(1)} m`;
  const vp = mMultiply(camera.proj, camera.view);
  const ndc = mTransformPoint(vp, best.pos);
  if (ndc[2] > -1 && ndc[2] < 1 && Math.abs(ndc[0]) < 1 && Math.abs(ndc[1]) < 1) {
    targetBox.style.display = 'block';
    targetBox.style.left = `${(ndc[0] * 0.5 + 0.5) * innerWidth}px`;
    targetBox.style.top = `${(0.5 - ndc[1] * 0.5) * innerHeight}px`;
  } else {
    targetBox.style.display = 'none';
  }
}

// --- Raycast 2.5D diagnostic (correct DDA, all quadrants) ---
function drawRaycast() {
  const ctx = raycastCanvas.getContext('2d');
  const w = raycastCanvas.width = raycastCanvas.clientWidth;
  const h = raycastCanvas.height = raycastCanvas.clientHeight;
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#171331'); grad.addColorStop(0.5, '#241d47');
  grad.addColorStop(0.51, '#171226'); grad.addColorStop(1, '#0d0a18');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  const origin = [fp.pos[0] / 1.1 + 7.5, fp.pos[2] / 1.1 + 4.5];
  const fov = 1.1, columns = Math.min(320, Math.floor(w / 3));
  const colW = w / columns;
  for (let i = 0; i < columns; i++) {
    const angle = fp.yaw + (i / columns - 0.5) * fov;
    const dir = [-Math.sin(angle), -Math.cos(angle)];
    const hit = castRayDDA(SANCTUM_GRID, origin, dir, 40);
    if (!hit.hit) continue;
    const perp = hit.distance * Math.cos(angle - fp.yaw);
    const wallH = Math.min(h * 2.2, h / Math.max(0.08, perp));
    let shade = clamp(1.15 - perp * 0.09, 0.18, 1) * (hit.side === 1 ? 0.72 : 1);
    // Panel seams from the fractional hit position along the wall face.
    const hitX = origin[0] + dir[0] * hit.distance;
    const hitY = origin[1] + dir[1] * hit.distance;
    const frac = hit.side === 0 ? hitY - Math.floor(hitY) : hitX - Math.floor(hitX);
    if (frac < 0.06 || frac > 0.94) shade *= 0.55;
    else if (Math.abs(frac - 0.5) < 0.03) shade *= 1.18;
    const r = Math.round(118 * shade), g = Math.round(104 * shade), b = Math.round(150 * shade);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(i * colW, (h - wallH) / 2, colW + 1, wallH);
    ctx.fillStyle = `rgba(227,179,65,${0.5 * shade})`;
    ctx.fillRect(i * colW, (h - wallH) / 2, colW + 1, 2);
  }
  // Minimap with player heading.
  const cell = 11, mx = 14, my = 118;
  SANCTUM_GRID.forEach((row, y) => {
    [...row].forEach((c, x) => {
      ctx.fillStyle = c === '#' ? '#453d75' : 'rgba(36,31,66,0.85)';
      ctx.fillRect(mx + x * cell, my + y * cell, cell - 1, cell - 1);
    });
  });
  ctx.fillStyle = '#e3b341';
  ctx.beginPath();
  ctx.arc(mx + origin[0] * cell, my + origin[1] * cell, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#e3b341';
  ctx.beginPath();
  ctx.moveTo(mx + origin[0] * cell, my + origin[1] * cell);
  ctx.lineTo(mx + (origin[0] - Math.sin(fp.yaw) * 1.6) * cell,
    my + (origin[1] - Math.cos(fp.yaw) * 1.6) * cell);
  ctx.stroke();
}

// --- Main loop ---
let lastTime = performance.now();
let frameMsEma = 16.7, statsTimer = 1, adaptTimer = 0;
let lastStats = null;
const frameTimes = [];

const frameBudget = parseInt(params.get('frames') || '0', 10);
let framesRendered = 0;
function frame(now) {
  // ?frames=N stops after N frames (deterministic headless verification).
  if (!frameBudget || framesRendered < frameBudget) requestAnimationFrame(frame);
  framesRendered++;
  const dtMs = now - lastTime;
  lastTime = now;
  const dt = clamp(dtMs / 1000, 0, 0.05);
  if (dtMs > 0 && dtMs < 2000) frameMsEma = frameMsEma * 0.9 + dtMs * 0.1;
  frameTimes.push(dtMs);
  if (frameTimes.length > 240) frameTimes.shift();

  if (!options.paused) { updateSanctum(sim, dt); if (slice) slice.update(dt); }
  updateControllers(dt);

  // Adaptive resolution: trade pixels for frame time, never sim correctness.
  adaptTimer += dt;
  if (options.adaptive && adaptTimer > 0.6) {
    adaptTimer = 0;
    if (frameMsEma > 19 && adaptiveFactor > 0.55) adaptiveFactor = Math.max(0.55, adaptiveFactor - 0.12);
    else if (frameMsEma < 12.5 && adaptiveFactor < 1) adaptiveFactor = Math.min(1, adaptiveFactor + 0.08);
  }

  const profile = PROFILES[options.profile];
  const scaleFactor = profile.scale * adaptiveFactor *
    Math.min(devicePixelRatio || 1, profile.dprCap);
  const width = Math.max(160, Math.floor(canvas.clientWidth * scaleFactor));
  const height = Math.max(120, Math.floor(canvas.clientHeight * scaleFactor));
  renderer.resize(width, height);

  const drawables = world.updateTransforms();
  const camera = cameraFor(width / height);
  lastStats = renderer.render(drawables, camera, {
    time: sim.time,
    // Low warm key light for long cinematic shadows; cool fill opposite.
    lightDir: [0.55, 0.62, 0.38],
    fillDir: [-0.55, 0.38, -0.38],
    fillColor: [0.30, 0.38, 0.64],
    skyColor: [0.38, 0.44, 0.68],
    groundColor: [0.22, 0.17, 0.26],
    skyZenith: [0.035, 0.05, 0.17],
    skyHorizon: [0.56, 0.33, 0.43],
    fogColor: [0.27, 0.23, 0.39],
    fogDensity: 0.0092,
    shadows: options.shadows,
    shadowSize: profile.shadowSize,
    shadowExtent: 27,
    shadowRadius: profile.shadowRadius,
    shadowFocus: [0, 2, 0],
    outlines: options.outlines,
    bloom: options.bloom,
    bloomStrength: 0.48,
    bloomThreshold: 0.74,
    msaaSamples: profile.msaaSamples,
    grainStrength: profile.grainStrength,
    maxTextureDimension: profile.maxTextureDimension,
    textureBudgetBytes: profile.textureBudgetBytes,
    saturation: 1.15,
    contrast: 1.045,
    pointLights: [
      { position: [0, 3.6, 0], color: [1.0, 0.55, 0.18], radius: 13, intensity: 1.7 },
      { position: [0, 2.3, 7.6], color: [1.0, 0.50, 0.20], radius: 10, intensity: 0.55 },
    ],
    exposure: profile.exposure,
    particles: sim.particles,
    debugShadow: params.get('debugShadow') === '1',
  });

  if (mode === 'ship') updateShipHud(camera);
  if (mode === 'raycast') drawRaycast();

  statsTimer += dt;
  if (statsTimer > 0.25) {
    statsTimer = 0;
    const fps = 1000 / Math.max(0.01, frameMsEma);
    let extra = '';
    if (mode === 'iso') {
      const picked = input.pointerX >= 0 ? isoPointerWorld(camera) : null;
      if (picked) extra = `<br>pointer world <b>x ${picked[0].toFixed(1)}, z ${picked[2].toFixed(1)}</b>`;
    }
    statsEl.innerHTML =
      `<b>${mode}</b> · ${fps.toFixed(0)} fps · ${frameMsEma.toFixed(1)} ms/frame<br>` +
      `draw calls <b>${lastStats.drawCalls}</b> · triangles <b>${lastStats.triangles.toLocaleString()}</b><br>` +
      `entities drawn <b>${lastStats.drawn}</b> · frustum-culled <b>${lastStats.culled}</b>` +
      ` · instanced <b>${lastStats.instances}</b><br>` +
      `textures <b>${lastStats.textureCount}</b> · GPU est. ` +
      `<b>${(lastStats.textureBytes / 1048576).toFixed(1)} MiB</b>` +
      `${lastStats.texturesPending ? ` · ${lastStats.texturesPending} loading` : ''}<br>` +
      `render ${width}×${height} · ${options.profile}` +
      `${options.adaptive ? ` · adaptive ×${adaptiveFactor.toFixed(2)}` : ''}` +
      ` · sim t=${sim.time.toFixed(1)}s${extra}`;
  }
}
requestAnimationFrame(frame);

// Verification hook (headless checks read this; not a user control).
window.__trigame = {
  get mode() { return mode; },
  setMode,
  get stats() { return lastStats; },
  get frameMsEma() { return frameMsEma; },
  get frameTimes() { return [...frameTimes]; },
  get simTime() { return sim.time; },
  get entityCount() { return world.entities.size; },
  shipState, sim, renderer, slice, fp,
};
