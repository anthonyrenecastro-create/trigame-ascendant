# TriGame Ascendant

Adaptive graphics, physics and simulation engine — Axiom Zeta Innovations.

An original, modular engine with a shared mathematical/simulation core and
five interchangeable rendering modes over one scene representation:
traditional 2D, raycast 2.5D, isometric/orthographic, full polygonal 3D,
and cinematic stylized (Ascendant cel) rendering. Artistic direction:
monumental architecture, restrained illumination, elaborate silhouettes,
geometric symbolism — inspired by sophisticated Japanese RPG aesthetics,
with no copied assets, characters or environments.

**Status: v0.1.0 — Phase 1 audit + first executable rendering milestone.**
This is a working engine core with a real-time WebGL runtime and a CPU
software reference backend, not yet the full specification. The honest
state of every specified capability is in
[docs/CAPABILITY_MATRIX.md](docs/CAPABILITY_MATRIX.md); measured performance
(including targets not yet met) is in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Run it

Python 3.10+; no required dependencies (NumPy is used automatically when
present for the vectorized CPU rasterizer, with a pure-Python fallback).

```sh
# Render the Ascendant Sanctum demo in all modes to PNG
python3 -m trigame_ascendant demo --out out

# Measure CPU renderer frame times
python3 -m trigame_ascendant benchmark --frames 10
python3 -m trigame_ascendant benchmark --width 1280 --height 720

# Engine + adapter status
python3 -m trigame_ascendant info

# Test suite (36 tests)
python3 -m unittest discover -s tests -v
```

Browser runtime (accelerated WebGL backend, real-time): open
`web/index.html` in any WebGL-capable browser — drag to orbit, wheel to
zoom. No build step, no server required.

Windows: the same commands with `py -3` instead of `python3`.

## What's inside

| Module | Contents |
|---|---|
| `trigame_ascendant/mathcore.py` | Vec2/3/4, Mat4, quaternions, rays, AABB, spatial hash |
| `trigame_ascendant/rng.py` | Deterministic SplitMix64 RNG, value noise, FBM |
| `trigame_ascendant/scene.py` | Scene graph, camera, light, Ascendant cel material |
| `trigame_ascendant/renderer.py` | CPU software renderer: 3D pipeline, cel shading, outlines, bloom, SSAA, raycaster, isometric, 2D |
| `trigame_ascendant/procedural.py` | Box/sphere/cylinder/prism/torus/octahedron, FBM terrain, recursive towers, SDFs |
| `trigame_ascendant/physics.py` | Rigid spheres, springs, 6-DOF body, particles |
| `trigame_ascendant/agents.py` | A* pathfinding, line-of-sight, state machines, formations, crowd separation |
| `trigame_ascendant/animation.py` | Skeletal FK, two-bone IK, clips, pose blending, procedural gait |
| `trigame_ascendant/ecs.py` | Entity-component-system, event bus, fixed-timestep clock, object pool |
| `trigame_ascendant/adaptive.py` | Frame-budget quality controller (resolution/effects tiers) |
| `trigame_ascendant/assets.py` | PNG/PPM writing, OBJ loading, JSON scene serialization |
| `trigame_ascendant/integrations.py` | BRMO/pVRAM/HRM/EVIE/A.X.I.S./IFT adapter interfaces (disabled until real implementations are registered) |
| `trigame_ascendant/sanctum.py` | The Ascendant Sanctum demonstration + deterministic simulation |
| `web/index.html` | WebGL accelerated runtime with the same cel illumination model |

Cel illumination model, per material:
`I = ambient + diffuse_quantized + specular + rim + emission`,
with configurable shadow bands, rim color/strength, emissive pulse,
procedural checker markings, fog and a filmic highlight shoulder.

## Documentation

- [docs/AUDIT.md](docs/AUDIT.md) — repository/foundation audit and migration plan
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — unified architecture and conventions
- [docs/CAPABILITY_MATRIX.md](docs/CAPABILITY_MATRIX.md) — implemented vs. specified, phase by phase
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md) — measured results and reproduction

## Licensing

Proprietary — © Axiom Zeta Innovations LLC. All rights reserved. No
third-party code is included; see [THIRD_PARTY.md](THIRD_PARTY.md).
