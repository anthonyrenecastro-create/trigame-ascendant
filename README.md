# TriGame Ascendant

Adaptive graphics, physics and simulation engine — Axiom Zeta Innovations.

An original, modular engine with a shared mathematical/simulation core and
five interchangeable rendering modes over one scene representation:
traditional 2D, raycast 2.5D, isometric/orthographic, full polygonal 3D,
and cinematic stylized (Ascendant cel) rendering. Artistic direction:
monumental architecture, restrained illumination, elaborate silhouettes,
geometric symbolism — inspired by sophisticated Japanese RPG aesthetics,
with no copied assets, characters or environments.

**Status: v0.3.0 released (Professional Polishing and Production Readiness).**
Wave 2 (advanced texture/material system) adds real PNG/JPEG/WebP
texture upload and decoding, hybrid PBR+cel materials (albedo/normal/
roughness/metallic/AO/emissive/opacity/height maps, tangent-space
normals, parallax, alpha modes), atlases and procedural texture arrays,
24 original material presets, 24 procedural texture generators with PNG
export, a Studio material workspace with live preview, texture memory
budgets/refcounting/LRU eviction/context-loss recovery, WorldKit
material packages, glTF/GLB material textures, and the Ascendant
Material Laboratory (`web/material-lab.html`); the Sanctum is textured
(22/24 materials). Wave 1 was the cinematic graphical refinement.
Neither wave is pushed or deployed; version not bumped.
Wave 4 adds Ascendant WorldKit (`web/engine/worldkit.js` + 8 bundled
content packages in `packages/`: character, spacecraft, building, planet,
faction, civilization, mission/dialogue, material — validated manifests
with dependency resolution and unsafe-script rejection, OBJ and minimal
static glTF/GLB import, PNG/JPEG/WAV header inspection, Studio import and
bundled-package picker; Python validator parity in
`trigame_ascendant/worldkit.py`), a modular gameplay framework
(`web/engine/gameplay.js`: progression, inventory/equipment, status
effects, LOS combat/projectiles, squad orders, dialogue, quests, factions,
gather→deliver, economy, construction/population, crafting, doors,
versioned save/load — each system independently disable-able), and the
Sanctum vertical slice in the runtime: speak with the Warden, gather
crystal, construct at the settlement, defeat hostile sentinels, then board
the spacecraft into 6DOF — first/third-person, isometric squad orders,
developer-mode overlay (V), save/load. glTF is static-mesh only
(skinning/animation is a later wave); WAV is header-validated (audio
playback not yet wired); see the capability matrix for exact limits.
Wave 3 added Ascendant Studio editor + character/agent tools.
Wave 3 adds Ascendant Studio (`web/studio.html`): a functional editor over
the same WebGL2 renderer and persistent Sanctum world — ray-picking
selection (exact ray-triangle), hierarchy with search/visibility, inspector
(transform/material cel editing with copy-on-write), translate/rotate/scale
drag tools with grid snapping and axis constraints, duplicate/delete,
procedural prefab + imported-JSON asset browser, undo/redo command stack,
play/pause/stop (pre-play snapshot restore)/single-step/reset, versioned
project JSON save/open with validation, scene export, developer console,
performance monitor, lighting/sky/fog controls, nav/collision/trigger
overlays, animation preview (gait clip scrub + speed), agent behaviour
panel (FSM state, speed, A* retarget), and trigger/objective/faction/
resource definition panels — triggers genuinely evaluate in play mode
(agent entering a zone completes its objective). Planned features
(terrain sculpting, glTF import, playable-build export, live shader
recompilation) are disabled and labelled, not faked; the shader viewer is
read-only with live uniform editing. Editor core logic is DOM-free in
`web/engine/studio-core.js` and Node-tested.
Wave 1 repaired repository completeness (12 Python modules, 47 tests).
Wave 2 adds the WebGL2 runtime in `web/`: raw WebGL2 with **zero
dependencies** (no CDN, no install — a clean clone runs offline; Three.js
was deliberately not used for that reason, and WebGPU remains a possible
future optional backend). It renders one persistent Ascendant Sanctum
world — monumental hall, energy core + rings, recursive towers, FBM
terrain, animated biomechanical figures, A*-driven agents, settlement,
operable spacecraft — through orbit, first-person, isometric,
spacecraft-6DOF, cinematic, and raycast-2.5D perspectives that never
reset world state. Cel shading (quantized bands, rim, stylized specular,
gradient shadows, animated emission, procedural patterns), inverted-hull
silhouette outlines, one directional shadow map, instancing, frustum
culling, and a bloom + filmic-tonemap post pass are implemented; every
UI control is wired. The Python CPU renderer remains the mathematical
reference backend. The five supplied foundation originals are preserved
unmodified in `foundations/` and audited in
[docs/FOUNDATION_AUDIT.md](docs/FOUNDATION_AUDIT.md) /
[docs/MIGRATION_REPORT.md](docs/MIGRATION_REPORT.md). The honest state of
every specified capability is in
[docs/CAPABILITY_MATRIX.md](docs/CAPABILITY_MATRIX.md); measured performance
(including targets not yet verified on GPU hardware) is in
[docs/BENCHMARKS.md](docs/BENCHMARKS.md). Screenshots of the actual
rendered output are in `docs/screenshots/`.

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

# Test suite (53 tests)
python3 -m unittest discover -s tests -v
```

Browser runtime (accelerated WebGL2 backend, Wave 2):

```sh
# Serve the repo root, then open http://127.0.0.1:8000/web/
python3 -m http.server 8000
```

ES modules require http(s) in most browsers, so opening `web/index.html`
via `file://` may be blocked by module CORS rules — use the local server
above. The editor is at http://127.0.0.1:8000/web/studio.html (linked
from the runtime title bar). No network access is needed after that: there are no CDN or
package dependencies. Keys **1–6** switch perspective; the HUD reports
fps, frame ms, draw calls, triangles, and frustum-culled entities.
Quality profiles (Low/Balanced/High/Cinematic), outlines, shadow map,
bloom, and adaptive resolution are real toggles in the control panel.

```sh
# JavaScript engine + Studio + WorldKit + gameplay tests (134 tests, no deps)
node --test 'web/tests/*.test.mjs'
```

Windows: the same commands with `py -3` instead of `python3`.

Clean-clone verification (both suites + bundled package validation):

```sh
python3 scripts/check.py
```

Vertical slice keys: **1–7** perspectives, **E** interact/board/exit,
**F** fire, **B** construct at the settlement, **H** tonic, **V**
developer mode; isometric click orders the squad (Shift+click = attack).
Save/Load buttons persist the game state in the browser.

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
| `web/index.html` + `web/engine/*.js` | WebGL2 accelerated runtime: math, nav (A*/LOS/DDA), procedural geometry, scene graph + ECS-lite, cel renderer (shadow map, instancing, culling, bloom/filmic post), Sanctum world, unified perspectives |
| `web/studio.html` + `web/engine/studio.js` | Ascendant Studio editor UI (viewport, hierarchy, inspector, material/environment/gameplay panels, console, animation timeline) |
| `web/engine/studio-core.js` | DOM-free editor core: picking, undo/redo, snapping, project serialization/validation, prefabs, triggers, gait posing |
| `web/engine/worldkit.js` + `packages/` | WorldKit content packages: validation, dependency resolution, script rejection, OBJ/glTF/GLB static import, PNG/JPEG/WAV inspection, prefab instantiation |
| `web/engine/gameplay.js` | Modular gameplay systems: progression, inventory, combat, squad, dialogue, quests, factions, economy, construction, crafting, doors, save/load |
| `web/engine/slice.js` | Sanctum vertical slice quest chain + HUD glue over gameplay.js |
| `trigame_ascendant/worldkit.py` | Python WorldKit validator parity (shared manifest schema) |
| `web/tests/*.test.mjs` | Node tests: math/quaternion, iso round-trip, A* no-path, LOS, DDA quadrants, determinism, winding, world sim, Studio core, WorldKit, gameplay |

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
