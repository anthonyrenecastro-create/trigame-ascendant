"""Ascendant Sanctum: integrated demonstration scene + deterministic sim.

A monumental research hall: pillars, recursive towers, an emissive energy
core with rings, biomechanical figures with procedural limb animation,
A*-driven agents moving through the hall grid, and bounded particles.
Same seed + same steps => identical state (unit-tested).
"""
from __future__ import annotations

import math

from .agents import Agent, astar
from .animation import procedural_gait
from .mathcore import Quaternion, Vec3
from .physics import Particle, ParticleSystem
from .procedural import box, cylinder, octahedron, recursive_tower, sphere, terrain, torus
from .rng import Rng
from .scene import Camera, DirectionalLight, Material, Node, Scene, Transform

SANCTUM_GRID = [
    "###############",
    "#.............#",
    "#.##.......##.#",
    "#.............#",
    "#....##.##....#",
    "#.............#",
    "#.##.......##.#",
    "#.............#",
    "###############",
]

_CELL = 1.1


def _grid_to_world(cell) -> Vec3:
    return Vec3((cell[0] - 7) * _CELL, 0.55, (cell[1] - 4) * _CELL)


_STONE = Material(name="sanctum_stone", base_color=(0.46, 0.43, 0.55),
                  checker_strength=0.18, checker_scale=4.0)
_DARK_STONE = Material(name="sanctum_dark", base_color=(0.24, 0.22, 0.32),
                       checker_strength=0.12, checker_scale=6.0)
_GOLD = Material(name="sanctum_gold", base_color=(0.85, 0.62, 0.22),
                 specular_strength=0.7, emissive_color=(0.9, 0.6, 0.15),
                 emissive_strength=0.18)
_CORE = Material(name="sanctum_core", base_color=(1.0, 0.72, 0.30),
                 emissive_color=(1.0, 0.62, 0.18), emissive_strength=1.4,
                 emissive_pulse=0.5, diffuse_bands=0)
_CRIMSON = Material(name="sanctum_crimson", base_color=(0.62, 0.16, 0.20))
_FIGURE = Material(name="sanctum_figure", base_color=(0.58, 0.55, 0.66),
                   specular_strength=0.55)
_AGENT = Material(name="sanctum_agent", base_color=(0.30, 0.72, 0.78),
                  emissive_color=(0.2, 0.7, 0.8), emissive_strength=0.5)
_TERRAIN = Material(name="sanctum_terrain", base_color=(0.30, 0.34, 0.42),
                    diffuse_bands=4)

_BOX = box()
_SPHERE = sphere(1.0, 14, 10)
_OCTA = octahedron(1.0)
_TORUS = torus(1.0, 0.045, 24, 8)
_CYLINDER = cylinder(0.5, 1.0, 14)
_TERRAIN_MESH = terrain(18, 10, seed=11, scale=1.6, height=1.5)


def _node(name, mesh, material, position=Vec3(), scale=Vec3(1, 1, 1),
          rotation=Quaternion()):
    return Node(name, mesh=mesh, material=material,
                transform=Transform(position=position, rotation=rotation, scale=scale))


def _figure(parent: Node, index: int, position: Vec3, time: float):
    """Original biomechanical figure: procedural gait + swinging arms."""
    phase = (time * 0.55 + index * 0.27) % 1.0
    left_foot, right_foot = procedural_gait(phase)
    root = parent.add(Node(f"figure_{index}",
                           transform=Transform(position=position)))
    bob = abs(math.sin(phase * 2 * math.pi)) * 0.06
    root.add(_node("pelvis", _BOX, _FIGURE, Vec3(0, 0.95 + bob, 0), Vec3(0.52, 0.30, 0.34)))
    root.add(_node("torso", _BOX, _FIGURE, Vec3(0, 1.45 + bob, 0), Vec3(0.66, 0.72, 0.40)))
    root.add(_node("chest_core", _OCTA, _CORE, Vec3(0, 1.52 + bob, 0.24), Vec3(0.16, 0.22, 0.10)))
    root.add(_node("head", _OCTA, _FIGURE, Vec3(0, 2.08 + bob, 0), Vec3(0.26, 0.36, 0.28)))
    root.add(_node("crest", _BOX, _GOLD, Vec3(0, 2.38 + bob, -0.05), Vec3(0.06, 0.34, 0.42)))
    for side, foot in ((-1, left_foot), (1, right_foot)):
        swing = math.sin((phase + (0 if side < 0 else 0.5)) * 2 * math.pi)
        root.add(_node("upper_arm", _BOX, _FIGURE,
                       Vec3(side * 0.46, 1.48 + bob, swing * 0.14), Vec3(0.16, 0.62, 0.16),
                       Quaternion.axis_angle(Vec3(1, 0, 0), swing * 0.55)))
        root.add(_node("forearm", _BOX, _DARK_STONE,
                       Vec3(side * 0.46, 1.02 + bob, swing * 0.30), Vec3(0.13, 0.55, 0.13),
                       Quaternion.axis_angle(Vec3(1, 0, 0), swing * 0.8)))
        root.add(_node("leg", _BOX, _DARK_STONE,
                       Vec3(foot.x * 1.4, 0.48 + foot.y * 0.5, foot.z), Vec3(0.20, 0.95, 0.20),
                       Quaternion.axis_angle(Vec3(1, 0, 0), -foot.z * 0.7)))
    return root


def build_sanctum(time: float = 0.0, agents=None, particles=None) -> Scene:
    scene = Scene()
    scene.time = time
    scene.camera = Camera(Vec3(0, 6.8, 14.5), Vec3(0, 2.4, 0))
    scene.light = DirectionalLight(direction=Vec3(0.45, 0.85, 0.35))
    scene.fog_density = 0.010
    root = scene.root

    root.add(_node("ground", _BOX, _DARK_STONE, Vec3(0, -0.25, 0), Vec3(27, 0.5, 19)))
    root.add(_node("terrain", _TERRAIN_MESH, _TERRAIN, Vec3(0, -0.6, -17)))
    root.add(_node("dais", _CYLINDER, _STONE, Vec3(0, 0.25, 0), Vec3(6.4, 0.5, 6.4)))
    root.add(_node("dais_ring", _TORUS, _GOLD, Vec3(0, 0.52, 0), Vec3(3.2, 3.2, 3.2),
                   Quaternion.axis_angle(Vec3(1, 0, 0), math.pi / 2)))

    # Energy core + counter-rotating rings.
    root.add(_node("core", _SPHERE, _CORE, Vec3(0, 3.6, 0), Vec3(1.05, 1.05, 1.05)))
    root.add(_node("core_ring_a", _TORUS, _GOLD, Vec3(0, 3.6, 0), Vec3(1.85, 1.85, 1.85),
                   Quaternion.axis_angle(Vec3(1, 0, 0), math.pi / 2.4 + time * 0.35)))
    root.add(_node("core_ring_b", _TORUS, _CRIMSON, Vec3(0, 3.6, 0), Vec3(2.25, 2.25, 2.25),
                   Quaternion.axis_angle(Vec3(0, 1, 0), time * 0.22)
                   * Quaternion.axis_angle(Vec3(1, 0, 0), math.pi / 1.8)))
    root.add(_node("core_spire", _CYLINDER, _STONE, Vec3(0, 1.5, 0), Vec3(0.7, 2.0, 0.7)))

    # Pillars, capitals, beams, back panels.
    for x in (-6.5, 6.5):
        for z in (-6.0, -2.0, 2.0, 6.0):
            root.add(_node("pillar", _BOX, _STONE, Vec3(x, 3.5, z), Vec3(0.85, 7.0, 0.85)))
            root.add(_node("capital", _BOX, _GOLD, Vec3(x, 7.15, z), Vec3(1.25, 0.35, 1.25)))
            root.add(_node("plinth", _BOX, _DARK_STONE, Vec3(x, 0.3, z), Vec3(1.3, 0.6, 1.3)))
        root.add(_node("beam", _BOX, _STONE, Vec3(x, 7.6, 0), Vec3(0.7, 0.55, 14.5)))
    for i, x in enumerate((-8, -4, 0, 4, 8)):
        root.add(_node("back_panel", _BOX, _STONE if i % 2 else _DARK_STONE,
                       Vec3(x, 4.0, -8.6), Vec3(3.4, 8.0, 0.5)))
        root.add(_node("panel_glyph", _OCTA, _GOLD, Vec3(x, 5.6, -8.25), Vec3(0.5, 0.9, 0.18)))

    # Recursive towers flanking the hall.
    for tx in (-10.5, 10.5):
        for size, center, yaw in recursive_tower(levels=6, base_size=2.6,
                                                 level_height=1.35):
            root.add(_node("tower_level", _BOX, _STONE,
                           Vec3(tx + center.x, center.y, -6.5 + center.z), size,
                           Quaternion.axis_angle(Vec3(0, 1, 0), yaw)))
        root.add(_node("tower_finial", _OCTA, _CORE, Vec3(tx, 8.9, -6.5),
                       Vec3(0.55, 0.95, 0.55)))

    # Conduits and energy pylons.
    for z in (-4.4, 4.4):
        root.add(_node("conduit", _CYLINDER, _GOLD, Vec3(0, 0.32, z), Vec3(0.35, 13.0, 0.35),
                       Quaternion.axis_angle(Vec3(0, 0, 1), math.pi / 2)))
    for i in range(6):
        angle = i * math.pi / 3 + 0.3
        root.add(_node("pylon", _OCTA, _CORE,
                       Vec3(math.cos(angle) * 4.6, 0.85, math.sin(angle) * 4.6),
                       Vec3(0.34, 0.85, 0.34)))

    for i, pos in enumerate((Vec3(-3.4, 0, 3.2), Vec3(3.4, 0, 3.2),
                             Vec3(-3.4, 0, -3.4), Vec3(3.4, 0, -3.4))):
        _figure(root, i, pos, time)

    if agents:
        for agent in agents:
            root.add(_node("agent", _OCTA, _AGENT,
                           agent.position + Vec3(0, 0.25, 0), Vec3(0.30, 0.55, 0.30)))
    if particles:
        for particle in list(particles.particles)[:80]:
            root.add(_node("particle", _BOX, _CORE, particle.position,
                           Vec3(particle.size, particle.size, particle.size)))
    return scene


class SanctumSimulation:
    """Deterministic fixed-step simulation over the Sanctum hall grid."""

    WAYPOINTS = [(1, 1), (13, 1), (13, 7), (1, 7), (7, 3), (7, 5), (3, 4), (11, 4)]

    def __init__(self, seed: int = 7, agent_count: int = 4):
        self.seed = seed
        self._rng = Rng(seed)
        self.elapsed = 0.0
        self.particles = ParticleSystem(capacity=256)
        self.agents: list[Agent] = []
        for i in range(agent_count):
            start = self.WAYPOINTS[i % len(self.WAYPOINTS)]
            agent = Agent(_grid_to_world(start), speed=1.15)
            self._assign_route(agent, start)
            self.agents.append(agent)

    def _assign_route(self, agent: Agent, from_cell):
        goal = self.WAYPOINTS[self._rng.randint(0, len(self.WAYPOINTS) - 1)]
        if goal == from_cell:
            goal = self.WAYPOINTS[(self.WAYPOINTS.index(goal) + 1) % len(self.WAYPOINTS)]
        path = astar(SANCTUM_GRID, from_cell, goal)
        agent.set_path([_grid_to_world(cell) for cell in path[1:]])
        agent._goal_cell = goal  # remembered for the next route

    def step(self, dt: float = 1.0 / 60.0):
        self.elapsed += dt
        for agent in self.agents:
            agent.step(dt)
            if agent.arrived:
                self._assign_route(agent, agent._goal_cell)
        # Gentle deterministic separation so agents do not stack.
        for i, agent in enumerate(self.agents):
            force = agent.separation_force(self.agents, desired_distance=0.8)
            if force.length_squared() > 0:
                agent.position = agent.position + force * (dt * 0.6)
                agent.position = Vec3(agent.position.x, 0.55, agent.position.z)
        # Core particle emission, seeded.
        for _ in range(2):
            angle = self._rng.uniform(0, 2 * math.pi)
            speed = self._rng.uniform(0.25, 0.8)
            self.particles.emit(Particle(
                position=Vec3(0, 3.6, 0),
                velocity=Vec3(math.cos(angle) * speed,
                              self._rng.uniform(0.4, 1.1),
                              math.sin(angle) * speed),
                life=self._rng.uniform(1.0, 2.0), size=0.09))
        self.particles.step(dt, gravity=Vec3(0, 0.35, 0))

    def scene(self) -> Scene:
        return build_sanctum(self.elapsed, agents=self.agents,
                             particles=self.particles)
