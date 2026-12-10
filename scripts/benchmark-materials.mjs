// CPU-side material/texture benchmarks (Node). Measured, not estimated.
// GPU frame benchmarks live in scripts/browser-material-check.mjs
// (SwiftShader software GL — not real-GPU evidence).
//
// Usage: node scripts/benchmark-materials.mjs

import {
  generateProceduralTexture, packTextureAtlas, createProceduralAtlas,
  TextureMemoryManager, estimateTextureBytes, encodePNG,
} from '../web/engine/textures.js';
import { MATERIAL_PRESETS, createMaterialPreset } from '../web/engine/materials.js';
import { serializeMaterial, material } from '../web/engine/scene.js';
import { buildSanctumWorld, SANCTUM_MATERIALS } from '../web/engine/world.js';
import { buildMaterialLabWorld } from '../web/engine/material-lab.js';

function bench(label, fn, iterations = 5) {
  fn(); // warm up
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  const ms = (performance.now() - start) / iterations;
  console.log(`${label.padEnd(58)} ${ms.toFixed(2)} ms`);
  return ms;
}

console.log('TriGame Ascendant — material/texture CPU benchmarks');
console.log(`Node ${process.version}, ${process.platform}/${process.arch}\n`);

for (const size of [128, 256, 512, 1024]) {
  bench(`procedural carved-stone albedo ${size}x${size}`,
    () => generateProceduralTexture(
      { kind: 'carved-stone', channel: 'albedo', width: size, height: size, seed: 11 }),
    size >= 1024 ? 2 : 5);
}
bench('procedural carved-stone normal 256x256',
  () => generateProceduralTexture(
    { kind: 'carved-stone', channel: 'normal', width: 256, height: 256, seed: 11 }));
bench('procedural energy-circuit emissive 256x256',
  () => generateProceduralTexture(
    { kind: 'energy-circuit', channel: 'emissive', width: 256, height: 256, seed: 89 }));
bench('PNG encode 256x256 (stored DEFLATE)',
  () => encodePNG(generateProceduralTexture(
    { kind: 'marble', channel: 'albedo', width: 256, height: 256, seed: 3 })));

const tiles = ['carved-stone', 'brushed-alloy', 'crystal-vein', 'foliage-cluster']
  .map((kind, i) => ({ id: kind, kind, channel: 'albedo', seed: 11 + i * 12,
    width: 256, height: 256 }));
bench('atlas pack 4x256px tiles', () => packTextureAtlas(tiles, { padding: 8 }), 50);
bench('atlas compose 4x256px tiles (generate + pack + extrude)',
  () => createProceduralAtlas(tiles, { padding: 8 }), 3);

bench('create all material presets', () => {
  for (const preset of MATERIAL_PRESETS) createMaterialPreset(preset.id);
}, 20);
bench('serialize + restore spacecraft-hull material', () => {
  const mat = createMaterialPreset('spacecraft-hull');
  material(JSON.parse(JSON.stringify(serializeMaterial(mat))));
}, 50);

bench('memory manager: 1000 register/acquire/release/evict cycle', () => {
  const manager = new TextureMemoryManager({ budgetBytes: 8 * 1024 * 1024 });
  for (let i = 0; i < 1000; i++) {
    manager.register(`tex-${i}`, estimateTextureBytes(256, 256));
  }
  for (let i = 0; i < 100; i++) manager.acquire(`tex-${i}`);
  for (let i = 0; i < 100; i++) manager.release(`tex-${i}`);
  manager.evictToBudget();
}, 10);

bench('build Sanctum world (509 entities, textured materials)',
  () => buildSanctumWorld(), 10);
bench('build Material Laboratory world', () => buildMaterialLabWorld(), 10);

const textured = Object.values(SANCTUM_MATERIALS)
  .filter((mat) => Object.values(mat.maps).some(Boolean)).length;
console.log(`\nSanctum textured materials: ${textured}/` +
  `${Object.keys(SANCTUM_MATERIALS).length}`);
console.log(`Preset library: ${MATERIAL_PRESETS.length} presets`);
console.log('Estimated GPU bytes, one 256x256 RGBA8 + mips: ' +
  `${estimateTextureBytes(256, 256)}`);
// BRMO investigation data point: compressed storage size is NOT decoded
// GPU memory. A stored-block PNG of this texture vs its GPU footprint:
const pngBytes = encodePNG(generateProceduralTexture(
  { kind: 'carved-stone', channel: 'albedo', width: 256, height: 256, seed: 11 }));
console.log(`Stored-block PNG bytes (same texture): ${pngBytes.length} ` +
  `(storage only; GPU still allocates ${estimateTextureBytes(256, 256)} bytes)`);
