"""Agents: A* navigation, obstruction-tested LOS, FSMs, formations.

Foundation fixes baked in here:
- A* FAILS CLEANLY (returns []) when no valid path exists. It never
  routes through obstructed cells as a fallback.
- Line of sight uses exact grid traversal (Amanatides & Woo) over every
  cell the segment crosses, so walls genuinely obstruct — not a
  distance/angle approximation.
"""
from __future__ import annotations

import heapq
import math
from dataclasses import dataclass, field

from .mathcore import Vec3

BLOCKED = "#"


def _is_free(grid, x: int, y: int) -> bool:
    return 0 <= y < len(grid) and 0 <= x < len(grid[y]) and grid[y][x] != BLOCKED


def astar(grid, start, goal, allow_diagonal: bool = False):
    """A* over a string grid ('#' blocked). Returns [(x, y), ...] or [].

    [] means: start/goal blocked or out of bounds, or no valid path.
    Diagonal moves (opt-in) never cut corners through blocked cells.
    """
    start, goal = tuple(start), tuple(goal)
    if not _is_free(grid, *start) or not _is_free(grid, *goal):
        return []
    if start == goal:
        return [start]
    directions = [(1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0)]
    if allow_diagonal:
        directions += [(1, 1, math.sqrt(2)), (1, -1, math.sqrt(2)),
                       (-1, 1, math.sqrt(2)), (-1, -1, math.sqrt(2))]

    def heuristic(p):
        dx, dy = abs(p[0] - goal[0]), abs(p[1] - goal[1])
        if allow_diagonal:
            return max(dx, dy) + (math.sqrt(2) - 1) * min(dx, dy)
        return dx + dy

    open_heap = [(heuristic(start), 0.0, start)]
    came_from: dict = {start: None}
    cost: dict = {start: 0.0}
    closed = set()
    while open_heap:
        _, g, current = heapq.heappop(open_heap)
        if current == goal:
            path = []
            while current is not None:
                path.append(current)
                current = came_from[current]
            return list(reversed(path))
        if current in closed:
            continue
        closed.add(current)
        for dx, dy, step_cost in directions:
            nxt = (current[0] + dx, current[1] + dy)
            if not _is_free(grid, *nxt):
                continue
            if dx and dy and not (_is_free(grid, current[0] + dx, current[1])
                                  and _is_free(grid, current[0], current[1] + dy)):
                continue  # no corner cutting
            new_cost = g + step_cost
            if nxt not in cost or new_cost < cost[nxt]:
                cost[nxt] = new_cost
                came_from[nxt] = current
                heapq.heappush(open_heap, (new_cost + heuristic(nxt), new_cost, nxt))
    return []  # no valid path — fail cleanly, never through walls


def line_of_sight(grid, a, b) -> bool:
    """True iff segment a->b crosses no blocked cell (exact DDA traversal).

    a, b are (x, y) in cell coordinates (cell (i, j) spans [i, i+1)x[j, j+1)).
    The starting cell is not counted against the viewer; every cell entered
    after it, including the target cell, must be free.
    """
    ax, ay = float(a[0]), float(a[1])
    bx, by = float(b[0]), float(b[1])
    cell_x, cell_y = math.floor(ax), math.floor(ay)
    target_x, target_y = math.floor(bx), math.floor(by)
    dx, dy = bx - ax, by - ay
    if dx == 0 and dy == 0:
        return _is_free(grid, cell_x, cell_y)
    step_x = 1 if dx > 0 else -1
    step_y = 1 if dy > 0 else -1
    t_delta_x = abs(1.0 / dx) if dx else math.inf
    t_delta_y = abs(1.0 / dy) if dy else math.inf
    if dx > 0:
        t_max_x = (cell_x + 1 - ax) * t_delta_x
    elif dx < 0:
        t_max_x = (ax - cell_x) * t_delta_x
    else:
        t_max_x = math.inf
    if dy > 0:
        t_max_y = (cell_y + 1 - ay) * t_delta_y
    elif dy < 0:
        t_max_y = (ay - cell_y) * t_delta_y
    else:
        t_max_y = math.inf
    # Bound iterations by cells the segment can possibly cross.
    max_steps = abs(target_x - cell_x) + abs(target_y - cell_y) + 2
    for _ in range(max_steps):
        if cell_x == target_x and cell_y == target_y:
            return True
        if t_max_x < t_max_y:
            cell_x += step_x
            t_max_x += t_delta_x
        elif t_max_y < t_max_x:
            cell_y += step_y
            t_max_y += t_delta_y
        else:
            # Exact corner crossing: both side cells and the diagonal cell
            # are touched; any blocked one obstructs.
            if not (_is_free(grid, cell_x + step_x, cell_y)
                    and _is_free(grid, cell_x, cell_y + step_y)):
                return False
            cell_x += step_x
            cell_y += step_y
            t_max_x += t_delta_x
            t_max_y += t_delta_y
        if not _is_free(grid, cell_x, cell_y):
            return False
    return cell_x == target_x and cell_y == target_y


@dataclass
class State:
    name: str
    on_enter: object = None
    on_update: object = None   # callable(dt) -> next state name or None
    on_exit: object = None


class StateMachine:
    def __init__(self, states, initial: str):
        self._states = {s.name: s for s in states}
        if initial not in self._states:
            raise ValueError(f"unknown initial state {initial!r}")
        self._current = initial
        self.time_in_state = 0.0
        if self._states[initial].on_enter:
            self._states[initial].on_enter()

    @property
    def current(self) -> str:
        return self._current

    def transition_to(self, name: str):
        if name == self._current:
            return
        if name not in self._states:
            raise ValueError(f"unknown state {name!r}")
        old = self._states[self._current]
        if old.on_exit:
            old.on_exit()
        self._current = name
        self.time_in_state = 0.0
        new = self._states[name]
        if new.on_enter:
            new.on_enter()

    def update(self, dt: float):
        self.time_in_state += dt
        state = self._states[self._current]
        if state.on_update:
            nxt = state.on_update(dt)
            if nxt:
                self.transition_to(nxt)


def formation_offsets(count: int, shape: str = "wedge", spacing: float = 1.0):
    """Local-space offsets (forward = -Z) for squad formations."""
    offsets = []
    if shape == "line":
        for i in range(count):
            offsets.append(Vec3((i - (count - 1) / 2) * spacing, 0, 0))
    elif shape == "column":
        for i in range(count):
            offsets.append(Vec3(0, 0, i * spacing))
    elif shape == "ring":
        radius = max(spacing, count * spacing / (2 * math.pi))
        for i in range(count):
            angle = 2 * math.pi * i / count
            offsets.append(Vec3(math.sin(angle) * radius, 0, -math.cos(angle) * radius))
    elif shape == "wedge":
        row, placed = 0, 0
        while placed < count:
            in_row = min(row + 1, count - placed)
            for i in range(in_row):
                offsets.append(Vec3((i - (in_row - 1) / 2) * spacing, 0, row * spacing))
            placed += in_row
            row += 1
    else:
        raise ValueError(f"unknown formation shape {shape!r}")
    return offsets


@dataclass
class Agent:
    position: Vec3 = field(default_factory=Vec3)
    speed: float = 2.0
    radius: float = 0.35
    velocity: Vec3 = field(default_factory=Vec3)
    _path: list = field(default_factory=list)
    _index: int = 0

    def set_path(self, points):
        self._path = list(points)
        self._index = 0

    @property
    def arrived(self) -> bool:
        return self._index >= len(self._path)

    @property
    def target(self):
        return None if self.arrived else self._path[self._index]

    def step(self, dt: float):
        remaining = self.speed * dt
        self.velocity = Vec3()
        while remaining > 0 and not self.arrived:
            goal = self._path[self._index]
            delta = goal - self.position
            dist = delta.length()
            if dist <= remaining:
                self.position = goal
                self._index += 1
                remaining -= dist
            else:
                direction = delta / dist
                self.position = self.position + direction * remaining
                self.velocity = direction * self.speed
                remaining = 0.0

    def separation_force(self, others, desired_distance: float = 0.9) -> Vec3:
        """Crowd separation steering away from nearby agents."""
        force = Vec3()
        for other in others:
            if other is self:
                continue
            delta = self.position - other.position
            dist = delta.length()
            if 0 < dist < desired_distance:
                force = force + (delta / dist) * (1.0 - dist / desired_distance)
        return force
