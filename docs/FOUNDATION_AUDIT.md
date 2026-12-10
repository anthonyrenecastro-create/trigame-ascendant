# Foundation Audit — TriGame Ascendant v0.2 Wave 1 (2026-12-10)

Static audit of the five supplied HTML foundations. Method: grep/read of
structure and code paths only; the HTML/JS was **not executed wholesale**.
Line numbers refer to the preserved originals in `foundations/`, which are
byte-identical copies of the supplied uploads (sha256 verified at audit
start and end; do not modify them).

| File | Lines | sha256 |
|---|---:|---|
| `foundations/Duke_Nukem.html` | 1281 | `e1a393f87fbc4ea892cd3d4b79af8fbf928ac88f8d5bdf27ee6dc47fde57103d` |
| `foundations/Syndicate_Clone.html` | 1725 | `e9f4227f36a21865db46bdc748ba6887de2b08ed6a473bf7be7f75459aab43ec` |
| `foundations/Terminal_Decent__Open_Area_6DOF_Combat.html` | 2635 | `8eadf990a918545166602f87fafb5efa89807f84e4add164230c051ee528674c` |
| `foundations/Warcraft_2_-_Demo_1.html` | 1475 | `388982a209cd44c590cc2cd06c3cc9a5a852b2faaa3ac18a51fb57d3122d76d3` |
| `foundations/Wolfenstien_Demo_1.html` | 1276 | `6641f3a4b60e5f3f014f771768146b7e6a80f933e17a5ee4595b7813170c333a` |

## Copyright / provenance note

`foundations/` contains copyrighted game names/titles (and, in one file, a
third-party trademark inside a config flag name, plus a CDN library and
live satellite-tile imagery) **as preserved reference originals**, per
directive. They are reference material for engineering extraction only.
Finished product code, names, UI text and assets must not retain those
names, characters, or trade dress. Wave 1 product code was grep-checked:
no foundation game names appear in `trigame_ascendant/` or `tests/`.

## Headline verdicts

| Foundation | Verdict |
|---|---|
| Terminal Decent 6DOF | Genuinely playable; most systems real (Three.js, quaternion 6DOF, Perlin/FBM terrain, radar, homing/lead targeting, shield/hull). Bugs: mirrored lock/lead projection, radar forward plotted down, tower collision radius NaN, per-frame (not dt-scaled) drag, misregistered satellite tiles, dead config flags, no dispose/leaks. |
| Strategic isometric demo | Isometric/A*/economy present in form, broken in contract: **A* no-path fallback moves units straight through obstructed terrain**, fractional start positions make goal matching effectively single-use, resource deposit branch unreachable, shared faction resource pool, dead command modes. |
| Raycaster demo | Complete game loop, broken renderer core: **DDA incorrect in 3 of 4 quadrants** (negative initial side distances), wall scale wrong by tile-size factor, framebuffer ghosting, particles never drawn, no doors despite door texture. |
| Tactical squad demo | **48 declared approaches: 0 implemented as named** (5 partially, 5 simulated, 10 conceptual, 28 absent); the `APPROACHES` object is never read by any code path. LOS checks other units, not environment. Coordinate-scale mismatch puts entities off-canvas. |
| Procedural-limb FPS demo | "Modular" is comment banners, not modules; procedural trigonometric limb animation is real and cleanly extractable. Doors invisible/non-occluding and inconsistent across movement/LOS/chase. |

Enabled configuration flags were never counted as working algorithms.
Detail per file follows in the appendices; what was actually migrated in
Wave 1 (vs planned for later waves) is in
[docs/MIGRATION_REPORT.md](MIGRATION_REPORT.md).

---
# Static audit — Terminal Decent + Wolfenstein foundations

Scope: read/grep only, no execution, no repo edits. Line refs approximate (`~` = section start).
Verdicts: **REAL** = wired into loop & reachable; **PARTIAL** = real but broken/narrow; **DEAD/CLAIM** = defined/commented, never effective.

## 1. `foundations/Terminal_Decent__Open_Area_6DOF_Combat.html` (2634 lines)

Deps: sole CDN dep Three.js `0.170.0` via importmap L457–471 (`cdn.jsdelivr.net/.../three.module.js`, no SRI/fallback/offline). Runtime network dep: Esri/ArcGIS World Imagery tiles L684 (see TileCache). No other libs/assets; all geometry procedural primitives. Header claim L468: "v2.0 with all 48 fixes applied" — unverifiable from file, and contradicted by bugs below.

| System | Verdict | Evidence / limits |
|---|---|---|
| Three.js scene | REAL | `initThree()` L1029: WebGLRenderer antialias, PCFSoft shadows 2048, ACES tone mapping, FogExp2, 5 lights, 2500-pt starfield L1076. Resize handler. No postprocessing/composer. |
| Quaternion 6DOF | REAL, flawed integration | `player.quat/vel/ang` L521–524; basis from quat L1706–08; `dq=setFromEuler(Euler(delta,'XYZ')); quat.multiply(dq).normalize()` ~L1768. Mouse adds directly to angular velocity (`ang.x-=mouse.y*sens`, sens=0.002·sensitivity) then `ang*=ANGULAR_DRAG(0.94)` **per frame, not dt-scaled** → frame-rate-dependent turn/drag. Same for linear drag `vel*=pow(0.985,1+speed·0.006)` per frame. |
| Momentum / spacecraft controls | REAL | Thrust W/S fwd, A/D strafe, R/F vertical in ship frame L1711–16 (all `THRUST=55`; `SLIDE=38` L476 **DEAD**, never read); Q/E roll, Space auto-level PD vs world-up projected on fwd axis L1755–62, Shift afterburner ×2.4 draining energy + FOV wobble, `MAX_SPEED=100`, `MAX_ANGULAR=4.2`, bounds clamp ±195, no gravity/inertia tensor/mass — velocity persists (momentum) but drag always bleeds it. |
| Procedural terrain / Perlin / FBM | REAL | `PerlinNoise` L544: seeded (137) improved-Perlin 3D (fade/grad/perm shuffle), `fbm()` L593 normalized octaves. `buildHeightCache()` L614: 181² grid over 400×400, fbm(5 oct)+ridge+flatten, h·35+2 clamped ≥0. `getTerrainHeight` bilinear L633, `getTerrainNormal` finite-diff L653. Deterministic terrain; structures/enemies/powerups use unseeded `Math.random` → world not reproducible. |
| Terrain chunks | REAL | `TerrainManager` L710: 4×4 chunks, BufferGeometry+index+`computeVertexNormals`, 1024² CanvasTexture/chunk, MeshStandardMaterial. Chunk seams duplicated verts (no skirt/stitch of geometry). |
| Tile cache / satellite | PARTIAL, likely misregistered | `TileCache` L662: Map cache max128 FIFO evict (not LRU), in-flight Set, fetch+`createImageBitmap`, stats getter (never displayed). `stitchChunk` L876 / `getIntersectingTiles` L841: Web-Mercator tile pick at zoom15, centre 46.8523,-121.7603. Bugs: 1 unit=1 m ⇒ 400 m world vs zoom-15 tile ≈1.2 km ⇒ ~1 tile covers world, drawn at `pxSize`≫canvas; tile **centre** used as draw origin (`tileLat/Lon=(t+0.5)·deg`, then `drawImage(bitmap,px,py,pxSize,pxSize)`) ⇒ half-tile offset; latitude treated linearly (not Mercator) in placement; no Esri attribution/terms handling. `update()` L978: loadRadius 130, max 2 stitches/frame, but `highResRadius` read-then-unused, `textureQuality`/`fallbackMode` DEAD; unload regenerates 1024² fallback per-pixel (`_generateFallbackTexture` L933, height-band colours) — expensive, and async `stitchChunk` can complete after unload/re-queue (no generation token). Fallback itself is real and is the safe path. |
| Structures/turrets/powerups | REAL, 1 NaN bug | `generateStructures()` L1228: 50–79 slope/height-gated buildings/towers/bunkers/radar dishes + windows/top-lights; `createTurret` L1402 (stored on `window._turrets`, not module state); `spawnPowerups` L1556 energy/shield octahedra, bob/spin `updatePowerups` L2055, pickup radius 3.2 in `updatePlayer`. **Bug:** tower branch (~L1305) never sets `width/depth`, so `radius=Math.max(width,depth)/2+1` L1394 = `NaN` for ~30% of structures ⇒ player/projectile/tunnel collision silently never triggers for towers. Radar-dish branch adds base+dish to scene, then reparents into container at (x,y,z) ⇒ double offset. |
| Enemy ships + AI | REAL, shallow FSM | `createEnemyShip` L1443 (primitive group, hp 40–70 but `maxHp=70` fixed), `spawnEnemyWave` L1534 (may spawn fewer: `continue` if <60 from player, no retry). `updateEnemyAI` L1835: patrol/aggressive/retreat, strafe sine, lead shooting w/ spread, terrain/bounds clamp, slerp to velocity. Retreat unreachable while dist<70 (aggressive branch tested first; retreat only when far **and** hp<25%). No obstacle avoidance, separation, LOS, or pathfinding — flies through structures. Continuous respawn to `8+⌊2·difficulty⌋` L1920. |
| Radar / targeting | PARTIAL — projection inverted | `updateRadar()` L2415: 2D canvas, ship-local blips (enemies/structures/powerups, range 80, alpha by dist). Forward is **down**: `y=-local.z·scale+cy` with fwd = −z ⇒ ahead blip plots below centre. `updateAiming()` L2331: nearest enemy <100, lock bracket + quadratic lead solution (projSpeed 180, relative velocity) — math for intercept time is real, but screen projection divides by `projected.z` (negative in front) instead of `-projected.z` for both axes ⇒ bracket/lead mirrored through screen centre. No target cycling/lock persistence; "LOCK" is nearest-only. |
| Projectiles / weapons | REAL | `spawnProjectile` L1601: sphere laser / cone missile, life 2.2/4.5 s, player-only 30-pt trail (ring buffer, initialised at origin ⇒ streak from 0,0,0). `tryFirePrimary` L2297 (120 ms, energy 4.5, speed 180, dmg 16), `tryFireMissile` L2317 (900 ms, energy 18, speed 75, dmg 50, homing `vel.lerp` turnRate 4.5 in `updateProjectiles` L1930, target = nearest at launch). Discrete sphere tests (enemy r2.0, player r2.1, structure XZ+height, turret r1.8, terrain height) — at 180 u/s × dt≤0.05 = 9 u/step ⇒ tunneling past targets possible. Enemy/turret projectiles can't hit structures/enemies (friendly-fire asymmetry by design). No geometry/material `dispose()` on any removal (leak over long session); `TerrainManager.dispose()` L1017 never called. |
| Particles | REAL, mesh-per-particle | `spawnExplosion` L2175: 20–50 individual sphere meshes + PointLight flash (setTimeout remove), `updateExplosions` L2091 expand/fade/drag 0.98/frame. `life` and `maxLife` randomised independently ⇒ initial opacity/scale jump. Stars + trails are the only `THREE.Points`. |
| Adaptive difficulty | REAL but tiny | `adaptiveDifficulty=1+0.18·tanh(kills/5)` on kill L2112 ⇒ range 1.0–1.18 only. Feeds enemy desired speed, fire interval `900/diff`, speed cap `45·diff`, spawn cap/interval L1870–1922. Never decreases on player damage/death; no performance-based quality adaptation despite name. |
| Energy/shield/hull | REAL | 100/100/100 L486–88; energy regen 7/s, shield regen 3.5/s (no delay), afterburner/weapon costs, powerups +50/+45. `applyDamage` L2210: shield absorbs first, overflow ×1.2 to hull, damage flash, death → `location.reload()` after 2.5 s (also repeated every frame while hull≤0 in `updatePlayer` L1828). HUD bars L401–405 updated per frame. No hull repair. |
| Camera / input | REAL, first-person only | Camera = pos + fwd·3.0, quaternion = ship quat (~L1791); `createPlayerShip` L1102 builds detailed ship then `visible=false` (dead render cost only if shown; engine glow never animated). Pointer lock on start-screen click, mouse pitch/yaw, sensitivity slider 0.5–4, LMB laser/RMB missile, context-menu suppressed. No gamepad/touch, no pause on pointer-lock loss (game keeps running, mouse just stops), settings slider unreachable while pointer-locked. |
| Quantum tunnel (extra) | REAL, gimmick | `attemptQuantumTunnel` L2232 (T, 1.2 s cd): probe 4 u ahead; if terrain/structure near, success prob `0.42·speedFactor·(1.5|0.8)`, teleport 12 / 8+radius u, vel×0.5; failure = 8/10 dmg. Structure check uses `s.radius` (NaN for towers ⇒ never tunnels towers); exit not collision-checked vs structures. |
| Mission flow | PARTIAL | Kill feed, objective counts, `missionComplete` overlay + stats L2146–53 — but respawner keeps alive ≥~10, so alive==0 only if last kill lands before next spawn tick; effectively near-unreachable. Restart = full page reload everywhere. |

Copyrighted names/assets: title "Terminal Decent" (L6/L443, deliberate misspelling; evokes *Descent*'s 6DOF genre — no Descent assets/names/code evident). Real third-party content: Three.js (MIT, CDN) and **Esri ArcGIS World Imagery satellite tiles** fetched live with no attribution — finished product must drop or license/attribute this, and must not retain the Descent-evoking title/branding. All meshes/textures otherwise procedural/original primitives.

## 2. `foundations/Wolfenstien_Demo_1.html` (1275 lines) [filename sic]

Deps: **none** — no CDN/imports; single inline `<script>` L151, Canvas2D + WebAudio. Claim L153: "Fixes all CRITICAL & HIGH issues from the 144-point report" — contradicted below.

| System | Verdict | Evidence / limits |
|---|---|---|
| DDA raycasting | **BROKEN outside 1 quadrant** | `castRay(px,py,angle)` L425, axis convention sin→x, cos→y (consistent with movement/`atan2(dx,dy)`). `deltaX/Y=abs(TILE/sin|cos)` correct, but initial `distX=(px-mapX·TILE)/sin` when sin<0 (likewise distY, cos<0) is **negative** instead of distance-to-boundary. Negative side-dist always wins comparisons ⇒ over-steps that axis, wrong cell/side/order, hit `dist=distX-deltaX` can be ≤0, `hitX=px+dist·sin` lands on wrong side. Correct only when sin≥0 **and** cos≥0 (angle ∈ [0,π/2]). Loop guard `while(dist<MAX_DEPTH)` never updates `dist` until hit — terminates only via enclosed map/OOB break. `perpDist=dist·cos(angle-player.angle)` fisheye correction itself correct. |
| Software rendering | **BROKEN scale + compositing** | `render()` L489: 640 cols, per-pixel `ImageData` wall fill, side shading, distance shade. (a) `lineHeight=H/(perpDist+0.001)` with perpDist in **pixels** (TILE=64) ⇒ wall 1 tile away is ~6 px tall on 400 px canvas — missing TILE/projection-plane factor; sprites same (`H/dist·size`). (b) Ceiling/floor `fillRect` L490–94 is then overwritten by `putImageData(imageData)` L699, and `data` is never cleared ⇒ ceiling/floor never visible, stale wall/sprite pixels persist (ghosting), sprite alpha<255 composites against nothing. Weapon overlay/crosshair drawn after putImageData (those do show). |
| Procedural textures | PARTIAL/DEAD types | `makeTexture` L213: 64×64 ImageData, colour chosen by **y-band only** (4 horizontal stripes, zero x variation — no brick/pattern). 5 textures built (wall1–4, door) but `mapData` L188 contains only values 0/1 ⇒ types 2–5 incl. `texDoor` unreachable. `texX` from hit coord mod TILE; negative hit coords (DDA bug) clamp to edge. No floor/ceiling texturing. |
| Grid / map / nav | REAL grid, NO pathfinding | 20×20 hardcoded `mapData`, copied to `map` (never mutated — restart re-copy is vestigial). `isWall` L399 OOB=true; `canMove` L406 8-point margin-12 test; axis-separated player slide L868. Enemies steer straight at target and stop if `canMove` fails — no A*/BFS/waypoints, get stuck on the central room walls. No doors despite door texture. |
| Wall/sprite rendering | PARTIAL | Sprites L544–697: enemies/pickups/weapon-pickups collected, painter-sorted far→near, angular projection `atan2(dx,dy)`, per-column zBuffer test (mixes perp wall dist vs Euclidean sprite dist ×0.9 fudge), procedural disc sprite with head/eyes/arms/health-bar/dead-cross, pickup glow pulse. Subject to scale/compositing bugs above; sprite vertical centre fixed at horizon (no floor grounding). |
| Collision | REAL, coarse | Player: axis-separated `canMove` + hard clamp to map inset. Enemies: all-or-nothing `canMove(nx,ny)` (no sliding), contact damage r40 + pushback. Pickups r30 walk-over. No enemy-enemy or enemy-player body collision (overlap allowed). |
| Enemy FSM | REAL, patrol bug | Types guard/officer/mutant configs L302–04 (hp/speed/dmg/range/score/size), 12 spawns filtered by `isWall`. States patrol/chase/attack/pain/dead in `update` L924+; LOS+range gating, attack hitscan 60% hit, cooldowns, pain→chase handled in `gameLoop` L1244 (stale comment L1152 says "handle inside update"). **Patrol moves one frame-step then resets `stateTimer=1–3 s`** ⇒ hop-and-wait, not continuous patrol. Chase speed `speed·0.7·dt·60` ≈ 50–67 px/s vs player 168 — trivially outrun. No hearing/alert propagation (`alertCooldown` per-enemy only), no strafing/cover. |
| Particles | **DEAD (never drawn)** | `spawnParticles` L377 + update/cap-500 L1007 — spawned on hits/pickups/death, but `render()` contains no particle draw ⇒ invisible system. Also `life=30–50` decremented by dt (seconds) vs velocity `dt·60` — unit mismatch if ever rendered. |
| FP navigation / input | REAL, no strafe | W/S forward/back (back ×0.6), A/D **rotate** (not strafe), Shift sprint ×1.6, pointer-lock mouse yaw (sens 0.002), click lock-then-shoot, Space shoot, R restart, 1–4 weapons L1198–1234. No pitch, jump, crouch, strafe, gamepad/touch. Head-bob affects weapon overlay only. dt clamped 0.05, `requestAnimationFrame` loop L1239. |
| Interactive / inventory | REAL inventory, minimal interaction | `WEAPONS` L775 knife/pistol/machinegun/chaingun (dmg/range/cooldown/ammoType); ammo pools + caps, weapon pickups grant+ammo, health/armor/ammo sprites, armor absorbs 60% in `damagePlayer` L1047, score/kills, HUD DOM update in render, victory when all dead, death message, R restart resets all. Limits: `lives=3` DEAD (never decremented); hitscan = nearest enemy within fixed 0.15 rad cone + sampled LOS (`hasLineOfSight` L1035, 30 steps — can skip wall corners), no wall-distance comparison; knife hits any direction within 80 (no facing check); no doors/switches/keys/use-key/secrets/levels; ammo pickup tops up all types. |
| Audio | REAL | WebAudio oscillator beeps `playBeep/playShootSound/...` L785–822, init on gesture. `setTimeout` layering; no positional audio/music. |

Copyrighted names/assets: **"Wolfenstein 3D"** title L6, header L153, console L1273; enemy archetypes guard/officer/mutant + knife/pistol/machinegun/chaingun progression mirror Wolfenstein 3D's roster/loadout. No id Software assets, sprites, maps, or audio actually present (all procedural) — but finished product must not retain the Wolfenstein name/branding or the recognisable guard/officer/mutant + chaingun set as-is; rename/retheme.

## 3. Destination modules in `trigame_ascendant` (Wave 1: these modules now exist; see MIGRATION_REPORT.md)

| Source system | Destination | Notes |
|---|---|---|
| Quat integration, basis, lead-intercept quadratic, DDA (fixed), LOS | `mathcore.py` | Vec3/Quaternion/Ray/AABB; intercept solver pure function; DDA with signed-step side-dist `abs()` fix. |
| Three.js scene graph analogue, camera, lights, materials; Canvas2D raycaster, zBuffer, sprite painter, HUD projection | `scene.py` + `renderer.py` | Keep renderer backend-agnostic; fix wall-height projection (`TILE·H/perp` or focal length) and clear/composite framebuffer; radar/lock projection with `-z` forward. |
| 6DOF body (thrust/drag/momentum), terrain/structure collision, projectiles/homing, particles/explosions | `physics.py` | Fixed-step, dt-scaled exponential drag `pow(drag,dt·60)`; swept segment-vs-sphere/AABB for fast projectiles; pooled particles, not mesh-per-particle. |
| Enemy FSMs (ship patrol/aggressive/retreat; guard patrol/chase/attack/pain), turrets, spawn director, adaptive difficulty | `agents.py` (+ difficulty in `adaptive.py` policy, separate from frame-budget controller) | Add A* grid nav (Wolf) / obstacle avoidance + separation (Terminal); retreat priority fix; difficulty from player performance both directions. |
| Perlin/FBM heightfield, height cache, chunking, fallback texture bands, structure placement, procedural textures/sprites | `procedural.py` | Seeded RNG throughout for reproducibility; texture gen with x+y pattern; drop Esri tiles or isolate behind licensed/attributed provider in `assets.py`. |
| Ship/enemy primitive rigs, powerup bob/spin, weapon bob, explosion scale/fade, engine glow | `animation.py` | Procedural clips/pose params, not per-frame ad-hoc mutation. |
| Tile cache, texture/image IO, map/level data, weapon/enemy config tables | `assets.py` | Config as data with validation (reject NaN radius, unknown wall types); cache with LRU + attribution metadata if tiles kept. |

## 4. Verification tests to write before porting (each pins a bug above)

1. **DDA quadrant sweep:** cast from known cell at angles in all 4 quadrants + axis-aligned (sin/cos=0); assert hit cell/side/dist vs analytic ray-box; assert `dist>0`, hit point on boundary. (Fails current Wolf code in 3 quadrants.)
2. **Projection scale:** wall at perpDist=TILE fills ~full height; sprite at same dist comparable; lock-bracket/radar: target dead-ahead ⇒ screen centre / radar top-centre; target right ⇒ right half. (Fails both files as-is.)
3. **Framebuffer hygiene:** render two frames with moving wall; assert ceiling/floor pixels correct and no stale wall pixels outside current column span.
4. **6DOF determinism/frame-rate independence:** same input script at dt=1/30 vs 1/120 for 2 s ⇒ final pos/quat within tolerance; quat stays unit; auto-level reduces roll error monotonically.
5. **Perlin/FBM:** same seed ⇒ identical height cache hash; heights in [0,~37]; bilinear sample at grid nodes equals cache; normal ≈ unit, uphill-facing.
6. **Collision:** tower/structure radius finite for every generated structure (seeded sweep); player sphere vs terrain/structure resolves penetration; projectile at 180 u/s cannot tunnel r=2 target at dt=0.05 (swept test).
7. **FSM:** patrol enemy displaces continuously over 3 s (not 1 hop); low-hp enemy within aggro range retreats; chase enemy reaches player around central-room wall via A* (Wolf) within time bound; pain→chase after 0.3 s.
8. **Combat economy:** shield overflow math (shield 10, dmg 25 ⇒ hull −18); energy costs/cooldowns gate fire; missile homes and expires; adaptive difficulty monotonic in kills, bounded, and decreases after player deaths if redesigned.
9. **Particles visible + pooled:** spawn ⇒ framebuffer/scene count changes, expires by life, cap enforced, no per-particle allocation in steady state.
10. **Tile/asset isolation:** with network disabled, terrain renders fallback texture, no unhandled rejection, no Esri URL requested in default build; grep gate: no `Wolfenstein|Descent|ArcGIS` strings in shipped product.
11. **Inventory/interaction:** weapon pickup unlocks + ammo caps; knife requires facing; hitscan blocked by wall closer than enemy (LOS corner case); restart restores exact initial state (deep-equal snapshot).

Bottom line: Terminal is a genuinely playable 6DOF prototype (real quat flight, Perlin terrain, homing, radar, adaptive spawns) undermined by inverted targeting projection, NaN tower collision, frame-dependent drag, misregistered satellite tiles, and leaks. Wolfenstein is a complete game loop (FSM, inventory, audio, restart) on a raycaster that is only correct in one quadrant, with wall scale, framebuffer compositing, and particle rendering broken — port the structure, not the math, and retheme both.

---

# Static Audit — Warcraft II Demo + Duke Nukem foundations

Scope/method: read/grep only, no execution, no repo modification.
Files: `foundations/Warcraft_2_-_Demo_1.html` (1,474 lines, 49,501 B),
`foundations/Duke_Nukem.html` (1,280 lines, 52,669 B).
Both are dependency-free single-file Canvas2D games (no imports, no external
assets; emoji glyphs are the sprite/icon set). Line numbers below are
approximate anchors from the preserved originals.

Headline verdicts:

1. **Warcraft A\* failure mode is confirmed dangerous: yes, units route
   straight through obstructed terrain when no path is found** (exact code in
   §1.3). Worse, A\* is effectively single-use per unit because of
   fractional-position goal matching.
2. **Warcraft economy loop never deposits.** Gather → return → idle; the
   deposit branch is unreachable. Peasant production also never spawns.
   The opponent spends the *player's* shared resource pool.
3. **Duke "modular" is three comment banners in one `<script type="module">`**
   (no import/export). The procedural limb animation, however, is real and
   cleanly extractable. Doors are invisible, non-occluding, and inconsistent
   between movement/LOS/enemy-chase. Death pose/fade code is unreachable.

---

## 1. Warcraft_2_-_Demo_1.html

Header claim (L162–164): "Full Isometric RTS — isometric rendering, unit
control, resource gathering, building, combat, AI opponent, minimap,
pathfinding (A*)". Each is present in some form; several are broken as noted.

### 1.1 Isometric projection / screen-to-world — REAL, but viewport broken

- `tileToScreen(tx,ty)` L216: `sx = 450 + (tx-ty)*32`, `sy = 30 + (tx+ty)*16`
  (2:1 diamond, `TILE_W=32`/`TILE_H=16` are half-extents, L170–173).
  `drawTile` L1126 draws the matching diamond
  `(x,y)→(x+32,y+16)→(x,y+32)→(x-32,y+16)`.
- `screenToTile(sx,sy)` L221 is the correct algebraic inverse with
  `Math.round` on both axes. Caveat: `tileToScreen` returns the diamond's
  *top vertex*, not its centre (centre is `y+16`), and units render at
  `tileToScreen(x,y)-12` (L664). Clicking a tile's visual centre therefore
  inverts to roughly `(tx+0.5, ty+0.5)` before rounding — a systematic
  half-tile picking bias. Cursor highlight (L1119) is an axis-aligned rect,
  not a diamond.
- **No camera/scroll/zoom.** Fixed origin on a 900×560 canvas vs a 48×32 map:
  tile (47,0) → sx≈1954, tile (0,31) → sx≈−542, bottom corner sy≈1278.
  Most of the map is off-canvas. The orc base at (36,20) projects to
  ≈(962, 926) — entirely off-screen; only the human base (12,12)→(450,414)
  and a central diamond band are visible. The minimap (L1095, 80×60 dots)
  is the only view of the opponent. This alone makes it a demo slice, not a
  playable RTS map.
- Render order is tiles (y,x scan) → all buildings → all units, with no
  depth sort by `x+y`; overlap between units/buildings/trees is wrong
  whenever a northern entity should be occluded. `facing` (L505) and
  `animFrame` (L443) are computed but never used by `Unit.render`.

### 1.2 Map generation — REAL, unseeded, unvalidated

`generateMap()` L230: 48×32 grid, tile types GRASS/WATER/TREE/GOLD (L178).
2-tile water border; horizontal river 3 tiles tall at y=15–17, x=13–35
(gaps at both ends, so the map stays connected north–south); 40 random tree
clusters (3×3, p=0.4 per cell, `Math.random`, no seed); 4 fixed gold mines
(12,12),(35,12),(12,24),(35,24) placed only `if map[y][x]===GRASS` — a tree
cluster can silently delete a mine. No connectivity/reachability validation,
no clearing around start positions, and `initGame` places buildings/units
without checking the tile (human townhall sits *on* the (12,12) gold mine;
farms can land on trees). Resources never deplete (see §1.5).

### 1.3 A\* pathfinding — REAL algorithm, broken contract

`Unit.findPath(targetX,targetY)` L313–394. Genuine A\*: open list with
linear-scan min-f extraction, `closed` Set, `cameFrom`/`gScore`/`fScore`
Maps, Manhattan heuristic, 4-connected unit-cost grid. Walkability:
WATER blocked; GOLD/TREE blocked for non-workers; buildings blocked **only
if own-team and complete** (L371) — units path through enemy and
under-construction buildings. No diagonal movement, no corner-cutting issue,
no unit-unit collision/separation anywhere in the file, no path smoothing,
no repathing when the world changes.

Failure modes, in severity order:

1. **No-path ⇒ straight line through obstacles (the asked question: YES).**
   Exact fallback, L392–393:
   ```js
   // If no path, return empty (just move straight)
   return [];
   ```
   and the consumer, `updateMovement(dt)` L463–466:
   ```js
   // If no path or path done, move straight to target
   let targetX = this.targetX; let targetY = this.targetY;
   if (this.path && this.pathIndex < this.path.length) { …waypoint… }
   ```
   With an empty path the unit steps axis-dominantly (Manhattan) toward
   `targetX/targetY` at `speed*dt*2.5` with **no walkability check at all**
   in the movement step — through water, trees, gold, and buildings.
   Same behaviour after a valid path is exhausted short of the goal.
   Triggers: goal tile itself unwalkable (right-click water, footman sent
   to a tree, any unit sent to its own completed townhall tile — which is
   exactly what the gather-return leg does), goal enclosed, or iteration cap.
2. **Fractional start ⇒ goal never matched.** `start={x:this.x,y:this.y}`
   uses continuous coordinates; neighbours are `start±integer`, so all node
   coordinates keep the start's fractional offset, while the goal test is
   exact equality `current.x===goal.x && current.y===goal.y` (L349) against
   an integer tile. Units stop within Manhattan 0.1 of a target, not on it,
   so after the first move the start is fractional and A\* can essentially
   never terminate at the goal — it burns the iteration cap and returns
   `[]`, i.e. failure mode 1. A\* realistically works only for a unit's
   first command from its integer spawn.
3. **Iteration cap 500** (L334) on a 1,536-tile map: legitimate long routes
   (e.g. around the river) can exceed it and degrade to straight-line.
4. Performance shape: linear min-f scan + `open.some(...)` duplicate check
   (L382) ⇒ O(n²); fine at this scale, not a foundation to scale.
5. Arrival test conflates waypoint and goal: in `updateMovement`, if
   Manhattan distance to the *current waypoint* < 0.1 it fires the terminal
   action (idle / `gatherAction` / `buildAction`) regardless of
   `pathIndex`. Normally masked because `pathIndex` advances at d<0.3 after
   each step (L510), but a large `dt` step or spawning adjacent to a
   waypoint can trigger premature gather/build/idle.

### 1.4 Selection & commands — REAL basics, dead command modes

- Left-drag box select (screen-space test against `tileToScreen(u)-10`,
  L1226), single-click select (Manhattan <0.5 tile, L1247), human units
  only. No drag threshold — any mousemove creates a `selectionBox`, so a
  click with slight drift becomes a tiny box select. No shift-add, control
  groups, double-click-type-select, building selection, formation offsets
  (all selected units get the identical target tile and stack), queueing,
  stop/hold/patrol/attack-move.
- Right-click smart command `handleRightClick` L1274: enemy unit → attack;
  enemy building → plain `commandMove` (no damage ever — see §1.7);
  gold/tree → workers gather, others move; else move. No validation that
  the destination is walkable (feeds §1.3.1).
- Toolbar Select/Move/Attack buttons + keys 1/2/3 only set `currentCmd`
  (L1316–1328), which is **never read** anywhere else. Left click always
  selects; the advertised Move/Attack modes are flags, not systems.

### 1.5 Resource gathering & delivery — BROKEN (deposit unreachable)

State flow: `commandGather` L419 → state `gather`, path to resource tile →
arrival → `gatherAction()` L518: instantly sets `carryAmount=10` (no harvest
time, tile never depleted — infinite gold/wood), finds own completed
townhall, then:
```js
this.commandMove(th.x, th.y);   // L528 / L543 — clears gatherResource AND gatherTarget
this.state = 'move';            // redundant
this.gatherResource = 'gold';   // restored; gatherTarget stays null
```
On arrival at the townhall, state is `move`, so `updateMovement` sets
`state='idle'` (L478). `gatherAction` is only invoked from state `gather`,
and its deposit branch (L553, the `else` when `gatherResource` is neither
gold nor wood) is therefore **unreachable**: carried resources are never
credited, `carryAmount` is silently overwritten on the next gather, and the
auto-loop-back via `findNearestResource()` L574 (full-map scan, nearest by
Manhattan, no reachability check) never runs for the player. Orc workers
loop gather→return→idle→AI re-gather (L987) but likewise produce nothing.
Additional state bugs: `commandMove`/`commandAttack` don't clear
`buildingTarget`/`carryAmount`; interrupting a gather keeps the load forever;
`findNearestResource` ignores which resource was requested and whether the
tile is already targeted by another worker; multiple workers target the
same single tile with no occupancy limit.

### 1.6 Economy / population / production — shared pool, double-charging, dead queue

- **One global pool for both factions**: `gold=500, wood=300, foodUsed,
  foodCap` (L192–195). `updateAI` even aliases `orcGold=gold` with the
  comment "shared for simplicity" (L894) and then spends the real globals —
  the AI drains the player's treasury to build its army; any (hypothetical)
  orc deposit would credit the player. UI displays the shared pool.
- **Double charge**: train buttons and AI deduct at queue time (e.g.
  L1420 footman −60g) and `Building.update` deducts *again* at spawn
  (L745–747), with no affordability check at spawn — balances can go
  negative. Archer is charged 80g/20w twice.
- **Peasants never spawn**: queued at the townhall (L1410 player, L906 AI)
  but `Building.update` L734 only processes queues `if type==='barracks'`.
  The townhall queue fills (AI caps at 2, L905) and 100g is sunk. Worker
  count is frozen at the starting 2 per side.
- Population: `foodCap` recomputed every frame as
  `12 + 6×(complete farms of BOTH teams)` (L1040), overriding the init-time
  `foodCap += 12` bookkeeping. `foodUsed` counts both factions' units
  (L873+L882), is incremented at spawn (not queue), checked as
  `foodUsed >= foodCap` without adding the unit's cost (overshoot allowed,
  human queue unlimited), and **never decremented on death** — dead units
  permanently consume food. `Building.foodProvided` (L721) is unused.
- Production: barracks queue, 2.5s footman / 2.0s other, fixed rally
  `(x, y+1)` (may be water/tree/occupied; no rally control, no cancel, no
  progress UI). Costs: farm 80g, barracks 120g+50w, peasant 50g, footman
  60g, archer 80g+20w.

### 1.7 Building & combat — partial

- Building placement is not player-placed: farm/barracks buttons scan
  dx,dy ∈ [−2,2] around the townhall and take the first free grass tile
  (L1344/L1377); AI places at townhall+(2,2) only, and if occupied it never
  tries elsewhere. Single-tile footprint, no placement ghost/validation UI.
- Construction: worker `buildAction()` L593 adds `hp += 5` **per frame**
  (no `dt`) while standing within 0.1 tile — frame-rate-dependent build
  time (~0.5s for a farm at 60fps). `constructionProgress` unused.
  Under-construction buildings have hp=0 ⇒ `isAlive` false (L728) ⇒
  `Building.render` returns immediately: **invisible while building**,
  despite progress-bar code that can never be seen; likewise the AI's
  `orcBuildings` filter (`isAlive`) can't see its own incomplete barracks,
  so it re-attempts placement at the same blocked tile forever. If no idle
  worker exists, the building sits at hp=0 forever with no way to assign one
  later except the build command path (right-click doesn't offer it).
- Combat: `performAttack` L640 instant hitscan, damage
  `attack + rand(0..3) − 2`, 1s cooldown, Manhattan range (archer 4).
  `projectiles` array (L190) declared, never used — no projectiles.
  Buildings have no `takeDamage` and are never damaged: attack-building
  orders degrade to move orders (§1.4), so bases are indestructible and
  there is **no win/lose condition** anywhere.
- Chase is broken: `updateAttack` L609, when out of range, calls
  `commandMove(target.x,target.y)` which nulls `attackTarget`, then a
  `setTimeout(100ms)` sets `state='attack'` with
  `that.attackTarget = that.attackTarget` (no-op, L633) — next tick
  `updateAttack` sees no target and goes idle. Units walk to the target's
  *snapshot* position and stop.
- What actually makes combat happen is the global O(n²) auto-attack in
  `update` L1017: any two opposing units within Manhattan range hit each
  other on cooldown regardless of orders (including gathering/moving
  workers). No target acquisition priority, kiting, focus fire, armour,
  or strategic layer.

### 1.8 Autonomous faction (AI) — scripted thresholds, not strategy

`updateAI(dt)` L888, called when `gameTime % 0.5 < dt` (L1036;
frame-rate-sensitive gating). Orc-only, hardcoded: queue peasants to 4
(never spawn, §1.6); build one barracks at fixed offset if affordable
(spends shared pool); queue footmen to 8; if combat units >3, send all
idle/move combat units at the human unit closest to `combatUnits[0]`
(building target branch is dead code while any human unit lives, and is a
move order anyway); idle workers gather nearest resource (deposit broken).
No farms, archers, expansion, defence, retreat, scouting, difficulty, or
per-faction state. Combined with the off-screen base (§1.1), the "AI
opponent" is a timer that spends your gold and eventually walks a blob
toward you through whatever terrain the fallback crosses.

### 1.9 Copyrighted names/assets (strip for finished product)

Title/header/console: "WarCraft 2 Clone" (L6, L162, L1471). Faction/unit/
building vocabulary throughout: HUMAN/ORC teams, peasant/footman/archer,
townhall/farm/barracks, gold/wood/food economy naming. No ripped sprites —
all rendering is Canvas shapes + emoji — so the strip is naming/branding/
trade-dress (title, team and unit names, UI labels), not asset replacement.
Generic RTS mechanics (iso grid, A\*, gather loop) are not the issue.

---

## 2. Duke_Nukem.html

Header claim: "Duke Nukem 3D — Modular" (L6); comments name three modules
`duke_maps.js` (L237), `duke_characters.js` (L312), `duke_functions.js`
(L658).

### 2.1 Modular entity architecture — seams real, modules not

Everything lives in **one** `<script type="module">` (L235) with no
import/export; the three "modules" are comment banners. Coupling is via
shared globals: `castRay`/`movePlayer`/`updateAI`/`shoot` close over global
`player`/`sprites`; `isWall/isDoor/getWallType/setDoorOpen` close over the
mutable global `levelMap`; `Enemy.draw(ctx,...)` takes ctx as a parameter
(the cleanest seam). Entities are real classes — `Player` L316, `Enemy`
L357, `Pickup` L596 — plus a `createSprites()` factory L628 (5 enemies,
8 pickups, hardcoded spawns). There is no ECS, no entity registry beyond
the flat `sprites` array discriminated by `instanceof`, no event system.
The banner seams are, however, a sensible extraction map: map+collision /
entities+limbs / raycaster+loop+input. `cloneMap()` L307 exists but is
never called — which matters in §2.5.

### 2.2 Map representation — minimal grid, unused palette, enclosed pickups

`levelMap` L241: hardcoded 24×24 integer grid. 0=empty, 1=border wall,
4=four hollow 3×3 blocks near corners, 5=central 3×3 ring (the "doors").
`wallColors` defines types 1–5 but types 2 and 3 never appear in the map.
No sectors/heights/textures/door entities — a tile value is the whole
representation. Consequences: health/armor pickups at (4.5,4.5),(20.5,4.5),
(4.5,20.5),(20.5,20.5) sit in the sealed centres of the type-4 rings and are
**unreachable**; player spawn (12.5,12.5) is *inside* the east type-5 tile
of the central ring, and an enemy spawns at the identical coordinates
(L636) — see §2.4.

### 2.3 Procedural limb animation / trig locomotion — REAL, exact mechanism

`Enemy.updateLimbAngles(dt)` L396–437, state-driven, no keyframes/sprites:

- Phase: `walkPhase` initialised random (L374); in chase/attack,
  `walkPhase += dt * (speed*0.8) * 5` (L420) ⇒ ≈4.8 rad/s (pigcop,
  speed 1.2) / 6.0 rad/s (trooper, 1.5). Phase advances by *state*, not by
  actual displacement — a chase-blocked enemy against a wall still
  "walks"; conversely idle-wander teleports (§2.4) don't animate.
- Swing amplitude `0.35` rad, `0.45` in attack (L422).
  Legs anti-phase: `lLeg=sin(phase)*swing`, `rLeg=sin(phase+π)*swing`
  (L424–425). Arms counter-swing at 60% amplitude with phase offsets:
  `lArm=sin(phase+0.3π)*swing*0.6`, `rArm=sin(phase+1.3π)*swing*0.6`
  (L426–427).
- Attack raise: `attackTimer += dt`, `raise=min(1, attackTimer*3)`, arms
  blend toward −0.8 rad: `arm = -0.8*raise + arm*(1-raise)` (L429–434).
  `attackTimer` is reset only when shot (L988), not on state exit, so a
  re-entering attacker may start already raised.
- Idle sway: legs `±sin(timer*0.8)*0.03`, arms `0.1 ∓ sin(timer*0.6)*0.05`
  (L409–416); `timer` accumulates unconditionally, never reset.
- Death pose: fixed splay (±0.6 legs, ±1.2 arms, L400–406) — **unreachable**
  (§2.4).
- Rendering `Enemy.draw` L442: single-segment limbs (no knees/elbows/feet/
  hands), endpoints `anchor + (sin(angle)*len*0.4 [legs] / 0.6 [arms],
  cos(angle)*len)` — horizontal component foreshortened, i.e. a
  front-facing billboard gait, not side-profile locomotion. No body bob,
  lean, hip sway, or facing: eyes/snout/helmet are drawn identically from
  every direction. Player-side analogue is just weapon bob
  `sin(bobPhase)*4` (L815), `bobPhase += dt*12` while moving, decayed
  `*=0.95` per frame otherwise (frame-rate-dependent).

This is the most reusable idea in either file: a tiny deterministic
phase→joint-angle function, trivially portable to a gait system with
two-bone IK layered on top.

### 2.4 Enemy behaviour & state transitions — recomputed, not a state machine

`updateAI(dt)` L1023 overwrites `s.state` every frame from perception:
LOS sampled every 0.05 tiles out to dist<12 (`isWall` only, so doors are
transparent to sight); canSee ⇒ `attack` if dist<2.5 else `chase`, and
`lastSeen` updated; else if `seenPlayer && dist<8` ⇒ `chase` toward
`lastSeen`; else `idle` + `seenPlayer=false` (L1042–1052). No enter/exit
hooks, no hysteresis — state can flicker frame-to-frame at the LOS edge.
Being shot sets `state='attack'` (L987) but the next AI tick overwrites it
unless the player is visible and close, so damage doesn't reliably aggro.

- Chase: straight-line steering to player/lastSeen at `speed*dt*3`
  (3.6 / 4.5 tiles/s vs player 4.8), axis-separated point collision via
  `isWall` only — **enemies walk through closed doors**, no pathfinding,
  no separation (enemies stack), corner-stuck is expected.
- Attack: no movement in attack state; damage check `dist<3` every 1.2s,
  fixed 6 (pigcop) / 8 (trooper); armour reduction is flat
  `armor*0.5` with min 1 (L1076) — 25 armour already floors every hit to 1.
  `attackCooldown` only ticks inside attack state.
- Idle wander: `Math.random()<0.005` per frame ⇒ 0.3-tile **teleport**
  (L1096), frame-rate-dependent frequency, no walk animation.
- Death: `shoot()` sets `dead=true, state='death'` (L993), but `updateAI`
  `continue`s on dead enemies before `updateLimbAngles` and before
  `deathTimer += 1` (L1106–1107) — so the splay pose is never applied,
  `deathTimer` stays 0, and the corpse fade/removal in `draw`/visible-filter
  (`deathTimer>30`, L442/L763) never triggers: permanent standing corpses.
- Spawn overlap: pigcop at (12.5,12.5) = player spawn; dist 0 ⇒ immediate
  attack state and 1.2s damage ticks from t=0; sprite render skips
  dist<0.1 (L788) so the attacker is initially invisible.

### 2.5 Doors & collision — three inconsistent definitions of solid

Tile 5 is the door. `isWall` L276 returns `v!==0 && v!==5` — doors are
**not solid** for raycasting (invisible: no wall slice drawn), enemy LOS,
shooting LOS, or enemy chase. Only player movement and enemy idle-wander
additionally test `!isDoor` (L909–924, L1101), making doors solid solely to
the player's body. `E` probes one point 1.5 tiles ahead and
`setDoorOpen` L298 rewrites 5→0 permanently: no animation, no closing, no
key/lock, any of the 8 ring tiles opens; `E` isn't in the on-screen
controls hint (only console, L1278). `initGame` L1176 recreates player/
sprites but **does not restore `levelMap`** (`cloneMap` unused), so opened
doors stay open across restarts.

Player collision: point (no radius), axis-separated with a half-step
"slide" retry (L906–927), diagonal movement unnormalised (√2 faster),
forward 4.8 tiles/s, backpedal ×0.6, strafe = A/D and ←/→ (arrow keys do
not turn; `rotSpeed` L879 unused). No entity-entity collision — walk
through enemies; pickups collected on a 0.6-tile square test (L1119).
Mouse: pointer-lock yaw only, sensitivity 0.002, no pitch/jump/crouch;
the click that acquires pointer lock also sets `shootPressed` (L1240/L1253)
so entering the game fires a shot.

### 2.6 Procedural character viz & FP interaction

- Raycaster `castRay` L693: fixed-step marching `dist += 0.02` (not DDA),
  up to 20 tiles ⇒ up to ~1,000 `isWall` probes × 960 columns/frame.
  Fisheye corrected (`dist*cos(rayAngle-angle)`, L748), flat-shaded wall
  slices with distance alpha, side shading from a fractional-position
  heuristic (L707) rather than entry axis — shading is approximate/wrong
  at corners. Sky/floor are vertical gradients; no textures, floor/ceiling
  casting, or lighting model.
- Sprites: culled dist>16 or outside fov/2+0.3, painter-sorted far→near,
  projected with linear angle mapping `screenX=(norm/fov+0.5)*W` (L791,
  not tan-projection — edge distortion), size `H/dist*base*1.8` capped at
  0.8H, occlusion tested only at the sprite's centre column against
  `zBuffer` (L795) — whole sprite pops in/out at wall edges. Enemy viz is
  the procedural limb figure of §2.3 (ellipse torso, circle head,
  hat/helmet, glowing eyes, pig snout, health bar); pickups are emoji with
  render-time bob increment (frame-rate-dependent, only when visible).
  Weapon viewmodel is an emoji drawn on canvas *and* duplicated in the DOM
  `#weaponDisplay`; recoil is a CSS transform via `setTimeout`.
- Shooting `shoot()` L948: hitscan, nearest enemy within range whose
  bearing is within 0.15 rad (~8.6°, independent of distance/sprite size)
  with sampled LOS; shotgun is a single 35-damage pellet (no spread);
  **RPG (weapon 3) is unreachable** — `hasWeapon[3]` is never granted and
  no RPG pickup exists, despite stats/name/emoji/key-4/auto-switch code.
  Pistol is infinite-ammo; `player.ammo/maxAmmo` (L326) is a dead parallel
  counter (ammo pickups add to both it and the current weapon; it is never
  spent or displayed). Drops: 30% ammo, else 20%-of-remainder health.
  Win = all enemies dead; lose = hp 0; `R` restarts only from game-over
  (hint text implies always). HUD is DOM updated every frame.

### 2.7 Copyrighted names/assets (strip for finished product)

Title/console "Duke Nukem 3D" (L6, L1277), module banner names
`duke_*.js`, enemy types `pigcop`/`trooper` with "Pig Cop" kill message
(L994) and pig-cop visual design (snout + cop hat), catchphrases
"Hail to the king, baby!" (L229, L1147, L1182) and "It's time to kick ass
and chew bubble gum!" (L1160), weapon set naming (chaingun/RPG in this
combination). No ripped sprites/audio — rendering is shapes + emoji — so
again the strip is naming, character design, and quoted lines.

---

## 3. Destination modules in trigame_ascendant

Note: README/ARCHITECTURE describe `agents.py`, `animation.py`,
`renderer.py`, `ecs.py`, `procedural.py`, `scene.py`, `physics.py`,
`rng.py`, `mathcore.py`, `sanctum.py`, `web/index.html`, but the current
checkout contains only `__init__.py`, `__main__.py`, `adaptive.py` under
`trigame_ascendant/` — so most destinations below are *planned* modules to
land in (or restore), not existing files to extend. `tests/test_engine.py`
already imports from the planned modules, so it cannot pass against this
checkout as-is; that is a pre-existing repo-state fact, not caused by these
foundations.

| Foundation system | Destination | Port guidance |
|---|---|---|
| Iso projection + picking (Warcraft) | `renderer.py` (iso mode) + `mathcore.py` | Keep 2:1 math; define tile-centre convention; add camera transform (pan/zoom) and depth sort by x+y. |
| A\* (Warcraft) | `agents.py` | Do **not** port the fallback. Integer-grid nodes, heap open list, explicit `NoPath` result; movement layer must stop/repath, never straight-line. |
| Unit orders / selection (Warcraft) | `ecs.py` (components/systems) + `agents.py` (FSM) | Orders as data (move/attack/gather/build with explicit return-leg state); selection as a system, not DOM state. |
| Gather/deposit economy, production, population | new `economy.py` (or `sanctum.py`-style sim module) on `ecs.py` | Per-faction resource accounts; charge once at queue; reserve food at queue, release on death/cancel; resource nodes with finite amount. |
| Faction AI (Warcraft) | `agents.py` | Threshold script is a behaviour-tree seed only; needs per-faction state and a real strategy layer. |
| Map generation (Warcraft) | `procedural.py` + `rng.py` | Seeded RNG, connectivity validation, start-area clearing, guaranteed mine placement. |
| Grid map + doors (Duke) | `scene.py` / `procedural.py` + `physics.py` collision | One solidity definition shared by render/LOS/movement; doors as entities with open/close state, restored on reset. |
| Raycaster + sprite projection (Duke) | `renderer.py` (raycast mode) | Replace step-marching with DDA (ARCHITECTURE already specifies this); tan-projection; per-column sprite clipping. |
| Limb gait (Duke) | `animation.py` | Port phase→angle curves as `procedural_gait`; drive phase by ground speed/displacement; add two-bone IK for knees/elbows. |
| Enemy FSM / perception (Duke) | `agents.py` | Real FSM with enter/exit + hysteresis; LOS via shared grid query; chase via A\* not steering-only. |
| Player controller / weapons / pickups (Duke) | `ecs.py` + `physics.py` | Radius collision, normalised diagonals; weapon definitions as data; single ammo model. |
| Character viz (Duke) | `renderer.py` / `scene.py` materials | Keep procedural-figure idea, original silhouettes; strip pig-cop design. |

## 4. Verification tests to write with the port

Pathfinding / movement (Warcraft lessons):
1. Enclosed goal ⇒ `NoPath` returned and unit does not move (regression for
   the straight-line fallback); unit never occupies a water/blocked tile
   over a long simulated run with random orders.
2. A\* from a fractional position to an integer goal succeeds; repeated
   repathing after arrival keeps succeeding (fractional-start regression).
3. Long route around a river/barrier within iteration budget; path cost
   equals Manhattan optimum on an open grid; unwalkable goal handled
   explicitly (nearest-walkable or rejection, per design).
4. Iso round-trip: `screenToTile(tileToScreenCentre(t)) == t` for all
   tiles, with camera pan/zoom applied; whole map reachable/visible via
   camera bounds test.

Economy / production:
5. Full gather cycle: worker harvests, returns, faction balance increases
   by carry amount, worker loops or idles per order; interrupting mid-carry
   preserves or drops load per spec.
6. Faction isolation: AI spending never changes player balance (and vice
   versa); balances never go negative under queue spam.
7. Train worker from HQ and combat unit from barracks: exactly one charge,
   unit spawns after build time, food reserved at queue and released on
   death/cancel; population cap enforced including queued units.
8. Construction: building visible/targetable while incomplete, build time
   independent of frame rate (simulate at 30/60/120 Hz, same completion
   time), AI can complete its first barracks.

Combat / AI:
9. Chase: attacker follows a moving target and lands hits; building can be
   damaged/destroyed; win/lose triggers fire.
10. AI-vs-idle-player soak (seeded): AI economy grows, army produced,
    attack launched — with all assertions on the AI's own account.

Duke systems:
11. Gait: leg angles anti-phase (`lLeg ≈ -rLeg`), arm counter-swing,
    phase advance proportional to distance travelled (blocked enemy does
    not cycle), attack raise reaches target and resets on state exit,
    death pose applied and corpse removed after fade time.
12. Doors: closed door blocks movement, LOS, shots, and raycast (drawn);
    open door passes all four; reset restores initial door state; enemy
    pathing respects closed doors.
13. Collision: player radius prevents wall clipping at corners; diagonal
    speed equals cardinal speed; spawn points are in empty tiles and not
    co-located with enemies; all pickups reachable (flood-fill from spawn
    covers every pickup/enemy).
14. Perception/FSM: LOS blocked by wall ⇒ no aggro; damage aggros per spec;
    last-seen chase terminates; no state flicker at LOS boundary
    (hysteresis test).
15. Weapons: every weapon in the table is obtainable and fireable; ammo
    model single-sourced; shotgun spread if claimed.
16. Determinism: seeded map gen + fixed-timestep sim ⇒ identical outcomes
    across runs (aligns with ARCHITECTURE determinism principle); no
    `setTimeout`/wall-clock in simulation logic.

IP hygiene:
17. Grep gate over shipped code/assets for stripped terms (Warcraft, Duke,
    Nukem, pigcop, catchphrases, faction/unit names) — foundations/
    exempt as preserved originals.

---

# Static Audit — `foundations/Syndicate_Clone.html`

Scope: static grep/read only; HTML/JS not executed. File is 1,724 lines: CSS/DOM HUD (L1–258), one inline script (L260–1723). No external URLs, images, imports, audio, network, storage, workers, or crypto APIs were found.

## Executive verdict

This is a small canvas tactical-shooter prototype — 3 player agents vs. 14–21 enemies, straight-line movement, nearest-target enemy AI, projectile combat, health/shield pickups, score/mission counter — wrapped in 48 grandiose approach names. **The `APPROACHES` object (L287–348) is never consulted by any code path.** Every one of the 48 keys occurs exactly once in the file (its own declaration); the object is only re-exported for debugging at L1722 (`window.__SYNDICATE`). Toggling any flag changes nothing. The header claim “48 Novel Alien-Tier Approaches Active” (L266, L1718) is therefore unsupported: **0 of 48 are implemented as named.** A handful coincide partially with generic mechanics that exist for other reasons (fixed timestep, stochastic loot drops, HP colour thresholds); several are display-only scalar/visual proxies (`sophia`, `erd`, `entropy`, “efficiency”, entanglement dots); the rest are flag-only.

Worse, the core play loop appears broken by a coordinate-scale mismatch (see Isometric rendering): world coordinates are ~0–1000, but `isoToScreen` multiplies them by tile factors 32/16, placing spawned agents thousands of pixels off-canvas, while mouse picking returns tile-scale coordinates (~0–30) that can never select an agent at (150,150). As shipped, this is a HUD over an empty grid with invisible combat, not a playable Syndicate-like.

### Classification definitions

- **Implemented** — code actually performs the named technique.
- **Partially implemented** — an identifiable subset/generic substrate performs part of it; the defining technique is missing.
- **Simulated** — a display/scalar/visual proxy stands in for it; no functional effect (or effect unrelated to the name).
- **Conceptual** — flag plus thematic scalar/field/comment only; no behaviour.
- **Absent** — flag only; no code or substrate in that domain at all. (Groups L303/L308/L313 are even commented “(simulated)”, but nothing is simulated — there is no networking/crypto/audio code to simulate with.)

### Counts (must sum to declared)

Declared: **48** (verified: 48 keys, L289–347, in 12 groups of 4).

| Classification | Count |
|---|---:|
| Implemented | 0 |
| Partially implemented | 5 |
| Simulated | 5 |
| Conceptual | 10 |
| Absent | 28 |
| **Total** | **48** |

## The 48 declared approaches

Evidence shorthand: “flag only” = the key occurs once (declaration) and is never read; line refs point at the nearest related code, if any.

| # | Approach (line) | Class | Evidence |
|---:|---|---|---|
| 1 | `ENTANGLED_PHOTON_FIELD` (289) | Simulated | Faint drifting dots labelled “Quantum Entanglement visual” L1678–1691; `entanglementId` minted L458, copied to bullets L936, never read. No field/photon model. |
| 2 | `ADAPTIVE_MESHLET_DEFORM` (290) | Absent | Flag only. No meshes; entities are canvas ellipses (Agent.draw L685ff). |
| 3 | `HYSTERESIS_SHADOW_STAB` (291) | Partially implemented | Static ellipse blob shadows L688–692, L852–856. No hysteresis, stabilisation, shadow map, or temporal filtering. |
| 4 | `HYPERSPECTRAL_LOD` (292) | Absent | Flag only. No LOD tiers; every alive entity is drawn every frame (render L1580–1628). |
| 5 | `LAGRANGIAN_COHERENT_SUBSTEP` (294) | Partially implemented | Real fixed-step accumulator: `STEP=1/60`, `loop` L1695–1707. But integration is explicit Euler/kinematic (L586, L944); nothing Lagrangian or coherence-preserving; no spiral-of-death cap. |
| 6 | `NEURAL_VISCOSITY_SCALING` (295) | Simulated | Particle velocity damping `vx*=0.98` per tick L1026–1027 is the only viscosity-like term. No neural model, no scaling law. |
| 7 | `ORTHOGONAL_COLLISION_DAMP` (296) | Conceptual | Only circle distance hit test L955 and world clamp L613–614. No collision response, penetration resolution, or orthogonal decomposition/damping. Units pass through each other. |
| 8 | `FRACTAL_WIND_SHEAR` (297) | Absent | Flag only. No wind/force field anywhere. |
| 9 | `ADVERSARIAL_IMITATION_META` (299) | Absent | Flag only. Enemy AI is nearest-target + wander (L544–579); no learning/imitation. |
| 10 | `STOCHASTIC_THREAT_VECTOR` (300) | Partially implemented | Enemy threat choice = nearest opponent in sight range with LOS (L546–563) plus RNG wander (L567). No threat scoring, vector, prediction, or weighting. |
| 11 | `COGNITIVE_LOAD_BALANCING` (301) | Simulated | `sophia` scalar EMA-adjusted L1412–1420; affects only a 2px dot's alpha (L783). No load measurement or balancing. |
| 12 | `EMERGENT_FLOCKING_HIERARCHIES` (302) | Absent | Flag only. No separation/cohesion/alignment, formations, or hierarchy; selection is always a singleton (L1311, L1335). |
| 13 | `SPACETIME_ROLLBACK_FABRIC` (304) | Absent | Flag only (group mislabelled “simulated”, L303). No snapshots, rollback, or networking. |
| 14 | `PREDICTIVE_ENTROPY_COMPRESSION` (305) | Conceptual | `game.entropy` scalar drift L1525–1526, never read, never displayed. No prediction or compression. |
| 15 | `DISTRIBUTED_CONSENSUS_LATENCY` (306) | Absent | Flag only. Single-player, no peers/protocol. |
| 16 | `MULTIVERSE_STATE_RECONCILIATION` (307) | Absent | Flag only. One mutable global `game` (L351–371). |
| 17 | `POST_QUANTUM_LATTICE_OBF` (309) | Absent | Flag only. No crypto/obfuscation code. |
| 18 | `BEHAVIORAL_ENTROPY_SIGNATURES` (310) | Conceptual | `entropy` scalar (L1525) + random `entanglementId` (L458) are thematic tokens; no behavioural signature is computed or checked. |
| 19 | `ZERO_KNOWLEDGE_PROOF_OF_PLAY` (311) | Absent | Flag only. No proofs. |
| 20 | `DYNAMIC_HASH_CHAIN_AUTH` (312) | Absent | Flag only. No hashing/auth; `entanglementId` is `(rng()*1e9).toString(36)`, not a hash chain. |
| 21 | `CHAOTIC_RESONANCE_FIELD` (314) | Absent | Flag only. No audio code at all. |
| 22 | `DOLBY_ATMOS_NEURAL_DECOMP` (315) | Absent | Flag only; also a third-party trademark in the name (see Copyright). No audio. |
| 23 | `PREDICTIVE_ACOUSTIC_OCCLUSION` (316) | Absent | Flag only. No audio/occlusion. |
| 24 | `INFINITE_WAVELET_GRANULAR` (317) | Absent | Flag only. No audio synthesis. |
| 25 | `RECURSIVE_DIMENSIONAL_EROSION` (319) | Absent | Flag only. `generateLevel` L1165–1226 places units/pickups by rejection sampling; no terrain/erosion. |
| 26 | `BIO_MIMETIC_SPORE_COLONIZATION` (320) | Absent | Flag only. No growth/colonisation system. |
| 27 | `TENSOR_FIELD_BIOME_BLENDING` (321) | Absent | Flag only. Three hard-coded ambient glow spots L1563–1576; no biomes/fields. |
| 28 | `HOLOGRAPHIC_NOISE_INVERSION` (322) | Absent | Flag only. Only noise source is the seeded RNG (L374–377); no noise field/inversion. |
| 29 | `PREDICTIVE_IK_FLOW` (324) | Absent | Flag only. No skeleton/IK; body is ellipse + head circle + weapon line (L699–738). |
| 30 | `MUSCLE_TISSUE_DYNAMIC_RELAX` (325) | Absent | Flag only. No tissue/muscle model. |
| 31 | `PHASE_ALIGNED_MOTION_BLEND` (326) | Conceptual | `bobPhase` increments L521 but is never used in draw; angle snaps instantly (L588, L603). No blending. |
| 32 | `SKELETAL_EIGENBASIS_COMPRESS` (327) | Absent | Flag only. No skeleton or compression. |
| 33 | `NEURO_ADAPTIVE_LAYOUT_FORECAST` (329) | Conceptual | One static responsive CSS breakpoint L184–215; HUD rebuilt per tick. No forecasting/adaptation to user. |
| 34 | `SUBCONSCIOUS_GAZE_PATH` (330) | Absent | Flag only. Mouse position tracked (L1286–1295) for picking only; no gaze model. |
| 35 | `DYNAMIC_READABILITY_THRESHOLD` (331) | Partially implemented | HP colour thresholds (>60/>30%) L765, L1256; responsive font/HUD scaling L184–215. No measurement-driven dynamic adjustment. |
| 36 | `HAPTIC_VECTOR_MESH_RENDERING` (332) | Absent | Flag only. No vibration/gamepad/haptics API. |
| 37 | `HOLOGRAPHIC_MEMORY_PAGING` (334) | Absent | Flag only. Plain JS arrays; no paging. |
| 38 | `PREDICTIVE_PREFETCH_MANIFOLDS` (335) | Absent | Flag only. Zero assets to prefetch. |
| 39 | `GARBAGE_COLLECTION_TIME_DILATION` (336) | Conceptual | Per-tick `Array.filter` churn (L1436, L1442, L1468, L1485) is the opposite of GC control; fixed step is not time dilation. |
| 40 | `ASSET_ATOMIC_STREAMING` (337) | Absent | Flag only. No assets/streaming. |
| 41 | `QUANTUM_ANNEALED_CULLING` (339) | Conceptual | Painter sort by `y` L1611; no frustum/occlusion culling (off-canvas entities still “drawn”), no annealing. |
| 42 | `SUPERPOSITION_STATE_AI` (340) | Simulated | Single string FSM state (`idle/move/attack/chase`, L441) + decorative `sophia` dot. No superposition of states. |
| 43 | `ENTANGLED_NETWORK_SYNC` (341) | Conceptual | `entanglementId` copied Agent→Bullet (L458→L936), never read; no network/sync. |
| 44 | `BELL_INEQUALITY_PHYSICS_CHECKS` (342) | Absent | Flag only. No such check; physics is kinematic. |
| 45 | `DYNAMIC_NASH_EQUILIBRIUM_SCALING` (344) | Simulated | `sophiaAdjust = clamp(1 − ratio*0.08)` from alive-count ratio, EMA into `a.sophia` L1412–1420 — which changes no stat, behaviour, or difficulty. No game-theoretic equilibrium. |
| 46 | `ELO_TENSOR_FLOW_ADAPTATION` (345) | Conceptual | `score/kills/exp` counters L455–457, incremented L662–664; `level` never changes. No Elo rating or tensor anything. |
| 47 | `STOCHASTIC_LOOT_ENTROPY` (346) | Partially implemented | Real stochastic loot: 15% health/shield pickup drop on death L676–679, plus 6 seeded pickups L1215–1220. No entropy model; `dropRate` field (L811) is dead. |
| 48 | `AGGRO_MANIFOLD_PREDICTION` (347) | Conceptual | `this.aggro = null` L446 is never read/written again; targeting is nearest-only. No aggro table/prediction. |

## System-by-system audit

### Multi-agent tactical control
- 3 player agents spawn at fixed positions (L1178–1189) with fixed weapons pulse/shotgun/laser; 14–21 enemies (`14+floor(rng()*8)`, L1195) of types cycling deterministically `types[i % 7]` (grunt×5/heavy/sniper, L1196–1204).
- `game.selected` is an array and order-issuing loops over it (L1390–1399), but every selection path assigns a singleton: LMB nearest within 60 (L1302–1316), keys 1–4 (L1332–1340, though only 3 agents exist), Space cycles (L1355–1368). No shift-add, drag-box, control groups, formations, queued orders, stances (hold/fire-at-will), or focus-fire. The multi-select machinery is vestigial.
- Orders: RMB on enemy → `state='attack'`, target=enemy; RMB elsewhere → `state='move'`, target=point (handleRightClick L1375–1404). Q/W rotate `angle` by ±0.2 (L1341–1350) but movement/attack immediately overwrite angle; R restarts (L1351–1354). `game.paused` exists (L362) but nothing toggles it. No lose state: if all agents die, mission never fails; camera falls back to `centerCamera`.
- Player agents never auto-acquire: `Agent.findTarget` (L481–496) is dead code (defined, never called). An idle agent under fire does nothing unless ordered. Enemies auto-acquire (below), so the tactical burden is asymmetric by accident, not design.

### Squad behaviour / enemy AI
- One shared FSM in `Agent.update` (L515–615): `idle/move/attack/chase`, with `target` overloaded as entity *or* point (wander/patrol/move assign plain `{x,y}`, L568, L830, L1395; chase/attack guard on `target.alive`, which is `undefined` for points).
- Enemy branch (L544–579): nearest opponent within `sightRange` with LOS → chase until `< attackRange`, then attack; `alertTimer=2s` on sighting; while alerted and targetless, 2%-per-tick chance to wander to a random point ±200. No squad coordination, cover use, suppression, flanking, or target sharing — each enemy is independent.
- `Enemy.update` (L818–846) adds patrol (idle >2–5s → move to random point; threshold `2+rng()*3` is re-rolled every tick, so patrol timing is memoryless) and health-based flee — **flee is broken**: it sets `state='flee'` *after* `super.update` has already moved/acted, the movement switch (L582–610) has no `flee` branch, and next tick the enemy-AI branch overwrites the state. Retreat never moves the unit. Patrol moves are likewise cancelled when `alertTimer` expires (L575–578 forces idle/target=null).
- Movement is straight-line steering at `speed*dt*60` (≈168 px/s for agents, L586), clamped to [20,980]×[20,620] (L613–614). `path/pathIdx` (L439–440) are dead; no pathfinding, obstacle avoidance, separation, or unit collision — squads stack on one point.

### Isometric rendering — broken scale (critical)
- `isoToScreen(tx,ty,z)` L404–411: `x=(tx−ty)*32 + 500 − cam.x`, `y=(tx+ty)*16 − 2z + 320 − cam.y`. This is a 2:1 tile projection expecting tile coordinates (~0–30), but entities live in pixel coordinates (agents ~150,150; clamp 980×620; spawns to 850×540).
- Worked example (static arithmetic): agents (150,150),(180,170),(140,190) → `centerCamera` (L1228–1242) sets camera ≈ (56.7, 170). Agent 1 projects to x=443, **y=300*16+320−170=4950** — far below the 640px canvas. Camera follow (L1512–1519) mixes unscaled world coords into the same subtraction and cannot fix a 16× scale error. Essentially all entities render off-canvas.
- Inverse `screenToIso` L413–421 returns tile-scale coords (canvas centre ≈ (6.2, 4.4)), so LMB selection (radius 60 around a ~150,150 agent, L1304–1310) can never hit, and RMB move orders target ~(0–30, 0–30), i.e. the clamp corner (20,20). Input and rendering are mutually consistent with each other but inconsistent with the simulation's coordinate scale.
- Ground is not isometric at all: screen-space orthogonal grid lines every 64px with camera-modulo offset (L1534–1560), radial gradient, 3 static glow spots. No tiles, buildings, terrain, or obstacles exist in the world.
- Depth: drawables sorted by world `y` only (L1580–1611), not iso depth `x+y`; `z` is always 0 except pickup bob passed as z (L1063). Sprites are ellipses/circles/lines with blob shadows, HP/shield bars, ID labels (Agent.draw L685–790, Enemy.draw L849–920). Canvas is fixed 1000×640 with CSS scaling (L36–45, L184–215).

### Seeded RNG
- Park–Miller Lehmer generator: `seed = seed*16807 mod 2147483647`, output `(seed−1)/2147483646` (L374–377), plus `rngRange/rngInt` (L379–381). Initial seed hard-coded 1337 (L369).
- Determinism caveats: `generateLevel` never reseeds, so R-restart continues the sequence (only a fresh page load reproduces the first level); a single global stream is consumed by spawning, combat spread, particles, patrol thresholds, and wander rolls, so any extra draw desynchronises everything downstream; per-tick probability rolls (wander 0.02, patrol threshold) make outcomes tick-count-dependent (mitigated only by the fixed step). No substreams, state save/restore, or seed parameter. `rngInt` is used once (celebration colour, L1502).

### Entity management
- Plain arrays on global `game` (L351–371): agents/enemies/bullets/particles/explosions/pickups. Classes reach back into the global (`game.bullets.push` in `fire`, L627/L634; `game.score` in `takeDamage`, L662) and the DOM (`generateLevel` L1213) — no separation of simulation/render/UI.
- `MOG.MAX_ENTITIES=256` (L282) is never enforced; particles are unbounded and long-lived (see Combat). Dead agents/enemies are retained forever (filtered only by `alive` checks); bullets/particles/pickups/explosions are `filter`-reallocated each tick (L1436–1485). No pooling, spatial index, or stable IDs (`id` duplicates across teams; `entanglementId` is random and unused).
- Per tick, each unit receives a fresh `[...agents, ...enemies]` spread (L1421, L1426) and LOS scans it — O(n²·21) distance checks per tick at n≈24, fine at this scale, but the pattern won't scale to the claimed 256 entities.
- `Explosion` class (L1091–1162) and its damage loop (L1470–1485) are dead: nothing ever constructs an Explosion (rockets included).

### Target selection
- Enemies: nearest alive opponent with `d < sightRange` **and** LOS, re-evaluated every tick (L546–563) — no stickiness/hysteresis (target can flip-flop between equidistant agents), no threat/health/distance weighting, no focus-fire coordination.
- Player agents: only the RMB-designated target; dropped if dead or beyond `1.5×sightRange` (L526–542). `findTarget` (nearest+LOS, L481–496) exists but is never called.
- Range incoherence: engagement uses `attackRange` (agent 200; sniper 350/heavy 150/grunt 220, L800–803) and chase stops at `0.7×attackRange` (L595), while weapon `range` values (200–400, L473–476) are never read. A laser agent (weapon range 400) still closes to 200; a sniper (attackRange 350, laser) fires projectiles that die after ~400px of travel at best (below).

### Line-of-sight — exact check and its flaw
`Agent.hasLineOfSight(target, entities)` L498–510, verbatim logic:

```js
const steps = 20;
for (let i = 0; i <= steps; i++) {
  const t = i / steps;
  const cx = this.x + (target.x - this.x) * t;
  const cy = this.y + (target.y - this.y) * t;
  for (const e of entities) {
    if (e === this || e === target) continue;
    if (e.alive && v2dist({x: cx, y: cy}, e) < 8) return false;
  }
}
return true;
```

Flaws vs. proper obstruction:
1. **Wrong occluders.** Comments claim “raycast against terrain/buildings” (L499, L505), but there is no terrain/building data; the only blockers are other *units* (friend or foe). A squadmate standing on the line blocks sight; a (nonexistent) wall would not. Cover play is impossible.
2. **Fixed 8px blocker radius** regardless of unit `size` (10–16), height, or posture; no partial cover/accuracy modifier — binary only.
3. **Sampling gaps.** 21 samples over up to 400px (sniper sight) = 20px spacing > 16px blocker diameter, so a unit can sit between samples and be missed (tunnelling); conversely endpoints are sampled (i=0, i=20), so a third party within 8px of shooter or target blocks LOS even if not between them.
4. **No height/z**, no grid DDA / segment-vs-AABB/circle exact test, no caching — recomputed per candidate per tick.
5. **Projectiles ignore it entirely**: `Bullet.update` (L939–974) only tests distance to opposing units, so shots pass through the very units that block LOS and hit whoever is first in array order within `size+bullet.size`.

Proper replacement: segment vs. obstacle set (grid DDA over a tile/height map, or exact segment-circle/AABB tests against cover geometry with height), excluding friendly-unit occlusion (or modelling it as a hit-chance modifier), with swept projectile collision against the same occluders.

### Character progression
- `kills/exp/level` fields (L455–457): kill grants attacker `exp+=15`, `kills++`, score `10+2×victim.level` (L660–665) — but `level` is never incremented or read elsewhere (enemy level is always 1, so every kill scores 12), no thresholds, stat growth, abilities, or persistence. Mission completion adds flat +100 (L1494). Progression is counters only.

### Combat state
- Weapons table in `getWeapon` L471–479 (pulse/shotgun/rocket/laser: dmg/rate/range/spread/speed). Only `dmg/spread/speed/color/size` are used; **`rate` and `range` are dead** — cooldown is `this.fireRate` (agent 0.2s flat; enemy by type, L608, L801), so laser (rate 0.08) and rocket (0.9) fire at the owner's generic rate. `this.damage` (L450, L800, scaled L1208) is likewise never used for damage.
- `fire` L617–645: shotgun = 7 pellets at half damage; others single projectile with uniform spread. Rocket has no AoE (Explosion never spawned); laser is a fast projectile, not hitscan.
- **Unit inconsistency (critical):** bullets move `vx*dt` with `vx=dir*speed` (L927, L944) → pulse travels 10px/s for `life=2s` (L934) ≈ 20px total, vs. attackRange 200. Units move `speed*dt*60` (L586). Particles get frame-scale velocities (2–5) and frame-scale lifetimes (8–40) but are integrated in seconds (L1021–1027): they drift ~px/s and live 8–40 *seconds*, accumulating unboundedly. Combat as written is point-blank only.
- Damage: shield absorbs 60% of each hit until depleted, remainder to health (L647–656); no armour, resistances, crits, falloff, friendly fire (bullet targets are opposing team only, L953), or damage-over-time. `stunTimer/invuln` (L453–454) are decremented/checked but never set. Death: particles, 15% pickup drop, score/exp (L657–680). Explosion damage (dead code) would hit enemies only, attacker=null, no credit (L1473–1482).

### Tactical UI
- DOM HUD: squad HP chips (name + bar), selected weapon name, score (L232–257); mission banner with remaining count (L224–226); transient status line (L228, showStatus L1274–1283); controls hint (L255–257) — inaccurate: “1-4 Agents” for 3 agents, Q/W “Rotate” is cosmetic.
- Canvas overlays: selection ring + ▼ marker (L753–761, L1631–1639), HP/shield bars and ID labels per unit, remaining-hostiles pill (L1667–1676, duplicating the DOM counter), mouse-down crosshair ring (L1657–1665), and a fake “MOGOps Ξ efficiency” readout `0.9 + aliveAgents/3*0.05` capped 0.999 (L1642–1654) — a display proxy, not a measurement.
- Missing: drag-select, minimap, order/waypoint markers, stance/weapon-switch controls, pause, numeric HP/shield, enemy inspection, damage feedback beyond hit-flash. `updateSquadDisplay` rebuilds DOM via `innerHTML` **every tick** (L1521; 60×/s) and `objCount` is written every tick (L1489) — wasteful and layout-thrashing.

### Health / shield / equipment
- Agent: 100 HP / 50 shield; enemy by type: grunt 80/20, heavy 120/40, sniper 60/10 (L429–432, L797–809), enemy HP scaled ×1.15 at spawn (L1206–1207: `1+agents.length*0.05` with 3 agents; the parallel damage scaling L1208 is inert since `damage` is unused).
- Shield: 60% absorption, no regeneration/delay; health: no regen. Pickups restore +30 HP or +30 shield, capped (L1450–1456); 6 pre-placed + drops. Pickup `type:'weapon'` has label/colour (L1052–1053) but is never spawned and the pickup handler would consume it with no effect (L1447–1467).
- Equipment: `weapons` list (L435) and `weaponIdx` (L436, L1187) are dead — no switching, ammo, reload, inventory, armour, or mods. Each unit's weapon is fixed at spawn.

### Adaptive parameters
- `MOG` constants (L276–284): only `EFFICIENCY_TARGET` is ever read (console log L1717). `SOPHIA_POINT/ENTANGLEMENT_BUDGET/ERD_BASE/GOLDEN_RATIO/MAX_ENTITIES/TICK_RATE` are decorative (tick is hard-coded `STEP=1/60`, L1695).
- Per-unit `sophia` (agents 0.65–0.75, enemies 0.3–0.6) and `erd` (L460–461, L813–814) feed only dot alpha/visibility (L783, L913–914). The “dynamic difficulty” EMA (L1412–1420) writes `sophia` and nothing else — enemy stats, counts, and behaviour never adapt. `game.entropy` (L1525–1526) is written, clamped, never read. There is no frame-time adaptation in this file (contrast the real controller in `trigame_ascendant/adaptive.py`).

## Copyrighted / third-party names

- **“SYNDICATE”** — title (L6), header (L265), status/console strings (L1713, L1716), `window.__SYNDICATE` (L1722), and the filename itself (`Syndicate_Clone.html`) evoke Bullfrog/EA's *Syndicate* (1993) tactical squad game, whose core loop (isometric, multi-agent, RMB orders) this clones. No Bullfrog/EA names, copied text, art, audio, or assets were found in-file; all drawing is procedural canvas shapes and names are generic (agent/grunt/heavy/sniper, pulse/shotgun/rocket/laser). For any finished product: rename title/file/namespace and avoid Syndicate trade dress.
- **`DOLBY_ATMOS_NEURAL_DECOMP`** (L315) embeds Dolby's trademark; remove.
- “MOGOps / Sophia / ERD” (L266, L275ff) have unknown provenance in-file; treat as project-internal jargon, not verified terminology, and don't market them as measured systems.
- (Not legal advice; flagging names to strip, per foundation-preservation rules the original stays unmodified.)

## Suggested destination modules + tests

Existing package reality: only `trigame_ascendant/adaptive.py` is present on disk; `__init__.py`/`tests/test_engine.py` already reference the planned `agents, animation, assets, ecs, integrations, mathcore, physics, procedural, renderer, rng, sanctum, scene` modules. Map this foundation onto those, plus two new modules for what has no home:

| Foundation element | Destination | Notes |
|---|---|---|
| Lehmer RNG, spawn randomness | `trigame_ascendant/rng.py` | Named substreams (spawn/combat/loot/patrol), explicit reseed per mission, state snapshot. |
| Vec2 helpers, iso projection/inverse, segment tests | `trigame_ascendant/mathcore.py` | Single coordinate convention (world units), `iso_project`/`iso_unproject` exact inverses; segment-circle/AABB. |
| FSM, target selection, LOS, patrol/flee, formations | `trigame_ascendant/agents.py` | LOS vs. cover geometry (grid DDA), target stickiness/hysteresis, working flee/patrol, separation steering. |
| Selection, orders, squad control, mission state | `trigame_ascendant/tactical.py` *(new)* | Multi-select/box-select, control groups, order queue, stances, win/lose. |
| Weapons, projectiles, health/shield, pickups, progression | `trigame_ascendant/combat.py` *(new)* | Weapon rate/range actually honoured, swept projectile collision, rocket AoE, shield regen rules, XP/level thresholds, equipment slots. |
| Entity arrays, caps, pooling | `trigame_ascendant/ecs.py` | Enforced entity/particle caps, object pools, spatial hash for target/LOS queries. |
| Level generation (spawns, types, pickups) | `trigame_ascendant/procedural.py` | Seeded, validated spawn separation, difficulty parameters explicit. |
| Iso rendering, painter sort, culling, HUD data | `trigame_ascendant/renderer.py` (+ web runtime) | Correct iso scale, `x+y` depth, real frustum culling; HUD updates on change, not per tick. |
| Particles/explosions | `trigame_ascendant/physics.py` | Consistent SI-ish units (per-second velocities/lifetimes), bounded pools. |
| Difficulty adaptation (sophia/entropy idea) | `trigame_ascendant/adaptive.py` | Separate difficulty controller from quality controller; bounded, observable effect on named parameters — or delete the claim. |
| Networking/crypto/audio/streaming approaches (13–24, 37–40) | `trigame_ascendant/integrations.py` | Interface slots that fail loudly until real; **remove from any capability list** until implemented+tested. |
| The 48-flag registry itself | `docs/CAPABILITY_MATRIX.md` gate | No approach may be advertised unless a test exercises it; flags must gate real code or be deleted. |

Suggested tests (`tests/test_tactical.py`, `tests/test_combat.py`, additions to `tests/test_engine.py`):

1. **Iso round-trip & visibility**: `iso_unproject(iso_project(p)) == p`; spawned squad projects inside the viewport; screen-centre pick selects the centred agent.
2. **LOS**: wall segment blocks, thin blocker between old sample points still blocks (exact test), friendly unit does not block, endpoint-adjacent third party does not block, projectile is stopped by the same wall.
3. **Target selection**: nearest-in-sight chosen; sticky target not dropped for a marginally closer enemy; out-of-sight/out-of-range target dropped; player auto-acquire per stance.
4. **Squad control**: box-select selects all enclosed agents; group move preserves formation offsets; queued orders execute in order; dead agent removed from selection/groups.
5. **FSM**: patrol moves and returns; flee actually increases distance from threat and exits on recovery; chase stops at weapon range, not a hard-coded fraction.
6. **Combat units**: bullet range ≈ weapon range (speed×life), fire interval = weapon rate, shotgun pellet count/damage, rocket AoE damages all in radius with falloff, shield absorbs 60% then depletes, pickup caps at max, weapon pickup switches/equips.
7. **Progression**: XP threshold levels up and applies the stated stat change; score formula matches spec.
8. **Determinism**: same seed + same orders ⇒ identical end state; restart with same seed reproduces level; loot stream independent of particle draws.
9. **Bounds**: entity/particle caps enforced under sustained fire; fixed-step accumulator drops excess time instead of spiralling.
10. **Adaptive honesty**: difficulty controller changes a named parameter within stated bounds in response to performance input — and a registry test asserting every advertised approach name maps to an existing, tested implementation (this file would currently fail 48/48).

## Bottom line

Keep as a preserved foundation/reference for the *shape* of a squad-tactics loop (selection, RMB orders, FSM states, weapon table, shield absorption, loot drops, fixed timestep). Do not port its coordinate math, LOS, unit conventions, or any of the 48 approach claims. Rebuild those in `agents/tactical/combat/mathcore` with the tests above; strip “Syndicate” and “Dolby” naming from anything shipped.
