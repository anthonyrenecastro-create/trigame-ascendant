# Migration Report — TriGame Ascendant v0.2 (Waves 1–3, 2026-12-10)

Wave 1 scope: repair repository completeness (the 12 missing Python
modules), audit + preserve the five foundations, and migrate the
foundation capabilities that belong in the shared core now. Everything
else is marked **planned** — not done, not claimed. Foundation originals
stay byte-identical in `foundations/` (see FOUNDATION_AUDIT.md for
hashes). No copyrighted names/assets were carried into product code.

## Migrated in Wave 1

| Source file | Original system | Destination module | Modifications vs original | Verification |
|---|---|---|---|---|
| Terminal Decent 6DOF | Quaternion orientation, 6DOF thrust/roll, linear/angular momentum | `physics.SixDofBody`, `mathcore.Quaternion` | dt-scaled integration (original drag was per-frame); body-frame thrust, world torque, exp damping; no Three.js dependency | `test_spring_and_six_dof` (thrust moves -Z, torque yaws); `test_quaternion_rotation_and_slerp` |
| Terminal Decent 6DOF | Perlin/FBM procedural terrain | `rng.value_noise_2d/fbm_2d`, `procedural.terrain` | Seeded SplitMix64 value noise (deterministic, platform-stable) instead of unseeded/per-file noise; heightfield mesh with computed normals | `test_noise_deterministic_and_bounded`, `test_terrain_deterministic` |
| Terminal Decent 6DOF | Particles, adaptive difficulty concept | `physics.ParticleSystem` (hard capacity), existing `adaptive.AdaptiveController` | Bounded pool with refusal at capacity (originals leak/unbounded); difficulty scaling stays frame-budget quality control, never simulation correctness | `test_particle_capacity_bounded`, `test_adaptive_controller_scales_down_under_load` |
| Strategic isometric demo | A* pathfinding | `agents.astar` | **Contract fixed**: no path => `[]`, never straight-line through obstacles; integer cell coordinates (no fractional-start goal-match failure); optional diagonals with no corner cutting; heap open list (not O(n^2) scan) | `test_astar_finds_and_blocks` + `tests/test_foundation_fixes.py::TestAstarFailsCleanly` (enclosed goal, separating wall, blocked start/goal, path never crosses walls, no corner cutting) |
| Strategic isometric demo | Isometric projection | `renderer.iso_project`, `draw_iso_box` | Consistent 2:1 tile projection shared with the 2D framebuffer; painter-ordered boxes | `test_isometric_projection`; demo `sanctum_isometric.png` |
| Strategic isometric demo | Unit movement along path | `agents.Agent` | Waypoint following with arrival state; separation steering (original had stacking, no separation) | `test_agent_follows_path`, Sanctum determinism test |
| Raycaster demo | DDA raycasting | `renderer.cast_ray`, `render_raycast` | **Quadrant bug fixed**: sign-aware initial side distances, correct in all 4 quadrants; perpendicular-distance correction; wall scale in cell units (not pixels); fresh framebuffer per frame (no ghosting) | `test_raycast_dda` + `TestDdaAllQuadrants` (cardinal + diagonal distances) |
| Raycaster demo | Enemy state machines | `agents.StateMachine` | Real enter/update/exit transitions with hysteresis-capable timing (originals recomputed state per frame / patrol timer bugs) | `test_state_machine_and_formations` |
| Tactical squad demo | Line of sight | `agents.line_of_sight` | **Replaced**: exact grid DDA traversal over every crossed cell; environment obstructs (original sampled other units only, 21 samples, tunnelling gaps, endpoints sampled) | `TestLineOfSightObstruction` (wall blocks, corner crossing blocked, target in wall not visible) |
| Tactical squad demo | Seeded RNG | `rng.Rng` (SplitMix64) | Seedable instances/substreams instead of one global hard-coded stream; reproducible across runs/platforms | `test_rng_reproducible` |
| Tactical squad demo | Squad formations (absent in original: singleton selection, no formations) | `agents.formation_offsets` (wedge/line/column/ring) | Implemented fresh in core; not claimed as extracted | `test_state_machine_and_formations` |
| Procedural-limb FPS demo | Trigonometric procedural limb animation | `animation.procedural_gait` + `Bone` FK + `two_bone_ik` + clips/blending | Generalized from single-segment billboard limbs to skeletal hierarchy, analytic IK with reach clamping, quaternion pose blending; gait phase drives foot targets | `test_skeleton_fk_and_ik`, `test_clip_blend_and_gait`; Sanctum figures animate in demo render |
| All five | Duplicated math (vectors/rotation/projection per file) | `mathcore` (Vec2/3/4, Mat4, Quaternion, Ray, AABB, SpatialHash) | One convention: right-handed, +Y up, camera -Z, column vectors, OpenGL clip space | `TestMath` (6 tests) |
| All five | Ad-hoc entity arrays / global state | `ecs.World`, `EventBus`, `FixedStepper`, `ObjectPool` | Component storage by type, fixed-step spiral guard, bounded pooling | `TestEcs` (3 tests) |

## Implemented fresh in Wave 1 (spec from tests/docs, no foundation source)

The shipped archive's tests, `__main__`, README and docs were the spec for:
`scene` (scene graph + cel material), `renderer` (CPU rasterizer with
near-plane clipping, backface culling, perspective-correct interpolation,
cel shading, fog, outlines, bloom, vignette, SSAA; NumPy + pure-Python
paths, parity-tested), `procedural` (box/sphere/torus/cylinder/octahedron,
recursive towers, SDFs), `physics` (rigid spheres with momentum-conserving
impulse collision, springs), `assets` (PNG/PPM, OBJ, JSON scene round-trip),
`integrations` (BRMO/pVRAM/HRM/EVIE/A.X.I.S./IFT adapter slots, disabled,
fail loudly), `sanctum` (demo scene + deterministic simulation).

## Migrated in Wave 2 (browser runtime, priorities 3–5)

Raw WebGL2, zero dependencies — the 6DOF foundation's Three.js/CDN and
satellite-tile pattern was deliberately **not** carried over, so a clean
clone runs offline. WebGPU is noted as a future optional backend only.

| Source file | Original system | Destination module | Modifications vs original | Verification |
|---|---|---|---|---|
| Terminal Decent 6DOF | Quaternion orientation, 6DOF thrust/roll, momentum | `web/engine/main.js` ship controller + `math.js` quaternions | dt-scaled integration, body-frame angular velocity with exp damping (original drag was per-frame); energy-gated thrust, shield/hull ground-impact model | Node quat tests; spacecraft screenshot + HUD |
| Terminal Decent 6DOF | Radar + targeting | `main.js` ship HUD | **Bugs fixed**: forward plots up (original down), bracket uses correct -Z-forward projection (original mirrored) | spacecraft.png (radar, target bracket, bars) |
| Terminal Decent 6DOF | Perlin/FBM terrain, particles | `geometry.terrain`, `world.js` particle pool | Seeded value-noise FBM (deterministic), flattened Sanctum basin; hard-capacity recycled particles | Node determinism tests; screenshots |
| Strategic isometric demo | Isometric projection + screen↔world | `math.isoProject/isoUnproject`, iso ortho camera (45°/30° = exact 2:1) | Correct inverse (original had half-tile picking bias, no camera); pointer ground readout via ray-plane | Node iso round-trip tests; isometric.png |
| Strategic isometric demo | A* + unit movement | `nav.astar`, `world.js` agents | Fail-clean contract (no path => []), heap open list, agents re-route only to reachable goals | Node A* tests incl. enclosed goal; world-sim test (agents never in wall cells) |
| Raycaster demo | DDA raycasting | `nav.castRayDDA`, raycast diagnostic mode | **Quadrant bug fixed** (sign-aware side distances), perpendicular correction, panel-seam shading, minimap | Node DDA tests all quadrants; raycast.png |
| Tactical squad demo | Line of sight, seeded RNG | `nav.lineOfSight`, `math.createRng` | Exact grid DDA over crossed cells (original sampled units only); seedable RNG instances | Node LOS + determinism tests |
| Procedural-limb FPS demo | Trigonometric limb animation | `world.js` figure FK chains | Shoulder/elbow/hip/knee pivot hierarchy with gait swing, flex, bob, head sway (original single-segment billboards) | first-person.png; world-sim test |
| All five | Duplicated math / entity arrays | `math.js`, `scene.js` (scene graph + ECS-lite, stable IDs) | One convention shared with Python core; one persistent World for every perspective | 74 Node tests |
| v0.2 spec §4–5 (fresh) | Accelerated cel pipeline | `renderer.js` | WebGL2: shadow map (PCF), instancing, frustum culling, inverted-hull outlines, transparent/emissive, fog, RTT bloom + filmic composite, quality profiles + adaptive resolution | Screenshots per mode (docs/screenshots/); HUD stats; headless SwiftShader frame times in CAPABILITY_MATRIX (not GPU evidence) |

## Implemented in Wave 3 (Ascendant Studio, priorities 6–7)

No new foundation extraction; Studio consolidates Wave 1–2 systems into
an editor. `web/studio.html` + `web/engine/studio.js` (UI) over
`web/engine/studio-core.js` (DOM-free, Node-tested) and the existing
renderer/world — no second engine, no dependencies.

| Capability | Implementation | Verification |
|---|---|---|
| Viewport + picking | Orbit camera; ray from NDC, AABB broadphase + exact ray-triangle (ray through torus hole selects core, not ring); terrain/transparent field shell unpickable; highlight AABB + axis bars | Node picking tests; CDP click-select at viewport centre selected `core` |
| Hierarchy/inspector/material | Search (ancestors kept), visibility toggles, name/transform (euler yaw/pitch/roll)/flags numeric edit, cel material editor with copy-on-write for shared materials | Node hierarchy tests; CDP inspector edit + undo/redo exact values |
| Transform tools | Move (ground-plane drag, X/Y/Z axis constraint, grid snap), Rotate (yaw drag), Scale (uniform drag, snap), numeric fields, duplicate/delete/frame | Node snapping/history tests; CDP edit/undo/redo |
| Assets | 14 procedural prefabs (primitives, tower, tree, figure with FK joints, landing pad, crystal, pylon, dwelling) + imported JSON entity assets (validated, stored in project, respawnable) | Node: every prefab spawns serializable subtree |
| Project IO | Schema `trigame-ascendant-project` v1; save download, open with validation error reporting, scene JSON export, new blank scene; geometry kinds identified by signature so the full Sanctum round-trips | Node round-trip (entity count/names/material/figure) + validation error cases |
| Runtime controls | Play (snapshot), pause/resume, stop (restore snapshot), single-step 1/60, reset; undo/redo command stack (100) | CDP play→900 steps→objective complete→stop restores 281 entities |
| Character/agent | Gait clip scrub/preview, per-figure gait speed honoured by `updateSanctum`; agent FSM state (`seek`/`arrived`), target cell, path length, speed edit, A* retarget (fail-clean) | Node gait/trigger/agent-component tests; CDP agent states all `seek`, objective fired by agent-3 |
| Gameplay definitions | Trigger zones (watch agent/figure/ship/any, radius, once, enable/disable) evaluated each play frame → objective complete + banner; objectives/factions/resources CRUD stored in project JSON | Node trigger evaluation tests; CDP objective completion |
| Console/perf/overlays | help/list/select/spawn/duplicate/delete/focus/play/pause/stop/step/undo/redo/save/stats/clear; fps/ms/draws/tris/entities; grid, nav grid + A* paths, collision AABBs, trigger zones as real geometry | CDP console `spawn crystal` (+4 entities, undo removes) |
| Disabled + labelled | Terrain sculpting, glTF/GLB import, playable-build export (planned); shader viewer read-only (actual cel fragment source, uniforms editable live) | Visual inspection of screenshots |

Bugs found by CDP verification and fixed: inspector axis-field undo
read/write asymmetry; Sanctum agents lost on editor rebind because
`components.agent` was boolean `true` (now `{speed, state}`); history
capture now also happens on first input so edits are undoable even if
focus events are missed. Editor deletions of core/rings/figures are
null-guarded in `updateSanctum` (play mode cannot crash).

## Planned for later waves (NOT done in Wave 3)

| Item | Source / spec | Planned destination | Notes |
|---|---|---|---|
| Spacecraft weapons (targeting lead, homing projectiles) | Terminal Decent | gameplay modules | Energy/shield/hull + radar + target bracket done in Wave 2 (projection bugs fixed); weapons not yet. |
| Strategic economy (gather/deposit loop, production, factions) | Strategic demo | gameplay/strategy modules | Deposit state machine must be redesigned (original unreachable); per-faction pools; reachability-checked resource assignment. |
| Tactical squad control, cover, equipment, progression | Tactical demo | gameplay modules | 48 declared approaches: implement only where technically justified, as testable modules; flags alone never count. |
| Doors/interactives/inventory, FP controller | Raycaster + limb demos | gameplay modules | One consistent definition of "solid" for movement/LOS/projectiles. |
| WorldKit packages, full gameplay framework | v0.2 §9–§10 | later waves | Studio (Wave 3) covers §8 slice + trigger/objective/faction/resource definitions; package import beyond JSON entity assets, economy/combat systems remain later. No decorative controls; every control wired or explicitly disabled/labelled. |
| glTF/GLB, JPEG, WAV | v0.2 §9 | `assets` | OBJ/PNG/PPM/JSON only today. |

## Verification summary (Wave 3)

- `node --test 'web/tests/*.test.mjs'` — 94 tests, all passing
  (74 Wave 2 + 20 Studio core).
- `python3 -m unittest discover -s tests` — 47 tests, still passing.
- Headless Chromium (SwiftShader) via CDP: screenshots
  `docs/screenshots/studio-default.png`, `studio-selected.png`,
  `studio-play.png`, visually inspected; simulated click-select,
  inspector edit/undo/redo, console spawn + undo, play-mode
  trigger→objective completion, stop-restore — all asserted from page
  state, zero page errors. This VM's Chromium blocks localhost and
  file-module loads (local-network access checks), so verification ran
  a mechanically inlined single-file bundle of the identical modules;
  shipped entry is `web/studio.html` over http. Headless frame time
  ~200–280 ms (Low profile, SwiftShader software GL) — not GPU evidence.
- `foundations/` sha256 unchanged; no foundation game names in Wave 3 files.

## Verification summary (Wave 2)

- `node --test 'web/tests/*.test.mjs'` — 74 tests, all passing.
- `python3 -m unittest discover -s tests` — 47 tests, still passing.
- Headless Chromium (SwiftShader software GL) screenshots of orbit,
  isometric, spacecraft, first-person, cinematic, and raycast modes in
  `docs/screenshots/`, visually inspected. Headless frame times
  (~300–580 ms by profile) are software-rasterizer numbers on this VM —
  **not** GPU performance evidence; 30/60 FPS targets remain unverified.
- `foundations/` sha256 unchanged; no foundation game names in `web/`.

## Verification summary (Wave 1)

- `python3 -m unittest discover -s tests -v` — 47 tests (36 shipped,
  unmodified, + 11 foundation-fix regressions), all passing.
- `python3 -m trigame_ascendant info` — adapters report unavailable.
- `python3 -m trigame_ascendant demo --out <dir>` — 4 PNGs at 640x360.
- `python3 -m trigame_ascendant benchmark --frames 3` — actual numbers in
  CAPABILITY_MATRIX.md; CPU target not met and not claimed.
