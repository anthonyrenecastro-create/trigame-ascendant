// Scene graph + ECS-lite with stable entity IDs.
// One persistent World holds every entity; camera perspectives only change
// how the world is viewed, never reset it. Entities are plain records:
// { id, name, parent, children, position, quaternion, scale,
//   geometry, material, instanced, castShadow, components: {} }
// World matrices are recomputed each frame from the hierarchy.

import { mFromTRS, mMultiply, mTranslation, qIdentity } from './math.js';
import {
  TEXTURE_SLOTS, normalizeTextureRef, cloneTextureRef, serializeTextureRef,
  normalizeUvTransform,
} from './textures.js';

export class World {
  constructor() {
    this.entities = new Map();
    this.nextId = 1;
    this.time = 0;
    this.root = this.createEntity('root');
  }

  createEntity(name, opts = {}) {
    const entity = {
      id: this.nextId++,
      name,
      parent: null,
      children: [],
      position: opts.position ? [...opts.position] : [0, 0, 0],
      quaternion: opts.quaternion ? [...opts.quaternion] : qIdentity(),
      scale: opts.scale ? [...opts.scale] : [1, 1, 1],
      geometry: opts.geometry || null,
      material: opts.material || null,
      instanced: !!opts.instanced,
      castShadow: opts.castShadow !== false,
      visible: opts.visible !== false,
      components: opts.components || {},
      worldMatrix: null,
      worldPosition: [0, 0, 0],
      worldRadius: 0,
    };
    this.entities.set(entity.id, entity);
    if (opts.parent) this.attach(entity, opts.parent);
    else if (this.root && entity !== this.root) this.attach(entity, this.root);
    return entity;
  }

  attach(entity, parent) {
    if (entity.parent) {
      const i = entity.parent.children.indexOf(entity);
      if (i >= 0) entity.parent.children.splice(i, 1);
    }
    entity.parent = parent;
    parent.children.push(entity);
  }

  /** Entities carrying a component key, e.g. world.query('agent'). */
  query(component) {
    const out = [];
    for (const e of this.entities.values()) {
      if (component in e.components) out.push(e);
    }
    return out;
  }

  /** Recompute world matrices/radii; returns flat list of drawable entities. */
  updateTransforms() {
    const drawables = [];
    const walk = (entity, parentMatrix, parentScale) => {
      const local = mFromTRS(entity.position, entity.quaternion, entity.scale);
      entity.worldMatrix = parentMatrix ? mMultiply(parentMatrix, local) : local;
      entity.worldPosition = mTranslation(entity.worldMatrix);
      const s = Math.max(Math.abs(entity.scale[0]), Math.abs(entity.scale[1]),
        Math.abs(entity.scale[2])) * parentScale;
      entity.worldRadius = entity.geometry ? entity.geometry.radius * s : 0;
      if (entity.visible && entity.geometry && entity.material) drawables.push(entity);
      for (const child of entity.children) {
        if (child.visible) walk(child, entity.worldMatrix, s);
      }
    };
    walk(this.root, null, 1);
    return drawables;
  }
}

/** Surface families understood by the WebGL2 cel shader. The string form is
 *  deliberate: project JSON stays readable and older saves can omit it. */
export const SURFACE_STYLES = Object.freeze([
  'plain', 'stone', 'metal', 'crystal', 'terrain', 'foliage', 'energy',
]);

const clamp01 = (value, fallback) => {
  const n = Number.isFinite(value) ? value : fallback;
  return Math.min(1, Math.max(0, n));
};
const colorOr = (value, fallback) => Array.isArray(value) && value.length === 3 &&
  value.every((v) => Number.isFinite(v)) ? [...value] : [...fallback];

/** Cel material, mirroring the Python reference Material fields.
 *  Wave 1 (v0.3) adds layered-surface controls without changing the meaning
 *  of existing fields: secondaryColor is the deep/vein tone mixed in by
 *  procedural detail, roughness/metalness drive the stylized specular and
 *  analytic environment reflection, and surfaceStyle selects the procedural
 *  detail family. Wave 2 adds a hybrid PBR + cel texture architecture:
 *  albedo / normal / roughness / metalness / AO / emissive / opacity /
 *  height maps (procedural, embedded PNG/JPEG/WebP, external, atlas or
 *  texture-array descriptors), per-map and material-level UV transforms,
 *  alpha modes (opaque / transparent / masked), double-sided rendering,
 *  parallax height mapping and adjustable shadow colour. Every new field
 *  is optional so v0.2 project JSON and WorldKit materials keep working. */
export const ALPHA_MODES = Object.freeze(['opaque', 'transparent', 'mask']);

export function material(opts = {}) {
  const baseColor = colorOr(opts.baseColor, [0.75, 0.72, 0.78]);
  const surfaceStyle = SURFACE_STYLES.includes(opts.surfaceStyle)
    ? opts.surfaceStyle : 'plain';
  const maps = {};
  for (const slot of TEXTURE_SLOTS) {
    const authored = opts.maps?.[slot] ?? opts[`${slot}Map`] ?? null;
    maps[slot] = authored ? normalizeTextureRef(authored, slot) : null;
  }
  const mapStrengths = {};
  for (const slot of TEXTURE_SLOTS) {
    mapStrengths[slot] = clamp01(
      opts.mapStrengths?.[slot] ?? opts[`${slot}MapStrength`],
      slot === 'ao' ? 0.85 : 1);
    if (slot === 'normal') {
      mapStrengths[slot] = Math.min(3, Math.max(0,
        Number.isFinite(opts.mapStrengths?.normal ?? opts.normalStrength)
          ? (opts.mapStrengths?.normal ?? opts.normalStrength) : 1));
    }
  }
  const opacity = clamp01(opts.opacity, 1);
  const alphaMode = ALPHA_MODES.includes(opts.alphaMode)
    ? opts.alphaMode : (opacity < 1 ? 'transparent' : 'opaque');
  return {
    name: opts.name || 'material',
    baseColor,
    secondaryColor: colorOr(opts.secondaryColor,
      baseColor.map((v) => v * 0.58)),
    ambient: opts.ambient ?? 0.34,
    diffuseBands: opts.diffuseBands ?? 3, // 0 = smooth
    specularStrength: opts.specularStrength ?? 0.35,
    specularPower: opts.specularPower ?? 32,
    rimStrength: opts.rimStrength ?? 0.45,
    rimColor: colorOr(opts.rimColor, [0.65, 0.75, 1.0]),
    emissiveColor: colorOr(opts.emissiveColor, [0, 0, 0]),
    emissiveStrength: opts.emissiveStrength ?? 0,
    emissivePulse: opts.emissivePulse ?? 0,
    checkerStrength: opts.checkerStrength ?? 0,
    checkerScale: opts.checkerScale ?? 6,
    surfaceStyle,
    detailStrength: clamp01(opts.detailStrength,
      surfaceStyle === 'plain' ? 0.12 : 0.55),
    detailScale: Number.isFinite(opts.detailScale) && opts.detailScale > 0
      ? opts.detailScale : 1.35,
    roughness: clamp01(opts.roughness ?? opts.roughnessFactor,
      surfaceStyle === 'metal' ? 0.34 : 0.72),
    metalness: clamp01(opts.metalness ?? opts.metallicFactor,
      surfaceStyle === 'metal' ? 0.82 : 0.04),
    reflectionStrength: clamp01(opts.reflectionStrength,
      surfaceStyle === 'metal' || surfaceStyle === 'crystal' ? 0.55 : 0.12),
    fresnelStrength: clamp01(opts.fresnelStrength,
      surfaceStyle === 'crystal' || surfaceStyle === 'energy' ? 0.72 : 0.28),
    emissivePattern: clamp01(opts.emissivePattern,
      surfaceStyle === 'energy' ? 0.75 : 0),
    opacity,
    alphaMode,
    alphaCutoff: clamp01(opts.alphaCutoff, 0.5),
    doubleSided: !!opts.doubleSided,
    shadowColor: colorOr(opts.shadowColor, [0.50, 0.54, 0.74]),
    shadowStrength: clamp01(opts.shadowStrength, 1),
    heightScale: Number.isFinite(opts.heightScale)
      ? Math.min(0.25, Math.max(0, opts.heightScale)) : 0.035,
    parallaxSteps: Number.isFinite(opts.parallaxSteps)
      ? Math.min(24, Math.max(0, Math.round(opts.parallaxSteps))) : 0,
    uvTransform: normalizeUvTransform(opts.uvTransform),
    maps,
    mapStrengths,
    outline: opts.outline !== false,
    outlineWidth: opts.outlineWidth ?? 0.018,
    outlinePixels: Number.isFinite(opts.outlinePixels) && opts.outlinePixels > 0
      ? opts.outlinePixels : 1.35,
    outlineColor: colorOr(opts.outlineColor, [0.05, 0.04, 0.09]),
  };
}

/** Deep-clone a material (colours, maps, transforms) with overrides. */
export function cloneMaterial(source, overrides = {}) {
  if (!source) return material(overrides);
  const maps = {};
  for (const slot of TEXTURE_SLOTS) {
    maps[slot] = source.maps?.[slot]
      ? cloneTextureRef(source.maps[slot], slot) : null;
  }
  return material({
    ...source,
    baseColor: [...source.baseColor],
    secondaryColor: [...(source.secondaryColor || source.baseColor)],
    rimColor: [...source.rimColor],
    emissiveColor: [...source.emissiveColor],
    outlineColor: [...source.outlineColor],
    shadowColor: [...(source.shadowColor || [0.5, 0.54, 0.74])],
    uvTransform: normalizeUvTransform(source.uvTransform),
    maps,
    mapStrengths: { ...(source.mapStrengths || {}) },
    ...overrides,
  });
}

/** Plain-JSON material for project files and WorldKit packages. */
export function serializeMaterial(source) {
  if (!source) return null;
  const cloned = cloneMaterial(source);
  const maps = {};
  for (const slot of TEXTURE_SLOTS) {
    maps[slot] = cloned.maps[slot]
      ? serializeTextureRef(cloned.maps[slot], slot) : null;
  }
  return { ...cloned, maps };
}

/** True when the material must render in the transparent pass. */
export const materialIsTransparent = (mat) =>
  mat.alphaMode === 'transparent' || mat.opacity < 1;
