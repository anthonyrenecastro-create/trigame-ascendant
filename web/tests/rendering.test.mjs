// Wave 1 (v0.3) rendering tests: layered material model, pure lighting /
// shadow / outline / bloom helpers mirrored by the GLSL, detailed
// architectural geometry, Studio kind registration, and Sanctum
// composition. Shader compilation itself needs a GPU context and is
// verified by headless screenshots, not here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { material, SURFACE_STYLES } from '../engine/scene.js';
import {
  surfaceStyleId, celDiffuse, pointLightAttenuation,
  outlinePixelsForDistance, bloomSoftWeight, shadowCamera,
  CEL_FRAGMENT_SOURCE, SKY_FRAGMENT_SOURCE, POST_FRAGMENT_SOURCE,
} from '../engine/renderer.js';
import * as geo from '../engine/geometry.js';
import { mInvert, mMultiply, mPerspective, mLookAt, mTransformPoint }
  from '../engine/math.js';
import {
  GEOMETRY_KINDS, geometryForKind, geometryKind, serializeProject,
  worldFromProject, findByName, DEFAULT_ENVIRONMENT, defaultGameplay,
} from '../engine/studio-core.js';
import { buildSanctumWorld, updateSanctum, SANCTUM_MATERIALS }
  from '../engine/world.js';

const approx = (actual, expected, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= eps,
    `${actual} !~= ${expected}`);

test('material defaults are backward-compatible with v0.2 saves', () => {
  const legacy = material({ name: 'old', baseColor: [0.5, 0.4, 0.3],
    emissiveStrength: 0.7 });
  assert.equal(legacy.surfaceStyle, 'plain');
  assert.deepEqual(legacy.secondaryColor, [0.5 * 0.58, 0.4 * 0.58, 0.3 * 0.58]);
  assert.equal(legacy.emissiveStrength, 0.7);
  assert.ok(legacy.detailStrength >= 0 && legacy.detailStrength <= 1);
  assert.ok(legacy.outlinePixels > 0);
});

test('material surface styles carry sensible physical defaults', () => {
  const metal = material({ surfaceStyle: 'metal' });
  assert.ok(metal.metalness > 0.7);
  assert.ok(metal.roughness < 0.5);
  assert.ok(metal.reflectionStrength > 0.4);
  const crystal = material({ surfaceStyle: 'crystal' });
  assert.ok(crystal.fresnelStrength > 0.6);
  const energy = material({ surfaceStyle: 'energy' });
  assert.ok(energy.emissivePattern > 0.5);
  assert.equal(material({ surfaceStyle: 'bogus' }).surfaceStyle, 'plain');
  assert.deepEqual([...SURFACE_STYLES],
    ['plain', 'stone', 'metal', 'crystal', 'terrain', 'foliage', 'energy']);
});

test('material fields clamp and colours are cloned', () => {
  const base = [0.2, 0.3, 0.4];
  const mat = material({ baseColor: base, detailStrength: 4,
    roughness: -1, metalness: 2, detailScale: -3, outlinePixels: 0 });
  base[0] = 0.99;
  assert.equal(mat.baseColor[0], 0.2);
  assert.equal(mat.detailStrength, 1);
  assert.equal(mat.roughness, 0);
  assert.equal(mat.metalness, 1);
  assert.ok(mat.detailScale > 0);
  assert.ok(mat.outlinePixels > 0);
});

test('surfaceStyleId maps every style and falls back to plain', () => {
  const ids = SURFACE_STYLES.map(surfaceStyleId);
  assert.deepEqual(ids, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(surfaceStyleId('nope'), 0);
  assert.equal(surfaceStyleId(undefined), 0);
});

test('celDiffuse is banded, wrapped, and monotonic', () => {
  assert.equal(celDiffuse(1, 4), 1);
  assert.equal(celDiffuse(-1, 4), 0);
  // Wrap lighting: at the terminator the banded term is already lifted,
  // and the smooth term extends past it.
  assert.ok(celDiffuse(0, 4) > 0);
  assert.ok(celDiffuse(-0.1, 0) > 0);
  let previous = -1;
  for (let ndl = -1; ndl <= 1.0001; ndl += 0.05) {
    const value = celDiffuse(ndl, 4);
    assert.ok(value >= previous - 1e-9, `not monotonic at ${ndl}`);
    assert.ok(value >= 0 && value <= 1);
    previous = value;
  }
  // Smooth mode (bands = 0) is the wrapped lambert term.
  approx(celDiffuse(0.36, 0), (0.36 + 0.28) / 1.28);
});

test('pointLightAttenuation honours radius and intensity', () => {
  approx(pointLightAttenuation(0, 10, 2), 2);
  assert.equal(pointLightAttenuation(10, 10, 2), 0);
  assert.equal(pointLightAttenuation(12, 10, 2), 0);
  assert.equal(pointLightAttenuation(1, 0, 2), 0);
  assert.ok(pointLightAttenuation(2, 10) > pointLightAttenuation(6, 10));
});

test('outline width is near-constant in pixels and tapers with distance', () => {
  approx(outlinePixelsForDistance(1.4, 0), 1.4);
  assert.ok(outlinePixelsForDistance(1.4, 10) < 1.4);
  assert.ok(outlinePixelsForDistance(1.4, 200) >= 0.7);
  assert.ok(outlinePixelsForDistance(1.4, 200) <
    outlinePixelsForDistance(1.4, 10));
});

test('bloomSoftWeight is a soft knee around the threshold', () => {
  assert.equal(bloomSoftWeight(0.2), 0);
  assert.equal(bloomSoftWeight(1.4), 1);
  const mid = bloomSoftWeight(0.72);
  assert.ok(mid > 0.3 && mid < 0.7);
});

test('shadowCamera snaps the focus to shadow texels', () => {
  const cam = shadowCamera([0.55, 0.62, 0.38], [0.3, 2, -0.2], 27, 2048);
  approx(cam.texelWorld, 54 / 2048);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const axis of [cam.basis.x, cam.basis.y]) {
    const coord = dot(axis, cam.center) / cam.texelWorld;
    approx(coord, Math.round(coord), 1e-4);
  }
  // The snapped centre projects to the middle of the shadow map.
  const ndc = mTransformPoint(cam.lightVP, cam.center);
  approx(ndc[0], 0, 1e-4);
  approx(ndc[1], 0, 1e-4);
  assert.ok(ndc[2] > -1 && ndc[2] < 1);
});

test('mInvert inverts a view-projection matrix', () => {
  const vp = mMultiply(mPerspective(1.0, 1.6, 0.1, 200),
    mLookAt([8, 6, 12], [0, 2, 0], [0, 1, 0]));
  const inv = mInvert(vp);
  assert.ok(inv);
  const identity = mMultiply(vp, inv);
  for (let i = 0; i < 16; i++) {
    approx(identity[i], i % 5 === 0 ? 1 : 0, 1e-4);
  }
  assert.equal(mInvert(new Float32Array(16)), null);
});

function windingAgreement(g) {
  let agree = 0, total = 0;
  for (let i = 0; i < g.indices.length; i += 3) {
    const pts = [0, 1, 2].map((k) => {
      const id = g.indices[i + k];
      return g.positions.slice(id * 3, id * 3 + 3);
    });
    const ab = pts[1].map((v, j) => v - pts[0][j]);
    const ac = pts[2].map((v, j) => v - pts[0][j]);
    const n = [ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    if (Math.hypot(...n) < 1e-9) continue;
    const vn = g.normals.slice(g.indices[i] * 3, g.indices[i] * 3 + 3);
    if (n[0] * vn[0] + n[1] * vn[1] + n[2] * vn[2] > 0) agree++;
    total++;
  }
  return agree / total;
}

test('detailed architecture geometry is winding-correct and kind-tagged', () => {
  const makers = {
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
  };
  for (const [kind, make] of Object.entries(makers)) {
    const g = make();
    assert.equal(g.__kind, kind, `${kind} tag`);
    assert.ok(g.triangleCount > 8, `${kind} has detail`);
    assert.ok(windingAgreement(g) > 0.97,
      `${kind} winding ${windingAgreement(g)}`);
    assert.ok(g.radius > 0.4, `${kind} radius`);
    assert.equal(g.positions.length / 3, g.normals.length / 3);
    assert.equal(g.positions.length / 3, g.uvs.length / 2);
  }
});

test('procedural geometry is deterministic per seed', () => {
  for (const make of [geo.rock, geo.canopy, geo.crystalCluster,
    geo.mountainRing]) {
    const a = make(123), b = make(123);
    assert.deepEqual(a.positions, b.positions);
    assert.deepEqual(a.indices, b.indices);
  }
  assert.notDeepEqual(geo.rock(1).positions, geo.rock(2).positions);
});

test('column and arch silhouettes have architectural proportions', () => {
  const column = geo.column();
  const ys = column.positions.filter((_, i) => i % 3 === 1);
  assert.ok(Math.max(...ys) > 1.0 && Math.max(...ys) < 1.15);
  assert.ok(Math.min(...ys) >= -0.01);
  const arch = geo.archFrame();
  const archYs = arch.positions.filter((_, i) => i % 3 === 1);
  assert.ok(Math.max(...archYs) > 1.0);
  // The arch opening is real geometry: no vertices block the centre low.
  const blocking = arch.positions.some((_, i, all) =>
    i % 3 === 0 && Math.abs(all[i]) < 0.2 && all[i + 1] < 0.5);
  assert.equal(blocking, false);
});

test('every Studio geometry kind round-trips through its maker', () => {
  assert.ok(GEOMETRY_KINDS.includes('column'));
  assert.ok(GEOMETRY_KINDS.includes('mountain-ring'));
  for (const kind of GEOMETRY_KINDS) {
    const g = geometryForKind(kind);
    assert.ok(g, `${kind} maker`);
    assert.equal(geometryKind(g), kind, `${kind} identification`);
  }
});

test('Sanctum uses the layered material families and new geometry', () => {
  const styles = new Set(Object.values(SANCTUM_MATERIALS)
    .map((m) => m.surfaceStyle));
  for (const style of ['stone', 'metal', 'crystal', 'terrain', 'foliage',
    'energy']) {
    assert.ok(styles.has(style), `missing surface style ${style}`);
  }
  const sim = buildSanctumWorld();
  const kinds = new Set();
  for (const entity of sim.world.entities.values()) {
    if (entity.geometry) kinds.add(geometryKind(entity.geometry));
  }
  for (const kind of ['column', 'arch-frame', 'buttress', 'panel', 'dais',
    'roof', 'crystal-cluster', 'canopy', 'rock', 'mountain-ring', 'banner',
    'obelisk', 'beveled-box']) {
    assert.ok(kinds.has(kind), `Sanctum missing geometry kind ${kind}`);
  }
});

test('floating shards and the third core ring animate', () => {
  const sim = buildSanctumWorld();
  assert.ok(sim.ringC);
  assert.ok(sim.floating.length >= 4);
  const before = sim.floating[0].entity.position[1];
  updateSanctum(sim, 0.6);
  assert.notEqual(sim.floating[0].entity.position[1], before);
  assert.ok(sim.ringC.quaternion.some((v) => Math.abs(v) > 0.01));
});

test('layered material fields survive project serialization', () => {
  const sim = buildSanctumWorld();
  const project = serializeProject({ world: sim.world,
    environment: DEFAULT_ENVIRONMENT, gameplay: defaultGameplay() });
  const restored = worldFromProject(JSON.parse(JSON.stringify(project)));
  const core = findByName(restored.root, 'core');
  assert.equal(core.material.surfaceStyle, 'energy');
  assert.deepEqual(core.material.secondaryColor,
    SANCTUM_MATERIALS.core.secondaryColor);
  assert.equal(core.material.emissivePattern,
    SANCTUM_MATERIALS.core.emissivePattern);
  const pillar = findByName(restored.root, 'pillar');
  assert.equal(geometryKind(pillar.geometry), 'column');
  assert.equal(pillar.material.surfaceStyle, 'stone');
});

test('shader sources carry the Wave 1 pipeline features', () => {
  // Contract checks only: compilation is verified headlessly with a real
  // WebGL2 context (SwiftShader screenshots), not by string matching.
  for (const token of ['uSurfaceStyle', 'uPointPos', 'uShadowRadius',
    'skyGradient', 'detailHeight', 'celDiffuse']) {
    assert.ok(CEL_FRAGMENT_SOURCE.includes(token), `cel shader ${token}`);
  }
  for (const token of ['aurora', 'star', 'moon', 'nebula']) {
    assert.ok(SKY_FRAGMENT_SOURCE.toLowerCase().includes(token),
      `sky shader ${token}`);
  }
  for (const token of ['uBloomWide', 'uGrainStrength', 'filmic']) {
    assert.ok(POST_FRAGMENT_SOURCE.includes(token), `post shader ${token}`);
  }
});
