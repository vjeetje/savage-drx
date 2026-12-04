// Modern Multi-Pass WebGL2 Renderer for Savage DRX (Official 1:1 SMDL + .CLIP/.ANIM Skeletal Pipeline)
// Features: 2048x2048 Alpha-Cutout PCF Shadows, 256x256 Upscaled Official S3TC/TGA Texture2DArray + Sobel Normals,
// Silverback Splat Megatexture + Detail Normals, 4-Bone RGBA32F GPU Linear Blend Skinning + Crossfading, HDR Bloom & ACES

import { Mat4 } from '../math.js';
import {
  createPBRTextureArrays,
  createDefaultTerrainTexture,
  createProceduralFXTextureArray,
  loadDRXTextureSheets,
  loadDRXFXTextureArray,
  loadMapTerrainTexture,
  loadMapSplatTexture,
  loadTerrainSplatAtlas,
  DEFAULT_FX_SPRITES,
} from './textures.js';
import {
  buildAllGameMeshes,
  buildTerrainMesh,
  buildTerrainLodChunks,
  buildWaterMesh,
} from './meshes.js';
import { EffectsEngine } from './effects.js';
import { WORLD_HALF, BUILDING_OBB_SPECS, TOD_PRESETS } from '../config.js';

const DEFORM_GLSL = `
uniform highp sampler2D u_animTex;
uniform float u_skinMode;
uniform int u_rigTexelBase;
uniform int u_rigBoneCount;
uniform vec3 u_animFrameA;
uniform vec3 u_animFrameB;
uniform float u_animBlend;

uniform float u_animEnabled;
uniform float u_time;
uniform vec3 u_hipL;
uniform vec3 u_hipR;
uniform vec3 u_shoulderL;
uniform vec3 u_shoulderR;
uniform float u_legPitch;
uniform vec2 u_armLRot;
uniform vec2 u_armRRot;
uniform vec2 u_torsoRot;

vec3 rotX(vec3 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}

vec3 rotY(vec3 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

void evalSkinPose(
  int f0,
  int f1,
  float frac,
  vec3 pos,
  vec3 nrm,
  vec4 boneIdx,
  vec4 boneWeight,
  out vec3 outP,
  out vec3 outN
) {
  outP = vec3(0.0);
  outN = vec3(0.0);
  int maxBone = max(u_rigBoneCount - 1, 0);
  float wSum = 0.0;
  for (int k = 0; k < 4; k++) {
    float w = boneWeight[k];
    if (w > 0.001) {
      int bIdx = clamp(int(boneIdx[k] + 0.5), 0, maxBone);
      int t0 = u_rigTexelBase + (f0 * u_rigBoneCount + bIdx) * 3;
      int t1 = u_rigTexelBase + (f1 * u_rigBoneCount + bIdx) * 3;
      vec4 r0 = mix(
        texelFetch(u_animTex, ivec2(t0 & 1023, t0 >> 10), 0),
        texelFetch(u_animTex, ivec2(t1 & 1023, t1 >> 10), 0),
        frac
      );
      vec4 r1 = mix(
        texelFetch(u_animTex, ivec2((t0 + 1) & 1023, (t0 + 1) >> 10), 0),
        texelFetch(u_animTex, ivec2((t1 + 1) & 1023, (t1 + 1) >> 10), 0),
        frac
      );
      vec4 r2 = mix(
        texelFetch(u_animTex, ivec2((t0 + 2) & 1023, (t0 + 2) >> 10), 0),
        texelFetch(u_animTex, ivec2((t1 + 2) & 1023, (t1 + 2) >> 10), 0),
        frac
      );
      outP += w * vec3(dot(r0.xyz, pos) + r0.w, dot(r1.xyz, pos) + r1.w, dot(r2.xyz, pos) + r2.w);
      outN += w * vec3(dot(r0.xyz, nrm), dot(r1.xyz, nrm), dot(r2.xyz, nrm));
      wSum += w;
    }
  }
  if (wSum < 0.001) {
    outP = pos;
    outN = nrm;
  } else {
    float nLen = length(outN);
    outN = nLen > 1e-5 ? (outN / nLen) : nrm;
  }
}

void deformVertex(
  vec3 pos,
  vec3 nrm,
  float partId,
  vec4 boneIdx,
  vec4 boneWeight,
  mat4 modelMat,
  out vec3 outPos,
  out vec3 outNrm
) {
  outPos = pos;
  outNrm = nrm;

  // Authentic Silverback .clip/.anim 4-bone GPU Linear Blend Skinning + Crossfading
  if (u_skinMode > 0.5 && u_rigBoneCount > 0) {
    vec3 posA;
    vec3 nrmA;
    evalSkinPose(
      int(u_animFrameA.x + 0.5),
      int(u_animFrameA.y + 0.5),
      u_animFrameA.z,
      pos,
      nrm,
      boneIdx,
      boneWeight,
      posA,
      nrmA
    );
    if (u_animBlend < 0.999) {
      vec3 posB;
      vec3 nrmB;
      evalSkinPose(
        int(u_animFrameB.x + 0.5),
        int(u_animFrameB.y + 0.5),
        u_animFrameB.z,
        pos,
        nrm,
        boneIdx,
        boneWeight,
        posB,
        nrmB
      );
      outPos = mix(posB, posA, u_animBlend);
      vec3 mixN = mix(nrmB, nrmA, u_animBlend);
      float mLen = length(mixN);
      outNrm = mLen > 1e-5 ? (mixN / mLen) : nrmA;
    } else {
      outPos = posA;
      outNrm = nrmA;
    }
    return;
  }

  // Subtle wind sway on Newerth tree canopies (partId == 6)
  if (partId > 5.5) {
    float phase = u_time * 1.45 + modelMat[3].x * 0.11 + modelMat[3].z * 0.09;
    float sway = sin(phase) * 0.042 * clamp(pos.y * 0.08, 0.0, 2.4);
    outPos.x += sway;
    outPos.z += sway * 0.65;
    return;
  }

  if (u_animEnabled < 0.5 || partId < 0.5) {
    return;
  }

  if (abs(partId - 2.0) < 0.4) {
    outPos = u_hipL + rotX(pos - u_hipL, u_legPitch);
    outNrm = rotX(nrm, u_legPitch);
    return;
  }
  if (abs(partId - 3.0) < 0.4) {
    outPos = u_hipR + rotX(pos - u_hipR, -u_legPitch);
    outNrm = rotX(nrm, -u_legPitch);
    return;
  }

  vec3 p = pos;
  vec3 n = nrm;
  if (abs(partId - 4.0) < 0.4) {
    vec3 rel = rotX(p - u_shoulderL, u_armLRot.y);
    rel = rotY(rel, u_armLRot.x);
    p = u_shoulderL + rel;
    n = rotY(rotX(n, u_armLRot.y), u_armLRot.x);
  } else if (abs(partId - 5.0) < 0.4) {
    vec3 rel = rotX(p - u_shoulderR, u_armRRot.y);
    rel = rotY(rel, u_armRRot.x);
    p = u_shoulderR + rel;
    n = rotY(rotX(n, u_armRRot.y), u_armRRot.x);
  }

  vec3 waist = 0.5 * (u_hipL + u_hipR);
  vec3 wrel = rotX(p - waist, u_torsoRot.y);
  wrel = rotY(wrel, u_torsoRot.x);
  outPos = waist + wrel;
  outNrm = rotY(rotX(n, u_torsoRot.y), u_torsoRot.x);
}
`;

// --- PASS 1: DIRECTIONAL SHADOW DEPTH SHADER (WITH FOLIAGE ALPHA-CUTOUT & SKELETAL SKINNING) ---
const SHADOW_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_position;
layout(location = 3) in vec4 a_uvMat;
layout(location = 4) in vec4 a_boneIdx;
layout(location = 5) in vec4 a_boneWeight;

uniform mat4 u_model;
uniform mat4 u_lightVP;
${DEFORM_GLSL}

out vec3 v_uvMat;

void main() {
  vec3 animPos;
  vec3 animNrm;
  deformVertex(
    a_position,
    vec3(0.0, 1.0, 0.0),
    a_uvMat.w,
    a_boneIdx,
    a_boneWeight,
    u_model,
    animPos,
    animNrm
  );
  v_uvMat = a_uvMat.xyz;
  gl_Position = u_lightVP * u_model * vec4(animPos, 1.0);
}
`;

const SHADOW_FRAG = `#version 300 es
precision highp float;
precision highp sampler2DArray;

in vec3 v_uvMat;
uniform sampler2DArray u_albedoArray;
uniform float u_alphaCutout;

void main() {
  if (u_alphaCutout > 0.5 && v_uvMat.z >= 0.0) {
    float a = texture(u_albedoArray, v_uvMat).a;
    if (a < 0.35) discard;
  }
}
`;

// --- SKY DOME FULLSCREEN SHADER ---
const SKY_VERT = `#version 300 es
precision highp float;
out vec2 v_ndc;
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_ndc = pos * 2.0 - 1.0;
  gl_Position = vec4(v_ndc, 0.9999, 1.0);
}
`;

const SKY_FRAG = `#version 300 es
precision highp float;
in vec2 v_ndc;
uniform mat4 u_invVP;
uniform vec3 u_camPos;
uniform vec3 u_sunDir;
uniform vec3 u_skyZenith;
uniform vec3 u_skyHorizon;
uniform vec3 u_sunColor;
uniform float u_time;
uniform sampler2D u_skyTex;
uniform float u_skyTexBlend;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outBright;

float hash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float cloudNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash2(i);
  float b = hash2(i + vec2(1.0, 0.0));
  float c = hash2(i + vec2(0.0, 1.0));
  float d = hash2(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
  if (u_skyHorizon.g > 0.85 && u_skyHorizon.r < 0.15 && u_skyHorizon.b < 0.15) {
    outColor = vec4(u_skyHorizon * 0.5, 1.0);
    outBright = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec4 farH = u_invVP * vec4(v_ndc, 1.0, 1.0);
  vec3 worldP = farH.xyz / max(farH.w, 1e-5);
  vec3 V = normalize(worldP - u_camPos);

  float h = clamp(V.y, 0.0, 1.0);
  vec3 sky = mix(u_skyHorizon, u_skyZenith, pow(h, 0.44));

  vec3 L = normalize(u_sunDir);
  float sunDot = max(dot(V, L), 0.0);
  sky += u_sunColor * (pow(sunDot, 3.6) * 0.24 + pow(sunDot, 14.0) * 0.42);
  float sunDisc = smoothstep(0.9982, 0.9995, sunDot);
  sky += u_sunColor * sunDisc * 2.4;

  if (u_skyTexBlend > 0.01) {
    float az = fract(atan(V.z, V.x) / 6.2831853 + 0.5 + u_time * 0.0012);
    float sv = clamp(1.0 - pow(h, 0.72) * 1.42, 0.01, 0.99);
    vec3 texSky = texture(u_skyTex, vec2(az, sv)).rgb;
    float fogBand = smoothstep(0.0, 0.14, h);
    float zenithPeak = max(u_skyZenith.r, max(u_skyZenith.g, u_skyZenith.b));
    vec3 skyTint = zenithPeak < 0.45
      ? mix(u_skyHorizon * 0.95, u_skyZenith * 1.45, smoothstep(0.0, 0.55, h))
      : mix(vec3(1.0), u_skyHorizon * 1.10, 0.25);
    vec3 domeCol = mix(u_skyHorizon, texSky * skyTint, fogBand);
    sky = mix(sky, domeCol, u_skyTexBlend);
  } else if (V.y > 0.04) {
    vec2 cloudUV = V.xz / (V.y + 0.18) * 1.4 + vec2(u_time * 0.012, u_time * 0.006);
    float c = cloudNoise(cloudUV) * 0.65 + cloudNoise(cloudUV * 2.3) * 0.35;
    float mask = smoothstep(0.52, 0.85, c) * smoothstep(0.04, 0.25, V.y);
    sky = mix(sky, mix(u_skyHorizon * 1.15, vec3(0.98, 0.97, 0.95), 0.65), mask * 0.52);
  }

  outColor = vec4(sky * 0.5, 1.0);
  // Only bloom the tight sun disc itself — never wash the entire bright sky dome in white bloom!
  outBright = vec4(u_sunColor * sunDisc * 0.72, 1.0);
}
`;

// --- PASS 2: PBR / NORMAL-MAPPED / SHADOW-MAPPED WORLD SHADER ---
const WORLD_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec3 a_color;
layout(location = 3) in vec4 a_uvMat;
layout(location = 4) in vec4 a_boneIdx;
layout(location = 5) in vec4 a_boneWeight;

uniform mat4 u_model;
uniform mat4 u_vp;
uniform mat4 u_lightVP;
${DEFORM_GLSL}

out vec3 v_worldPos;
out vec3 v_normal;
out vec3 v_color;
out vec3 v_uvMat;
out vec4 v_shadowCoord;

void main() {
  vec3 animPos;
  vec3 animNrm;
  deformVertex(
    a_position,
    a_normal,
    a_uvMat.w,
    a_boneIdx,
    a_boneWeight,
    u_model,
    animPos,
    animNrm
  );

  vec4 wp = u_model * vec4(animPos, 1.0);
  v_worldPos = wp.xyz;
  v_normal = normalize(mat3(u_model) * animNrm);
  v_color = a_color;
  v_uvMat = a_uvMat.xyz;
  v_shadowCoord = u_lightVP * wp;
  gl_Position = u_vp * wp;
}
`;

const WORLD_FRAG = `#version 300 es
precision highp float;
precision highp sampler2DArray;

in vec3 v_worldPos;
in vec3 v_normal;
in vec3 v_color;
in vec3 v_uvMat;
in vec4 v_shadowCoord;

uniform sampler2DArray u_albedoArray;
uniform sampler2DArray u_normalArray;
uniform sampler2D u_shadowMap;
uniform sampler2D u_terrainMap;
uniform sampler2DArray u_splatTiles;
uniform sampler2D u_splatCtrl;
uniform sampler2D u_terrainCm;

uniform vec3 u_camPos;
uniform vec3 u_focusPos;
uniform vec3 u_sunDir;
uniform vec3 u_sunColor;
uniform vec3 u_backFillColor;
uniform float u_ambientBoost;
uniform float u_hasTodTerLights;
uniform vec3 u_terAmbient;
uniform vec3 u_terLight0Color;
uniform vec3 u_terLight0Dir;
uniform vec3 u_terLight1Color;
uniform vec3 u_terLight1Dir;
uniform vec3 u_fogColor;
uniform vec3 u_waterColor;
uniform float u_waterLevel;
uniform float u_hasWater;
uniform float u_hasTerrainMap;
uniform float u_hasTerrainSplat;
uniform vec2 u_splatGrid;
uniform float u_splatLayerCount;
uniform float u_worldHalf;
uniform float u_time;
uniform float u_shadowsEnabled;
uniform float u_shadowTexelSize;
uniform float u_fogScale;
uniform vec2 u_fogRange;

uniform vec3 u_tint;
uniform float u_tintMix;
uniform float u_emissive;
uniform float u_alpha;
uniform float u_isOfficial;
uniform float u_alphaCutout;
uniform float u_hdSkinMode;
uniform sampler2D u_hdAlbedo;
uniform sampler2D u_hdNormal;
uniform sampler2D u_hdOrm;
uniform sampler2D u_hdEye;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outBright;

vec3 perturbNormal(vec3 N, vec2 uv, vec3 mapN) {
  vec3 dp1 = dFdx(v_worldPos);
  vec3 dp2 = dFdy(v_worldPos);
  vec2 duv1 = dFdx(uv);
  vec2 duv2 = dFdy(uv);

  vec3 dp2perp = cross(dp2, N);
  vec3 dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float lenSq = max(dot(T, T), dot(B, B));
  if (lenSq < 1e-18) return N;
  float invmax = inversesqrt(lenSq);
  mat3 TBN = mat3(T * invmax, B * invmax, N);
  return normalize(TBN * mapN);
}

float samplePCFShadow(vec4 sc, float ndotl) {
  if (u_shadowsEnabled < 0.5) return 1.0;
  vec3 proj = sc.xyz / max(sc.w, 1e-5);
  vec2 ndcAbs = abs(proj.xy);
  proj = proj * 0.5 + 0.5;
  if (proj.x <= 0.004 || proj.x >= 0.996 || proj.y <= 0.004 || proj.y >= 0.996 || proj.z > 0.998) {
    return 1.0;
  }
  float edgeFade = smoothstep(0.985, 0.35, max(ndcAbs.x, ndcAbs.y)) * smoothstep(0.995, 0.80, proj.z);
  if (edgeFade <= 0.001) return 1.0;

  float texel = u_shadowTexelSize > 0.0 ? u_shadowTexelSize : (1.0 / 4096.0);
  float bias = max(3.2 * texel * (1.0 - ndotl), 1.15 * texel);
  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float baseAng = ign * 6.2831853;
  float spread = texel * 2.15;
  float lit = 0.0;
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float r = sqrt((fi + 0.5) / 12.0) * spread;
    float theta = fi * 2.3999632 + baseAng;
    vec2 offset = vec2(cos(theta), sin(theta)) * r;
    float closest = texture(u_shadowMap, proj.xy + offset).r;
    lit += (proj.z - bias <= closest) ? 1.0 : 0.0;
  }
  float softShadow = mix(0.36, 1.0, lit / 12.0);
  return mix(1.0, softShadow, edgeFade);
}

void main() {
  vec3 geomN = normalize(gl_FrontFacing ? v_normal : -v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);
  vec3 L = normalize(u_sunDir);
  float matId = v_uvMat.z;
  float focusDist = length(v_worldPos - u_focusPos);
  float nearDetail = 1.0 - smoothstep(6.0, 44.0, focusDist);
  float veryNearDetail = 1.0 - smoothstep(2.0, 18.0, focusDist);

  // Animated Reflective Water Plane (matId < -2.5)
  if (matId < -2.5) {
    vec2 wuv1 = v_worldPos.xz * 0.065 + vec2(u_time * 0.04, u_time * 0.025);
    vec2 wuv2 = v_worldPos.xz * 0.095 - vec2(u_time * 0.03, u_time * 0.045);
    vec3 n1 = texture(u_normalArray, vec3(wuv1, 4.0)).xyz * 2.0 - 1.0;
    vec3 n2 = texture(u_normalArray, vec3(wuv2, 1.0)).xyz * 2.0 - 1.0;
    vec3 WN = normalize(vec3((n1.x + n2.x) * 0.32, 1.0, (n1.y + n2.y) * 0.32));

    float fresnel = pow(1.0 - max(dot(WN, V), 0.0), 3.5);
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(WN, H), 0.0), 96.0) * 1.35;
    vec3 waterCol = mix(u_waterColor, u_fogColor * 1.15, clamp(fresnel * 0.72, 0.0, 0.85));
    waterCol += u_sunColor * spec;

    float fogStart = u_fogRange.x >= 0.0 ? u_fogRange.x : u_worldHalf * 0.75;
    float fogSpan = u_fogRange.y > 1.0 ? u_fogRange.y : u_worldHalf * 1.6;
    float dist = length(v_worldPos - u_camPos) * (u_fogRange.x >= 0.0 ? 1.0 : u_fogScale);
    float linWaterF = clamp((dist - fogStart) / fogSpan, 0.0, 1.0);
    float fogF = clamp(pow(linWaterF, 1.35) * 0.80, 0.0, 0.80);
    vec3 finalWater = mix(waterCol, u_fogColor, fogF);

    outColor = vec4(finalWater * 0.5, 0.78);
    outBright = vec4(max(finalWater - vec3(1.05), vec3(0.0)) * 0.5, 1.0);
    return;
  }

  vec3 texAlbedo;
  vec3 rawSplatRgb = vec3(1.0);
  vec3 rawCmRgb = vec3(1.0);
  vec3 mapNormalTS;
  float roughness = 0.65;
  float texAlpha = 1.0;

  if (matId < -0.5) {
    vec2 tuv = v_uvMat.xy;
    vec3 grassAlb = texture(u_albedoArray, vec3(tuv, 0.0)).rgb;
    vec4 grassNrm = texture(u_normalArray, vec3(tuv, 0.0));
    vec3 rockAlb  = texture(u_albedoArray, vec3(tuv * 0.75, 1.0)).rgb;
    vec4 rockNrm  = texture(u_normalArray, vec3(tuv * 0.75, 1.0));

    // Close-proximity high-resolution detail octaves (~3.3m mid-grain & ~1.0m micro-blade/stone relief)
    // Strongly active around the controlled character (u_focusPos) and attenuated at distance!
    vec3 grassMidAlb = texture(u_albedoArray, vec3(tuv * 3.5, 0.0)).rgb;
    vec4 grassMidNrm = texture(u_normalArray, vec3(tuv * 3.5, 0.0));
    vec3 rockMidAlb  = texture(u_albedoArray, vec3(tuv * 3.1, 1.0)).rgb;
    vec4 rockMidNrm  = texture(u_normalArray, vec3(tuv * 3.1, 1.0));
    vec3 fineMicroAlb = texture(u_albedoArray, vec3(tuv * 11.2, 0.0)).rgb;
    vec3 fineMicroNrm = texture(u_normalArray, vec3(tuv * 11.2, 0.0)).xyz * 2.0 - 1.0;

    float slope = clamp(1.0 - geomN.y, 0.0, 1.0);
    float rockWeight = smoothstep(0.15, 0.42, slope);
    vec4 blendedN = mix(grassNrm, rockNrm, rockWeight);
    vec4 midN = mix(grassMidNrm, rockMidNrm, rockWeight);
    float detailBlend = mix(0.92, 1.0, nearDetail);
    float microBlend = mix(0.90, 1.0, veryNearDetail);
    blendedN = mix(blendedN, normalize(vec4(mix(blendedN.xyz, midN.xyz, 0.58), blendedN.a)), detailBlend * 0.85);

    if (u_hasTerrainSplat > 0.5) {
      // Native WebGL2 2-layer Silverback .sm/.sm2/.am/.cm GPU per-tile splat shader (official 128x128 .s2g tiles)
      vec2 mapUv = clamp((v_worldPos.xz + u_worldHalf) / (2.0 * u_worldHalf), 0.001, 0.999);
      // Silverback .s2g terrain tiles use inverted U and bottom-up V (proven across dirtTop/dirtbottom/dirtright/roadTRcorner/roadLRcorner)
      vec2 tileUv = vec2((1.0 - mapUv.x) * u_splatGrid.x, (1.0 - mapUv.y) * u_splatGrid.y);
      vec2 dUvDx = dFdx(tileUv);
      vec2 dUvDy = dFdy(tileUv);
      vec4 spCtrl = texture(u_splatCtrl, mapUv);
      vec4 cmAm = texture(u_terrainCm, mapUv);
      float maxL = max(0.0, u_splatLayerCount - 1.0);
      float idx1 = min(floor(spCtrl.r * 255.0 + 0.5), maxL);
      float idx2 = floor(spCtrl.g * 255.0 + 0.5);
      vec3 c1 = textureGrad(u_splatTiles, vec3(tileUv, idx1), dUvDx, dUvDy).rgb;
      vec3 splatRgb = c1;
      if (idx2 < 250.0 && cmAm.a > 0.004) {
        vec3 c2 = textureGrad(u_splatTiles, vec3(tileUv, min(idx2, maxL)), dUvDx, dUvDy).rgb;
        splatRgb = mix(c1, c2, cmAm.a);
      }
      rawSplatRgb = splatRgb;
      rawCmRgb = cmAm.rgb;
      // Separate tile albedo (1.25 contrast) from baked .cm lightmap with sky-ambient shadow floor + steep-cliff rock bounce
      vec3 tileLin = pow(max(splatRgb, vec3(0.001)), vec3(1.25));
      vec3 cmLift = clamp(cmAm.rgb * 0.86 + vec3(0.12), vec3(0.001), vec3(1.0));
      vec3 cmLin = pow(cmLift, vec3(1.82));
      if (u_fogColor.g > 0.85 && u_fogColor.r < 0.15 && u_fogColor.b < 0.15) {
        texAlbedo = clamp(splatRgb * cmAm.rgb, vec3(0.0), vec3(1.0));
      } else {
        // Authentic Silverback64 .s2g splat * .cm lightmap without procedural cliffBounce bias
        texAlbedo = clamp(tileLin * cmLin * 0.548, vec3(0.0), vec3(1.0));
      }
    } else if (u_hasTerrainMap > 0.5) {
      // Official Silverback .sm/.sm2/.am/.cm Baked Terrain Megatexture + Uniform High-Detail Multi-Octave Relief
      vec2 mapUv = clamp((v_worldPos.xz + u_worldHalf) / (2.0 * u_worldHalf), 0.001, 0.999);
      vec3 megaCol = texture(u_terrainMap, mapUv).rgb;
      if (u_fogColor.g > 0.85 && u_fogColor.r < 0.15 && u_fogColor.b < 0.15) {
        texAlbedo = megaCol;
      } else {
        vec3 midDetailTex = mix(grassMidAlb, rockMidAlb, rockWeight);
        float midGrain = clamp(dot(midDetailTex, vec3(0.333)) * 1.62, 0.62, 1.38);

        float dirtness = clamp((megaCol.r - megaCol.g) * 4.2, 0.0, 1.0);
        vec3 highFreqTex = mix(midDetailTex, rockMidAlb * vec3(0.95, 0.84, 0.68), dirtness * 0.65);
        vec3 microSharp = mix(fineMicroAlb, rockMidAlb, dirtness * 0.55);
        // Preserve authentic terrain colormap brightness across green grass, tan wheat, and dirt roads
        vec3 lumaMod = vec3(clamp(dot(highFreqTex, vec3(0.333)) * 1.92, 0.72, 1.32));
        vec3 chromaDetail = clamp((highFreqTex / max(0.24, dot(highFreqTex, vec3(0.333)))) * lumaMod, vec3(0.68), vec3(1.36));
        vec3 texDetail = mix(lumaMod, chromaDetail, dirtness * 0.85 + rockWeight * 0.55);
        vec3 closeChroma = mix(megaCol, megaCol * texDetail, 0.58);
        vec3 nearCol = closeChroma * mix(0.78, 1.26, (midGrain - 0.62) / 0.76);
        nearCol *= mix(1.0, mix(0.80, 1.22, (dot(microSharp, vec3(0.333)) - 0.42) / 0.45), microBlend * 0.92);
        vec3 farCol = nearCol;
        texAlbedo = mix(farCol, nearCol, detailBlend);
        if (rockWeight > 0.25) {
          vec3 rockTint = mix(megaCol, vec3(0.39, 0.40, 0.41), 0.32);
          vec3 rockDetail = mix(rockAlb, rockMidAlb, detailBlend * 0.78) * rockTint * 1.65;
          texAlbedo = mix(texAlbedo, rockDetail, (rockWeight - 0.25) * 0.56);
        }
        // Match Silverback OpenGL 1.x deeper linear-contrast terrain reflectance (prevents washed-out sRGB double-lift)
        texAlbedo = pow(max(texAlbedo, vec3(0.001)), vec3(1.34)) * 0.90;
      }
    } else {
      vec3 baseGrass = mix(grassAlb, rockAlb, rockWeight);
      vec3 detailGrass = mix(baseGrass, mix(grassMidAlb, rockMidAlb, rockWeight), 0.48);
      detailGrass *= mix(1.0, 0.86 + 0.28 * dot(fineMicroAlb, vec3(0.333)), microBlend);
      texAlbedo = detailGrass;
      if (matId < -1.85) {
        vec3 padAlb = texture(u_albedoArray, vec3(tuv * (1.2 + nearDetail * 1.8), 2.0)).rgb;
        vec4 padNrm = texture(u_normalArray, vec3(tuv * (1.2 + nearDetail * 1.8), 2.0));
        texAlbedo = mix(texAlbedo, padAlb, 0.80);
        blendedN = mix(blendedN, padNrm, 0.80);
      } else if (matId < -1.45) {
        vec3 roadAlb = texture(u_albedoArray, vec3(tuv * 0.9, 1.0)).rgb * vec3(0.86, 0.72, 0.56);
        vec4 roadNrm = texture(u_normalArray, vec3(tuv * 0.9, 1.0));
        texAlbedo = mix(texAlbedo, roadAlb, 0.76);
        blendedN = mix(blendedN, roadNrm, 0.76);
      }
      texAlbedo *= v_color * 1.35;
    }

    if (u_hasWater > 0.5) {
      float shore = 1.0 - smoothstep(u_waterLevel - 0.3, u_waterLevel + 1.15, v_worldPos.y);
      texAlbedo = mix(texAlbedo, vec3(0.36, 0.33, 0.26), shore * 0.55);
      roughness = mix(blendedN.a, 0.24, shore * 0.70);
    } else {
      roughness = blendedN.a;
    }
    vec3 baseTS = blendedN.xyz * 2.0 - 1.0;
    baseTS.xy = baseTS.xy * mix(0.62, 1.62, detailBlend) + fineMicroNrm.xy * (0.58 * microBlend);
    mapNormalTS = normalize(baseTS);
  } else if (u_hdSkinMode > 0.5) {
    vec2 uv = v_uvMat.xy;
    if (matId < 0.5) {
      vec3 eyeRgb = texture(u_hdEye, uv).rgb;
      vec3 eyeCol = pow(max(eyeRgb * v_color, vec3(0.001)), vec3(1.18));
      texAlbedo = mix(eyeCol, eyeCol * (u_tint * 1.38 + vec3(0.14)), u_tintMix);
      mapNormalTS = vec3(0.0, 0.0, 1.0);
      roughness = 0.14;
    } else {
      vec3 hdRgb = texture(u_hdAlbedo, uv).rgb;
      vec3 hdNrm = texture(u_hdNormal, uv).xyz * 2.0 - 1.0;
      vec3 hdOrm = texture(u_hdOrm, uv).rgb;
      float cavAo = mix(0.65, 1.0, hdOrm.r);
      vec3 skinCol = pow(max(hdRgb * v_color * cavAo, vec3(0.001)), vec3(1.18)) * 1.04;
      texAlbedo = mix(skinCol, skinCol * (u_tint * 1.38 + vec3(0.14)), u_tintMix);
      hdNrm.xy *= mix(0.72, 1.15, nearDetail);
      mapNormalTS = normalize(hdNrm);
      roughness = clamp(hdOrm.g, 0.18, 0.94);
    }
  } else {
    vec2 uv = v_uvMat.xy;
    vec4 rawSample = texture(u_albedoArray, vec3(uv, matId));
    texAlpha = rawSample.a;
    if (u_alphaCutout > 0.5 && rawSample.a < 0.35) {
      discard;
    }
    vec4 rawNrm = texture(u_normalArray, vec3(uv, matId));
    if (u_isOfficial > 0.5) {
      // Authentic 1:1 full-color Savage DRX skin texture with higher close-proximity micro-contrast & normal relief
      vec3 microSurf = texture(u_albedoArray, vec3(uv * 4.0, matId)).rgb;
      float closeSharp = mix(1.0, clamp(0.90 + dot(microSurf, vec3(0.11)), 0.88, 1.14), veryNearDetail * 0.65);
      vec3 skinCol = pow(max(rawSample.rgb * v_color, vec3(0.001)), vec3(1.18)) * 0.96 * closeSharp;
      vec3 teamHighlighted = mix(skinCol, skinCol * (u_tint * 1.38 + vec3(0.14)), u_tintMix);
      texAlbedo = teamHighlighted;
    } else {
      vec3 detailFactor = mix(vec3(1.0), rawSample.rgb * 1.85, 0.52);
      vec3 baseTint = mix(v_color, u_tint, u_tintMix);
      texAlbedo = baseTint * detailFactor;
    }
    vec3 nts = rawNrm.xyz * 2.0 - 1.0;
    nts.xy *= mix(0.68, 1.32, nearDetail);
    mapNormalTS = normalize(nts);
    roughness = rawNrm.a;
  }

  vec3 N = perturbNormal(geomN, v_uvMat.xy, mapNormalTS);
  float ndotl = max(dot(N, L), 0.0);
  float shadow = samplePCFShadow(v_shadowCoord, max(dot(geomN, L), 0.0));

  bool isChroma = (u_fogColor.g > 0.85 && u_fogColor.r < 0.15 && u_fogColor.b < 0.15);
  float hemi = 0.5 + 0.5 * N.y;
  // Silverback two-light .tod contrast: keep dark-fog maps readable while preserving authentic shadow depth
  vec3 hemiTop = isChroma ? vec3(0.40, 0.41, 0.44) : clamp(u_fogColor * 0.50, vec3(0.28, 0.29, 0.31), vec3(0.47, 0.48, 0.50));
  vec3 ambient = mix(vec3(0.27, 0.28, 0.29), hemiTop, hemi) * u_ambientBoost;
  vec3 todBackFill = u_backFillColor * (0.25 + 0.75 * max(-dot(N, L), 0.0));
  float isTerrain = matId < -0.5 ? 1.0 : 0.0;
  float rim = isChroma ? 0.0 : pow(1.0 - max(dot(N, V), 0.0), 3.4) * (isTerrain > 0.5 ? 0.022 : 0.05);

  vec3 H = normalize(L + V);
  float shininess = mix(92.0, 10.0, roughness);
  float specStrength = mix(0.78, 0.08, roughness);
  float spec = pow(max(dot(N, H), 0.0), shininess) * specStrength * shadow * (isTerrain > 0.5 ? 0.35 : 1.0);

  float ambScale = isTerrain > 0.5 ? 0.75 : 0.76;
  // Terrain .cm already bakes mountain self-occlusion; keep crisp cast shadows while avoiding crushed hillsides (Silverback OpenGL 1.x)
  float effShadow = (isTerrain > 0.5 && u_hasTerrainSplat > 0.5) ? mix(0.40, 1.0, shadow) : shadow;
  vec3 pbrLight = ambient * ambScale + todBackFill * 0.65 + u_sunColor * ndotl * 1.08 * effShadow + vec3(u_emissive);
  if (isTerrain > 0.5 && u_hasTerrainSplat > 0.5 && u_hasTodTerLights > 0.5 && !isChroma) {
    // Official Silverback OpenGL 1.x per-map .cfg/.tod two-light directional chromaticity (slope-luma neutral, zero double-darkening)
    float terNdotL0 = max(dot(geomN, u_terLight0Dir), 0.0);
    float terNdotL1 = max(dot(geomN, u_terLight1Dir), 0.0);
    vec3 todClamped = clamp(
      u_terAmbient
      + u_terLight0Color * terNdotL0 * effShadow
      + u_terLight1Color * terNdotL1,
      vec3(0.05),
      vec3(1.0)
    );
    float todLuma = max(0.20, dot(todClamped, vec3(0.299, 0.587, 0.114)));
    vec3 todChroma = clamp(todClamped / todLuma, vec3(0.72), vec3(1.28));
    pbrLight = mix(pbrLight, pbrLight * todChroma, 0.34);
  }
  vec3 lit = (isChroma && matId < -0.5)
    ? texAlbedo * (0.72 + 0.28 * shadow)
    : texAlbedo * pbrLight
      + u_sunColor * spec
      + u_fogColor * rim;
  if (matId >= -0.5 && u_isOfficial > 0.5 && texAlbedo.r > texAlbedo.g * 1.55 && texAlbedo.r > 0.34 && u_emissive > 0.03) {
    lit += texAlbedo * vec3(1.15, 0.42, 0.14) * (u_emissive * 7.5);
  }

  float fogStart = u_fogRange.x >= 0.0 ? u_fogRange.x : u_worldHalf * 0.78;
  float fogSpan = u_fogRange.y > 1.0 ? u_fogRange.y : u_worldHalf * 1.65;
  float dist = length(v_worldPos - u_camPos) * (u_fogRange.x >= 0.0 ? 1.0 : u_fogScale);
  float linFog = clamp((dist - fogStart) / fogSpan, 0.0, 1.0);
  // Keep authentic 0.94 dense white mist on bright fog maps (e.g. moss) while preserving distant mountain texture on dark twilight maps (e.g. dryhills)
  float fogLuma = dot(u_fogColor, vec3(0.299, 0.587, 0.114));
  float fogMax = u_fogRange.x >= 0.0 ? mix(0.62, 0.94, smoothstep(0.35, 0.85, fogLuma)) : 0.78;
  float fogFactor = isChroma ? 0.0 : clamp(pow(linFog, 1.35) * fogMax, 0.0, fogMax);
  vec3 finalRgb = mix(lit, u_fogColor, fogFactor);
  float outAlpha = u_alpha;
  if (u_isOfficial > 0.5 && u_alpha < 0.98) {
    // Official additive water/steam/glow meshes (mat_fog 0 in t_1_steam.mat):
    // preserve texture alpha & avoid mixing u_fogColor into transparent black texels!
    finalRgb = texAlbedo * (1.0 + u_emissive * 0.85) * (1.0 - fogFactor * 0.45);
    outAlpha = u_alpha * texAlpha;
  }

  outColor = vec4(clamp(finalRgb * 0.5, 0.0, 1.0), outAlpha);
  vec3 bloomContrib = max(finalRgb - vec3(0.98), vec3(0.0)) + texAlbedo * max(u_emissive - 0.28, 0.0);
  outBright = vec4(clamp(bloomContrib * 0.5, 0.0, 1.0), 1.0);
}
`.replace('padNrmOr(roadNrm)', 'roadNrm');

// --- PASS 2B: BATCHED SILVERBACK BILLBOARD PARTICLES, RIBBON TRAILS & WEAPON BEAMS ---
const FX_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_uvLayer;
layout(location = 2) in vec4 a_color;

uniform mat4 u_vp;
out vec3 v_uvLayer;
out vec4 v_color;

void main() {
  v_uvLayer = a_uvLayer;
  v_color = a_color;
  gl_Position = u_vp * vec4(a_pos, 1.0);
}
`;

const FX_FRAG = `#version 300 es
precision highp float;
precision mediump sampler2DArray;

in vec3 v_uvLayer;
in vec4 v_color;

uniform sampler2DArray u_fxArray;
uniform float u_isAdditive;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outBright;

void main() {
  vec2 uv = vec2(
    v_uvLayer.x > 1.001 ? fract(v_uvLayer.x) : clamp(v_uvLayer.x, 0.004, 0.996),
    clamp(v_uvLayer.y, 0.004, 0.996)
  );
  vec4 tex = texture(u_fxArray, vec3(uv, v_uvLayer.z));
  float alpha = tex.a * v_color.a;
  if (alpha < 0.008) discard;
  vec3 rgb = tex.rgb * v_color.rgb;
  outColor = vec4(clamp(rgb * 0.5, 0.0, 1.0), clamp(alpha, 0.0, 1.0));
  vec3 bloom = u_isAdditive > 0.5 ? rgb * alpha * 0.68 : vec3(0.0);
  outBright = vec4(clamp(bloom * 0.5, 0.0, 1.0), clamp(alpha, 0.0, 1.0));
}
`;

// --- PASS 3: SEPARABLE GAUSSIAN BLOOM BLUR ---
const POST_VERT = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

const BLUR_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_dir;
out vec4 outColor;
void main() {
  vec3 sum = texture(u_tex, v_uv).rgb * 0.227027;
  sum += texture(u_tex, v_uv + u_dir * 1.384615).rgb * 0.316216;
  sum += texture(u_tex, v_uv - u_dir * 1.384615).rgb * 0.316216;
  sum += texture(u_tex, v_uv + u_dir * 3.230769).rgb * 0.070270;
  sum += texture(u_tex, v_uv - u_dir * 3.230769).rgb * 0.070270;
  outColor = vec4(sum, 1.0);
}
`;

// --- PASS 4: ACES FILMIC TONE MAPPING & COMPOSITE ---
const COMPOSITE_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_sceneTex;
uniform sampler2D u_bloomTex;
uniform float u_bloomStrength;
out vec4 outColor;

vec3 acesToneMap(vec3 x) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec3 hdr = texture(u_sceneTex, v_uv).rgb * 2.0;
  vec3 bloom = texture(u_bloomTex, v_uv).rgb * 2.0;
  vec3 combined = hdr + bloom * u_bloomStrength;

  vec3 mapped = mix(clamp(combined, 0.0, 1.0), acesToneMap(combined), 0.30);
  vec2 dv = v_uv - vec2(0.5);
  float vig = 1.0 - dot(dv, dv) * 0.07;
  vec3 gamma = pow(clamp(mapped * vig, 0.0, 1.0), vec3(1.0 / 1.12));
  outColor = vec4(gamma, 1.0);
}
`;

const DEFAULT_SHADOW_SIZE = 4096;

export class Renderer3D {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: true });
    if (!gl) {
      throw new Error('WebGL2 is required to run Savage DRX.');
    }
    this.gl = gl;
    this.quality = 'ultra'; // 'ultra' | 'performance'
    const rawMaxTex = gl.MAX_TEXTURE_SIZE !== undefined ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 4096;
    const maxTexSize = typeof rawMaxTex === 'number' && rawMaxTex >= 512 ? rawMaxTex : 4096;
    this.shadowSize = globalThis.__SAVAGE_FAST_TEST
      ? Math.min(1024, maxTexSize)
      : Math.min(DEFAULT_SHADOW_SIZE, maxTexSize);
    this.effectsEngine = new EffectsEngine();
    this._interpAlpha = 1.0;
    this._poseScratch = { x: 0, y: 0, z: 0, yaw: 0, animTime: 0 };

    this.shadowProg = this._createProgram(SHADOW_VERT, SHADOW_FRAG);
    this.skyProg = this._createProgram(SKY_VERT, SKY_FRAG);
    this.worldProg = this._createProgram(WORLD_VERT, WORLD_FRAG);
    this.fxProg = this._createProgram(FX_VERT, FX_FRAG);
    this.blurProg = this._createProgram(POST_VERT, BLUR_FRAG);
    this.compProg = this._createProgram(POST_VERT, COMPOSITE_FRAG);
    this.emptyVao = gl.createVertexArray();

    this._cacheUniformLocations();

    const pbr = createPBRTextureArrays(gl);
    this.albedoArray = pbr.albedoTex;
    this.normalArray = pbr.normalTex;
    const procFx = createProceduralFXTextureArray(gl);
    this.fxTexArray = procFx.fxTex;
    this.fxSprites = procFx.spriteMap;
    this.terrainTex = createDefaultTerrainTexture(gl);
    this.hasTerrainMap = false;
    this.officialAssetsLoaded = false;

    this.animTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.animTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      3,
      1,
      0,
      gl.RGBA,
      gl.FLOAT,
      new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.vertexAttrib4f(4, 0, 0, 0, 0);
    gl.vertexAttrib4f(5, 1, 0, 0, 0);

    this.gpuRigs = {};
    this.gpuMeshes = {};
    this.drxModels = {};
    this.hdNomadEnabled = false;
    this.hdNomadReady = false;
    this.hdNomadMesh = null;
    this.hdNomadTextures = null;
    this._hdNomadPromise = null;
    this.drxRigs = {};
    this.drxBuildingRigs = {};
    this.drxBuildingAnims = {};
    this.drxWeaponAnims = {};
    this.drxAttachments = {};
    this.drxAttachmentMeta = {};
    this.drxProjectiles = {};
    this.drxProjectileMeta = {};
    this.customS2ZMeshes = {};
    this._initFXBatchBuffers();

    const built = buildAllGameMeshes();
    for (const [rigKey, rigData] of Object.entries(built.rigs)) {
      this.gpuRigs[rigKey] = {
        hipX: rigData.hipX,
        hipY: rigData.hipY,
        shoulderX: rigData.shoulderX,
        shoulderY: rigData.shoulderY,
        torso: this._uploadMesh(rigData.torso, false),
        legL: this._uploadMesh(rigData.legL, false),
        legR: this._uploadMesh(rigData.legR, false),
        armL: this._uploadMesh(rigData.armL, false),
        armR: this._uploadMesh(rigData.armR, false),
      };
    }
    for (const [mKey, mData] of Object.entries(built.staticMeshes)) {
      this.gpuMeshes[mKey] = this._uploadMesh(mData, false);
    }

    this.terrainVao = null;
    this.terrainLodChunks = [];
    this.waterVao = null;
    this.terrainTexCache = new Map();
    this.splatTexCache = new Map();
    this.splatTileArray = this.albedoArray;
    this.splatLayerCount = 1;
    this.splatCtrlTex = this.terrainTex;
    this.terrainCmTex = this.terrainTex;
    this.splatGrid = [64, 64];
    this.hasTerrainSplat = false;
    this._splatAtlasReady = false;
    this._splatAtlasPromise =
      typeof loadTerrainSplatAtlas === 'function'
        ? Promise.resolve(loadTerrainSplatAtlas(gl))
            .then((res) => {
              if (res && res.tex && res.layerCount > 0) {
                this.splatTileArray = res.tex;
                this.splatLayerCount = res.layerCount;
                this._splatAtlasReady = true;
              }
              return this._splatAtlasReady;
            })
            .catch(() => false)
        : Promise.resolve(false);
    this.lastTerrainLodStats = null;
    this.lastBuildingAnimStats = { clipAnimated: 0, idleAnimated: 0, fxEmitters: 0 };
    this.lastWeaponFxStats = { blaze1PQuads: 0, blaze3PQuads: 0, activeWeaponKey: null };

    this.shadowFbo = this._createShadowFbo();
    this.sceneFbo = null;
    this.bloomFboA = null;
    this.bloomFboB = null;
    this.fboW = 0;
    this.fboH = 0;

    this.projMat = Mat4.create();
    this.viewMat = Mat4.create();
    this.vpMat = Mat4.create();
    this.invVpMat = Mat4.create();
    this.lightProjMat = Mat4.create();
    this.lightViewMat = Mat4.create();
    this.lightVPMat = Mat4.create();
    this.modelMat = Mat4.create();
    this.partLocalMat = Mat4.create();
    this.partWorldMat = Mat4.create();
    this.torsoWorldMat = Mat4.create();
    this.fpProjMat = Mat4.create();
    this.identMat = Mat4.create();

    this.sunDir = [0.52, 0.86, 0.36];
    this.todPreset = 'noon';
    this.todState = TOD_PRESETS.noon;
    this.showFoliage = true;
    this.showWeather = true;
    this.weatherType = 'snow';
    this.weatherParticles = [];
    this.lastWeatherParticleCount = 0;
    this.camPos = { x: 0, y: 30, z: 30 };
    this.width = 1280;
    this.height = 720;

    this.frustumPlanes = new Float32Array(24);
    this.shadowFrustumPlanes = new Float32Array(24);
    this._propBuckets = new Map();
    this._shadowPropBuckets = new Map();
    this._attEpoch = 1;
    this._hasModularAttachments = false;

    this.renderScale = 1.0;
    this.adaptiveQuality = true;
    this.emaFrameMs = 12.0;
    this.shadowFrameInterval = 1;
    this._frameCounter = 0;
    this._adaptiveCooldown = 0;
    this._shadowRenderedOnce = false;
    this._resizeDirty = true;
    this._lastAppliedScale = 0;
    this._lastQuality = this.quality;
    this._drawCallsThisFrame = 0;
    this.lastRenderStats = {
      drawCalls: 0,
      visibleChunks: 0,
      culledChunks: 0,
      visibleProps: 0,
      culledProps: 0,
      renderScale: 1.0,
      shadowUpdated: false,
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => {
        this._resizeDirty = true;
      });
    }

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  applyTodPreset(presetId = 'noon', mapDef = null) {
    const key = typeof presetId === 'string' && TOD_PRESETS[presetId] ? presetId : 'noon';
    const preset = TOD_PRESETS[key] || TOD_PRESETS.noon;
    this.todPreset = key;
    this.todState = preset;
    this.sunDir =
      key === 'noon' && mapDef && Array.isArray(mapDef.sunDir)
        ? mapDef.sunDir.slice()
        : preset.sunDir.slice();
    this._shadowRenderedOnce = false;
    if (mapDef && typeof mapDef === 'object') {
      if (!mapDef._defaultAtmosphere) {
        mapDef._defaultAtmosphere = {
          skyZenith: Array.isArray(mapDef.skyZenith) ? mapDef.skyZenith.slice() : [0.22, 0.45, 0.78],
          skyHorizon: Array.isArray(mapDef.skyHorizon) ? mapDef.skyHorizon.slice() : [0.64, 0.75, 0.88],
          fogColor: Array.isArray(mapDef.fogColor) ? mapDef.fogColor.slice() : [0.58, 0.69, 0.82],
          sunColor: Array.isArray(mapDef.sunColor) ? mapDef.sunColor.slice() : [1.0, 0.96, 0.88],
        };
      }
      if (key === 'noon') {
        mapDef.skyZenith = mapDef._defaultAtmosphere.skyZenith.slice();
        mapDef.skyHorizon = mapDef._defaultAtmosphere.skyHorizon.slice();
        mapDef.fogColor = mapDef._defaultAtmosphere.fogColor.slice();
        mapDef.sunColor = mapDef._defaultAtmosphere.sunColor.slice();
      } else {
        mapDef.skyZenith = preset.skyZenith.slice();
        mapDef.skyHorizon = preset.skyHorizon.slice();
        mapDef.fogColor = preset.fogColor.slice();
        mapDef.sunColor = preset.sunColor.slice();
      }
    }
    return preset;
  }

  updateWeatherParticles(world, cameraState) {
    if (this.showWeather === false) {
      this.lastWeatherParticleCount = 0;
      return 0;
    }
    const mapId = world?.mapDef?.id || 'eden2';
    const isSnowMap =
      Boolean(world?.mapDef?.isHolidayXmas || world?.mapDef?.isSnow) ||
      mapId === 'winter' ||
      mapId === 'snowblind' ||
      mapId === 'glacierpeak' ||
      mapId === 'glacierpoint';
    const isAshMap =
      mapId === 'endofdays' ||
      mapId === 'sacrificeledge' ||
      mapId === 'xr_skirmish' ||
      this.todPreset === 'eclipse';
    const sz = Array.isArray(world?.mapDef?.skyZenith) ? world.mapDef.skyZenith : null;
    const isClearBlueSky =
      !isSnowMap &&
      !isAshMap &&
      world?.mapDef?.weather !== 'rain' &&
      sz &&
      (sz[2] - sz[0]) > 0.25 &&
      Number(world?.mapDef?.fogFar || 140) >= 120;
    if (isClearBlueSky) {
      this.weatherType = 'clear';
      this.weatherParticles.length = 0;
      this.lastWeatherParticleCount = 0;
      return 0;
    }
    this.weatherType = isSnowMap ? 'snow' : isAshMap ? 'ash' : 'rain';
    const targetCount = 36;
    const cx = cameraState?.eyeX ?? this.camPos.x ?? 0;
    const cy = cameraState?.eyeY ?? this.camPos.y ?? 20;
    const cz = cameraState?.eyeZ ?? this.camPos.z ?? 0;
    while (this.weatherParticles.length < targetCount) {
      const i = this.weatherParticles.length;
      this.weatherParticles.push({
        ox: ((i * 37) % 40) - 20,
        oy: ((i * 19) % 18) - 4,
        oz: ((i * 53) % 40) - 20,
        phase: i * 0.45,
      });
    }
    const t = world?.time || 0;
    for (let i = 0; i < this.weatherParticles.length; i++) {
      const wp = this.weatherParticles[i];
      const fallY = ((wp.oy - t * (this.weatherType === 'snow' ? 2.4 : 5.5)) % 18 + 18) % 18 - 4;
      wp.x = cx + wp.ox + Math.sin(t * 1.2 + wp.phase) * 1.4;
      wp.y = cy + fallY;
      wp.z = cz + wp.oz + Math.cos(t * 0.9 + wp.phase) * 1.4;
    }
    this.lastWeatherParticleCount = this.weatherParticles.length;
    return this.lastWeatherParticleCount;
  }

  _cacheUniformLocations() {
    const gl = this.gl;
    const deformLocs = (prog) => ({
      animTex: gl.getUniformLocation(prog, 'u_animTex'),
      skinMode: gl.getUniformLocation(prog, 'u_skinMode'),
      rigTexelBase: gl.getUniformLocation(prog, 'u_rigTexelBase'),
      rigBoneCount: gl.getUniformLocation(prog, 'u_rigBoneCount'),
      animFrameA: gl.getUniformLocation(prog, 'u_animFrameA'),
      animFrameB: gl.getUniformLocation(prog, 'u_animFrameB'),
      animBlend: gl.getUniformLocation(prog, 'u_animBlend'),
      animEnabled: gl.getUniformLocation(prog, 'u_animEnabled'),
      time: gl.getUniformLocation(prog, 'u_time'),
      hipL: gl.getUniformLocation(prog, 'u_hipL'),
      hipR: gl.getUniformLocation(prog, 'u_hipR'),
      shoulderL: gl.getUniformLocation(prog, 'u_shoulderL'),
      shoulderR: gl.getUniformLocation(prog, 'u_shoulderR'),
      legPitch: gl.getUniformLocation(prog, 'u_legPitch'),
      armLRot: gl.getUniformLocation(prog, 'u_armLRot'),
      armRRot: gl.getUniformLocation(prog, 'u_armRRot'),
      torsoRot: gl.getUniformLocation(prog, 'u_torsoRot'),
    });

    this.shadowLocs = {
      model: gl.getUniformLocation(this.shadowProg, 'u_model'),
      lightVP: gl.getUniformLocation(this.shadowProg, 'u_lightVP'),
      albedoArray: gl.getUniformLocation(this.shadowProg, 'u_albedoArray'),
      alphaCutout: gl.getUniformLocation(this.shadowProg, 'u_alphaCutout'),
      ...deformLocs(this.shadowProg),
    };
    this.skyLocs = {
      invVP: gl.getUniformLocation(this.skyProg, 'u_invVP'),
      camPos: gl.getUniformLocation(this.skyProg, 'u_camPos'),
      sunDir: gl.getUniformLocation(this.skyProg, 'u_sunDir'),
      skyZenith: gl.getUniformLocation(this.skyProg, 'u_skyZenith'),
      skyHorizon: gl.getUniformLocation(this.skyProg, 'u_skyHorizon'),
      sunColor: gl.getUniformLocation(this.skyProg, 'u_sunColor'),
      time: gl.getUniformLocation(this.skyProg, 'u_time'),
      skyTex: gl.getUniformLocation(this.skyProg, 'u_skyTex'),
      skyTexBlend: gl.getUniformLocation(this.skyProg, 'u_skyTexBlend'),
    };
    this.worldLocs = {
      model: gl.getUniformLocation(this.worldProg, 'u_model'),
      vp: gl.getUniformLocation(this.worldProg, 'u_vp'),
      lightVP: gl.getUniformLocation(this.worldProg, 'u_lightVP'),
      albedoArray: gl.getUniformLocation(this.worldProg, 'u_albedoArray'),
      normalArray: gl.getUniformLocation(this.worldProg, 'u_normalArray'),
      shadowMap: gl.getUniformLocation(this.worldProg, 'u_shadowMap'),
      terrainMap: gl.getUniformLocation(this.worldProg, 'u_terrainMap'),
      splatTiles: gl.getUniformLocation(this.worldProg, 'u_splatTiles'),
      splatCtrl: gl.getUniformLocation(this.worldProg, 'u_splatCtrl'),
      terrainCm: gl.getUniformLocation(this.worldProg, 'u_terrainCm'),
      hasTerrainSplat: gl.getUniformLocation(this.worldProg, 'u_hasTerrainSplat'),
      splatGrid: gl.getUniformLocation(this.worldProg, 'u_splatGrid'),
      splatLayerCount: gl.getUniformLocation(this.worldProg, 'u_splatLayerCount'),
      camPos: gl.getUniformLocation(this.worldProg, 'u_camPos'),
      focusPos: gl.getUniformLocation(this.worldProg, 'u_focusPos'),
      sunDir: gl.getUniformLocation(this.worldProg, 'u_sunDir'),
      sunColor: gl.getUniformLocation(this.worldProg, 'u_sunColor'),
      backFillColor: gl.getUniformLocation(this.worldProg, 'u_backFillColor'),
      ambientBoost: gl.getUniformLocation(this.worldProg, 'u_ambientBoost'),
      hasTodTerLights: gl.getUniformLocation(this.worldProg, 'u_hasTodTerLights'),
      terAmbient: gl.getUniformLocation(this.worldProg, 'u_terAmbient'),
      terLight0Color: gl.getUniformLocation(this.worldProg, 'u_terLight0Color'),
      terLight0Dir: gl.getUniformLocation(this.worldProg, 'u_terLight0Dir'),
      terLight1Color: gl.getUniformLocation(this.worldProg, 'u_terLight1Color'),
      terLight1Dir: gl.getUniformLocation(this.worldProg, 'u_terLight1Dir'),
      fogColor: gl.getUniformLocation(this.worldProg, 'u_fogColor'),
      waterColor: gl.getUniformLocation(this.worldProg, 'u_waterColor'),
      waterLevel: gl.getUniformLocation(this.worldProg, 'u_waterLevel'),
      hasWater: gl.getUniformLocation(this.worldProg, 'u_hasWater'),
      hasTerrainMap: gl.getUniformLocation(this.worldProg, 'u_hasTerrainMap'),
      worldHalf: gl.getUniformLocation(this.worldProg, 'u_worldHalf'),
      shadowsEnabled: gl.getUniformLocation(this.worldProg, 'u_shadowsEnabled'),
      shadowTexelSize: gl.getUniformLocation(this.worldProg, 'u_shadowTexelSize'),
      fogScale: gl.getUniformLocation(this.worldProg, 'u_fogScale'),
      fogRange: gl.getUniformLocation(this.worldProg, 'u_fogRange'),
      tint: gl.getUniformLocation(this.worldProg, 'u_tint'),
      tintMix: gl.getUniformLocation(this.worldProg, 'u_tintMix'),
      emissive: gl.getUniformLocation(this.worldProg, 'u_emissive'),
      alpha: gl.getUniformLocation(this.worldProg, 'u_alpha'),
      isOfficial: gl.getUniformLocation(this.worldProg, 'u_isOfficial'),
      alphaCutout: gl.getUniformLocation(this.worldProg, 'u_alphaCutout'),
      hdSkinMode: gl.getUniformLocation(this.worldProg, 'u_hdSkinMode'),
      hdAlbedo: gl.getUniformLocation(this.worldProg, 'u_hdAlbedo'),
      hdNormal: gl.getUniformLocation(this.worldProg, 'u_hdNormal'),
      hdOrm: gl.getUniformLocation(this.worldProg, 'u_hdOrm'),
      hdEye: gl.getUniformLocation(this.worldProg, 'u_hdEye'),
      ...deformLocs(this.worldProg),
    };
    this.blurLocs = {
      tex: gl.getUniformLocation(this.blurProg, 'u_tex'),
      dir: gl.getUniformLocation(this.blurProg, 'u_dir'),
    };
    this.compLocs = {
      sceneTex: gl.getUniformLocation(this.compProg, 'u_sceneTex'),
      bloomTex: gl.getUniformLocation(this.compProg, 'u_bloomTex'),
      bloomStrength: gl.getUniformLocation(this.compProg, 'u_bloomStrength'),
    };
    this.fxLocs = {
      vp: gl.getUniformLocation(this.fxProg, 'u_vp'),
      fxArray: gl.getUniformLocation(this.fxProg, 'u_fxArray'),
      isAdditive: gl.getUniformLocation(this.fxProg, 'u_isAdditive'),
    };
  }

  _initFXBatchBuffers() {
    const gl = this.gl;
    const maxQuads = 2048;
    this.fxMaxQuads = maxQuads;
    this.fxAlphaBuf = new Float32Array(maxQuads * 40);
    this.fxAddBuf = new Float32Array(maxQuads * 40);
    this.fxUploadBuf = new Float32Array(maxQuads * 40);

    const indices = new Uint32Array(maxQuads * 6);
    for (let q = 0; q < maxQuads; q++) {
      const v = q * 4;
      const i = q * 6;
      indices[i] = v;
      indices[i + 1] = v + 1;
      indices[i + 2] = v + 2;
      indices[i + 3] = v;
      indices[i + 4] = v + 2;
      indices[i + 5] = v + 3;
    }

    this.fxVao = gl.createVertexArray();
    this.fxVbo = gl.createBuffer();
    this.fxIbo = gl.createBuffer();
    gl.bindVertexArray(this.fxVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fxVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.fxUploadBuf.byteLength, gl.DYNAMIC_DRAW);
    const stride = 10 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 6 * 4);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.fxIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
  }

  // Loads all 80 official SMDL 3D models, 94 skeleton-wired attachments, 6 projectile meshes, 31 FX sprites & 18 rigs!
  async loadOfficialAssets(manifest, options = undefined) {
    const gl = this.gl;
    const binUrl = manifest.modelsBinUrl || './assets/models.bin';
    const animUrl = manifest.animsBinUrl || null;
    const attUrl = manifest.attachmentsBinUrl || null;
    const projUrl = manifest.projectilesBinUrl || null;
    const effectsUrl = manifest.effectsUrl || './assets/effects.json';
    const extrasMeta = await fetch('./assets/env_extras.json')
      .then((r) => (r && r.ok ? r.json() : null))
      .catch(() => null);
    const animExtrasMeta = await fetch('./assets/anim_extras.json')
      .then((r) => (r && r.ok ? r.json() : null))
      .catch(() => null);
    const extrasBinUrl = extrasMeta?.binUrl || null;
    const animExtrasBinUrl = animExtrasMeta?.binUrl || null;
    const texOpts = extrasMeta ? { ...(options || {}), extrasMeta } : options;
    const loadSky2D = (url) =>
      typeof Image !== 'function'
        ? Promise.resolve(null)
        : new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
              const t = gl.createTexture();
              gl.bindTexture(gl.TEXTURE_2D, t);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
              gl.bindTexture(gl.TEXTURE_2D, null);
              resolve(t);
            };
            img.onerror = () => resolve(null);
            img.src = url;
          });
    const [binResp, animResp, animExtrasBinResp, attResp, projResp, effectsResp, extrasBinResp, texArrays, fxArrayObj, skyStormTex, skyBlueTex, skyPeachTex] = await Promise.all([
      fetch(binUrl),
      animUrl ? fetch(animUrl) : Promise.resolve(null),
      animExtrasBinUrl ? fetch(animExtrasBinUrl).catch(() => null) : Promise.resolve(null),
      attUrl ? fetch(attUrl).catch(() => null) : Promise.resolve(null),
      projUrl ? fetch(projUrl).catch(() => null) : Promise.resolve(null),
      effectsUrl ? fetch(effectsUrl).catch(() => null) : Promise.resolve(null),
      extrasBinUrl ? fetch(extrasBinUrl).catch(() => null) : Promise.resolve(null),
      loadDRXTextureSheets(gl, manifest, texOpts),
      loadDRXFXTextureArray(gl, manifest).catch(() => null),
      loadSky2D('./assets/textures/sky_storm_outer.png'),
      loadSky2D('./assets/textures/sky_blue_outer.png'),
      loadSky2D('./assets/textures/sky_peach_outer.png'),
    ]);
    this.skyStormTex = skyStormTex;
    this.skyBlueTex = skyBlueTex;
    this.skyPeachTex = skyPeachTex;
    if (effectsResp && effectsResp.ok) {
      try {
        const effectsJson = await effectsResp.json();
        this.effectsEngine.applyPayload(effectsJson);
      } catch (_err) {
        // Keep built-in effects fallback
      }
    }
    if (!binResp.ok) {
      throw new Error(`Failed to fetch ${binUrl}: ${binResp.status}`);
    }
    const buf = await binResp.arrayBuffer();

    if (animResp && animResp.ok && manifest.animTexWidth && manifest.animTexHeight) {
      const animBuf = await animResp.arrayBuffer();
      const baseAnimFloats = new Float32Array(animBuf);
      let finalAnimFloats = baseAnimFloats;
      let finalAnimH = manifest.animTexHeight;
      let mergedExtraClips = null;
      let mergedVmRigs = null;
      if (
        animExtrasMeta &&
        animExtrasBinResp &&
        animExtrasBinResp.ok &&
        animExtrasMeta.animTexWidth === manifest.animTexWidth &&
        animExtrasMeta.baseAnimTexHeight === manifest.animTexHeight &&
        animExtrasMeta.extraRows > 0
      ) {
        const extraBuf = await animExtrasBinResp.arrayBuffer();
        const extraFloats = new Float32Array(extraBuf);
        const expectedExtraLen = animExtrasMeta.extraRows * manifest.animTexWidth * 4;
        if (extraFloats.length === expectedExtraLen) {
          finalAnimFloats = new Float32Array(baseAnimFloats.length + extraFloats.length);
          finalAnimFloats.set(baseAnimFloats, 0);
          finalAnimFloats.set(extraFloats, baseAnimFloats.length);
          finalAnimH = manifest.animTexHeight + animExtrasMeta.extraRows;
          mergedExtraClips = animExtrasMeta.rigClips || null;
          mergedVmRigs = animExtrasMeta.vmRigs || null;
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, this.animTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32F,
        manifest.animTexWidth,
        finalAnimH,
        0,
        gl.RGBA,
        gl.FLOAT,
        finalAnimFloats
      );
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.drxRigs = {};
      for (const [rKey, rMeta] of Object.entries(manifest.rigs || {})) {
        const extraForRig = mergedExtraClips && mergedExtraClips[rKey];
        this.drxRigs[rKey] = extraForRig
          ? { ...rMeta, clips: { ...(rMeta.clips || {}), ...extraForRig } }
          : rMeta;
      }
      this.drxBuildingRigs = {};
      for (const [bKey, bRig] of Object.entries(manifest.buildingRigs || {})) {
        if (bRig && bRig.numBones > 0 && bRig.numFrames > 0) {
          this.drxBuildingRigs[bKey] = {
            numBones: bRig.numBones,
            texelBase: bRig.texelBase || 0,
            clips: {
              idle: {
                startFrame: 0,
                numFrames: bRig.numFrames,
                fps: bRig.fps || 24.0,
                loop: bRig.loop !== false,
              },
            },
          };
        }
      }
      this.drxVmRigs = mergedVmRigs || {};
    }
    this.drxBuildingAnims = manifest.buildingAnims || {};
    this.drxWeaponAnims = manifest.weaponAnims || {};

    if (texArrays) {
      if (this.albedoArray) gl.deleteTexture(this.albedoArray);
      if (this.normalArray) gl.deleteTexture(this.normalArray);
      this.albedoArray = texArrays.albedoTex;
      this.normalArray = texArrays.normalTex;
    }
    if (fxArrayObj) {
      if (this.fxTexArray) gl.deleteTexture(this.fxTexArray);
      this.fxTexArray = fxArrayObj.fxTex;
      this.fxSprites = fxArrayObj.spriteMap;
    } else if (manifest.fxSprites) {
      this.fxSprites = { ...DEFAULT_FX_SPRITES, ...manifest.fxSprites };
    }

    for (const [key, meta] of Object.entries(manifest.models || {})) {
      const vc = meta.vertexCount;
      const ic = meta.indexCount;
      if (!vc || !ic) continue;
      const hasBoneBuffers =
        typeof meta.bidxByteOffset === 'number' && typeof meta.bwgtByteOffset === 'number';
      const meshData = {
        positions: new Float32Array(buf, meta.posByteOffset, vc * 3),
        normals: new Float32Array(buf, meta.nrmByteOffset, vc * 3),
        colors: new Float32Array(buf, meta.colByteOffset, vc * 3),
        uvMats: new Float32Array(buf, meta.uvmByteOffset, vc * 4),
        boneIndices: hasBoneBuffers ? new Uint8Array(buf, meta.bidxByteOffset, vc * 4) : null,
        boneWeights: hasBoneBuffers ? new Uint8Array(buf, meta.bwgtByteOffset, vc * 4) : null,
        indices: new Uint32Array(buf, meta.idxByteOffset, ic),
        hasAlphaCutout: Boolean(meta.hasAlphaCutout),
        pivots: meta.pivots || null,
        rigId: meta.rigId || null,
        bodyIndexCount:
          typeof meta.bodyIndexCount === 'number' && meta.bodyIndexCount > 0
            ? meta.bodyIndexCount
            : ic,
      };
      const uploaded = this._uploadMesh(meshData, true);
      uploaded.key = key;
      uploaded.additive = Boolean(meta.additive);
      this.drxModels[key] = uploaded;
      // Register buildings, mines, props, siege vehicles & items in gpuMeshes for direct lookup
      if (!meta.additive && (!meta.pivots || key === 'ballista' || key === 'catapult')) {
        this.gpuMeshes[key] = uploaded;
      }
    }

    const extrasLayerBase = typeof texArrays?.extrasLayerBase === 'number' ? texArrays.extrasLayerBase : -1;
    if (extrasMeta && extrasBinResp && extrasBinResp.ok && extrasLayerBase >= 0) {
      const extBuf = await extrasBinResp.arrayBuffer();
      this.drxExtraVmHeadCam = extrasMeta.vmHeadCam || {};
      for (const [ekey, emeta] of Object.entries(extrasMeta.models || {})) {
        const vc = emeta.vertexCount;
        const ic = emeta.indexCount;
        if (!vc || !ic) continue;
        const rawUv = new Float32Array(extBuf, emeta.uvmByteOffset, vc * 4);
        const shiftedUv = new Float32Array(rawUv.length);
        shiftedUv.set(rawUv);
        for (let vi = 0; vi < vc; vi++) {
          shiftedUv[vi * 4 + 2] = rawUv[vi * 4 + 2] + extrasLayerBase;
        }
        const hasBoneBuffers =
          typeof emeta.bidxByteOffset === 'number' && typeof emeta.bwgtByteOffset === 'number';
        const extData = {
          positions: new Float32Array(extBuf, emeta.posByteOffset, vc * 3),
          normals: new Float32Array(extBuf, emeta.nrmByteOffset, vc * 3),
          colors: new Float32Array(extBuf, emeta.colByteOffset, vc * 3),
          uvMats: shiftedUv,
          boneIndices: hasBoneBuffers ? new Uint8Array(extBuf, emeta.bidxByteOffset, vc * 4) : null,
          boneWeights: hasBoneBuffers ? new Uint8Array(extBuf, emeta.bwgtByteOffset, vc * 4) : null,
          indices: new Uint32Array(extBuf, emeta.idxByteOffset, ic),
          hasAlphaCutout: Boolean(emeta.hasAlphaCutout),
          pivots: emeta.pivots || null,
          rigId: null,
          bodyIndexCount:
            typeof emeta.bodyIndexCount === 'number' && emeta.bodyIndexCount > 0 ? emeta.bodyIndexCount : ic,
        };
        const uploadedExt = this._uploadMesh(extData, true);
        uploadedExt.key = ekey;
        uploadedExt.additive = Boolean(emeta.additive);
        this.drxModels[ekey] = uploadedExt;
        if (!emeta.additive && !ekey.startsWith('vm_')) {
          this.gpuMeshes[ekey] = uploadedExt;
        }
      }
    }

    this.drxAttachmentMeta = manifest.attachments || {};
    if (attResp && attResp.ok && manifest.attachments) {
      const attBuf = await attResp.arrayBuffer();
      for (const [akey, ameta] of Object.entries(manifest.attachments)) {
        const vc = ameta.vertexCount;
        const ic = ameta.indexCount;
        if (!vc || !ic) continue;
        const attData = {
          positions: new Float32Array(attBuf, ameta.posByteOffset, vc * 3),
          normals: new Float32Array(attBuf, ameta.nrmByteOffset, vc * 3),
          colors: new Float32Array(attBuf, ameta.colByteOffset, vc * 3),
          uvMats: new Float32Array(attBuf, ameta.uvmByteOffset, vc * 4),
          boneIndices: new Uint8Array(attBuf, ameta.bidxByteOffset, vc * 4),
          boneWeights: new Uint8Array(attBuf, ameta.bwgtByteOffset, vc * 4),
          indices: new Uint32Array(attBuf, ameta.idxByteOffset, ic),
          hasAlphaCutout: Boolean(ameta.hasAlphaCutout),
          rigId: ameta.rigId || null,
        };
        const uploadedAtt = this._uploadMesh(attData, true);
        uploadedAtt.key = akey;
        uploadedAtt.slot = ameta.slot || 'attachment';
        uploadedAtt.attachType = ameta.attachType || 'skinned';
        uploadedAtt.attachBone = ameta.attachBone || null;
        uploadedAtt.attachBoneIndex =
          typeof ameta.attachBoneIndex === 'number' ? ameta.attachBoneIndex : -1;
        uploadedAtt.matchedBones = ameta.matchedBones || [];
        uploadedAtt.doubleSided = Boolean(ameta.doubleSided);
        this.drxAttachments[akey] = uploadedAtt;
      }
    }

    this.drxProjectileMeta = manifest.projectileModels || {};
    if (projResp && projResp.ok && manifest.projectileModels) {
      const projBuf = await projResp.arrayBuffer();
      for (const [pkey, pmeta] of Object.entries(manifest.projectileModels)) {
        const vc = pmeta.vertexCount;
        const ic = pmeta.indexCount;
        if (!vc || !ic) continue;
        const projData = {
          positions: new Float32Array(projBuf, pmeta.posByteOffset, vc * 3),
          normals: new Float32Array(projBuf, pmeta.nrmByteOffset, vc * 3),
          colors: new Float32Array(projBuf, pmeta.colByteOffset, vc * 3),
          uvMats: new Float32Array(projBuf, pmeta.uvmByteOffset, vc * 4),
          boneIndices: new Uint8Array(projBuf, pmeta.bidxByteOffset, vc * 4),
          boneWeights: new Uint8Array(projBuf, pmeta.bwgtByteOffset, vc * 4),
          indices: new Uint32Array(projBuf, pmeta.idxByteOffset, ic),
          hasAlphaCutout: Boolean(pmeta.hasAlphaCutout),
        };
        const uploadedProj = this._uploadMesh(projData, true);
        uploadedProj.key = pkey;
        uploadedProj.additive = Boolean(pmeta.additive);
        uploadedProj.doubleSided = Boolean(pmeta.doubleSided);
        this.drxProjectiles[pkey] = uploadedProj;
      }
    }

    this._attEpoch = (this._attEpoch || 1) + 1;
    this._hasModularAttachments = Object.keys(this.drxAttachments).length > 0;
    this._drxLoaded = true;
    this.officialAssetsLoaded = true;
  }

  getProjectileRenderInfo(p) {
    let modelKey = p?.projModel || p?.fx?.projModel || null;
    if (!modelKey && p) {
      const pLow = String(p.kind || p.itemId || p.typeName || '').toLowerCase();
      if (pLow.includes('imobilizer') || pLow.includes('immobilizer')) modelKey = 'item_immobilizer_world';
      else if (pLow.includes('disruptor') || pLow.includes('disrupter')) modelKey = 'item_disrupter_world';
      else if (pLow.includes('snare')) modelKey = 'item_snare_world_fx';
      else if (pLow.includes('landmine')) modelKey = 'item_land_mine_world';
      else if (pLow.includes('fire_trap') || pLow.includes('fireward')) modelKey = 'item_fireward_world';
    }
    const mesh = modelKey
      ? this.drxProjectiles[modelKey] || this.drxModels[modelKey] || this.gpuMeshes[modelKey] || null
      : null;
    const isAdditiveModel = Boolean(
      mesh?.additive ||
        modelKey === 'proj_fireball3' ||
        modelKey === 'proj_fireball4' ||
        modelKey === 'proj_flame'
    );
    const fxCfg = p?.fx || {};
    return {
      modelKey,
      mesh,
      isOfficial: Boolean(mesh?.isOfficial),
      isAdditiveModel,
      doubleSided: Boolean(mesh?.doubleSided || modelKey === 'proj_arrow'),
      billboardSprite: fxCfg.billboardSprite || null,
      ribbonSprite: fxCfg.ribbonSprite || null,
      yaw: p?.yaw || 0,
      pitch: p?.pitch || 0,
      roll: p?.spinRoll || 0,
      scale: p?.scale || 1.0,
    };
  }

  // Resolves active skeleton-wired attachments (rebound body/limb/head armor, officer flag, shield & hand equipment)
  getActiveAttachmentKeys(u) {
    if (!u || u.isNPC || u.isWorker) return [];
    const cls = u.classId || u.meshKey || u.rigKey;
    if (!cls) return [];
    const has = (k) => Boolean(this.drxAttachments[k] || this.drxAttachmentMeta[k]);
    const keys = [];

    // 1. Modular multi-bone level-gated armor (`cl_showLevelArmor`, XR/DRX only) & officer headgear
    const showLvlArmor = !u.drxNoLevelArmor;
    const lvl = Number(u.level || 1);
    if (showLvlArmor) {
      if (lvl >= 3 && has(`${cls}_armor_body`)) keys.push(`${cls}_armor_body`);
      if (lvl >= 3 && has(`${cls}_armor_limbs`)) keys.push(`${cls}_armor_limbs`);
      if (u.isOfficer && has(`${cls}_officer_helmet`)) {
        keys.push(`${cls}_officer_helmet`);
      } else if (lvl >= 4 && has(`${cls}_armor_head`)) {
        keys.push(`${cls}_armor_head`);
      }
    }

    // 2. Left-forearm buckler/shield (`Bip01 L Forearm`) when blocking or armored (Lv3+ XR)
    const clip = u.animClip || 'idle';
    const slot = u.activeSlot || 1;
    if (slot !== 2 && clip !== 'mine' && clip !== 'construct' && ((showLvlArmor && lvl >= 3) || u.blocking) && has(`${cls}_lshield`)) {
      keys.push(`${cls}_lshield`);
    }

    // 3. Squad Officer Banner / Flag (`Bip01 Spine2` on humanoids/ballista/behemoth, `Object03` on catapult)
    if (u.isOfficer && has(`${cls}_officer_flag`)) {
      keys.push(`${cls}_officer_flag`);
    }

    // 4. Active right/left hand equipment (`_boneMeleeR`, `_boneMeleeL`, `_boneRangedR`)
    const vmKey = u.equippedWeapon?.vmKey || '';
    if (clip === 'construct' && has(`${cls}_tool_build`)) {
      keys.push(`${cls}_tool_build`);
    } else if (clip === 'mine' && has(`${cls}_tool_mine`)) {
      keys.push(`${cls}_tool_mine`);
    } else if (slot === 2 && vmKey && has(`${cls}_ranged_${vmKey}`)) {
      keys.push(`${cls}_ranged_${vmKey}`);
    } else {
      const useUp = !u.drxNoLevelArmor && (u.level || 1) >= 4;
      const rKey = useUp && has(`${cls}_melee_up_r`) ? `${cls}_melee_up_r` : `${cls}_melee_r`;
      const lKey = useUp && has(`${cls}_melee_up_l`) ? `${cls}_melee_up_l` : `${cls}_melee_l`;
      if (has(rKey)) keys.push(rKey);
      if (has(lKey)) keys.push(lKey);
    }

    return keys;
  }

  getActiveEntityAttachments(u) {
    const keys = this.getActiveAttachmentKeys(u);
    const out = [];
    for (const k of keys) {
      const att = this.drxAttachments[k];
      if (att) out.push(att);
    }
    return out;
  }

  async loadMapTerrainTexture(mapDef) {
    const seq = (this._terrainTexLoadSeq = (this._terrainTexLoadSeq || 0) + 1);
    this.hasTerrainSplat = false;
    if (!mapDef || !mapDef.terrainTex) {
      this.hasTerrainMap = false;
      return;
    }
    const loadBase = async () => {
      if (this.terrainTexCache.has(mapDef.terrainTex)) {
        if (this._terrainTexLoadSeq !== seq) return;
        this.terrainTex = this.terrainTexCache.get(mapDef.terrainTex);
        this.hasTerrainMap = true;
        return;
      }
      try {
        const tex = await loadMapTerrainTexture(this.gl, mapDef.terrainTex);
        this.terrainTexCache.set(mapDef.terrainTex, tex);
        if (this._terrainTexLoadSeq !== seq) return;
        this.terrainTex = tex;
        this.hasTerrainMap = true;
      } catch {
        if (this._terrainTexLoadSeq === seq) {
          this.hasTerrainMap = false;
        }
      }
    };

    const loadSplat = async () => {
      const cleanId = String(mapDef.id || '').toLowerCase();
      const splatUrl =
        mapDef.splatTex ||
        (['eden2', 'moss', 'crossroads'].includes(cleanId) ? `./assets/maps/${cleanId}_splat.png` : null);
      const cmUrl =
        mapDef.cmTex ||
        (['eden2', 'moss', 'crossroads'].includes(cleanId) ? `./assets/maps/${cleanId}_cm.png` : null);
      if (!splatUrl || !cmUrl) return;
      try {
        await this._splatAtlasPromise;
        if (!this._splatAtlasReady || this._terrainTexLoadSeq !== seq) return;
        const cacheKey = `${splatUrl}|${cmUrl}`;
        let entry = this.splatTexCache.get(cacheKey);
        if (!entry) {
          const [sp, cm] = await Promise.all([
            loadMapSplatTexture(this.gl, splatUrl, true),
            loadMapSplatTexture(this.gl, cmUrl, false),
          ]);
          entry = { spTex: sp.tex, cmTex: cm.tex, gw: sp.width, gh: sp.height };
          this.splatTexCache.set(cacheKey, entry);
        }
        if (this._terrainTexLoadSeq !== seq) return;
        this.splatCtrlTex = entry.spTex;
        this.terrainCmTex = entry.cmTex;
        this.splatGrid = [entry.gw, entry.gh];
        this.hasTerrainSplat = true;
      } catch {
        if (this._terrainTexLoadSeq === seq) {
          this.hasTerrainSplat = false;
        }
      }
    };

    await Promise.all([loadBase(), loadSplat()]);
  }

  _createShadowFbo() {
    const gl = this.gl;
    const sz = this.shadowSize || DEFAULT_SHADOW_SIZE;
    const depthTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, depthTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      sz,
      sz,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, depthTex };
  }

  _ensurePostFbos(w, h) {
    if (this.fboW === w && this.fboH === h && this.sceneFbo) return;
    const gl = this.gl;
    if (this.sceneFbo) {
      if (this.sceneFbo.fbo) gl.deleteFramebuffer(this.sceneFbo.fbo);
      if (this.sceneFbo.colorTex) gl.deleteTexture(this.sceneFbo.colorTex);
      if (this.sceneFbo.brightTex) gl.deleteTexture(this.sceneFbo.brightTex);
      if (this.sceneFbo.depthRb) gl.deleteRenderbuffer(this.sceneFbo.depthRb);
    }
    if (this.bloomFboA) {
      if (this.bloomFboA.fbo) gl.deleteFramebuffer(this.bloomFboA.fbo);
      if (this.bloomFboA.tex) gl.deleteTexture(this.bloomFboA.tex);
    }
    if (this.bloomFboB) {
      if (this.bloomFboB.fbo) gl.deleteFramebuffer(this.bloomFboB.fbo);
      if (this.bloomFboB.tex) gl.deleteTexture(this.bloomFboB.tex);
    }
    this.fboW = w;
    this.fboH = h;

    const makeColorTex = (tw, th) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };

    const colorTex = makeColorTex(w, h);
    const brightTex = makeColorTex(w, h);
    const depthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);

    const sceneFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, brightTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    this.sceneFbo = { fbo: sceneFbo, colorTex, brightTex, depthRb };

    const bw = Math.max(1, w >> 1);
    const bh = Math.max(1, h >> 1);
    const makeSingleFbo = () => {
      const tex = makeColorTex(bw, bh);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      return { fbo, tex, w: bw, h: bh };
    };
    this.bloomFboA = makeSingleFbo();
    this.bloomFboB = makeSingleFbo();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  applyImportedS2ZAssets(imported) {
    const gl = this.gl;
    if (imported.models) {
      for (const [key, meshData] of Object.entries(imported.models)) {
        // Ensure 4-component uvMats if imported from standalone browser .s2z importer
        let uvm4 = meshData.uvMats;
        const vc = meshData.positions.length / 3;
        if (uvm4.length === vc * 3) {
          uvm4 = new Float32Array(vc * 4);
          for (let i = 0; i < vc; i++) {
            uvm4[i * 4] = meshData.uvMats[i * 3];
            uvm4[i * 4 + 1] = meshData.uvMats[i * 3 + 1];
            uvm4[i * 4 + 2] = meshData.uvMats[i * 3 + 2];
            uvm4[i * 4 + 3] = 0.0;
          }
        }
        const uploaded = this._uploadMesh({ ...meshData, uvMats: uvm4 }, false);
        this.customS2ZMeshes[key] = uploaded;
        this.gpuMeshes[key] = uploaded;
      }
    }
    if (imported.textures && imported.textures.length > 0) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.albedoArray);
      for (let i = 0; i < Math.min(3, imported.textures.length); i++) {
        const t = imported.textures[i];
        let rgba256 = t.rgba;
        if (t.width !== 256 || t.height !== 256) {
          rgba256 = new Uint8Array(256 * 256 * 4);
          for (let y = 0; y < 256; y++) {
            const sy = Math.min(t.height - 1, Math.floor((y * t.height) / 256));
            for (let x = 0; x < 256; x++) {
              const sx = Math.min(t.width - 1, Math.floor((x * t.width) / 256));
              const srcOff = (sy * t.width + sx) * 4;
              const dstOff = (y * 256 + x) * 4;
              rgba256[dstOff] = t.rgba[srcOff];
              rgba256[dstOff + 1] = t.rgba[srcOff + 1];
              rgba256[dstOff + 2] = t.rgba[srcOff + 2];
              rgba256[dstOff + 3] = t.rgba[srcOff + 3];
            }
          }
        }
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 256, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba256
        );
      }
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    }
  }

  _getPropMesh(kind) {
    if (!kind || kind === 'blocker_square' || kind === 'blocker_long' || kind.startsWith('blocker')) {
      return null;
    }
    if (this.drxModels[kind]) return this.drxModels[kind];
    if (this.gpuMeshes[kind]) return this.gpuMeshes[kind];
    if (kind === 'waterfall' || kind.startsWith('waterfall')) return null;
    if (kind === 'tree' || kind === 'pinetree' || kind === 'redwood_tree') {
      return this.drxModels.pinetree || this.gpuMeshes.tree;
    }
    if (kind === 'birch_tree_fall' || kind === 'birch_tree_maroon') {
      return this.drxModels.birch_tree || this.drxModels.oak_tree || this.gpuMeshes.oakTree || this.gpuMeshes.tree;
    }
    if (kind === 'oakTree' || kind === 'oak_tree' || kind === 'birch_tree' || kind === 'hawaiintree') {
      return this.drxModels.oak_tree || this.gpuMeshes.oakTree || this.gpuMeshes.tree;
    }
    if (kind === 'fordBridge' || kind === 'rope_bridge02') {
      return this.drxModels.rope_bridge02 || this.gpuMeshes.fordBridge;
    }
    if (
      kind === 'hutfence' ||
      kind === 'fence_segment' ||
      kind === 'stone_fence_straight' ||
      kind === 'stone_fence_post'
    ) {
      return this.drxModels.fence || this.gpuMeshes.fence || this.drxModels.mossrock || this.gpuMeshes.rock;
    }
    if (kind === 'brazier') return this.gpuMeshes.brazier;
    return this.drxModels.mossrock || this.gpuMeshes.rock;
  }

  _getBuildingMesh(b, world) {
    if (b.isHQ && b.faction === 'human') {
      const tier = world.teams[b.team]?.tier || 1;
      if (tier >= 3 && this.drxModels.stronghold3) return this.drxModels.stronghold3;
      if (tier === 2 && this.drxModels.stronghold2) return this.drxModels.stronghold2;
      if (this.drxModels.stronghold) return this.drxModels.stronghold;
    }
    return this.drxModels[b.meshKey] || this.gpuMeshes[b.meshKey] || this.gpuMeshes.garrison;
  }

  getBuildingRenderState(b, world) {
    const mesh = this._getBuildingMesh(b, world);
    const meshKey = (mesh && mesh.key) || b.meshKey;
    const bRig = this.drxBuildingRigs[meshKey] || this.drxBuildingRigs[b.meshKey] || null;
    const animMeta = this.drxBuildingAnims[meshKey] || this.drxBuildingAnims[b.meshKey] || null;
    const baseScale = b.scale || 1.0;
    const tierScale =
      b.isHQ && !(mesh && mesh.isOfficial) ? 1.0 + ((world.teams[b.team]?.tier || 1) - 1) * 0.09 : 1.0;
    const s = baseScale * tierScale;
    const scaleX = s;
    const scaleY = s;
    const scaleZ = s;
    let emissiveIdle = 0.04;
    if (b.built) {
      const ph = (world.time || 0) * 2.15 + (b.id || 0) * 0.77;
      if (!bRig) {
        if (b.faction === 'beast' || animMeta?.idleMode === 'organic_pulse') {
          emissiveIdle = 0.07 + 0.05 * (0.5 + 0.5 * Math.sin(ph));
        } else {
          emissiveIdle = 0.05 + 0.04 * (0.5 + 0.5 * Math.sin(ph * 2.2));
        }
      } else {
        emissiveIdle = 0.08 + 0.05 * (0.5 + 0.5 * Math.sin(ph * 2.6));
      }
    }
    const progress = b.built
      ? 1.0
      : Math.max(0.0, Math.min(1.0, (b.buildProgress || 0) / Math.max(0.01, b.buildTime || 1)));
    const isTransparent = !b.built;
    const alpha = isTransparent ? 0.38 + 0.18 * progress : 1.0;
    return {
      mesh,
      meshKey,
      bRig,
      animMeta,
      emissiveIdle,
      scaleX,
      scaleY,
      scaleZ,
      progress,
      isTransparent,
      alpha,
    };
  }

  selectTerrainChunkLod(dist2D, prevLod = -1) {
    // Hysteresis prevents chunk LOD thrashing/flashing when walking back and forth across thresholds
    if (prevLod === 0) {
      if (dist2D < 76.0) return 0;
      if (dist2D < 158.0) return 1;
      return 2;
    }
    if (prevLod === 1) {
      if (dist2D < 68.0) return 0;
      if (dist2D < 160.0) return 1;
      return 2;
    }
    if (prevLod === 2) {
      if (dist2D < 68.0) return 0;
      if (dist2D < 150.0) return 1;
      return 2;
    }
    if (dist2D < 72.0) return 0;
    if (dist2D < 155.0) return 1;
    return 2;
  }

  _extractFrustumPlanes(m, outPlanes) {
    // Gribb-Hartmann normalized 6-plane extraction for column-major WebGL2 VP matrix
    const setPlane = (slot, nx, ny, nz, nw) => {
      const inv = 1.0 / (Math.hypot(nx, ny, nz) || 1.0);
      const o = slot * 4;
      outPlanes[o] = nx * inv;
      outPlanes[o + 1] = ny * inv;
      outPlanes[o + 2] = nz * inv;
      outPlanes[o + 3] = nw * inv;
    };
    setPlane(0, m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]); // Left
    setPlane(1, m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]); // Right
    setPlane(2, m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]); // Bottom
    setPlane(3, m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]); // Top
    setPlane(4, m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]); // Near
    setPlane(5, m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]); // Far
  }

  _isSphereInFrustum(planes, cx, cy, cz, r) {
    for (let o = 0; o < 24; o += 4) {
      if (planes[o] * cx + planes[o + 1] * cy + planes[o + 2] * cz + planes[o + 3] < -r) {
        return false;
      }
    }
    return true;
  }

  _isAABBInFrustum(planes, minX, minY, minZ, maxX, maxY, maxZ) {
    for (let o = 0; o < 24; o += 4) {
      const nx = planes[o];
      const ny = planes[o + 1];
      const nz = planes[o + 2];
      const px = nx >= 0 ? maxX : minX;
      const py = ny >= 0 ? maxY : minY;
      const pz = nz >= 0 ? maxZ : minZ;
      if (nx * px + ny * py + nz * pz + planes[o + 3] < 0) {
        return false;
      }
    }
    return true;
  }

  _ensurePropRenderCache(prop) {
    const px = prop.x || 0;
    const py = prop.y || 0;
    const pz = prop.z || 0;
    const pyaw = prop.yaw || 0;
    const ps = prop.scale || 1.0;
    if (
      prop._renderMat &&
      prop._rmX === px &&
      prop._rmY === py &&
      prop._rmZ === pz &&
      prop._rmYaw === pyaw &&
      prop._rmScale === ps
    ) {
      return prop._renderMat;
    }
    if (!prop._renderMat) {
      prop._renderMat = new Float32Array(16);
    }
    Mat4.fromTranslationRotationScale(prop._renderMat, px, py, pz, pyaw, 0, 0, ps, ps, ps);
    const kind = prop.kind || '';
    let baseR = 7.2;
    if (kind === 'rope_bridge02' || kind === 'stone_bridge' || kind === 'moss_bridge' || kind === 'fordBridge') baseR = 27.0;
    else if (kind === 'waterfall' || kind === 'waterfallsteam' || kind === 'waterfallsplitstream' || kind === 'waterfallrapids') baseR = 26.0;
    else if (kind === 'stairs' || kind === 'ruins_ramp') baseR = 21.0;
    else if (kind === 'redwood_tree' || kind === 'tallforesttree') baseR = 22.0;
    else if (kind === 'ruins_village') baseR = 16.5;
    else if (kind === 'ruins_building' || kind === 'hut1' || kind === 'hut2' || kind === 'hut3') baseR = 14.5;
    else if (kind === 'ruins_bunker' || kind === 'ruins_tower' || kind === 'ruins_wall') baseR = 12.5;
    else if (
      kind === 'pinetree' ||
      kind === 'oak_tree' ||
      kind === 'birch_tree' ||
      kind === 'birch_tree_fall' ||
      kind === 'birch_tree_maroon' ||
      kind === 'hawaiintree' ||
      kind === 'mosstree' ||
      kind === 'mosstree_dead' ||
      kind === 'mosstree_dead_2' ||
      kind === 'full_tree' ||
      kind === 'bush' ||
      kind === 'tree' ||
      kind === 'oakTree'
    ) {
      baseR = 12.0;
    }
    prop._cullRadius = baseR * Math.max(0.4, ps);
    prop._cullCenterY = py + prop._cullRadius * 0.42;
    prop._isMajorLandmark =
      kind === 'rope_bridge02' ||
      kind === 'stone_bridge' ||
      kind === 'moss_bridge' ||
      kind === 'wood_bridge' ||
      kind === 'small_stonearch' ||
      kind === 'cave' ||
      kind === 'ruins_frontgate' ||
      kind === 'stone_watchtower' ||
      kind === 'fordBridge' ||
      kind === 'waterfall' ||
      kind === 'waterfallskinny' ||
      kind === 'riverleftarc' ||
      kind === 'riverrightarc' ||
      kind === 'waterfallsteam' ||
      kind === 'waterfallsplitstream' ||
      kind === 'stairs' ||
      kind === 'ruins_ramp' ||
      kind === 'ruins_wall' ||
      kind === 'hut1' ||
      kind === 'hut2' ||
      kind === 'hut3' ||
      kind === 'ruins_village' ||
      kind === 'ruins_building' ||
      kind === 'ruins_bunker' ||
      kind === 'ruins_tower';
    prop._rmX = px;
    prop._rmY = py;
    prop._rmZ = pz;
    prop._rmYaw = pyaw;
    prop._rmScale = ps;
    return prop._renderMat;
  }

  updateAdaptiveQuality(frameMs) {
    const ms = Math.max(1.0, Math.min(80.0, Number(frameMs) || 16.0));
    this.emaFrameMs = this.emaFrameMs * 0.88 + ms * 0.12;
    if (!this.adaptiveQuality) return;

    this._adaptiveCooldown = Math.max(0, (this._adaptiveCooldown || 0) - ms * 0.001);
    if (this._adaptiveCooldown > 0) return;

    // Step down only under sustained heavy GPU load (>18.5ms = <54 FPS) with hysteresis
    // so FBOs/textures never oscillate or flash during normal 60+ FPS gameplay!
    if (this.emaFrameMs > 18.5) {
      if (this.shadowFrameInterval < 2) {
        this.shadowFrameInterval = 2;
        this._adaptiveCooldown = 0.35;
      } else if (this.renderScale > 0.78) {
        this.renderScale = Math.max(0.78, Math.round((this.renderScale - 0.08) * 100) / 100);
        this._resizeDirty = true;
        this._adaptiveCooldown = 0.85;
      }
    } else if (this.emaFrameMs < 9.5) {
      if (this.renderScale < 1.0) {
        this.renderScale = Math.min(1.0, Math.round((this.renderScale + 0.08) * 100) / 100);
        this._resizeDirty = true;
        this._adaptiveCooldown = 1.4;
      } else if (this.shadowFrameInterval > 1) {
        this.shadowFrameInterval = 1;
        this._adaptiveCooldown = 1.2;
      }
    }
  }

  loadTerrain(mapDef) {
    const gl = this.gl;
    const half = mapDef.worldHalf || WORLD_HALF;
    if (this.terrainVao) gl.deleteVertexArray(this.terrainVao.vao);
    if (this.terrainLodChunks && this.terrainLodChunks.length > 0) {
      for (const ch of this.terrainLodChunks) {
        for (const lod of ch.lods) {
          if (lod && lod.vao) gl.deleteVertexArray(lod.vao);
        }
      }
    }
    if (this.waterVao) gl.deleteVertexArray(this.waterVao.vao);
    this.terrainVao = this._uploadMesh(buildTerrainMesh(mapDef, half), false);
    const rawChunks = buildTerrainLodChunks(mapDef, half, 8);
    this.terrainLodChunks = rawChunks.map((ch) => ({
      cx: ch.cx,
      cz: ch.cz,
      minX: ch.minX,
      maxX: ch.maxX,
      minY: ch.minY !== undefined ? ch.minY : -16,
      maxY: ch.maxY !== undefined ? ch.maxY : 64,
      minZ: ch.minZ,
      maxZ: ch.maxZ,
      lods: ch.lods.map((lodData) => {
        const up = this._uploadMesh(lodData, false);
        up.gridTriangles = lodData.gridTriangles;
        up.totalTriangles = lodData.totalTriangles;
        return up;
      }),
    }));
    if (mapDef.hasWater) {
      this.waterVao = this._uploadMesh(buildWaterMesh(half, mapDef.waterLevel), false);
    } else {
      this.waterVao = null;
    }
    this.terrainTexturePromise = Promise.resolve(this.loadMapTerrainTexture(mapDef)).catch(() => false);
    return this.terrainTexturePromise;
  }

  async waitForTerrainTexture(timeoutMs = 3500) {
    const p = this.terrainTexturePromise;
    if (!p) return true;
    const ms = Math.max(50, Number(timeoutMs) || 3500);
    let timer = null;
    try {
      await Promise.race([
        p,
        new Promise((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
      ]);
      return Boolean(this.hasTerrainMap);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  resize(force = false) {
    if (
      !force &&
      !this._resizeDirty &&
      this.sceneFbo &&
      this._lastAppliedScale === this.renderScale &&
      this._lastQuality === this.quality
    ) {
      return;
    }
    const maxDpr = this.quality === 'ultra' ? 1.5 : 1.25;
    const rawDpr =
      typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
    const baseDpr = Math.min(rawDpr, maxDpr);
    const effDpr = Math.max(0.65, baseDpr * (this.renderScale || 1.0));
    const cw = this.canvas.clientWidth || 1280;
    const ch = this.canvas.clientHeight || 720;
    const w = Math.max(2, Math.floor(cw * effDpr));
    const h = Math.max(2, Math.floor(ch * effDpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.width = cw;
    this.height = ch;
    this._lastAppliedScale = this.renderScale;
    this._lastQuality = this.quality;
    this._resizeDirty = false;
    this._ensurePostFbos(w, h);
  }

  render(world, cameraState) {
    this.resize();
    this._drawCallsThisFrame = 0;
    this._frameCounter = (this._frameCounter + 1) | 0;
    const gl = this.gl;
    const mapDef = world.mapDef;
    const worldHalf = world.worldHalf || mapDef.worldHalf || WORLD_HALF;
    const ultra = this.quality === 'ultra';

    const aspect = (this.canvas.width || 1) / (this.canvas.height || 1);
    const fov = cameraState.fovRadians || (68 * Math.PI) / 180;
    Mat4.perspective(this.projMat, fov, aspect, 0.32, 920.0);
    Mat4.lookAt(
      this.viewMat,
      cameraState.eyeX,
      cameraState.eyeY,
      cameraState.eyeZ,
      cameraState.targetX,
      cameraState.targetY,
      cameraState.targetZ,
      0,
      1,
      0
    );
    Mat4.multiply(this.vpMat, this.projMat, this.viewMat);
    Mat4.invert(this.invVpMat, this.vpMat);
    this._extractFrustumPlanes(this.vpMat, this.frustumPlanes);

    this.camPos.x = cameraState.eyeX;
    this.camPos.y = cameraState.eyeY;
    this.camPos.z = cameraState.eyeZ;
    this._cameraHideUnit = cameraState.hideUnit || null;
    this._interpAlpha =
      typeof cameraState.interpAlpha === 'number'
        ? Math.max(0.0, Math.min(1.0, cameraState.interpAlpha))
        : 1.0;

    // Focus position for close-proximity high-detail textures & warrior shadow frustum:
    // uses the controlled character's interpolated position in warrior mode, or camera target in commander mode.
    const pl = world.player;
    const usePlayerFocus =
      cameraState.mode !== 'commander' &&
      pl &&
      !pl.dead &&
      !pl.inCommanderSeat &&
      Math.hypot((pl.x || 0) - cameraState.eyeX, (pl.z || 0) - cameraState.eyeZ) < 28.0;
    const focusWorldX = usePlayerFocus
      ? pl.renderPrevX !== undefined
        ? pl.renderPrevX + (pl.x - pl.renderPrevX) * this._interpAlpha
        : pl.x
      : cameraState.targetX;
    const focusWorldY = usePlayerFocus
      ? pl.renderPrevY !== undefined
        ? pl.renderPrevY + (pl.y - pl.renderPrevY) * this._interpAlpha
        : pl.y
      : cameraState.targetY || 0;
    const focusWorldZ = usePlayerFocus
      ? pl.renderPrevZ !== undefined
        ? pl.renderPrevZ + (pl.z - pl.renderPrevZ) * this._interpAlpha
        : pl.z
      : cameraState.targetZ;
    this._focusX = focusWorldX;
    this._focusY = focusWorldY;
    this._focusZ = focusWorldZ;

    const shadowSize = this.shadowSize || DEFAULT_SHADOW_SIZE;
    const shadowExtent = cameraState.mode === 'commander' ? 148.0 : 44.0;
    Mat4.ortho(this.lightProjMat, -shadowExtent, shadowExtent, -shadowExtent, shadowExtent, 4.0, 320.0);
    Mat4.lookAt(
      this.lightViewMat,
      focusWorldX + this.sunDir[0] * 145,
      focusWorldY + this.sunDir[1] * 145,
      focusWorldZ + this.sunDir[2] * 145,
      focusWorldX,
      focusWorldY,
      focusWorldZ,
      0,
      1,
      0
    );
    // Exact light-space texel snapping: static shadows never swim or flash when moving!
    const worldUnitsPerTexel = (2.0 * shadowExtent) / shadowSize;
    this.lightViewMat[12] = Math.round(this.lightViewMat[12] / worldUnitsPerTexel) * worldUnitsPerTexel;
    this.lightViewMat[13] = Math.round(this.lightViewMat[13] / worldUnitsPerTexel) * worldUnitsPerTexel;
    Mat4.multiply(this.lightVPMat, this.lightProjMat, this.lightViewMat);
    this._extractFrustumPlanes(this.lightVPMat, this.shadowFrustumPlanes);

    // --- PASS 1: 4096x4096 TEXEL-SNAPPED VOGEL-DISK SOFT SHADOW MAP ---
    const camShadowMove =
      this._lastShadowFocusX !== undefined
        ? Math.hypot(
            focusWorldX - this._lastShadowFocusX,
            focusWorldY - this._lastShadowFocusY,
            focusWorldZ - this._lastShadowFocusZ
          )
        : 999;
    const shouldUpdateShadow =
      ultra &&
      (!this._shadowRenderedOnce ||
        this.shadowFrameInterval <= 1 ||
        camShadowMove > 0.35 ||
        this._frameCounter % this.shadowFrameInterval === 0);
    if (shouldUpdateShadow) {
      this._lastShadowFocusX = focusWorldX;
      this._lastShadowFocusY = focusWorldY;
      this._lastShadowFocusZ = focusWorldZ;
      this._shadowRenderedOnce = true;
      if (!this.worldLightVPMat) this.worldLightVPMat = Mat4.create();
      this.worldLightVPMat.set(this.lightVPMat);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo.fbo);
      gl.viewport(0, 0, shadowSize, shadowSize);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.shadowProg);
      gl.uniformMatrix4fv(this.shadowLocs.lightVP, false, this.lightVPMat);
      gl.uniform1f(this.shadowLocs.time, world.time);
      gl.uniform1f(this.shadowLocs.animEnabled, 0.0);
      gl.uniform1f(this.shadowLocs.skinMode, 0.0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.albedoArray);
      gl.uniform1i(this.shadowLocs.albedoArray, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.animTex);
      gl.uniform1i(this.shadowLocs.animTex, 1);

      this._renderShadowCasters(world, cameraState);
    }

    // --- PASS 2: HDR SCENE + SKY + WATER ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo.fbo);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.disable(gl.DEPTH_TEST);
    if (world.todPreset && world.todPreset !== this.todPreset) {
      this.applyTodPreset(world.todPreset, mapDef);
    } else if (!this.todPreset || this.todPreset === 'noon') {
      this.sunDir = Array.isArray(mapDef.sunDir) ? mapDef.sunDir : [0.52, 0.86, 0.36];
    }
    const todOverride =
      this.todPreset && this.todPreset !== 'noon' ? TOD_PRESETS[this.todPreset] : null;
    // Live per-frame .tod keyframe interpolation (official CL_Frame 0x131e72: sv_todStart=500, sv_todSpeed=1.0 min/min)
    let liveTodFog = null;
    let liveTodSun = null;
    const todKfs = !todOverride && Array.isArray(mapDef.todKeyframes) && mapDef.todKeyframes.length >= 2 ? mapDef.todKeyframes : null;
    if (todKfs && Number.isFinite(world.matchTime) && world.matchTime > 0) {
      const todMin = (500.0 + (world.matchTime / 60.0) * 1.0) % 1440.0;
      let k0 = todKfs[todKfs.length - 1];
      let k1 = todKfs[0];
      for (let ki = 0; ki < todKfs.length; ki++) {
        if (todKfs[ki].m <= todMin) {
          k0 = todKfs[ki];
          k1 = todKfs[(ki + 1) % todKfs.length];
        }
      }
      const spanM = k1.m > k0.m ? (k1.m - k0.m) : (1440.0 - k0.m + k1.m);
      const elapsedM = todMin >= k0.m ? (todMin - k0.m) : (1440.0 - k0.m + todMin);
      const alphaTod = spanM > 1e-3 ? Math.max(0, Math.min(1, elapsedM / spanM)) : 0;
      if (Array.isArray(k0.fog) && Array.isArray(k1.fog)) {
        liveTodFog = [
          k0.fog[0] + (k1.fog[0] - k0.fog[0]) * alphaTod,
          k0.fog[1] + (k1.fog[1] - k0.fog[1]) * alphaTod,
          k0.fog[2] + (k1.fog[2] - k0.fog[2]) * alphaTod,
        ];
      }
      if (Array.isArray(k0.sun) && Array.isArray(k1.sun)) {
        liveTodSun = [
          k0.sun[0] + (k1.sun[0] - k0.sun[0]) * alphaTod,
          k0.sun[1] + (k1.sun[1] - k0.sun[1]) * alphaTod,
          k0.sun[2] + (k1.sun[2] - k0.sun[2]) * alphaTod,
        ];
      }
    }
    const skyZenith = todOverride ? todOverride.skyZenith : mapDef.skyZenith;
    const skyHorizon = todOverride ? todOverride.skyHorizon : mapDef.skyHorizon;
    const baseSunColor = todOverride ? todOverride.sunColor : mapDef.sunColor;
    const baseFogColor = todOverride ? todOverride.fogColor : mapDef.fogColor;
    const sunColor = liveTodSun
      ? [
          baseSunColor[0] * 0.88 + liveTodSun[0] * 0.12,
          baseSunColor[1] * 0.88 + liveTodSun[1] * 0.12,
          baseSunColor[2] * 0.88 + liveTodSun[2] * 0.12,
        ]
      : baseSunColor;
    const fogColor = liveTodFog
      ? [
          baseFogColor[0] * 0.88 + liveTodFog[0] * 0.12,
          baseFogColor[1] * 0.88 + liveTodFog[1] * 0.12,
          baseFogColor[2] * 0.88 + liveTodFog[2] * 0.12,
        ]
      : baseFogColor;
    const isChromaFog = fogColor[1] > 0.85 && fogColor[0] < 0.15 && fogColor[2] < 0.15;
    const fogLuma = fogColor[0] * 0.299 + fogColor[1] * 0.587 + fogColor[2] * 0.114;
    const fogSpread =
      Math.max(fogColor[0], fogColor[1], fogColor[2]) - Math.min(fogColor[0], fogColor[1], fogColor[2]);
    const skyZenithLuma = skyZenith[0] * 0.299 + skyZenith[1] * 0.587 + skyZenith[2] * 0.114;
    const skyZenithSpread =
      Math.max(skyZenith[0], skyZenith[1], skyZenith[2]) - Math.min(skyZenith[0], skyZenith[1], skyZenith[2]);
    const isClearBlueDay =
      !todOverride &&
      !isChromaFog &&
      world.weatherType !== 'rain' &&
      mapDef.weather !== 'rain' &&
      skyZenith[2] - skyZenith[0] > 0.25 &&
      skyZenithSpread > 0.25 &&
      Number(mapDef.fogFar || 140) >= 120;
    const isRainOvercast =
      !todOverride &&
      !isChromaFog &&
      !isClearBlueDay &&
      ((world.weatherType === 'rain' || mapDef.weather === 'rain') || (fogLuma > 0.56 && fogSpread < 0.16));
    const isDaytimeRainOvercast = isRainOvercast && skyZenithLuma >= 0.35;
    const isDenseWhiteMist = isDaytimeRainOvercast && (skyZenithLuma >= 0.55 || Number(mapDef.fogFar || 140) <= 95);
    const isWarmDawnDuskSun = sunColor[0] > sunColor[1] + 0.04 && sunColor[0] > sunColor[2] + 0.04;
    const isCoolBlueStorm = isDaytimeRainOvercast && !isDenseWhiteMist && isWarmDawnDuskSun && (fogColor[2] - fogColor[0] < 0.08);
    let effSkyZenith = skyZenith;
    let effSkyHorizon = skyHorizon;
    let effSunColor = sunColor;
    let effFogColor = fogColor;
    const isMistyBlueDay =
      isClearBlueDay &&
      fogLuma > 0.56 &&
      fogSpread < 0.16 &&
      Number(mapDef.fogFar || 140) <= 155;
    const isWarmOvercastSky =
      isClearBlueDay &&
      fogColor[0] > 0.90 &&
      fogColor[0] > fogColor[2] + 0.08;
    if (isMistyBlueDay) {
      // Match official eden2/crossroads pale misty lavender-white overcast sky (fogColor ~[0.84, 0.84, 0.96])
      effSkyZenith = [0.84, 0.85, 0.92];
      effSkyHorizon = [0.87, 0.87, 0.94];
    } else if (isWarmOvercastSky) {
      // Match official valhalla warm pale peach-white overcast sky (fogColor ~[0.97, 0.84, 0.82])
      effSkyZenith = [0.82, 0.76, 0.75];
      effSkyHorizon = [0.91, 0.82, 0.80];
    } else if (isCoolBlueStorm) {
      // Stormy blue-sky maps with far neutral fog (e.g. helm): match official pale silver-grey valley mist (~0.74-0.82)
      // instead of darkening to charcoal slate, while preserving distant hill/tree silhouettes (moss & eden2 invariant).
      const stormBase = Math.min(0.78, Math.max(0.66, skyZenithLuma * 1.28));
      effSkyHorizon = [stormBase * 0.96, stormBase * 0.98, Math.min(0.84, stormBase * 1.03)];
      effSkyZenith = [stormBase * 0.78, stormBase * 0.82, Math.min(0.78, stormBase * 0.92)];
      effFogColor = [
        fogColor[0] * 0.55 + effSkyHorizon[0] * 0.45,
        fogColor[1] * 0.55 + effSkyHorizon[1] * 0.45,
        fogColor[2] * 0.55 + effSkyHorizon[2] * 0.45,
      ];
      if (Array.isArray(mapDef.sunDir)) {
        effSunColor = [sunColor[0] * 0.92, sunColor[1] * 0.95, Math.min(1.12, sunColor[2] * 1.08)];
      }
    } else if (isDaytimeRainOvercast) {
      const isCloseSwampMist = Number(mapDef.fogFar || 140) <= 95;
      if (isCloseSwampMist) {
        const overcastBase = Math.min(0.98, Math.max(0.80, fogLuma * 1.24));
        effSkyHorizon = [
          Math.min(0.98, overcastBase * 0.97 + fogColor[0] * 0.04),
          Math.min(0.99, overcastBase * 1.00 + fogColor[1] * 0.04),
          Math.min(1.00, overcastBase * 1.03 + fogColor[2] * 0.04),
        ];
        effSkyZenith = [
          Math.min(0.95, overcastBase * 0.91),
          Math.min(0.97, overcastBase * 0.94),
          Math.min(0.99, overcastBase * 0.97),
        ];
      } else {
        // Wide-horizon overcast mountain skies (e.g. sacrificeledge fogFar=200): match cool grey-blue .tod sky
        // rather than blowing out to 0.99 white.
        effSkyZenith = [
          Math.min(0.82, skyZenith[0] * 0.96),
          Math.min(0.85, skyZenith[1] * 0.95),
          Math.min(0.88, skyZenith[2] * 0.92),
        ];
        effSkyHorizon = [
          Math.min(0.86, fogColor[0] * 0.84),
          Math.min(0.88, fogColor[1] * 0.84),
          Math.min(0.90, fogColor[2] * 0.84),
        ];
        effFogColor = [
          fogColor[0] * 0.45 + effSkyHorizon[0] * 0.55,
          fogColor[1] * 0.45 + effSkyHorizon[1] * 0.55,
          fogColor[2] * 0.45 + effSkyHorizon[2] * 0.55,
        ];
      }
      if (Array.isArray(mapDef.sunDir)) {
        effSunColor = [
          sunColor[0] * 0.94,
          sunColor[1] * 0.98,
          Math.min(1.18, sunColor[2] * 1.24),
        ];
      }
    } else if (isRainOvercast) {
      // Twilight / dawn storm maps (skyZenithLuma < 0.35, e.g. dryhills): preserve authentic dark storm sky
      // instead of clamping to 0.80 daytime white, and keep distant fog matched to the dark storm horizon.
      effSkyHorizon = [
        skyHorizon[0] * 0.72,
        skyHorizon[1] * 0.74,
        skyHorizon[2] * 0.80,
      ];
      effSkyZenith = [
        skyZenith[0] * 0.90,
        skyZenith[1] * 0.92,
        skyZenith[2] * 0.98,
      ];
      if (fogLuma > skyZenithLuma + 0.20) {
        effFogColor = [
          fogColor[0] * 0.45 + effSkyHorizon[0] * 0.55,
          fogColor[1] * 0.45 + effSkyHorizon[1] * 0.55,
          fogColor[2] * 0.45 + effSkyHorizon[2] * 0.55,
        ];
      }
    }
    const backFillColor =
      !todOverride && Array.isArray(mapDef.backFillColor) ? mapDef.backFillColor : [0.14, 0.16, 0.21];
    const ambientBoost =
      !todOverride && Number.isFinite(Number(mapDef.ambientBoost)) ? Number(mapDef.ambientBoost) : 1.0;

    gl.depthMask(false);
    gl.useProgram(this.skyProg);
    gl.uniformMatrix4fv(this.skyLocs.invVP, false, this.invVpMat);
    gl.uniform3f(this.skyLocs.camPos, cameraState.eyeX, cameraState.eyeY, cameraState.eyeZ);
    gl.uniform3fv(this.skyLocs.sunDir, this.sunDir);
    gl.uniform3fv(this.skyLocs.skyZenith, effSkyZenith);
    gl.uniform3fv(this.skyLocs.skyHorizon, effSkyHorizon);
    gl.uniform3fv(this.skyLocs.sunColor, effSunColor);
    gl.uniform1f(this.skyLocs.time, world.time);
    let activeSkyTex = null;
    let skyTexBlend = 0.0;
    if (!isChromaFog && this.todPreset !== 'night') {
      if (isRainOvercast) {
        // Silverback overcast/rain .tod sets tl_skya = 0.0 (pure mist sky); use dome textures on clear/sunset skies
        activeSkyTex = null;
        skyTexBlend = 0.0;
      } else if (this.todPreset === 'sunset' && this.skyPeachTex) {
        activeSkyTex = this.skyPeachTex;
        skyTexBlend = 0.85;
      } else if (this.skyBlueTex) {
        activeSkyTex = this.skyBlueTex;
        skyTexBlend = isMistyBlueDay ? 0.24 : 0.86;
      }
    }
    if (activeSkyTex && this.skyLocs.skyTex) {
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, activeSkyTex);
      gl.uniform1i(this.skyLocs.skyTex, 6);
      gl.uniform1f(this.skyLocs.skyTexBlend, skyTexBlend);
    } else {
      if (this.skyLocs.skyTex) {
        gl.activeTexture(gl.TEXTURE6);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.uniform1i(this.skyLocs.skyTex, 6);
      }
      if (this.skyLocs.skyTexBlend) {
        gl.uniform1f(this.skyLocs.skyTexBlend, 0.0);
      }
    }
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._drawCallsThisFrame++;
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);

    gl.useProgram(this.worldProg);
    gl.uniformMatrix4fv(this.worldLocs.vp, false, this.vpMat);
    gl.uniformMatrix4fv(this.worldLocs.lightVP, false, this.worldLightVPMat || this.lightVPMat);
    gl.uniform3f(this.worldLocs.camPos, cameraState.eyeX, cameraState.eyeY, cameraState.eyeZ);
    gl.uniform3f(this.worldLocs.focusPos, this._focusX, this._focusY, this._focusZ);
    gl.uniform3fv(this.worldLocs.sunDir, this.sunDir);
    gl.uniform3fv(this.worldLocs.sunColor, effSunColor);
    if (this.worldLocs.backFillColor) gl.uniform3fv(this.worldLocs.backFillColor, backFillColor);
    if (this.worldLocs.ambientBoost) gl.uniform1f(this.worldLocs.ambientBoost, ambientBoost);
    const terLight = !todOverride && mapDef.terLight && typeof mapDef.terLight === 'object' ? mapDef.terLight : null;
    if (this.worldLocs.hasTodTerLights) {
      gl.uniform1f(this.worldLocs.hasTodTerLights, terLight ? 1.0 : 0.0);
    }
    if (terLight) {
      if (this.worldLocs.terAmbient) gl.uniform3fv(this.worldLocs.terAmbient, terLight.ambient || [0, 0, 0]);
      if (this.worldLocs.terLight0Color) gl.uniform3fv(this.worldLocs.terLight0Color, terLight.light0Color || [1, 1, 1]);
      if (this.worldLocs.terLight0Dir) gl.uniform3fv(this.worldLocs.terLight0Dir, terLight.light0Dir || [-0.3007, 0.9537, 0.0]);
      if (this.worldLocs.terLight1Color) gl.uniform3fv(this.worldLocs.terLight1Color, terLight.light1Color || [0, 0, 0]);
      if (this.worldLocs.terLight1Dir) gl.uniform3fv(this.worldLocs.terLight1Dir, terLight.light1Dir || [0, 1, 0]);
    }
    gl.uniform3fv(this.worldLocs.fogColor, effFogColor);
    gl.uniform3fv(this.worldLocs.waterColor, mapDef.waterColor || [0.1, 0.35, 0.45]);
    gl.uniform1f(this.worldLocs.waterLevel, mapDef.waterLevel || -2.0);
    gl.uniform1f(this.worldLocs.hasWater, mapDef.hasWater ? 1.0 : 0.0);
    gl.uniform1f(this.worldLocs.hasTerrainMap, this.hasTerrainMap && mapDef.hasOfficialTerrain ? 1.0 : 0.0);
    if (this.worldLocs.hasTerrainSplat) {
      gl.uniform1f(this.worldLocs.hasTerrainSplat, this.hasTerrainSplat && this._splatAtlasReady ? 1.0 : 0.0);
    }
    if (this.worldLocs.splatGrid) {
      gl.uniform2f(this.worldLocs.splatGrid, this.splatGrid[0] || 64, this.splatGrid[1] || 64);
    }
    if (this.worldLocs.splatLayerCount) {
      gl.uniform1f(this.worldLocs.splatLayerCount, this.splatLayerCount || 1);
    }
    gl.uniform1f(this.worldLocs.worldHalf, worldHalf);
    gl.uniform1f(this.worldLocs.time, world.time);
    gl.uniform1f(this.worldLocs.animEnabled, 0.0);
    gl.uniform1f(this.worldLocs.skinMode, 0.0);
    gl.uniform1f(this.worldLocs.shadowsEnabled, ultra ? 1.0 : 0.0);
    gl.uniform1f(this.worldLocs.shadowTexelSize, 1.0 / shadowSize);
    const mapFogScale = Number.isFinite(Number(mapDef.fogScale)) ? Number(mapDef.fogScale) : 1.0;
    gl.uniform1f(this.worldLocs.fogScale, cameraState.mode === 'commander' ? 0.45 * mapFogScale : mapFogScale);
    if (this.worldLocs.fogRange) {
      if (cameraState.mode !== 'commander' && Number.isFinite(mapDef.fogNear) && Number.isFinite(mapDef.fogFar) && mapDef.fogFar > mapDef.fogNear) {
        gl.uniform2f(this.worldLocs.fogRange, mapDef.fogNear, Math.max(20.0, mapDef.fogFar - mapDef.fogNear));
      } else {
        gl.uniform2f(this.worldLocs.fogRange, -1.0, -1.0);
      }
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.albedoArray);
    gl.uniform1i(this.worldLocs.albedoArray, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.normalArray);
    gl.uniform1i(this.worldLocs.normalArray, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowFbo.depthTex);
    gl.uniform1i(this.worldLocs.shadowMap, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.terrainTex);
    gl.uniform1i(this.worldLocs.terrainMap, 3);

    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.animTex);
    gl.uniform1i(this.worldLocs.animTex, 4);

    if (this.worldLocs.splatTiles) {
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.splatTileArray || this.albedoArray);
      gl.uniform1i(this.worldLocs.splatTiles, 5);
    }
    if (this.worldLocs.splatCtrl) {
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, this.splatCtrlTex || this.terrainTex);
      gl.uniform1i(this.worldLocs.splatCtrl, 6);
    }
    if (this.worldLocs.terrainCm) {
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, this.terrainCmTex || this.terrainTex);
      gl.uniform1i(this.worldLocs.terrainCm, 7);
    }
    if (this.worldLocs.hdSkinMode) {
      gl.uniform1f(this.worldLocs.hdSkinMode, 0.0);
    }
    if (this.worldLocs.hdAlbedo && gl.TEXTURE8 !== undefined) {
      const hdTex = this.hdNomadTextures;
      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_2D, hdTex?.bodyAlbedo || this.terrainTex);
      gl.uniform1i(this.worldLocs.hdAlbedo, 8);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, hdTex?.bodyNormal || this.terrainTex);
      gl.uniform1i(this.worldLocs.hdNormal, 9);
      gl.activeTexture(gl.TEXTURE10);
      gl.bindTexture(gl.TEXTURE_2D, hdTex?.bodyOrm || this.terrainTex);
      gl.uniform1i(this.worldLocs.hdOrm, 10);
      gl.activeTexture(gl.TEXTURE11);
      gl.bindTexture(gl.TEXTURE_2D, hdTex?.eyeAlbedo || this.terrainTex);
      gl.uniform1i(this.worldLocs.hdEye, 11);
    }

    this._renderLitWorld(world, cameraState);

    // --- PASS 3: HALF-RES GAUSSIAN BLOOM ---
    if (ultra) {
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(this.blurProg);
      gl.bindVertexArray(this.emptyVao);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA.fbo);
      gl.viewport(0, 0, this.bloomFboA.w, this.bloomFboA.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneFbo.brightTex);
      gl.uniform1i(this.blurLocs.tex, 0);
      gl.uniform2f(this.blurLocs.dir, 1.0 / this.bloomFboA.w, 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this._drawCallsThisFrame++;

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboB.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomFboA.tex);
      gl.uniform2f(this.blurLocs.dir, 0.0, 1.0 / this.bloomFboB.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this._drawCallsThisFrame++;
    }

    // --- PASS 4: ACES TONE-MAPPED COMPOSITE TO SCREEN ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.compProg);
    gl.bindVertexArray(this.emptyVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneFbo.colorTex);
    gl.uniform1i(this.compLocs.sceneTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, ultra ? this.bloomFboB.tex : this.sceneFbo.brightTex);
    gl.uniform1i(this.compLocs.bloomTex, 1);
    gl.uniform1f(this.compLocs.bloomStrength, ultra ? 0.62 : 0.0);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._drawCallsThisFrame++;
    // Unbind FBO-attached scene/bloom textures from TEXTURE0/1 so next frame's FBO passes never form a feedback loop.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.enable(gl.DEPTH_TEST);

    this.lastRenderStats.drawCalls = this._drawCallsThisFrame;
    this.lastRenderStats.renderScale = this.renderScale;
    this.lastRenderStats.shadowUpdated = shouldUpdateShadow;
  }

  _lerpEntityPose(ent) {
    const out = this._poseScratch;
    const a = this._interpAlpha;
    if (a < 0.999 && ent.renderPrevX !== undefined) {
      out.x = ent.renderPrevX + (ent.x - ent.renderPrevX) * a;
      out.y = ent.renderPrevY + (ent.y - ent.renderPrevY) * a;
      out.z = ent.renderPrevZ + (ent.z - ent.renderPrevZ) * a;
      const curYaw = ent.yaw || 0;
      const prevYaw = ent.renderPrevYaw !== undefined ? ent.renderPrevYaw : curYaw;
      let dyaw = curYaw - prevYaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      out.yaw = prevYaw + dyaw * a;
      if (
        ent.renderPrevAnimClip === ent.animClip &&
        typeof ent.renderPrevAnimTime === 'number' &&
        (ent.animTime || 0) >= ent.renderPrevAnimTime
      ) {
        out.animTime = ent.renderPrevAnimTime + ((ent.animTime || 0) - ent.renderPrevAnimTime) * a;
      } else {
        out.animTime = ent.animTime || 0;
      }
    } else {
      out.x = ent.x || 0;
      out.y = ent.y || 0;
      out.z = ent.z || 0;
      out.yaw = ent.yaw || 0;
      out.animTime = ent.animTime || 0;
    }
    if (ent.isPlayer && (ent._drxVisErrX || ent._drxVisErrY || ent._drxVisErrZ)) {
      out.x += ent._drxVisErrX || 0;
      out.y += ent._drxVisErrY || 0;
      out.z += ent._drxVisErrZ || 0;
    }
    return out;
  }

  _renderShadowCasters(world, cameraState) {
    const gl = this.gl;
    const sPlanes = this.shadowFrustumPlanes;
    const tx = this._focusX !== undefined ? this._focusX : cameraState.targetX;
    const tz = this._focusZ !== undefined ? this._focusZ : cameraState.targetZ;
    const maxPropShadowDistSq = cameraState.mode === 'commander' ? 155 * 155 : 68 * 68;
    const maxUnitShadowDistSq = cameraState.mode === 'commander' ? 155 * 155 : 72 * 72;

    for (const b of world.buildings) {
      if (b.hp <= 0 || !b.built) continue;
      const bRad = Math.max(14.0, (b.radius || 4.0) * 2.8);
      if (!this._isSphereInFrustum(sPlanes, b.x, b.y + 4.0, b.z, bRad)) continue;
      const st = this.getBuildingRenderState(b, world);
      Mat4.fromTranslationRotationScale(
        this.modelMat,
        b.x,
        b.y,
        b.z,
        b.yaw,
        0,
        0,
        st.scaleX,
        st.scaleY,
        st.scaleZ
      );
      if (st.bRig && st.mesh && st.mesh.isOfficial) {
        this._setSkinUniforms(this.shadowLocs, st.bRig, {
          animClip: 'idle',
          animTime: (world.time || 0) + (b.id || 0) * 0.41,
          animBlend: 1.0,
        });
        this._drawShadowMesh(st.mesh, this.modelMat);
        gl.uniform1f(this.shadowLocs.skinMode, 0.0);
      } else {
        this._drawShadowMesh(st.mesh, this.modelMat);
      }
    }

    // Batch visible shadow-casting props by mesh VAO
    for (const bucket of this._shadowPropBuckets.values()) bucket.length = 0;
    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      if ((prop.scale || 1) < 0.48 && prop.kind !== 'brazier') continue;
      const dx = prop.x - tx;
      const dz = prop.z - tz;
      if (!prop._isMajorLandmark && dx * dx + dz * dz > maxPropShadowDistSq) continue;
      const pMat = this._ensurePropRenderCache(prop);
      if (!this._isSphereInFrustum(sPlanes, prop.x, prop._cullCenterY, prop.z, prop._cullRadius)) {
        continue;
      }
      const mesh = this._getPropMesh(prop.kind);
      if (!mesh || mesh.additive) continue;
      let bucket = this._shadowPropBuckets.get(mesh);
      if (!bucket) {
        bucket = [];
        this._shadowPropBuckets.set(mesh, bucket);
      }
      bucket.push(pMat);
    }
    for (const [mesh, mats] of this._shadowPropBuckets.entries()) {
      if (mats.length === 0) continue;
      if (mesh.isOfficial || mesh.hasAlphaCutout || mesh.doubleSided) gl.disable(gl.CULL_FACE);
      else gl.enable(gl.CULL_FACE);
      gl.uniform1f(this.shadowLocs.alphaCutout, mesh.hasAlphaCutout ? 1.0 : 0.0);
      gl.bindVertexArray(mesh.vao);
      for (let k = 0; k < mats.length; k++) {
        gl.uniformMatrix4fv(this.shadowLocs.model, false, mats[k]);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
        this._drawCallsThisFrame++;
      }
    }

    for (const m of world.mines) {
      if (m.amount <= 0) continue;
      if (!this._isSphereInFrustum(sPlanes, m.x, m.y + 2.2, m.z, 8.5)) continue;
      const mineShadowMesh = m.type === 'gold'
        ? this.gpuMeshes.goldMine
        : (m.isSmall && this.gpuMeshes.redstoneMineSmall) || this.gpuMeshes.redstoneMine;
      // Restore 1:1 Silverback64 mine scale (extract_drx_assets baked goldMine/redstoneMine at 0.75x of SMDL_TO_METERS)
      const ms = m.scale || 1.0;
      const mineScale = ms * (mineShadowMesh?.isOfficial && !m.isSmall ? 4.0 / 3.0 : 1.0);
      Mat4.fromTranslationRotationScale(this.modelMat, m.x, m.y, m.z, m.yaw, 0, 0, mineScale, mineScale, mineScale);
      this._drawShadowMesh(mineShadowMesh, this.modelMat);
    }
    for (const u of world.units) {
      if (u.inCommanderSeat) continue;
      if (u.dead && !(u.deathAnimTimer > 0)) continue;
      const dx = u.x - tx;
      const dz = u.z - tz;
      if (dx * dx + dz * dz > maxUnitShadowDistSq) continue;
      if (!this._isSphereInFrustum(sPlanes, u.x, u.y + 1.2, u.z, 3.6)) continue;
      this._drawEntityRigOrMesh(u, world, true);
    }
    for (const npc of world.npcs) {
      if (npc.dead && !(npc.deathAnimTimer > 0)) continue;
      const dx = npc.x - tx;
      const dz = npc.z - tz;
      if (dx * dx + dz * dz > maxUnitShadowDistSq) continue;
      if (!this._isSphereInFrustum(sPlanes, npc.x, npc.y + 1.4, npc.z, 4.2)) continue;
      this._drawEntityRigOrMesh(npc, world, true);
    }
  }

  _renderLitWorld(world, cameraState) {
    const gl = this.gl;
    const fPlanes = this.frustumPlanes;
    gl.disable(gl.BLEND);
    this.lastWeaponFxStats = {
      blaze1PQuads: 0,
      blaze3PQuads: 0,
      chaplainGlowQuads: 0,
      summonerGlowQuads: 0,
      swingRibbonQuads: 0,
      melee1PDrawn: false,
      activeWeaponKey: null,
    };

    // 1. Distance-Based Multi-LOD + 6-Plane Frustum-Culled Terrain
    let visibleChunks = 0;
    let culledChunks = 0;
    if (this.terrainLodChunks && this.terrainLodChunks.length > 0) {
      gl.enable(gl.CULL_FACE);
      Mat4.identity(this.identMat);
      gl.uniformMatrix4fv(this.worldLocs.model, false, this.identMat);
      gl.uniform3fv(this.worldLocs.tint, [1, 1, 1]);
      gl.uniform1f(this.worldLocs.tintMix, 0.0);
      gl.uniform1f(this.worldLocs.emissive, 0.0);
      gl.uniform1f(this.worldLocs.alpha, 1.0);
      gl.uniform1f(this.worldLocs.isOfficial, 0.0);
      gl.uniform1f(this.worldLocs.alphaCutout, 0.0);

      let lod0Chunks = 0;
      let lod1Chunks = 0;
      let lod2Chunks = 0;
      let activeTriangles = 0;
      let activeGridTriangles = 0;
      let maxLod0Triangles = 0;
      let maxLod0GridTriangles = 0;
      let drawnTriangles = 0;
      const ex = cameraState.eyeX;
      const ez = cameraState.eyeZ;
      const fx = this._focusX !== undefined ? this._focusX : ex;
      const fz = this._focusZ !== undefined ? this._focusZ : ez;
      const camJump =
        this._prevLodEyeX === undefined ||
        Math.hypot(ex - this._prevLodEyeX, ez - this._prevLodEyeZ) > 24.0;
      this._prevLodEyeX = ex;
      this._prevLodEyeZ = ez;
      for (let i = 0; i < this.terrainLodChunks.length; i++) {
        const ch = this.terrainLodChunks[i];
        const dxEye = Math.max(ch.minX - ex, 0, ex - ch.maxX);
        const dzEye = Math.max(ch.minZ - ez, 0, ez - ch.maxZ);
        const dxFocus = Math.max(ch.minX - fx, 0, fx - ch.maxX);
        const dzFocus = Math.max(ch.minZ - fz, 0, fz - ch.maxZ);
        const dist = Math.min(Math.hypot(dxEye, dzEye), Math.hypot(dxFocus, dzFocus));
        const prevLod = !camJump && ch._prevLod !== undefined ? ch._prevLod : -1;
        const lodIdx = this.selectTerrainChunkLod(dist, prevLod);
        ch._prevLod = lodIdx;
        if (lodIdx === 0) lod0Chunks++;
        else if (lodIdx === 1) lod1Chunks++;
        else lod2Chunks++;
        const lodMesh = ch.lods[lodIdx] || ch.lods[0];
        const lod0Mesh = ch.lods[0];
        const triCount = lodMesh.totalTriangles || lodMesh.count / 3;
        activeTriangles += triCount;
        activeGridTriangles += lodMesh.gridTriangles || lodMesh.count / 3;
        maxLod0Triangles += lod0Mesh.totalTriangles || lod0Mesh.count / 3;
        maxLod0GridTriangles += lod0Mesh.gridTriangles || lod0Mesh.count / 3;

        if (
          this._isAABBInFrustum(
            fPlanes,
            ch.minX,
            (ch.minY !== undefined ? ch.minY : -16) - 3.5,
            ch.minZ,
            ch.maxX,
            (ch.maxY !== undefined ? ch.maxY : 64) + 2.5,
            ch.maxZ
          )
        ) {
          visibleChunks++;
          drawnTriangles += triCount;
          gl.bindVertexArray(lodMesh.vao);
          gl.drawElements(gl.TRIANGLES, lodMesh.count, gl.UNSIGNED_INT, 0);
          this._drawCallsThisFrame++;
        } else {
          culledChunks++;
        }
      }
      this.lastTerrainLodStats = {
        totalChunks: this.terrainLodChunks.length,
        lod0Chunks,
        lod1Chunks,
        lod2Chunks,
        visibleChunks,
        culledChunks,
        drawnTriangles,
        activeTriangles,
        activeGridTriangles,
        maxLod0Triangles,
        maxLod0GridTriangles,
      };
    } else if (this.terrainVao) {
      gl.enable(gl.CULL_FACE);
      Mat4.identity(this.identMat);
      this._drawLitMesh(this.terrainVao, this.identMat, [1, 1, 1], 0.0, 0.0, 1.0);
      visibleChunks = 1;
    }
    this.lastRenderStats.visibleChunks = visibleChunks;
    this.lastRenderStats.culledChunks = culledChunks;

    // 2. Scenery Props (Frustum + Fog-Horizon Culled & Bucketed by VAO to minimize WebGL state switches!)
    const flicker = 0.72 + 0.28 * Math.sin(world.time * 13.5);
    const camX = cameraState.eyeX;
    const camZ = cameraState.eyeZ;
    const maxPropDistSq = cameraState.mode === 'commander' ? 420 * 420 : 265 * 265;
    for (const bucket of this._propBuckets.values()) bucket.length = 0;
    let visibleProps = 0;
    let culledProps = 0;
    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      const pMat = this._ensurePropRenderCache(prop);
      const dx = prop.x - camX;
      const dz = prop.z - camZ;
      if (!prop._isMajorLandmark && dx * dx + dz * dz > maxPropDistSq) {
        culledProps++;
        continue;
      }
      if (!this._isSphereInFrustum(fPlanes, prop.x, prop._cullCenterY, prop.z, prop._cullRadius)) {
        culledProps++;
        continue;
      }
      visibleProps++;
      const mesh = this._getPropMesh(prop.kind);
      if (!mesh) continue;
      if (prop.kind === 'brazier') {
        this._drawLitMesh(mesh, pMat, [1, 1, 1], 0.0, 0.55 * flicker, 1.0);
        continue;
      }
      if (prop.kind === 'birch_tree_fall' || prop.kind === 'birch_tree_maroon') {
        const autumnTint = prop.kind === 'birch_tree_maroon' ? [0.84, 0.24, 0.16] : [1.05, 0.56, 0.22];
        const autumnMix = prop.kind === 'birch_tree_maroon' ? 0.50 : 0.44;
        if (mesh.isOfficial || mesh.hasAlphaCutout || mesh.doubleSided) gl.disable(gl.CULL_FACE);
        else gl.enable(gl.CULL_FACE);
        this._drawLitMesh(mesh, pMat, autumnTint, autumnMix, 0.0, 1.0);
        continue;
      }
      if (prop.kind === 'spawnflag') {
        // Silverback spawnflag entities are invisible server-side spawn anchors (BASEOBJ_NO_RENDER)
        continue;
      }
      let bucket = this._propBuckets.get(mesh);
      if (!bucket) {
        bucket = [];
        this._propBuckets.set(mesh, bucket);
      }
      bucket.push(pMat);
    }
    const neutralRockMap = (
      world.mapDef?.id === 'energy2' ||
      world.mapDef?.id === 'glacierpeak' ||
      world.mapDef?.id === 'winter' ||
      world.mapDef?.id === 'snowblind' ||
      world.mapDef?.id === 'sacrificeledge'
    );
    gl.uniform1f(this.worldLocs.emissive, 0.0);
    gl.uniform1f(this.worldLocs.alpha, 1.0);
    for (const [mesh, mats] of this._propBuckets.entries()) {
      if (mats.length === 0 || mesh.additive) continue;
      if (mesh.isOfficial || mesh.hasAlphaCutout || mesh.doubleSided) gl.disable(gl.CULL_FACE);
      else gl.enable(gl.CULL_FACE);
      const isNeutralRock = neutralRockMap && (mesh === this.drxModels.mossrock || mesh === this.drxModels.mossrock_dark || mesh === this.drxModels.rock_1);
      gl.uniform3fv(this.worldLocs.tint, isNeutralRock ? [0.74, 0.76, 0.80] : [1, 1, 1]);
      gl.uniform1f(this.worldLocs.tintMix, isNeutralRock ? 0.38 : 0.0);
      gl.uniform1f(this.worldLocs.isOfficial, mesh.isOfficial ? 1.0 : 0.0);
      gl.uniform1f(this.worldLocs.alphaCutout, mesh.hasAlphaCutout ? 1.0 : 0.0);
      gl.bindVertexArray(mesh.vao);
      for (let k = 0; k < mats.length; k++) {
        gl.uniformMatrix4fv(this.worldLocs.model, false, mats[k]);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
        this._drawCallsThisFrame++;
      }
    }
    // Additive world props (official waterfalls, rivers, steam & rapids from savage0.s2z)
    let drewAddProp = false;
    for (const [mesh, mats] of this._propBuckets.entries()) {
      if (mats.length === 0 || !mesh.additive) continue;
      if (!drewAddProp) {
        gl.disable(gl.CULL_FACE);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.depthMask(false);
        gl.uniform3fv(this.worldLocs.tint, [1.0, 1.0, 1.0]);
        gl.uniform1f(this.worldLocs.tintMix, 0.0);
        gl.uniform1f(this.worldLocs.isOfficial, mesh.isOfficial ? 1.0 : 0.0);
        gl.uniform1f(this.worldLocs.alphaCutout, 0.0);
        drewAddProp = true;
      }
      const isSteamMesh = mesh.key === 'waterfallsteam';
      gl.uniform1f(this.worldLocs.emissive, isSteamMesh ? 0.55 : 1.15);
      gl.uniform1f(this.worldLocs.alpha, isSteamMesh ? 0.30 : 0.90);
      gl.bindVertexArray(mesh.vao);
      for (let k = 0; k < mats.length; k++) {
        gl.uniformMatrix4fv(this.worldLocs.model, false, mats[k]);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
        this._drawCallsThisFrame++;
      }
    }
    if (drewAddProp) {
      gl.depthMask(true);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(this.worldLocs.emissive, 0.0);
      gl.uniform1f(this.worldLocs.alpha, 1.0);
    }
    this.lastRenderStats.visibleProps = visibleProps;
    this.lastRenderStats.culledProps = culledProps;

    // 3. Official Gold & Redstone Mines
    const pulse = 0.16 + 0.12 * Math.sin(world.time * 3.2);
    for (const m of world.mines) {
      if (m.amount <= 0) continue;
      if (!this._isSphereInFrustum(fPlanes, m.x, m.y + 2.2, m.z, 8.5)) continue;
      const mesh = m.type === 'gold'
        ? this.gpuMeshes.goldMine
        : (m.isSmall && this.gpuMeshes.redstoneMineSmall) || this.gpuMeshes.redstoneMine;
      // Restore 1:1 Silverback64 mine scale (extract_drx_assets baked goldMine/redstoneMine at 0.75x of SMDL_TO_METERS)
      const ms = m.scale || 1.0;
      const mineScale = ms * (mesh?.isOfficial && !m.isSmall ? 4.0 / 3.0 : 1.0);
      Mat4.fromTranslationRotationScale(this.modelMat, m.x, m.y, m.z, m.yaw, 0, 0, mineScale, mineScale, mineScale);
      if (mesh.isOfficial) {
        const isRedstoneCrystal = m.type === 'redstone';
        const em = isRedstoneCrystal ? 0.08 + pulse * 0.10 : 0.02 + pulse * 0.04;
        const mineTint = isRedstoneCrystal
          ? (neutralRockMap ? [0.66, 0.42, 0.42] : [0.82, 0.78, 0.78])
          : [1, 1, 1];
        const mineMix = isRedstoneCrystal ? (neutralRockMap ? 0.18 : 0.15) : 0.0;
        this._drawLitMesh(mesh, this.modelMat, mineTint, mineMix, em, 1.0);
      } else {
        const em = m.type === 'redstone' ? 0.55 + pulse * 1.4 : 0.22 + pulse * 0.6;
        this._drawLitMesh(mesh, this.modelMat, [1, 1, 1], 0.0, em, 1.0);
      }
    }

    // 4. Operational Structures (with Official .clip GPU Idle Loops & Organic/Brazier Idle Animations!)
    let clipAnimatedBldgs = 0;
    let idleAnimatedBldgs = 0;
    for (const b of world.buildings) {
      if (b.hp <= 0 || !b.built) continue;
      const st = this.getBuildingRenderState(b, world);
      const hasClipRig = Boolean(st.bRig && st.mesh && st.mesh.isOfficial);
      if (hasClipRig) clipAnimatedBldgs++;
      else idleAnimatedBldgs++;
      const bRad = Math.max(14.0, (b.radius || 4.0) * 2.8);
      if (!this._isSphereInFrustum(fPlanes, b.x, b.y + 4.0, b.z, bRad)) continue;
      const teamCol = world.getTeamColor(b.team);
      Mat4.fromTranslationRotationScale(
        this.modelMat,
        b.x,
        b.y,
        b.z,
        b.yaw,
        0,
        0,
        st.scaleX,
        st.scaleY,
        st.scaleZ
      );
      const flash = b.hitFlash > 0 ? 0.65 : st.emissiveIdle || 0.04;
      const tintMix = st.mesh && st.mesh.isOfficial ? 0.14 : 0.25;
      if (hasClipRig) {
        this._setSkinUniforms(this.worldLocs, st.bRig, {
          animClip: 'idle',
          animTime: (world.time || 0) + (b.id || 0) * 0.41,
          animBlend: 1.0,
        });
        this._drawLitMesh(st.mesh, this.modelMat, teamCol, tintMix, flash, 1.0);
        gl.uniform1f(this.worldLocs.skinMode, 0.0);
      } else {
        this._drawLitMesh(st.mesh, this.modelMat, teamCol, tintMix, flash, 1.0);
      }
    }
    this.lastBuildingAnimStats = {
      clipAnimated: clipAnimatedBldgs,
      idleAnimated: idleAnimatedBldgs,
      fxEmitters: 0,
    };

    // 5. Planted Demo Charges & Faction Tactical Deployables (Official SMDL world models + additive _fx meshes!)
    for (const dc of world.demoCharges) {
      if (!this._isSphereInFrustum(fPlanes, dc.x, dc.y + 0.5, dc.z, 2.5)) continue;
      const blink = Math.sin(world.time * 22) > 0 ? 1.15 : 0.22;
      const dcMesh = this.drxModels.item_demopack_world || this.gpuMeshes.demoCharge;
      const sc = dcMesh?.isOfficial ? 1.2 : 1.1;
      Mat4.fromTranslationRotationScale(this.modelMat, dc.x, dc.y, dc.z, dc.yaw || 0, 0, 0, sc, sc, sc);
      this._drawLitMesh(dcMesh, this.modelMat, [1.0, 0.28, 0.18], dcMesh?.isOfficial ? 0.12 : 0.45, blink * (dcMesh?.isOfficial ? 0.35 : 1.0), 1.0);
    }
    for (const dep of world.deployables || []) {
      if (!this._isSphereInFrustum(fPlanes, dep.x, dep.y + 0.6, dep.z, 3.2)) continue;
      const blink = 0.45 + 0.35 * Math.sin(world.time * 9.0 + (dep.id || 0));
      const dk = String(dep.kind || dep.typeName || '').toLowerCase();
      let solidKey = null;
      let fxKey = null;
      let sc = 1.0;
      let yaw = dep.yaw || 0;
      let tint = [1.0, 1.0, 1.0];
      let tintMix = 0.08;
      let emissive = 0.18;
      let fxTint = [1.0, 0.92, 0.85];
      let fxEmissive = 1.1;
      let fxAlpha = 0.82;
      let fallbackMesh = this.gpuMeshes.demoCharge;
      let fbScale = [0.7, 0.5, 0.7];

      if (dk.includes('landmine')) {
        solidKey = 'item_land_mine_world';
        sc = 2.0; // official human_landmine.object scale = 2.0
        tint = [0.98, 0.82, 0.38];
        emissive = 0.14 + blink * 0.20;
        fbScale = [0.65, 0.45, 0.65];
      } else if (dk.includes('sensor') || dk.includes('electric_eye')) {
        solidKey = 'item_electric_eye_world';
        fxKey = 'item_electric_eye_world_fx';
        sc = 1.0; // official human_motion_sensor.object scale = 1.0
        yaw = (dep.yaw || 0) + world.time * 1.35;
        tint = [0.95, 0.96, 1.0];
        fxTint = [1.0, 0.42, 0.36];
        fxEmissive = 1.15 + 0.25 * Math.sin(world.time * 6.0);
        fxAlpha = 0.78;
      } else if (dk.includes('fire_trap') || dk.includes('fire_ward') || dk.includes('fireward')) {
        solidKey = 'item_fireward_world';
        fxKey = 'item_fireward_world_fx';
        sc = 1.0; // official beast_fire_trap.object scale = 1.0
        yaw = (dep.yaw || 0) + world.time * 0.6;
        tint = [1.0, 0.68, 0.32];
        emissive = 0.35 + blink * 0.35;
        fxTint = [1.0, 0.74, 0.28];
        fxEmissive = 1.25 + 0.25 * Math.sin(world.time * 14.0);
        fxAlpha = 0.90;
        fbScale = [0.85, 0.85, 0.85];
      } else if (dk.includes('snare')) {
        fxKey = 'item_snare_world_fx';
        sc = 1.25;
        yaw = (dep.yaw || 0) + world.time * 0.9;
        tint = [0.35, 0.95, 0.58];
        fxTint = [0.42, 1.0, 0.62];
        fxEmissive = 1.05;
        fxAlpha = 0.86;
        fbScale = [0.78, 0.38, 0.78];
      } else if (dk.includes('imobilizer') || dk.includes('immobilizer')) {
        solidKey = 'item_immobilizer_world';
        sc = 1.25;
        yaw = (dep.yaw || 0) + world.time * 2.4;
        tint = [0.55, 0.78, 1.0];
        emissive = 0.28 + blink * 0.32;
      } else if (dk.includes('disruptor') || dk.includes('disrupter')) {
        solidKey = 'item_disrupter_world';
        fxKey = 'item_disrupter_world_fx';
        sc = 1.25;
        yaw = (dep.yaw || 0) + world.time * 2.8;
        tint = [0.45, 0.82, 1.0];
        fxTint = [0.45, 0.88, 1.0];
        emissive = 0.25 + blink * 0.35;
      } else if (dk.includes('relocater') || dk.includes('relocator')) {
        solidKey = 'item_relocator_world';
        fxKey = 'item_relocator_world_fx';
        sc = 2.0; // official human_relocater.object scale = 2.0
        yaw = (dep.yaw || 0) + world.time * 1.6;
        tint = [0.45, 0.90, 1.0];
        fxTint = [0.42, 0.92, 1.0];
        emissive = 0.25 + blink * 0.25;
        fallbackMesh = this.drxModels.relocator || this.gpuMeshes.beaconPillar || this.gpuMeshes.demoCharge;
      } else if (dk.includes('demo_pack') || dk.includes('demopack')) {
        solidKey = 'item_demopack_world';
        sc = 1.2;
        tint = [1.0, 0.35, 0.22];
        emissive = 0.22 + blink * 0.30;
      } else if (dk.includes('medkit') || dk.includes('medpack')) {
        solidKey = 'item_medpack_world';
        sc = 2.0;
        tint = [0.95, 1.0, 0.95];
        emissive = 0.16;
      } else if (dk.includes('portal')) {
        solidKey = 'item_portal_world';
        fxKey = 'item_portal_world_fx';
        sc = 0.45;
        yaw = (dep.yaw || 0) + world.time * 1.2;
        tint = [0.42, 0.98, 0.82];
        fxTint = [0.35, 0.98, 0.78];
        fallbackMesh = this.gpuMeshes.beaconPillar || this.gpuMeshes.demoCharge;
        fbScale = [1.25, 0.22, 1.25];
      } else if (dk.includes('sacrifice') || dk.includes('immolate')) {
        solidKey = 'item_sacrifice_world';
        fxKey = 'item_sacrifice_world_fx';
        sc = 2.0;
        fxTint = [1.0, 0.52, 0.16];
      } else {
        continue;
      }

      const solidMesh = solidKey ? this.drxModels[solidKey] : null;
      const fxMesh = fxKey ? this.drxModels[fxKey] : null;
      if (solidMesh) {
        Mat4.fromTranslationRotationScale(this.modelMat, dep.x, dep.y, dep.z, yaw, 0, 0, sc, sc, sc);
        this._drawLitMesh(solidMesh, this.modelMat, tint, tintMix, emissive, 1.0);
      } else if (!fxMesh && fallbackMesh) {
        Mat4.fromTranslationRotationScale(this.modelMat, dep.x, dep.y, dep.z, yaw, 0, 0, fbScale[0], fbScale[1], fbScale[2]);
        this._drawLitMesh(fallbackMesh, this.modelMat, tint, 0.55, 0.5 + blink * 0.4, 1.0);
      }
      if (fxMesh) {
        Mat4.fromTranslationRotationScale(this.modelMat, dep.x, dep.y, dep.z, yaw, 0, 0, sc, sc, sc);
        gl.disable(gl.CULL_FACE);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.depthMask(false);
        this._drawLitMesh(fxMesh, this.modelMat, fxTint, 0.14, fxEmissive, fxAlpha);
        gl.depthMask(true);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
    }

    // 6. Articulated Units & Wilderness NPCs (Monkit, Chiprel, Oschore, Kongor, Bearloth)
    for (const u of world.units) {
      if (u.inCommanderSeat || u.isSpectator) continue;
      if (u.dead && !(u.deathAnimTimer > 0)) continue;
      if (!u.dead && (u.id === world.player?.id || u === cameraState.hideUnit) && cameraState.isFirstPerson) continue;
      if ((u.camoTimer || 0) > 0) continue;
      if (!this._isSphereInFrustum(fPlanes, u.x, u.y + 1.3, u.z, 3.8 * (u.scale || 1.0))) continue;
      this._drawEntityRigOrMesh(u, world, false);
    }
    for (const npc of world.npcs) {
      if (npc.dead && !(npc.deathAnimTimer > 0)) continue;
      if (!this._isSphereInFrustum(fPlanes, npc.x, npc.y + 1.5, npc.z, 4.4 * (npc.scale || 1.0))) continue;
      this._drawEntityRigOrMesh(npc, world, false);
    }

    // 7. Authentic 3D Solid/Cutout Projectiles (Crossbow/Ballista/Tower arrow.model, Catapult/Behemoth rock.model, nade.model)
    let proj3DCount = 0;
    const pAlpha = this._interpAlpha;
    for (const p of world.projectiles || []) {
      const px = pAlpha < 0.999 && p.renderPrevX !== undefined ? p.renderPrevX + (p.x - p.renderPrevX) * pAlpha : p.x;
      const py = pAlpha < 0.999 && p.renderPrevY !== undefined ? p.renderPrevY + (p.y - p.renderPrevY) * pAlpha : p.y;
      const pz = pAlpha < 0.999 && p.renderPrevZ !== undefined ? p.renderPrevZ + (p.z - p.renderPrevZ) * pAlpha : p.z;
      const pInfo = this.getProjectileRenderInfo(p);
      if (pInfo.mesh && !pInfo.isAdditiveModel) {
        proj3DCount++;
        if (!this._isSphereInFrustum(fPlanes, px, py, pz, 3.5 * pInfo.scale)) continue;
        if (pInfo.doubleSided) gl.disable(gl.CULL_FACE);
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          px,
          py,
          pz,
          pInfo.yaw,
          pInfo.pitch,
          pInfo.roll,
          pInfo.scale,
          pInfo.scale,
          pInfo.scale
        );
        const tintCol = p.fx?.tintOverride || p.color || [1, 1, 1];
        const tintMix = p.fx?.tintOverride ? 0.68 : pInfo.isOfficial ? 0.06 : 0.16;
        const emissive = p.fx?.emissiveOverride !== undefined ? p.fx.emissiveOverride : 0.14;
        this._drawLitMesh(pInfo.mesh, this.modelMat, tintCol, tintMix, emissive, 1.0);
        if (pInfo.doubleSided) gl.enable(gl.CULL_FACE);
      } else if (!pInfo.mesh && !pInfo.billboardSprite) {
        if (!this._isSphereInFrustum(fPlanes, px, py, pz, 2.5)) continue;
        Mat4.fromTranslationRotationScale(
          this.modelMat, px, py, pz, p.yaw || 0, p.pitch || 0, 0, p.scale || 0.8, p.scale || 0.8, p.scale || 0.8
        );
        this._drawLitMesh(this.gpuMeshes.projectile, this.modelMat, p.color || [1, 1, 1], 0.85, 0.95, 1.0);
      }
    }

    // 8. Translucent Pass: Reflective Water, Selection Rings, Officer Halos, Rally Beacons & Unbuilt Structures
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    if (this.waterVao) {
      Mat4.identity(this.identMat);
      this._drawLitMesh(this.waterVao, this.identMat, [1, 1, 1], 0.0, 0.0, 0.78);
    }

    // Procedural waterfall fallback only when official savage0.s2z waterfall.model is not loaded
    if (!this.drxModels.waterfall && this.gpuMeshes.beaconPillar && Array.isArray(world.props)) {
      const wfShimmer = 0.78 + 0.16 * Math.sin((world.time || 0) * 7.5);
      for (let wi = 0; wi < world.props.length; wi++) {
        const pr = world.props[wi];
        if (!pr || pr.kind !== 'waterfall') continue;
        if (!this._isSphereInFrustum(fPlanes, pr.x, pr.y + 5.0, pr.z, 18.0)) continue;
        const ps = pr.scale || 1.0;
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          pr.x,
          pr.y,
          pr.z,
          pr.yaw || 0,
          0,
          0,
          2.6 * ps,
          12.0 * ps,
          1.3 * ps
        );
        this._drawLitMesh(this.gpuMeshes.beaconPillar, this.modelMat, [0.88, 0.96, 1.0], 0.9, wfShimmer, 0.56);
      }
    }

    // Translucent Full-Scale Structures Under Construction (matching Savage DRX additive cyan-white hologram glow)
    if (typeof gl.blendFunc === 'function' && gl.ONE !== undefined) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    }
    const shimmer = 0.92 + 0.08 * Math.sin(world.time * 4.0);
    for (const b of world.buildings) {
      if (b.hp <= 0 || b.built) continue;
      const st = this.getBuildingRenderState(b, world);
      if (b.team === 'ally') {
        const ringCol = [0.98, 0.80, 0.24];
        const rr = b.radius * 1.15;
        Mat4.fromTranslationRotationScale(this.modelMat, b.x, b.y + 0.06, b.z, world.time * 0.35, 0, 0, rr, 1, rr);
        this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, ringCol, 1.0, 0.85, 0.52);
      }

      Mat4.fromTranslationRotationScale(
        this.modelMat,
        b.x,
        b.y,
        b.z,
        b.yaw,
        0,
        0,
        st.scaleX,
        st.scaleY,
        st.scaleZ
      );
      const isBeastBld = b.faction === 'beast';
      const holoCol = isBeastBld ? [0.84, 0.94, 1.0] : (b.team === 'ally' ? [0.64, 0.95, 0.88] : [0.74, 0.94, 0.98]);
      const flash = b.hitFlash > 0 ? 0.85 : (isBeastBld ? 0.48 : 0.44) * shimmer;
      const tintMix = 0.90;
      const holoAlpha = st.alpha * 0.68;
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      this._drawLitMesh(st.mesh, this.modelMat, holoCol, tintMix, flash, Math.min(0.58, holoAlpha));
      gl.enable(gl.CULL_FACE);
    }
    if (typeof gl.blendFunc === 'function' && gl.ONE_MINUS_SRC_ALPHA !== undefined) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    const sixthSenseActive = Boolean((world.player?.sixthSenseTimer || 0) > 0 && world.player);
    for (const u of world.units) {
      if (u.dead || u.inCommanderSeat) continue;
      const pose = this._lerpEntityPose(u);
      const ux = pose.x;
      const uy = pose.y;
      const uz = pose.z;

      // Beast Camouflage (beast_camouflage.state) Translucent Stealth Shimmer Pass
      if ((u.camoTimer || 0) > 0 && !((u.id === world.player?.id || u === cameraState.hideUnit) && cameraState.isFirstPerson)) {
        if (this._isSphereInFrustum(fPlanes, ux, uy + 1.3, uz, 3.8 * (u.scale || 1.0))) {
          if (u.team === 'ally') {
            const camoAlpha = 0.32 + 0.08 * Math.sin(world.time * 6.0);
            this._drawEntityRigOrMesh(u, world, false, camoAlpha, [0.45, 0.92, 0.88]);
          } else {
            const distCam = Math.hypot(ux - (this.camPos?.x || 0), uz - (this.camPos?.z || 0));
            let revealed = distCam <= 8.0 || Boolean(u.revealedBySensor);
            if (!revealed && sixthSenseActive) {
              revealed = Math.hypot(ux - world.player.x, uz - world.player.z) <= 45.0;
            }
            if (!revealed && Array.isArray(world.deployables)) {
              for (let i = 0; i < world.deployables.length; i++) {
                const dep = world.deployables[i];
                if (
                  dep &&
                  dep.team === 'ally' &&
                  (dep.kind === 'motion_sensor' || dep.kind === 'eye_ward' || dep.kind === 'beast_ward') &&
                  Math.hypot(ux - dep.x, uz - dep.z) <= (dep.radius || 22.0)
                ) {
                  revealed = true;
                  break;
                }
              }
            }
            if (revealed) {
              const enemyCamoAlpha = 0.18 + 0.04 * Math.sin(world.time * 6.0);
              this._drawEntityRigOrMesh(u, world, false, enemyCamoAlpha, [0.45, 0.92, 0.88]);
            }
          }
        }
      }

      if (u.selected) {
        const r = u.radius * 1.45;
        Mat4.fromTranslationRotationScale(this.modelMat, ux, uy + 0.07, uz, 0, 0, 0, r, 1, r);
        this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, [0.25, 0.98, 0.58], 1.0, 0.95, 0.88);
      }
      if (u.isOfficer && cameraState.mode === 'commander' && !world.drxRemoteActive && !((u.id === world.player?.id || u === cameraState.hideUnit) && cameraState.isFirstPerson) && !((u.camoTimer || 0) > 0 && u.team !== 'ally')) {
        const r = u.radius * 2.1;
        Mat4.fromTranslationRotationScale(this.modelMat, ux, uy + 0.05, uz, world.time, 0, 0, r, 1, r);
        this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, [1.0, 0.82, 0.25], 1.0, 0.85, 0.55);
      }
    }

    if (world.shadowGhostUnit && !world.shadowGhostUnit.dead) {
      const gu = world.shadowGhostUnit;
      if (this._isSphereInFrustum(fPlanes, gu.x, gu.y + 1.3, gu.z, 4.2 * (gu.scale || 1.0))) {
        this._drawEntityRigOrMesh(gu, world, false, 0.44, [0.18, 0.94, 1.0]);
        const gr = (gu.radius || 0.45) * 1.65;
        Mat4.fromTranslationRotationScale(this.modelMat, gu.x, gu.y + 0.08, gu.z, 0, 0, 0, gr, 1, gr);
        this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, [0.18, 0.94, 1.0], 0.78, 0.92, 0.9);
      }
    }

    if (world.selectedBuilding && world.selectedBuilding.hp > 0) {
      const b = world.selectedBuilding;
      const r = b.radius * 1.28;
      Mat4.fromTranslationRotationScale(this.modelMat, b.x, b.y + 0.09, b.z, 0, 0, 0, r, 1, r);
      this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, [0.98, 0.84, 0.28], 1.0, 0.9, 0.85);
    }

    const rally = world.teams.ally.rally;
    if (rally.until > world.time) {
      const ry = world.heightAt(rally.x, rally.z);
      Mat4.fromTranslationRotationScale(this.modelMat, rally.x, ry, rally.z, world.time * 2, 0, 0, 1, 1, 1);
      this._drawLitMesh(this.gpuMeshes.beaconPillar, this.modelMat, [1.0, 0.82, 0.24], 1.0, 1.2, 0.34);
    }

    // Authentic Silverback64 Commander Attack target vertical selection beam (drawn for active nearby Attack targets)
    const cmdTask = world.drxPov?.cmdTask;
    if (
      this.gpuMeshes.beaconPillar &&
      cmdTask &&
      Number.isFinite(Number(cmdTask.x)) &&
      Number.isFinite(Number(cmdTask.z))
    ) {
      const isAttackGoal = Number(cmdTask.goalId) === 3 || String(cmdTask.goal || '').toLowerCase() === 'attack';
      const tx = Number(cmdTask.x);
      const tz = Number(cmdTask.z);
      const ty = world.heightAt(tx, tz);
      const distTask = Math.hypot(tx - camX, tz - camZ);
      if (isAttackGoal && distTask < 45 && this._isSphereInFrustum(fPlanes, tx, ty + 14.0, tz, 18.0)) {
        const outerCol = [1.0, 0.36, 0.22];
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        Mat4.fromTranslationRotationScale(this.modelMat, tx, ty, tz, (world.time || 0) * 1.4, 0, 0, 0.72, 4.8, 0.72);
        this._drawLitMesh(this.gpuMeshes.beaconPillar, this.modelMat, outerCol, 1.0, 1.15, 0.28);
        Mat4.fromTranslationRotationScale(this.modelMat, tx, ty, tz, -(world.time || 0) * 1.8, 0, 0, 0.36, 5.0, 0.36);
        this._drawLitMesh(this.gpuMeshes.beaconPillar, this.modelMat, [1.0, 0.97, 0.90], 1.0, 1.45, 0.48);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
    }

    for (const zone of world.aoeZones) {
      const alpha = Math.min(0.78, zone.life / zone.maxLife);
      Mat4.fromTranslationRotationScale(
        this.modelMat, zone.x, zone.y + 0.12, zone.z, world.time, 0, 0, zone.radius, 1, zone.radius
      );
      this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, zone.color, 1.0, 1.05, alpha);
    }

    if (world.tutorialState && world.tutorialState.active && !world.tutorialState.completed) {
      const step = world.tutorialState.steps?.[world.tutorialState.stepIndex];
      if (step && typeof step.triggerX === 'number' && typeof step.triggerZ === 'number') {
        const ty = world.heightAt(step.triggerX, step.triggerZ);
        const rad = step.radius || 5.5;
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          step.triggerX,
          ty + 0.14,
          step.triggerZ,
          world.time * 1.8,
          0,
          0,
          rad,
          1,
          rad
        );
        this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, [0.22, 0.98, 0.64], 1.0, 1.15, 0.82);
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          step.triggerX,
          ty,
          step.triggerZ,
          world.time * 2.2,
          0,
          0,
          0.95,
          1,
          0.95
        );
        this._drawLitMesh(
          this.gpuMeshes.beaconPillar,
          this.modelMat,
          [0.22, 0.98, 0.64],
          1.0,
          1.25,
          0.35
        );
      }
    }

    if (world.footyBall) {
      const fb = world.footyBall;
      const by = fb.y || world.heightAt(fb.x, fb.z) + 0.9;
      Mat4.fromTranslationRotationScale(
        this.modelMat,
        fb.x,
        world.heightAt(fb.x, fb.z) + 0.12,
        fb.z,
        world.time * 2.4,
        0,
        0,
        fb.radius || 1.6,
        1,
        fb.radius || 1.6
      );
      this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, [1.0, 0.85, 0.22], 1.0, 1.15, 0.85);
      Mat4.fromTranslationRotationScale(
        this.modelMat,
        fb.x,
        by,
        fb.z,
        world.time * 3.0,
        world.time * 1.8,
        0,
        1.35,
        1.35,
        1.35
      );
      this._drawLitMesh(
        this.gpuMeshes.projectile || this.gpuMeshes.demoCharge,
        this.modelMat,
        [1.0, 0.88, 0.28],
        0.85,
        1.1,
        0.96
      );
    }

    if (world.tagState && world.tagState.active && world.tagState.holderId) {
      const holder = world.units.find((u) => u.id === world.tagState.holderId && !u.dead);
      if (holder) {
        const hy = world.heightAt(holder.x, holder.z);
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          holder.x,
          hy + 0.12,
          holder.z,
          world.time * 3.2,
          0,
          0,
          2.2,
          1,
          2.2
        );
        this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, [1.0, 0.78, 0.18], 1.0, 1.25, 0.88);
      }
    }

    if (Array.isArray(world.goodieBags)) {
      for (let gi = 0; gi < world.goodieBags.length; gi++) {
        const bag = world.goodieBags[gi];
        if (!bag || bag.collected || (bag.life ?? 1) <= 0) continue;
        const isRemote = Boolean(bag.isRemoteBag);
        const isAmmoBox = bag.kind === 'ammo_box';
        const by = bag.y ?? world.heightAt(bag.x, bag.z) + (isRemote ? 0.02 : 0.35);
        const bob = isRemote ? 0 : Math.sin((world.time || 0) * 3.6 + bag.id) * 0.12;
        const spin = isRemote ? (Number(bag.yaw) || 0) : (world.time || 0) * 2.2;
        const officialBody = isAmmoBox ? this.drxModels.ammo_box_drx : this.drxModels.goodiebag_drx;
        const officialFx = isAmmoBox ? this.drxModels.ammo_box_drx_fx : this.drxModels.goodiebag_drx_fx;
        if (officialBody) {
          const bScale = isRemote ? (isAmmoBox ? 0.78 : 0.88) : 1.25;
          Mat4.fromTranslationRotationScale(
            this.modelMat,
            bag.x,
            by + bob,
            bag.z,
            spin,
            0,
            0,
            bScale,
            bScale,
            bScale
          );
          this._drawLitMesh(officialBody, this.modelMat, [1, 1, 1], 0.0, 0.12, 1.0);
          if (officialFx) {
            gl.disable(gl.CULL_FACE);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
            gl.depthMask(false);
            const fxScale = bScale * (0.96 + 0.06 * Math.sin((world.time || 0) * 6.5 + (bag.id || 0)));
            Mat4.fromTranslationRotationScale(
              this.modelMat,
              bag.x,
              by + bob,
              bag.z,
              spin,
              0,
              0,
              fxScale,
              fxScale * 1.06,
              fxScale
            );
            this._drawLitMesh(officialFx, this.modelMat, [1.0, 0.92, 0.28], 0.25, 1.35, 0.92);
            gl.depthMask(true);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            gl.enable(gl.CULL_FACE);
          }
          continue;
        }
        const sx = isRemote ? (isAmmoBox ? 0.56 : 0.36) : 1.15;
        const sy = isRemote ? (isAmmoBox ? 0.38 : 0.36) : 1.15;
        const sz = isRemote ? (isAmmoBox ? 0.44 : 0.36) : 1.15;
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          bag.x,
          by + bob + (isRemote && isAmmoBox ? 0.12 : 0),
          bag.z,
          spin,
          0,
          0,
          sx,
          sy,
          sz
        );
        const bagMesh =
          isRemote && isAmmoBox
            ? (this.gpuMeshes.demoCharge || this.gpuMeshes.moneyBag || this.gpuMeshes.projectile)
            : (this.gpuMeshes.moneyBag || this.gpuMeshes.goodiebag || this.gpuMeshes.projectile);
        const bagCol = isRemote
          ? (isAmmoBox ? [0.22, 0.25, 0.30] : [0.24, 0.20, 0.16])
          : [1.0, 0.94, 0.42];
        const bagEmissive = isRemote
          ? 0.08
          : 0.38 + 0.16 * Math.sin((world.time || 0) * 4.2 + bag.id);
        this._drawLitMesh(
          bagMesh,
          this.modelMat,
          bagCol,
          isRemote ? 0.65 : 0.12,
          bagEmissive,
          1.0
        );
      }
    }

    this.updateWeatherParticles(world, cameraState);

    if (cameraState.ghostBuild) {
      const g = cameraState.ghostBuild;
      const ghostYaw = g.yaw || 0;
      const ghostCol = g.valid ? [0.22, 0.98, 0.48] : [1.0, 0.22, 0.22];
      const spec = BUILDING_OBB_SPECS[g.meshKey || g.id];
      if (this.gpuMeshes.obbFrame) {
        if (spec && Array.isArray(spec.parts) && spec.parts.length > 0) {
          const cy = Math.cos(ghostYaw);
          const sy = Math.sin(ghostYaw);
          for (let pi = 0; pi < spec.parts.length; pi++) {
            const pt = spec.parts[pi];
            const ox = pt.offsetX || 0;
            const oz = pt.offsetZ || 0;
            const px = g.x + ox * cy + oz * sy;
            const pz = g.z - ox * sy + oz * cy;
            Mat4.fromTranslationRotationScale(
              this.modelMat, px, g.y + 0.04, pz, ghostYaw, 0, 0, pt.halfX, 1, pt.halfZ
            );
            this._drawLitMesh(this.gpuMeshes.obbFrame, this.modelMat, ghostCol, 1.0, 1.05, 0.86);
          }
        } else {
          const hx = spec ? spec.halfX || spec.hx || 4.0 : g.radius || 4.0;
          const hz = spec ? spec.halfZ || spec.hz || 4.0 : g.radius || 4.0;
          Mat4.fromTranslationRotationScale(this.modelMat, g.x, g.y + 0.04, g.z, ghostYaw, 0, 0, hx, 1, hz);
          this._drawLitMesh(this.gpuMeshes.obbFrame, this.modelMat, ghostCol, 1.0, 1.05, 0.86);
        }
      } else {
        const gr = (g.radius || 4.0) * 1.08;
        Mat4.fromTranslationRotationScale(this.modelMat, g.x, g.y + 0.08, g.z, ghostYaw, 0, 0, gr, 1, gr);
        this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, ghostCol, 1.0, 0.95, 0.76);
      }
      const mesh = this.drxModels[g.meshKey] || this.gpuMeshes[g.meshKey] || this.gpuMeshes.garrison;
      Mat4.fromTranslationRotationScale(this.modelMat, g.x, g.y, g.z, ghostYaw, 0, 0, 1, 1, 1);
      this._drawLitMesh(mesh, this.modelMat, ghostCol, 0.88, 0.65, 0.55);
    } else if (cameraState.powerPreview) {
      const p = cameraState.powerPreview;
      Mat4.fromTranslationRotationScale(this.modelMat, p.x, p.y + 0.15, p.z, 0, 0, 0, p.radius, 1, p.radius);
      this._drawLitMesh(this.gpuMeshes.ring, this.modelMat, p.color, 1.0, 0.95, 0.78);
    }

    // 8b. Additive 3D Projectile Comets (Beast Blaze fireball4.model, Ember/Fireball fireball3.model, flame.model)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    for (const p of world.projectiles || []) {
      const pInfo = this.getProjectileRenderInfo(p);
      if (pInfo.mesh && pInfo.isAdditiveModel) {
        proj3DCount++;
        const px = pAlpha < 0.999 && p.renderPrevX !== undefined ? p.renderPrevX + (p.x - p.renderPrevX) * pAlpha : p.x;
        const py = pAlpha < 0.999 && p.renderPrevY !== undefined ? p.renderPrevY + (p.y - p.renderPrevY) * pAlpha : p.y;
        const pz = pAlpha < 0.999 && p.renderPrevZ !== undefined ? p.renderPrevZ + (p.z - p.renderPrevZ) * pAlpha : p.z;
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          px,
          py,
          pz,
          pInfo.yaw,
          pInfo.pitch,
          pInfo.roll,
          pInfo.scale,
          pInfo.scale,
          pInfo.scale
        );
        this._drawLitMesh(pInfo.mesh, this.modelMat, p.color || [1, 0.55, 0.12], 0.22, 1.35, 0.94);
      }
    }

    // 8b2. Additive 3D Building Effect Sub-Meshes (t_1_nl_* / 1_nl_* portals, strata vortex, fire/entropy wisps, electric arcs)
    for (const b of world.buildings) {
      if (b.hp <= 0 || !b.built) continue;
      const st = this.getBuildingRenderState(b, world);
      const fxMesh = st.mesh?.key ? this.drxModels[st.mesh.key + '_fx'] : null;
      if (!fxMesh) continue;
      const bRad = Math.max(14.0, (b.radius || 4.0) * 2.8);
      if (!this._isSphereInFrustum(fPlanes, b.x, b.y + 4.0, b.z, bRad)) continue;
      Mat4.fromTranslationRotationScale(
        this.modelMat,
        b.x,
        b.y,
        b.z,
        b.yaw || 0,
        0,
        0,
        st.scaleX,
        st.scaleY,
        st.scaleZ
      );
      if (st.bRig && fxMesh.isOfficial) {
        this._setSkinUniforms(this.worldLocs, st.bRig, {
          animClip: 'idle',
          animTime: (world.time || 0) + (b.id || 0) * 0.41,
          animBlend: 1.0,
        });
        this._drawLitMesh(fxMesh, this.modelMat, [1.2, 1.3, 1.4], 0.25, 2.4, 1.0);
        gl.uniform1f(this.worldLocs.skinMode, 0.0);
      } else {
        this._drawLitMesh(fxMesh, this.modelMat, [1.2, 1.3, 1.4], 0.25, 2.4, 1.0);
      }
    }

    // 8c. Batched Silverback FX Billboards, Building Idle FX, Weapon Glows (Chaplain/Blaze/Summoner), Ribbons & Beams!
    this._renderFXBatches(world, proj3DCount, cameraState);

    // Restore worldProg & albedoArray on TEXTURE0 before 1st-person viewmodel pass
    gl.useProgram(this.worldProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.albedoArray);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // 9. First-Person Official Savage DRX Weapon Viewmodel (Ranged Slot 2 + Melee Slot 1)!
    if (cameraState.isFirstPerson && cameraState.mode !== 'spectator' && world.player && !world.player.dead && !world.player.inCommanderSeat) {
      const fpAspect = this.canvas.width / Math.max(1, this.canvas.height);
      this._renderFirstPersonViewmodel(world, fpAspect);
    } else if (cameraState.isFirstPerson && cameraState.hideUnit && world.drxRemoteActive && !cameraState.hideUnit.dead) {
      const fpAspect = this.canvas.width / Math.max(1, this.canvas.height);
      this._renderFirstPersonViewmodel(world, fpAspect, cameraState.hideUnit);
    }
  }

  _renderFXBatches(world, proj3DCount = 0, cameraState = null) {
    const gl = this.gl;
    const maxQuads = this.fxMaxQuads || 2048;
    const alphaBuf = this.fxAlphaBuf;
    const addBuf = this.fxAddBuf;
    let alphaQuads = 0;
    let addQuads = 0;

    const camRx = this.viewMat[0];
    const camRy = this.viewMat[4];
    const camRz = this.viewMat[8];
    const camUx = this.viewMat[1];
    const camUy = this.viewMat[5];
    const camUz = this.viewMat[9];
    const camX = this.camPos.x;
    const camY = this.camPos.y;
    const camZ = this.camPos.z;

    const writeQuad = (
      buf,
      qIdx,
      x0, y0, z0, u0, v0,
      x1, y1, z1, u1, v1,
      x2, y2, z2, u2, v2,
      x3, y3, z3, u3, v3,
      layer, r, g, b, a
    ) => {
      let o = qIdx * 40;
      buf[o++] = x0; buf[o++] = y0; buf[o++] = z0; buf[o++] = u0; buf[o++] = v0; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
      buf[o++] = x1; buf[o++] = y1; buf[o++] = z1; buf[o++] = u1; buf[o++] = v1; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
      buf[o++] = x2; buf[o++] = y2; buf[o++] = z2; buf[o++] = u2; buf[o++] = v2; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
      buf[o++] = x3; buf[o++] = y3; buf[o++] = z3; buf[o++] = u3; buf[o++] = v3; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
    };

    const pushBillboard = (isAdd, x, y, z, halfSize, angle, layer, r, g, b, a) => {
      if (isAdd) {
        if (addQuads >= maxQuads) return;
      } else if (alphaQuads >= maxQuads) {
        return;
      }
      const ca = Math.cos(angle) * halfSize;
      const sa = Math.sin(angle) * halfSize;
      const ux = camRx * ca - camUx * sa;
      const uy = camRy * ca - camUy * sa;
      const uz = camRz * ca - camUz * sa;
      const vx = camRx * sa + camUx * ca;
      const vy = camRy * sa + camUy * ca;
      const vz = camRz * sa + camUz * ca;
      if (isAdd) {
        writeQuad(
          addBuf, addQuads++,
          x - ux - vx, y - uy - vy, z - uz - vz, 0.005, 0.995,
          x + ux - vx, y + uy - vy, z + uz - vz, 0.995, 0.995,
          x + ux + vx, y + uy + vy, z + uz + vz, 0.995, 0.005,
          x - ux + vx, y - uy + vy, z - uz + vz, 0.005, 0.005,
          layer, r, g, b, a
        );
      } else {
        writeQuad(
          alphaBuf, alphaQuads++,
          x - ux - vx, y - uy - vy, z - uz - vz, 0.005, 0.995,
          x + ux - vx, y + uy - vy, z + uz - vz, 0.995, 0.995,
          x + ux + vx, y + uy + vy, z + uz + vz, 0.995, 0.005,
          x - ux + vx, y - uy + vy, z - uz + vz, 0.005, 0.005,
          layer, r, g, b, a
        );
      }
    };

    const pushRibbonSeg = (x0, y0, z0, x1, y1, z1, hw0, hw1, u0, u1, layer, r, g, b, a) => {
      if (addQuads >= maxQuads) return;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dz = z1 - z0;
      if (dx * dx + dy * dy + dz * dz < 1e-6) return;
      const mx = (x0 + x1) * 0.5 - camX;
      const my = (y0 + y1) * 0.5 - camY;
      const mz = (z0 + z1) * 0.5 - camZ;
      let sx = dy * mz - dz * my;
      let sy = dz * mx - dx * mz;
      let sz = dx * my - dy * mx;
      const sLen = Math.hypot(sx, sy, sz);
      if (sLen < 1e-5) {
        sx = camUx; sy = camUy; sz = camUz;
      } else {
        sx /= sLen; sy /= sLen; sz /= sLen;
      }
      writeQuad(
        addBuf, addQuads++,
        x0 - sx * hw0, y0 - sy * hw0, z0 - sz * hw0, u0, 0.02,
        x1 - sx * hw1, y1 - sy * hw1, z1 - sz * hw1, u1, 0.02,
        x1 + sx * hw1, y1 + sy * hw1, z1 + sz * hw1, u1, 0.98,
        x0 + sx * hw0, y0 + sy * hw0, z0 + sz * hw0, u0, 0.98,
        layer, r, g, b, a
      );
    };

    // 1. Projectile billboard heads & tapered 3D ribbon trails (arrow_trail, magbeam, entropybeam, heal)
    for (const p of world.projectiles || []) {
      const fxCfg = p.fx || {};
      if (!p.projModel && fxCfg.billboardSprite) {
        const bName = fxCfg.billboardSprite;
        const bLayer = this.fxSprites[bName] ?? 15;
        const isAlphaHead = bName === 'shamanskull';
        const hs = (fxCfg.billboardSize || 0.68) * 0.5;
        const col = p.color || [1, 1, 1];
        pushBillboard(
          !isAlphaHead,
          p.x,
          p.y,
          p.z,
          hs,
          p.spinRoll || world.time * 6.0,
          bLayer,
          col[0] * (isAlphaHead ? 1.0 : 1.35),
          col[1] * (isAlphaHead ? 1.0 : 1.35),
          col[2] * (isAlphaHead ? 1.0 : 1.35),
          0.95
        );
      }
      if (fxCfg.fireShell) {
        const fLayer = this.fxSprites.fire_core ?? 10;
        pushBillboard(true, p.x, p.y, p.z, 0.85, world.time * 5.0, fLayer, 1.25, 0.65, 0.2, 0.88);
      }
      const pts = p.trailPoints;
      if (pts && pts.length >= 2 && fxCfg.ribbonSprite) {
        const rLayer = this.fxSprites[fxCfg.ribbonSprite] ?? 25;
        const rCol = fxCfg.ribbonColor || [1, 1, 1, 0.78];
        const baseHw = (fxCfg.ribbonWidth || 0.16) * 0.5;
        const n = pts.length;
        for (let k = 0; k < n - 1; k++) {
          const t0 = k / (n - 1);
          const t1 = (k + 1) / (n - 1);
          const aSeg = rCol[3] * ((t0 + t1) * 0.5);
          if (aSeg <= 0.02) continue;
          const p0 = pts[k];
          const p1 = pts[k + 1];
          pushRibbonSeg(
            p0.x, p0.y, p0.z,
            p1.x, p1.y, p1.z,
            baseHw * (0.12 + 0.88 * t0),
            baseHw * (0.12 + 0.88 * t1),
            0.02 + 0.96 * t0,
            0.02 + 0.96 * t1,
            rLayer,
            rCol[0] * 1.25,
            rCol[1] * 1.25,
            rCol[2] * 1.25,
            aSeg
          );
        }
      }
    }

    // 2. Weapon beams (Coilrifle rail, Discharger electric bolt, Fluxgun stream, Chaplain Heal, Entropy Surge)
    for (const bm of world.beams || []) {
      const bLayer = this.fxSprites[bm.sprite] ?? 27;
      const lifeRatio = Math.max(0, Math.min(1, bm.life / (bm.maxLife || 0.15)));
      const bCol = bm.color || [0.5, 0.95, 1.0, 0.95];
      const alpha = bCol[3] * lifeRatio;
      const dx = bm.x1 - bm.x0;
      const dy = bm.y1 - bm.y0;
      const dz = bm.z1 - bm.z0;
      const totalLen = Math.hypot(dx, dy, dz) || 1;
      const tileLen = bm.tileLen || 4.5;
      const segs = bm.jitter > 0 ? 5 : 1;
      const hw = (bm.width || 0.30) * 0.5 * (0.65 + 0.35 * lifeRatio);
      // Perpendicular basis for electric/entropy crackle jitter
      const px = -dz / (Math.hypot(dx, dz) || 1);
      const pz = dx / (Math.hypot(dx, dz) || 1);
      let prevX = bm.x0;
      let prevY = bm.y0;
      let prevZ = bm.z0;
      for (let s = 1; s <= segs; s++) {
        const frac = s / segs;
        let nx = bm.x0 + dx * frac;
        let ny = bm.y0 + dy * frac;
        let nz = bm.z0 + dz * frac;
        if (bm.jitter > 0 && s < segs) {
          const j1 = Math.sin((world.time || 0) * 44.0 + (bm.seed || 0) + s * 2.3) * bm.jitter;
          const j2 = Math.cos((world.time || 0) * 37.0 + (bm.seed || 0) + s * 3.1) * bm.jitter * 0.7;
          nx += px * j1;
          ny += j2;
          nz += pz * j1;
        }
        const u0 = 1.02 + ((s - 1) / segs) * (totalLen / tileLen);
        const u1 = 1.02 + frac * (totalLen / tileLen);
        pushRibbonSeg(
          prevX, prevY, prevZ,
          nx, ny, nz,
          hw, hw,
          u0, u1,
          bLayer,
          bCol[0] * 1.4,
          bCol[1] * 1.4,
          bCol[2] * 1.4,
          alpha
        );
        prevX = nx; prevY = ny; prevZ = nz;
      }
    }

    // 3. Particles (Shield Block starbursts & velocity sparks, Beast Blaze billowing flipbook fire, .effect bursts, blood, dust, smoke)
    const maxFxDistSq = cameraState && cameraState.mode === 'commander' ? 380 * 380 : 185 * 185;
    for (const fx of world.particles || []) {
      const pdx = fx.x - camX;
      const pdz = fx.z - camZ;
      if (pdx * pdx + pdz * pdz > maxFxDistSq) continue;
      const maxL = fx.maxLife || 0.5;
      const rem = Math.max(0, Math.min(1, fx.life / maxL));
      const age = 1.0 - rem;
      const isAdd = fx.additive !== undefined ? Boolean(fx.additive) : fx.blend !== 'alpha';

      let spriteName = fx.sprite || 'spark';
      if (Array.isArray(fx.flipbook) && fx.flipbook.length > 0) {
        const fIdx = Math.min(fx.flipbook.length - 1, Math.floor(age * fx.flipbook.length));
        spriteName = fx.flipbook[fIdx];
      }
      const layer = this.fxSprites[spriteName] ?? 0;

      let cr = fx.color ? fx.color[0] : fx.r !== undefined ? fx.r : 1.0;
      let cg = fx.color ? fx.color[1] : fx.g !== undefined ? fx.g : 1.0;
      let cb = fx.color ? fx.color[2] : fx.b !== undefined ? fx.b : 1.0;
      if (fx.colorStart && fx.colorEnd) {
        cr = fx.colorStart[0] + (fx.colorEnd[0] - fx.colorStart[0]) * age;
        cg = fx.colorStart[1] + (fx.colorEnd[1] - fx.colorStart[1]) * age;
        cb = fx.colorStart[2] + (fx.colorEnd[2] - fx.colorStart[2]) * age;
      }
      if (isAdd) {
        cr *= 1.32;
        cg *= 1.32;
        cb *= 1.32;
      }

      const fadeIn = age < 0.08 ? age / 0.08 : 1.0;
      const fadeOut = Math.pow(rem, isAdd ? 0.72 : 0.88);
      const alpha = Math.min(1.0, fadeIn * fadeOut * (fx.alphaPeak !== undefined ? fx.alphaPeak : 1.0));
      if (alpha < 0.01) continue;

      const curSize =
        fx.sizeStart !== undefined
          ? fx.size
          : fx.growth !== undefined
            ? Math.max(0.05, (fx.size || 0.3) + fx.growth * age * maxL)
            : (fx.size || 0.35) * (0.35 + 0.65 * rem);
      const hs = Math.max(0.03, curSize * 0.5);
      const pAngle = fx.rot !== undefined ? fx.rot : fx.angle || 0;

      if (fx.stretchVel > 0 && isAdd) {
        const spd = Math.hypot(fx.vx || 0, fx.vy || 0, fx.vz || 0);
        if (spd > 0.25 && addQuads < maxQuads) {
          const dirX = fx.vx / spd;
          const dirY = fx.vy / spd;
          const dirZ = fx.vz / spd;
          const halfLen = hs + spd * fx.stretchVel;
          const halfWid = hs * 0.55;
          const toCamX = fx.x - camX;
          const toCamY = fx.y - camY;
          const toCamZ = fx.z - camZ;
          let sx = dirY * toCamZ - dirZ * toCamY;
          let sy = dirZ * toCamX - dirX * toCamZ;
          let sz = dirX * toCamY - dirY * toCamX;
          const sLen = Math.hypot(sx, sy, sz) || 1;
          sx = (sx / sLen) * halfWid;
          sy = (sy / sLen) * halfWid;
          sz = (sz / sLen) * halfWid;
          const ax = dirX * halfLen;
          const ay = dirY * halfLen;
          const az = dirZ * halfLen;
          writeQuad(
            addBuf, addQuads++,
            fx.x - ax - sx, fx.y - ay - sy, fx.z - az - sz, 0.005, 0.995,
            fx.x + ax - sx, fx.y + ay - sy, fx.z + az - sz, 0.995, 0.995,
            fx.x + ax + sx, fx.y + ay + sy, fx.z + az + sz, 0.995, 0.005,
            fx.x - ax + sx, fx.y - ay + sy, fx.z - az + sz, 0.005, 0.005,
            layer, cr, cg, cb, alpha
          );
          continue;
        }
      }

      pushBillboard(isAdd, fx.x, fx.y, fx.z, hs, pAngle, layer, cr, cg, cb, alpha);
    }

    // 3b. Goodiebag Golden Rotating Aura & Loot Sparkle Emitters
    if (Array.isArray(world.goodieBags)) {
      const lStar = this.fxSprites.star ?? 14;
      const lOrb = this.fxSprites.pulse_orb ?? 15;
      const lFlame = this.fxSprites.fire_core ?? lOrb;
      for (let gi = 0; gi < world.goodieBags.length; gi++) {
        const bag = world.goodieBags[gi];
        if (!bag || bag.collected || (bag.life ?? 1) <= 0) continue;
        const isRemote = Boolean(bag.isRemoteBag);
        const isAmmoBox = bag.kind === 'ammo_box';
        const by = bag.y ?? world.heightAt(bag.x, bag.z) + (isRemote ? 0.04 : 0.35);
        const tAnim = isRemote ? (world.matchTime || world.time || 0) : (world.time || 0);
        const ph = tAnim * 4.2 + (bag.id || 0) * 1.5;
        if (isRemote) {
          const hasOfficialFx = Boolean(isAmmoBox ? this.drxModels.ammo_box_drx_fx : this.drxModels.goodiebag_drx_fx);
          if (!hasOfficialFx) {
            const auraSize = isAmmoBox ? 0.42 : 0.34;
            pushBillboard(true, bag.x, by + (isAmmoBox ? 0.22 : 0.18), bag.z, auraSize, ph * 0.25, lFlame, 1.45, 1.18, 0.22, 0.78);
          }
          continue;
        }
        const bob = Math.sin(tAnim * 3.6 + bag.id) * 0.12;
        const pulse = 0.55 + 0.35 * Math.sin(ph);
        // Golden rotating loot halo / orb
        pushBillboard(true, bag.x, by + bob + 0.35, bag.z, 0.45 * pulse, ph * 0.6, lOrb, 1.45, 1.15, 0.32, 0.72);
        // Golden sparkle motes around the bag
        pushBillboard(
          true,
          bag.x + Math.sin(ph) * 0.28,
          by + bob + 0.25 + Math.cos(ph * 1.3) * 0.16,
          bag.z + Math.cos(ph) * 0.28,
          0.26,
          ph * 1.8,
          lStar,
          1.55,
          1.25,
          0.48,
          0.85
        );
      }
    }

    // 4. Continuous Building Idle Animations & Ambient FX Emitters (Torches, Electric Arcs, Magnetic Rings, Spores)
    let buildingFxCount = 0;
    const tNow = world.time || 0;
    for (const b of world.buildings || []) {
      if (b.hp <= 0 || !b.built) continue;
      if (Math.hypot(b.x - camX, b.z - camZ) > 175) continue;
      const st = this.getBuildingRenderState(b, world);
      const animMeta = st.animMeta;
      const fxKind =
        animMeta?.fxKind ||
        (b.faction === 'beast' ? 'beast_organic' : 'torch');
      const emLoc = animMeta?.emitterLocal || [0, Math.max(3.2, (b.radius || 4.0) * 1.35), 0];
      const cy = Math.cos(b.yaw || 0);
      const sy = Math.sin(b.yaw || 0);
      const lx = emLoc[0] * st.scaleX;
      const ly = emLoc[1] * st.scaleY;
      const lz = emLoc[2] * st.scaleZ;
      const ex = b.x + lx * cy + lz * sy;
      const ey = b.y + ly;
      const ez = b.z - lx * sy + lz * cy;
      const ph = tNow * 5.2 + (b.id || 0) * 1.37;

      if (fxKind === 'electric') {
        const lSpark = this.fxSprites.spark ?? 0;
        const lArc = this.fxSprites.lightning_arc ?? lSpark;
        pushBillboard(true, ex, ey, ez, 0.95 + 0.25 * Math.sin(ph * 2.3), ph * 1.9, lArc, 0.55, 0.92, 1.45, 0.88);
        pushBillboard(true, ex + Math.sin(ph) * 0.45, ey + 0.35, ez + Math.cos(ph) * 0.45, 0.62, -ph * 2.4, lSpark, 0.75, 0.98, 1.5, 0.82);
      } else if (fxKind === 'magnetic') {
        const lOrb = this.fxSprites.pulse_orb ?? 15;
        const lStar = this.fxSprites.star ?? 0;
        pushBillboard(true, ex, ey, ez, 1.15 + 0.22 * Math.sin(ph), ph * 0.65, lOrb, 0.62, 0.82, 1.48, 0.78);
        pushBillboard(true, ex, ey + 0.42 * Math.sin(ph * 0.8), ez, 0.68, -ph * 1.1, lStar, 0.88, 0.95, 1.5, 0.72);
      } else if (fxKind === 'chemical') {
        const lSmoke = this.fxSprites.smoke_puff ?? 2;
        const rise = (tNow * 0.85 + (b.id || 0) * 0.3) % 1.0;
        pushBillboard(false, ex + Math.sin(ph * 0.4) * 0.35, ey + rise * 1.8, ez, 0.95 + rise * 0.65, ph * 0.25, lSmoke, 0.38, 0.92, 0.42, 0.52 * (1 - rise));
      } else if (fxKind === 'beast_organic' || fxKind === 'sanctuary') {
        const lMote = this.fxSprites.heal_mote ?? (this.fxSprites.pulse_orb ?? 15);
        const lSwirl = this.fxSprites.entropy_swirl ?? lMote;
        const rise = (tNow * 0.65 + (b.id || 0) * 0.21) % 1.0;
        pushBillboard(true, ex, ey + 0.25, ez, 0.95 + 0.18 * Math.sin(ph * 0.7), ph * 0.45, lSwirl, 0.35, 1.28, 0.78, 0.66);
        pushBillboard(true, ex + Math.cos(ph * 0.6) * 0.65, ey + rise * 1.65, ez + Math.sin(ph * 0.6) * 0.65, 0.42, -ph, lMote, 0.52, 1.35, 0.92, 0.78 * Math.sin(rise * Math.PI));
      } else if (fxKind === 'blaze_fire') {
        // Tall volcanic flame column atop Beast Fire Shrine / Fire Spire (matches official multi-sprite roaring brazier fire)
        const lFlame = this.fxSprites.flames ?? 10;
        const lInc0 = this.fxSprites.incin_flame_0 ?? lFlame;
        const lInc1 = this.fxSprites.incin_flame_1 ?? lFlame;
        const lCore = this.fxSprites.fire_core ?? lFlame;
        const flk = 0.90 + 0.16 * Math.sin(ph * 2.3);
        pushBillboard(true, ex, ey + 0.35, ez, 1.38 * flk, Math.sin(ph * 0.7) * 0.16, lCore, 1.65, 1.22, 0.36, 0.94);
        for (let fi = 0; fi < 5; fi++) {
          const rise = ((tNow * 1.45 + (b.id || 0) * 0.31 + fi * 0.2) % 1.0);
          const taper = 1.0 - rise * 0.58;
          const sway = Math.sin(ph * 1.4 + fi * 1.7) * (0.14 + rise * 0.24);
          const swayZ = Math.cos(ph * 1.2 + fi * 2.1) * (0.14 + rise * 0.24);
          const fLayer = fi % 2 === 0 ? lInc0 : lInc1;
          pushBillboard(
            true,
            ex + sway,
            ey + 0.45 + rise * 3.15,
            ez + swayZ,
            (1.28 * taper) * flk,
            Math.sin(ph * 0.9 + fi) * 0.28,
            fLayer,
            1.60,
            0.92 - rise * 0.46,
            0.22 - rise * 0.12,
            0.90 * (1.0 - rise * 0.48)
          );
        }
      } else {
        const lFlame = this.fxSprites.flames ?? 10;
        const lInc = this.fxSprites[Math.floor(tNow * 14 + (b.id || 0)) % 2 === 0 ? 'incin_flame_0' : 'incin_flame_1'] ?? lFlame;
        const lCore = this.fxSprites.fire_core ?? lFlame;
        const flk = 0.86 + 0.18 * Math.sin(ph * 2.1);
        pushBillboard(true, ex, ey + 0.18, ez, 0.78 * flk, Math.sin(ph) * 0.22, lCore, 1.45, 0.92, 0.36, 0.88);
        pushBillboard(true, ex, ey + 0.52, ez, 0.92 * flk, Math.cos(ph * 0.8) * 0.28, lInc, 1.38, 0.62, 0.16, 0.82);
      }
      buildingFxCount++;
    }
    if (this.lastBuildingAnimStats) {
      this.lastBuildingAnimStats.fxEmitters = buildingFxCount;
    }

    // 5. 3rd-Person Weapon-Edge Swing Ribbons + Held Weapon Glows (Chaplain Staff, Summoner Staff, Blaze, Strata, Entropy, Coil)
    let blaze3PQuads = 0;
    let chaplainGlowQuads = 0;
    let swingRibbonQuads = 0;
    const fxIdxFn = (name, fallback) => this.fxSprites[name] ?? fallback;
    const emitGlowBill = (x, y, z, w, _h, rot, r, g, b, a, layer, isAdd) => {
      pushBillboard(isAdd, x, y, z, w * 0.5, rot, layer, r * 1.35, g * 1.35, b * 1.35, a);
    };
    const emitGlowBeam = (x0, y0, z0, x1, y1, z1, wid, r, g, b, a, layer, _isAdd) => {
      pushRibbonSeg(x0, y0, z0, x1, y1, z1, wid * 0.45, wid * 0.22, 0.04, 0.96, layer, r * 1.35, g * 1.35, b * 1.35, a);
    };

    const isPlayerFP = Boolean(cameraState && cameraState.isFirstPerson);
    for (const u of world.units || []) {
      if (u.dead || u.inCommanderSeat || u.isSpectator) continue;
      const isHiddenFpSelf = isPlayerFP && (u.id === world.player?.id || u === cameraState.hideUnit);
      if ((u.camoTimer || 0) > 0 && u.team !== 'ally') continue;
      const pose = this._lerpEntityPose(u);
      const ux = pose.x;
      const uy = pose.y;
      const uz = pose.z;
      const uyaw = pose.yaw;
      if (Math.hypot(ux - camX, uz - camZ) > 95) continue;

      const s = u.scale || 1.0;
      const sinY = Math.sin(uyaw);
      const cosY = Math.cos(uyaw);
      const rightX = -cosY;
      const rightZ = sinY;
      const pitchOff = Math.sin(u.pitch || 0) * 0.45;

      // 5. Status-effect unit auras (zero-GC billboards for adrenaline/electrify/shields/fire/poison/rabid/heal)
      {
        let stMask = 0;
        const stArr = u.drxStates;
        if (stArr && stArr.length) {
          for (let si = 0; si < stArr.length; si++) {
            const sid = stArr[si] | 0;
            if (sid >= 1 && sid <= 30) stMask |= 1 << sid;
          }
        }
        const phU = (world.time || 0) * 3.1 + (u.id || 0) * 1.37;
        const hU = u.height || 1.8 * s;
        if ((stMask & ((1 << 1) | (1 << 15))) !== 0 || (u.buffStaminaRegen || 0) > 0 || (u.buffHeal || 0) > 0) {
          // Official effects/adrenaline_temp.effect: tight body-hugging green stars (offset 6..10 SB = 0.30..0.50m, compact lower-body trail)
          const lStar = this.fxSprites.star ?? 14;
          const lMote = this.fxSprites.heal_mote ?? (this.fxSprites.pulse_orb ?? 15);
          const lSwirl = this.fxSprites.entropy_swirl ?? lMote;
          const midY = uy + hU * 0.42;
          if (!isHiddenFpSelf) {
            pushBillboard(true, ux, midY, uz, 0.52 * s + 0.08 * Math.sin(phU * 1.4), phU * 0.9, lSwirl, 0.22, 1.28, 0.30, 0.38);
          }
          const moteCount = isHiddenFpSelf ? 6 : 8;
          for (let k = 0; k < moteCount; k++) {
            const a = phU * 1.25 + k * (6.283185 / moteCount);
            const rOrb = ((isHiddenFpSelf ? 0.86 : 0.26) + 0.16 * Math.sin(phU * 1.9 + k * 1.7)) * s;
            const py = uy + ((0.08 + ((phU * 0.24 + k * (1.0 / moteCount)) % 0.68)) * hU);
            const mx = ux + Math.cos(a) * rOrb;
            const mz = uz + Math.sin(a) * rOrb;
            if (isHiddenFpSelf && Math.hypot(mx - camX, py - camY, mz - camZ) < 0.85) continue;
            pushBillboard(
              true,
              mx,
              py,
              mz,
              (k % 2 === 0 ? 0.19 : 0.14) * s,
              a * 1.4,
              k % 2 === 0 ? lStar : lMote,
              0.24,
              1.48,
              0.30,
              isHiddenFpSelf ? 0.72 : 0.84
            );
          }
          // Compact ground-hugging green sparkle wake behind moving speed/stamina-buffed units (adrenaline_temp.effect)
          if (!isHiddenFpSelf && u.isMoving && ((stMask & ((1 << 1) | (1 << 15))) !== 0 || (u.buffStaminaRegen || 0) > 0)) {
            const wakeCount = 6;
            for (let wk = 0; wk < wakeCount; wk++) {
              const frac = (wk + 0.5) / wakeCount;
              const backD = 0.24 + frac * 1.15;
              const latSpread = Math.sin(wk * 2.37 + (u.id || 0) * 1.7 + phU * 0.35) * (0.18 + frac * 0.36);
              const wx = ux - sinY * backD + rightX * latSpread;
              const wz = uz - cosY * backD + rightZ * latSpread;
              const wy = uy + (0.06 + ((wk * 0.19 + phU * 0.10) % 0.38)) * hU;
              if (Math.hypot(wx - camX, wy - camY, wz - camZ) < 0.55) continue;
              const fade = 1.0 - frac * 0.52;
              pushBillboard(
                true,
                wx,
                wy,
                wz,
                (0.14 + (wk % 2) * 0.04) * s,
                phU * 0.9 + wk * 1.1,
                lStar,
                0.22,
                1.45,
                0.24,
                0.78 * fade
              );
            }
          }
        }
        if (isHiddenFpSelf) continue;
        if ((stMask & (1 << 2)) !== 0 || (u.buffElectrify || 0) > 0 || (u.immobilizedTimer || 0) > 0) {
          const lArc = this.fxSprites.lightning_arc ?? (this.fxSprites.spark ?? 0);
          const lSpark = this.fxSprites.spark ?? lArc;
          const midY = uy + hU * 0.55;
          pushBillboard(true, ux, midY, uz, 0.72 * s + 0.14 * Math.sin(phU * 2.8), phU * 2.1, lArc, 0.55, 0.95, 1.5, 0.85);
          pushBillboard(
            true,
            ux + Math.sin(phU * 2.3) * 0.36 * s,
            midY + 0.25 * Math.cos(phU * 1.7),
            uz + Math.cos(phU * 2.3) * 0.36 * s,
            0.42 * s,
            -phU * 2.7,
            lSpark,
            0.75,
            1.0,
            1.5,
            0.78
          );
        }
        // Official state 4 = magshield (Commander Magnetic Shield, effects/magshield_temp.effect):
        // Bright RED animated overhead ring + red star burst on top of the buffed unit (offset +8 SB above head)
        if ((stMask & ((1 << 4) | (1 << 7))) !== 0) {
          const lRing = this.fxSprites.mag_ring ?? (this.fxSprites.pulse_orb ?? 15);
          const lStar = this.fxSprites.star ?? 14;
          const headY = uy + hU * 1.06;
          pushBillboard(true, ux, headY, uz, (0.68 + 0.10 * Math.sin(phU * 3.2)) * s, phU * 2.2, lRing, 1.65, 0.24, 0.18, 0.88);
          for (let mk = 0; mk < 5; mk++) {
            const ma = phU * 2.4 + mk * 1.2566;
            const mr = (0.28 + 0.12 * Math.sin(phU * 3.1 + mk)) * s;
            const my = headY + 0.12 * Math.sin(phU * 2.7 + mk * 1.3) * s;
            pushBillboard(
              true,
              ux + Math.cos(ma) * mr,
              my,
              uz + Math.sin(ma) * mr,
              (0.22 + (mk % 2) * 0.07) * s,
              -ma * 1.5,
              lStar,
              1.65,
              0.28,
              0.22,
              0.92
            );
          }
        }
        if ((stMask & ((1 << 14) | (1 << 20))) !== 0 || (u.shieldTimer || 0) > 0 || (u.protectTimer || 0) > 0) {
          const lOrb = this.fxSprites.pulse_orb ?? 15;
          pushBillboard(true, ux, uy + hU * 0.52, uz, 0.82 * s + 0.06 * Math.sin(phU), phU * 0.5, lOrb, 0.42, 0.78, 1.35, 0.24);
        }
        if ((stMask & ((1 << 11) | (1 << 17) | (1 << 22) | (1 << 23))) !== 0 || (u.burnTimer || 0) > 0 || (u.immolateTimer || 0) > 0) {
          const lFire = this.fxSprites.fire_core ?? (this.fxSprites.flames ?? 10);
          for (let k = 0; k < 2; k++) {
            const rise = (phU * 0.42 + k * 0.5) % 1.0;
            pushBillboard(
              true,
              ux + Math.sin(phU * 1.9 + k * 2.1) * 0.28 * s,
              uy + (0.2 + rise * 0.75) * hU,
              uz + Math.cos(phU * 1.9 + k * 2.1) * 0.28 * s,
              (0.46 - rise * 0.16) * s,
              phU + k,
              lFire,
              1.45,
              0.68,
              0.22,
              0.78 * (1 - rise * 0.6)
            );
          }
        }
        if ((stMask & (1 << 12)) !== 0 || (u.poisonTimer || 0) > 0) {
          const lSmoke = this.fxSprites.smoke_puff ?? 2;
          const rise = (phU * 0.35) % 1.0;
          pushBillboard(
            false,
            ux + Math.sin(phU * 1.3) * 0.25 * s,
            uy + (0.25 + rise * 0.7) * hU,
            uz + Math.cos(phU * 1.3) * 0.25 * s,
            (0.42 + rise * 0.25) * s,
            phU * 0.4,
            lSmoke,
            0.38,
            0.95,
            0.35,
            0.55 * (1 - rise)
          );
        }
        if ((stMask & ((1 << 19) | (1 << 21) | (1 << 29))) !== 0) {
          const lMote = this.fxSprites.heal_mote ?? (this.fxSprites.pulse_orb ?? 15);
          const rise = (phU * 0.45) % 1.0;
          pushBillboard(true, ux, uy + (0.2 + rise * 0.8) * hU, uz, 0.34 * s, phU, lMote, 0.45, 1.45, 0.85, 0.75 * (1 - rise * 0.5));
        }
      }

      // 5a. Authentic Silverback Blade / Claw Edge Swing Ribbon (replaces synthetic waist-level slashArc ring!)
      if (
        u.attackAnim > 0.16 &&
        u.attackAnim < 0.86 &&
        (u.lastSlashSlot || 1) === 1 &&
        !u.isWorker
      ) {
        const prog = 1.0 - u.attackAnim; // 0.14 -> 0.84
        const combo = u.comboStep || 0;
        const dirSign = combo === 1 ? -1.0 : 1.0;
        const reach = (u.classId === 'behemoth' ? 2.45 : u.classId === 'legionnaire' || u.classId === 'predator' ? 1.52 : 1.26) * s;
        const chestY = uy + (u.classId === 'behemoth' ? 2.75 : 1.18) * s;
        const rLayer = this.fxSprites.beam_arrow ?? 25;
        const isInterrupt = u.interruptWindup > 0;
        const sCol = isInterrupt
          ? [1.35, 0.35, 0.18]
          : u.classId === 'chaplain'
            ? [1.15, 1.02, 0.58]
            : u.faction === 'beast'
              ? [1.18, 0.64, 0.28]
              : [0.92, 0.97, 1.12];
        const segCount = 3;
        const arcSpan = 0.72;
        const headAng = uyaw + dirSign * ((prog - 0.48) * 1.85);
        const tiltSlope = combo >= 2 ? -0.42 : combo === 1 ? 0.18 : -0.18;
        const baseAlpha = Math.sin(Math.min(1, Math.max(0, (prog - 0.12) / 0.76)) * Math.PI) * 0.52;
        for (let k = 0; k < segCount; k++) {
          const f0 = k / segCount;
          const f1 = (k + 1) / segCount;
          const a0 = headAng - dirSign * arcSpan * (1.0 - f0);
          const a1 = headAng - dirSign * arcSpan * (1.0 - f1);
          const x0 = ux + Math.sin(a0) * reach;
          const z0 = uz + Math.cos(a0) * reach;
          const y0 = chestY + (f0 - 0.5) * arcSpan * tiltSlope * reach;
          const x1 = ux + Math.sin(a1) * reach;
          const z1 = uz + Math.cos(a1) * reach;
          const y1 = chestY + (f1 - 0.5) * arcSpan * tiltSlope * reach;
          const beforeAdd = addQuads;
          pushRibbonSeg(
            x0, y0, z0,
            x1, y1, z1,
            0.03 * s + 0.09 * s * f0,
            0.03 * s + 0.09 * s * f1,
            0.04 + 0.92 * f0,
            0.04 + 0.92 * f1,
            rLayer,
            sCol[0],
            sCol[1],
            sCol[2],
            baseAlpha * (0.25 + 0.75 * f1)
          );
          swingRibbonQuads += addQuads - beforeAdd;
        }
      }

      const vmKey = u.equippedWeapon?.vmKey || '';
      const wepId = u.equippedWeapon?.id || '';
      const isChaplainStaff =
        u.classId === 'chaplain' || (u.activeSlot === 2 && vmKey === 'vm_scepter_heal');
      const isSummonerStaff =
        u.classId === 'summoner' || (u.activeSlot === 2 && vmKey === 'vm_spore_heal');

      // 5b. Radiant Chaplain Scepter & Summoner Staff Crown Glows (active in BOTH Slot 1 & Slot 2!)
      if (isChaplainStaff || isSummonerStaff) {
        const swingPhase = u.attackAnim > 0 ? Math.sin((1.0 - u.attackAnim) * Math.PI) : 0;
        const bobOff = u.isMoving ? Math.sin((u.walkPhase || 0) * 2.0) * 0.035 : 0;
        const fwdDist = (u.activeSlot === 2 ? 0.68 : 0.54 + swingPhase * 0.42) * s;
        const sideDist = (u.activeSlot === 2 ? 0.30 : 0.34 - swingPhase * 0.28) * s;
        const topH = (u.activeSlot === 2 ? 1.56 + pitchOff : 1.68 - swingPhase * 0.28 + bobOff) * s;
        const wx = ux + sinY * fwdDist + rightX * sideDist;
        const wy = uy + topH;
        const wz = uz + cosY * fwdDist + rightZ * sideDist;
        const beforeAdd = addQuads;
        const staffKey = isChaplainStaff ? 'vm_scepter_heal' : 'vm_spore_heal';
        this.effectsEngine.emitWeaponGlowQuads(
          emitGlowBill,
          emitGlowBeam,
          fxIdxFn,
          staffKey,
          wx,
          wy,
          wz,
          sinY * 0.28,
          0.96,
          cosY * 0.28,
          tNow + (u.id || 0) * 0.7,
          s
        );
        if (isChaplainStaff) {
          chaplainGlowQuads += addQuads - beforeAdd;
        } else if (isSummonerStaff && this.lastWeaponFxStats) {
          this.lastWeaponFxStats.summonerGlowQuads += addQuads - beforeAdd;
        }
        if (this.lastWeaponFxStats) {
          this.lastWeaponFxStats.activeWeaponKey = staffKey;
        }
        continue;
      }

      if (u.activeSlot !== 2 || !u.equippedWeapon) continue;
      const isBlaze =
        vmKey === 'vm_fire' || vmKey === 'vm_blaze' || wepId === 'beast_blaze' || wepId === 'blaze';

      if (isBlaze) {
        const isBeastTotem = vmKey === 'vm_fire' || wepId === 'beast_blaze' || u.faction === 'beast';
        const fwdDist = (isBeastTotem ? 0.58 : 0.84) * s;
        const sideDist = (isBeastTotem ? 0.34 : 0.28) * s;
        const topH = (isBeastTotem ? 1.58 : 1.28) * s + pitchOff * s;
        const wx = ux + sinY * fwdDist + rightX * sideDist;
        const wy = uy + topH;
        const wz = uz + cosY * fwdDist + rightZ * sideDist;

        const lCore = this.fxSprites.fire_core ?? 10;
        const lFlames = this.fxSprites.flames ?? lCore;
        const lInc0 = this.fxSprites.incin_flame_0 ?? lFlames;
        const lInc1 = this.fxSprites.incin_flame_1 ?? lFlames;
        const fPhase = tNow * 16.0 + (u.id || 0) * 1.9;
        const rise = (tNow * 2.8 + (u.id || 0) * 0.37) % 1.0;

        pushBillboard(true, wx, wy, wz, 0.26 * s, fPhase * 0.2, lCore, 1.55, 1.08, 0.44, 0.94);
        pushBillboard(
          true,
          wx + Math.sin(fPhase) * 0.03,
          wy + 0.14 * s,
          wz + Math.cos(fPhase) * 0.03,
          0.34 * s,
          Math.sin(fPhase * 0.5) * 0.35,
          Math.floor(fPhase) % 2 === 0 ? lInc0 : lInc1,
          1.48,
          0.68,
          0.16,
          0.90
        );
        pushBillboard(
          true,
          wx - Math.cos(fPhase * 0.8) * 0.03,
          wy + (0.20 + rise * 0.26) * s,
          wz,
          0.24 * (1.0 - rise * 0.45) * s,
          -Math.sin(fPhase * 0.4) * 0.4,
          lFlames,
          1.42,
          0.46,
          0.10,
          0.82 * (1.0 - rise * 0.55)
        );
        blaze3PQuads += 3;
        if (this.lastWeaponFxStats) {
          this.lastWeaponFxStats.activeWeaponKey = vmKey || wepId;
        }
      } else if (vmKey === 'vm_strata' || vmKey === 'vm_entropy' || vmKey === 'vm_discharger') {
        const wx = ux + sinY * 0.72 * s + rightX * 0.30 * s;
        const wy = uy + (1.42 + pitchOff) * s;
        const wz = uz + cosY * 0.72 * s + rightZ * 0.30 * s;
        this.effectsEngine.emitWeaponGlowQuads(
          emitGlowBill,
          emitGlowBeam,
          fxIdxFn,
          vmKey,
          wx,
          wy,
          wz,
          sinY,
          0.4,
          cosY,
          tNow + (u.id || 0) * 0.5,
          s
        );
      }
    }
    if (this.lastWeaponFxStats) {
      this.lastWeaponFxStats.blaze3PQuads = blaze3PQuads;
      this.lastWeaponFxStats.chaplainGlowQuads = chaplainGlowQuads;
      this.lastWeaponFxStats.swingRibbonQuads = swingRibbonQuads;
    }

    // 6. Silverback Ambient Rain Streaks (matches effects/rain.effect on rainy Newerth maps)
    const mapLow = String(world.mapId || '').toLowerCase();
    const isRainyMap =
      world.drxRemoteActive &&
      mapLow !== 'izi' &&
      mapLow !== 'xr_duel_show' &&
      !world.mapDef?.isDesert;
    if (isRainyMap && addQuads + 80 < maxQuads) {
      const lRain = this.fxSprites.beam_arrow ?? 25;
      const tRain =
        world.isNativeDemo && Number.isFinite(Number(world.drxPov?.matchTime))
          ? Number(world.drxPov.matchTime)
          : (world.time || 0);
      for (let ri = 0; ri < 72; ri++) {
        const rxOff = (((ri * 73856093) & 1023) / 1023 - 0.5) * 28.0;
        const rzOff = (((ri * 19349663) & 1023) / 1023 - 0.5) * 28.0;
        // Enforce 4.0m near-camera clearance so rain drops never clip across the near plane as giant blurry slabs
        if (rxOff * rxOff + rzOff * rzOff < 16.0) continue;
        const speed = 18.0 + (ri % 5) * 2.2;
        const phase = ((tRain * speed + (ri * 1.73)) % 18.0);
        const px = camX + rxOff;
        const pz = camZ + rzOff;
        const pyTop = camY + 9.0 - phase;
        pushRibbonSeg(px, pyTop, pz, px - 0.14, pyTop - 1.35, pz - 0.08, 0.011, 0.011, 0.04, 0.96, lRain, 0.82, 0.88, 0.96, 0.24);
      }
    }

    this.lastFxStats = {
      alphaQuads,
      addQuads,
      proj3DCount,
      shieldArcDrawn: false,
    };

    const totalQuads = Math.min(maxQuads, alphaQuads + addQuads);
    if (totalQuads <= 0) return;

    const clampedAlpha = Math.min(alphaQuads, maxQuads);
    const clampedAdd = Math.min(addQuads, maxQuads - clampedAlpha);
    if (clampedAlpha > 0) {
      this.fxUploadBuf.set(alphaBuf.subarray(0, clampedAlpha * 40), 0);
    }
    if (clampedAdd > 0) {
      this.fxUploadBuf.set(addBuf.subarray(0, clampedAdd * 40), clampedAlpha * 40);
    }

    gl.useProgram(this.fxProg);
    gl.uniformMatrix4fv(this.fxLocs.vp, false, this.vpMat);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.fxTexArray);
    gl.uniform1i(this.fxLocs.fxArray, 0);

    gl.bindVertexArray(this.fxVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fxVbo);
    const fxSlice = this.fxUploadBuf.subarray(0, (clampedAlpha + clampedAdd) * 40);
    if (typeof gl.bufferSubData === 'function') {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, fxSlice);
    } else {
      gl.bufferData(gl.ARRAY_BUFFER, fxSlice, gl.DYNAMIC_DRAW);
    }

    if (clampedAlpha > 0) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(this.fxLocs.isAdditive, 0.0);
      gl.drawElements(gl.TRIANGLES, clampedAlpha * 6, gl.UNSIGNED_INT, 0);
      this._drawCallsThisFrame++;
    }
    if (clampedAdd > 0) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.uniform1f(this.fxLocs.isAdditive, 1.0);
      gl.drawElements(gl.TRIANGLES, clampedAdd * 6, gl.UNSIGNED_INT, clampedAlpha * 6 * 4);
      this._drawCallsThisFrame++;
    }
    gl.bindVertexArray(null);
  }

  _sampleClipFrames(rigMeta, clipName, timeSec) {
    const clips = rigMeta.clips || {};
    let clip = clips[clipName];
    if (!clip && typeof clipName === 'string' && clipName.startsWith('jump_')) {
      clip = clips.jump_mid || clips.jump;
    }
    if (!clip) clip = clips.idle;
    if (!clip || !clip.numFrames || clip.numFrames <= 1) {
      const f = clip ? clip.startFrame : 0;
      return [f, f, 0.0];
    }
    const raw = Math.max(0.0, timeSec || 0.0) * (clip.fps || 30.0);
    // Exact silverback.bin CL_ComputeAnimFrame (0xc9bb8): non-looping clips (especially death_*)
    // clamp permanently on the final lying-down frame (lerp=0) until the server frees the corpse.
    if (clip.loop && clipName !== 'death') {
      const m = raw % clip.numFrames;
      const i0 = Math.floor(m);
      const i1 = (i0 + 1) % clip.numFrames;
      return [clip.startFrame + i0, clip.startFrame + i1, m - i0];
    }
    const clamped = Math.min(raw, clip.numFrames - 1);
    const i0 = Math.min(Math.floor(clamped), clip.numFrames - 1);
    const i1 = Math.min(i0 + 1, clip.numFrames - 1);
    return [clip.startFrame + i0, clip.startFrame + i1, clamped - i0];
  }

  _setSkinUniforms(locs, rigMeta, u, animTimeOverride = null) {
    const gl = this.gl;
    const clipA = u.animClip || 'idle';
    const timeA = animTimeOverride !== null ? animTimeOverride : u.animTime || 0.0;
    const [fA0, fA1, fracA] = this._sampleClipFrames(rigMeta, clipA, timeA);

    const blend = u.animBlend === undefined ? 1.0 : u.animBlend;
    let fB0 = fA0;
    let fB1 = fA1;
    let fracB = fracA;
    if (blend < 0.999) {
      const clipB = u.prevAnimClip || 'idle';
      const timeB = u.prevAnimTime || 0.0;
      [fB0, fB1, fracB] = this._sampleClipFrames(rigMeta, clipB, timeB);
    }

    gl.uniform1f(locs.animEnabled, 0.0);
    gl.uniform1f(locs.skinMode, 1.0);
    gl.uniform1i(locs.rigTexelBase, rigMeta.texelBase || 0);
    gl.uniform1i(locs.rigBoneCount, rigMeta.numBones || 0);
    gl.uniform3f(locs.animFrameA, fA0, fA1, fracA);
    gl.uniform3f(locs.animFrameB, fB0, fB1, fracB);
    gl.uniform1f(locs.animBlend, blend);
  }

  _setDeformUniforms(locs, pivots, u) {
    const gl = this.gl;
    gl.uniform1f(locs.skinMode, 0.0);
    if (!pivots) {
      gl.uniform1f(locs.animEnabled, 0.0);
      return;
    }
    const walk = u.isMoving ? Math.sin(u.walkPhase || 0) * 0.46 : 0.0;
    const slashProgress = u.attackAnim > 0 ? 1.0 - u.attackAnim : -1;
    const torsoYaw =
      u.interruptWindup > 0
        ? -0.32
        : slashProgress >= 0
          ? Math.sin(slashProgress * Math.PI) * 0.28
          : 0.0;
    const torsoPitch = !u.onGround ? -0.14 : u.isMoving ? 0.08 : 0.0;

    const armLPitch = u.blocking ? -0.78 : -walk * 0.55;
    const armLYaw = u.blocking ? 0.52 : 0.0;

    let armRPitch = walk * 0.55;
    let armRYaw = 0.0;
    if (u.interruptWindup > 0) {
      armRPitch = -1.15;
      armRYaw = -0.26;
    } else if (slashProgress >= 0) {
      armRPitch = -0.95 + slashProgress * 1.55;
      armRYaw = -0.25 + slashProgress * 0.55;
    }

    gl.uniform1f(locs.animEnabled, 1.0);
    gl.uniform3fv(locs.hipL, pivots.hipL);
    gl.uniform3fv(locs.hipR, pivots.hipR);
    gl.uniform3fv(locs.shoulderL, pivots.shoulderL);
    gl.uniform3fv(locs.shoulderR, pivots.shoulderR);
    gl.uniform1f(locs.legPitch, walk);
    gl.uniform2f(locs.armLRot, armLYaw, armLPitch);
    gl.uniform2f(locs.armRRot, armRYaw, armRPitch);
    gl.uniform2f(locs.torsoRot, torsoYaw, torsoPitch);
  }

  _getCachedUnitAttachments(u, rigId) {
    if (!u || u.isNPC || u.isWorker || !this._hasModularAttachments) return [];
    const cls = u.classId || u.meshKey || u.rigKey || '';
    const lvl = Number(u.level || 1);
    const armorTier = lvl >= 4 ? 3 : lvl >= 3 ? 2 : lvl >= 2 ? 1 : 0;
    const blk = u.blocking ? 1 : 0;
    const off = u.isOfficer ? 1 : 0;
    const slot = u.activeSlot || 1;
    const clip = u.animClip || 'idle';
    const toolMode = clip === 'construct' ? 2 : clip === 'mine' ? 1 : 0;
    const vmKey = u.equippedWeapon?.vmKey || '';
    const cacheKey = `${this._attEpoch}|${rigId || ''}|${cls}|${armorTier}|${blk}|${off}|${slot}|${toolMode}|${vmKey}`;
    if (u._attCache && u._attCacheKey === cacheKey) {
      return u._attCache;
    }
    const list = this.getActiveEntityAttachments(u).filter((a) => a.rigId === rigId);
    u._attCacheKey = cacheKey;
    u._attCache = list;
    return list;
  }

  setHdNomadEnabled(enabled) {
    const next = Boolean(enabled);
    this.hdNomadEnabled = next;
    if (next && !this.hdNomadReady && !this._hdNomadPromise) {
      this.loadHdNomadAssets();
    }
  }

  isHdNomadActiveForWorld(world) {
    if (!this.hdNomadEnabled || !this.hdNomadReady || !this.hdNomadMesh) return false;
    if (typeof globalThis !== 'undefined' && (globalThis.__SAVAGE_FAST_TEST || globalThis.__SAVAGE_TRAINING_MODE)) {
      return false;
    }
    if (!world) return false;
    if (world.isNativeDemo || world.demoPlaying) return false;
    const gm = String(world.gameMode || '').toLowerCase();
    if (gm === 'tutorial' || gm === 'training') return false;
    if (world.tutorialState && world.tutorialState.active) return false;
    return true;
  }

  loadHdNomadAssets() {
    if (this.hdNomadReady) return Promise.resolve(true);
    if (this._hdNomadPromise) return this._hdNomadPromise;
    if (typeof fetch !== 'function' || typeof Image === 'undefined' || globalThis.__SAVAGE_FAST_TEST) {
      return Promise.resolve(false);
    }

    const gl = this.gl;
    const loadTex2D = (url) =>
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
          const ext =
            gl.getExtension('EXT_texture_filter_anisotropic') ||
            gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
          if (ext) {
            const maxA = Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 4);
            gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, maxA);
          }
          gl.bindTexture(gl.TEXTURE_2D, null);
          resolve(tex);
        };
        img.onerror = () => reject(new Error(`Failed to load HD texture: ${url}`));
        img.src = url;
      });

    this._hdNomadPromise = fetch('./assets/hd_nomad/nomad_hd.json')
      .then((res) => (res && res.ok ? res.json() : null))
      .then((meta) => {
        if (!meta || !meta.binUrl || !meta.textures) return false;
        return Promise.all([
          fetch(meta.binUrl).then((r) => (r && r.ok ? r.arrayBuffer() : null)),
          loadTex2D(meta.textures.bodyAlbedo),
          loadTex2D(meta.textures.bodyNormal),
          loadTex2D(meta.textures.bodyOrm),
          loadTex2D(meta.textures.eyeAlbedo),
        ]).then(([buf, bodyAlbedo, bodyNormal, bodyOrm, eyeAlbedo]) => {
          if (!buf) return false;
          const vc = meta.vertexCount;
          const ic = meta.indexCount;
          const meshData = {
            positions: new Float32Array(buf, meta.posByteOffset, vc * 3),
            normals: new Float32Array(buf, meta.nrmByteOffset, vc * 3),
            colors: new Float32Array(buf, meta.colByteOffset, vc * 3),
            uvMats: new Float32Array(buf, meta.uvmByteOffset, vc * 4),
            boneIndices: new Uint8Array(buf, meta.bidxByteOffset, vc * 4),
            boneWeights: new Uint8Array(buf, meta.bwgtByteOffset, vc * 4),
            indices: new Uint32Array(buf, meta.idxByteOffset, ic),
            hasAlphaCutout: false,
            pivots: meta.pivots || null,
          };
          const uploaded = this._uploadMesh(meshData, true);
          uploaded.rigId = meta.rigId || 'nomad';
          uploaded.bodyCount = meta.bodyIndexCount || ic;
          this.hdNomadMesh = uploaded;
          this.hdNomadTextures = { bodyAlbedo, bodyNormal, bodyOrm, eyeAlbedo };
          this.hdNomadReady = true;
          return true;
        });
      })
      .catch(() => {
        this._hdNomadPromise = null;
        return false;
      });
    return this._hdNomadPromise;
  }

  _drawEntityRigOrMesh(u, world, shadowOnly, alphaOverride = 1.0, camoTint = null) {
    const gl = this.gl;
    const pose = this._lerpEntityPose(u);
    const ux = pose.x;
    const uy = pose.y;
    const uz = pose.z;
    if (!shadowOnly && u !== this._cameraHideUnit && !u.isPlayer && Number.isFinite(this.camPos?.x)) {
      const sc = u.scale || 1.0;
      const minClear = 1.15 * sc;
      const dxC = ux - this.camPos.x;
      const dyC = uy + 1.1 * sc - this.camPos.y;
      const dzC = uz - this.camPos.z;
      if (dxC * dxC + dyC * dyC + dzC * dzC < minClear * minClear) {
        return;
      }
    }
    const uyaw = pose.yaw;
    const uAnimTime = pose.animTime;
    const stunRoll = !u.dead && u.stunTimer > 0 ? Math.sin(world.time * 18) * 0.20 : 0;

    const teamCol = u.isNPC ? [0.92, 0.78, 0.58] : world.getTeamColor(u.team);
    const tint =
      camoTint ||
      (u.interruptWindup > 0
        ? [1.0, 0.18, 0.12]
        : u.slowTimer > 0
          ? [0.35, 0.88, 1.0]
          : teamCol);
    const em =
      u.hitFlash > 0
        ? 0.18
        : u.interruptWindup > 0
          ? 0.42
          : camoTint
            ? 0.14
            : 0.0;

    // 1. Official 1:1 Savage DRX SMDL Character / Siege / NPC Model (with 4-Bone .clip/.anim GPU Skinning!)
    const useHdNomad =
      (u.meshKey === 'nomad' || u.rigKey === 'nomad') && this.isHdNomadActiveForWorld(world);
    const drxMesh = useHdNomad
      ? this.hdNomadMesh
      : this.drxModels[u.meshKey] || this.drxModels[u.rigKey];
    if (drxMesh) {
      const ds = u.drxScale || 1.0;
      const rigMeta = drxMesh.rigId ? this.drxRigs[drxMesh.rigId] : null;
      const locs = shadowOnly ? this.shadowLocs : this.worldLocs;

      if (rigMeta) {
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          ux,
          uy,
          uz,
          uyaw,
          0,
          stunRoll,
          ds,
          ds,
          ds
        );
        this._setSkinUniforms(locs, rigMeta, u, uAnimTime);
      } else {
        const bob = !u.dead && u.isMoving ? Math.abs(Math.sin(u.walkPhase || 0)) * 0.06 * ds : 0;
        const staticPitch = !drxMesh.pivots && u.attackAnim > 0 ? Math.sin(u.attackAnim * Math.PI) * 0.18 : 0;
        Mat4.fromTranslationRotationScale(
          this.modelMat,
          ux,
          uy + bob,
          uz,
          uyaw,
          staticPitch,
          stunRoll,
          ds,
          ds,
          ds
        );
        this._setDeformUniforms(locs, drxMesh.pivots, u);
      }

      const officialTintMix =
        camoTint
          ? 0.44
          : u.interruptWindup > 0 || u.slowTimer > 0
            ? 0.48
            : 0.0;
      const attachments =
        rigMeta && !u.isNPC && !u.isWorker
          ? this._getCachedUnitAttachments(u, drxMesh.rigId)
          : [];
      const hasModularAttachments = Boolean(
        rigMeta && !u.isNPC && !u.isWorker && this._hasModularAttachments
      );
      const bodyDrawCount = hasModularAttachments
        ? drxMesh.bodyCount || drxMesh.count
        : drxMesh.count;

      if (shadowOnly) {
        this._drawShadowMesh(drxMesh, this.modelMat, bodyDrawCount);
        for (const att of attachments) {
          this._drawShadowMesh(att, this.modelMat);
        }
      } else {
        if (useHdNomad && this.worldLocs.hdSkinMode) {
          gl.uniform1f(this.worldLocs.hdSkinMode, 1.0);
        }
        this._drawLitMesh(drxMesh, this.modelMat, tint, officialTintMix, em, alphaOverride, bodyDrawCount);
        if (useHdNomad && this.worldLocs.hdSkinMode) {
          gl.uniform1f(this.worldLocs.hdSkinMode, 0.0);
        }
        const normalStatus = !camoTint && u.interruptWindup <= 0 && u.slowTimer <= 0;
        for (const att of attachments) {
          let attTint = tint;
          let attTintMix = officialTintMix;
          if (normalStatus) {
            if (att.slot === 'officer_flag') {
              attTint = teamCol;
              attTintMix = 0.42;
            } else if (
              u.armorColor &&
              (att.slot === 'armor_body' ||
                att.slot === 'armor_limbs' ||
                att.slot === 'armor_head' ||
                att.slot === 'officer_helmet' ||
                att.slot === 'lshield')
            ) {
              if (u.armorRainbow) {
                const ph = (world.time || 0) * 1.25;
                attTint = [
                  0.5 + 0.5 * Math.sin(ph),
                  0.5 + 0.5 * Math.sin(ph + 2.094),
                  0.5 + 0.5 * Math.sin(ph + 4.188),
                ];
              } else {
                attTint = u.armorColor;
              }
              attTintMix = 0.46;
            }
          }
          this._drawLitMesh(att, this.modelMat, attTint, attTintMix, em, alphaOverride);
        }
      }
      gl.uniform1f(locs.skinMode, 0.0);
      gl.uniform1f(locs.animEnabled, 0.0);
      return;
    }

    // 2. Optional user-imported .s2z override
    const s = u.scale || 1.0;
    const bob = u.isMoving ? Math.abs(Math.sin(u.walkPhase || 0)) * 0.08 * s : 0;
    const tintMix = u.isNPC ? 0.12 : 0.36;
    const customS2Z = this.customS2ZMeshes[u.rigKey] || this.customS2ZMeshes[u.meshKey];
    if (customS2Z) {
      const pitch = u.attackAnim > 0 ? Math.sin(u.attackAnim * Math.PI) * 0.22 : 0;
      Mat4.fromTranslationRotationScale(this.modelMat, ux, uy + bob, uz, uyaw, pitch, stunRoll, s, s, s);
      if (shadowOnly) this._drawShadowMesh(customS2Z, this.modelMat);
      else this._drawLitMesh(customS2Z, this.modelMat, tint, tintMix * 0.65, em, alphaOverride);
      return;
    }

    // 3. Procedural fallback rig / hull (used only during initial millisecond before models.bin finishes)
    const rig = this.gpuRigs[u.rigKey];
    if (!rig) {
      const pitch = u.attackAnim > 0 ? Math.sin(u.attackAnim * Math.PI) * 0.25 : 0;
      Mat4.fromTranslationRotationScale(this.modelMat, ux, uy + bob, uz, uyaw, pitch, stunRoll, s, s, s);
      const mesh = this.gpuMeshes[u.meshKey] || this.gpuMeshes.ballista;
      if (shadowOnly) this._drawShadowMesh(mesh, this.modelMat);
      else this._drawLitMesh(mesh, this.modelMat, tint, tintMix, em, alphaOverride);
      if (u.isOfficer && this.gpuMeshes.officerFlag) {
        if (shadowOnly) this._drawShadowMesh(this.gpuMeshes.officerFlag, this.modelMat);
        else this._drawLitMesh(this.gpuMeshes.officerFlag, this.modelMat, teamCol, 0.62, em + 0.12, alphaOverride);
      }
      return;
    }

    Mat4.fromTranslationRotationScale(this.modelMat, ux, uy + bob, uz, uyaw, 0, stunRoll, s, s, s);
    const walk = u.isMoving ? Math.sin(u.walkPhase || 0) * 0.68 : 0;
    const slashProgress = u.attackAnim > 0 ? 1.0 - u.attackAnim : -1;
    const torsoTwist =
      u.interruptWindup > 0
        ? -0.45
        : slashProgress >= 0
          ? Math.sin(slashProgress * Math.PI) * 0.42
          : 0;
    const torsoLean = !u.onGround ? -0.18 : u.isMoving ? 0.10 : 0;

    Mat4.fromTranslationRotationScale(this.partLocalMat, 0, 0, 0, torsoTwist, torsoLean, 0, 1, 1, 1);
    Mat4.multiply(this.torsoWorldMat, this.modelMat, this.partLocalMat);
    if (shadowOnly) this._drawShadowMesh(rig.torso, this.torsoWorldMat);
    else this._drawLitMesh(rig.torso, this.torsoWorldMat, tint, tintMix, em, alphaOverride);
    if (u.isOfficer && this.gpuMeshes.officerFlag) {
      if (shadowOnly) this._drawShadowMesh(this.gpuMeshes.officerFlag, this.torsoWorldMat);
      else this._drawLitMesh(this.gpuMeshes.officerFlag, this.torsoWorldMat, teamCol, 0.62, em + 0.12, alphaOverride);
    }

    Mat4.fromTranslationRotationScale(this.partLocalMat, -rig.hipX, rig.hipY, 0, 0, walk, 0, 1, 1, 1);
    Mat4.multiply(this.partWorldMat, this.modelMat, this.partLocalMat);
    if (shadowOnly) this._drawShadowMesh(rig.legL, this.partWorldMat);
    else this._drawLitMesh(rig.legL, this.partWorldMat, tint, tintMix, em, alphaOverride);

    Mat4.fromTranslationRotationScale(this.partLocalMat, rig.hipX, rig.hipY, 0, 0, -walk, 0, 1, 1, 1);
    Mat4.multiply(this.partWorldMat, this.modelMat, this.partLocalMat);
    if (shadowOnly) this._drawShadowMesh(rig.legR, this.partWorldMat);
    else this._drawLitMesh(rig.legR, this.partWorldMat, tint, tintMix, em, alphaOverride);

    const armLPitch = u.blocking ? -0.85 : -walk * 0.65;
    const armLYaw = u.blocking ? 0.65 : 0;
    Mat4.fromTranslationRotationScale(
      this.partLocalMat, -rig.shoulderX, rig.shoulderY, 0, armLYaw, armLPitch, 0, 1, 1, 1
    );
    Mat4.multiply(this.partWorldMat, this.torsoWorldMat, this.partLocalMat);
    if (shadowOnly) this._drawShadowMesh(rig.armL, this.partWorldMat);
    else this._drawLitMesh(rig.armL, this.partWorldMat, tint, tintMix, em, alphaOverride);

    let armRPitch = walk * 0.65;
    let armRYaw = 0;
    if (u.interruptWindup > 0) {
      armRPitch = -1.45;
      armRYaw = -0.35;
    } else if (slashProgress >= 0) {
      armRPitch = -1.25 + slashProgress * 1.95;
      armRYaw = -0.35 + slashProgress * 0.75;
    }
    Mat4.fromTranslationRotationScale(
      this.partLocalMat, rig.shoulderX, rig.shoulderY, 0, armRYaw, armRPitch, 0, 1, 1, 1
    );
    Mat4.multiply(this.partWorldMat, this.torsoWorldMat, this.partLocalMat);
    if (shadowOnly) this._drawShadowMesh(rig.armR, this.partWorldMat);
    else this._drawLitMesh(rig.armR, this.partWorldMat, tint, tintMix, em, alphaOverride);
  }

  _renderFirstPersonViewmodel(world, aspect, fpUnit = null) {
    const gl = this.gl;
    const p = fpUnit || world.player;
    gl.clear(gl.DEPTH_BUFFER_BIT);

    // Official game64.so Rend_RenderFPSWeapon uses horizontal FOV = 90 deg (58.72 deg vertical on 16:9),
    // not 68 deg vertical (100.3 deg horizontal, which shrank and displaced 1P viewmodels down-right).
    const fpFovY = 2.0 * Math.atan(Math.tan((45.0 * Math.PI) / 180.0) / Math.max(1.0, aspect));
    Mat4.perspective(this.fpProjMat, fpFovY, aspect, 0.04, 10.0);
    gl.uniformMatrix4fv(this.worldLocs.vp, false, this.fpProjMat);
    gl.uniform3f(this.worldLocs.camPos, 0, 0, 0);
    gl.uniform1f(this.worldLocs.fogScale, 0.0);
    if (this.worldLocs.fogRange) gl.uniform2f(this.worldLocs.fogRange, -1.0, -1.0);
    gl.uniform1f(this.worldLocs.shadowsEnabled, 0.0);
    gl.uniform1f(this.worldLocs.animEnabled, 0.0);
    gl.uniform1f(this.worldLocs.skinMode, 0.0);

    const tNow = world.time || 0;
    const activeSlot = p.activeSlot || 1;
    const isMeleeSlot = activeSlot === 1;
    const isItemSlot = activeSlot >= 3 && activeSlot <= 5;
    const rawItemToken = String(
      p.drxActiveItemName ||
        (world.drxPov?.firstPerson ? world.drxPov.weaponName : '') ||
        (activeSlot === 3
          ? p.utilityItem?.objectKey || p.utilityItem?.id || ''
          : activeSlot === 4
            ? p.tacticalItem?.objectKey || p.tacticalItem?.id || ''
            : activeSlot === 5
              ? p.packItem?.objectKey || p.packItem?.id || ''
              : '')
    ).toLowerCase();
    const resolveItemVm1p = (tok) => {
      if (!tok) return null;
      if (tok.includes('imobilizer') || tok.includes('immobilizer')) return 'vm_item_immobilizer_1p';
      if (tok.includes('landmine') || tok.includes('land_mine')) return 'vm_item_land_mine_1p';
      if (tok.includes('sensor') || tok.includes('electric_eye')) return 'vm_item_sensor_1p';
      if (tok.includes('fire_trap') || tok.includes('fire_ward') || tok.includes('fireward')) return 'vm_item_fireward_1p';
      if (tok.includes('snare')) return 'vm_item_snare_1p';
      if (tok.includes('disruptor') || tok.includes('disrupter')) return 'vm_item_disrupter_1p';
      if (tok.includes('demo_pack') || tok.includes('demopack')) return 'vm_item_demopack_1p';
      if (tok.includes('medkit') || tok.includes('medpack')) return 'vm_item_medpack_1p';
      if (tok.includes('relocater_trigger') || tok.includes('relocator_trigger')) return 'vm_item_relocator_trigger_1p';
      if (tok.includes('relocater') || tok.includes('relocator')) return 'vm_item_relocator_1p';
      if (tok.includes('camouflage') || tok.includes('camo') || tok.includes('mistshroud')) return 'vm_item_mistshroud_1p';
      if (tok.includes('immolate') || tok.includes('sacrifice')) return 'vm_item_sacrifice_1p';
      if (tok.includes('protect') || tok.includes('stormshield')) return 'vm_item_stormshield_1p';
      if (tok.includes('mana_stone') || tok.includes('manast')) return 'vm_item_manast_1p';
      if (tok.includes('stamina_boost') || tok.includes('frenzy')) return 'vm_item_frenzy_1p';
      return null;
    };
    const itemVm1pKey = isItemSlot ? resolveItemVm1p(rawItemToken) : null;
    const vmKey = isMeleeSlot
      ? p.classId === 'chaplain'
        ? 'vm_scepter_heal'
        : p.classId === 'summoner'
          ? 'vm_spore_heal'
          : ''
      : itemVm1pKey
        ? itemVm1pKey
        : p.equippedWeapon?.vmKey || '';
    const wepId = isMeleeSlot || isItemSlot ? '' : p.equippedWeapon?.id || '';
    const wAnim = vmKey ? this.drxWeaponAnims[vmKey] : null;
    const idleHz = (wAnim && wAnim.idleSwayHz) || 2.2;
    const idleX = Math.sin(tNow * idleHz) * 0.0045;
    const idleY = Math.cos(tNow * idleHz * 2.0) * 0.0038;
    const bobScale = p.isSprinting ? 1.45 : 1.0;
    const bobRunHz = p.def?.bobSpeedRun || 16.0;
    const bobSprintHz = p.def?.bobSpeedSprint || 20.0;
    const bobFreqScale = p.isSprinting ? bobSprintHz / Math.max(1.0, bobRunHz) : 1.0;
    const walkPh = (p.walkPhase || 0) * bobFreqScale;
    const landDipY = (p.landTimer || 0) > 0 ? -Math.sin(((p.landTimer || 0) / 0.1) * Math.PI) * 0.022 : 0;
    const airLiftY = !p.onGround ? Math.max(-0.028, Math.min(0.028, -(p.vy || 0) * 0.0022)) : 0;

    // Charge pullback & vibration (crossbow, sniperbow, bow, discharger, fireball, etc.)
    // Sync with live/demo Silverback64 WPSTATE_CHARGE (weaponState === 1) so 1P bow draw matches official animations!
    const povChargingNow = Boolean(
      !isMeleeSlot &&
        world.drxPov?.firstPerson &&
        Number(world.drxPov?.weaponState) === 1
    );
    const chargeRatio =
      !isMeleeSlot && (p.weaponCharging || p.isChargingWeapon || povChargingNow)
        ? Math.max(0, Math.min(1, p.weaponChargeRatio || (povChargingNow ? 0.88 : 0)))
        : 0;
    const chargePullZ = -chargeRatio * 0.085;
    const isBowChargeVm = vmKey === 'vm_bow' || wepId === 'bow' || wepId === 'sniperbow';
    const chargeMaxSec = Math.max(0.1, (p.equippedWeapon?.chargeTimeMs || 800) / 1000);
    const chargeOverHold = Math.max(0, (p.weaponChargeTime || 0) - chargeMaxSec);
    const chargeStrain = chargeRatio * chargeRatio * (1.0 + Math.min(1.25, chargeOverHold * 0.65));
    const liveChargeShake = !world.isNativeDemo && chargeRatio > 0;
    const chargeVibX = liveChargeShake
      ? (Math.sin(tNow * 43.0) * 0.62 + Math.cos(tNow * 67.0) * 0.38) * (isBowChargeVm ? 0.022 : 0.008) * chargeStrain
      : (chargeRatio > 0 ? Math.sin(tNow * 48.0) * 0.0035 * chargeRatio : 0);
    const chargeVibY = liveChargeShake
      ? (Math.cos(tNow * 51.0) * 0.62 + Math.sin(tNow * 73.0) * 0.38) * (isBowChargeVm ? 0.020 : 0.007) * chargeStrain
      : (chargeRatio > 0 ? Math.cos(tNow * 54.0) * 0.0035 * chargeRatio : 0);
    const chargeVibRoll = liveChargeShake
      ? (Math.sin(tNow * 37.0) * 0.65 + Math.cos(tNow * 59.0) * 0.35) * (isBowChargeVm ? 0.038 : 0.012) * chargeStrain
      : 0;

    // Barrel spinup & thermal vibration for Magnetic Repeater & Fluxgun
    const isSpinHeatWep = wepId === 'repeater' || wepId === 'fluxgun';
    const spinHeatLevel = isSpinHeatWep
      ? Math.max((p.weaponHeat || 0) > 0.15 ? p.weaponHeat : 0, p.spinupRatio || 0)
      : 0;
    const spinVibX = spinHeatLevel > 0 ? Math.sin(tNow * 62.0) * 0.0042 * spinHeatLevel : 0;
    const spinVibY = spinHeatLevel > 0 ? Math.cos(tNow * 58.0) * 0.0032 * spinHeatLevel : 0;
    const spinVibRoll = spinHeatLevel > 0 ? Math.sin(tNow * 44.0) * 0.026 * spinHeatLevel : 0;

    const swayX =
      (p.isMoving ? Math.sin(walkPh) * 0.020 * bobScale : 0) +
      idleX +
      chargeVibX +
      spinVibX;
    const swayY =
      (p.isMoving ? Math.abs(Math.cos(walkPh)) * -0.018 * bobScale : 0) +
      idleY +
      landDipY +
      airLiftY +
      chargeVibY +
      spinVibY;

    if (isMeleeSlot && !vmKey) {
      if (world.drxRemoteActive && (this._drxLoaded || this.officialAssetsLoaded)) return;
      // Slot 1 1st-Person Melee Weapon Viewmodel (swing arc + block guard)
      const slashProg = p.attackAnim > 0 ? 1.0 - p.attackAnim : 0.0;
      const swingSin = p.attackAnim > 0 ? Math.sin(slashProg * Math.PI) : 0.0;
      const combo = p.comboStep || 0;
      const dirSign = combo === 1 ? -1.0 : 1.0;
      const mx = (p.blocking ? -0.06 : 0.24 - dirSign * swingSin * 0.34) + swayX;
      const my = (p.blocking ? -0.14 : -0.22 - swingSin * 0.06) + swayY;
      const mz = -0.52 - swingSin * 0.16;
      const mYaw = p.blocking ? 0.55 : -0.22 + dirSign * swingSin * 1.15;
      const mPitch = p.blocking ? 0.25 : 0.35 - swingSin * 0.85;
      const mRoll = p.blocking ? -0.35 : combo >= 2 ? 0.65 : dirSign * 0.28;
      Mat4.fromTranslationRotationScale(this.modelMat, mx, my, mz, mYaw, mPitch, mRoll, 0.55, 0.55, 0.55);
      const fpMeleeMesh =
        p.faction === 'human' ? this.gpuMeshes.fpRangedHuman : this.gpuMeshes.fpRangedBeast;
      this._drawLitMesh(fpMeleeMesh, this.modelMat, world.getTeamColor(p.team), 0.24, 0.14, 1.0);
      if (this.lastWeaponFxStats) {
        this.lastWeaponFxStats.melee1PDrawn = true;
      }
      return;
    }

    const meleeSwing = isMeleeSlot && p.attackAnim > 0 ? Math.sin((1.0 - p.attackAnim) * Math.PI) : 0.0;
    const shotDur = Math.max(0.12, p.lastShotDuration || p.equippedWeapon?.cooldown || 0.5);
    const elapsedSinceShot = Math.max(0, shotDur - (p.rangedCooldown || 0));
    const rangedImpulse =
      !isMeleeSlot && (p.rangedCooldown || 0) > 0
        ? Math.exp(-elapsedSinceShot * 9.5) * Math.sin(Math.min(1, elapsedSinceShot * 28.0) * Math.PI * 0.5) * 0.13
        : 0;
    const recoilZ = (isMeleeSlot ? -meleeSwing * 0.12 : rangedImpulse) + chargePullZ;
    const swingYaw = isMeleeSlot ? meleeSwing * 0.55 : 0;
    const vmRoll =
      (p.isMoving ? Math.sin(walkPh) * (p.isSprinting ? 0.038 : 0.018) : 0) + spinVibRoll + chargeVibRoll;

    const isStrataCast = vmKey === 'vm_strata' || vmKey === 'vm_entropy';
    const povWepName = String(world.drxPov?.weaponName || '').toLowerCase();
    const fp1pKey =
      itemVm1pKey
        ? itemVm1pKey
        : vmKey === 'vm_strata' && (wepId === 'strata_tempest' || povWepName.includes('strata2'))
          ? 'vm_strata2_1p'
          : vmKey === 'vm_strata' && (wepId === 'lightning' || povWepName.includes('strata3'))
            ? 'vm_strata3_1p'
            : vmKey
              ? `${vmKey}_1p`
              : null;
    const hasTrue1p = Boolean(fp1pKey && this.drxModels[fp1pKey]);
    const drxVm = (hasTrue1p ? this.drxModels[fp1pKey] : null) || (vmKey ? this.drxModels[vmKey] : null);
    if (!drxVm && world.drxRemoteActive && this._drxLoaded) return;
    // strata_staff*.model spans 213.6 SB units (extending behind camera y=+66.7); un-normalize 0.72/span shrink back to Silverback camera space
    const isStrataStaff1p = hasTrue1p && vmKey === 'vm_strata';
    const isBow1p = hasTrue1p && vmKey === 'vm_bow';
    const isCrossbow1p = hasTrue1p && vmKey === 'vm_crossbow';
    const isCoil1p = hasTrue1p && vmKey === 'vm_coilrifle';
    const isPulse1p = hasTrue1p && vmKey === 'vm_pulsegun';
    const isFlux1p = hasTrue1p && vmKey === 'vm_fluxgun';
    const isLegacyBow3p = vmKey === 'vm_bow' && !hasTrue1p;
    const bowDraw = isBow1p ? chargeRatio : 0;
    const vmBaseScale = hasTrue1p
      ? (isBow1p ? 2.38 + bowDraw * 0.12 : isCrossbow1p ? 1.08 : isCoil1p ? 0.98 : isPulse1p ? 1.14 : isFlux1p ? 1.00 : 1)
      : (vmKey === 'vm_bow' ? 0.84 : 1);
    const vmSx = isStrataStaff1p ? 7.1 : isStrataCast ? (hasTrue1p ? 1.42 : 0.86) : vmBaseScale;
    const vmSy = isStrataStaff1p ? 7.1 : isStrataCast ? (hasTrue1p ? 1.42 : 0.86) : vmBaseScale;
    const vmSz = isStrataStaff1p ? 6.4 : vmSy;
    Mat4.fromTranslationRotationScale(
      this.modelMat,
      swayX - meleeSwing * 0.14 + (isBow1p ? 0.06 - bowDraw * 0.04 : isCrossbow1p ? -0.08 : isCoil1p ? 0.06 : isPulse1p ? -0.04 : isFlux1p ? -0.02 : isLegacyBow3p ? 0.055 : isStrataStaff1p ? -1.18 : isStrataCast ? (hasTrue1p ? 0.18 : -0.04) : 0),
      swayY + (isBow1p ? 0.26 + bowDraw * 0.05 : isCrossbow1p ? -0.05 : isCoil1p ? -0.04 : isPulse1p ? 0.05 : isFlux1p ? 0.0 : isLegacyBow3p ? -0.10 : isStrataStaff1p ? 1.24 : isStrataCast ? (hasTrue1p ? 0.02 : -0.16) : 0),
      recoilZ + (isBow1p ? 0.08 + bowDraw * 0.04 : isCrossbow1p ? 0.0 : isCoil1p ? 0.02 : isPulse1p ? 0.02 : isFlux1p ? 0.04 : isLegacyBow3p ? -0.07 : isStrataStaff1p ? 2.55 : isStrataCast ? (hasTrue1p ? 0.04 : -0.04) : 0),
      swingYaw + (isBow1p ? 0.08 + bowDraw * 0.06 : isCrossbow1p ? -0.14 : isCoil1p ? 0.14 : isPulse1p ? -0.04 : isFlux1p ? 0.14 : isLegacyBow3p ? 0.34 : isStrataStaff1p ? 0.08 : isStrataCast ? (hasTrue1p ? 0.04 : 0.12) : 0),
      recoilZ * 0.42 - meleeSwing * 0.35 + (isBow1p ? 0.02 + bowDraw * 0.04 : isCrossbow1p ? 0.0 : isCoil1p ? 0.01 : isPulse1p ? 0.04 : isFlux1p ? 0.04 : isLegacyBow3p ? -0.16 : isStrataStaff1p ? 0.04 : isStrataCast ? (hasTrue1p ? -0.08 : -0.42) : 0),
      vmRoll + (isBow1p ? -0.44 - bowDraw * 0.05 : isLegacyBow3p ? 0.56 : isStrataStaff1p ? -0.38 : isStrataCast ? (hasTrue1p ? 0.08 : 0.38) : 0),
      vmSx,
      vmSy,
      vmSz
    );
    const fpMesh =
      drxVm || (p.faction === 'human' ? this.gpuMeshes.fpRangedHuman : this.gpuMeshes.fpRangedBeast);
    const col = isLegacyBow3p ? [0.54, 0.36, 0.22] : (p.equippedWeapon?.color || world.getTeamColor(p.team));
    const isBlaze =
      vmKey === 'vm_fire' || vmKey === 'vm_blaze' || wepId === 'beast_blaze' || wepId === 'blaze';
    const isStaffGlow = vmKey === 'vm_scepter_heal' || vmKey === 'vm_spore_heal';
    const isFluxgunFiring =
      vmKey === 'vm_fluxgun' &&
      (Boolean(world.drxPov?.firstPerson && Number(world.drxPov?.weaponState) === 1) ||
        Boolean(p.isFiring) ||
        (p.rangedCooldown || 0) > 0.02);
    const fpEmissive = isBlaze
      ? 0.28 + 0.08 * Math.sin(tNow * 14.0)
      : isStaffGlow
        ? 0.26 + 0.08 * Math.sin(tNow * 5.6)
        : isFluxgunFiring
          ? 0.34
          : isStrataStaff1p
            ? 0.10
            : vmKey === 'vm_bow' || isPulse1p
              ? 0.06
              : 0.18;
    const fpTintMix = vmKey === 'vm_bow' ? 0.42 : (drxVm ? 0.10 : 0.28);
    // True official 1P skeletal .clip playback (bow.clip, crossbow.clip, coilrifle.clip, strata_staff.clip, fluxgun.clip, pulsegun.clip)
    const vmRig = hasTrue1p && fp1pKey && this.drxVmRigs ? this.drxVmRigs[fp1pKey] : null;
    let vmSkinned = false;
    if (vmRig && fpMesh && fpMesh.isOfficial) {
      const povWpState = world.drxPov?.firstPerson ? Number(world.drxPov.weaponState || 0) : 0;
      let vmClipName = 'idle';
      let vmClipTime = tNow;
      if ((povChargingNow || p.weaponCharging) && vmRig.clips.charge) {
        vmClipName = 'charge';
        const cClip = vmRig.clips.charge;
        const cDur = Math.max(0.05, (cClip.numFrames - 1) / Math.max(1, cClip.fps || 20));
        vmClipTime = Math.max(0, Math.min(1, chargeRatio)) * cDur;
      } else if ((isFluxgunFiring || povWpState === 4 || (p.rangedCooldown || 0) > 0.05) && vmRig.clips.fire) {
        vmClipName = 'fire';
        vmClipTime = Math.max(0, elapsedSinceShot);
      } else if (povWpState === 2 && vmRig.clips.spinup) {
        vmClipName = 'spinup';
        vmClipTime = tNow;
      }
      this._setSkinUniforms(this.worldLocs, vmRig, {
        animClip: vmClipName,
        animTime: vmClipTime,
        animBlend: 1.0,
      });
      vmSkinned = true;
    }
    this._drawLitMesh(fpMesh, this.modelMat, col, fpTintMix, fpEmissive, 1.0);
    const fpFxMesh = hasTrue1p && fp1pKey ? this.drxModels[`${fp1pKey}_fx`] : null;
    if (fpFxMesh) {
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      this._drawLitMesh(
        fpFxMesh,
        this.modelMat,
        isStrataStaff1p ? [0.78, 0.92, 1.0] : [0.92, 0.96, 1.0],
        0.08,
        isStrataStaff1p ? 1.18 : 0.95,
        isStrataStaff1p ? 0.86 : 0.72
      );
      gl.depthMask(true);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    if (vmSkinned) {
      gl.uniform1f(this.worldLocs.skinMode, 0.0);
    }

    // Render live animated flames / radiant Chaplain scepter glow / active Fluxgun lightning beam / energy motes
    if (
      isBlaze ||
      isStaffGlow ||
      isFluxgunFiring ||
      (vmKey === 'vm_strata' && !fpFxMesh) ||
      vmKey === 'vm_entropy' ||
      vmKey === 'vm_discharger'
    ) {
      const buf = this.fxUploadBuf;
      let qCount = 0;
      const maxFpQuads = 24;
      const pushFpQuad = (cx, cy, cz, hs, angle, layer, r, g, b, a) => {
        if (qCount >= maxFpQuads) return;
        const ca = Math.cos(angle) * hs;
        const sa = Math.sin(angle) * hs;
        const ux = ca;
        const uy = -sa;
        const vx = sa;
        const vy = ca;
        let o = qCount * 40;
        buf[o++] = cx - ux - vx; buf[o++] = cy - uy - vy; buf[o++] = cz; buf[o++] = 0.005; buf[o++] = 0.995; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
        buf[o++] = cx + ux - vx; buf[o++] = cy + uy - vy; buf[o++] = cz; buf[o++] = 0.995; buf[o++] = 0.995; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
        buf[o++] = cx + ux + vx; buf[o++] = cy + uy + vy; buf[o++] = cz; buf[o++] = 0.995; buf[o++] = 0.005; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
        buf[o++] = cx - ux + vx; buf[o++] = cy - uy + vy; buf[o++] = cz; buf[o++] = 0.005; buf[o++] = 0.005; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
        qCount++;
      };
      const pushFpBeam = (x0, y0, z0, x1, y1, z1, wid, r, g, b, a, layer) => {
        if (qCount >= maxFpQuads) return;
        const dx = x1 - x0;
        const dy = y1 - y0;
        const dLen = Math.hypot(dx, dy) || 1;
        const nx = (-dy / dLen) * wid * 0.5;
        const ny = (dx / dLen) * wid * 0.5;
        let o = qCount * 40;
        buf[o++] = x0 - nx; buf[o++] = y0 - ny; buf[o++] = z0; buf[o++] = 0.04; buf[o++] = 0.02; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
        buf[o++] = x1 - nx; buf[o++] = y1 - ny; buf[o++] = z1; buf[o++] = 0.96; buf[o++] = 0.02; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
        buf[o++] = x1 + nx; buf[o++] = y1 + ny; buf[o++] = z1; buf[o++] = 0.96; buf[o++] = 0.98; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
        buf[o++] = x0 + nx; buf[o++] = y0 + ny; buf[o++] = z0; buf[o++] = 0.04; buf[o++] = 0.98; buf[o++] = layer; buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
        qCount++;
      };

      if (isBlaze) {
        const isBeastStaff = vmKey === 'vm_fire' || wepId === 'beast_blaze' || p.faction === 'beast';
        const baseTop = wAnim?.flameTopCam || (isBeastStaff ? [0.24, 0.115, -0.52] : [0.24, -0.10, -0.84]);
        const tx = baseTop[0] + swayX;
        const ty = (isBeastStaff ? Math.max(0.115, baseTop[1]) : Math.max(-0.10, baseTop[1])) + swayY;
        const tz = baseTop[2] + recoilZ + 0.012;

        const lCore = this.fxSprites.fire_core ?? 10;
        const lFlames = this.fxSprites.flames ?? lCore;
        const lInc0 = this.fxSprites.incin_flame_0 ?? lFlames;
        const lInc1 = this.fxSprites.incin_flame_1 ?? lFlames;
        const lSpark = this.fxSprites.spark ?? 0;

        const ph = tNow * 17.5;
        const riseA = (tNow * 2.9) % 1.0;
        const riseB = (tNow * 2.9 + 0.5) % 1.0;
        const sMul = isBeastStaff ? 1.0 : 0.85;

        pushFpQuad(tx, ty + 0.015 * sMul, tz, 0.068 * sMul, ph * 0.15, lCore, 1.65, 1.15, 0.48, 0.95);
        pushFpQuad(
          tx + Math.sin(ph * 0.7) * 0.008,
          ty + 0.055 * sMul,
          tz,
          0.088 * sMul * (0.92 + 0.12 * Math.sin(ph * 1.3)),
          Math.sin(ph * 0.45) * 0.28,
          Math.floor(ph) % 2 === 0 ? lInc0 : lInc1,
          1.52,
          0.74,
          0.18,
          0.92
        );
        pushFpQuad(
          tx + Math.sin(ph * 0.9) * 0.012,
          ty + (0.045 + riseA * 0.095) * sMul,
          tz,
          0.072 * (1.0 - riseA * 0.42) * sMul,
          -Math.cos(ph * 0.5) * 0.35,
          lFlames,
          1.45,
          0.52,
          0.12,
          0.86 * Math.sin(riseA * Math.PI)
        );
        pushFpQuad(
          tx - Math.cos(ph * 0.8) * 0.011,
          ty + (0.045 + riseB * 0.095) * sMul,
          tz,
          0.070 * (1.0 - riseB * 0.42) * sMul,
          Math.sin(ph * 0.6) * 0.35,
          lInc1,
          1.45,
          0.56,
          0.14,
          0.86 * Math.sin(riseB * Math.PI)
        );
        pushFpQuad(
          tx + Math.sin(ph * 1.4) * 0.022,
          ty + (0.07 + riseA * 0.13) * sMul,
          tz,
          0.022 * sMul,
          ph,
          lSpark,
          1.6,
          1.1,
          0.45,
          0.85 * (1.0 - riseA)
        );

        if (this.lastWeaponFxStats) {
          this.lastWeaponFxStats.blaze1PQuads = qCount;
          this.lastWeaponFxStats.activeWeaponKey = vmKey || wepId;
        }
      } else if (isFluxgunFiring) {
        // Authentic Silverback Fluxgun twin electric lightning beam + cyan-white muzzle flare
        const lElecA = this.fxSprites.beam_elec2 ?? this.fxSprites.spark ?? 0;
        const lElecB = this.fxSprites.beam_elec3 ?? lElecA;
        const lStar = this.fxSprites.star ?? this.fxSprites.spark ?? 0;
        const lGlow = this.fxSprites.pulse_orb ?? lStar;

        const mx = 0.125 + swayX;
        const my = -0.165 + swayY;
        const mz = -0.58 + recoilZ;
        const ex = -0.025;
        const ey = -0.01;
        const ez = -3.85;
        const ph = tNow * 24.0;

        // Twin forked electric arcs from muzzle to crosshair target (4 segments each)
        const segs = 4;
        for (let strand = 0; strand < 2; strand++) {
          const sSign = strand === 0 ? 1.0 : -1.0;
          const layer = strand === 0 ? lElecA : lElecB;
          let px = mx;
          let py = my;
          let pz = mz;
          for (let si = 1; si <= segs; si++) {
            const frac = si / segs;
            const env = Math.sin(frac * Math.PI);
            const jx = sSign * env * (0.042 + 0.018 * Math.sin(ph + si * 2.1 + strand * 1.7));
            const jy = env * (0.030 * Math.cos(ph * 1.15 + si * 1.9 + strand * 2.3) - sSign * 0.014);
            const nx = mx + (ex - mx) * frac + jx;
            const ny = my + (ey - my) * frac + jy;
            const nz = mz + (ez - mz) * frac;
            const wOuter = (0.072 - frac * 0.028) * (strand === 0 ? 1.0 : 0.85);
            pushFpBeam(px, py, pz, nx, ny, nz, wOuter, 0.35, 0.78, 1.85, 0.92, layer);
            pushFpBeam(px, py, pz, nx, ny, nz, wOuter * 0.42, 1.35, 1.65, 2.0, 0.96, layer);
            px = nx;
            py = ny;
            pz = nz;
          }
        }
        // Bright cyan-white muzzle flash + subtle distant target impact spark
        pushFpQuad(mx, my, mz + 0.02, 0.105, ph * 0.35, lGlow, 0.45, 1.05, 1.95, 0.92);
        pushFpQuad(mx, my, mz + 0.025, 0.068, -ph * 0.5, lStar, 1.55, 1.78, 2.0, 0.96);
        pushFpQuad(ex, ey, ez, 0.14, ph * 0.4, lGlow, 0.75, 1.25, 1.9, 0.78);
        if (this.lastWeaponFxStats) {
          this.lastWeaponFxStats.activeWeaponKey = vmKey || wepId;
        }
      } else {
        const defaultTop =
          vmKey === 'vm_scepter_heal'
            ? [0.22, 0.13, -0.62]
            : vmKey === 'vm_spore_heal'
              ? [0.22, 0.11, -0.58]
              : [0.24, 0.08, -0.56];
        const baseTop = wAnim?.flameTopCam || defaultTop;
        const tx = baseTop[0] + swayX - meleeSwing * 0.14 + (isStrataCast ? -0.06 : 0);
        const ty = baseTop[1] + swayY + (isStrataCast ? -0.22 : 0);
        const tz = baseTop[2] + recoilZ + 0.015;
        const glowGain = isStrataCast ? 0.72 : 1.38;
        const glowScale = isStrataCast ? 0.24 : 0.42;
        const fxIdxFn = (name, fallback) => this.fxSprites[name] ?? fallback;
        this.effectsEngine.emitWeaponGlowQuads(
          (x, y, z, w, _h, rot, r, g, b, a, layer) =>
            pushFpQuad(x, y, z, w * 0.5, rot, layer, r * glowGain, g * glowGain, b * glowGain, a),
          (x0, y0, z0, x1, y1, z1, wid, r, g, b, a, layer) =>
            pushFpBeam(x0, y0, z0, x1, y1, z1, wid, r * glowGain, g * glowGain, b * glowGain, a, layer),
          fxIdxFn,
          vmKey,
          tx,
          ty + 0.015,
          tz,
          -0.25,
          0.92,
          -0.28,
          tNow,
          glowScale
        );
        if (this.lastWeaponFxStats) {
          if (vmKey === 'vm_scepter_heal') {
            this.lastWeaponFxStats.chaplainGlowQuads += qCount;
          } else if (vmKey === 'vm_spore_heal') {
            this.lastWeaponFxStats.summonerGlowQuads += qCount;
          }
          this.lastWeaponFxStats.activeWeaponKey = vmKey || wepId;
        }
      }

      if (qCount > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.depthMask(false);
        gl.disable(gl.CULL_FACE);
        gl.useProgram(this.fxProg);
        gl.uniformMatrix4fv(this.fxLocs.vp, false, this.fpProjMat);
        gl.uniform1f(this.fxLocs.isAdditive, 1.0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.fxTexArray);
        gl.uniform1i(this.fxLocs.fxArray, 0);
        gl.bindVertexArray(this.fxVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.fxVbo);
        const fpSlice = buf.subarray(0, qCount * 40);
        if (typeof gl.bufferSubData === 'function') {
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, fpSlice);
        } else {
          gl.bufferData(gl.ARRAY_BUFFER, fpSlice, gl.DYNAMIC_DRAW);
        }
        gl.drawElements(gl.TRIANGLES, qCount * 6, gl.UNSIGNED_INT, 0);
        this._drawCallsThisFrame++;
        gl.bindVertexArray(null);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.enable(gl.CULL_FACE);
      }
    }
  }

  _drawShadowMesh(gpuMesh, modelMat, countOverride = 0) {
    if (!gpuMesh) return;
    const gl = this.gl;
    if (gpuMesh.isOfficial || gpuMesh.hasAlphaCutout || gpuMesh.doubleSided) gl.disable(gl.CULL_FACE);
    else gl.enable(gl.CULL_FACE);
    gl.uniformMatrix4fv(this.shadowLocs.model, false, modelMat);
    gl.uniform1f(this.shadowLocs.alphaCutout, gpuMesh.hasAlphaCutout ? 1.0 : 0.0);
    gl.bindVertexArray(gpuMesh.vao);
    gl.drawElements(gl.TRIANGLES, countOverride || gpuMesh.count, gl.UNSIGNED_INT, 0);
    this._drawCallsThisFrame++;
  }

  _drawLitMesh(gpuMesh, modelMat, tint, tintMix, emissive, alpha, countOverride = 0) {
    if (!gpuMesh) return;
    const gl = this.gl;
    if (alpha >= 0.999) {
      if (gpuMesh.isOfficial || gpuMesh.hasAlphaCutout || gpuMesh.doubleSided) gl.disable(gl.CULL_FACE);
      else gl.enable(gl.CULL_FACE);
    }
    gl.uniformMatrix4fv(this.worldLocs.model, false, modelMat);
    gl.uniform3fv(this.worldLocs.tint, tint);
    gl.uniform1f(this.worldLocs.tintMix, tintMix);
    gl.uniform1f(this.worldLocs.emissive, emissive);
    gl.uniform1f(this.worldLocs.alpha, alpha);
    gl.uniform1f(this.worldLocs.isOfficial, gpuMesh.isOfficial ? 1.0 : 0.0);
    gl.uniform1f(this.worldLocs.alphaCutout, gpuMesh.hasAlphaCutout ? 1.0 : 0.0);
    gl.bindVertexArray(gpuMesh.vao);
    gl.drawElements(gl.TRIANGLES, countOverride || gpuMesh.count, gl.UNSIGNED_INT, 0);
    this._drawCallsThisFrame++;
  }

  _uploadMesh(data, isOfficial = false) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const bindAttr = (loc, arr, comps) => {
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, comps, gl.FLOAT, false, 0, 0);
    };

    bindAttr(0, data.positions, 3);
    bindAttr(1, data.normals, 3);
    bindAttr(2, data.colors, 3);
    bindAttr(3, data.uvMats, 4);

    if (data.boneIndices && data.boneWeights) {
      const bIdxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, bIdxBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data.boneIndices, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, false, 0, 0);

      const bWgtBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, bWgtBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data.boneWeights, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(5);
      gl.vertexAttribPointer(5, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    } else {
      gl.disableVertexAttribArray(4);
      gl.disableVertexAttribArray(5);
    }

    const idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);
    return {
      vao,
      count: data.indices.length,
      bodyCount: data.bodyIndexCount || data.indices.length,
      isOfficial,
      hasAlphaCutout: Boolean(data.hasAlphaCutout),
      pivots: data.pivots || null,
      rigId: data.rigId || null,
    };
  }

  _createProgram(vsSource, fsSource) {
    const gl = this.gl;
    const vs = this._compileShader(gl.VERTEX_SHADER, vsSource);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fsSource);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('Shader link error: ' + gl.getProgramInfoLog(prog));
    }
    return prog;
  }

  _compileShader(type, src) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error('Shader compile error: ' + gl.getShaderInfoLog(sh));
    }
    return sh;
  }
}
