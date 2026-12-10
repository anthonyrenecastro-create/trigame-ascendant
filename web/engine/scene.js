// Scene graph + ECS-lite with stable entity IDs.
// One persistent World holds every entity; camera perspectives only change
// how the world is viewed, never reset it. Entities are plain records:
// { id, name, parent, children, position, quaternion, scale,
//   geometry, material, instanced, castShadow, components: {} }
// World matrices are recomputed each frame from the hierarchy.

import { mFromTRS, mMultiply, mTranslation, qIdentity } from './math.js';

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

/** Cel material, mirroring the Python reference Material fields. */
export function material(opts = {}) {
  return {
    name: opts.name || 'material',
    baseColor: opts.baseColor || [0.75, 0.72, 0.78],
    ambient: opts.ambient ?? 0.34,
    diffuseBands: opts.diffuseBands ?? 3, // 0 = smooth
    specularStrength: opts.specularStrength ?? 0.35,
    specularPower: opts.specularPower ?? 32,
    rimStrength: opts.rimStrength ?? 0.45,
    rimColor: opts.rimColor || [0.65, 0.75, 1.0],
    emissiveColor: opts.emissiveColor || [0, 0, 0],
    emissiveStrength: opts.emissiveStrength ?? 0,
    emissivePulse: opts.emissivePulse ?? 0,
    checkerStrength: opts.checkerStrength ?? 0,
    checkerScale: opts.checkerScale ?? 6,
    opacity: opts.opacity ?? 1,
    outline: opts.outline !== false,
    outlineWidth: opts.outlineWidth ?? 0.018,
    outlineColor: opts.outlineColor || [0.05, 0.04, 0.09],
  };
}
