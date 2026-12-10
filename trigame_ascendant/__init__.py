"""TriGame Ascendant — adaptive graphics, physics and simulation engine.

Axiom Zeta Innovations. CPU software reference backend; see docs/ for the
architecture, capability matrix and honest limitations.
"""
from .mathcore import AABB, Mat4, Quaternion, Ray, SpatialHash, Vec2, Vec3, Vec4
from .rng import Rng, fbm_2d, value_noise_2d
from .scene import Camera, DirectionalLight, Material, Mesh, Node, Scene, Transform
from .renderer import Framebuffer, RenderSettings, SoftwareRenderer, render_raycast
from .ecs import EventBus, FixedStepper, ObjectPool, World

__version__ = "0.2.0"

__all__ = [
    "AABB", "Camera", "DirectionalLight", "EventBus", "FixedStepper",
    "Framebuffer", "Mat4", "Material", "Mesh", "Node", "ObjectPool",
    "Quaternion", "Ray", "RenderSettings", "Rng", "Scene",
    "SoftwareRenderer", "SpatialHash", "Transform", "Vec2", "Vec3", "Vec4",
    "World", "fbm_2d", "render_raycast", "value_noise_2d", "__version__",
]
