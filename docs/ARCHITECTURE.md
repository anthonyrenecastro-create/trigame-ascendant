# Architecture

## Principles

- **One scene, many renderers.** A backend-independent scene graph
  (`scene.py`) feeds the CPU software renderer (2D / raycast / isometric /
  polygonal 3D / cinematic cel) and the WebGL runtime. Simulation never
  depends on a renderer.
- **Determinism.** Seeded SplitMix64 RNG, fixed 60 Hz simulation steps
  (`ecs.FixedStepper`), deterministic procedural generation from compact
  parameter sets. Same seed + same inputs ⇒ same result, tested.
- **Honest capability boundaries.** Unavailable proprietary systems are
  interfaces that fail loudly (`integrations.py`), never simulations of
  themselves. Performance targets are labeled as targets until measured.
- **Bounded resources.** Particle systems, object pools and agent counts
  have hard caps; quality scaling reduces visual cost, never simulation
  correctness (`adaptive.py`).

## Conventions

Right-handed coordinates, +Y up, camera looks down −Z in view space,
column vectors (`v' = M @ v`), `Mat4` row-major storage, OpenGL-style clip
space (NDC z ∈ [−1, 1]). The WebGL runtime uses the same conventions and
the same cel illumination equation, so materials behave identically across
backends.

## Rendering pipeline (CPU reference backend)

Model → world → view → near-plane clipping (Sutherland–Hodgman in view
space) → backface culling → perspective projection → barycentric
rasterization with depth buffer and perspective-correct interpolation of
normal / world position / UV → per-pixel cel shading
(`ambient + diffuse_quantized + specular + rim + emission`) → exp2 fog →
optional depth-discontinuity silhouette outlines → optional bright-pass
bloom → vignette → optional supersampling anti-aliasing. Transparent
materials render after opaque, blend, and do not write depth.

Two rasterization paths implement identical math: a NumPy-vectorized path
(used automatically when NumPy is present) and a pure-Python fallback.
A test asserts their outputs agree to within 2/255 per channel.

The raycaster is a grid DDA with perpendicular-distance correction and
quantized distance banding (cel shading applied to 2.5D). The isometric
mode is a 2:1 projection with painter-ordered boxes. The 2D mode is
rect/circle/line/polygon fills on the same framebuffer.

## Accelerated backend

`web/index.html` is a dependency-free WebGL1 runtime: procedural geometry
generated in JS, the cel model in GLSL, orbit camera, live FPS/triangle
HUD. It is the real-time path today. A native accelerated backend
(OpenGL/Vulkan via a compiled core) is Phase 8 work; the Python CPU
backend remains the reference implementation and test oracle.

## Simulation

- `physics.py` — rigid spheres with impulse collision resolution
  (momentum conservation is unit-tested), springs, a quaternion 6-DOF
  free-flight body, bounded particles. Semi-implicit Euler at fixed dt.
- `agents.py` — A* (4/8-connected, no corner cutting), sampled
  line-of-sight, finite-state machines, formations, separation steering.
- `animation.py` — bone hierarchies with FK, analytic two-bone IK,
  keyframe clips with quaternion slerp, pose blending, procedural gait.
- `ecs.py` — entities/components/systems, event bus, fixed-step clock
  with spiral-of-death guard, object pool.

## Assets and formats

OBJ import (v/vt/vn/f), JSON scene serialization (hierarchy, transforms,
materials; mesh geometry referenced by name), PNG/PPM framebuffer export.
Web engine (v0.3 Wave 2): `web/engine/textures.js` is the DOM-free
texture core (descriptors, UV transforms, image-header validation,
procedural generation, atlases, memory manager) with a browser decode
layer; `web/engine/materials.js` holds the preset library and shared
atlas/array definitions; the renderer owns the GPU texture cache
(budgets, refcounting, LRU eviction, context-loss recovery) and the
unified PBR+cel shader. glTF/GLB static meshes import with full
material textures; PNG/JPEG/WebP decode natively in browser; WAV is
header-inspected only — see the capability matrix.

## Axiom Zeta integrations

BRMO Flash, BRMO Secure, pVRAM, HRM, EVIE, A.X.I.S. and IFT each have a
registered adapter slot in `integrations.py`. Until a real implementation
is registered, `status()` reports unavailable and `invoke()` raises
`IntegrationUnavailable`. Any future integration must be benchmarked
against the conventional alternative before improvement claims are made.
