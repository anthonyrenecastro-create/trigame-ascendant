// Material preset library (v0.3 Wave 2) — original designs only.
//
// Every preset is plain serializable data: cel/PBR parameters plus
// procedural texture descriptors generated in code (no external assets).
// Presets are editable, duplicable and reusable across projects through
// createMaterialPreset() / applyMaterialPreset() and WorldKit material
// packages. The Sanctum atlas/array definitions also live here so the demo
// world, Studio and Material Laboratory share one source of truth.

import { material, cloneMaterial } from './scene.js';
import {
  proceduralTextureRef, proceduralAtlasRef, proceduralArrayRef,
} from './textures.js';

const proc = (kind, channel, opts = {}) =>
  proceduralTextureRef(kind, channel, { width: 256, height: 256, ...opts });

/** Shared Sanctum albedo atlas: four 256px tiles in one GPU texture. */
export const SANCTUM_ATLAS_TILES = Object.freeze([
  { id: 'stone', kind: 'carved-stone', channel: 'albedo', seed: 11,
    width: 256, height: 256, scale: 1 },
  { id: 'metal', kind: 'brushed-alloy', channel: 'albedo', seed: 23,
    width: 256, height: 256, scale: 1 },
  { id: 'crystal', kind: 'crystal-vein', channel: 'albedo', seed: 37,
    width: 256, height: 256, scale: 1 },
  { id: 'foliage', kind: 'foliage-cluster', channel: 'albedo', seed: 41,
    width: 256, height: 256, scale: 1 },
]);
export const SANCTUM_NORMAL_TILES = Object.freeze(
  SANCTUM_ATLAS_TILES.map((tile) => ({ ...tile, channel: 'normal' })));

/** Texture-array layers used by the Material Laboratory comparison wall. */
export const MATERIAL_ARRAY_LAYERS = Object.freeze([
  { id: 'stone', kind: 'carved-stone', channel: 'albedo', seed: 11, scale: 1 },
  { id: 'marble', kind: 'marble', channel: 'albedo', seed: 5, scale: 1 },
  { id: 'hull', kind: 'panelled-hull', channel: 'albedo', seed: 17, scale: 1 },
  { id: 'crystal', kind: 'crystal-vein', channel: 'albedo', seed: 37, scale: 1 },
  { id: 'circuit', kind: 'energy-circuit', channel: 'albedo', seed: 53, scale: 1 },
  { id: 'biomech', kind: 'biomechanical-shell', channel: 'albedo', seed: 67, scale: 1 },
]);

export const sanctumAtlasAlbedo = (tileId, opts = {}) =>
  proceduralAtlasRef(tileId, SANCTUM_ATLAS_TILES,
    { id: 'sanctum-albedo-atlas', slot: 'albedo', ...opts });
export const sanctumAtlasNormal = (tileId, opts = {}) =>
  proceduralAtlasRef(tileId, SANCTUM_NORMAL_TILES,
    { id: 'sanctum-normal-atlas', slot: 'normal', colorSpace: 'linear', ...opts });
export const materialArrayAlbedo = (layerId, opts = {}) =>
  proceduralArrayRef(layerId, MATERIAL_ARRAY_LAYERS,
    { id: 'material-lab-array', slot: 'albedo', ...opts });

const preset = (id, label, description, options) =>
  ({ id, label, description, options });

export const MATERIAL_PRESETS = Object.freeze([
  preset('polished-aurum', 'Polished Aurum',
    'Mirror-bright gold alloy with brushed micro-detail.', {
      surfaceStyle: 'metal', baseColor: [1.0, 0.66, 0.22],
      secondaryColor: [0.55, 0.32, 0.10], roughness: 0.16, metalness: 0.96,
      reflectionStrength: 0.95, specularStrength: 1.0,
      maps: {
        albedo: proc('brushed-alloy', 'albedo', { seed: 23 }),
        normal: proc('brushed-alloy', 'normal', { seed: 23 }),
        roughness: proc('brushed-alloy', 'roughness', { seed: 23 }),
      },
    }),
  preset('brushed-alloy', 'Brushed Alloy',
    'Satin directional metal for trim and mechanisms.', {
      surfaceStyle: 'metal', baseColor: [0.72, 0.74, 0.82],
      secondaryColor: [0.38, 0.40, 0.50], roughness: 0.38, metalness: 0.9,
      reflectionStrength: 0.75,
      maps: {
        albedo: proc('brushed-alloy', 'albedo', { seed: 29 }),
        normal: proc('brushed-alloy', 'normal', { seed: 29 }),
      },
    }),
  preset('weathered-steel', 'Weathered Steel',
    'Oxidised plate with rust bloom and scratches.', {
      surfaceStyle: 'metal', baseColor: [0.52, 0.54, 0.60],
      secondaryColor: [0.28, 0.26, 0.30], roughness: 0.62, metalness: 0.72,
      reflectionStrength: 0.45,
      maps: {
        albedo: proc('weathered-steel', 'albedo', { seed: 31 }),
        normal: proc('weathered-steel', 'normal', { seed: 31 }),
        roughness: proc('weathered-steel', 'roughness', { seed: 31 }),
        metalness: proc('weathered-steel', 'metalness', { seed: 31 }),
      },
    }),
  preset('carbon-weave', 'Carbon Weave',
    'Woven composite with a clearcoat-like cel specular.', {
      surfaceStyle: 'plain', baseColor: [0.16, 0.17, 0.22],
      secondaryColor: [0.06, 0.06, 0.09], roughness: 0.34, metalness: 0.3,
      reflectionStrength: 0.65, detailStrength: 0.35,
      maps: {
        albedo: proc('carbon-fiber', 'albedo', { seed: 3, scale: 1.5 }),
        normal: proc('carbon-fiber', 'normal', { seed: 3, scale: 1.5 }),
      },
    }),
  preset('ceramic-glaze', 'Ceramic Glaze',
    'Glossy crackle-glazed ceramic.', {
      surfaceStyle: 'plain', baseColor: [0.82, 0.86, 0.90],
      secondaryColor: [0.45, 0.55, 0.68], roughness: 0.2, metalness: 0.02,
      reflectionStrength: 0.7, fresnelStrength: 0.6,
      maps: {
        albedo: proc('ceramic-glaze', 'albedo', { seed: 7 }),
        normal: proc('ceramic-glaze', 'normal', { seed: 7 }),
      },
    }),
  preset('cast-concrete', 'Cast Concrete',
    'Pitted architectural concrete.', {
      surfaceStyle: 'stone', baseColor: [0.58, 0.57, 0.60],
      secondaryColor: [0.34, 0.33, 0.38], roughness: 0.94, metalness: 0,
      maps: {
        albedo: proc('concrete', 'albedo', { seed: 13 }),
        normal: proc('concrete', 'normal', { seed: 13 }),
        ao: proc('concrete', 'ao', { seed: 13 }),
      },
    }),
  preset('violet-carved-stone', 'Violet Carved Stone',
    'Sanctum masonry: carved blocks, deep joints, cool shadow tint.', {
      surfaceStyle: 'stone', baseColor: [0.47, 0.44, 0.59],
      secondaryColor: [0.25, 0.23, 0.38], roughness: 0.82, metalness: 0.02,
      maps: {
        albedo: sanctumAtlasAlbedo('stone'),
        normal: sanctumAtlasNormal('stone'),
        ao: proc('carved-stone', 'ao', { seed: 11 }),
        height: proc('carved-stone', 'height', { seed: 11 }),
      },
      parallaxSteps: 8, heightScale: 0.03,
    }),
  preset('resonance-crystal', 'Resonance Crystal',
    'Faceted teal crystal with luminous veins.', {
      surfaceStyle: 'crystal', baseColor: [0.20, 0.80, 0.88],
      secondaryColor: [0.05, 0.31, 0.54], roughness: 0.16, metalness: 0.08,
      reflectionStrength: 0.92, fresnelStrength: 0.92,
      emissiveColor: [0.12, 0.72, 0.82], emissiveStrength: 0.55,
      emissivePattern: 0.8,
      maps: {
        albedo: sanctumAtlasAlbedo('crystal'),
        normal: sanctumAtlasNormal('crystal'),
        emissive: proc('crystal-vein', 'emissive', { seed: 37 }),
      },
    }),
  preset('canopy-glass', 'Canopy Glass',
    'Transparent tinted glass with strong fresnel reflection.', {
      surfaceStyle: 'crystal', baseColor: [0.16, 0.56, 0.80],
      secondaryColor: [0.04, 0.22, 0.46], roughness: 0.1, metalness: 0.05,
      reflectionStrength: 0.98, fresnelStrength: 0.98,
      opacity: 0.42, alphaMode: 'transparent', doubleSided: true,
      emissiveColor: [0.10, 0.42, 0.62], emissiveStrength: 0.25,
      maps: { normal: proc('water-surface', 'normal', { seed: 19, scale: 0.7 }) },
      mapStrengths: { normal: 0.35 },
    }),
  preset('still-water', 'Still Water',
    'Animated-look water surface with crest emission.', {
      surfaceStyle: 'crystal', baseColor: [0.08, 0.42, 0.62],
      secondaryColor: [0.03, 0.20, 0.38], roughness: 0.12, metalness: 0,
      reflectionStrength: 0.95, fresnelStrength: 0.95,
      opacity: 0.78, alphaMode: 'transparent',
      emissiveColor: [0.05, 0.35, 0.5], emissiveStrength: 0.3,
      maps: {
        albedo: proc('water-surface', 'albedo', { seed: 43 }),
        normal: proc('water-surface', 'normal', { seed: 43 }),
        emissive: proc('water-surface', 'emissive', { seed: 43 }),
      },
    }),
  preset('organic-tissue', 'Organic Tissue',
    'Membranous living surface with pulsing channels.', {
      surfaceStyle: 'plain', baseColor: [0.62, 0.30, 0.34],
      secondaryColor: [0.34, 0.12, 0.18], roughness: 0.46, metalness: 0,
      emissiveColor: [0.5, 0.1, 0.14], emissiveStrength: 0.35,
      emissivePulse: 0.35,
      maps: {
        albedo: proc('organic-tissue', 'albedo', { seed: 47 }),
        normal: proc('organic-tissue', 'normal', { seed: 47 }),
        emissive: proc('organic-tissue', 'emissive', { seed: 47 }),
      },
    }),
  preset('banner-fabric', 'Banner Fabric',
    'Woven crimson cloth with a gold emblem ring.', {
      surfaceStyle: 'plain', baseColor: [0.60, 0.14, 0.21],
      secondaryColor: [0.31, 0.05, 0.12], roughness: 0.88, metalness: 0,
      doubleSided: true,
      maps: {
        albedo: proc('banner-weave', 'albedo', { seed: 59 }),
        normal: proc('banner-weave', 'normal', { seed: 59 }),
      },
    }),
  preset('tooled-leather', 'Tooled Leather',
    'Pored hide with cell grain.', {
      surfaceStyle: 'plain', baseColor: [0.45, 0.28, 0.16],
      secondaryColor: [0.24, 0.14, 0.08], roughness: 0.72, metalness: 0,
      maps: {
        albedo: proc('leather-hide', 'albedo', { seed: 61 }),
        normal: proc('leather-hide', 'normal', { seed: 61 }),
        roughness: proc('leather-hide', 'roughness', { seed: 61 }),
      },
    }),
  preset('cel-skin', 'Cel Skin',
    'Stylized skin: soft bands, pore detail, warm rim.', {
      surfaceStyle: 'plain', baseColor: [0.78, 0.56, 0.42],
      secondaryColor: [0.55, 0.36, 0.26], roughness: 0.58, metalness: 0,
      diffuseBands: 3, rimColor: [1.0, 0.72, 0.5], rimStrength: 0.5,
      shadowColor: [0.55, 0.42, 0.52],
      maps: {
        albedo: proc('skin-surface', 'albedo', { seed: 71 }),
        normal: proc('skin-surface', 'normal', { seed: 71 }),
      },
      mapStrengths: { normal: 0.45 },
    }),
  preset('robotic-armor', 'Robotic Armor',
    'Panelled armor plate with vents and edge wear.', {
      surfaceStyle: 'metal', baseColor: [0.56, 0.60, 0.70],
      secondaryColor: [0.27, 0.30, 0.42], roughness: 0.4, metalness: 0.84,
      reflectionStrength: 0.7,
      emissiveColor: [0.1, 0.6, 0.75], emissiveStrength: 0.35,
      maps: {
        albedo: proc('robotic-armor', 'albedo', { seed: 73 }),
        normal: proc('robotic-armor', 'normal', { seed: 73 }),
        emissive: proc('robotic-armor', 'emissive', { seed: 73 }),
        roughness: proc('robotic-armor', 'roughness', { seed: 73 }),
      },
    }),
  preset('spacecraft-hull', 'Spacecraft Hull',
    'Riveted hull panels with scuffed paint.', {
      surfaceStyle: 'metal', baseColor: [0.59, 0.61, 0.74],
      secondaryColor: [0.28, 0.30, 0.43], roughness: 0.36, metalness: 0.86,
      reflectionStrength: 0.8,
      maps: {
        albedo: proc('panelled-hull', 'albedo', { seed: 79 }),
        normal: proc('panelled-hull', 'normal', { seed: 79 }),
        roughness: proc('panelled-hull', 'roughness', { seed: 79 }),
        ao: proc('panelled-hull', 'ao', { seed: 79 }),
      },
    }),
  preset('holographic-field', 'Holographic Field',
    'Additive-look hologram grid, alpha from the pattern.', {
      surfaceStyle: 'energy', baseColor: [0.2, 0.75, 0.9],
      secondaryColor: [0.05, 0.3, 0.55], roughness: 0.16, metalness: 0,
      opacity: 0.55, alphaMode: 'transparent', doubleSided: true,
      emissiveColor: [0.1, 0.7, 0.9], emissiveStrength: 0.9,
      emissivePulse: 0.25, outline: false,
      maps: {
        albedo: proc('holographic-grid', 'albedo', { seed: 83 }),
        emissive: proc('holographic-grid', 'emissive', { seed: 83 }),
        opacity: proc('holographic-grid', 'opacity', { seed: 83 }),
      },
    }),
  preset('emissive-energy', 'Emissive Energy',
    'Flowing circuit channels over dark substrate.', {
      surfaceStyle: 'energy', baseColor: [0.16, 0.34, 0.52],
      secondaryColor: [0.05, 0.14, 0.30], roughness: 0.3, metalness: 0.4,
      emissiveColor: [0.1, 0.75, 0.9], emissiveStrength: 1.1,
      emissivePulse: 0.4, emissivePattern: 0.85, outline: false,
      maps: {
        albedo: proc('energy-circuit', 'albedo', { seed: 89 }),
        normal: proc('energy-circuit', 'normal', { seed: 89 }),
        emissive: proc('energy-circuit', 'emissive', { seed: 89 }),
      },
    }),
  preset('biomechanical-architecture', 'Biomechanical Architecture',
    'Plated organic architecture with glowing channels.', {
      surfaceStyle: 'metal', baseColor: [0.48, 0.44, 0.50],
      secondaryColor: [0.24, 0.20, 0.28], roughness: 0.44, metalness: 0.5,
      reflectionStrength: 0.55,
      emissiveColor: [0.55, 0.16, 0.1], emissiveStrength: 0.45,
      emissivePulse: 0.2,
      maps: {
        albedo: proc('biomechanical-shell', 'albedo', { seed: 97 }),
        normal: proc('biomechanical-shell', 'normal', { seed: 97 }),
        emissive: proc('biomechanical-shell', 'emissive', { seed: 97 }),
        height: proc('biomechanical-shell', 'height', { seed: 97 }),
      },
      parallaxSteps: 10, heightScale: 0.04,
    }),
  preset('cel-character', 'Cel Character',
    'Character shading: strong bands, graphic rim, cool gradient shadow.', {
      surfaceStyle: 'plain', baseColor: [0.52, 0.50, 0.64],
      secondaryColor: [0.30, 0.28, 0.44], roughness: 0.5, metalness: 0.15,
      diffuseBands: 3, rimStrength: 0.65, outlinePixels: 1.5,
      shadowColor: [0.42, 0.46, 0.72],
      maps: {
        albedo: proc('geometric-pattern', 'albedo', { seed: 101, scale: 0.7 }),
        normal: proc('geometric-pattern', 'normal', { seed: 101, scale: 0.7 }),
      },
      mapStrengths: { albedo: 0.55, normal: 0.5 },
    }),
  preset('plaza-inlay', 'Plaza Inlay',
    'Stone plaza with metallic diamond inlay and glow seams.', {
      surfaceStyle: 'stone', baseColor: [0.36, 0.34, 0.50],
      secondaryColor: [0.20, 0.19, 0.34], roughness: 0.55, metalness: 0.12,
      reflectionStrength: 0.4,
      emissiveColor: [0.1, 0.6, 0.7], emissiveStrength: 0.3,
      maps: {
        albedo: proc('plaza-inlay', 'albedo', { seed: 103 }),
        normal: proc('plaza-inlay', 'normal', { seed: 103 }),
        emissive: proc('plaza-inlay', 'emissive', { seed: 103 }),
        roughness: proc('plaza-inlay', 'roughness', { seed: 103 }),
        metalness: proc('plaza-inlay', 'metalness', { seed: 103 }),
      },
    }),
  preset('marble-hall', 'Marble Hall',
    'Veined polished marble.', {
      surfaceStyle: 'stone', baseColor: [0.78, 0.76, 0.82],
      secondaryColor: [0.45, 0.44, 0.58], roughness: 0.3, metalness: 0.02,
      reflectionStrength: 0.6,
      maps: {
        albedo: proc('marble', 'albedo', { seed: 107 }),
        normal: proc('marble', 'normal', { seed: 107 }),
      },
      mapStrengths: { normal: 0.4 },
    }),
  preset('terrain-strata', 'Terrain Strata',
    'Layered rock strata for landscape surfaces.', {
      surfaceStyle: 'terrain', baseColor: [0.30, 0.38, 0.36],
      secondaryColor: [0.20, 0.22, 0.34], roughness: 0.95, metalness: 0,
      outline: false,
      maps: {
        albedo: proc('terrain-strata', 'albedo', { seed: 109, scale: 1.6 }),
        normal: proc('terrain-strata', 'normal', { seed: 109, scale: 1.6 }),
      },
    }),
  preset('alpha-grille', 'Alpha Grille',
    'Alpha-masked geometric grille (cutout, double-sided).', {
      surfaceStyle: 'metal', baseColor: [0.62, 0.64, 0.72],
      secondaryColor: [0.3, 0.32, 0.42], roughness: 0.42, metalness: 0.8,
      alphaMode: 'mask', alphaCutoff: 0.45, doubleSided: true,
      maps: {
        albedo: proc('geometric-pattern', 'albedo', { seed: 113 }),
        opacity: proc('holographic-grid', 'opacity', { seed: 113, scale: 0.5 }),
        normal: proc('geometric-pattern', 'normal', { seed: 113 }),
      },
    }),
]);

export const materialPresetById = (id) =>
  MATERIAL_PRESETS.find((entry) => entry.id === id) || null;

/** Instantiate a preset as a fresh editable material. */
export function createMaterialPreset(id, overrides = {}) {
  const entry = materialPresetById(id);
  if (!entry) throw new Error(`Unknown material preset "${id}"`);
  return material({
    name: entry.label,
    ...JSON.parse(JSON.stringify(entry.options)),
    ...overrides,
  });
}

/** Apply a preset onto an existing material, preserving its name unless
 *  the caller asks otherwise. Returns a new material object. */
export function applyMaterialPreset(source, id, { keepName = true } = {}) {
  const next = createMaterialPreset(id);
  if (keepName && source?.name) next.name = source.name;
  return next;
}

/** Duplicate a material for independent editing. */
export const duplicateMaterial = (source, name) =>
  cloneMaterial(source, name ? { name } : {});
