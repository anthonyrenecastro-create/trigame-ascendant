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

## v0.3 Wave 2 material/texture numbers (2026-12-10, local/unreleased)

CPU (Node v24, this VM, `node scripts/benchmark-materials.mjs`; the VM
was also running headless Chromium during part of the measurement, so
treat these as upper-bound costs, not clean-room figures):

- Procedural carved-stone albedo: 128² ≈ 120 ms, 256² ≈ 302 ms,
  512² ≈ 1,174 ms, 1024² ≈ 5,049 ms (warm lattice cache; generation is
  asynchronous with placeholders in the renderer, so this is preparation
  latency, not frame cost).
- Atlas pack 4×256px tiles ≈ 0.00 ms; compose (generate + pack +
  extrude) ≈ 2,365 ms.
- Create all 24 presets ≈ 1.3 ms; serialize + restore one material
  ≈ 0.5 ms; memory-manager 1,000-entry register/acquire/release/evict
  cycle ≈ 11 ms.
- Build Sanctum world ≈ 41 ms; build Material Laboratory ≈ 18 ms.
- One 256×256 RGBA8 texture + mip chain = 349,524 estimated GPU bytes.
  Stored-block PNG of the same texture = 262,488 bytes of *storage* —
  the GPU still allocates the full decoded footprint (BRMO note:
  compressed size ≠ decoded GPU memory).

Browser frame times (headless Chromium, **SwiftShader software GL**,
800×500 window, Material Laboratory: 272 draw calls, 51,620 triangles,
69 GPU textures, 34.42 MiB estimated; 6-frame rAF averages via
`scripts/browser-material-check.mjs`):

| Quality tier | Avg frame | p95 |
|---|---|---|
| Low (512px cap, 64 MiB budget, 512 shadow, MSAA 2) | ≈ 2,780 ms | ≈ 3,083 ms |
| Balanced (1024px, 128 MiB, 1024 shadow, MSAA 4) | ≈ 2,836 ms | ≈ 5,733 ms |
| High (2048px, 256 MiB, 2048 shadow, MSAA 4) | ≈ 2,822 ms | ≈ 3,133 ms |

These are software-rasterizer numbers on a 1.5-vCPU VM with a heavy
unified cel/PBR fragment shader — **not GPU evidence**. Texture-quality
tiers barely move SwiftShader frame time because fragment shading, not
texture residency, dominates; the tiers bound memory and upload size.
Real-GPU performance remains **unverified** until measured on hardware.
Sanctum (Low): 244 draw calls, 58,880 triangles, 33 textures,
19.3 MiB estimated.
