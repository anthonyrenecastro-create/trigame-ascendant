// Ascendant Material Laboratory (v0.3 Wave 2 validation environment).
//
// A dedicated scene for exercising the texture/material system: textured
// architecture, spacecraft hull panels, stylized humanoids, robotic armor,
// reflective metals, transparent glass/water, emissive energy structures,
// procedural terrain, a preset comparison wall and a texture-array wall.
// Lighting presets let the same materials be judged under different light.
// Wave 3 adds an animated character showcase: segmented humanoid/robot/
// warden characters plus a GPU-skinned character, cycling locomotion
// and combat states on their plinths.

import { World, material } from './scene.js';
import * as geo from './geometry.js';
import { qAxisAngle, qMul } from './math.js';
import {
  MATERIAL_PRESETS, createMaterialPreset, materialArrayAlbedo,
  MATERIAL_ARRAY_LAYERS,
} from './materials.js';
import {
  buildCharacter, buildSkinnedCharacter, characterRigPreset,
} from './characters.js';

export const LAB_LIGHTING = Object.freeze({
  dusk: {
    label: 'Sanctum dusk', lightDir: [0.55, 0.62, 0.38],
    fogColor: [0.27, 0.23, 0.39], fogDensity: 0.0075, exposure: 1.1,
    skyZenith: [0.035, 0.05, 0.17], skyHorizon: [0.56, 0.33, 0.43],
    skyColor: [0.38, 0.44, 0.68], groundColor: [0.22, 0.17, 0.26],
    fillColor: [0.30, 0.38, 0.64],
  },
  noon: {
    label: 'High noon', lightDir: [0.25, 0.95, 0.18],
    fogColor: [0.55, 0.62, 0.78], fogDensity: 0.004, exposure: 1.0,
    skyZenith: [0.12, 0.32, 0.72], skyHorizon: [0.72, 0.80, 0.92],
    skyColor: [0.62, 0.70, 0.88], groundColor: [0.36, 0.34, 0.30],
    fillColor: [0.45, 0.52, 0.70],
  },
  night: {
    label: 'Energy night', lightDir: [-0.45, 0.55, -0.3],
    fogColor: [0.05, 0.06, 0.14], fogDensity: 0.011, exposure: 1.18,
    skyZenith: [0.01, 0.02, 0.07], skyHorizon: [0.12, 0.10, 0.26],
    skyColor: [0.14, 0.20, 0.42], groundColor: [0.06, 0.06, 0.12],
    fillColor: [0.16, 0.30, 0.55],
  },
  studio: {
    label: 'Studio neutral', lightDir: [0.4, 0.8, 0.55],
    fogColor: [0.32, 0.33, 0.38], fogDensity: 0.0025, exposure: 1.05,
    skyZenith: [0.22, 0.24, 0.32], skyHorizon: [0.55, 0.56, 0.62],
    skyColor: [0.62, 0.64, 0.70], groundColor: [0.30, 0.30, 0.33],
    fillColor: [0.5, 0.52, 0.58],
  },
});

const yaw = (angle) => qAxisAngle([0, 1, 0], angle);
const pitch = (angle) => qAxisAngle([1, 0, 0], angle);

export function buildMaterialLabWorld() {
  const world = new World();
  const box = geo.box(), bevel = geo.beveledBox(0.07);
  const sphere = geo.sphere(0.5, 28, 20);
  const cyl = geo.cylinder(0.5, 1, 22);
  const cone = geo.cone(0.5, 1, 16);
  const torus = geo.torus(0.5, 0.045, 40, 10);
  const add = (name, geometry, mat, position, scale, opts = {}) =>
    world.createEntity(name, { geometry, material: mat, position, scale, ...opts });

  const stone = createMaterialPreset('violet-carved-stone');
  const plaza = createMaterialPreset('plaza-inlay');
  const hull = createMaterialPreset('spacecraft-hull');
  const aurum = createMaterialPreset('polished-aurum');
  const crystal = createMaterialPreset('resonance-crystal');
  const glass = createMaterialPreset('canopy-glass');
  const water = createMaterialPreset('still-water');
  const energy = createMaterialPreset('emissive-energy');
  const biomech = createMaterialPreset('biomechanical-architecture');
  const terrain = createMaterialPreset('terrain-strata');
  const grille = createMaterialPreset('alpha-grille');
  const holo = createMaterialPreset('holographic-field');

  // Ground: plaza inlay over procedural terrain rim.
  add('lab-terrain', geo.terrain(76, 42, 23, 2.4), terrain, [0, -1.7, -8],
    [1, 1, 1], { castShadow: false });
  plaza.uvTransform = { repeat: [5, 3.5], offset: [0, 0], rotation: 0 };
  add('lab-floor', box, plaza, [0, -0.25, 0], [34, 0.5, 24],
    { castShadow: false });

  // Textured architecture bay (left): columns, arch, panels, grille.
  const column = geo.column(), arch = geo.archFrame(), panel = geo.panel();
  for (const x of [-13.5, -10.5, -7.5]) {
    add('lab-column', column, stone, [x, 0, -6], [2.2, 6.4, 2.2],
      { instanced: true });
  }
  add('lab-arch', arch, stone, [-10.5, 0, -3.4], [5.4, 6.2, 1.4]);
  add('lab-panel', panel, biomech, [-13.2, 2.4, -3.2], [2.6, 3.6, 1]);
  add('lab-panel', panel, hull, [-7.8, 2.4, -3.2], [2.6, 3.6, 1]);
  add('lab-grille', box, grille, [-10.5, 2.2, -1.2], [4.6, 4.4, 0.12]);
  add('lab-dais', geo.dais(), stone, [-10.5, 0, 1.6], [5.2, 0.7, 5.2]);

  // Spacecraft hull bay (right): hull body, canopy, fins, engine glow.
  const ship = world.createEntity('lab-spacecraft', { position: [10.5, 1.5, -4.5] });
  const shipAdd = (name, geometry, mat, pos, scale, quaternion) =>
    world.createEntity(name, { parent: ship, geometry, material: mat,
      position: pos, scale, quaternion });
  shipAdd('hull-body', cyl, hull, [0, 0, 0], [2.4, 7.5, 2.4],
    qAxisAngle([1, 0, 0], Math.PI / 2));
  shipAdd('hull-nose', cone, aurum, [0, 0, 4.6], [2.2, 2.6, 2.2],
    qAxisAngle([1, 0, 0], Math.PI / 2));
  shipAdd('canopy', sphere, glass, [0, 0.85, 2.2], [1.7, 1.1, 2.6]);
  for (const side of [-1, 1]) {
    shipAdd('wing', bevel, hull, [side * 2.6, -0.25, -1.6],
      [3.6, 0.18, 1.9], yaw(side * -0.28));
    shipAdd('engine', cyl, energy, [side * 1.15, 0, -3.9],
      [1.05, 0.7, 1.05], qAxisAngle([1, 0, 0], Math.PI / 2));
    shipAdd('fin', bevel, aurum, [side * 0.7, 1.15, -3.2],
      [0.16, 1.7, 1.5], yaw(side * 0.2));
  }
  add('lab-pad', cyl, stone, [10.5, 0.12, -4.5], [11, 0.24, 11]);
  add('lab-pad-ring', torus, energy, [10.5, 0.3, -4.5], [10.4, 0.5, 10.4],
    { castShadow: false });

  // Humanoids: cel character + robotic armor, on plinths.
  add('plinth-a', cyl, stone, [-3.4, 0.25, 2.8], [2.2, 0.5, 2.2]);
  add('plinth-b', cyl, stone, [0.4, 0.25, 2.8], [2.2, 0.5, 2.2]);
  add('plinth-c', cyl, stone, [-1.5, 0.25, 5.6], [2.0, 0.5, 2.0]);
  add('plinth-d', cyl, stone, [2.3, 0.25, 5.6], [2.0, 0.5, 2.0]);
  // Animated character showcase (Wave 3). Each controller cycles states
  // in update(): walk-in-place, run, talk, attack/block/hit rotation.
  const characters = [
    { controller: buildCharacter(world, { name: 'lab-humanoid',
        rig: characterRigPreset('guard'), position: [-3.4, 0.5, 2.8],
        yaw: 0.35, role: 'guard' }), speed: 1.7 },
    { controller: buildCharacter(world, { name: 'lab-robot',
        rig: characterRigPreset('robot'), position: [0.4, 0.5, 2.8],
        yaw: -0.3, phase: 0.4, role: 'robot' }), speed: 0 },
    { controller: buildCharacter(world, { name: 'lab-warden',
        rig: characterRigPreset('warden'), position: [-1.5, 0.5, 5.6],
        yaw: 0.15, role: 'warden' }), speed: 0, talk: true },
    { controller: buildSkinnedCharacter(world, { name: 'lab-skinned',
        rig: characterRigPreset('acolyte'), position: [2.3, 0.5, 5.6],
        yaw: -0.2, role: 'skinned' }), speed: 3.4 },
  ];

  // Reflective / transparent / emissive cluster (centre-right).
  add('mirror-sphere', sphere, aurum, [4.6, 1.5, 2.6], [2.2, 2.2, 2.2]);
  add('glass-sphere', sphere, glass, [7.2, 1.3, 3.2], [1.9, 1.9, 1.9]);
  add('crystal-cluster', geo.crystalCluster(), crystal, [5.9, 0, 5.6],
    [2.6, 2.6, 2.6]);
  add('water-pool', cyl, water, [9.8, 0.16, 3.4], [4.6, 0.32, 4.6],
    { castShadow: false });
  add('holo-panel', box, holo, [12.6, 2.4, 1.2], [3.4, 4.2, 0.08],
    { quaternion: yaw(-0.4), castShadow: false });
  add('energy-pylon', geo.obelisk(), energy, [13.4, 0, 5.2], [1.5, 4.6, 1.5]);
  add('energy-ring', torus, energy, [5.9, 3.4, 5.6], [3.2, 3.2, 3.2],
    { quaternion: pitch(0.5), castShadow: false });

  // Preset comparison wall: every library preset on a sphere, two rows.
  const wallZ = -9.5;
  add('comparison-backdrop', box, stone, [0, 3.1, wallZ - 0.7],
    [31, 6.6, 0.5], { castShadow: false });
  MATERIAL_PRESETS.forEach((entry, index) => {
    const col = index % 12, row = Math.floor(index / 12);
    add(`preset-${entry.id}`, sphere, createMaterialPreset(entry.id),
      [-13.75 + col * 2.5, 4.55 - row * 2.5, wallZ + 0.85], [1.65, 1.65, 1.65]);
  });

  // Texture-array wall: one GPU array texture, six layers on planes.
  MATERIAL_ARRAY_LAYERS.forEach((layer, index) => {
    const mat = material({
      name: `array-${layer.id}`, surfaceStyle: 'plain',
      baseColor: [0.60, 0.60, 0.68], secondaryColor: [0.4, 0.4, 0.48],
      roughness: 0.55, outline: false, checkerStrength: 0,
      detailStrength: 0.15,
      maps: { albedo: materialArrayAlbedo(layer.id) },
    });
    add(`array-${layer.id}`, box, mat,
      [-12.5 + index * 2.6, 0.95, 8.6], [2.2, 1.9, 0.14]);
  });
  add('array-label-plinth', box, stone, [-6, 0.08, 8.6], [16.5, 0.16, 0.7]);

  let labTime = 0;
  const actionCycle = ['attack', 'block', 'hit', 'interact'];
  function update(dt) {
    labTime += dt;
    characters.forEach((entry, index) => {
      const { controller } = entry;
      if (entry.talk && !controller.animator.busy &&
          Math.floor(labTime / 3.2) % 2 === 0) {
        controller.play('talk');
      }
      if (index === 1 && !controller.animator.busy) {
        const slot = Math.floor(labTime / 2.4) % actionCycle.length;
        if (entry.lastSlot !== slot) {
          entry.lastSlot = slot;
          controller.play(actionCycle[slot]);
        }
      }
      controller.update(dt, {
        speed: entry.speed, groundHeightAt: () => 0,
      });
    });
  }
  update(0);
  return { world, presetCount: MATERIAL_PRESETS.length,
    arrayLayers: MATERIAL_ARRAY_LAYERS.length, characters, update };
}
