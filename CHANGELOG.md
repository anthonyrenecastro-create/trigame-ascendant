# Changelog

## 0.3.0 — 2026-12-10 (Professional Polishing and Production Readiness)

### Wave 4: Ascendant Studio Interface Redesign

- Graphite workspace (`web/studio.html`, `web/engine/studio.js`, new
  DOM-free `web/engine/studio-ui.js`): understated dark panels,
  restrained metallic accents, muted gold for selection/brand only.
  Resizable left/right/bottom panels via drag splitters, dockable
  bottom tabs (Console / Animation / Telemetry / Problems), panel
  show/hide toggles, layout reset, and layout persistence in
  localStorage. Narrow viewports overlay the side docks instead of
  crushing the viewport; the toolbar wraps.
- Scene hierarchy: collapsible groups (twisties, expand/collapse-all),
  category filter (character/agent/architecture/nature/energy/
  spacecraft/group/mesh) with colour dots, name search that forces
  collapsed groups open so matches are never hidden, double-click to
  frame, right-click context menu (frame/duplicate/rename/visibility/
  tools/rig/animation/delete — also on viewport right-click).
- Asset browser: original 2D thumbnail glyphs for all 15 procedural
  prefabs plus asset search filtering. Wave 2 material workspace
  (live preview, presets, channels, procedural editor, texture
  library) integrated unchanged into the new layout.
- Visual transform gizmos: translate arrows + centre, rotate rings,
  scale cubes + centre, sized to camera distance/selection extent,
  with hover highlighting and real handle picking (axis-constrained
  translate, per-axis rotate/scale, uniform centre scale). Selection
  highlighting upgraded to a gold edge frame + translucent fill.
- Keyboard shortcuts from a single documented table (the in-UI "?"
  reference is generated from the same data the key handler uses):
  Space play/pause, Shift+Space stop, Ctrl+Z/Y undo/redo, Ctrl+D
  duplicate, Ctrl+S save, Ctrl+O open, Del, V/G/R/F tools, Home frame,
  X/Y/Z axis hold, WASDQE pan, Esc. Tooltips on controls throughout.
- Project management: New / Open / Save / Save As / Recent in the
  toolbar and Project panel; saves download validated schema-v1 JSON
  and register a browser-local recent (full copy kept when it fits
  localStorage, listed-but-not-reopenable when oversized); unsaved-
  changes indicator in the status bar.
- Animation timeline: clip picker (9 procedural character clips +
  imported glTF clips), play/pause/stop, loop toggle, speed, scrub
  slider + clickable ruler with time ticks and playhead; character
  clips pose the figure (walk keeps foot-IK gait), glTF clips drive
  the imported instance and the timeline owns playback while playing.
- Character rig editor (Wave 3 deferral): figure picker, 6 presets,
  style, 9 proportion sliders with live in-place rebuild (identity,
  transform, figure fields and agent body preserved), 6 colour
  fields, crest/cape/staff toggles, rig JSON export/import; every
  edit undoable.
- Telemetry dock: frame ms (avg/p95), fps, draw calls, triangles,
  entities drawn/culled/instanced, render size/profile, texture
  count + estimated GPU memory vs budget, sim time, frame-time
  sparkline with 30 fps budget line; status bar mirrors mode,
  selection, project, dirty state and a telemetry summary.
- Error reporting: Problems dock + status-bar count + toast surface;
  console errors, project validation failures, import failures and
  uncaught window errors/rejections all land there, not console-only.
- Inspector reorganized into Transform / Rendering groups; material,
  environment, overlay, agent and gameplay panels retained.
- Tests: 195 Node tests (12 new studio-ui tests: layout persistence,
  hierarchy collapse/filter, shortcut mapping, context menus,
  recents, timeline, gizmo picking, telemetry history, rig schema,
  thumbnails, error log) + 53 Python + 8 WorldKit packages via
  `scripts/check.py`. Browser verification:
  `scripts/browser-studio-check.mjs` (CDP + SwiftShader: layout,
  hierarchy collapse/filter, context menu, shortcuts dialog, gizmo
  handles, rig edit + undo, timeline scrub/play, save/recents,
  problems, telemetry, narrow viewport) with before/after
  screenshots in docs/screenshots/. Honest limits: real-GPU
  performance unverified (SwiftShader only, ~3 fps at Low in
  headless); dock panels resize/collapse/tab but do not free-float
  or re-dock to arbitrary edges; no multi-select; terrain sculpting
  and playable-build export remain disabled and labelled. Version
  not bumped; nothing pushed or deployed.

### Wave 3: Character Quality and Animation

- Character system (`web/engine/characters.js`, new): original
  humanoid/robotic/Warden characters on a 20-joint articulated skeletal
  hierarchy (pelvis/spine/chest/neck/head, clavicles, arms, hands, legs,
  feet) with FK, pose blending and crossfades. Configurable,
  serializable rigs (proportions, bulk, stance, colours, Wave 2 material
  presets, crest/cape/staff) with six presets (Warden, guard, acolyte,
  robot, sentinel, wanderer); rigs persist in Studio project JSON and
  controllers re-attach on load.
- Animation state machine: idle (breathing/sway), walk/run locomotion
  blended by speed with stride-synced phase, turn-in-place overlay, and
  one-shot interact/talk, attack, block and hit clips with crossfades.
  Analytic two-bone IK (reach-clamped, pole direction, twist-stable bone
  frames) drives terrain-aware foot placement (stance travel matched to
  ground speed, swing lift, per-foot ground height) and hand reaching.
- Detailed segmented characters (pauldrons, chest core, visor/eyes,
  hair/crest/antenna, fingers/claws, greaves, boots, cape/skirt/staff)
  in Wave 2 cel-character/skin/robotic-armor materials with outlines,
  rim and gradient shadows; shared geometry/material caches preserve
  instanced batching. Procedural characters remain the lightweight
  default with no external assets.
- GPU vertex skinning (`web/engine/renderer.js`): `SKINNED` shader
  variants for cel, outline and shadow-depth passes (JOINTS/WEIGHTS
  attributes, up to 64 joint matrices); generated skinned tube-mesh
  character with smooth two-influence weights; CPU skinning mirror
  tested against FK. Skinned draws counted in render stats.
- glTF/GLB skeletal import (`web/engine/worldkit.js`): JOINTS_0/WEIGHTS_0
  (normalized), skins with inverse bind matrices, animation clips with
  TRS channels and LINEAR/STEP/CUBICSPLINE sampling, clip
  blending/crossfades and hierarchy instantiation with playback
  (Studio import). Morph-weight channels, JOINTS_1, cameras and
  unsupported extensions are reported in warnings, never silently
  discarded; morph targets themselves are not implemented.
- Integration: Warden (talk gestures during dialogue), guards, robot
  and acolyte in the Sanctum; squad/A* agents are walking robot
  characters with facing; player avatar locomotion/attack/block/hit and
  hostile sentinel attack/hit wired to the quest slice; Material
  Laboratory character showcase (walk, combat cycle, Warden talk,
  GPU-skinned run); Studio character/robot prefabs, character-aware
  gait preview, rig summary in the inspector.
- Tests: 183 Node tests (13 new character tests: rig serialization, FK,
  blending, IK, foot placement/terrain, animator states, save/load
  re-attach, skinned weights, glTF skin/clip parse/sample/instantiate,
  Sanctum/Lab integration) + 53 Python + 8 WorldKit packages via
  `scripts/check.py`. Honest limits: real-GPU performance unverified
  (headless SwiftShader only); no facial animation, morph targets,
  ragdoll or retargeting; full rig/animation editor UI remains Wave 4.
  Version not bumped; nothing pushed or deployed.

### Wave 2: Advanced Texture and Material System

- Texture infrastructure (`web/engine/textures.js`, new): real PNG, JPEG
  and WebP upload with native browser decoding (`createImageBitmap` with
  `Image` fallback), header validation with specific errors, asynchronous
  loading/preparation with placeholder textures, drag-and-drop import,
  UV repeat/offset/rotation (centre pivot, CPU/GLSL matched), filtering
  (nearest → trilinear), automatic mipmaps, anisotropic filtering where
  available, repeat/mirrored/clamp wrapping, texture atlases (shelf
  packing, region mapping with internal tiling, edge-pixel extrusion),
  procedural texture arrays (`sampler2DArray`), sRGB/linear colour-space
  management, graceful invalid/unsupported asset handling (placeholder +
  recorded error, never a crash). Image-backed texture-array layers are
  not supported yet (procedural layers only; the limitation is surfaced
  as an error, not silently faked).
- Hybrid PBR + cel materials (`web/engine/scene.js`, `renderer.js`):
  albedo, normal, roughness, metallic, ambient-occlusion, emissive,
  opacity and height maps with per-channel strengths in the unified cel
  shader; tangent-space normal mapping with computed tangents; optional
  parallax occlusion mapping; opaque/transparent/alpha-masked/
  double-sided; adjustable shadow colour/strength; configurable specular.
  Textured surfaces keep quantized bands, outlines, rim light, gradient
  shadows, animated emission, procedural patterns, fog, bloom and grade.
  Backward compatible with Wave 1 material definitions and saved projects
  (legacy projects without maps/texture library still load).
- Material presets (`web/engine/materials.js`, new): 24 original presets
  (polished/brushed/weathered metals, carbon fiber, ceramic, concrete,
  stone, crystal, glass, water, organic tissue, fabric, leather, skin,
  robotic armor, spacecraft hull, holographic, emissive energy,
  biomechanical architecture, cel character, plaza inlay, marble,
  terrain, alpha grille) — editable, duplicable, serializable, reusable.
- Procedural textures: 24 generators (carved stone, plaza inlay, marble,
  concrete, brushed alloy, weathered steel, panelled hull, carbon fiber,
  ceramic glaze, crystal vein, banner weave, leather, organic tissue,
  skin, foliage, terrain strata, roof tile, energy circuit, holographic
  grid, biomechanical shell, geometric pattern, scratch wear, water,
  robotic armor) × 8 channels over tileable Perlin, simplex-style
  (skewed-lattice approximation), fBm and Voronoi fields; deterministic
  configurable seeds; PNG export (dependency-free encoder, stored
  DEFLATE blocks — valid but larger than compressed encodes).
- Ascendant Studio material workspace (`web/studio.html`,
  `web/engine/studio.js`): live preview on sphere/cube/plane/selected
  geometry under four lighting presets; preset browser with
  search/apply/duplicate/drag-and-drop assignment; per-channel upload
  slots with thumbnails, status and strength; colour pickers;
  roughness/metallic/reflection/fresnel/detail/emission/transparency/
  alpha-mode/cutoff/double-sided/parallax/cel controls; UV transform;
  sampling controls; procedural texture editor with PNG export;
  material package import/export; texture library with budget
  diagnostics and evict-unused. Changes update preview and scene
  immediately; undo/redo throughout. General Studio chrome redesign
  remains Wave 4.
- Texture memory management: configurable GPU budgets, reference
  counting by visible material set, deduplication, LRU eviction of
  unreferenced textures, automatic disposal (owned textures only;
  shared placeholders protected), resolution reduction, quality-tier
  texture caps/budgets, asynchronous preparation, WebGL context-loss
  recovery, estimated GPU memory reporting (decoded RGBA8 + mip chain).
  BRMO remains a disabled interface: investigated only as a
  storage-vs-decoded-memory note — compressed size is never confused
  with decoded GPU memory, and it is not wired in as a dependency.
- WorldKit: texture assets, material definitions/dependencies, shader
  configuration, preset references, licensing/provenance and versioned
  material manifests; `exportMaterialPackage`/`importMaterialPackage`
  exchange complete materials independently of scene geometry; materials
  and the texture library persist through project save/load; the 8
  bundled packages still validate. glTF/GLB import extended to
  base-color/normal/metallic-roughness (G/B channels)/emissive/
  occlusion (R channel) textures, samplers, transparency,
  `KHR_texture_transform`; unsupported extensions, skins/animations
  (Wave 3), morph targets and TEXCOORD_1 are reported in `warnings`,
  never silently discarded.
- Ascendant Material Laboratory (`web/material-lab.html`,
  `web/engine/material-lab.js`): textured architecture, spacecraft hull,
  stylized humanoids, robotic armor, reflective metals, transparent
  glass/water/holographic materials, alpha-masked grille, emissive
  structures, procedural terrain, 24-preset comparison wall,
  texture-array wall, four lighting presets, texture-quality tiers.
  Sanctum integrated: 22/24 materials carry atlas/procedural maps.
- Tests/verification: 170 Node tests (18 new) + 53 Python + 8 WorldKit
  packages via `scripts/check.py`; `scripts/browser-material-check.mjs`
  drives headless Chromium (SwiftShader) for lab/Studio/Sanctum renders,
  PNG/JPEG/WebP decode, invalid assets and context recovery;
  `scripts/benchmark-materials.mjs` measures CPU generation/atlas/memory
  costs. Screenshots: `docs/screenshots/material-lab.png`,
  `studio-material.png`, `sanctum-textured.png` (before:
  `orbit.png`, Wave 1). Honest limits: real-GPU behaviour/performance
  unverified — SwiftShader frame times are software-GL measurements on
  a shared-CPU VM, not GPU evidence; environment reflection remains
  analytic sky-gradient (not cubemap/SSR). Version not bumped; nothing
  pushed or deployed.

### Wave 1: Cinematic Graphical Refinement

- Renderer (`web/engine/renderer.js`): procedural sky pass (gradient, sun
  disc/corona, companion moon, stars, nebula wash, aurora ribbons, horizon
  haze); genuine WebGL2 multisampled scene target (2x/4x by quality
  profile, blit-resolved before post, clean fallback where unsupported) —
  the previous canvas MSAA never anti-aliased the offscreen scene;
  texel-snapped directional shadow camera with normal-offset bias and
  12-tap Poisson PCF; screen-space inverted-hull outlines (near-constant
  pixel width, distance taper, fogged ink); hemisphere ambient + cool fill
  + two finite-radius point lights (energy core, entrance); wrap-lit cel
  diffuse; GGX-shaped cel specular; analytic environment reflection from
  the procedural sky gradient (roughness/metalness/fresnel driven);
  height fog with sun inscattering; two-scale soft-knee bloom, split-tone
  grade, restrained chromatic aberration, grain + dither; soft core/halo
  particles. Material instancing groups by material identity, not name.
- Layered procedural materials (`web/engine/scene.js`): backward-compatible
  `surfaceStyle` (plain/stone/metal/crystal/terrain/foliage/energy),
  `secondaryColor`, detail strength/scale, roughness, metalness,
  reflection/fresnel strength, emissive pattern, outline pixels. Shader
  detail is dominant-plane world-space (stone grain + carved seams,
  brushed/panelled metal, crystal facets + veins, terrain strata + slope
  tint, foliage clusters, flowing energy channels) with finite-difference
  normal perturbation. Image textures remain a later wave.
- Detailed geometry (`web/engine/geometry.js`): lathe (fluted columns,
  stepped dais, obelisks), ear-clipped polygon extrusion (pointed arch
  frames, buttresses, swallowtail banners), beveled boxes, layered wall
  panels, hip roofs with ridge/finials, crystal clusters, layered tree
  canopies, noise-displaced rocks, flat-faceted mountain silhouette ring;
  recursive towers gained plinths, cornices, string courses, face panels,
  ribs, finned crowns (cheap distant-spire variant); ridged FBM terrain;
  merged-geometry normals corrected under non-uniform scale. All new
  kinds are registered for Studio save/load; primitives are kind-tagged.
- Ascendant Sanctum recomposed as an original science-fiction RPG
  environment: fluted colonnade with architrave/dentils/buttresses and
  banners, portal + entrance arches with light strips, stepped dais with
  inlay rings and glowing paths, braziers, obelisks, floating crystal
  shards, third counter-rotating core ring, settlement dwellings with hip
  roofs/doors/lit windows/chimneys and a hall, layered-canopy trees,
  rocks, distant spires inside a mountain ring, detailed spacecraft and
  landing platform, bronze panelled quest door. Dusk violet/gold/crimson/
  teal palette with a low warm key light.
- Tests: 53 Python + 152 Node (18 new rendering tests: material model,
  cel/point-light/outline/bloom helpers, shadow texel snapping, matrix
  inverse, geometry winding/determinism/kind round-trip, Sanctum
  composition, serialization of layered materials). Verified visually
  with headless Chrome/SwiftShader screenshots (orbit, cinematic,
  first-person, isometric, Studio) in `docs/screenshots/`.
- Honest limits: GPU frame-rate targets still unverified (SwiftShader
  software GL only; ~59k triangles / ~244 draw calls in the orbit view at
  High); environment reflection is analytic sky-gradient, not a captured
  cubemap or SSR; no image textures, normal maps, or PBR texture sets
  (later wave); characters/animation unchanged (later wave); Studio UI
  unchanged apart from environment defaults and new serializable geometry
  kinds (later wave). Version not bumped; nothing pushed or deployed.

## 0.2.0 — 2026-12-10 (Foundation Integration and Advanced Graphics Expansion)

- Wave 1: repository completeness repaired (12 Python modules rebuilt
  against the shipped tests/docs), five supplied HTML foundations preserved
  byte-identical in `foundations/` and audited
  (`docs/FOUNDATION_AUDIT.md`, including all 48 tactical-demo approaches:
  0 implemented as named). A* fails cleanly instead of routing through
  obstacles; line-of-sight uses exact environmental obstruction; DDA
  raycasting correct in all quadrants.
- Wave 2: raw WebGL2 accelerated runtime (zero dependencies, offline clean
  clone) — cel shading, inverted-hull outlines, directional shadow map,
  instancing, frustum culling, bloom + filmic post, quality profiles with
  adaptive resolution, and orbit / first-person / isometric / spacecraft
  6DOF / cinematic / raycast-2.5D perspectives over one persistent world.
- Wave 3: Ascendant Studio functional editor (`web/studio.html`) — ray
  picking, hierarchy, inspector, material editor, transform tools with
  snapping, undo/redo, play/pause/stop/step, versioned project JSON,
  console, performance monitor, nav/collision/trigger overlays, animation
  and agent panels. Unimplemented features disabled and labelled.
- Wave 4: Ascendant WorldKit (`web/engine/worldkit.js`, 8 bundled example
  packages in `packages/`, validator with dependency resolution and unsafe
  script rejection, OBJ + minimal static glTF/GLB import, PNG/JPEG/WAV
  header inspection, Studio import + bundled-package picker; Python
  validator parity in `trigame_ascendant/worldkit.py`); modular gameplay
  framework (`web/engine/gameplay.js`: progression, inventory/equipment,
  status effects, LOS combat + projectiles, squad orders, dialogue, quests,
  factions, gather→deliver, economy, construction/population, crafting,
  doors, versioned save/load — each system independently disable-able);
  Sanctum vertical slice (dialogue → gather → construct → tactical
  encounter → board spacecraft into 6DOF, third-person perspective,
  developer mode overlay, save/load).
- Tests: 53 Python + 134 Node, all passing (`python3 scripts/check.py`).
- Honest limits: GPU frame-rate targets unverified (headless SwiftShader
  software GL only); CPU reference renderer ~0.6–0.8 FPS at 640×360;
  glTF is static-mesh only (no skinning/animation/textures); PNG/JPEG/WAV
  are header-validated, texture upload / audio playback not yet wired;
  Axiom Zeta integrations (BRMO/pVRAM/HRM/EVIE/A.X.I.S./IFT) remain
  disabled interfaces. See `docs/CAPABILITY_MATRIX.md`.

## 0.1.0 — 2026-12-10

- Initial archive: Phase 1 audit docs, tests, CLI skeleton, adaptive
  controller. (As shipped the archive was incomplete — 12 modules and the
  browser runtime were missing; repaired in 0.2.0 Wave 1–2.)
