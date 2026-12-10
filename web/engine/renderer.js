// WebGL2 accelerated renderer — raw WebGL2, zero dependencies.
// Why not Three.js: a clean clone must run offline with no CDN and no
// install step, and the engine's cel model / instancing / culling rules
// are ours to control and test. WebGPU is a possible future optional
// backend behind this same interface; it is not required today.
//
// Pipeline: directional shadow map -> cel pass into an offscreen target
// (inverted-hull outlines, instancing, frustum culling, fog, transparent
// + emissive) -> bloom threshold/blur -> filmic composite with vignette
// and colour grade. The Python CPU renderer remains the reference backend.

import { mMultiply, mOrtho, mLookAt, frustumFromViewProj, sphereInFrustum, normalize } from './math.js';

const CEL_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUv;
#ifdef INSTANCED
layout(location=3) in mat4 aInstance;
#endif
uniform mat4 uModel, uView, uProj, uLightVP;
out vec3 vWorld, vNormal;
out vec2 vUv;
out vec4 vShadowCoord;
void main() {
#ifdef INSTANCED
  mat4 model = aInstance;
#else
  mat4 model = uModel;
#endif
  vec4 world = model * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vNormal = normalize(mat3(model) * aNormal);
  vUv = aUv;
  vShadowCoord = uLightVP * world;
  gl_Position = uProj * uView * world;
}`;

const CEL_FRAG = `#version 300 es
precision highp float;
in vec3 vWorld, vNormal;
in vec2 vUv;
in vec4 vShadowCoord;
uniform vec3 uBaseColor, uRimColor, uEmissiveColor, uLightDir, uCameraPos, uFogColor;
uniform float uAmbient, uBands, uSpecStrength, uSpecPower, uRimStrength;
uniform float uEmissiveStrength, uEmissivePulse, uCheckerStrength, uCheckerScale;
uniform float uOpacity, uTime, uFogDensity, uShadowsEnabled;
uniform sampler2D uShadowMap;
out vec4 outColor;

float shadowFactor() {
  if (uShadowsEnabled < 0.5) return 1.0;
  vec3 proj = vShadowCoord.xyz / vShadowCoord.w;
  proj = proj * 0.5 + 0.5;
  if (proj.z > 1.0 || proj.x < 0.0 || proj.x > 1.0 || proj.y < 0.0 || proj.y > 1.0) return 1.0;
  float bias = 0.0015;
  float texel = 1.0 / float(textureSize(uShadowMap, 0).x);
  float lit = 0.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
    float depth = texture(uShadowMap, proj.xy + vec2(float(x), float(y)) * texel).r;
    lit += (proj.z - bias <= depth) ? 1.0 : 0.0;
  }
  return lit / 9.0;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uLightDir);
  vec3 V = normalize(uCameraPos - vWorld);
  float ndl = max(dot(N, L), 0.0);
  // Quantized diffuse bands with a soft gradient at each band edge.
  float diffuse;
  if (uBands > 0.5) {
    float scaled = ndl * uBands;
    float band = floor(scaled);
    float edge = smoothstep(0.82, 1.0, fract(scaled));
    diffuse = clamp((band + edge) / uBands, 0.0, 1.0);
    if (ndl >= 0.999) diffuse = 1.0;
  } else {
    diffuse = ndl;
  }
  float shadow = shadowFactor();
  // Gradient shadow: shadowed areas fall to a cool gradient tint, not black.
  vec3 shadowTint = vec3(0.52, 0.54, 0.70);
  vec3 lit = uBaseColor * (uAmbient + diffuse * 1.18 * shadow);
  lit = mix(uBaseColor * shadowTint * (0.55 + 0.45 * diffuse), lit, shadow);

  // Procedural checker + engraved stripe markings from UVs.
  vec2 cell = floor(vUv * uCheckerScale);
  float checker = mod(cell.x + cell.y, 2.0);
  float stripe = smoothstep(0.46, 0.5, abs(fract(vUv.y * uCheckerScale * 0.5) - 0.5));
  float pattern = mix(checker, stripe, 0.35);
  lit *= 1.0 + (pattern - 0.5) * uCheckerStrength;

  // Stylized specular: hard-edged highlight.
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), uSpecPower);
  spec = smoothstep(0.45, 0.55, spec) * uSpecStrength * shadow;
  lit += spec * vec3(1.0, 0.96, 0.88);

  // Rim light.
  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  lit += uRimColor * rim * uRimStrength * (0.35 + 0.65 * diffuse);

  // Animated emission.
  float pulse = uEmissivePulse > 0.0
    ? 0.72 + 0.28 * sin(uTime * uEmissivePulse * 6.28318) : 1.0;
  lit += uEmissiveColor * uEmissiveStrength * pulse;

  // Exponential-squared atmospheric fog.
  float dist = length(uCameraPos - vWorld);
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  lit = mix(lit, uFogColor, clamp(fog, 0.0, 1.0));

  outColor = vec4(lit, uOpacity);
}`;

const OUTLINE_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
#ifdef INSTANCED
layout(location=3) in mat4 aInstance;
#endif
uniform mat4 uModel, uView, uProj;
uniform float uWidth;
void main() {
#ifdef INSTANCED
  mat4 model = aInstance;
#else
  mat4 model = uModel;
#endif
  vec3 p = aPos + aNormal * uWidth;
  gl_Position = uProj * uView * model * vec4(p, 1.0);
}`;
const OUTLINE_FRAG = `#version 300 es
precision highp float;
uniform vec3 uColor;
out vec4 outColor;
void main() { outColor = vec4(uColor, 1.0); }`;

const DEPTH_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
#ifdef INSTANCED
layout(location=3) in mat4 aInstance;
#endif
uniform mat4 uModel, uLightVP;
void main() {
#ifdef INSTANCED
  mat4 model = aInstance;
#else
  mat4 model = uModel;
#endif
  gl_Position = uLightVP * model * vec4(aPos, 1.0);
}`;
const DEPTH_FRAG = `#version 300 es
precision highp float;
void main() {}`;

const POINTS_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in float aSize;
layout(location=2) in float aAlpha;
uniform mat4 uView, uProj;
uniform float uPixelScale;
out float vAlpha;
void main() {
  vec4 mv = uView * vec4(aPos, 1.0);
  gl_PointSize = clamp(aSize * uPixelScale / max(1.0, -mv.z), 1.0, 42.0);
  vAlpha = aAlpha;
  gl_Position = uProj * mv;
}`;
const POINTS_FRAG = `#version 300 es
precision highp float;
in float vAlpha;
uniform vec3 uColor;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float falloff = smoothstep(0.5, 0.05, length(d));
  outColor = vec4(uColor * falloff * vAlpha, falloff * vAlpha);
}`;

const POST_VERT = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;
const POST_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene, uBloom;
uniform int uMode; // 0 bright, 1 blur, 2 composite
uniform vec2 uTexel, uDirection;
uniform float uBloomStrength, uExposure;
out vec4 outColor;
vec3 filmic(vec3 x) {
  // ACES approximation.
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
void main() {
  if (uMode == 0) {
    vec3 c = texture(uScene, vUv).rgb;
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float w = smoothstep(0.62, 1.05, luma);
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
    vec3 c = texture(uScene, vUv).rgb;
    c += texture(uBloom, vUv).rgb * uBloomStrength;
    c = filmic(c * uExposure);
    // Colour grade: gentle saturation lift + warm highlights / cool shadows.
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(luma), c, 1.12);
    c += vec3(0.012, 0.004, -0.010) * luma;
    c += vec3(-0.006, 0.0, 0.014) * (1.0 - luma);
    float vig = smoothstep(1.25, 0.45, length(vUv - 0.5) * 1.6);
    c *= mix(0.72, 1.0, vig);
    outColor = vec4(c, 1.0);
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

/** Read-only shader source for the Studio shader viewer (Wave 3). */
export const CEL_FRAGMENT_SOURCE = CEL_FRAG;
export const CEL_VERTEX_SOURCE = CEL_VERT;

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.canvas = canvas;
    this.floatTarget = !!gl.getExtension('EXT_color_buffer_float');
    this.cel = program(gl, CEL_VERT, CEL_FRAG);
    this.celInst = program(gl, CEL_VERT, CEL_FRAG, '#define INSTANCED');
    this.outline = program(gl, OUTLINE_VERT, OUTLINE_FRAG);
    this.outlineInst = program(gl, OUTLINE_VERT, OUTLINE_FRAG, '#define INSTANCED');
    this.depth = program(gl, DEPTH_VERT, DEPTH_FRAG);
    this.depthInst = program(gl, DEPTH_VERT, DEPTH_FRAG, '#define INSTANCED');
    this.points = program(gl, POINTS_VERT, POINTS_FRAG);
    this.post = program(gl, POST_VERT, POST_FRAG);
    this.geometryCache = new Map();
    this.width = 0; this.height = 0;
    this.shadowSize = 0;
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

  resize(width, height) {
    if (width === this.width && height === this.height) return;
    this.width = width; this.height = height;
    this.canvas.width = width; this.canvas.height = height;
    const gl = this.gl;
    for (const t of [this.sceneTarget, this.bloomA, this.bloomB]) {
      if (!t) continue;
      gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.texture);
      if (t.depthBuffer) gl.deleteRenderbuffer(t.depthBuffer);
    }
    this.sceneTarget = this.makeTarget(width, height, true);
    for (const t of [this.sceneTarget]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    }
    const bw = Math.max(2, width >> 2), bh = Math.max(2, height >> 2);
    this.bloomA = this.makeTarget(bw, bh);
    this.bloomB = this.makeTarget(bw, bh);
    for (const t of [this.bloomA, this.bloomB]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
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
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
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
    entry = {
      pos: make(geometry.positions),
      normal: make(geometry.normals),
      uv: make(geometry.uvs),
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

  setMaterial(u, mat, opts) {
    const gl = this.gl;
    gl.uniform3fv(u.uBaseColor, mat.baseColor);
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
    gl.uniform1f(u.uTime, opts.time);
    gl.uniform3fv(u.uLightDir, opts.lightDir);
    gl.uniform3fv(u.uCameraPos, opts.cameraPos);
    gl.uniform3fv(u.uFogColor, opts.fogColor);
    gl.uniform1f(u.uFogDensity, opts.fogDensity);
    gl.uniform1f(u.uShadowsEnabled, opts.shadows ? 1 : 0);
    gl.uniform1i(u.uShadowMap, 0);
  }

  /** drawables: entities with worldMatrix/worldPosition/worldRadius set. */
  render(drawables, camera, opts) {
    const gl = this.gl;
    const stats = { drawCalls: 0, triangles: 0, culled: 0, drawn: 0, instances: 0 };
    const lightDir = normalize(opts.lightDir);
    const lightPos = [lightDir[0] * 34, lightDir[1] * 34, lightDir[2] * 34];
    const lightVP = mMultiply(
      mOrtho(-20, 20, -20, 20, 4, 80),
      mLookAt(lightPos, [0, 0, 0], [0, 1, 0]));
    const viewProj = mMultiply(camera.proj, camera.view);
    const planes = frustumFromViewProj(viewProj);

    // Group: instanced entities sharing geometry+material draw together.
    const groups = new Map();
    const singles = [];
    for (const e of drawables) {
      if (!sphereInFrustum(planes, e.worldPosition, e.worldRadius)) {
        stats.culled++; continue;
      }
      stats.drawn++;
      if (e.instanced) {
        const key = e.geometry.__id + '|' + e.material.name;
        if (!groups.has(key)) groups.set(key, { geometry: e.geometry, material: e.material, entities: [] });
        groups.get(key).entities.push(e);
      } else {
        singles.push(e);
      }
    }
    const opaqueGroups = [...groups.values()].filter((g) => g.material.opacity >= 1);
    const opaqueSingles = singles.filter((e) => e.material.opacity >= 1);
    const transparent = singles.filter((e) => e.material.opacity < 1)
      .sort((a, b) => {
        const da = Math.hypot(...a.worldPosition.map((v, i) => v - camera.pos[i]));
        const db = Math.hypot(...b.worldPosition.map((v, i) => v - camera.pos[i]));
        return db - da;
      });

    // --- Shadow pass (one directional shadow map) ---
    if (opts.shadows) {
      this.ensureShadowMap(opts.shadowSize || 1024);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
      gl.viewport(0, 0, this.shadowSize, this.shadowSize);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT);
      const drawDepth = (geometry, matrices, instanced) => {
        const entry = this.geometryBuffers(geometry);
        const prog = instanced ? this.depthInst : this.depth;
        gl.useProgram(prog.program);
        gl.uniformMatrix4fv(prog.uniforms.uLightVP, false, lightVP);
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
        if (e.castShadow) drawDepth(e.geometry, [e.worldMatrix], false);
      }
      gl.cullFace(gl.BACK);
    }

    // --- Main cel pass into offscreen target ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneTarget.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clearColor(opts.fogColor[0], opts.fogColor[1], opts.fogColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.shadowTexture) this.ensureShadowMap(512);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);

    const common = { ...opts, lightDir, cameraPos: camera.pos };
    const drawCel = (geometry, material, matrices, instanced) => {
      const entry = this.geometryBuffers(geometry);
      if (opts.outlines && material.outline && material.opacity >= 1) {
        const prog = instanced ? this.outlineInst : this.outline;
        gl.useProgram(prog.program);
        gl.uniformMatrix4fv(prog.uniforms.uView, false, camera.view);
        gl.uniformMatrix4fv(prog.uniforms.uProj, false, camera.proj);
        gl.uniform1f(prog.uniforms.uWidth, material.outlineWidth);
        gl.uniform3fv(prog.uniforms.uColor, material.outlineColor);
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
      const prog = instanced ? this.celInst : this.cel;
      gl.useProgram(prog.program);
      gl.uniformMatrix4fv(prog.uniforms.uView, false, camera.view);
      gl.uniformMatrix4fv(prog.uniforms.uProj, false, camera.proj);
      gl.uniformMatrix4fv(prog.uniforms.uLightVP, false, lightVP);
      this.setMaterial(prog.uniforms, material, common);
      gl.bindVertexArray(instanced ? entry.instVao : entry.vao);
      gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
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
    for (const e of opaqueSingles) drawCel(e.geometry, e.material, [e.worldMatrix], false);

    // Particles (bounded points, additive).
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
    if (transparent.length) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const e of transparent) drawCel(e.geometry, e.material, [e.worldMatrix], false);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // --- Bloom: threshold + separable blur at quarter resolution ---
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.postVao);
    gl.useProgram(this.post.program);
    const u = this.post.uniforms;
    gl.uniform1i(u.uScene, 0);
    gl.uniform1i(u.uBloom, 1);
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
    }

    // --- Composite: bloom + filmic tonemap + grade + vignette ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTarget.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, opts.debugShadow && this.shadowTexture
      ? this.shadowTexture : this.bloomA.texture);
    gl.uniform1i(u.uMode, opts.debugShadow ? 3 : 2);
    gl.uniform1f(u.uBloomStrength, opts.bloom ? (opts.bloomStrength ?? 0.55) : 0);
    gl.uniform1f(u.uExposure, opts.exposure ?? 1.12);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    stats.drawCalls++;
    gl.bindVertexArray(null);
    return stats;
  }
}
