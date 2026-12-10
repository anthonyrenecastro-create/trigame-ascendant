// Ascendant Studio core logic — DOM-free so Node tests cover it directly.
// Picking math, undo/redo, snapping, project serialization + validation,
// prefabs, hierarchy operations, trigger evaluation, gait posing, console
// parsing. The Studio UI (studio.js) is a thin shell over this module and
// the Wave 2 renderer/world — there is no second engine.

import {
  clamp, add, sub, scale, normalize, length, qAxisAngle, qMul, qNormalize,
  mFromTRS, mTransformPoint,
} from './math.js';
import * as geo from './geometry.js';
import { World, material, serializeMaterial, ALPHA_MODES } from './scene.js';
import { TEXTURE_SLOTS, validateTextureRef, serializeTextureRef }
  from './textures.js';
import {
  buildCharacter, characterRigPreset, buildSkinnedCharacterGeometry,
  attachCharacterController, getCharacterController, walkPose, runPose,
  idlePose, blendPoses, applyFootPlacement, JOINT_NAMES, jointEntityName,
} from './characters.js';

export const PROJECT_SCHEMA = 'trigame-ascendant-project';
export const PROJECT_VERSION = 1;
export const GEOMETRY_KINDS = ['box', 'sphere', 'cylinder', 'cone', 'octahedron',
  'torus', 'prism', 'terrain', 'tower',
  // Wave 1 (v0.3) detailed architecture / environment generators. They are
  // serializable geometry kinds; exposing them as Studio prefabs is a
  // later-wave interface decision, not a data-model change.
  'beveled-box', 'column', 'arch-frame', 'buttress', 'panel', 'dais',
  'roof', 'crystal-cluster', 'canopy', 'rock', 'mountain-ring', 'banner',
  'obelisk',
  // Wave 3 (v0.3) generated skinned character mesh (bind pose; live skin
  // matrices are runtime state, not project data).
  'skinned-character'];

// ---------------------------------------------------------------- history
/** Command stack. A command is { label, undo(), redo() }; execute() runs
 *  redo() (the forward action) and records it. */
export class History {
  constructor(limit = 100) { this.limit = limit; this.undoStack = []; this.redoStack = []; }
  execute(command) {
    command.redo();
    this.undoStack.push(command);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
    return command.label;
  }
  /** Record a command whose forward action already happened (e.g. a drag). */
  record(command) {
    this.undoStack.push(command);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
    return command.label;
  }
  undo() {
    const command = this.undoStack.pop();
    if (!command) return null;
    command.undo();
    this.redoStack.push(command);
    return command.label;
  }
  redo() {
    const command = this.redoStack.pop();
    if (!command) return null;
    command.redo();
    this.undoStack.push(command);
    return command.label;
  }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  clear() { this.undoStack.length = 0; this.redoStack.length = 0; }
}

// ---------------------------------------------------------------- snapping
export function snapValue(value, size, enabled = true) {
  if (!enabled || !(size > 0)) return value;
  return Math.round(value / size) * size;
}
export const snapVec = (vec, size, enabled = true) =>
  vec.map((v) => snapValue(v, size, enabled));

// ---------------------------------------------------------------- matrices
/** General 4x4 inverse (column-major), null when singular. */
export function mInvert(m) {
  const a = m;
  const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4];
  const b02 = a[0] * a[7] - a[3] * a[4], b03 = a[1] * a[6] - a[2] * a[5];
  const b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
  const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12];
  const b08 = a[8] * a[15] - a[11] * a[12], b09 = a[9] * a[14] - a[10] * a[13];
  const b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1 / det;
  const o = new Float32Array(16);
  o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * det;
  o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * det;
  o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * det;
  o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * det;
  o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * det;
  o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * det;
  o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * det;
  o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * det;
  o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * det;
  o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * det;
  o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * det;
  o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * det;
  o[12] = (a[5] * b07 - a[6] * b06 - a[4] * b09) * det;
  o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * det;
  o[14] = (a[13] * b01 - a[14] * b00 - a[12] * b03) * det;
  o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * det;
  return o;
}

// ---------------------------------------------------------------- euler
const DEG = 180 / Math.PI, RAD = Math.PI / 180;
/** Quaternion -> [yaw, pitch, roll] degrees (YXZ, matching qFromEulerYXZ). */
export function qToEulerDeg(q) {
  const [x, y, z, w] = qNormalize(q);
  const m = mFromTRS([0, 0, 0], [x, y, z, w], [1, 1, 1]);
  // Column-major rotation: m[col*4+row].
  // R = Ry(yaw) Rx(pitch) Rz(roll); column-major m[col*4+row].
  const pitch = Math.asin(clamp(-m[9], -1, 1)); // -R[1][2] = sin(pitch)
  let yaw, roll;
  if (Math.abs(Math.cos(pitch)) > 1e-6) {
    yaw = Math.atan2(m[8], m[10]);   // R[0][2]=sin(yaw)cos(pitch), R[2][2]
    roll = Math.atan2(m[1], m[5]);   // R[1][0]=cos(pitch)sin(roll), R[1][1]
  } else {
    yaw = Math.atan2(-m[2], m[0]);
    roll = 0;
  }
  return [yaw * DEG, pitch * DEG, roll * DEG];
}
export const eulerDegToQ = ([yaw, pitch, roll]) => qMul(
  qAxisAngle([0, 1, 0], yaw * RAD),
  qMul(qAxisAngle([1, 0, 0], pitch * RAD), qAxisAngle([0, 0, 1], roll * RAD)));

// ---------------------------------------------------------------- picking
/** Orbit camera eye + ray through NDC point. orbit={target,yaw,pitch,dist}. */
export function orbitEye(orbit) {
  return [
    orbit.target[0] + Math.sin(orbit.yaw) * Math.cos(orbit.pitch) * orbit.dist,
    orbit.target[1] + Math.sin(orbit.pitch) * orbit.dist,
    orbit.target[2] + Math.cos(orbit.yaw) * Math.cos(orbit.pitch) * orbit.dist,
  ];
}
export function rayFromOrbit(orbit, ndcX, ndcY, aspect, fov = 1.02) {
  const eye = orbitEye(orbit);
  const forward = normalize(sub(orbit.target, eye));
  const right = normalize([forward[2] * -1, 0, forward[0]].map((v, i) =>
    // cross(forward, up) with up=+Y, guarded when looking straight down
    i === 1 ? 0 : v));
  const up = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  const tanF = Math.tan(fov / 2);
  const dir = normalize(add(add(forward, scale(right, ndcX * tanF * aspect)),
    scale(up, ndcY * tanF)));
  return { origin: eye, dir };
}
/** Ray vs sphere; nearest positive t or null. */
export function raySphere(ray, center, radius) {
  const oc = sub(ray.origin, center);
  const b = oc[0] * ray.dir[0] + oc[1] * ray.dir[1] + oc[2] * ray.dir[2];
  const c = oc[0] ** 2 + oc[1] ** 2 + oc[2] ** 2 - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t > 0 ? t : (-b + Math.sqrt(disc) > 0 ? -b + Math.sqrt(disc) : null);
}
/** Ray vs axis-aligned box (slab test); entry t or null. */
export function rayAabb(ray, min, max) {
  let tMin = 0, tMax = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(ray.dir[i]) < 1e-12) {
      if (ray.origin[i] < min[i] || ray.origin[i] > max[i]) return null;
    } else {
      let t1 = (min[i] - ray.origin[i]) / ray.dir[i];
      let t2 = (max[i] - ray.origin[i]) / ray.dir[i];
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return null;
    }
  }
  return tMin;
}
const boundsCache = new WeakMap();
export function geometryBounds(geometry) {
  let bounds = boundsCache.get(geometry);
  if (bounds) return bounds;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < geometry.positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], geometry.positions[i + a]);
      max[a] = Math.max(max[a], geometry.positions[i + a]);
    }
  }
  bounds = { min, max };
  boundsCache.set(geometry, bounds);
  return bounds;
}
// Entities that must not swallow clicks: the terrain heightfield (its AABB
// is far taller than the surface) and the transparent energy-field shell.
export const UNPICKABLE = new Set(['terrain', 'energy-field']);
/**
 * Nearest entity hit by ray. Entities need worldMatrix set (call
 * world.updateTransforms() first). The ray is transformed into each
 * entity's local space and slab-tested against its geometry AABB; the
 * parameter t is preserved by the affine transform, so hits rank correctly
 * even under non-uniform scale.
 */
export function pickEntity(entities, ray, opts = {}) {
  let best = null;
  for (const entity of entities) {
    if (!entity.geometry || !entity.worldMatrix || entity.visible === false) continue;
    if (UNPICKABLE.has(entity.name) && !opts.includeUnpickable) continue;
    const inv = mInvert(entity.worldMatrix);
    if (!inv) continue;
    const localOrigin = mTransformPoint(inv, ray.origin);
    const localDirPoint = mTransformPoint(inv, add(ray.origin, ray.dir));
    const localRay = { origin: localOrigin, dir: sub(localDirPoint, localOrigin) };
    const { min, max } = geometryBounds(entity.geometry);
    const broad = rayAabb(localRay, min, max);
    if (broad === null || (best && broad >= best.distance)) continue;
    // Exact ray-triangle (Moller-Trumbore) so e.g. a ray through a torus
    // hole or between figure limbs does not select the bounding box.
    const t = rayGeometry(localRay, entity.geometry);
    if (t !== null && t > 0 && (!best || t < best.distance)) {
      best = { entity, distance: t, point: add(ray.origin, scale(ray.dir, t)) };
    }
  }
  return best;
}
/** Nearest ray-triangle hit t against a geometry, or null. */
export function rayGeometry(ray, geometry) {
  const p = geometry.positions, idx = geometry.indices;
  let best = null;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const e1 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const e2 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const pv = [ray.dir[1] * e2[2] - ray.dir[2] * e2[1],
      ray.dir[2] * e2[0] - ray.dir[0] * e2[2],
      ray.dir[0] * e2[1] - ray.dir[1] * e2[0]];
    const det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2];
    if (Math.abs(det) < 1e-12) continue;
    const invDet = 1 / det;
    const tv = [ray.origin[0] - p[a], ray.origin[1] - p[a + 1], ray.origin[2] - p[a + 2]];
    const u = (tv[0] * pv[0] + tv[1] * pv[1] + tv[2] * pv[2]) * invDet;
    if (u < -1e-9 || u > 1 + 1e-9) continue;
    const qv = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2],
      tv[0] * e1[1] - tv[1] * e1[0]];
    const v = (ray.dir[0] * qv[0] + ray.dir[1] * qv[1] + ray.dir[2] * qv[2]) * invDet;
    if (v < -1e-9 || u + v > 1 + 1e-9) continue;
    const t = (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) * invDet;
    if (t > 0 && (best === null || t < best)) best = t;
  }
  return best;
}
/** Intersection of ray with horizontal plane y=planeY, or null. */
export function rayGroundPlane(ray, planeY = 0) {
  if (Math.abs(ray.dir[1]) < 1e-9) return null;
  const t = (planeY - ray.origin[1]) / ray.dir[1];
  return t > 0 ? add(ray.origin, scale(ray.dir, t)) : null;
}

// ---------------------------------------------------------------- geometry kinds
const geometryCache = new Map();
export function geometryForKind(kind) {
  if (!geometryCache.has(kind)) {
    const makers = {
      box: () => geo.box(),
      sphere: () => geo.sphere(0.5, 24, 16),
      cylinder: () => geo.cylinder(0.5, 1, 18),
      cone: () => geo.cone(0.5, 1, 12),
      octahedron: () => geo.octahedron(0.5),
      torus: () => geo.torus(0.5, 0.045, 36, 10),
      prism: () => geo.prism(1, 1, 1),
      terrain: () => geo.terrain(110, 56, 11, 3.4),
      tower: () => geo.recursiveTower(6, 2.6, 1.35, 5),
      'beveled-box': () => geo.beveledBox(),
      column: () => geo.column(),
      'arch-frame': () => geo.archFrame(),
      buttress: () => geo.buttress(),
      panel: () => geo.panel(),
      dais: () => geo.dais(),
      roof: () => geo.roof(),
      'crystal-cluster': () => geo.crystalCluster(),
      canopy: () => geo.canopy(),
      rock: () => geo.rock(),
      'mountain-ring': () => geo.mountainRing(),
      banner: () => geo.banner(),
      obelisk: () => geo.obelisk(),
      'skinned-character': () => buildSkinnedCharacterGeometry(
        characterRigPreset('guard')),
    };
    if (!makers[kind]) return null;
    const geometry = makers[kind]();
    geometry.__kind = kind;
    geometryCache.set(kind, geometry);
  }
  return geometryCache.get(kind);
}
const kindCache = new WeakMap();
/** Identify which generator made a geometry (Sanctum entities are untagged;
 *  signature = triangle count + vertex count + bounding radius). */
export function geometryKind(geometry) {
  if (!geometry) return null;
  if (geometry.__kind) return geometry.__kind;
  if (kindCache.has(geometry)) return kindCache.get(geometry);
  let found = null;
  for (const kind of GEOMETRY_KINDS) {
    const candidate = geometryForKind(kind);
    if (candidate.triangleCount === geometry.triangleCount &&
        candidate.positions.length === geometry.positions.length &&
        Math.abs(candidate.radius - geometry.radius) < 1e-4) {
      found = kind;
      break;
    }
  }
  kindCache.set(geometry, found);
  return found;
}

// ---------------------------------------------------------------- prefabs
export const PREFABS = [
  { id: 'box', label: 'Box', description: 'Unit cube primitive' },
  { id: 'sphere', label: 'Sphere', description: 'Cel sphere primitive' },
  { id: 'cylinder', label: 'Cylinder', description: 'Column / drum primitive' },
  { id: 'cone', label: 'Cone', description: 'Cone primitive' },
  { id: 'octahedron', label: 'Octahedron', description: 'Crystal / glyph primitive' },
  { id: 'torus', label: 'Torus ring', description: 'Energy ring primitive' },
  { id: 'prism', label: 'Prism', description: 'Roof / wedge primitive' },
  { id: 'tower', label: 'Recursive tower', description: 'Procedural monumental tower' },
  { id: 'tree', label: 'Tree', description: 'Trunk + cel canopy' },
  { id: 'figure', label: 'Character', description: 'Articulated character (skeleton, locomotion, foot IK)' },
  { id: 'robot', label: 'Robot character', description: 'Robotic character (skeleton, locomotion, foot IK)' },
  { id: 'ship-pad', label: 'Landing pad', description: 'Platform disc + gold ring' },
  { id: 'crystal', label: 'Resource crystal', description: 'Emissive octahedron cluster' },
  { id: 'pylon', label: 'Pylon', description: 'Emissive energy pylon' },
  { id: 'dwelling', label: 'Dwelling', description: 'Settlement house + prism roof' },
];
const PREFAB_MATERIALS = {
  stone: () => material({ name: 'stone', baseColor: [0.42, 0.40, 0.54], checkerStrength: 0.14, checkerScale: 3 }),
  gold: () => material({ name: 'gold', baseColor: [0.85, 0.62, 0.22], specularStrength: 0.75, emissiveColor: [0.9, 0.6, 0.15], emissiveStrength: 0.34 }),
  crimson: () => material({ name: 'crimson', baseColor: [0.66, 0.20, 0.24], emissiveColor: [0.55, 0.12, 0.14], emissiveStrength: 0.22 }),
  figure: () => material({ name: 'figure', baseColor: [0.48, 0.46, 0.58], specularStrength: 0.55 }),
  dark: () => material({ name: 'dark', baseColor: [0.27, 0.26, 0.38] }),
  foliage: () => material({ name: 'foliage', baseColor: [0.26, 0.48, 0.36] }),
  crystal: () => material({ name: 'crystal', baseColor: [0.30, 0.72, 0.78], emissiveColor: [0.2, 0.7, 0.8], emissiveStrength: 0.55 }),
  core: () => material({ name: 'core', baseColor: [1.0, 0.72, 0.30], diffuseBands: 0, emissiveColor: [1.0, 0.62, 0.18], emissiveStrength: 1.4, emissivePulse: 0.5, outline: false }),
};
let prefabCounter = 0;
/** Spawn a prefab subtree into world at position. Returns the root entity. */
export function spawnPrefab(world, kind, position = [0, 0, 0]) {
  const n = ++prefabCounter;
  const add = (parent, name, geometryKindName, mat, pos, scl, opts = {}) =>
    world.createEntity(name, { parent, geometry: geometryForKind(geometryKindName),
      material: mat, position: pos, scale: scl, ...opts });
  if (GEOMETRY_KINDS.includes(kind) && kind !== 'terrain') {
    const scales = { box: [1, 1, 1], sphere: [1.4, 1.4, 1.4], cylinder: [1, 2, 1],
      cone: [1.4, 2, 1.4], octahedron: [1, 1.6, 1], torus: [2, 2, 2],
      prism: [1.6, 1.2, 1.6], tower: [1, 1, 1] };
    const heights = { box: 0.5, sphere: 0.7, cylinder: 1, cone: 1, octahedron: 0.8,
      torus: 1, prism: 0.6, tower: 0 };
    const root = world.createEntity(`${kind}-${n}`, {
      position: [position[0], position[1] + (heights[kind] ?? 0.5), position[2]],
      geometry: geometryForKind(kind),
      material: PREFAB_MATERIALS[kind === 'torus' ? 'gold' : 'stone'](),
      scale: scales[kind],
      components: { prefab: kind },
    });
    if (kind === 'torus') root.quaternion = qAxisAngle([1, 0, 0], Math.PI / 2);
    return root;
  }
  const root = world.createEntity(`${kind}-${n}`,
    { position: [...position], components: { prefab: kind } });
  if (kind === 'tree') {
    add(root, 'trunk', 'cylinder', PREFAB_MATERIALS.dark(), [0, 0.7, 0], [0.36, 1.4, 0.36]);
    add(root, 'canopy', 'cone', PREFAB_MATERIALS.foliage(), [0, 2.3, 0], [1.9, 2.8, 1.9]);
    add(root, 'canopy-top', 'cone', PREFAB_MATERIALS.foliage(), [0, 3.4, 0], [1.2, 1.9, 1.2]);
  } else if (kind === 'figure' || kind === 'robot') {
    // Wave 3 character prefab: full skeletal rig + animation state
    // machine. The placeholder root is replaced by the character root.
    world.entities.delete(root.id);
    if (root.parent) {
      const i = root.parent.children.indexOf(root);
      if (i >= 0) root.parent.children.splice(i, 1);
    }
    const controller = buildCharacter(world, {
      name: `${kind}-${n}`,
      rig: characterRigPreset(kind === 'robot' ? 'robot' : 'guard'),
      position: [...position], phase: (n % 10) / 10,
      role: kind === 'robot' ? 'robot' : 'guard',
    });
    controller.root.components.prefab = kind;
    return controller.root;
  } else if (kind === 'ship-pad') {
    add(root, 'pad-disc', 'cylinder', PREFAB_MATERIALS.dark(), [0, 0.18, 0], [6.4, 0.36, 6.4]);
    add(root, 'pad-ring', 'torus', PREFAB_MATERIALS.gold(), [0, 0.4, 0], [6, 6, 6]);
    add(root, 'pad-beacon', 'octahedron', PREFAB_MATERIALS.core(), [0, 1.1, 0], [0.5, 0.9, 0.5], { castShadow: false });
  } else if (kind === 'crystal') {
    add(root, 'crystal-main', 'octahedron', PREFAB_MATERIALS.crystal(), [0, 0.8, 0], [0.7, 1.6, 0.7], { castShadow: false });
    add(root, 'crystal-side', 'octahedron', PREFAB_MATERIALS.crystal(), [0.55, 0.45, 0.25], [0.4, 0.9, 0.4], { castShadow: false });
    add(root, 'crystal-side', 'octahedron', PREFAB_MATERIALS.crystal(), [-0.5, 0.35, -0.2], [0.32, 0.7, 0.32], { castShadow: false });
  } else if (kind === 'pylon') {
    add(root, 'pylon-base', 'cylinder', PREFAB_MATERIALS.dark(), [0, 0.25, 0], [0.9, 0.5, 0.9]);
    add(root, 'pylon-core', 'octahedron', PREFAB_MATERIALS.core(), [0, 1.25, 0], [0.68, 1.7, 0.68], { castShadow: false });
  } else if (kind === 'dwelling') {
    add(root, 'dwelling-body', 'box', PREFAB_MATERIALS.stone(), [0, 0.8, 0], [2.2, 1.6, 2.0]);
    add(root, 'dwelling-roof', 'prism', PREFAB_MATERIALS.crimson(), [0, 2.0, 0], [2.6, 0.9, 2.4]);
    add(root, 'dwelling-door', 'box', PREFAB_MATERIALS.gold(), [0, 0.65, 1.02], [0.6, 1.3, 0.08]);
  } else {
    throw new Error(`unknown prefab: ${kind}`);
  }
  return root;
}
/** Figure limb hierarchy (same joint names as the Sanctum figures). */
export function buildFigureParts(world, root) {
  const box = geometryForKind('box'), octa = geometryForKind('octahedron');
  const fig = PREFAB_MATERIALS.figure(), dark = PREFAB_MATERIALS.dark();
  const part = (name, geometry, mat, pos, scl, opts = {}) =>
    world.createEntity(name, { parent: root, geometry, material: mat,
      position: pos, scale: scl, ...opts });
  part('pelvis', box, fig, [0, 0.95, 0], [0.52, 0.30, 0.34]);
  part('torso', box, fig, [0, 1.45, 0], [0.66, 0.72, 0.40]);
  part('chest-core', octa, PREFAB_MATERIALS.core(), [0, 1.52, 0.24], [0.32, 0.44, 0.2], { castShadow: false });
  part('head', octa, fig, [0, 2.08, 0], [0.52, 0.72, 0.56]);
  part('crest', box, PREFAB_MATERIALS.gold(), [0, 2.42, -0.05], [0.06, 0.4, 0.46]);
  for (const side of [-1, 1]) {
    const label = side < 0 ? 'L' : 'R';
    const shoulder = world.createEntity(`shoulder-${label}`,
      { parent: root, position: [side * 0.46, 1.72, 0] });
    world.createEntity(`upper-arm-${label}`, { parent: shoulder, geometry: box,
      material: fig, position: [0, -0.3, 0], scale: [0.16, 0.62, 0.16] });
    const elbow = world.createEntity(`elbow-${label}`,
      { parent: shoulder, position: [0, -0.62, 0] });
    world.createEntity(`forearm-${label}`, { parent: elbow, geometry: box,
      material: dark, position: [0, -0.26, 0], scale: [0.13, 0.55, 0.13] });
    world.createEntity(`hand-${label}`, { parent: elbow, geometry: octa,
      material: PREFAB_MATERIALS.gold(), position: [0, -0.58, 0], scale: [0.2, 0.3, 0.2] });
    const hip = world.createEntity(`hip-${label}`,
      { parent: root, position: [side * 0.18, 0.88, 0] });
    world.createEntity(`thigh-${label}`, { parent: hip, geometry: box,
      material: dark, position: [0, -0.24, 0], scale: [0.2, 0.5, 0.2] });
    const knee = world.createEntity(`knee-${label}`,
      { parent: hip, position: [0, -0.48, 0] });
    world.createEntity(`shin-${label}`, { parent: knee, geometry: box,
      material: fig, position: [0, -0.2, 0], scale: [0.16, 0.44, 0.16] });
  }
  return root;
}
/** Find figure joints by name under a figure root. */
export function figureJoints(root) {
  const joints = {};
  const map = { 'shoulder-L': 'shoulderL', 'shoulder-R': 'shoulderR',
    'elbow-L': 'elbowL', 'elbow-R': 'elbowR', 'hip-L': 'hipL', 'hip-R': 'hipR',
    'knee-L': 'kneeL', 'knee-R': 'kneeR', head: 'head', torso: 'torso' };
  for (const name of JOINT_NAMES) map[jointEntityName(name)] = name;
  const walk = (entity) => {
    if (map[entity.name] && !joints[map[entity.name]]) {
      joints[map[entity.name]] = entity;
    }
    entity.children.forEach(walk);
  };
  walk(root);
  // Legacy aliases used by older tooling/tests.
  if (joints.upperArmL) joints.shoulderL = joints.upperArmL;
  if (joints.upperArmR) joints.shoulderR = joints.upperArmR;
  if (joints.forearmL) joints.elbowL = joints.forearmL;
  if (joints.forearmR) joints.elbowR = joints.forearmR;
  if (joints.thighL) joints.hipL = joints.thighL;
  if (joints.thighR) joints.hipR = joints.thighR;
  if (joints.shinL) joints.kneeL = joints.shinL;
  if (joints.shinR) joints.kneeR = joints.shinR;
  if (joints.chest) joints.torso = joints.chest;
  return joints;
}
/** Procedural gait pose at phase 0..1 — joint angles (radians) + bob. */
export function gaitPose(phase) {
  const swing = Math.sin(phase * Math.PI * 2);
  return {
    swing,
    bob: Math.abs(Math.sin(phase * Math.PI * 2)) * 0.06,
    shoulderL: swing * 0.62, shoulderR: -swing * 0.62,
    elbowL: -0.35 - Math.max(0, -swing) * 0.55,
    elbowR: -0.35 - Math.max(0, swing) * 0.55,
    hipL: -swing * 0.55, hipR: swing * 0.55,
    kneeL: Math.max(0, swing) * 0.7, kneeR: Math.max(0, -swing) * 0.7,
    torsoYaw: swing * 0.07,
  };
}
export function applyGait(root, phase) {
  const controller = getCharacterController(root) ||
    attachCharacterController(root);
  if (controller) {
    // Animation preview: phase drives a walk pose with foot IK; the
    // figure's gaitSpeed scales stride/lift like locomotion speed.
    const speed = 1.6 * (root.components?.figure?.gaitSpeed ?? 1);
    const pose = speed < 0.2
      ? idlePose(phase * 4, controller.rig)
      : blendPoses(walkPose(phase, controller.rig),
          runPose(phase, controller.rig),
          clamp((speed - 2.3) / 1.6, 0, 1));
    applyFootPlacement(controller.rig, pose, { speed, phase });
    controller.baseY = root.components?.figure?.baseY ?? controller.baseY;
    controller.applyPose(pose);
    return gaitPose(phase);
  }
  const pose = gaitPose(phase);
  const j = figureJoints(root);
  const set = (joint, axis, angle) => {
    if (joint) joint.quaternion = qAxisAngle(axis, angle);
  };
  set(j.shoulderL, [1, 0, 0], pose.shoulderL);
  set(j.shoulderR, [1, 0, 0], pose.shoulderR);
  set(j.elbowL, [1, 0, 0], pose.elbowL);
  set(j.elbowR, [1, 0, 0], pose.elbowR);
  set(j.hipL, [1, 0, 0], pose.hipL);
  set(j.hipR, [1, 0, 0], pose.hipR);
  set(j.kneeL, [1, 0, 0], pose.kneeL);
  set(j.kneeR, [1, 0, 0], pose.kneeR);
  set(j.torso, [0, 1, 0], pose.torsoYaw);
  const baseY = root.components?.figure?.baseY ?? root.position[1];
  root.position[1] = baseY + pose.bob;
  return pose;
}

// ---------------------------------------------------------------- hierarchy ops
export function flattenHierarchy(root, search = '') {
  const needle = search.trim().toLowerCase();
  const rows = [];
  const walk = (entity, depth) => {
    const childRows = [];
    for (const child of entity.children) childRows.push(...walk(child, depth + 1));
    const matches = !needle || entity.name.toLowerCase().includes(needle);
    if (matches || childRows.length) {
      return [{ entity, depth, matches }, ...childRows];
    }
    return [];
  };
  for (const child of root.children) rows.push(...walk(child, 0));
  return rows;
}
export function findEntity(root, predicate) {
  let found = null;
  const walk = (entity) => {
    if (found) return;
    if (predicate(entity)) { found = entity; return; }
    entity.children.forEach(walk);
  };
  walk(root);
  return found;
}
export const findByName = (root, name) => findEntity(root, (e) => e.name === name);
export function descendants(entity, out = []) {
  out.push(entity);
  entity.children.forEach((child) => descendants(child, out));
  return out;
}

// ---------------------------------------------------------------- serialization
function sanitizeComponents(components = {}) {
  const out = {};
  for (const [key, value] of Object.entries(components)) {
    if (key === 'figure' && value && typeof value === 'object') {
      out.figure = { phase: value.phase ?? 0, gaitSpeed: value.gaitSpeed ?? 1,
        baseY: value.baseY ?? 0 };
      if (value.rig && typeof value.rig === 'object') {
        out.figure.rig = JSON.parse(JSON.stringify(value.rig));
      }
      if (typeof value.role === 'string') out.figure.role = value.role;
      if (value.agentDriven) out.figure.agentDriven = true;
    } else if (key === 'agent' && value && typeof value === 'object') {
      out.agent = { speed: value.speed ?? 1.5, state: value.state ?? 'seek' };
    } else if (typeof value === 'boolean' || typeof value === 'string' ||
               typeof value === 'number') {
      out[key] = value;
    }
  }
  return out;
}
export function serializeEntity(entity) {
  return {
    id: entity.id,
    name: entity.name,
    position: [...entity.position],
    quaternion: [...entity.quaternion],
    scale: [...entity.scale],
    visible: entity.visible !== false,
    instanced: !!entity.instanced,
    castShadow: entity.castShadow !== false,
    geometry: entity.geometry ? geometryKind(entity.geometry) : null,
    material: entity.material ? serializeMaterial(entity.material) : null,
    components: sanitizeComponents(entity.components),
    children: entity.children.map(serializeEntity),
  };
}
export function deserializeEntity(world, data, parent, opts = {}) {
  const entity = world.createEntity(data.name, {
    parent,
    position: [...data.position],
    quaternion: [...data.quaternion],
    scale: [...data.scale],
    visible: data.visible !== false,
    instanced: !!data.instanced,
    castShadow: data.castShadow !== false,
    geometry: data.geometry ? geometryForKind(data.geometry) : null,
    material: data.material ? material({ ...data.material }) : null,
    components: JSON.parse(JSON.stringify(data.components || {})),
  });
  if (opts.preserveId && typeof data.id === 'number') {
    world.entities.delete(entity.id);
    entity.id = data.id;
    world.entities.set(entity.id, entity);
    world.nextId = Math.max(world.nextId, entity.id + 1);
  }
  for (const child of data.children || []) deserializeEntity(world, child, entity, opts);
  return entity;
}
export function cloneSubtree(world, entity, offset = [1.2, 0, 1.2]) {
  const data = serializeEntity(entity);
  data.name = `${entity.name}-copy`;
  data.position = add(data.position, offset);
  return deserializeEntity(world, data, entity.parent || world.root);
}
export function removeEntity(world, entity) {
  const parent = entity.parent;
  const index = parent ? parent.children.indexOf(entity) : -1;
  const snapshot = serializeEntity(entity);
  if (parent && index >= 0) parent.children.splice(index, 1);
  for (const e of descendants(entity)) world.entities.delete(e.id);
  entity.parent = null;
  return { snapshot, parent, index };
}
export function restoreEntity(world, removed) {
  const entity = deserializeEntity(world, removed.snapshot,
    removed.parent || world.root, { preserveId: true });
  // deserializeEntity appends; move back to the original sibling index.
  const parent = entity.parent;
  const current = parent.children.indexOf(entity);
  if (removed.index >= 0 && current !== removed.index) {
    parent.children.splice(current, 1);
    parent.children.splice(Math.min(removed.index, parent.children.length), 0, entity);
  }
  return entity;
}

export const DEFAULT_ENVIRONMENT = {
  lightAzimuth: 53, lightElevation: 46,
  fogColor: [0.27, 0.23, 0.39], fogDensity: 0.0092,
  exposure: 1.10, outlines: true, shadows: true, bloom: true,
};
export function lightDirection(environment) {
  const az = environment.lightAzimuth * RAD, el = environment.lightElevation * RAD;
  return normalize([Math.sin(az) * Math.cos(el), Math.sin(el),
    Math.cos(az) * Math.cos(el)]);
}
export function defaultGameplay() {
  return {
    triggers: [{
      id: 'trigger-core-approach', name: 'Approach the core',
      center: [0, 1, 4.4], radius: 2.6, watch: 'agent',
      objectiveId: 'objective-core', enabled: true, once: true,
    }],
    objectives: [{
      id: 'objective-core', name: 'Reach the energy core',
      description: 'An agent enters the core approach zone during play.',
      status: 'active',
    }],
    factions: [
      { id: 'faction-ascendant', name: 'Ascendant Order', color: '#e3b341' },
      { id: 'faction-settlement', name: 'Sanctum Settlement', color: '#57c8dc' },
    ],
    resources: [
      { id: 'resource-crystal', name: 'Resonance crystal', amount: 12 },
      { id: 'resource-alloy', name: 'Hull alloy', amount: 40 },
    ],
    assets: [],
  };
}
export function serializeProject({ name = 'Ascendant Sanctum', world, environment,
    gameplay, textures }) {
  return {
    schema: PROJECT_SCHEMA,
    version: PROJECT_VERSION,
    name,
    environment: JSON.parse(JSON.stringify(environment || DEFAULT_ENVIRONMENT)),
    entities: world.root.children.map(serializeEntity),
    triggers: gameplay?.triggers || [],
    objectives: gameplay?.objectives || [],
    factions: gameplay?.factions || [],
    resources: gameplay?.resources || [],
    assets: gameplay?.assets || [],
    // Wave 2: project texture library (embedded/external/procedural
    // descriptors). Optional in older projects; materials also carry
    // their own map descriptors, so scenes survive without the library.
    textures: (textures || gameplay?.textures || [])
      .map((ref) => serializeTextureRef(ref)).filter(Boolean),
  };
}
const isVec = (v, n) => Array.isArray(v) && v.length === n &&
  v.every((x) => typeof x === 'number' && Number.isFinite(x));
const isColor = (v) => isVec(v, 3) && v.every((x) => x >= 0 && x <= 4);
export function validateProject(project) {
  const errors = [];
  if (!project || typeof project !== 'object') return ['project is not an object'];
  if (project.schema !== PROJECT_SCHEMA) {
    errors.push(`schema must be "${PROJECT_SCHEMA}" (got ${JSON.stringify(project.schema)})`);
  }
  if (project.version !== PROJECT_VERSION) {
    errors.push(`unsupported version ${JSON.stringify(project.version)} (expected ${PROJECT_VERSION})`);
  }
  if (!Array.isArray(project.entities)) errors.push('entities must be an array');
  const ids = new Set();
  const checkEntity = (entity, path) => {
    if (!entity || typeof entity !== 'object') { errors.push(`${path}: not an object`); return; }
    if (typeof entity.name !== 'string' || !entity.name) errors.push(`${path}: name required`);
    if (!isVec(entity.position, 3)) errors.push(`${path} (${entity.name}): position must be [x,y,z] numbers`);
    if (!isVec(entity.quaternion, 4)) errors.push(`${path} (${entity.name}): quaternion must be 4 numbers`);
    if (!isVec(entity.scale, 3)) errors.push(`${path} (${entity.name}): scale must be [x,y,z] numbers`);
    if (entity.geometry !== null && entity.geometry !== undefined &&
        !GEOMETRY_KINDS.includes(entity.geometry)) {
      errors.push(`${path} (${entity.name}): unknown geometry "${entity.geometry}"`);
    }
    if (entity.material !== null && entity.material !== undefined) {
      const m = entity.material;
      if (typeof m !== 'object') errors.push(`${path} (${entity.name}): material must be an object or null`);
      else {
        if (m.baseColor !== undefined && !isColor(m.baseColor)) errors.push(`${path} (${entity.name}): material.baseColor invalid`);
        if (m.secondaryColor !== undefined && !isColor(m.secondaryColor)) {
          errors.push(`${path} (${entity.name}): material.secondaryColor invalid`);
        }
        for (const field of ['ambient', 'diffuseBands', 'rimStrength', 'emissiveStrength',
          'checkerStrength', 'opacity', 'detailStrength', 'detailScale',
          'roughness', 'metalness', 'reflectionStrength', 'fresnelStrength',
          'emissivePattern', 'outlinePixels', 'alphaCutoff', 'shadowStrength',
          'heightScale', 'parallaxSteps']) {
          if (m[field] !== undefined && typeof m[field] !== 'number') {
            errors.push(`${path} (${entity.name}): material.${field} must be a number`);
          }
        }
        if (m.alphaMode !== undefined && !ALPHA_MODES.includes(m.alphaMode)) {
          errors.push(`${path} (${entity.name}): material.alphaMode must be one of ${ALPHA_MODES.join(', ')}`);
        }
        if (m.shadowColor !== undefined && !isColor(m.shadowColor)) {
          errors.push(`${path} (${entity.name}): material.shadowColor invalid`);
        }
        if (m.maps !== undefined) {
          if (typeof m.maps !== 'object' || m.maps === null) {
            errors.push(`${path} (${entity.name}): material.maps must be an object`);
          } else {
            for (const slot of TEXTURE_SLOTS) {
              errors.push(...validateTextureRef(m.maps[slot],
                `${path} (${entity.name}): material.maps.${slot}`));
            }
          }
        }
        if (m.mapStrengths !== undefined) {
          if (typeof m.mapStrengths !== 'object' || m.mapStrengths === null) {
            errors.push(`${path} (${entity.name}): material.mapStrengths must be an object`);
          } else {
            for (const slot of TEXTURE_SLOTS) {
              const value = m.mapStrengths[slot];
              if (value !== undefined && typeof value !== 'number') {
                errors.push(`${path} (${entity.name}): material.mapStrengths.${slot} must be a number`);
              }
            }
          }
        }
        if (m.uvTransform !== undefined) {
          const t = m.uvTransform;
          const pair = (v) => Array.isArray(v) && v.length === 2 &&
            v.every((x) => typeof x === 'number' && Number.isFinite(x));
          if (typeof t !== 'object' || t === null ||
              (t.offset !== undefined && !pair(t.offset)) ||
              (t.repeat !== undefined && !pair(t.repeat)) ||
              (t.rotation !== undefined && typeof t.rotation !== 'number')) {
            errors.push(`${path} (${entity.name}): material.uvTransform invalid`);
          }
        }
      }
    }
    if (entity.id !== undefined) {
      if (ids.has(entity.id)) errors.push(`${path} (${entity.name}): duplicate id ${entity.id}`);
      ids.add(entity.id);
    }
    if (entity.children !== undefined && !Array.isArray(entity.children)) {
      errors.push(`${path} (${entity.name}): children must be an array`);
    }
    (entity.children || []).forEach((child, i) => checkEntity(child, `${path}.children[${i}]`));
  };
  (project.entities || []).forEach((entity, i) => checkEntity(entity, `entities[${i}]`));
  const env = project.environment;
  if (env !== undefined) {
    if (typeof env !== 'object' || env === null) errors.push('environment must be an object');
    else {
      if (env.fogColor !== undefined && !isColor(env.fogColor)) errors.push('environment.fogColor invalid');
      if (env.fogDensity !== undefined && typeof env.fogDensity !== 'number') errors.push('environment.fogDensity must be a number');
    }
  }
  for (const key of ['triggers', 'objectives', 'factions', 'resources', 'assets', 'textures']) {
    if (project[key] !== undefined && !Array.isArray(project[key])) {
      errors.push(`${key} must be an array`);
    }
  }
  (project.triggers || []).forEach((trigger, i) => {
    if (!trigger.name) errors.push(`triggers[${i}]: name required`);
    if (!isVec(trigger.center, 3)) errors.push(`triggers[${i}] (${trigger.name}): center must be [x,y,z]`);
    if (typeof trigger.radius !== 'number' || trigger.radius <= 0) {
      errors.push(`triggers[${i}] (${trigger.name}): radius must be a positive number`);
    }
  });
  (project.objectives || []).forEach((objective, i) => {
    if (!objective.name) errors.push(`objectives[${i}]: name required`);
  });
  (project.textures || []).forEach((ref, i) => {
    errors.push(...validateTextureRef(ref, `textures[${i}]`));
  });
  return errors;
}
/** Build a fresh World from a validated project. */
export function worldFromProject(project) {
  const world = new World();
  for (const data of project.entities) deserializeEntity(world, data, world.root, { preserveId: true });
  return world;
}

// ---------------------------------------------------------------- triggers
/**
 * Evaluate trigger zones against watched points.
 * triggers: [{id,name,center,radius,watch,objectiveId,enabled,once}]
 * points: [{name,kind,position}]  kind: 'agent'|'figure'|'ship'|...
 * watch: 'any' | kind | 'entity:<name>'
 * state: { fired: Set<string> } mutated for once-triggers.
 * Returns [{trigger, point}] newly fired.
 */
export function evaluateTriggers(triggers, points, state = { fired: new Set() }) {
  const events = [];
  for (const trigger of triggers) {
    if (trigger.enabled === false) continue;
    if (trigger.once !== false && state.fired.has(trigger.id)) continue;
    const watched = points.filter((point) =>
      trigger.watch === 'any' || trigger.watch === point.kind ||
      trigger.watch === `entity:${point.name}`);
    const hit = watched.find((point) =>
      length(sub(point.position, trigger.center)) <= trigger.radius);
    if (hit) {
      state.fired.add(trigger.id);
      events.push({ trigger, point: hit });
    }
  }
  return events;
}

// ---------------------------------------------------------------- console
export function parseConsoleCommand(input) {
  const parts = String(input || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { cmd: '', args: [] };
  return { cmd: parts[0].toLowerCase(), args: parts.slice(1) };
}

// ---------------------------------------------------------------- colours
export function rgbToHex(rgb) {
  return '#' + rgb.map((v) =>
    Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join('');
}
export function hexToRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!match) return null;
  const n = parseInt(match[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
