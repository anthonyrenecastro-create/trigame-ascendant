// Procedural geometry: parametric primitives, recursive towers, FBM terrain.
// Geometry = { positions, normals, uvs, indices, radius } (plain arrays;
// the renderer uploads them). Unit primitives centred on origin.

import { fbm2d, createRng, mFromTRS, mTransformPoint, qAxisAngle } from './math.js';

let nextGeometryId = 1;
function finish(positions, normals, uvs, indices) {
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3) {
    radius = Math.max(radius, Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
  }
  return { positions, normals, uvs, indices, radius, __id: nextGeometryId++,
           triangleCount: indices.length / 3 };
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
  return finish(p, n, uv, idx);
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
  return finish(p, n, uv, idx);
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
  return finish(p, n, uv, idx);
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
  return finish(p, n, uv, idx);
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
  return finish(p, n, uv, idx);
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
    f.forEach((vi, i) => { p.push(...v[vi]); n.push(...normal); uv.push(i, fi % 2); });
    idx.push(fi * 3, fi * 3 + 1, fi * 3 + 2);
  });
  return finish(p, n, uv, idx);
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
    [a, b, c].forEach((vtx, i) => { p.push(...vtx); n.push(...normal); uv.push(i, 0); });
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
  return finish(p, n, uv, idx);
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
      const h = (fbm2d(wx * frequency + 10, wz * frequency + 10, seed, 5) - 0.42) *
        height * 2 * mask + mask * mask * 2.2;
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
  return finish(p, n, uv, idx);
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
      // Normal: rotate only (uniform-ish scale assumed for merged parts).
      const nm = mFromTRS([0, 0, 0], part.quaternion || [0, 0, 0, 1], [1, 1, 1]);
      const nv = mTransformPoint(nm, [g.normals[i], g.normals[i + 1], g.normals[i + 2]]);
      const l = Math.hypot(...nv) || 1;
      n.push(nv[0] / l, nv[1] / l, nv[2] / l);
    }
    uv.push(...g.uvs);
    for (const i of g.indices) idx.push(base + i);
  }
  return finish(p, n, uv, idx);
}

/** Recursive monumental tower: stacked, shrinking, alternating-yaw levels
 *  with corner buttresses. Returns one merged geometry, base at y=0. */
export function recursiveTower(levels = 6, baseSize = 2.6, levelHeight = 1.35, seed = 5) {
  const rng = createRng(seed);
  const unit = box();
  const parts = [];
  let size = baseSize, y = 0;
  for (let level = 0; level < levels; level++) {
    const yaw = (level % 2) * Math.PI / 4 + rng.range(-0.03, 0.03);
    parts.push({ geometry: unit, position: [0, y + levelHeight / 2, 0],
      quaternion: qAxisAngle([0, 1, 0], yaw), scale: [size, levelHeight, size] });
    // Cornice slab.
    parts.push({ geometry: unit, position: [0, y + levelHeight, 0],
      quaternion: qAxisAngle([0, 1, 0], yaw),
      scale: [size * 1.18, 0.14, size * 1.18] });
    // Corner buttresses on lower levels.
    if (level < levels - 1) {
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        parts.push({ geometry: unit,
          position: [sx * size * 0.52, y + levelHeight * 0.42, sz * size * 0.52],
          quaternion: qAxisAngle([0, 1, 0], yaw),
          scale: [0.3, levelHeight * 0.84, 0.3] });
      }
    }
    y += levelHeight;
    size *= 0.82;
  }
  return mergeGeometries(parts);
}
