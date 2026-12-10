"""Mathematical core: vectors, matrices, quaternions, rays, spatial hash.

Conventions (see docs/ARCHITECTURE.md): right-handed coordinates, +Y up,
camera looks down -Z in view space, column vectors (v' = M @ v), Mat4
row-major storage, OpenGL-style clip space (NDC z in [-1, 1]).
"""
from __future__ import annotations

import math
from dataclasses import dataclass


@dataclass(frozen=True)
class Vec2:
    x: float = 0.0
    y: float = 0.0

    def __add__(self, o): return Vec2(self.x + o.x, self.y + o.y)
    def __sub__(self, o): return Vec2(self.x - o.x, self.y - o.y)
    def __neg__(self): return Vec2(-self.x, -self.y)
    def __mul__(self, s): return Vec2(self.x * s, self.y * s)
    __rmul__ = __mul__
    def __truediv__(self, s): return Vec2(self.x / s, self.y / s)
    def dot(self, o): return self.x * o.x + self.y * o.y
    def length(self): return math.hypot(self.x, self.y)
    def normalized(self):
        n = self.length()
        return Vec2(self.x / n, self.y / n) if n > 0 else Vec2()
    def as_tuple(self): return (self.x, self.y)


@dataclass(frozen=True)
class Vec3:
    x: float = 0.0
    y: float = 0.0
    z: float = 0.0

    def __add__(self, o): return Vec3(self.x + o.x, self.y + o.y, self.z + o.z)
    def __sub__(self, o): return Vec3(self.x - o.x, self.y - o.y, self.z - o.z)
    def __neg__(self): return Vec3(-self.x, -self.y, -self.z)
    def __mul__(self, s): return Vec3(self.x * s, self.y * s, self.z * s)
    __rmul__ = __mul__
    def __truediv__(self, s): return Vec3(self.x / s, self.y / s, self.z / s)
    def dot(self, o): return self.x * o.x + self.y * o.y + self.z * o.z
    def cross(self, o):
        return Vec3(self.y * o.z - self.z * o.y,
                    self.z * o.x - self.x * o.z,
                    self.x * o.y - self.y * o.x)
    def length(self): return math.sqrt(self.dot(self))
    def length_squared(self): return self.dot(self)
    def normalized(self):
        n = self.length()
        return self / n if n > 0 else Vec3()
    def lerp(self, o, t): return self + (o - self) * t
    def as_tuple(self): return (self.x, self.y, self.z)


@dataclass(frozen=True)
class Vec4:
    x: float = 0.0
    y: float = 0.0
    z: float = 0.0
    w: float = 1.0

    def as_tuple(self): return (self.x, self.y, self.z, self.w)


class Mat4:
    """4x4 matrix, row-major storage, column-vector convention."""
    __slots__ = ("m",)

    def __init__(self, values=None):
        self.m = tuple(values) if values is not None else (
            1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)

    @classmethod
    def identity(cls): return cls()

    @classmethod
    def translation(cls, v: Vec3):
        return cls((1, 0, 0, v.x, 0, 1, 0, v.y, 0, 0, 1, v.z, 0, 0, 0, 1))

    @classmethod
    def scaling(cls, v: Vec3):
        return cls((v.x, 0, 0, 0, 0, v.y, 0, 0, 0, 0, v.z, 0, 0, 0, 0, 1))

    @classmethod
    def rotation_x(cls, a):
        c, s = math.cos(a), math.sin(a)
        return cls((1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1))

    @classmethod
    def rotation_y(cls, a):
        c, s = math.cos(a), math.sin(a)
        return cls((c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1))

    @classmethod
    def rotation_z(cls, a):
        c, s = math.cos(a), math.sin(a)
        return cls((c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1))

    @classmethod
    def perspective(cls, fov_y, aspect, near, far):
        f = 1.0 / math.tan(fov_y / 2.0)
        return cls((f / aspect, 0, 0, 0,
                    0, f, 0, 0,
                    0, 0, (far + near) / (near - far), 2 * far * near / (near - far),
                    0, 0, -1, 0))

    @classmethod
    def orthographic(cls, left, right, bottom, top, near, far):
        return cls((2 / (right - left), 0, 0, -(right + left) / (right - left),
                    0, 2 / (top - bottom), 0, -(top + bottom) / (top - bottom),
                    0, 0, -2 / (far - near), -(far + near) / (far - near),
                    0, 0, 0, 1))

    @classmethod
    def look_at(cls, eye: Vec3, target: Vec3, up: Vec3 = Vec3(0, 1, 0)):
        z = (eye - target).normalized()          # camera backward
        x = up.cross(z).normalized()             # camera right
        if x.length_squared() == 0:              # up parallel to view dir
            x = Vec3(1, 0, 0)
        y = z.cross(x)                           # camera up
        return cls((x.x, x.y, x.z, -x.dot(eye),
                    y.x, y.y, y.z, -y.dot(eye),
                    z.x, z.y, z.z, -z.dot(eye),
                    0, 0, 0, 1))

    def __matmul__(self, o: "Mat4") -> "Mat4":
        a, b = self.m, o.m
        return Mat4(tuple(
            a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] +
            a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c]
            for r in range(4) for c in range(4)))

    def transform_vec4(self, v: Vec4) -> Vec4:
        m = self.m
        return Vec4(m[0] * v.x + m[1] * v.y + m[2] * v.z + m[3] * v.w,
                    m[4] * v.x + m[5] * v.y + m[6] * v.z + m[7] * v.w,
                    m[8] * v.x + m[9] * v.y + m[10] * v.z + m[11] * v.w,
                    m[12] * v.x + m[13] * v.y + m[14] * v.z + m[15] * v.w)

    def transform_point(self, v: Vec3) -> Vec3:
        r = self.transform_vec4(Vec4(v.x, v.y, v.z, 1.0))
        if r.w not in (0.0, 1.0):
            return Vec3(r.x / r.w, r.y / r.w, r.z / r.w)
        return Vec3(r.x, r.y, r.z)

    def transform_direction(self, v: Vec3) -> Vec3:
        m = self.m
        return Vec3(m[0] * v.x + m[1] * v.y + m[2] * v.z,
                    m[4] * v.x + m[5] * v.y + m[6] * v.z,
                    m[8] * v.x + m[9] * v.y + m[10] * v.z)

    def transpose(self):
        m = self.m
        return Mat4(tuple(m[c * 4 + r] for r in range(4) for c in range(4)))

    def __eq__(self, o):
        return isinstance(o, Mat4) and self.m == o.m

    def __repr__(self):
        return f"Mat4{self.m!r}"


@dataclass(frozen=True)
class Quaternion:
    w: float = 1.0
    x: float = 0.0
    y: float = 0.0
    z: float = 0.0

    @classmethod
    def axis_angle(cls, axis: Vec3, angle: float):
        a = axis.normalized()
        s = math.sin(angle / 2.0)
        return cls(math.cos(angle / 2.0), a.x * s, a.y * s, a.z * s)

    def normalized(self):
        n = math.sqrt(self.w ** 2 + self.x ** 2 + self.y ** 2 + self.z ** 2)
        return Quaternion(self.w / n, self.x / n, self.y / n, self.z / n) if n else Quaternion()

    def conjugate(self):
        return Quaternion(self.w, -self.x, -self.y, -self.z)

    def __mul__(self, o: "Quaternion") -> "Quaternion":
        return Quaternion(
            self.w * o.w - self.x * o.x - self.y * o.y - self.z * o.z,
            self.w * o.x + self.x * o.w + self.y * o.z - self.z * o.y,
            self.w * o.y - self.x * o.z + self.y * o.w + self.z * o.x,
            self.w * o.z + self.x * o.y - self.y * o.x + self.z * o.w)

    def rotate(self, v: Vec3) -> Vec3:
        q = self.normalized()
        u = Vec3(q.x, q.y, q.z)
        return v + u.cross(u.cross(v) + v * q.w) * 2.0

    def slerp(self, o: "Quaternion", t: float) -> "Quaternion":
        a, b = self.normalized(), o.normalized()
        dot = a.w * b.w + a.x * b.x + a.y * b.y + a.z * b.z
        if dot < 0:
            b = Quaternion(-b.w, -b.x, -b.y, -b.z)
            dot = -dot
        if dot > 0.9995:
            return Quaternion(a.w + (b.w - a.w) * t, a.x + (b.x - a.x) * t,
                              a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t).normalized()
        theta = math.acos(max(-1.0, min(1.0, dot)))
        s = math.sin(theta)
        wa, wb = math.sin((1 - t) * theta) / s, math.sin(t * theta) / s
        return Quaternion(a.w * wa + b.w * wb, a.x * wa + b.x * wb,
                          a.y * wa + b.y * wb, a.z * wa + b.z * wb)

    def to_mat4(self) -> Mat4:
        q = self.normalized()
        w, x, y, z = q.w, q.x, q.y, q.z
        return Mat4((
            1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0,
            2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0,
            2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0,
            0, 0, 0, 1))


@dataclass(frozen=True)
class AABB:
    minimum: Vec3
    maximum: Vec3

    def contains(self, p: Vec3):
        return (self.minimum.x <= p.x <= self.maximum.x and
                self.minimum.y <= p.y <= self.maximum.y and
                self.minimum.z <= p.z <= self.maximum.z)

    def intersects(self, o: "AABB"):
        return not (self.maximum.x < o.minimum.x or o.maximum.x < self.minimum.x or
                    self.maximum.y < o.minimum.y or o.maximum.y < self.minimum.y or
                    self.maximum.z < o.minimum.z or o.maximum.z < self.minimum.z)


class Ray:
    def __init__(self, origin: Vec3, direction: Vec3):
        self.origin = origin
        self.direction = direction.normalized()

    def at(self, t): return self.origin + self.direction * t

    def intersect_sphere(self, center: Vec3, radius: float):
        oc = self.origin - center
        b = oc.dot(self.direction)
        c = oc.dot(oc) - radius * radius
        disc = b * b - c
        if disc < 0:
            return None
        t = -b - math.sqrt(disc)
        if t < 0:
            t = -b + math.sqrt(disc)
        return t if t >= 0 else None

    def intersect_aabb(self, box: AABB):
        tmin, tmax = 0.0, math.inf
        for o, d, lo, hi in (
                (self.origin.x, self.direction.x, box.minimum.x, box.maximum.x),
                (self.origin.y, self.direction.y, box.minimum.y, box.maximum.y),
                (self.origin.z, self.direction.z, box.minimum.z, box.maximum.z)):
            if abs(d) < 1e-12:
                if o < lo or o > hi:
                    return None
            else:
                t1, t2 = (lo - o) / d, (hi - o) / d
                if t1 > t2:
                    t1, t2 = t2, t1
                tmin, tmax = max(tmin, t1), min(tmax, t2)
                if tmin > tmax:
                    return None
        return tmin

    def intersect_plane(self, point: Vec3, normal: Vec3):
        denom = normal.dot(self.direction)
        if abs(denom) < 1e-12:
            return None
        t = (point - self.origin).dot(normal) / denom
        return t if t >= 0 else None


class SpatialHash:
    """Uniform-grid spatial partition for radius queries."""

    def __init__(self, cell_size: float = 1.0):
        self.cell_size = float(cell_size)
        self._cells: dict[tuple, dict] = {}
        self._positions: dict = {}

    def _key(self, p: Vec3):
        cs = self.cell_size
        return (math.floor(p.x / cs), math.floor(p.y / cs), math.floor(p.z / cs))

    def insert(self, item_id, position: Vec3):
        if item_id in self._positions:
            self.remove(item_id)
        self._positions[item_id] = position
        self._cells.setdefault(self._key(position), {})[item_id] = position

    def remove(self, item_id):
        pos = self._positions.pop(item_id, None)
        if pos is not None:
            cell = self._cells.get(self._key(pos), {})
            cell.pop(item_id, None)

    def query_radius(self, center: Vec3, radius: float):
        cs = self.cell_size
        lo = [math.floor((c - radius) / cs) for c in center.as_tuple()]
        hi = [math.floor((c + radius) / cs) for c in center.as_tuple()]
        found = []
        for ix in range(lo[0], hi[0] + 1):
            for iy in range(lo[1], hi[1] + 1):
                for iz in range(lo[2], hi[2] + 1):
                    for item_id, pos in self._cells.get((ix, iy, iz), {}).items():
                        if (pos - center).length() <= radius:
                            found.append(item_id)
        # Stable, deterministic order: by distance, then insertion order.
        order = {item_id: i for i, item_id in enumerate(self._positions)}
        found.sort(key=lambda i: ((self._positions[i] - center).length(), order[i]))
        return found

    def __len__(self):
        return len(self._positions)
