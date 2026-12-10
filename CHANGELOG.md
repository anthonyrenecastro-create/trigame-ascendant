# Changelog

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
