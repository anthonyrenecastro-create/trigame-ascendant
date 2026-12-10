// WorldKit tests (Wave 4): manifest validation + script rejection,
// dependency resolution, OBJ / glTF / GLB importers, PNG/JPEG/WAV header
// inspectors, package instantiation into a real World, bundled packages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  PACKAGE_SCHEMA, PACKAGE_VERSION, BUNDLED_PACKAGE_PATHS,
  validateManifest, resolveDependencies, validatePackageSet,
  parseOBJ, parseGLTF, parseGLB,
  inspectPNG, inspectJPEG, inspectWAV, instantiatePackage,
} from '../engine/worldkit.js';
import { World } from '../engine/scene.js';

const validManifest = (overrides = {}) => ({
  schema: PACKAGE_SCHEMA,
  version: PACKAGE_VERSION,
  id: 'character-test-warden',
  name: 'Test Warden',
  kind: 'character',
  packageVersion: '1.2.3',
  dependencies: [],
  metadata: { author: 'Test' },
  contents: { geometry: { kind: 'figure' }, behavior: { role: 'patrol' } },
  licensing: { license: 'Proprietary', provenance: 'Original test content' },
  ...overrides,
});

// ------------------------------------------------------------- validation
test('validateManifest accepts a well-formed manifest (namespaced id ok)', () => {
  assert.deepEqual(validateManifest(validManifest()), { ok: true, errors: [] });
  assert.equal(validateManifest(validManifest({ id: 'axiom-zeta/warden-01' })).ok, true);
  assert.equal(validateManifest(validManifest({ id: '@axiom-zeta/warden' })).ok, true);
});

test('validateManifest rejects missing/invalid fields and unknown kinds', () => {
  const bad = [
    [null, /plain object/],
    [validManifest({ schema: 'other' }), /schema/],
    [validManifest({ version: 2 }), /version/],
    [validManifest({ id: 'Not Kebab!' }), /id/],
    [validManifest({ name: '' }), /name/],
    [validManifest({ kind: 'spaceship' }), /kind/],
    [validManifest({ packageVersion: 'v1' }), /packageVersion/],
    [validManifest({ licensing: { license: 'Proprietary' } }), /provenance/],
    [validManifest({ licensing: undefined }), /licensing/],
    [validManifest({ dependencies: [{ id: 'Bad Id' }] }), /dependencies\[0\]\.id/],
    [validManifest({ dependencies: [{ id: 'character-test-warden' }] }), /itself/],
    [validManifest({ contents: { geometry: { kind: 'teapot' } } }), /geometry kind/],
    [validManifest({ contents: { geometry: { parts: [] } } }), /parts/],
    [validManifest({ contents: { mystery: {} } }), /contents\.mystery/],
  ];
  for (const [manifest, pattern] of bad) {
    const result = validateManifest(manifest);
    assert.equal(result.ok, false, JSON.stringify(manifest));
    assert.ok(result.errors.some((e) => pattern.test(e)),
      `expected ${pattern} in ${result.errors.join(' | ')}`);
  }
});

test('validateManifest rejects script-bearing content anywhere', () => {
  const cases = [
    validManifest({ contents: { behavior: { script: 'doEvil()' } } }),
    validManifest({ contents: { gameplay: { code: 'x' } } }),
    validManifest({ metadata: { nested: [{ eval: '1+1' }] } }),
    validManifest({ contents: { dialogue: { lines: [{ function: 'f' }] } } }),
    validManifest({ metadata: { homepage: 'javascript:alert(1)' } }),
    validManifest({ metadata: { blurb: 'hi <script>alert(1)</script>' } }),
    validManifest({ contents: { behavior: { onTick: () => {} } } }),
  ];
  for (const manifest of cases) {
    const result = validateManifest(manifest);
    assert.equal(result.ok, false);
    assert.ok(result.errors.length >= 1);
  }
  // Plain prose mentioning scripts is fine; only executable shapes reject.
  assert.equal(validateManifest(validManifest({
    metadata: { blurb: 'A scripted patrol route, described in data.' },
  })).ok, true);
});

// ------------------------------------------------------------ dependencies
const dep = (id, deps = []) => validManifest({
  id, dependencies: deps.map((d) => ({ id: d })),
});

test('resolveDependencies orders dependencies first, stably', () => {
  const manifests = [dep('mission-a', ['faction-b', 'character-c']),
    dep('character-c', ['faction-b']), dep('faction-b', ['civ-d']), dep('civ-d')];
  const result = resolveDependencies(manifests);
  assert.equal(result.ok, true);
  assert.deepEqual(result.order, ['civ-d', 'faction-b', 'character-c', 'mission-a']);
});

test('resolveDependencies reports missing, duplicate, and cyclic deps', () => {
  const missing = resolveDependencies([dep('a-one', ['ghost-two'])]);
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join(' '), /missing package "ghost-two"/);
  assert.deepEqual(missing.order, []);

  const duplicate = resolveDependencies([dep('a-one'), dep('a-one')]);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.errors.join(' '), /duplicate package id "a-one"/);

  const cyclic = resolveDependencies(
    [dep('a-one', ['b-two']), dep('b-two', ['c-three']), dep('c-three', ['a-one'])]);
  assert.equal(cyclic.ok, false);
  assert.match(cyclic.errors.join(' '), /cycle detected: a-one -> b-two -> c-three -> a-one/);
});

test('validatePackageSet combines manifest and graph errors', () => {
  const good = validatePackageSet([dep('a-one', ['b-two']), dep('b-two')]);
  assert.deepEqual(good, { ok: true, errors: [], order: ['b-two', 'a-one'] });
  const bad = validatePackageSet([validManifest({ id: 'a-one', kind: 'nope' })]);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(' '), /a-one: kind/);
});

// --------------------------------------------------------------------- OBJ
test('parseOBJ handles quads, vt/vn, and negative indices', () => {
  const geometry = parseOBJ(`
    # a quad with uvs and normals, then a triangle via negative indices
    v 0 0 0
    v 1 0 0
    v 1 1 0
    v 0 1 0
    vt 0 0
    vt 1 0
    vt 1 1
    vt 0 1
    vn 0 0 1
    f 1/1/1 2/2/1 3/3/1 4/4/1
    v 0.5 0.5 1
    f -1 -4 -3
  `);
  assert.equal(geometry.triangleCount, 3); // quad -> 2, triangle -> 1
  assert.equal(geometry.indices.length, 9);
  assert.equal(geometry.positions.length / 3, 7); // 4 quad + 3 new tuples
  assert.equal(geometry.uvs.length, geometry.positions.length / 3 * 2);
  assert.ok(Math.abs(geometry.radius - Math.SQRT2) < 1e-9); // corner (1,1,0)
  // Supplied normals survive; the last triangle got computed normals.
  assert.deepEqual(geometry.normals.slice(0, 3), [0, 0, 1]);
  const lastNormal = geometry.normals.slice(-3);
  assert.ok(Math.abs(Math.hypot(...lastNormal) - 1) < 1e-9);
});

test('parseOBJ supports a, a/b, a//c corners and computes normals', () => {
  const geometry = parseOBJ([
    'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'vt 0.25 0.75',
    'f 1/1 2 3',
  ].join('\n'));
  assert.equal(geometry.triangleCount, 1);
  assert.deepEqual(geometry.uvs.slice(0, 2), [0.25, 0.75]);
  assert.deepEqual(geometry.normals.slice(0, 3), [0, 0, 1]);
  const second = parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 -2\nf 1//1 2//1 3//1');
  assert.deepEqual(second.normals.slice(0, 3), [0, 0, -1]); // normalized
  assert.notEqual(geometry.__id, second.__id);
});

test('parseOBJ throws with line info on malformed input', () => {
  assert.throws(() => parseOBJ('v 0 0\n'), /OBJ line 1/);
  assert.throws(() => parseOBJ('v a b c\n'), /OBJ line 1.*not a number/);
  assert.throws(() => parseOBJ('v 0 0 0\nv 1 0 0\nf 1 2 9\n'), /OBJ line 3.*out of range/);
  assert.throws(() => parseOBJ('v 0 0 0\nv 1 0 0\nf 1 2\n'), /OBJ line 3.*at least 3/);
  assert.throws(() => parseOBJ('# nothing here\n'), /no vertices/);
  assert.throws(() => parseOBJ('v 0 0 0\n'), /no faces/);
});

// --------------------------------------------------------------- glTF / GLB
/** Build a one-triangle glTF document + its binary buffer programmatically. */
function triangleGLTF({ withIndices = true, externalUri = null } = {}) {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const indices = new Uint16Array([0, 1, 2]);
  const chunks = [positions, normals, uvs, indices];
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const buffer = new Uint8Array(total);
  const views = [];
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(new Uint8Array(chunk.buffer), offset);
    views.push({ buffer: 0, byteOffset: offset, byteLength: chunk.byteLength });
    offset += chunk.byteLength;
  }
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'tri-node', mesh: 0, translation: [1, 2, 3], children: [1] },
      { name: 'child-node', scale: [2, 2, 2] },
    ],
    meshes: [{
      name: 'tri-mesh',
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
        ...(withIndices ? { indices: 3 } : {}),
        material: 0,
      }],
    }],
    materials: [{
      name: 'tri-material',
      pbrMetallicRoughness: {
        baseColorFactor: [0.8, 0.4, 0.2, 0.9],
        metallicFactor: 0.5, roughnessFactor: 0.25,
      },
      emissiveFactor: [0.1, 0.2, 0.3],
    }],
    buffers: [externalUri
      ? { uri: externalUri, byteLength: total }
      : { uri: `data:application/octet-stream;base64,${Buffer.from(buffer).toString('base64')}`,
          byteLength: total }],
    bufferViews: views,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  };
  return { json, buffer };
}

test('parseGLTF reads a data-URI triangle with material and nodes', () => {
  const { json } = triangleGLTF();
  const { geometries, materials, nodes, sceneRoots } = parseGLTF(json);
  assert.equal(geometries.length, 1);
  const [geometry] = geometries;
  assert.equal(geometry.triangleCount, 1);
  assert.deepEqual(geometry.positions, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(geometry.normals.slice(0, 3), [0, 0, 1]);
  assert.deepEqual(geometry.uvs, [0, 0, 1, 0, 0, 1]);
  assert.deepEqual(geometry.indices, [0, 1, 2]);
  assert.equal(geometry.materialIndex, 0);
  assert.equal(materials.length, 1);
  assert.deepEqual(materials[0].baseColor, [0.8, 0.4, 0.2]);
  assert.equal(materials[0].opacity, 0.9);
  assert.deepEqual(materials[0].emissiveColor, [0.1, 0.2, 0.3]);
  assert.equal(materials[0].emissiveStrength, 1);
  assert.deepEqual(nodes[0], {
    name: 'tri-node', translation: [1, 2, 3], rotation: [0, 0, 0, 1],
    scale: [1, 1, 1], children: [1], mesh: 0,
  });
  assert.deepEqual(nodes[1].scale, [2, 2, 2]);
  assert.deepEqual(sceneRoots, [0]);
});

test('parseGLTF supports external buffers and non-indexed primitives', () => {
  const { json, buffer } = triangleGLTF({ withIndices: false, externalUri: 'tri.bin' });
  const { geometries } = parseGLTF(json, { 'tri.bin': buffer });
  assert.deepEqual(geometries[0].indices, [0, 1, 2]);
  assert.throws(() => parseGLTF(json), /external buffer "tri\.bin" not supplied/);
  assert.throws(() => parseGLTF({ asset: { version: '1.0' } }), /unsupported asset version/);
});

test('parseGLTF handles normalized integer attributes and byteStride', () => {
  // Interleaved int8 normals (normalized) with stride, uint8 positions.
  const bytes = new Uint8Array([
    0, 0, 0, 255, 0, 0, 0, 255, 0, // positions (uint8)
    0, 0, 127, 99, 0, 0, 127, 99, 0, 0, 127, 99, // normals int8, stride 4
  ]);
  const json = {
    asset: { version: '2.0' },
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 } }] }],
    buffers: [{ uri: `data:;base64,${Buffer.from(bytes).toString('base64')}`,
      byteLength: bytes.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 9 },
      { buffer: 0, byteOffset: 9, byteLength: 12, byteStride: 4 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5121, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5120, count: 3, type: 'VEC3', normalized: true },
    ],
  };
  const { geometries } = parseGLTF(json);
  assert.deepEqual(geometries[0].positions, [0, 0, 0, 255, 0, 0, 0, 255, 0]);
  assert.deepEqual(geometries[0].normals.slice(0, 3), [0, 0, 1]);
  assert.deepEqual(geometries[0].uvs, [0, 0, 0, 0, 0, 0]);
});

function buildGLB(json, bin) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPadded = Math.ceil(jsonBytes.length / 4) * 4;
  const binPadded = Math.ceil(bin.length / 4) * 4;
  const total = 12 + 8 + jsonPadded + 8 + binPadded;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonPadded, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonPadded);
  const binHeader = 20 + jsonPadded;
  view.setUint32(binHeader, binPadded, true);
  view.setUint32(binHeader + 4, 0x004e4942, true); // 'BIN\0'
  out.set(bin, binHeader + 8);
  return out;
}

test('parseGLB reads the BIN chunk; bad containers throw', () => {
  const { json, buffer } = triangleGLTF();
  json.buffers = [{ byteLength: buffer.length }]; // GLB buffer 0 has no uri
  const glb = buildGLB(json, buffer);
  const { geometries, sceneRoots } = parseGLB(glb);
  assert.equal(geometries.length, 1);
  assert.deepEqual(geometries[0].indices, [0, 1, 2]);
  assert.deepEqual(sceneRoots, [0]);
  // ArrayBuffer input works too.
  assert.equal(parseGLB(glb.buffer).geometries.length, 1);

  const badMagic = new Uint8Array(glb); badMagic[0] = 0;
  assert.throws(() => parseGLB(badMagic), /bad magic/);
  const badVersion = new Uint8Array(glb);
  new DataView(badVersion.buffer).setUint32(4, 1, true);
  assert.throws(() => parseGLB(badVersion), /unsupported version 1/);
  assert.throws(() => parseGLB(glb.subarray(0, glb.length - 4)), /truncated/);
  assert.throws(() => parseGLB(new Uint8Array(4)), /truncated header/);
});

// ---------------------------------------------------------- media inspectors
test('inspectPNG reads IHDR and rejects invalid/truncated data', () => {
  const png = new Uint8Array(8 + 8 + 13 + 4);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(png.buffer);
  view.setUint32(8, 13, false);
  png.set([...'IHDR'].map((c) => c.charCodeAt(0)), 12);
  view.setUint32(16, 640, false);
  view.setUint32(20, 480, false);
  png[24] = 8; png[25] = 6; // bitDepth, colorType RGBA
  assert.deepEqual(inspectPNG(png),
    { format: 'png', width: 640, height: 480, bitDepth: 8, colorType: 6 });
  assert.deepEqual(inspectPNG(png.buffer).width, 640);
  assert.throws(() => inspectPNG(new Uint8Array([1, 2, 3])), /bad signature/);
  assert.throws(() => inspectPNG(png.subarray(0, 20)), /truncated/);
});

test('inspectJPEG walks segments to the frame header', () => {
  const jpeg = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, // APP0, length 16
    ...new Array(14).fill(0),
    0xff, 0xc0, 0x00, 0x11, // SOF0, length 17
    8, // precision
    0x01, 0xe0, // height 480
    0x02, 0x80, // width 640
    3, // components
    ...new Array(9).fill(0),
    0xff, 0xd9,
  ]);
  assert.deepEqual(inspectJPEG(jpeg),
    { format: 'jpeg', width: 640, height: 480, components: 3 });
  assert.throws(() => inspectJPEG(new Uint8Array([0x89, 0x50])), /SOI/);
  assert.throws(() => inspectJPEG(jpeg.subarray(0, 10)), /truncated/);
  assert.throws(() => inspectJPEG(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])),
    /no frame header/);
});

test('inspectWAV reads fmt/data chunks and computes duration', () => {
  const sampleRate = 8000, channels = 1, bits = 16, seconds = 0.5;
  const dataBytes = sampleRate * channels * (bits / 8) * seconds;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer);
  const tag = (offset, text) => wav.set([...text].map((c) => c.charCodeAt(0)), offset);
  tag(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bits / 8, true);
  view.setUint16(32, channels * bits / 8, true);
  view.setUint16(34, bits, true);
  tag(36, 'data'); view.setUint32(40, dataBytes, true);
  const info = inspectWAV(wav);
  assert.equal(info.format, 'wav');
  assert.equal(info.channels, 1);
  assert.equal(info.sampleRate, 8000);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.dataBytes, dataBytes);
  assert.equal(info.durationSeconds, 0.5);
  assert.throws(() => inspectWAV(new Uint8Array(20)), /RIFF\/WAVE/);
  assert.throws(() => inspectWAV(wav.subarray(0, 60)), /truncated "data" chunk/);
});

// ------------------------------------------------------------ instantiation
test('instantiatePackage builds parts, materials, and worldkit component', () => {
  const world = new World();
  const before = world.entities.size;
  const manifest = validManifest({
    id: 'spacecraft-test-skiff', kind: 'spacecraft', name: 'Test Skiff',
    contents: {
      geometry: { parts: [
        { name: 'hull', kind: 'prism', position: [0, 0.5, 0],
          scale: [1, 1, 3], material: 'hull' },
        { name: 'core', kind: 'octahedron', position: [0, 0.8, 0],
          material: { baseColor: [1, 0.7, 0.3], emissiveStrength: 1 } },
        { name: 'pilot', kind: 'figure', position: [0, 0.4, 0.6], scale: [0.5, 0.5, 0.5] },
      ] },
      materials: { hull: { baseColor: [0.4, 0.4, 0.6] } },
      behavior: { role: 'vehicle' },
      gameplay: { seats: 1 },
    },
  });
  const root = instantiatePackage(world, manifest, { position: [4, 0, -2] });
  assert.equal(root.name, 'Test Skiff');
  assert.deepEqual(root.position, [4, 0, -2]);
  assert.equal(root.parent, world.root);
  assert.equal(root.children.length, 3);
  assert.ok(world.entities.size > before + 3); // figure subtree included
  const hull = root.children.find((e) => e.name === 'hull');
  assert.ok(hull.geometry && hull.material);
  assert.deepEqual(hull.material.baseColor, [0.4, 0.4, 0.6]);
  assert.equal(root.components.worldkit.packageId, 'spacecraft-test-skiff');
  assert.equal(root.components.worldkit.kind, 'spacecraft');
  assert.deepEqual(root.components.worldkit.behavior, { role: 'vehicle' });
  assert.deepEqual(root.components.worldkit.gameplay, { seats: 1 });
  const drawables = world.updateTransforms();
  assert.ok(drawables.length >= 3);
});

test('instantiatePackage: single kind, ship, and marker packages', () => {
  const world = new World();
  const tower = instantiatePackage(world, validManifest({
    id: 'building-test-spire', kind: 'building', name: 'Test Spire',
    contents: { geometry: { kind: 'tower' } },
  }), { position: [0, 0, 0] });
  assert.ok(tower.geometry.triangleCount > 0);
  assert.ok(tower.material);

  const ship = instantiatePackage(world, validManifest({
    id: 'spacecraft-test-ship', kind: 'spacecraft', name: 'Test Ship',
    contents: { geometry: { kind: 'ship' } },
  }));
  assert.ok(ship.children.length >= 5);
  assert.ok(ship.children.every((e) => e.geometry && e.material));

  const faction = instantiatePackage(world, validManifest({
    id: 'faction-test-wardens', kind: 'faction', name: 'Test Wardens',
    contents: { faction: { alignment: 'lawful' } },
  }), { position: [1, 1, 1] });
  assert.ok(faction.geometry); // visible marker by default
  assert.deepEqual(faction.position, [1, 1, 1]);
  assert.deepEqual(faction.components.worldkit.faction, { alignment: 'lawful' });

  const hidden = instantiatePackage(world, validManifest({
    id: 'mission-test-relay', kind: 'mission', name: 'Test Relay',
    contents: {
      mission: { objectives: [{ id: 'go', text: 'Go' }] },
      dialogue: { lines: [{ id: 'a', text: 'Hello.' }] },
    },
  }), { marker: false });
  assert.equal(hidden.geometry, null);
  assert.equal(hidden.components.worldkit.dialogue.lines[0].text, 'Hello.');

  assert.throws(
    () => instantiatePackage(world, validManifest({ kind: 'nope' })),
    /invalid package manifest:.*kind/);
  assert.throws(
    () => instantiatePackage(world, validManifest({
      contents: { geometry: { parts: [{ kind: 'box', material: 'ghost' }] } },
    })), /unknown material "ghost"/);
});

// ---------------------------------------------------------- bundled packages
test('bundled example packages validate, resolve, and instantiate', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  assert.ok(BUNDLED_PACKAGE_PATHS.length >= 7);
  const manifests = BUNDLED_PACKAGE_PATHS.map((path) =>
    JSON.parse(readFileSync(join(repoRoot, path), 'utf8')));

  const kinds = new Set(manifests.map((m) => m.kind));
  for (const kind of ['character', 'spacecraft', 'building', 'planet',
    'faction', 'mission', 'material']) {
    assert.ok(kinds.has(kind), `bundled packages cover kind ${kind}`);
  }
  for (const manifest of manifests) {
    assert.match(manifest.licensing.license, /Axiom Zeta/);
    assert.match(manifest.licensing.provenance, /Axiom Zeta/);
  }

  const set = validatePackageSet(manifests);
  assert.deepEqual(set.errors, []);
  assert.equal(set.ok, true);
  assert.equal(set.order.length, manifests.length);
  const at = (id) => set.order.indexOf(id);
  assert.ok(at('material-aurum-alloy') < at('spacecraft-dawn-meridian'));
  assert.ok(at('civilization-meridian-compact') < at('faction-meridian-wardens'));
  assert.ok(at('faction-meridian-wardens') < at('mission-first-meridian-relay'));
  assert.ok(at('character-ascendant-warden') < at('mission-first-meridian-relay'));

  const world = new World();
  const byId = new Map(manifests.map((m) => [m.id, m]));
  let x = 0;
  for (const id of set.order) {
    const root = instantiatePackage(world, byId.get(id), { position: [x, 0, 0] });
    x += 8;
    assert.equal(root.components.worldkit.packageId, id);
  }
  const drawables = world.updateTransforms();
  assert.ok(drawables.length >= 20, `expected visible geometry, got ${drawables.length}`);
  const mission = world.query('worldkit')
    .find((e) => e.components.worldkit.packageId === 'mission-first-meridian-relay');
  assert.ok(mission.components.worldkit.dialogue.lines.length >= 2);
  assert.ok(mission.components.worldkit.mission.objectives.length >= 2);
});
