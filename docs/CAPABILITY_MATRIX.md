# Capability Matrix — v0.3 Wave 4, unreleased/local (2026-12-10)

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
| Texture sampling | **Done (v0.3 Wave 2)** — real PNG/JPEG/WebP upload + native decode (`createImageBitmap`/`Image` → `texImage2D`), async loading with placeholders, drag-and-drop import, sRGB/linear colour space, filtering (nearest→trilinear), mipmaps, anisotropy where available, repeat/mirrored/clamp wrapping, UV repeat/offset/rotation, texture atlases (shelf packing + region mapping + edge extrusion), procedural texture arrays (`sampler2DArray`), graceful invalid-asset rejection. Image-backed array layers are **not** supported (procedural layers only; error surfaced, placeholder shown) |
| Mesh instancing, material batching | Done (WebGL2) — instanced drawing grouped by geometry+material (pillars, trees, figure/agent parts, spires); CPU backend still per-node |
| Dynamic lighting | Partial — WebGL2: directional key + hemisphere ambient + cool fill + two finite-radius point lights, per-pixel cel; no spot lights or shadow-casting point lights; CPU backend directional only |
| Transparent surfaces, emissive materials | Done — opaque / transparent / alpha-masked / double-sided materials, emissive maps with animated pulse |
| Shadow mapping | Done (WebGL2) — one directional shadow map, 512–2048 by profile, texel-snapped shadow camera (no edge crawl), normal-offset bias, 12-tap Poisson PCF, real UI toggle; CPU backend none |
| Fog / atmospheric attenuation | Done — height fog with sun inscattering (WebGL2), exp2 (CPU); procedural sky (gradient, sun disc, moon, stars, nebula, aurora, horizon haze) |
| HDR tone mapping | Partial — WebGL2 renders to RGBA16F when EXT_color_buffer_float is available (RGBA8 fallback), ACES-approx filmic composite + vignette + grade; CPU filmic shoulder |
| Bloom, anti-aliasing, render-to-texture | Done — WebGL2 multisampled scene target (2x/4x by profile, blit-resolved; fallback where unsupported) + two-scale soft-knee bloom + adaptive resolution; CPU bloom + SSAA. Note: pre-Wave-1 canvas MSAA did not anti-alias the offscreen scene |
| Cel: quantized diffuse, shadow bands, outlines, rim, emissive pulse, specular, gradient/checker markings, color grading | Done — WebGL2: wrap-lit banded diffuse, gradient shadow tint (adjustable shadow colour/strength), screen-space inverted-hull outlines (near-constant pixel width, distance taper), GGX-shaped cel specular, analytic sky-gradient environment reflection (roughness/metalness/fresnel; not cubemap/SSR), patterned animated emission, split-tone grade + grain/dither; depth-discontinuity outlines on CPU. **Wave 2 hybrid PBR+cel:** albedo/normal/roughness/metalness/AO/emissive/opacity/height maps in the unified cel shader, tangent-space normal mapping (computed tangents), optional parallax occlusion mapping (≤24 steps), textured surfaces keep bands/outlines/rim/shadows/fog/bloom/grade |
| CPU software backend | Done (NumPy-vectorized + pure-Python fallback, parity-tested) |
| Accelerated backend | **Done (Wave 2)** — raw WebGL2, zero dependencies/CDN (offline clean clone); Three.js deliberately not used; WebGPU future optional only. Depth, perspective+ortho cameras, instancing, frustum culling, transparent+emissive, fog. GPU FPS **not yet measured** (headless SwiftShader only, see Optimization) |

## Procedural graphics (spec §6)

| Capability | State |
|---|---|
| Parametric primitives (sphere/torus/cylinder/prism), recursive geometry | Done |
| Noise, FBM terrain | Done (deterministic, tested) |
| Signed distance fields | Partial — analytic sphere/box + smooth union; no raymarched renderer |
| Procedural architecture/vegetation, extrusion/revolution, displacement | Partial (v0.3 Wave 1, WebGL2) — lathe columns/dais/obelisks, extruded arches/buttresses/banners, beveled boxes, layered panels, hip roofs, crystal clusters, layered canopies, displaced rocks, mountain ring, detailed recursive towers. Fractals, erosion, splines, subdivision, morph targets, volumetrics: not yet |
| Visual node editor for generators | Not yet (Phase 6 Studio) |
| Deterministic seeds, bounded generation | Done for existing generators |

## Character & animation (spec §7)

| Capability | State |
|---|---|
| Skeletal hierarchy, FK, quaternion interpolation, blending | **Done (v0.3 Wave 3, WebGL2)** — 20-joint articulated hierarchy (pelvis/spine/chest/neck/head, clavicles, arms, hands, legs, feet) in `web/engine/characters.js`; pose blending (slerp + root offset), crossfades; Python reference core also has skeletal/FK/blending |
| Configurable character rigs | **Done (Wave 3)** — serializable rig parameters (style humanoid/robot/warden, height/leg/torso/arm proportions, shoulder/hip width, head scale, bulk, stance, colours, Wave 2 material presets, crest/cape/staff); 6 rig presets (Warden, guard, acolyte, robot, sentinel, wanderer); rig persists in Studio project JSON and re-attaches its controller on load; inspector rig summary + dedicated rig editor UI (Wave 4: presets, proportions, colours, accessories, live rebuild, undo, rig JSON import/export) |
| Procedural characters | **Done (Wave 3)** — original detailed segmented humanoid/robotic entities (pauldrons, chest core, visor/eyes, hair/crest/antenna, fingers/claws, greaves, boots, cape/skirt/staff variants) using Wave 2 cel-character/skin/robotic-armor presets with outlines/rim/gradient shadows; shared geometry/material caches keep instanced batching (~52 groups for the whole Sanctum). Lightweight procedural characters remain the default, no external assets |
| Skinned meshes (GPU vertex skinning) | **Done (Wave 3)** — generated skinned tube-mesh character (JOINTS/WEIGHTS, smooth two-influence blends) + imported glTF skins; WebGL2 `SKINNED` shader variants for cel/outline/shadow-depth passes, up to 64 joint matrices per draw; CPU skinning mirror tested against FK. Skinned draws are singles (unique joint matrices), counted in render stats |
| Locomotion / gait | **Done (Wave 3)** — idle (breathing/sway), walk and run cycles blended by speed with stride-synced phase, turn-in-place overlay from turn rate; state machine with one-shot actions |
| Interaction / combat animation | **Done (Wave 3)** — talk/interact gestures (Warden dialogue + avatar), attack (wind-up/strike/recover), block/guard, hit recoil; wired to the quest slice (player attack, shield-block vs health-hit, hostile sentinel attack/hit, Warden talk during dialogue) |
| Two-bone IK + foot placement | **Done (Wave 3)** — analytic reach-clamped two-bone IK with pole direction and twist-stable bone frames; gait foot targets (stance travel matched to ground speed, swing lift) and idle stance planting, terrain-aware via per-foot ground-height callback; feet verified reachable across presets/speeds in tests |
| glTF skeletal meshes + animation clips | **Done (Wave 3)** — JOINTS_0/WEIGHTS_0 (normalized), skins with inverse bind matrices, TRS animation channels with LINEAR/STEP/CUBICSPLINE sampling, clip blending/crossfades, hierarchy instantiation + playback in Studio import; morph-weight channels, JOINTS_1, cameras and unsupported extensions are warned, never silently discarded. Morph targets themselves: not yet |
| Sanctum / Lab integration | **Done (Wave 3)** — Warden, guards, robot and acolyte on the dais; squad/A* agents are walking robot characters with facing; player avatar + hostile sentinels are characters; Material Laboratory character showcase (walk, combat cycle, Warden talk, GPU-skinned run) |
| Facial animation, morph transformation, ragdoll, retargeting | Not yet (facial = static visor/eyes; no morph targets, ragdoll or cross-rig retargeting in this wave) |
| Real-GPU character performance | **Unverified** — headless SwiftShader only; draw-call/triangle counts are measured, GPU frame times are not |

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
| Adaptive resolution/quality controller | Done — Python controller + browser Low/Balanced/High/Cinematic profiles (render scale, DPR cap, shadow size/radius, MSAA samples, bloom, grain) and frame-time adaptive resolution toggle |
| Object pooling, vectorized ops (NumPy), bounded memory | Done |
| Profiling | Partial — benchmark CLI + browser HUD (fps, frame ms, draw calls, triangles, drawn/culled/instanced, render size); no GPU timer queries yet |
| Texture atlases, instancing, mesh simplification, deferred loading | Instancing + texture atlases/arrays done (WebGL2, Wave 2); texture memory management: configurable budgets, refcounting by visible material set, deduplication, LRU eviction of unreferenced textures, disposal, resolution reduction, quality-tier caps, async preparation, context-loss recovery, estimated GPU memory reporting (decoded RGBA8+mips, never file size). Mesh simplification/streaming not yet |
| 30 FPS @720p CPU / 60 FPS @1080p accelerated | **Not met on CPU** (Wave 1: ~0.7–0.8 FPS at 640×360). **Accelerated targets not verified**: headless verification used SwiftShader software GL on this VM — median frame ~300 ms (Low, 832×520), ~450 ms (Balanced, 1088×680), ~580 ms (High, 1280×800), ~20k triangles / ~240 draw calls. That is a software rasterizer on shared CPU, not GPU evidence either way; measure on real hardware before claiming. v0.3 Wave 1 orbit view (High, 1280×800, SwiftShader): ~59k triangles, ~244 draw calls, 369 drawn / 98 culled entities — scene cost grew with the detailed Sanctum; GPU performance remains unverified |

## Integrations (spec §12)

All seven (BRMO Flash/Secure, pVRAM, HRM, EVIE, A.X.I.S., IFT):
**Interface only**, disabled, fail loudly. No fabricated implementations.

## Studio & Sanctum (spec §13–14)

| Capability | State |
|---|---|
| Ascendant Studio visual editor | **Done — Wave 4 redesign** — graphite workspace (`web/studio.html` + `web/engine/studio-ui.js`): resizable splitters, dockable bottom tabs (Console/Animation/Telemetry/Problems), panel toggles + persisted layout, status bar; hierarchy with collapsible groups, category filter + search, context menus (hierarchy + viewport); asset thumbnails + search for 15 prefabs; visual transform gizmos (translate arrows/centre, rotate rings, scale cubes, hover + handle picking) and gold edge-frame selection highlight; documented shortcuts generated from the handler table; project New/Open/Save/Save As/Recent with dirty indicator; animation timeline (9 character clips + glTF clips, ruler scrub, loop/speed); character rig editor (presets/proportions/colours/accessories, live rebuild, undo); telemetry dock (frame avg/p95, draws, tris, texture GPU estimate, sparkline); Problems dock + toasts for errors; grouped inspector; responsive narrow layout. Wave 2 material workspace integrated unchanged. **Disabled+labelled, not faked:** terrain sculpting, playable-build export; shader viewer read-only. Limits: panels do not free-float/re-dock to arbitrary edges, no multi-select, click-to-spawn (no drag-drop placement) |
| Character/agent tooling | Done — animation timeline with character + glTF clips (scrub/play/loop/speed, ruler), rig editor UI (Wave 4), character/robot prefabs, glTF skin/animation import with live playback, agent FSM state/target/path readout, speed edit, A* retarget with fail-clean refusal; trigger zones evaluated in play |
| Ascendant Sanctum demo | **Done — vertical slice (Wave 4)** — one persistent world, quest chain: Warden dialogue → crystal gathering (drone gather→deposit) → Habitat Pod construction → hostile sentinel encounter (LOS projectiles) → board spacecraft into 6DOF and exit when landed; first/third-person, isometric squad orders (click move / Shift+click attack, fail-clean), animated door with consistent movement/LOS solidity, HUD (quest/objectives, health/shield/energy, resources, inventory), developer mode (nav grid + collision volumes + entity stats), save/load. Interior is the hall/door approach, not a separate interior level; ship weapons not implemented |

## Compatibility, testing (spec §15–16)

| Capability | State |
|---|---|
| OBJ, PNG, JSON scenes | Done — Python + JS OBJ (quads, vt/vn, negative indices); PNG write (Python) + header inspection (JS) |
| glTF/GLB, JPEG, WAV | **Partial** — static-mesh glTF/GLB parser with **full material textures** (base-color, normal+scale, metallic-roughness G/B channels, emissive, occlusion R+strength), samplers (filter/wrap), alpha mode/cutoff, double-sided, `KHR_texture_transform`, emissive-strength/specular extensions; skins (JOINTS_0/WEIGHTS_0 + inverse bind matrices) and animation clips (TRS, LINEAR/STEP/CUBICSPLINE) import and play back with GPU vertex skinning (Wave 3); morph-weight channels, JOINTS_1, cameras, unsupported extensions and TEXCOORD_1 are reported in `warnings`, never silently discarded. PNG/JPEG/WebP decode for real in browser; WAV header inspection only, audio playback not yet |
| Python SDK API | Done (`trigame_ascendant` package) |
| Browser runtime | **Done (Wave 2)** — `web/index.html` + ES modules in `web/engine/`; serve repo root over http (ES-module CORS blocks file:// in most browsers); no dependencies |
| Windows/Linux install docs | Done (README; stdlib-only core) |
| Automated tests | Done — 53 Python tests + 195 Node tests (`node --test 'web/tests/*.test.mjs'`): engine suite + Studio core + Wave 1 rendering tests + 18 Wave 2 texture/material tests + 13 Wave 3 character tests + 12 Wave 4 studio-ui tests (layout, hierarchy, shortcuts, context menu, recents, timeline, gizmo picking, telemetry, rig schema) (rig serialization, FK, pose blending, two-bone IK, foot placement/terrain, animator states/crossfades, segmented build + save/load re-attach, skinned geometry/weights, glTF skin/clip parse + sampling + instantiation, Sanctum/Lab integration). Browser checks: `scripts/browser-material-check.mjs`, `scripts/browser-character-check.mjs`, `scripts/browser-studio-check.mjs` (CDP + SwiftShader; Wave 4 Studio layout/hierarchy/menus/gizmo/rig/timeline/telemetry/responsive with before/after screenshots) |
| Benchmark suite | Partial — frame-time/triangle benchmark CLI + `scripts/benchmark-materials.mjs` (procedural generation, atlas, memory manager, scene build) + browser quality-tier frame times; all browser numbers are SwiftShader software GL, not GPU evidence (docs/BENCHMARKS.md) |

## WorldKit & gameplay (spec §9–§10, Wave 4)

| Capability | State |
|---|---|
| WorldKit packages | **Done (slice)** — `web/engine/worldkit.js`, 8 bundled packages (character, spacecraft, building, planet, faction, civilization, mission/dialogue, material) with id/version/dependencies/metadata/geometry+material/behavior/gameplay/licensing+provenance; validator, dependency resolution (missing/cycle/duplicate detection), unsafe-script rejection (never evals), prefab instantiation into world, Studio file import + bundled picker; Python validator parity (`trigame_ascendant/worldkit.py`, shared schema). **Wave 2:** texture assets, material definitions/dependencies, shader configuration, preset references and versioned material manifests in packages; `exportMaterialPackage`/`importMaterialPackage` exchange complete materials independently of geometry; materials + texture library persist through project save/load |
| Gameplay framework | **Done (slice)** — `web/engine/gameplay.js`, DOM-free, each system independently disable-able: progression/XP/skill points, inventory+equipment+consumables, health/shield/energy/status effects, real-time combat (projectiles, LOS obstruction, shield-before-health), squad orders (fail-clean), dialogue trees (conditions/effects), quest state machine + rewards, faction relations, gather→deliver (deposit reachable + credited, blocked when unreachable), economy/trading (atomic), construction + population cap + training, crafting (atomic), doors (locked/opening/open, one solidity definition), versioned save/load (storage adapter + JSON round-trip). Turn-based combat, skill-tree UI, party management beyond squad orders: not yet |
| Axiom Ascendant compatibility (§11) | Interface-level only — engine/game separation kept, WorldKit packages are the content pathway; the Axiom Ascendant application itself was not supplied, so no integration with it is claimed |
| Axiom Zeta integrations (§12) | Interface only, disabled (unchanged) |

## Phase status (spec §17)

- v0.3 Wave 4 (Section 4: Ascendant Studio interface redesign):
  **done locally, unreleased** — graphite dockable/resizable workspace
  with persisted layout, collapsible/filterable hierarchy, asset
  thumbnails, context menus, visual transform gizmos with handle
  picking, documented shortcuts, project management with recents,
  animation timeline (character + glTF clips), character rig editor,
  telemetry + Problems docks, status bar, responsive narrow layout.
  195 Node + 53 Python tests, 8 WorldKit packages; headless
  SwiftShader browser checks + before/after screenshots inspected.
  Honest limits: real-GPU performance unverified; panels resize/
  collapse/tab but do not free-float; no multi-select. Version not
  bumped; nothing pushed or deployed.

- v0.3 Wave 3 (Section 3: character quality and animation):
  **done locally, unreleased** — skeletal characters, locomotion/IK,
  GPU skinning, skeletal glTF (see CHANGELOG). 183 Node tests.

- v0.3 Wave 2 (Section 2: advanced texture and material system):
  **done locally, unreleased** — texture infrastructure (PNG/JPEG/WebP,
  async/placeholder, UV transforms, filtering/mipmaps/anisotropy/wrapping,
  atlases, procedural arrays, sRGB/linear), hybrid PBR+cel shader (8 map
  channels, tangent-space normals, parallax, alpha modes, double-sided,
  shadow colour), 24 original material presets, 24 procedural texture
  generators (Perlin/simplex-style/fBm/Voronoi + patterns, deterministic
  seeds, PNG export), Studio material workspace, texture memory
  management (budgets/refcount/dedup/LRU/disposal/context recovery),
  WorldKit material packages, glTF/GLB material textures, Ascendant
  Material Laboratory (`web/material-lab.html`), textured Sanctum
  (22/24 materials mapped). 170 Node + 53 Python tests, 8 WorldKit
  packages. Honest limits: image-backed texture-array layers unsupported;
  simplex is a skewed-lattice approximation (approximately tileable);
  environment reflection analytic, not cubemap/SSR; procedural PNG
  export uses stored DEFLATE blocks (valid, larger files); BRMO remains
  a disabled interface — investigated only as a storage-vs-decoded-memory
  note (compressed size ≠ GPU memory), never wired in. Real-GPU
  behaviour/performance unverified (SwiftShader only). Version not
  bumped; nothing pushed or deployed.

- v0.3 Wave 1 (Section 1: cinematic graphical refinement of Ascendant
  Sanctum): **done locally, unreleased** — renderer/material/geometry/
  composition work above, 152 Node tests, headless SwiftShader
  screenshots (orbit/cinematic/first-person/isometric/Studio) inspected
  visually. Deferred to later waves by design: image textures/material
  system (Section 2), characters/animation (Section 3), Studio redesign
  (Section 4). Version not bumped; nothing pushed or deployed.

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
