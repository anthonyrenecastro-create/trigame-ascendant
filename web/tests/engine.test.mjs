// TriGame Ascendant — Wave 2 engine tests.
// Run from the repo root:  node --test 'web/tests/*.test.mjs'
// (On Node v24.22.1 here, `node --test web/tests/` treats the directory as a
// module path and fails with MODULE_NOT_FOUND; the glob/file form works.)
// No dependencies: node:test + node:assert/strict only.
//
// API under test (modules written in parallel to this contract):
//   ../engine/math.js — clamp, lerp, createRng, valueNoise2d, fbm2d,
//     vec3 (v3/add/sub/scale/dot/cross/length/normalize),
//     quat (qIdentity/qAxisAngle/qMul/qNormalize/qRotateVec/qSlerp),
//     mat4 (mIdentity/mMultiply/mPerspective/mOrtho/mLookAt/
//           mTransformPoint/mFromTRS), column-major,
//     isoProject/isoUnproject, frustumFromViewProj/sphereInFrustum.
//   ../engine/nav.js — astar, lineOfSight, castRayDDA.
//
// Conventions assumed (standard, right-handed, OpenGL-style clip space):
//   - Quaternions are [x, y, z, w]; qMul(a, b) applies b first, then a.
//   - Matrices are column-major; mMultiply(a, b) applies b first, then a.
//   - Camera looks down -Z; NDC z in [-1, 1] (near -> -1, far -> +1).
//   - valueNoise2d / fbm2d return values in [0, 1].
//   - DDA `side`: 0 = crossed a vertical (x) grid line, 1 = horizontal (y).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clamp,
  lerp,
  createRng,
  valueNoise2d,
  fbm2d,
  v3,
  add,
  sub,
  scale,
  dot,
  cross,
  length,
  normalize,
  qIdentity,
  qAxisAngle,
  qMul,
  qNormalize,
  qRotateVec,
  qSlerp,
  mIdentity,
  mMultiply,
  mPerspective,
  mOrtho,
  mLookAt,
  mTransformPoint,
  mFromTRS,
  isoProject,
  isoUnproject,
  frustumFromViewProj,
  sphereInFrustum,
} from '../engine/math.js';

import { astar, lineOfSight, castRayDDA } from '../engine/nav.js';

// ---------------------------------------------------------------- helpers

const EPS = 1e-6;

function approx(actual, expected, eps = 1e-5, msg) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    msg ?? `expected ${actual} ≈ ${expected} (eps ${eps})`,
  );
}

function approxArray(actual, expected, eps = 1e-5, msg) {
  assert.ok(actual != null, 'expected an array-like result, got null/undefined');
  assert.equal(
    actual.length,
    expected.length,
    `length mismatch: [${actual}] vs [${expected}]`,
  );
  for (let i = 0; i < expected.length; i++) {
    approx(actual[i], expected[i], eps, msg ?? `index ${i}: [${actual}] vs [${expected}]`);
  }
}

const SQRT1_2 = Math.SQRT1_2; // cos/sin of 45°

// ------------------------------------------------------------------ clamp / lerp

test('clamp bounds values inside, below, and above the range', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-3, 0, 10), 0);
  assert.equal(clamp(42, 0, 10), 10);
  assert.equal(clamp(0, 0, 10), 0);
  assert.equal(clamp(10, 0, 10), 10);
  assert.equal(clamp(0.5, -1, 1), 0.5);
  assert.equal(clamp(-2, -1, 1), -1);
});

test('lerp interpolates endpoints and midpoint', () => {
  assert.equal(lerp(0, 10, 0), 0);
  assert.equal(lerp(0, 10, 1), 10);
  assert.equal(lerp(0, 10, 0.5), 5);
  approx(lerp(-4, 4, 0.25), -2);
  approx(lerp(2, 2, 0.7), 2);
});

// ------------------------------------------------------------------ RNG

test('createRng is deterministic for the same seed', () => {
  const a = createRng(12345);
  const b = createRng(12345);
  const seqA = Array.from({ length: 100 }, () => a.next());
  const seqB = Array.from({ length: 100 }, () => b.next());
  assert.deepEqual(seqA, seqB);
});

test('createRng differs for different seeds', () => {
  const a = createRng(1);
  const b = createRng(2);
  const seqA = Array.from({ length: 20 }, () => a.next());
  const seqB = Array.from({ length: 20 }, () => b.next());
  assert.notDeepEqual(seqA, seqB);
});

test('rng.next() stays in [0, 1)', () => {
  const rng = createRng(987654321);
  for (let i = 0; i < 5000; i++) {
    const v = rng.next();
    assert.ok(v >= 0 && v < 1, `next() out of range: ${v}`);
  }
});

test('rng.range(a, b) stays within [a, b] and is deterministic', () => {
  const a = createRng(42);
  const b = createRng(42);
  for (let i = 0; i < 1000; i++) {
    const v = a.range(-3, 7);
    assert.equal(v, b.range(-3, 7));
    assert.ok(v >= -3 && v <= 7, `range() out of bounds: ${v}`);
  }
  // Degenerate range.
  approx(createRng(7).range(2.5, 2.5), 2.5);
});

test('rng.int(a, b) is an inclusive integer within [a, b]', () => {
  const rng = createRng(2024);
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const v = rng.int(1, 6); // a die
    assert.ok(Number.isInteger(v), `int() not an integer: ${v}`);
    assert.ok(v >= 1 && v <= 6, `int() out of bounds: ${v}`);
    seen.add(v);
  }
  // Both inclusive endpoints (and everything between) should appear.
  assert.deepEqual([...seen].sort((x, y) => x - y), [1, 2, 3, 4, 5, 6]);

  assert.equal(createRng(3).int(5, 5), 5);

  const neg = createRng(99);
  for (let i = 0; i < 500; i++) {
    const v = neg.int(-2, 2);
    assert.ok(Number.isInteger(v) && v >= -2 && v <= 2, `int() bad: ${v}`);
  }
});

// ------------------------------------------------------------------ noise

test('valueNoise2d is deterministic and bounded in [0, 1]', () => {
  for (const [x, y, seed] of [[0, 0, 1], [1.5, -2.25, 7], [-10.3, 4.7, 123], [100.1, 200.2, 0]]) {
    assert.equal(valueNoise2d(x, y, seed), valueNoise2d(x, y, seed));
  }
  for (let i = -20; i <= 20; i++) {
    for (let j = -20; j <= 20; j++) {
      const v = valueNoise2d(i * 0.37, j * 0.53, 1234);
      assert.ok(v >= -EPS && v <= 1 + EPS, `valueNoise2d out of [0,1]: ${v} at ${i},${j}`);
    }
  }
});

test('valueNoise2d varies across space and with seed', () => {
  const samples = new Set();
  for (let i = 0; i < 50; i++) {
    samples.add(valueNoise2d(i * 0.61, i * 0.17, 5).toFixed(6));
  }
  assert.ok(samples.size > 10, 'noise looks constant across space');

  const seedA = Array.from({ length: 20 }, (_, i) => valueNoise2d(i * 0.3, 1.1, 1));
  const seedB = Array.from({ length: 20 }, (_, i) => valueNoise2d(i * 0.3, 1.1, 2));
  assert.notDeepEqual(seedA, seedB);
});

test('fbm2d is deterministic and bounded in [0, 1]', () => {
  for (const [x, y, seed] of [[0, 0, 1], [3.3, -1.2, 9], [-7.7, 8.8, 42]]) {
    assert.equal(fbm2d(x, y, seed), fbm2d(x, y, seed));
    assert.equal(fbm2d(x, y, seed, 6), fbm2d(x, y, seed, 6));
  }
  for (let i = -15; i <= 15; i++) {
    for (let j = -15; j <= 15; j++) {
      for (const octaves of [1, 2, 4, 6]) {
        const v = fbm2d(i * 0.29, j * 0.41, 777, octaves);
        assert.ok(
          v >= -EPS && v <= 1 + EPS,
          `fbm2d(octaves=${octaves}) out of [0,1]: ${v} at ${i},${j}`,
        );
      }
    }
  }
});

test('fbm2d varies across space', () => {
  const samples = new Set();
  for (let i = 0; i < 50; i++) {
    samples.add(fbm2d(i * 0.43, i * 0.91, 11).toFixed(6));
  }
  assert.ok(samples.size > 10, 'fbm looks constant across space');
});

// ------------------------------------------------------------------ vec3

test('v3 builds a 3-component array', () => {
  approxArray(v3(1, 2, 3), [1, 2, 3]);
  approxArray(v3(0, 0, 0), [0, 0, 0]);
  approxArray(v3(-1.5, 0.25, 9), [-1.5, 0.25, 9]);
});

test('vec3 add/sub/scale', () => {
  approxArray(add([1, 2, 3], [4, -5, 6]), [5, -3, 9]);
  approxArray(sub([4, -5, 6], [1, 2, 3]), [3, -7, 3]);
  approxArray(scale([1, -2, 3], 2.5), [2.5, -5, 7.5]);
  approxArray(scale([1, -2, 3], 0), [0, 0, 0]);
  approxArray(scale([1, -2, 3], -1), [-1, 2, -3]);
});

test('vec3 dot and cross (right-handed)', () => {
  approx(dot([1, 2, 3], [4, 5, 6]), 32);
  approx(dot([1, 0, 0], [0, 1, 0]), 0);
  approx(dot([2, 0, 0], [3, 0, 0]), 6);

  approxArray(cross([1, 0, 0], [0, 1, 0]), [0, 0, 1]); // X × Y = Z
  approxArray(cross([0, 1, 0], [1, 0, 0]), [0, 0, -1]); // Y × X = -Z
  approxArray(cross([0, 1, 0], [0, 0, 1]), [1, 0, 0]); // Y × Z = X
  approxArray(cross([2, 3, 4], [5, 6, 7]), [-3, 6, -3]);
});

test('vec3 length and normalize', () => {
  approx(length([3, 4, 0]), 5);
  approx(length([0, 0, 0]), 0);
  approx(length([1, 2, 2]), 3);

  approxArray(normalize([3, 0, 4]), [0.6, 0, 0.8]);
  approxArray(normalize([0, -5, 0]), [0, -1, 0]);
  approx(length(normalize([1, 2, 3])), 1);
});

// ------------------------------------------------------------------ quat

test('qIdentity is [0,0,0,1] and leaves vectors unchanged', () => {
  approxArray(qIdentity(), [0, 0, 0, 1]);
  approxArray(qRotateVec(qIdentity(), [1, 2, 3]), [1, 2, 3]);
});

test('qAxisAngle + qRotateVec: 90° about Y maps +X to -Z (right-handed)', () => {
  const q = qAxisAngle([0, 1, 0], Math.PI / 2);
  approxArray(qRotateVec(q, [1, 0, 0]), [0, 0, -1], 1e-6);
  approxArray(qRotateVec(q, [0, 0, 1]), [1, 0, 0], 1e-6);
  approxArray(qRotateVec(q, [0, 1, 0]), [0, 1, 0], 1e-6); // axis unchanged
});

test('qAxisAngle: 90° about X maps +Y to +Z; 90° about Z maps +X to +Y', () => {
  approxArray(qRotateVec(qAxisAngle([1, 0, 0], Math.PI / 2), [0, 1, 0]), [0, 0, 1], 1e-6);
  approxArray(qRotateVec(qAxisAngle([1, 0, 0], Math.PI / 2), [0, 0, 1]), [0, -1, 0], 1e-6);
  approxArray(qRotateVec(qAxisAngle([0, 0, 1], Math.PI / 2), [1, 0, 0]), [0, 1, 0], 1e-6);
  approxArray(qRotateVec(qAxisAngle([0, 0, 1], Math.PI / 2), [0, 1, 0]), [-1, 0, 0], 1e-6);
});

test('qAxisAngle: 180° and 0° rotations, length preserved', () => {
  approxArray(qRotateVec(qAxisAngle([0, 1, 0], Math.PI), [1, 0, 0]), [-1, 0, 0], 1e-6);
  approxArray(qRotateVec(qAxisAngle([0, 1, 0], 0), [1, 2, 3]), [1, 2, 3], 1e-6);

  const q = qAxisAngle(normalize([1, 1, 1]), 1.234);
  const v = [3, -2, 5];
  approx(length(qRotateVec(q, v)), length(v), 1e-5);
  // A unit quaternion from axis-angle.
  approx(Math.hypot(...q), 1, 1e-6);
});

test('qMul composes rotations (same axis adds angles)', () => {
  const y90 = qAxisAngle([0, 1, 0], Math.PI / 2);
  const y180 = qMul(y90, y90);
  approxArray(qRotateVec(y180, [1, 0, 0]), [-1, 0, 0], 1e-6);
  approxArray(qRotateVec(y180, [0, 0, 1]), [0, 0, -1], 1e-6);

  // Identity is a left/right unit (up to sign, so compare rotated vectors).
  approxArray(qRotateVec(qMul(qIdentity(), y90), [1, 0, 0]), [0, 0, -1], 1e-6);
  approxArray(qRotateVec(qMul(y90, qIdentity()), [1, 0, 0]), [0, 0, -1], 1e-6);
});

test('qMul(a, b) applies b first, then a', () => {
  const a = qAxisAngle([0, 1, 0], Math.PI / 2); // yaw
  const b = qAxisAngle([1, 0, 0], Math.PI / 2); // pitch
  for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 2, 3]]) {
    approxArray(
      qRotateVec(qMul(a, b), v),
      qRotateVec(a, qRotateVec(b, v)),
      1e-5,
      `qMul order mismatch for v=[${v}]`,
    );
  }
  // Concrete: pitch +Y->+Z first, then yaw +Z->+X, so [0,1,0] -> [1,0,0].
  approxArray(qRotateVec(qMul(a, b), [0, 1, 0]), [1, 0, 0], 1e-6);
});

test('qNormalize produces a unit quaternion', () => {
  approxArray(qNormalize([0, 0, 0, 2]), [0, 0, 0, 1]);
  const q = qNormalize([1, 2, 3, 4]);
  approx(Math.hypot(...q), 1, 1e-6);
  // Direction preserved: components stay proportional.
  approx(q[1] / q[0], 2, 1e-6);
  approx(q[3] / q[0], 4, 1e-6);
});

test('qSlerp endpoints and midpoint', () => {
  const a = qIdentity();
  const b = qAxisAngle([0, 1, 0], Math.PI / 2); // 90° yaw

  approxArray(qRotateVec(qSlerp(a, b, 0), [1, 0, 0]), [1, 0, 0], 1e-6);
  approxArray(qRotateVec(qSlerp(a, b, 1), [1, 0, 0]), [0, 0, -1], 1e-6);

  // Midpoint is a 45° yaw: +X -> [cos45, 0, -sin45].
  const mid = qSlerp(a, b, 0.5);
  approxArray(qRotateVec(mid, [1, 0, 0]), [SQRT1_2, 0, -SQRT1_2], 1e-6);
  approx(Math.hypot(...mid), 1, 1e-6);

  // Quarter point is a 22.5° yaw.
  approxArray(
    qRotateVec(qSlerp(a, b, 0.25), [1, 0, 0]),
    [Math.cos(Math.PI / 8), 0, -Math.sin(Math.PI / 8)],
    1e-6,
  );
});

test('qSlerp between identical quaternions is that rotation', () => {
  const q = qAxisAngle([0, 0, 1], Math.PI / 3);
  approxArray(qRotateVec(qSlerp(q, q, 0.5), [1, 0, 0]), qRotateVec(q, [1, 0, 0]), 1e-6);
});

// ------------------------------------------------------------------ mat4

test('mIdentity leaves points unchanged and is 16 elements', () => {
  const m = mIdentity();
  assert.equal(m.length, 16);
  approxArray(mTransformPoint(m, [1, 2, 3]), [1, 2, 3]);
  approxArray(mTransformPoint(m, [-4, 0.5, 9]), [-4, 0.5, 9]);
});

test('mFromTRS: translation only', () => {
  const m = mFromTRS([10, -2, 3], qIdentity(), [1, 1, 1]);
  approxArray(mTransformPoint(m, [1, 1, 1]), [11, -1, 4], 1e-5);
  approxArray(mTransformPoint(m, [0, 0, 0]), [10, -2, 3], 1e-5);
});

test('mFromTRS: scale only (non-uniform)', () => {
  const m = mFromTRS([0, 0, 0], qIdentity(), [2, 3, 4]);
  approxArray(mTransformPoint(m, [1, 1, 1]), [2, 3, 4], 1e-5);
  approxArray(mTransformPoint(m, [-1, 0.5, 2]), [-2, 1.5, 8], 1e-5);
});

test('mFromTRS: rotation only matches qRotateVec', () => {
  const q = qAxisAngle([0, 1, 0], Math.PI / 2);
  const m = mFromTRS([0, 0, 0], q, [1, 1, 1]);
  approxArray(mTransformPoint(m, [1, 0, 0]), [0, 0, -1], 1e-5);
  approxArray(mTransformPoint(m, [1, 2, 3]), qRotateVec(q, [1, 2, 3]), 1e-5);
});

test('mFromTRS: full TRS applies scale, then rotation, then translation', () => {
  // [1,0,0] --scale 2--> [2,0,0] --yaw90--> [0,0,-2] --translate--> [10,0,-2]
  const m = mFromTRS([10, 0, 0], qAxisAngle([0, 1, 0], Math.PI / 2), [2, 2, 2]);
  approxArray(mTransformPoint(m, [1, 0, 0]), [10, 0, -2], 1e-5);
  approxArray(mTransformPoint(m, [0, 0, 0]), [10, 0, 0], 1e-5);
  // [0,1,0] --scale--> [0,2,0] --yaw (axis)--> [0,2,0] --> [10,2,0]
  approxArray(mTransformPoint(m, [0, 1, 0]), [10, 2, 0], 1e-5);
});

test('mMultiply(a, b) applies b first, then a', () => {
  const translate = mFromTRS([10, 0, 0], qIdentity(), [1, 1, 1]);
  const scale2 = mFromTRS([0, 0, 0], qIdentity(), [2, 2, 2]);

  // translate ∘ scale: [1,0,0] -> [2,0,0] -> [12,0,0]
  approxArray(mTransformPoint(mMultiply(translate, scale2), [1, 0, 0]), [12, 0, 0], 1e-5);
  // scale ∘ translate: [1,0,0] -> [11,0,0] -> [22,0,0]
  approxArray(mTransformPoint(mMultiply(scale2, translate), [1, 0, 0]), [22, 0, 0], 1e-5);

  // Identity is a unit on both sides.
  approxArray(mTransformPoint(mMultiply(mIdentity(), translate), [1, 2, 3]), [11, 2, 3], 1e-5);
  approxArray(mTransformPoint(mMultiply(translate, mIdentity()), [1, 2, 3]), [11, 2, 3], 1e-5);
});

test('mPerspective: point in front maps to NDC z in [-1, 1]', () => {
  const proj = mPerspective(Math.PI / 2, 1, 1, 10);
  const mid = mTransformPoint(proj, [0, 0, -5]);
  approx(mid[0], 0, 1e-5);
  approx(mid[1], 0, 1e-5);
  assert.ok(mid[2] >= -1 && mid[2] <= 1, `NDC z out of range: ${mid[2]}`);
  // Analytic: ((far+near)/(near-far) * -5 + 2*far*near/(near-far)) / 5
  approx(mid[2], ((11 / -9) * -5 + 20 / -9) / 5, 1e-5);
});

test('mPerspective: near plane -> NDC z -1, far plane -> +1', () => {
  const proj = mPerspective(Math.PI / 3, 16 / 9, 0.5, 100);
  approx(mTransformPoint(proj, [0, 0, -0.5])[2], -1, 1e-4);
  approx(mTransformPoint(proj, [0, 0, -100])[2], 1, 1e-4);
  // A point between near and far lands strictly between.
  const z = mTransformPoint(proj, [0, 0, -10])[2];
  assert.ok(z > -1 && z < 1, `NDC z not interior: ${z}`);
});

test('mPerspective: frustum edges at 90° fov map to NDC ±1', () => {
  const proj = mPerspective(Math.PI / 2, 1, 1, 10);
  // At z=-5 with 90° fov, half-extent is 5 in both x and y.
  approxArray(mTransformPoint(proj, [5, 0, -5]).slice(0, 2), [1, 0], 1e-5);
  approxArray(mTransformPoint(proj, [-5, 0, -5]).slice(0, 2), [-1, 0], 1e-5);
  approxArray(mTransformPoint(proj, [0, 5, -5]).slice(0, 2), [0, 1], 1e-5);
  approxArray(mTransformPoint(proj, [0, -5, -5]).slice(0, 2), [0, -1], 1e-5);
  // Perspective divide: same direction, twice as far, same NDC x/y.
  approxArray(mTransformPoint(proj, [10, 0, -10]).slice(0, 2), [1, 0], 1e-5);
});

test('mPerspective: aspect ratio widens x', () => {
  const proj = mPerspective(Math.PI / 2, 2, 1, 10); // aspect 2
  // At z=-5: half-height 5, half-width 10.
  approx(mTransformPoint(proj, [10, 0, -5])[0], 1, 1e-5);
  approx(mTransformPoint(proj, [0, 5, -5])[1], 1, 1e-5);
});

test('mOrtho maps the box to the NDC cube', () => {
  const proj = mOrtho(-2, 2, -1, 1, 0, 10);
  approxArray(mTransformPoint(proj, [0, 0, -5]), [0, 0, 0], 1e-5); // center
  approxArray(mTransformPoint(proj, [-2, -1, 0]), [-1, -1, -1], 1e-5); // near corner
  approxArray(mTransformPoint(proj, [2, 1, -10]), [1, 1, 1], 1e-5); // far corner
  approxArray(mTransformPoint(proj, [1, 0.5, -2.5]), [0.5, 0.5, -0.5], 1e-5);
});

test('mLookAt: target lands on -Z in view space', () => {
  const view = mLookAt([0, 0, 5], [0, 0, 0], [0, 1, 0]);
  approxArray(mTransformPoint(view, [0, 0, 0]), [0, 0, -5], 1e-5);
  approxArray(mTransformPoint(view, [0, 0, 5]), [0, 0, 0], 1e-5); // eye -> origin
  approxArray(mTransformPoint(view, [1, 0, 5]), [1, 0, 0], 1e-5); // right stays right
  approxArray(mTransformPoint(view, [0, 1, 5]), [0, 1, 0], 1e-5); // up stays up
});

test('mLookAt: looking down +X puts target on -Z, world +Z to the right', () => {
  const view = mLookAt([0, 0, 0], [10, 0, 0], [0, 1, 0]);
  approxArray(mTransformPoint(view, [10, 0, 0]), [0, 0, -10], 1e-5);
  // Right-handed view space: forward +X, up +Y => right is +Z in world.
  approxArray(mTransformPoint(view, [0, 0, 1]), [1, 0, 0], 1e-5);
  approxArray(mTransformPoint(view, [0, 0, -1]), [-1, 0, 0], 1e-5);
  approxArray(mTransformPoint(view, [0, 1, 0]), [0, 1, 0], 1e-5);
});

test('view-projection pipeline: visible point lands inside NDC cube', () => {
  const proj = mPerspective(Math.PI / 2, 1, 1, 10);
  const view = mLookAt([0, 0, 5], [0, 0, 0], [0, 1, 0]);
  const vp = mMultiply(proj, view);
  const ndc = mTransformPoint(vp, [0, 0, 0]); // 5 units in front of camera
  approx(ndc[0], 0, 1e-5);
  approx(ndc[1], 0, 1e-5);
  assert.ok(ndc[2] > -1 && ndc[2] < 1, `NDC z out of range: ${ndc[2]}`);
});

// ------------------------------------------------------------------ iso

test('isoProject matches sx=(x-z)*tileW/2, sy=(x+z)*tileH/2', () => {
  approxArray(isoProject(0, 0), [0, 0]);
  approxArray(isoProject(1, 0), [32, 16]); // default tile 64x32
  approxArray(isoProject(0, 1), [-32, 16]);
  approxArray(isoProject(2, 3), [-32, 80]);
  approxArray(isoProject(-1, -1), [0, -32]);
  approxArray(isoProject(1, 1), [0, 32]);
});

test('isoProject honors custom tile size', () => {
  approxArray(isoProject(1, 0, 128, 64), [64, 32]);
  approxArray(isoProject(3, 1, 10, 10), [10, 20]);
});

test('iso round-trip: unproject(project(p)) == p', () => {
  const points = [[0, 0], [1, 0], [0, 1], [3, 7], [-2, 5], [10, -4], [0.5, 2.25], [-3.5, -6.5]];
  for (const [x, z] of points) {
    const [sx, sy] = isoProject(x, z);
    approxArray(isoUnproject(sx, sy), [x, z], 1e-9, `round-trip failed for [${x},${z}]`);
  }
  // Custom tile size round-trip.
  for (const [x, z] of points) {
    const [sx, sy] = isoProject(x, z, 128, 48);
    approxArray(isoUnproject(sx, sy, 128, 48), [x, z], 1e-9);
  }
});

test('isoUnproject inverts known screen points', () => {
  approxArray(isoUnproject(0, 0), [0, 0]);
  approxArray(isoUnproject(32, 16), [1, 0]);
  approxArray(isoUnproject(-32, 16), [0, 1]);
  approxArray(isoUnproject(0, 32), [1, 1]);
});

// ------------------------------------------------------------------ frustum

// Camera at origin looking down -Z, 90° fov, aspect 1, near 1, far 10.
function testFrustum() {
  const proj = mPerspective(Math.PI / 2, 1, 1, 10);
  const view = mLookAt([0, 0, 0], [0, 0, -1], [0, 1, 0]);
  return frustumFromViewProj(mMultiply(proj, view));
}

test('frustumFromViewProj returns 6 planes', () => {
  const planes = testFrustum();
  assert.equal(planes.length, 6);
});

test('sphereInFrustum: sphere in front is visible', () => {
  const planes = testFrustum();
  assert.equal(sphereInFrustum(planes, [0, 0, -5], 1), true);
  assert.equal(sphereInFrustum(planes, [0, 0, -2], 0.5), true);
  assert.equal(sphereInFrustum(planes, [2, -1, -5], 1), true);
});

test('sphereInFrustum: sphere behind camera is culled', () => {
  const planes = testFrustum();
  assert.equal(sphereInFrustum(planes, [0, 0, 5], 1), false);
  assert.equal(sphereInFrustum(planes, [0, 0, 100], 1), false);
});

test('sphereInFrustum: sphere beyond far plane / before near plane is culled', () => {
  const planes = testFrustum();
  assert.equal(sphereInFrustum(planes, [0, 0, -50], 1), false); // beyond far=10
  assert.equal(sphereInFrustum(planes, [0, 0, -0.2], 0.1), false); // before near=1
});

test('sphereInFrustum: sphere off to the side is culled, straddling sphere kept', () => {
  const planes = testFrustum();
  // At z=-5 the half-width is 5 (90° fov).
  assert.equal(sphereInFrustum(planes, [100, 0, -5], 1), false);
  assert.equal(sphereInFrustum(planes, [-100, 0, -5], 1), false);
  assert.equal(sphereInFrustum(planes, [0, 100, -5], 1), false);
  assert.equal(sphereInFrustum(planes, [0, -100, -5], 1), false);
  // Center just outside the right plane but radius reaches across it:
  // plane distance is (5.5-5)/sqrt(2) ≈ 0.35 < radius 1.
  assert.equal(sphereInFrustum(planes, [5.5, 0, -5], 1), true);
  // Same center with a tiny radius is fully outside.
  assert.equal(sphereInFrustum(planes, [5.5, 0, -5], 0.1), false);
});

test('sphereInFrustum respects a translated camera', () => {
  const proj = mPerspective(Math.PI / 2, 1, 1, 10);
  const view = mLookAt([0, 0, 5], [0, 0, 0], [0, 1, 0]);
  const planes = frustumFromViewProj(mMultiply(proj, view));
  assert.equal(sphereInFrustum(planes, [0, 0, 0], 1), true); // in front
  assert.equal(sphereInFrustum(planes, [0, 0, 10], 1), false); // behind
});

// ------------------------------------------------------------------ A*

function assertValidPath(grid, path, start, goal) {
  assert.ok(Array.isArray(path), 'path should be an array');
  assert.ok(path.length > 0, 'path should not be empty');
  assert.deepEqual(path[0], start, 'path must start at start');
  assert.deepEqual(path[path.length - 1], goal, 'path must end at goal');
  for (let i = 0; i < path.length; i++) {
    const [x, y] = path[i];
    assert.ok(Number.isInteger(x) && Number.isInteger(y), `non-integer cell [${x},${y}]`);
    assert.ok(y >= 0 && y < grid.length && x >= 0 && x < grid[y].length, `cell out of grid [${x},${y}]`);
    assert.notEqual(grid[y][x], '#', `path goes through a wall at [${x},${y}]`);
    if (i > 0) {
      const [px, py] = path[i - 1];
      assert.equal(
        Math.abs(x - px) + Math.abs(y - py),
        1,
        `path not 4-connected between [${px},${py}] and [${x},${y}]`,
      );
    }
  }
}

test('astar finds a straight path on an open grid', () => {
  const grid = ['.....', '.....', '.....'];
  const path = astar(grid, [0, 1], [4, 1]);
  assertValidPath(grid, path, [0, 1], [4, 1]);
  assert.equal(path.length, 5); // Manhattan distance 4 + start cell
});

test('astar finds an optimal path on an open grid (Manhattan length)', () => {
  const grid = Array.from({ length: 5 }, () => '.....');
  const path = astar(grid, [0, 0], [4, 3]);
  assertValidPath(grid, path, [0, 0], [4, 3]);
  assert.equal(path.length, 4 + 3 + 1);
});

test('astar routes around a wall through the only gap', () => {
  const grid = [
    '..#..',
    '..#..',
    '..#..',
    '..#..',
    '.....',
  ];
  const path = astar(grid, [0, 0], [4, 0]);
  assertValidPath(grid, path, [0, 0], [4, 0]);
  // Only way through is the bottom row: down 4, across 4, up 4 = 12 steps.
  assert.equal(path.length, 13);
  assert.ok(
    path.some(([x, y]) => x === 2 && y === 4),
    'path must pass through the gap cell [2,4]',
  );
});

test('astar routes around an L-shaped obstacle', () => {
  const grid = [
    '......',
    '.####.',
    '....#.',
    '.##.#.',
    '......',
  ];
  const path = astar(grid, [0, 0], [5, 4]);
  assertValidPath(grid, path, [0, 0], [5, 4]);
});

test('astar returns [] when the goal is enclosed', () => {
  const grid = [
    '.....',
    '.###.',
    '.#.#.',
    '.###.',
    '.....',
  ];
  assert.deepEqual(astar(grid, [0, 0], [2, 2]), []);
});

test('astar returns [] for a blocked goal or blocked start', () => {
  const grid = [
    '.....',
    '..#..',
    '.....',
  ];
  assert.deepEqual(astar(grid, [0, 0], [2, 1]), []); // goal is '#'
  assert.deepEqual(astar(grid, [2, 1], [0, 0]), []); // start is '#'
});

test('astar is 4-connected: no diagonal corner cutting', () => {
  const grid = [
    '.#',
    '#.',
  ];
  assert.deepEqual(astar(grid, [0, 0], [1, 1]), []);
});

test('astar start == goal returns the single cell', () => {
  const grid = ['...', '...', '...'];
  assert.deepEqual(astar(grid, [1, 1], [1, 1]), [[1, 1]]);
});

test('astar handles a single-row corridor', () => {
  const grid = ['.....'];
  const path = astar(grid, [4, 0], [0, 0]);
  assertValidPath(grid, path, [4, 0], [0, 0]);
  assert.equal(path.length, 5);
});

// ------------------------------------------------------------------ line of sight

test('lineOfSight: clear horizontal and vertical lines', () => {
  const grid = [
    '.....',
    '.....',
    '.....',
  ];
  assert.equal(lineOfSight(grid, [0, 1], [4, 1]), true);
  assert.equal(lineOfSight(grid, [2, 0], [2, 2]), true);
  assert.equal(lineOfSight(grid, [4, 1], [0, 1]), true); // reversed
});

test('lineOfSight: adjacent free cells and same cell are visible', () => {
  const grid = ['...', '...', '...'];
  assert.equal(lineOfSight(grid, [1, 1], [2, 1]), true);
  assert.equal(lineOfSight(grid, [1, 1], [1, 2]), true);
  assert.equal(lineOfSight(grid, [1, 1], [1, 1]), true);
});

test('lineOfSight: a wall between blocks the view', () => {
  const grid = [
    '.....',
    '..#..',
    '.....',
  ];
  assert.equal(lineOfSight(grid, [0, 1], [4, 1]), false); // wall at [2,1]
  assert.equal(lineOfSight(grid, [4, 1], [0, 1]), false); // reversed
  assert.equal(lineOfSight(grid, [2, 0], [2, 2]), false); // vertical through wall
  // Lines that miss the wall stay clear.
  assert.equal(lineOfSight(grid, [0, 0], [4, 0]), true);
  assert.equal(lineOfSight(grid, [0, 1], [1, 1]), true); // stops before the wall
});

test('lineOfSight: blocked target cell is not visible', () => {
  const grid = [
    '.....',
    '..#..',
    '.....',
  ];
  assert.equal(lineOfSight(grid, [0, 1], [2, 1]), false);
  assert.equal(lineOfSight(grid, [1, 1], [2, 1]), false); // even adjacent
});

test('lineOfSight: diagonal clear vs diagonal through a wall cell', () => {
  const open = ['...', '...', '...'];
  assert.equal(lineOfSight(open, [0, 0], [2, 2]), true);

  const blocked = ['...', '.#.', '...'];
  assert.equal(lineOfSight(blocked, [0, 0], [2, 2]), false);
  assert.equal(lineOfSight(blocked, [2, 2], [0, 0]), false);
});

test('lineOfSight: full wall row blocks, gap in wall allows', () => {
  const walled = [
    '.....',
    '#####',
    '.....',
  ];
  assert.equal(lineOfSight(walled, [2, 0], [2, 2]), false);

  const gapped = [
    '.....',
    '##.##',
    '.....',
  ];
  assert.equal(lineOfSight(gapped, [2, 0], [2, 2]), true); // through the gap
  assert.equal(lineOfSight(gapped, [0, 0], [0, 2]), false); // into the wall
});

// ------------------------------------------------------------------ DDA raycast

// 7x7 room: '#' border, '.' interior (cells 1..5). Center cell [3,3],
// its center is at [3.5, 3.5]; every wall face is 2.5 cells away axis-aligned.
const ROOM = [
  '#######',
  '#.....#',
  '#.....#',
  '#.....#',
  '#.....#',
  '#.....#',
  '#######',
];

test('castRayDDA: axis-aligned rays from room center hit at distance 2.5', () => {
  const origin = [3.5, 3.5];

  const east = castRayDDA(ROOM, origin, [1, 0]);
  assert.equal(east.hit, true);
  approx(east.distance, 2.5, 1e-6);
  assert.deepEqual(east.cell, [6, 3]);
  assert.equal(east.side, 0); // crossed a vertical grid line

  const west = castRayDDA(ROOM, origin, [-1, 0]);
  assert.equal(west.hit, true);
  approx(west.distance, 2.5, 1e-6);
  assert.deepEqual(west.cell, [0, 3]);
  assert.equal(west.side, 0);

  const south = castRayDDA(ROOM, origin, [0, 1]);
  assert.equal(south.hit, true);
  approx(south.distance, 2.5, 1e-6);
  assert.deepEqual(south.cell, [3, 6]);
  assert.equal(south.side, 1); // crossed a horizontal grid line

  const north = castRayDDA(ROOM, origin, [0, -1]);
  assert.equal(north.hit, true);
  approx(north.distance, 2.5, 1e-6);
  assert.deepEqual(north.cell, [3, 0]);
  assert.equal(north.side, 1);
});

test('castRayDDA: diagonal rays in all four quadrants', () => {
  const origin = [3.5, 3.5];
  // Diagonal reaches the room corner (6,6)-style point: 2.5 cells in each
  // axis, so Euclidean distance = 2.5 * sqrt(2).
  const expected = 2.5 * Math.SQRT2;
  for (const dir of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const hit = castRayDDA(ROOM, origin, dir);
    assert.equal(hit.hit, true, `no hit for dir [${dir}]`);
    approx(hit.distance, expected, 1e-6, `diagonal distance for dir [${dir}]`);
    assert.ok(hit.distance > 0);
    // Exact corner cell depends on tie-breaking; it must be a wall cell.
    const [cx, cy] = hit.cell;
    assert.equal(ROOM[cy][cx], '#', `hit cell [${cx},${cy}] is not a wall`);
    assert.ok(hit.side === 0 || hit.side === 1);
  }
});

test('castRayDDA: direction need not be normalized; distance is in cell units', () => {
  const origin = [3.5, 3.5];
  // Same ray as east, scaled directions give the same distance.
  approx(castRayDDA(ROOM, origin, [10, 0]).distance, 2.5, 1e-6);
  approx(castRayDDA(ROOM, origin, [0.01, 0]).distance, 2.5, 1e-6);
  approx(castRayDDA(ROOM, origin, [2, 2]).distance, 2.5 * Math.SQRT2, 1e-6);
});

test('castRayDDA: shallow diagonal hits the east wall at analytic distance', () => {
  // dir [2,1]: reaches x=6 after dx=2.5, i.e. distance 2.5 / (2/sqrt(5));
  // y there is 3.5 + 1.25 = 4.75, so the hit cell is [6,4], side 0.
  const hit = castRayDDA(ROOM, [3.5, 3.5], [2, 1]);
  assert.equal(hit.hit, true);
  approx(hit.distance, (2.5 * Math.sqrt(5)) / 2, 1e-6);
  assert.deepEqual(hit.cell, [6, 4]);
  assert.equal(hit.side, 0);

  // Steep diagonal dir [1,2]: reaches y=6 after dy=2.5, distance
  // 2.5 / (2/sqrt(5)); x there is 3.5 + 1.25 = 4.75, hit cell [4,6], side 1.
  const steep = castRayDDA(ROOM, [3.5, 3.5], [1, 2]);
  assert.equal(steep.hit, true);
  approx(steep.distance, (2.5 * Math.sqrt(5)) / 2, 1e-6);
  assert.deepEqual(steep.cell, [4, 6]);
  assert.equal(steep.side, 1);
});

test('castRayDDA: off-center origin gives asymmetric distances', () => {
  // Origin [2.25, 3.5]: west wall face at x=1 (distance 1.25),
  // east wall face at x=6 (distance 3.75).
  const west = castRayDDA(ROOM, [2.25, 3.5], [-1, 0]);
  approx(west.distance, 1.25, 1e-6);
  assert.deepEqual(west.cell, [0, 3]);

  const east = castRayDDA(ROOM, [2.25, 3.5], [1, 0]);
  approx(east.distance, 3.75, 1e-6);
  assert.deepEqual(east.cell, [6, 3]);
});

test('castRayDDA: adjacent wall is half a cell from a cell center', () => {
  const hit = castRayDDA(ROOM, [5.5, 3.5], [1, 0]);
  assert.equal(hit.hit, true);
  approx(hit.distance, 0.5, 1e-6);
  assert.deepEqual(hit.cell, [6, 3]);
  assert.equal(hit.side, 0);
});

test('castRayDDA: interior obstacle is hit before the room wall', () => {
  const grid = [
    '#######',
    '#.....#',
    '#..#..#',
    '#..#..#',
    '#..#..#',
    '#.....#',
    '#######',
  ];
  // From [1.5, 3.5] eastward: obstacle column x=3, face at x=3, distance 1.5.
  const hit = castRayDDA(grid, [1.5, 3.5], [1, 0]);
  assert.equal(hit.hit, true);
  approx(hit.distance, 1.5, 1e-6);
  assert.deepEqual(hit.cell, [3, 3]);
  assert.equal(hit.side, 0);
});

// NOTE: behaviour for a ray that leaves the grid is not part of the stated
// API contract, so it is deliberately not asserted here.
