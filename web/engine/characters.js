// Character quality + animation system (v0.3 Wave 3).
//
// Original procedural humanoid / robotic characters built on a real
// articulated skeletal hierarchy. The same skeleton drives:
//   - segmented geometry (joint pivot entities in the scene graph),
//   - a generated skinned mesh (JOINTS/WEIGHTS vertex attributes skinned
//     in the WebGL2 vertex shader, see renderer.js SKINNED variants),
//   - imported glTF skins + animation clips (parse in worldkit.js,
//     sampling / blending / instantiation here).
//
// Animation is a small state machine over procedural clips (idle, walk,
// run, turn, interact/talk, attack, block, hit) with crossfades,
// speed-based locomotion blending, two-bone IK and terrain-aware foot
// placement. Rigs are configurable and serializable plain data; the
// lightweight segmented procedural character remains the default and
// needs no external assets. No new runtime dependencies.

import {
  clamp, lerp, add, sub, scale, dot, cross, length, normalize,
  qIdentity, qAxisAngle, qMul, qNormalize, qRotateVec, qSlerp,
  mIdentity, mMultiply, mFromTRS, mTransformPoint, mInvert,
} from './math.js';
import * as geo from './geometry.js';
import { material } from './scene.js';
import { createMaterialPreset } from './materials.js';

// ------------------------------------------------------------------ rigs

export const CHARACTER_STYLES = Object.freeze(['humanoid', 'robot', 'warden']);
export const RIG_VERSION = 1;

const num = (value, fallback, min, max) =>
  clamp(Number.isFinite(value) ? value : fallback, min, max);
const color = (value, fallback) => Array.isArray(value) && value.length === 3 &&
  value.every((v) => Number.isFinite(v))
  ? value.map((v) => clamp(v, 0, 1)) : [...fallback];

/** Normalize + clamp a rig parameter set. Pure data, JSON-safe. */
export function normalizeRig(input = {}) {
  const style = CHARACTER_STYLES.includes(input.style) ? input.style : 'humanoid';
  return {
    version: RIG_VERSION,
    style,
    // Proportions (metres-ish; total height lands near 1.8 * heightScale).
    heightScale: num(input.heightScale, style === 'warden' ? 1.14 : 1, 0.6, 1.6),
    legLength: num(input.legLength, 0.86, 0.45, 1.3),
    torsoLength: num(input.torsoLength, 0.62, 0.35, 1.0),
    armLength: num(input.armLength, 0.66, 0.35, 1.1),
    shoulderWidth: num(input.shoulderWidth, 0.46, 0.26, 0.85),
    hipWidth: num(input.hipWidth, 0.30, 0.16, 0.6),
    headScale: num(input.headScale, 1, 0.6, 1.5),
    bulk: num(input.bulk, style === 'robot' ? 1.12 : 1, 0.6, 1.7),
    stanceWidth: num(input.stanceWidth, 0.30, 0.14, 0.7),
    // Appearance. Colours are linear-ish RGB triples like materials.
    primaryColor: color(input.primaryColor,
      style === 'robot' ? [0.52, 0.55, 0.66] : [0.36, 0.30, 0.58]),
    secondaryColor: color(input.secondaryColor, [0.20, 0.18, 0.34]),
    accentColor: color(input.accentColor, [0.95, 0.66, 0.24]),
    skinColor: color(input.skinColor, [0.76, 0.55, 0.42]),
    hairColor: color(input.hairColor, [0.14, 0.10, 0.24]),
    emissiveColor: color(input.emissiveColor, [0.25, 0.85, 0.92]),
    // Wave 2 material presets used for body / cloth / trim.
    bodyPreset: typeof input.bodyPreset === 'string' ? input.bodyPreset
      : (style === 'robot' ? 'robotic-armor' : 'cel-character'),
    clothPreset: typeof input.clothPreset === 'string' ? input.clothPreset
      : 'banner-fabric',
    trimPreset: typeof input.trimPreset === 'string' ? input.trimPreset
      : 'polished-aurum',
    crest: input.crest !== undefined ? !!input.crest : style !== 'humanoid',
    cape: input.cape !== undefined ? !!input.cape : style === 'warden',
    staff: !!input.staff,
  };
}

export const serializeRig = (rig) => JSON.parse(JSON.stringify(normalizeRig(rig)));
export const deserializeRig = (data) => normalizeRig(
  typeof data === 'string' ? JSON.parse(data) : (data || {}));

/** Joint definitions for a rig: name, parent, rest offset (parent space).
 *  Bones point down -Y at rest for limbs; the character faces +Z. */
export function rigJoints(rigInput) {
  const rig = normalizeRig(rigInput);
  const hs = rig.heightScale;
  const thigh = rig.legLength * 0.52 * hs;
  const shin = rig.legLength * 0.44 * hs;
  const ankle = 0.09 * hs;
  const pelvisY = thigh + shin + ankle + 0.06 * hs; // hip joints sit below pelvis centre
  const torso = rig.torsoLength * hs;
  const upperArm = rig.armLength * 0.52 * hs;
  const forearm = rig.armLength * 0.48 * hs;
  const joints = [
    { name: 'root', parent: null, offset: [0, 0, 0] },
    { name: 'pelvis', parent: 'root', offset: [0, pelvisY, 0] },
    { name: 'spine', parent: 'pelvis', offset: [0, torso * 0.34, 0] },
    { name: 'chest', parent: 'spine', offset: [0, torso * 0.40, 0] },
    { name: 'neck', parent: 'chest', offset: [0, torso * 0.34, 0] },
    { name: 'head', parent: 'neck', offset: [0, 0.13 * hs, 0] },
  ];
  for (const side of ['L', 'R']) {
    const s = side === 'L' ? -1 : 1;
    joints.push(
      { name: `clavicle${side}`, parent: 'chest',
        offset: [s * rig.shoulderWidth * 0.34 * hs, torso * 0.24, 0] },
      { name: `upperArm${side}`, parent: `clavicle${side}`,
        offset: [s * rig.shoulderWidth * 0.22 * hs, -0.03 * hs, 0] },
      { name: `forearm${side}`, parent: `upperArm${side}`,
        offset: [0, -upperArm, 0] },
      { name: `hand${side}`, parent: `forearm${side}`,
        offset: [0, -forearm, 0] },
      { name: `thigh${side}`, parent: 'pelvis',
        offset: [s * rig.hipWidth * 0.5 * hs, -0.06 * hs, 0] },
      { name: `shin${side}`, parent: `thigh${side}`, offset: [0, -thigh, 0] },
      { name: `foot${side}`, parent: `shin${side}`, offset: [0, -shin, 0] },
    );
  }
  return {
    rig, joints,
    lengths: { thigh, shin, ankle, upperArm, forearm, pelvisY, torso },
    height: pelvisY + torso * 1.08 + 0.13 * hs + 0.34 * hs * rig.headScale,
  };
}

export const JOINT_NAMES = Object.freeze(
  rigJoints({}).joints.map((j) => j.name));

// ------------------------------------------------------------------ poses
// A pose is { quats: { jointName: [x,y,z,w] }, rootOffset: [x,y,z] }.
// Missing joints mean identity. Poses are plain data and blendable.

export function restPose() {
  return { quats: {}, rootOffset: [0, 0, 0] };
}
const q = (axis, angle) => qAxisAngle(axis, angle);
const qx = (a) => q([1, 0, 0], a);
const qy = (a) => q([0, 1, 0], a);
const qz = (a) => q([0, 0, 1], a);
const qCompose = (...quats) => quats.reduce((acc, next) => qMul(acc, next), qIdentity());

export function blendPoses(a, b, t) {
  const out = { quats: {}, rootOffset: [0, 1, 2].map((i) =>
    lerp(a?.rootOffset?.[i] || 0, b?.rootOffset?.[i] || 0, t)) };
  const names = new Set([
    ...Object.keys(a?.quats || {}), ...Object.keys(b?.quats || {})]);
  for (const name of names) {
    out.quats[name] = qSlerp(
      a?.quats?.[name] || qIdentity(), b?.quats?.[name] || qIdentity(), t);
  }
  return out;
}

/** Forward kinematics in character-root space.
 *  Returns { name: { position, quaternion, matrix } }. */
export function computeJointTransforms(rigInput, pose = restPose()) {
  const { joints } = rigJoints(rigInput);
  const out = {};
  for (const joint of joints) {
    const localQuat = pose.quats?.[joint.name] || qIdentity();
    const localOffset = joint.name === 'root'
      ? add(joint.offset, pose.rootOffset || [0, 0, 0]) : joint.offset;
    const local = mFromTRS(localOffset, localQuat, [1, 1, 1]);
    if (!joint.parent) {
      out[joint.name] = {
        position: [...localOffset], quaternion: qNormalize(localQuat),
        matrix: local,
      };
    } else {
      const parent = out[joint.parent];
      const matrix = mMultiply(parent.matrix, local);
      out[joint.name] = {
        position: [matrix[12], matrix[13], matrix[14]],
        quaternion: qNormalize(qMul(parent.quaternion, localQuat)),
        matrix,
      };
    }
  }
  return out;
}

/** Skeleton: rig + current pose, with FK accessors. */
export class Skeleton {
  constructor(rigInput = {}) {
    const built = rigJoints(rigInput);
    this.rig = built.rig;
    this.joints = built.joints;
    this.lengths = built.lengths;
    this.height = built.height;
    this.pose = restPose();
    this.transforms = computeJointTransforms(this.rig, this.pose);
  }
  setPose(pose) {
    this.pose = pose;
    this.transforms = computeJointTransforms(this.rig, pose);
    return this.transforms;
  }
  jointPosition(name) { return this.transforms[name]?.position || [0, 0, 0]; }
  jointQuaternion(name) {
    return this.transforms[name]?.quaternion || qIdentity();
  }
}

// ------------------------------------------------------- quaternion utils

/** Shortest-arc quaternion rotating unit vector a onto unit vector b. */
export function qFromUnitVectors(a, b) {
  const va = normalize(a), vb = normalize(b);
  const d = clamp(dot(va, vb), -1, 1);
  if (d > 0.999999) return qIdentity();
  if (d < -0.999999) {
    const helper = Math.abs(va[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    return qAxisAngle(normalize(cross(va, helper)), Math.PI);
  }
  const axis = cross(va, vb);
  return qNormalize([axis[0], axis[1], axis[2], 1 + d]);
}

export function qInverse(quaternion) {
  const [x, y, z, w] = qNormalize(quaternion);
  return [-x, -y, -z, w];
}

/** Quaternion from an orthonormal basis (columns x, y, z). */
export function qFromBasis(x, y, z) {
  const m00 = x[0], m10 = x[1], m20 = x[2];
  const m01 = y[0], m11 = y[1], m21 = y[2];
  const m02 = z[0], m12 = z[1], m22 = z[2];
  const trace = m00 + m11 + m22;
  let quat;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    quat = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    quat = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    quat = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    quat = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  return qNormalize(quat);
}

/** Orientation whose -Y axis points along `direction` (limb bone axis),
 *  with +Z kept as close to `poleDirection` as possible (knee/elbow
 *  facing). This is the twist-stable frame IK needs. */
export function boneQuaternion(direction, poleDirection = [0, 0, 1]) {
  const y = scale(normalize(direction), -1);
  let z = sub(poleDirection, scale(y, dot(poleDirection, y)));
  if (length(z) < 1e-6) {
    const helper = Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    z = sub(helper, scale(y, dot(helper, y)));
  }
  z = normalize(z);
  const x = normalize(cross(y, z));
  const zOrtho = cross(x, y);
  return qFromBasis(x, y, zOrtho);
}

// --------------------------------------------------------------------- IK

/** Analytic two-bone IK. Returns { mid, end, reached, clampedTarget }.
 *  Targets beyond reach are clamped along the root->target ray; targets
 *  closer than |l1-l2| are pushed out so the chain never folds inside
 *  itself. `poleDirection` decides which way the middle joint bends. */
export function solveTwoBoneIK(rootPos, target, length1, length2,
  poleDirection = [0, 0, 1]) {
  const toTarget = sub(target, rootPos);
  let dist = length(toTarget);
  const maxReach = Math.max(0.001, length1 + length2 - 1e-4);
  const minReach = Math.abs(length1 - length2) + 1e-4;
  const dir = dist > 1e-9 ? scale(toTarget, 1 / dist) : [0, -1, 0];
  const clampedDist = clamp(dist, minReach, maxReach);
  const end = add(rootPos, scale(dir, clampedDist));
  // Law of cosines: distance from root to the mid joint's projection.
  const a = (length1 * length1 - length2 * length2 +
    clampedDist * clampedDist) / (2 * clampedDist);
  const h = Math.sqrt(Math.max(0, length1 * length1 - a * a));
  let pole = sub(poleDirection, scale(dir, dot(poleDirection, dir)));
  if (length(pole) < 1e-6) {
    const helper = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    pole = sub(helper, scale(dir, dot(helper, dir)));
  }
  pole = normalize(pole);
  const mid = add(add(rootPos, scale(dir, a)), scale(pole, h));
  return { mid, end, reached: dist <= maxReach && dist >= minReach,
    clampedTarget: end };
}

/** Apply two-bone IK to a pose (in character-root space): rewrites the
 *  upper/lower joint quaternions so the chain end reaches `target`.
 *  chain = { upper, lower, end, parent } joint names; lengths from rig.
 *  Returns the solve result. The pose object is mutated and returned. */
export function applyTwoBoneIK(rigInput, pose, chain, target,
  poleDirection = [0, 0, 1]) {
  const { lengths } = rigJoints(rigInput);
  const transforms = computeJointTransforms(rigInput, pose);
  const rootPos = transforms[chain.upper].position;
  const l1 = chain.length1 ?? lengths.thigh;
  const l2 = chain.length2 ?? lengths.shin;
  const solved = solveTwoBoneIK(rootPos, target, l1, l2, poleDirection);
  const parentQuat = transforms[chain.parent]?.quaternion || qIdentity();
  const upperWorld = boneQuaternion(sub(solved.mid, rootPos), poleDirection);
  const lowerWorld = boneQuaternion(sub(solved.end, solved.mid), poleDirection);
  pose.quats[chain.upper] = qNormalize(qMul(qInverse(parentQuat), upperWorld));
  pose.quats[chain.lower] = qNormalize(qMul(qInverse(upperWorld), lowerWorld));
  if (chain.end) {
    // Keep the end effector (foot/hand) level with the character root.
    pose.quats[chain.end] = qNormalize(qMul(qInverse(lowerWorld), qIdentity()));
  }
  return solved;
}

const LEG_CHAINS = {
  L: { upper: 'thighL', lower: 'shinL', end: 'footL', parent: 'pelvis' },
  R: { upper: 'thighR', lower: 'shinR', end: 'footR', parent: 'pelvis' },
};

/** Gait foot target in character-root space for one foot.
 *  phase 0..1 (0 = foot strike). During stance the foot travels backward
 *  at ground speed (no skating when phase rate matches speed); during
 *  swing it lifts and returns forward. groundY is root-local ground. */
export function strideLength(speed, rigInput = {}) {
  const { lengths } = rigJoints(rigInput);
  const legReach = lengths.thigh + lengths.shin;
  return clamp(Math.abs(speed) * 0.32, 0.12, legReach * 0.60);
}

export function gaitFootTarget({ phase, speed, stanceWidth, side,
  groundY = 0, lift = 0.16, stride: strideOverride }) {
  const stride = strideOverride ?? clamp(Math.abs(speed) * 0.36, 0.12, 1.1);
  const p = ((phase % 1) + 1) % 1;
  const stance = 0.58;
  let z, y;
  if (p < stance) {
    z = stride * (0.5 - p / stance);
    y = groundY;
  } else {
    const t = (p - stance) / (1 - stance);
    const eased = t * t * (3 - 2 * t);
    z = stride * (-0.5 + eased);
    y = groundY + Math.sin(t * Math.PI) * lift *
      clamp(Math.abs(speed) / 2.2, 0.35, 1.4);
  }
  return [side * stanceWidth * 0.5, y, z];
}

/** Plant both feet: IK legs to gait targets (locomotion) or rest stance
 *  (idle), honouring per-foot ground height for terrain. `groundHeightAt`
 *  receives root-local [x,z] and returns root-local ground Y. */
export function applyFootPlacement(rigInput, pose, opts = {}) {
  const rig = normalizeRig(rigInput);
  const { lengths } = rigJoints(rig);
  const speed = opts.speed || 0;
  const phase = opts.phase || 0;
  const groundAt = opts.groundHeightAt || (() => opts.groundY || 0);
  const results = {};
  for (const side of ['L', 'R']) {
    const s = side === 'L' ? -1 : 1;
    const footPhase = phase + (side === 'R' ? 0.5 : 0);
    let target;
    if (Math.abs(speed) > 0.12) {
      target = gaitFootTarget({ phase: footPhase, speed,
        stanceWidth: rig.stanceWidth * rig.heightScale, side: s,
        groundY: 0, lift: opts.lift, stride: strideLength(speed, rig) });
      target[1] += groundAt([target[0], target[2]]);
    } else {
      const x = s * rig.stanceWidth * 0.5 * rig.heightScale;
      target = [x, groundAt([x, 0.02]), 0.02];
    }
    // Ankle sits ankle-height above the sole target.
    target[1] += lengths.ankle;
    results[side] = applyTwoBoneIK(rig, pose, {
      ...LEG_CHAINS[side], length1: lengths.thigh, length2: lengths.shin,
    }, target, [0, 0, 1]);
    results[side].target = target;
  }
  return results;
}

// ---------------------------------------------------------- procedural clips
// Each clip samples a pose from normalized time. Locomotion clips take a
// phase (0..1); one-shot clips take t (0..1 over their duration).

const TAU = Math.PI * 2;
const easeInOut = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const pulse = (t, start, peak, end) => t <= start || t >= end ? 0
  : t < peak ? easeInOut((t - start) / (peak - start))
    : 1 - easeInOut((t - peak) / (end - peak));

function armPose(side, swing, bend, raise = 0) {
  const s = side === 'L' ? -1 : 1;
  return {
    [`clavicle${side}`]: qz(s * (0.06 + raise * 0.2)),
    [`upperArm${side}`]: qCompose(qx(swing), qz(s * (0.10 + raise))),
    [`forearm${side}`]: qx(-bend),
    [`hand${side}`]: qx(-0.12),
  };
}

export function idlePose(time, rigInput = {}) {
  const rig = normalizeRig(rigInput);
  const breath = Math.sin(time * 1.7);
  const sway = Math.sin(time * 0.53);
  const robot = rig.style === 'robot';
  return {
    quats: {
      pelvis: qCompose(qy(sway * 0.03), qz(Math.sin(time * 0.41) * 0.02)),
      spine: qx(0.03 + breath * 0.012),
      chest: qCompose(qx(breath * 0.02), qy(Math.sin(time * 0.37) * 0.05)),
      neck: qy(Math.sin(time * 0.29) * (robot ? 0.08 : 0.16)),
      head: qCompose(qy(Math.sin(time * 0.23 + 1.2) * (robot ? 0.1 : 0.2)),
        qx(0.04 + Math.sin(time * 0.61) * 0.03)),
      ...armPose('L', Math.sin(time * 1.7) * 0.05, 0.28 + breath * 0.04),
      ...armPose('R', Math.sin(time * 1.7 + Math.PI) * 0.05, 0.28 - breath * 0.04),
    },
    rootOffset: [sway * 0.012, -0.035 + breath * 0.008, 0], // soft knees
  };
}

function locomotionPose(phase, intensity, rig) {
  // intensity 0 = walk, 1 = run. Legs are finished by foot IK in the
  // animator; the FK here is the fallback / upper-body driver.
  const swing = Math.sin(phase * TAU);
  const swing2 = Math.sin(phase * TAU + Math.PI);
  const armSwing = lerp(0.55, 0.95, intensity);
  const lean = lerp(0.06, 0.24, intensity);
  const bobAmp = lerp(0.035, 0.085, intensity);
  const bob = Math.abs(Math.sin(phase * TAU)) * bobAmp * 0.75 -
    bobAmp * (0.22 + intensity * 0.35);
  const hipSwing = lerp(0.5, 0.85, intensity);
  const kneeLift = lerp(0.65, 1.5, intensity);
  const knee = (p) => Math.max(0, Math.sin(p * TAU - 0.7)) * kneeLift +
    lerp(0.08, 0.25, intensity);
  return {
    quats: {
      pelvis: qCompose(qy(swing * lerp(0.07, 0.12, intensity)),
        qz(swing2 * 0.035), qx(lean * 0.4)),
      spine: qx(lean * 0.55),
      chest: qCompose(qy(-swing * lerp(0.09, 0.16, intensity)), qx(lean * 0.5)),
      neck: qx(-lean * 0.7),
      head: qCompose(qx(-lean * 0.35), qy(swing * 0.04)),
      ...armPose('L', swing2 * armSwing, lerp(0.5, 1.15, intensity) +
        Math.max(0, swing) * 0.3),
      ...armPose('R', swing * armSwing, lerp(0.5, 1.15, intensity) +
        Math.max(0, swing2) * 0.3),
      thighL: qx(-swing * hipSwing), thighR: qx(-swing2 * hipSwing),
      shinL: qx(knee(phase)), shinR: qx(knee(phase + 0.5)),
      footL: qx(swing * 0.35), footR: qx(swing2 * 0.35),
    },
    rootOffset: [0, bob, 0],
  };
}
export const walkPose = (phase, rig = {}) =>
  locomotionPose(phase, 0, normalizeRig(rig));
export const runPose = (phase, rig = {}) =>
  locomotionPose(phase, 1, normalizeRig(rig));

/** Turning in place: stepping shuffle, direction -1 left / +1 right. */
export function turnPose(phase, direction = 1) {
  const step = Math.sin(phase * TAU);
  const base = idlePose(phase * 2.2, {});
  base.quats.pelvis = qCompose(qy(direction * 0.22), qz(step * 0.05));
  base.quats.chest = qy(direction * 0.34);
  base.quats.head = qy(direction * 0.2);
  base.quats.thighL = qx(-Math.max(0, step) * 0.42);
  base.quats.thighR = qx(-Math.max(0, -step) * 0.42);
  base.quats.shinL = qx(Math.max(0, step) * 0.55);
  base.quats.shinR = qx(Math.max(0, -step) * 0.55);
  base.quats.upperArmL = qCompose(qx(step * 0.3), qz(-0.28));
  base.quats.upperArmR = qCompose(qx(-step * 0.3), qz(0.28));
  base.rootOffset = [0, Math.abs(step) * 0.03, 0];
  return base;
}

/** Talk / interact gesture: open-hand emphasis, head nods, slight bow. */
export function interactPose(t, rig = {}) {
  const base = idlePose(t * 3.1, rig);
  const gesture = pulse(t, 0.05, 0.4, 0.95);
  const wave = Math.sin(t * TAU * 2.2) * gesture;
  base.quats.chest = qCompose(qx(0.10 * gesture), qy(0.12 * gesture));
  base.quats.head = qCompose(qx(0.16 * gesture + Math.sin(t * TAU * 2) * 0.05 * gesture),
    qy(0.1 * wave));
  base.quats.upperArmR = qCompose(qx(-0.85 * gesture), qz(0.35 * gesture));
  base.quats.forearmR = qx(-0.55 * gesture - wave * 0.35);
  base.quats.handR = qz(wave * 0.4);
  base.quats.upperArmL = qCompose(qx(-0.35 * gesture), qz(-0.22 * gesture));
  base.quats.forearmL = qx(-0.7 * gesture);
  base.rootOffset = [0, -0.02 * gesture, 0.03 * gesture];
  return base;
}
export const talkPose = interactPose;

/** Melee / pulse-blade attack: wind-up, strike arc, recover. */
export function attackPose(t, rig = {}) {
  const base = locomotionPose(0.12, 0.25, normalizeRig(rig));
  const wind = pulse(t, 0, 0.3, 0.45);
  const strike = pulse(t, 0.32, 0.52, 0.78);
  const follow = pulse(t, 0.5, 0.68, 1);
  base.quats.pelvis = qCompose(qy(0.45 * wind - 0.55 * strike), qx(0.12 * strike));
  base.quats.chest = qCompose(qy(0.65 * wind - 0.8 * strike),
    qx(-0.12 * wind + 0.34 * strike), qz(-0.18 * strike));
  base.quats.head = qy(-0.3 * wind + 0.35 * strike);
  base.quats.upperArmR = qCompose(
    qx(1.15 * wind - 1.9 * strike - 0.4 * follow), qz(0.55 * wind + 0.25 * strike));
  base.quats.forearmR = qx(-1.5 * wind - 0.15 * strike - 0.6 * follow);
  base.quats.handR = qx(-0.3 * strike);
  base.quats.upperArmL = qCompose(qx(-0.7 * wind + 0.75 * strike), qz(-0.4));
  base.quats.forearmL = qx(-0.9 - 0.5 * strike);
  base.quats.thighL = qx(-0.35 * strike - 0.1);
  base.quats.thighR = qx(0.3 * strike + 0.08);
  base.quats.shinL = qx(0.45 * strike + 0.15);
  base.quats.shinR = qx(0.2);
  base.rootOffset = [0, -0.07 * wind - 0.04 * strike, 0.16 * strike];
  return base;
}

/** Block / guard: both forearms raised, braced stance. */
export function blockPose(t, rig = {}) {
  const base = idlePose(t * 2, rig);
  const raise = easeInOut(clamp(t * 3.2, 0, 1)) *
    (1 - easeInOut(clamp((t - 0.78) / 0.22, 0, 1)));
  const brace = Math.sin(clamp(t, 0, 1) * Math.PI);
  base.quats.pelvis = qCompose(qy(0.28 * raise), qx(0.14 * raise));
  base.quats.chest = qCompose(qy(0.34 * raise), qx(0.2 * raise));
  base.quats.head = qx(0.18 * raise);
  base.quats.upperArmL = qCompose(qx(-1.05 * raise), qz(-0.3 * raise));
  base.quats.forearmL = qx(-1.85 * raise);
  base.quats.upperArmR = qCompose(qx(-0.85 * raise), qz(0.42 * raise));
  base.quats.forearmR = qx(-2.0 * raise);
  base.quats.thighL = qx(-0.3 * brace);
  base.quats.thighR = qx(0.22 * brace);
  base.quats.shinL = qx(0.4 * brace);
  base.quats.shinR = qx(0.28 * brace);
  base.rootOffset = [0, -0.09 * brace, -0.04 * brace];
  return base;
}

/** Hit reaction: recoil, stagger, recover. */
export function hitPose(t, rig = {}) {
  const base = idlePose(t * 2.4, rig);
  const recoil = pulse(t, 0, 0.16, 0.62);
  const stagger = pulse(t, 0.1, 0.42, 1);
  base.quats.pelvis = qCompose(qx(-0.22 * recoil), qz(0.16 * stagger));
  base.quats.chest = qCompose(qx(-0.38 * recoil), qy(0.3 * recoil), qz(0.2 * stagger));
  base.quats.head = qCompose(qx(-0.42 * recoil), qz(0.24 * stagger));
  base.quats.upperArmL = qCompose(qx(0.7 * recoil), qz(-0.75 * recoil));
  base.quats.upperArmR = qCompose(qx(0.55 * recoil), qz(0.85 * recoil));
  base.quats.forearmL = qx(-0.4 - 0.7 * recoil);
  base.quats.forearmR = qx(-0.4 - 0.9 * recoil);
  base.quats.thighL = qx(0.34 * stagger);
  base.quats.thighR = qx(-0.2 * stagger);
  base.quats.shinL = qx(0.3 * stagger);
  base.rootOffset = [0.05 * stagger, -0.05 * recoil, -0.14 * recoil];
  return base;
}

export const CHARACTER_CLIPS = Object.freeze({
  idle: { duration: Infinity, loop: true, sample: (t, rig) => idlePose(t, rig) },
  walk: { duration: Infinity, loop: true, sample: (phase, rig) => walkPose(phase, rig) },
  run: { duration: Infinity, loop: true, sample: (phase, rig) => runPose(phase, rig) },
  turn: { duration: Infinity, loop: true, sample: (phase) => turnPose(phase, 1) },
  interact: { duration: 1.6, loop: false, sample: (t, rig) => interactPose(t, rig) },
  talk: { duration: 1.6, loop: false, sample: (t, rig) => interactPose(t, rig) },
  attack: { duration: 0.62, loop: false, sample: (t, rig) => attackPose(t, rig) },
  block: { duration: 0.85, loop: false, sample: (t, rig) => blockPose(t, rig) },
  hit: { duration: 0.7, loop: false, sample: (t, rig) => hitPose(t, rig) },
});
export const ACTION_NAMES = Object.freeze(
  ['interact', 'talk', 'attack', 'block', 'hit']);

// ------------------------------------------------------------ state machine

/** Animation state machine: locomotion (idle/walk/run blended by speed,
 *  turn-in-place overlay) + one-shot actions with crossfades. Foot IK is
 *  applied to the final pose unless disabled. Deterministic given dt. */
export class CharacterAnimator {
  constructor(rigInput = {}, opts = {}) {
    this.rig = normalizeRig(rigInput);
    this.time = 0;
    this.phase = opts.phase || 0;
    this.speed = 0;
    this.turnRate = 0;
    this.state = 'idle';
    this.action = null; // { name, t, duration }
    this.fadeFrom = null;
    this.fadeT = 1;
    this.fadeDuration = opts.fadeDuration ?? 0.18;
    this.footIk = opts.footIk !== false;
    this.groundHeightAt = opts.groundHeightAt || null;
    this.pose = idlePose(0, this.rig);
    this.lastInput = {};
  }

  /** Queue a one-shot action; returns false for unknown names. */
  play(name) {
    if (!ACTION_NAMES.includes(name)) return false;
    this.fadeFrom = this.pose;
    this.fadeT = 0;
    this.action = { name, t: 0, duration: CHARACTER_CLIPS[name].duration };
    this.state = name;
    return true;
  }
  get busy() { return !!this.action; }

  locomotionPose() {
    const speed = Math.abs(this.speed);
    const idle = idlePose(this.time, this.rig);
    let pose;
    if (speed < 0.12) {
      pose = idle;
      this.state = this.action ? this.state : 'idle';
    } else if (speed < 2.3) {
      const walkWeight = clamp((speed - 0.12) / 0.55, 0, 1);
      pose = blendPoses(idle, walkPose(this.phase, this.rig), walkWeight);
      this.state = this.action ? this.state : 'walk';
    } else {
      const runWeight = clamp((speed - 2.3) / 1.6, 0, 1);
      pose = blendPoses(walkPose(this.phase, this.rig),
        runPose(this.phase, this.rig), runWeight);
      this.state = this.action ? this.state : 'run';
    }
    // Turn-in-place overlay when rotating without travelling.
    if (speed < 0.6 && Math.abs(this.turnRate) > 0.55) {
      const weight = clamp((Math.abs(this.turnRate) - 0.55) / 1.1, 0, 0.9);
      pose = blendPoses(pose,
        turnPose(this.phase * 1.6, Math.sign(this.turnRate)), weight);
      if (!this.action) this.state = 'turn';
    }
    return pose;
  }

  /** Advance; input = { speed, turnRate, groundHeightAt, footIk }.
   *  Returns the final pose (also stored on .pose). */
  update(dt, input = {}) {
    const step = clamp(dt || 0, 0, 0.25);
    this.time += step;
    this.speed = input.speed ?? this.speed;
    this.turnRate = input.turnRate ?? 0;
    if (input.groundHeightAt !== undefined) {
      this.groundHeightAt = input.groundHeightAt;
    }
    this.lastInput = input;
    // Stride-synced phase: phase rate follows ground speed so stance
    // feet travel backward at matching speed (foot targets assume this).
    const speed = Math.abs(this.speed);
    if (speed > 0.12) {
      const stride = strideLength(speed, this.rig);
      this.phase = (this.phase + step * speed * 0.58 / stride) % 1;
    } else if (Math.abs(this.turnRate) > 0.55) {
      this.phase = (this.phase + step * 0.9) % 1;
    }

    let target;
    if (this.action) {
      this.action.t += step;
      const t = clamp(this.action.t / this.action.duration, 0, 1);
      target = CHARACTER_CLIPS[this.action.name].sample(t, this.rig);
      this.state = this.action.name;
      if (this.action.t >= this.action.duration) {
        this.fadeFrom = target;
        this.fadeT = 0;
        this.action = null;
      }
    } else {
      target = this.locomotionPose();
    }

    if (this.fadeFrom && this.fadeT < 1) {
      this.fadeT = clamp(this.fadeT + step / this.fadeDuration, 0, 1);
      target = blendPoses(this.fadeFrom, target, easeInOut(this.fadeT));
      if (this.fadeT >= 1) this.fadeFrom = null;
    }

    const useIk = (input.footIk ?? this.footIk) && !this.action;
    if (useIk) {
      this.footResults = applyFootPlacement(this.rig, target, {
        speed: this.speed, phase: this.phase,
        groundHeightAt: this.groundHeightAt || undefined,
      });
    }
    this.pose = target;
    return target;
  }
}

// ------------------------------------------------------------- rig presets

export const CHARACTER_RIG_PRESETS = Object.freeze({
  warden: { label: 'Warden of the Sanctum', rig: {
    style: 'warden', heightScale: 1.16, bulk: 1.08, shoulderWidth: 0.54,
    primaryColor: [0.42, 0.34, 0.66], secondaryColor: [0.55, 0.14, 0.20],
    accentColor: [0.98, 0.70, 0.26], emissiveColor: [1.0, 0.72, 0.30],
    crest: true, cape: true, staff: true } },
  guard: { label: 'Sanctum Guard', rig: {
    style: 'humanoid', heightScale: 1.04, bulk: 1.05,
    primaryColor: [0.40, 0.38, 0.62], secondaryColor: [0.48, 0.13, 0.20],
    accentColor: [0.92, 0.64, 0.24], emissiveColor: [0.35, 0.85, 0.9] } },
  acolyte: { label: 'Acolyte', rig: {
    style: 'humanoid', heightScale: 0.96, bulk: 0.88, headScale: 1.06,
    primaryColor: [0.24, 0.48, 0.52], secondaryColor: [0.16, 0.26, 0.38],
    accentColor: [0.55, 0.9, 0.85], hairColor: [0.30, 0.16, 0.36] } },
  robot: { label: 'Meridian Robot', rig: {
    style: 'robot', heightScale: 1.02, bulk: 1.14, shoulderWidth: 0.52,
    primaryColor: [0.52, 0.55, 0.66], secondaryColor: [0.26, 0.28, 0.42],
    accentColor: [0.85, 0.62, 0.24], emissiveColor: [0.25, 0.85, 0.92],
    crest: true } },
  sentinel: { label: 'Feral Sentinel', rig: {
    style: 'robot', heightScale: 1.08, bulk: 1.22, shoulderWidth: 0.58,
    armLength: 0.78, headScale: 0.9,
    primaryColor: [0.58, 0.30, 0.32], secondaryColor: [0.30, 0.12, 0.16],
    accentColor: [0.75, 0.35, 0.22], emissiveColor: [1.0, 0.30, 0.22],
    crest: true } },
  wanderer: { label: 'Wanderer (player)', rig: {
    style: 'humanoid', heightScale: 1.0, bulk: 0.98,
    primaryColor: [0.30, 0.52, 0.70], secondaryColor: [0.16, 0.26, 0.44],
    accentColor: [0.95, 0.70, 0.28], emissiveColor: [0.35, 0.85, 0.95] } },
});
export function characterRigPreset(id, overrides = {}) {
  const entry = CHARACTER_RIG_PRESETS[id];
  if (!entry) throw new Error(`Unknown character rig preset "${id}"`);
  return normalizeRig({ ...entry.rig, ...overrides });
}

// ---------------------------------------------------- segmented characters

const LEGACY_JOINT_ENTITY_NAMES = {
  chest: 'torso', head: 'head',
  upperArmL: 'shoulder-L', upperArmR: 'shoulder-R',
  forearmL: 'elbow-L', forearmR: 'elbow-R',
  thighL: 'hip-L', thighR: 'hip-R', shinL: 'knee-L', shinR: 'knee-R',
};
export const jointEntityName = (joint) =>
  LEGACY_JOINT_ENTITY_NAMES[joint] || `joint-${joint}`;

// Shared geometry + material caches: identical rigs share part geometry
// and materials so the renderer's instanced batching merges character
// parts across the whole scene instead of one draw call per part.
let sharedPartGeometries = null;
function partGeometries() {
  if (!sharedPartGeometries) {
    sharedPartGeometries = {
      bevel: geo.beveledBox(0.10), box: geo.box(),
      sphere: geo.sphere(0.5, 24, 16), cyl: geo.cylinder(0.5, 1, 18),
      cone: geo.cone(0.5, 1, 14), octa: geo.octahedron(0.5),
      torus: geo.torus(0.5, 0.045, 32, 8),
    };
  }
  return sharedPartGeometries;
}
const materialCache = new Map();
function characterMaterials(rig) {
  const key = JSON.stringify([rig.style, rig.primaryColor,
    rig.secondaryColor, rig.accentColor, rig.skinColor, rig.hairColor,
    rig.emissiveColor, rig.bodyPreset, rig.clothPreset, rig.trimPreset]);
  if (materialCache.has(key)) return materialCache.get(key);
  const safePreset = (id, overrides) => {
    try { return createMaterialPreset(id, overrides); }
    catch { return material(overrides); }
  };
  const mats = {
    body: safePreset(rig.bodyPreset, {
      name: 'character-body', baseColor: rig.primaryColor,
      secondaryColor: rig.secondaryColor, outlinePixels: 1.45 }),
    cloth: safePreset(rig.clothPreset, {
      name: 'character-cloth', baseColor: rig.secondaryColor,
      secondaryColor: rig.secondaryColor.map((v) => v * 0.55),
      outlinePixels: 1.3 }),
    trim: safePreset(rig.trimPreset, {
      name: 'character-trim', baseColor: rig.accentColor,
      outlinePixels: 1.2 }),
    skin: safePreset('cel-skin', {
      name: 'character-skin', baseColor: rig.skinColor, outlinePixels: 1.35 }),
    hair: material({ name: 'character-hair', surfaceStyle: 'plain',
      baseColor: rig.hairColor,
      secondaryColor: rig.hairColor.map((v) => v * 0.5),
      roughness: 0.62, outlinePixels: 1.3 }),
    dark: safePreset('weathered-steel', {
      name: 'character-dark', baseColor: [0.24, 0.23, 0.34],
      secondaryColor: [0.12, 0.11, 0.20], outlinePixels: 1.25 }),
    glow: material({ name: 'character-glow', surfaceStyle: 'energy',
      baseColor: rig.emissiveColor, secondaryColor: rig.emissiveColor,
      emissiveColor: rig.emissiveColor, emissiveStrength: 1.35,
      emissivePulse: 0.35, diffuseBands: 0, outline: false }),
  };
  materialCache.set(key, mats);
  return mats;
}

/** Build a detailed segmented character into the world. Returns a
 *  controller { root, rig, animator, joints, update(dt, input), play }.
 *  Joint pivot entities carry legacy figure names (shoulder-L, elbow-L,
 *  hip-L, knee-L, torso, head) so Studio figure tooling keeps working. */
export function buildCharacter(world, opts = {}) {
  const rig = normalizeRig(opts.rig || {});
  const { joints: jointDefs, lengths } = rigJoints(rig);
  const position = opts.position || [0, 0, 0];
  const root = world.createEntity(opts.name || 'character', {
    position: [...position],
    quaternion: qAxisAngle([0, 1, 0], opts.yaw || 0),
    components: {
      figure: {
        phase: opts.phase || 0, gaitSpeed: 1, baseY: position[1],
        rig: serializeRig(rig), role: opts.role || rig.style,
      },
      character: opts.role || rig.style,
    },
  });
  const mats = characterMaterials(rig);
  const hs = rig.heightScale, bulk = rig.bulk;
  const { bevel, box, sphere, cyl, cone, octa, torus } = partGeometries();

  const jointEntities = {};
  for (const def of jointDefs) {
    if (def.name === 'root') { jointEntities.root = root; continue; }
    jointEntities[def.name] = world.createEntity(jointEntityName(def.name), {
      parent: jointEntities[def.parent], position: [...def.offset],
    });
  }
  const part = (joint, name, geometry, mat, pos, scale, opts2 = {}) =>
    world.createEntity(name, { parent: jointEntities[joint], geometry,
      material: mat, position: pos, scale, instanced: true, ...opts2 });
  const robot = rig.style === 'robot';
  const bodyMat = robot ? mats.body : mats.body;
  const limbMat = robot ? mats.dark : mats.cloth;
  const headMat = robot ? mats.body : mats.skin;

  // Pelvis + belt + tassets (+ warden skirt).
  part('pelvis', 'pelvis-armor', bevel, bodyMat, [0, 0.02 * hs, 0],
    [0.46 * bulk * hs, 0.30 * hs, 0.34 * bulk * hs]);
  part('pelvis', 'belt', torus, mats.trim, [0, 0.15 * hs, 0],
    [0.52 * bulk * hs, 0.55 * hs, 0.52 * bulk * hs],
    { quaternion: qx(Math.PI / 2) });
  part('pelvis', 'belt-gem', octa, mats.glow, [0, 0.13 * hs, 0.20 * bulk * hs],
    [0.16 * hs, 0.22 * hs, 0.10 * hs], { castShadow: false });
  for (const s of [-1, 1]) {
    part('pelvis', 'tasset', bevel, mats.cloth,
      [s * 0.27 * bulk * hs, -0.14 * hs, 0.02],
      [0.20 * hs, 0.34 * hs, 0.30 * bulk * hs],
      { quaternion: qz(s * 0.16) });
  }
  if (rig.cape) {
    part('pelvis', 'skirt', cone, mats.cloth, [0, -0.30 * hs, -0.03],
      [0.78 * bulk * hs, 0.72 * hs, 0.72 * bulk * hs],
      { quaternion: qx(Math.PI) });
  }
  // Spine + chest assembly.
  part('spine', 'abdomen', cyl, limbMat, [0, lengths.torso * 0.18, 0],
    [0.36 * bulk * hs, lengths.torso * 0.42, 0.30 * bulk * hs]);
  part('chest', 'chest-armor', bevel, bodyMat, [0, lengths.torso * 0.16, 0],
    [0.58 * bulk * hs, lengths.torso * 0.62, 0.40 * bulk * hs]);
  part('chest', 'chest-plate', bevel, mats.trim,
    [0, lengths.torso * 0.20, 0.21 * bulk * hs],
    [0.42 * bulk * hs, lengths.torso * 0.44, 0.09 * hs]);
  part('chest', 'chest-core', octa, mats.glow,
    [0, lengths.torso * 0.22, 0.27 * bulk * hs],
    [0.20 * hs, 0.30 * hs, 0.12 * hs], { castShadow: false });
  part('chest', 'backpack', bevel, mats.dark,
    [0, lengths.torso * 0.18, -0.26 * bulk * hs],
    [0.40 * bulk * hs, lengths.torso * 0.52, 0.16 * hs]);
  part('chest', 'collar', torus, mats.trim, [0, lengths.torso * 0.40, 0],
    [0.40 * bulk * hs, 0.42 * hs, 0.40 * bulk * hs],
    { quaternion: qx(Math.PI / 2) });
  if (rig.cape) {
    part('chest', 'cape', box, mats.cloth, [0, -lengths.torso * 0.35, -0.30 * bulk * hs],
      [0.62 * bulk * hs, lengths.torso * 1.7, 0.045 * hs],
      { quaternion: qx(0.10) });
  }
  // Neck + head: face, visor/eyes, hair or robot crest/antenna.
  part('neck', 'neck', cyl, headMat, [0, 0.05 * hs, 0],
    [0.17 * hs, 0.20 * hs, 0.17 * hs]);
  const headR = 0.21 * hs * rig.headScale;
  part('head', 'head', sphere, headMat, [0, headR * 0.92, 0],
    [headR * 1.72, headR * 2.05, headR * 1.86]);
  part('head', 'jaw', bevel, headMat, [0, headR * 0.28, headR * 0.34],
    [headR * 1.05, headR * 0.72, headR * 1.0]);
  if (robot) {
    part('head', 'visor', box, mats.glow, [0, headR * 1.05, headR * 0.82],
      [headR * 1.25, headR * 0.34, headR * 0.22], { castShadow: false });
    part('head', 'antenna', cyl, mats.trim, [headR * 0.72, headR * 2.05, -headR * 0.2],
      [0.035 * hs, headR * 1.5, 0.035 * hs]);
    part('head', 'antenna-tip', octa, mats.glow,
      [headR * 0.72, headR * 2.85, -headR * 0.2],
      [0.11 * hs, 0.16 * hs, 0.11 * hs], { castShadow: false });
  } else {
    for (const s of [-1, 1]) {
      part('head', 'eye', sphere, mats.dark,
        [s * headR * 0.36, headR * 1.02, headR * 0.86],
        [headR * 0.20, headR * 0.26, headR * 0.12], { castShadow: false });
      part('head', 'ear', sphere, headMat, [s * headR * 0.88, headR * 0.92, 0],
        [headR * 0.22, headR * 0.42, headR * 0.30]);
    }
    part('head', 'hair', sphere, mats.hair, [0, headR * 1.28, -headR * 0.24],
      [headR * 1.86, headR * 1.55, headR * 1.95]);
    part('head', 'hair-tail', cone, mats.hair, [0, headR * 0.55, -headR * 0.95],
      [headR * 0.75, headR * 1.9, headR * 0.75],
      { quaternion: qx(Math.PI + 0.35) });
  }
  if (rig.crest) {
    part('head', 'crest', box, mats.trim, [0, headR * 2.15, -headR * 0.15],
      [0.05 * hs, headR * 1.15, headR * 1.7]);
    part('head', 'crest-gem', octa, mats.glow, [0, headR * 1.72, headR * 0.72],
      [0.10 * hs, 0.15 * hs, 0.08 * hs], { castShadow: false });
  }
  // Arms + legs.
  for (const side of ['L', 'R']) {
    const s = side === 'L' ? -1 : 1;
    part(`clavicle${side}`, 'pauldron', sphere, bodyMat,
      [s * 0.10 * hs, 0.05 * hs, 0],
      [0.34 * bulk * hs, 0.30 * hs, 0.36 * bulk * hs]);
    part(`clavicle${side}`, 'pauldron-trim', torus, mats.trim,
      [s * 0.11 * hs, -0.04 * hs, 0], [0.30 * hs, 0.30 * hs, 0.30 * hs],
      { quaternion: qz(Math.PI / 2) });
    part(`upperArm${side}`, 'upper-arm', cyl, limbMat,
      [0, -lengths.upperArm * 0.5, 0],
      [0.20 * bulk * hs, lengths.upperArm, 0.20 * bulk * hs]);
    part(`upperArm${side}`, 'arm-plate', bevel, bodyMat,
      [s * 0.09 * bulk * hs, -lengths.upperArm * 0.42, 0],
      [0.09 * hs, lengths.upperArm * 0.62, 0.22 * bulk * hs]);
    part(`forearm${side}`, 'forearm', cyl, robot ? mats.body : mats.skin,
      [0, -lengths.forearm * 0.5, 0],
      [0.17 * bulk * hs, lengths.forearm, 0.17 * bulk * hs]);
    part(`forearm${side}`, 'forearm-guard', bevel, bodyMat,
      [0, -lengths.forearm * 0.45, 0.07 * hs],
      [0.20 * bulk * hs, lengths.forearm * 0.66, 0.10 * hs]);
    part(`forearm${side}`, 'forearm-glow', box, mats.glow,
      [0, -lengths.forearm * 0.45, 0.13 * hs],
      [0.05 * hs, lengths.forearm * 0.5, 0.03 * hs], { castShadow: false });
    part(`hand${side}`, 'hand', bevel, robot ? mats.dark : mats.skin,
      [0, -0.09 * hs, 0], [0.15 * hs, 0.20 * hs, 0.17 * hs]);
    for (let f = -1; f <= 1; f++) {
      part(`hand${side}`, 'finger', robot ? cone : box,
        robot ? mats.trim : mats.skin,
        [f * 0.05 * hs, -0.24 * hs, 0.01],
        [0.04 * hs, 0.13 * hs, 0.045 * hs],
        robot ? { quaternion: qx(Math.PI) } : {});
    }
    part(`thigh${side}`, 'thigh', cyl, limbMat, [0, -lengths.thigh * 0.5, 0],
      [0.25 * bulk * hs, lengths.thigh, 0.25 * bulk * hs]);
    part(`thigh${side}`, 'thigh-plate', bevel, bodyMat,
      [0, -lengths.thigh * 0.42, 0.11 * bulk * hs],
      [0.22 * bulk * hs, lengths.thigh * 0.6, 0.09 * hs]);
    part(`shin${side}`, 'shin', cyl, robot ? mats.body : mats.cloth,
      [0, -lengths.shin * 0.5, 0],
      [0.20 * bulk * hs, lengths.shin, 0.20 * bulk * hs]);
    part(`shin${side}`, 'greave', bevel, bodyMat,
      [0, -lengths.shin * 0.45, 0.09 * bulk * hs],
      [0.20 * bulk * hs, lengths.shin * 0.68, 0.09 * hs]);
    part(`shin${side}`, 'shin-glow', box, mats.glow,
      [0, -lengths.shin * 0.45, 0.15 * bulk * hs],
      [0.045 * hs, lengths.shin * 0.52, 0.03 * hs], { castShadow: false });
    part(`foot${side}`, 'boot', bevel, mats.dark, [0, -lengths.ankle * 0.55, 0.07 * hs],
      [0.19 * bulk * hs, lengths.ankle * 1.05, 0.38 * hs]);
    part(`foot${side}`, 'toe-cap', bevel, mats.trim, [0, -lengths.ankle * 0.62, 0.24 * hs],
      [0.18 * bulk * hs, lengths.ankle * 0.8, 0.12 * hs]);
  }
  if (rig.staff) {
    part('handR', 'staff-shaft', cyl, mats.dark, [0, -0.55 * hs, 0.05],
      [0.055 * hs, 2.3 * hs, 0.055 * hs]);
    part('handR', 'staff-crystal', octa, mats.glow, [0, 0.72 * hs, 0.05],
      [0.24 * hs, 0.42 * hs, 0.24 * hs], { castShadow: false });
    part('handR', 'staff-ring', torus, mats.trim, [0, 0.48 * hs, 0.05],
      [0.30 * hs, 0.30 * hs, 0.30 * hs], { quaternion: qx(Math.PI / 2) });
  }
  const controller = makeCharacterController(root, rig, jointEntities, opts);
  controllerRegistry.set(root, controller);
  controller.applyPose(controller.animator.pose);
  return controller;
}

const controllerRegistry = new WeakMap();
export const getCharacterController = (root) =>
  controllerRegistry.get(root) || null;

function makeCharacterController(root, rig, jointEntities, opts = {}) {
  const animator = new CharacterAnimator(rig, { phase: opts.phase || 0 });
  const controller = {
    root, rig, animator, joints: jointEntities,
    baseY: root.position[1],
    applyPose(pose) {
      for (const [name, entity] of Object.entries(jointEntities)) {
        if (name === 'root') continue;
        entity.quaternion = pose.quats?.[name] || qIdentity();
      }
      root.position[1] = controller.baseY + (pose.rootOffset?.[1] || 0);
    },
    play(name) { return animator.play(name); },
    /** input: { speed, turnRate, position, yaw, groundHeightAtWorld,
     *  groundHeightAt (root-local), footIk } */
    update(dt, input = {}) {
      if (input.position) {
        root.position[0] = input.position[0];
        root.position[2] = input.position[2];
        if (input.position[1] !== undefined) controller.baseY = input.position[1];
      }
      if (input.yaw !== undefined) {
        root.quaternion = qAxisAngle([0, 1, 0], input.yaw);
      }
      let groundHeightAt = input.groundHeightAt;
      if (!groundHeightAt && input.groundHeightAtWorld) {
        const yawQuat = root.quaternion;
        groundHeightAt = ([lx, lz]) => {
          const world = add(root.position, qRotateVec(yawQuat, [lx, 0, lz]));
          return input.groundHeightAtWorld(world[0], world[2]) - controller.baseY;
        };
      }
      const pose = animator.update(dt, { ...input, groundHeightAt });
      controller.applyPose(pose);
      return pose;
    },
  };
  return controller;
}

/** Re-attach a controller to a character root reconstructed from saved
 *  data (Studio load): joints are found by entity name, rig from the
 *  serialized figure component. Returns null for non-character roots. */
export function attachCharacterController(root) {
  const existing = controllerRegistry.get(root);
  if (existing) return existing;
  const figure = root.components?.figure;
  if (!figure?.rig) return null;
  const byName = new Map();
  const walk = (entity) => {
    if (!byName.has(entity.name)) byName.set(entity.name, entity);
    entity.children.forEach(walk);
  };
  walk(root);
  const jointEntities = { root };
  for (const name of JOINT_NAMES) {
    if (name === 'root') continue;
    const entity = byName.get(jointEntityName(name));
    if (!entity) return null;
    jointEntities[name] = entity;
  }
  const controller = makeCharacterController(
    root, deserializeRig(figure.rig), jointEntities,
    { phase: figure.phase || 0 });
  controller.baseY = figure.baseY ?? root.position[1];
  controllerRegistry.set(root, controller);
  return controller;
}

// ------------------------------------------------------- skinned geometry

let nextSkinnedGeometryId = 100000;

/** Generate a skinned tube-mesh character in bind pose. Vertices carry
 *  JOINTS (indices into JOINT_NAMES) + WEIGHTS (two influences, smooth
 *  blend along each bone). Materials/UVs make it a normal cel drawable. */
export function buildSkinnedCharacterGeometry(rigInput = {}) {
  const rig = normalizeRig(rigInput);
  const { lengths } = rigJoints(rig);
  const bind = computeJointTransforms(rig, restPose());
  const jointIndex = new Map(JOINT_NAMES.map((name, i) => [name, i]));
  const hs = rig.heightScale, bulk = rig.bulk;
  const at = (name, dy = 0, dz = 0) => add(bind[name].position, [0, dy, dz]);
  const segments = [
    // [startJoint, startPos, endJoint, endPos, radiusStart, radiusEnd]
    ['pelvis', at('pelvis', -0.10 * hs), 'chest', at('chest', lengths.torso * 0.3),
      0.27 * bulk * hs, 0.31 * bulk * hs],
    ['chest', at('chest', lengths.torso * 0.28), 'neck', at('neck', 0.06 * hs),
      0.30 * bulk * hs, 0.15 * hs],
    ['neck', at('neck', 0.02), 'head', at('head', 0.40 * hs * rig.headScale),
      0.17 * hs * rig.headScale, 0.06 * hs * rig.headScale],
  ];
  for (const side of ['L', 'R']) {
    segments.push(
      [`upperArm${side}`, at(`upperArm${side}`), `forearm${side}`,
        at(`forearm${side}`), 0.115 * bulk * hs, 0.095 * bulk * hs],
      [`forearm${side}`, at(`forearm${side}`), `hand${side}`,
        at(`hand${side}`, -0.16 * hs), 0.09 * bulk * hs, 0.065 * hs],
      [`thigh${side}`, at(`thigh${side}`), `shin${side}`, at(`shin${side}`),
        0.155 * bulk * hs, 0.115 * bulk * hs],
      [`shin${side}`, at(`shin${side}`), `foot${side}`,
        at(`foot${side}`, -lengths.ankle * 0.6, 0.16 * hs),
        0.11 * bulk * hs, 0.085 * hs],
    );
  }
  const positions = [], normals = [], uvs = [], indices = [];
  const joints = [], weights = [];
  const radial = 10, rings = 5;
  for (const [startJoint, start, endJoint, end, r0, r1] of segments) {
    const axis = normalize(sub(end, start));
    const helper = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = normalize(cross(axis, helper));
    const v = normalize(cross(axis, u));
    const base = positions.length / 3;
    for (let ring = 0; ring <= rings; ring++) {
      const t = ring / rings;
      const center = add(start, scale(sub(end, start), t));
      const radius = lerp(r0, r1, t) *
        (1 + Math.sin(t * Math.PI) * 0.12); // gentle muscle/armor bulge
      const blend = easeInOut(t);
      for (let i = 0; i <= radial; i++) {
        const angle = i / radial * TAU;
        const dir = add(scale(u, Math.cos(angle)), scale(v, Math.sin(angle)));
        positions.push(...add(center, scale(dir, radius)));
        normals.push(...dir);
        uvs.push(i / radial, t);
        joints.push(jointIndex.get(startJoint), jointIndex.get(endJoint), 0, 0);
        weights.push(1 - blend, blend, 0, 0);
      }
    }
    for (let ring = 0; ring < rings; ring++) {
      for (let i = 0; i < radial; i++) {
        const a = base + ring * (radial + 1) + i;
        const b = a + radial + 1;
        indices.push(a, a + 1, b, a + 1, b + 1, b); // outward winding
      }
    }
  }
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3) {
    radius = Math.max(radius,
      Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
  }
  return {
    positions, normals, uvs, indices, joints, weights, radius,
    triangleCount: indices.length / 3, __id: nextSkinnedGeometryId++,
    __kind: 'skinned-character', jointNames: [...JOINT_NAMES],
  };
}

/** Skin matrices for a pose: FK(pose) * inverse(FK(rest)), per joint. */
export function computeSkinMatrices(rigInput, pose) {
  const rig = normalizeRig(rigInput);
  const bind = computeJointTransforms(rig, restPose());
  const current = computeJointTransforms(rig, pose || restPose());
  return JOINT_NAMES.map((name) => {
    const inverseBind = mInvert(bind[name].matrix) || mIdentity();
    return mMultiply(current[name].matrix, inverseBind);
  });
}

/** CPU mirror of the vertex-shader skinning (tested headlessly). */
export function skinPoint(point, jointIndices, weights, matrices) {
  const out = [0, 0, 0];
  let total = 0;
  for (let i = 0; i < 4; i++) {
    const w = weights[i] || 0;
    if (!w) continue;
    const transformed = mTransformPoint(matrices[jointIndices[i]], point);
    out[0] += transformed[0] * w;
    out[1] += transformed[1] * w;
    out[2] += transformed[2] * w;
    total += w;
  }
  return total > 0 ? scale(out, 1 / total) : [...point];
}

export const MAX_SKIN_JOINTS = 64;
export function flattenJointMatrices(matrices) {
  const flat = new Float32Array(MAX_SKIN_JOINTS * 16);
  matrices.slice(0, MAX_SKIN_JOINTS).forEach((m, i) => flat.set(m, i * 16));
  for (let i = matrices.length; i < MAX_SKIN_JOINTS; i++) {
    flat.set(mIdentity(), i * 16);
  }
  return flat;
}

/** Skinned-mesh character (single draw, GPU vertex skinning). */
export function buildSkinnedCharacter(world, opts = {}) {
  const rig = normalizeRig(opts.rig || {});
  const position = opts.position || [0, 0, 0];
  const root = world.createEntity(opts.name || 'skinned-character', {
    position: [...position],
    quaternion: qAxisAngle([0, 1, 0], opts.yaw || 0),
    components: { character: opts.role || 'skinned' },
  });
  const mats = characterMaterials(rig);
  const mesh = world.createEntity('skinned-mesh', {
    parent: root, geometry: buildSkinnedCharacterGeometry(rig),
    material: opts.material || mats.body,
  });
  mesh.skin = { jointMatrices: flattenJointMatrices(
    computeSkinMatrices(rig, restPose())) };
  const animator = new CharacterAnimator(rig, { phase: opts.phase || 0 });
  const controller = {
    root, mesh, rig, animator, baseY: position[1],
    play: (name) => animator.play(name),
    update(dt, input = {}) {
      if (input.position) {
        root.position[0] = input.position[0];
        root.position[2] = input.position[2];
        if (input.position[1] !== undefined) controller.baseY = input.position[1];
      }
      if (input.yaw !== undefined) {
        root.quaternion = qAxisAngle([0, 1, 0], input.yaw);
      }
      const pose = animator.update(dt, input);
      mesh.skin.jointMatrices = flattenJointMatrices(
        computeSkinMatrices(rig, pose));
      root.position[1] = controller.baseY + (pose.rootOffset?.[1] || 0);
      return pose;
    },
  };
  controller.update(0, {});
  return controller;
}

// ------------------------------------------------- glTF animation playback
// Parsed clips come from worldkit.js parseGLTF/parseGLB:
// clip = { name, duration, channels: [{ node, path, interpolation,
//          times: [...], values: [...] }] } with TRS paths.

const PATH_COMPONENTS = { translation: 3, rotation: 4, scale: 3 };

function sampleChannelValues(channel, time) {
  const { times, values, interpolation = 'LINEAR', path } = channel;
  const components = PATH_COMPONENTS[path] || channel.components || 1;
  if (!times.length) return null;
  const stride = interpolation === 'CUBICSPLINE' ? components * 3 : components;
  const valueAt = (key) => {
    const offset = key * stride +
      (interpolation === 'CUBICSPLINE' ? components : 0);
    return values.slice(offset, offset + components);
  };
  if (time <= times[0]) return valueAt(0);
  if (time >= times[times.length - 1]) return valueAt(times.length - 1);
  let key = 0;
  while (key < times.length - 2 && times[key + 1] < time) key++;
  const t0 = times[key], t1 = times[key + 1];
  const local = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
  if (interpolation === 'STEP') return valueAt(key);
  const a = valueAt(key), b = valueAt(key + 1);
  if (interpolation === 'CUBICSPLINE') {
    // Cubic Hermite with in/out tangents scaled by key interval.
    const dt = t1 - t0;
    const outTangent = values.slice(key * stride + components * 2,
      key * stride + components * 3);
    const inTangent = values.slice((key + 1) * stride,
      (key + 1) * stride + components);
    const t = local, t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    const result = a.map((value, i) => h00 * value +
      h10 * dt * (outTangent[i] || 0) + h01 * b[i] +
      h11 * dt * (inTangent[i] || 0));
    return path === 'rotation' ? qNormalize(result) : result;
  }
  if (path === 'rotation') return qSlerp(a, b, local);
  return a.map((value, i) => lerp(value, b[i], local));
}

/** Sample a parsed glTF clip. Returns { nodeIndex: {translation?,
 *  rotation?, scale?} }. Morph-weight channels are skipped here (the
 *  parser already warned); they are never silently treated as TRS. */
export function sampleAnimationClip(clip, time, opts = {}) {
  const duration = clip.duration || 0;
  let t = time;
  if (duration > 0) {
    t = opts.loop === false
      ? clamp(t, 0, duration)
      : ((t % duration) + duration) % duration;
  }
  const pose = {};
  for (const channel of clip.channels || []) {
    if (!PATH_COMPONENTS[channel.path]) continue;
    const value = sampleChannelValues(channel, t);
    if (!value) continue;
    pose[channel.node] = pose[channel.node] || {};
    pose[channel.node][channel.path] = value;
  }
  return pose;
}

export function blendAnimationPoses(a, b, t) {
  const out = {};
  const nodes = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const node of nodes) {
    const pa = a?.[node] || {}, pb = b?.[node] || {};
    out[node] = {};
    for (const path of ['translation', 'scale']) {
      if (pa[path] || pb[path]) {
        const fallback = path === 'scale' ? [1, 1, 1] : [0, 0, 0];
        const va = pa[path] || fallback, vb = pb[path] || fallback;
        out[node][path] = va.map((value, i) => lerp(value, vb[i], t));
      }
    }
    if (pa.rotation || pb.rotation) {
      out[node].rotation = qSlerp(
        pa.rotation || qIdentity(), pb.rotation || qIdentity(), t);
    }
  }
  return out;
}

/** Clip player with crossfades for imported glTF animations. */
export class GltfAnimator {
  constructor(clips = []) {
    this.clips = clips;
    this.current = null; // { clip, time, loop, speed }
    this.fadeFrom = null; // { pose, t, duration }
    this.pose = {};
  }
  play(nameOrIndex, opts = {}) {
    const clip = typeof nameOrIndex === 'number'
      ? this.clips[nameOrIndex]
      : this.clips.find((c) => c.name === nameOrIndex);
    if (!clip) return false;
    if (this.current && (opts.fade ?? 0.25) > 0) {
      this.fadeFrom = { pose: this.pose, t: 0, duration: opts.fade ?? 0.25 };
    }
    this.current = { clip, time: opts.time || 0,
      loop: opts.loop !== false, speed: opts.speed ?? 1 };
    return true;
  }
  update(dt) {
    if (!this.current) return this.pose;
    this.current.time += dt * this.current.speed;
    let pose = sampleAnimationClip(this.current.clip, this.current.time,
      { loop: this.current.loop });
    if (this.fadeFrom) {
      this.fadeFrom.t += dt;
      const t = clamp(this.fadeFrom.t / this.fadeFrom.duration, 0, 1);
      pose = blendAnimationPoses(this.fadeFrom.pose, pose, easeInOut(t));
      if (t >= 1) this.fadeFrom = null;
    }
    this.pose = pose;
    return pose;
  }
}

/** Recompute GPU skin matrices for every skinned entity under root.
 *  Requires world matrices to be current (world.updateTransforms()).
 *  skinMatrix = inverse(meshWorld) * jointWorld * inverseBindMatrix,
 *  matching the renderer's model * skin * position order. */
export function updateSkinMatrices(root) {
  let updated = 0;
  const walk = (entity) => {
    if (entity.skin?.joints) {
      const inverseMesh = entity.worldMatrix
        ? (mInvert(entity.worldMatrix) || mIdentity()) : mIdentity();
      const matrices = entity.skin.joints.map((jointEntity, i) => {
        const jointWorld = jointEntity?.worldMatrix || mIdentity();
        const inverseBind = entity.skin.inverseBindMatrices?.[i] ||
          mIdentity();
        return mMultiply(inverseMesh, mMultiply(jointWorld, inverseBind));
      });
      entity.skin.jointMatrices = flattenJointMatrices(matrices);
      updated++;
    }
    entity.children.forEach(walk);
  };
  walk(root);
  return updated;
}

/** Instantiate a parsed glTF/GLB asset: node hierarchy, mesh primitives,
 *  skins (joint entities + inverse bind matrices) and an animation
 *  player. Returns { root, nodeEntities, animator, update(dt), warnings }.
 *  update() applies the clip pose, refreshes transforms and skin
 *  matrices; pass { updateTransforms: false } if the caller owns that. */
export function instantiateGLTF(world, parsed, opts = {}) {
  const root = world.createEntity(opts.name || 'gltf-import', {
    position: opts.position ? [...opts.position] : [0, 0, 0],
    quaternion: qAxisAngle([0, 1, 0], opts.yaw || 0),
    scale: opts.scale ? [...opts.scale] : [1, 1, 1],
    components: { character: 'gltf' },
  });
  const nodeEntities = (parsed.nodes || []).map((node) =>
    world.createEntity(node.name || 'gltf-node', {
      position: node.translation ? [...node.translation] : [0, 0, 0],
      quaternion: node.rotation ? [...node.rotation] : qIdentity(),
      scale: node.scale ? [...node.scale] : [1, 1, 1],
    }));
  // Attach hierarchy (scene roots under our root; guard against cycles).
  const attached = new Set();
  const attach = (index, parent, depth) => {
    if (depth > 64 || attached.has(index) || !nodeEntities[index]) return;
    attached.add(index);
    world.attach(nodeEntities[index], parent);
    for (const child of parsed.nodes[index].children || []) {
      attach(child, nodeEntities[index], depth + 1);
    }
  };
  for (const index of parsed.sceneRoots || []) attach(index, root, 0);
  nodeEntities.forEach((entity, index) => {
    if (!attached.has(index)) attach(index, root, 0);
  });
  const restPose = nodeEntities.map((entity) => ({
    position: [...entity.position], quaternion: [...entity.quaternion],
    scale: [...entity.scale],
  }));
  // Mesh primitives: geometries carry meshIndex/primitiveIndex/material.
  const meshEntities = [];
  for (const geometry of parsed.geometries || []) {
    const ownerIndex = (parsed.nodes || []).findIndex(
      (node) => node.mesh === geometry.meshIndex);
    const parent = ownerIndex >= 0 ? nodeEntities[ownerIndex] : root;
    const entity = world.createEntity(geometry.name || 'gltf-mesh', {
      parent, geometry,
      material: parsed.materials?.[geometry.materialIndex] ||
        material({ name: 'gltf-imported' }),
    });
    const skinIndex = ownerIndex >= 0
      ? parsed.nodes[ownerIndex].skin : undefined;
    const skin = skinIndex !== undefined
      ? parsed.skins?.[skinIndex] : null;
    if (skin && geometry.joints) {
      entity.skin = {
        joints: skin.joints.map((jointNode) => nodeEntities[jointNode]),
        inverseBindMatrices: skin.inverseBindMatrices,
        jointMatrices: flattenJointMatrices(
          skin.joints.map(() => mIdentity())),
      };
    }
    meshEntities.push(entity);
  }
  const animator = new GltfAnimator(parsed.animations || []);
  if (animator.clips.length && opts.autoplay !== false) {
    animator.play(opts.clip ?? 0, { loop: opts.loop !== false });
  }
  const instance = {
    root, nodeEntities, meshEntities, animator,
    warnings: parsed.warnings || [],
    update(dt, updateOpts = {}) {
      const pose = animator.update(dt);
      for (const [nodeIndex, trs] of Object.entries(pose)) {
        const entity = nodeEntities[Number(nodeIndex)];
        if (!entity) continue;
        if (trs.translation) entity.position = [...trs.translation];
        if (trs.rotation) entity.quaternion = qNormalize(trs.rotation);
        if (trs.scale) entity.scale = [...trs.scale];
      }
      if (updateOpts.updateTransforms !== false) {
        world.updateTransforms();
        updateSkinMatrices(root);
      }
      return pose;
    },
    resetPose() {
      nodeEntities.forEach((entity, i) => {
        entity.position = [...restPose[i].position];
        entity.quaternion = [...restPose[i].quaternion];
        entity.scale = [...restPose[i].scale];
      });
    },
  };
  instance.update(0);
  return instance;
}
