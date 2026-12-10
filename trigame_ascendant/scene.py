"""Backend-independent scene graph and the Ascendant cel material model.

Cel illumination, per material:
    I = ambient + diffuse_quantized + specular + rim + emission
with configurable shadow bands, rim color/strength, emissive pulse,
procedural checker markings and a filmic highlight shoulder. The same
equation is the contract for any accelerated backend.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from .mathcore import Mat4, Quaternion, Vec3


@dataclass
class Transform:
    position: Vec3 = field(default_factory=Vec3)
    rotation: Quaternion = field(default_factory=Quaternion)
    scale: Vec3 = field(default_factory=lambda: Vec3(1, 1, 1))

    def matrix(self) -> Mat4:
        return (Mat4.translation(self.position)
                @ self.rotation.to_mat4()
                @ Mat4.scaling(self.scale))


@dataclass
class Mesh:
    vertices: list
    normals: list = field(default_factory=list)
    uvs: list = field(default_factory=list)
    indices: list = field(default_factory=list)
    name: str = "mesh"

    def __post_init__(self):
        if not self.indices:
            self.indices = list(range(len(self.vertices)))
        if not self.uvs:
            self.uvs = [(0.0, 0.0)] * len(self.vertices)
        if not self.normals:
            self.normals = self._compute_normals()

    def triangle_count(self) -> int:
        return len(self.indices) // 3

    def _compute_normals(self):
        normals = [Vec3() for _ in self.vertices]
        for i in range(0, len(self.indices) - 2, 3):
            a, b, c = (self.vertices[self.indices[i + k]] for k in range(3))
            n = (b - a).cross(c - a)
            for k in range(3):
                idx = self.indices[i + k]
                normals[idx] = normals[idx] + n
        return [n.normalized() if n.length_squared() else Vec3(0, 1, 0)
                for n in normals]


def _clamp01(v):
    return 0.0 if v < 0.0 else 1.0 if v > 1.0 else v


@dataclass
class Material:
    name: str = "material"
    base_color: tuple = (0.75, 0.72, 0.78)
    ambient: float = 0.22
    diffuse_bands: int = 3          # 0 = smooth diffuse
    specular_strength: float = 0.35
    specular_power: float = 32.0
    rim_strength: float = 0.45
    rim_color: tuple = (0.65, 0.75, 1.0)
    emissive_color: tuple = (0.0, 0.0, 0.0)
    emissive_strength: float = 0.0
    emissive_pulse: float = 0.0     # Hz; 0 = steady emission
    checker_strength: float = 0.0   # procedural UV checker markings
    checker_scale: float = 6.0
    opacity: float = 1.0

    @property
    def transparent(self) -> bool:
        return self.opacity < 1.0

    def shade(self, normal: Vec3, view_dir: Vec3, light_dir: Vec3,
              uv=(0.0, 0.0), time: float = 0.0) -> tuple:
        """Cel shading. light_dir/view_dir point *toward* light/camera."""
        n = normal.normalized()
        l = light_dir.normalized()
        v = view_dir.normalized()
        diffuse = max(0.0, n.dot(l))
        if self.diffuse_bands > 0:
            diffuse = math.floor(diffuse * self.diffuse_bands + 1e-9) / self.diffuse_bands
            if n.dot(l) >= 1.0:
                diffuse = 1.0
        base = self.base_color
        if self.checker_strength > 0:
            cell = (math.floor(uv[0] * self.checker_scale + 1e-7)
                    + math.floor(uv[1] * self.checker_scale + 1e-7)) % 2
            factor = 1.0 - self.checker_strength if cell else 1.0
            base = tuple(c * factor for c in base)
        level = self.ambient + (1.0 - self.ambient) * diffuse
        r, g, b = base[0] * level, base[1] * level, base[2] * level
        if self.specular_strength > 0 and diffuse > 0:
            h = (l + v).normalized()
            spec = self.specular_strength * max(0.0, n.dot(h)) ** self.specular_power
            r, g, b = r + spec, g + spec, b + spec
        if self.rim_strength > 0:
            rim = self.rim_strength * (1.0 - max(0.0, n.dot(v))) ** 3
            rim *= 0.35 + 0.65 * diffuse
            r += self.rim_color[0] * rim
            g += self.rim_color[1] * rim
            b += self.rim_color[2] * rim
        if self.emissive_strength > 0:
            pulse = 1.0
            if self.emissive_pulse > 0:
                pulse = 0.75 + 0.25 * math.sin(time * self.emissive_pulse * 2 * math.pi)
            e = self.emissive_strength * pulse
            r += self.emissive_color[0] * e
            g += self.emissive_color[1] * e
            b += self.emissive_color[2] * e
        # Filmic highlight shoulder: soft-compress values above 1.
        return tuple(c if c <= 1.0 else 1.0 + (1.0 - math.exp(-(c - 1.0))) * 0.25
                     for c in (r, g, b))


@dataclass
class Camera:
    position: Vec3 = field(default_factory=lambda: Vec3(0, 0, 5))
    target: Vec3 = field(default_factory=Vec3)
    up: Vec3 = field(default_factory=lambda: Vec3(0, 1, 0))
    fov_y: float = math.radians(55)
    near: float = 0.1
    far: float = 200.0

    def view_matrix(self) -> Mat4:
        return Mat4.look_at(self.position, self.target, self.up)

    def projection_matrix(self, aspect: float) -> Mat4:
        return Mat4.perspective(self.fov_y, aspect, self.near, self.far)


@dataclass
class DirectionalLight:
    # Direction *toward* the light.
    direction: Vec3 = field(default_factory=lambda: Vec3(0.45, 0.85, 0.35))
    color: tuple = (1.0, 0.96, 0.88)
    intensity: float = 1.0


class Node:
    def __init__(self, name: str = "node", mesh: Mesh | None = None,
                 material: Material | None = None, transform: Transform | None = None):
        self.name = name
        self.mesh = mesh
        self.material = material if material is not None else Material()
        self.transform = transform if transform is not None else Transform()
        self.children: list[Node] = []
        self.parent: Node | None = None
        self.visible = True

    def add(self, child: "Node") -> "Node":
        child.parent = self
        self.children.append(child)
        return child

    def world_matrix(self) -> Mat4:
        local = self.transform.matrix()
        return self.parent.world_matrix() @ local if self.parent else local

    def world_position(self) -> Vec3:
        return self.world_matrix().transform_point(Vec3())

    def walk(self):
        yield self
        for child in self.children:
            yield from child.walk()


class Scene:
    def __init__(self):
        self.root = Node("root")
        self.camera = Camera()
        self.light = DirectionalLight()
        self.background = (0.035, 0.04, 0.07)
        self.fog_density = 0.012
        self.fog_color = (0.10, 0.11, 0.17)
        self.time = 0.0

    def draw_list(self):
        """[(node, world_matrix)] for every visible mesh node, depth-first."""
        result = []

        def visit(node, parent_matrix):
            if not node.visible:
                return
            world = parent_matrix @ node.transform.matrix()
            if node.mesh is not None:
                result.append((node, world))
            for child in node.children:
                visit(child, world)

        visit(self.root, Mat4.identity())
        return result
