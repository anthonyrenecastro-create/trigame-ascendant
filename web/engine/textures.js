// Texture infrastructure for TriGame Ascendant (v0.3 Wave 2).
//
// This module is deliberately split into a DOM-free core (descriptors, UV
// transforms, procedural generation, atlas packing, memory accounting, PNG
// encoding, image-header validation) and a small browser layer (native
// PNG/JPEG/WebP decoding through createImageBitmap / Image). The renderer
// owns GPU objects; everything here is serializable data or pure pixels, so
// materials survive project JSON, WorldKit packages and scene transitions.

import { createRng, fbm2d, valueNoise2d } from './math.js';

export const TEXTURE_SLOTS = Object.freeze([
  'albedo', 'normal', 'roughness', 'metalness',
  'ao', 'emissive', 'opacity', 'height',
]);
export const TEXTURE_FILTERS = Object.freeze([
  'nearest', 'linear', 'nearest-mipmap-nearest', 'linear-mipmap-nearest',
  'nearest-mipmap-linear', 'linear-mipmap-linear',
]);
export const TEXTURE_WRAPS = Object.freeze(['repeat', 'mirrored-repeat', 'clamp']);
export const TEXTURE_COLOR_SPACES = Object.freeze(['srgb', 'linear']);
export const TEXTURE_SOURCES = Object.freeze([
  'procedural', 'embedded', 'external', 'atlas', 'array', 'pixels',
]);
export const IMAGE_FORMATS = Object.freeze(['png', 'jpeg', 'webp']);

const clamp01 = (value, fallback = 0) => {
  const n = Number.isFinite(value) ? value : fallback;
  return Math.min(1, Math.max(0, n));
};
const clampRange = (value, min, max, fallback) => {
  const n = Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
};
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finitePair = (value, fallback) => Array.isArray(value) && value.length === 2 &&
  value.every(Number.isFinite) ? [value[0], value[1]] : [...fallback];

/** Canonical UV transform: repeat + offset + rotation (radians, about the
 *  UV centre). The shader and transformUv() implement identical maths. */
export function normalizeUvTransform(input = {}) {
  const src = isPlainObject(input) ? input : {};
  return {
    offset: finitePair(src.offset, [0, 0]),
    repeat: finitePair(src.repeat, [1, 1]).map((v) => v === 0 ? 1 : v),
    rotation: Number.isFinite(src.rotation) ? src.rotation : 0,
  };
}

export function transformUv(uv, transformInput = {}, region = null) {
  const transform = normalizeUvTransform(transformInput);
  let x = (uv[0] - 0.5) * transform.repeat[0];
  let y = (uv[1] - 0.5) * transform.repeat[1];
  if (transform.rotation) {
    const c = Math.cos(transform.rotation), s = Math.sin(transform.rotation);
    [x, y] = [x * c - y * s, x * s + y * c];
  }
  x += 0.5 + transform.offset[0];
  y += 0.5 + transform.offset[1];
  if (region) {
    // Atlas regions tile internally: wrap into the region instead of
    // bleeding into neighbouring tiles.
    const localX = x - Math.floor(x), localY = y - Math.floor(y);
    return [
      region.u0 + localX * (region.u1 - region.u0),
      region.v0 + localY * (region.v1 - region.v0),
    ];
  }
  return [x, y];
}

export function normalizeAtlasRegion(region) {
  if (!isPlainObject(region)) return null;
  const u0 = clamp01(region.u0), v0 = clamp01(region.v0);
  const u1 = clamp01(region.u1, 1), v1 = clamp01(region.v1, 1);
  if (u1 <= u0 || v1 <= v0) return null;
  return {
    id: typeof region.id === 'string' ? region.id : undefined,
    x: Number.isFinite(region.x) ? region.x : undefined,
    y: Number.isFinite(region.y) ? region.y : undefined,
    width: Number.isFinite(region.width) ? region.width : undefined,
    height: Number.isFinite(region.height) ? region.height : undefined,
    u0, v0, u1, v1,
  };
}

const defaultColorSpace = (slot) =>
  slot === 'albedo' || slot === 'emissive' ? 'srgb' : 'linear';

/**
 * Normalize any authored texture reference into the canonical descriptor
 * stored on materials. Accepts shorthand forms for ergonomics:
 *   'carved-stone'                       -> procedural kind
 *   { kind: 'carved-stone', seed: 4 }    -> procedural
 *   { dataUrl: 'data:image/png;...' }    -> embedded
 *   { uri: 'textures/hull.png' }         -> external
 *   { atlas: {...}, region: {...} }      -> atlas region
 *   { array: {...}, layer: 2 }           -> texture-array layer
 * Returns null for empty/invalid input; validateTextureRef() reports why.
 */
export function normalizeTextureRef(input, slot = 'albedo') {
  if (!input) return null;
  let src = input;
  if (typeof input === 'string') {
    src = /^(data:|https?:|\/|\.)/.test(input) || /\.(png|jpe?g|webp)(\?|$)/i.test(input)
      ? { uri: input } : { kind: input };
  }
  if (!isPlainObject(src)) return null;

  let source = TEXTURE_SOURCES.includes(src.source) ? src.source : null;
  if (!source) {
    if (src.dataUrl) source = 'embedded';
    else if (src.atlas) source = 'atlas';
    else if (src.array) source = 'array';
    else if (src.data && src.width && src.height) source = 'pixels';
    else if (src.uri || src.url) source = 'external';
    else source = 'procedural';
  }

  const ref = {
    id: typeof src.id === 'string' && src.id ? src.id : undefined,
    name: typeof src.name === 'string' && src.name ? src.name : undefined,
    source,
    colorSpace: TEXTURE_COLOR_SPACES.includes(src.colorSpace)
      ? src.colorSpace : defaultColorSpace(slot),
    filter: TEXTURE_FILTERS.includes(src.filter)
      ? src.filter : 'linear-mipmap-linear',
    magFilter: ['nearest', 'linear'].includes(src.magFilter)
      ? src.magFilter : (src.filter === 'nearest' ? 'nearest' : 'linear'),
    wrapS: TEXTURE_WRAPS.includes(src.wrapS) ? src.wrapS : 'repeat',
    wrapT: TEXTURE_WRAPS.includes(src.wrapT) ? src.wrapT : 'repeat',
    generateMipmaps: src.generateMipmaps !== false,
    flipY: src.flipY !== false,
    anisotropy: clampRange(src.anisotropy, 1, 16, 4),
    transform: normalizeUvTransform(src.transform),
    strength: clampRange(src.strength, 0, 4, 1),
    channel: ['r', 'g', 'b', 'a', 'rgb'].includes(src.channel)
      ? src.channel : 'rgb',
  };
  if (Number.isFinite(src.width)) ref.width = Math.max(1, Math.round(src.width));
  if (Number.isFinite(src.height)) ref.height = Math.max(1, Math.round(src.height));
  if (typeof src.format === 'string') ref.format = src.format.toLowerCase();
  if (typeof src.mimeType === 'string') ref.mimeType = src.mimeType;
  if (isPlainObject(src.licensing)) {
    ref.licensing = {
      license: String(src.licensing.license || ''),
      provenance: String(src.licensing.provenance || ''),
    };
  }

  if (source === 'procedural') {
    const proc = isPlainObject(src.procedural) ? src.procedural : src;
    ref.procedural = {
      kind: PROCEDURAL_TEXTURE_KINDS.includes(proc.kind) ? proc.kind : 'carved-stone',
      channel: ['albedo', 'normal', 'roughness', 'metalness', 'ao',
        'emissive', 'opacity', 'height'].includes(proc.channel)
        ? proc.channel : (TEXTURE_SLOTS.includes(slot) ? slot : 'albedo'),
      seed: Number.isFinite(proc.seed) ? Math.round(proc.seed) : 1,
      width: clampRange(proc.width, 16, 2048, 256),
      height: clampRange(proc.height, 16, 2048, 256),
      scale: clampRange(proc.scale, 0.1, 32, 1),
      contrast: clampRange(proc.contrast, 0, 3, 1),
      detail: clampRange(proc.detail, 0, 3, 1),
    };
    ref.width = ref.procedural.width;
    ref.height = ref.procedural.height;
    ref.name = ref.name || `${ref.procedural.kind}-${ref.procedural.channel}`;
  } else if (source === 'embedded') {
    if (typeof src.dataUrl !== 'string' || !src.dataUrl.startsWith('data:image/')) {
      return null;
    }
    ref.dataUrl = src.dataUrl;
  } else if (source === 'external') {
    const uri = src.uri || src.url;
    if (typeof uri !== 'string' || !uri || /^\s*javascript:/i.test(uri)) return null;
    ref.uri = uri;
  } else if (source === 'atlas') {
    const atlas = isPlainObject(src.atlas) ? src.atlas : {};
    ref.atlas = {
      id: typeof atlas.id === 'string' ? atlas.id : 'atlas',
      width: clampRange(atlas.width, 16, 8192, 512),
      height: clampRange(atlas.height, 16, 8192, 512),
      padding: clampRange(atlas.padding, 0, 64, 4),
      tiles: Array.isArray(atlas.tiles) ? atlas.tiles.map((tile) => ({
        id: String(tile.id || tile.kind || 'tile'),
        kind: PROCEDURAL_TEXTURE_KINDS.includes(tile.kind)
          ? tile.kind : 'carved-stone',
        channel: tile.channel || 'albedo',
        seed: Number.isFinite(tile.seed) ? Math.round(tile.seed) : 1,
        width: clampRange(tile.width, 16, 2048, 256),
        height: clampRange(tile.height, 16, 2048, 256),
        scale: clampRange(tile.scale, 0.1, 32, 1),
      })) : [],
      dataUrl: typeof atlas.dataUrl === 'string' ? atlas.dataUrl : undefined,
      uri: typeof atlas.uri === 'string' ? atlas.uri : undefined,
    };
    ref.region = normalizeAtlasRegion(src.region || atlas.region);
    if (!ref.region) return null;
    ref.width = ref.atlas.width;
    ref.height = ref.atlas.height;
  } else if (source === 'array') {
    const array = isPlainObject(src.array) ? src.array : {};
    ref.array = {
      id: typeof array.id === 'string' ? array.id : 'texture-array',
      width: clampRange(array.width, 16, 2048, 256),
      height: clampRange(array.height, 16, 2048, 256),
      layers: Array.isArray(array.layers) ? array.layers.map((layer) => ({
        id: String(layer.id || layer.kind || 'layer'),
        kind: PROCEDURAL_TEXTURE_KINDS.includes(layer.kind)
          ? layer.kind : 'carved-stone',
        channel: layer.channel || 'albedo',
        seed: Number.isFinite(layer.seed) ? Math.round(layer.seed) : 1,
        scale: clampRange(layer.scale, 0.1, 32, 1),
        dataUrl: typeof layer.dataUrl === 'string' ? layer.dataUrl : undefined,
        uri: typeof layer.uri === 'string' ? layer.uri : undefined,
      })) : [],
    };
    ref.layer = clampRange(src.layer, 0, Math.max(0, ref.array.layers.length - 1), 0);
    ref.layer = Math.round(ref.layer);
    ref.width = ref.array.width;
    ref.height = ref.array.height;
  } else if (source === 'pixels') {
    if (!src.data || !ref.width || !ref.height) return null;
    ref.data = src.data instanceof Uint8ClampedArray
      ? src.data : new Uint8ClampedArray(src.data);
    if (ref.data.length < ref.width * ref.height * 4) return null;
  }
  return ref;
}

export function cloneTextureRef(ref, slot = 'albedo') {
  if (!ref) return null;
  const copy = normalizeTextureRef(JSON.parse(JSON.stringify(
    ref, (key, value) => key === 'data' ? undefined : value)), slot);
  if (copy && ref.source === 'pixels' && ref.data) {
    copy.source = 'pixels';
    copy.data = new Uint8ClampedArray(ref.data);
    copy.width = ref.width;
    copy.height = ref.height;
  }
  return copy;
}

/** Serializable form: runtime pixel buffers are dropped (they must be
 *  re-supplied or converted to an embedded data URL by the author). */
export function serializeTextureRef(ref, slot = 'albedo') {
  const normalized = normalizeTextureRef(ref, slot);
  if (!normalized) return null;
  const out = JSON.parse(JSON.stringify(normalized,
    (key, value) => key === 'data' ? undefined : value));
  if (out.source === 'pixels') out.source = 'external';
  return out;
}

export function validateTextureRef(input, path = 'texture') {
  const errors = [];
  if (input === null || input === undefined) return errors;
  if (typeof input === 'string') {
    if (/^\s*javascript:/i.test(input)) {
      errors.push(`${path}: javascript: URLs are not allowed`);
    }
    return errors;
  }
  if (!isPlainObject(input)) {
    errors.push(`${path} must be a texture descriptor object or null`);
    return errors;
  }
  if (input.source !== undefined && !TEXTURE_SOURCES.includes(input.source)) {
    errors.push(`${path}.source "${input.source}" is not supported (${TEXTURE_SOURCES.join(', ')})`);
  }
  if (input.filter !== undefined && !TEXTURE_FILTERS.includes(input.filter)) {
    errors.push(`${path}.filter "${input.filter}" is not supported`);
  }
  for (const field of ['wrapS', 'wrapT']) {
    if (input[field] !== undefined && !TEXTURE_WRAPS.includes(input[field])) {
      errors.push(`${path}.${field} "${input[field]}" is not supported`);
    }
  }
  if (input.colorSpace !== undefined &&
      !TEXTURE_COLOR_SPACES.includes(input.colorSpace)) {
    errors.push(`${path}.colorSpace must be srgb or linear`);
  }
  const uri = input.uri || input.url;
  if (uri !== undefined &&
      (typeof uri !== 'string' || /^\s*javascript:/i.test(uri))) {
    errors.push(`${path}.uri must be a safe string URI`);
  }
  if (input.dataUrl !== undefined &&
      (typeof input.dataUrl !== 'string' ||
       !/^data:image\/(png|jpeg|webp);base64,/i.test(input.dataUrl))) {
    errors.push(`${path}.dataUrl must be a PNG, JPEG or WebP data URL`);
  }
  const proc = input.procedural || input;
  if ((input.source === 'procedural' || proc.kind !== undefined) &&
      proc.kind !== undefined && !PROCEDURAL_TEXTURE_KINDS.includes(proc.kind)) {
    errors.push(`${path}.procedural.kind "${proc.kind}" is not a known generator`);
  }
  if (input.transform !== undefined) {
    const t = input.transform;
    if (!isPlainObject(t)) errors.push(`${path}.transform must be an object`);
    else {
      for (const field of ['offset', 'repeat']) {
        if (t[field] !== undefined &&
            !(Array.isArray(t[field]) && t[field].length === 2 &&
              t[field].every(Number.isFinite))) {
          errors.push(`${path}.transform.${field} must be [x, y] numbers`);
        }
      }
      if (t.rotation !== undefined && !Number.isFinite(t.rotation)) {
        errors.push(`${path}.transform.rotation must be a number (radians)`);
      }
    }
  }
  if (!normalizeTextureRef(input)) {
    errors.push(`${path} is not a usable texture descriptor`);
  }
  return errors;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (ArrayBuffer.isView(value)) return `"pixels:${value.length}"`;
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(',')}}`;
}

/** Identity of the GPU texture behind a reference. Transform, strength,
 *  channel and atlas region do not create new GPU textures; sampling state
 *  does (it is baked into the GL texture object). */
export function textureRefKey(input, slot = 'albedo') {
  const ref = normalizeTextureRef(input, slot);
  if (!ref) return null;
  const identity = { source: ref.source };
  if (ref.source === 'procedural') identity.procedural = ref.procedural;
  else if (ref.source === 'embedded') identity.dataUrl = ref.dataUrl;
  else if (ref.source === 'external') identity.uri = ref.uri;
  else if (ref.source === 'atlas') identity.atlas = ref.atlas;
  else if (ref.source === 'array') identity.array = ref.array;
  else if (ref.source === 'pixels') {
    identity.id = ref.id || ref.name || 'pixels';
    identity.width = ref.width;
    identity.height = ref.height;
    // Cheap content fingerprint so edited pixel buffers re-upload.
    let hash = 2166136261;
    for (let i = 0; i < ref.data.length; i += 997) {
      hash ^= ref.data[i];
      hash = Math.imul(hash, 16777619);
    }
    identity.hash = (hash >>> 0).toString(16);
  }
  identity.sampling = {
    colorSpace: ref.colorSpace, filter: ref.filter, magFilter: ref.magFilter,
    wrapS: ref.wrapS, wrapT: ref.wrapT,
    generateMipmaps: ref.generateMipmaps, flipY: ref.flipY,
    anisotropy: ref.anisotropy,
  };
  return stableStringify(identity);
}

// ------------------------------------------------------------ image headers
const toBytes = (input, what) => {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new Error(`${what} expects bytes (Uint8Array or ArrayBuffer)`);
};

export function sniffImageFormat(input) {
  const bytes = toBytes(input, 'sniffImageFormat');
  if (bytes.length >= 8 &&
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
        .every((b, i) => bytes[i] === b)) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
      bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'webp';
  return null;
}

/** Header-only inspection for PNG/JPEG/WebP (dimensions + format facts).
 *  Full pixel decoding is the browser layer below; invalid or unsupported
 *  assets fail here with a specific reason instead of breaking rendering. */
export function inspectImageHeader(input) {
  const bytes = toBytes(input, 'inspectImageHeader');
  const format = sniffImageFormat(bytes);
  if (!format) {
    throw new Error('Unsupported image: expected PNG, JPEG or WebP data');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === 'png') {
    if (bytes.length < 29) throw new Error('PNG: truncated IHDR chunk');
    const type = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (type !== 'IHDR') throw new Error('PNG: first chunk must be IHDR');
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (!width || !height) throw new Error('PNG: zero width or height');
    return { format, width, height, bitDepth: bytes[24], colorType: bytes[25],
      mimeType: 'image/png' };
  }
  if (format === 'jpeg') {
    const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
      0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    let offset = 2;
    while (offset + 1 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        throw new Error(`JPEG: expected marker at byte ${offset}`);
      }
      let marker = bytes[offset + 1];
      while (marker === 0xff) { offset++; marker = bytes[offset + 1]; }
      if (marker === undefined) throw new Error('JPEG: truncated marker');
      if (marker === 0xd9) break;
      if (marker === 0xda) {
        throw new Error('JPEG: scan data reached before any frame header');
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        offset += 2;
        continue;
      }
      if (offset + 4 > bytes.length) throw new Error('JPEG: truncated segment');
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (length < 2 || offset + 2 + length > bytes.length) {
        throw new Error('JPEG: truncated segment');
      }
      if (sof.has(marker)) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
        const components = bytes[offset + 9];
        if (!width || !height || !components) {
          throw new Error('JPEG: frame header has zero dimensions');
        }
        return { format, width, height, components, mimeType: 'image/jpeg' };
      }
      offset += 2 + length;
    }
    throw new Error('JPEG: no frame header (SOF) found');
  }
  // WebP: VP8 (lossy), VP8L (lossless) or VP8X (extended) chunk.
  if (bytes.length < 21) throw new Error('WebP: truncated chunk header');
  const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (chunk === 'VP8X') {
    if (bytes.length < 30) throw new Error('WebP: truncated VP8X chunk');
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return { format, width, height, variant: 'extended',
      hasAlpha: !!(bytes[20] & 0x10), mimeType: 'image/webp' };
  }
  if (chunk === 'VP8L') {
    if (bytes.length < 25 || bytes[20] !== 0x2f) {
      throw new Error('WebP: invalid VP8L signature');
    }
    const bits = view.getUint32(21, true);
    return { format, width: 1 + (bits & 0x3fff),
      height: 1 + ((bits >> 14) & 0x3fff), variant: 'lossless',
      hasAlpha: !!((bits >> 28) & 1), mimeType: 'image/webp' };
  }
  if (chunk === 'VP8 ') {
    if (bytes.length < 30) throw new Error('WebP: truncated VP8 chunk');
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    if (!width || !height) throw new Error('WebP: zero width or height');
    return { format, width, height, variant: 'lossy', mimeType: 'image/webp' };
  }
  throw new Error(`WebP: unsupported chunk "${chunk}"`);
}

export function bytesToDataUrl(bytesInput, mimeType = 'image/png') {
  const bytes = toBytes(bytesInput, 'bytesToDataUrl');
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const base64 = typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
  return `data:${mimeType};base64,${base64}`;
}

export function dataUrlToBytes(dataUrl) {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUrl || ''));
  if (!match) throw new Error('Invalid data URL');
  const mimeType = match[1] || 'application/octet-stream';
  let bytes;
  if (match[2]) {
    if (typeof atob === 'function') {
      const binary = atob(match[3]);
      bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    } else {
      bytes = new Uint8Array(Buffer.from(match[3], 'base64'));
    }
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(match[3]));
  }
  return { bytes, mimeType };
}

// ------------------------------------------------------- browser decoding
/** Decode real PNG/JPEG/WebP bytes with the browser's native decoder.
 *  Returns { image, width, height, format, mimeType, close() } where image
 *  is an ImageBitmap (preferred) or HTMLImageElement usable in texImage2D. */
export async function decodeImageBlob(blob, opts = {}) {
  if (typeof document === 'undefined') {
    throw new Error('decodeImageBlob requires a browser image decoder');
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const info = inspectImageHeader(bytes); // specific errors for bad assets
  const typed = blob.type === info.mimeType
    ? blob : new Blob([bytes], { type: info.mimeType });
  if (typeof createImageBitmap === 'function' && !opts.forceImageElement) {
    try {
      const bitmap = await createImageBitmap(typed,
        { imageOrientation: 'none', premultiplyAlpha: 'none' });
      return { image: bitmap, width: bitmap.width, height: bitmap.height,
        format: info.format, mimeType: info.mimeType,
        close: () => bitmap.close?.() };
    } catch {
      // Fall through to the Image element path.
    }
  }
  const url = URL.createObjectURL(typed);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error(
        `Browser could not decode ${info.format.toUpperCase()} image`));
      image.src = url;
    });
    return { image, width: image.naturalWidth, height: image.naturalHeight,
      format: info.format, mimeType: info.mimeType,
      close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function decodeImageBytes(bytes, mimeType) {
  const info = inspectImageHeader(bytes);
  return decodeImageBlob(new Blob([bytes],
    { type: mimeType || info.mimeType }));
}

export async function decodeImageSource(ref) {
  const normalized = normalizeTextureRef(ref);
  if (!normalized) throw new Error('Invalid texture reference');
  if (normalized.source === 'embedded') {
    const { bytes, mimeType } = dataUrlToBytes(normalized.dataUrl);
    return decodeImageBytes(bytes, mimeType);
  }
  if (normalized.source === 'external') {
    const response = await fetch(normalized.uri);
    if (!response.ok) {
      throw new Error(`Texture fetch failed: HTTP ${response.status} ${normalized.uri}`);
    }
    return decodeImageBlob(await response.blob());
  }
  if (normalized.source === 'atlas' && normalized.atlas.dataUrl) {
    const { bytes, mimeType } = dataUrlToBytes(normalized.atlas.dataUrl);
    return decodeImageBytes(bytes, mimeType);
  }
  if (normalized.source === 'atlas' && normalized.atlas.uri) {
    const response = await fetch(normalized.atlas.uri);
    if (!response.ok) throw new Error(`Atlas fetch failed: HTTP ${response.status}`);
    return decodeImageBlob(await response.blob());
  }
  throw new Error(`Texture source "${normalized.source}" is not image-decodable`);
}

/**
 * Prepare an uploaded File/Blob as an embedded texture descriptor:
 * validates the real format, decodes it, optionally downscales to
 * maxDimension (resolution reduction for memory budgets) and re-encodes.
 * The original bytes are preserved when no resize is needed.
 */
export async function prepareImageTexture(file, opts = {}) {
  const slot = opts.slot || 'albedo';
  const maxDimension = opts.maxDimension || 2048;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const info = inspectImageHeader(bytes);
  const decoded = await decodeImageBlob(
    new Blob([bytes], { type: info.mimeType }));
  try {
    const scale = Math.min(1, maxDimension /
      Math.max(decoded.width, decoded.height));
    let dataUrl;
    let width = decoded.width, height = decoded.height;
    let format = info.format;
    if (scale < 1) {
      width = Math.max(1, Math.round(decoded.width * scale));
      height = Math.max(1, Math.round(decoded.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(decoded.image, 0, 0, width, height);
      // JPEG has no alpha; keep PNG for data channels and alpha images.
      const keepJpeg = info.format === 'jpeg' &&
        (slot === 'albedo' || slot === 'emissive');
      format = keepJpeg ? 'jpeg' : 'png';
      dataUrl = canvas.toDataURL(keepJpeg ? 'image/jpeg' : 'image/png', 0.92);
    } else {
      dataUrl = bytesToDataUrl(bytes, info.mimeType);
    }
    const name = opts.name || file.name || `texture-${info.format}`;
    return normalizeTextureRef({
      id: opts.id || `tex-${Date.now().toString(36)}-` +
        Math.floor(Math.random() * 1e6).toString(36),
      name,
      source: 'embedded',
      dataUrl,
      width, height, format,
      mimeType: format === 'jpeg' ? 'image/jpeg'
        : format === 'webp' ? 'image/webp' : 'image/png',
      colorSpace: opts.colorSpace,
      licensing: opts.licensing || {
        license: 'User-supplied asset',
        provenance: `Imported in Ascendant Studio from ${name}`,
      },
    }, slot);
  } finally {
    decoded.close();
  }
}

// ------------------------------------------------------------ memory model
export function mipLevelCount(width, height) {
  return 1 + Math.floor(Math.log2(Math.max(1, width, height)));
}

/** Estimated GPU bytes for an RGBA8 / SRGB8_ALPHA8 texture (4 bytes per
 *  texel plus the full mip chain, ~4/3). This is decoded GPU memory —
 *  never the compressed file size. */
export function estimateTextureBytes(width, height, opts = {}) {
  const layers = Math.max(1, opts.layers || 1);
  const bytesPerTexel = opts.bytesPerTexel || 4;
  let total = 0;
  let w = Math.max(1, width), h = Math.max(1, height);
  const levels = opts.mipmaps === false ? 1 : mipLevelCount(w, h);
  for (let level = 0; level < levels; level++) {
    total += w * h * bytesPerTexel * layers;
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  return total;
}

export const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
};

/**
 * Reference-counted texture memory budget with LRU eviction.
 * Entries with refs > 0 are never evicted; eviction disposes through the
 * onEvict callback (the renderer deletes the GL texture there).
 */
export class TextureMemoryManager {
  constructor({ budgetBytes = 128 * 1024 * 1024, onEvict = null } = {}) {
    this.budgetBytes = budgetBytes;
    this.onEvict = onEvict;
    this.entries = new Map();
    this.clock = 0;
    this.evictions = 0;
  }

  register(key, bytes, meta = {}) {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, bytes: 0, refs: 0, lastUsed: ++this.clock, meta };
      this.entries.set(key, entry);
    }
    entry.bytes = Math.max(0, bytes || 0);
    entry.meta = { ...entry.meta, ...meta };
    entry.lastUsed = ++this.clock;
    return entry;
  }

  acquire(key, bytes = 0, meta = {}) {
    const entry = this.register(key, bytes || this.entries.get(key)?.bytes || 0, meta);
    entry.refs++;
    entry.lastUsed = ++this.clock;
    return entry;
  }

  release(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    entry.refs = Math.max(0, entry.refs - 1);
    entry.lastUsed = ++this.clock;
    return true;
  }

  touch(key) {
    const entry = this.entries.get(key);
    if (entry) entry.lastUsed = ++this.clock;
  }

  dispose(key, { force = false } = {}) {
    const entry = this.entries.get(key);
    if (!entry || (entry.refs > 0 && !force)) return false;
    this.entries.delete(key);
    this.evictions++;
    this.onEvict?.(key, entry);
    return true;
  }

  get totalBytes() {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.bytes;
    return total;
  }

  /** Evict least-recently-used unreferenced textures until within budget.
   *  Returns the evicted keys. Referenced textures are kept even when the
   *  budget is exceeded (reported via stats().overBudget). */
  evictToBudget({ protect = new Set() } = {}) {
    const evicted = [];
    if (this.totalBytes <= this.budgetBytes) return evicted;
    const candidates = [...this.entries.values()]
      .filter((entry) => entry.refs === 0 && !protect.has(entry.key))
      .sort((a, b) => a.lastUsed - b.lastUsed);
    for (const entry of candidates) {
      if (this.totalBytes <= this.budgetBytes) break;
      if (this.dispose(entry.key)) evicted.push(entry.key);
    }
    return evicted;
  }

  setBudget(bytes) {
    this.budgetBytes = Math.max(0, bytes || 0);
    return this.evictToBudget();
  }

  clear() {
    for (const key of [...this.entries.keys()]) this.dispose(key, { force: true });
  }

  stats() {
    let referencedBytes = 0, referenced = 0;
    for (const entry of this.entries.values()) {
      if (entry.refs > 0) { referenced++; referencedBytes += entry.bytes; }
    }
    const totalBytes = this.totalBytes;
    return {
      count: this.entries.size,
      referenced,
      totalBytes,
      referencedBytes,
      budgetBytes: this.budgetBytes,
      overBudget: totalBytes > this.budgetBytes,
      utilization: this.budgetBytes > 0 ? totalBytes / this.budgetBytes : 0,
      evictions: this.evictions,
    };
  }
}

// ------------------------------------------------------------- noise fields
// Tileable value noise: the lattice wraps with an integer period, so every
// procedural texture tiles seamlessly under repeat wrapping.
function hashLattice(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^
    Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Cached lattice hash grids: procedural generation samples the same
// wrapped lattice millions of times; precomputing period*period hashes
// per (period, seed) makes generation several times faster.
const latticeCache = new Map();
function latticeHash(x, y, period, seed) {
  if (!Number.isInteger(period) || period < 1 || period > 256) {
    return hashLattice(x, y, seed);
  }
  const key = `${period}|${seed}`;
  let grid = latticeCache.get(key);
  if (!grid) {
    grid = new Float32Array(period * period);
    for (let gy = 0; gy < period; gy++) {
      for (let gx = 0; gx < period; gx++) {
        grid[gy * period + gx] = hashLattice(gx, gy, seed);
      }
    }
    if (latticeCache.size > 96) {
      latticeCache.delete(latticeCache.keys().next().value);
    }
    latticeCache.set(key, grid);
  }
  return grid[y * period + x];
}

export function tileableValueNoise(u, v, period, seed = 1) {
  const x = u * period, y = v * period;
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const smooth = (t) => t * t * (3 - 2 * t);
  const wrap = (n) => ((n % period) + period) % period;
  const a = latticeHash(wrap(xi), wrap(yi), period, seed);
  const b = latticeHash(wrap(xi + 1), wrap(yi), period, seed);
  const c = latticeHash(wrap(xi), wrap(yi + 1), period, seed);
  const d = latticeHash(wrap(xi + 1), wrap(yi + 1), period, seed);
  const sx = smooth(xf), sy = smooth(yf);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

export function tileableFbm(u, v, basePeriod, seed = 1, octaves = 4) {
  let sum = 0, amp = 0.55, total = 0, period = Math.max(1, Math.round(basePeriod));
  for (let octave = 0; octave < octaves; octave++) {
    sum += amp * tileableValueNoise(u, v, period, seed + octave * 101);
    total += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / total;
}

/** Tileable gradient (Perlin-style) noise with wrapped lattice gradients. */
export function tileablePerlin(u, v, period, seed = 1) {
  const gradient = (x, y) => {
    const angle = latticeHash(x, y, period, seed) * Math.PI * 2;
    return [Math.cos(angle), Math.sin(angle)];
  };
  const x = u * period, y = v * period;
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const wrap = (n) => ((n % period) + period) % period;
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const dot = (gx, gy, dx, dy) => gx * dx + gy * dy;
  const g00 = gradient(wrap(xi), wrap(yi));
  const g10 = gradient(wrap(xi + 1), wrap(yi));
  const g01 = gradient(wrap(xi), wrap(yi + 1));
  const g11 = gradient(wrap(xi + 1), wrap(yi + 1));
  const n00 = dot(g00[0], g00[1], xf, yf);
  const n10 = dot(g10[0], g10[1], xf - 1, yf);
  const n01 = dot(g01[0], g01[1], xf, yf - 1);
  const n11 = dot(g11[0], g11[1], xf - 1, yf - 1);
  const sx = fade(xf), sy = fade(yf);
  const value = n00 + (n10 - n00) * sx + (n01 - n00) * sy +
    (n00 - n10 - n01 + n11) * sx * sy;
  return clamp01(value * 0.85 + 0.5);
}

/** Simplex-style noise: skewed triangular lattice, tileable by wrapping the
 *  skewed cell coordinates to an integer period. Approximation of simplex
 *  gradient noise, deterministic per seed. */
export function tileableSimplex(u, v, period, seed = 1) {
  const skew = (u + v) * 0.3660254037844386; // (sqrt(3)-1)/2
  const i = Math.floor(u * period + skew * period);
  const j = Math.floor(v * period + skew * period);
  const unskew = (i + j) * 0.21132486540518713; // (3-sqrt(3))/6
  const x0 = u * period - (i - unskew);
  const y0 = v * period - (j - unskew);
  const [i1, j1] = x0 > y0 ? [1, 0] : [0, 1];
  const corners = [
    [i, j, x0, y0],
    [i + i1, j + j1, x0 - i1 + 0.21132486540518713,
      y0 - j1 + 0.21132486540518713],
    [i + 1, j + 1, x0 - 1 + 0.4226497308103742, y0 - 1 + 0.4226497308103742],
  ];
  let sum = 0;
  for (const [cx, cy, dx, dy] of corners) {
    const t = 0.5 - dx * dx - dy * dy;
    if (t <= 0) continue;
    const angle = latticeHash(
      ((cx % (period * 2)) + period * 2) % (period * 2),
      ((cy % (period * 2)) + period * 2) % (period * 2),
      period * 2, seed) * Math.PI * 2;
    sum += t * t * t * t * (Math.cos(angle) * dx + Math.sin(angle) * dy);
  }
  return clamp01(sum * 1.9 + 0.5);
}

/** Tileable Voronoi: returns [f1, f2, cellHash] with wrapped feature points. */
export function tileableVoronoi(u, v, cells, seed = 1) {
  const x = u * cells, y = v * cells;
  const xi = Math.floor(x), yi = Math.floor(y);
  let f1 = Infinity, f2 = Infinity, cellHash = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = xi + dx, cy = yi + dy;
      const wrappedX = ((cx % cells) + cells) % cells;
      const wrappedY = ((cy % cells) + cells) % cells;
      const px = cx + latticeHash(wrappedX, wrappedY, cells, seed);
      const py = cy + latticeHash(wrappedX, wrappedY, cells, seed + 57);
      const dist = Math.hypot(px - x, py - y);
      if (dist < f1) { f2 = f1; f1 = dist; cellHash = latticeHash(wrappedX, wrappedY, cells, seed + 113); }
      else if (dist < f2) f2 = dist;
    }
  }
  return [f1, f2, cellHash];
}

// ---------------------------------------------------- procedural textures
export const PROCEDURAL_TEXTURE_KINDS = Object.freeze([
  'carved-stone', 'plaza-inlay', 'marble', 'concrete', 'brushed-alloy',
  'weathered-steel', 'panelled-hull', 'carbon-fiber', 'ceramic-glaze',
  'crystal-vein', 'banner-weave', 'leather-hide', 'organic-tissue',
  'skin-surface', 'foliage-cluster', 'terrain-strata', 'roof-tile',
  'energy-circuit', 'holographic-grid', 'biomechanical-shell',
  'geometric-pattern', 'scratch-wear', 'water-surface', 'robotic-armor',
]);

export const PROCEDURAL_TEXTURE_LABELS = Object.freeze({
  'carved-stone': 'Carved stone', 'plaza-inlay': 'Plaza inlay',
  marble: 'Marble', concrete: 'Concrete', 'brushed-alloy': 'Brushed alloy',
  'weathered-steel': 'Weathered steel', 'panelled-hull': 'Panelled hull',
  'carbon-fiber': 'Carbon fiber', 'ceramic-glaze': 'Ceramic glaze',
  'crystal-vein': 'Crystal vein', 'banner-weave': 'Banner weave',
  'leather-hide': 'Leather hide', 'organic-tissue': 'Organic tissue',
  'skin-surface': 'Skin surface', 'foliage-cluster': 'Foliage cluster',
  'terrain-strata': 'Terrain strata', 'roof-tile': 'Roof tile',
  'energy-circuit': 'Energy circuit', 'holographic-grid': 'Holographic grid',
  'biomechanical-shell': 'Biomechanical shell',
  'geometric-pattern': 'Geometric pattern', 'scratch-wear': 'Scratch wear',
  'water-surface': 'Water surface', 'robotic-armor': 'Robotic armor',
});

const seam = (t) => {
  const f = Math.abs(((t % 1) + 1) % 1 - 0.5);
  return Math.min(1, Math.max(0, (f - 0.44) / 0.06));
};
const ridge = (value) => 1 - Math.abs(value * 2 - 1);

/** One pattern sample: height drives normal/height/AO channels, color is a
 *  mostly-neutral multiplier so material baseColor stays authoritative. */
function patternSample(kind, u, v, seed, scale, detail) {
  const period = Math.max(1, Math.round(4 * scale));
  // Lazily evaluated: most patterns need only one or two noise fields, and
  // generation runs at scene load for every unique procedural texture.
  const lazy = {};
  const field = (name, make) => () => lazy[name] ??= make();
  const grainOf = field('grain', () => tileableFbm(u, v, period * 2, seed, 3));
  const fineOf = field('fine', () =>
    tileableValueNoise(u, v, period * 16, seed + 7));
  const perlinOf = field('perlin', () =>
    tileablePerlin(u, v, period * 2, seed + 13));
  let height = 0.5, tint = [1, 1, 1], emissive = [0, 0, 0];
  let roughness = 0.8, metalness = 0, alpha = 1;
  const neutral = (value, warm = 0) => {
    const base = 0.72 + value * 0.42;
    return [base * (1 + warm), base, base * (1 - warm)];
  };
  switch (kind) {
    case 'carved-stone': {
      const joint = Math.max(seam(u * 2 * scale), seam(v * 2 * scale));
      const block = hashLattice(Math.floor(u * 2 * scale) % 8,
        Math.floor(v * 2 * scale) % 8, seed);
      height = grainOf() * 0.7 + block * 0.2 - joint * 0.55;
      tint = neutral(0.35 + grainOf() * 0.55 + block * 0.18 - joint * 0.3, 0.015);
      roughness = 0.82;
      break;
    }
    case 'plaza-inlay': {
      const dx = Math.abs(((u * scale) % 1) - 0.5);
      const dy = Math.abs(((v * scale) % 1) - 0.5);
      const diamond = Math.abs(dx + dy - 0.5);
      const ring = Math.abs(Math.hypot(dx, dy) - 0.34);
      const inlay = Math.max(1 - Math.min(1, diamond * 14),
        1 - Math.min(1, ring * 18));
      const joint = Math.max(seam(u * scale), seam(v * scale));
      height = grainOf() * 0.45 + inlay * 0.35 - joint * 0.4;
      tint = neutral(0.45 + grainOf() * 0.4 - joint * 0.25);
      tint = tint.map((c, i) => c + inlay * [0.22, 0.13, -0.05][i]);
      emissive = [0.05, 0.35, 0.42].map((c) => c * inlay);
      roughness = 0.55 - inlay * 0.25;
      metalness = inlay * 0.65;
      break;
    }
    case 'marble': {
      const vein = Math.pow(ridge(tileableFbm(
        u + perlinOf() * 0.22, v, period, seed + 21, 5)), 7);
      const soft = tileableFbm(u, v, period, seed + 3, 3);
      height = soft * 0.35 - vein * 0.12;
      tint = neutral(0.78 + soft * 0.25 - vein * 0.55, -0.01);
      roughness = 0.32;
      break;
    }
    case 'concrete': {
      const pits = Math.pow(tileableValueNoise(u, v, period * 24, seed + 31), 6);
      height = grainOf() * 0.55 + fineOf() * 0.25 - pits * 0.5;
      tint = neutral(0.5 + grainOf() * 0.42 - pits * 0.3);
      roughness = 0.94;
      break;
    }
    case 'brushed-alloy': {
      const brush = tileableValueNoise(u, v, period * 64, seed + 41);
      const streak = tileableFbm(u, v * 0.08, period * 3, seed + 43, 3);
      height = brush * 0.22 + streak * 0.2;
      tint = neutral(0.62 + brush * 0.3 + streak * 0.18, 0.02);
      roughness = 0.34;
      metalness = 0.92;
      break;
    }
    case 'weathered-steel': {
      const rust = Math.pow(tileableFbm(u, v, period * 2, seed + 51, 5), 2.2);
      const scratch = Math.pow(ridge(tileableValueNoise(
        u, v * 0.05, period * 8, seed + 53)), 18);
      height = grainOf() * 0.4 - rust * 0.3 + scratch * 0.12;
      tint = neutral(0.55 + grainOf() * 0.3);
      tint = tint.map((c, i) => c * (1 - rust * 0.45) +
        rust * [0.34, 0.16, 0.07][i]);
      roughness = 0.48 + rust * 0.45;
      metalness = 0.85 - rust * 0.55;
      break;
    }
    case 'panelled-hull': {
      const joint = Math.max(seam(u * 2 * scale), seam(v * scale));
      const rivetU = Math.abs(((u * 8 * scale) % 1) - 0.5);
      const rivetV = Math.abs(((v * 4 * scale) % 1) - 0.5);
      const rivet = 1 - Math.min(1, Math.hypot(rivetU, rivetV) * 7);
      const wear = tileableFbm(u, v, period * 3, seed + 61, 4);
      height = 0.55 - joint * 0.6 + rivet * 0.35 + wear * 0.12;
      tint = neutral(0.66 + wear * 0.28 - joint * 0.32, -0.01);
      roughness = 0.38 + wear * 0.18;
      metalness = 0.86;
      break;
    }
    case 'carbon-fiber': {
      const cells = Math.max(2, Math.round(8 * scale));
      const cx = Math.floor(u * cells), cy = Math.floor(v * cells);
      const horizontal = (cx + cy) % 2 === 0;
      const fibre = horizontal
        ? Math.sin(v * cells * Math.PI * 4) : Math.sin(u * cells * Math.PI * 4);
      height = 0.5 + fibre * 0.18;
      tint = neutral(0.28 + (fibre * 0.5 + 0.5) * 0.38, -0.02);
      roughness = 0.42;
      metalness = 0.25;
      break;
    }
    case 'ceramic-glaze': {
      const crackle = Math.pow(ridge(tileableVoronoi(
        u, v, Math.max(3, Math.round(6 * scale)), seed + 71)[0]), 9);
      height = perlinOf() * 0.25 - crackle * 0.18;
      tint = neutral(0.82 + perlinOf() * 0.22 - crackle * 0.28, -0.015);
      roughness = 0.22;
      break;
    }
    case 'crystal-vein': {
      const [f1, f2, cell] = tileableVoronoi(
        u, v, Math.max(3, Math.round(5 * scale)), seed + 81);
      const vein = Math.pow(ridge(tileableFbm(u, v, period * 2, seed + 83, 4)), 5);
      const edge = 1 - Math.min(1, (f2 - f1) * 5);
      height = cell * 0.55 + vein * 0.3 - edge * 0.25;
      tint = neutral(0.55 + cell * 0.5 + vein * 0.25, -0.05);
      emissive = [0.05, 0.5, 0.62].map((c) => c * vein);
      roughness = 0.18;
      metalness = 0.08;
      break;
    }
    case 'banner-weave': {
      const warp = Math.sin(u * Math.PI * 2 * 32 * scale);
      const weft = Math.sin(v * Math.PI * 2 * 32 * scale);
      const emblem = 1 - Math.min(1,
        Math.abs(Math.hypot(u - 0.5, v - 0.5) - 0.24) * 16);
      height = 0.5 + (warp + weft) * 0.09 + emblem * 0.12;
      tint = neutral(0.72 + (warp * weft) * 0.16);
      tint = tint.map((c, i) => c + emblem * [0.25, 0.16, -0.08][i]);
      roughness = 0.88;
      break;
    }
    case 'leather-hide': {
      const [f1, , cell] = tileableVoronoi(
        u, v, Math.max(4, Math.round(9 * scale)), seed + 91);
      const pore = Math.pow(fineOf(), 5);
      height = cell * 0.35 + (1 - Math.min(1, f1 * 2)) * 0.25 - pore * 0.3;
      tint = neutral(0.52 + cell * 0.35 + grainOf() * 0.2 - pore * 0.2, 0.05);
      roughness = 0.72;
      break;
    }
    case 'organic-tissue': {
      const cells = tileableVoronoi(u, v, Math.max(3, Math.round(6 * scale)), seed + 101);
      const membrane = 1 - Math.min(1, (cells[1] - cells[0]) * 4);
      const pulse = tileableFbm(u, v, period * 2, seed + 103, 4);
      height = cells[2] * 0.4 + pulse * 0.35 - membrane * 0.2;
      tint = neutral(0.62 + pulse * 0.3, 0.09);
      emissive = [0.45, 0.08, 0.12].map((c) => c * membrane * 0.7);
      roughness = 0.46;
      break;
    }
    case 'skin-surface': {
      const pores = Math.pow(tileableValueNoise(u, v, period * 32, seed + 111), 7);
      const lines = Math.pow(ridge(tileableFbm(u, v, period * 4, seed + 113, 4)), 6);
      height = perlinOf() * 0.3 - pores * 0.25 - lines * 0.12;
      tint = neutral(0.8 + perlinOf() * 0.2 - pores * 0.12, 0.045);
      roughness = 0.58;
      break;
    }
    case 'foliage-cluster': {
      const cluster = tileableFbm(u, v, period * 3, seed + 121, 5);
      const leaf = tileableVoronoi(u, v, Math.max(5, Math.round(11 * scale)), seed + 123);
      height = cluster * 0.65 + leaf[2] * 0.3;
      tint = neutral(0.42 + cluster * 0.62 + leaf[2] * 0.2, -0.07);
      roughness = 0.9;
      break;
    }
    case 'terrain-strata': {
      const strata = 0.5 + 0.5 * Math.sin(
        (v * 7 * scale + grainOf() * 1.8) * Math.PI * 2);
      const rockNoise = tileableFbm(u, v, period * 3, seed + 131, 5);
      height = rockNoise * 0.75 + strata * 0.25;
      tint = neutral(0.48 + rockNoise * 0.45 + strata * 0.14, 0.025);
      roughness = 0.95;
      break;
    }
    case 'roof-tile': {
      const rows = Math.max(2, Math.round(5 * scale));
      const row = Math.floor(v * rows);
      const offset = (row % 2) * 0.5;
      const tileU = ((u * rows + offset) % 1);
      const tileV = (v * rows) % 1;
      const curve = Math.sin(tileU * Math.PI);
      const lip = Math.min(1, Math.max(0, (tileV - 0.82) / 0.18));
      height = curve * 0.55 + lip * 0.3 + grainOf() * 0.12;
      tint = neutral(0.55 + curve * 0.38 - lip * 0.18, 0.04);
      roughness = 0.58;
      break;
    }
    case 'energy-circuit': {
      const gridX = seam(u * 4 * scale), gridY = seam(v * 4 * scale);
      const node = 1 - Math.min(1, Math.hypot(
        Math.abs(((u * 4 * scale) % 1) - 0.5),
        Math.abs(((v * 4 * scale) % 1) - 0.5)) * 6);
      const trace = Math.max(gridX, gridY) *
        (0.45 + 0.55 * hashLattice(Math.floor(u * 4 * scale) % 8,
          Math.floor(v * 4 * scale) % 8, seed));
      const glow = Math.max(trace, node);
      height = 0.35 + glow * 0.4;
      tint = neutral(0.42 + grainOf() * 0.25 + glow * 0.2, -0.04);
      emissive = [0.08, 0.72, 0.88].map((c) => c * glow);
      roughness = 0.3;
      metalness = 0.55;
      break;
    }
    case 'holographic-grid': {
      const grid = Math.max(seam(u * 8 * scale), seam(v * 8 * scale));
      const scan = 0.5 + 0.5 * Math.sin(v * Math.PI * 2 * 48 * scale);
      height = grid * 0.3;
      tint = neutral(0.55 + grid * 0.45, -0.06);
      emissive = [0.1, 0.65, 0.85].map((c) => c * (grid * 0.8 + scan * 0.15));
      alpha = 0.35 + grid * 0.65;
      roughness = 0.16;
      break;
    }
    case 'biomechanical-shell': {
      const cells = tileableVoronoi(u, v, Math.max(3, Math.round(5 * scale)), seed + 141);
      const plate = cells[2];
      const channel = 1 - Math.min(1, (cells[1] - cells[0]) * 4.5);
      const fibre = tileableFbm(u, v * 0.25, period * 3, seed + 143, 4);
      height = plate * 0.45 + fibre * 0.25 - channel * 0.35;
      tint = neutral(0.58 + plate * 0.38 + fibre * 0.16, 0.02);
      emissive = [0.5, 0.12, 0.08].map((c) => c * channel * 0.65);
      roughness = 0.42;
      metalness = 0.48;
      break;
    }
    case 'geometric-pattern': {
      const cells = Math.max(2, Math.round(4 * scale));
      const cx = ((u * cells) % 1) - 0.5, cy = ((v * cells) % 1) - 0.5;
      const diamond = Math.abs(cx) + Math.abs(cy);
      const ring = Math.abs(Math.hypot(cx, cy) - 0.3);
      const motif = Math.max(1 - Math.min(1, Math.abs(diamond - 0.32) * 12),
        1 - Math.min(1, ring * 16));
      height = motif * 0.55 + grainOf() * 0.15;
      tint = neutral(0.58 + motif * 0.42, 0.015);
      roughness = 0.5;
      metalness = motif * 0.4;
      break;
    }
    case 'scratch-wear': {
      const scratches = Math.max(
        Math.pow(ridge(tileableValueNoise(u, v * 0.04, period * 10, seed + 151)), 22),
        Math.pow(ridge(tileableValueNoise(u * 0.04, v, period * 10, seed + 153)), 22));
      const scuff = tileableFbm(u, v, period * 3, seed + 155, 4);
      height = scuff * 0.3 - scratches * 0.35;
      tint = neutral(0.66 + scuff * 0.28 + scratches * 0.3);
      roughness = 0.52 - scratches * 0.25;
      metalness = 0.65;
      break;
    }
    case 'water-surface': {
      const waves = tileableFbm(u, v, period * 3, seed + 161, 4) * 0.6 +
        tileableSimplex(u, v, period * 5, seed + 163) * 0.4;
      const crest = Math.pow(ridge(waves), 4);
      height = waves;
      tint = neutral(0.62 + waves * 0.4 + crest * 0.25, -0.07);
      emissive = [0.02, 0.18, 0.28].map((c) => c * crest);
      alpha = 0.72 + crest * 0.28;
      roughness = 0.12;
      break;
    }
    case 'robotic-armor': {
      const joint = Math.max(seam(u * 2 * scale), seam(v * 2 * scale));
      const vent = seam(v * 12 * scale) *
        (Math.abs(((u * 2 * scale) % 1) - 0.5) < 0.28 ? 1 : 0);
      const wear = tileableFbm(u, v, period * 3, seed + 171, 4);
      height = 0.62 - joint * 0.55 - vent * 0.35 + wear * 0.1;
      tint = neutral(0.68 + wear * 0.26 - joint * 0.3 - vent * 0.2, -0.01);
      emissive = [0.05, 0.45, 0.6].map((c) => c * vent * 0.8);
      roughness = 0.36 + wear * 0.16;
      metalness = 0.82;
      break;
    }
    default:
      height = grainOf();
      tint = neutral(0.5 + height * 0.5);
  }
  const detailMix = clampRange(detail, 0, 3, 1);
  height = 0.5 + (height - 0.5) * detailMix;
  return { height, tint, emissive, roughness, metalness, alpha };
}

/**
 * Generate one procedural texture channel as RGBA8 pixels.
 * Deterministic for a given descriptor; tiles seamlessly.
 * Returns { width, height, data: Uint8ClampedArray, kind, channel, seed }.
 */
export function generateProceduralTexture(input = {}) {
  const kind = PROCEDURAL_TEXTURE_KINDS.includes(input.kind)
    ? input.kind : 'carved-stone';
  const channel = TEXTURE_SLOTS.includes(input.channel) ? input.channel : 'albedo';
  const seed = Number.isFinite(input.seed) ? Math.round(input.seed) : 1;
  const width = Math.round(clampRange(input.width, 16, 2048, 256));
  const height = Math.round(clampRange(input.height, 16, 2048, 256));
  const scale = clampRange(input.scale, 0.1, 32, 1);
  const contrast = clampRange(input.contrast, 0, 3, 1);
  const detail = clampRange(input.detail, 0, 3, 1);
  const heights = new Float32Array(width * height);
  const samples = new Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sample = patternSample(kind, x / width, y / height, seed, scale, detail);
      samples[y * width + x] = sample;
      heights[y * width + x] = sample.height;
    }
  }
  const data = new Uint8ClampedArray(width * height * 4);
  const byte = (value) => Math.round(clamp01(value) * 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const sample = samples[i];
      const o = i * 4;
      if (channel === 'normal') {
        const left = heights[y * width + ((x - 1 + width) % width)];
        const right = heights[y * width + ((x + 1) % width)];
        const up = heights[((y - 1 + height) % height) * width + x];
        const down = heights[((y + 1) % height) * width + x];
        const strength = 2.4 * contrast;
        let nx = (left - right) * strength;
        let ny = (down - up) * strength;
        let nz = 1;
        const length = Math.hypot(nx, ny, nz) || 1;
        nx /= length; ny /= length; nz /= length;
        data[o] = byte(nx * 0.5 + 0.5);
        data[o + 1] = byte(ny * 0.5 + 0.5);
        data[o + 2] = byte(nz * 0.5 + 0.5);
        data[o + 3] = 255;
      } else if (channel === 'albedo') {
        const adjusted = sample.tint.map((c) =>
          0.5 + (c - 0.5) * contrast);
        data[o] = byte(adjusted[0]);
        data[o + 1] = byte(adjusted[1]);
        data[o + 2] = byte(adjusted[2]);
        data[o + 3] = byte(sample.alpha);
      } else if (channel === 'emissive') {
        data[o] = byte(sample.emissive[0] * contrast);
        data[o + 1] = byte(sample.emissive[1] * contrast);
        data[o + 2] = byte(sample.emissive[2] * contrast);
        data[o + 3] = 255;
      } else if (channel === 'roughness') {
        const value = byte(sample.roughness * contrast);
        data[o] = data[o + 1] = data[o + 2] = value;
        data[o + 3] = 255;
      } else if (channel === 'metalness') {
        const value = byte(sample.metalness * contrast);
        data[o] = data[o + 1] = data[o + 2] = value;
        data[o + 3] = 255;
      } else if (channel === 'ao') {
        const value = byte(0.45 + sample.height * 0.55);
        data[o] = data[o + 1] = data[o + 2] = value;
        data[o + 3] = 255;
      } else if (channel === 'opacity') {
        const value = byte(sample.alpha);
        data[o] = data[o + 1] = data[o + 2] = value;
        data[o + 3] = value;
      } else { // height
        const value = byte(sample.height);
        data[o] = data[o + 1] = data[o + 2] = value;
        data[o + 3] = 255;
      }
    }
  }
  return { width, height, data, kind, channel, seed };
}

export function proceduralTextureRef(kind, channel = 'albedo', opts = {}) {
  return normalizeTextureRef({
    source: 'procedural',
    name: opts.name || `${kind}-${channel}`,
    procedural: { kind, channel, seed: opts.seed ?? 1,
      width: opts.width ?? 256, height: opts.height ?? 256,
      scale: opts.scale ?? 1, contrast: opts.contrast ?? 1,
      detail: opts.detail ?? 1 },
    colorSpace: opts.colorSpace,
    filter: opts.filter,
    wrapS: opts.wrapS, wrapT: opts.wrapT,
    transform: opts.transform,
    strength: opts.strength,
    anisotropy: opts.anisotropy,
  }, channel);
}

// ------------------------------------------------------------------- atlas
const nextPowerOfTwo = (value) => 2 ** Math.ceil(Math.log2(Math.max(1, value)));

/**
 * Shelf-pack rectangles into an atlas. Items: [{ id, width, height }].
 * Returns { width, height, placements: Map(id -> {x,y,width,height,region}) }.
 * Throws when an item cannot fit — never silently drops a tile.
 */
export function packTextureAtlas(items, opts = {}) {
  const padding = Math.max(0, Math.round(opts.padding ?? 4));
  const maxWidth = opts.maxWidth || 2048;
  const maxHeight = opts.maxHeight || 2048;
  const sorted = [...items].sort((a, b) => b.height - a.height);
  const placements = new Map();
  let x = padding, y = padding, shelfHeight = 0, usedWidth = 0;
  for (const item of sorted) {
    const w = Math.round(item.width), h = Math.round(item.height);
    if (w + padding * 2 > maxWidth || h + padding * 2 > maxHeight) {
      throw new Error(`Atlas tile "${item.id}" (${w}x${h}) exceeds atlas bounds`);
    }
    if (x + w + padding > maxWidth) {
      x = padding;
      y += shelfHeight + padding;
      shelfHeight = 0;
    }
    if (y + h + padding > maxHeight) {
      throw new Error(`Atlas is full: tile "${item.id}" does not fit in ${maxWidth}x${maxHeight}`);
    }
    placements.set(item.id, { id: item.id, x, y, width: w, height: h });
    x += w + padding;
    shelfHeight = Math.max(shelfHeight, h);
    usedWidth = Math.max(usedWidth, x);
  }
  let width = Math.max(16, usedWidth);
  let height = Math.max(16, y + shelfHeight + padding);
  if (opts.powerOfTwo !== false) {
    width = nextPowerOfTwo(width);
    height = nextPowerOfTwo(height);
  }
  for (const placement of placements.values()) {
    placement.region = {
      id: placement.id,
      x: placement.x, y: placement.y,
      width: placement.width, height: placement.height,
      u0: placement.x / width,
      // Pixel rows run top-down; UV v runs bottom-up after flipY upload.
      v0: 1 - (placement.y + placement.height) / height,
      u1: (placement.x + placement.width) / width,
      v1: 1 - placement.y / height,
    };
  }
  return { width, height, padding, placements };
}

/** Compose RGBA tile pixels into one atlas image, extruding edge pixels
 *  into the padding so mip filtering does not bleed between tiles. */
export function composeTextureAtlas(tiles, opts = {}) {
  const packed = packTextureAtlas(tiles, opts);
  const data = new Uint8ClampedArray(packed.width * packed.height * 4);
  for (const tile of tiles) {
    const placement = packed.placements.get(tile.id);
    const padding = packed.padding;
    for (let y = -padding; y < tile.height + padding; y++) {
      const sourceY = Math.min(tile.height - 1, Math.max(0, y));
      for (let x = -padding; x < tile.width + padding; x++) {
        const sourceX = Math.min(tile.width - 1, Math.max(0, x));
        const source = (sourceY * tile.width + sourceX) * 4;
        const targetX = placement.x + x, targetY = placement.y + y;
        if (targetX < 0 || targetY < 0 ||
            targetX >= packed.width || targetY >= packed.height) continue;
        const target = (targetY * packed.width + targetX) * 4;
        data[target] = tile.data[source];
        data[target + 1] = tile.data[source + 1];
        data[target + 2] = tile.data[source + 2];
        data[target + 3] = tile.data[source + 3];
      }
    }
  }
  return { ...packed, data };
}

export function createProceduralAtlas(tiles, opts = {}) {
  const generated = tiles.map((tile) => ({
    id: tile.id,
    ...generateProceduralTexture(tile),
  }));
  return composeTextureAtlas(generated, opts);
}

/** Serializable atlas reference for one tile of a procedural atlas. */
export function proceduralAtlasRef(tileId, tiles, opts = {}) {
  const packed = packTextureAtlas(tiles.map((tile) => ({
    id: tile.id, width: tile.width ?? 256, height: tile.height ?? 256,
  })), opts);
  const placement = packed.placements.get(tileId);
  if (!placement) throw new Error(`Unknown atlas tile "${tileId}"`);
  return normalizeTextureRef({
    source: 'atlas',
    name: opts.name || `atlas-${tileId}`,
    atlas: {
      id: opts.id || 'procedural-atlas',
      width: packed.width, height: packed.height, padding: packed.padding,
      tiles,
    },
    region: placement.region,
    colorSpace: opts.colorSpace,
    transform: opts.transform,
    strength: opts.strength,
    wrapS: 'clamp', wrapT: 'clamp',
  }, opts.slot || 'albedo');
}

/** Serializable texture-array reference (procedural layers, same size). */
export function proceduralArrayRef(layerId, layers, opts = {}) {
  const index = layers.findIndex((layer) => layer.id === layerId);
  if (index < 0) throw new Error(`Unknown texture-array layer "${layerId}"`);
  return normalizeTextureRef({
    source: 'array',
    name: opts.name || `array-${layerId}`,
    array: {
      id: opts.id || 'procedural-array',
      width: opts.width ?? 256, height: opts.height ?? 256, layers,
    },
    layer: index,
    colorSpace: opts.colorSpace,
    transform: opts.transform,
    strength: opts.strength,
  }, opts.slot || 'albedo');
}

// -------------------------------------------------------------- PNG export
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
const crc32 = (bytes) => {
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
};
const adler32 = (bytes) => {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
};

/** Encode RGBA8 pixels as a valid PNG (stored DEFLATE blocks — larger than
 *  a filtered/compressed encode, but dependency-free and exact). */
export function encodePNG({ width, height, data }) {
  if (!width || !height || !data || data.length < width * height * 4) {
    throw new Error('encodePNG requires width, height and RGBA data');
  }
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0; // filter: none
    raw.set(data.subarray(y * width * 4, (y + 1) * width * 4),
      y * (1 + width * 4) + 1);
  }
  // zlib stream: header + stored blocks + Adler-32.
  const blocks = [];
  for (let offset = 0; offset < raw.length; offset += 65535) {
    const slice = raw.subarray(offset, Math.min(raw.length, offset + 65535));
    const header = new Uint8Array(5);
    header[0] = offset + slice.length >= raw.length ? 1 : 0;
    header[1] = slice.length & 0xff;
    header[2] = (slice.length >> 8) & 0xff;
    const complement = 0xffff ^ slice.length;
    header[3] = complement & 0xff;
    header[4] = (complement >> 8) & 0xff;
    blocks.push(header, slice);
  }
  const zlib = new Uint8Array(2 + blocks.reduce((n, b) => n + b.length, 0) + 4);
  zlib[0] = 0x78; zlib[1] = 0x01;
  let cursor = 2;
  for (const block of blocks) { zlib.set(block, cursor); cursor += block.length; }
  new DataView(zlib.buffer).setUint32(cursor, adler32(raw), false);

  const chunk = (type, payload) => {
    const out = new Uint8Array(12 + payload.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, payload.length, false);
    out.set([...type].map((c) => c.charCodeAt(0)), 4);
    out.set(payload, 8);
    view.setUint32(8 + payload.length, crc32(out.subarray(4, 8 + payload.length)), false);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature, chunk('IHDR', ihdr), chunk('IDAT', zlib),
    chunk('IEND', new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  cursor = 0;
  for (const part of parts) { png.set(part, cursor); cursor += part.length; }
  return png;
}

export function proceduralTexturePngDataUrl(input = {}) {
  return bytesToDataUrl(encodePNG(generateProceduralTexture(input)), 'image/png');
}

// Re-exported for callers that build deterministic fixtures.
export { createRng, fbm2d, valueNoise2d };
