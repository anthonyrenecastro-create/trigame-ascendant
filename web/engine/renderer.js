// WebGL2 accelerated renderer — raw WebGL2, zero dependencies.
// Why not Three.js: a clean clone must run offline with no CDN and no
// install step, and the engine's cel model / instancing / culling rules
// are ours to control and test. WebGPU is a possible future optional
// backend behind this same interface; it is not required today.
//
// Pipeline (v0.3 Waves 1-2): texel-snapped directional shadow map ->
// procedural sky -> cel pass into a multisampled offscreen target
// (layered procedural surfaces, hemisphere + fill + point lighting,
// analytic environment reflection, height fog, screen-space outlines,
// instancing, frustum culling) -> MSAA resolve -> two-scale bloom ->
// filmic composite with split-tone grade, restrained chromatic
// aberration, grain and vignette. The Python CPU renderer remains the
// reference backend; it does not reproduce this GPU pipeline.

import {
  mMultiply, mOrtho, mLookAt, mInvert, frustumFromViewProj,
  sphereInFrustum, normalize,
} from './math.js';
import {
  TEXTURE_SLOTS, normalizeTextureRef, textureRefKey,
  generateProceduralTexture, createProceduralAtlas, decodeImageSource,
  estimateTextureBytes, TextureMemoryManager, formatBytes,
} from './textures.js';
import { computeTangents, ensureGeometryUvs } from './geometry.js';
import { materialIsTransparent } from './scene.js';

// ---------------------------------------------------------------------------
// Pure helpers (headlessly testable; the GLSL below mirrors these formulas)
// ---------------------------------------------------------------------------

export const SURFACE_STYLE_IDS = Object.freeze({
  plain: 0, stone: 1, metal: 2, crystal: 3, terrain: 4, foliage: 5, energy: 6,
});
export const surfaceStyleId = (style) => SURFACE_STYLE_IDS[style] ?? 0;

/** Soft-edged quantized diffuse, matching celDiffuse() in the shader. */
export function celDiffuse(ndl, bands) {
  const wrapped = Math.min(1, Math.max(0, (ndl + 0.28) / 1.28));
  if (!(bands > 0.5)) return wrapped;
  if (wrapped >= 0.999) return 1;
  const scaled = wrapped * bands;
  const band = Math.floor(scaled);
  const frac = scaled - band;
  const edge = Math.min(1, Math.max(0, (frac - 0.78) / 0.22));
  const smooth = edge * edge * (3 - 2 * edge);
  return Math.min(1, Math.max(0, (band + smooth) / bands));
}

/** Smooth finite-radius point-light falloff, matching the shader. */
export function pointLightAttenuation(distance, radius, intensity = 1) {
  if (!(radius > 0) || distance >= radius) return 0;
  const ratio = Math.max(0, distance) / radius;
  const window = 1 - ratio * ratio;
  return intensity * window * window / (1 + distance * distance * 0.08);
}

/** Screen-space outline width: constant in pixels near the camera,
 *  tapering with distance so distant silhouettes do not shimmer. */
export function outlinePixelsForDistance(basePixels, distance) {
  const taper = Math.min(1.1, Math.max(0.5, 16 / (16 + Math.max(0, distance) * 0.16)));
  return basePixels * taper;
}

/** Soft-knee bloom weight, matching the bright-pass shader. */
export function bloomSoftWeight(luma, threshold = 0.72, knee = 0.28) {
  const x = Math.min(1, Math.max(0, (luma - threshold + knee) / (2 * knee)));
  return x * x * (3 - 2 * x);
}

/** Directional shadow camera with texel snapping. Snapping the focus in
 *  light space stops shadow edges crawling as the camera moves. */
export function shadowCamera(lightDir, focus = [0, 2, 0], extent = 26,
  shadowSize = 1024) {
  const dir = normalize(lightDir);
  const upHint = Math.abs(dir[1]) > 0.94 ? [1, 0, 0] : [0, 1, 0];
  // Light view basis: z points from the scene toward the light.
  const z = dir;
  let x = [
    upHint[1] * z[2] - upHint[2] * z[1],
    upHint[2] * z[0] - upHint[0] * z[2],
    upHint[0] * z[1] - upHint[1] * z[0],
  ];
  x = normalize(x);
  const y = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ];
  const texelWorld = (extent * 2) / Math.max(1, shadowSize);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const snapped = [
    Math.round(dot(x, focus) / texelWorld) * texelWorld,
    Math.round(dot(y, focus) / texelWorld) * texelWorld,
    dot(z, focus),
  ];
  const center = [0, 1, 2].map((i) =>
    x[i] * snapped[0] + y[i] * snapped[1] + z[i] * snapped[2]);
  const eye = center.map((v, i) => v + dir[i] * 48);
  const lightVP = mMultiply(
    mOrtho(-extent, extent, -extent, extent, 4, 96),
    mLookAt(eye, center, upHint));
  return { lightVP, center, eye, extent, texelWorld, basis: { x, y, z } };
}

// ---------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------

const NOISE_GLSL = `
float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float valueNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(cell), hash21(cell + vec2(1.0, 0.0)), u.x),
    mix(hash21(cell + vec2(0.0, 1.0)), hash21(cell + vec2(1.0, 1.0)), u.x),
    u.y);
}
float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.55;
  for (int i = 0; i < 4; i++) {
    sum += amp * valueNoise(p);
    p = p * 2.03 + vec2(17.3, 9.1);
    amp *= 0.5;
  }
  return sum;
}
`;

const SKY_GLSL = `
vec3 skyGradient(vec3 dir, vec3 lightDir, vec3 zenith, vec3 horizon,
    vec3 fogColor) {
  float h = clamp(dir.y, -1.0, 1.0);
  float t = pow(clamp(h * 0.5 + 0.5, 0.0, 1.0), 1.65);
  vec3 color = mix(horizon, zenith, t);
  float sunAmount = max(dot(dir, lightDir), 0.0);
  color += vec3(1.0, 0.62, 0.30) * pow(sunAmount, 10.0) * 0.38;
  color += vec3(1.0, 0.78, 0.48) * pow(sunAmount, 90.0) * 0.85;
  float horizonBand = exp(-abs(h) * 7.5);
  color = mix(color, fogColor, horizonBand * 0.55);
  return color;
}
`;

const CEL_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUv;
layout(location=7) in vec4 aTangent;
#ifdef INSTANCED
layout(location=3) in mat4 aInstance;
#endif

#ifdef SKINNED
layout(location=8) in vec4 aJoints;
layout(location=9) in vec4 aWeights;
uniform mat4 uJointMatrices[64];
mat4 skinMatrix() {
  return aWeights.x * uJointMatrices[int(aJoints.x + 0.5)] +
    aWeights.y * uJointMatrices[int(aJoints.y + 0.5)] +
    aWeights.z * uJointMatrices[int(aJoints.z + 0.5)] +
    aWeights.w * uJointMatrices[int(aJoints.w + 0.5)];
}
#endif
uniform mat4 uModel, uView, uProj;
out vec3 vWorld, vNormal;
out vec2 vUv;
out vec4 vTangent;
void main() {
#ifdef INSTANCED
  mat4 model = aInstance;
#else
  mat4 model = uModel;
#endif
  vec3 localPos = aPos;
  vec3 localNormal = aNormal;
  vec3 localTangent = aTangent.xyz;
#ifdef SKINNED
  mat4 skin = skinMatrix();
  localPos = (skin * vec4(aPos, 1.0)).xyz;
  localNormal = mat3(skin) * aNormal;
  localTangent = mat3(skin) * aTangent.xyz;
#endif
  vec4 world = model * vec4(localPos, 1.0);
  vWorld = world.xyz;
  // Inverse-transpose normal transform (correct under non-uniform scale):
  // divide by scale in local space, then apply the pure rotation.
  vec3 modelScale = vec3(length(model[0].xyz), length(model[1].xyz),
    length(model[2].xyz));
  mat3 modelRotation = mat3(model[0].xyz / modelScale.x,
    model[1].xyz / modelScale.y, model[2].xyz / modelScale.z);
  vNormal = normalize(modelRotation * (localNormal / modelScale));
  vTangent = vec4(normalize(modelRotation * localTangent), aTangent.w);
  vUv = aUv;
  gl_Position = uProj * uView * world;
}`;

const CEL_FRAG = `#version 300 es
precision highp float;
in vec3 vWorld, vNormal;
in vec2 vUv;
in vec4 vTangent;
uniform vec3 uBaseColor, uSecondaryColor, uRimColor, uEmissiveColor;
uniform vec3 uLightDir, uCameraPos, uFogColor, uSkyColor, uGroundColor;
uniform vec3 uSkyZenith, uSkyHorizon, uFillColor, uFillDir;
uniform vec3 uPointPos[2];
uniform vec3 uPointColor[2];
uniform vec2 uPointParams[2]; // radius, intensity
uniform mat4 uLightVP;
uniform float uAmbient, uBands, uSpecStrength, uSpecPower, uRimStrength;
uniform float uEmissiveStrength, uEmissivePulse, uCheckerStrength, uCheckerScale;
uniform float uOpacity, uTime, uFogDensity, uShadowsEnabled;
uniform float uDetailStrength, uDetailScale, uRoughness, uMetalness;
uniform float uReflectionStrength, uFresnelStrength, uEmissivePattern;
uniform float uShadowRadius, uShadowTexelWorld;
uniform int uSurfaceStyle;
uniform sampler2D uShadowMap;
// Wave 2 texture channels. uMapEnabled[i] is 0 when the slot is empty
// (a 1x1 placeholder is bound, so sampling is always safe).
uniform sampler2D uAlbedoMap, uNormalMap, uRoughnessMap, uMetalnessMap;
uniform sampler2D uAoMap, uEmissiveMap, uOpacityMap, uHeightMap;
uniform highp sampler2DArray uAlbedoArray;
uniform float uMapEnabled[8];
uniform float uMapStrength[8];
uniform vec4 uMapTransform[8]; // offset.xy, repeat.zw
uniform vec2 uMapRotation[8];  // cos, sin
uniform vec4 uMapRegion[8];    // atlas u0, v0, u1, v1
uniform float uMapAtlas[8];
uniform vec4 uUvTransform;
uniform vec2 uUvRotation;
uniform float uAlphaMode; // 0 opaque, 1 transparent, 2 mask
uniform float uAlphaCutoff;
uniform vec3 uShadowColor;
uniform float uShadowStrength;
uniform float uHeightScale;
uniform float uParallaxSteps;
uniform float uAlbedoArrayLayer; // -1 = use uAlbedoMap
out vec4 outColor;
${NOISE_GLSL}
${SKY_GLSL}

float celDiffuse(float ndl) {
  float wrapped = clamp((ndl + 0.28) / 1.28, 0.0, 1.0);
  if (uBands <= 0.5) return wrapped;
  if (wrapped >= 0.999) return 1.0;
  float scaled = wrapped * uBands;
  float band = floor(scaled);
  float edge = smoothstep(0.78, 1.0, fract(scaled));
  return clamp((band + edge) / uBands, 0.0, 1.0);
}

float shadowFactor(vec3 world, vec3 normal, float ndl) {
  if (uShadowsEnabled < 0.5) return 1.0;
  // Normal offset scaled by shadow texel size: removes acne without the
  // peter-panning a large constant depth bias causes.
  vec3 offsetWorld = world + normal * uShadowTexelWorld * 1.6;
  vec4 shadowCoord = uLightVP * vec4(offsetWorld, 1.0);
  vec3 proj = shadowCoord.xyz / shadowCoord.w;
  proj = proj * 0.5 + 0.5;
  if (proj.z > 1.0 || proj.x < 0.0 || proj.x > 1.0 ||
      proj.y < 0.0 || proj.y > 1.0) return 1.0;
  float bias = max(0.00045, 0.0022 * (1.0 - clamp(ndl, 0.0, 1.0)));
  float texel = 1.0 / float(textureSize(uShadowMap, 0).x);
  // 12-tap Poisson PCF: softer, more stable edges than a 3x3 box.
  vec2 taps[12];
  taps[0] = vec2(-0.94, -0.40); taps[1] = vec2(0.94, 0.40);
  taps[2] = vec2(-0.09, -0.99); taps[3] = vec2(0.09, 0.99);
  taps[4] = vec2(-0.69, 0.72);  taps[5] = vec2(0.69, -0.72);
  taps[6] = vec2(-0.42, 0.11);  taps[7] = vec2(0.42, -0.11);
  taps[8] = vec2(0.23, -0.62);  taps[9] = vec2(-0.23, 0.62);
  taps[10] = vec2(0.78, 0.08);  taps[11] = vec2(-0.78, -0.08);
  float lit = 0.0;
  for (int i = 0; i < 12; i++) {
    float depth = texture(uShadowMap,
      proj.xy + taps[i] * texel * uShadowRadius).r;
    lit += (proj.z - bias <= depth) ? 1.0 : 0.0;
  }
  return lit / 12.0;
}

// Dominant-plane surface coordinates: stable procedural detail on walls,
// floors and roofs without depending on per-geometry UV seams.
vec2 surfaceCoords(vec3 world, vec3 normal, out vec3 tangent, out vec3 bitangent) {
  vec3 a = abs(normal);
  if (a.x >= a.y && a.x >= a.z) {
    tangent = vec3(0.0, 0.0, 1.0); bitangent = vec3(0.0, 1.0, 0.0);
    return world.zy;
  }
  if (a.y >= a.z) {
    tangent = vec3(1.0, 0.0, 0.0); bitangent = vec3(0.0, 0.0, 1.0);
    return world.xz;
  }
  tangent = vec3(1.0, 0.0, 0.0); bitangent = vec3(0.0, 1.0, 0.0);
  return world.xy;
}

float seamLine(vec2 p) {
  vec2 g = abs(fract(p) - 0.5);
  return smoothstep(0.455, 0.5, max(g.x, g.y));
}

float detailHeight(vec2 p) {
  if (uSurfaceStyle == 1) {          // stone: grain + carved seams
    return fbm(p * 1.6) * 0.65 - seamLine(p) * 0.55;
  } else if (uSurfaceStyle == 2) {   // metal: brushed lines + panel seams
    return valueNoise(vec2(p.x * 22.0, p.y * 0.8)) * 0.22 -
      seamLine(p * vec2(0.7, 1.4)) * 0.4;
  } else if (uSurfaceStyle == 3) {   // crystal: faceted cells
    vec2 cell = floor(p * 1.7);
    return hash21(cell) * 0.8 + fbm(p * 2.4) * 0.25;
  } else if (uSurfaceStyle == 4) {   // terrain
    return fbm(p * 1.15) * 0.9;
  } else if (uSurfaceStyle == 5) {   // foliage clusters
    return fbm(p * 2.6) * 0.9;
  } else if (uSurfaceStyle == 6) {   // energy channels
    return seamLine(p * vec2(1.0, 0.55)) * 0.5;
  }
  return fbm(p * 1.8) * 0.35;
}

vec2 applyUvTransform(vec2 uv, vec4 transform, vec2 rotation) {
  vec2 p = (uv - 0.5) * transform.zw;
  p = vec2(p.x * rotation.x - p.y * rotation.y,
           p.x * rotation.y + p.y * rotation.x);
  return p + 0.5 + transform.xy;
}
vec2 mapUv(int index, vec2 baseUv) {
  vec2 uv = applyUvTransform(baseUv, uMapTransform[index],
    uMapRotation[index]);
  if (uMapAtlas[index] > 0.5) {
    vec4 region = uMapRegion[index];
    uv = region.xy + fract(uv) * (region.zw - region.xy);
  }
  return uv;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V0 = normalize(uCameraPos - vWorld);
  // Tangent frame for normal mapping / parallax. Back faces of
  // double-sided materials flip the geometric normal.
  if (!gl_FrontFacing) N = -N;
  vec3 T = normalize(vTangent.xyz - N * dot(N, vTangent.xyz));
  vec3 B = normalize(cross(N, T)) * vTangent.w;
  vec2 baseUv = applyUvTransform(vUv, uUvTransform, uUvRotation);
  // Parallax occlusion mapping (optional quality enhancement): march the
  // height field along the tangent-space view ray, then offset every
  // channel sample. Steps = 0 disables it entirely.
  if (uMapEnabled[7] > 0.5 && uParallaxSteps > 0.5 && uHeightScale > 0.0) {
    vec3 viewTangent = normalize(vec3(dot(V0, T), dot(V0, B), dot(V0, N)));
    float steps = uParallaxSteps;
    float layerDepth = 1.0 / steps;
    vec2 deltaUv = viewTangent.xy / max(viewTangent.z, 0.12) *
      uHeightScale / steps;
    vec2 currentUv = baseUv;
    float currentDepth = 0.0;
    float height = texture(uHeightMap, mapUv(7, currentUv)).r;
    for (int i = 0; i < 24; i++) {
      if (float(i) >= steps || currentDepth >= height) break;
      currentUv -= deltaUv;
      height = texture(uHeightMap, mapUv(7, currentUv)).r;
      currentDepth += layerDepth;
    }
    vec2 previousUv = currentUv + deltaUv;
    float afterDepth = height - currentDepth;
    float beforeDepth = texture(uHeightMap, mapUv(7, previousUv)).r -
      (currentDepth - layerDepth);
    float weight = afterDepth / max(afterDepth - beforeDepth, 0.0001);
    baseUv = mix(currentUv, previousUv, clamp(weight, 0.0, 1.0));
  }
  vec4 albedoTex = uAlbedoArrayLayer >= 0.0
    ? texture(uAlbedoArray, vec3(mapUv(0, baseUv), uAlbedoArrayLayer))
    : texture(uAlbedoMap, mapUv(0, baseUv));
  // Disabled channels skip their texture fetch entirely (uniform branch).
  vec4 normalTex = uMapEnabled[1] > 0.5
    ? texture(uNormalMap, mapUv(1, baseUv)) : vec4(0.5, 0.5, 1.0, 1.0);
  float roughnessTex = uMapEnabled[2] > 0.5
    ? texture(uRoughnessMap, mapUv(2, baseUv)).r : 1.0;
  float metalnessTex = uMapEnabled[3] > 0.5
    ? texture(uMetalnessMap, mapUv(3, baseUv)).r : 0.0;
  float aoTex = uMapEnabled[4] > 0.5
    ? texture(uAoMap, mapUv(4, baseUv)).r : 1.0;
  vec3 emissiveTex = uMapEnabled[5] > 0.5
    ? texture(uEmissiveMap, mapUv(5, baseUv)).rgb : vec3(0.0);
  float opacityTex = uMapEnabled[6] > 0.5
    ? texture(uOpacityMap, mapUv(6, baseUv)).r : 1.0;
  float roughness = clamp(mix(uRoughness,
    uRoughness * roughnessTex * 1.35,
    uMapEnabled[2] * uMapStrength[2]), 0.03, 1.0);
  float metalness = clamp(mix(uMetalness,
    metalnessTex,
    uMapEnabled[3] * uMapStrength[3]), 0.0, 1.0);
  float ao = mix(1.0, aoTex, uMapEnabled[4] * uMapStrength[4]);
  float textureAlpha = mix(1.0, albedoTex.a,
    uMapEnabled[0] * uMapStrength[0]) *
    mix(1.0, opacityTex, uMapEnabled[6] * uMapStrength[6]);
  if (uAlphaMode > 1.5 && textureAlpha * uOpacity < uAlphaCutoff) discard;
  vec3 L = normalize(uLightDir);
  vec3 V = normalize(uCameraPos - vWorld);
  vec3 tangent, bitangent;
  vec2 surf = surfaceCoords(vWorld, N, tangent, bitangent) * uDetailScale;
  float grain = fbm(surf * 1.55);
  float fine = valueNoise(surf * 7.0);
  float seam = seamLine(surf);
  float detail = uDetailStrength;

  // --- Layered procedural albedo ---
  vec3 albedo = uBaseColor;
  float patternGlow = 0.0;
  if (uSurfaceStyle == 1) { // carved stone
    albedo = mix(uSecondaryColor, uBaseColor, 0.25 + grain * 0.85);
    albedo *= 1.0 - seam * 0.38 * detail;
    albedo *= 0.92 + fine * 0.16 * detail;
    float inlay = seamLine(surf * 0.5 + 0.25);
    patternGlow = inlay * 0.25;
  } else if (uSurfaceStyle == 2) { // brushed / panelled metal
    float brushed = valueNoise(vec2(surf.x * 26.0, surf.y * 0.75));
    albedo = mix(uSecondaryColor, uBaseColor, 0.35 + brushed * 0.55);
    albedo *= 1.0 - seamLine(surf * vec2(0.7, 1.4)) * 0.30 * detail;
    albedo *= 0.94 + grain * 0.12 * detail;
  } else if (uSurfaceStyle == 3) { // crystal facets + internal veins
    vec2 cell = floor(surf * 1.7);
    float facet = hash21(cell);
    float vein = pow(1.0 - abs(fbm(surf * 2.2) * 2.0 - 1.0), 5.0);
    albedo = mix(uSecondaryColor, uBaseColor, 0.30 + facet * 0.75);
    albedo += uEmissiveColor * vein * 0.35 * detail;
    patternGlow = vein;
  } else if (uSurfaceStyle == 4) { // terrain strata + slope tint
    float strata = 0.5 + 0.5 * sin(vWorld.y * 2.1 + grain * 5.0);
    float slope = 1.0 - clamp(N.y, 0.0, 1.0);
    albedo = mix(uBaseColor, uSecondaryColor,
      clamp(slope * 1.15 + strata * 0.22 * detail, 0.0, 1.0));
    albedo *= 0.88 + grain * 0.28 * detail + fine * 0.08 * detail;
  } else if (uSurfaceStyle == 5) { // foliage clusters
    float cluster = fbm(surf * 2.7);
    albedo = mix(uSecondaryColor, uBaseColor,
      smoothstep(0.25, 0.85, cluster));
    albedo *= 0.82 + fine * 0.38 * detail;
  } else if (uSurfaceStyle == 6) { // flowing energy channels
    float flow = 0.5 + 0.5 * sin(vWorld.y * 2.4 - uTime * 2.2 +
      grain * 6.28318);
    float channels = seamLine(surf * vec2(1.0, 0.55));
    albedo = mix(uSecondaryColor, uBaseColor, 0.35 + flow * 0.65);
    patternGlow = max(flow * 0.65, channels);
  } else {
    albedo *= 1.0 + (grain - 0.5) * 0.18 * detail;
  }
  albedo = mix(uBaseColor, albedo, clamp(detail + 0.25, 0.0, 1.0));

  // Legacy checker/stripe markings (kept for authored materials).
  if (uCheckerStrength > 0.001) {
    vec2 cell = floor(baseUv * uCheckerScale);
    float checker = mod(cell.x + cell.y, 2.0);
    float stripe = smoothstep(0.46, 0.5,
      abs(fract(baseUv.y * uCheckerScale * 0.5) - 0.5));
    float pattern = mix(checker, stripe, 0.35);
    albedo *= 1.0 + (pattern - 0.5) * uCheckerStrength;
  }

  // Image albedo multiplies the authored/procedural albedo (the glTF
  // baseColorFactor x baseColorTexture convention), so textured materials
  // keep the cel palette while gaining real surface detail.
  if (uMapEnabled[0] > 0.5) {
    albedo *= mix(vec3(1.0), albedoTex.rgb * 1.12, uMapStrength[0]);
  }

  // Tangent-space normal map, blended with the Wave 1 procedural bump.
  if (uMapEnabled[1] > 0.5) {
    vec3 tangentNormal = normalTex.rgb * 2.0 - 1.0;
    tangentNormal.xy *= uMapStrength[1];
    N = normalize(T * tangentNormal.x + B * tangentNormal.y +
      N * max(tangentNormal.z, 0.05));
  }

  // --- Procedural normal detail (finite differences over detailHeight) ---
  if (detail > 0.01 && uSurfaceStyle != 0) {
    float eps = 0.035;
    float h0 = detailHeight(surf);
    float hx = detailHeight(surf + vec2(eps, 0.0));
    float hy = detailHeight(surf + vec2(0.0, eps));
    float bump = detail * (uSurfaceStyle == 3 ? 0.55 : 0.32) *
      (uMapEnabled[1] > 0.5 ? 0.45 : 1.0);
    N = normalize(N - (tangent * (hx - h0) + bitangent * (hy - h0)) *
      bump / eps * 0.035);
  }

  float ndl = dot(N, L);
  float diffuse = celDiffuse(ndl);
  float shadow = shadowFactor(vWorld, N, ndl);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 5.0);
  float rimBand = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  // Hemisphere ambient: sky above, ground bounce below.
  vec3 hemisphere = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5);
  vec3 lit = albedo * hemisphere * uAmbient * 1.75 * ao;

  // Key light with gradient shadow tint (shadow is cool, never black).
  vec3 keyLight = albedo * diffuse * 1.28 * shadow;
  vec3 shadowed = albedo * uShadowColor * (0.24 + 0.34 * diffuse) * ao;
  float shadowMix = mix(1.0, shadow, uShadowStrength);
  lit += mix(shadowed, keyLight, shadowMix);

  // Cool fill from the opposite side keeps shadow faces modelled.
  float fill = celDiffuse(dot(N, normalize(uFillDir)));
  lit += albedo * uFillColor * fill * 0.30 * ao;

  // Point lights (energy core, braziers): finite-radius cel falloff.
  for (int i = 0; i < 2; i++) {
    vec3 toLight = uPointPos[i] - vWorld;
    float dist = length(toLight);
    float radius = uPointParams[i].x;
    if (radius > 0.0 && dist < radius) {
      vec3 pl = toLight / max(dist, 0.001);
      float ratio = dist / radius;
      float window = 1.0 - ratio * ratio;
      float attenuation = uPointParams[i].y * window * window /
        (1.0 + dist * dist * 0.08);
      float pointDiffuse = celDiffuse(dot(N, pl));
      lit += albedo * uPointColor[i] * pointDiffuse * attenuation;
      vec3 ph = normalize(pl + V);
      float pointSpec = pow(max(dot(N, ph), 0.0),
        mix(90.0, 10.0, roughness));
      lit += uPointColor[i] * pointSpec * attenuation * 0.35 *
        (0.35 + 0.65 * metalness);
    }
  }

  // Stylized specular: GGX-shaped lobe with a cel edge, metal-tinted.
  vec3 H = normalize(L + V);
  float ndh = max(dot(N, H), 0.0);
  float alpha = max(0.08, roughness * roughness);
  float denom = ndh * ndh * (alpha * alpha - 1.0) + 1.0;
  float ggx = alpha * alpha / max(3.14159 * denom * denom, 0.001);
  float spec = smoothstep(0.18, 0.55, ggx * 0.22) * uSpecStrength * shadow;
  spec *= mix(0.45, 1.0, 1.0 - roughness) *
    clamp(uSpecPower / 48.0, 0.65, 1.35);
  vec3 specColor = mix(vec3(1.0, 0.96, 0.88), albedo * 1.6, metalness);
  lit += spec * specColor * (0.35 + 0.65 * diffuse);

  // Analytic environment reflection from the procedural sky gradient.
  vec3 reflectDir = reflect(-V, N);
  reflectDir.y = abs(reflectDir.y) * 0.85 + 0.08;
  vec3 env = skyGradient(normalize(reflectDir), L, uSkyZenith, uSkyHorizon,
    uFogColor);
  env = mix(env, uSkyHorizon, roughness * 0.55);
  float envWeight = uReflectionStrength *
    (0.16 + 0.84 * fresnel * uFresnelStrength + metalness * 0.30);
  lit += env * envWeight * mix(vec3(1.0), albedo * 1.8, metalness * 0.7);

  // Rim light, banded to sit inside the cel look.
  float rim = smoothstep(0.35, 0.95, rimBand);
  lit += uRimColor * rim * uRimStrength * (0.30 + 0.70 * diffuse);

  // Animated emission: pulse plus surface-pattern flow.
  float pulse = uEmissivePulse > 0.0
    ? 0.72 + 0.28 * sin(uTime * uEmissivePulse * 6.28318) : 1.0;
  float patterned = mix(1.0, 0.35 + patternGlow * 1.25, uEmissivePattern);
  lit += uEmissiveColor * uEmissiveStrength * pulse * patterned;
  if (uMapEnabled[5] > 0.5) {
    lit += emissiveTex * uMapStrength[5] *
      (0.35 + uEmissiveStrength) * pulse *
      mix(1.0, 0.45 + patternGlow, uEmissivePattern * 0.6);
  }

  // Height fog with sun inscattering.
  float dist = length(uCameraPos - vWorld);
  float heightFactor = exp(-max(vWorld.y, 0.0) * 0.055);
  float fogAmount = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist *
    (0.45 + 0.85 * heightFactor));
  vec3 viewDir = (vWorld - uCameraPos) / max(dist, 0.001);
  float sunScatter = pow(max(dot(viewDir, L), 0.0), 6.0);
  vec3 fogColor = mix(uFogColor, vec3(0.98, 0.62, 0.34), sunScatter * 0.35);
  lit = mix(lit, fogColor, clamp(fogAmount, 0.0, 1.0));

  float alphaOut = uOpacity * textureAlpha;
  if (uSurfaceStyle == 6 && uOpacity < 1.0) {
    alphaOut *= 0.30 + 0.70 * rimBand;
  }
  outColor = vec4(lit, alphaOut);
}`;

const OUTLINE_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
#ifdef INSTANCED
layout(location=3) in mat4 aInstance;
#endif

#ifdef SKINNED
layout(location=8) in vec4 aJoints;
layout(location=9) in vec4 aWeights;
uniform mat4 uJointMatrices[64];
mat4 skinMatrix() {
  return aWeights.x * uJointMatrices[int(aJoints.x + 0.5)] +
    aWeights.y * uJointMatrices[int(aJoints.y + 0.5)] +
    aWeights.z * uJointMatrices[int(aJoints.z + 0.5)] +
    aWeights.w * uJointMatrices[int(aJoints.w + 0.5)];
}
#endif
uniform mat4 uModel, uView, uProj;
uniform float uWidthPixels, uViewportHeight;
out vec3 vViewNormal;
out float vDistance;
void main() {
#ifdef INSTANCED
  mat4 model = aInstance;
#else
  mat4 model = uModel;
#endif
  vec3 localPos = aPos;
  vec3 localNormal = aNormal;
#ifdef SKINNED
  mat4 skin = skinMatrix();
  localPos = (skin * vec4(aPos, 1.0)).xyz;
  localNormal = mat3(skin) * aNormal;
#endif
  vec4 world = model * vec4(localPos, 1.0);
  vec4 viewPos = uView * world;
  vec3 modelScale = vec3(length(model[0].xyz), length(model[1].xyz),
    length(model[2].xyz));
  mat3 modelRotation = mat3(model[0].xyz / modelScale.x,
    model[1].xyz / modelScale.y, model[2].xyz / modelScale.z);
  vec3 worldNormal = normalize(modelRotation * (localNormal / modelScale));
  vec3 viewNormal = normalize(mat3(uView) * worldNormal);
  vViewNormal = viewNormal;
  vDistance = max(0.0, -viewPos.z);
  vec4 clip = uProj * viewPos;
  // Screen-space inverted hull: offset along the projected normal by a
  // near-constant pixel width (tapering with distance), so outlines stay
  // smooth and even instead of scaling with object size.
  vec2 dir = viewNormal.xy;
  float len = length(dir);
  dir = len > 0.001 ? dir / len : vec2(0.0);
  float taper = clamp(16.0 / (16.0 + vDistance * 0.16), 0.5, 1.1);
  clip.xy += dir * (uWidthPixels * taper * 2.0 / uViewportHeight) * clip.w;
  gl_Position = clip;
}`;
const OUTLINE_FRAG = `#version 300 es
precision highp float;
in vec3 vViewNormal;
in float vDistance;
uniform vec3 uColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
out vec4 outColor;
void main() {
  // Ink is deep violet-black with a whisper of sky on upward faces, and it
  // fogs with the scene instead of staying graphic-black at distance.
  vec3 ink = uColor * (0.82 + 0.30 * clamp(vViewNormal.y, 0.0, 1.0));
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDistance * vDistance);
  outColor = vec4(mix(ink, uFogColor, clamp(fog, 0.0, 1.0)), 1.0);
}`;

const DEPTH_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
#ifdef INSTANCED
layout(location=3) in mat4 aInstance;
#endif

#ifdef SKINNED
layout(location=8) in vec4 aJoints;
layout(location=9) in vec4 aWeights;
uniform mat4 uJointMatrices[64];
mat4 skinMatrix() {
  return aWeights.x * uJointMatrices[int(aJoints.x + 0.5)] +
    aWeights.y * uJointMatrices[int(aJoints.y + 0.5)] +
    aWeights.z * uJointMatrices[int(aJoints.z + 0.5)] +
    aWeights.w * uJointMatrices[int(aJoints.w + 0.5)];
}
#endif
uniform mat4 uModel, uLightVP;
void main() {
#ifdef INSTANCED
  mat4 model = aInstance;
#else
  mat4 model = uModel;
#endif
  vec3 localPos = aPos;
#ifdef SKINNED
  localPos = (skinMatrix() * vec4(aPos, 1.0)).xyz;
#endif
  gl_Position = uLightVP * model * vec4(localPos, 1.0);
}`;
const DEPTH_FRAG = `#version 300 es
precision highp float;
void main() {}`;

const SKY_VERT = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vNdc;
void main() { vNdc = aPos; gl_Position = vec4(aPos, 1.0, 1.0); }`;
const SKY_FRAG = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform mat4 uInvViewProj;
uniform vec3 uLightDir, uSkyZenith, uSkyHorizon, uFogColor;
uniform float uTime;
out vec4 outColor;
${NOISE_GLSL}
${SKY_GLSL}
void main() {
  vec4 farPoint = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec4 nearPoint = uInvViewProj * vec4(vNdc, -1.0, 1.0);
  vec3 dir = normalize(farPoint.xyz / farPoint.w - nearPoint.xyz / nearPoint.w);
  vec3 L = normalize(uLightDir);
  vec3 color = skyGradient(dir, L, uSkyZenith, uSkyHorizon, uFogColor);

  // Sun disc with a soft corona.
  float sunDot = max(dot(dir, L), 0.0);
  color += vec3(1.0, 0.72, 0.42) * smoothstep(0.9993, 0.9997, sunDot) * 2.4;
  color += vec3(1.0, 0.58, 0.28) * pow(sunDot, 350.0) * 0.9;

  // A pale companion moon opposite the sun.
  vec3 moonDir = normalize(vec3(-L.x * 0.8, 0.62, -L.z * 0.8 - 0.35));
  float moonDot = dot(dir, moonDir);
  float moon = smoothstep(0.99955, 0.99975, moonDot);
  float moonShade = 0.65 + 0.35 * clamp(dot(normalize(dir - moonDir * moonDot),
    vec3(0.6, 0.2, 0.4)), -1.0, 1.0);
  color += vec3(0.78, 0.84, 1.0) * moon * moonShade * 0.85;
  color += vec3(0.45, 0.52, 0.85) * pow(max(moonDot, 0.0), 600.0) * 0.35;

  // Stars, nebula wash and aurora ribbons above the horizon.
  float skyMask = smoothstep(0.02, 0.35, dir.y);
  vec2 starUv = dir.xz / max(0.18, dir.y + 0.35);
  vec2 starCell = floor(starUv * 42.0);
  float starHash = hash21(starCell);
  vec2 starPos = fract(starUv * 42.0) - 0.5;
  float star = smoothstep(0.16, 0.0, length(starPos)) *
    step(0.992, starHash);
  float twinkle = 0.75 + 0.25 * sin(uTime * 2.0 + starHash * 40.0);
  color += vec3(0.85, 0.90, 1.0) * star * twinkle * skyMask * 0.8;

  vec2 nebulaUv = vec2(atan(dir.z, dir.x) * 1.6, dir.y * 3.2);
  float nebula = fbm(nebulaUv + vec2(uTime * 0.004, 0.0));
  color += mix(vec3(0.10, 0.04, 0.22), vec3(0.02, 0.16, 0.20),
    fbm(nebulaUv * 1.7 + 4.0)) * smoothstep(0.45, 0.95, nebula) *
    skyMask * 0.55;

  float azimuth = atan(dir.z, dir.x);
  float auroraBand = exp(-pow((dir.y - 0.34 -
    0.10 * sin(azimuth * 3.0 + uTime * 0.05)) * 5.5, 2.0));
  float auroraRays = 0.55 + 0.45 * valueNoise(
    vec2(azimuth * 18.0, uTime * 0.08));
  color += mix(vec3(0.05, 0.55, 0.38), vec3(0.35, 0.16, 0.65),
    clamp(dir.y * 1.6, 0.0, 1.0)) * auroraBand * auroraRays * skyMask * 0.28;

  outColor = vec4(color, 1.0);
}`;

const POINTS_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in float aSize;
layout(location=2) in float aAlpha;
uniform mat4 uView, uProj;
uniform float uPixelScale, uTime;
out float vAlpha;
out float vSeed;
void main() {
  vec4 mv = uView * vec4(aPos, 1.0);
  gl_PointSize = clamp(aSize * uPixelScale / max(1.0, -mv.z), 1.0, 46.0);
  vAlpha = aAlpha;
  vSeed = fract(sin(dot(aPos.xz, vec2(12.9898, 78.233))) * 43758.5453);
  gl_Position = uProj * mv;
}`;
const POINTS_FRAG = `#version 300 es
precision highp float;
in float vAlpha;
in float vSeed;
uniform vec3 uColor;
uniform float uTime;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r = length(d) * 2.0;
  float core = smoothstep(0.55, 0.0, r);
  float halo = smoothstep(1.0, 0.0, r) * 0.35;
  float twinkle = 0.78 + 0.22 * sin(uTime * 3.0 + vSeed * 40.0);
  vec3 color = mix(uColor, vec3(1.0, 0.92, 0.78), core * 0.55);
  float alpha = (core + halo) * vAlpha * twinkle;
  outColor = vec4(color * alpha, alpha);
}`;

const POST_VERT = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;
const POST_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene, uBloom, uBloomWide;
uniform int uMode; // 0 bright, 1 blur, 2 composite, 3 shadow debug
uniform vec2 uTexel, uDirection;
uniform float uBloomStrength, uExposure, uTime, uGrainStrength;
uniform float uBloomThreshold, uSaturation, uContrast;
out vec4 outColor;
vec3 filmic(vec3 x) {
  // ACES approximation.
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  if (uMode == 0) {
    vec3 c = texture(uScene, vUv).rgb;
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float knee = 0.28;
    float x = clamp((luma - uBloomThreshold + knee) / (2.0 * knee), 0.0, 1.0);
    float w = x * x * (3.0 - 2.0 * x);
    outColor = vec4(c * w, 1.0);
  } else if (uMode == 1) {
    vec3 sum = texture(uScene, vUv).rgb * 0.227;
    vec2 off1 = uDirection * uTexel * 1.3846;
    vec2 off2 = uDirection * uTexel * 3.2308;
    sum += (texture(uScene, vUv + off1).rgb + texture(uScene, vUv - off1).rgb) * 0.316;
    sum += (texture(uScene, vUv + off2).rgb + texture(uScene, vUv - off2).rgb) * 0.070;
    outColor = vec4(sum, 1.0);
  } else if (uMode == 3) {
    float d = texture(uBloom, vUv).r;
    outColor = vec4(vec3(d), 1.0);
  } else {
    // Restrained chromatic aberration toward the frame edges.
    vec2 centered = vUv - 0.5;
    float radial = dot(centered, centered);
    vec2 aberration = centered * radial * 0.012;
    vec3 c;
    c.r = texture(uScene, vUv + aberration).r;
    c.g = texture(uScene, vUv).g;
    c.b = texture(uScene, vUv - aberration).b;
    // Two-scale bloom: tight glow + wide halation.
    c += texture(uBloom, vUv).rgb * uBloomStrength;
    c += texture(uBloomWide, vUv).rgb * uBloomStrength * 0.55 *
      vec3(1.0, 0.88, 0.78);
    c = filmic(c * uExposure);
    // Lift/gamma/gain style grade with split toning.
    c = pow(max(c, 0.0), vec3(0.96));
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(luma), c, uSaturation);
    c = (c - 0.5) * uContrast + 0.5;
    c += vec3(0.016, 0.006, -0.012) * luma * luma;
    c += vec3(-0.008, 0.0, 0.018) * (1.0 - luma) * (1.0 - luma);
    float vig = smoothstep(1.28, 0.42, length(centered) * 1.65);
    c *= mix(0.68, 1.0, vig);
    // Fine grain + dither: kills banding in sky/fog gradients.
    float grain = hash12(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 17.0);
    c += (grain - 0.5) * uGrainStrength;
    c += (hash12(vUv * 2713.0) - 0.5) / 255.0;
    outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
  }
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(shader));
  }
  return shader;
}
function program(gl, vert, frag, defines = '') {
  const p = gl.createProgram();
  const inject = (src) => src.replace('#version 300 es', '#version 300 es\n' + defines);
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, inject(vert)));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, inject(frag)));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
  }
  const uniforms = {};
  const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(p, i);
    uniforms[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { program: p, uniforms };
}

/** Read-only shader source for the Studio shader viewer. */
export const CEL_FRAGMENT_SOURCE = CEL_FRAG;
export const CEL_VERTEX_SOURCE = CEL_VERT;
export const SKY_FRAGMENT_SOURCE = SKY_FRAG;
export const POST_FRAGMENT_SOURCE = POST_FRAG;

export class Renderer {
  constructor(canvas, opts = {}) {
    // Scene anti-aliasing happens in the multisampled offscreen target;
    // the default framebuffer only receives a fullscreen composite.
    const gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.canvas = canvas;
    this.contextLost = false;
    this.contextRestores = 0;
    this.maxTextureDimension = opts.maxTextureDimension || 2048;
    // Procedural/atlas/array generation is CPU work; prepare it
    // asynchronously (placeholder shown meanwhile) unless disabled.
    this.asyncTextures = opts.asyncTextures !== false;
    this.textureCache = new Map();
    this.activeTextureKeys = new Set();
    this.textureManager = new TextureMemoryManager({
      budgetBytes: opts.textureBudgetBytes || 128 * 1024 * 1024,
      onEvict: (key) => {
        const entry = this.textureCache.get(key);
        // Only owned GPU textures are deleted; placeholders are shared.
        if (entry?.texture && entry.owned) {
          this.gl.deleteTexture(entry.texture);
        }
        this.textureCache.delete(key);
      },
    });
    this.geometryCache = new Map();
    this.materialIds = new WeakMap();
    this.nextMaterialId = 1;
    this.width = 0; this.height = 0;
    this.shadowSize = 0;
    this.msaa = null;
    this.initGlResources();
    // Context-loss recovery: preventDefault allows restore; on restore all
    // programs/targets/caches are rebuilt and textures re-upload lazily
    // from their descriptors on the next frame.
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.contextLost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this.contextRestores++;
      this.geometryCache.clear();
      this.textureCache.clear();
      this.textureManager.clear();
      this.activeTextureKeys.clear();
      this.shadowSize = 0;
      this.shadowFbo = null;
      this.shadowTexture = null;
      this.msaa = null;
      const { width, height } = this;
      this.width = 0; this.height = 0;
      this.initGlResources();
      if (width && height) this.resize(width, height);
    });
  }

  initGlResources() {
    const gl = this.gl;
    this.floatTarget = !!gl.getExtension('EXT_color_buffer_float');
    this.anisotropyExt = gl.getExtension('EXT_texture_filter_anisotropic');
    this.maxAnisotropy = this.anisotropyExt
      ? gl.getParameter(this.anisotropyExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)
      : 1;
    this.maxSamples = gl.getParameter(gl.MAX_SAMPLES) || 0;
    this.cel = program(gl, CEL_VERT, CEL_FRAG);
    this.celInst = program(gl, CEL_VERT, CEL_FRAG, '#define INSTANCED');
    this.outline = program(gl, OUTLINE_VERT, OUTLINE_FRAG);
    this.outlineInst = program(gl, OUTLINE_VERT, OUTLINE_FRAG, '#define INSTANCED');
    this.depth = program(gl, DEPTH_VERT, DEPTH_FRAG);
    this.depthInst = program(gl, DEPTH_VERT, DEPTH_FRAG, '#define INSTANCED');
    // Wave 3 GPU vertex skinning variants (glTF skins + procedural
    // skinned characters): JOINTS/WEIGHTS attributes + joint matrices.
    this.celSkinned = program(gl, CEL_VERT, CEL_FRAG, '#define SKINNED');
    this.outlineSkinned = program(gl, OUTLINE_VERT, OUTLINE_FRAG, '#define SKINNED');
    this.depthSkinned = program(gl, DEPTH_VERT, DEPTH_FRAG, '#define SKINNED');
    this.sky = program(gl, SKY_VERT, SKY_FRAG);
    this.points = program(gl, POINTS_VERT, POINTS_FRAG);
    this.post = program(gl, POST_VERT, POST_FRAG);
    // 1x1 placeholders bound while async textures decode (and for empty
    // slots): white albedo, flat normal, black emissive.
    this.placeholders = {
      white: this.makePlaceholder([255, 255, 255, 255]),
      normal: this.makePlaceholder([128, 128, 255, 255]),
      black: this.makePlaceholder([0, 0, 0, 255]),
      array: this.makePlaceholderArray(),
    };
    // Fullscreen triangle.
    this.postVao = gl.createVertexArray();
    gl.bindVertexArray(this.postVao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // Particle buffers (bounded, updated per frame).
    this.particleVao = gl.createVertexArray();
    this.particleBuffers = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer()];
    gl.bindVertexArray(this.particleVao);
    this.particleBuffers.forEach((b, i) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, i === 0 ? 3 : 1, gl.FLOAT, false, 0, 0);
    });
    gl.bindVertexArray(null);
  }

  makePlaceholder(rgba) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA,
      gl.UNSIGNED_BYTE, new Uint8Array(rgba));
    return texture;
  }

  makePlaceholderArray() {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA,
      gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    return texture;
  }

  // -------------------------------------------------------- texture cache
  glFilter(name) {
    const gl = this.gl;
    return {
      nearest: gl.NEAREST, linear: gl.LINEAR,
      'nearest-mipmap-nearest': gl.NEAREST_MIPMAP_NEAREST,
      'linear-mipmap-nearest': gl.LINEAR_MIPMAP_NEAREST,
      'nearest-mipmap-linear': gl.NEAREST_MIPMAP_LINEAR,
      'linear-mipmap-linear': gl.LINEAR_MIPMAP_LINEAR,
    }[name] ?? gl.LINEAR_MIPMAP_LINEAR;
  }

  glWrap(name) {
    const gl = this.gl;
    return {
      repeat: gl.REPEAT, 'mirrored-repeat': gl.MIRRORED_REPEAT,
      clamp: gl.CLAMP_TO_EDGE,
    }[name] ?? gl.REPEAT;
  }

  applySampling(target, ref) {
    const gl = this.gl;
    const mipmapped = ref.generateMipmaps && ref.filter.includes('mipmap');
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER,
      mipmapped ? this.glFilter(ref.filter)
        : this.glFilter(ref.magFilter));
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER,
      this.glFilter(ref.magFilter));
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, this.glWrap(ref.wrapS));
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, this.glWrap(ref.wrapT));
    if (this.anisotropyExt) {
      gl.texParameterf(target,
        this.anisotropyExt.TEXTURE_MAX_ANISOTROPY_EXT,
        Math.min(ref.anisotropy || 1, this.maxAnisotropy));
    }
    return mipmapped;
  }

  /** Upload pixels/image into a cache entry. Resolution reduction:
   *  sources larger than maxTextureDimension are downscaled through a
   *  canvas before upload (quality-dependent loading). */
  uploadTexture(entry, source, width, height) {
    const gl = this.gl;
    const ref = entry.ref;
    let uploadSource = source;
    let uploadWidth = width, uploadHeight = height;
    const maxDim = this.maxTextureDimension;
    if (Math.max(width, height) > maxDim &&
        typeof document !== 'undefined' && source?.width !== undefined) {
      const scale = maxDim / Math.max(width, height);
      uploadWidth = Math.max(1, Math.round(width * scale));
      uploadHeight = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = uploadWidth;
      canvas.height = uploadHeight;
      canvas.getContext('2d').drawImage(source, 0, 0, uploadWidth, uploadHeight);
      uploadSource = canvas;
    }
    const texture = gl.createTexture();
    const isArray = ref.source === 'array';
    const target = isArray ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
    gl.bindTexture(target, texture);
    // UNPACK_FLIP_Y_WEBGL with texImage3D is INVALID_OPERATION in WebGL2;
    // array layers upload unflipped (procedural rows are symmetric-safe).
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, isArray ? false : ref.flipY);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const internalFormat = ref.colorSpace === 'srgb' ? gl.SRGB8_ALPHA8 : gl.RGBA8;
    if (isArray) {
      const layers = entry.layerPixels;
      gl.texImage3D(target, 0, internalFormat, uploadWidth, uploadHeight,
        layers.length, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      layers.forEach((pixels, layer) => {
        gl.texSubImage3D(target, 0, 0, 0, layer, uploadWidth, uploadHeight, 1,
          gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      });
    } else if (uploadSource instanceof Uint8ClampedArray ||
        uploadSource instanceof Uint8Array) {
      gl.texImage2D(target, 0, internalFormat, uploadWidth, uploadHeight, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
    } else {
      gl.texImage2D(target, 0, internalFormat, gl.RGBA, gl.UNSIGNED_BYTE,
        uploadSource);
    }
    const mipmapped = this.applySampling(target, ref);
    if (mipmapped) gl.generateMipmap(target);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (entry.texture && entry.owned) gl.deleteTexture(entry.texture);
    entry.texture = texture;
    entry.owned = true;
    entry.width = uploadWidth;
    entry.height = uploadHeight;
    entry.state = 'ready';
    entry.error = null;
    entry.bytes = estimateTextureBytes(uploadWidth, uploadHeight, {
      mipmaps: mipmapped,
      layers: isArray ? entry.layerPixels.length : 1,
    });
    this.textureManager.register(entry.key, entry.bytes, {
      name: ref.name || entry.key.slice(0, 48),
      width: uploadWidth, height: uploadHeight,
    });
    this.textureManager.evictToBudget({ protect: this.activeTextureKeys });
    return entry;
  }

  /** Resolve a material map reference to a GPU texture, loading
   *  asynchronously where needed. Returns { texture, ready, layer } —
   *  placeholder textures are returned while decoding, and invalid assets
   *  degrade to placeholders with the error recorded, never a crash. */
  resolveTexture(input, slot = 'albedo') {
    const ref = normalizeTextureRef(input, slot);
    if (!ref) return null;
    const key = textureRefKey(ref, slot);
    let entry = this.textureCache.get(key);
    if (entry) {
      this.textureManager.touch(key);
      return entry;
    }
    entry = {
      key, ref, slot, texture: null, state: 'loading',
      width: ref.width || 0, height: ref.height || 0,
      bytes: 0, error: null, layerPixels: null,
    };
    this.textureCache.set(key, entry);
    this.textureManager.register(key, 0, { name: ref.name || slot });
    const fail = (error) => {
      entry.state = 'error';
      entry.error = String(error?.message || error);
      entry.texture = null; // setMaterial substitutes the slot placeholder
      entry.owned = false;
    };
    const generate = () => {
      if (ref.source === 'procedural') {
        const capped = {
          ...ref.procedural,
          width: Math.min(ref.procedural.width, this.maxTextureDimension),
          height: Math.min(ref.procedural.height, this.maxTextureDimension),
        };
        const pixels = generateProceduralTexture(capped);
        this.uploadTexture(entry, pixels.data, pixels.width, pixels.height);
      } else if (ref.source === 'pixels') {
        this.uploadTexture(entry, ref.data, ref.width, ref.height);
      } else if (ref.source === 'atlas' && ref.atlas.tiles.length) {
        const atlas = createProceduralAtlas(ref.atlas.tiles, {
          padding: ref.atlas.padding,
          maxWidth: Math.max(ref.atlas.width, 2048),
          maxHeight: Math.max(ref.atlas.height, 2048),
        });
        this.uploadTexture(entry, atlas.data, atlas.width, atlas.height);
      } else if (ref.source === 'array') {
        const width = Math.min(ref.array.width, this.maxTextureDimension);
        const height = Math.min(ref.array.height, this.maxTextureDimension);
        entry.layerPixels = ref.array.layers.map((layer) => {
          if (layer.dataUrl || layer.uri) {
            throw new Error(
              'Image-backed texture-array layers are not supported yet; ' +
              'use procedural layers or a 2D texture');
          }
          return generateProceduralTexture({
            kind: layer.kind, channel: layer.channel, seed: layer.seed,
            scale: layer.scale, width, height,
          }).data;
        });
        this.uploadTexture(entry, null, width, height);
        entry.layerPixels = null; // GPU owns the copy now
      }
    };
    try {
      if (ref.source === 'procedural' || ref.source === 'pixels' ||
          (ref.source === 'atlas' && ref.atlas.tiles.length) ||
          ref.source === 'array') {
        if (this.asyncTextures && ref.source !== 'pixels' &&
            typeof setTimeout === 'function') {
          entry.promise = new Promise((resolve) => {
            setTimeout(() => {
              try {
                if (this.textureCache.get(key) === entry &&
                    !this.contextLost) generate();
              } catch (error) {
                fail(error);
              }
              resolve(entry);
            }, 0);
          });
        } else {
          generate();
        }
      } else {
        // embedded / external / image atlas: native async decode.
        entry.promise = decodeImageSource(ref)
          .then((decoded) => {
            try {
              if (this.textureCache.get(key) === entry && !this.contextLost) {
                this.uploadTexture(entry, decoded.image,
                  decoded.width, decoded.height);
              }
            } finally {
              decoded.close();
            }
          })
          .catch(fail);
      }
    } catch (error) {
      fail(error);
    }
    return entry;
  }

  placeholderFor(slot) {
    return slot === 'normal' ? this.placeholders.normal
      : slot === 'emissive' || slot === 'opacity'
        ? this.placeholders.black : this.placeholders.white;
  }

  textureStats() {
    const stats = this.textureManager.stats();
    let pending = 0, failed = 0;
    for (const entry of this.textureCache.values()) {
      if (entry.state === 'loading') pending++;
      if (entry.state === 'error') failed++;
    }
    return { ...stats, pending, failed,
      maxTextureDimension: this.maxTextureDimension,
      maxAnisotropy: this.maxAnisotropy,
      contextRestores: this.contextRestores,
      summary: `${stats.count} textures, ${formatBytes(stats.totalBytes)} ` +
        `of ${formatBytes(stats.budgetBytes)} budget` +
        (pending ? `, ${pending} loading` : '') +
        (failed ? `, ${failed} failed` : '') };
  }

  setTextureBudget(bytes) {
    return this.textureManager.setBudget(bytes);
  }

  setMaxTextureDimension(value) {
    this.maxTextureDimension = Math.max(64, Math.round(value) || 2048);
  }

  /** Dispose one texture by reference or cache key (refcount permitting). */
  disposeTexture(input, slot = 'albedo', { force = false } = {}) {
    const key = this.textureCache.has(input)
      ? input : textureRefKey(input, slot);
    if (!key) return false;
    return this.textureManager.dispose(key, { force });
  }

  /** Cache state for one texture reference: ready/loading/error/unloaded. */
  textureStatus(input, slot = 'albedo') {
    const key = textureRefKey(input, slot);
    if (!key) return 'invalid';
    const entry = this.textureCache.get(key);
    if (!entry) return 'unloaded';
    return entry.state === 'error' && entry.error
      ? `error: ${entry.error}` : entry.state;
  }

  disposeTextures({ onlyUnreferenced = false } = {}) {
    if (!onlyUnreferenced) {
      const count = this.textureManager.stats().count;
      this.textureManager.clear();
      this.activeTextureKeys.clear();
      return count;
    }
    let disposed = 0;
    for (const key of [...this.textureManager.entries.keys()]) {
      if (!this.activeTextureKeys.has(key) &&
          this.textureManager.dispose(key)) disposed++;
    }
    return disposed;
  }

  makeTarget(w, h, depth = false) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.floatTarget) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    let depthBuffer = null;
    if (depth) {
      depthBuffer = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuffer);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, texture, depthBuffer, w, h };
  }

  disposeTarget(target) {
    if (!target) return;
    const gl = this.gl;
    gl.deleteFramebuffer(target.fbo);
    if (target.texture) gl.deleteTexture(target.texture);
    if (target.colorBuffer) gl.deleteRenderbuffer(target.colorBuffer);
    if (target.depthBuffer) gl.deleteRenderbuffer(target.depthBuffer);
  }

  resize(width, height) {
    if (width === this.width && height === this.height) return;
    this.width = width; this.height = height;
    this.canvas.width = width; this.canvas.height = height;
    const gl = this.gl;
    for (const t of [this.sceneTarget, this.bloomA, this.bloomB,
      this.bloomWideA, this.bloomWideB, this.msaa]) this.disposeTarget(t);
    this.msaa = null;
    this.sceneTarget = this.makeTarget(width, height, true);
    const bw = Math.max(2, width >> 2), bh = Math.max(2, height >> 2);
    this.bloomA = this.makeTarget(bw, bh);
    this.bloomB = this.makeTarget(bw, bh);
    const ww = Math.max(2, width >> 3), wh = Math.max(2, height >> 3);
    this.bloomWideA = this.makeTarget(ww, wh);
    this.bloomWideB = this.makeTarget(ww, wh);
    for (const t of [this.sceneTarget, this.bloomA, this.bloomB,
      this.bloomWideA, this.bloomWideB]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Multisampled scene target; resolves into sceneTarget before post.
   *  Falls back cleanly (samples = 0) where MSAA renderbuffers or the
   *  requested format are unavailable. */
  ensureMsaa(requestedSamples) {
    const gl = this.gl;
    const samples = Math.min(requestedSamples || 0, this.maxSamples);
    if (samples < 2) {
      this.disposeTarget(this.msaa);
      this.msaa = null;
      return 0;
    }
    if (this.msaa && this.msaa.samples === samples &&
        this.msaa.w === this.width && this.msaa.h === this.height) {
      return samples;
    }
    this.disposeTarget(this.msaa);
    this.msaa = null;
    const formats = this.floatTarget ? [gl.RGBA16F, gl.RGBA8] : [gl.RGBA8];
    for (const format of formats) {
      const fbo = gl.createFramebuffer();
      const colorBuffer = gl.createRenderbuffer();
      const depthBuffer = gl.createRenderbuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.bindRenderbuffer(gl.RENDERBUFFER, colorBuffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format,
        this.width, this.height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
        gl.RENDERBUFFER, colorBuffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples,
        gl.DEPTH_COMPONENT24, this.width, this.height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT,
        gl.RENDERBUFFER, depthBuffer);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) ===
        gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (complete) {
        this.msaa = { fbo, colorBuffer, depthBuffer, samples,
          w: this.width, h: this.height };
        return samples;
      }
      gl.deleteFramebuffer(fbo);
      gl.deleteRenderbuffer(colorBuffer);
      gl.deleteRenderbuffer(depthBuffer);
    }
    return 0;
  }

  ensureShadowMap(size) {
    if (size === this.shadowSize) return;
    const gl = this.gl;
    if (this.shadowFbo) {
      gl.deleteFramebuffer(this.shadowFbo); gl.deleteTexture(this.shadowTexture);
    }
    this.shadowSize = size;
    this.shadowTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0,
      gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    this.shadowFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D, this.shadowTexture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  geometryBuffers(geometry) {
    let entry = this.geometryCache.get(geometry);
    if (entry) return entry;
    const gl = this.gl;
    // Buffer creation must not happen with a VAO bound: binding
    // ELEMENT_ARRAY_BUFFER would overwrite that VAO's index buffer.
    gl.bindVertexArray(null);
    const make = (data, type = gl.ARRAY_BUFFER, ArrayType = Float32Array) => {
      const b = gl.createBuffer();
      gl.bindBuffer(type, b);
      gl.bufferData(type, new ArrayType(data), gl.STATIC_DRAW);
      return b;
    };
    ensureGeometryUvs(geometry);
    const skinned = !!(geometry.joints && geometry.weights &&
      geometry.joints.length === geometry.positions.length / 3 * 4);
    entry = {
      pos: make(geometry.positions),
      normal: make(geometry.normals),
      uv: make(geometry.uvs),
      tangent: make(computeTangents(geometry)),
      joints: skinned ? make(geometry.joints) : null,
      weights: skinned ? make(geometry.weights) : null,
      skinned,
      index: make(geometry.indices, gl.ELEMENT_ARRAY_BUFFER, Uint32Array),
      count: geometry.indices.length,
      vao: null, instVao: null, instBuffer: null, instCapacity: 0,
    };
    const buildVao = (instanced) => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const bind = (buffer, loc, size) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      };
      bind(entry.pos, 0, 3); bind(entry.normal, 1, 3); bind(entry.uv, 2, 2);
      bind(entry.tangent, 7, 4);
      if (entry.skinned) { bind(entry.joints, 8, 4); bind(entry.weights, 9, 4); }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, entry.index);
      if (instanced) {
        entry.instBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, entry.instBuffer);
        for (let i = 0; i < 4; i++) {
          gl.enableVertexAttribArray(3 + i);
          gl.vertexAttribPointer(3 + i, 4, gl.FLOAT, false, 64, i * 16);
          gl.vertexAttribDivisor(3 + i, 1);
        }
      }
      gl.bindVertexArray(null);
      return vao;
    };
    entry.vao = buildVao(false);
    entry.instVao = buildVao(true);
    this.geometryCache.set(geometry, entry);
    return entry;
  }

  uploadInstances(entry, matrices) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.instBuffer);
    const bytes = matrices.length * 64;
    if (bytes > entry.instCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
      entry.instCapacity = bytes;
    }
    const flat = new Float32Array(matrices.length * 16);
    matrices.forEach((m, i) => flat.set(m, i * 16));
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, flat);
  }

  materialGroupId(material) {
    let id = this.materialIds.get(material);
    if (!id) {
      id = this.nextMaterialId++;
      this.materialIds.set(material, id);
    }
    return id;
  }

  setMaterial(u, mat, opts) {
    const gl = this.gl;
    gl.uniform3fv(u.uBaseColor, mat.baseColor);
    gl.uniform3fv(u.uSecondaryColor,
      mat.secondaryColor || mat.baseColor.map((v) => v * 0.58));
    gl.uniform3fv(u.uRimColor, mat.rimColor);
    gl.uniform3fv(u.uEmissiveColor, mat.emissiveColor);
    gl.uniform1f(u.uAmbient, mat.ambient);
    gl.uniform1f(u.uBands, mat.diffuseBands);
    gl.uniform1f(u.uSpecStrength, mat.specularStrength);
    gl.uniform1f(u.uSpecPower, mat.specularPower);
    gl.uniform1f(u.uRimStrength, mat.rimStrength);
    gl.uniform1f(u.uEmissiveStrength, mat.emissiveStrength);
    gl.uniform1f(u.uEmissivePulse, mat.emissivePulse);
    gl.uniform1f(u.uCheckerStrength, mat.checkerStrength);
    gl.uniform1f(u.uCheckerScale, mat.checkerScale);
    gl.uniform1f(u.uOpacity, mat.opacity);
    gl.uniform1i(u.uSurfaceStyle, surfaceStyleId(mat.surfaceStyle));
    gl.uniform1f(u.uDetailStrength, mat.detailStrength ?? 0.12);
    gl.uniform1f(u.uDetailScale, mat.detailScale ?? 1.35);
    gl.uniform1f(u.uRoughness, mat.roughness ?? 0.72);
    gl.uniform1f(u.uMetalness, mat.metalness ?? 0.04);
    gl.uniform1f(u.uReflectionStrength, mat.reflectionStrength ?? 0.12);
    gl.uniform1f(u.uFresnelStrength, mat.fresnelStrength ?? 0.28);
    gl.uniform1f(u.uEmissivePattern, mat.emissivePattern ?? 0);
    gl.uniform1f(u.uTime, opts.time);
    gl.uniform3fv(u.uLightDir, opts.lightDir);
    gl.uniform3fv(u.uCameraPos, opts.cameraPos);
    gl.uniform3fv(u.uFogColor, opts.fogColor);
    gl.uniform3fv(u.uSkyColor, opts.skyColor);
    gl.uniform3fv(u.uGroundColor, opts.groundColor);
    gl.uniform3fv(u.uSkyZenith, opts.skyZenith);
    gl.uniform3fv(u.uSkyHorizon, opts.skyHorizon);
    gl.uniform3fv(u.uFillColor, opts.fillColor);
    gl.uniform3fv(u.uFillDir, opts.fillDir);
    gl.uniform3fv(u['uPointPos[0]'], opts.pointPositions);
    gl.uniform3fv(u['uPointColor[0]'], opts.pointColors);
    gl.uniform2fv(u['uPointParams[0]'], opts.pointParams);
    gl.uniformMatrix4fv(u.uLightVP, false, opts.lightVP);
    gl.uniform1f(u.uShadowRadius, opts.shadowRadius);
    gl.uniform1f(u.uShadowTexelWorld, opts.shadowTexelWorld);
    gl.uniform1f(u.uFogDensity, opts.fogDensity);
    gl.uniform1f(u.uShadowsEnabled, opts.shadows ? 1 : 0);
    gl.uniform1i(u.uShadowMap, 0);
    // --- Wave 2 texture channels (units 1-8) + albedo array (unit 9) ---
    const samplerNames = ['uAlbedoMap', 'uNormalMap', 'uRoughnessMap',
      'uMetalnessMap', 'uAoMap', 'uEmissiveMap', 'uOpacityMap', 'uHeightMap'];
    const enabled = new Float32Array(8);
    const strengths = new Float32Array(8);
    const transforms = new Float32Array(32);
    const rotations = new Float32Array(16);
    const regions = new Float32Array(32);
    const atlasFlags = new Float32Array(8);
    let arrayLayer = -1;
    TEXTURE_SLOTS.forEach((slot, index) => {
      const authored = mat.maps?.[slot] || null;
      const ref = authored ? normalizeTextureRef(authored, slot) : null;
      const unit = index + 1;
      gl.activeTexture(gl.TEXTURE0 + unit);
      if (!ref) {
        gl.bindTexture(gl.TEXTURE_2D, this.placeholderFor(slot));
      } else if (ref.source === 'array' && slot === 'albedo') {
        const entry = this.resolveTexture(ref, slot);
        gl.bindTexture(gl.TEXTURE_2D, this.placeholderFor(slot));
        gl.activeTexture(gl.TEXTURE9);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY,
          entry?.texture || this.placeholders.array);
        arrayLayer = entry?.state === 'ready' ? ref.layer : -1;
        if (arrayLayer < 0 && entry?.state !== 'error') {
          // Still loading: sample the placeholder 2D map this frame.
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, this.placeholderFor(slot));
        }
      } else {
        const entry = this.resolveTexture(ref, slot);
        gl.bindTexture(gl.TEXTURE_2D,
          entry?.texture || this.placeholderFor(slot));
      }
      gl.uniform1i(u[samplerNames[index]], unit);
      if (ref) {
        enabled[index] = 1;
        strengths[index] = (mat.mapStrengths?.[slot] ?? 1) *
          (ref.strength ?? 1);
        const t = ref.transform;
        transforms.set([t.offset[0], t.offset[1], t.repeat[0], t.repeat[1]],
          index * 4);
        rotations.set([Math.cos(t.rotation), Math.sin(t.rotation)], index * 2);
        const region = ref.region || { u0: 0, v0: 0, u1: 1, v1: 1 };
        regions.set([region.u0, region.v0, region.u1, region.v1], index * 4);
        atlasFlags[index] = ref.source === 'atlas' ? 1 : 0;
      } else {
        transforms.set([0, 0, 1, 1], index * 4);
        rotations.set([1, 0], index * 2);
        regions.set([0, 0, 1, 1], index * 4);
      }
    });
    if (arrayLayer < 0) {
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.placeholders.array);
    }
    gl.uniform1i(u.uAlbedoArray, 9);
    gl.uniform1f(u.uAlbedoArrayLayer, arrayLayer);
    gl.uniform1fv(u['uMapEnabled[0]'], enabled);
    gl.uniform1fv(u['uMapStrength[0]'], strengths);
    gl.uniform4fv(u['uMapTransform[0]'], transforms);
    gl.uniform2fv(u['uMapRotation[0]'], rotations);
    gl.uniform4fv(u['uMapRegion[0]'], regions);
    gl.uniform1fv(u['uMapAtlas[0]'], atlasFlags);
    const uvT = mat.uvTransform || { offset: [0, 0], repeat: [1, 1], rotation: 0 };
    gl.uniform4f(u.uUvTransform, uvT.offset[0], uvT.offset[1],
      uvT.repeat[0], uvT.repeat[1]);
    gl.uniform2f(u.uUvRotation, Math.cos(uvT.rotation || 0),
      Math.sin(uvT.rotation || 0));
    gl.uniform1f(u.uAlphaMode,
      mat.alphaMode === 'mask' ? 2 : materialIsTransparent(mat) ? 1 : 0);
    gl.uniform1f(u.uAlphaCutoff, mat.alphaCutoff ?? 0.5);
    gl.uniform3fv(u.uShadowColor, mat.shadowColor || [0.5, 0.54, 0.74]);
    gl.uniform1f(u.uShadowStrength, mat.shadowStrength ?? 1);
    gl.uniform1f(u.uHeightScale, mat.heightScale ?? 0.035);
    gl.uniform1f(u.uParallaxSteps,
      opts.parallax === false ? 0 : (mat.parallaxSteps ?? 0));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
  }

  /** drawables: entities with worldMatrix/worldPosition/worldRadius set. */
  render(drawables, camera, opts) {
    const gl = this.gl;
    const stats = { drawCalls: 0, triangles: 0, culled: 0, drawn: 0,
      instances: 0, msaaSamples: 0, textureBytes: 0, textureCount: 0,
      texturesPending: 0, texturesFailed: 0, skinnedDraws: 0 };
    if (this.contextLost) return stats;
    if (opts.textureBudgetBytes &&
        opts.textureBudgetBytes !== this.textureManager.budgetBytes) {
      this.setTextureBudget(opts.textureBudgetBytes);
    }
    if (opts.maxTextureDimension) {
      this.setMaxTextureDimension(opts.maxTextureDimension);
    }
    // Reference counting by visible material set: acquire textures that
    // entered the frame, release those that left; LRU eviction then only
    // reclaims genuinely unused textures under budget pressure.
    const frameKeys = new Set();
    const seenMaterials = new Set();
    for (const entity of drawables) {
      if (!entity.material || seenMaterials.has(entity.material)) continue;
      seenMaterials.add(entity.material);
      for (const slot of TEXTURE_SLOTS) {
        const ref = entity.material.maps?.[slot];
        if (ref) {
          const key = textureRefKey(ref, slot);
          if (key) frameKeys.add(key);
        }
      }
    }
    for (const key of frameKeys) {
      if (!this.activeTextureKeys.has(key)) this.textureManager.acquire(key);
      else this.textureManager.touch(key);
    }
    for (const key of this.activeTextureKeys) {
      if (!frameKeys.has(key)) this.textureManager.release(key);
    }
    this.activeTextureKeys = frameKeys;
    this.textureManager.evictToBudget({ protect: frameKeys });
    const lightDir = normalize(opts.lightDir || [0.45, 0.85, 0.35]);
    const shadowSize = opts.shadowSize || 1024;
    const shadowCam = shadowCamera(lightDir, opts.shadowFocus || [0, 2, 0],
      opts.shadowExtent || 26, shadowSize);
    const viewProj = mMultiply(camera.proj, camera.view);
    const planes = frustumFromViewProj(viewProj);
    const fogColor = opts.fogColor || [0.16, 0.15, 0.28];
    const skyZenith = opts.skyZenith || [0.035, 0.05, 0.16];
    const skyHorizon = opts.skyHorizon || [0.42, 0.30, 0.42];
    const pointLights = (opts.pointLights || []).slice(0, 2);
    while (pointLights.length < 2) {
      pointLights.push({ position: [0, -100, 0], color: [0, 0, 0],
        radius: 0, intensity: 0 });
    }
    const common = {
      ...opts,
      time: opts.time || 0,
      lightDir,
      cameraPos: camera.pos,
      fogColor,
      fogDensity: opts.fogDensity ?? 0.008,
      skyColor: opts.skyColor || [0.42, 0.48, 0.72],
      groundColor: opts.groundColor || [0.20, 0.16, 0.24],
      skyZenith,
      skyHorizon,
      fillColor: opts.fillColor || [0.30, 0.38, 0.62],
      fillDir: normalize(opts.fillDir || [-lightDir[0], 0.35, -lightDir[2]]),
      lightVP: shadowCam.lightVP,
      shadowRadius: opts.shadowRadius ?? 1.6,
      shadowTexelWorld: shadowCam.texelWorld,
      pointPositions: new Float32Array(pointLights.flatMap((l) => l.position)),
      pointColors: new Float32Array(pointLights.flatMap((l) => l.color)),
      pointParams: new Float32Array(pointLights.flatMap((l) =>
        [l.radius || 0, l.intensity ?? 1])),
    };

    // Group by geometry + material identity (names are not unique keys).
    const groups = new Map();
    const singles = [];
    for (const e of drawables) {
      if (!sphereInFrustum(planes, e.worldPosition, e.worldRadius)) {
        stats.culled++; continue;
      }
      stats.drawn++;
      if (e.instanced && !e.skin) {
        const key = e.geometry.__id + '|' + this.materialGroupId(e.material);
        if (!groups.has(key)) {
          groups.set(key, { geometry: e.geometry, material: e.material, entities: [] });
        }
        groups.get(key).entities.push(e);
      } else {
        singles.push(e);
      }
    }
    const opaqueGroups = [...groups.values()]
      .filter((g) => !materialIsTransparent(g.material));
    const transparentGroups = [...groups.values()]
      .filter((g) => materialIsTransparent(g.material));
    const opaqueSingles = singles.filter((e) => !materialIsTransparent(e.material));
    const transparent = singles.filter((e) => materialIsTransparent(e.material))
      .sort((a, b) => {
        const da = Math.hypot(...a.worldPosition.map((v, i) => v - camera.pos[i]));
        const db = Math.hypot(...b.worldPosition.map((v, i) => v - camera.pos[i]));
        return db - da;
      });

    // --- Shadow pass (one directional, texel-snapped shadow map) ---
    if (opts.shadows) {
      this.ensureShadowMap(shadowSize);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
      gl.viewport(0, 0, this.shadowSize, this.shadowSize);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT);
      const drawDepth = (geometry, matrices, instanced, skinMatrices) => {
        const entry = this.geometryBuffers(geometry);
        const prog = skinMatrices ? this.depthSkinned
          : instanced ? this.depthInst : this.depth;
        gl.useProgram(prog.program);
        gl.uniformMatrix4fv(prog.uniforms.uLightVP, false, shadowCam.lightVP);
        if (skinMatrices) {
          gl.uniformMatrix4fv(prog.uniforms['uJointMatrices[0]'], false,
            skinMatrices);
        }
        gl.bindVertexArray(instanced ? entry.instVao : entry.vao);
        if (instanced) {
          this.uploadInstances(entry, matrices);
          gl.drawElementsInstanced(gl.TRIANGLES, entry.count, gl.UNSIGNED_INT, 0, matrices.length);
        } else {
          gl.uniformMatrix4fv(prog.uniforms.uModel, false, matrices[0]);
          gl.drawElements(gl.TRIANGLES, entry.count, gl.UNSIGNED_INT, 0);
        }
        stats.drawCalls++;
      };
      for (const g of opaqueGroups) {
        const casters = g.entities.filter((e) => e.castShadow);
        if (casters.length) drawDepth(g.geometry, casters.map((e) => e.worldMatrix), true);
      }
      for (const e of opaqueSingles) {
        if (e.castShadow) {
          drawDepth(e.geometry, [e.worldMatrix], false,
            e.skin?.jointMatrices);
        }
      }
      gl.cullFace(gl.BACK);
    }

    // --- Sky + cel pass into the (multisampled) scene target ---
    stats.msaaSamples = this.ensureMsaa(opts.msaaSamples ?? 4);
    const sceneFbo = this.msaa ? this.msaa.fbo : this.sceneTarget.fbo;
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clearColor(fogColor[0], fogColor[1], fogColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.shadowTexture) this.ensureShadowMap(512);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);

    if (opts.sky !== false) {
      const invViewProj = mInvert(viewProj);
      if (invViewProj) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.disable(gl.CULL_FACE);
        gl.bindVertexArray(this.postVao);
        gl.useProgram(this.sky.program);
        const su = this.sky.uniforms;
        gl.uniformMatrix4fv(su.uInvViewProj, false, invViewProj);
        gl.uniform3fv(su.uLightDir, lightDir);
        gl.uniform3fv(su.uSkyZenith, skyZenith);
        gl.uniform3fv(su.uSkyHorizon, skyHorizon);
        gl.uniform3fv(su.uFogColor, fogColor);
        gl.uniform1f(su.uTime, common.time);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        stats.drawCalls++;
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
      }
    }

    const drawCel = (geometry, material, matrices, instanced,
        skinMatrices = null) => {
      const entry = this.geometryBuffers(geometry);
      if (skinMatrices) stats.skinnedDraws++;
      if (opts.outlines && material.outline && !materialIsTransparent(material)) {
        const prog = skinMatrices ? this.outlineSkinned
          : instanced ? this.outlineInst : this.outline;
        gl.useProgram(prog.program);
        if (skinMatrices) {
          gl.uniformMatrix4fv(prog.uniforms['uJointMatrices[0]'], false,
            skinMatrices);
        }
        gl.uniformMatrix4fv(prog.uniforms.uView, false, camera.view);
        gl.uniformMatrix4fv(prog.uniforms.uProj, false, camera.proj);
        gl.uniform1f(prog.uniforms.uWidthPixels,
          (material.outlinePixels ?? 1.35) * (opts.outlineScale ?? 1));
        gl.uniform1f(prog.uniforms.uViewportHeight, this.height);
        gl.uniform3fv(prog.uniforms.uColor, material.outlineColor);
        gl.uniform3fv(prog.uniforms.uFogColor, fogColor);
        gl.uniform1f(prog.uniforms.uFogDensity, common.fogDensity);
        gl.bindVertexArray(instanced ? entry.instVao : entry.vao);
        gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT);
        if (instanced) {
          this.uploadInstances(entry, matrices);
          gl.drawElementsInstanced(gl.TRIANGLES, entry.count, gl.UNSIGNED_INT, 0, matrices.length);
        } else {
          gl.uniformMatrix4fv(prog.uniforms.uModel, false, matrices[0]);
          gl.drawElements(gl.TRIANGLES, entry.count, gl.UNSIGNED_INT, 0);
        }
        stats.drawCalls++;
        gl.cullFace(gl.BACK);
      }
      const prog = skinMatrices ? this.celSkinned
        : instanced ? this.celInst : this.cel;
      gl.useProgram(prog.program);
      gl.uniformMatrix4fv(prog.uniforms.uView, false, camera.view);
      gl.uniformMatrix4fv(prog.uniforms.uProj, false, camera.proj);
      if (skinMatrices) {
        gl.uniformMatrix4fv(prog.uniforms['uJointMatrices[0]'], false,
          skinMatrices);
      }
      this.setMaterial(prog.uniforms, material, common);
      gl.bindVertexArray(instanced ? entry.instVao : entry.vao);
      if (material.doubleSided) gl.disable(gl.CULL_FACE);
      else { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); }
      if (instanced) {
        this.uploadInstances(entry, matrices);
        gl.drawElementsInstanced(gl.TRIANGLES, entry.count, gl.UNSIGNED_INT, 0, matrices.length);
        stats.instances += matrices.length;
      } else {
        gl.uniformMatrix4fv(prog.uniforms.uModel, false, matrices[0]);
        gl.drawElements(gl.TRIANGLES, entry.count, gl.UNSIGNED_INT, 0);
      }
      stats.drawCalls++;
      stats.triangles += geometry.triangleCount * matrices.length;
    };

    for (const g of opaqueGroups) {
      drawCel(g.geometry, g.material, g.entities.map((e) => e.worldMatrix), true);
    }
    for (const e of opaqueSingles) {
      drawCel(e.geometry, e.material, [e.worldMatrix], false,
        e.skin?.jointMatrices);
    }

    // Particles (bounded points, additive, soft core + halo).
    if (opts.particles && opts.particles.count > 0) {
      const p = opts.particles;
      gl.bindVertexArray(this.particleVao);
      const upload = (i, data) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffers[i]);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      };
      upload(0, p.positions); upload(1, p.sizes); upload(2, p.alphas);
      gl.useProgram(this.points.program);
      gl.uniformMatrix4fv(this.points.uniforms.uView, false, camera.view);
      gl.uniformMatrix4fv(this.points.uniforms.uProj, false, camera.proj);
      gl.uniform1f(this.points.uniforms.uPixelScale, this.height * 0.9);
      gl.uniform1f(this.points.uniforms.uTime, common.time);
      gl.uniform3fv(this.points.uniforms.uColor, p.color || [1.0, 0.72, 0.3]);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.depthMask(false);
      gl.drawArrays(gl.POINTS, 0, p.count);
      stats.drawCalls++;
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // Transparent pass (back-to-front, depth write off).
    if (transparent.length || transparentGroups.length) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const g of transparentGroups) {
        drawCel(g.geometry, g.material, g.entities.map((e) => e.worldMatrix), true);
      }
      for (const e of transparent) {
        drawCel(e.geometry, e.material, [e.worldMatrix], false,
          e.skin?.jointMatrices);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // Resolve MSAA into the texture the post chain samples.
    if (this.msaa) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msaa.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.sceneTarget.fbo);
      gl.blitFramebuffer(0, 0, this.width, this.height,
        0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // --- Bloom: soft-knee threshold + two blur scales ---
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.postVao);
    gl.useProgram(this.post.program);
    const u = this.post.uniforms;
    gl.uniform1i(u.uScene, 0);
    gl.uniform1i(u.uBloom, 1);
    gl.uniform1i(u.uBloomWide, 2);
    // Unbind last frame's composite inputs: a bloom target must never also
    // be an active texture (feedback loop) during the blur passes.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(u.uBloomThreshold, opts.bloomThreshold ?? 0.72);
    if (opts.bloom) {
      const pass = (target, source, mode, direction) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        gl.viewport(0, 0, target.w, target.h);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, source.texture);
        gl.uniform1i(u.uMode, mode);
        gl.uniform2f(u.uTexel, 1 / source.w, 1 / source.h);
        gl.uniform2f(u.uDirection, direction[0], direction[1]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        stats.drawCalls++;
      };
      pass(this.bloomA, this.sceneTarget, 0, [0, 0]);
      pass(this.bloomB, this.bloomA, 1, [1, 0]);
      pass(this.bloomA, this.bloomB, 1, [0, 1]);
      pass(this.bloomB, this.bloomA, 1, [1, 0]);
      pass(this.bloomA, this.bloomB, 1, [0, 1]);
      // Wide halation scale, seeded from the tight bloom.
      pass(this.bloomWideA, this.bloomA, 1, [1, 0]);
      pass(this.bloomWideB, this.bloomWideA, 1, [0, 1]);
      pass(this.bloomWideA, this.bloomWideB, 1, [1, 0]);
      pass(this.bloomWideB, this.bloomWideA, 1, [0, 1]);
    }

    // --- Composite: bloom + filmic tonemap + grade + vignette ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTarget.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, opts.debugShadow && this.shadowTexture
      ? this.shadowTexture : this.bloomA.texture);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomWideB.texture);
    gl.uniform1i(u.uMode, opts.debugShadow ? 3 : 2);
    gl.uniform1f(u.uBloomStrength, opts.bloom ? (opts.bloomStrength ?? 0.5) : 0);
    gl.uniform1f(u.uExposure, opts.exposure ?? 1.12);
    gl.uniform1f(u.uTime, common.time);
    gl.uniform1f(u.uGrainStrength, opts.grainStrength ?? 0.012);
    gl.uniform1f(u.uSaturation, opts.saturation ?? 1.14);
    gl.uniform1f(u.uContrast, opts.contrast ?? 1.04);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    stats.drawCalls++;
    gl.bindVertexArray(null);
    const textureStats = this.textureStats();
    stats.textureBytes = textureStats.totalBytes;
    stats.textureCount = textureStats.count;
    stats.texturesPending = textureStats.pending;
    stats.texturesFailed = textureStats.failed;
    stats.textureBudgetBytes = textureStats.budgetBytes;
    return stats;
  }
}
