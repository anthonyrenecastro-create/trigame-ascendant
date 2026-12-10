# Capability Matrix — v0.2.0 Wave 4 (2026-12-10)

Legend: **Done** = implemented and tested · **Partial** = implemented
subset, limits stated · **Interface** = documented slot, no implementation
claimed · **Not yet** = specified, not started.

## Foundations (spec §2)

| Capability | State |
|---|---|
| Audit the five supplied foundations | **Done (Wave 1)** — static audit, docs/FOUNDATION_AUDIT.md; 48 tactical-demo approaches classified (0 implemented as named) |
| Preserve originals unmodified | **Done** — `foundations/` byte-identical, sha256-verified; copyrighted names stay in reference originals only |
| TriGame interface backward compatibility | Cannot establish — original TriGame interfaces were not supplied; foundations are standalone demos |
| Pygame compatibility | Not claimed; not a dependency. Test suite exists (47 tests) |

## Unified core (spec §3)

| Capability | State |
|---|---|
| Vec2/3/4, matrices, transform hierarchies, quaternions | Done |
| Spatial hashing | Done |
| Bounding volume hierarchy | Not yet (AABB + spatial hash only) |
| Frustum intersection | Done — CPU near-plane clipping + backface culling; WebGL2 Gribb–Hartmann frustum-plane culling with drawn/culled counts in HUD |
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
| 2D / raycast 2.5D / isometric / polygonal 3D / cinematic modes | Done — CPU reference renders + WebGL2 unified perspectives (orbit/FP/isometric-ortho/6DOF/cinematic/raycast diagnostic) over one persistent world, screenshots in docs/screenshots/ |
| Vertex transform, triangle rasterization, perspective-correct interpolation | Done |
| Near-plane clipping, depth buffering, backface culling | Done |
| Frustum/occlusion culling | Partial (backface + near clip only) |
| Texture sampling | Partial — procedural checker markings via UV; no image textures |
| Mesh instancing, material batching | Done (WebGL2) — instanced drawing grouped by geometry+material (pillars, trees, figure/agent parts, spires); CPU backend still per-node |
| Dynamic lighting | Partial — one directional light, per-pixel cel in both backends; no point/spot lights yet |
| Transparent surfaces, emissive materials | Done |
| Shadow mapping | Done (WebGL2) — one directional shadow map, 512–2048 by profile, 3×3 PCF, real UI toggle; CPU backend none |
| Fog / atmospheric attenuation | Done (exp2) |
| HDR tone mapping | Partial — WebGL2 renders to RGBA16F when EXT_color_buffer_float is available (RGBA8 fallback), ACES-approx filmic composite + vignette + grade; CPU filmic shoulder |
| Bloom, anti-aliasing (SSAA), render-to-texture | Done — WebGL2 RTT scene target, threshold + separable-blur bloom (quarter res), real toggle; canvas MSAA + adaptive resolution; CPU bloom + SSAA |
| Cel: quantized diffuse, shadow bands, outlines, rim, emissive pulse, specular, gradient/checker markings, color grading | Done — WebGL2 fragment shader (band-edge gradient, gradient shadow tint, checker+stripe patterns, animated emission); outlines are **inverted hull** in WebGL2, depth-discontinuity on CPU |
| CPU software backend | Done (NumPy-vectorized + pure-Python fallback, parity-tested) |
| Accelerated backend | **Done (Wave 2)** — raw WebGL2, zero dependencies/CDN (offline clean clone); Three.js deliberately not used; WebGPU future optional only. Depth, perspective+ortho cameras, instancing, frustum culling, transparent+emissive, fog. GPU FPS **not yet measured** (headless SwiftShader only, see Optimization) |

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
| Adaptive resolution/quality controller | Done — Python controller + browser Low/Balanced/High/Cinematic profiles (render scale, DPR cap, shadow size, bloom) and frame-time adaptive resolution toggle |
| Object pooling, vectorized ops (NumPy), bounded memory | Done |
| Profiling | Partial — benchmark CLI + browser HUD (fps, frame ms, draw calls, triangles, drawn/culled/instanced, render size); no GPU timer queries yet |
| Texture atlases, instancing, mesh simplification, deferred loading | Instancing done (WebGL2); atlases/simplification/streaming not yet — procedural UV patterns instead of image textures |
| 30 FPS @720p CPU / 60 FPS @1080p accelerated | **Not met on CPU** (Wave 1: ~0.7–0.8 FPS at 640×360). **Accelerated targets not verified**: headless verification used SwiftShader software GL on this VM — median frame ~300 ms (Low, 832×520), ~450 ms (Balanced, 1088×680), ~580 ms (High, 1280×800), ~20k triangles / ~240 draw calls. That is a software rasterizer on shared CPU, not GPU evidence either way; measure on real hardware before claiming |

## Integrations (spec §12)

All seven (BRMO Flash/Secure, pVRAM, HRM, EVIE, A.X.I.S., IFT):
**Interface only**, disabled, fail loudly. No fabricated implementations.

## Studio & Sanctum (spec §13–14)

| Capability | State |
|---|---|
| Ascendant Studio visual editor | **Done — functional slice (Wave 3)** — `web/studio.html` over the Wave 2 renderer/world: orbit viewport, exact ray-triangle click picking + highlight/axes, hierarchy (search, visibility), inspector (name/transform/flags), material cel editor (copy-on-write), translate/rotate/scale drag + numeric, grid snapping + axis keys, duplicate/delete, 14 procedural prefabs + imported-JSON assets, undo/redo, play/pause/stop(snapshot restore)/step/reset/new, project save/open (schema v1, validated) + scene export, console (help/list/select/spawn/…), perf monitor, lighting/sky/fog + quality, grid/nav/collision/trigger overlays, animation preview, agent panel, trigger/objective/faction/resource panels. **Disabled+labelled, not faked:** terrain sculpting, glTF import, playable-build export; shader viewer read-only (uniforms live, recompilation not implemented). No drag-drop placement (click-to-spawn at focus), no multi-select, transform drag is ground-plane/axis-constrained (no gizmo handles) |
| Character/agent tooling (Wave 3) | Done (editor slice) — gait clip timeline scrub + preview + per-figure gait speed (used in play), agent FSM state/target/path readout, speed edit, A* retarget with fail-clean refusal; trigger zones evaluated in play (zone entry completes objective, verified headless) |
| Ascendant Sanctum demo | **Done — vertical slice (Wave 4)** — one persistent world, quest chain: Warden dialogue → crystal gathering (drone gather→deposit) → Habitat Pod construction → hostile sentinel encounter (LOS projectiles) → board spacecraft into 6DOF and exit when landed; first/third-person, isometric squad orders (click move / Shift+click attack, fail-clean), animated door with consistent movement/LOS solidity, HUD (quest/objectives, health/shield/energy, resources, inventory), developer mode (nav grid + collision volumes + entity stats), save/load. Interior is the hall/door approach, not a separate interior level; ship weapons not implemented |

## Compatibility, testing (spec §15–16)

| Capability | State |
|---|---|
| OBJ, PNG, JSON scenes | Done — Python + JS OBJ (quads, vt/vn, negative indices); PNG write (Python) + header inspection (JS) |
| glTF/GLB, JPEG, WAV | **Partial (Wave 4)** — minimal static-mesh glTF/GLB parser (accessors/bufferViews, data-URI + BIN chunk, PBR base/emissive → cel material; no skinning/animation/textures/morphs/sparse/compression), Studio import spawns meshes; JPEG/WAV/PNG header inspection (dimensions/duration) tested with generated fixtures; texture upload + audio playback **not yet** |
| Python SDK API | Done (`trigame_ascendant` package) |
| Browser runtime | **Done (Wave 2)** — `web/index.html` + ES modules in `web/engine/`; serve repo root over http (ES-module CORS blocks file:// in most browsers); no dependencies |
| Windows/Linux install docs | Done (README; stdlib-only core) |
| Automated tests | Done — 53 Python tests + 134 Node tests (`node --test 'web/tests/*.test.mjs'`): Wave 2 engine suite + Studio core (undo/redo, picking incl. torus-hole, snapping, project round-trip/validation, hierarchy, prefabs, gait, triggers, console parsing) |
| Benchmark suite | Partial — frame-time/triangle benchmark CLI with recorded results; no GPU/memory/throughput suite yet |

## WorldKit & gameplay (spec §9–§10, Wave 4)

| Capability | State |
|---|---|
| WorldKit packages | **Done (slice)** — `web/engine/worldkit.js`, 8 bundled packages (character, spacecraft, building, planet, faction, civilization, mission/dialogue, material) with id/version/dependencies/metadata/geometry+material/behavior/gameplay/licensing+provenance; validator, dependency resolution (missing/cycle/duplicate detection), unsafe-script rejection (never evals), prefab instantiation into world, Studio file import + bundled picker; Python validator parity (`trigame_ascendant/worldkit.py`, shared schema) |
| Gameplay framework | **Done (slice)** — `web/engine/gameplay.js`, DOM-free, each system independently disable-able: progression/XP/skill points, inventory+equipment+consumables, health/shield/energy/status effects, real-time combat (projectiles, LOS obstruction, shield-before-health), squad orders (fail-clean), dialogue trees (conditions/effects), quest state machine + rewards, faction relations, gather→deliver (deposit reachable + credited, blocked when unreachable), economy/trading (atomic), construction + population cap + training, crafting (atomic), doors (locked/opening/open, one solidity definition), versioned save/load (storage adapter + JSON round-trip). Turn-based combat, skill-tree UI, party management beyond squad orders: not yet |
| Axiom Ascendant compatibility (§11) | Interface-level only — engine/game separation kept, WorldKit packages are the content pathway; the Axiom Ascendant application itself was not supplied, so no integration with it is claimed |
| Axiom Zeta integrations (§12) | Interface only, disabled (unchanged) |

## Phase status (spec §17)

- v0.2 Wave 4 (priorities 8–12: WorldKit, gameplay framework, Sanctum
  vertical slice, optimization/benchmark honesty, packaging): **done** —
  version 0.2.0, CHANGELOG.md, `scripts/check.py` clean-clone verification,
  slice screenshots (dialogue/door/squad/settlement/combat/ship) in
  docs/screenshots/, headless SwiftShader frame times recorded in
  BENCHMARKS.md (not GPU evidence; targets unverified).
- v0.2 Wave 1 (repository completeness + foundation audit): **done**.
- v0.2 Wave 3 (priorities 6–7: Ascendant Studio + character/agent
  integration): **done** — functional editor slice above, 94 Node tests,
  Studio screenshots (default/selected/play, objective-complete banner)
  in docs/screenshots/, CDP-verified click-select, inspector edit +
  undo/redo, console spawn, play-mode trigger→objective, stop-restore.
  Headless verification used a mechanically inlined single-file bundle of
  the same modules because this VM's Chromium blocks localhost/file
  module loads (local-network access checks); the shipped entry point is
  `web/studio.html` served over http. SwiftShader frame times (~200 ms
  at Low) are software-rasterizer numbers, not GPU evidence.
- v0.2 Wave 2 (priorities 3–5: accelerated rendering + shared scene,
  consolidated math/physics/navigation in JS, cinematic cel): **done** —
  WebGL2 runtime, unified perspectives over one persistent Sanctum world,
  shadow map, instancing, frustum culling, bloom/filmic post, quality
  profiles + adaptive resolution, 74 Node tests, screenshots verified
  visually (docs/screenshots/). Studio/WorldKit/gameplay tools remain
  later waves; GPU performance unmeasured.
- Phase 2 (math, scene graph, entities, rendering abstraction): **done**
  for the CPU/WebGL scope above.
- Phase 3 (true 3D, materials, cel): **done** at reference-backend scope;
  shadow mapping/textures/instancing remain.
- Phases 4–8: **partially seeded** (procedural, physics, agents exist as
  tested modules); Studio, full Sanctum cameras, optimization to target
  frame rates, and packaging remain.
