"""Adaptive computational optimization: frame-budget quality controller.

Adjusts render resolution scale (and reports a quality tier) from measured
frame times. Simulation correctness is never traded for visual quality:
the fixed-step simulation rate is outside this controller's authority.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass
class QualityTier:
    name: str
    resolution_scale: float
    outlines: bool
    bloom: bool
    ssaa: int


TIERS = [
    QualityTier("cinematic", 1.0, True, True, 2),
    QualityTier("high", 1.0, True, False, 1),
    QualityTier("balanced", 0.75, True, False, 1),
    QualityTier("performance", 0.5, False, False, 1),
    QualityTier("minimum", 0.35, False, False, 1),
]


class AdaptiveController:
    def __init__(self, target_frame_ms: float = 33.3, start_tier: int = 1):
        self.target_frame_ms = target_frame_ms
        self.tier_index = max(0, min(start_tier, len(TIERS) - 1))
        self._ema_ms: float | None = None
        self._cooldown = 0

    @property
    def tier(self) -> QualityTier:
        return TIERS[self.tier_index]

    @property
    def smoothed_frame_ms(self) -> float | None:
        return self._ema_ms

    def observe(self, frame_ms: float) -> QualityTier:
        if frame_ms <= 0:
            raise ValueError("frame time must be positive")
        self._ema_ms = frame_ms if self._ema_ms is None else 0.85 * self._ema_ms + 0.15 * frame_ms
        if self._cooldown > 0:
            self._cooldown -= 1
            return self.tier
        if self._ema_ms > self.target_frame_ms * 1.15 and self.tier_index < len(TIERS) - 1:
            self.tier_index += 1
            self._cooldown = 30  # hysteresis: don't oscillate
        elif self._ema_ms < self.target_frame_ms * 0.55 and self.tier_index > 0:
            self.tier_index -= 1
            self._cooldown = 60
        return self.tier

    def scaled_size(self, width: int, height: int) -> tuple[int, int]:
        scale = self.tier.resolution_scale
        return (max(64, int(width * scale)), max(64, int(height * scale)))
