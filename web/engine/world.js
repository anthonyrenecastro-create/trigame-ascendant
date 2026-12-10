// Ascendant Sanctum demonstration world — one persistent World shared by
// every camera perspective. Monumental hall, energy core + rings,
// recursive towers, FBM terrain, animated biomechanical figures
// (procedural limb FK), A*-driven agents, bounded particles, an operable
// spacecraft entity, and a small strategic settlement.

import { World, material } from './scene.js';
import * as geo from './geometry.js';
import { astar } from './nav.js';
import { createRng, qAxisAngle, qMul, clamp } from './math.js';
import { proceduralTextureRef } from './textures.js';
import { sanctumAtlasAlbedo, sanctumAtlasNormal } from './materials.js';
import {
  buildCharacter, characterRigPreset, getCharacterController,
  attachCharacterController,
} from './characters.js';

const procMap = (kind, channel, opts = {}) =>
  proceduralTextureRef(kind, channel, { width: 256, height: 256, ...opts });

export const SANCTUM_GRID = [
  '###############',
  '#.............#',
  '#.##.......##.#',
  '#.............#',
  '#....##.##....#',
  '#.............#',
  '#.##.......##.#',
  '#.............#',
  '###############',
];
const CELL = 1.1;
export const cellToWorld = (cell) => [(cell[0] - 7) * CELL, 0, (cell[1] - 4) * CELL];
export const worldToCell = (x, z) => [Math.round(x / CELL) + 7, Math.round(z / CELL) + 4];

// Wave 1 material palette: layered procedural surfaces (stone grain and
// seams, brushed metal, crystal facets, terrain strata, foliage clusters,
// flowing energy) over an original violet / gold / crimson / teal scheme.
const MAT = {
  stone: material({ name: 'stone', surfaceStyle: 'stone',
    baseColor: [0.47, 0.44, 0.59], secondaryColor: [0.25, 0.23, 0.38],
    detailStrength: 0.78, detailScale: 0.55, roughness: 0.82,
    reflectionStrength: 0.18, outlinePixels: 1.25,
    maps: { albedo: sanctumAtlasAlbedo('stone'),
      normal: sanctumAtlasNormal('stone'),
      ao: procMap('carved-stone', 'ao', { seed: 11 }),
      height: procMap('carved-stone', 'height', { seed: 11 }) },
    parallaxSteps: 6, heightScale: 0.025 }),
  dark: material({ name: 'dark', surfaceStyle: 'stone',
    baseColor: [0.31, 0.29, 0.45], secondaryColor: [0.16, 0.15, 0.29],
    detailStrength: 0.72, detailScale: 0.62, roughness: 0.86,
    reflectionStrength: 0.14, outlinePixels: 1.2,
    maps: { albedo: sanctumAtlasAlbedo('stone'),
      normal: sanctumAtlasNormal('stone') } }),
  pale: material({ name: 'pale-stone', surfaceStyle: 'stone',
    baseColor: [0.63, 0.59, 0.71], secondaryColor: [0.38, 0.35, 0.50],
    detailStrength: 0.62, detailScale: 0.5, roughness: 0.78,
    reflectionStrength: 0.22,
    maps: { albedo: procMap('marble', 'albedo', { seed: 107 }),
      normal: procMap('marble', 'normal', { seed: 107 }) },
    mapStrengths: { normal: 0.45 } }),
  floor: material({ name: 'plaza-floor', surfaceStyle: 'stone',
    baseColor: [0.36, 0.34, 0.50], secondaryColor: [0.20, 0.19, 0.34],
    detailStrength: 0.85, detailScale: 0.34, roughness: 0.62,
    reflectionStrength: 0.34, checkerStrength: 0.05, checkerScale: 18,
    maps: { albedo: procMap('plaza-inlay', 'albedo', { seed: 103 }),
      normal: procMap('plaza-inlay', 'normal', { seed: 103 }),
      emissive: procMap('plaza-inlay', 'emissive', { seed: 103 }),
      roughness: procMap('plaza-inlay', 'roughness', { seed: 103 }),
      metalness: procMap('plaza-inlay', 'metalness', { seed: 103 }) },
    emissiveColor: [0.1, 0.6, 0.7], emissiveStrength: 0.22,
    uvTransform: { repeat: [6, 6], offset: [0, 0], rotation: 0 } }),
  gold: material({ name: 'gold', surfaceStyle: 'metal',
    baseColor: [1.0, 0.66, 0.22], secondaryColor: [0.55, 0.32, 0.10],
    detailStrength: 0.45, detailScale: 0.85, roughness: 0.27,
    metalness: 0.92, reflectionStrength: 0.88, fresnelStrength: 0.55,
    specularStrength: 0.95, emissiveColor: [0.9, 0.55, 0.12],
    emissiveStrength: 0.16, emissivePattern: 0.35, outlinePixels: 1.1,
    maps: { albedo: sanctumAtlasAlbedo('metal'),
      normal: sanctumAtlasNormal('metal'),
      roughness: procMap('brushed-alloy', 'roughness', { seed: 23 }) } }),
  bronze: material({ name: 'bronze', surfaceStyle: 'metal',
    baseColor: [0.64, 0.39, 0.20], secondaryColor: [0.31, 0.18, 0.10],
    detailStrength: 0.55, detailScale: 0.9, roughness: 0.38,
    metalness: 0.88, reflectionStrength: 0.72, specularStrength: 0.8,
    maps: { albedo: sanctumAtlasAlbedo('metal'),
      normal: sanctumAtlasNormal('metal') } }),
  crimson: material({ name: 'crimson', surfaceStyle: 'plain',
    baseColor: [0.60, 0.14, 0.21], secondaryColor: [0.31, 0.05, 0.12],
    detailStrength: 0.42, detailScale: 1.6, roughness: 0.66,
    reflectionStrength: 0.18, specularStrength: 0.45,
    emissiveColor: [0.5, 0.08, 0.10], emissiveStrength: 0.07,
    doubleSided: true,
    maps: { albedo: procMap('banner-weave', 'albedo', { seed: 59 }),
      normal: procMap('banner-weave', 'normal', { seed: 59 }) } }),
  roofTile: material({ name: 'roof-tile', surfaceStyle: 'stone',
    baseColor: [0.43, 0.13, 0.25], secondaryColor: [0.21, 0.05, 0.15],
    detailStrength: 0.68, detailScale: 1.35, roughness: 0.52,
    metalness: 0.22, reflectionStrength: 0.38,
    maps: { albedo: procMap('roof-tile', 'albedo', { seed: 127 }),
      normal: procMap('roof-tile', 'normal', { seed: 127 }) } }),
  wallWarm: material({ name: 'wall-warm', surfaceStyle: 'stone',
    baseColor: [0.59, 0.49, 0.45], secondaryColor: [0.35, 0.27, 0.29],
    detailStrength: 0.7, detailScale: 0.8, roughness: 0.84,
    reflectionStrength: 0.12,
    maps: { albedo: sanctumAtlasAlbedo('stone'),
      normal: sanctumAtlasNormal('stone') } }),
  core: material({ name: 'core', surfaceStyle: 'energy',
    baseColor: [1.0, 0.64, 0.21], secondaryColor: [0.74, 0.26, 0.05],
    detailStrength: 0.85, detailScale: 1.1, diffuseBands: 0,
    roughness: 0.22, reflectionStrength: 0.65, fresnelStrength: 0.85,
    emissiveColor: [1.0, 0.58, 0.15], emissiveStrength: 1.55,
    emissivePulse: 0.5, emissivePattern: 0.85, outline: false,
    maps: { emissive: procMap('energy-circuit', 'emissive', { seed: 89 }) },
    mapStrengths: { emissive: 0.7 } }),
  crystal: material({ name: 'crystal', surfaceStyle: 'crystal',
    baseColor: [0.20, 0.80, 0.88], secondaryColor: [0.05, 0.31, 0.54],
    detailStrength: 0.9, detailScale: 1.25, roughness: 0.16,
    reflectionStrength: 0.92, fresnelStrength: 0.92,
    specularStrength: 0.9, emissiveColor: [0.12, 0.72, 0.82],
    emissiveStrength: 0.72, emissivePattern: 0.8, outlinePixels: 0.9,
    maps: { albedo: sanctumAtlasAlbedo('crystal'),
      normal: sanctumAtlasNormal('crystal'),
      emissive: procMap('crystal-vein', 'emissive', { seed: 37 }) } }),
  amberCrystal: material({ name: 'amber-crystal', surfaceStyle: 'crystal',
    baseColor: [1.0, 0.68, 0.26], secondaryColor: [0.62, 0.28, 0.06],
    detailStrength: 0.9, detailScale: 1.2, roughness: 0.18,
    reflectionStrength: 0.9, fresnelStrength: 0.9,
    emissiveColor: [1.0, 0.55, 0.12], emissiveStrength: 0.95,
    emissivePattern: 0.8, outlinePixels: 0.9,
    maps: { albedo: sanctumAtlasAlbedo('crystal'),
      normal: sanctumAtlasNormal('crystal'),
      emissive: procMap('crystal-vein', 'emissive', { seed: 41 }) } }),
  figure: material({ name: 'figure', surfaceStyle: 'metal',
    baseColor: [0.52, 0.50, 0.64], secondaryColor: [0.27, 0.26, 0.40],
    detailStrength: 0.5, detailScale: 2.2, roughness: 0.42,
    metalness: 0.72, reflectionStrength: 0.55, specularStrength: 0.65,
    maps: { albedo: procMap('robotic-armor', 'albedo', { seed: 73 }),
      normal: procMap('robotic-armor', 'normal', { seed: 73 }) },
    mapStrengths: { albedo: 0.7, normal: 0.7 } }),
  agent: material({ name: 'agent', surfaceStyle: 'crystal',
    baseColor: [0.24, 0.82, 0.86], secondaryColor: [0.06, 0.36, 0.50],
    detailStrength: 0.8, detailScale: 1.8, roughness: 0.2,
    reflectionStrength: 0.85, fresnelStrength: 0.9,
    emissiveColor: [0.15, 0.75, 0.82], emissiveStrength: 0.85,
    emissivePattern: 0.7, outlinePixels: 0.9,
    maps: { emissive: procMap('energy-circuit', 'emissive', { seed: 149 }) },
    mapStrengths: { emissive: 0.5 } }),
  terrain: material({ name: 'terrain', surfaceStyle: 'terrain',
    baseColor: [0.16, 0.29, 0.29], secondaryColor: [0.27, 0.22, 0.37],
    detailStrength: 0.85, detailScale: 0.16, diffuseBands: 4,
    roughness: 0.95, reflectionStrength: 0.05, outline: false,
    maps: { albedo: procMap('terrain-strata', 'albedo',
        { seed: 109, scale: 1.6 }),
      normal: procMap('terrain-strata', 'normal', { seed: 109, scale: 1.6 }) },
    mapStrengths: { albedo: 0.8, normal: 0.6 } }),
  mountain: material({ name: 'mountain', surfaceStyle: 'terrain',
    baseColor: [0.25, 0.25, 0.44], secondaryColor: [0.12, 0.14, 0.31],
    detailStrength: 0.55, detailScale: 0.05, diffuseBands: 3,
    roughness: 0.95, reflectionStrength: 0.04, outline: false }),
  rock: material({ name: 'rock', surfaceStyle: 'stone',
    baseColor: [0.40, 0.38, 0.52], secondaryColor: [0.21, 0.20, 0.34],
    detailStrength: 0.8, detailScale: 0.9, roughness: 0.92,
    reflectionStrength: 0.06,
    maps: { albedo: sanctumAtlasAlbedo('stone'),
      normal: sanctumAtlasNormal('stone') } }),
  field: material({ name: 'field', surfaceStyle: 'energy',
    baseColor: [0.35, 0.78, 0.88], secondaryColor: [0.08, 0.34, 0.58],
    detailStrength: 0.9, detailScale: 0.8, diffuseBands: 0,
    roughness: 0.15, reflectionStrength: 0.7, fresnelStrength: 0.95,
    emissiveColor: [0.22, 0.72, 0.88], emissiveStrength: 0.62,
    emissivePattern: 0.9, opacity: 0.16, alphaMode: 'transparent',
    doubleSided: true, outline: false }),
  hull: material({ name: 'hull', surfaceStyle: 'metal',
    baseColor: [0.59, 0.61, 0.74], secondaryColor: [0.28, 0.30, 0.43],
    detailStrength: 0.58, detailScale: 1.15, roughness: 0.33,
    metalness: 0.86, reflectionStrength: 0.8, specularStrength: 0.85,
    rimStrength: 0.6,
    maps: { albedo: procMap('panelled-hull', 'albedo', { seed: 79 }),
      normal: procMap('panelled-hull', 'normal', { seed: 79 }),
      roughness: procMap('panelled-hull', 'roughness', { seed: 79 }),
      ao: procMap('panelled-hull', 'ao', { seed: 79 }) } }),
  canopyGlass: material({ name: 'canopy-glass', surfaceStyle: 'crystal',
    baseColor: [0.16, 0.56, 0.80], secondaryColor: [0.04, 0.22, 0.46],
    detailStrength: 0.65, detailScale: 1.6, diffuseBands: 0,
    roughness: 0.12, reflectionStrength: 0.95, fresnelStrength: 0.95,
    specularStrength: 0.95, emissiveColor: [0.10, 0.42, 0.62],
    emissiveStrength: 0.42, emissivePattern: 0.5, outlinePixels: 0.9,
    doubleSided: true,
    maps: { normal: procMap('water-surface', 'normal',
      { seed: 19, scale: 0.7 }) },
    mapStrengths: { normal: 0.3 } }),
  foliage: material({ name: 'foliage', surfaceStyle: 'foliage',
    baseColor: [0.12, 0.39, 0.29], secondaryColor: [0.04, 0.18, 0.20],
    detailStrength: 0.88, detailScale: 1.55, diffuseBands: 3,
    roughness: 0.9, reflectionStrength: 0.06, outlinePixels: 1.05,
    maps: { albedo: sanctumAtlasAlbedo('foliage'),
      normal: sanctumAtlasNormal('foliage') } }),
  trunk: material({ name: 'trunk', surfaceStyle: 'stone',
    baseColor: [0.32, 0.22, 0.18], secondaryColor: [0.16, 0.11, 0.10],
    detailStrength: 0.75, detailScale: 1.4, roughness: 0.94,
    reflectionStrength: 0.03,
    maps: { albedo: procMap('leather-hide', 'albedo', { seed: 131 }),
      normal: procMap('leather-hide', 'normal', { seed: 131 }) },
    mapStrengths: { albedo: 0.75 } }),
  windowGlow: material({ name: 'window-glow', surfaceStyle: 'energy',
    baseColor: [1.0, 0.72, 0.34], secondaryColor: [0.72, 0.34, 0.08],
    detailStrength: 0.7, detailScale: 2.0, diffuseBands: 0,
    emissiveColor: [1.0, 0.62, 0.20], emissiveStrength: 1.25,
    emissivePattern: 0.55, outline: false,
    maps: { emissive: procMap('energy-circuit', 'emissive', { seed: 137 }) },
    mapStrengths: { emissive: 0.55 } }),
  pathGlow: material({ name: 'path-glow', surfaceStyle: 'energy',
    baseColor: [0.22, 0.85, 0.90], secondaryColor: [0.05, 0.38, 0.58],
    detailStrength: 0.85, detailScale: 1.4, diffuseBands: 0,
    emissiveColor: [0.14, 0.78, 0.88], emissiveStrength: 0.58,
    emissivePattern: 0.9, outline: false,
    maps: { emissive: procMap('energy-circuit', 'emissive', { seed: 139 }) },
    mapStrengths: { emissive: 0.65 } }),
};
export const SANCTUM_MATERIALS = MAT;

export function buildSanctumWorld() {
  const world = new World();
  const rng = createRng(7);
  const box = geo.box(), bevel = geo.beveledBox(), sphere = geo.sphere(0.5, 28, 20);
  const octa = geo.octahedron(0.5), torus = geo.torus(0.5, 0.045, 40, 10);
  const cyl = geo.cylinder(0.5, 1, 22), cone = geo.cone(0.5, 1, 16);
  const prism = geo.prism(1, 1, 1);
  const columnGeo = geo.column(), archGeo = geo.archFrame();
  const buttressGeo = geo.buttress(), panelGeo = geo.panel();
  const daisGeo = geo.dais(), roofGeo = geo.roof();
  const crystalGeo = geo.crystalCluster(), canopyGeo = geo.canopy();
  const rockGeo = geo.rock(), bannerGeo = geo.banner();
  const obeliskGeo = geo.obelisk();
  const trunkGeo = geo.cylinder(0.5, 1, 10);
  const smallTorus = geo.torus(0.5, 0.05, 28, 8);
  const thinTorus = geo.torus(0.5, 0.02, 56, 8);
  const add = (name, geometry, mat, position, scale, opts = {}) =>
    world.createEntity(name, { geometry, material: mat, position, scale, ...opts });
  const yaw = (angle) => qAxisAngle([0, 1, 0], angle);

  // --- Landscape shell: mountain silhouette ring + ridged terrain ---
  add('mountain-ring', geo.mountainRing(), MAT.mountain, [0, -0.4, -4],
    [64, 11, 64], { castShadow: false });
  add('terrain', geo.terrain(120, 64, 11, 3.6), MAT.terrain, [0, -0.55, 0],
    [1, 1, 1], { castShadow: false });

  // --- Plaza: slab, border trim, inlay rings and glowing paths ---
  add('ground', box, MAT.floor, [0, -0.25, 0], [31, 0.5, 23],
    { castShadow: false });
  for (const side of [-1, 1]) {
    add('plaza-trim', bevel, MAT.gold, [side * 15.2, 0.06, 0],
      [0.32, 0.14, 22.6], { instanced: true });
    add('plaza-trim', bevel, MAT.gold, [0, 0.06, side * 11.2],
      [30.6, 0.14, 0.32], { instanced: true });
  }
  add('dais', daisGeo, MAT.pale, [0, 0, 0], [9.6, 1.0, 9.6]);
  add('dais-ring', thinTorus, MAT.gold, [0, 1.02, 0], [6.2, 1.4, 6.2]);
  add('plaza-ring', thinTorus, MAT.pathGlow, [0, 0.05, 0], [12.6, 0.7, 12.6],
    { castShadow: false });
  add('plaza-ring', thinTorus, MAT.bronze, [0, 0.04, 0], [15.4, 0.55, 15.4]);
  for (const angle of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    const dx = Math.sin(angle), dz = Math.cos(angle);
    add('plaza-path', bevel, MAT.dark, [dx * 8.6, 0.035, dz * 8.6],
      [1.7, 0.07, 7.4], { instanced: true, quaternion: yaw(angle) });
    add('path-light', bevel, MAT.pathGlow, [dx * 8.6, 0.085, dz * 8.6],
      [0.16, 0.045, 7.2],
      { instanced: true, quaternion: yaw(angle), castShadow: false });
  }

  // --- Energy core, counter-rotating rings, pedestal, field shell ---
  add('core-pedestal', obeliskGeo, MAT.dark, [0, 0.95, 0], [1.7, 2.45, 1.7]);
  add('pedestal-ring', thinTorus, MAT.gold, [0, 1.28, 0], [3.1, 1.1, 3.1]);
  const core = add('core', sphere, MAT.core, [0, 3.6, 0], [2.1, 2.1, 2.1],
    { castShadow: false });
  const ringA = add('core-ring-a', torus, MAT.gold, [0, 3.6, 0], [3.7, 3.7, 3.7]);
  const ringB = add('core-ring-b', torus, MAT.crimson, [0, 3.6, 0], [4.5, 4.5, 4.5]);
  const ringC = add('core-ring-c', torus, MAT.crystal, [0, 3.6, 0],
    [3.05, 3.05, 3.05], { castShadow: false });
  add('energy-field', sphere, MAT.field, [0, 3.6, 0], [5.0, 5.0, 5.0],
    { castShadow: false });

  // --- Colonnade: fluted columns, architrave, dentils, buttresses ---
  for (const x of [-6.5, 6.5]) {
    for (const z of [-6, -2, 2, 6]) {
      add('pillar', columnGeo, MAT.pale, [x, 0, z], [1.08, 6.9, 1.08],
        { instanced: true });
    }
    add('beam', bevel, MAT.stone, [x, 7.72, 0], [1.05, 0.58, 14.9]);
    add('beam-trim', bevel, MAT.gold, [x, 8.08, 0], [0.8, 0.15, 14.9]);
    for (let i = 0; i < 13; i++) {
      add('dentil', bevel, MAT.bronze, [x, 7.32, -6.6 + i * 1.1],
        [0.72, 0.26, 0.56], { instanced: true });
    }
    for (const z of [-6, 0, 6]) {
      add('buttress', buttressGeo, MAT.dark, [x + Math.sign(x) * 1.55, 0, z],
        [2.7, 6.7, 1.45],
        { instanced: true, quaternion: yaw(x > 0 ? 0 : Math.PI) });
    }
    // Ceremonial banners between the columns, emblems facing the hall.
    for (const z of [-4, 0, 4]) {
      add('banner', bannerGeo, MAT.crimson, [x, 5.85, z], [1.55, 2.7, 1],
        { instanced: true, quaternion: yaw(Math.PI / 2) });
      add('banner-emblem', octa, MAT.gold,
        [x - Math.sign(x) * 0.09, 6.12, z], [0.09, 0.58, 0.44],
        { instanced: true, castShadow: false });
    }
  }

  // --- Back wall: layered panels, glyphs, central portal arch ---
  for (let i = 0; i < 5; i++) {
    const x = -8 + i * 4;
    add('back-panel', panelGeo, i % 2 ? MAT.stone : MAT.dark,
      [x, 4.1, -8.6], [3.65, 8.2, 1.15], { instanced: true });
    add('panel-glyph', octa, MAT.gold, [x, 5.7, -8.28], [0.95, 1.75, 0.34],
      { instanced: true, castShadow: false });
    add('panel-light', bevel, MAT.pathGlow, [x, 1.15, -8.3],
      [0.14, 1.7, 0.08], { instanced: true, castShadow: false });
  }
  add('portal-arch', archGeo, MAT.pale, [0, 0, -8.05], [5.4, 7.5, 1.7]);
  add('back-beam', bevel, MAT.stone, [0, 8.42, -8.6], [17.4, 0.45, 0.7]);
  add('back-beam-trim', bevel, MAT.gold, [0, 8.72, -8.6], [17.4, 0.14, 0.5]);
  for (const x of [-2.32, 2.32]) {
    add('portal-light', bevel, MAT.pathGlow, [x, 2.1, -7.55],
      [0.13, 3.6, 0.07], { instanced: true, castShadow: false });
  }
  add('portal-crystal', crystalGeo, MAT.crystal, [0, 0.15, -7.7],
    [0.85, 1.15, 0.85], { castShadow: false });

  // --- Entrance: grand stair, arch, obelisks ---
  for (let i = 0; i < 7; i++) {
    add('step', bevel, i % 2 ? MAT.stone : MAT.pale,
      [0, 0.44 - i * 0.065, 9.5 + i * 0.58], [11.2 - i * 0.55, 0.24, 0.62],
      { instanced: true });
  }
  add('entrance-arch', archGeo, MAT.stone, [0, 0, 12.2], [5.2, 6.3, 1.5]);
  for (const x of [-2.24, 2.24]) {
    add('entrance-light', bevel, MAT.pathGlow, [x, 1.9, 12.68],
      [0.13, 3.3, 0.07], { instanced: true, castShadow: false });
  }
  for (const x of [-4.3, 4.3]) {
    add('obelisk', obeliskGeo, MAT.dark, [x, 0, 10.1], [1.15, 4.7, 1.15],
      { instanced: true });
    add('obelisk-tip', octa, MAT.amberCrystal, [x, 4.95, 10.1],
      [0.42, 0.8, 0.42], { instanced: true, castShadow: false });
  }

  for (const x of [-7.4, 7.4]) {
    add('entrance-shrine', bevel, MAT.dark, [x, 0.55, 10.4],
      [1.5, 1.1, 1.5], { instanced: true });
    add('shrine-cap', prism, MAT.gold, [x, 1.5, 10.4], [1.7, 0.85, 1.7],
      { instanced: true });
    add('shrine-crystal', octa, MAT.crystal, [x, 0.72, 11.22],
      [0.34, 0.58, 0.2], { instanced: true, castShadow: false });
  }

  // --- Braziers flanking the dais ---
  for (const x of [-5.1, 5.1]) for (const z of [-5.3, 5.3]) {
    add('brazier-pedestal', cyl, MAT.bronze, [x, 0.62, z],
      [0.52, 1.24, 0.52], { instanced: true });
    add('brazier-bowl', cone, MAT.bronze, [x, 1.52, z], [1.15, 0.55, 1.15],
      { instanced: true, quaternion: qAxisAngle([1, 0, 0], Math.PI) });
    add('brazier-flame', octa, MAT.core, [x, 1.95, z], [0.44, 0.9, 0.44],
      { instanced: true, castShadow: false });
  }

  // --- Recursive towers flanking the hall + finials + banners ---
  const towerGeo = geo.recursiveTower(6, 2.6, 1.35, 5);
  const spireGeo = geo.recursiveTower(6, 2.6, 1.35, 5, false);
  for (const tx of [-10.5, 10.5]) {
    add('tower', towerGeo, MAT.stone, [tx, 0, -6.5], [1, 1, 1]);
    add('tower-finial', octa, MAT.amberCrystal, [tx, 9.42, -6.5],
      [1.05, 1.85, 1.05], { castShadow: false });
    add('tower-ring', thinTorus, MAT.gold, [tx, 8.62, -6.5], [2.3, 1.0, 2.3]);
    add('tower-banner', bannerGeo, MAT.crimson, [tx, 5.6, -4.95],
      [1.35, 2.5, 1], { instanced: true });
  }
  // Distant spires inside the mountain ring (instanced silhouettes).
  for (let i = 0; i < 12; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(37, 50);
    add('spire', spireGeo, MAT.dark,
      [Math.cos(a) * r, -0.4, Math.sin(a) * r - 6],
      [rng.range(1.0, 1.7), rng.range(1.0, 1.9), rng.range(1.0, 1.7)],
      { instanced: true, quaternion: yaw(rng.range(0, Math.PI)) });
  }

  // --- Energy conduits + crystal pylons around the dais ---
  for (const z of [-4.4, 4.4]) {
    add('conduit', cyl, MAT.bronze, [0, 0.30, z], [0.34, 13, 0.34],
      { quaternion: qAxisAngle([0, 0, 1], Math.PI / 2) });
    add('conduit-glow', bevel, MAT.pathGlow, [0, 0.50, z], [12.6, 0.09, 0.20],
      { castShadow: false });
  }
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3 + 0.3;
    add('pylon', crystalGeo, MAT.crystal,
      [Math.cos(a) * 4.15, 0.98, Math.sin(a) * 4.15], [0.58, 0.85, 0.58],
      { instanced: true, castShadow: false, quaternion: yaw(-a) });
  }

  // Floating crystal shards (animated in updateSanctum).
  const floating = [];
  const shardSpots = [
    [-8.9, 6.1, 3.6, 0.85], [8.9, 6.8, 2.8, 0.72], [-9.4, 7.6, -2.2, 0.62],
    [9.4, 5.7, -3.4, 0.95], [0, 9.6, -6.2, 0.7],
  ];
  shardSpots.forEach(([x, y, z, scale], i) => {
    const entity = add('floating-shard', crystalGeo,
      i % 2 ? MAT.amberCrystal : MAT.crystal, [x, y, z],
      [scale, scale * 1.25, scale], { castShadow: false });
    floating.push({ entity, baseY: y, phase: i * 1.37 });
  });

  // --- Strategic settlement: dwellings, hall, crystals ---
  const settlement = world.createEntity('settlement', { position: [-18.5, 0, 3] });
  const houseYaws = [0.12, -0.08, 0.2, -0.16, 0.06, -0.22];
  for (let i = 0; i < 6; i++) {
    const hx = (i % 3) * 3.6 - 3.6, hz = Math.floor(i / 3) * 3.9 - 2.0;
    const house = world.createEntity('dwelling', {
      parent: settlement, position: [hx, 0, hz],
      quaternion: yaw(houseYaws[i]),
    });
    const part = (name, geometry, mat, position, scale, opts = {}) =>
      world.createEntity(name, { parent: house, geometry, material: mat,
        position, scale, instanced: true, ...opts });
    part('dwelling-foundation', bevel, MAT.dark, [0, 0.12, 0], [2.6, 0.26, 2.4]);
    part('dwelling-walls', bevel, MAT.wallWarm, [0, 1.02, 0], [2.3, 1.62, 2.1]);
    part('roof', roofGeo, MAT.roofTile, [0, 1.84, 0], [2.75, 1.25, 2.55]);
    part('dwelling-door', bevel, MAT.bronze, [0, 0.72, 1.07], [0.58, 1.15, 0.09]);
    part('dwelling-window', bevel, MAT.windowGlow, [-0.68, 1.18, 1.07],
      [0.44, 0.46, 0.07], { castShadow: false });
    part('dwelling-window', bevel, MAT.windowGlow, [0.68, 1.18, 1.07],
      [0.44, 0.46, 0.07], { castShadow: false });
    part('dwelling-chimney', bevel, MAT.dark, [0.72, 2.45, -0.45],
      [0.34, 0.85, 0.34]);
    part('dwelling-lamp', octa, MAT.amberCrystal, [0.52, 1.52, 1.18],
      [0.16, 0.28, 0.16], { castShadow: false });
  }
  add('settlement-hall', cyl, MAT.dark, [0, 1.7, 4.9], [3.7, 3.4, 3.7],
    { parent: settlement });
  add('hall-roof', roofGeo, MAT.roofTile, [0, 3.42, 4.9], [4.3, 1.7, 4.3],
    { parent: settlement });
  add('hall-arch', archGeo, MAT.pale, [0, 0, 6.85], [1.9, 2.7, 0.85],
    { parent: settlement });
  add('hall-finial', crystalGeo, MAT.crystal, [0, 4.55, 4.9],
    [0.55, 0.8, 0.55], { parent: settlement, castShadow: false });
  for (let i = 0; i < 8; i++) {
    add('resource-crystal', crystalGeo, MAT.crystal,
      [rng.range(-6, 6), 0, rng.range(-6.2, -4.2)],
      [rng.range(0.45, 0.8), rng.range(0.6, 1.05), rng.range(0.45, 0.8)],
      { parent: settlement, instanced: true, castShadow: false,
        quaternion: yaw(rng.range(0, Math.PI * 2)) });
  }

  // --- Vegetation and rocks: layered canopies near, silhouettes far ---
  for (let i = 0; i < 34; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(15.5, 36);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.abs(x) < 15 && Math.abs(z) < 12.5) continue;
    if (Math.hypot(x - 15.5, z - 6.5) < 6.5) continue;
    if (Math.hypot(x + 18.5, z - 3) < 8.5) continue;
    const s = rng.range(0.85, 1.45);
    add('tree-trunk', trunkGeo, MAT.trunk, [x, 0.72 * s, z],
      [0.30 * s, 1.5 * s, 0.30 * s], { instanced: true });
    add('tree', canopyGeo, MAT.foliage, [x, 1.95 * s, z],
      [1.85 * s, 2.15 * s, 1.85 * s],
      { instanced: true, quaternion: yaw(rng.range(0, Math.PI * 2)) });
  }
  for (let i = 0; i < 30; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(39, 50);
    const s = rng.range(1.5, 2.6);
    add('distant-tree', cone, MAT.foliage,
      [Math.cos(a) * r, 1.35 * s, Math.sin(a) * r - 4],
      [1.5 * s, 2.9 * s, 1.5 * s], { instanced: true, castShadow: false });
  }
  for (let i = 0; i < 16; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(14.5, 34);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.abs(x) < 15 && Math.abs(z) < 12.5) continue;
    if (Math.hypot(x - 15.5, z - 6.5) < 6) continue;
    if (Math.hypot(x + 18.5, z - 3) < 8) continue;
    const s = rng.range(0.7, 2.1);
    add('rock', rockGeo, MAT.rock, [x, 0.28 * s, z],
      [s, s * rng.range(0.65, 1.0), s],
      { instanced: true, quaternion: yaw(rng.range(0, Math.PI * 2)) });
  }

  // --- Spacecraft on its landing platform (6DOF perspective flies this) ---
  add('landing-platform', daisGeo, MAT.dark, [15.5, 0, 6.5], [7.4, 0.55, 7.4]);
  add('platform-ring', thinTorus, MAT.gold, [15.5, 0.58, 6.5], [6.5, 1.0, 6.5]);
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    add('platform-light', octa, MAT.core,
      [15.5 + Math.cos(a) * 3.25, 0.72, 6.5 + Math.sin(a) * 3.25],
      [0.24, 0.4, 0.24], { instanced: true, castShadow: false });
  }
  add('platform-ramp', bevel, MAT.stone, [15.5, 0.24, 11.0], [1.8, 0.16, 2.2],
    { quaternion: qAxisAngle([1, 0, 0], 0.16) });
  const ship = world.createEntity('spacecraft', {
    position: [15.5, 1.85, 6.5],
    components: { ship: true },
  });
  const shipPart = (name, geometry, mat, position, scale, opts = {}) =>
    world.createEntity(name, { parent: ship, geometry, material: mat, position, scale, ...opts });
  shipPart('ship-hull', bevel, MAT.hull, [0, 0, 0.25], [1.15, 0.75, 2.8]);
  shipPart('ship-spine', bevel, MAT.bronze, [0, 0.42, 0.55], [0.34, 0.22, 2.1]);
  shipPart('ship-nose', cone, MAT.hull, [0, 0, -1.9], [1.08, 1.65, 0.74],
    { quaternion: qAxisAngle([1, 0, 0], -Math.PI / 2) });
  shipPart('ship-canopy', sphere, MAT.canopyGlass, [0, 0.40, -0.55],
    [0.74, 0.52, 1.3]);
  shipPart('ship-wing-l', bevel, MAT.crimson, [-1.3, -0.08, 0.9],
    [1.8, 0.09, 1.0], { quaternion: yaw(0.38) });
  shipPart('ship-wing-r', bevel, MAT.crimson, [1.3, -0.08, 0.9],
    [1.8, 0.09, 1.0], { quaternion: yaw(-0.38) });
  shipPart('ship-wing-tip-l', octa, MAT.crystal, [-2.08, -0.02, 1.22],
    [0.2, 0.36, 0.2], { castShadow: false });
  shipPart('ship-wing-tip-r', octa, MAT.crystal, [2.08, -0.02, 1.22],
    [0.2, 0.36, 0.2], { castShadow: false });
  shipPart('ship-fin', bevel, MAT.gold, [0, 0.68, 1.3], [0.09, 1.0, 0.85]);
  shipPart('ship-antenna', cyl, MAT.bronze, [0.3, 0.78, -0.1],
    [0.045, 0.75, 0.045]);
  shipPart('ship-antenna-tip', octa, MAT.core, [0.3, 1.22, -0.1],
    [0.14, 0.24, 0.14], { castShadow: false });
  for (const side of [-1, 1]) {
    shipPart(side < 0 ? 'ship-engine-l' : 'ship-engine-r', cyl, MAT.bronze,
      [side * 0.44, 0, 1.66], [0.42, 0.42, 0.42],
      { quaternion: qAxisAngle([1, 0, 0], Math.PI / 2) });
    shipPart('ship-engine-glow', cyl, MAT.core, [side * 0.44, 0, 1.9],
      [0.3, 0.1, 0.3],
      { quaternion: qAxisAngle([1, 0, 0], Math.PI / 2), castShadow: false });
    shipPart('ship-leg', cyl, MAT.bronze, [side * 0.62, -0.72, 0.75],
      [0.11, 1.05, 0.11],
      { quaternion: qAxisAngle([0, 0, 1], side * 0.32) });
    shipPart('ship-foot', bevel, MAT.dark, [side * 0.8, -1.22, 0.75],
      [0.55, 0.1, 0.7]);
  }

  // Characters (Wave 3): articulated skeletal rigs with idle / talk /
  // locomotion / combat animation, foot IK and Wave 2 cel materials.
  // The Warden stands by the core; guards, a robot and an acolyte hold
  // the dais. Legacy figure component fields stay for Studio tooling.
  const figures = [];
  const figureSpecs = [
    { role: 'guard', preset: 'guard', position: [-3.4, 1.0, 3.2], yaw: 0.5 },
    { role: 'guard', preset: 'guard', position: [3.4, 1.0, 3.2], yaw: -0.5,
      rig: { skinColor: [0.55, 0.38, 0.28], hairColor: [0.08, 0.06, 0.10] } },
    { role: 'robot', preset: 'robot', position: [-3.4, 1.0, -3.4], yaw: 2.6 },
    { role: 'acolyte', preset: 'acolyte', position: [3.4, 1.0, -3.4], yaw: -2.6 },
    { role: 'warden', preset: 'warden', position: [0, 1.0, 5.6], yaw: Math.PI },
  ];
  figureSpecs.forEach((spec, index) => {
    const controller = buildCharacter(world, {
      name: spec.role === 'warden' ? 'warden' : `figure-${index}`,
      rig: characterRigPreset(spec.preset, spec.rig || {}),
      position: spec.position, yaw: spec.yaw, phase: index * 0.27,
      role: spec.role,
    });
    figures.push(controller.root);
  });

  // A*-driven agents on the hall grid.
  const agents = [];
  const waypoints = [[1, 1], [13, 1], [13, 7], [1, 7], [7, 3], [7, 5], [3, 4], [11, 4]];
  const assignRoute = (agent) => {
    let goal = waypoints[rng.int(0, waypoints.length - 1)];
    if (goal[0] === agent.cell[0] && goal[1] === agent.cell[1]) {
      goal = waypoints[(waypoints.indexOf(goal) + 1) % waypoints.length];
    }
    const path = astar(SANCTUM_GRID, agent.cell, goal);
    agent.path = path.slice(1).map(cellToWorld);
    agent.goalCell = goal;
    agent.pathIndex = 0;
  };
  for (let i = 0; i < 5; i++) {
    const start = waypoints[i % waypoints.length];
    const pos = cellToWorld(start);
    const entity = world.createEntity(`agent-${i}`, {
      position: [pos[0], 0, pos[2]],
      components: { agent: { speed: 1.5 + i * 0.12, state: 'seek' } },
    });
    // Squad/agent body: a compact robot character that walks its route
    // (locomotion blend + foot IK driven in updateSanctum).
    const body = buildCharacter(world, {
      name: `agent-body-${i}`,
      rig: characterRigPreset('robot', { heightScale: 0.84, bulk: 0.95 }),
      position: [0, 0, 0], phase: i * 0.19, role: 'agent',
    });
    world.attach(body.root, entity);
    body.root.components.figure.agentDriven = true;
    world.createEntity('agent-ring', { parent: entity, geometry: smallTorus,
      material: MAT.gold, position: [0, 0.07, 0], scale: [0.85, 0.85, 0.85],
      instanced: true });
    const agent = { entity, cell: [...start], path: [], pathIndex: 0,
      goalCell: start, speed: 1.5 + i * 0.12,
      lastPos: [pos[0], pos[2]], yaw: 0, body };
    assignRoute(agent);
    agents.push(agent);
  }

  // Bounded particle pool (hard capacity, recycled).
  const PARTICLE_CAPACITY = 420;
  const particles = {
    capacity: PARTICLE_CAPACITY,
    items: [],
    positions: new Float32Array(PARTICLE_CAPACITY * 3),
    sizes: new Float32Array(PARTICLE_CAPACITY),
    alphas: new Float32Array(PARTICLE_CAPACITY),
    count: 0,
    color: [1.0, 0.72, 0.3],
  };

  const sim = { world, core, ringA, ringB, ringC, floating, ship, figures, agents, particles, rng,
    assignRoute, time: 0 };
  return sim;
}

/** Drive an agent's robot body from its measured ground movement:
 *  locomotion blend by speed, smoothed facing, turn-in-place overlay. */
function animateAgentBody(agent, dt) {
  const pos = agent.entity.position;
  const dx = pos[0] - agent.lastPos[0];
  const dz = pos[2] - agent.lastPos[1];
  agent.lastPos = [pos[0], pos[2]];
  const dist = Math.hypot(dx, dz);
  const speed = dt > 0 ? dist / dt : 0;
  let turnRate = 0;
  if (dist > 0.0005) {
    const targetYaw = Math.atan2(dx, dz);
    let delta = targetYaw - agent.yaw;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    const step = clamp(delta, -3.2 * dt, 3.2 * dt);
    agent.yaw += step;
    turnRate = dt > 0 ? step / dt : 0;
  }
  agent.body?.update(dt, {
    speed, turnRate, yaw: agent.yaw, groundHeightAt: () => 0,
  });
}

/** Advance the persistent world. dt seconds; deterministic given seed. */
export function updateSanctum(sim, dt) {
  sim.time += dt;
  const t = sim.time;
  sim.world.time = t;

  // Core rings counter-rotate; core gently bobs. Null-guarded: the Studio
  // editor can delete/rename these entities, and play mode must not crash.
  const coreY = 3.6 + Math.sin(t * 0.9) * 0.09;
  if (sim.core) sim.core.position[1] = coreY;
  if (sim.ringA) {
    sim.ringA.position[1] = coreY;
    sim.ringA.quaternion = qMul(qAxisAngle([0, 1, 0], t * 0.35),
      qAxisAngle([1, 0, 0], Math.PI / 2.4));
  }
  if (sim.ringB) {
    sim.ringB.position[1] = coreY;
    sim.ringB.quaternion = qMul(qAxisAngle([0, 1, 0], -t * 0.22),
      qAxisAngle([1, 0, 0], Math.PI / 1.8));
  }
  if (sim.ringC) {
    sim.ringC.position[1] = coreY;
    sim.ringC.quaternion = qMul(qAxisAngle([0, 1, 0], t * 0.5),
      qAxisAngle([0, 0, 1], Math.PI / 3.2));
  }
  for (const shard of sim.floating || []) {
    if (!shard.entity) continue;
    shard.entity.position[1] = shard.baseY +
      Math.sin(t * 0.7 + shard.phase) * 0.22;
    shard.entity.quaternion = qAxisAngle([0, 1, 0],
      t * 0.25 + shard.phase);
  }

  // Characters: animation state machines (idle / talk / locomotion /
  // combat) with foot IK. Agent bodies are driven by the agent loop.
  for (const figure of sim.figures) {
    const f = figure.components.figure;
    if (f.agentDriven) continue;
    const controller = getCharacterController(figure) ||
      attachCharacterController(figure);
    if (controller) {
      controller.baseY = f.baseY ?? controller.baseY;
      if (f.role === 'warden' && sim.wardenTalking &&
          !controller.animator.busy) {
        controller.play('talk');
      }
      controller.update(dt, {
        speed: (f.speed || 0) * (f.gaitSpeed ?? 1),
        turnRate: f.turnRate || 0,
        groundHeightAt: () => 0,
      });
      continue;
    }
    // Legacy fallback for figures loaded from pre-Wave-3 saves.
    const phase = (t * 0.55 * (f.gaitSpeed ?? 1) + f.phase) % 1;
    const swing = Math.sin(phase * Math.PI * 2);
    const bob = Math.abs(Math.sin(phase * Math.PI * 2)) * 0.06;
    figure.position[1] = f.baseY + bob;
    const j = f.joints || {};
    if (!j.shoulderL || !j.shoulderR || !j.elbowL || !j.elbowR ||
        !j.hipL || !j.hipR || !j.kneeL || !j.kneeR || !j.head || !j.torso) continue;
    j.shoulderL.quaternion = qAxisAngle([1, 0, 0], swing * 0.62);
    j.shoulderR.quaternion = qAxisAngle([1, 0, 0], -swing * 0.62);
    j.elbowL.quaternion = qAxisAngle([1, 0, 0], -0.35 - Math.max(0, -swing) * 0.55);
    j.elbowR.quaternion = qAxisAngle([1, 0, 0], -0.35 - Math.max(0, swing) * 0.55);
    j.hipL.quaternion = qAxisAngle([1, 0, 0], -swing * 0.55);
    j.hipR.quaternion = qAxisAngle([1, 0, 0], swing * 0.55);
    j.kneeL.quaternion = qAxisAngle([1, 0, 0], Math.max(0, swing) * 0.7);
    j.kneeR.quaternion = qAxisAngle([1, 0, 0], Math.max(0, -swing) * 0.7);
    j.head.quaternion = qAxisAngle([0, 1, 0], Math.sin(t * 0.4 + f.phase * 6) * 0.28);
    j.torso.quaternion = qAxisAngle([0, 1, 0], swing * 0.07);
  }

  // Agents follow A* paths; on arrival pick a new reachable goal.
  for (const agent of sim.agents) {
    if (agent.manual) {
      // Squad-ordered by the vertical slice: it owns movement, we own
      // the body animation (measured speed + facing from position delta).
      animateAgentBody(agent, dt);
      continue;
    }
    let remaining = agent.speed * dt;
    while (remaining > 0 && agent.pathIndex < agent.path.length) {
      const target = agent.path[agent.pathIndex];
      const dx = target[0] - agent.entity.position[0];
      const dz = target[2] - agent.entity.position[2];
      const dist = Math.hypot(dx, dz);
      if (dist <= remaining) {
        agent.entity.position[0] = target[0];
        agent.entity.position[2] = target[2];
        agent.pathIndex++;
        remaining -= dist;
      } else {
        agent.entity.position[0] += dx / dist * remaining;
        agent.entity.position[2] += dz / dist * remaining;
        remaining = 0;
      }
    }
    agent.entity.position[1] = 0;
    animateAgentBody(agent, dt);
    agent.state = agent.pathIndex < agent.path.length ? 'seek' : 'arrived';
    if (agent.pathIndex >= agent.path.length) {
      agent.cell = [...agent.goalCell];
      sim.assignRoute(agent);
      agent.state = 'seek';
    }
  }

  // Particles: emit from core, recycle oldest at capacity.
  const p = sim.particles;
  for (let i = 0; i < 3; i++) {
    if (p.items.length >= p.capacity) p.items.shift();
    const a = sim.rng.range(0, Math.PI * 2);
    const speed = sim.rng.range(0.25, 0.85);
    p.items.push({
      pos: [0, sim.core ? sim.core.position[1] : 3.6, 0],
      vel: [Math.cos(a) * speed, sim.rng.range(0.35, 1.05), Math.sin(a) * speed],
      life: sim.rng.range(1.0, 2.2), age: 0, size: sim.rng.range(2.2, 4.2),
    });
  }
  p.items = p.items.filter((item) => (item.age += dt) < item.life);
  p.count = Math.min(p.items.length, p.capacity);
  for (let i = 0; i < p.count; i++) {
    const item = p.items[i];
    item.vel[1] += 0.32 * dt; // buoyant rise
    item.pos[0] += item.vel[0] * dt;
    item.pos[1] += item.vel[1] * dt;
    item.pos[2] += item.vel[2] * dt;
    p.positions.set(item.pos, i * 3);
    p.sizes[i] = item.size;
    p.alphas[i] = clamp(1 - item.age / item.life, 0, 1) * 0.85;
  }
}
