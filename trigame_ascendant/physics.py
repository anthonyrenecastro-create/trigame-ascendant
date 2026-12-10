"""Physics: rigid spheres, springs, quaternion 6-DOF body, bounded particles.

Semi-implicit Euler at fixed dt. Sphere-sphere collision is impulse-based
with positional separation; momentum is conserved (unit-tested). Ground
contact is a plane at ground_y with restitution and tangential friction.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from .mathcore import Quaternion, Vec3


@dataclass
class RigidSphere:
    position: Vec3 = field(default_factory=Vec3)
    velocity: Vec3 = field(default_factory=Vec3)
    radius: float = 0.5
    mass: float = 1.0
    restitution: float = 0.5
    friction: float = 0.4

    @property
    def inverse_mass(self):
        return 1.0 / self.mass if self.mass > 0 else 0.0

    def momentum(self) -> Vec3:
        return self.velocity * self.mass

    def apply_impulse(self, impulse: Vec3):
        self.velocity = self.velocity + impulse * self.inverse_mass


class PhysicsWorld:
    def __init__(self, gravity: Vec3 = Vec3(0, -9.81, 0), ground_y: float | None = 0.0):
        self.gravity = gravity
        self.ground_y = ground_y
        self.bodies: list[RigidSphere] = []
        self.springs: list["Spring"] = []

    def add(self, body: RigidSphere) -> RigidSphere:
        self.bodies.append(body)
        return body

    def add_spring(self, spring: "Spring", body: RigidSphere):
        self.springs.append((spring, body))
        return spring

    def step(self, dt: float):
        for spring, body in self.springs:
            body.velocity = body.velocity + spring.force_on(body) * (body.inverse_mass * dt)
        for body in self.bodies:
            body.velocity = body.velocity + self.gravity * dt
            body.position = body.position + body.velocity * dt
        self._collide_pairs()
        if self.ground_y is not None:
            for body in self.bodies:
                floor = self.ground_y + body.radius
                if body.position.y < floor:
                    body.position = Vec3(body.position.x, floor, body.position.z)
                    vy = body.velocity.y
                    if vy < 0:
                        vy = -vy * body.restitution if -vy > 0.35 else 0.0
                    damp = max(0.0, 1.0 - body.friction * dt * 4)
                    body.velocity = Vec3(body.velocity.x * damp, vy,
                                         body.velocity.z * damp)

    def _collide_pairs(self):
        bodies = self.bodies
        for i in range(len(bodies)):
            for j in range(i + 1, len(bodies)):
                a, b = bodies[i], bodies[j]
                delta = b.position - a.position
                dist = delta.length()
                min_dist = a.radius + b.radius
                if dist >= min_dist or dist == 0:
                    continue
                normal = delta / dist
                inv = a.inverse_mass + b.inverse_mass
                if inv == 0:
                    continue
                # Positional separation (inverse-mass weighted).
                penetration = min_dist - dist
                a.position = a.position - normal * (penetration * a.inverse_mass / inv)
                b.position = b.position + normal * (penetration * b.inverse_mass / inv)
                # Impulse with restitution; equal/opposite => momentum conserved.
                relative = (b.velocity - a.velocity).dot(normal)
                if relative < 0:
                    restitution = min(a.restitution, b.restitution)
                    impulse = -(1 + restitution) * relative / inv
                    a.apply_impulse(normal * -impulse)
                    b.apply_impulse(normal * impulse)


@dataclass
class Spring:
    """Hooke spring to a fixed anchor point (or another body's position)."""
    anchor: object = field(default_factory=Vec3)  # Vec3 or RigidSphere
    rest_length: float = 1.0
    stiffness: float = 10.0
    damping: float = 0.5

    def _anchor_position(self) -> Vec3:
        return self.anchor.position if isinstance(self.anchor, RigidSphere) else self.anchor

    def force_on(self, body: RigidSphere) -> Vec3:
        delta = self._anchor_position() - body.position
        dist = delta.length()
        if dist == 0:
            return Vec3()
        direction = delta / dist
        extension = dist - self.rest_length
        relative_velocity = body.velocity.dot(direction)
        magnitude = self.stiffness * extension - self.damping * relative_velocity
        return direction * magnitude


class SixDofBody:
    """Free-flight body: quaternion orientation, linear/angular momentum.

    Thrust is applied in body frame (forward = -Z); torque in world frame.
    This is the reusable core of the 6DOF spacecraft foundation, with
    dt-scaled integration (frame-rate independent).
    """

    def __init__(self, position: Vec3 = Vec3(), orientation: Quaternion = Quaternion(),
                 velocity: Vec3 = Vec3(), angular_velocity: Vec3 = Vec3(),
                 mass: float = 1.0, inertia: float = 1.0):
        self.position = position
        self.orientation = orientation.normalized()
        self.velocity = velocity
        self.angular_velocity = angular_velocity
        self.mass = mass
        self.inertia = inertia
        self.linear_damping = 0.0
        self.angular_damping = 0.0

    @property
    def forward(self) -> Vec3:
        return self.orientation.rotate(Vec3(0, 0, -1))

    @property
    def right(self) -> Vec3:
        return self.orientation.rotate(Vec3(1, 0, 0))

    @property
    def up(self) -> Vec3:
        return self.orientation.rotate(Vec3(0, 1, 0))

    def apply_thrust(self, force_body: Vec3, dt: float):
        force_world = self.orientation.rotate(force_body)
        self.velocity = self.velocity + force_world * (dt / self.mass)

    def apply_force_world(self, force: Vec3, dt: float):
        self.velocity = self.velocity + force * (dt / self.mass)

    def apply_torque(self, torque: Vec3, dt: float):
        self.angular_velocity = self.angular_velocity + torque * (dt / self.inertia)

    def step(self, dt: float):
        if self.linear_damping:
            self.velocity = self.velocity * math.exp(-self.linear_damping * dt)
        if self.angular_damping:
            self.angular_velocity = self.angular_velocity * math.exp(
                -self.angular_damping * dt)
        self.position = self.position + self.velocity * dt
        speed = self.angular_velocity.length()
        if speed > 0:
            delta = Quaternion.axis_angle(self.angular_velocity / speed, speed * dt)
            self.orientation = (delta * self.orientation).normalized()


@dataclass
class Particle:
    position: Vec3 = field(default_factory=Vec3)
    velocity: Vec3 = field(default_factory=Vec3)
    life: float = 1.0
    max_life: float = 1.0
    size: float = 0.08
    color: tuple = (1.0, 0.62, 0.18)

    def __post_init__(self):
        if self.max_life == 1.0 and self.life != 1.0:
            self.max_life = self.life


class ParticleSystem:
    """Hard-bounded particle pool: emit() refuses beyond capacity."""

    def __init__(self, capacity: int = 512):
        self.capacity = capacity
        self.particles: list[Particle] = []

    def emit(self, particle: Particle) -> bool:
        if len(self.particles) >= self.capacity:
            return False
        self.particles.append(particle)
        return True

    def step(self, dt: float, gravity: Vec3 = Vec3(0, -2.0, 0)):
        alive = []
        for p in self.particles:
            p.life -= dt
            if p.life <= 0:
                continue
            p.velocity = p.velocity + gravity * dt
            p.position = p.position + p.velocity * dt
            alive.append(p)
        self.particles = alive

    def __len__(self):
        return len(self.particles)
