import type { BodyType, MoonView, StarView, SystemBodyView } from './types';

// Procedural GPU Planet & Star Renderer (WebGL2 ray-sphere + 3D Simplex fBm)
// Zero static PNG assets: generates planets, rings, stars, and 2048x1024 equirectangular
// PNG exports directly from deterministic seeds and live SI-STARS simulation state.

const FULLSCREEN_VS = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  gl_Position = vec4(p, 0.0, 1.0);
  vUv = p * 0.5 + 0.5;
}
`;

const NOISE_GLSL = `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
    i.z + vec4(0.0, i1.z, i2.z, 1.0))
    + i.y + vec4(0.0, i1.y, i2.y, 1.0))
    + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * snoise(p);
    p = p * 2.04 + vec3(13.7, -9.2, 5.4);
    a *= 0.5;
  }
  return v;
}

vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

// Fast branchless 3D Worley / Voronoi impact craters: returns (darkFloor, brightRim, brightSaltSpot).
// Keeps only min-distance tracking inside the 3x3x3 loop so ANGLE/HLSL/SPIR-V compiles in <50ms.
vec3 worleyCraterLayer(vec3 p, float density, float saltProb) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  float minD = 4.0;
  vec3 bestRnd = vec3(1.0);
  for (int z = -1; z <= 1; z++) {
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec3 nb = vec3(float(x), float(y), float(z));
        vec3 rnd = hash33(i + nb);
        vec3 diff = nb + 0.14 + 0.72 * rnd - f;
        float d2 = dot(diff, diff);
        if (d2 < minD) {
          minD = d2;
          bestRnd = rnd;
        }
      }
    }
  }
  float isCrater = step(bestRnd.x, density);
  float rad = 0.22 + 0.24 * bestRnd.y;
  float t = sqrt(minD) / rad;
  float floorDark = (1.0 - smoothstep(0.20, 0.84, t)) * isCrater;
  float rimD = (t - 0.90) / 0.16;
  float rimBright = exp(-rimD * rimD) * isCrater;
  float saltSpot = 0.0;
  if (saltProb > 0.0 && bestRnd.z > (1.0 - saltProb)) {
    float cD = t / 0.26;
    float hD = t / 1.15;
    saltSpot = (exp(-cD * cD) + exp(-hD * hD) * 0.28) * isCrater;
  }
  return vec3(floorDark, rimBright, saltSpot);
}

vec3 worleyCraters(vec3 p, bool allowSalt) {
  vec3 c1 = worleyCraterLayer(p * 4.5, 0.64, allowSalt ? 0.045 : 0.0);
  vec3 c2 = worleyCraterLayer(p * 11.4 + vec3(7.1, -3.4, 5.2), 0.78, allowSalt ? 0.022 : 0.0);
  return vec3(
    clamp(c1.x * 0.72 + c2.x * 0.50, 0.0, 1.0),
    clamp(c1.y * 0.78 + c2.y * 0.56, 0.0, 1.0),
    clamp(max(c1.z, c2.z), 0.0, 1.2)
  );
}
`;

const SURFACE_EVAL_GLSL = `
struct SurfaceSample {
  vec3 albedo;
  float spec;
  float emissive;
  vec3 emissiveCol;
  float cloudMask;
};

SurfaceSample evalPlanetSurface(
  vec3 n,
  vec3 seedOff,
  int bodyType,
  float tempK,
  float waterPct,
  float icePct,
  float atmoDensity,
  vec3 atmoColor,
  float cloudPct,
  float popNorm,
  vec3 mineralTint,
  float cloudRot
) {
  SurfaceSample s;
  s.spec = 0.06;
  s.emissive = 0.0;
  s.emissiveCol = vec3(0.0);
  s.cloudMask = 0.0;

  if (bodyType == 6 || bodyType == 7) {
    // Gas Giant (6) or Ice Giant (7): domain-warped latitude bands & vortices
    float warp = fbm(n * 2.4 + seedOff) * 0.45;
    float lat = n.y * 7.5 + warp * 3.2;
    float bands = sin(lat * 2.2) * 0.5 + 0.5;
    float fine = fbm(vec3(n.x * 3.5, n.y * 12.0 + warp * 2.0, n.z * 3.5) + seedOff * 1.3) * 0.5 + 0.5;
    vec3 cA = bodyType == 6 ? mix(vec3(0.76, 0.58, 0.38), atmoColor, 0.55) : mix(vec3(0.24, 0.56, 0.86), atmoColor, 0.6);
    vec3 cB = bodyType == 6 ? vec3(0.94, 0.86, 0.72) : vec3(0.72, 0.90, 0.98);
    vec3 cC = bodyType == 6 ? vec3(0.55, 0.34, 0.22) : vec3(0.14, 0.34, 0.62);
    s.albedo = mix(mix(cC, cA, bands), cB, smoothstep(0.35, 0.82, fine) * 0.65);
    s.spec = 0.12;
    return s;
  }

  // Rocky / Terrestrial / Oceanic / Desert / Ice / Volcanic
  float h = fbm(n * 2.55 + seedOff) * 0.5 + 0.5;
  float detail = fbm(n * 7.2 - seedOff * 0.7) * 0.12;
  float elev = clamp(h + detail, 0.0, 1.0);

  // Subtle mineral crust tinting (Iron=blue-rust, Boranium=emerald, Germanium=amber)
  vec3 minTint = vec3(0.72, 0.48, 0.38) * mineralTint.r
               + vec3(0.34, 0.64, 0.48) * mineralTint.g
               + vec3(0.78, 0.66, 0.36) * mineralTint.b;
  if (length(mineralTint) < 0.01) {
    minTint = vec3(0.58, 0.54, 0.48);
  }

  // Base terrain palette by biome
  vec3 landLow = mix(vec3(0.24, 0.46, 0.24), minTint, 0.35);
  vec3 landMid = mix(vec3(0.52, 0.46, 0.34), minTint, 0.45);
  vec3 landHigh = vec3(0.66, 0.64, 0.62);

  if (bodyType == 2) { // Desert
    landLow = mix(vec3(0.74, 0.52, 0.30), minTint, 0.35);
    landMid = vec3(0.84, 0.65, 0.40);
    landHigh = vec3(0.58, 0.40, 0.26);
  } else if (bodyType == 3) { // Ice
    landLow = vec3(0.58, 0.74, 0.86);
    landMid = vec3(0.78, 0.88, 0.96);
    landHigh = vec3(0.92, 0.96, 1.0);
  } else if (bodyType == 4) { // Volcanic
    landLow = vec3(0.18, 0.14, 0.13);
    landMid = vec3(0.30, 0.22, 0.19);
    landHigh = vec3(0.42, 0.34, 0.30);
  } else if (bodyType == 5) { // Rock
    landLow = mix(vec3(0.34, 0.34, 0.37), minTint, 0.30);
    landMid = vec3(0.50, 0.49, 0.48);
    landHigh = vec3(0.68, 0.67, 0.65);
  } else if (bodyType == 8) { // Dwarf / Plutoid (high-contrast bright ice plains + dark tholins)
    landLow = vec3(0.32, 0.21, 0.19);
    landMid = vec3(0.66, 0.56, 0.48);
    landHigh = vec3(0.90, 0.92, 0.96);
  }

  vec3 col = mix(landLow, landMid, smoothstep(0.38, 0.66, elev));
  col = mix(col, landHigh, smoothstep(0.68, 0.90, elev));

  // Crisp 3-scale 3D Worley impact craters (dark bowls + bright ejecta rims + Ceres Occator salt spots)
  if (atmoDensity < 0.08) {
    bool isDwarf = bodyType == 8;
    bool isRock = bodyType == 5;
    vec3 cr = worleyCraters(n + seedOff * 0.25, isDwarf);
    float microGrain = fbm(n * 24.0 + seedOff * 1.1) * 0.09;
    float craterDepth = (isDwarf || isRock) ? 0.40 : 0.32;
    float rimBoost = (isDwarf || isRock) ? 0.20 : 0.15;
    col = col * (1.0 + microGrain - cr.x * craterDepth) + vec3(rimBoost, rimBoost * 0.98, rimBoost * 0.95) * cr.y;
    if (isDwarf && cr.z > 0.01) {
      col = mix(col, vec3(0.95, 0.97, 1.0), clamp(cr.z, 0.0, 0.92));
    }
  }

  // Ocean level & specular
  float seaLevel = waterPct * 0.72;
  bool isWater = waterPct > 0.02 && elev < seaLevel;
  if (isWater) {
    float depth = clamp((seaLevel - elev) / max(0.05, seaLevel), 0.0, 1.0);
    vec3 shallow = vec3(0.10, 0.42, 0.64);
    vec3 deep = vec3(0.03, 0.13, 0.30);
    col = mix(shallow, deep, smoothstep(0.0, 0.75, depth));
    s.spec = 0.68;
  }

  // Polar ice caps
  float pole = abs(n.y) + (elev - 0.5) * 0.18;
  float iceThresh = 1.02 - icePct * 0.78;
  if (icePct > 0.02 && pole > iceThresh) {
    float iceMix = smoothstep(iceThresh, iceThresh + 0.08, pole);
    col = mix(col, vec3(0.88, 0.94, 1.0), iceMix);
    s.spec = mix(s.spec, 0.28, iceMix);
  }

  // Volcanic lava fissures for hot worlds (> 610 K)
  if (tempK > 610.0) {
    float cracks = abs(snoise(n * 8.5 + seedOff * 1.7));
    float lava = smoothstep(0.09, 0.01, cracks) * clamp((tempK - 600.0) / 180.0, 0.25, 1.0);
    s.emissive = max(s.emissive, lava * 1.4);
    s.emissiveCol = mix(s.emissiveCol, vec3(1.0, 0.36, 0.06), lava);
  }

  // Night-side city lights on inhabited land
  if (popNorm > 0.01 && !isWater && pole < iceThresh + 0.02) {
    float cluster = snoise(n * 9.0 + seedOff * 2.1);
    float fineCity = snoise(n * 34.0 - seedOff * 1.4);
    float city = smoothstep(0.32 - popNorm * 0.25, 0.62, cluster)
               * smoothstep(0.28, 0.72, fineCity)
               * popNorm;
    if (city > 0.01) {
      s.emissive = max(s.emissive, city * 1.65);
      s.emissiveCol = mix(vec3(1.0, 0.80, 0.38), vec3(0.45, 0.88, 1.0), smoothstep(0.45, 0.85, fineCity));
    }
  }

  // Independent rotating cloud layer
  if (cloudPct > 0.02) {
    float cs = cos(cloudRot);
    float sn = sin(cloudRot);
    vec3 cn = vec3(n.x * cs - n.z * sn, n.y, n.x * sn + n.z * cs);
    float cNoise = fbm(cn * 3.1 + seedOff * 2.3 + vec3(3.1, 1.7, -2.4)) * 0.5 + 0.5;
    s.cloudMask = smoothstep(1.0 - cloudPct * 0.92, 1.0 - cloudPct * 0.35, cNoise);
  }

  s.albedo = col;
  return s;
}
`;

const EQUIRECT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform int uBodyType;
uniform float uSeed;
uniform float uTempK;
uniform float uWaterPct;
uniform float uIcePct;
uniform float uAtmoDensity;
uniform vec3 uAtmoColor;
uniform float uCloudPct;
uniform float uPopNorm;
uniform vec3 uMineralTint;
uniform vec3 uStarColor;

${NOISE_GLSL}
${SURFACE_EVAL_GLSL}

// Realistic Saturn/Cassini-grade planetary ring optical depth & radial color tint
vec2 evalRingProfile(float t, float seed) {
  float s = fract(seed * 0.0137) * 6.2831;
  float cassiniCenter = 0.58 + 0.06 * sin(s * 1.7);
  float enckeCenter = 0.84 + 0.03 * cos(s * 2.3);

  // Inner translucent C-ring (crepe), bright dense B-ring, moderate A-ring, faint outer F-ring
  float cRing = smoothstep(0.0, 0.07, t) * (1.0 - smoothstep(0.20, 0.27, t)) * 0.30;
  float bRing = smoothstep(0.20, 0.26, t) * (1.0 - smoothstep(cassiniCenter - 0.038, cassiniCenter - 0.012, t)) * 0.92;
  float aRing = smoothstep(cassiniCenter + 0.014, cassiniCenter + 0.042, t) * (1.0 - smoothstep(0.90, 0.935, t)) * 0.68;
  float fRing = exp(-pow((t - 0.965) / 0.010, 2.0)) * 0.42;

  // Encke gap inside A-ring
  float enckeGap = 1.0 - 0.85 * exp(-pow((t - enckeCenter) / 0.011, 2.0));

  // Multi-scale concentric ringlets
  float r1 = 0.78 + 0.22 * sin(t * 48.0 + s);
  float r2 = 0.86 + 0.14 * cos(t * 132.0 - s * 1.9);
  float r3 = 0.91 + 0.09 * sin(t * 285.0 + s * 3.1);
  float ringlets = r1 * r2 * r3;

  float density = clamp((cRing + bRing + aRing * enckeGap + fRing) * ringlets, 0.0, 0.94);
  // Subtle brightness/warmth variation across rings (B-ring brightest, C-ring darker)
  float tint = mix(0.68, 1.12, clamp(bRing * 1.1 + aRing * 0.65, 0.0, 1.0)) * (0.88 + 0.20 * r2);
  return vec2(density, tint);
}

// Smooth-min for organic bilobed comet nucleus (67P-style)
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float cometNucleusSdf(vec3 q, vec3 seedOff) {
  // Two fused irregular lobes (main body + smaller head lobe)
  vec3 q1 = (q - vec3(-0.045, -0.01, 0.0)) / vec3(1.18, 0.88, 0.92);
  vec3 q2 = (q - vec3(0.075, 0.025, 0.02)) / vec3(0.78, 0.72, 0.74);
  float d = smin(length(q1) - 0.105, length(q2) - 0.088, 0.055);
  // Multi-octave craggy boulder/crater surface relief (bounded so silhouette stays rocky, never spiky)
  float n1 = snoise(q * 14.0 + seedOff * 0.3);
  float n2 = snoise(q * 30.0 - seedOff * 0.5);
  d += n1 * 0.013 + n2 * 0.0055;
  return d;
}

vec3 cometNucleusNormal(vec3 q, vec3 seedOff) {
  vec2 e = vec2(0.0025, 0.0);
  return normalize(vec3(
    cometNucleusSdf(q + e.xyy, seedOff) - cometNucleusSdf(q - e.xyy, seedOff),
    cometNucleusSdf(q + e.yxy, seedOff) - cometNucleusSdf(q - e.yxy, seedOff),
    cometNucleusSdf(q + e.yyx, seedOff) - cometNucleusSdf(q - e.yyx, seedOff)
  ));
}

void main() {
  float theta = vUv.x * 6.28318530718;
  float phi = (vUv.y - 0.5) * 3.14159265359;
  vec3 n = vec3(cos(phi) * cos(theta), sin(phi), cos(phi) * sin(theta));
  vec3 seedOff = vec3(
    fract(uSeed * 0.00137) * 41.0,
    fract(uSeed * 0.00319) * 37.0,
    fract(uSeed * 0.00731) * 29.0
  );

  SurfaceSample s = evalPlanetSurface(
    n,
    seedOff,
    uBodyType,
    uTempK,
    uWaterPct,
    uIcePct,
    uAtmoDensity,
    uAtmoColor,
    uCloudPct,
    uPopNorm,
    uMineralTint,
    0.0
  );

  vec3 col = s.albedo;
  if (s.cloudMask > 0.01) {
    col = mix(col, mix(vec3(0.94, 0.96, 1.0), uAtmoColor, 0.15), s.cloudMask * 0.65);
  }
  if (s.emissive > 0.001) {
    col += s.emissiveCol * s.emissive * 0.55;
  }
  col = mix(col, col * uStarColor, 0.25);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

function bodyTypeToInt(t: BodyType): number {
  switch (t) {
    case 'Terrestrial':
      return 0;
    case 'Oceanic':
      return 1;
    case 'Desert':
      return 2;
    case 'Ice':
      return 3;
    case 'Volcanic':
      return 4;
    case 'Rock':
      return 5;
    case 'GasGiant':
      return 6;
    case 'IceGiant':
      return 7;
    case 'Dwarf':
      return 8;
    case 'AsteroidBelt':
      return 9;
    case 'KuiperBelt':
      return 10;
    case 'Comet':
      return 11;
    case 'MinorAsteroid':
      return 12;
  }
}

/**
 * Starts WebGL2 shader compilation & linking WITHOUT calling getShaderParameter/getProgramParameter
 * immediately, allowing Chrome/Firefox KHR_parallel_shader_compile to finish off the main thread!
 */
function startCompileProgramAsync(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string,
): { prog: WebGLProgram; vs: WebGLShader; fs: WebGLShader; verified: boolean } | null {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) return null;
  gl.shaderSource(vs, vsSrc);
  gl.compileShader(vs);
  gl.shaderSource(fs, fsSrc);
  gl.compileShader(fs);
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  return { prog, vs, fs, verified: false };
}

function verifyAsyncProgram(
  gl: WebGL2RenderingContext,
  handle: { prog: WebGLProgram; vs: WebGLShader; fs: WebGLShader; verified: boolean } | null,
): WebGLProgram | null {
  if (!handle) return null;
  if (handle.verified) return handle.prog;
  handle.verified = true;
  const ok = gl.getProgramParameter(handle.prog, gl.LINK_STATUS);
  if (!ok) {
    console.error('[SystemRenderer] Shader link error:', gl.getProgramInfoLog(handle.prog));
    if (!gl.getShaderParameter(handle.fs, gl.COMPILE_STATUS)) {
      console.error('[SystemRenderer] Fragment shader error:', gl.getShaderInfoLog(handle.fs));
    }
    gl.deleteShader(handle.vs);
    gl.deleteShader(handle.fs);
    gl.deleteProgram(handle.prog);
    return null;
  }
  gl.deleteShader(handle.vs);
  gl.deleteShader(handle.fs);
  return handle.prog;
}

function compileProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const handle = startCompileProgramAsync(gl, vsSrc, fsSrc);
  return verifyAsyncProgram(gl, handle);
}

export type ProceduralTarget =
  | { kind: 'star'; star: StarView }
  | { kind: 'body'; body: SystemBodyView; star: StarView; companionStar?: StarView | null }
  | { kind: 'moon'; moon: MoonView; star: StarView; companionStar?: StarView | null };


/**
 * Renders a static 1-frame procedural thumbnail onto a small canvas using a shared offscreen WebGL2 context
 * (avoids hitting browser max-WebGL-context limits when displaying 10+ planets in System View).
 */
// Ultra-lightweight WebGL2 planet-only thumbnail shader (~90 lines, NO raymarching, NO 3x3x3 Worley loops -> <25ms compile!)
// Uses the exact same simplex/fBm continent, gas-band, cloud, ice, lava & ring math as the real 3D planet!
const PLANET_THUMB_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform int uBodyType;
uniform float uSeed;
uniform float uTempK;
uniform float uWaterPct;
uniform float uIcePct;
uniform float uAtmoDensity;
uniform vec3 uAtmoColor;
uniform float uCloudPct;
uniform vec3 uStarColor;
uniform int uHasRings;
uniform float uRingInner;
uniform float uRingOuter;
uniform vec3 uRingColor;

vec4 permuteT(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
vec4 taylorInvSqrtT(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoiseT(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod(i, 289.0);
  vec4 p = permuteT(permuteT(permuteT(
    i.z + vec4(0.0, i1.z, i2.z, 1.0))
    + i.y + vec4(0.0, i1.y, i2.y, 1.0))
    + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0 / 7.0;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrtT(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float fbmT(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * snoiseT(p);
    p = p * 2.04 + vec3(13.7, -9.2, 5.4);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  vec3 bg = vec3(0.024, 0.035, 0.066);
  vec3 seedOff = vec3(
    fract(uSeed * 0.00137) * 41.0,
    fract(uSeed * 0.00319) * 37.0,
    fract(uSeed * 0.00731) * 29.0
  );
  float rad = uHasRings == 1 ? 0.50 : 0.76;
  vec3 L = normalize(vec3(-0.68, 0.42, 0.60));
  vec3 col = bg;

  // Back ring half
  float ringAlphaFront = 0.0;
  vec3 ringColFront = vec3(0.0);
  if (uHasRings == 1) {
    float ca = cos(0.32), sa = sin(0.32);
    vec2 rp = vec2(p.x * ca - p.y * sa, (p.x * sa + p.y * ca) * 2.85);
    float rr = length(rp) / rad;
    if (rr >= uRingInner && rr <= uRingOuter) {
      float t = clamp((rr - uRingInner) / max(0.01, uRingOuter - uRingInner), 0.0, 1.0);
      float cassini = 1.0 - 0.85 * exp(-pow((t - 0.58) / 0.035, 2.0));
      float ringlets = 0.75 + 0.25 * sin(t * 58.0 + uSeed);
      float ra = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.90, 1.0, t)) * cassini * ringlets * 0.82;
      vec3 rc = uRingColor * uStarColor * (0.85 + 0.25 * ringlets);
      if (rp.y < 0.0) {
        ringAlphaFront = ra;
        ringColFront = rc;
      } else {
        col = mix(col, rc, ra);
      }
    }
  }

  if (uBodyType == 12) {
    // Fast 3D cratered irregular asteroid / Centaur / captured moon (0 raymarching -> instant compile!)
    float ang = fract(uSeed * 0.037) * 6.2831;
    float ca = cos(ang), sa = sin(ang);
    vec2 rp = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
    // Subtle Eros/Ida elongated curved potato silhouette
    float bend = (fract(uSeed * 0.091) - 0.5) * 0.28;
    rp.y -= bend * (rp.x * rp.x - 0.12);
    vec2 ep = vec2(rp.x / 0.78, rp.y / 0.48);
    float edgeMod = 0.92 + 0.11 * snoiseT(vec3(normalize(ep + 0.001) * 2.1, fract(uSeed * 0.013) * 19.0));
    float rr = length(ep) / edgeMod;
    if (rr <= 1.0) {
      vec2 sp = ep / edgeMod;
      float z = sqrt(max(0.0, 1.0 - dot(sp, sp)));
      vec3 n = normalize(vec3(sp.x * 0.78, sp.y * 1.15, z));
      vec3 cp = n * 4.8 + seedOff * 0.35;
      float c1 = snoiseT(cp);
      float c2 = snoiseT(cp * 2.4 + vec3(5.1, -3.7, 2.9));
      float pit1 = smoothstep(0.32, 0.78, abs(c1));
      float pit2 = smoothstep(0.28, 0.72, abs(c2));
      float craterShade = clamp(0.62 + 0.28 * pit1 + 0.18 * pit2, 0.40, 1.15);
      // Match exact spectral palettes from createAsteroidRockMaterial in orreryRenderer.ts
      int pal = int(mod(floor(uSeed * 37.0 + 11.0), 5.0));
      vec3 cDark = vec3(0.37, 0.26, 0.18);
      vec3 cLight = vec3(0.78, 0.64, 0.49);
      if (uIcePct > 0.2) {
        if (pal == 0 || pal == 2 || pal == 4) {
          cDark = vec3(0.16, 0.24, 0.31); cLight = vec3(0.59, 0.77, 0.89);
        } else {
          cDark = vec3(0.30, 0.18, 0.16); cLight = vec3(0.72, 0.48, 0.41);
        }
      } else if (pal == 1) {
        cDark = vec3(0.11, 0.10, 0.12); cLight = vec3(0.32, 0.31, 0.30);
      } else if (pal == 2) {
        cDark = vec3(0.27, 0.31, 0.35); cLight = vec3(0.74, 0.77, 0.81);
      } else if (pal == 3) {
        cDark = vec3(0.30, 0.15, 0.13); cLight = vec3(0.69, 0.40, 0.32);
      } else if (pal == 4) {
        cDark = vec3(0.36, 0.35, 0.32); cLight = vec3(0.84, 0.82, 0.77);
      }
      vec3 albedo = mix(cDark, cLight, clamp(0.5 + 0.45 * c1 + 0.25 * c2, 0.0, 1.0)) * craterShade;
      vec3 nBump = normalize(n + vec3(c2 * 0.28, c1 * 0.28, 0.0));
      float ndl = smoothstep(-0.14, 0.84, dot(nBump, L)) * smoothstep(-0.20, 0.28, dot(n, L));
      vec3 lit = albedo * (vec3(0.03, 0.035, 0.048) + uStarColor * ndl * 1.18);
      float aa = 1.0 - smoothstep(0.94, 1.0, rr);
      col = mix(col, lit, aa);
    }
    outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  float r = length(p);
  if (r <= rad) {
    vec2 sp = p / rad;
    float z = sqrt(max(0.0, 1.0 - dot(sp, sp)));
    vec3 n = vec3(sp.x, sp.y, z);
    vec3 albedo;
    float specAmt = 0.06;
    float emissive = 0.0;

    if (uBodyType == 6 || uBodyType == 7) {
      float warp = fbmT(n * 2.4 + seedOff) * 0.45;
      float bands = sin((n.y * 7.5 + warp * 3.2) * 2.2) * 0.5 + 0.5;
      float fine = fbmT(vec3(n.x * 3.5, n.y * 11.0 + warp * 2.0, n.z * 3.5) + seedOff * 1.3) * 0.5 + 0.5;
      vec3 cA = uBodyType == 6 ? mix(vec3(0.76, 0.58, 0.38), uAtmoColor, 0.55) : mix(vec3(0.24, 0.56, 0.86), uAtmoColor, 0.6);
      vec3 cB = uBodyType == 6 ? vec3(0.94, 0.86, 0.72) : vec3(0.72, 0.90, 0.98);
      vec3 cC = uBodyType == 6 ? vec3(0.55, 0.34, 0.22) : vec3(0.14, 0.34, 0.62);
      albedo = mix(mix(cC, cA, bands), cB, smoothstep(0.35, 0.82, fine) * 0.65);
    } else {
      float elev = clamp(fbmT(n * 2.55 + seedOff) * 0.5 + 0.5 + fbmT(n * 7.0 - seedOff * 0.7) * 0.10, 0.0, 1.0);
      vec3 landLow = vec3(0.28, 0.48, 0.26);
      vec3 landMid = vec3(0.54, 0.48, 0.36);
      vec3 landHigh = vec3(0.68, 0.66, 0.64);
      if (uBodyType == 2) { landLow = vec3(0.74, 0.52, 0.30); landMid = vec3(0.84, 0.65, 0.40); landHigh = vec3(0.58, 0.40, 0.26); }
      else if (uBodyType == 3) { landLow = vec3(0.58, 0.74, 0.86); landMid = vec3(0.78, 0.88, 0.96); landHigh = vec3(0.92, 0.96, 1.0); }
      else if (uBodyType == 4) { landLow = vec3(0.18, 0.14, 0.13); landMid = vec3(0.30, 0.22, 0.19); landHigh = vec3(0.42, 0.34, 0.30); }
      else if (uBodyType == 5) { landLow = vec3(0.36, 0.36, 0.38); landMid = vec3(0.52, 0.51, 0.50); landHigh = vec3(0.70, 0.69, 0.67); }
      else if (uBodyType == 8) { landLow = vec3(0.34, 0.23, 0.21); landMid = vec3(0.68, 0.58, 0.50); landHigh = vec3(0.90, 0.92, 0.96); }
      albedo = mix(landLow, landMid, smoothstep(0.38, 0.66, elev));
      albedo = mix(albedo, landHigh, smoothstep(0.68, 0.90, elev));

      if (uAtmoDensity < 0.08) {
        float cr = smoothstep(0.28, 0.65, abs(snoiseT(n * 9.5 + seedOff * 0.4)));
        albedo *= 0.82 + 0.24 * cr;
      }
      float seaLevel = uWaterPct * 0.72;
      if (uWaterPct > 0.02 && elev < seaLevel) {
        float depth = clamp((seaLevel - elev) / max(0.05, seaLevel), 0.0, 1.0);
        albedo = mix(vec3(0.10, 0.42, 0.64), vec3(0.03, 0.13, 0.30), smoothstep(0.0, 0.75, depth));
        specAmt = 0.55;
      }
      float pole = abs(n.y) + (elev - 0.5) * 0.18;
      float iceThresh = 1.02 - uIcePct * 0.78;
      if (uIcePct > 0.02 && pole > iceThresh) {
        albedo = mix(albedo, vec3(0.88, 0.94, 1.0), smoothstep(iceThresh, iceThresh + 0.08, pole));
      }
      if (uTempK > 610.0) {
        float cracks = abs(snoiseT(n * 8.5 + seedOff * 1.7));
        emissive = smoothstep(0.09, 0.01, cracks) * clamp((uTempK - 600.0) / 180.0, 0.25, 1.0);
      }
      if (uCloudPct > 0.04) {
        float cn = fbmT(n * 3.1 + seedOff * 2.3 + vec3(3.1, 1.7, -2.4)) * 0.5 + 0.5;
        float cm = smoothstep(1.0 - uCloudPct * 0.92, 1.0 - uCloudPct * 0.35, cn);
        albedo = mix(albedo, vec3(0.95, 0.97, 1.0), cm * 0.85);
      }
    }

    float ndl = dot(n, L);
    float diff = smoothstep(-0.18, 0.86, ndl);
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(dot(n, H), 0.0), 22.0) * specAmt * smoothstep(0.0, 0.25, ndl);
    float fres = pow(1.0 - z, 3.0) * uAtmoDensity * (0.20 + 0.80 * smoothstep(-0.25, 0.55, ndl));
    vec3 lit = albedo * (vec3(0.06, 0.075, 0.11) + uStarColor * diff * 1.18)
             + uStarColor * spec
             + uAtmoColor * fres
             + vec3(1.0, 0.36, 0.06) * emissive * 1.3;
    float aa = 1.0 - smoothstep(rad - 0.03, rad, r);
    col = mix(col, lit, aa);
  }

  if (ringAlphaFront > 0.005) {
    col = mix(col, ringColFront, ringAlphaFront);
  }
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

let sharedPlanetThumbCanvas: HTMLCanvasElement | null = null;
let sharedPlanetThumbGl: WebGL2RenderingContext | null = null;
let sharedPlanetThumbProg: WebGLProgram | null = null;
let sharedPlanetThumbVao: WebGLVertexArrayObject | null = null;

function renderPlanetThumbnailGl(
  destCanvas: HTMLCanvasElement,
  body: SystemBodyView | MoonView,
  star: StarView,
): boolean {
  if (!sharedPlanetThumbCanvas) {
    sharedPlanetThumbCanvas = document.createElement('canvas');
    sharedPlanetThumbCanvas.width = 96;
    sharedPlanetThumbCanvas.height = 96;
    sharedPlanetThumbGl = sharedPlanetThumbCanvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      preserveDrawingBuffer: true,
    });
    if (sharedPlanetThumbGl) {
      sharedPlanetThumbProg = compileProgram(sharedPlanetThumbGl, FULLSCREEN_VS, PLANET_THUMB_FS);
      sharedPlanetThumbVao = sharedPlanetThumbGl.createVertexArray();
    }
  }
  const gl = sharedPlanetThumbGl;
  const prog = sharedPlanetThumbProg;
  if (!sharedPlanetThumbCanvas || !gl || !prog || !sharedPlanetThumbVao) return false;

  gl.viewport(0, 0, 96, 96);
  gl.useProgram(prog);
  gl.bindVertexArray(sharedPlanetThumbVao);

  const loc = (name: string) => gl.getUniformLocation(prog, name);
  const hasRings = 'hasRings' in body && body.hasRings;
  const isIrregMoon = 'isIrregular' in body && body.isIrregular;
  gl.uniform1i(loc('uBodyType'), isIrregMoon ? 12 : bodyTypeToInt(body.bodyType));
  gl.uniform1f(loc('uSeed'), body.seed % 100000);
  gl.uniform1f(loc('uTempK'), body.tempK);
  gl.uniform1f(loc('uWaterPct'), body.waterPct);
  gl.uniform1f(loc('uIcePct'), body.icePct);
  gl.uniform1f(loc('uAtmoDensity'), body.atmoDensity);
  gl.uniform3f(loc('uAtmoColor'), body.atmoColorRgb[0], body.atmoColorRgb[1], body.atmoColorRgb[2]);
  gl.uniform1f(loc('uCloudPct'), body.cloudPct);
  gl.uniform3f(loc('uStarColor'), star.colorRgb[0], star.colorRgb[1], star.colorRgb[2]);
  gl.uniform1i(loc('uHasRings'), hasRings ? 1 : 0);
  if (hasRings && 'ringInner' in body) {
    gl.uniform1f(loc('uRingInner'), Math.max(1.25, body.ringInner));
    gl.uniform1f(loc('uRingOuter'), Math.min(2.15, Math.max(body.ringOuter, 1.85)));
    gl.uniform3f(loc('uRingColor'), body.ringColorRgb[0], body.ringColorRgb[1], body.ringColorRgb[2]);
  }
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.flush();

  const ctx = destCanvas.getContext('2d');
  if (!ctx) return false;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, destCanvas.width, destCanvas.height);
  ctx.drawImage(sharedPlanetThumbCanvas, 0, 0, 96, 96, 0, 0, destCanvas.width, destCanvas.height);
  return true;
}

function seededThumbRand(seed: number): () => number {
  let s = (Math.floor(seed) ^ 0x6d2b79f5) >>> 0;
  return () => {
    s = Math.imul(s ^ (s >>> 15), 1 | s);
    s = (s + Math.imul(s ^ (s >>> 7), 61 | s)) ^ s;
    return ((s ^ (s >>> 14)) >>> 0) / 4294967296;
  };
}

function rgbStr(r: number, g: number, b: number, a = 1): string {
  const rr = Math.max(0, Math.min(255, Math.round(r * 255)));
  const gg = Math.max(0, Math.min(255, Math.round(g * 255)));
  const bb = Math.max(0, Math.min(255, Math.round(b * 255)));
  return a >= 0.999 ? `rgb(${rr},${gg},${bb})` : `rgba(${rr},${gg},${bb},${a.toFixed(3)})`;
}

function drawPlanetThumbnail2d(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  bodyType: BodyType,
  seed: number,
  waterPct: number,
  icePct: number,
  atmoDensity: number,
  atmoRgb: [number, number, number],
  cloudPct: number,
  hasRings: boolean,
  ringRgb: [number, number, number],
): void {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const rad = Math.min(w, h) * (hasRings ? 0.25 : 0.37);
  const rand = seededThumbRand(seed);

  const drawRingHalf = (front: boolean) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.34);
    ctx.beginPath();
    ctx.rect(-w, front ? 0 : -h, w * 2, h);
    ctx.clip();
    const inner = rad * 1.32;
    const outer = rad * 2.02;
    const tilt = 0.34;
    for (let i = 0; i < 3; i++) {
      const rMid = inner + ((i + 0.5) / 3) * (outer - inner);
      const bandW = (outer - inner) * (i === 1 ? 0.36 : 0.22);
      ctx.beginPath();
      ctx.ellipse(0, 0, rMid, rMid * tilt, 0, 0, Math.PI * 2);
      ctx.strokeStyle = rgbStr(
        Math.min(1, ringRgb[0] * 1.15),
        Math.min(1, ringRgb[1] * 1.15),
        Math.min(1, ringRgb[2] * 1.15),
        i === 1 ? 0.82 : 0.48,
      );
      ctx.lineWidth = bandW;
      ctx.stroke();
    }
    ctx.restore();
  };

  if (hasRings) drawRingHalf(false);

  // Match the exact biome + atmosphere color palette used in SURFACE_EVAL_GLSL
  const mixC = (
    a: [number, number, number],
    b: [number, number, number],
    t: number,
  ): [number, number, number] => [
    a[0] * (1 - t) + b[0] * t,
    a[1] * (1 - t) + b[1] * t,
    a[2] * (1 - t) + b[2] * t,
  ];

  let cLight: [number, number, number] = [0.46, 0.72, 0.52];
  let cMid: [number, number, number] = [0.24, 0.50, 0.62];
  let cBand: [number, number, number] = [0.76, 0.84, 0.78];

  switch (bodyType) {
    case 'GasGiant':
      cLight = mixC([0.92, 0.80, 0.60], atmoRgb, 0.38);
      cMid = mixC([0.66, 0.46, 0.30], atmoRgb, 0.35);
      cBand = mixC([0.98, 0.92, 0.82], atmoRgb, 0.20);
      break;
    case 'IceGiant':
      cLight = mixC([0.54, 0.82, 1.0], atmoRgb, 0.45);
      cMid = mixC([0.22, 0.52, 0.84], atmoRgb, 0.40);
      cBand = [0.82, 0.94, 1.0];
      break;
    case 'Oceanic':
      cLight = [0.22, 0.64, 0.94];
      cMid = [0.08, 0.34, 0.66];
      cBand = [0.88, 0.95, 1.0];
      break;
    case 'Terrestrial':
      cLight = [0.24, 0.60, 0.86];
      cMid = [0.10, 0.34, 0.60];
      cBand = [0.34, 0.66, 0.34];
      break;
    case 'Desert':
      cLight = [0.92, 0.70, 0.44];
      cMid = [0.68, 0.42, 0.24];
      cBand = [0.82, 0.56, 0.32];
      break;
    case 'Ice':
      cLight = mixC([0.76, 0.90, 1.0], atmoRgb, 0.30);
      cMid = mixC([0.36, 0.60, 0.84], atmoRgb, 0.35);
      cBand = [0.95, 0.98, 1.0];
      break;
    case 'Volcanic':
      cLight = [0.42, 0.28, 0.23];
      cMid = [0.22, 0.14, 0.12];
      cBand = [1.0, 0.44, 0.10];
      break;
    case 'Dwarf':
      cLight = [0.80, 0.72, 0.64];
      cMid = [0.46, 0.38, 0.34];
      cBand = [0.95, 0.97, 1.0];
      break;
    default: // Rock
      cLight = [0.70, 0.68, 0.65];
      cMid = [0.42, 0.40, 0.39];
      cBand = [0.56, 0.54, 0.52];
      break;
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.clip();

  // Bright sunlit sphere gradient (light coming from top-left)
  const baseGrad = ctx.createRadialGradient(
    cx - rad * 0.36,
    cy - rad * 0.32,
    rad * 0.08,
    cx,
    cy,
    rad * 1.15,
  );
  baseGrad.addColorStop(0, rgbStr(Math.min(1, cLight[0] * 1.12), Math.min(1, cLight[1] * 1.12), Math.min(1, cLight[2] * 1.12)));
  baseGrad.addColorStop(0.58, rgbStr(cLight[0], cLight[1], cLight[2]));
  baseGrad.addColorStop(1, rgbStr(cMid[0], cMid[1], cMid[2]));
  ctx.fillStyle = baseGrad;
  ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);

  // Surface features
  if (bodyType === 'GasGiant' || bodyType === 'IceGiant') {
    for (let i = 0; i < 7; i++) {
      const y = cy - rad + ((i + 0.5) / 7) * rad * 2;
      const bh = rad * (0.14 + rand() * 0.16);
      const useDark = i % 2 === 1;
      ctx.fillStyle = useDark
        ? rgbStr(cMid[0] * 0.85, cMid[1] * 0.85, cMid[2] * 0.85, 0.34 + rand() * 0.22)
        : rgbStr(cBand[0], cBand[1], cBand[2], 0.28 + rand() * 0.24);
      ctx.fillRect(cx - rad, y - bh * 0.5, rad * 2, bh);
    }
  } else if (bodyType === 'Volcanic') {
    ctx.strokeStyle = rgbStr(1.0, 0.44, 0.08, 0.85);
    ctx.lineWidth = Math.max(1.2, rad * 0.065);
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      const sx = cx + (rand() - 0.55) * rad * 1.2;
      const sy = cy + (rand() - 0.55) * rad * 1.2;
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + (rand() - 0.5) * rad * 0.75, sy + (rand() - 0.5) * rad * 0.75);
      ctx.stroke();
    }
  } else if (bodyType === 'Terrestrial' || (bodyType === 'Oceanic' && waterPct < 0.92)) {
    for (let i = 0; i < 7; i++) {
      const px = cx + (rand() - 0.55) * rad * 1.25;
      const py = cy + (rand() - 0.5) * rad * 1.15;
      const pr = rad * (0.18 + rand() * 0.26);
      ctx.fillStyle = rgbStr(cBand[0], cBand[1], cBand[2], 0.68);
      ctx.beginPath();
      ctx.ellipse(px, py, pr, pr * (0.55 + rand() * 0.5), rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Crisp crater rings & bowls for Rock / Dwarf / Desert / Ice
    for (let i = 0; i < 8; i++) {
      const px = cx + (rand() - 0.55) * rad * 1.3;
      const py = cy + (rand() - 0.55) * rad * 1.3;
      const pr = rad * (0.08 + rand() * 0.14);
      ctx.fillStyle = 'rgba(0,0,0,0.20)';
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    if (bodyType === 'Dwarf') {
      // Bright Occator-style salt/ice deposit
      const sx = cx + (rand() - 0.5) * rad * 0.6;
      const sy = cy + (rand() - 0.5) * rad * 0.6;
      const sg = ctx.createRadialGradient(sx, sy, 0.5, sx, sy, rad * 0.18);
      sg.addColorStop(0, 'rgba(255,255,255,0.92)');
      sg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(sx, sy, rad * 0.18, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Soft white cloud wisps when cloudPct > 0.08
  if (cloudPct > 0.08 && bodyType !== 'GasGiant' && bodyType !== 'IceGiant') {
    const cloudCount = Math.min(8, Math.max(3, Math.round(cloudPct * 10)));
    for (let i = 0; i < cloudCount; i++) {
      const px = cx + (rand() - 0.55) * rad * 1.3;
      const py = cy + (rand() - 0.5) * rad * 1.2;
      const pr = rad * (0.18 + rand() * 0.24);
      ctx.fillStyle = `rgba(242,248,255,${Math.min(0.62, cloudPct * 0.72).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(px, py, pr * 1.35, pr * 0.58, (rand() - 0.5) * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Polar ice caps
  if (icePct > 0.14 && bodyType !== 'GasGiant' && bodyType !== 'IceGiant') {
    const capH = rad * Math.min(0.42, icePct * 0.45);
    ctx.fillStyle = 'rgba(236,246,255,0.78)';
    ctx.fillRect(cx - rad, cy - rad, rad * 2, capH);
    ctx.fillRect(cx - rad, cy + rad - capH, rad * 2, capH);
  }

  // Clean sunlit crescent terminator (leaves ~70% of the globe bright & vivid, dark only on far bottom-right limb)
  const shadowGrad = ctx.createRadialGradient(
    cx - rad * 0.34,
    cy - rad * 0.28,
    rad * 0.58,
    cx - rad * 0.14,
    cy - rad * 0.12,
    rad * 1.18,
  );
  shadowGrad.addColorStop(0, 'rgba(0,0,0,0)');
  shadowGrad.addColorStop(0.68, 'rgba(4,8,18,0.14)');
  shadowGrad.addColorStop(1, 'rgba(2,5,14,0.82)');
  ctx.fillStyle = shadowGrad;
  ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  ctx.restore();

  // Soft atmospheric Fresnel rim glow
  if (atmoDensity > 0.08) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.strokeStyle = rgbStr(atmoRgb[0], atmoRgb[1], atmoRgb[2], Math.min(0.72, 0.25 + atmoDensity * 0.55));
    ctx.lineWidth = Math.max(1.3, rad * 0.09);
    ctx.stroke();
    ctx.restore();
  }

  if (hasRings) drawRingHalf(true);
}

/**
 * Ultra-fast zero-WebGL Canvas2D procedural thumbnail renderer (<0.2 ms/icon, 0 shader compile stall).
 */
export function renderProceduralThumbnailTo2d(
  destCanvas: HTMLCanvasElement,
  target: ProceduralTarget,
): void {
  const ctx = destCanvas.getContext('2d');
  if (!ctx) return;
  const w = destCanvas.width || 80;
  const h = destCanvas.height || 80;
  const cx = w * 0.5;
  const cy = h * 0.5;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#060911';
  ctx.fillRect(0, 0, w, h);

  if (target.kind === 'star') {
    const st = target.star;
    const [sr, sg, sb] = st.colorRgb;
    if (st.starKind === 'BlackHole') {
      // Glowing tilted accretion disk + pure black event horizon + photon ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.28);
      const disk = ctx.createRadialGradient(0, 0, w * 0.14, 0, 0, w * 0.44);
      disk.addColorStop(0, 'rgba(255,220,145,0.95)');
      disk.addColorStop(0.45, 'rgba(255,125,35,0.75)');
      disk.addColorStop(1, 'rgba(200,55,10,0)');
      ctx.fillStyle = disk;
      ctx.scale(1, 0.34);
      ctx.beginPath();
      ctx.arc(0, 0, w * 0.44, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const hr = w * 0.17;
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.arc(cx, cy, hr, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,214,138,0.92)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      return;
    }

    if (st.starKind === 'Pulsar') {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.48);
      const jet = ctx.createLinearGradient(0, -h * 0.48, 0, h * 0.48);
      jet.addColorStop(0, 'rgba(80,210,255,0)');
      jet.addColorStop(0.44, 'rgba(130,230,255,0.78)');
      jet.addColorStop(0.5, 'rgba(255,255,255,0.95)');
      jet.addColorStop(0.56, 'rgba(130,230,255,0.78)');
      jet.addColorStop(1, 'rgba(80,210,255,0)');
      ctx.fillStyle = jet;
      ctx.beginPath();
      ctx.moveTo(-2, 0);
      ctx.lineTo(-w * 0.14, -h * 0.46);
      ctx.lineTo(w * 0.14, -h * 0.46);
      ctx.lineTo(2, 0);
      ctx.lineTo(w * 0.14, h * 0.46);
      ctx.lineTo(-w * 0.14, h * 0.46);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const coronaR = st.starKind === 'WhiteDwarf' || st.starKind === 'Pulsar' ? w * 0.36 : w * 0.46;
    const coreR = st.starKind === 'WhiteDwarf' || st.starKind === 'Pulsar' ? w * 0.15 : w * 0.25;
    const grad = ctx.createRadialGradient(cx, cy, coreR * 0.2, cx, cy, coronaR);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.36, rgbStr(sr, sg, sb, 0.95));
    grad.addColorStop(0.68, rgbStr(sr, sg, sb, 0.34));
    grad.addColorStop(1, rgbStr(sr, sg, sb, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, coronaR, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (target.kind === 'moon') {
    const m = target.moon;
    if (renderPlanetThumbnailGl(destCanvas, m, target.star)) return;
    if (m.isIrregular) {
      const rand = seededThumbRand(m.seed);
      const rad = w * 0.28;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((rand() - 0.5) * 1.4);
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const rx = Math.cos(a) * rad * 1.25 * (0.84 + rand() * 0.24);
        const ry = Math.sin(a) * rad * 0.78 * (0.84 + rand() * 0.24);
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.closePath();
      const g = ctx.createRadialGradient(-rad * 0.35, -rad * 0.25, 2, 0, 0, rad * 1.3);
      g.addColorStop(0, m.icePct > 0.2 ? '#b4cde0' : '#b2a696');
      g.addColorStop(1, '#262424');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.restore();
      return;
    }
    if (renderPlanetThumbnailGl(destCanvas, m, target.star)) return;
    drawPlanetThumbnail2d(
      ctx,
      w,
      h,
      m.bodyType,
      m.seed,
      m.waterPct,
      m.icePct,
      m.atmoDensity,
      m.atmoColorRgb,
      m.cloudPct,
      false,
      [0.8, 0.8, 0.8],
    );
    return;
  }

  const b = target.body;
  if (b.bodyType === 'AsteroidBelt' || b.bodyType === 'KuiperBelt') {
    const isKuiper = b.bodyType === 'KuiperBelt';
    const rand = seededThumbRand(b.seed);

    // 1. Diagonal zodiacal dust veil sweeping across the frame
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.42);
    const bandGrad = ctx.createLinearGradient(0, -h * 0.34, 0, h * 0.34);
    if (isKuiper) {
      bandGrad.addColorStop(0, 'rgba(70,150,220,0)');
      bandGrad.addColorStop(0.5, 'rgba(110,185,245,0.22)');
      bandGrad.addColorStop(1, 'rgba(70,150,220,0)');
    } else {
      bandGrad.addColorStop(0, 'rgba(190,155,115,0)');
      bandGrad.addColorStop(0.5, 'rgba(205,172,130,0.20)');
      bandGrad.addColorStop(1, 'rgba(190,155,115,0)');
    }
    ctx.fillStyle = bandGrad;
    ctx.fillRect(-w * 0.8, -h * 0.34, w * 1.6, h * 0.68);

    // 2. Fine debris & dust pebbles along the belt stream
    for (let i = 0; i < 75; i++) {
      const px = (rand() - 0.5) * w * 1.15;
      const py = (rand() + rand() - 1.0) * h * 0.32;
      const sz = 0.7 + Math.pow(rand(), 2.2) * 1.9;
      const a = 0.25 + rand() * 0.65;
      if (isKuiper) {
        ctx.fillStyle = rand() > 0.8 ? `rgba(210,155,135,${a.toFixed(2)})` : `rgba(170,218,255,${a.toFixed(2)})`;
      } else {
        ctx.fillStyle = rand() > 0.7 ? `rgba(225,212,195,${a.toFixed(2)})` : `rgba(175,155,132,${a.toFixed(2)})`;
      }
      ctx.fillRect(px, py, sz, sz);
    }

    // 3. 7 distinct 3D-shaded rocky/icy boulders in perspective (no distracting giant star!)
    const rocks: { x: number; y: number; r: number; rot: number; kind: number }[] = [
      { x: -w * 0.26, y: h * 0.06, r: w * 0.105, rot: rand() * 3, kind: 0 },
      { x: w * 0.02, y: -h * 0.04, r: w * 0.135, rot: rand() * 3, kind: 1 },
      { x: w * 0.28, y: -h * 0.09, r: w * 0.095, rot: rand() * 3, kind: 2 },
      { x: -w * 0.11, y: -h * 0.14, r: w * 0.068, rot: rand() * 3, kind: 1 },
      { x: w * 0.17, y: h * 0.12, r: w * 0.075, rot: rand() * 3, kind: 0 },
      { x: -w * 0.32, y: -h * 0.11, r: w * 0.058, rot: rand() * 3, kind: 2 },
      { x: w * 0.33, y: h * 0.08, r: w * 0.056, rot: rand() * 3, kind: 1 },
    ];
    for (const rk of rocks) {
      ctx.save();
      ctx.translate(rk.x, rk.y);
      ctx.rotate(rk.rot);
      ctx.beginPath();
      for (let v = 0; v < 10; v++) {
        const a = (v / 10) * Math.PI * 2;
        const rx = Math.cos(a) * rk.r * 1.22 * (0.76 + rand() * 0.34);
        const ry = Math.sin(a) * rk.r * 0.82 * (0.76 + rand() * 0.34);
        if (v === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.closePath();
      const rg = ctx.createRadialGradient(-rk.r * 0.42, -rk.r * 0.36, 0.5, rk.r * 0.15, rk.r * 0.15, rk.r * 1.45);
      if (isKuiper) {
        rg.addColorStop(0, rk.kind === 2 ? '#d6a08b' : '#cde8ff');
        rg.addColorStop(0.55, rk.kind === 2 ? '#785046' : '#5882a8');
        rg.addColorStop(1, '#121a24');
      } else {
        rg.addColorStop(0, rk.kind === 0 ? '#d8bfa2' : rk.kind === 1 ? '#b8b2aa' : '#948678');
        rg.addColorStop(0.55, rk.kind === 0 ? '#78624d' : rk.kind === 1 ? '#5e5b58' : '#4a423b');
        rg.addColorStop(1, '#161414');
      }
      ctx.fillStyle = rg;
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  if (b.bodyType === 'Comet') {
    const idx = Math.abs(Math.floor(b.seed * 19 + 7)) % 5;
    const comaCols = [
      'rgba(80,255,180,0.88)',
      'rgba(180,235,255,0.88)',
      'rgba(90,235,255,0.88)',
      'rgba(255,220,150,0.88)',
      'rgba(95,245,165,0.88)',
    ];
    const ionCols = ['#38bdf8', '#3b82f6', '#22d3ee', '#6382ff', '#818cf8'];
    const dustCols = ['#ebbca8', '#fce19c', '#b8d6ea', '#f5be72', '#d8dde8'];
    const hx = w * 0.30;
    const hy = h * 0.68;

    // Dust tail
    const dg = ctx.createLinearGradient(hx, hy, w * 0.94, h * 0.14);
    dg.addColorStop(0, dustCols[idx]);
    dg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = dg;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(w * 0.86, h * 0.08);
    ctx.lineTo(w * 0.96, h * 0.32);
    ctx.closePath();
    ctx.fill();

    // Ion tail
    const ig = ctx.createLinearGradient(hx, hy, w * 0.95, h * 0.08);
    ig.addColorStop(0, ionCols[idx]);
    ig.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = ig;
    ctx.globalAlpha = 0.82;
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(w * 0.88, h * 0.04);
    ctx.lineTo(w * 0.94, h * 0.15);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    // Glowing chemical coma
    const cg = ctx.createRadialGradient(hx, hy, 1, hx, hy, w * 0.22);
    cg.addColorStop(0, '#ffffff');
    cg.addColorStop(0.35, comaCols[idx]);
    cg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(hx, hy, w * 0.22, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (b.bodyType === 'MinorAsteroid') {
    if (renderPlanetThumbnailGl(destCanvas, b, target.star)) return;
    const rand = seededThumbRand(b.seed);
    const rad = w * 0.27;
    const paletteRoll = Math.abs(Math.floor(b.seed * 37 + 11)) % 5;
    const isIcy = b.icePct > 0.2;
    const lightHex = isIcy
      ? paletteRoll % 2 === 0
        ? '#9ac6e4'
        : '#b87a68'
      : ['#c8a27c', '#625e5c', '#bcc4cf', '#b06652', '#d6d0c4'][paletteRoll];
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((rand() - 0.5) * 1.4);
    ctx.beginPath();
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      const rx = Math.cos(a) * rad * 1.32 * (0.85 + rand() * 0.22);
      const ry = Math.sin(a) * rad * 0.74 * (0.85 + rand() * 0.22);
      if (i === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    }
    ctx.closePath();
    const g = ctx.createRadialGradient(-rad * 0.4, -rad * 0.25, 2, rad * 0.2, rad * 0.2, rad * 1.45);
    g.addColorStop(0, lightHex);
    g.addColorStop(1, '#18181c');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
    return;
  }

  if (renderPlanetThumbnailGl(destCanvas, b, target.star)) return;
  drawPlanetThumbnail2d(
    ctx,
    w,
    h,
    b.bodyType,
    b.seed,
    b.waterPct,
    b.icePct,
    b.atmoDensity,
    b.atmoColorRgb,
    b.cloudPct,
    b.hasRings,
    b.ringColorRgb,
  );
}

/**
 * Exports a 2048x1024 equirectangular PNG texture of any procedural planet using the exact same shader.
 */
export function exportPlanetTexturePng(
  body: SystemBodyView | MoonView,
  star: StarView,
): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 1024;
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true });
  if (!gl) return false;
  const prog = compileProgram(gl, FULLSCREEN_VS, EQUIRECT_FS);
  if (!prog) return false;
  const vao = gl.createVertexArray();
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.useProgram(prog);
  gl.bindVertexArray(vao);

  const loc = (name: string) => gl.getUniformLocation(prog, name);
  const ls = 'liveState' in body ? body.liveState : null;
  gl.uniform1i(loc('uBodyType'), bodyTypeToInt(body.bodyType));
  gl.uniform1f(loc('uSeed'), body.seed % 100000);
  gl.uniform1f(loc('uTempK'), body.tempK);
  gl.uniform1f(loc('uWaterPct'), body.waterPct);
  gl.uniform1f(loc('uIcePct'), body.icePct);
  gl.uniform1f(loc('uAtmoDensity'), body.atmoDensity);
  gl.uniform3f(loc('uAtmoColor'), body.atmoColorRgb[0], body.atmoColorRgb[1], body.atmoColorRgb[2]);
  gl.uniform1f(loc('uCloudPct'), body.cloudPct);
  gl.uniform1f(loc('uPopNorm'), ls ? ls.popNorm : 0);
  gl.uniform3f(
    loc('uMineralTint'),
    ls ? ls.mineralTint[0] : 0,
    ls ? ls.mineralTint[1] : 0,
    ls ? ls.mineralTint[2] : 0,
  );
  gl.uniform3f(loc('uStarColor'), star.colorRgb[0], star.colorRgb[1], star.colorRgb[2]);

  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.finish();

  const url = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  const safeName = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  a.href = url;
  a.download = `sistars-${safeName}-2048x1024.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  gl.deleteVertexArray(vao);
  gl.deleteProgram(prog);
  return true;
}

/**
 * Shared offscreen WebGL2 equirectangular baker for 3D Orrery planet textures.
 * Reuses a single WebGL2 context so we never hit browser context limits.
 */
let sharedEquirectCanvas: HTMLCanvasElement | null = null;
let sharedEquirectGl: WebGL2RenderingContext | null = null;
let sharedEquirectHandle: { prog: WebGLProgram; vs: WebGLShader; fs: WebGLShader; verified: boolean } | null = null;
let sharedEquirectProg: WebGLProgram | null = null;
let sharedEquirectVao: WebGLVertexArrayObject | null = null;

export function renderPlanetEquirectCanvas(
  body: SystemBodyView | MoonView,
  star: StarView,
  width = 512,
  height = 256,
): HTMLCanvasElement | null {
  if (!sharedEquirectCanvas) {
    sharedEquirectCanvas = document.createElement('canvas');
    sharedEquirectCanvas.width = width;
    sharedEquirectCanvas.height = height;
    sharedEquirectGl = sharedEquirectCanvas.getContext('webgl2', { preserveDrawingBuffer: true });
    if (sharedEquirectGl) {
      sharedEquirectHandle = startCompileProgramAsync(sharedEquirectGl, FULLSCREEN_VS, EQUIRECT_FS);
      sharedEquirectVao = sharedEquirectGl.createVertexArray();
    }
  }
  const gl = sharedEquirectGl;
  if (!sharedEquirectCanvas || !gl || !sharedEquirectVao) return null;
  if (!sharedEquirectProg && sharedEquirectHandle) {
    sharedEquirectProg = verifyAsyncProgram(gl, sharedEquirectHandle);
    if (!sharedEquirectProg) sharedEquirectHandle = null;
  }
  const prog = sharedEquirectProg;
  if (!prog) return null;

  if (sharedEquirectCanvas.width !== width || sharedEquirectCanvas.height !== height) {
    sharedEquirectCanvas.width = width;
    sharedEquirectCanvas.height = height;
  }

  gl.viewport(0, 0, width, height);
  gl.useProgram(prog);
  gl.bindVertexArray(sharedEquirectVao);

  const loc = (name: string) => gl.getUniformLocation(prog, name);
  const ls = 'liveState' in body ? body.liveState : null;
  gl.uniform1i(loc('uBodyType'), bodyTypeToInt(body.bodyType));
  gl.uniform1f(loc('uSeed'), body.seed % 100000);
  gl.uniform1f(loc('uTempK'), body.tempK);
  gl.uniform1f(loc('uWaterPct'), body.waterPct);
  gl.uniform1f(loc('uIcePct'), body.icePct);
  gl.uniform1f(loc('uAtmoDensity'), body.atmoDensity);
  gl.uniform3f(loc('uAtmoColor'), body.atmoColorRgb[0], body.atmoColorRgb[1], body.atmoColorRgb[2]);
  gl.uniform1f(loc('uCloudPct'), body.cloudPct);
  gl.uniform1f(loc('uPopNorm'), ls ? ls.popNorm : 0);
  gl.uniform3f(
    loc('uMineralTint'),
    ls ? ls.mineralTint[0] : 0,
    ls ? ls.mineralTint[1] : 0,
    ls ? ls.mineralTint[2] : 0,
  );
  gl.uniform3f(loc('uStarColor'), star.colorRgb[0], star.colorRgb[1], star.colorRgb[2]);

  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.flush();

  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(sharedEquirectCanvas, 0, 0);
  return out;
}
