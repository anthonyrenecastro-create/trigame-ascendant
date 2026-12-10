// WorldKit — data-only content packages for TriGame Ascendant (Wave 4).
//
// A package is a JSON manifest (schema "trigame-ascendant-package", v1)
// describing declarative content: procedural geometry parts, cel materials,
// behavior/gameplay/dialogue/mission/faction/audio *data*. Packages never
// carry executable code: validateManifest rejects script-bearing fields
// anywhere in the manifest, and nothing here ever evals package content.
//
// Also included: importers that turn external asset bytes/text into the
// engine's geometry shape { positions, normals, uvs, indices, radius,
// triangleCount, __id } — Wavefront OBJ, glTF 2.0 / GLB, and header
// inspectors for PNG / JPEG / WAV.
//
// Importer limits (deliberate scope):
//   - glTF/GLB: triangle meshes with full PBR material textures
//     (base color, normal, metallic-roughness, emissive, occlusion),
//     samplers, alpha modes and KHR_texture_transform; skeletal skins
//     (JOINTS_0/WEIGHTS_0, inverse bind matrices) and animation clips
//     (TRS channels, LINEAR/STEP/CUBICSPLINE) imported for GPU vertex
//     skinning + playback (characters.js). No morph targets (weight
//     channels are parsed and warned, not played), no sparse accessors,
//     no Draco/meshopt compression, no non-triangle primitive modes.
//     Unsupported extensions are reported in `warnings`, never silently
//     discarded.
//   - OBJ: v/vt/vn + polygonal faces. Materials/groups are ignored.
//   - PNG/JPEG/WebP/WAV inspectors read headers; pixel decoding happens
//     in the browser texture layer (textures.js).

import { material, serializeMaterial, ALPHA_MODES } from './scene.js';
import {
  TEXTURE_SLOTS, validateTextureRef, serializeTextureRef,
  normalizeTextureRef, bytesToDataUrl, inspectImageHeader,
} from './textures.js';
import { materialPresetById, createMaterialPreset } from './materials.js';
import { geometryForKind, spawnPrefab } from './studio-core.js';

export const PACKAGE_SCHEMA = 'trigame-ascendant-package';
export const PACKAGE_VERSION = 1;

export const PACKAGE_KINDS = [
  'character', 'creature', 'robot', 'spacecraft', 'planet', 'city',
  'building', 'interior', 'equipment', 'technology', 'civilization',
  'faction', 'dialogue', 'mission', 'audio', 'material', 'shader',
  'animation', 'mechanic',
];

/** Geometry kinds a package may declare in contents.geometry / parts. */
export const PACKAGE_GEOMETRY_KINDS = [
  'box', 'sphere', 'cylinder', 'cone', 'torus', 'octahedron', 'prism',
  'tower', 'terrain', 'figure', 'ship', 'dwelling', 'tree', 'crystal',
  'pylon', 'ship-pad',
];

/** Kinds that normally carry data instead of geometry. When such a package
 *  has no contents.geometry, instantiatePackage creates a small visible
 *  octahedron marker carrying the data in components.worldkit, unless
 *  opts.marker === false, in which case the root has no geometry. */
export const MARKER_KINDS = [
  'faction', 'dialogue', 'mission', 'material', 'audio', 'civilization',
  'shader', 'animation', 'mechanic',
];

/** Repo-relative paths of the bundled example packages. */
export const BUNDLED_PACKAGE_PATHS = [
  'packages/material-aurum-alloy/manifest.json',
  'packages/civilization-meridian-compact/manifest.json',
  'packages/faction-meridian-wardens/manifest.json',
  'packages/character-ascendant-warden/manifest.json',
  'packages/spacecraft-dawn-meridian/manifest.json',
  'packages/building-meridian-archive/manifest.json',
  'packages/planet-vesperine-reach/manifest.json',
  'packages/mission-first-meridian-relay/manifest.json',
];

// ------------------------------------------------------------ validation
const ID_PATTERN = /^@?[a-z0-9]+(?:-[a-z0-9]+)*(?:[/.][a-z0-9]+(?:-[a-z0-9]+)*)*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const DEP_VERSION_PATTERN = /^(?:\^|~|>=|<=|>|<|=)?\s*\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const FORBIDDEN_KEYS = new Set(['script', 'scripts', 'code', 'eval', 'function']);
const CONTENTS_KEYS = new Set(['geometry', 'materials', 'material', 'behavior',
  'gameplay', 'dialogue', 'mission', 'faction', 'audio',
  // Wave 2 material system: texture assets, shader configuration and
  // material dependencies travel with the package.
  'textures', 'shader', 'materialDependencies', 'materialPreset']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isVec3 = (v) => Array.isArray(v) && v.length === 3 &&
  v.every((x) => typeof x === 'number' && Number.isFinite(x));
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

/** Recursively reject executable content anywhere in the manifest. */
function scanForScripts(value, path, errors, seen = new Set()) {
  if (typeof value === 'function') {
    errors.push(`${path}: function values are not allowed in a data-only package`);
    return;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.startsWith('javascript:')) {
      errors.push(`${path}: "javascript:" URLs are not allowed in a data-only package`);
    }
    if (trimmed.includes('<script')) {
      errors.push(`${path}: embedded <script> markup is not allowed in a data-only package`);
    }
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    errors.push(`${path}: circular reference is not allowed in a package manifest`);
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanForScripts(item, `${path}[${i}]`, errors, seen));
  } else {
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase())) {
        errors.push(`${path}.${key}: "${key}" fields are not allowed — packages are data-only, never executable`);
      }
      scanForScripts(item, `${path}.${key}`, errors, seen);
    }
  }
  seen.delete(value);
}

function validateGeometrySpec(geometry, path, errors) {
  if (!isPlainObject(geometry)) {
    errors.push(`${path} must be an object with a kind or parts`);
    return;
  }
  if (geometry.scale !== undefined && !isVec3(geometry.scale)) {
    errors.push(`${path}.scale must be [x, y, z] numbers`);
  }
  if (geometry.position !== undefined && !isVec3(geometry.position)) {
    errors.push(`${path}.position must be [x, y, z] numbers`);
  }
  if (geometry.material !== undefined && typeof geometry.material !== 'string' &&
      !isPlainObject(geometry.material)) {
    errors.push(`${path}.material must be a material name or material options object`);
  }
  if (geometry.parts !== undefined) {
    if (!Array.isArray(geometry.parts) || geometry.parts.length === 0) {
      errors.push(`${path}.parts must be a non-empty array`);
      return;
    }
    geometry.parts.forEach((part, i) => {
      const p = `${path}.parts[${i}]`;
      if (!isPlainObject(part)) { errors.push(`${p} must be an object`); return; }
      if (!PACKAGE_GEOMETRY_KINDS.includes(part.kind)) {
        errors.push(`${p}.kind "${part.kind}" is not a known geometry kind (${PACKAGE_GEOMETRY_KINDS.join(', ')})`);
      }
      if (part.position !== undefined && !isVec3(part.position)) {
        errors.push(`${p}.position must be [x, y, z] numbers`);
      }
      if (part.scale !== undefined && !isVec3(part.scale)) {
        errors.push(`${p}.scale must be [x, y, z] numbers`);
      }
      if (part.material !== undefined && typeof part.material !== 'string' &&
          !isPlainObject(part.material)) {
        errors.push(`${p}.material must be a material name or material options object`);
      }
      if (part.name !== undefined && !isNonEmptyString(part.name)) {
        errors.push(`${p}.name must be a non-empty string`);
      }
    });
  } else if (!PACKAGE_GEOMETRY_KINDS.includes(geometry.kind)) {
    errors.push(`${path}.kind "${geometry.kind}" is not a known geometry kind (${PACKAGE_GEOMETRY_KINDS.join(', ')})`);
  }
}

function validateMaterialOpts(opts, path, errors) {
  if (!isPlainObject(opts)) {
    errors.push(`${path} must be a material options object`);
    return;
  }
  for (const field of ['baseColor', 'secondaryColor', 'rimColor',
      'emissiveColor', 'outlineColor', 'shadowColor']) {
    if (opts[field] !== undefined && !isVec3(opts[field])) {
      errors.push(`${path}.${field} must be [r, g, b] numbers`);
    }
  }
  for (const field of ['ambient', 'diffuseBands', 'specularStrength', 'specularPower',
    'rimStrength', 'emissiveStrength', 'emissivePulse', 'checkerStrength',
    'checkerScale', 'opacity', 'outlineWidth', 'detailStrength', 'detailScale',
    'roughness', 'metalness', 'reflectionStrength', 'fresnelStrength',
    'emissivePattern', 'outlinePixels', 'alphaCutoff', 'shadowStrength',
    'heightScale', 'parallaxSteps']) {
    if (opts[field] !== undefined &&
        (typeof opts[field] !== 'number' || !Number.isFinite(opts[field]))) {
      errors.push(`${path}.${field} must be a finite number`);
    }
  }
  if (opts.surfaceStyle !== undefined &&
      !['plain', 'stone', 'metal', 'crystal', 'terrain', 'foliage', 'energy']
        .includes(opts.surfaceStyle)) {
    errors.push(`${path}.surfaceStyle "${opts.surfaceStyle}" is not a known surface style`);
  }
  if (opts.alphaMode !== undefined && !ALPHA_MODES.includes(opts.alphaMode)) {
    errors.push(`${path}.alphaMode must be one of ${ALPHA_MODES.join(', ')}`);
  }
  if (opts.preset !== undefined &&
      (typeof opts.preset !== 'string' || !materialPresetById(opts.preset))) {
    errors.push(`${path}.preset "${opts.preset}" is not a known material preset`);
  }
  if (opts.maps !== undefined) {
    if (!isPlainObject(opts.maps)) {
      errors.push(`${path}.maps must be an object mapping channel to texture`);
    } else {
      for (const slot of TEXTURE_SLOTS) {
        errors.push(...validateTextureRef(opts.maps[slot], `${path}.maps.${slot}`));
      }
      for (const key of Object.keys(opts.maps)) {
        if (!TEXTURE_SLOTS.includes(key)) {
          errors.push(`${path}.maps.${key} is not a texture channel (${TEXTURE_SLOTS.join(', ')})`);
        }
      }
    }
  }
  if (opts.uvTransform !== undefined && !isPlainObject(opts.uvTransform)) {
    errors.push(`${path}.uvTransform must be an object { offset, repeat, rotation }`);
  }
}

function validateTextureAssets(textures, errors) {
  if (!isPlainObject(textures)) {
    errors.push('contents.textures must be an object mapping names to texture descriptors');
    return;
  }
  for (const [name, ref] of Object.entries(textures)) {
    errors.push(...validateTextureRef(ref, `contents.textures.${name}`));
    if (isPlainObject(ref) && ref.licensing !== undefined) {
      if (!isPlainObject(ref.licensing) ||
          !isNonEmptyString(ref.licensing.license) ||
          !isNonEmptyString(ref.licensing.provenance)) {
        errors.push(`contents.textures.${name}.licensing must be { license, provenance }`);
      }
    }
  }
}

/**
 * Validate one package manifest.
 * Required: schema, version, id, name, kind, packageVersion, licensing.
 * Optional but type-checked: dependencies, metadata, contents.
 * Returns { ok, errors: [strings] } — never throws.
 */
export function validateManifest(manifest) {
  const errors = [];
  if (!isPlainObject(manifest)) {
    return { ok: false, errors: ['manifest must be a plain object'] };
  }
  scanForScripts(manifest, 'manifest', errors);

  if (manifest.schema !== PACKAGE_SCHEMA) {
    errors.push(`schema must be "${PACKAGE_SCHEMA}" (got ${JSON.stringify(manifest.schema)})`);
  }
  if (manifest.version !== PACKAGE_VERSION) {
    errors.push(`version must be ${PACKAGE_VERSION} (got ${JSON.stringify(manifest.version)})`);
  }
  if (!isNonEmptyString(manifest.id) || !ID_PATTERN.test(manifest.id)) {
    errors.push(`id must be kebab-case, optionally namespaced like "scope/name" (got ${JSON.stringify(manifest.id)})`);
  }
  if (!isNonEmptyString(manifest.name)) {
    errors.push('name must be a non-empty string');
  }
  if (!PACKAGE_KINDS.includes(manifest.kind)) {
    errors.push(`kind "${manifest.kind}" is not a known package kind (${PACKAGE_KINDS.join(', ')})`);
  }
  if (!isNonEmptyString(manifest.packageVersion) ||
      !SEMVER_PATTERN.test(manifest.packageVersion)) {
    errors.push(`packageVersion must be semver-like "x.y.z" (got ${JSON.stringify(manifest.packageVersion)})`);
  }

  if (manifest.dependencies !== undefined) {
    if (!Array.isArray(manifest.dependencies)) {
      errors.push('dependencies must be an array of { id, version? }');
    } else {
      const depIds = new Set();
      manifest.dependencies.forEach((dep, i) => {
        const p = `dependencies[${i}]`;
        if (!isPlainObject(dep)) { errors.push(`${p} must be an object { id, version? }`); return; }
        if (!isNonEmptyString(dep.id) || !ID_PATTERN.test(dep.id)) {
          errors.push(`${p}.id must be a kebab-case package id (got ${JSON.stringify(dep.id)})`);
        } else {
          if (dep.id === manifest.id) errors.push(`${p}: package cannot depend on itself`);
          if (depIds.has(dep.id)) errors.push(`${p}: duplicate dependency "${dep.id}"`);
          depIds.add(dep.id);
        }
        if (dep.version !== undefined &&
            (!isNonEmptyString(dep.version) || !DEP_VERSION_PATTERN.test(dep.version))) {
          errors.push(`${p}.version must be semver-like (got ${JSON.stringify(dep.version)})`);
        }
      });
    }
  }

  if (manifest.metadata !== undefined && !isPlainObject(manifest.metadata)) {
    errors.push('metadata must be an object');
  }

  if (manifest.contents !== undefined) {
    if (!isPlainObject(manifest.contents)) {
      errors.push('contents must be an object');
    } else {
      const contents = manifest.contents;
      for (const key of Object.keys(contents)) {
        if (!CONTENTS_KEYS.has(key)) {
          errors.push(`contents.${key} is not a known contents section (${[...CONTENTS_KEYS].join(', ')})`);
        }
      }
      if (contents.geometry !== undefined) {
        validateGeometrySpec(contents.geometry, 'contents.geometry', errors);
      }
      if (contents.materials !== undefined) {
        if (!isPlainObject(contents.materials)) {
          errors.push('contents.materials must be an object mapping names to material options');
        } else {
          for (const [name, opts] of Object.entries(contents.materials)) {
            validateMaterialOpts(opts, `contents.materials.${name}`, errors);
          }
        }
      }
      if (contents.material !== undefined) {
        validateMaterialOpts(contents.material, 'contents.material', errors);
      }
      if (contents.textures !== undefined) {
        validateTextureAssets(contents.textures, errors);
      }
      if (contents.shader !== undefined) {
        if (!isPlainObject(contents.shader)) {
          errors.push('contents.shader must be a shader configuration object');
        } else {
          const shader = contents.shader;
          if (shader.surfaceStyle !== undefined &&
              !['plain', 'stone', 'metal', 'crystal', 'terrain', 'foliage', 'energy']
                .includes(shader.surfaceStyle)) {
            errors.push(`contents.shader.surfaceStyle "${shader.surfaceStyle}" is not known`);
          }
          for (const field of ['parallaxSteps', 'heightScale', 'diffuseBands']) {
            if (shader[field] !== undefined &&
                (typeof shader[field] !== 'number' || !Number.isFinite(shader[field]))) {
              errors.push(`contents.shader.${field} must be a finite number`);
            }
          }
        }
      }
      if (contents.materialDependencies !== undefined) {
        if (!Array.isArray(contents.materialDependencies) ||
            contents.materialDependencies.some((dep) =>
              !isPlainObject(dep) || !isNonEmptyString(dep.id))) {
          errors.push('contents.materialDependencies must be an array of { id, version? }');
        }
      }
      if (contents.materialPreset !== undefined &&
          (typeof contents.materialPreset !== 'string' ||
           !materialPresetById(contents.materialPreset))) {
        errors.push(`contents.materialPreset "${contents.materialPreset}" is not a known material preset`);
      }
      for (const key of ['behavior', 'gameplay', 'dialogue', 'mission', 'faction', 'audio']) {
        const value = contents[key];
        if (value !== undefined && !isPlainObject(value) && !Array.isArray(value) &&
            typeof value !== 'string') {
          errors.push(`contents.${key} must be data (object, array, or string)`);
        }
      }
    }
  }

  if (!isPlainObject(manifest.licensing)) {
    errors.push('licensing must be an object { license, provenance }');
  } else {
    if (!isNonEmptyString(manifest.licensing.license)) {
      errors.push('licensing.license must be a non-empty string');
    }
    if (!isNonEmptyString(manifest.licensing.provenance)) {
      errors.push('licensing.provenance must be a non-empty string');
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Resolve a set of manifests into dependency order (dependencies first,
 * stable in input order). Detects duplicate ids, missing dependencies,
 * and cycles (the cycle is named, e.g. "a -> b -> a").
 * Returns { ok, order: [ids], errors: [strings] }; order is [] on failure.
 */
export function resolveDependencies(manifests) {
  const errors = [];
  if (!Array.isArray(manifests)) {
    return { ok: false, order: [], errors: ['manifests must be an array'] };
  }
  const byId = new Map();
  manifests.forEach((manifest, i) => {
    if (!isPlainObject(manifest) || !isNonEmptyString(manifest.id)) {
      errors.push(`manifests[${i}] has no valid id`);
      return;
    }
    if (byId.has(manifest.id)) {
      errors.push(`duplicate package id "${manifest.id}"`);
      return;
    }
    byId.set(manifest.id, manifest);
  });

  const depsOf = (manifest) => (Array.isArray(manifest.dependencies)
    ? manifest.dependencies.filter((d) => isPlainObject(d) && isNonEmptyString(d.id))
      .map((d) => d.id)
    : []);

  for (const manifest of byId.values()) {
    for (const depId of depsOf(manifest)) {
      if (!byId.has(depId)) {
        errors.push(`package "${manifest.id}" depends on missing package "${depId}"`);
      }
    }
  }

  // Depth-first topo sort; the stack names any cycle it finds.
  const order = [];
  const state = new Map(); // id -> 'visiting' | 'done'
  const stack = [];
  const visit = (id) => {
    const mark = state.get(id);
    if (mark === 'done') return;
    if (mark === 'visiting') {
      const cycle = [...stack.slice(stack.indexOf(id)), id].join(' -> ');
      errors.push(`dependency cycle detected: ${cycle}`);
      return;
    }
    state.set(id, 'visiting');
    stack.push(id);
    for (const depId of depsOf(byId.get(id))) {
      if (byId.has(depId)) visit(depId);
    }
    stack.pop();
    state.set(id, 'done');
    order.push(id);
  };
  for (const manifest of manifests) {
    if (isPlainObject(manifest) && byId.get(manifest.id) === manifest) visit(manifest.id);
  }

  const ok = errors.length === 0;
  return { ok, order: ok ? order : [], errors };
}

/** Validate every manifest plus the dependency graph of the whole set. */
export function validatePackageSet(manifests) {
  if (!Array.isArray(manifests)) {
    return { ok: false, errors: ['manifests must be an array'], order: [] };
  }
  const errors = [];
  manifests.forEach((manifest, i) => {
    const label = isPlainObject(manifest) && isNonEmptyString(manifest.id)
      ? manifest.id : `manifests[${i}]`;
    for (const error of validateManifest(manifest).errors) {
      errors.push(`${label}: ${error}`);
    }
  });
  const resolved = resolveDependencies(manifests);
  for (const error of resolved.errors) {
    if (!errors.includes(error)) errors.push(error);
  }
  const ok = errors.length === 0;
  return { ok, errors, order: ok ? resolved.order : [] };
}

// ------------------------------------------------------------ geometry out
// Offset far beyond geometry.js's counter so renderer cache keys never clash.
let nextImportedGeometryId = 1_000_000_000;
function finishGeometry(positions, normals, uvs, indices) {
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3) {
    radius = Math.max(radius,
      Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
  }
  return {
    positions, normals, uvs, indices, radius,
    triangleCount: indices.length / 3,
    __id: nextImportedGeometryId++,
  };
}

/** Fill normals by accumulating face normals (smooth shading). */
function computeNormals(positions, indices) {
  const normals = new Array(positions.length).fill(0);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const ab = [positions[b] - positions[a], positions[b + 1] - positions[a + 1],
      positions[b + 2] - positions[a + 2]];
    const ac = [positions[c] - positions[a], positions[c + 1] - positions[a + 1],
      positions[c + 2] - positions[a + 2]];
    const n = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0]];
    for (const v of [a, b, c]) {
      normals[v] += n[0]; normals[v + 1] += n[1]; normals[v + 2] += n[2];
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length; normals[i + 1] /= length; normals[i + 2] /= length;
  }
  return normals;
}

// ------------------------------------------------------------------- OBJ
/**
 * Parse Wavefront OBJ text into one geometry. Supports v/vt/vn and faces
 * "f a", "f a/b", "f a//c", "f a/b/c"; polygons are fan-triangulated;
 * negative indices count back from the most recent vertex. Normals are
 * computed (smooth) for corners that do not supply vn. Throws an Error
 * naming the offending line on malformed input.
 */
export function parseOBJ(text) {
  if (typeof text !== 'string') throw new Error('parseOBJ expects OBJ text (string)');
  const srcPositions = [], srcUvs = [], srcNormals = [];
  const positions = [], normals = [], uvs = [], indices = [];
  const needsNormal = []; // per output vertex: compute instead of supplied
  const vertexCache = new Map();
  let faceCount = 0;

  const resolveIndex = (token, count, lineNo, what) => {
    const n = Number(token);
    if (!Number.isInteger(n) || n === 0) {
      throw new Error(`OBJ line ${lineNo}: invalid ${what} index "${token}"`);
    }
    const index = n > 0 ? n - 1 : count + n;
    if (index < 0 || index >= count) {
      throw new Error(`OBJ line ${lineNo}: ${what} index ${n} out of range (have ${count})`);
    }
    return index;
  };
  const parseNumbers = (tokens, min, lineNo, directive) => {
    if (tokens.length < min) {
      throw new Error(`OBJ line ${lineNo}: "${directive}" needs at least ${min} numbers`);
    }
    return tokens.map((token) => {
      const value = Number(token);
      if (!Number.isFinite(value)) {
        throw new Error(`OBJ line ${lineNo}: "${directive}" value "${token}" is not a number`);
      }
      return value;
    });
  };

  const lines = text.split(/\r\n|\r|\n/);
  lines.forEach((rawLine, lineIndex) => {
    const lineNo = lineIndex + 1;
    const line = rawLine.split('#')[0].trim();
    if (!line) return;
    const tokens = line.split(/\s+/);
    const directive = tokens[0];
    const args = tokens.slice(1);
    if (directive === 'v') {
      const [x, y, z] = parseNumbers(args, 3, lineNo, 'v');
      srcPositions.push(x, y, z);
    } else if (directive === 'vt') {
      const [u, v = 0] = parseNumbers(args, 1, lineNo, 'vt');
      srcUvs.push(u, v);
    } else if (directive === 'vn') {
      const [x, y, z] = parseNumbers(args, 3, lineNo, 'vn');
      const length = Math.hypot(x, y, z);
      if (!length) throw new Error(`OBJ line ${lineNo}: zero-length normal`);
      srcNormals.push(x / length, y / length, z / length);
    } else if (directive === 'f') {
      if (args.length < 3) {
        throw new Error(`OBJ line ${lineNo}: face needs at least 3 corners`);
      }
      const corners = args.map((corner) => {
        const parts = corner.split('/');
        if (parts.length > 3 || parts[0] === '') {
          throw new Error(`OBJ line ${lineNo}: malformed face corner "${corner}"`);
        }
        const vi = resolveIndex(parts[0], srcPositions.length / 3, lineNo, 'vertex');
        const ti = parts[1] ? resolveIndex(parts[1], srcUvs.length / 2, lineNo, 'uv') : -1;
        const ni = parts[2] ? resolveIndex(parts[2], srcNormals.length / 3, lineNo, 'normal') : -1;
        const key = `${vi}/${ti}/${ni}`;
        let output = vertexCache.get(key);
        if (output === undefined) {
          output = positions.length / 3;
          vertexCache.set(key, output);
          positions.push(srcPositions[vi * 3], srcPositions[vi * 3 + 1],
            srcPositions[vi * 3 + 2]);
          if (ti >= 0) uvs.push(srcUvs[ti * 2], srcUvs[ti * 2 + 1]);
          else uvs.push(0, 0);
          if (ni >= 0) {
            normals.push(srcNormals[ni * 3], srcNormals[ni * 3 + 1],
              srcNormals[ni * 3 + 2]);
            needsNormal.push(false);
          } else {
            normals.push(0, 0, 0);
            needsNormal.push(true);
          }
        }
        return output;
      });
      faceCount++;
      for (let i = 1; i + 1 < corners.length; i++) {
        indices.push(corners[0], corners[i], corners[i + 1]);
      }
    }
    // Other directives (o, g, s, mtllib, usemtl, l, p, ...) are ignored.
  });

  if (srcPositions.length === 0) throw new Error('OBJ contains no vertices');
  if (faceCount === 0) throw new Error('OBJ contains no faces');

  if (needsNormal.some(Boolean)) {
    const computed = computeNormals(positions, indices);
    needsNormal.forEach((needed, vertex) => {
      if (!needed) return;
      normals[vertex * 3] = computed[vertex * 3];
      normals[vertex * 3 + 1] = computed[vertex * 3 + 1];
      normals[vertex * 3 + 2] = computed[vertex * 3 + 2];
    });
  }
  return finishGeometry(positions, normals, uvs, indices);
}

// -------------------------------------------------------------- glTF / GLB
const COMPONENT_READERS = {
  5120: { size: 1, read: (view, o) => view.getInt8(o), normDivisor: 127, signed: true },
  5121: { size: 1, read: (view, o) => view.getUint8(o), normDivisor: 255 },
  5122: { size: 2, read: (view, o) => view.getInt16(o, true), normDivisor: 32767, signed: true },
  5123: { size: 2, read: (view, o) => view.getUint16(o, true), normDivisor: 65535 },
  5124: { size: 4, read: (view, o) => view.getInt32(o, true), normDivisor: 2147483647, signed: true },
  5125: { size: 4, read: (view, o) => view.getUint32(o, true), normDivisor: 4294967295 },
  5126: { size: 4, read: (view, o) => view.getFloat32(o, true) },
};
const TYPE_COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function toBytes(input, what) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new Error(`${what} expects a Uint8Array or ArrayBuffer`);
}

function decodeBase64(base64) {
  const clean = base64.replace(/\s/g, '');
  if (typeof atob === 'function') {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  return new Uint8Array(Buffer.from(clean, 'base64')); // Node fallback
}

function decodeDataUri(uri) {
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error(`glTF: malformed data URI buffer`);
  const header = uri.slice(0, comma);
  const payload = uri.slice(comma + 1);
  if (/;base64$/i.test(header) || header.includes(';base64;')) {
    return decodeBase64(payload);
  }
  return new TextEncoder().encode(decodeURIComponent(payload));
}

function resolveBuffers(json, buffers, binChunk) {
  return (json.buffers || []).map((buffer, i) => {
    let bytes = null;
    if (!buffer.uri) {
      if (i === 0 && binChunk) bytes = binChunk;
      else if (buffers[''] !== undefined) bytes = toBytes(buffers[''], `glTF buffer ${i}`);
      else if (buffers[i] !== undefined) bytes = toBytes(buffers[i], `glTF buffer ${i}`);
      else throw new Error(`glTF: buffer ${i} has no uri and no binary data was supplied`);
    } else if (buffer.uri.startsWith('data:')) {
      bytes = decodeDataUri(buffer.uri);
    } else if (buffers[buffer.uri] !== undefined) {
      bytes = toBytes(buffers[buffer.uri], `glTF buffer "${buffer.uri}"`);
    } else {
      throw new Error(`glTF: external buffer "${buffer.uri}" not supplied in buffers argument`);
    }
    if (typeof buffer.byteLength === 'number' && bytes.length < buffer.byteLength) {
      throw new Error(`glTF: buffer ${i} truncated (declared ${buffer.byteLength} bytes, got ${bytes.length})`);
    }
    return bytes;
  });
}

function readAccessor(json, bufferBytes, accessorIndex) {
  const accessor = (json.accessors || [])[accessorIndex];
  if (!accessor) throw new Error(`glTF: accessor ${accessorIndex} does not exist`);
  if (accessor.sparse) {
    throw new Error(`glTF: sparse accessor ${accessorIndex} is not supported`);
  }
  const reader = COMPONENT_READERS[accessor.componentType];
  if (!reader) {
    throw new Error(`glTF: accessor ${accessorIndex} has unsupported componentType ${accessor.componentType}`);
  }
  const components = TYPE_COMPONENTS[accessor.type];
  if (!components) {
    throw new Error(`glTF: accessor ${accessorIndex} has unsupported type "${accessor.type}"`);
  }
  const count = accessor.count;
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`glTF: accessor ${accessorIndex} has invalid count ${count}`);
  }
  const out = new Array(count * components).fill(0);
  if (accessor.bufferView === undefined) return out; // zero-filled per spec

  const bufferView = (json.bufferViews || [])[accessor.bufferView];
  if (!bufferView) {
    throw new Error(`glTF: bufferView ${accessor.bufferView} does not exist`);
  }
  const bytes = bufferBytes[bufferView.buffer || 0];
  if (!bytes) throw new Error(`glTF: buffer ${bufferView.buffer || 0} does not exist`);
  const viewStart = bufferView.byteOffset || 0;
  const viewLength = bufferView.byteLength;
  if (viewStart + viewLength > bytes.length) {
    throw new Error(`glTF: bufferView ${accessor.bufferView} exceeds its buffer`);
  }
  const elementSize = reader.size * components;
  const stride = bufferView.byteStride || elementSize;
  const start = viewStart + (accessor.byteOffset || 0);
  if (count > 0 && start + (count - 1) * stride + elementSize > viewStart + viewLength) {
    throw new Error(`glTF: accessor ${accessorIndex} exceeds its bufferView`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < components; c++) {
      let value = reader.read(view, start + i * stride + c * reader.size);
      if (accessor.normalized && reader.normDivisor) {
        value = reader.signed
          ? Math.max(-1, value / reader.normDivisor)
          : value / reader.normDivisor;
      }
      out[i * components + c] = value;
    }
  }
  return out;
}

const GLTF_SUPPORTED_EXTENSIONS = new Set([
  'KHR_texture_transform', 'KHR_materials_emissive_strength',
  'KHR_materials_specular',
]);
const GLTF_MAG_FILTERS = { 9728: 'nearest', 9729: 'linear' };
const GLTF_MIN_FILTERS = {
  9728: 'nearest', 9729: 'linear',
  9984: 'nearest-mipmap-nearest', 9985: 'linear-mipmap-nearest',
  9986: 'nearest-mipmap-linear', 9987: 'linear-mipmap-linear',
};
const GLTF_WRAPS = {
  33071: 'clamp', 33648: 'mirrored-repeat', 10497: 'repeat',
};

function gltfImageDescriptor(json, bufferBytes, textureIndex, slot, warnings) {
  const texture = (json.textures || [])[textureIndex];
  if (!texture) {
    warnings.push(`glTF texture ${textureIndex} (${slot}) does not exist; map skipped`);
    return null;
  }
  const image = (json.images || [])[texture.source];
  if (!image) {
    warnings.push(`glTF texture ${textureIndex} (${slot}) has no image source; map skipped`);
    return null;
  }
  const sampler = texture.sampler !== undefined
    ? (json.samplers || [])[texture.sampler] : null;
  const base = {
    name: image.name || texture.name || `gltf-${slot}-${textureIndex}`,
    colorSpace: ['albedo', 'emissive'].includes(slot) ? 'srgb' : 'linear',
    flipY: false, // glTF UV origin is top-left, matching image rows
    licensing: {
      license: 'See source asset license',
      provenance: 'Imported from glTF/GLB material texture',
    },
  };
  if (sampler) {
    if (GLTF_MAG_FILTERS[sampler.magFilter]) {
      base.magFilter = GLTF_MAG_FILTERS[sampler.magFilter];
    }
    if (GLTF_MIN_FILTERS[sampler.minFilter]) {
      base.filter = GLTF_MIN_FILTERS[sampler.minFilter];
      base.generateMipmaps = sampler.minFilter >= 9984;
    }
    base.wrapS = GLTF_WRAPS[sampler.wrapS ?? 10497] || 'repeat';
    base.wrapT = GLTF_WRAPS[sampler.wrapT ?? 10497] || 'repeat';
  }
  if (image.bufferView !== undefined) {
    const view = (json.bufferViews || [])[image.bufferView];
    const bytes = view ? bufferBytes[view.buffer || 0] : null;
    if (!view || !bytes) {
      warnings.push(`glTF image "${base.name}" bufferView is missing; map skipped`);
      return null;
    }
    const start = view.byteOffset || 0;
    const slice = bytes.subarray(start, start + view.byteLength);
    const mime = image.mimeType || 'image/png';
    try {
      const header = inspectImageHeader(slice);
      base.width = header.width;
      base.height = header.height;
      base.format = header.format;
    } catch (error) {
      warnings.push(`glTF image "${base.name}" is not a supported PNG/JPEG/WebP ` +
        `(${error.message}); map kept but will show placeholder until replaced`);
    }
    return { ...base, source: 'embedded', dataUrl: bytesToDataUrl(slice, mime),
      mimeType: mime };
  }
  if (typeof image.uri === 'string' && image.uri.startsWith('data:')) {
    return { ...base, source: 'embedded', dataUrl: image.uri,
      mimeType: image.mimeType || 'image/png' };
  }
  if (typeof image.uri === 'string') {
    return { ...base, source: 'external', uri: image.uri,
      mimeType: image.mimeType || null };
  }
  warnings.push(`glTF image "${base.name}" has neither bufferView nor uri; map skipped`);
  return null;
}

function gltfTextureRef(json, bufferBytes, info, slot, warnings, channel) {
  if (!info || info.index === undefined) return null;
  if ((info.texCoord || 0) !== 0) {
    warnings.push(`glTF ${slot} texture uses TEXCOORD_${info.texCoord}; ` +
      'only TEXCOORD_0 is imported, map sampled with primary UVs');
  }
  const descriptor = gltfImageDescriptor(json, bufferBytes, info.index,
    slot, warnings);
  if (!descriptor) return null;
  if (channel) descriptor.channel = channel;
  const transform = info.extensions?.KHR_texture_transform;
  if (transform) {
    descriptor.transform = {
      offset: transform.offset || [0, 0],
      repeat: transform.scale || [1, 1],
      rotation: transform.rotation || 0,
    };
    if ((transform.texCoord || 0) !== 0) {
      warnings.push(`glTF ${slot} KHR_texture_transform texCoord ` +
        `${transform.texCoord} ignored (primary UVs used)`);
    }
  }
  return descriptor;
}

function gltfMaterial(definition, index, json, bufferBytes, warnings) {
  const pbr = definition.pbrMetallicRoughness || {};
  const base = pbr.baseColorFactor || [1, 1, 1, 1];
  const emissive = definition.emissiveFactor || [0, 0, 0];
  const hasEmissive = emissive.some((v) => v > 0) || !!definition.emissiveTexture;
  const roughness = pbr.roughnessFactor ?? 1;
  const emissiveStrength = definition.extensions
    ?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
  const specular = definition.extensions?.KHR_materials_specular;
  const maps = {};
  const mapStrengths = {};
  const assign = (slot, info, channel) => {
    const ref = gltfTextureRef(json, bufferBytes, info, slot, warnings, channel);
    if (ref) maps[slot] = ref;
    return ref;
  };
  assign('albedo', pbr.baseColorTexture);
  const normalRef = assign('normal', definition.normalTexture);
  if (normalRef && definition.normalTexture.scale !== undefined) {
    mapStrengths.normal = definition.normalTexture.scale;
  }
  // Metallic-roughness packs roughness in G and metalness in B.
  assign('roughness', pbr.metallicRoughnessTexture, 'g');
  assign('metalness', pbr.metallicRoughnessTexture, 'b');
  const aoRef = assign('ao', definition.occlusionTexture, 'r');
  if (aoRef && definition.occlusionTexture.strength !== undefined) {
    mapStrengths.ao = definition.occlusionTexture.strength;
  }
  assign('emissive', definition.emissiveTexture);
  for (const extension of Object.keys(definition.extensions || {})) {
    if (!GLTF_SUPPORTED_EXTENSIONS.has(extension)) {
      warnings.push(`glTF material "${definition.name || index}" extension ` +
        `${extension} is not supported; its effect is not imported`);
    }
  }
  const alphaMode = (definition.alphaMode || 'OPAQUE').toLowerCase();
  return material({
    name: definition.name || `material-${index}`,
    baseColor: [base[0] ?? 1, base[1] ?? 1, base[2] ?? 1],
    opacity: base[3] ?? 1,
    alphaMode: ALPHA_MODES.includes(alphaMode) ? alphaMode : 'opaque',
    alphaCutoff: definition.alphaCutoff ?? 0.5,
    doubleSided: !!definition.doubleSided,
    emissiveColor: hasEmissive
      ? [emissive[0] || 0, emissive[1] || 0, emissive[2] || 0] : [0, 0, 0],
    emissiveStrength: hasEmissive ? emissiveStrength : 0,
    roughness,
    metalness: pbr.metallicFactor ?? 0,
    specularStrength: specular
      ? 0.15 + (specular.specularFactor ?? 1) * 0.6
      : 0.15 + (pbr.metallicFactor ?? 0) * 0.7,
    specularPower: Math.max(4, Math.round(64 * (1 - roughness) + 8)),
    maps,
    mapStrengths,
  });
}

function parseGLTFInternal(jsonInput, buffers, binChunk) {
  let json = jsonInput;
  if (typeof json === 'string') {
    try { json = JSON.parse(json); } catch (error) {
      throw new Error(`glTF: invalid JSON (${error.message})`);
    }
  }
  if (!isPlainObject(json)) throw new Error('glTF: root must be a JSON object');
  const version = json.asset?.version;
  if (version !== undefined && !String(version).startsWith('2')) {
    throw new Error(`glTF: unsupported asset version "${version}" (expected 2.x)`);
  }
  const bufferBytes = resolveBuffers(json, buffers || {}, binChunk);
  const warnings = [];
  for (const extension of json.extensionsUsed || []) {
    if (!GLTF_SUPPORTED_EXTENSIONS.has(extension)) {
      warnings.push(`glTF extension ${extension} is not supported; ` +
        'related data is not imported');
    }
  }
  const materials = (json.materials || []).map((definition, index) =>
    gltfMaterial(definition, index, json, bufferBytes, warnings));
  const geometries = [];
  (json.meshes || []).forEach((mesh, meshIndex) => {
    (mesh.primitives || []).forEach((primitive, primitiveIndex) => {
      const mode = primitive.mode ?? 4;
      if (mode !== 4) {
        throw new Error(`glTF: mesh ${meshIndex} primitive ${primitiveIndex} mode ${mode} is not supported (triangles only)`);
      }
      const attributes = primitive.attributes || {};
      if (attributes.POSITION === undefined) {
        throw new Error(`glTF: mesh ${meshIndex} primitive ${primitiveIndex} has no POSITION attribute`);
      }
      const positions = readAccessor(json, bufferBytes, attributes.POSITION);
      const vertexCount = positions.length / 3;
      let indices;
      if (primitive.indices !== undefined) {
        indices = readAccessor(json, bufferBytes, primitive.indices)
          .map((value) => Math.round(value));
      } else {
        indices = Array.from({ length: vertexCount }, (_, i) => i);
      }
      if (indices.length % 3 !== 0) {
        throw new Error(`glTF: mesh ${meshIndex} primitive ${primitiveIndex} index count ${indices.length} is not a multiple of 3`);
      }
      for (const index of indices) {
        if (index < 0 || index >= vertexCount) {
          throw new Error(`glTF: mesh ${meshIndex} primitive ${primitiveIndex} index ${index} out of range (${vertexCount} vertices)`);
        }
      }
      let normals;
      if (attributes.NORMAL !== undefined) {
        normals = readAccessor(json, bufferBytes, attributes.NORMAL);
        for (let i = 0; i < normals.length; i += 3) {
          const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
          normals[i] /= length; normals[i + 1] /= length; normals[i + 2] /= length;
        }
      } else {
        normals = computeNormals(positions, indices);
      }
      if (attributes.TEXCOORD_1 !== undefined) {
        warnings.push(`glTF mesh ${meshIndex} primitive ${primitiveIndex} ` +
          'TEXCOORD_1 is not imported (primary UV set only)');
      }
      if (primitive.targets?.length) {
        warnings.push(`glTF mesh ${meshIndex} primitive ${primitiveIndex} ` +
          'morph targets are not imported');
      }
      const uvs = attributes.TEXCOORD_0 !== undefined
        ? readAccessor(json, bufferBytes, attributes.TEXCOORD_0)
        : new Array(vertexCount * 2).fill(0);
      const geometry = finishGeometry(positions, normals, uvs, indices);
      // Skeletal skinning attributes (Wave 3). JOINTS_1/WEIGHTS_1 (more
      // than four influences) are reported, not silently dropped.
      if (attributes.JOINTS_1 !== undefined || attributes.WEIGHTS_1 !== undefined) {
        warnings.push(`glTF mesh ${meshIndex} primitive ${primitiveIndex} ` +
          'JOINTS_1/WEIGHTS_1 are not imported (four influences maximum)');
      }
      if (attributes.JOINTS_0 !== undefined && attributes.WEIGHTS_0 !== undefined) {
        const joints = readAccessor(json, bufferBytes, attributes.JOINTS_0)
          .map((value) => Math.round(value));
        const weights = readAccessor(json, bufferBytes, attributes.WEIGHTS_0);
        if (joints.length !== vertexCount * 4 || weights.length !== vertexCount * 4) {
          warnings.push(`glTF mesh ${meshIndex} primitive ${primitiveIndex} ` +
            'JOINTS_0/WEIGHTS_0 length does not match POSITION count; ' +
            'skinning attributes skipped');
        } else {
          // Normalize weights; zero-sum vertices bind fully to joint 0.
          for (let i = 0; i < vertexCount; i++) {
            const sum = weights[i * 4] + weights[i * 4 + 1] +
              weights[i * 4 + 2] + weights[i * 4 + 3];
            if (sum > 1e-8) {
              for (let c = 0; c < 4; c++) weights[i * 4 + c] /= sum;
            } else {
              weights[i * 4] = 1;
            }
          }
          geometry.joints = joints;
          geometry.weights = weights;
        }
      } else if (attributes.JOINTS_0 !== undefined ||
          attributes.WEIGHTS_0 !== undefined) {
        warnings.push(`glTF mesh ${meshIndex} primitive ${primitiveIndex} ` +
          'has JOINTS_0 without WEIGHTS_0 (or vice versa); ' +
          'skinning attributes skipped');
      }
      geometry.name = mesh.name || `mesh-${meshIndex}`;
      geometry.meshIndex = meshIndex;
      geometry.primitiveIndex = primitiveIndex;
      geometry.materialIndex = primitive.material ?? null;
      geometries.push(geometry);
    });
  });

  const nodes = (json.nodes || []).map((node, i) => {
    const out = {
      name: node.name || `node-${i}`,
      translation: node.translation ? [...node.translation] : [0, 0, 0],
      rotation: node.rotation ? [...node.rotation] : [0, 0, 0, 1],
      scale: node.scale ? [...node.scale] : [1, 1, 1],
      children: node.children ? [...node.children] : [],
    };
    if (node.mesh !== undefined) out.mesh = node.mesh;
    if (node.skin !== undefined) out.skin = node.skin;
    if (node.matrix !== undefined) {
      out.matrix = [...node.matrix];
      warnings.push(`glTF node ${i} uses a matrix transform; ` +
        'TRS fields are used for animation, matrix is preserved as data');
    }
    if (node.camera !== undefined) {
      warnings.push(`glTF node ${i} camera is not imported`);
    }
    if (node.weights !== undefined) {
      warnings.push(`glTF node ${i} morph weights are not imported`);
    }
    return out;
  });

  let sceneRoots;
  const scene = (json.scenes || [])[json.scene || 0];
  if (scene && Array.isArray(scene.nodes)) {
    sceneRoots = [...scene.nodes];
  } else {
    const childSet = new Set(nodes.flatMap((node) => node.children));
    sceneRoots = nodes.map((_, i) => i).filter((i) => !childSet.has(i));
  }
  // Skins: joint node lists + inverse bind matrices (MAT4 accessor).
  const identityMatrix = () => {
    const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m;
  };
  const skins = (json.skins || []).map((skin, skinIndex) => {
    const joints = [...(skin.joints || [])];
    for (const jointNode of joints) {
      if (!nodes[jointNode]) {
        warnings.push(`glTF skin ${skinIndex} references missing joint ` +
          `node ${jointNode}`);
      }
    }
    let inverseBindMatrices;
    if (skin.inverseBindMatrices !== undefined) {
      const flat = readAccessor(json, bufferBytes, skin.inverseBindMatrices);
      inverseBindMatrices = joints.map((_, i) => {
        const slice = flat.slice(i * 16, i * 16 + 16);
        return slice.length === 16
          ? Float32Array.from(slice) : identityMatrix();
      });
      if (flat.length !== joints.length * 16) {
        warnings.push(`glTF skin ${skinIndex} inverseBindMatrices count ` +
          `does not match joint count; missing matrices use identity`);
      }
    } else {
      warnings.push(`glTF skin ${skinIndex} has no inverseBindMatrices; ` +
        'identity bind matrices assumed');
      inverseBindMatrices = joints.map(identityMatrix);
    }
    return {
      name: skin.name || `skin-${skinIndex}`,
      joints,
      skeleton: skin.skeleton ?? null,
      inverseBindMatrices,
    };
  });
  if (skins.some((skin) => skin.joints.length > 64)) {
    warnings.push('glTF skin has more than 64 joints; the renderer ' +
      'skins the first 64 (MAX_SKIN_JOINTS)');
  }

  // Animations: samplers + channels. TRS channels play back in
  // characters.js; morph-weight channels are retained as data and
  // warned (no morph targets in the renderer).
  const animations = (json.animations || []).map((animation, animIndex) => {
    const samplers = (animation.samplers || []).map((sampler) => ({
      input: sampler.input, output: sampler.output,
      interpolation: sampler.interpolation || 'LINEAR',
    }));
    const channels = [];
    let duration = 0;
    for (const channel of animation.channels || []) {
      const sampler = samplers[channel.sampler];
      const path = channel.target?.path;
      const node = channel.target?.node;
      if (!sampler || node === undefined || !path) {
        warnings.push(`glTF animation ${animIndex} channel is missing ` +
          'sampler/target; channel skipped');
        continue;
      }
      if (!['LINEAR', 'STEP', 'CUBICSPLINE'].includes(sampler.interpolation)) {
        warnings.push(`glTF animation ${animIndex} interpolation ` +
          `"${sampler.interpolation}" is not supported; LINEAR assumed`);
        sampler.interpolation = 'LINEAR';
      }
      const times = readAccessor(json, bufferBytes, sampler.input);
      const values = readAccessor(json, bufferBytes, sampler.output);
      if (times.length) duration = Math.max(duration, times[times.length - 1]);
      if (path === 'weights') {
        warnings.push(`glTF animation ${animIndex} morph-weight channel ` +
          'is parsed but not played (no morph targets)');
      } else if (!['translation', 'rotation', 'scale'].includes(path)) {
        warnings.push(`glTF animation ${animIndex} channel path ` +
          `"${path}" is not supported; channel skipped`);
        continue;
      }
      const perKey = times.length
        ? values.length / times.length /
          (sampler.interpolation === 'CUBICSPLINE' ? 3 : 1) : 0;
      channels.push({
        node, path, interpolation: sampler.interpolation,
        times, values, components: Math.max(1, Math.round(perKey)),
      });
    }
    return {
      name: animation.name || `animation-${animIndex}`,
      duration, channels,
    };
  });

  const images = (json.images || []).map((image, i) => ({
    name: image.name || `image-${i}`,
    mimeType: image.mimeType || null,
    uri: typeof image.uri === 'string' && !image.uri.startsWith('data:')
      ? image.uri : null,
    embedded: image.bufferView !== undefined ||
      (typeof image.uri === 'string' && image.uri.startsWith('data:')),
  }));
  return { geometries, materials, nodes, sceneRoots, warnings, images,
    skins, animations };
}

/**
 * Parse a glTF 2.0 JSON document (object or JSON string) into
 * { geometries, materials, nodes, sceneRoots, warnings, images, skins,
 * animations }. Material textures/samplers import as texture descriptors
 * (embedded images become data URLs). Buffers come from data:
 * URIs or from `buffers`, a map of uri -> Uint8Array/ArrayBuffer.
 * Triangles + skins + animation clips — see limits at the top.
 */
export function parseGLTF(json, buffers = {}) {
  return parseGLTFInternal(json, buffers, null);
}

/**
 * Parse a binary glTF (.glb) container: validates magic, version, and
 * chunk bounds, then parses the JSON chunk with the BIN chunk as buffer 0.
 * Same return shape and limits as parseGLTF.
 */
export function parseGLB(input) {
  const bytes = toBytes(input, 'parseGLB');
  if (bytes.length < 12) throw new Error('GLB: truncated header (need 12 bytes)');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) throw new Error('GLB: bad magic (not a binary glTF file)');
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error(`GLB: unsupported version ${version} (expected 2)`);
  const declaredLength = view.getUint32(8, true);
  if (declaredLength > bytes.length) {
    throw new Error(`GLB: truncated (declared ${declaredLength} bytes, got ${bytes.length})`);
  }
  const totalLength = Math.min(declaredLength || bytes.length, bytes.length);

  let json = null;
  let binChunk = null;
  let offset = 12;
  let chunkIndex = 0;
  while (offset < totalLength) {
    if (offset + 8 > totalLength) throw new Error('GLB: truncated chunk header');
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    if (chunkStart + chunkLength > totalLength) {
      throw new Error(`GLB: chunk ${chunkIndex} exceeds file length`);
    }
    const chunkBytes = bytes.subarray(chunkStart, chunkStart + chunkLength);
    if (chunkType === 0x4e4f534a) { // JSON
      if (chunkIndex !== 0) throw new Error('GLB: JSON chunk must be first');
      const text = new TextDecoder().decode(chunkBytes).replace(/[\s\u0000]+$/, '');
      try { json = JSON.parse(text); } catch (error) {
        throw new Error(`GLB: invalid JSON chunk (${error.message})`);
      }
    } else if (chunkType === 0x004e4942) { // BIN\0
      if (binChunk) throw new Error('GLB: multiple BIN chunks');
      binChunk = chunkBytes;
    }
    // Unknown chunks are skipped, per spec.
    offset = chunkStart + chunkLength;
    chunkIndex++;
  }
  if (!json) throw new Error('GLB: missing JSON chunk');
  return parseGLTFInternal(json, {}, binChunk);
}

// -------------------------------------------------------- media inspectors
/** Inspect a PNG header: { format:'png', width, height, bitDepth, colorType }. */
export function inspectPNG(input) {
  const bytes = toBytes(input, 'inspectPNG');
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 8 || signature.some((b, i) => bytes[i] !== b)) {
    throw new Error('PNG: bad signature (not a PNG file)');
  }
  if (bytes.length < 8 + 8 + 13) throw new Error('PNG: truncated IHDR chunk');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunkLength = view.getUint32(8, false);
  const chunkType = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (chunkType !== 'IHDR' || chunkLength < 13) {
    throw new Error('PNG: first chunk must be IHDR');
  }
  if (8 + 8 + chunkLength > bytes.length) throw new Error('PNG: truncated IHDR chunk');
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (!width || !height) throw new Error('PNG: IHDR has zero width or height');
  return {
    format: 'png', width, height,
    bitDepth: bytes[24], colorType: bytes[25],
  };
}

const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** Inspect a JPEG header: { format:'jpeg', width, height, components }. */
export function inspectJPEG(input) {
  const bytes = toBytes(input, 'inspectJPEG');
  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('JPEG: missing SOI marker (not a JPEG file)');
  }
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      throw new Error(`JPEG: expected marker at byte ${offset}`);
    }
    let marker = bytes[offset + 1];
    while (marker === 0xff) { // padding fill bytes
      offset++;
      marker = bytes[offset + 1];
    }
    if (marker === undefined) throw new Error('JPEG: truncated marker');
    if (marker === 0xd9) break; // EOI
    if (marker === 0xda) throw new Error('JPEG: scan data reached before any frame header');
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2; // standalone marker, no payload
      continue;
    }
    if (offset + 4 > bytes.length) throw new Error('JPEG: truncated segment header');
    const segmentLength = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segmentLength < 2) throw new Error('JPEG: invalid segment length');
    if (offset + 2 + segmentLength > bytes.length) {
      throw new Error('JPEG: truncated segment');
    }
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 8) throw new Error('JPEG: truncated frame header');
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
      const components = bytes[offset + 9];
      if (!width || !height || !components) {
        throw new Error('JPEG: frame header has zero dimensions or components');
      }
      return { format: 'jpeg', width, height, components };
    }
    offset += 2 + segmentLength;
  }
  throw new Error('JPEG: no frame header (SOF) found');
}

/** Inspect a WebP header: { format:'webp', width, height, variant }. */
export function inspectWebP(input) {
  const bytes = toBytes(input, 'inspectWebP');
  const header = inspectImageHeader(bytes);
  if (header.format !== 'webp') {
    throw new Error('WebP: bad RIFF/WEBP signature (not a WebP file)');
  }
  return header;
}

/** Inspect a WAV header: { format:'wav', channels, sampleRate,
 *  bitsPerSample, durationSeconds, dataBytes }. */
export function inspectWAV(input) {
  const bytes = toBytes(input, 'inspectWAV');
  if (bytes.length < 12) throw new Error('WAV: truncated RIFF header');
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    throw new Error('WAV: missing RIFF/WAVE header (not a WAV file)');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let fmt = null;
  let dataBytes = null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunkTag = tag(offset);
    const chunkLength = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    if (chunkStart + chunkLength > bytes.length) {
      throw new Error(`WAV: truncated "${chunkTag}" chunk`);
    }
    if (chunkTag === 'fmt ') {
      if (chunkLength < 16) throw new Error('WAV: fmt chunk too small');
      fmt = {
        audioFormat: view.getUint16(chunkStart, true),
        channels: view.getUint16(chunkStart + 2, true),
        sampleRate: view.getUint32(chunkStart + 4, true),
        bitsPerSample: view.getUint16(chunkStart + 14, true),
      };
    } else if (chunkTag === 'data') {
      dataBytes = chunkLength;
    }
    offset = chunkStart + chunkLength + (chunkLength % 2); // chunks are word-aligned
  }
  if (offset < bytes.length && dataBytes === null && fmt === null) {
    throw new Error('WAV: truncated chunk header');
  }
  if (!fmt) throw new Error('WAV: missing fmt chunk');
  if (dataBytes === null) throw new Error('WAV: missing data chunk');
  if (!fmt.channels || !fmt.sampleRate || !fmt.bitsPerSample) {
    throw new Error('WAV: fmt chunk has zero channels, sample rate, or bit depth');
  }
  const bytesPerSecond = fmt.sampleRate * fmt.channels * (fmt.bitsPerSample / 8);
  return {
    format: 'wav',
    channels: fmt.channels,
    sampleRate: fmt.sampleRate,
    bitsPerSample: fmt.bitsPerSample,
    audioFormat: fmt.audioFormat,
    dataBytes,
    durationSeconds: dataBytes / bytesPerSecond,
  };
}

// ---------------------------------------------------------- instantiation
const PREFAB_KINDS = new Set(['figure', 'tree', 'crystal', 'pylon', 'dwelling', 'ship-pad']);

function materialFromOpts(manifest, opts, fallbackName) {
  const contents = manifest.contents || {};
  const merged = { ...(opts || {}) };
  let base = null;
  const presetId = merged.preset || contents.materialPreset;
  if (presetId && materialPresetById(presetId)) {
    base = createMaterialPreset(presetId);
  }
  // Shader configuration block supplies surface defaults.
  const shader = contents.shader || {};
  for (const field of ['surfaceStyle', 'parallaxSteps', 'heightScale',
      'diffuseBands']) {
    if (merged[field] === undefined && shader[field] !== undefined) {
      merged[field] = shader[field];
    }
  }
  // Map entries may name a texture asset in contents.textures.
  if (isPlainObject(merged.maps)) {
    const maps = { ...merged.maps };
    for (const slot of TEXTURE_SLOTS) {
      const ref = maps[slot];
      if (typeof ref === 'string' && contents.textures?.[ref]) {
        maps[slot] = contents.textures[ref];
      } else if (typeof ref === 'string') {
        throw new Error(`package "${manifest.id}" material references ` +
          `unknown texture asset "${ref}"`);
      }
    }
    merged.maps = maps;
  }
  delete merged.preset;
  if (base) {
    const overrides = { ...merged };
    if (isPlainObject(overrides.maps)) {
      overrides.maps = { ...base.maps, ...overrides.maps };
    }
    return material({ ...serializeMaterial(base), ...overrides,
      name: merged.name || fallbackName });
  }
  return material({ name: fallbackName, ...merged });
}

function resolveMaterial(manifest, spec, fallbackName) {
  const contents = manifest.contents || {};
  if (typeof spec === 'string') {
    const opts = contents.materials?.[spec];
    if (!opts) {
      throw new Error(`package "${manifest.id}" references unknown material "${spec}"`);
    }
    return materialFromOpts(manifest, { name: spec, ...opts }, spec);
  }
  if (isPlainObject(spec)) return materialFromOpts(manifest, spec, fallbackName);
  if (isPlainObject(contents.material)) {
    return materialFromOpts(manifest, contents.material, fallbackName);
  }
  const named = contents.materials ? Object.entries(contents.materials)[0] : null;
  if (named) {
    return materialFromOpts(manifest, { name: named[0], ...named[1] }, named[0]);
  }
  if (contents.materialPreset) {
    return materialFromOpts(manifest, {}, fallbackName);
  }
  return material({ name: fallbackName });
}

// ------------------------------------------- material package exchange
export const MATERIAL_PACKAGE_SCHEMA = 'trigame.material-package';
export const MATERIAL_PACKAGE_VERSION = 1;

/**
 * Export one material (plus every texture asset it depends on) as a
 * standalone, versioned WorldKit package manifest — independent of any
 * scene geometry. Embedded/procedural maps travel inside the manifest;
 * external maps keep their URI and licensing/provenance.
 */
export function exportMaterialPackage(mat, opts = {}) {
  if (!mat || typeof mat !== 'object') {
    throw new Error('exportMaterialPackage requires a material');
  }
  const serialized = serializeMaterial(mat);
  const textures = {};
  const maps = {};
  for (const slot of TEXTURE_SLOTS) {
    const ref = serialized.maps?.[slot];
    if (!ref) continue;
    const assetName = `${slot}-map`;
    textures[assetName] = ref;
    maps[slot] = assetName;
  }
  serialized.maps = maps;
  const id = opts.id || `material-${(mat.name || 'untitled')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'untitled'}`;
  return {
    schema: PACKAGE_SCHEMA,
    version: PACKAGE_VERSION,
    id,
    name: opts.name || mat.name || 'Untitled Material',
    kind: 'material',
    packageVersion: opts.packageVersion || '1.0.0',
    licensing: opts.licensing || {
      license: 'Axiom Zeta Innovations LLC — proprietary',
      provenance: 'Exported from Ascendant Studio / TriGame Ascendant',
    },
    contents: {
      material: serialized,
      textures,
      shader: {
        surfaceStyle: serialized.surfaceStyle,
        parallaxSteps: serialized.parallaxSteps,
        heightScale: serialized.heightScale,
        diffuseBands: serialized.diffuseBands,
      },
      materialDependencies: opts.dependencies || [],
    },
    materialPackage: {
      schema: MATERIAL_PACKAGE_SCHEMA,
      version: MATERIAL_PACKAGE_VERSION,
    },
  };
}

/**
 * Import a material package manifest (from exportMaterialPackage or any
 * WorldKit material package) back into a live material. Returns
 * { material, textures, dependencies }. Throws listing validation
 * errors for malformed packages — nothing is silently discarded.
 */
export function importMaterialPackage(manifest) {
  const { ok, errors } = validateManifest(manifest);
  if (!ok) {
    throw new Error(`invalid material package: ${errors.join('; ')}`);
  }
  if (manifest.kind !== 'material') {
    throw new Error(`package "${manifest.id}" is kind "${manifest.kind}", not a material package`);
  }
  const contents = manifest.contents || {};
  const mat = resolveMaterial(manifest, undefined, manifest.name);
  const textures = {};
  for (const [name, ref] of Object.entries(contents.textures || {})) {
    textures[name] = normalizeTextureRef(ref);
  }
  return {
    material: mat,
    textures,
    dependencies: contents.materialDependencies || [],
  };
}

/** Compose the built-in 'ship' geometry kind as a small subtree. */
function buildShip(world, parent, manifest, partSpec) {
  const hull = resolveMaterial(manifest, partSpec?.material, `${manifest.id}-hull`);
  const accent = material({
    name: `${manifest.id}-accent`, baseColor: [0.85, 0.62, 0.22],
    emissiveColor: [0.9, 0.6, 0.15], emissiveStrength: 0.4,
  });
  const add = (name, kind, mat, position, scale) => world.createEntity(name, {
    parent, geometry: geometryForKind(kind), material: mat, position, scale,
  });
  add('ship-hull', 'prism', hull, [0, 0.55, 0], [1.1, 0.9, 3.2]);
  add('ship-canopy', 'sphere', accent, [0, 0.95, 0.55], [0.62, 0.5, 1.0]);
  add('ship-wing-l', 'box', hull, [-1.05, 0.45, -0.9], [1.5, 0.12, 0.8]);
  add('ship-wing-r', 'box', hull, [1.05, 0.45, -0.9], [1.5, 0.12, 0.8]);
  add('ship-engine-l', 'cylinder', accent, [-0.42, 0.5, -1.55], [0.36, 0.7, 0.36]);
  add('ship-engine-r', 'cylinder', accent, [0.42, 0.5, -1.55], [0.36, 0.7, 0.36]);
  add('ship-core', 'octahedron', accent, [0, 0.75, -0.35], [0.34, 0.55, 0.34]);
}

/** Attach one geometry part (primitive, prefab subtree, or ship) under root. */
function buildPart(world, root, manifest, part, index) {
  const name = part.name || `${manifest.id}-part-${index}`;
  const position = part.position ? [...part.position] : [0, 0, 0];
  const scale = part.scale ? [...part.scale] : [1, 1, 1];

  if (PREFAB_KINDS.has(part.kind)) {
    const subtree = spawnPrefab(world, part.kind, [0, 0, 0]);
    world.attach(subtree, root);
    subtree.name = name;
    subtree.position = position;
    subtree.scale = scale;
    subtree.components = { ...subtree.components, worldkitPart: part.kind };
    return subtree;
  }
  if (part.kind === 'ship') {
    const holder = world.createEntity(name, { parent: root, position, scale });
    buildShip(world, holder, manifest, part);
    return holder;
  }
  const geometry = geometryForKind(part.kind);
  if (!geometry) throw new Error(`package "${manifest.id}": unknown geometry kind "${part.kind}"`);
  const entity = world.createEntity(name, {
    parent: root,
    geometry,
    material: resolveMaterial(manifest, part.material, `${manifest.id}-${part.kind}`),
    position,
    scale,
  });
  if (Array.isArray(part.quaternion) && part.quaternion.length === 4) {
    entity.quaternion = [...part.quaternion];
  } else if (typeof part.rotationY === 'number') {
    entity.quaternion = [0, Math.sin(part.rotationY / 2), 0, Math.cos(part.rotationY / 2)];
  }
  return entity;
}

/**
 * Instantiate a validated package into a World; returns the root entity.
 * opts: { position, parent, scale, marker }.
 *
 * - contents.geometry { kind } builds that geometry (primitive kinds sit
 *   on the root entity; figure/tree/crystal/pylon/dwelling/ship-pad reuse
 *   the Studio prefabs; ship is composed from primitives).
 * - contents.geometry { parts: [...] } builds one child entity per part.
 * - Packages with no geometry (faction/dialogue/mission/material/audio/
 *   civilization and friends) get a small visible octahedron marker —
 *   a material package's marker wears its own material — unless
 *   opts.marker === false, which leaves the root geometry-free.
 * Either way the root carries components.worldkit =
 * { packageId, kind, packageVersion, behavior, gameplay, ... } with any
 * dialogue/mission/faction/audio data the package declared.
 * Throws (listing every validation error) on an invalid manifest.
 */
export function instantiatePackage(world, manifest, opts = {}) {
  const { ok, errors } = validateManifest(manifest);
  if (!ok) {
    throw new Error(`invalid package manifest: ${errors.join('; ')}`);
  }
  if (!world || typeof world.createEntity !== 'function') {
    throw new Error('instantiatePackage requires a World');
  }
  const contents = manifest.contents || {};
  const position = opts.position ? [...opts.position]
    : (contents.geometry?.position ? [...contents.geometry.position] : [0, 0, 0]);
  const worldkit = {
    packageId: manifest.id,
    kind: manifest.kind,
    packageVersion: manifest.packageVersion,
    behavior: contents.behavior ?? null,
    gameplay: contents.gameplay ?? null,
  };
  for (const key of ['dialogue', 'mission', 'faction', 'audio']) {
    if (contents[key] !== undefined) worldkit[key] = contents[key];
  }
  if (manifest.metadata !== undefined) worldkit.metadata = manifest.metadata;

  const geometrySpec = contents.geometry;
  let root = null;

  if (geometrySpec && !geometrySpec.parts && PREFAB_KINDS.has(geometrySpec.kind)) {
    root = spawnPrefab(world, geometrySpec.kind, position);
    root.name = manifest.name;
    if (opts.parent) world.attach(root, opts.parent);
    if (opts.scale || geometrySpec.scale) root.scale = [...(opts.scale || geometrySpec.scale)];
    // A singular contents.material recolours the whole prefab subtree.
    if (isPlainObject(contents.material)) {
      const recolour = resolveMaterial(manifest, contents.material, manifest.id);
      const walk = (entity) => {
        if (entity.geometry) entity.material = recolour;
        entity.children.forEach(walk);
      };
      walk(root);
    }
  } else {
    root = world.createEntity(manifest.name, {
      parent: opts.parent,
      position,
      scale: opts.scale || geometrySpec?.scale || [1, 1, 1],
    });
    if (geometrySpec?.parts) {
      geometrySpec.parts.forEach((part, i) => buildPart(world, root, manifest, part, i));
    } else if (geometrySpec?.kind === 'ship') {
      buildShip(world, root, manifest, geometrySpec);
    } else if (geometrySpec?.kind) {
      const geometry = geometryForKind(geometrySpec.kind);
      if (!geometry) {
        throw new Error(`package "${manifest.id}": unknown geometry kind "${geometrySpec.kind}"`);
      }
      root.geometry = geometry;
      root.material = resolveMaterial(manifest, geometrySpec.material, manifest.id);
    } else if (opts.marker !== false) {
      // Data-only package: small visible marker carrying the data.
      root.geometry = geometryForKind('octahedron');
      root.material = resolveMaterial(manifest, undefined, manifest.id);
      if (!opts.scale) root.scale = [0.35, 0.55, 0.35];
    }
  }

  root.components = { ...root.components, worldkit };
  return root;
}
