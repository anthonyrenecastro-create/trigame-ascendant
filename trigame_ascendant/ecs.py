"""Entity-component-system, event bus, fixed-timestep clock, object pool."""
from __future__ import annotations


class EventBus:
    def __init__(self):
        self._handlers: dict[str, list] = {}

    def subscribe(self, event: str, handler):
        self._handlers.setdefault(event, []).append(handler)
        return handler

    def unsubscribe(self, event: str, handler):
        handlers = self._handlers.get(event, [])
        if handler in handlers:
            handlers.remove(handler)

    def emit(self, event: str, *args, **kwargs):
        for handler in list(self._handlers.get(event, [])):
            handler(*args, **kwargs)


class World:
    """Minimal ECS: entities are ids, components are stored by type."""

    def __init__(self):
        self._next_id = 1
        self._components: dict[int, dict[type, object]] = {}
        self._systems: list = []
        self.events = EventBus()
        self.time = 0.0

    def create_entity(self, *components) -> int:
        entity = self._next_id
        self._next_id += 1
        self._components[entity] = {type(c): c for c in components}
        return entity

    def destroy_entity(self, entity: int):
        self._components.pop(entity, None)

    def add_component(self, entity: int, component):
        self._components.setdefault(entity, {})[type(component)] = component
        return component

    def get_component(self, entity: int, component_type):
        return self._components.get(entity, {}).get(component_type)

    def remove_component(self, entity: int, component_type):
        self._components.get(entity, {}).pop(component_type, None)

    def has_component(self, entity: int, component_type) -> bool:
        return component_type in self._components.get(entity, {})

    def query(self, *component_types) -> list[int]:
        return [e for e in sorted(self._components)
                if all(t in self._components[e] for t in component_types)]

    def add_system(self, system):
        self._systems.append(system)
        return system

    def step(self, dt: float):
        self.time += dt
        for system in list(self._systems):
            system(self, dt)


class FixedStepper:
    """Fixed-timestep accumulator with spiral-of-death guard."""

    def __init__(self, step_dt: float = 1.0 / 60.0, max_steps: int = 5):
        self.step_dt = float(step_dt)
        self.max_steps = int(max_steps)
        self.accumulator = 0.0
        self.dropped_time = 0.0

    def advance(self, frame_dt: float) -> int:
        """Return how many fixed steps to run for this frame."""
        if frame_dt < 0:
            raise ValueError("frame_dt must be non-negative")
        self.accumulator += frame_dt
        steps = int(self.accumulator / self.step_dt)
        if steps > self.max_steps:
            self.dropped_time += self.accumulator - self.max_steps * self.step_dt
            steps = self.max_steps
            self.accumulator = 0.0
        else:
            self.accumulator -= steps * self.step_dt
        return steps


class ObjectPool:
    """Bounded reuse pool; reset runs on release so acquire is clean."""

    def __init__(self, factory, reset=None, max_size: int = 1024):
        self._factory = factory
        self._reset = reset
        self.max_size = max_size
        self._free: list = []

    def acquire(self):
        return self._free.pop() if self._free else self._factory()

    def release(self, obj):
        if self._reset is not None:
            self._reset(obj)
        if len(self._free) < self.max_size:
            self._free.append(obj)

    @property
    def available(self) -> int:
        return len(self._free)
