import type { BodyType, MoonView, StarKind, StarView, SystemBodyView } from './types';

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

const SPHERE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform vec2 uRes;
uniform float uTime;
uniform int uIsStar;
uniform int uStarKind; // 0=MainSeq, 1=BrownDwarf, 2=WhiteDwarf, 3=Pulsar, 4=BlackHole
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
uniform int uHasStar2;
uniform vec3 uStar2Color;
uniform int uHasRings;
uniform float uRingInner;
uniform float uRingOuter;
uniform vec3 uRingColor;
uniform int uMoonCount;
uniform vec4 uMoonOrbit[4]; // (orbitRad, phase, speed, moonRadius)
uniform vec3 uMoonColor[4];
uniform int uHasStargate;
uniform int uHasJammer;
uniform int uHasStarbase;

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
  vec2 p = (vUv * 2.0 - 1.0) * vec2(uRes.x / max(1.0, uRes.y), 1.0);
  vec3 seedOff = vec3(
    fract(uSeed * 0.00137) * 41.0,
    fract(uSeed * 0.00319) * 37.0,
    fract(uSeed * 0.00731) * 29.0
  );

  // Subtle dark space backdrop with faint starlight vignette
  vec3 bg = vec3(0.022, 0.032, 0.058);

  if (uIsStar == 1) {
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

    if (uStarKind == 4) {
      // Black Hole: pitch-black event horizon, blazing photon ring & gravitationally lensed accretion disk
      float rs = 0.34;
      vec3 col = bg;

      // Tilted horizontal accretion disk (swirling relativistic plasma)
      vec2 dp = vec2(p.x * 0.72, p.y * 3.8 + p.x * 0.32);
      float dr = length(dp);
      float dang = atan(dp.y, dp.x);
      float diskMask = smoothstep(0.28, 0.38, dr) * (1.0 - smoothstep(0.68, 1.05, dr));
      float swirl = fbm(vec3(cos(dang - uTime * 0.85) * dr * 5.0, sin(dang - uTime * 0.85) * dr * 5.0, uSeed * 0.01)) * 0.5 + 0.5;
      // Relativistic Doppler beaming (left side brighter)
      float doppler = 0.72 + 0.45 * smoothstep(0.5, -0.5, p.x);
      vec3 diskCol = mix(vec3(0.95, 0.36, 0.08), vec3(1.0, 0.88, 0.58), smoothstep(0.25, 0.85, swirl)) * doppler;

      // Gravitationally lensed upper & lower Einstein arches over the shadow
      float lensR = abs(r - (rs * 1.18 + 0.06 * abs(p.y)));
      float lensArch = exp(-lensR * 22.0) * smoothstep(0.08, 0.38, abs(p.y)) * (0.55 + 0.45 * swirl);
      col += diskCol * lensArch * 0.88;

      // Background disk half (behind shadow)
      if (p.y > -0.02) {
        col += diskCol * diskMask * (0.45 + 0.65 * swirl);
      }

      // Razor-sharp photon ring around event horizon
      float photonRing = exp(-abs(r - rs * 1.04) * 58.0) * 1.65;
      float outerHalo = exp(-max(0.0, r - rs) * 7.5) * 0.42;
      col += vec3(1.0, 0.86, 0.56) * photonRing + vec3(1.0, 0.54, 0.18) * outerHalo;

      // Pure black event horizon core
      float horizon = smoothstep(rs + 0.014, rs - 0.012, r);
      col = mix(col, vec3(0.0), horizon);

      // Foreground disk half crossing in front of the black hole shadow
      if (p.y <= 0.06) {
        float frontFade = smoothstep(0.06, -0.03, p.y);
        col += diskCol * diskMask * (0.65 + 0.75 * swirl) * frontFade;
      }

      outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }

    if (uStarKind == 3) {
      // Pulsar / Neutron Star: compact blazing core + dual sweeping relativistic jet cones
      float rad = 0.22;
      vec3 col = bg;
      float spin = uTime * 3.8;
      float sweep = sin(spin) * 0.28;
      vec2 jetAxis = normalize(vec2(0.46 + sweep, 0.88));
      vec2 jetPerp = vec2(-jetAxis.y, jetAxis.x);
      float along = dot(p, jetAxis);
      float across = abs(dot(p, jetPerp));
      float distA = abs(along);
      float coneW = 0.035 + distA * 0.22;
      float beamNoise = 0.78 + 0.22 * snoise(vec3(along * 8.0 - sign(along) * uTime * 6.0, across * 16.0, uSeed * 0.01));
      float jet = exp(-(across * across) / (coneW * coneW)) * exp(-distA * 1.35) * smoothstep(0.10, 0.24, distA);
      float pulse = 0.75 + 0.25 * cos(spin);
      col += vec3(0.42, 0.84, 1.0) * jet * beamNoise * pulse * 1.35;

      // Subtle dipole magnetic field rings
      float magR = length(vec2(abs(dot(p, jetPerp)) - 0.34, along * 0.85));
      float magArc = exp(-abs(magR - 0.26) * 28.0) * 0.22 * smoothstep(0.16, 0.35, r);
      col += vec3(0.55, 0.78, 1.0) * magArc;

      // Intense corona + neutron core
      col += vec3(0.52, 0.86, 1.0) * exp(-max(0.0, r - rad) * 7.0) * 0.95;
      if (r <= rad) {
        vec2 sp = p / rad;
        float z = sqrt(max(0.0, 1.0 - dot(sp, sp)));
        vec3 core = mix(vec3(0.58, 0.88, 1.0), vec3(1.0, 1.0, 1.0), pow(z, 0.55));
        col = core * (0.7 + 0.5 * z);
      }
      outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }

    if (uStarKind == 2) {
      // White Dwarf: compact dazzling blue-white sphere + sharp corona + subtle diffraction spikes
      float rad = 0.38;
      float corona = exp(-max(0.0, r - rad) * 7.8) * 1.05;
      float spikeX = exp(-abs(p.y) * 34.0) * exp(-abs(p.x) * 2.8) * 0.55;
      float spikeY = exp(-abs(p.x) * 34.0) * exp(-abs(p.y) * 2.8) * 0.55;
      vec3 col = bg + uStarColor * (corona + spikeX + spikeY);
      if (r <= rad) {
        vec2 sp = p / rad;
        float z = sqrt(max(0.0, 1.0 - dot(sp, sp)));
        vec3 n = vec3(sp.x, sp.y, z);
        float gran = fbm(n * 8.0 + seedOff + vec3(0.0, 0.0, uTime * 0.18)) * 0.5 + 0.5;
        vec3 surf = mix(vec3(0.76, 0.88, 1.0), vec3(1.0, 1.0, 1.0), smoothstep(0.15, 0.85, gran * 0.4 + z * 0.7));
        col = surf * (0.65 + 0.55 * pow(z, 0.35));
      }
      outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }

    if (uStarKind == 1) {
      // Brown Dwarf (L/T/Y): stormy dark cloud bands with crimson-magenta thermal glow in fissures
      float rad = 0.64;
      float dimGlow = exp(-max(0.0, r - rad) * 6.5) * 0.45;
      vec3 col = bg + vec3(0.88, 0.22, 0.34) * dimGlow;
      if (r <= rad) {
        vec2 sp = p / rad;
        float z = sqrt(max(0.0, 1.0 - dot(sp, sp)));
        vec3 n = vec3(sp.x, sp.y, z);
        float ang = uTime * 0.18;
        vec3 rn = vec3(n.x * cos(ang) - n.z * sin(ang), n.y, n.x * sin(ang) + n.z * cos(ang));
        float warp = fbm(rn * 2.8 + seedOff) * 0.45;
        float bands = sin(rn.y * 14.0 + warp * 5.0) * 0.5 + 0.5;
        float cracks = fbm(vec3(rn.x * 4.5, rn.y * 11.0 + warp * 3.0, rn.z * 4.5) + seedOff) * 0.5 + 0.5;
        vec3 darkCloud = mix(vec3(0.16, 0.06, 0.10), vec3(0.36, 0.14, 0.20), bands);
        float heat = smoothstep(0.56, 0.88, cracks);
        vec3 magmaGlow = mix(vec3(0.88, 0.18, 0.32), vec3(1.0, 0.58, 0.28), smoothstep(0.72, 0.96, cracks));
        float limb = pow(max(0.0, z), 0.55);
        col = mix(darkCloud * (0.45 + 0.7 * limb), magmaGlow, heat * 0.85);
        col += vec3(0.72, 0.18, 0.32) * pow(1.0 - z, 3.0) * 0.35;
      }
      outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }

    // Main Sequence Star (O/B/A/F/G/K/M):
    // Astrophysical procedural photosphere with differential rotation, domain-warped
    // convective granulation & magnetic filaments, umbra/penumbra starspots + bright faculae,
    // spiky chromospheric rim, radial coronal streamers, and arching magnetic prominence loops.
    float rad = 0.58;
    vec2 dir = p / max(r, 1e-4);
    float ang2d = atan(p.y, p.x);

    // Spectral temperature normalization: 0 = cool M-dwarf (~2600K), ~0.23 = G-type Sun (~5800K), 1 = hot O/B (~17000K+)
    float tNorm = clamp((uTempK - 2600.0) / 14500.0, 0.0, 1.0);
    float hotBias = smoothstep(0.32, 0.85, tNorm);

    // 4-stop blackbody / plasma ramp anchored to uStarColor
    vec3 umbraCol   = mix(vec3(0.09, 0.012, 0.004), uStarColor * vec3(0.08, 0.14, 0.28), hotBias);
    vec3 coolPlasma = mix(vec3(0.84, 0.13, 0.015),  uStarColor * vec3(0.38, 0.62, 1.15), hotBias);
    vec3 midPlasma  = mix(vec3(1.00, 0.50, 0.05),   mix(uStarColor, vec3(0.72, 0.86, 1.0), hotBias * 0.45), smoothstep(0.12, 0.72, tNorm));
    vec3 hotPlasma  = mix(vec3(1.00, 0.94, 0.58),   vec3(0.92, 0.97, 1.00), smoothstep(0.40, 0.90, tNorm));
    vec3 flareWhite = vec3(1.00, 0.99, 0.94);

    // Subtle background starfield around the star
    vec3 col = bg;
    vec2 bgCell = floor(p * 34.0);
    vec2 bgF = fract(p * 34.0) - 0.5;
    vec3 bgRnd = hash33(vec3(bgCell, uSeed * 0.017));
    if (bgRnd.z > 0.945) {
      float sd = length(bgF - (bgRnd.xy - 0.5) * 0.6);
      col += vec3(0.75, 0.84, 1.0) * smoothstep(0.11, 0.01, sd) * (0.22 + 0.40 * bgRnd.x);
    }

    // Multi-layer corona & radial magnetic streamers
    float dr = max(0.0, r - rad);
    float streamer1 = 0.68 + 0.32 * snoise(vec3(dir * 4.2 + seedOff.xy * 0.1, uTime * 0.14));
    float streamer2 = 0.76 + 0.24 * snoise(vec3(dir * 11.5 - seedOff.yz * 0.1, -uTime * 0.22));
    float innerChromo = exp(-dr * 16.0) * 1.15;
    float midCorona   = exp(-dr * 4.4) * 0.72 * streamer1 * streamer2;
    float outerVeil   = exp(-dr * 1.85) * 0.24 * streamer1;
    col += mix(coolPlasma, midPlasma, 0.55) * outerVeil
         + mix(midPlasma, hotPlasma, 0.35) * midCorona
         + mix(midPlasma, hotPlasma, 0.72) * innerChromo;

    // Arching magnetic solar prominences / coronal loops (4 deterministic braided plasma loops)
    float promActivity = mix(1.18, 0.68, hotBias);
    vec3 promCol = vec3(0.0);
    vec3 frontPromCol = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      vec3 prnd = hash33(vec3(uSeed * 0.013 + fi * 17.3, fi * 9.7, uSeed * 0.031));
      // Evenly distributed around the limb with seeded jitter & slow magnetic drift
      float baseAng = (fi * 1.5708) + (prnd.x - 0.5) * 1.15 + sin(uTime * 0.08 + fi * 2.1) * 0.06;
      float da = atan(sin(ang2d - baseAng), cos(ang2d - baseAng));
      float span = 0.22 + 0.20 * prnd.y;
      float u = da / span;
      if (abs(u) < 1.28) {
        float pulse = 0.78 + 0.22 * sin(uTime * (0.28 + 0.14 * prnd.z) + fi * 3.7);
        float archH = (0.095 + 0.145 * prnd.z) * promActivity * pulse;
        float archCurve = max(1e-4, 1.0 - u * u);
        float skew = 0.018 * u * archCurve * (prnd.x > 0.5 ? 1.0 : -1.0);
        float warpR = snoise(vec3(u * 3.2 + fi * 5.1, uTime * 0.26, uSeed * 0.02)) * 0.024 * archCurve;
        float loopR1 = rad - 0.018 + archH * pow(archCurve, 0.72) + warpR + skew;
        float loopR2 = loopR1 - (0.022 + 0.016 * prnd.y) * archCurve - warpR * 0.45;

        float d1 = abs(r - loopR1);
        float d2 = abs(r - loopR2);
        float wCore = 0.0085 + 0.007 * archCurve;
        float wHalo = 0.030 + 0.020 * archCurve;

        // Animated plasma flow streaming along the magnetic arch
        float flowDir = prnd.x > 0.5 ? 1.0 : -1.0;
        float flow = 0.52 + 0.48 * snoise(vec3(u * 4.8 - flowDir * uTime * (0.55 + 0.15 * fi), r * 9.0, fi * 6.3 + uSeed * 0.01));
        float footFade = smoothstep(1.22, 0.65, abs(u));
        float limbMask = smoothstep(rad - 0.055, rad + 0.015, r);

        float strand1 = exp(-pow(d1 / wCore, 2.0)) * 0.92 + exp(-pow(d1 / wHalo, 2.0)) * 0.34;
        float strand2 = exp(-pow(d2 / (wCore * 1.15), 2.0)) * 0.48 + exp(-pow(d2 / (wHalo * 0.85), 2.0)) * 0.18;
        float intensity = (strand1 + strand2) * flow * footFade * (0.72 + 0.42 * archCurve);

        vec3 loopTint = mix(coolPlasma, midPlasma, clamp(flow * 0.9, 0.0, 1.0));
        vec3 loopHot  = mix(midPlasma, hotPlasma, 0.65);
        vec3 contrib  = (loopTint * intensity * 0.95 + loopHot * exp(-pow(d1 / (wCore * 0.72), 2.0)) * flow * footFade * 0.65);

        promCol += contrib * limbMask;
        // Let 2 of the loops subtly arch slightly over the near limb edge for 3D depth
        if (i == 0 || i == 2) {
          float nearMask = smoothstep(rad - 0.04, rad - 0.005, r) * (1.0 - smoothstep(rad + 0.01, rad + 0.03, r));
          frontPromCol += contrib * nearMask * 0.45;
        }
      }
    }
    col += promCol;

    // Subtle chromospheric spicule edge perturbation
    float spicules = snoise(vec3(dir * 19.0 + seedOff.xy * 0.2, uTime * 0.55)) * 0.0055;
    float radEdge = rad + spicules;

    if (r <= radEdge) {
      vec2 sp = p / max(radEdge, 1e-4);
      float r2 = dot(sp, sp);
      float z = sqrt(max(0.0, 1.0 - r2));
      vec3 n = vec3(sp.x, sp.y, z);

      // Differential rotation (equator rotates faster than poles)
      float rotAng = uTime * (0.095 + 0.045 * (1.0 - n.y * n.y));
      float cr = cos(rotAng), sr = sin(rotAng);
      vec3 rn = vec3(n.x * cr - n.z * sr, n.y, n.x * sr + n.z * cr);

      // 2-stage domain-warped convection & magnetic plasma filaments
      vec3 flowCoord = rn * 2.5 + seedOff;
      vec3 q = vec3(
        snoise(flowCoord + vec3(0.0, 0.0, uTime * 0.075)),
        snoise(flowCoord + vec3(5.2, 1.3, -uTime * 0.065)),
        snoise(flowCoord + vec3(-3.7, 7.1, uTime * 0.055))
      );

      float macro = fbm(rn * 3.0 + q * 0.82 + seedOff + vec3(0.0, 0.0, uTime * 0.065)) * 0.5 + 0.5;
      float fine  = fbm(rn * 9.8 + q * 1.45 - seedOff * 0.6 + vec3(uTime * 0.07, -uTime * 0.05, uTime * 0.09)) * 0.5 + 0.5;
      float ridge = 1.0 - abs(snoise(rn * 7.5 + q * 1.70 + seedOff * 1.2 + vec3(0.0, 0.0, uTime * 0.11)));
      float filaments = pow(clamp(ridge, 0.0, 1.0), 2.8);

      // Starspots (cooler dark umbra + red/deep penumbra) & surrounding bright magnetic faculae
      float spotField = fbm(rn * 2.05 + q * 0.45 + seedOff * 1.7 + vec3(0.0, 0.0, uTime * 0.018));
      float spotActivity = mix(1.22, 0.48, hotBias);
      float penumbra = smoothstep(-0.08, -0.36, spotField) * spotActivity;
      float umbra    = smoothstep(-0.30, -0.54, spotField) * spotActivity;
      float faculae  = smoothstep(0.04, -0.10, spotField) * smoothstep(-0.30, -0.10, spotField) * (0.55 + 0.45 * filaments);

      // Combine plasma temperature index (0 = dark umbra, 1 = incandescent flare ridge)
      float heat = macro * 0.58 + fine * 0.30 + filaments * 0.34;
      heat = heat - penumbra * 0.42 - umbra * 0.46 + faculae * 0.38;
      heat = clamp(heat, 0.0, 1.35);

      // Map heat through the 4-stop plasma palette
      vec3 surf = mix(umbraCol, coolPlasma, smoothstep(0.04, 0.30, heat));
      surf = mix(surf, midPlasma, smoothstep(0.28, 0.62, heat));
      surf = mix(surf, hotPlasma, smoothstep(0.58, 0.94, heat));
      surf = mix(surf, flareWhite, smoothstep(0.92, 1.28, heat) * 0.85);

      // Physical limb darkening (center hotter/brighter, edge shifts deeper fiery orange-red)
      float limbDark = pow(max(1e-4, z), 0.42);
      vec3 limbTint = mix(coolPlasma * 1.15, vec3(1.0), 0.35 + 0.65 * limbDark);
      surf *= (0.46 + 0.66 * limbDark) * limbTint;

      // Glowing incandescent chromosphere rim right at the horizon
      float chromoRim = pow(max(1e-4, 1.0 - z), 3.6);
      surf += mix(midPlasma, hotPlasma, 0.45) * chromoRim * (0.55 + 0.45 * filaments);

      // Soft anti-aliased transition at the spicule limb edge into the bright inner corona
      float edgeAA = smoothstep(radEdge, radEdge - 0.010, r);
      col = mix(col, surf, edgeAA) + frontPromCol;
    }

    // Smooth HDR roll-off so hot plasma ridges bloom naturally into white-gold without flat clipping
    col = col / (1.0 + col * 0.24);
    outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  // Asteroid Belt (9) & Kuiper Belt (10): 3D perspective disk + resonant gaps + 3D-lit rocky/icy bodies + hero foreground asteroids
  if (uBodyType == 9 || uBodyType == 10) {
    bool isKuiper = uBodyType == 10;
    vec3 col = bg;

    // Subtle background starfield
    vec2 bgCell = floor(p * 42.0);
    vec2 bgF = fract(p * 42.0) - 0.5;
    vec3 bgRnd = hash33(vec3(bgCell, uSeed * 0.013));
    if (bgRnd.z > 0.94) {
      float sd = length(bgF - (bgRnd.xy - 0.5) * 0.6);
      col += vec3(0.75, 0.84, 1.0) * smoothstep(0.11, 0.01, sd) * (0.25 + 0.45 * bgRnd.x);
    }

    // True 3D camera ray looking down at an angled orbital belt plane (y = 0)
    vec3 ro = vec3(0.0, 1.52, 2.85);
    vec3 lookAt = vec3(0.0, -0.05, 0.0);
    vec3 fwd = normalize(lookAt - ro);
    vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(right, fwd);
    vec3 rd = normalize(fwd * 2.05 + right * p.x + up * p.y);

    float innerR = isKuiper ? 0.82 : 0.86;
    float outerR = isKuiper ? 1.88 : 1.78;

    // Intersect central ecliptic plane y = 0 for delicate zodiacal dust & distant belt bodies
    if (abs(rd.y) > 1e-4) {
      float tPlane = -ro.y / rd.y;
      if (tPlane > 0.2 && tPlane < 18.0) {
        vec3 hit = ro + rd * tPlane;
        float r = length(hit.xz);
        float ang = atan(hit.z, hit.x);
        float tNorm = (r - innerR) / max(0.01, outerR - innerR);

        // Soft inner/outer belt envelope + Kirkwood / Kuiper resonant gaps
        float env = smoothstep(0.0, 0.14, tNorm) * (1.0 - smoothstep(0.84, 1.0, tNorm));
        float gap1 = 1.0 - 0.62 * exp(-pow((tNorm - 0.38) / 0.045, 2.0));
        float gap2 = 1.0 - 0.48 * exp(-pow((tNorm - 0.68) / 0.038, 2.0));
        float band = env * gap1 * gap2;

        if (band > 0.002) {
          // Very delicate, wispy zodiacal dust (no muddy solid donut!)
          float dustN = fbm(vec3(cos(ang - uTime * 0.04) * r * 2.8, sin(ang - uTime * 0.04) * r * 2.8, uSeed * 0.01)) * 0.5 + 0.5;
          float ringlets = 0.72 + 0.28 * sin(tNorm * 34.0 + uSeed);
          vec3 dustCol = isKuiper ? vec3(0.32, 0.54, 0.78) : vec3(0.62, 0.52, 0.42);
          float depthAtten = clamp(3.4 / tPlane, 0.45, 1.25);
          col += dustCol * uStarColor * band * (0.045 + 0.095 * dustN * ringlets) * depthAtten;

          // Multi-layer 3D-lit irregular asteroid / KBO clumps in world disk space (true perspective!)
          for (int layer = 0; layer < 4; layer++) {
            float fl = float(layer);
            float yOff = (fl - 1.5) * (isKuiper ? 0.045 : 0.028);
            float tL = (yOff - ro.y) / rd.y;
            if (tL <= 0.2) continue;
            vec3 hL = ro + rd * tL;
            float rL = length(hL.xz);
            float tNL = (rL - innerR) / max(0.01, outerR - innerR);
            float envL = smoothstep(0.0, 0.12, tNL) * (1.0 - smoothstep(0.86, 1.0, tNL));
            if (envL < 0.01) continue;

            // Rigid-body rotation per layer (constant angular speed so the Cartesian rock grid never shears over time!)
            float speed = 0.095 - fl * 0.016;
            float rot = -uTime * speed + fl * 1.9;
            float cs = cos(rot), sn = sin(rot);
            vec2 rotXZ = vec2(hL.x * cs - hL.z * sn, hL.x * sn + hL.z * cs);

            // Cartesian world-space grid (no polar stretching!)
            float gridScale = 14.0 + fl * 7.5;
            vec2 cell = floor(rotXZ * gridScale);
            vec2 cf = fract(rotXZ * gridScale) - 0.5;
            vec3 rnd = hash33(vec3(cell, uSeed * 0.017 + fl * 19.3));

            if (rnd.z > 0.46 - fl * 0.04) {
              vec2 off = (rnd.xy - 0.5) * 0.58;
              vec2 dVec = cf - off;
              // Irregular craggy asteroid silhouette using angular modulation
              float rockAng = atan(dVec.y, dVec.x) + rnd.x * 6.28;
              float crag = 1.0 + 0.22 * sin(rockAng * 3.0 + rnd.y * 6.0) + 0.12 * cos(rockAng * 5.0 - rnd.x * 9.0);
              float rockRad = mix(0.075, 0.22, pow(rnd.z, 2.0)) * crag;
              float dist = length(dVec);

              if (dist < rockRad) {
                float edgeAA = smoothstep(rockRad, rockRad * 0.55, dist);
                // Shade rock from central star direction (inner face bright, outer face shadowed)
                vec2 toStar = normalize(-hL.xz);
                vec2 rockNormal2D = normalize(dVec + vec2(1e-4));
                float ndl = clamp(dot(rockNormal2D, toStar) * 0.65 + 0.45, 0.12, 1.0);
                // Asteroid belt: dark carbonaceous + warm silicate + occasional metallic glint
                // Kuiper belt: pale blue-white water/methane ice + reddish tholin bodies
                vec3 rockBase;
                if (isKuiper) {
                  rockBase = rnd.x > 0.78
                    ? mix(vec3(0.66, 0.48, 0.44), vec3(0.84, 0.68, 0.60), rnd.y)
                    : mix(vec3(0.56, 0.74, 0.90), vec3(0.92, 0.97, 1.0), rnd.y);
                } else {
                  rockBase = rnd.x > 0.80
                    ? vec3(0.76, 0.72, 0.66)
                    : mix(vec3(0.32, 0.29, 0.27), vec3(0.68, 0.56, 0.44), rnd.y);
                }
                vec3 rockLit = rockBase * uStarColor * (0.22 + 0.95 * ndl) * clamp(3.6 / tL, 0.55, 1.3);
                col = mix(col, rockLit, edgeAA * envL);
              }
            }
          }
        }
      }
    }

    // 5 Hero 3D ray-traced foreground asteroids / icy Kuiper dwarf planetoids along the near arc
    for (int hi = 0; hi < 5; hi++) {
      float fh = float(hi);
      vec3 hr = hash33(vec3(fh * 7.1, uSeed * 0.031, isKuiper ? 9.0 : 3.0));
      float hOrbR = mix(innerR + 0.14, outerR - 0.14, hr.x);
      // Concentrate hero rocks on the camera-facing arc so they showcase crisp 3D rock/ice detail
      float hAng = 1.05 + fh * 0.26 + (hr.y - 0.5) * 0.22 + uTime * (0.045 + fh * 0.008);
      vec3 hPos = vec3(cos(hAng) * hOrbR, (hr.z - 0.5) * 0.16, sin(hAng) * hOrbR);
      float hRad = mix(0.042, 0.088, pow(hr.z, 1.4));

      vec3 oc = ro - hPos;
      float b = dot(oc, rd);
      float c = dot(oc, oc) - hRad * hRad * 1.45;
      float disc = b * b - c;
      if (disc > 0.0) {
        float tHit = -b - sqrt(disc);
        if (tHit > 0.2) {
          vec3 pHit = ro + rd * tHit;
          vec3 loc = (pHit - hPos) / hRad;
          // Organic rocky displacement on normal + silhouette
          float spin = uTime * (0.35 + fh * 0.12) + fh * 2.1;
          float cs = cos(spin), sn = sin(spin);
          vec3 locR = vec3(loc.x * cs - loc.z * sn, loc.y, loc.x * sn + loc.z * cs);
          float lump = 0.86 + 0.18 * snoise(locR * 2.1 + vec3(fh * 5.3, uSeed * 0.01, 0.0));
          float rNorm = length(loc) / lump;
          if (rNorm < 1.0) {
            vec3 n = normalize(loc + 0.24 * vec3(
              snoise(locR * 4.5 + vec3(1.1, 0.0, 0.0)),
              snoise(locR * 4.5 + vec3(0.0, 2.3, 0.0)),
              snoise(locR * 4.5 + vec3(0.0, 0.0, 3.7))
            ));
            vec3 lDir = normalize(-hPos);
            float ndl = smoothstep(-0.15, 0.88, dot(n, lDir));
            float craters = fbm(locR * 5.8 + vec3(fh * 3.7, uSeed * 0.01, 1.2)) * 0.5 + 0.5;
            vec3 baseCol = isKuiper
              ? mix(vec3(0.45, 0.62, 0.78), vec3(0.88, 0.95, 1.0), craters)
              : mix(vec3(0.28, 0.25, 0.22), vec3(0.68, 0.58, 0.48), craters);
            float spec = isKuiper ? pow(max(0.0, dot(n, normalize(lDir - rd))), 18.0) * 0.35 : 0.0;
            vec3 litRock = baseCol * uStarColor * (0.07 + 0.98 * ndl) + uStarColor * spec;
            float aa = smoothstep(1.0, 0.84, rNorm);
            col = mix(col, litRock, aa);
          }
        }
      }
    }

    // Subtle central host star glow (gives spatial reference to the belt's center)
    vec3 starDir = normalize(-ro);
    float starDot = max(0.0, dot(rd, starDir));
    float starCore = pow(starDot, 900.0) * 1.15;
    float starHalo = pow(starDot, 36.0) * 0.22;
    col += uStarColor * (starCore + starHalo);

    outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  // Comet (11): 3D raymarched bilobed icy nucleus + sunlit outgassing jets + asymmetric coma + filamentary ion & curved dust tails
  if (uBodyType == 11) {
    vec3 col = bg;

    // Subtle background starfield
    vec2 bgCell = floor(p * 38.0);
    vec2 bgF = fract(p * 38.0) - 0.5;
    vec3 bgRnd = hash33(vec3(bgCell, uSeed * 0.019));
    if (bgRnd.z > 0.945) {
      float sd = length(bgF - (bgRnd.xy - 0.5) * 0.6);
      col += vec3(0.76, 0.86, 1.0) * smoothstep(0.10, 0.01, sd) * (0.22 + 0.42 * bgRnd.x);
    }

    vec2 headPos = vec2(-0.34, 0.14);
    vec2 q = p - headPos;

    // Anti-solar tail frame (star is upper-left, tails stream down-right)
    vec2 ionDir = normalize(vec2(0.89, -0.45));
    vec2 ionPerp = vec2(-ionDir.y, ionDir.x);
    float along = dot(q, ionDir);
    float across = dot(q, ionPerp);

    // 1. Curved warm-ivory dust tail (broad fan with delicate synchrone striae)
    if (along > -0.18) {
      float tAlong = max(0.0, along);
      float dustCurve = across - tAlong * tAlong * 0.26 - tAlong * 0.07;
      float dustWidth = 0.055 + tAlong * 0.26;
      float striae = 0.78 + 0.22 * sin((dustCurve / max(0.04, dustWidth)) * 9.0 + tAlong * 4.0);
      float dustNoise = 0.72 + 0.28 * fbm(vec3(along * 3.8 - uTime * 0.35, dustCurve * 7.5, uSeed * 0.01));
      float dustMask = exp(-(dustCurve * dustCurve) / (dustWidth * dustWidth))
                     * exp(-tAlong * 1.05)
                     * smoothstep(-0.08, 0.08, along);
      vec3 dustCol = mix(vec3(0.98, 0.94, 0.84), vec3(0.86, 0.74, 0.58), clamp(tAlong * 0.8, 0.0, 1.0));
      col += dustCol * uStarColor * dustMask * dustNoise * striae * 0.62;

      // 2. Straight electric-blue ion tail (sharp rayed plasma streamers + subtle kinks)
      float kink = 0.014 * sin(tAlong * 7.5 - uTime * 1.9 + uSeed);
      float ionAcross = across + kink;
      float ionWidth = 0.022 + tAlong * 0.085;
      float rays = 0.62 + 0.38 * pow(0.5 + 0.5 * sin(ionAcross / max(0.015, ionWidth) * 11.0 + sin(tAlong * 5.0 - uTime * 1.6)), 1.6);
      float ionFlow = 0.74 + 0.26 * snoise(vec3(along * 7.5 - uTime * 1.8, ionAcross * 18.0, uSeed * 0.01));
      float ionMask = exp(-(ionAcross * ionAcross) / (ionWidth * ionWidth))
                    * exp(-tAlong * 1.12)
                    * smoothstep(-0.03, 0.07, along);
      vec3 ionCol = mix(vec3(0.52, 0.88, 1.0), vec3(0.18, 0.52, 0.98), clamp(tAlong * 0.9, 0.0, 1.0));
      col += ionCol * ionMask * rays * ionFlow * 0.92;
    }

    // 3. Asymmetric parabolic coma (compressed on sunward side, sweeping anti-solar)
    float sunShift = along < 0.0 ? along * 1.85 : along * 0.75;
    float dComa = length(vec2(sunShift, across * 1.15));
    float outerComa = exp(-dComa * 4.4) * 0.52;
    float innerComa = exp(-length(q) * 11.5) * 0.75;
    col += mix(vec3(0.28, 0.74, 0.96), vec3(0.92, 0.98, 1.0), exp(-length(q) * 8.5)) * (outerComa + innerComa);

    // 4. Sunlit outgassing jets erupting from the sunward side of the nucleus
    float dHead = length(q);
    if (dHead > 0.06 && dHead < 0.34) {
      vec2 sunDir2D = -ionDir;
      float jetAng = atan(dot(q, ionPerp), dot(q, sunDir2D));
      float j1 = exp(-pow((jetAng - 0.18) / 0.24, 2.0));
      float j2 = exp(-pow((jetAng + 0.52) / 0.20, 2.0)) * 0.72;
      float j3 = exp(-pow((jetAng - 0.68) / 0.18, 2.0)) * 0.55;
      float jetPulse = 0.80 + 0.20 * snoise(vec3(dHead * 22.0 - uTime * 2.2, jetAng * 4.0, uSeed * 0.01));
      float jetFade = smoothstep(0.07, 0.12, dHead) * exp(-(dHead - 0.10) * 11.0);
      col += vec3(0.74, 0.94, 1.0) * (j1 + j2 + j3) * jetFade * jetPulse * 0.48;
    }

    // 5. True 3D raymarched bilobed icy-rocky nucleus (Comet 67P-style)
    if (dHead < 0.24) {
      vec3 cRo = vec3(0.0, 0.0, 1.2);
      vec3 cRd = normalize(vec3(q, -1.2));
      float rotY = uTime * 0.28 + fract(uSeed * 0.017) * 6.28;
      float rotX = 0.28;
      float cy = cos(rotY), sy = sin(rotY);
      float cx = cos(rotX), sx = sin(rotX);

      float t = 0.85;
      bool hitNuc = false;
      vec3 hitLoc = vec3(0.0);
      for (int stepIdx = 0; stepIdx < 16; stepIdx++) {
        vec3 wp = cRo + cRd * t;
        // Rotate into nucleus local space
        vec3 lp = vec3(wp.x, wp.y * cx - wp.z * sx, wp.y * sx + wp.z * cx);
        lp = vec3(lp.x * cy - lp.z * sy, lp.y, lp.x * sy + lp.z * cy);
        float d = cometNucleusSdf(lp, seedOff);
        if (d < 0.0025) {
          hitNuc = true;
          hitLoc = lp;
          break;
        }
        t += max(d * 0.92, 0.008);
        if (t > 1.65) break;
      }

      if (hitNuc) {
        vec3 nLoc = cometNucleusNormal(hitLoc, seedOff);
        // Rotate normal back to view space
        vec3 nW = vec3(nLoc.x * cy + nLoc.z * sy, nLoc.y, -nLoc.x * sy + nLoc.z * cy);
        nW = normalize(vec3(nW.x, nW.y * cx + nW.z * sx, -nW.y * sx + nW.z * cx));

        vec3 sunDir3D = normalize(vec3(-0.84, 0.42, 0.34));
        float ndl = smoothstep(-0.14, 0.85, dot(nW, sunDir3D));
        float detail = fbm(hitLoc * 24.0 + seedOff) * 0.5 + 0.5;
        float frostMask = smoothstep(0.58, 0.82, fbm(hitLoc * 14.0 - seedOff * 0.7) * 0.5 + 0.5);

        // Dark carbonaceous crust + bright sublimating water-ice frost patches
        vec3 crust = mix(vec3(0.09, 0.10, 0.13), vec3(0.26, 0.28, 0.32), detail);
        vec3 albedo = mix(crust, vec3(0.68, 0.84, 0.94), frostMask * 0.58);
        vec3 nucCol = albedo * uStarColor * (0.06 + 1.05 * ndl);

        // Subtle cyan coma rim scattering around silhouette
        float fresnel = pow(1.0 - max(0.0, dot(nW, -cRd)), 2.8);
        nucCol += vec3(0.45, 0.85, 1.0) * fresnel * (0.28 + 0.55 * ndl);

        col = nucCol;
      }
    }

    outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  // Minor Asteroid / Captured Irregular Moon / Centaur (12): true 3D raymarched potato/craggy space rock
  if (uBodyType == 12) {
    vec3 col = bg;
    // Subtle background starfield
    vec2 bgCell = floor(p * 38.0);
    vec2 bgF = fract(p * 38.0) - 0.5;
    vec3 bgRnd = hash33(vec3(bgCell, uSeed * 0.023));
    if (bgRnd.z > 0.94) {
      float sd = length(bgF - (bgRnd.xy - 0.5) * 0.6);
      col += vec3(0.78, 0.86, 1.0) * smoothstep(0.10, 0.01, sd) * (0.24 + 0.44 * bgRnd.x);
    }

    vec3 aRo = vec3(0.0, 0.0, 1.45);
    vec3 aRd = normalize(vec3(p * 0.85, -1.45));
    float rotY = uTime * 0.34 + fract(uSeed * 0.017) * 6.28;
    float rotX = 0.24 + sin(uTime * 0.16) * 0.12;
    float cy = cos(rotY), sy = sin(rotY);
    float cx = cos(rotX), sx = sin(rotX);

    if (length(p) < 0.78) {
      float t = 0.72;
      bool hitAst = false;
      vec3 hitLoc = vec3(0.0);
      for (int si = 0; si < 18; si++) {
        vec3 wp = aRo + aRd * t;
        vec3 lp = vec3(wp.x, wp.y * cx - wp.z * sx, wp.y * sx + wp.z * cx);
        lp = vec3(lp.x * cy - lp.z * sy, lp.y, lp.x * sy + lp.z * cy);
        // Scale up our smooth bilobed/craggy rock SDF to fill the preview frame nicely
        float d = cometNucleusSdf(lp * 0.34, seedOff) / 0.34;
        if (d < 0.0035) {
          hitAst = true;
          hitLoc = lp;
          break;
        }
        t += max(d * 0.90, 0.010);
        if (t > 2.2) break;
      }

      if (hitAst) {
        vec3 nLoc = cometNucleusNormal(hitLoc * 0.34, seedOff);
        vec3 nW = vec3(nLoc.x * cy + nLoc.z * sy, nLoc.y, -nLoc.x * sy + nLoc.z * cy);
        nW = normalize(vec3(nW.x, nW.y * cx + nW.z * sx, -nW.y * sx + nW.z * cx));

        vec3 sunDir = normalize(vec3(-0.78, 0.36, 0.50));
        float ndl = smoothstep(-0.14, 0.88, dot(nW, sunDir));
        float detail = fbm(hitLoc * 6.5 + seedOff) * 0.5 + 0.5;
        float craters = smoothstep(0.32, 0.72, fbm(hitLoc * 14.0 - seedOff * 0.4) * 0.5 + 0.5);

        bool isIcy = uIcePct > 0.2;
        vec3 baseCol = isIcy
          ? mix(vec3(0.34, 0.46, 0.58), vec3(0.84, 0.92, 0.98), detail * 0.65 + craters * 0.35)
          : mix(vec3(0.20, 0.19, 0.18), vec3(0.62, 0.54, 0.46), detail * 0.6 + craters * 0.4);
        vec3 halfV = normalize(sunDir - aRd);
        float spec = pow(max(0.0, dot(nW, halfV)), isIcy ? 22.0 : 12.0) * (isIcy ? 0.28 : 0.12) * ndl;
        col = baseCol * uStarColor * (0.055 + 1.12 * ndl) + uStarColor * spec;
      }
    }

    outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  // Camera & ray for planet + optional tilted rings + orbiting moons
  float planetRad = uHasRings == 1 ? 0.54 : (uMoonCount > 0 ? 0.62 : 0.74);
  vec3 ro = vec3(0.0, 0.0, 2.8);
  vec3 rd = normalize(vec3(p * 0.95, -2.2));
  vec3 lightDir = normalize(vec3(-0.76, 0.32, 0.56));

  // Ray-sphere intersection for planet
  float b = dot(ro, rd);
  float c = dot(ro, ro) - planetRad * planetRad;
  float disc = b * b - c;
  float tSphere = disc >= 0.0 ? (-b - sqrt(disc)) : 1e9;

  // Ray-sphere intersection for up to 4 orbiting moons (nearest hit tracked separately for behind/front)
  float tMoonBack = 1e9;
  vec3 moonBackCol = vec3(0.0);
  float moonBackAA = 0.0;
  float tMoonFront = 1e9;
  vec3 moonFrontCol = vec3(0.0);
  float moonFrontAA = 0.0;

  for (int m = 0; m < 4; m++) {
    if (m >= uMoonCount) break;
    vec4 mo = uMoonOrbit[m];
    float ang = mo.y + uTime * mo.z;
    float orbR = clamp(mo.x, 1.45, 2.55) * planetRad;
    float tilt = 0.24 + float(m) * 0.07;
    vec3 mCenter = vec3(
      cos(ang) * orbR,
      sin(ang) * orbR * sin(tilt),
      sin(ang) * orbR * cos(tilt)
    );
    float mRad = mo.w * planetRad;
    vec3 oc = ro - mCenter;
    float mb = dot(oc, rd);
    float mc = dot(oc, oc) - mRad * mRad;
    float mdisc = mb * mb - mc;
    if (mdisc >= 0.0) {
      float tm = -mb - sqrt(mdisc);
      if (tm > 0.0) {
        vec3 mHit = ro + rd * tm;
        vec3 mn = normalize(mHit - mCenter);
        float mNoise = fbm(mn * 5.2 + vec3(float(m) * 7.3, uSeed * 0.01, -3.1)) * 0.5 + 0.5;
        float mDiff = smoothstep(-0.1, 0.9, dot(mn, lightDir));
        // Planet eclipse shadow on moon
        float eb = dot(mHit, lightDir);
        float ec = dot(mHit, mHit) - planetRad * planetRad;
        float edisc = eb * eb - ec;
        float eclipse = (edisc > 0.0 && eb < 0.0) ? 0.14 : 1.0;
        vec3 mCol = uMoonColor[m] * (0.72 + 0.45 * mNoise) * uStarColor * (0.05 + mDiff * 0.98 * eclipse);
        float mAA = smoothstep(0.0, 0.18, sqrt(mdisc) / max(0.01, mRad));
        if (tm < tSphere) {
          if (tm < tMoonFront) {
            tMoonFront = tm;
            moonFrontCol = mCol;
            moonFrontAA = mAA;
          }
        } else {
          if (tm < tMoonBack) {
            tMoonBack = tm;
            moonBackCol = mCol;
            moonBackAA = mAA;
          }
        }
      }
    }
  }

  // Ray-ring plane intersection (tilted ring normal)
  vec3 ringN = normalize(vec3(0.18, 0.92, 0.34));
  float tRing = 1e9;
  float ringAlpha = 0.0;
  vec3 ringCol = vec3(0.0);
  if (uHasRings == 1) {
    float denom = dot(rd, ringN);
    if (abs(denom) > 1e-4) {
      float tr = -dot(ro, ringN) / denom;
      if (tr > 0.0) {
        vec3 hitR = ro + rd * tr;
        float rDist = length(hitR) / planetRad;
        if (rDist >= uRingInner && rDist <= uRingOuter) {
          tRing = tr;
          float bandPos = (rDist - uRingInner) / max(0.01, uRingOuter - uRingInner);
          vec2 rp = evalRingProfile(bandPos, uSeed);
          // Soft-penumbra planet shadow cast onto ring
          float lb = dot(hitR, lightDir);
          float lc = dot(hitR, hitR) - planetRad * planetRad;
          float ldisc = lb * lb - lc;
          float penumbra = (ldisc > 0.0 && lb < 0.0)
            ? mix(1.0, 0.10, smoothstep(0.0, 0.16, sqrt(ldisc) / planetRad))
            : 1.0;
          // Subtle icy backscatter shimmer on sunlit side
          float sunSide = clamp(dot(normalize(hitR), lightDir) * 0.35 + 0.85, 0.65, 1.15);
          vec3 radialTint = mix(uRingColor * vec3(0.84, 0.80, 0.78), uRingColor * vec3(1.06, 1.05, 1.08), smoothstep(0.18, 0.55, bandPos));
          ringAlpha = rp.x;
          ringCol = radialTint * uStarColor * rp.y * sunSide * penumbra;
        }
      }
    }
  }

  vec3 col = bg;

  // Moons behind planet
  if (tMoonBack < 1e8 && tMoonBack > tRing) {
    col = mix(col, moonBackCol, moonBackAA);
  }

  // Background ring half (behind planet)
  if (tRing < 1e8 && tRing > tSphere) {
    col = mix(col, ringCol, ringAlpha);
  }

  // Moons between background ring and planet
  if (tMoonBack < 1e8 && tMoonBack <= tRing) {
    col = mix(col, moonBackCol, moonBackAA);
  }

  // Planet sphere shading
  if (disc >= 0.0) {
    vec3 hitP = ro + rd * tSphere;
    vec3 nWorld = normalize(hitP);

    // Rotate surface around Y axis
    float rot = uTime * 0.22;
    float cs = cos(rot);
    float sn = sin(rot);
    vec3 nObj = vec3(nWorld.x * cs - nWorld.z * sn, nWorld.y, nWorld.x * sn + nWorld.z * cs);

    SurfaceSample s = evalPlanetSurface(
      nObj,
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
      uTime * 0.07
    );

    float ndl = dot(nWorld, lightDir);
    float diff = smoothstep(-0.12, 0.88, ndl);
    vec3 lightDir2 = normalize(vec3(0.76, -0.24, 0.44));
    float ndl2 = dot(nWorld, lightDir2);
    float diff2 = uHasStar2 == 1 ? smoothstep(-0.12, 0.88, ndl2) * 0.46 : 0.0;
    float totalIllum = clamp(diff + diff2, 0.0, 1.0);
    float nightMask = smoothstep(0.14, -0.18, ndl) * (1.0 - smoothstep(0.15, 0.65, diff2));

    // Accurate ring shadow cast onto planet (Cassini Division lets a sliver of starlight through!)
    float ringShadow = 1.0;
    if (uHasRings == 1) {
      float denom = dot(lightDir, ringN);
      if (abs(denom) > 1e-4) {
        float ts = -dot(hitP, ringN) / denom;
        if (ts > 0.0) {
          float rdSh = length(hitP + lightDir * ts) / planetRad;
          if (rdSh >= uRingInner && rdSh <= uRingOuter) {
            float shBand = (rdSh - uRingInner) / max(0.01, uRingOuter - uRingInner);
            vec2 shProf = evalRingProfile(shBand, uSeed);
            ringShadow = 1.0 - shProf.x * 0.72;
          }
        }
      }
    }

    vec3 halfV = normalize(lightDir - rd);
    float spec = pow(max(0.0, dot(nWorld, halfV)), 28.0) * s.spec * max(0.0, ndl);
    vec3 halfV2 = normalize(lightDir2 - rd);
    float spec2 = uHasStar2 == 1 ? pow(max(0.0, dot(nWorld, halfV2)), 24.0) * s.spec * max(0.0, ndl2) * 0.45 : 0.0;

    vec3 lightTint = uStarColor * (0.045 + diff * 0.96 * ringShadow)
                   + (uHasStar2 == 1 ? uStar2Color * diff2 : vec3(0.0));
    vec3 lit = s.albedo * lightTint + uStarColor * spec * ringShadow + uStar2Color * spec2;

    // Cloud layer + subtle shadow
    if (s.cloudMask > 0.01) {
      vec3 cloudCol = mix(vec3(0.92, 0.95, 1.0), uAtmoColor, 0.18) * lightTint;
      lit = mix(lit, cloudCol, s.cloudMask * 0.82);
    }

    // Emissive (lava everywhere, city lights strictly on night side)
    if (uTempK > 610.0) {
      lit += s.emissiveCol * s.emissive;
    } else if (s.emissive > 0.001) {
      lit += s.emissiveCol * s.emissive * nightMask * (1.0 - s.cloudMask * 0.6);
    }

    // Fresnel atmospheric rim lighting (dual-tinted in binary systems)
    float fresnel = pow(1.0 - max(0.0, dot(nWorld, -rd)), 3.2);
    vec3 rimLight = uStarColor * (0.24 + 0.76 * max(0.0, ndl + 0.25))
                  + (uHasStar2 == 1 ? uStar2Color * (0.14 + 0.48 * max(0.0, ndl2 + 0.2)) : vec3(0.0));
    lit += uAtmoColor * rimLight * fresnel * uAtmoDensity * (0.45 + 0.55 * totalIllum);

    // Smooth anti-aliased sphere limb
    float limbAA = smoothstep(0.0, 0.045, sqrt(max(0.0, disc)) / planetRad);
    col = mix(col, lit, limbAA);
  } else {
    // Subtle outer atmospheric halo around limb
    float distEdge = length(p) - planetRad * 1.02;
    if (distEdge > -0.05 && distEdge < 0.22) {
      float halo = exp(-max(0.0, distEdge) * 14.0) * uAtmoDensity * 0.34;
      col += uAtmoColor * uStarColor * halo;
    }
  }

  // Foreground ring half (in front of planet)
  if (tRing < tSphere && tRing < 1e8) {
    col = mix(col, ringCol, ringAlpha);
  }

  // Moons passing in front of planet & rings
  if (tMoonFront < 1e8) {
    col = mix(col, moonFrontCol, moonFrontAA);
  }

  // Live Orbital Infrastructure around anchored Primary World:
  // 1. Active ECM Jammer: subtle pulsing cyan-violet interference wave lattice around limb
  if (uHasJammer == 1) {
    float rDist = length(p);
    float shell = exp(-abs(rDist - planetRad * 1.15) * 26.0);
    float wave = 0.5 + 0.5 * sin(atan(p.y, p.x) * 18.0 - uTime * 3.5);
    float pulse = 0.55 + 0.45 * sin(uTime * 3.2);
    col += vec3(0.72, 0.44, 1.0) * shell * wave * pulse * 0.55;
  }

  // 2. Active Stargate: glowing cyan orbital portal ring gliding around the planet
  if (uHasStargate == 1) {
    float gAng = uTime * 0.55 + 0.8;
    float gR = planetRad * 1.32;
    vec3 gPos = vec3(cos(gAng) * gR, sin(gAng) * gR * 0.25, sin(gAng) * gR * 0.92);
    vec2 gScreen = gPos.xy * (2.2 / (2.8 - gPos.z)) / 0.95;
    float inFront = gPos.z >= 0.0 || disc < 0.0 ? 1.0 : 0.0;
    if (inFront > 0.5) {
      float gd = length(p - gScreen);
      float gRing = exp(-abs(gd - 0.055) * 95.0) * 1.35;
      float gCore = exp(-gd * 28.0) * 0.45;
      col += vec3(0.13, 0.88, 0.98) * (gRing + gCore);
    }
  }

  // 3. Orbital Starbase: crisp amber-white bastion beacon on close equatorial orbit
  if (uHasStarbase == 1) {
    float bAng = -uTime * 0.42 + 2.6;
    float bR = planetRad * 1.24;
    vec3 bPos = vec3(cos(bAng) * bR, sin(bAng) * bR * 0.18, sin(bAng) * bR * 0.94);
    vec2 bScreen = bPos.xy * (2.2 / (2.8 - bPos.z)) / 0.95;
    float inFront = bPos.z >= 0.0 || disc < 0.0 ? 1.0 : 0.0;
    if (inFront > 0.5) {
      vec2 bd = abs(p - bScreen);
      float diamond = bd.x + bd.y;
      float hub = smoothstep(0.036, 0.014, diamond);
      float glow = exp(-length(p - bScreen) * 32.0) * 0.55;
      col = mix(col, vec3(1.0, 0.92, 0.72), hub);
      col += vec3(0.38, 0.82, 1.0) * glow;
    }
  }

  // Gamma tone mapping
  col = pow(clamp(col, 0.0, 1.0), vec3(0.92));
  outColor = vec4(col, 1.0);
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

function starKindToInt(k: StarKind): number {
  switch (k) {
    case 'MainSequence':
      return 0;
    case 'BrownDwarf':
      return 1;
    case 'WhiteDwarf':
      return 2;
    case 'Pulsar':
      return 3;
    case 'BlackHole':
      return 4;
  }
}

export type ProceduralTarget =
  | { kind: 'star'; star: StarView }
  | { kind: 'body'; body: SystemBodyView; star: StarView; companionStar?: StarView | null }
  | { kind: 'moon'; moon: MoonView; star: StarView; companionStar?: StarView | null };

function moonBaseRgb(m: MoonView): [number, number, number] {
  if (m.bodyType === 'Volcanic') return [0.85, 0.44, 0.24];
  if (m.bodyType === 'Ice') return [0.76, 0.88, 0.98];
  if (m.bodyType === 'Desert') return [0.86, 0.68, 0.40];
  return [0.64, 0.64, 0.66];
}

/**
 * Lightweight WebGL2 procedural sphere/star canvas renderer.
 * Automatically stops its animation loop when hidden so idle GPU usage stays at 0%.
 */
export class ProceduralBodyRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private glInitAttempted = false;
  private readonly fixedSize: boolean;
  private target: ProceduralTarget | null = null;
  private rafId: number | null = null;
  private startMs = performance.now();
  private active = false;

  constructor(canvas: HTMLCanvasElement, fixedSize = false) {
    this.canvas = canvas;
    this.fixedSize = fixedSize;
  }

  private ensureGl(): boolean {
    if (this.glInitAttempted) return Boolean(this.gl && this.prog && this.vao);
    this.glInitAttempted = true;
    this.gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: this.fixedSize,
    });
    if (this.gl) {
      this.prog = compileProgram(this.gl, FULLSCREEN_VS, SPHERE_FS);
      this.vao = this.gl.createVertexArray();
    }
    return Boolean(this.gl && this.prog && this.vao);
  }

  public setTarget(target: ProceduralTarget | null, animate = true): void {
    this.target = target;
    if (!target) {
      this.stop();
      return;
    }
    this.active = animate;
    if (!animate) {
      this.renderOnce(0);
      return;
    }
    if (this.rafId === null) {
      this.startMs = performance.now();
      this.renderOnce(0);
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  public stop(): void {
    this.active = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (!this.active || !this.target) return;
    const elapsed = (now - this.startMs) * 0.001;
    this.renderOnce(elapsed);
    this.rafId = requestAnimationFrame(this.tick);
  };

  public renderOnce(timeSec: number): void {
    if (!this.target) return;
    let bufW: number;
    let bufH: number;
    if (this.fixedSize || this.canvas.clientWidth === 0 || this.canvas.clientHeight === 0) {
      bufW = Math.max(1, this.canvas.width || 128);
      bufH = Math.max(1, this.canvas.height || 128);
    } else {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      bufW = Math.round(this.canvas.clientWidth * dpr);
      bufH = Math.round(this.canvas.clientHeight * dpr);
      if (this.canvas.width !== bufW || this.canvas.height !== bufH) {
        this.canvas.width = bufW;
        this.canvas.height = bufH;
      }
    }

    if (!this.ensureGl() || !this.gl || !this.prog || !this.vao) return;
    const gl = this.gl;

    gl.viewport(0, 0, bufW, bufH);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);

    const loc = (name: string) => gl.getUniformLocation(this.prog!, name);
    gl.uniform2f(loc('uRes'), bufW, bufH);
    gl.uniform1f(loc('uTime'), timeSec);

    if (this.target.kind === 'star') {
      const st = this.target.star;
      gl.uniform1i(loc('uIsStar'), 1);
      gl.uniform1i(loc('uBodyType'), 0);
      gl.uniform1i(loc('uStarKind'), starKindToInt(st.starKind));
      gl.uniform1f(loc('uSeed'), st.seed % 100000);
      gl.uniform1f(loc('uTempK'), st.tempK);
      gl.uniform3f(loc('uStarColor'), st.colorRgb[0], st.colorRgb[1], st.colorRgb[2]);
      gl.uniform1i(loc('uHasStar2'), 0);
    } else if (this.target.kind === 'moon') {
      const m = this.target.moon;
      const st = this.target.star;
      const st2 = this.target.companionStar;
      gl.uniform1i(loc('uIsStar'), 0);
      gl.uniform1i(loc('uBodyType'), bodyTypeToInt(m.bodyType));
      gl.uniform1f(loc('uSeed'), m.seed % 100000);
      gl.uniform1f(loc('uTempK'), m.tempK);
      gl.uniform1f(loc('uWaterPct'), m.waterPct);
      gl.uniform1f(loc('uIcePct'), m.icePct);
      gl.uniform1f(loc('uAtmoDensity'), m.atmoDensity);
      gl.uniform3f(loc('uAtmoColor'), m.atmoColorRgb[0], m.atmoColorRgb[1], m.atmoColorRgb[2]);
      gl.uniform1f(loc('uCloudPct'), m.cloudPct);
      gl.uniform1f(loc('uPopNorm'), 0);
      gl.uniform3f(loc('uMineralTint'), 0, 0, 0);
      gl.uniform3f(loc('uStarColor'), st.colorRgb[0], st.colorRgb[1], st.colorRgb[2]);
      gl.uniform1i(loc('uHasStar2'), st2 ? 1 : 0);
      if (st2) {
        gl.uniform3f(loc('uStar2Color'), st2.colorRgb[0], st2.colorRgb[1], st2.colorRgb[2]);
      }
      gl.uniform1i(loc('uHasRings'), 0);
      gl.uniform1i(loc('uMoonCount'), 0);
      gl.uniform1i(loc('uHasStargate'), 0);
      gl.uniform1i(loc('uHasJammer'), 0);
      gl.uniform1i(loc('uHasStarbase'), 0);
    } else {
      const b = this.target.body;
      const st = this.target.star;
      const st2 = this.target.companionStar;
      const ls = b.liveState;
      gl.uniform1i(loc('uIsStar'), 0);
      gl.uniform1i(loc('uBodyType'), bodyTypeToInt(b.bodyType));
      gl.uniform1f(loc('uSeed'), b.seed % 100000);
      gl.uniform1f(loc('uTempK'), b.tempK);
      gl.uniform1f(loc('uWaterPct'), b.waterPct);
      gl.uniform1f(loc('uIcePct'), b.icePct);
      gl.uniform1f(loc('uAtmoDensity'), b.atmoDensity);
      gl.uniform3f(loc('uAtmoColor'), b.atmoColorRgb[0], b.atmoColorRgb[1], b.atmoColorRgb[2]);
      gl.uniform1f(loc('uCloudPct'), b.cloudPct);
      gl.uniform1f(loc('uPopNorm'), ls ? ls.popNorm : 0);
      gl.uniform3f(
        loc('uMineralTint'),
        ls ? ls.mineralTint[0] : 0,
        ls ? ls.mineralTint[1] : 0,
        ls ? ls.mineralTint[2] : 0,
      );
      gl.uniform3f(loc('uStarColor'), st.colorRgb[0], st.colorRgb[1], st.colorRgb[2]);
      gl.uniform1i(loc('uHasStar2'), st2 ? 1 : 0);
      if (st2) {
        gl.uniform3f(loc('uStar2Color'), st2.colorRgb[0], st2.colorRgb[1], st2.colorRgb[2]);
      }
      gl.uniform1i(loc('uHasRings'), b.hasRings ? 1 : 0);
      gl.uniform1f(loc('uRingInner'), b.ringInner);
      gl.uniform1f(loc('uRingOuter'), b.ringOuter);
      gl.uniform3f(loc('uRingColor'), b.ringColorRgb[0], b.ringColorRgb[1], b.ringColorRgb[2]);
      gl.uniform1i(loc('uHasStargate'), ls?.hasStargate ? 1 : 0);
      gl.uniform1i(loc('uHasJammer'), ls?.hasJammer ? 1 : 0);
      gl.uniform1i(loc('uHasStarbase'), ls?.hasStarbase ? 1 : 0);

      const moons = b.moons ?? [];
      const mCount = Math.min(4, moons.length);
      gl.uniform1i(loc('uMoonCount'), mCount);
      if (mCount > 0) {
        const orbArr = new Float32Array(16);
        const colArr = new Float32Array(12);
        for (let i = 0; i < mCount; i++) {
          const m = moons[i];
          const relRad = Math.max(0.08, Math.min(0.18, (m.radiusEarth / Math.max(0.5, b.radiusEarth)) * 0.45));
          orbArr[i * 4] = Math.min(2.45, 1.48 + i * 0.28);
          orbArr[i * 4 + 1] = m.orbitAngleRad;
          orbArr[i * 4 + 2] = m.orbitSpeed;
          orbArr[i * 4 + 3] = relRad;
          const rgb = moonBaseRgb(m);
          colArr[i * 3] = rgb[0];
          colArr[i * 3 + 1] = rgb[1];
          colArr[i * 3 + 2] = rgb[2];
        }
        gl.uniform4fv(loc('uMoonOrbit'), orbArr);
        gl.uniform3fv(loc('uMoonColor'), colArr);
      }
    }

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (this.fixedSize) {
      gl.flush();
    }
  }

  public capturePngBlob(): Promise<Blob | null> {
    this.renderOnce(performance.now() * 0.001);
    return new Promise((resolve) => {
      this.canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
  }
}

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
