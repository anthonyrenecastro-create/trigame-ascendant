# Benchmarks — measured results

Targets from the specification (30 FPS @720p CPU-only, 60 FPS @1080p
accelerated, fixed 60 Hz simulation) are engineering targets, **not**
achieved results. The CPU software backend does not meet the CPU target;
the numbers below are the actual measurements.

## Environment (2026-12-10)

- Linux x86_64 VM, 4 vCPUs visible (shared/throttled host CPU,
  AMD EPYC 9D25), ~7 GB RAM — **not** the 8-core/64 GB reference machine.
- Python 3.12.3, NumPy 1.26.4 (vectorized rasterization path active).
- Scene: Ascendant Sanctum after 3 s of simulation — 7,908 triangles
  submitted, 4,146 drawn, 3,783 culled (backface/near-plane).
- Settings: outlines on, bloom off, vignette on, SSAA 1.

## Results

| Resolution | Frames | Median frame | Mean | p95 | Median FPS |
|---|---|---|---|---|---|
| 640×360 | 10 | 1,573.8 ms | 1,570.2 ms | 1,598.0 ms | 0.6 |
| 1280×720 | 5 | 3,099.6 ms | 3,095.5 ms | 3,117.4 ms | 0.3 |

Pure-Python fallback (no NumPy) at 640×360 measured ~2,390 ms median
before the vectorized path; the two paths are output-equivalent
(parity-tested to ≤2/255 per channel).

Interpretation: per-pixel Python/NumPy-call overhead over ~4,100 drawn
triangles dominates. This backend is a correctness reference and test
oracle. Real-time rendering is the WebGL runtime (`web/index.html`),
which reports live FPS in its HUD; it has not yet been measured on the
reference hardware, so no accelerated FPS claim is made.

## Reproduce

```sh
python3 -m trigame_ascendant benchmark --frames 10
python3 -m trigame_ascendant benchmark --frames 5 --width 1280 --height 720
python3 benchmarks/bench.py --frames 10
```

## Path to target (Phase 8)

Native compiled core or GPU backend for the polygonal/cinematic modes;
triangle batching/instancing; frustum + occlusion culling; hybrid
small-triangle rasterization. Simulation already runs at fixed 60 Hz
independent of render rate.

## Wave 4 headless browser numbers (2026-12-10)

Vertical-slice scenes in headless Chromium (SwiftShader software GL,
Low profile, 832×430 render): median frame EMA roughly 100–190 ms in
third-person/isometric slice scenes (~14–22k triangles, ~95–306 draw
calls, 377 entities) and ~350 ms in the first-person dialogue scene.
These are software-rasterizer numbers on a shared-CPU VM — **not** GPU
evidence. The 30 FPS @720p / 60 FPS @1080p accelerated targets remain
**unverified** until measured on real GPU hardware; the CPU reference
backend numbers above stand (~0.6 FPS at 640×360, target not met).
Simulation is fixed-step friendly and independent of render rate;
adaptive resolution trades pixels, never simulation correctness.
