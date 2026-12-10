// Ascendant Sanctum demonstration world — one persistent World shared by
// every camera perspective. Monumental hall, energy core + rings,
// recursive towers, FBM terrain, animated biomechanical figures
// (procedural limb FK), A*-driven agents, bounded particles, an operable
// spacecraft entity, and a small strategic settlement.

import { World, material } from './scene.js';
import * as geo from './geometry.js';
import { astar } from './nav.js';
import { createRng, qAxisAngle, qMul, clamp } from './math.js';

export const SANCTUM_GRID = [
  '###############',
  '#.............#',
  '#.##.......##.#',
  '#.............#',
  '#....##.##....#',
  '#.............#',
  '#.##.......##.#',
  '#.............#',
  '###############',
];
const CELL = 1.1;
export const cellToWorld = (cell) => [(cell[0] - 7) * CELL, 0, (cell[1] - 4) * CELL];
export const worldToCell = (x, z) => [Math.round(x / CELL) + 7, Math.round(z / CELL) + 4];

const MAT = {
  stone: material({ name: 'stone', baseColor: [0.38, 0.36, 0.48], checkerStrength: 0.16, checkerScale: 3 }),
  dark: material({ name: 'dark', baseColor: [0.27, 0.26, 0.38], checkerStrength: 0.12, checkerScale: 5 }),
  gold: material({ name: 'gold', baseColor: [0.85, 0.62, 0.22], specularStrength: 0.75, emissiveColor: [0.9, 0.6, 0.15], emissiveStrength: 0.34 }),
  core: material({ name: 'core', baseColor: [1.0, 0.72, 0.30], diffuseBands: 0, emissiveColor: [1.0, 0.62, 0.18], emissiveStrength: 1.55, emissivePulse: 0.5, outline: false }),
  crimson: material({ name: 'crimson', baseColor: [0.66, 0.20, 0.24], specularStrength: 0.5, emissiveColor: [0.55, 0.12, 0.14], emissiveStrength: 0.22 }),
  figure: material({ name: 'figure', baseColor: [0.48, 0.46, 0.58], specularStrength: 0.55 }),
  agent: material({ name: 'agent', baseColor: [0.30, 0.72, 0.78], emissiveColor: [0.2, 0.7, 0.8], emissiveStrength: 0.55 }),
  terrain: material({ name: 'terrain', baseColor: [0.22, 0.28, 0.34], diffuseBands: 4, checkerStrength: 0.08, checkerScale: 2, outline: false }),
  field: material({ name: 'field', baseColor: [0.35, 0.75, 0.85], diffuseBands: 0, emissiveColor: [0.25, 0.7, 0.85], emissiveStrength: 0.5, opacity: 0.13, outline: false }),
  hull: material({ name: 'hull', baseColor: [0.52, 0.50, 0.62], specularStrength: 0.7, rimStrength: 0.6 }),
  canopy: material({ name: 'canopy', baseColor: [0.16, 0.35, 0.48], diffuseBands: 0, specularStrength: 0.9, emissiveColor: [0.1, 0.35, 0.5], emissiveStrength: 0.35 }),
  foliage: material({ name: 'foliage', baseColor: [0.26, 0.48, 0.36], diffuseBands: 3 }),
};

export function buildSanctumWorld() {
  const world = new World();
  const rng = createRng(7);
  const box = geo.box(), sphere = geo.sphere(0.5, 24, 16), octa = geo.octahedron(0.5);
  const torus = geo.torus(0.5, 0.045, 36, 10), cyl = geo.cylinder(0.5, 1, 18);
  const cone = geo.cone(0.5, 1, 12), prism = geo.prism(1, 1, 1);
  const add = (name, geometry, mat, position, scale, opts = {}) =>
    world.createEntity(name, { geometry, material: mat, position, scale, ...opts });

  // Ground, terrain, dais.
  add('ground', box, MAT.dark, [0, -0.25, 0], [30, 0.5, 22], { castShadow: false });
  add('terrain', geo.terrain(110, 56, 11, 3.4), MAT.terrain, [0, -0.55, 0], [1, 1, 1], { castShadow: false });
  add('dais', cyl, MAT.stone, [0, 0.25, 0], [6.6, 0.5, 6.6]);
  add('dais-ring', torus, MAT.gold, [0, 0.52, 0], [6.4, 6.4, 6.4]);

  // Energy core + counter-rotating rings + transparent field shell.
  const core = add('core', sphere, MAT.core, [0, 3.6, 0], [2.1, 2.1, 2.1], { castShadow: false });
  const ringA = add('core-ring-a', torus, MAT.gold, [0, 3.6, 0], [3.7, 3.7, 3.7]);
  const ringB = add('core-ring-b', torus, MAT.crimson, [0, 3.6, 0], [4.5, 4.5, 4.5]);
  add('core-spire', cyl, MAT.stone, [0, 1.5, 0], [0.7, 2.0, 0.7]);
  add('energy-field', sphere, MAT.field, [0, 3.6, 0], [5.0, 5.0, 5.0], { castShadow: false });

  // Pillars / capitals / plinths — instanced repeated geometry.
  for (const x of [-6.5, 6.5]) {
    for (const z of [-6, -2, 2, 6]) {
      add('pillar', box, MAT.stone, [x, 3.5, z], [0.85, 7, 0.85], { instanced: true });
      add('capital', box, MAT.gold, [x, 7.15, z], [1.25, 0.35, 1.25], { instanced: true });
      add('plinth', box, MAT.dark, [x, 0.3, z], [1.3, 0.6, 1.3], { instanced: true });
    }
    add('beam', box, MAT.stone, [x, 7.6, 0], [0.7, 0.55, 14.5]);
  }
  // Back panels with glyphs, side colonnade steps.
  for (let i = 0; i < 5; i++) {
    const x = -8 + i * 4;
    add('back-panel', box, i % 2 ? MAT.stone : MAT.dark, [x, 4, -8.6], [3.4, 8, 0.5], { instanced: true });
    add('panel-glyph', octa, MAT.gold, [x, 5.6, -8.25], [1.0, 1.8, 0.36], { instanced: true });
  }
  for (let i = 0; i < 7; i++) {
    add('step', box, MAT.stone, [0, 0.12 + i * 0.02, 9.6 + i * 0.55],
      [10 - i * 0.7, 0.24, 0.55], { instanced: true });
  }

  // Recursive towers flanking the hall + finials.
  const towerGeo = geo.recursiveTower(6, 2.6, 1.35, 5);
  for (const tx of [-10.5, 10.5]) {
    add('tower', towerGeo, MAT.stone, [tx, 0, -6.5], [1, 1, 1]);
    add('tower-finial', octa, MAT.core, [tx, 8.9, -6.5], [1.1, 1.9, 1.1], { castShadow: false });
  }
  // Distant recursive spires on the terrain (instanced).
  for (let i = 0; i < 10; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(36, 54);
    add('spire', towerGeo, MAT.dark,
      [Math.cos(a) * r, -0.4, Math.sin(a) * r - 6],
      [rng.range(1.0, 1.7), rng.range(1.0, 1.8), rng.range(1.0, 1.7)],
      { instanced: true, quaternion: qAxisAngle([0, 1, 0], rng.range(0, Math.PI)) });
  }

  // Conduits + pylons.
  for (const z of [-4.4, 4.4]) {
    add('conduit', cyl, MAT.gold, [0, 0.32, z], [0.35, 13, 0.35],
      { quaternion: qAxisAngle([0, 0, 1], Math.PI / 2) });
  }
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3 + 0.3;
    add('pylon', octa, MAT.core, [Math.cos(a) * 4.6, 0.85, Math.sin(a) * 4.6],
      [0.68, 1.7, 0.68], { instanced: true, castShadow: false });
  }

  // Strategic settlement: houses, hall, resource crystals, trees (instanced).
  const settlement = world.createEntity('settlement', { position: [-18.5, 0, 3] });
  for (let i = 0; i < 6; i++) {
    const hx = (i % 3) * 3.4 - 3.4, hz = Math.floor(i / 3) * 3.6 - 1.8;
    add('dwelling', box, MAT.stone, [hx, 0.8, hz], [2.2, 1.6, 2.0],
      { parent: settlement, instanced: true });
    add('roof', prism, MAT.crimson, [hx, 2.0, hz], [2.6, 0.9, 2.4],
      { parent: settlement, instanced: true });
  }
  add('settlement-hall', cyl, MAT.dark, [0, 1.6, 4.6], [3.4, 3.2, 3.4], { parent: settlement });
  add('hall-finial', octa, MAT.gold, [0, 3.9, 4.6], [0.8, 1.4, 0.8], { parent: settlement });
  for (let i = 0; i < 8; i++) {
    add('resource-crystal', octa, MAT.agent,
      [rng.range(-6, 6), 0.55, rng.range(-5.5, -3.5)], [0.55, 1.15, 0.55],
      { parent: settlement, instanced: true, castShadow: false });
  }
  for (let i = 0; i < 42; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(15, 38);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.abs(x) < 14 && Math.abs(z) < 11) continue;
    if (Math.hypot(x - 15.5, z - 6.5) < 6.5) continue;
    if (Math.hypot(x + 18.5, z - 3) < 8) continue;
    add('tree', cone, MAT.foliage, [x, 1.15, z],
      [rng.range(1.1, 1.9), rng.range(2.2, 3.6), rng.range(1.1, 1.9)],
      { instanced: true });
  }

  // Spacecraft on its landing platform (the 6DOF perspective flies this).
  add('landing-platform', cyl, MAT.dark, [15.5, 0.18, 6.5], [6.4, 0.36, 6.4]);
  add('platform-ring', torus, MAT.gold, [15.5, 0.4, 6.5], [6.0, 6.0, 6.0]);
  const ship = world.createEntity('spacecraft', {
    position: [15.5, 1.7, 6.5],
    components: { ship: true },
  });
  const shipPart = (name, geometry, mat, position, scale, opts = {}) =>
    world.createEntity(name, { parent: ship, geometry, material: mat, position, scale, ...opts });
  shipPart('ship-hull', box, MAT.hull, [0, 0, 0.25], [1.1, 0.72, 2.7]);
  shipPart('ship-nose', cone, MAT.hull, [0, 0, -1.85], [1.05, 1.6, 0.72],
    { quaternion: qAxisAngle([1, 0, 0], -Math.PI / 2) });
  shipPart('ship-canopy', sphere, MAT.canopy, [0, 0.38, -0.55], [0.72, 0.5, 1.25]);
  shipPart('ship-wing-l', box, MAT.crimson, [-1.25, -0.08, 0.85], [1.7, 0.09, 0.95],
    { quaternion: qAxisAngle([0, 1, 0], 0.38) });
  shipPart('ship-wing-r', box, MAT.crimson, [1.25, -0.08, 0.85], [1.7, 0.09, 0.95],
    { quaternion: qAxisAngle([0, 1, 0], -0.38) });
  shipPart('ship-fin', box, MAT.gold, [0, 0.62, 1.25], [0.09, 0.95, 0.8]);
  shipPart('ship-engine-l', cyl, MAT.core, [-0.42, 0, 1.62], [0.34, 0.3, 0.34],
    { quaternion: qAxisAngle([1, 0, 0], Math.PI / 2), castShadow: false });
  shipPart('ship-engine-r', cyl, MAT.core, [0.42, 0, 1.62], [0.34, 0.3, 0.34],
    { quaternion: qAxisAngle([1, 0, 0], Math.PI / 2), castShadow: false });

  // Animated biomechanical figures with procedural limb FK.
  const figures = [];
  const figureAt = (index, position, yaw) => {
    const root = world.createEntity(`figure-${index}`, {
      position, quaternion: qAxisAngle([0, 1, 0], yaw),
      components: { figure: { phase: index * 0.27 } },
    });
    const part = (name, geometry, mat, pos, scale, opts = {}) =>
      world.createEntity(name, { parent: root, geometry, material: mat, position: pos, scale, instanced: true, ...opts });
    const joints = {};
    joints.pelvis = part('pelvis', box, MAT.figure, [0, 0.95, 0], [0.52, 0.30, 0.34]);
    joints.torso = part('torso', box, MAT.figure, [0, 1.45, 0], [0.66, 0.72, 0.40]);
    part('chest-core', octa, MAT.core, [0, 1.52, 0.24], [0.32, 0.44, 0.2], { castShadow: false });
    joints.head = part('head', octa, MAT.figure, [0, 2.08, 0], [0.52, 0.72, 0.56]);
    part('crest', box, MAT.gold, [0, 2.42, -0.05], [0.06, 0.4, 0.46]);
    // Limb chains: shoulder/hip pivot entities -> upper segment -> elbow/knee
    // pivot -> lower segment. FK = hierarchy transforms + joint rotations.
    for (const side of [-1, 1]) {
      const label = side < 0 ? 'L' : 'R';
      const shoulder = world.createEntity(`shoulder-${label}`,
        { parent: root, position: [side * 0.46, 1.72, 0] });
      world.createEntity(`upper-arm-${label}`, { parent: shoulder, geometry: box,
        material: MAT.figure, position: [0, -0.3, 0], scale: [0.16, 0.62, 0.16] });
      const elbow = world.createEntity(`elbow-${label}`,
        { parent: shoulder, position: [0, -0.62, 0] });
      world.createEntity(`forearm-${label}`, { parent: elbow, geometry: box,
        material: MAT.dark, position: [0, -0.26, 0], scale: [0.13, 0.55, 0.13] });
      world.createEntity(`hand-${label}`, { parent: elbow, geometry: octa,
        material: MAT.gold, position: [0, -0.58, 0], scale: [0.2, 0.3, 0.2] });
      const hip = world.createEntity(`hip-${label}`,
        { parent: root, position: [side * 0.18, 0.88, 0] });
      world.createEntity(`thigh-${label}`, { parent: hip, geometry: box,
        material: MAT.dark, position: [0, -0.24, 0], scale: [0.2, 0.5, 0.2] });
      const knee = world.createEntity(`knee-${label}`,
        { parent: hip, position: [0, -0.48, 0] });
      world.createEntity(`shin-${label}`, { parent: knee, geometry: box,
        material: MAT.figure, position: [0, -0.2, 0], scale: [0.16, 0.44, 0.16] });
      joints[`shoulder${label}`] = shoulder;
      joints[`elbow${label}`] = elbow;
      joints[`hip${label}`] = hip;
      joints[`knee${label}`] = knee;
    }
    root.components.figure.joints = joints;
    root.components.figure.baseY = position[1];
    figures.push(root);
    return root;
  };
  figureAt(0, [-3.4, 0.5, 3.2], 0.5);
  figureAt(1, [3.4, 0.5, 3.2], -0.5);
  figureAt(2, [-3.4, 0.5, -3.4], 2.6);
  figureAt(3, [3.4, 0.5, -3.4], -2.6);
  figureAt(4, [0, 0.5, 5.6], Math.PI);

  // A*-driven agents on the hall grid.
  const agents = [];
  const waypoints = [[1, 1], [13, 1], [13, 7], [1, 7], [7, 3], [7, 5], [3, 4], [11, 4]];
  const assignRoute = (agent) => {
    let goal = waypoints[rng.int(0, waypoints.length - 1)];
    if (goal[0] === agent.cell[0] && goal[1] === agent.cell[1]) {
      goal = waypoints[(waypoints.indexOf(goal) + 1) % waypoints.length];
    }
    const path = astar(SANCTUM_GRID, agent.cell, goal);
    agent.path = path.slice(1).map(cellToWorld);
    agent.goalCell = goal;
    agent.pathIndex = 0;
  };
  for (let i = 0; i < 5; i++) {
    const start = waypoints[i % waypoints.length];
    const pos = cellToWorld(start);
    const entity = world.createEntity(`agent-${i}`, {
      position: [pos[0], 0.95, pos[2]],
      components: { agent: { speed: 1.5 + i * 0.12, state: 'seek' } },
    });
    world.createEntity('agent-body', { parent: entity, geometry: octa,
      material: MAT.agent, position: [0, 0, 0], scale: [0.6, 1.1, 0.6], castShadow: false, instanced: true });
    world.createEntity('agent-ring', { parent: entity, geometry: torus,
      material: MAT.gold, position: [0, -0.42, 0], scale: [0.85, 0.85, 0.85],
      instanced: true });
    const agent = { entity, cell: [...start], path: [], pathIndex: 0,
      goalCell: start, speed: 1.5 + i * 0.12 };
    assignRoute(agent);
    agents.push(agent);
  }

  // Bounded particle pool (hard capacity, recycled).
  const PARTICLE_CAPACITY = 420;
  const particles = {
    capacity: PARTICLE_CAPACITY,
    items: [],
    positions: new Float32Array(PARTICLE_CAPACITY * 3),
    sizes: new Float32Array(PARTICLE_CAPACITY),
    alphas: new Float32Array(PARTICLE_CAPACITY),
    count: 0,
    color: [1.0, 0.72, 0.3],
  };

  const sim = { world, core, ringA, ringB, ship, figures, agents, particles, rng,
    assignRoute, time: 0 };
  return sim;
}

/** Advance the persistent world. dt seconds; deterministic given seed. */
export function updateSanctum(sim, dt) {
  sim.time += dt;
  const t = sim.time;
  sim.world.time = t;

  // Core rings counter-rotate; core gently bobs. Null-guarded: the Studio
  // editor can delete/rename these entities, and play mode must not crash.
  const coreY = 3.6 + Math.sin(t * 0.9) * 0.09;
  if (sim.core) sim.core.position[1] = coreY;
  if (sim.ringA) {
    sim.ringA.position[1] = coreY;
    sim.ringA.quaternion = qMul(qAxisAngle([0, 1, 0], t * 0.35),
      qAxisAngle([1, 0, 0], Math.PI / 2.4));
  }
  if (sim.ringB) {
    sim.ringB.position[1] = coreY;
    sim.ringB.quaternion = qMul(qAxisAngle([0, 1, 0], -t * 0.22),
      qAxisAngle([1, 0, 0], Math.PI / 1.8));
  }

  // Figures: procedural gait FK (swing, elbow/knee flex, bob, head sway).
  for (const figure of sim.figures) {
    const f = figure.components.figure;
    const phase = (t * 0.55 * (f.gaitSpeed ?? 1) + f.phase) % 1;
    const swing = Math.sin(phase * Math.PI * 2);
    const bob = Math.abs(Math.sin(phase * Math.PI * 2)) * 0.06;
    figure.position[1] = f.baseY + bob;
    const j = f.joints || {};
    if (!j.shoulderL || !j.shoulderR || !j.elbowL || !j.elbowR ||
        !j.hipL || !j.hipR || !j.kneeL || !j.kneeR || !j.head || !j.torso) continue;
    j.shoulderL.quaternion = qAxisAngle([1, 0, 0], swing * 0.62);
    j.shoulderR.quaternion = qAxisAngle([1, 0, 0], -swing * 0.62);
    j.elbowL.quaternion = qAxisAngle([1, 0, 0], -0.35 - Math.max(0, -swing) * 0.55);
    j.elbowR.quaternion = qAxisAngle([1, 0, 0], -0.35 - Math.max(0, swing) * 0.55);
    j.hipL.quaternion = qAxisAngle([1, 0, 0], -swing * 0.55);
    j.hipR.quaternion = qAxisAngle([1, 0, 0], swing * 0.55);
    j.kneeL.quaternion = qAxisAngle([1, 0, 0], Math.max(0, swing) * 0.7);
    j.kneeR.quaternion = qAxisAngle([1, 0, 0], Math.max(0, -swing) * 0.7);
    j.head.quaternion = qAxisAngle([0, 1, 0], Math.sin(t * 0.4 + f.phase * 6) * 0.28);
    j.torso.quaternion = qAxisAngle([0, 1, 0], swing * 0.07);
  }

  // Agents follow A* paths; on arrival pick a new reachable goal.
  for (const agent of sim.agents) {
    if (agent.manual) continue; // squad-ordered by the vertical slice
    let remaining = agent.speed * dt;
    while (remaining > 0 && agent.pathIndex < agent.path.length) {
      const target = agent.path[agent.pathIndex];
      const dx = target[0] - agent.entity.position[0];
      const dz = target[2] - agent.entity.position[2];
      const dist = Math.hypot(dx, dz);
      if (dist <= remaining) {
        agent.entity.position[0] = target[0];
        agent.entity.position[2] = target[2];
        agent.pathIndex++;
        remaining -= dist;
      } else {
        agent.entity.position[0] += dx / dist * remaining;
        agent.entity.position[2] += dz / dist * remaining;
        remaining = 0;
      }
    }
    agent.entity.position[1] = 0.95 + Math.sin(t * 2.4 + agent.entity.id) * 0.07;
    agent.entity.quaternion = qAxisAngle([0, 1, 0], t * 0.8 + agent.entity.id);
    agent.state = agent.pathIndex < agent.path.length ? 'seek' : 'arrived';
    if (agent.pathIndex >= agent.path.length) {
      agent.cell = [...agent.goalCell];
      sim.assignRoute(agent);
      agent.state = 'seek';
    }
  }

  // Particles: emit from core, recycle oldest at capacity.
  const p = sim.particles;
  for (let i = 0; i < 3; i++) {
    if (p.items.length >= p.capacity) p.items.shift();
    const a = sim.rng.range(0, Math.PI * 2);
    const speed = sim.rng.range(0.25, 0.85);
    p.items.push({
      pos: [0, sim.core ? sim.core.position[1] : 3.6, 0],
      vel: [Math.cos(a) * speed, sim.rng.range(0.35, 1.05), Math.sin(a) * speed],
      life: sim.rng.range(1.0, 2.2), age: 0, size: sim.rng.range(2.2, 4.2),
    });
  }
  p.items = p.items.filter((item) => (item.age += dt) < item.life);
  p.count = Math.min(p.items.length, p.capacity);
  for (let i = 0; i < p.count; i++) {
    const item = p.items[i];
    item.vel[1] += 0.32 * dt; // buoyant rise
    item.pos[0] += item.vel[0] * dt;
    item.pos[1] += item.vel[1] * dt;
    item.pos[2] += item.vel[2] * dt;
    p.positions.set(item.pos, i * 3);
    p.sizes[i] = item.size;
    p.alphas[i] = clamp(1 - item.age / item.life, 0, 1) * 0.85;
  }
}
