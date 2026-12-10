// Procedural geometry: parametric primitives, recursive towers, FBM terrain.
// Geometry = { positions, normals, uvs, indices, radius } (plain arrays;
// the renderer uploads them). Unit primitives centred on origin.

import { fbm2d, createRng, mFromTRS, mTransformPoint, qAxisAngle } from './math.js';
import { transformUv } from './textures.js';

let nextGeometryId = 1;
function finish(positions, normals, uvs, indices, kind = null) {
  // UV invariant: exactly one finite UV pair per vertex, whatever the
  // generator produced. Missing/short UVs are zero-filled rather than
  // crashing the renderer upload.
  const vertexCount = positions.length / 3;
  const safeUvs = new Array(vertexCount * 2).fill(0);
  for (let i = 0; i < Math.min(safeUvs.length, uvs?.length || 0); i++) {
    safeUvs[i] = Number.isFinite(uvs[i]) ? uvs[i] : 0;
  }
  uvs = safeUvs;
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3) {
    radius = Math.max(radius, Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
  }
  const geometry = { positions, normals, uvs, indices, radius,
    __id: nextGeometryId++, triangleCount: indices.length / 3 };
  // Tagging the generator kind lets Studio serialization round-trip the
  // detailed Wave 1 architecture instead of guessing from a signature.
  if (kind) geometry.__kind = kind;
  return geometry;
}

export function box() {
  const faces = [
    // normal, four corners (unit cube, side 1)
    [[0, 0, 1], [-.5, -.5, .5], [.5, -.5, .5], [.5, .5, .5], [-.5, .5, .5]],
    [[0, 0, -1], [.5, -.5, -.5], [-.5, -.5, -.5], [-.5, .5, -.5], [.5, .5, -.5]],
    [[1, 0, 0], [.5, -.5, .5], [.5, -.5, -.5], [.5, .5, -.5], [.5, .5, .5]],
    [[-1, 0, 0], [-.5, -.5, -.5], [-.5, -.5, .5], [-.5, .5, .5], [-.5, .5, -.5]],
    [[0, 1, 0], [-.5, .5, .5], [.5, .5, .5], [.5, .5, -.5], [-.5, .5, -.5]],
    [[0, -1, 0], [-.5, -.5, -.5], [.5, -.5, -.5], [.5, -.5, .5], [-.5, -.5, .5]],
  ];
  const p = [], n = [], uv = [], idx = [];
  faces.forEach(([normal, ...corners], f) => {
    corners.forEach((c, i) => {
      p.push(...c); n.push(...normal);
      uv.push(i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0);
    });
    const b = f * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  return finish(p, n, uv, idx, 'box');
}

export function sphere(radius = 0.5, widthSegs = 20, heightSegs = 14) {
  const p = [], n = [], uv = [], idx = [];
  for (let y = 0; y <= heightSegs; y++) {
    const v = y / heightSegs, phi = v * Math.PI;
    for (let x = 0; x <= widthSegs; x++) {
      const u = x / widthSegs, theta = u * Math.PI * 2;
      const d = [Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)];
      p.push(d[0] * radius, d[1] * radius, d[2] * radius);
      n.push(...d); uv.push(u * 4, v * 2);
    }
  }
  for (let y = 0; y < heightSegs; y++) for (let x = 0; x < widthSegs; x++) {
    const a = y * (widthSegs + 1) + x, b = a + widthSegs + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  return finish(p, n, uv, idx, 'sphere');
}

export function cylinder(radius = 0.5, height = 1, segs = 18, capped = true) {
  const p = [], n = [], uv = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, a = t * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    p.push(c * radius, -height / 2, s * radius, c * radius, height / 2, s * radius);
    n.push(c, 0, s, c, 0, s); uv.push(t * 4, 0, t * 4, 1);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  if (capped) {
    for (const [sign, flip] of [[1, false], [-1, true]]) {
      const center = p.length / 3;
      p.push(0, sign * height / 2, 0); n.push(0, sign, 0); uv.push(0.5, 0.5);
      for (let i = 0; i <= segs; i++) {
        const a = i / segs * Math.PI * 2;
        p.push(Math.cos(a) * radius, sign * height / 2, Math.sin(a) * radius);
        n.push(0, sign, 0); uv.push(0.5 + Math.cos(a) / 2, 0.5 + Math.sin(a) / 2);
      }
      for (let i = 0; i < segs; i++) {
        if (flip) idx.push(center, center + 1 + i, center + 2 + i);
        else idx.push(center, center + 2 + i, center + 1 + i);
      }
    }
  }
  return finish(p, n, uv, idx, 'cylinder');
}

export function cone(radius = 0.5, height = 1, segs = 14) {
  const p = [], n = [], uv = [], idx = [];
  const slope = radius / height;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, a = t * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    const nl = Math.hypot(1, slope);
    p.push(c * radius, -height / 2, s * radius, 0, height / 2, 0);
    n.push(c / nl, slope / nl, s / nl, c / nl, slope / nl, s / nl);
    uv.push(t * 4, 0, t * 4, 1);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2);
  }
  return finish(p, n, uv, idx, 'cone');
}

export function torus(radius = 0.5, tube = 0.15, radialSegs = 28, tubeSegs = 10) {
  const p = [], n = [], uv = [], idx = [];
  for (let i = 0; i <= radialSegs; i++) {
    const u = i / radialSegs, a = u * Math.PI * 2;
    for (let j = 0; j <= tubeSegs; j++) {
      const v = j / tubeSegs, b = v * Math.PI * 2;
      const cx = Math.cos(a) * radius, cz = Math.sin(a) * radius;
      const d = [Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b)];
      p.push(cx + d[0] * tube, d[1] * tube, cz + d[2] * tube);
      n.push(...d); uv.push(u * 6, v);
    }
  }
  for (let i = 0; i < radialSegs; i++) for (let j = 0; j < tubeSegs; j++) {
    const a = i * (tubeSegs + 1) + j, b = a + tubeSegs + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  return finish(p, n, uv, idx, 'torus');
}

export function octahedron(radius = 0.5) {
  const v = [[radius, 0, 0], [-radius, 0, 0], [0, radius, 0],
             [0, -radius, 0], [0, 0, radius], [0, 0, -radius]];
  const faces = [[2, 4, 0], [2, 1, 4], [2, 5, 1], [2, 0, 5],
                 [3, 0, 4], [3, 4, 1], [3, 1, 5], [3, 5, 0]];
  const p = [], n = [], uv = [], idx = [];
  faces.forEach((f, fi) => {
    const [a, b, c] = f.map((i) => v[i]);
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let normal = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2],
                  ab[0] * ac[1] - ab[1] * ac[0]];
    const l = Math.hypot(...normal) || 1;
    normal = normal.map((x) => x / l);
    f.forEach((vi, i) => { p.push(...v[vi]); n.push(...normal); uv.push([0.5, 0, 1][i], [1, 0, 0][i]); });
    idx.push(fi * 3, fi * 3 + 1, fi * 3 + 2);
  });
  return finish(p, n, uv, idx, 'octahedron');
}

/** Triangular prism, length along Z. */
export function prism(width = 1, height = 1, depth = 1) {
  const w = width / 2, h = height / 2, d = depth / 2;
  const A = [-w, -h, d], B = [w, -h, d], C = [0, h, d];
  const A2 = [-w, -h, -d], B2 = [w, -h, -d], C2 = [0, h, -d];
  const quads = [
    [[0, 0, 1], A, B, C], [[0, 0, -1], B2, A2, C2],
  ];
  const p = [], n = [], uv = [], idx = [];
  const tri = (normal, a, b, c) => {
    const base = p.length / 3;
    // Dominant-plane UVs: every face gets a non-degenerate mapping.
    const axis = Math.abs(normal[0]) > Math.abs(normal[1])
      ? (Math.abs(normal[0]) > Math.abs(normal[2]) ? 0 : 2)
      : (Math.abs(normal[1]) > Math.abs(normal[2]) ? 1 : 2);
    const others = [0, 1, 2].filter((i) => i !== axis);
    [a, b, c].forEach((vtx) => {
      p.push(...vtx); n.push(...normal);
      uv.push(vtx[others[0]] + 0.5, vtx[others[1]] + 0.5);
    });
    idx.push(base, base + 1, base + 2);
  };
  const quad = (normal, a, b, c, d2) => { tri(normal, a, b, c); tri(normal, a, c, d2); };
  const sideN = (a, b) => {
    const e = [b[0] - a[0], b[1] - a[1], 0];
    const l = Math.hypot(e[0], e[1]) || 1;
    return [e[1] / l, -e[0] / l, 0];
  };
  quads.forEach(([normal, a, b, c]) => tri(normal, a, b, c));
  quad([0, -1, 0], A2, B2, B, A);
  quad(sideN(B, C), B, B2, C2, C);
  quad(sideN(C, A), C, C2, A2, A);
  return finish(p, n, uv, idx, 'prism');
}

/** FBM heightfield terrain in XZ, centred, with computed normals. */
export function terrain(size = 60, segs = 48, seed = 11, height = 3.2, frequency = 0.055) {
  const p = [], n = [], uv = [], idx = [];
  const heights = [];
  for (let y = 0; y <= segs; y++) {
    heights.push([]);
    for (let x = 0; x <= segs; x++) {
      const wx = (x / segs - 0.5) * size, wz = (y / segs - 0.5) * size;
      const d = Math.hypot(wx, wz) / (size / 2);
      // Flatten near the Sanctum centre, rise toward the rim.
      const mask = Math.min(1, Math.max(0, (d - 0.32) / 0.45));
      const broad = fbm2d(wx * frequency + 10, wz * frequency + 10, seed, 5);
      const ridgeNoise = fbm2d(wx * frequency * 2.7 - 4, wz * frequency * 2.7 + 7,
        seed + 31, 4);
      const ridge = Math.pow(1 - Math.abs(ridgeNoise * 2 - 1), 2.2);
      const h = (broad - 0.42) * height * 2 * mask +
        ridge * height * 0.72 * mask * mask + mask * mask * 2.2;
      heights[y].push(h);
      p.push(wx, h, wz); uv.push(x / segs * 12, y / segs * 12);
    }
  }
  const cell = size / segs;
  for (let y = 0; y <= segs; y++) for (let x = 0; x <= segs; x++) {
    const xl = heights[y][Math.max(0, x - 1)], xr = heights[y][Math.min(segs, x + 1)];
    const yd = heights[Math.max(0, y - 1)][x], yu = heights[Math.min(segs, y + 1)][x];
    const normal = [xl - xr, 2 * cell, yd - yu];
    const l = Math.hypot(...normal) || 1;
    n.push(normal[0] / l, normal[1] / l, normal[2] / l);
  }
  for (let y = 0; y < segs; y++) for (let x = 0; x < segs; x++) {
    const a = y * (segs + 1) + x, b = a + segs + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  return finish(p, n, uv, idx, 'terrain');
}

/** Merge transformed copies of geometries into one (recursive towers etc).
 *  parts: [{geometry, position, quaternion, scale}] */
export function mergeGeometries(parts) {
  const p = [], n = [], uv = [], idx = [];
  for (const part of parts) {
    const g = part.geometry;
    const m = mFromTRS(part.position || [0, 0, 0],
      part.quaternion || [0, 0, 0, 1], part.scale || [1, 1, 1]);
    const base = p.length / 3;
    for (let i = 0; i < g.positions.length; i += 3) {
      const v = [g.positions[i], g.positions[i + 1], g.positions[i + 2]];
      p.push(...mTransformPoint(m, v));
      // Normal matrix for T*R*S is R*S^-1; dividing by scale before the
      // rotation keeps merged, non-uniformly scaled parts correctly lit.
      const scl = part.scale || [1, 1, 1];
      const nm = mFromTRS([0, 0, 0], part.quaternion || [0, 0, 0, 1], [1, 1, 1]);
      const nv = mTransformPoint(nm, [
        g.normals[i] / (scl[0] || 1),
        g.normals[i + 1] / (scl[1] || 1),
        g.normals[i + 2] / (scl[2] || 1),
      ]);
      const l = Math.hypot(...nv) || 1;
      n.push(nv[0] / l, nv[1] / l, nv[2] / l);
    }
    const sourceUvs = g.uvs && g.uvs.length >= g.positions.length / 3 * 2
      ? g.uvs : new Array(g.positions.length / 3 * 2).fill(0);
    const uvTransform = part.uvTransform ||
      (part.uvScale || part.uvOffset || part.uvRotation ? {
        repeat: part.uvScale || [1, 1],
        offset: part.uvOffset || [0, 0],
        rotation: part.uvRotation || 0,
      } : null);
    for (let i = 0; i < sourceUvs.length; i += 2) {
      const pair = [sourceUvs[i] || 0, sourceUvs[i + 1] || 0];
      uv.push(...(uvTransform || part.atlasRegion
        ? transformUv(pair, uvTransform || {}, part.atlasRegion || null)
        : pair));
    }
    for (const i of g.indices) idx.push(base + i);
  }
  return finish(p, n, uv, idx);
}

/** Recursive monumental tower: stacked, shrinking, alternating-yaw levels
 *  with cornices, corner buttresses, recessed face panels, vertical ribs
 *  and a finned crown. Returns one merged geometry, base at y=0. The
 *  detail=false variant keeps distant spires cheap while sharing the
 *  same silhouette language. */
export function recursiveTower(levels = 6, baseSize = 2.6, levelHeight = 1.35,
  seed = 5, detail = true) {
  const rng = createRng(seed);
  const unit = box();
  const bevel = beveledBox(0.07);
  const parts = [];
  const rotateY = ([x, y, z], yaw) => [
    x * Math.cos(yaw) + z * Math.sin(yaw), y,
    -x * Math.sin(yaw) + z * Math.cos(yaw),
  ];
  // Stepped plinth.
  parts.push({ geometry: bevel, position: [0, 0.07, 0],
    scale: [baseSize * 1.34, 0.14, baseSize * 1.34] });
  parts.push({ geometry: bevel, position: [0, 0.20, 0],
    scale: [baseSize * 1.18, 0.14, baseSize * 1.18] });
  let size = baseSize, y = 0.24;
  for (let level = 0; level < levels; level++) {
    const yaw = (level % 2) * Math.PI / 4 + rng.range(-0.025, 0.025);
    const quat = qAxisAngle([0, 1, 0], yaw);
    const bodyHeight = levelHeight * 0.92;
    parts.push({ geometry: detail && level % 2 === 0 ? bevel : unit,
      position: [0, y + bodyHeight / 2, 0], quaternion: quat,
      scale: [size, bodyHeight, size] });
    // Cornice slab + thinner string course below it.
    parts.push({ geometry: detail ? bevel : unit,
      position: [0, y + levelHeight, 0],
      quaternion: quat, scale: [size * 1.18, 0.14, size * 1.18] });
    if (detail) {
      parts.push({ geometry: unit, position: [0, y + levelHeight * 0.82, 0],
        quaternion: quat, scale: [size * 1.06, 0.07, size * 1.06] });
    }
    // Corner buttresses on lower levels.
    if (level < levels - 1 && (detail || level < 2)) {
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        parts.push({ geometry: unit,
          position: rotateY([sx * size * 0.52, y + levelHeight * 0.42,
            sz * size * 0.52], yaw),
          quaternion: quat,
          scale: [0.3, levelHeight * 0.84, 0.3] });
      }
    }
    // Recessed-looking face panels and ribs on the readable lower levels.
    if (detail && level < 3) {
      for (let face = 0; face < 4; face++) {
        const faceYaw = yaw + face * Math.PI / 2;
        const faceQuat = qAxisAngle([0, 1, 0], faceYaw);
        parts.push({ geometry: unit,
          position: rotateY([0, y + levelHeight * 0.48, size * 0.505], faceYaw),
          quaternion: faceQuat,
          scale: [size * 0.46, levelHeight * 0.58, 0.045] });
        for (const side of [-1, 1]) {
          parts.push({ geometry: unit,
            position: rotateY([side * size * 0.31, y + levelHeight * 0.48,
              size * 0.515], faceYaw),
            quaternion: faceQuat,
            scale: [0.07, levelHeight * 0.66, 0.05] });
        }
      }
    }
    y += levelHeight;
    size *= 0.82;
  }
  // Finned crown + beacon socket.
  const crownSize = Math.max(0.55, size * 1.5);
  for (let i = 0; i < 4; i++) {
    const yaw = i * Math.PI / 2 + Math.PI / 4;
    parts.push({ geometry: prism(1, 1, 1),
      position: rotateY([0, y + 0.34, crownSize * 0.42], yaw),
      quaternion: qAxisAngle([0, 1, 0], yaw),
      scale: [0.16, 0.72, 0.42] });
  }
  parts.push({ geometry: cylinder(0.5, 1, 18), position: [0, y + 0.18, 0],
    scale: [crownSize * 0.72, 0.36, crownSize * 0.72] });
  const merged = mergeGeometries(parts);
  merged.__kind = 'tower';
  return merged;
}

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normal3 = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Box with chamfered edges/corners. The bevel catches a cel highlight and
 *  removes the razor-sharp generic-cube silhouette without a subdivision
 *  pass. Unit size, centred on the origin. */
export function beveledBox(chamfer = 0.12) {
  const c = Math.min(0.24, Math.max(0.02, chamfer));
  const a = 0.5 - c;
  const p = [], n = [], uv = [], idx = [];
  const addFace = (points, desiredNormal) => {
    let pts = points;
    const faceNormal = normal3(cross3(sub3(pts[1], pts[0]), sub3(pts[2], pts[0])));
    if (faceNormal[0] * desiredNormal[0] + faceNormal[1] * desiredNormal[1] +
        faceNormal[2] * desiredNormal[2] < 0) pts = [...points].reverse();
    const normal = normal3(cross3(sub3(pts[1], pts[0]), sub3(pts[2], pts[0])));
    const base = p.length / 3;
    for (const v of pts) {
      p.push(...v); n.push(...normal);
      // Dominant-axis UVs keep procedural panel detail stable on every face.
      const axis = Math.abs(normal[0]) > Math.abs(normal[1])
        ? (Math.abs(normal[0]) > Math.abs(normal[2]) ? 0 : 2)
        : (Math.abs(normal[1]) > Math.abs(normal[2]) ? 1 : 2);
      const others = [0, 1, 2].filter((i) => i !== axis);
      uv.push(v[others[0]] + 0.5, v[others[1]] + 0.5);
    }
    for (let i = 1; i < pts.length - 1; i++) idx.push(base, base + i, base + i + 1);
  };
  for (const axis of [0, 1, 2]) {
    const others = [0, 1, 2].filter((i) => i !== axis);
    for (const sign of [-1, 1]) {
      const corners = [[-a, -a], [a, -a], [a, a], [-a, a]].map(([u, v]) => {
        const point = [0, 0, 0];
        point[axis] = sign * 0.5; point[others[0]] = u; point[others[1]] = v;
        return point;
      });
      const normal = [0, 0, 0]; normal[axis] = sign;
      addFace(corners, normal);
    }
  }
  // Twelve edge bevels.
  for (const [axisA, axisB, axisC] of [[0, 1, 2], [0, 2, 1], [1, 2, 0]]) {
    for (const signA of [-1, 1]) for (const signB of [-1, 1]) {
      const make = (dominant, along) => {
        const point = [0, 0, 0];
        point[axisA] = dominant === 0 ? signA * 0.5 : signA * a;
        point[axisB] = dominant === 0 ? signB * a : signB * 0.5;
        point[axisC] = along;
        return point;
      };
      const normal = [0, 0, 0];
      normal[axisA] = signA; normal[axisB] = signB;
      addFace([make(0, -a), make(0, a), make(1, a), make(1, -a)], normal);
    }
  }
  // Eight corner facets.
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    addFace([
      [sx * 0.5, sy * a, sz * a],
      [sx * a, sy * 0.5, sz * a],
      [sx * a, sy * a, sz * 0.5],
    ], [sx, sy, sz]);
  }
  return finish(p, n, uv, idx, 'beveled-box');
}

/** Surface of revolution from a [radius, y] profile (bottom to top).
 *  Optional radial fluting gives columns and daises carved vertical rhythm;
 *  normals come from finite differences over the actual generated surface. */
export function lathe(profile, segs = 32, opts = {}) {
  const flutes = opts.flutes || 0;
  const fluteDepth = opts.fluteDepth || 0;
  const uvRepeat = opts.uvRepeat ?? 4;
  const rows = profile.length;
  const grid = [];
  for (let j = 0; j < rows; j++) {
    const [radius, y] = profile[j];
    const row = [];
    for (let i = 0; i <= segs; i++) {
      const theta = i / segs * Math.PI * 2;
      const groove = flutes
        ? 1 - fluteDepth * (0.5 - 0.5 * Math.cos(flutes * theta)) : 1;
      const r = radius * groove;
      row.push([Math.cos(theta) * r, y, Math.sin(theta) * r]);
    }
    grid.push(row);
  }
  const p = [], n = [], uv = [], idx = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i <= segs; i++) {
      const point = grid[j][i];
      const thetaTangent = sub3(grid[j][Math.min(segs, i + 1)],
        grid[j][Math.max(0, i - 1)]);
      const profileTangent = sub3(grid[Math.min(rows - 1, j + 1)][i],
        grid[Math.max(0, j - 1)][i]);
      p.push(...point);
      n.push(...normal3(cross3(profileTangent, thetaTangent)));
      uv.push(i / segs * uvRepeat, profile[j][1]);
    }
  }
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < segs; i++) {
      const a0 = j * (segs + 1) + i, b0 = a0 + segs + 1;
      idx.push(a0, b0, a0 + 1, b0, b0 + 1, a0 + 1);
    }
  }
  const addCap = (rowIndex, sign) => {
    const [radius, y] = profile[rowIndex];
    if (radius <= 0.001) return;
    const center = p.length / 3;
    p.push(0, y, 0); n.push(0, sign, 0); uv.push(0.5, 0.5);
    for (let i = 0; i <= segs; i++) {
      const point = grid[rowIndex][i];
      p.push(...point); n.push(0, sign, 0);
      uv.push(0.5 + point[0] / (radius * 2), 0.5 + point[2] / (radius * 2));
    }
    for (let i = 0; i < segs; i++) {
      if (sign > 0) idx.push(center, center + 2 + i, center + 1 + i);
      else idx.push(center, center + 1 + i, center + 2 + i);
    }
  };
  if (opts.capBottom !== false) addCap(0, -1);
  if (opts.capTop !== false) addCap(rows - 1, 1);
  return finish(p, n, uv, idx, opts.kind || null);
}

function triangulatePolygon(points) {
  const area = points.reduce((sum, point, i) => {
    const next = points[(i + 1) % points.length];
    return sum + point[0] * next[1] - next[0] * point[1];
  }, 0);
  const order = points.map((_, i) => i);
  if (area < 0) order.reverse();
  const cross2 = (a, b, c) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (point, a, b, c) => {
    const d1 = cross2(a, b, point), d2 = cross2(b, c, point),
      d3 = cross2(c, a, point);
    return d1 > 1e-9 && d2 > 1e-9 && d3 > 1e-9;
  };
  const triangles = [];
  let guard = points.length * points.length + 10;
  while (order.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < order.length; i++) {
      const prev = order[(i + order.length - 1) % order.length];
      const curr = order[i];
      const next = order[(i + 1) % order.length];
      const a = points[prev], b = points[curr], c = points[next];
      if (cross2(a, b, c) <= 1e-9) continue;
      const blocked = order.some((index) => index !== prev && index !== curr &&
        index !== next && inside(points[index], a, b, c));
      if (blocked) continue;
      triangles.push([prev, curr, next]);
      order.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (order.length === 3) triangles.push([...order]);
  return triangles;
}

/** Extrude a simple 2D polygon along Z. Ear clipping handles the concave
 *  arch/banner silhouettes used by the Sanctum architecture. */
export function extrudePolygon(points, depth = 0.2, kind = null) {
  const p = [], n = [], uv = [], idx = [];
  const half = depth / 2;
  const addVertex = (point, normal) => {
    p.push(point[0], point[1], point[2]);
    n.push(...normal);
    uv.push(point[0] + 0.5, point[1]);
    return p.length / 3 - 1;
  };
  for (const tri of triangulatePolygon(points)) {
    for (const sign of [1, -1]) {
      const order = sign > 0 ? tri : [...tri].reverse();
      const ids = order.map((i) =>
        addVertex([points[i][0], points[i][1], sign * half], [0, 0, sign]));
      idx.push(...ids);
    }
  }
  let arcLength = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const edge = [b[0] - a[0], b[1] - a[1]];
    const edgeLength = Math.hypot(edge[0], edge[1]);
    const normal = normal3([edge[1], -edge[0], 0]);
    const addSideVertex = (point, u, v) => {
      p.push(point[0], point[1], point[2]);
      n.push(...normal);
      uv.push(u, v);
      return p.length / 3 - 1;
    };
    const ids = [
      addSideVertex([a[0], a[1], half], arcLength, 1),
      addSideVertex([a[0], a[1], -half], arcLength, 0),
      addSideVertex([b[0], b[1], -half], arcLength + edgeLength, 0),
      addSideVertex([b[0], b[1], half], arcLength + edgeLength, 1),
    ];
    arcLength += edgeLength;
    idx.push(ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]);
  }
  return finish(p, n, uv, idx, kind);
}

/** Fluted ceremonial column with stepped base, tapered shaft, echinus and
 *  abacus. Canonical height is about 1.08; scale Y for hall columns. */
export function column() {
  const shaft = lathe([
    [0.62, 0.00], [0.62, 0.025], [0.54, 0.045], [0.47, 0.075],
    [0.43, 0.115], [0.405, 0.20], [0.39, 0.52], [0.385, 0.78],
    [0.41, 0.855], [0.48, 0.90], [0.56, 0.935], [0.58, 0.965],
    [0.58, 1.00],
  ], 32, { flutes: 12, fluteDepth: 0.045, uvRepeat: 6, kind: 'column' });
  const merged = mergeGeometries([
    { geometry: shaft },
    { geometry: beveledBox(0.08), position: [0, 0.018, 0],
      scale: [1.34, 0.045, 1.34] },
    { geometry: beveledBox(0.08), position: [0, 1.035, 0],
      scale: [1.30, 0.075, 1.30] },
  ]);
  merged.__kind = 'column';
  return merged;
}

/** Pointed ceremonial arch frame with keystone and side ribs. */
export function archFrame() {
  const frame = extrudePolygon([
    [-0.50, 0.00], [-0.50, 0.60], [-0.38, 0.84], [-0.18, 0.97],
    [0.00, 1.02], [0.18, 0.97], [0.38, 0.84], [0.50, 0.60],
    [0.50, 0.00], [0.34, 0.00], [0.34, 0.56], [0.22, 0.75],
    [0.00, 0.86], [-0.22, 0.75], [-0.34, 0.56], [-0.34, 0.00],
  ], 0.18, 'arch-frame');
  const merged = mergeGeometries([
    { geometry: frame },
    { geometry: octahedron(0.5), position: [0, 0.94, 0.02],
      scale: [0.22, 0.42, 0.24] },
    { geometry: beveledBox(0.1), position: [-0.43, 0.31, 0.10],
      scale: [0.07, 0.58, 0.05] },
    { geometry: beveledBox(0.1), position: [0.43, 0.31, 0.10],
      scale: [0.07, 0.58, 0.05] },
  ]);
  merged.__kind = 'arch-frame';
  return merged;
}

/** Curved flying-buttress / structural fin silhouette. */
export function buttress() {
  const body = extrudePolygon([
    [-0.50, 0.00], [0.50, 0.00], [0.50, 0.14], [0.24, 0.24],
    [-0.02, 0.46], [-0.20, 0.72], [-0.32, 1.00], [-0.50, 1.00],
  ], 0.22, 'buttress');
  const merged = mergeGeometries([
    { geometry: body },
    { geometry: beveledBox(0.08), position: [0.36, 0.08, 0],
      scale: [0.34, 0.16, 0.34] },
    { geometry: octahedron(0.5), position: [-0.40, 1.06, 0],
      scale: [0.18, 0.34, 0.18] },
  ]);
  merged.__kind = 'buttress';
  return merged;
}

/** Layered wall panel: beveled slab, recessed field, rails and studs. */
export function panel() {
  const parts = [
    { geometry: beveledBox(0.07), scale: [1, 1, 0.12] },
    { geometry: beveledBox(0.06), position: [0, 0, 0.055],
      scale: [0.78, 0.82, 0.055] },
    { geometry: octahedron(0.5), position: [0, 0.08, 0.11],
      scale: [0.30, 0.52, 0.10] },
  ];
  for (const x of [-0.42, 0.42]) {
    parts.push({ geometry: beveledBox(0.08), position: [x, 0, 0.085],
      scale: [0.055, 0.88, 0.045] });
  }
  for (const y of [-0.42, 0.42]) {
    parts.push({ geometry: beveledBox(0.08), position: [0, y, 0.085],
      scale: [0.88, 0.055, 0.045] });
  }
  for (const x of [-0.36, 0.36]) for (const y of [-0.36, 0.36]) {
    parts.push({ geometry: octahedron(0.5), position: [x, y, 0.11],
      scale: [0.09, 0.13, 0.05] });
  }
  const merged = mergeGeometries(parts);
  merged.__kind = 'panel';
  return merged;
}

/** Stepped circular dais with radial fluting. */
export function dais() {
  return lathe([
    [0.50, 0.00], [0.50, 0.16], [0.465, 0.20], [0.465, 0.38],
    [0.415, 0.43], [0.415, 0.62], [0.355, 0.67], [0.355, 0.86],
    [0.30, 0.90], [0.30, 1.00],
  ], 48, { flutes: 36, fluteDepth: 0.012, uvRepeat: 12, kind: 'dais' });
}

/** Hip roof with eaves, ridge roll and finials. */
export function roof() {
  const p = [], n = [], uv = [], idx = [];
  const addFace = (points, uvs) => {
    const normal = normal3(cross3(sub3(points[1], points[0]),
      sub3(points[2], points[0])));
    const base = p.length / 3;
    points.forEach((point, i) => {
      p.push(...point); n.push(...normal); uv.push(...uvs[i]);
    });
    for (let i = 1; i < points.length - 1; i++) idx.push(base, base + i, base + i + 1);
  };
  const bl = [-0.5, 0, 0.5], br = [0.5, 0, 0.5];
  const fl = [-0.5, 0, -0.5], fr = [0.5, 0, -0.5];
  const rl = [-0.27, 0.5, 0], rr = [0.27, 0.5, 0];
  addFace([bl, br, rr, rl], [[0, 0], [1, 0], [0.77, 1], [0.23, 1]]);
  addFace([fr, fl, rl, rr], [[0, 0], [1, 0], [0.77, 1], [0.23, 1]]);
  addFace([fl, bl, rl], [[0, 0], [1, 0], [0.5, 1]]);
  addFace([br, fr, rr], [[0, 0], [1, 0], [0.5, 1]]);
  addFace([fl, fr, br, bl], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  const shell = finish(p, n, uv, idx, 'roof');
  const merged = mergeGeometries([
    { geometry: shell },
    { geometry: beveledBox(0.06), position: [0, -0.015, 0],
      scale: [1.10, 0.07, 1.10] },
    { geometry: cylinder(0.5, 1, 14), position: [0, 0.52, 0],
      quaternion: qAxisAngle([0, 0, 1], Math.PI / 2),
      scale: [0.09, 0.62, 0.09] },
    { geometry: octahedron(0.5), position: [-0.34, 0.58, 0],
      scale: [0.11, 0.22, 0.11] },
    { geometry: octahedron(0.5), position: [0.34, 0.58, 0],
      scale: [0.11, 0.22, 0.11] },
  ]);
  merged.__kind = 'roof';
  return merged;
}

/** Cluster of elongated crystal shards around a faceted base. */
export function crystalCluster(seed = 17) {
  const rng = createRng(seed);
  const parts = [{
    geometry: octahedron(0.5), position: [0, 0.08, 0],
    scale: [0.9, 0.28, 0.9],
  }];
  const shards = [
    [0, 0.62, 0, 0.34, 1.25, 0.34, 0, 0],
    [-0.30, 0.42, 0.12, 0.24, 0.82, 0.24, 0.22, -0.18],
    [0.32, 0.48, -0.08, 0.27, 0.96, 0.27, -0.18, 0.24],
    [-0.16, 0.34, -0.28, 0.20, 0.68, 0.20, -0.28, -0.10],
    [0.18, 0.30, 0.30, 0.18, 0.58, 0.18, 0.30, 0.16],
  ];
  for (const [x, y, z, sx, sy, sz, tiltX, tiltZ] of shards) {
    parts.push({
      geometry: octahedron(0.5), position: [x, y, z], scale: [sx, sy, sz],
      quaternion: qAxisAngle([1, 0, 0], tiltX + rng.range(-0.03, 0.03)),
    });
    void tiltZ;
  }
  const merged = mergeGeometries(parts);
  merged.__kind = 'crystal-cluster';
  return merged;
}

/** Layered tree canopy (trunk stays a separate entity/material). */
export function canopy(seed = 23) {
  const rng = createRng(seed);
  const parts = [];
  const blobs = [
    [0, 0.25, 0, 1.05, 0.82, 1.05],
    [-0.38, 0.02, 0.12, 0.72, 0.62, 0.72],
    [0.40, 0.05, -0.10, 0.76, 0.66, 0.76],
    [0.05, 0.58, 0.18, 0.68, 0.72, 0.68],
  ];
  for (const [x, y, z, sx, sy, sz] of blobs) {
    parts.push({
      geometry: sphere(0.5, 9, 6),
      position: [x + rng.range(-0.03, 0.03), y, z + rng.range(-0.03, 0.03)],
      scale: [sx, sy, sz],
    });
  }
  parts.push({
    geometry: cone(0.5, 1, 12), position: [0, 0.92, 0],
    scale: [0.52, 0.72, 0.52],
  });
  const merged = mergeGeometries(parts);
  merged.__kind = 'canopy';
  return merged;
}

/** Noise-displaced faceted boulder with flat-shaded faces. */
export function rock(seed = 41) {
  const source = sphere(0.5, 14, 9);
  const displaced = source.positions.map((value, i, all) => {
    if (i % 3 !== 0) return value;
    const x = all[i], y = all[i + 1], z = all[i + 2];
    const n = fbm2d(x * 4.2 + seed, z * 4.2 - y * 2.4, seed, 4);
    const ridge = 1 - Math.abs(fbm2d(z * 5.1, x * 5.1 + y, seed + 9, 3) * 2 - 1);
    const scale = 0.78 + n * 0.42 + ridge * 0.14;
    return x * scale;
  });
  // Apply the same radial displacement to Y/Z by rebuilding from directions.
  const positions = [];
  for (let i = 0; i < source.positions.length; i += 3) {
    const x = source.positions[i], y = source.positions[i + 1],
      z = source.positions[i + 2];
    const n = fbm2d(x * 4.2 + seed, z * 4.2 - y * 2.4, seed, 4);
    const ridge = 1 - Math.abs(fbm2d(z * 5.1, x * 5.1 + y, seed + 9, 3) * 2 - 1);
    const scale = 0.78 + n * 0.42 + ridge * 0.14;
    positions.push(x * scale, y * scale * 0.78, z * scale);
  }
  void displaced;
  const p = [], n = [], uv = [], idx = [];
  for (let i = 0; i < source.indices.length; i += 3) {
    const ids = source.indices.slice(i, i + 3);
    const points = ids.map((id) => positions.slice(id * 3, id * 3 + 3));
    const normal = normal3(cross3(sub3(points[1], points[0]),
      sub3(points[2], points[0])));
    const base = p.length / 3;
    points.forEach((point, j) => {
      p.push(...point); n.push(...normal);
      uv.push(...source.uvs.slice(ids[j] * 2, ids[j] * 2 + 2));
    });
    idx.push(base, base + 1, base + 2);
  }
  return finish(p, n, uv, idx, 'rock');
}

/** Distant mountain silhouette ring; scale XZ for world radius, Y for height. */
export function mountainRing(seed = 71, segs = 128) {
  const rows = [
    { radius: 0.80, height: -0.04 },
    { radius: 0.90, height: 0.58 },
    { radius: 0.97, height: 1.00 },
    { radius: 1.04, height: 0.66 },
    { radius: 1.14, height: -0.05 },
  ];
  const heights = [];
  for (let i = 0; i <= segs; i++) {
    const a = i / segs * Math.PI * 2;
    const broad = fbm2d(Math.cos(a) * 2.4 + 8, Math.sin(a) * 2.4 - 3, seed, 4);
    const ridge = 1 - Math.abs(fbm2d(Math.cos(a) * 5.2, Math.sin(a) * 5.2,
      seed + 13, 4) * 2 - 1);
    heights.push(0.28 + broad * 0.62 + Math.pow(ridge, 2) * 0.55);
  }
  const grid = rows.map((row) => {
    const points = [];
    for (let i = 0; i <= segs; i++) {
      const a = i / segs * Math.PI * 2;
      points.push([Math.cos(a) * row.radius, row.height * heights[i],
        Math.sin(a) * row.radius]);
    }
    return points;
  });
  const p = [], n = [], uv = [], idx = [];
  for (let j = 0; j < rows.length; j++) {
    for (let i = 0; i <= segs; i++) {
      const thetaTangent = sub3(grid[j][Math.min(segs, i + 1)],
        grid[j][Math.max(0, i - 1)]);
      const radialTangent = sub3(grid[Math.min(rows.length - 1, j + 1)][i],
        grid[Math.max(0, j - 1)][i]);
      p.push(...grid[j][i]);
      n.push(...normal3(cross3(thetaTangent, radialTangent)));
      uv.push(i / segs * 24, j / (rows.length - 1));
    }
  }
  for (let j = 0; j < rows.length - 1; j++) {
    for (let i = 0; i < segs; i++) {
      const a0 = j * (segs + 1) + i, b0 = a0 + segs + 1;
      idx.push(a0, a0 + 1, b0, b0, a0 + 1, b0 + 1);
    }
  }
  // Flat-shaded facets: de-index so every face normal matches its winding
  // exactly, which also suits the cel silhouette treatment.
  const flatP = [], flatN = [], flatUv = [], flatIdx = [];
  for (let i = 0; i < idx.length; i += 3) {
    const ids = idx.slice(i, i + 3);
    const points = ids.map((id) => p.slice(id * 3, id * 3 + 3));
    const normal = normal3(cross3(sub3(points[1], points[0]),
      sub3(points[2], points[0])));
    const base = flatP.length / 3;
    points.forEach((point, j) => {
      flatP.push(...point);
      flatN.push(...normal);
      flatUv.push(...uv.slice(ids[j] * 2, ids[j] * 2 + 2));
    });
    flatIdx.push(base, base + 1, base + 2);
  }
  return finish(flatP, flatN, flatUv, flatIdx, 'mountain-ring');

}

/** Swallowtail ceremonial banner with a hanging rod. */
export function banner() {
  const cloth = extrudePolygon([
    [-0.42, 0.50], [0.42, 0.50], [0.42, -0.50], [0.16, -0.34],
    [0.00, -0.50], [-0.16, -0.34], [-0.42, -0.50],
  ], 0.035, 'banner');
  const merged = mergeGeometries([
    { geometry: cloth },
    { geometry: cylinder(0.5, 1, 12), position: [0, 0.54, 0],
      quaternion: qAxisAngle([0, 0, 1], Math.PI / 2),
      scale: [0.055, 1.02, 0.055] },
    { geometry: octahedron(0.5), position: [-0.54, 0.54, 0],
      scale: [0.10, 0.16, 0.10] },
    { geometry: octahedron(0.5), position: [0.54, 0.54, 0],
      scale: [0.10, 0.16, 0.10] },
  ]);
  merged.__kind = 'banner';
  return merged;
}

/** Tapered obelisk with stepped plinth and pyramidal crown. */
export function obelisk() {
  const shaft = lathe([
    [0.46, 0.00], [0.46, 0.05], [0.34, 0.09], [0.27, 0.16],
    [0.23, 0.72], [0.20, 0.84], [0.02, 1.00],
  ], 4, { uvRepeat: 2, kind: 'obelisk' });
  const merged = mergeGeometries([
    { geometry: shaft, quaternion: qAxisAngle([0, 1, 0], Math.PI / 4) },
    { geometry: beveledBox(0.08), position: [0, 0.025, 0],
      scale: [0.92, 0.06, 0.92] },
  ]);
  merged.__kind = 'obelisk';
  return merged;
}

/** Guarantee a usable UV array on any geometry (imported or generated).
 *  mode 'planar' derives dominant-plane UVs from positions; 'zero' fills
 *  (0,0). Returns the geometry for chaining. */
export function ensureGeometryUvs(geometry, mode = 'planar') {
  const vertexCount = geometry.positions.length / 3;
  if (geometry.uvs && geometry.uvs.length === vertexCount * 2 &&
      geometry.uvs.every(Number.isFinite)) return geometry;
  const uvs = new Array(vertexCount * 2).fill(0);
  if (mode === 'planar') {
    for (let i = 0; i < vertexCount; i++) {
      const x = geometry.positions[i * 3];
      const y = geometry.positions[i * 3 + 1];
      const z = geometry.positions[i * 3 + 2];
      const nx = Math.abs(geometry.normals?.[i * 3] || 0);
      const ny = Math.abs(geometry.normals?.[i * 3 + 1] || 0);
      const nz = Math.abs(geometry.normals?.[i * 3 + 2] || 0);
      if (nx >= ny && nx >= nz) { uvs[i * 2] = z + 0.5; uvs[i * 2 + 1] = y + 0.5; }
      else if (ny >= nz) { uvs[i * 2] = x + 0.5; uvs[i * 2 + 1] = z + 0.5; }
      else { uvs[i * 2] = x + 0.5; uvs[i * 2 + 1] = y + 0.5; }
    }
  }
  geometry.uvs = uvs;
  return geometry;
}

/** Apply a UV transform (and optional atlas region) to a geometry copy. */
export function transformGeometryUvs(geometry, transform = {}, region = null) {
  ensureGeometryUvs(geometry);
  const uvs = [];
  for (let i = 0; i < geometry.uvs.length; i += 2) {
    uvs.push(...transformUv(
      [geometry.uvs[i], geometry.uvs[i + 1]], transform, region));
  }
  return { ...geometry, uvs, __id: nextGeometryId++ };
}

/**
 * Per-vertex tangent frames (vec4: xyz tangent, w handedness) for
 * tangent-space normal mapping, accumulated from UV gradients.
 * Degenerate UV triangles fall back to an arbitrary orthogonal tangent so
 * the shader never receives NaNs.
 */
export function computeTangents(geometry) {
  ensureGeometryUvs(geometry);
  const vertexCount = geometry.positions.length / 3;
  const tangents = new Float32Array(vertexCount * 4);
  const accumulated = new Float64Array(vertexCount * 3);
  const bitangents = new Float64Array(vertexCount * 3);
  const { positions, normals, uvs, indices } = geometry;
  for (let i = 0; i < indices.length; i += 3) {
    const ids = [indices[i], indices[i + 1], indices[i + 2]];
    const p = ids.map((id) => positions.slice(id * 3, id * 3 + 3));
    const w = ids.map((id) => uvs.slice(id * 2, id * 2 + 2));
    const e1 = sub3(p[1], p[0]), e2 = sub3(p[2], p[0]);
    const du1 = w[1][0] - w[0][0], dv1 = w[1][1] - w[0][1];
    const du2 = w[2][0] - w[0][0], dv2 = w[2][1] - w[0][1];
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-12) continue;
    const r = 1 / det;
    const tangent = [0, 1, 2].map((axis) =>
      (e1[axis] * dv2 - e2[axis] * dv1) * r);
    const bitangent = [0, 1, 2].map((axis) =>
      (e2[axis] * du1 - e1[axis] * du2) * r);
    for (const id of ids) {
      for (let axis = 0; axis < 3; axis++) {
        accumulated[id * 3 + axis] += tangent[axis];
        bitangents[id * 3 + axis] += bitangent[axis];
      }
    }
  }
  for (let i = 0; i < vertexCount; i++) {
    const normal = normal3(normals.slice(i * 3, i * 3 + 3));
    let tangent = accumulated.slice(i * 3, i * 3 + 3);
    // Gram-Schmidt against the vertex normal.
    const dot = tangent[0] * normal[0] + tangent[1] * normal[1] +
      tangent[2] * normal[2];
    tangent = tangent.map((value, axis) => value - normal[axis] * dot);
    if (Math.hypot(...tangent) < 1e-9) {
      const helper = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      tangent = cross3(helper, normal);
    }
    tangent = normal3(tangent);
    const bitangent = bitangents.slice(i * 3, i * 3 + 3);
    const cross = cross3(normal, tangent);
    const handedness = (cross[0] * bitangent[0] + cross[1] * bitangent[1] +
      cross[2] * bitangent[2]) < 0 ? -1 : 1;
    tangents.set([...tangent, handedness], i * 4);
  }
  return tangents;
}
