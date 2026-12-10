// Wave 3 character quality + animation tests (DOM-free core).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeRig, serializeRig, deserializeRig, rigJoints, JOINT_NAMES,
  restPose, blendPoses, computeJointTransforms, Skeleton,
  qFromUnitVectors, boneQuaternion, solveTwoBoneIK, applyTwoBoneIK,
  gaitFootTarget, applyFootPlacement, strideLength,
  idlePose, walkPose, runPose, turnPose, interactPose, attackPose,
  blockPose, hitPose, CHARACTER_CLIPS, CharacterAnimator,
  CHARACTER_RIG_PRESETS, characterRigPreset, buildCharacter,
  attachCharacterController, getCharacterController,
  buildSkinnedCharacterGeometry, buildSkinnedCharacter,
  computeSkinMatrices, skinPoint, flattenJointMatrices, MAX_SKIN_JOINTS,
  sampleAnimationClip, blendAnimationPoses, GltfAnimator,
  instantiateGLTF, updateSkinMatrices,
} from '../engine/characters.js';
import { World } from '../engine/scene.js';
import { qRotateVec, length, sub } from '../engine/math.js';
import { parseGLTF, parseGLB } from '../engine/worldkit.js';
import { buildSanctumWorld, updateSanctum } from '../engine/world.js';
import { buildMaterialLabWorld } from '../engine/material-lab.js';
import {
  spawnPrefab, serializeEntity, deserializeEntity, figureJoints,
} from '../engine/studio-core.js';
import { CEL_VERTEX_SOURCE } from '../engine/renderer.js';

const near = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;
const vecNear = (a, b, eps = 1e-4) =>
  a.every((value, i) => Math.abs(value - b[i]) <= eps);

test('rig normalization clamps and serialization round-trips', () => {
  const rig = normalizeRig({ style: 'nope', heightScale: 99, bulk: 0,
    primaryColor: [2, -1, 0.5], staff: true });
  assert.equal(rig.style, 'humanoid');
  assert.equal(rig.heightScale, 1.6);
  assert.equal(rig.bulk, 0.6);
  assert.deepEqual(rig.primaryColor, [1, 0, 0.5]);
  const restored = deserializeRig(JSON.stringify(serializeRig(rig)));
  assert.deepEqual(restored, rig);
  for (const id of Object.keys(CHARACTER_RIG_PRESETS)) {
    assert.ok(characterRigPreset(id).heightScale > 0);
  }
  assert.throws(() => characterRigPreset('nope'), /Unknown character rig/);
});

test('skeleton FK: rest proportions, limb lengths, posed joints move', () => {
  const rig = characterRigPreset('guard');
  const skeleton = new Skeleton(rig);
  const { lengths } = rigJoints(rig);
  assert.ok(skeleton.jointPosition('head')[1] >
    skeleton.jointPosition('pelvis')[1] + 0.5);
  assert.ok(Math.abs(skeleton.jointPosition('footL')[1] -
    lengths.ankle) < 0.02, 'foot rests ankle-height above ground');
  const thighLen = length(sub(skeleton.jointPosition('shinL'),
    skeleton.jointPosition('thighL')));
  assert.ok(near(thighLen, lengths.thigh, 1e-4));
  const handRest = skeleton.jointPosition('handR');
  skeleton.setPose(attackPose(0.52, rig));
  const handStrike = skeleton.jointPosition('handR');
  assert.ok(length(sub(handStrike, handRest)) > 0.4,
    'attack strike moves the hand through an arc');
  // Every joint has a finite transform.
  for (const name of JOINT_NAMES) {
    assert.ok(skeleton.transforms[name].position.every(Number.isFinite));
  }
});

test('pose blending interpolates quaternions and root offset', () => {
  const a = idlePose(0, {});
  const b = attackPose(0.52, {});
  const mid = blendPoses(a, b, 0.5);
  assert.ok(mid.quats.chest.every(Number.isFinite));
  assert.ok(near(Math.hypot(...mid.quats.chest), 1, 1e-5));
  assert.deepEqual(blendPoses(a, b, 0).rootOffset, a.rootOffset);
  assert.ok(vecNear(blendPoses(a, b, 1).rootOffset, b.rootOffset));
});

test('two-bone IK reaches, clamps, and honours the pole direction', () => {
  const solved = solveTwoBoneIK([0, 1, 0], [0, 0.25, 0.25], 0.45, 0.42);
  assert.equal(solved.reached, true);
  assert.ok(vecNear(solved.end, [0, 0.25, 0.25], 1e-4));
  assert.ok(near(length(sub(solved.mid, [0, 1, 0])), 0.45, 1e-4));
  assert.ok(near(length(sub(solved.end, solved.mid)), 0.42, 1e-4));
  assert.ok(solved.mid[2] > 0.1, 'knee bends toward +Z pole');
  const clamped = solveTwoBoneIK([0, 1, 0], [0, -2, 0], 0.45, 0.42);
  assert.equal(clamped.reached, false);
  assert.ok(clamped.end[1] > -2 && clamped.end[1] < 0.2);
  const folded = solveTwoBoneIK([0, 0, 0], [0.01, 0, 0], 0.5, 0.2);
  assert.ok(folded.end.every(Number.isFinite));
  // Quaternion helpers.
  const rotated = qRotateVec(qFromUnitVectors([0, -1, 0], [0, 0, 1]),
    [0, -1, 0]);
  assert.ok(vecNear(rotated, [0, 0, 1], 1e-5));
  const bone = boneQuaternion([0, -1, 0.4], [0, 0, 1]);
  const boneDir = qRotateVec(bone, [0, -1, 0]);
  assert.ok(boneDir[2] > 0.3 && boneDir[1] < -0.9);
});

test('foot placement plants feet on flat and raised terrain', () => {
  const rig = characterRigPreset('guard');
  const { lengths } = rigJoints(rig);
  const idle = idlePose(0, rig);
  const idleResult = applyFootPlacement(rig, idle, { speed: 0 });
  assert.equal(idleResult.L.reached, true);
  const transforms = computeJointTransforms(rig, idle);
  assert.ok(Math.abs(transforms.footL.position[1] - lengths.ankle) < 0.03);
  // Raised ground under the left foot only.
  const raised = idlePose(0, rig);
  applyFootPlacement(rig, raised, {
    speed: 0,
    groundHeightAt: ([x]) => (x < 0 ? 0.22 : 0),
  });
  const raisedTransforms = computeJointTransforms(rig, raised);
  assert.ok(raisedTransforms.footL.position[1] >
    raisedTransforms.footR.position[1] + 0.15,
  'left foot plants on the raised ground');
  // Gait target: stance foot on ground, swing foot lifted.
  const stance = gaitFootTarget({ phase: 0.25, speed: 2,
    stanceWidth: 0.3, side: -1, stride: strideLength(2, rig) });
  const swing = gaitFootTarget({ phase: 0.8, speed: 2,
    stanceWidth: 0.3, side: -1, stride: strideLength(2, rig) });
  assert.equal(stance[1], 0);
  assert.ok(swing[1] > 0.05);
  // applyTwoBoneIK rewrites a pose to reach a hand target.
  const pose = idlePose(0, rig);
  const before = computeJointTransforms(rig, pose).handR.position;
  applyTwoBoneIK(rig, pose,
    { upper: 'upperArmR', lower: 'forearmR', end: 'handR',
      parent: 'clavicleR', length1: lengths.upperArm,
      length2: lengths.forearm },
    [0.3, 1.5, 0.45], [0, 0, -1]);
  const after = computeJointTransforms(rig, pose).handR.position;
  assert.ok(length(sub(after, [0.3, 1.5, 0.45])) <
    length(sub(before, [0.3, 1.5, 0.45])));
});

test('animator: locomotion states, turn overlay, action crossfade cycle', () => {
  const animator = new CharacterAnimator(characterRigPreset('guard'));
  for (let i = 0; i < 30; i++) animator.update(1 / 60, { speed: 0 });
  assert.equal(animator.state, 'idle');
  for (let i = 0; i < 60; i++) animator.update(1 / 60, { speed: 1.6 });
  assert.equal(animator.state, 'walk');
  assert.equal(animator.footResults.L.reached, true);
  for (let i = 0; i < 60; i++) animator.update(1 / 60, { speed: 4.2 });
  assert.equal(animator.state, 'run');
  for (let i = 0; i < 30; i++) {
    animator.update(1 / 60, { speed: 0, turnRate: 1.8 });
  }
  assert.equal(animator.state, 'turn');
  assert.equal(animator.play('nope'), false);
  assert.equal(animator.play('attack'), true);
  assert.equal(animator.state, 'attack');
  for (let i = 0; i < 90; i++) animator.update(1 / 60, { speed: 0 });
  assert.equal(animator.busy, false);
  assert.equal(animator.state, 'idle');
  for (const name of ['interact', 'block', 'hit']) {
    assert.equal(animator.play(name), true);
    for (let i = 0; i < 120; i++) animator.update(1 / 60, { speed: 0 });
    assert.equal(animator.busy, false, `${name} completes`);
  }
  // Clips are distinct, finite poses.
  for (const [name, clip] of Object.entries(CHARACTER_CLIPS)) {
    const pose = clip.sample(0.4, {});
    assert.ok(Object.keys(pose.quats).length >= 6, name);
    assert.ok(Object.values(pose.quats)
      .every((quat) => quat.every(Number.isFinite)), name);
  }
  assert.notDeepEqual(attackPose(0.52, {}).quats.upperArmR,
    blockPose(0.5, {}).quats.upperArmR);
  assert.notDeepEqual(turnPose(0.25, 1).quats.chest,
    turnPose(0.25, -1).quats.chest);
  assert.ok(walkPose(0.25, {}).rootOffset[1] !==
    runPose(0.25, {}).rootOffset[1]);
  assert.ok(interactPose(0.4, {}).quats.forearmR);
  assert.ok(hitPose(0.16, {}).rootOffset[2] < 0, 'hit recoils backward');
});

test('segmented character builds, animates, and survives save/load', () => {
  const world = new World();
  const controller = buildCharacter(world, {
    name: 'warden', rig: characterRigPreset('warden'),
    position: [0, 1, 5.6], yaw: Math.PI, role: 'warden',
  });
  assert.equal(getCharacterController(controller.root), controller);
  assert.ok(controller.joints.head && controller.joints.thighL);
  const drawables = world.updateTransforms();
  assert.ok(drawables.length > 40, 'detailed segmented parts');
  assert.ok(drawables.every((e) => e.material && e.geometry));
  const shoulderBefore = [...controller.joints.upperArmR.quaternion];
  controller.play('attack');
  for (let i = 0; i < 20; i++) controller.update(1 / 60, { speed: 0 });
  assert.notDeepEqual(controller.joints.upperArmR.quaternion, shoulderBefore);
  // Serialize -> deserialize -> controller re-attaches from the rig.
  const data = JSON.parse(JSON.stringify(serializeEntity(controller.root)));
  assert.equal(data.components.figure.rig.style, 'warden');
  const world2 = new World();
  const restored = deserializeEntity(world2, data, world2.root);
  const restoredController = attachCharacterController(restored);
  assert.ok(restoredController);
  assert.equal(restoredController.rig.style, 'warden');
  restoredController.update(1 / 60, { speed: 1.5 });
  assert.equal(restoredController.animator.state, 'walk');
  // Studio prefab path.
  const figure = spawnPrefab(world, 'figure', [0, 0, 20]);
  assert.ok(figureJoints(figure).kneeR);
  assert.ok(figureJoints(figure).head);
  const robot = spawnPrefab(world, 'robot', [2, 0, 20]);
  assert.equal(robot.components.figure.rig.style, 'robot');
});

test('skinned geometry weights, bind-pose identity, posed skinning', () => {
  const rig = characterRigPreset('acolyte');
  const geometry = buildSkinnedCharacterGeometry(rig);
  const vertexCount = geometry.positions.length / 3;
  assert.equal(geometry.joints.length, vertexCount * 4);
  assert.equal(geometry.weights.length, vertexCount * 4);
  for (let i = 0; i < vertexCount; i++) {
    const sum = geometry.weights.slice(i * 4, i * 4 + 4)
      .reduce((a, b) => a + b, 0);
    assert.ok(near(sum, 1, 1e-5), `weights sum at ${i}`);
    assert.ok(geometry.joints.slice(i * 4, i * 4 + 4)
      .every((j) => j >= 0 && j < JOINT_NAMES.length));
  }
  // Triangle winding agrees with vertex normals (outward faces).
  let outward = 0;
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const [a, b, c] = geometry.indices.slice(i, i + 3);
    const pa = geometry.positions.slice(a * 3, a * 3 + 3);
    const pb = geometry.positions.slice(b * 3, b * 3 + 3);
    const pc = geometry.positions.slice(c * 3, c * 3 + 3);
    const e1 = pb.map((v, k) => v - pa[k]);
    const e2 = pc.map((v, k) => v - pa[k]);
    const face = [e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const normal = geometry.normals.slice(a * 3, a * 3 + 3);
    if (face[0] * normal[0] + face[1] * normal[1] +
        face[2] * normal[2] > 0) outward++;
  }
  assert.ok(outward > geometry.triangleCount * 0.9,
    `outward winding ${outward}/${geometry.triangleCount}`);
  const rest = computeSkinMatrices(rig, restPose());
  assert.ok(vecNear(skinPoint([0.2, 1.1, 0.1], [2, 3, 0, 0],
    [0.5, 0.5, 0, 0], rest), [0.2, 1.1, 0.1], 1e-4),
  'bind pose skinning is identity');
  const posed = computeSkinMatrices(rig, attackPose(0.52, rig));
  const handIndex = JOINT_NAMES.indexOf('handR');
  const bindHand = computeJointTransforms(rig, restPose()).handR.position;
  const skinnedHand = skinPoint(bindHand, [handIndex, 0, 0, 0],
    [1, 0, 0, 0], posed);
  const posedHand = computeJointTransforms(rig, attackPose(0.52, rig))
    .handR.position;
  assert.ok(vecNear(skinnedHand, posedHand, 1e-3),
    'skinned hand follows FK hand');
  const flat = flattenJointMatrices(posed);
  assert.equal(flat.length, MAX_SKIN_JOINTS * 16);
  // Skinned character entity carries joint matrices and animates.
  const world = new World();
  const skinned = buildSkinnedCharacter(world, {
    rig, position: [0, 0, 0], role: 'skinned' });
  assert.ok(skinned.mesh.skin.jointMatrices instanceof Float32Array);
  skinned.update(0.5, { speed: 3.5 });
  assert.equal(skinned.animator.state, 'run');
  assert.ok([...skinned.mesh.skin.jointMatrices].every(Number.isFinite));
  // Shader contract for GPU skinning.
  assert.match(CEL_VERTEX_SOURCE, /uJointMatrices\[64\]/);
  assert.match(CEL_VERTEX_SOURCE, /aJoints/);
  assert.match(CEL_VERTEX_SOURCE, /aWeights/);
});

// ------------------------------------------------------------- glTF fixture
function gltfSkinFixture() {
  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  let offset = 0;
  const addAccessor = (array, type, componentType) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset,
      array.byteLength);
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(new Uint8Array(pad)); offset += pad; }
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
    chunks.push(bytes);
    offset += bytes.length;
    const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    accessors.push({ bufferView: bufferViews.length - 1, componentType,
      count: array.length / components, type });
    return accessors.length - 1;
  };
  const positions = new Float32Array([
    -0.2, 0, 0, 0.2, 0, 0, 0.2, 1, 0, -0.2, 1, 0,
    -0.15, 1, 0, 0.15, 1, 0, 0, 1.8, 0]);
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < normals.length; i += 3) normals[i + 2] = 1;
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 0.5, 0]);
  const joints = new Uint16Array([
    0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0,
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  const weights = new Float32Array([
    2, 2, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0, 0, 1, 0, 0,
    0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]); // first vertex unnormalized
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6]);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const ibm = new Float32Array([...identity,
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1]);
  const times = new Float32Array([0, 1]);
  const translations = new Float32Array([0, 1, 0, 0, 1.4, 0.2]);
  const rotations = new Float32Array([0, 0, 0, 1, 0, 0.7071, 0, 0.7071]);
  const cubicScales = new Float32Array([
    0, 0, 0, 1, 1, 1, 0.4, 0, 0, // key 0: in, value, out
    0.4, 0, 0, 1.6, 1, 1, 0, 0, 0]); // key 1
  const morphWeights = new Float32Array([0, 1]);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 3] }],
    nodes: [
      { name: 'hips', translation: [0, 1, 0], children: [1] },
      { name: 'spine', translation: [0, 0.5, 0], children: [2] },
      { name: 'head', translation: [0, 0.5, 0] },
      { name: 'body', mesh: 0, skin: 0 },
    ],
    meshes: [{ name: 'body-mesh', primitives: [{
      attributes: {
        POSITION: addAccessor(positions, 'VEC3', 5126),
        NORMAL: addAccessor(normals, 'VEC3', 5126),
        TEXCOORD_0: addAccessor(uvs, 'VEC2', 5126),
        JOINTS_0: addAccessor(joints, 'VEC4', 5123),
        WEIGHTS_0: addAccessor(weights, 'VEC4', 5126),
      },
      indices: addAccessor(indices, 'SCALAR', 5123),
      material: 0,
    }] }],
    materials: [{ name: 'body-mat',
      pbrMetallicRoughness: { baseColorFactor: [0.4, 0.5, 0.8, 1] } }],
    skins: [{ name: 'body-skin', joints: [0, 1], skeleton: 0,
      inverseBindMatrices: addAccessor(ibm, 'MAT4', 5126) }],
    animations: [{ name: 'wave', samplers: [
      { input: addAccessor(times, 'SCALAR', 5126),
        output: addAccessor(translations, 'VEC3', 5126),
        interpolation: 'LINEAR' },
      { input: addAccessor(times, 'SCALAR', 5126),
        output: addAccessor(rotations, 'VEC4', 5126),
        interpolation: 'STEP' },
      { input: addAccessor(times, 'SCALAR', 5126),
        output: addAccessor(cubicScales, 'VEC3', 5126),
        interpolation: 'CUBICSPLINE' },
      { input: addAccessor(times, 'SCALAR', 5126),
        output: addAccessor(morphWeights, 'SCALAR', 5126),
        interpolation: 'LINEAR' },
    ], channels: [
      { sampler: 0, target: { node: 0, path: 'translation' } },
      { sampler: 1, target: { node: 1, path: 'rotation' } },
      { sampler: 2, target: { node: 1, path: 'scale' } },
      { sampler: 3, target: { node: 3, path: 'weights' } },
    ] }],
    buffers: [{ byteLength: 0 }],
    bufferViews, accessors,
  };
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const buffer = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) { buffer.set(chunk, at); at += chunk.length; }
  json.buffers[0].byteLength = total;
  json.buffers[0].uri = 'data:application/octet-stream;base64,' +
    Buffer.from(buffer).toString('base64');
  return { json, buffer };
}

test('glTF import: skins, joints/weights, animation clips, warnings', () => {
  const { json } = gltfSkinFixture();
  const parsed = parseGLTF(json);
  assert.equal(parsed.skins.length, 1);
  assert.deepEqual(parsed.skins[0].joints, [0, 1]);
  assert.equal(parsed.skins[0].inverseBindMatrices.length, 2);
  assert.equal(parsed.skins[0].inverseBindMatrices[1][13], -1);
  const geometry = parsed.geometries[0];
  assert.ok(geometry.joints && geometry.weights);
  assert.ok(near(geometry.weights[0] + geometry.weights[1], 1),
    'weights normalized on import');
  assert.equal(parsed.nodes[3].skin, 0);
  assert.equal(parsed.animations.length, 1);
  assert.equal(parsed.animations[0].name, 'wave');
  assert.equal(parsed.animations[0].duration, 1);
  assert.equal(parsed.animations[0].channels.length, 4);
  assert.ok(parsed.warnings.some((w) => /morph-weight/.test(w)),
    'morph channel warned, not silently dropped');
  assert.ok(!parsed.warnings.some((w) => /not imported \(.*Wave 3/.test(w)));
});

test('glTF clip sampling: linear, step, cubic spline, blending, player', () => {
  const { json } = gltfSkinFixture();
  const clip = parseGLTF(json).animations[0];
  const mid = sampleAnimationClip(clip, 0.5, { loop: false });
  assert.ok(vecNear(mid[0].translation, [0, 1.2, 0.1], 1e-4));
  // STEP rotation holds the first key until the second.
  assert.ok(vecNear(mid[1].rotation, [0, 0, 0, 1], 1e-4));
  const end = sampleAnimationClip(clip, 1, { loop: false });
  assert.ok(Math.abs(end[1].rotation[1] - 0.7071) < 1e-3);
  // Cubic scale overshoots smoothly between 1 and 1.6.
  assert.ok(mid[1].scale[0] > 1 && mid[1].scale[0] < 1.6);
  // Loop wraps.
  const wrapped = sampleAnimationClip(clip, 1.5);
  assert.ok(vecNear(wrapped[0].translation, mid[0].translation, 1e-4));
  const blended = blendAnimationPoses(mid, end, 0.5);
  assert.ok(blended[0].translation[1] > mid[0].translation[1]);
  const player = new GltfAnimator([clip]);
  assert.equal(player.play('wave'), true);
  assert.equal(player.play('nope'), false);
  player.update(0.5);
  assert.ok(player.pose[0].translation[1] > 1);
  player.play(0, { fade: 0.2 });
  player.update(0.1);
  assert.ok(player.pose[0].translation.every(Number.isFinite));
});

test('glTF instantiation: hierarchy, skin matrices, clip playback', () => {
  const { json } = gltfSkinFixture();
  const parsed = parseGLTF(json);
  const world = new World();
  const instance = instantiateGLTF(world, parsed, {
    name: 'imported', position: [2, 0, 2] });
  assert.equal(instance.nodeEntities.length, 4);
  assert.equal(instance.meshEntities.length, 1);
  const mesh = instance.meshEntities[0];
  assert.ok(mesh.skin, 'skinned mesh entity');
  assert.equal(mesh.skin.joints.length, 2);
  assert.ok([...mesh.skin.jointMatrices].every(Number.isFinite));
  const hipsY = instance.nodeEntities[0].position[1];
  instance.update(0.5);
  assert.ok(instance.nodeEntities[0].position[1] > hipsY,
    'clip translation applied to joint node');
  assert.ok([...mesh.skin.jointMatrices].every(Number.isFinite));
  assert.ok(world.updateTransforms().length >= 1);
  assert.ok(updateSkinMatrices(instance.root) >= 1);
  instance.resetPose();
  assert.equal(instance.nodeEntities[0].position[1], 1);
  // GLB container path also carries skins/animations.
  const { buffer } = gltfSkinFixture();
  const glbJson = JSON.parse(JSON.stringify(json));
  delete glbJson.buffers[0].uri;
  const jsonBytes = new TextEncoder().encode(JSON.stringify(glbJson));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (buffer.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + buffer.length + binPad;
  const glb = new Uint8Array(total);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length + jsonPad, true);
  view.setUint32(16, 0x4e4f534a, true);
  glb.set(jsonBytes, 20);
  glb.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const binAt = 20 + jsonBytes.length + jsonPad;
  view.setUint32(binAt, buffer.length + binPad, true);
  view.setUint32(binAt + 4, 0x004e4942, true);
  glb.set(buffer, binAt + 8);
  const parsedGlb = parseGLB(glb);
  assert.equal(parsedGlb.skins.length, 1);
  assert.equal(parsedGlb.animations.length, 1);
  assert.ok(parsedGlb.geometries[0].joints);
});

test('Sanctum characters: Warden talk, guards idle, agents walk routes', () => {
  const sim = buildSanctumWorld();
  const warden = sim.figures.find((f) => f.name === 'warden');
  assert.ok(warden);
  assert.equal(warden.components.figure.role, 'warden');
  assert.equal(warden.components.figure.rig.style, 'warden');
  const controller = getCharacterController(warden);
  assert.ok(controller);
  sim.wardenTalking = true;
  for (let i = 0; i < 30; i++) updateSanctum(sim, 1 / 60);
  assert.equal(controller.animator.state, 'talk');
  sim.wardenTalking = false;
  // Agents have robot bodies and move along routes.
  assert.ok(sim.agents.every((agent) => agent.body));
  const start = sim.agents.map((a) => [...a.entity.position]);
  for (let i = 0; i < 240; i++) updateSanctum(sim, 1 / 60);
  const moved = sim.agents.some((agent, i) =>
    Math.hypot(agent.entity.position[0] - start[i][0],
      agent.entity.position[2] - start[i][2]) > 0.5);
  assert.ok(moved, 'agents travel their A* routes');
  assert.ok(sim.agents.some((a) =>
    ['walk', 'run', 'idle', 'turn'].includes(a.body.animator.state)));
});

test('Material Laboratory character showcase animates all states', () => {
  const lab = buildMaterialLabWorld();
  assert.equal(lab.characters.length, 4);
  for (let i = 0; i < 360; i++) lab.update(1 / 60);
  const states = lab.characters.map((c) => c.controller.animator.state);
  assert.equal(states[0], 'walk');
  assert.equal(states[3], 'run');
  assert.ok(lab.world.updateTransforms().length > 100);
  const skinned = lab.characters[3].controller;
  assert.ok(skinned.mesh.skin.jointMatrices.some((v) => v !== 0));
});
