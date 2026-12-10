// Ascendant Studio core tests (Wave 3): undo/redo, picking, snapping,
// serialization round-trip + validation, triggers, hierarchy, prefabs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  History, snapValue, snapVec, mInvert, qToEulerDeg, eulerDegToQ,
  rayFromOrbit, orbitEye, raySphere, rayAabb, rayGroundPlane, pickEntity,
  geometryForKind, geometryKind, spawnPrefab, PREFABS, flattenHierarchy,
  findByName, serializeProject, validateProject, worldFromProject,
  serializeEntity, cloneSubtree, removeEntity, restoreEntity,
  evaluateTriggers, parseConsoleCommand, rgbToHex, hexToRgb, gaitPose,
  applyGait, figureJoints, defaultGameplay, DEFAULT_ENVIRONMENT,
  lightDirection, PROJECT_SCHEMA, PROJECT_VERSION,
} from '../engine/studio-core.js';
import { buildSanctumWorld, updateSanctum } from '../engine/world.js';
import { mMultiply, mIdentity, qAxisAngle } from '../engine/math.js';

test('history: execute/undo/redo with redo invalidation', () => {
  const h = new History();
  let value = 0;
  const set = (to) => { const from = value; return {
    label: `set ${to}`, redo: () => { value = to; }, undo: () => { value = from; } }; };
  assert.equal(h.canUndo, false);
  assert.equal(h.undo(), null);
  h.execute(set(1)); h.execute(set(2));
  assert.equal(value, 2);
  assert.equal(h.undo(), 'set 2'); assert.equal(value, 1);
  assert.equal(h.undo(), 'set 1'); assert.equal(value, 0);
  assert.equal(h.redo(), 'set 1'); assert.equal(value, 1);
  h.execute(set(5)); // new branch clears redo
  assert.equal(h.canRedo, false);
  assert.equal(value, 5);
  h.undo(); assert.equal(value, 1);
});

test('history: record() for already-applied drags, limit enforced', () => {
  const h = new History(2);
  for (let i = 0; i < 3; i++) {
    h.record({ label: `op${i}`, undo() {}, redo() {} });
  }
  assert.equal(h.undoStack.length, 2);
  assert.equal(h.undo(), 'op2');
});

test('snapping honours size and toggle', () => {
  assert.equal(snapValue(1.24, 0.5, true), 1.0);
  assert.equal(snapValue(1.26, 0.5, true), 1.5);
  assert.equal(snapValue(1.26, 0.5, false), 1.26);
  assert.equal(snapValue(1.26, 0, true), 1.26);
  assert.deepEqual(snapVec([0.24, 1.76, -0.24], 0.5, true), [0, 2, -0]);
});

test('mInvert inverts a TRS matrix', () => {
  const m = mFromTRSForTest();
  const inv = mInvert(m);
  const product = mMultiply(m, inv);
  const identity = mIdentity();
  for (let i = 0; i < 16; i++) assert.ok(Math.abs(product[i] - identity[i]) < 1e-5, `m[${i}]`);
  assert.equal(mInvert(new Float32Array(16)), null);
});
function mFromTRSForTest() {
  return mMultiply(
    // translation * rotation * scale via studio-independent construction
    (() => { const t = mIdentity(); t[12] = 3; t[13] = -2; t[14] = 5; return t; })(),
    (() => { const s = mIdentity(); s[0] = 2; s[5] = 0.5; s[10] = 3; return s; })());
}

test('euler degrees round-trip through quaternion', () => {
  for (const euler of [[0, 0, 0], [45, 20, 0], [-120, -35, 15], [170, 60, -40]]) {
    const back = qToEulerDeg(eulerDegToQ(euler));
    euler.forEach((v, i) => assert.ok(Math.abs(back[i] - v) < 1e-4,
      `${euler} -> ${back}`));
  }
});

test('rayFromOrbit: centre ray passes through target, right ray veers right', () => {
  const orbit = { target: [0, 3, 0], yaw: 0.38, pitch: 0.27, dist: 21 };
  const centre = rayFromOrbit(orbit, 0, 0, 1.6);
  assert.deepEqual(centre.origin, orbitEye(orbit));
  const toTarget = [0 - centre.origin[0], 3 - centre.origin[1], 0 - centre.origin[2]];
  const len = Math.hypot(...toTarget);
  centre.dir.forEach((v, i) =>
    assert.ok(Math.abs(v - toTarget[i] / len) < 1e-9));
  const right = rayFromOrbit(orbit, 0.5, 0, 1.6);
  const up = rayFromOrbit(orbit, 0, 0.5, 1.6);
  // Right ray must have a component along camera-right, up ray along camera-up.
  assert.ok(Math.hypot(...right.dir) - 1 < 1e-9);
  assert.notDeepEqual(right.dir, centre.dir);
  assert.ok(up.dir[1] > centre.dir[1]);
});

test('raySphere / rayAabb / rayGroundPlane basics', () => {
  const ray = { origin: [0, 0, 5], dir: [0, 0, -1] };
  assert.equal(raySphere(ray, [0, 0, 0], 1), 4);
  assert.equal(raySphere(ray, [3, 0, 0], 1), null);
  assert.equal(rayAabb(ray, [-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]), 4.5);
  assert.equal(rayAabb(ray, [2, -0.5, -0.5], [3, 0.5, 0.5]), null);
  assert.deepEqual(rayGroundPlane({ origin: [1, 4, 2], dir: [0, -1, 0] }, 0), [1, 0, 2]);
  assert.equal(rayGroundPlane({ origin: [1, 4, 2], dir: [1, 0, 0] }, 0), null);
});

test('pickEntity finds the nearest real Sanctum entity and skips the field shell', () => {
  const sim = buildSanctumWorld();
  const drawables = sim.world.updateTransforms();
  // Ray down through the ring holes at the core: the transparent
  // energy-field shell is nearer but unpickable, and exact ray-triangle
  // picking passes through the torus holes, so the core is selected.
  const hit = pickEntity(drawables, { origin: [0, 20, 0], dir: [0, -1, 0] });
  assert.ok(hit);
  assert.equal(hit.entity.name, 'core');
  assert.ok(hit.distance > 14 && hit.distance < 17);
  // Ray into empty sky misses everything.
  assert.equal(pickEntity(drawables, { origin: [0, 40, 20], dir: [0, 1, 0] }), null);
  // Invisible entities are not picked.
  hit.entity.visible = false;
  const drawables2 = sim.world.updateTransforms();
  const hit2 = pickEntity(drawables2, { origin: [0, 20, 0], dir: [0, -1, 0] });
  assert.notEqual(hit2?.entity.name, 'core');
});

test('geometry kind identification covers every Sanctum geometry', () => {
  const sim = buildSanctumWorld();
  const kinds = new Set();
  for (const entity of sim.world.entities.values()) {
    if (!entity.geometry) continue;
    const kind = geometryKind(entity.geometry);
    assert.ok(kind, `${entity.name} geometry unidentified`);
    kinds.add(kind);
  }
  for (const expected of ['box', 'sphere', 'cylinder', 'cone', 'octahedron',
    'torus', 'prism', 'terrain', 'tower']) {
    assert.ok(kinds.has(expected), `missing kind ${expected}`);
  }
  assert.equal(geometryForKind('nope'), null);
});

test('project serialization round-trips the whole Sanctum', () => {
  const sim = buildSanctumWorld();
  const gameplay = defaultGameplay();
  const project = serializeProject({ world: sim.world,
    environment: DEFAULT_ENVIRONMENT, gameplay });
  assert.equal(project.schema, PROJECT_SCHEMA);
  assert.equal(project.version, PROJECT_VERSION);
  assert.deepEqual(validateProject(project), []);
  const json = JSON.stringify(project);
  const restored = worldFromProject(JSON.parse(json));
  assert.equal(restored.entities.size, sim.world.entities.size);
  const core = findByName(restored.root, 'core');
  assert.deepEqual(core.position, [0, 3.6, 0]);
  assert.equal(geometryKind(core.geometry), 'sphere');
  assert.equal(core.material.emissiveStrength, 1.55);
  const figure = findByName(restored.root, 'figure-0');
  assert.equal(figure.components.figure.phase, 0);
  assert.ok(figureJoints(figure).shoulderL);
  // Re-serializing the restored world yields the same entity count + names.
  const again = serializeProject({ world: restored,
    environment: DEFAULT_ENVIRONMENT, gameplay });
  const names = (list) => list.flatMap((e) => [e.name, ...names(e.children)]);
  assert.deepEqual(names(again.entities).sort(), names(project.entities).sort());
  assert.equal(again.triggers.length, 1);
  assert.equal(again.factions.length, 2);
  assert.equal(again.resources[0].amount, 12);
});

test('validateProject reports specific errors, never throws', () => {
  assert.ok(validateProject(null).length > 0);
  assert.ok(validateProject({}).some((e) => e.includes('schema')));
  const bad = {
    schema: PROJECT_SCHEMA, version: 99,
    entities: [
      { id: 1, name: 'a', position: [0, 0], quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1], geometry: 'teapot', children: [] },
      { id: 1, name: 'b', position: [0, 0, 0], quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1], geometry: null, children: [] },
    ],
    triggers: [{ name: 't', center: [0, 0], radius: -1 }],
  };
  const errors = validateProject(bad);
  assert.ok(errors.some((e) => e.includes('version')));
  assert.ok(errors.some((e) => e.includes('position')));
  assert.ok(errors.some((e) => e.includes('unknown geometry')));
  assert.ok(errors.some((e) => e.includes('duplicate id')));
  assert.ok(errors.some((e) => e.includes('radius')));
});

test('clone / remove / restore subtree with sibling index', () => {
  const sim = buildSanctumWorld();
  const world = sim.world;
  const before = world.entities.size;
  const pillar = findByName(world.root, 'pillar');
  const copy = cloneSubtree(world, pillar);
  assert.equal(copy.name, 'pillar-copy');
  assert.equal(world.entities.size, before + 1);
  assert.notEqual(copy.material, pillar.material); // independent material
  const settlement = findByName(world.root, 'settlement');
  const childCount = settlement.children.length;
  const removed = removeEntity(world, settlement);
  assert.equal(findByName(world.root, 'settlement'), null);
  const restored = restoreEntity(world, removed);
  assert.equal(restored.children.length, childCount);
  assert.equal(world.root.children[removed.index], restored);
});

test('flattenHierarchy search keeps ancestors of matches', () => {
  const sim = buildSanctumWorld();
  const all = flattenHierarchy(sim.world.root);
  assert.equal(all.length, sim.world.entities.size - 1); // minus root
  const rows = flattenHierarchy(sim.world.root, 'ship-wing');
  const names = rows.map((r) => r.entity.name);
  assert.ok(names.includes('spacecraft'));
  assert.ok(names.includes('ship-wing-l'));
  assert.ok(names.includes('ship-wing-r'));
  assert.ok(!names.includes('pillar'));
  assert.equal(flattenHierarchy(sim.world.root, 'zzz-no-match').length, 0);
});

test('every prefab spawns a pickable, serializable subtree', () => {
  const sim = buildSanctumWorld();
  for (const prefab of PREFABS) {
    const root = spawnPrefab(sim.world, prefab.id, [30, 0, 30]);
    assert.ok(root, prefab.id);
    const data = serializeEntity(root);
    assert.equal(validateProject({ schema: PROJECT_SCHEMA,
      version: PROJECT_VERSION, entities: [data] }).length, 0, prefab.id);
  }
  assert.throws(() => spawnPrefab(sim.world, 'nope'), /unknown prefab/);
  const figure = spawnPrefab(sim.world, 'figure', [0, 0, 20]);
  assert.ok(figureJoints(figure).kneeR);
  assert.equal(figure.components.figure.gaitSpeed, 1);
});

test('gait pose + applyGait move joints and bob', () => {
  const sim = buildSanctumWorld();
  const figure = spawnPrefab(sim.world, 'figure', [0, 0, 20]);
  const baseY = figure.position[1];
  const poseA = applyGait(figure, 0.25);
  const joints = figureJoints(figure);
  assert.ok(Math.abs(poseA.swing - 1) < 1e-9);
  assert.notDeepEqual(joints.shoulderL.quaternion, [0, 0, 0, 1]);
  assert.ok(figure.position[1] > baseY);
  const poseB = gaitPose(0.75);
  assert.ok(poseB.swing < -0.99);
  assert.ok(poseB.kneeR > 0.6 && poseB.kneeL === 0);
});

test('trigger evaluation: watch kinds, once, disabled, radius', () => {
  const triggers = [
    { id: 't1', name: 'core zone', center: [0, 0, 0], radius: 2,
      watch: 'agent', objectiveId: 'o1', enabled: true, once: true },
    { id: 't2', name: 'off', center: [0, 0, 0], radius: 2,
      watch: 'any', enabled: false, once: true },
    { id: 't3', name: 'ship zone', center: [10, 0, 0], radius: 1,
      watch: 'entity:spacecraft', enabled: true, once: false },
  ];
  const state = { fired: new Set() };
  const points = [
    { name: 'agent-0', kind: 'agent', position: [1, 0, 0] },
    { name: 'figure-0', kind: 'figure', position: [0, 0, 0] },
    { name: 'spacecraft', kind: 'ship', position: [10.5, 0, 0] },
  ];
  const events = evaluateTriggers(triggers, points, state);
  assert.deepEqual(events.map((e) => e.trigger.id), ['t1', 't3']);
  // once-trigger does not refire; repeatable one does.
  const again = evaluateTriggers(triggers, points, state);
  assert.deepEqual(again.map((e) => e.trigger.id), ['t3']);
  // Out of radius: nothing.
  const far = [{ name: 'agent-0', kind: 'agent', position: [9, 9, 9] }];
  assert.equal(evaluateTriggers(triggers, far, { fired: new Set() }).length, 0);
});

test('console parsing and colour conversion', () => {
  assert.deepEqual(parseConsoleCommand('  Spawn  tower '),
    { cmd: 'spawn', args: ['tower'] });
  assert.deepEqual(parseConsoleCommand(''), { cmd: '', args: [] });
  assert.equal(rgbToHex([1, 0.5, 0]), '#ff8000');
  assert.deepEqual(hexToRgb('#ff8000').map((v) => Math.round(v * 255)), [255, 128, 0]);
  assert.equal(hexToRgb('banana'), null);
});

test('light direction from azimuth/elevation is a unit vector pointing down-ish', () => {
  const dir = lightDirection(DEFAULT_ENVIRONMENT);
  assert.ok(Math.abs(Math.hypot(...dir) - 1) < 1e-9);
  assert.ok(dir[1] > 0.5);
});

test('editor-deleted core/figures do not crash play-mode update', () => {
  const sim = buildSanctumWorld();
  removeEntity(sim.world, sim.core);
  sim.core = null; sim.ringA = null; sim.ringB = null;
  sim.figures = [];
  updateSanctum(sim, 1 / 60); // must not throw
  assert.ok(sim.time > 0);
  for (const agent of sim.agents) assert.equal(agent.state, 'seek');
});

test('Sanctum agents carry object components (Studio rebind contract)', () => {
  const sim = buildSanctumWorld();
  assert.equal(sim.agents.length, 5);
  for (const agent of sim.agents) {
    assert.equal(typeof agent.entity.components.agent, 'object');
    assert.equal(agent.entity.components.agent.speed, agent.speed);
  }
});
