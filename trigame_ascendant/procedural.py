"""Procedural geometry: primitives, terrain, recursive towers, SDFs.

Generated assets are compact parameter definitions (seed + dimensions);
meshes are derived deterministically. Winding is counter-clockwise seen
from outside, so face normals point outward.
"""
from __future__ import annotations

import math

from .mathcore import Vec3
from .rng import fbm_2d
from .scene import Mesh


def box(size=Vec3(1, 1, 1), name: str = "box") -> Mesh:
    if isinstance(size, (int, float)):
        size = Vec3(size, size, size)
    hx, hy, hz = size.x / 2, size.y / 2, size.z / 2
    # (normal, four corners CCW from outside)
    faces = [
        (Vec3(0, 0, 1), [(-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz)]),
        (Vec3(0, 0, -1), [(hx, -hy, -hz), (-hx, -hy, -hz), (-hx, hy, -hz), (hx, hy, -hz)]),
        (Vec3(1, 0, 0), [(hx, -hy, hz), (hx, -hy, -hz), (hx, hy, -hz), (hx, hy, hz)]),
        (Vec3(-1, 0, 0), [(-hx, -hy, -hz), (-hx, -hy, hz), (-hx, hy, hz), (-hx, hy, -hz)]),
        (Vec3(0, 1, 0), [(-hx, hy, hz), (hx, hy, hz), (hx, hy, -hz), (-hx, hy, -hz)]),
        (Vec3(0, -1, 0), [(-hx, -hy, -hz), (hx, -hy, -hz), (hx, -hy, hz), (-hx, -hy, hz)]),
    ]
    vertices, normals, uvs, indices = [], [], [], []
    for normal, corners in faces:
        base = len(vertices)
        for corner in corners:
            vertices.append(Vec3(*corner))
            normals.append(normal)
        uvs.extend([(0, 0), (1, 0), (1, 1), (0, 1)])
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return Mesh(vertices, normals, uvs, indices, name)


def sphere(radius: float = 1.0, width_segments: int = 20,
           height_segments: int = 14, name: str = "sphere") -> Mesh:
    vertices, normals, uvs, indices = [], [], [], []
    for iy in range(height_segments + 1):
        phi = math.pi * iy / height_segments
        for ix in range(width_segments + 1):
            theta = 2 * math.pi * ix / width_segments
            n = Vec3(math.sin(phi) * math.cos(theta), math.cos(phi),
                     math.sin(phi) * math.sin(theta))
            vertices.append(n * radius)
            normals.append(n)
            uvs.append((ix / width_segments, iy / height_segments))
    stride = width_segments + 1
    for iy in range(height_segments):
        for ix in range(width_segments):
            a, b = iy * stride + ix, iy * stride + ix + 1
            c, d = a + stride, b + stride
            indices.extend([a, b, c, b, d, c])
    return Mesh(vertices, normals, uvs, indices, name)


def torus(major_radius: float = 1.0, minor_radius: float = 0.35,
          radial_segments: int = 24, tubular_segments: int = 12,
          name: str = "torus") -> Mesh:
    vertices, normals, uvs, indices = [], [], [], []
    for i in range(radial_segments + 1):
        u = 2 * math.pi * i / radial_segments
        for j in range(tubular_segments + 1):
            v = 2 * math.pi * j / tubular_segments
            center = Vec3(math.cos(u) * major_radius, 0, math.sin(u) * major_radius)
            n = Vec3(math.cos(u) * math.cos(v), math.sin(v), math.sin(u) * math.cos(v))
            vertices.append(center + n * minor_radius)
            normals.append(n)
            uvs.append((i / radial_segments, j / tubular_segments))
    stride = tubular_segments + 1
    for i in range(radial_segments):
        for j in range(tubular_segments):
            a, b = i * stride + j, i * stride + j + 1
            c, d = a + stride, b + stride
            indices.extend([a, b, c, b, d, c])
    return Mesh(vertices, normals, uvs, indices, name)


def cylinder(radius: float = 0.5, height: float = 1.0, segments: int = 16,
             name: str = "cylinder") -> Mesh:
    vertices, normals, uvs, indices = [], [], [], []
    hy = height / 2
    for iy, y in enumerate((-hy, hy)):
        for ix in range(segments + 1):
            theta = 2 * math.pi * ix / segments
            n = Vec3(math.cos(theta), 0, math.sin(theta))
            vertices.append(Vec3(n.x * radius, y, n.z * radius))
            normals.append(n)
            uvs.append((ix / segments, iy))
    stride = segments + 1
    for ix in range(segments):
        a, b, c, d = ix, ix + 1, ix + stride, ix + stride + 1
        indices.extend([a, c, b, b, c, d])
    # Caps as fans with their own vertices/normals.
    for y, ny, flip in ((hy, 1, False), (-hy, -1, True)):
        center = len(vertices)
        vertices.append(Vec3(0, y, 0)); normals.append(Vec3(0, ny, 0)); uvs.append((0.5, 0.5))
        ring = []
        for ix in range(segments):
            theta = 2 * math.pi * ix / segments
            ring.append(len(vertices))
            vertices.append(Vec3(math.cos(theta) * radius, y, math.sin(theta) * radius))
            normals.append(Vec3(0, ny, 0)); uvs.append((0.5, 0.5))
        for ix in range(segments):
            nxt = ring[(ix + 1) % segments]
            indices.extend([center, ring[ix], nxt] if flip else [center, nxt, ring[ix]])
    return Mesh(vertices, normals, uvs, indices, name)


def octahedron(radius: float = 1.0, name: str = "octahedron") -> Mesh:
    top, bottom = Vec3(0, radius, 0), Vec3(0, -radius, 0)
    ring = [Vec3(radius, 0, 0), Vec3(0, 0, radius), Vec3(-radius, 0, 0), Vec3(0, 0, -radius)]
    vertices, indices = [], []
    for i in range(4):
        a, b = ring[i], ring[(i + 1) % 4]
        base = len(vertices)
        vertices.extend([top, b, a])
        indices.extend([base, base + 1, base + 2])
        base = len(vertices)
        vertices.extend([bottom, a, b])
        indices.extend([base, base + 1, base + 2])
    return Mesh(vertices, [], [(0, 0)] * len(vertices), indices, name)


def terrain(width: int = 24, depth: int = 24, seed: int = 0,
            scale: float = 1.0, height: float = 2.0, frequency: float = 0.16,
            name: str = "terrain") -> Mesh:
    """FBM heightfield, deterministic per seed, centered on origin."""
    vertices, uvs, indices = [], [], []
    for iz in range(depth + 1):
        for ix in range(width + 1):
            h = (fbm_2d(ix * frequency, iz * frequency, seed=seed) - 0.5) * 2 * height
            vertices.append(Vec3((ix - width / 2) * scale, h, (iz - depth / 2) * scale))
            uvs.append((ix / width, iz / depth))
    stride = width + 1
    for iz in range(depth):
        for ix in range(width):
            a, b, c, d = iz * stride + ix, iz * stride + ix + 1, \
                (iz + 1) * stride + ix, (iz + 1) * stride + ix + 1
            indices.extend([a, c, b, b, c, d])
    return Mesh(vertices, [], uvs, indices, name)


def recursive_tower(levels: int = 5, base_size: float = 2.0,
                    level_height: float = 1.2, taper: float = 0.82):
    """Yield (size Vec3, center Vec3, yaw) per stacked, tapering level."""
    size, y = base_size, 0.0
    for level in range(levels):
        yield (Vec3(size, level_height, size),
               Vec3(0, y + level_height / 2, 0),
               level * 0.22)
        y += level_height
        size *= taper


def sdf_sphere(p: Vec3, center: Vec3, radius: float) -> float:
    return (p - center).length() - radius


def sdf_box(p: Vec3, center: Vec3, half_extents: Vec3) -> float:
    d = Vec3(abs(p.x - center.x) - half_extents.x,
             abs(p.y - center.y) - half_extents.y,
             abs(p.z - center.z) - half_extents.z)
    outside = Vec3(max(d.x, 0), max(d.y, 0), max(d.z, 0)).length()
    inside = min(max(d.x, max(d.y, d.z)), 0.0)
    return outside + inside


def sdf_smooth_union(a: float, b: float, k: float = 0.4) -> float:
    if k <= 0:
        return min(a, b)
    h = max(0.0, min(1.0, 0.5 + 0.5 * (b - a) / k))
    return b * (1 - h) + a * h - k * h * (1 - h)
