# Capability Matrix — v0.1.0 (2026-12-10)

Legend: **Done** = implemented and tested · **Partial** = implemented
subset, limits stated · **Interface** = documented slot, no implementation
claimed · **Not yet** = specified, not started.

## Foundations (spec §2)

| Capability | State |
|---|---|
| Audit TriGame / Terminal Decent / 4 demonstrations | **Blocked** — source not found in account, orgs, or workspace (see AUDIT.md) |
| Preserve originals in `reference/` | Ready; empty until source is supplied |
| TriGame interface backward compatibility | Cannot establish without the interfaces |
| Pygame compatibility | Not claimed; no test suite exists |

## Unified core (spec §3)

| Capability | State |
|---|---|
| Vec2/3/4, matrices, transform hierarchies, quaternions | Done |
| Spatial hashing | Done |
| Bounding volume hierarchy | Not yet (AABB + spatial hash only) |
| Frustum intersection | Partial — near-plane clipping + backface culling; no frustum-plane culling |
| Ray intersections (sphere/AABB/plane) | Done |
| Numerical integration, fixed-timestep | Done (semi-implicit Euler, 60 Hz stepper) |
| Deterministic seeded randomness | Done (SplitMix64, tested) |
| Object pooling | Done |
| ECS, event-driven communication | Done |
| Parallel workload execution | Not yet (single-threaded; NumPy vectorization only) |
| Plugin registration/lifecycle | Partial — adapter registry in integrations.py |

## Rendering (spec §4–5)

| Capability | State |
|---|---|
| 2D / raycast 2.5D / isometric / polygonal 3D / cinematic modes | Done (CPU); cinematic also in WebGL |
| Vertex transform, triangle rasterization, perspective-correct interpolation | Done |
| Near-plane clipping, depth buffering, backface culling | Done |
| Frustum/occlusion culling | Partial (backface + near clip only) |
| Texture sampling | Partial — procedural checker markings via UV; no image textures |
| Mesh instancing, material batching | Not yet (shared mesh objects reused, drawn per node) |
| Dynamic lighting | Partial — one directional light, per-pixel |
| Transparent surfaces, emissive materials | Done |
| Shadow mapping | Not yet |
| Fog / atmospheric attenuation | Done (exp2) |
| HDR tone mapping | Partial — filmic highlight shoulder, no HDR buffers |
| Bloom, anti-aliasing (SSAA), render-to-texture | Bloom + SSAA done; render-to-texture is the framebuffer itself, no texture objects |
| Cel: quantized diffuse, shadow bands, outlines, rim, emissive pulse, specular, gradient/checker markings, color grading | Done (outlines via depth discontinuity; grading via fog/vignette/shoulder) |
| CPU software backend | Done (NumPy-vectorized + pure-Python fallback, parity-tested) |
| Accelerated backend | Done for browser (WebGL); native GPU backend not yet |

## Procedural graphics (spec §6)

| Capability | State |
|---|---|
| Parametric primitives (sphere/torus/cylinder/prism), recursive geometry | Done |
| Noise, FBM terrain | Done (deterministic, tested) |
| Signed distance fields | Partial — analytic sphere/box + smooth union; no raymarched renderer |
| Fractals, erosion, procedural architecture/vegetation, splines, extrusion/revolution, subdivision, displacement, morph targets, volumetrics | Not yet |
| Visual node editor for generators | Not yet (Phase 6 Studio) |
| Deterministic seeds, bounded generation | Done for existing generators |

## Character & animation (spec §7)

| Capability | State |
|---|---|
| Skeletal hierarchy, FK, quaternion interpolation, blending | Done |
| Two-bone IK | Done (analytic, reach-clamped) |
| Procedural locomotion / gait | Partial — foot targets; no terrain foot placement |
| State machines | Done (agents.py, shared) |
| Facial animation, morph transformation, accessories, ragdoll, retargeting, cinematic cameras | Not yet |
| Original biomechanical figures in demo | Done (procedural, animated limbs) |

## Physics (spec §8)

| Capability | State |
|---|---|
| Rigid bodies, gravity, momentum, force/torque (6-DOF), springs | Done |
| Collision detection/resolution, friction, restitution | Done for spheres + ground plane |
| Continuous collision detection, constraints, character controllers | Not yet |
| Particles, 6-DOF navigation, time scaling | Done |
| Conservation/stability/reproducibility tests | Done (momentum, bounce, determinism) |

## World & agents (spec §9–10)

| Capability | State |
|---|---|
| Procedural terrain | Done |
| Chunk streaming, LOD, async loading, navmesh, persistence | Not yet (JSON scene save/load is partial persistence) |
| A*, FSM, formations, LOS, crowd separation, reproducible agents | Done |
| Behavior trees, utility AI, hierarchical pathfinding, squad objectives | Not yet |
| External intelligence interface | Interface (EVIE/A.X.I.S. adapters) |

## Optimization (spec §11)

| Capability | State |
|---|---|
| Adaptive resolution/quality controller | Done (frame-time EMA + hysteresis tiers) |
| Object pooling, vectorized ops (NumPy), bounded memory | Done |
| Profiling | Partial — benchmark CLI (frame times, triangle counts); no in-engine profiler UI |
| Texture atlases, instancing, mesh simplification, deferred loading | Not yet |
| 30 FPS @720p CPU / 60 FPS @1080p accelerated | **Not met on CPU** (measured ~0.3 FPS @720p on the dev VM — see BENCHMARKS.md); WebGL runtime is the real-time path, unmeasured on reference hardware |

## Integrations (spec §12)

All seven (BRMO Flash/Secure, pVRAM, HRM, EVIE, A.X.I.S., IFT):
**Interface only**, disabled, fail loudly. No fabricated implementations.

## Studio & Sanctum (spec §13–14)

| Capability | State |
|---|---|
| Ascendant Studio visual editor | Not yet (Phase 6) — no decorative controls were built |
| Ascendant Sanctum demo | Partial — navigable in WebGL (orbit/zoom), monumental hall, cel architecture, animated biomechanical figures, recursive towers, energy core + rings, conduits, terrain, A*-driven agents, particles, fog; first/third-person/isometric/free-flight cameras and technical visualization mode not yet (isometric/raycast/2D are separate demo renders) |

## Compatibility, testing (spec §15–16)

| Capability | State |
|---|---|
| OBJ, PNG, JSON scenes | Done |
| glTF/GLB, JPEG, WAV | Not yet |
| Python SDK API | Done (`trigame_ascendant` package) |
| Browser runtime | Done (WebGL, shared cel model; shared schemas/fixtures not yet) |
| Windows/Linux install docs | Done (README; stdlib-only core) |
| Automated tests | Done — 36 tests: math, rendering, depth, collision, physics, animation, determinism, serialization, agents, adaptive, adapters |
| Benchmark suite | Partial — frame-time/triangle benchmark CLI with recorded results; no GPU/memory/throughput suite yet |

## Phase status (spec §17)

- Phase 1 (audit, architecture, migration plan, baseline tests): **done**,
  with the foundation audit blocked on missing source.
- Phase 2 (math, scene graph, entities, rendering abstraction): **done**
  for the CPU/WebGL scope above.
- Phase 3 (true 3D, materials, cel): **done** at reference-backend scope;
  shadow mapping/textures/instancing remain.
- Phases 4–8: **partially seeded** (procedural, physics, agents exist as
  tested modules); Studio, full Sanctum cameras, optimization to target
  frame rates, and packaging remain.
