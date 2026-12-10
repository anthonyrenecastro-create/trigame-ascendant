// Wave 2 texture/material system tests (DOM-free core).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  TEXTURE_SLOTS, PROCEDURAL_TEXTURE_KINDS, normalizeTextureRef, serializeTextureRef,
  validateTextureRef, textureRefKey, transformUv, normalizeUvTransform,
  sniffImageFormat, inspectImageHeader, encodePNG, dataUrlToBytes,
  bytesToDataUrl, generateProceduralTexture, proceduralTextureRef,
  proceduralTexturePngDataUrl, packTextureAtlas, composeTextureAtlas,
  createProceduralAtlas, proceduralAtlasRef, proceduralArrayRef,
  estimateTextureBytes, mipLevelCount, TextureMemoryManager,
  tileablePerlin, tileableSimplex, tileableVoronoi, tileableFbm,
} from '../engine/textures.js';
import { material, cloneMaterial, serializeMaterial, materialIsTransparent }
  from '../engine/scene.js';
import {
  box, sphere, prism, octahedron, column, mergeGeometries, computeTangents,
  ensureGeometryUvs, transformGeometryUvs,
} from '../engine/geometry.js';
import {
  MATERIAL_PRESETS, createMaterialPreset, applyMaterialPreset,
  duplicateMaterial, sanctumAtlasAlbedo, materialArrayAlbedo,
} from '../engine/materials.js';
import { SANCTUM_MATERIALS } from '../engine/world.js';
import { buildMaterialLabWorld, LAB_LIGHTING } from '../engine/material-lab.js';
import {
  serializeProject, validateProject, worldFromProject,
} from '../engine/studio-core.js';
import { World } from '../engine/scene.js';
import {
  exportMaterialPackage, importMaterialPackage, validateManifest,
  parseGLTF, parseGLB, inspectWebP,
} from '../engine/worldkit.js';
import { CEL_FRAGMENT_SOURCE, CEL_VERTEX_SOURCE } from '../engine/renderer.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('texture descriptor normalization: shorthands and defaults', () => {
  const proc = normalizeTextureRef('carved-stone', 'albedo');
  assert.equal(proc.source, 'procedural');
  assert.equal(proc.colorSpace, 'srgb');
  assert.equal(proc.filter, 'linear-mipmap-linear');
  const normal = normalizeTextureRef({ kind: 'carved-stone' }, 'normal');
  assert.equal(normal.colorSpace, 'linear');
  const embedded = normalizeTextureRef({ dataUrl: 'data:image/png;base64,AAAA' });
  assert.equal(embedded.source, 'embedded');
  const external = normalizeTextureRef({ uri: 'textures/a.webp' }, 'emissive');
  assert.equal(external.source, 'external');
  assert.equal(normalizeTextureRef(null), null);
  assert.equal(normalizeTextureRef(42), null);
});

test('texture descriptor validation reports specific errors', () => {
  assert.deepEqual(validateTextureRef(null, 'maps.albedo'), []);
  assert.ok(validateTextureRef({ source: 'bogus' }, 'x')
    .some((e) => e.includes('source')));
  assert.ok(validateTextureRef({ source: 'embedded' }, 'x').length > 0,
    'embedded without dataUrl is rejected');
  assert.ok(validateTextureRef({ source: 'procedural',
    procedural: { kind: 'nope', channel: 'albedo' } }, 'x')
    .some((e) => e.includes('kind')));
  assert.ok(validateTextureRef({ source: 'external', uri: 'a.png',
    filter: 'cubic' }, 'x').some((e) => e.includes('filter')));
  assert.ok(validateTextureRef({ source: 'external', uri: 'a.png',
    wrapS: 'tile' }, 'x').some((e) => e.includes('wrapS')));
  assert.deepEqual(validateTextureRef(
    proceduralTextureRef('marble', 'albedo'), 'x'), []);
});

test('texture serialization round-trips and dedup keys ignore transforms', () => {
  const ref = proceduralTextureRef('panelled-hull', 'normal', { seed: 5 });
  const serialized = serializeTextureRef(ref);
  assert.deepEqual(JSON.parse(JSON.stringify(serialized)), serialized);
  const restored = normalizeTextureRef(serialized, 'normal');
  assert.equal(textureRefKey(restored, 'normal'), textureRefKey(ref, 'normal'));
  const shifted = { ...ref, transform: { offset: [0.5, 0], repeat: [2, 2], rotation: 1 } };
  assert.equal(textureRefKey(shifted, 'normal'), textureRefKey(ref, 'normal'),
    'same GPU texture despite different UV transform');
  const otherSeed = proceduralTextureRef('panelled-hull', 'normal', { seed: 6 });
  assert.notEqual(textureRefKey(otherSeed, 'normal'), textureRefKey(ref, 'normal'));
});

test('UV transforms: repeat/offset/rotation and atlas regions', () => {
  const t = normalizeUvTransform({ repeat: [2, 3], offset: [0.25, -0.5] });
  // Repeat/rotation pivot on the UV centre (matches the GLSL helper).
  assert.deepEqual(transformUv([0.5, 0.5], t), [0.75, 0]);
  assert.deepEqual(transformUv([1, 1], { repeat: [2, 2] }), [1.5, 1.5]);
  const rot = normalizeUvTransform({ rotation: Math.PI / 2 });
  const [u, v] = transformUv([1, 0.5], rot);
  assert.ok(near(u, 0.5, 1e-12) && near(v, 1, 1e-12), `${u},${v}`);
  const region = { u0: 0.5, v0: 0, u1: 1, v1: 0.5 };
  assert.deepEqual(transformUv([0, 0], {}, region), [0.5, 0]);
  const nearEdge = transformUv([0.999, 0.999], {}, region);
  assert.ok(nearEdge[0] > 0.99 && nearEdge[1] > 0.49);
  // Exact integer UVs wrap to the region start (internal tiling).
  assert.deepEqual(transformUv([1, 1], {}, region), [0.5, 0]);
  // Internal tiling wraps inside the region instead of bleeding out.
  const tiled = transformUv([0.75, 0.25], { repeat: [2, 2] }, region);
  assert.ok(tiled[0] >= 0.5 && tiled[0] <= 1 && tiled[1] >= 0 && tiled[1] <= 0.5);
});

test('image header inspection: PNG/JPEG/WebP fixtures and invalid data', () => {
  const png = encodePNG(generateProceduralTexture(
    { kind: 'marble', channel: 'albedo', width: 32, height: 16, seed: 3 }));
  assert.equal(sniffImageFormat(png), 'png');
  const pngInfo = inspectImageHeader(png);
  assert.equal(pngInfo.width, 32);
  assert.equal(pngInfo.height, 16);

  // Minimal JPEG: SOI, APP0, SOF0 (height 8, width 24), EOI.
  const jpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x08, 0x00, 0x18, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  assert.equal(sniffImageFormat(jpeg), 'jpeg');
  const jpegInfo = inspectImageHeader(jpeg);
  assert.equal(jpegInfo.width, 24);
  assert.equal(jpegInfo.height, 8);

  // WebP VP8L header: RIFF/WEBP/VP8L + 14-bit dims-1 packed.
  const webp = new Uint8Array(30);
  webp.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  webp.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  webp.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  webp[20] = 0x2f;
  const w = 63, h = 31; // stored as w-1, h-1 in 14 bits each
  const packed = (w - 1) | ((h - 1) << 14);
  webp[21] = packed & 0xff;
  webp[22] = (packed >> 8) & 0xff;
  webp[23] = (packed >> 16) & 0xff;
  webp[24] = (packed >> 24) & 0xff;
  assert.equal(sniffImageFormat(webp), 'webp');
  const webpInfo = inspectImageHeader(webp);
  assert.equal(webpInfo.width, w);
  assert.equal(webpInfo.height, h);
  assert.equal(inspectWebP(webp).format, 'webp');

  assert.throws(() => inspectImageHeader(new Uint8Array([1, 2, 3, 4])),
    /Unsupported/);
  assert.throws(() => inspectImageHeader(png.subarray(0, 12)), /truncated/);
  assert.throws(() => inspectImageHeader(new Uint8Array(0)), /Unsupported/);
});

test('PNG export encodes decodable structure and data URLs round-trip', () => {
  const url = proceduralTexturePngDataUrl(
    { kind: 'energy-circuit', channel: 'emissive', width: 64, height: 64, seed: 9 });
  assert.ok(url.startsWith('data:image/png;base64,'));
  const { bytes } = dataUrlToBytes(url);
  assert.equal(inspectImageHeader(bytes).width, 64);
  assert.equal(bytesToDataUrl(bytes, 'image/png'), url);
});

test('procedural generation is deterministic, seeded, and tileable', () => {
  const a = generateProceduralTexture(
    { kind: 'carved-stone', channel: 'albedo', width: 64, height: 64, seed: 11 });
  const b = generateProceduralTexture(
    { kind: 'carved-stone', channel: 'albedo', width: 64, height: 64, seed: 11 });
  assert.deepEqual([...a.data], [...b.data]);
  const c = generateProceduralTexture(
    { kind: 'carved-stone', channel: 'albedo', width: 64, height: 64, seed: 12 });
  assert.notDeepEqual([...a.data], [...c.data]);
  // Tileability: noise fields agree across the wrap boundary.
  for (const fn of [tileablePerlin, tileableFbm]) {
    assert.ok(near(fn(0, 0.37, 4, 5), fn(1, 0.37, 4, 5), 1e-9));
    assert.ok(near(fn(0.61, 0, 4, 5), fn(0.61, 1, 4, 5), 1e-9));
  }
  assert.deepEqual(tileableVoronoi(0, 0.37, 4, 5),
    tileableVoronoi(1, 0.37, 4, 5));
  // Simplex-style skewed lattice: approximately tileable (documented).
  assert.ok(Math.abs(tileableSimplex(0, 0.37, 4, 5) -
    tileableSimplex(1, 0.37, 4, 5)) < 0.05);
  // Every advertised kind generates every channel without NaNs.
  for (const kind of PROCEDURAL_TEXTURE_KINDS) {
    for (const channel of TEXTURE_SLOTS) {
      const tex = generateProceduralTexture(
        { kind, channel, width: 16, height: 16, seed: 2 });
      assert.equal(tex.data.length, 16 * 16 * 4, `${kind}/${channel}`);
      assert.ok(tex.data.every((v) => v >= 0 && v <= 255));
    }
  }
  const normal = generateProceduralTexture(
    { kind: 'carved-stone', channel: 'normal', width: 32, height: 32, seed: 11 });
  // Flat areas decode to +Z: blue channel dominant.
  assert.ok(normal.data[2] > 180);
});

test('atlas packing, composition, and region mapping', () => {
  const packed = packTextureAtlas([
    { id: 'a', width: 64, height: 64 },
    { id: 'b', width: 64, height: 64 },
    { id: 'c', width: 128, height: 32 },
  ], { padding: 4 });
  assert.ok(packed.width >= 128 && (packed.width & (packed.width - 1)) === 0);
  for (const placement of packed.placements.values()) {
    assert.ok(placement.region.u1 <= 1 && placement.region.v1 <= 1);
    assert.ok(placement.region.u0 < placement.region.u1);
  }
  assert.throws(() => packTextureAtlas(
    [{ id: 'huge', width: 8192, height: 64 }],
    { maxWidth: 1024, maxHeight: 1024 }), /exceeds|does not fit/);
  const tiles = [
    { id: 'stone', kind: 'carved-stone', channel: 'albedo', seed: 11, width: 64, height: 64 },
    { id: 'metal', kind: 'brushed-alloy', channel: 'albedo', seed: 23, width: 64, height: 64 },
  ];
  const atlas = createProceduralAtlas(tiles, { padding: 4 });
  assert.equal(atlas.data.length, atlas.width * atlas.height * 4);
  const ref = proceduralAtlasRef('metal', tiles, { slot: 'albedo' });
  assert.equal(ref.source, 'atlas');
  assert.ok(ref.region.u0 > 0, 'second tile offset in atlas');
  const composed = composeTextureAtlas([
    { id: 'x', width: 8, height: 8,
      data: new Uint8ClampedArray(8 * 8 * 4).fill(200) },
  ], { padding: 2 });
  assert.equal(composed.data.length, composed.width * composed.height * 4);
});

test('texture memory accounting, refcounting, LRU eviction, disposal', () => {
  assert.equal(mipLevelCount(256, 256), 9);
  const bytes = estimateTextureBytes(256, 256, { mipmaps: true });
  assert.ok(bytes > 256 * 256 * 4 && bytes < 256 * 256 * 4 * 1.4);
  assert.equal(estimateTextureBytes(64, 64, { mipmaps: false }), 64 * 64 * 4);
  assert.equal(estimateTextureBytes(64, 64, { mipmaps: false, layers: 6 }),
    64 * 64 * 4 * 6);

  const disposed = [];
  const manager = new TextureMemoryManager({
    budgetBytes: 1000,
    onEvict: (key) => disposed.push(key),
  });
  manager.register('a', 400);
  manager.register('b', 400);
  manager.register('c', 400);
  manager.acquire('a'); // protected by refcount
  const evicted = manager.evictToBudget();
  assert.equal(evicted.length, 1);
  assert.ok(!evicted.includes('a'), 'referenced texture is never evicted');
  assert.equal(disposed.length, 1);
  assert.ok(manager.stats().totalBytes <= 1000);
  manager.release('a');
  manager.setBudget(100);
  assert.ok(manager.stats().totalBytes <= 100);
  // LRU: touching protects from being first out.
  const lru = new TextureMemoryManager({ budgetBytes: 10000 });
  lru.register('old', 100);
  lru.register('new', 100);
  lru.touch('old');
  lru.setBudget(150);
  assert.ok(lru.entries.has('old') && !lru.entries.has('new'));
  assert.equal(lru.dispose('old'), true);
  assert.equal(lru.stats().count, 0);
});

test('material model: backward compatibility and Wave 2 fields', () => {
  const legacy = material({ name: 'legacy', baseColor: [0.5, 0.2, 0.1],
    surfaceStyle: 'stone', roughness: 0.8 });
  assert.equal(legacy.alphaMode, 'opaque');
  assert.deepEqual(Object.keys(legacy.maps).sort(), [...TEXTURE_SLOTS].sort());
  assert.ok(Object.values(legacy.maps).every((m) => m === null));
  assert.equal(materialIsTransparent(legacy), false);

  const pbr = material({
    name: 'pbr', roughnessFactor: 0.25, metallicFactor: 0.9,
    alphaMode: 'mask', alphaCutoff: 0.4, doubleSided: true,
    albedoMap: 'marble', normalMap: { kind: 'marble', seed: 4 },
    uvTransform: { repeat: [3, 3] },
  });
  assert.equal(pbr.roughness, 0.25);
  assert.equal(pbr.metalness, 0.9);
  assert.equal(pbr.maps.albedo.source, 'procedural');
  assert.equal(pbr.maps.normal.colorSpace, 'linear');
  assert.equal(materialIsTransparent(pbr), false, 'mask is not blended');
  assert.equal(materialIsTransparent(material({ opacity: 0.5 })), true);
  assert.equal(materialIsTransparent(
    material({ alphaMode: 'transparent' })), true);

  const cloned = cloneMaterial(pbr);
  cloned.maps.albedo.transform.repeat[0] = 99;
  cloned.baseColor[0] = 0;
  assert.notEqual(pbr.maps.albedo.transform.repeat[0], 99);
  assert.notEqual(pbr.baseColor[0], 0);
  const serialized = serializeMaterial(pbr);
  const restored = material(JSON.parse(JSON.stringify(serialized)));
  assert.equal(restored.maps.albedo.procedural.kind, 'marble');
  assert.equal(restored.alphaMode, 'mask');
  assert.deepEqual(restored.uvTransform.repeat, [3, 3]);
});

test('geometry UVs and tangents across generators and merges', () => {
  for (const geometry of [box(), sphere(0.5, 16, 12), prism(),
      octahedron(), column()]) {
    const vertices = geometry.positions.length / 3;
    assert.equal(geometry.uvs.length, vertices * 2);
    assert.ok(geometry.uvs.every(Number.isFinite));
    const tangents = computeTangents(geometry);
    assert.equal(tangents.length, vertices * 4);
    for (let i = 0; i < vertices; i++) {
      const t = tangents.slice(i * 4, i * 4 + 3);
      assert.ok(Math.abs(Math.hypot(...t) - 1) < 1e-5, 'unit tangent');
      assert.ok(tangents[i * 4 + 3] === 1 || tangents[i * 4 + 3] === -1);
    }
  }
  const merged = mergeGeometries([
    { geometry: box(), matrix: undefined, uvScale: [2, 1] },
    { geometry: box(), atlasRegion: { u0: 0.5, v0: 0, u1: 1, v1: 0.5 } },
  ]);
  assert.equal(merged.uvs.length, (merged.positions.length / 3) * 2);
  const transformed = transformGeometryUvs(box(), { repeat: [4, 4] });
  // Rotation/repeat pivot on the UV centre: 0.5 + (1 - 0.5) * 4 = 2.5.
  assert.equal(Math.max(...transformed.uvs), 2.5);
  const repaired = ensureGeometryUvs(
    { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], uvs: [] }, 'planar');
  assert.equal(repaired.uvs.length, 6);
});

test('material preset library: complete, editable, serializable', () => {
  assert.ok(MATERIAL_PRESETS.length >= 20);
  const ids = new Set(MATERIAL_PRESETS.map((p) => p.id));
  for (const required of ['polished-aurum', 'brushed-alloy', 'weathered-steel',
      'carbon-weave', 'ceramic-glaze', 'cast-concrete', 'violet-carved-stone',
      'resonance-crystal', 'canopy-glass', 'still-water', 'organic-tissue',
      'banner-fabric', 'tooled-leather', 'cel-skin', 'robotic-armor',
      'spacecraft-hull', 'holographic-field', 'emissive-energy',
      'biomechanical-architecture', 'cel-character']) {
    assert.ok(ids.has(required), `preset ${required}`);
  }
  for (const preset of MATERIAL_PRESETS) {
    const mat = createMaterialPreset(preset.id);
    const serialized = serializeMaterial(mat);
    const restored = material(JSON.parse(JSON.stringify(serialized)));
    assert.equal(restored.name, mat.name);
    for (const slot of TEXTURE_SLOTS) {
      assert.deepEqual(validateTextureRef(mat.maps[slot], slot), [],
        `${preset.id}.${slot}`);
    }
  }
  const target = applyMaterialPreset(material({ name: 'target' }),
    'spacecraft-hull');
  assert.equal(target.name, 'target');
  assert.ok(target.maps.albedo);
  const copy = duplicateMaterial(target);
  copy.maps.albedo.transform.repeat[0] = 7;
  assert.notEqual(target.maps.albedo.transform.repeat[0], 7);
  assert.equal(sanctumAtlasAlbedo('stone').source, 'atlas');
  assert.equal(materialArrayAlbedo('hull').source, 'array');
  const arrayRef = proceduralArrayRef('b',
    [{ id: 'a', kind: 'marble' }, { id: 'b', kind: 'concrete' }]);
  assert.equal(arrayRef.layer, 1);
});

test('Sanctum materials carry texture maps; lab scene builds', () => {
  const textured = Object.values(SANCTUM_MATERIALS)
    .filter((mat) => Object.values(mat.maps).some(Boolean));
  assert.ok(textured.length >= 18, `${textured.length} textured Sanctum materials`);
  assert.equal(SANCTUM_MATERIALS.stone.maps.albedo.source, 'atlas');
  assert.ok(SANCTUM_MATERIALS.floor.maps.emissive);
  assert.ok(SANCTUM_MATERIALS.hull.maps.roughness);
  const lab = buildMaterialLabWorld();
  assert.ok(lab.world.entities.size > 80);
  assert.equal(lab.presetCount, MATERIAL_PRESETS.length);
  assert.ok(Object.keys(LAB_LIGHTING).length >= 4);
});

test('project save/load persists maps and texture library', () => {
  const world = new World();
  const mat = createMaterialPreset('weathered-steel');
  world.createEntity('panel', {
    geometry: box(), material: mat, position: [0, 1, 0],
  });
  const library = [proceduralTextureRef('marble', 'albedo', { seed: 8 })];
  const project = serializeProject({
    name: 'Tex Test', world, textures: library,
  });
  assert.deepEqual(validateProject(project), []);
  const restored = worldFromProject(JSON.parse(JSON.stringify(project)));
  const panel = [...restored.entities.values()]
    .find((e) => e.name === 'panel');
  assert.ok(panel.material.maps.albedo);
  assert.equal(panel.material.maps.albedo.procedural.kind, 'weathered-steel');
  assert.equal(project.textures.length, 1);
  // Legacy project without textures/maps still validates and loads.
  const legacy = JSON.parse(JSON.stringify(project));
  delete legacy.textures;
  delete legacy.entities[0].material.maps;
  assert.deepEqual(validateProject(legacy), []);
  assert.ok(worldFromProject(legacy).entities.size > 1);
  // Invalid map is reported, not silently accepted.
  const broken = JSON.parse(JSON.stringify(project));
  broken.entities[0].material.maps.albedo = { source: 'embedded' };
  assert.ok(validateProject(broken).some((e) => e.includes('maps.albedo')));
});

test('WorldKit material packages export/import independently', () => {
  const mat = createMaterialPreset('spacecraft-hull');
  const pkg = exportMaterialPackage(mat);
  assert.deepEqual(validateManifest(pkg), { ok: true, errors: [] });
  assert.equal(pkg.kind, 'material');
  assert.ok(Object.keys(pkg.contents.textures).length >= 3);
  assert.ok(pkg.contents.shader);
  assert.ok(pkg.licensing.provenance);
  const restored = importMaterialPackage(JSON.parse(JSON.stringify(pkg)));
  assert.equal(restored.material.name, 'Spacecraft Hull');
  assert.ok(restored.material.maps.albedo);
  assert.ok(Object.keys(restored.textures).length >= 3);
  assert.throws(() => importMaterialPackage({ ...pkg, kind: 'building' }),
    /not a material package/);
  // Preset + texture-asset references resolve through instantiation data.
  const presetPkg = {
    ...pkg,
    id: 'material-preset-test',
    contents: { materialPreset: 'resonance-crystal' },
  };
  assert.equal(validateManifest(presetPkg).ok, true);
  assert.ok(importMaterialPackage(presetPkg).material.maps.emissive);
});

function gltfFixture() {
  const png = encodePNG(generateProceduralTexture(
    { kind: 'marble', channel: 'albedo', width: 16, height: 16, seed: 1 }));
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const buffer = new Uint8Array(
    positions.byteLength + uvs.byteLength + png.length);
  buffer.set(new Uint8Array(positions.buffer), 0);
  buffer.set(new Uint8Array(uvs.buffer), positions.byteLength);
  const pngOffset = positions.byteLength + uvs.byteLength;
  buffer.set(png, pngOffset);
  const json = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_texture_transform', 'KHR_materials_transmission'],
    buffers: [{ byteLength: buffer.length,
      uri: `data:application/octet-stream;base64,${Buffer.from(buffer).toString('base64')}` }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: uvs.byteLength },
      { buffer: 0, byteOffset: pngOffset, byteLength: png.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
    ],
    images: [{ bufferView: 2, mimeType: 'image/png', name: 'fixture' }],
    samplers: [{ magFilter: 9728, minFilter: 9987, wrapS: 33648, wrapT: 33071 }],
    textures: [{ source: 0, sampler: 0 }],
    materials: [{
      name: 'fixture-material',
      pbrMetallicRoughness: {
        baseColorFactor: [0.8, 0.7, 0.6, 0.9],
        baseColorTexture: { index: 0, extensions: {
          KHR_texture_transform: { offset: [0.1, 0.2], scale: [2, 2], rotation: 0.5 } } },
        metallicRoughnessTexture: { index: 0 },
        metallicFactor: 0.75, roughnessFactor: 0.3,
      },
      normalTexture: { index: 0, scale: 0.6 },
      occlusionTexture: { index: 0, strength: 0.8 },
      emissiveTexture: { index: 0 },
      emissiveFactor: [0.2, 0.1, 0.05],
      alphaMode: 'MASK', alphaCutoff: 0.35, doubleSided: true,
    }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 },
      material: 0 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
  };
  return json;
}

test('glTF import: textures, samplers, channels, transparency, warnings', () => {
  const parsed = parseGLTF(gltfFixture());
  const mat = parsed.materials[0];
  assert.equal(mat.maps.albedo.source, 'embedded');
  assert.ok(mat.maps.albedo.dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(mat.maps.albedo.colorSpace, 'srgb');
  assert.equal(mat.maps.albedo.magFilter, 'nearest');
  assert.equal(mat.maps.albedo.filter, 'linear-mipmap-linear');
  assert.equal(mat.maps.albedo.wrapS, 'mirrored-repeat');
  assert.equal(mat.maps.albedo.wrapT, 'clamp');
  assert.deepEqual(mat.maps.albedo.transform.repeat, [2, 2]);
  assert.equal(mat.maps.normal.colorSpace, 'linear');
  assert.equal(mat.mapStrengths.normal, 0.6);
  assert.equal(mat.maps.roughness.channel, 'g');
  assert.equal(mat.maps.metalness.channel, 'b');
  assert.equal(mat.maps.ao.channel, 'r');
  assert.equal(mat.mapStrengths.ao, 0.8);
  assert.ok(mat.maps.emissive);
  assert.equal(mat.alphaMode, 'mask');
  assert.equal(mat.alphaCutoff, 0.35);
  assert.equal(mat.doubleSided, true);
  assert.equal(mat.metalness, 0.75);
  assert.equal(mat.roughness, 0.3);
  assert.ok(parsed.warnings.some((w) => w.includes('KHR_materials_transmission')),
    'unsupported extension reported, not silently dropped');
  assert.equal(parsed.images[0].embedded, true);
  assert.deepEqual([...parsed.geometries[0].uvs], [0, 0, 1, 0, 0, 1]);
});

test('GLB import carries embedded material textures', () => {
  const json = gltfFixture();
  // Rebuild as GLB: buffer 0 is the BIN chunk.
  const dataUri = json.buffers[0].uri;
  const bin = Buffer.from(dataUri.split(',')[1], 'base64');
  delete json.buffers[0].uri;
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPadded = Buffer.alloc(Math.ceil(jsonBytes.length / 4) * 4, 0x20);
  jsonBytes.copy(jsonPadded);
  const binPadded = Buffer.alloc(Math.ceil(bin.length / 4) * 4);
  bin.copy(binPadded);
  const total = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const glb = Buffer.alloc(total);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(total, 8);
  glb.writeUInt32LE(jsonPadded.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  jsonPadded.copy(glb, 20);
  const binHeader = 20 + jsonPadded.length;
  glb.writeUInt32LE(binPadded.length, binHeader);
  glb.writeUInt32LE(0x004e4942, binHeader + 4);
  binPadded.copy(glb, binHeader + 8);
  const parsed = parseGLB(new Uint8Array(glb));
  assert.equal(parsed.materials[0].maps.albedo.source, 'embedded');
});

test('cel shader contract: texture channels, array, parallax, alpha modes', () => {
  for (const token of ['uAlbedoMap', 'uNormalMap', 'uRoughnessMap',
      'uMetalnessMap', 'uAoMap', 'uEmissiveMap', 'uOpacityMap', 'uHeightMap',
      'sampler2DArray', 'uMapTransform', 'uMapRegion', 'uAlphaCutoff',
      'uShadowColor', 'uParallaxSteps', 'vTangent']) {
    assert.ok(CEL_FRAGMENT_SOURCE.includes(token), `fragment ${token}`);
  }
  assert.ok(CEL_VERTEX_SOURCE.includes('layout(location=7)'));
  // Pages for the lab exist and link the engine modules.
  const lab = readFileSync(new URL('../material-lab.html', import.meta.url), 'utf8');
  assert.ok(lab.includes('material-lab.js'));
  const studio = readFileSync(new URL('../studio.html', import.meta.url), 'utf8');
  assert.ok(studio.includes('mat-preview'));
  assert.ok(studio.includes('mat-map-slots'));
});
