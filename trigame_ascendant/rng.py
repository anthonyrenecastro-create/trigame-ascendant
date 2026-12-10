"""Deterministic seeded randomness: SplitMix64 + value noise / FBM.

Same seed + same inputs => same outputs, on every platform. This is the
foundation for reproducible procedural generation and simulation.
"""
from __future__ import annotations

import math

_MASK = (1 << 64) - 1


class Rng:
    """SplitMix64 generator."""

    def __init__(self, seed: int = 0):
        self._state = int(seed) & _MASK

    def next_u64(self) -> int:
        self._state = (self._state + 0x9E3779B97F4A7C15) & _MASK
        z = self._state
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & _MASK
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & _MASK
        return z ^ (z >> 31)

    def random(self) -> float:
        """Uniform float in [0, 1)."""
        return (self.next_u64() >> 11) / float(1 << 53)

    def uniform(self, lo: float, hi: float) -> float:
        return lo + (hi - lo) * self.random()

    def randint(self, lo: int, hi: int) -> int:
        """Inclusive integer in [lo, hi]."""
        if hi < lo:
            raise ValueError("empty range")
        return lo + self.next_u64() % (hi - lo + 1)

    def choice(self, seq):
        return seq[self.next_u64() % len(seq)]

    def shuffle(self, seq):
        items = list(seq)
        for i in range(len(items) - 1, 0, -1):
            j = self.next_u64() % (i + 1)
            items[i], items[j] = items[j], items[i]
        return items


def _lattice_hash(ix: int, iy: int, seed: int) -> float:
    h = (ix * 0x9E3779B97F4A7C15) ^ (iy * 0xC2B2AE3D27D4EB4F) ^ (seed * 0x165667B19E3779F9)
    h &= _MASK
    h = ((h ^ (h >> 30)) * 0xBF58476D1CE4E5B9) & _MASK
    h = ((h ^ (h >> 27)) * 0x94D049BB133111EB) & _MASK
    h ^= h >> 31
    return (h >> 11) / float(1 << 53)


def _smooth(t: float) -> float:
    return t * t * (3.0 - 2.0 * t)


def value_noise_2d(x: float, y: float, seed: int = 0) -> float:
    """Smooth value noise in [0, 1], deterministic per seed."""
    ix, iy = math.floor(x), math.floor(y)
    fx, fy = x - ix, y - iy
    sx, sy = _smooth(fx), _smooth(fy)
    a = _lattice_hash(ix, iy, seed)
    b = _lattice_hash(ix + 1, iy, seed)
    c = _lattice_hash(ix, iy + 1, seed)
    d = _lattice_hash(ix + 1, iy + 1, seed)
    return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy


def fbm_2d(x: float, y: float, seed: int = 0, octaves: int = 4,
           lacunarity: float = 2.0, gain: float = 0.5) -> float:
    """Fractional Brownian motion over value noise, normalized to [0, 1]."""
    total, amplitude, frequency, norm = 0.0, 1.0, 1.0, 0.0
    for octave in range(octaves):
        total += amplitude * value_noise_2d(x * frequency, y * frequency,
                                            seed=seed + octave * 101)
        norm += amplitude
        amplitude *= gain
        frequency *= lacunarity
    return total / norm if norm else 0.0
