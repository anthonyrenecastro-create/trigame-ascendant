"""Character animation: skeletal FK, two-bone IK, clips, blending, gait.

Generalizes the foundations' trigonometric procedural limb motion into a
proper bone hierarchy with forward kinematics, analytic IK and pose
blending over quaternion rotations.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from .mathcore import Quaternion, Vec3


class Bone:
    def __init__(self, name: str, offset: Vec3 = Vec3(),
                 rotation: Quaternion = Quaternion()):
        self.name = name
        self.offset = offset          # translation from parent joint
        self.rotation = rotation      # local rotation
        self.children: list[Bone] = []
        self.parent: Bone | None = None

    def add(self, child: "Bone") -> "Bone":
        child.parent = self
        self.children.append(child)
        return child

    def world_transforms(self, pose: dict | None = None):
        """{bone_name: (world_position, world_rotation)} via FK.

        pose optionally overrides local rotations by bone name.
        """
        result = {}

        def visit(bone, parent_pos, parent_rot):
            local_rot = (pose or {}).get(bone.name, bone.rotation)
            world_rot = parent_rot * local_rot
            world_pos = parent_pos + parent_rot.rotate(bone.offset)
            result[bone.name] = (world_pos, world_rot)
            for child in bone.children:
                visit(child, world_pos, world_rot)

        visit(self, Vec3(), Quaternion())
        return result


def two_bone_ik(root: Vec3, target: Vec3, length_a: float, length_b: float,
                pole_direction: Vec3 = Vec3(0, 0, 1)):
    """Analytic two-bone IK. Returns (mid_joint, end_effector).

    Reach is clamped: an out-of-reach target yields a fully extended
    chain toward it, never a stretched bone.
    """
    to_target = target - root
    dist = to_target.length()
    max_reach = length_a + length_b
    min_reach = abs(length_a - length_b)
    clamped = max(min_reach + 1e-9, min(dist, max_reach - 1e-9)) if max_reach > min_reach else dist
    direction = to_target / dist if dist > 0 else Vec3(1, 0, 0)
    end = root + direction * min(dist, max_reach)
    # Law of cosines: distance from root to the mid joint's projection.
    a = (length_a ** 2 - length_b ** 2 + clamped ** 2) / (2 * clamped) if clamped else 0.0
    h = math.sqrt(max(0.0, length_a ** 2 - a ** 2))
    bend = pole_direction - direction * pole_direction.dot(direction)
    if bend.length_squared() < 1e-12:
        bend = direction.cross(Vec3(0, 1, 0))
        if bend.length_squared() < 1e-12:
            bend = direction.cross(Vec3(1, 0, 0))
    bend = bend.normalized()
    mid = root + direction * a + bend * h
    # When fully extended, h == 0 and mid lies on the chain; end is exact.
    if dist >= max_reach:
        mid = root + direction * length_a
    return mid, end


@dataclass
class Keyframe:
    time: float
    pose: dict = field(default_factory=dict)  # bone name -> Quaternion


class AnimationClip:
    def __init__(self, name: str, keyframes, loop: bool = False):
        self.name = name
        self.keyframes = sorted(keyframes, key=lambda k: k.time)
        self.loop = loop

    @property
    def duration(self) -> float:
        return self.keyframes[-1].time if self.keyframes else 0.0

    def sample(self, time: float) -> dict:
        if not self.keyframes:
            return {}
        if self.loop and self.duration > 0:
            time = time % self.duration
        time = max(self.keyframes[0].time, min(time, self.duration))
        before = self.keyframes[0]
        after = self.keyframes[-1]
        for i in range(len(self.keyframes) - 1):
            if self.keyframes[i].time <= time <= self.keyframes[i + 1].time:
                before, after = self.keyframes[i], self.keyframes[i + 1]
                break
        span = after.time - before.time
        t = 0.0 if span == 0 else (time - before.time) / span
        pose = {}
        for bone in set(before.pose) | set(after.pose):
            qa = before.pose.get(bone)
            qb = after.pose.get(bone)
            if qa is None:
                pose[bone] = qb
            elif qb is None:
                pose[bone] = qa
            else:
                pose[bone] = qa.slerp(qb, t)
        return pose


def blend_poses(pose_a: dict, pose_b: dict, t: float) -> dict:
    result = {}
    for bone in set(pose_a) | set(pose_b):
        qa, qb = pose_a.get(bone), pose_b.get(bone)
        if qa is None:
            result[bone] = qb
        elif qb is None:
            result[bone] = qa
        else:
            result[bone] = qa.slerp(qb, max(0.0, min(1.0, t)))
    return result


def procedural_gait(phase: float, stride: float = 0.55, lift: float = 0.22,
                    stance_width: float = 0.18):
    """Foot targets (left, right) for a walk cycle; phase in [0, 1).

    Feet alternate: while one is planted moving backward relative to the
    body, the other swings forward lifted. Left is mid-swing at phase .25.
    """
    def foot(offset, side):
        p = (phase + offset) % 1.0
        angle = 2 * math.pi * p
        forward = -math.cos(angle) * stride
        height = max(0.0, math.sin(angle)) * lift
        return Vec3(side * stance_width, height, forward)

    return foot(0.0, -1), foot(0.5, 1)
