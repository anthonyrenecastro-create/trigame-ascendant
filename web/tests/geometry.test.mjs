// Geometry regression tests: triangle winding must agree with vertex
// normals (front faces outward) or backface culling renders inside-out.
// Run: node --test 'web/tests/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as geo from '../engine/geometry.js';
import { buildSanctumWorld, updateSanctum, SANCTUM_GRID } from '../engine/world.js';
import { astar } from '../engine/nav.js';

function windingAgreement(g) {
  let agree = 0, total = 0;
  for (let i = 0; i < g.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => {
      const idx = g.indices[i + k];
      return g.positions.slice(idx * 3, idx * 3 + 3);
    });
    const ab = b.map((v, j) => v - a[j]);
    const ac = c.map((v, j) => v - a[j]);
    const n = [ab[1] * ac[2] - ab[2] * ac[1],
               ab[2] * ac[0] - ab[0] * ac[2],
               ab[0] * ac[1] - ab[1] * ac[0]];
    if (Math.hypot(...n) < 1e-9) continue; // degenerate pole triangles
    const vn = g.normals.slice(g.indices[i] * 3, g.indices[i] * 3 + 3);
    if (n[0] * vn[0] + n[1] * vn[1] + n[2] * vn[2] > 0) agree++;
    total++;
  }
  return agree / total;
}

test('primitive winding agrees with normals', () => {
  const primitives = {
    box: geo.box(), sphere: geo.sphere(), cylinder: geo.cylinder(),
    cone: geo.cone(), torus: geo.torus(), octahedron: geo.octahedron(),
    prism: geo.prism(), terrain: geo.terrain(20, 8),
    tower: geo.recursiveTower(4, 2.6, 1.35, 5),
  };
  for (const [name, g] of Object.entries(primitives)) {
    assert.ok(windingAgreement(g) > 0.98, `${name} winding inverted`);
    assert.ok(g.radius > 0 && g.triangleCount > 0, name);
  }
});

test('terrain is seeded-deterministic', () => {
  const a = geo.terrain(30, 12, 11), b = geo.terrain(30, 12, 11);
  assert.deepEqual(a.positions, b.positions);
});

test('sanctum world builds, agents stay on free cells, ids stable', () => {
  const sim = buildSanctumWorld();
  const ids = new Set([...sim.world.entities.keys()]);
  assert.equal(ids.size, sim.world.entities.size);
  assert.ok(sim.world.entities.size > 200);
  for (let i = 0; i < 600; i++) updateSanctum(sim, 1 / 60);
  for (const agent of sim.agents) {
    const cell = [Math.round(agent.entity.position[0] / 1.1) + 7,
                  Math.round(agent.entity.position[2] / 1.1) + 4];
    assert.notEqual(SANCTUM_GRID[cell[1]][cell[0]], '#',
      `agent in wall cell ${cell}`);
  }
  assert.ok(sim.particles.count <= sim.particles.capacity);
  const drawables = sim.world.updateTransforms();
  assert.ok(drawables.length > 150);
  for (const d of drawables) assert.ok(d.worldRadius > 0);
});

test('every sanctum waypoint is A*-reachable', () => {
  const waypoints = [[1, 1], [13, 1], [13, 7], [1, 7], [7, 3], [7, 5], [3, 4], [11, 4]];
  for (const a of waypoints) for (const b of waypoints) {
    assert.ok(astar(SANCTUM_GRID, a, b).length > 0, `${a} -> ${b}`);
  }
});
