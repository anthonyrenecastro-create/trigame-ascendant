"""Command line: python -m trigame_ascendant {demo|benchmark|info}"""
from __future__ import annotations

import argparse
import math
import statistics
import sys
import time
from pathlib import Path

from . import __version__
from .assets import write_png
from .integrations import adapter_statuses
from .mathcore import Vec2
from .renderer import (Framebuffer, RenderSettings, SoftwareRenderer,
                       draw_iso_box, render_raycast)
from .sanctum import SANCTUM_GRID, SanctumSimulation

RAYCAST_GRID = [
    "##############",
    "#............#",
    "#..##....##..#",
    "#..##....##..#",
    "#............#",
    "#....####....#",
    "#............#",
    "#..##....##..#",
    "#............#",
    "##############",
]


def render_demo_frames(width: int = 640, height: int = 360,
                       sim_seconds: float = 3.0) -> dict[str, Framebuffer]:
    sim = SanctumSimulation()
    for _ in range(int(sim_seconds * 60)):
        sim.step()
    renderer = SoftwareRenderer(RenderSettings(outlines=True, bloom=True, ssaa=1))
    frames = {"sanctum_cinematic": renderer.render(sim.scene(), width, height)}
    frames["sanctum_raycast"] = render_raycast(
        RAYCAST_GRID, Vec2(2.4, 8.3), -math.pi / 2 + 0.42, width, height)
    iso = Framebuffer(width, height)
    iso.clear((0.04, 0.045, 0.07))
    for gy in range(7, -1, -1):
        for gx in range(8):
            h = 0.35 + ((gx * 7 + gy * 13) % 5) * 0.32
            if (gx, gy) in ((3, 3), (4, 4)):
                h = 1.9
            draw_iso_box(iso, (width / 2, 150), gx - 4, gy - 4, 0.92, h,
                         (0.58, 0.54, 0.66), (0.30, 0.28, 0.38), (0.42, 0.40, 0.52), tile_w=54, tile_h=27)
    frames["sanctum_isometric"] = iso
    hud = Framebuffer(width, height)
    hud.clear((0.03, 0.035, 0.055))
    hud.fill_rect(40, 40, width - 80, 6, (0.85, 0.55, 0.15))
    hud.fill_circle(width / 2, height / 2, 70, (0.16, 0.15, 0.22))
    hud.fill_circle(width / 2, height / 2, 46, (0.55, 0.30, 0.08))
    hud.fill_circle(width / 2, height / 2, 20, (1.0, 0.62, 0.18))
    for i in range(5):
        hud.fill_rect(60, height - 60 - i * 26, 180 - i * 22, 12,
                      (0.15, 0.55, 0.65) if i % 2 else (0.75, 0.50, 0.16))
    frames["sanctum_2d"] = hud
    return frames


def cmd_demo(args) -> int:
    out = Path(args.out)
    frames = render_demo_frames(args.width, args.height)
    for name, fb in frames.items():
        path = write_png(fb, out / f"{name}.png")
        print(f"wrote {path} ({fb.width}x{fb.height})")
    return 0


def cmd_benchmark(args) -> int:
    sim = SanctumSimulation()
    for _ in range(180):
        sim.step()
    scene = sim.scene()
    renderer = SoftwareRenderer(RenderSettings(outlines=True, bloom=False))
    times = []
    for _ in range(args.frames):
        start = time.perf_counter()
        fb = renderer.render(scene, args.width, args.height)
        times.append((time.perf_counter() - start) * 1000.0)
    times_sorted = sorted(times)
    median = statistics.median(times)
    p95 = times_sorted[min(len(times) - 1, int(0.95 * len(times)))]
    print(f"TriGame Ascendant {__version__} CPU software renderer")
    print(f"scene: Ascendant Sanctum, {renderer.stats.triangles_submitted} triangles submitted, "
          f"{renderer.stats.triangles_drawn} drawn, {renderer.stats.triangles_culled} culled")
    print(f"resolution {args.width}x{args.height}, frames {args.frames}")
    print(f"frame time ms: median {median:.1f}, mean {statistics.mean(times):.1f}, "
          f"p95 {p95:.1f}, min {min(times):.1f}, max {max(times):.1f}")
    print(f"median fps: {1000.0 / median:.1f}")
    print("note: CPU software reference backend (NumPy-vectorized when available, pure-Python fallback); "
          "30 FPS @720p CPU target is NOT yet met by this backend (see docs/CAPABILITY_MATRIX.md)")
    return 0


def cmd_info(args) -> int:
    print(f"TriGame Ascendant {__version__} — Axiom Zeta Innovations")
    print("backends: cpu-software (reference, available); accelerated (interface only)")
    print("render modes: 2d, raycast-2.5d, isometric/orthographic, polygonal-3d, cinematic-cel")
    for status in adapter_statuses():
        state = f"available via {status.implementation}" if status.available else "unavailable (interface only)"
        print(f"adapter {status.name}: {status.purpose} — {state}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="trigame_ascendant")
    sub = parser.add_subparsers(dest="command", required=True)
    demo = sub.add_parser("demo", help="render the Sanctum in all modes to PNG")
    demo.add_argument("--out", default="out")
    demo.add_argument("--width", type=int, default=640)
    demo.add_argument("--height", type=int, default=360)
    demo.set_defaults(func=cmd_demo)
    bench = sub.add_parser("benchmark", help="measure CPU renderer frame times")
    bench.add_argument("--frames", type=int, default=10)
    bench.add_argument("--width", type=int, default=640)
    bench.add_argument("--height", type=int, default=360)
    bench.set_defaults(func=cmd_benchmark)
    info = sub.add_parser("info", help="engine and adapter status")
    info.set_defaults(func=cmd_info)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
