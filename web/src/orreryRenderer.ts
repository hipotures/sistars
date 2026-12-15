import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { configureGltfLoaderRenderer, loadRacePbrShip } from './shipRenderer';
import type { ProceduralTarget } from './systemRenderer';
import {
  bakeWorldsmithEquirect,
  cancelWorldsmithBackgroundBakes,
  getCachedAtlasImage,
  getCachedWorldsmithEquirect,
  getWorldsmithSwatch,
  isWorldsmithBody,
  loadWorldsmithAtlasImage,
  WorldsmithPreviewHost,
} from './worldsmithBridge';
import type {
  BodyType,
  FleetClass,
  FleetView,
  MoonView,
  StarKind,
  StarSystemView,
  StarView,
  SystemBodyView,
} from './types';

export interface OrreryOrbitContext {
  fleets: FleetView[];
  empireColors: string[];
  starbaseTier?: number;
}

export type OrreryBodyTarget = 'star' | 'star2' | { bodyIdx: number; moonIdx: number | null };
export type OrreryFocusTarget = 'overview' | OrreryBodyTarget;
export type OrreryOrbitPathsMode = 'off' | 'major' | 'all';

export interface OrreryCallbacks {
  onInspectBody: (which: OrreryBodyTarget) => void;
  onInspectFleet?: (fleetId: number) => void;
  onFocusChange?: (label: string, target: OrreryFocusTarget) => void;
  onHoverChange?: (text: string | null) => void;
}

interface IntraMissionVisual {
  originPlanet: OrbitingPlanetEntry;
  targetPlanet: OrbitingPlanetEntry;
  line: THREE.Line;
  linePositions: Float32Array;
  shipGroup: THREE.Group;
  phaseOffset: number;
}

interface OrbitingPlanetEntry {
  bodyIndex: number;
  body: SystemBodyView;
  orbitRadius: number;
  eccentricity: number;
  inclination: number;
  ascendingNode: number;
  baseAngle: number;
  angularSpeed: number;
  visualRadius: number;
  pivot: THREE.Group;
  mesh: THREE.Mesh;
  hitMesh: THREE.Mesh;
  planetMat?: THREE.ShaderMaterial;
  ringMat?: THREE.ShaderMaterial;
  moons: {
    name: string;
    bodyType: BodyType;
    detailTier: number;
    visualRadius: number;
    pivot: THREE.Group;
    orbitLine: THREE.Object3D;
    orbitR: number;
    angle: number;
    speed: number;
    inclination: number;
    mesh: THREE.Mesh;
    mat?: THREE.ShaderMaterial;
  }[];
  orbitLine?: THREE.Object3D;
  cometTailGroup?: THREE.Group;
}

interface OrbitingBeltEntry {
  bodyIndex: number;
  body: SystemBodyView;
  group: THREE.Group;
  orbitRadius: number;
  halfWidth: number;
  speed: number;
  isKuiper: boolean;
  focusAngle: number;
}

interface OrbitingLoneAsteroidEntry {
  index: number;
  label: string;
  pivot: THREE.Group;
  mesh: THREE.Mesh;
  orbitRadius: number;
  eccentricity: number;
  inclination: number;
  ascendingNode: number;
  baseAngle: number;
  angularSpeed: number;
  tumbleX: number;
  tumbleY: number;
}

interface OrbitingShipEntry {
  fleet: FleetView;
  group: THREE.Group;
  orbitR: number;
  angle: number;
  speed: number;
  inclination: number;
  ascNode: number;
  hitMesh: THREE.Mesh;
}

const STAR_VERT = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vPos;
  varying vec3 vViewDir;
  void main() {
    vPos = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormal = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const STAR_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uSeed;
  uniform float uTempK;
  uniform float uStarKind; // 0=MainSeq, 1=BrownDwarf, 2=WhiteDwarf, 3=Pulsar
  varying vec3 vNormal;
  varying vec3 vPos;
  varying vec3 vViewDir;

  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash3(i + vec3(0,0,0)), hash3(i + vec3(1,0,0)), f.x),
          mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
          mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise3(p);
      p = p * 2.12 + vec3(3.1, -2.4, 1.7);
      a *= 0.5;
    }
    return v / 0.9375;
  }

  void main() {
    vec3 n = normalize(vPos);
    vec3 seedOff = vec3(
      fract(uSeed * 1.37) * 29.0,
      fract(uSeed * 3.19) * 23.0,
      fract(uSeed * 7.31) * 19.0
    );
    float ndv = clamp(dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0);

    // Brown Dwarf (L/T/Y): stormy dark cloud bands with crimson-amber thermal fissures
    if (uStarKind > 0.5 && uStarKind < 1.5) {
      float rotB = uTime * 0.14;
      vec3 rn = vec3(n.x * cos(rotB) - n.z * sin(rotB), n.y, n.x * sin(rotB) + n.z * cos(rotB));
      float warp = fbm(rn * 2.8 + seedOff) * 0.48;
      float bands = sin(rn.y * 14.0 + warp * 5.2) * 0.5 + 0.5;
      float cracks = fbm(vec3(rn.x * 4.5, rn.y * 11.0 + warp * 3.0, rn.z * 4.5) + seedOff);
      vec3 darkCloud = mix(vec3(0.14, 0.045, 0.08), vec3(0.36, 0.12, 0.18), bands);
      float heat = smoothstep(0.56, 0.86, cracks);
      vec3 magma = mix(vec3(0.90, 0.18, 0.28), vec3(1.0, 0.62, 0.26), smoothstep(0.70, 0.94, cracks));
      float limb = pow(max(1e-4, ndv), 0.55);
      vec3 col = mix(darkCloud * (0.45 + 0.72 * limb), magma, heat * 0.88);
      col += vec3(0.75, 0.18, 0.30) * pow(max(1e-4, 1.0 - ndv), 3.2) * 0.42;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }

    // White Dwarf: ultra-compact, dazzling white-blue degenerate star with 3D sapphire limb falloff & radiant bloom
    if (uStarKind > 1.5 && uStarKind < 2.5) {
      float shimmer1 = fbm(n * 5.0 + seedOff + vec3(0.0, uTime * 0.06, 0.0));
      float shimmer2 = fbm(n * 14.0 - seedOff * 0.7 + vec3(uTime * 0.09, 0.0, -uTime * 0.07));
      float surf = shimmer1 * 0.65 + shimmer2 * 0.35;
      float limb = pow(max(1e-4, ndv), 0.56);
      vec3 edgeBlue = vec3(0.42, 0.72, 1.00);
      vec3 midIce   = vec3(0.84, 0.94, 1.00);
      vec3 hotWhite = vec3(1.00, 1.00, 1.00);
      vec3 col = mix(edgeBlue, midIce, smoothstep(0.05, 0.65, limb));
      col = mix(col, hotWhite, smoothstep(0.45, 0.96, limb * 0.85 + surf * 0.25));
      col *= (0.76 + 0.38 * limb);
      // Soft incandescent atmospheric rim glow
      col += vec3(0.58, 0.84, 1.00) * pow(max(1e-4, 1.0 - ndv), 2.4) * 0.65;
      col = col / (1.0 + col * 0.18);
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }

    // Pulsar / Neutron Star: smooth iron-crust sphere with magnetospheric shimmer & blazing polar hot spots
    if (uStarKind > 2.5) {
      float magLines = 0.5 + 0.5 * sin(atan(n.z, n.x) * 10.0 + n.y * 6.0 + uTime * 2.2);
      float crust = fbm(n * 6.0 + seedOff + vec3(0.0, uTime * 0.15, 0.0));
      float polarSpot = smoothstep(0.82, 0.985, abs(n.y));
      vec3 baseCol = mix(vec3(0.38, 0.68, 0.98), vec3(0.84, 0.95, 1.0), 0.48 + 0.36 * crust + 0.16 * magLines);
      float limb = pow(max(1e-4, ndv), 0.42);
      vec3 col = baseCol * (0.58 + 0.52 * limb);
      col += vec3(0.88, 0.97, 1.0) * polarSpot * 1.15;
      col += vec3(0.32, 0.78, 1.0) * pow(max(1e-4, 1.0 - ndv), 2.8) * 0.75;
      col = col / (1.0 + col * 0.28);
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }

    // Subtle differential shear (equator gently outpaces poles; rigid-body rotation is driven by spinGroup so prominences co-rotate!)
    float rotAng = -uTime * 0.022 * (1.0 - n.y * n.y);
    float cr = cos(rotAng), sr = sin(rotAng);
    vec3 rn = vec3(n.x * cr - n.z * sr, n.y, n.x * sr + n.z * cr);

    // Real astrophysical spectral color separation across M -> K -> G -> F -> A -> B/O
    float kMix = smoothstep(3200.0, 4400.0, uTempK); // M -> K
    float gMix = smoothstep(4600.0, 5800.0, uTempK); // K -> G
    float fMix = smoothstep(5900.0, 7200.0, uTempK); // G -> F (cream-white)
    float aMix = smoothstep(7400.0, 10200.0, uTempK); // F -> A (cool white)
    float bMix = smoothstep(10500.0, 18000.0, uTempK); // A -> B/O (electric sapphire-cyan)

    // 5-stop spectral plasma palette
    vec3 umbraCol = vec3(0.14, 0.012, 0.004);
    umbraCol = mix(umbraCol, vec3(0.22, 0.032, 0.006), kMix);
    umbraCol = mix(umbraCol, vec3(0.32, 0.090, 0.015), gMix);
    umbraCol = mix(umbraCol, vec3(0.54, 0.34, 0.16), fMix);
    umbraCol = mix(umbraCol, vec3(0.36, 0.56, 0.84), aMix);
    umbraCol = mix(umbraCol, vec3(0.12, 0.30, 0.72), bMix);

    vec3 deepRed = vec3(0.68, 0.06, 0.008);
    deepRed = mix(deepRed, vec3(0.86, 0.20, 0.02), kMix);
    deepRed = mix(deepRed, vec3(0.92, 0.42, 0.07), gMix);
    deepRed = mix(deepRed, vec3(0.92, 0.74, 0.48), fMix);
    deepRed = mix(deepRed, vec3(0.64, 0.80, 0.98), aMix);
    deepRed = mix(deepRed, vec3(0.26, 0.54, 0.98), bMix);

    vec3 midOrange = vec3(0.95, 0.24, 0.03);
    midOrange = mix(midOrange, vec3(1.00, 0.50, 0.07), kMix);
    midOrange = mix(midOrange, vec3(1.00, 0.76, 0.22), gMix);
    midOrange = mix(midOrange, vec3(1.00, 0.92, 0.76), fMix);
    midOrange = mix(midOrange, vec3(0.86, 0.93, 1.00), aMix);
    midOrange = mix(midOrange, vec3(0.54, 0.78, 1.00), bMix);

    vec3 brightGold = vec3(1.00, 0.58, 0.18);
    brightGold = mix(brightGold, vec3(1.00, 0.82, 0.36), kMix);
    brightGold = mix(brightGold, vec3(1.00, 0.94, 0.64), gMix);
    brightGold = mix(brightGold, vec3(1.00, 0.98, 0.91), fMix);
    brightGold = mix(brightGold, vec3(0.95, 0.98, 1.00), aMix);
    brightGold = mix(brightGold, vec3(0.82, 0.93, 1.00), bMix);

    vec3 whiteCore = mix(vec3(1.00, 0.94, 0.78), vec3(0.98, 0.99, 1.00), max(gMix * 0.7, fMix));

    // Fine turbulent magnetic flow warp (crisp fibrous swirls, not giant smooth blobs)
    vec3 flowCoord = rn * 4.2 + seedOff;
    vec3 q = vec3(
      noise3(flowCoord + vec3(0.0, 0.0, uTime * 0.09)),
      noise3(flowCoord + vec3(5.2, 1.3, -uTime * 0.08)),
      noise3(flowCoord + vec3(-3.7, 7.1, uTime * 0.07))
    ) * 2.0 - 1.0;

    // Multi-scale photospheric structure:
    // 1) Broad active thermal regions
    float broad = fbm(rn * 2.8 + q * 0.55 + seedOff + vec3(0.0, 0.0, uTime * 0.045));
    // 2) Medium fibrous convective supergranulation
    float granules = fbm(rn * 11.5 + q * 1.35 - seedOff * 0.6 + vec3(uTime * 0.07, -uTime * 0.05, uTime * 0.08));
    // 3) High-frequency crisp boiling solar cells
    float microCells = fbm(rn * 28.0 + q * 2.1 + seedOff * 0.8 + vec3(0.0, uTime * 0.14, -uTime * 0.11));
    // 4) Fine ridged magnetic plasma filaments across the surface
    float ridge1 = 1.0 - abs(noise3(rn * 14.5 + q * 2.2 + seedOff * 1.2 + vec3(0.0, 0.0, uTime * 0.12)) * 2.0 - 1.0);
    float ridge2 = 1.0 - abs(noise3(rn * 32.0 + q * 2.8 - seedOff * 0.9 + vec3(uTime * 0.15, 0.0, 0.0)) * 2.0 - 1.0);
    float filaments = pow(clamp(ridge1, 0.0, 1.0), 3.0) * 0.65 + pow(clamp(ridge2, 0.0, 1.0), 3.4) * 0.35;

    // Convective starspot activity drops naturally for hot radiative-envelope stars (F/A/B/O)
    float activeBelt = smoothstep(0.46, 0.24, broad);
    float spotNoise = fbm(rn * 7.8 + q * 0.65 + seedOff * 2.1 + vec3(0.0, 0.0, uTime * 0.02));
    float spotActivity = mix(1.12, 0.10, smoothstep(4200.0, 8200.0, uTempK));
    float tinyUmbra = smoothstep(0.29, 0.16, spotNoise) * activeBelt * spotActivity;
    float faculae   = smoothstep(0.54, 0.42, broad) * smoothstep(0.28, 0.42, broad) * (0.45 + 0.55 * filaments) * (0.35 + 0.65 * spotActivity);

    // Luminous heat balance: hotter stars have smoother, brighter photospheres; cool M/K stars show stronger convective contrast
    float heat = mix(0.18, 0.34, fMix) + broad * 0.42 + granules * 0.28 + microCells * 0.20 + filaments * 0.26;
    heat = heat - activeBelt * (0.24 * (0.35 + 0.65 * spotActivity)) - tinyUmbra * 0.42 + faculae * 0.26;
    heat = clamp(heat, 0.0, 1.38);

    vec3 col = mix(umbraCol, deepRed, smoothstep(0.04, 0.26, heat));
    col = mix(col, midOrange, smoothstep(0.24, 0.54, heat));
    col = mix(col, brightGold, smoothstep(0.50, 0.82, heat));
    col = mix(col, whiteCore, smoothstep(0.80, 1.18, heat) * 0.92);

    // Physical limb darkening (blazing white-gold center -> rich fiery red-orange near the limb)
    float limbDark = pow(max(1e-4, ndv), 0.38);
    vec3 limbTint = mix(deepRed * 1.28, vec3(1.04, 1.02, 0.98), 0.28 + 0.72 * limbDark);
    col *= (0.58 + 0.58 * limbDark) * limbTint;

    // Fiery incandescent chromospheric rim right at the silhouette
    float chromoRim = pow(max(1e-4, 1.0 - ndv), 3.2);
    col += mix(midOrange, brightGold, 0.55) * chromoRim * (0.72 + 0.48 * filaments);

    // Smooth HDR roll-off
    col = col / (1.0 + col * 0.22);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

const PROMINENCE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;
  varying vec3 vWorldDir;
  void main() {
    vUv = uv;
    vLocalPos = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vWorldDir = normalize(mat3(modelMatrix) * position);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const PROMINENCE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uPhase;
  uniform float uSpeed;
  uniform float uOpacity;
  uniform vec3 uCoolColor;
  uniform vec3 uHotColor;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;
  varying vec3 vWorldDir;

  float hash3p(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise3p(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash3p(i + vec3(0,0,0)), hash3p(i + vec3(1,0,0)), f.x),
          mix(hash3p(i + vec3(0,1,0)), hash3p(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash3p(i + vec3(0,0,1)), hash3p(i + vec3(1,0,1)), f.x),
          mix(hash3p(i + vec3(0,1,1)), hash3p(i + vec3(1,1,1)), f.x), f.y), f.z);
  }

  void main() {
    // Optically thin limb visibility: bright ethereal plasma in profile at the limb,
    // softly translucent over the front face so it never looks like a neon wire/smile!
    float faceDot = abs(dot(normalize(vWorldDir), normalize(vViewDir)));
    float limbVis = mix(1.0, 0.14, pow(faceDot, 1.4));

    // Soft cylindrical plasma cross-section
    float radial = abs(dot(normalize(vNormalW), normalize(vViewDir)));
    float foot = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);

    // 3D turbulent plasma shredding along the magnetic arch (dissolves solid tube into wispy fire!)
    vec3 np = vLocalPos * 4.8 + vec3(uTime * 0.22, -uTime * 0.18, uPhase);
    float turb1 = noise3p(np);
    float turb2 = noise3p(np * 2.35 - vec3(0.0, uTime * 0.35, uPhase * 1.3));
    float flow  = sin(vUv.x * 14.0 - uTime * uSpeed + turb1 * 4.5 + uPhase) * 0.5 + 0.5;
    float wisp  = smoothstep(0.24, 0.86, turb1 * 0.55 + turb2 * 0.30 + flow * 0.30);

    float pulse = 0.80 + 0.20 * sin(uTime * 0.48 + uPhase);
    float core = pow(max(1e-4, radial), 2.0) * wisp;
    float haze = pow(max(1e-4, radial), 0.75) * (0.28 + 0.38 * turb1);

    vec3 col = mix(uCoolColor, uHotColor, clamp(core * 1.1, 0.0, 1.0));
    float alpha = clamp((core * 0.82 + haze * 0.35) * foot * pulse * limbVis * uOpacity, 0.0, 1.0);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col * (0.90 + 0.55 * core), alpha);
  }
`;

const CORONA_SHELL_FRAG = /* glsl */ `
  uniform vec3 uCoolColor;
  uniform vec3 uHotColor;
  uniform float uTime;
  uniform float uSeed;
  varying vec3 vNormal;
  varying vec3 vPos;
  varying vec3 vViewDir;

  float hash3c(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise3c(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash3c(i + vec3(0,0,0)), hash3c(i + vec3(1,0,0)), f.x),
          mix(hash3c(i + vec3(0,1,0)), hash3c(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash3c(i + vec3(0,0,1)), hash3c(i + vec3(1,0,1)), f.x),
          mix(hash3c(i + vec3(0,1,1)), hash3c(i + vec3(1,1,1)), f.x), f.y), f.z);
  }

  void main() {
    float ndv = clamp(dot(normalize(-vNormal), normalize(vViewDir)), 0.0, 1.0);
    vec3 dir = normalize(vPos);
    float s1 = noise3c(dir * 5.0 + vec3(uTime * 0.16, -uTime * 0.12, uSeed * 3.1));
    float s2 = noise3c(dir * 13.0 - vec3(uTime * 0.24, uTime * 0.19, uSeed * 7.7));
    float streamers = 0.52 + 0.48 * (s1 * 0.60 + s2 * 0.40);
    float innerGlow = pow(max(1e-4, ndv), 2.8) * streamers;
    float outerHaze = pow(max(1e-4, ndv), 5.2) * 0.65;
    vec3 col = mix(uCoolColor, uHotColor, pow(max(1e-4, ndv), 1.8));
    gl_FragColor = vec4(col * (innerGlow * 1.05 + outerHaze), clamp((innerGlow + outerHaze) * 0.85, 0.0, 1.0));
  }
`;

const PULSAR_JET_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vViewDir;

  void main() {
    // ConeGeometry UV: vUv.y = 1 at apex (magnetic pole), 0 at outer mouth
    float along = 1.0 - vUv.y;
    float radial = pow(max(1e-4, abs(dot(normalize(vNormalW), normalize(vViewDir)))), 1.65);
    float baseFade = smoothstep(0.0, 0.08, along);
    float tipFade = pow(max(1e-4, 1.0 - along), 1.55);
    float pulse1 = 0.72 + 0.28 * sin(along * 26.0 - uTime * 11.0);
    float pulse2 = 0.84 + 0.16 * sin(along * 52.0 - uTime * 18.0 + vUv.x * 6.2831);
    vec3 col = mix(vec3(0.94, 0.99, 1.0), vec3(0.28, 0.74, 1.0), smoothstep(0.04, 0.52, along));
    float alpha = clamp(radial * baseFade * tipFade * pulse1 * pulse2 * 0.82, 0.0, 1.0);
    gl_FragColor = vec4(col * (1.15 + 0.55 * (1.0 - along)), alpha);
  }
`;

const THRUSTER_PLUME_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uColor;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vViewDir;

  void main() {
    // ConeGeometry UV: vUv.y = 1 at tip (far exhaust), 0 at nozzle base
    // Wait: rotated +PI/2 around X puts apex at +Z or -Z; we place base at nozzle, tip trailing aft!
    float along = 1.0 - vUv.y; // 0 = tip, 1 = nozzle base
    float radial = pow(max(1e-4, abs(dot(normalize(vNormalW), normalize(vViewDir)))), 1.75);
    float axial = smoothstep(0.0, 0.25, along) * smoothstep(1.0, 0.82, along);
    float flicker = 0.84 + 0.16 * sin(uTime * 22.0 + along * 14.0);
    vec3 col = mix(uColor, vec3(0.95, 0.99, 1.0), pow(along, 1.8) * 0.78);
    float alpha = clamp(radial * axial * flicker * 0.88, 0.0, 1.0);
    gl_FragColor = vec4(col * (1.15 + 0.65 * along), alpha);
  }
`;

function buildHardSfShipMesh(
  type: FleetClass,
  empCol: THREE.Color,
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  trackMat: <T extends THREE.Material>(m: T) => T,
): { group: THREE.Group; nozzleZ: number; plumeScale: number } {
  const g = new THREE.Group();

  const hullMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262d38,
      metalness: 0.86,
      roughness: 0.36,
    }),
  );
  const armorMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x4c5666,
      metalness: 0.48,
      roughness: 0.58,
    }),
  );
  const goldMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc9922e,
      metalness: 0.94,
      roughness: 0.24,
    }),
  );
  const liveryMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: empCol.clone().multiplyScalar(0.85),
      emissive: empCol,
      emissiveIntensity: 0.35,
      metalness: 0.5,
      roughness: 0.35,
    }),
  );
  const glowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x7dd3fc,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.6,
      metalness: 0.1,
      roughness: 0.2,
    }),
  );

  const addBox = (w: number, h: number, l: number, x: number, y: number, z: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, h, l)), mat);
    m.position.set(x, y, z);
    g.add(m);
  };
  const addCyl = (
    r: number,
    len: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
    axis: 'x' | 'y' | 'z' = 'z',
  ) => {
    const geo = trackGeo(new THREE.CylinderGeometry(r, r, len, 12));
    if (axis === 'z') geo.rotateX(Math.PI * 0.5);
    else if (axis === 'x') geo.rotateZ(Math.PI * 0.5);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    g.add(m);
  };

  // All hulls aligned along +Z (nose) to -Z (engines)
  if (type === 'battleship') {
    // Heavy spinal truss & central armored citadel
    addBox(0.92, 0.82, 8.2, 0, 0, 0, hullMat);
    addBox(1.42, 1.12, 4.0, 0, 0.05, -0.4, armorMat);
    // Faction identification stripe along citadel flanks
    addBox(1.48, 0.18, 2.8, 0, 0.28, -0.2, liveryMat);
    // Spinal dual-barrel railgun assembly (front +Z)
    addBox(0.46, 0.34, 3.0, 0, 0.05, 4.2, armorMat);
    addCyl(0.08, 3.5, 0.14, 0.12, 4.5, hullMat, 'z');
    addCyl(0.08, 3.5, -0.14, 0.12, 4.5, hullMat, 'z');
    // Armored lateral gold-foil propellant tanks
    addCyl(0.32, 3.2, 0.92, -0.08, -0.5, goldMat, 'z');
    addCyl(0.32, 3.2, -0.92, -0.08, -0.5, goldMat, 'z');
    // Dorsal & ventral turret hardpoints
    addCyl(0.26, 0.22, 0, 0.66, 1.1, hullMat, 'y');
    addCyl(0.26, 0.22, 0, 0.66, -1.3, hullMat, 'y');
    addCyl(0.24, 0.20, 0, -0.60, 0.4, hullMat, 'y');
    // Heat dissipation radiator wings
    addBox(0.04, 2.7, 2.1, 0, 0, -2.5, goldMat);
    addBox(3.1, 0.04, 1.7, 0, 0, -2.7, hullMat);
    // Command bridge tower with emissive viewport strip
    addBox(0.54, 0.44, 0.85, 0, 0.80, -0.8, armorMat);
    addBox(0.46, 0.08, 0.12, 0, 0.90, -0.36, glowMat);
    // Quad heavy fusion drive cluster at stern (-Z)
    for (const dx of [-0.40, 0.40]) {
      for (const dy of [-0.30, 0.30]) {
        addCyl(0.24, 1.15, dx, dy, -4.2, hullMat, 'z');
        addCyl(0.19, 0.10, dx, dy, -4.80, glowMat, 'z');
      }
    }
    g.scale.setScalar(0.042);
    return { group: g, nozzleZ: -0.21, plumeScale: 1.05 };
  }

  if (type === 'cruiser') {
    // Sleek hard-SF needle fuselage
    addBox(0.46, 0.34, 4.2, 0, 0, 0.2, hullMat);
    addBox(0.28, 0.22, 1.9, 0, -0.02, 2.5, armorMat);
    addBox(0.32, 0.16, 1.2, 0, 0.22, 0.6, armorMat);
    addBox(0.24, 0.06, 0.28, 0, 0.26, 1.15, glowMat);
    addBox(0.50, 0.08, 1.6, 0, 0.06, 0.4, liveryMat);
    // Radiator / weapon pylons + gold thermal foil
    addBox(2.1, 0.05, 1.25, 0, 0, -0.55, hullMat);
    addBox(2.35, 0.025, 0.72, 0, 0, -0.70, goldMat);
    // Twin kinetic autocannon pods
    addCyl(0.05, 1.6, 0.92, -0.04, 0.45, armorMat, 'z');
    addCyl(0.05, 1.6, -0.92, -0.04, 0.45, armorMat, 'z');
    // Twin rear engine nacelles + ion nozzles
    addCyl(0.16, 1.1, 0.26, 0, -1.8, hullMat, 'z');
    addCyl(0.16, 1.1, -0.26, 0, -1.8, hullMat, 'z');
    addCyl(0.13, 0.09, 0.26, 0, -2.38, glowMat, 'z');
    addCyl(0.13, 0.09, -0.26, 0, -2.38, glowMat, 'z');
    g.scale.setScalar(0.056);
    return { group: g, nozzleZ: -0.14, plumeScale: 0.82 };
  }

  if (type === 'bomber') {
    // Compact twin-boom armored strike frame
    addBox(0.76, 0.34, 2.6, 0, 0.04, 0.1, armorMat);
    addBox(0.26, 0.26, 3.0, 0.52, -0.02, 0.2, hullMat);
    addBox(0.26, 0.26, 3.0, -0.52, -0.02, 0.2, hullMat);
    addBox(0.58, 0.07, 0.16, 0, 0.18, 1.15, glowMat);
    addBox(0.80, 0.08, 1.1, 0, 0.20, -0.1, liveryMat);
    // Ventral ordnance bay + gold heat shields
    addCyl(0.18, 1.4, 0, -0.22, 0.1, goldMat, 'z');
    addCyl(0.16, 0.8, 0.52, -0.02, -1.35, hullMat, 'z');
    addCyl(0.16, 0.8, -0.52, -0.02, -1.35, hullMat, 'z');
    addCyl(0.13, 0.08, 0.52, -0.02, -1.78, glowMat, 'z');
    addCyl(0.13, 0.08, -0.52, -0.02, -1.78, glowMat, 'z');
    g.scale.setScalar(0.062);
    return { group: g, nozzleZ: -0.12, plumeScale: 0.72 };
  }

  if (type === 'col') {
    // Colony Ark: long truss spine + centrifuge habitat ring + gold radiator panels
    addBox(0.36, 0.36, 5.4, 0, 0, 0, hullMat);
    addBox(0.52, 0.42, 1.1, 0, 0.06, 2.3, armorMat);
    addBox(0.40, 0.08, 0.14, 0, 0.18, 2.86, glowMat);
    const hab = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.95, 0.14, 10, 24)), armorMat);
    hab.position.z = 0.45;
    g.add(hab);
    const habStripe = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.95, 0.04, 8, 24)), liveryMat);
    habStripe.position.z = 0.56;
    g.add(habStripe);
    addBox(1.9, 0.06, 0.12, 0, 0, 0.45, hullMat);
    addBox(0.06, 1.9, 0.12, 0, 0, 0.45, hullMat);
    // Gold radiator fins at stern
    addBox(2.2, 0.03, 1.4, 0, 0, -1.5, goldMat);
    addCyl(0.24, 0.9, 0, 0, -2.6, hullMat, 'z');
    addCyl(0.20, 0.10, 0, 0, -3.08, glowMat, 'z');
    g.scale.setScalar(0.048);
    return { group: g, nozzleZ: -0.15, plumeScale: 0.78 };
  }

  // Freighter: industrial spine + modular cargo pods + gold fuel tanks
  addBox(0.34, 0.34, 4.8, 0, 0, 0, hullMat);
  addBox(0.54, 0.42, 0.95, 0, 0.08, 2.1, armorMat);
  addBox(0.42, 0.08, 0.12, 0, 0.20, 2.58, glowMat);
  for (const dz of [0.85, -0.35]) {
    addBox(0.46, 0.46, 0.92, 0.48, 0, dz, armorMat);
    addBox(0.46, 0.46, 0.92, -0.48, 0, dz, armorMat);
  }
  addBox(1.48, 0.08, 0.45, 0, 0.24, 0.85, liveryMat);
  addCyl(0.22, 1.3, 0.42, 0, -1.45, goldMat, 'z');
  addCyl(0.22, 1.3, -0.42, 0, -1.45, goldMat, 'z');
  addCyl(0.22, 0.8, 0, 0, -2.35, hullMat, 'z');
  addCyl(0.18, 0.09, 0, 0, -2.78, glowMat, 'z');
  g.scale.setScalar(0.048);
  return { group: g, nozzleZ: -0.14, plumeScale: 0.68 };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function starKindToFloat(k: StarKind): number {
  if (k === 'BrownDwarf') return 1.0;
  if (k === 'WhiteDwarf') return 2.0;
  if (k === 'Pulsar') return 3.0;
  return 0.0;
}

function starPlasmaColors(star: StarView): { cool: THREE.Color; hot: THREE.Color } {
  if (star.starKind === 'Pulsar' || star.starKind === 'WhiteDwarf') {
    return {
      cool: new THREE.Color(0.28, 0.72, 1.0),
      hot: new THREE.Color(0.92, 0.98, 1.0),
    };
  }
  const T = star.tempK;
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const lerp3 = (
    a: [number, number, number],
    b: [number, number, number],
    t: number,
  ): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

  let c: [number, number, number] = [0.78, 0.10, 0.015]; // M-dwarf deep red
  c = lerp3(c, [0.96, 0.34, 0.03], smooth(3200, 4400, T)); // K-dwarf orange
  c = lerp3(c, [1.00, 0.62, 0.12], smooth(4600, 5800, T)); // G-star golden
  c = lerp3(c, [0.96, 0.86, 0.64], smooth(5900, 7200, T)); // F-star warm white
  c = lerp3(c, [0.64, 0.82, 1.00], smooth(7400, 10200, T)); // A-star cool white
  c = lerp3(c, [0.28, 0.60, 1.00], smooth(10500, 18000, T)); // B/O-star sapphire

  let h: [number, number, number] = [1.00, 0.56, 0.16];
  h = lerp3(h, [1.00, 0.82, 0.36], smooth(3200, 4400, T));
  h = lerp3(h, [1.00, 0.94, 0.66], smooth(4600, 5800, T));
  h = lerp3(h, [1.00, 0.98, 0.92], smooth(5900, 7200, T));
  h = lerp3(h, [0.94, 0.98, 1.00], smooth(7400, 10200, T));
  h = lerp3(h, [0.84, 0.94, 1.00], smooth(10500, 18000, T));

  return { cool: new THREE.Color(c[0], c[1], c[2]), hot: new THREE.Color(h[0], h[1], h[2]) };
}

function attachStarCoronaAndProminences(
  group: THREE.Group,
  spinGroup: THREE.Group,
  star: StarView,
  radius: number,
  detailed: boolean,
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  trackMat: <T extends THREE.Material>(m: T) => T,
  animatedMats: THREE.ShaderMaterial[],
): void {
  if (star.starKind === 'BlackHole') return;
  const { cool, hot } = starPlasmaColors(star);

  // 1. 3D Volumetric Chromosphere / Magnetosphere Shell (BackSide sphere with animated radial streamers)
  const shellScale =
    star.starKind === 'BrownDwarf'
      ? 1.12
      : star.starKind === 'WhiteDwarf'
        ? 1.44
        : star.starKind === 'Pulsar'
          ? 1.34
          : 1.32;
  const shellGeo = trackGeo(new THREE.SphereGeometry(radius * shellScale, 32, 24));
  const shellMat = trackMat(
    new THREE.ShaderMaterial({
      vertexShader: STAR_VERT,
      fragmentShader: CORONA_SHELL_FRAG,
      uniforms: {
        uCoolColor: { value: cool },
        uHotColor: { value: hot },
        uTime: { value: 0 },
        uSeed: { value: (star.seed % 1000) * 0.01 },
      },
      transparent: true,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  animatedMats.push(shellMat);
  group.add(new THREE.Mesh(shellGeo, shellMat));

  // 2. True 3D Wispy Magnetic Solar Prominences & Sweeping Coronal Arches
  // Physically only Main Sequence stars with convective envelopes produce solar prominences (NOT Pulsars, White Dwarfs, or Brown Dwarfs!)
  if (star.starKind !== 'MainSequence') return;
  const rng = mulberry32((star.seed ^ 0x51a7c3) >>> 0);
  const loopCount = detailed ? 6 : 2;
  const tNorm = Math.max(0, Math.min(1, (star.tempK - 2600) / 14500));
  const activity = 1.10 - 0.30 * tNorm;

  for (let i = 0; i < loopCount; i++) {
    const lon = (i / loopCount) * Math.PI * 2 + (rng() - 0.5) * 0.8;
    const lat = (rng() - 0.5) * Math.PI * 0.72;
    const tilt = rng() * Math.PI * 2;
    // Wide, sweeping asymmetric arcs (not symmetric round teddy-bear ears!)
    const isSweeping = i % 3 === 0;
    const spanAngle = isSweeping ? 0.42 + rng() * 0.34 : 0.26 + rng() * 0.24;
    const archHeight = radius * (isSweeping ? 0.14 + rng() * 0.14 : 0.065 + rng() * 0.095) * activity;
    const tubeRad = radius * (isSweeping ? 0.032 + rng() * 0.024 : 0.022 + rng() * 0.018);

    const normal = new THREE.Vector3(
      Math.cos(lat) * Math.cos(lon),
      Math.sin(lat),
      Math.cos(lat) * Math.sin(lon),
    ).normalize();
    const upRef = Math.abs(normal.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const t1 = new THREE.Vector3().crossVectors(upRef, normal).normalize();
    const t2 = new THREE.Vector3().crossVectors(normal, t1).normalize();
    const dirA = t1.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(t2, Math.sin(tilt)).normalize();
    const dirB = t1.clone().multiplyScalar(-Math.sin(tilt)).addScaledVector(t2, Math.cos(tilt)).normalize();

    const skewSign = rng() > 0.5 ? 1 : -1;
    const asymShift = (rng() - 0.5) * 0.55; // Asymmetric peak so loops lean organically
    const lean = (rng() - 0.5) * 0.42 * archHeight;
    const strands = detailed && isSweeping ? 2 : 1;

    for (let s = 0; s < strands; s++) {
      const sScale = s === 0 ? 1.0 : 0.68;
      const pts: THREE.Vector3[] = [];
      const steps = 12;
      for (let k = 0; k <= steps; k++) {
        const u = (k / steps) * 2 - 1; // -1..1
        const ang = u * spanAngle * (s === 0 ? 1.0 : 0.90);
        // Asymmetric leaning magnetic arch with organic jitter
        const dome = Math.max(0, 1 - u * u);
        const asym = 1.0 + asymShift * u;
        const kink = (Math.sin(u * 6.5 + i * 2.1 + s * 1.7) * 0.12 + Math.cos(u * 11.0 - i) * 0.06) * dome;
        const h = Math.max(0, Math.pow(dome, 0.85) * asym + kink) * archHeight * sScale;
        const baseR = radius * 0.95 + h;
        const p = normal
          .clone()
          .multiplyScalar(Math.cos(ang))
          .addScaledVector(dirA, Math.sin(ang))
          .normalize()
          .multiplyScalar(baseR);
        p.addScaledVector(
          dirB,
          (lean + s * radius * 0.04 * skewSign) * dome + Math.sin(u * Math.PI * 1.4 + i) * radius * 0.04 * skewSign * dome,
        );
        pts.push(p);
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      const tubeGeo = trackGeo(new THREE.TubeGeometry(curve, detailed ? 24 : 14, tubeRad * (s === 0 ? 1.0 : 0.65), 7, false));
      const loopMat = trackMat(
        new THREE.ShaderMaterial({
          vertexShader: PROMINENCE_VERT,
          fragmentShader: PROMINENCE_FRAG,
          uniforms: {
            uTime: { value: 0 },
            uPhase: { value: rng() * Math.PI * 2 },
            uSpeed: { value: (1.2 + rng() * 1.2) * (rng() > 0.5 ? 1 : -1) },
            uOpacity: { value: s === 0 ? 0.58 : 0.34 },
            uCoolColor: { value: cool },
            uHotColor: { value: hot },
          },
          transparent: true,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      animatedMats.push(loopMat);
      spinGroup.add(new THREE.Mesh(tubeGeo, loopMat));
    }
  }
}

const BLACKHOLE_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vObjCenter;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vObjCenter = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// True 3D Schwarzschild Geodesic Raymarching Black Hole (Interstellar / Gargantua style):
// Real photon trajectory bending in curved spacetime from ANY 3D camera angle,
// inward-spiraling Keplerian accretion disk, relativistic Doppler beaming, and crisp photon ring.
const BLACKHOLE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uScale;
  varying vec3 vWorldPos;
  varying vec3 vObjCenter;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), f.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  float fbm2(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise2(p);
      p = p * 2.07 + vec2(7.3, -4.1);
      a *= 0.5;
    }
    return v / 0.9375;
  }

  void main() {
    const float R_BOUND = 7.2;
    const float R_INNER = 1.95;
    const float R_OUTER = 6.55;

    vec3 ro = (cameraPosition - vObjCenter) / max(uScale, 1e-4);
    vec3 rd = normalize(vWorldPos - cameraPosition);

    // Intersect outer bounding sphere to start raymarch right at its boundary
    float b = dot(ro, rd);
    float c = dot(ro, ro) - R_BOUND * R_BOUND;
    float disc = b * b - c;
    if (disc < 0.0) discard;
    float tStart = max(0.0, -b - sqrt(disc));

    // Slight tilt of the accretion plane (8 deg) for dramatic asymmetry
    const float ca = 0.9903;
    const float sa = 0.1392;
    vec3 pos = ro + rd * tStart;
    vec3 vel = rd;

    vec3 accumCol = vec3(0.0);
    float trans = 1.0;
    bool hitHorizon = false;
    float minR = 100.0;

    for (int i = 0; i < 68; i++) {
      float r2 = dot(pos, pos);
      float r = sqrt(r2);
      minR = min(minR, r);

      if (r < 1.02) {
        hitHorizon = true;
        break;
      }
      if (i > 4 && r > R_BOUND + 0.35) {
        break;
      }

      // Adaptive step size: fine near the photon sphere (r ~ 1.5), faster in outer space
      float dt = clamp(0.055 + (r - 1.0) * 0.075, 0.05, 0.28);
      vec3 prevPos = pos;

      // Exact Schwarzschild null geodesic acceleration: d2x/dL2 = -1.5 * Rs * h^2 * x / r^5
      vec3 L = cross(pos, vel);
      float h2 = dot(L, L);
      float invR5 = 1.0 / max(1e-4, r2 * r2 * r);
      vel = normalize(vel - 1.5 * h2 * pos * invR5 * dt);
      pos += vel * dt;

      // Tilted equatorial plane signed height
      float y0 = prevPos.y * ca - prevPos.z * sa;
      float y1 = pos.y * ca - pos.z * sa;

      if (y0 * y1 <= 0.0) {
        float frac = abs(y0) / max(1e-5, abs(y0 - y1));
        vec3 hit = mix(prevPos, pos, frac);
        // Project into tilted disk plane coordinates
        vec2 dp = vec2(hit.x, hit.z * ca + hit.y * sa);
        float hr = length(dp);

        if (hr > R_INNER && hr < R_OUTER) {
          float t = clamp((hr - R_INNER) / (R_OUTER - R_INNER), 0.0, 1.0);
          float ang = atan(dp.y, dp.x);

          // Keplerian differential rotation + INWARD logarithmic spiral flow (100% periodic, zero atan seam!)
          float omega = 1.9 / pow(hr, 1.15);
          float swirlAng1 = ang - uTime * omega + log(hr) * 4.8;
          float swirlAng2 = ang * 2.0 - uTime * omega * 1.45 + log(hr) * 7.2;
          // Radial coordinate shifts OUTWARD in lookup (+uTime) so features visibly spiral INWARD into the horizon!
          float radCoord = hr * 2.4 + uTime * 0.42;

          float n1 = fbm2(vec2(cos(swirlAng1) * 1.8 + radCoord * 0.35, sin(swirlAng1) * 1.8 + hr * 1.2));
          float n2 = fbm2(vec2(cos(swirlAng2) * 2.4 - hr * 1.4, sin(swirlAng2) * 2.4 + hr * 3.2 + uTime * 0.55));
          float rings = 0.62 + 0.38 * sin(hr * 9.5 + uTime * 1.6 + n1 * 4.2);
          float streaks = smoothstep(0.18, 0.88, n1 * 0.62 + n2 * 0.38) * rings;

          // Smooth inner ISCO edge and soft outer fade
          float radialEnv = smoothstep(R_INNER, R_INNER + 0.42, hr) * pow(max(1e-4, 1.0 - t), 1.45);
          float density = clamp(radialEnv * (0.42 + 0.85 * streaks), 0.0, 0.95);

          // Relativistic Doppler beaming (approaching side blazes brighter & whiter, receding side dims & reddens)
          vec3 orbDir = normalize(vec3(-dp.y, dp.x * sa, dp.x * ca));
          float doppler = dot(orbDir, -vel);
          float beam = pow(clamp(1.0 + 0.48 * doppler / sqrt(max(1.2, hr * 0.52)), 0.32, 2.2), 2.1);

          // Blackbody thermal gradient: blazing blue-white near ISCO -> golden-amber -> deep crimson outer edge
          float tempIdx = clamp((1.0 - t) * 0.85 + streaks * 0.32 + (beam - 1.0) * 0.25, 0.0, 1.35);
          vec3 dCol = mix(vec3(0.45, 0.06, 0.015), vec3(0.98, 0.38, 0.06), smoothstep(0.0, 0.38, tempIdx));
          dCol = mix(dCol, vec3(1.00, 0.80, 0.36), smoothstep(0.32, 0.74, tempIdx));
          dCol = mix(dCol, vec3(1.00, 0.97, 0.90), smoothstep(0.70, 1.15, tempIdx));

          accumCol += dCol * beam * density * (1.25 + 0.95 * (1.0 - t)) * trans;
          trans *= (1.0 - density * 0.62);
          if (trans < 0.02) break;
        }
      }
    }

    // Crisp Einstein photon ring glow right outside the black hole shadow boundary
    if (!hitHorizon) {
      float ringGlow = exp(-pow((minR - 1.48) / 0.14, 2.0)) * 0.85;
      accumCol += vec3(1.0, 0.86, 0.58) * ringGlow * trans;
    }

    // HDR filmic roll-off so approaching inner disk blooms into pure white-gold
    accumCol = accumCol / (1.0 + accumCol * 0.34);

    float luma = dot(accumCol, vec3(0.299, 0.587, 0.114));
    float alpha = hitHorizon ? 1.0 : clamp((1.0 - trans) + luma * 0.95, 0.0, 1.0);
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(clamp(accumCol, 0.0, 1.0), alpha);
  }
`;

const PLANET_3D_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec3 vViewDir;
  varying vec3 vLocalDir;
  varying vec3 vRotX;
  varying vec3 vRotY;
  varying vec3 vRotZ;
  void main() {
    vUv = uv;
    vLocalDir = normalize(position);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    mat3 m3 = mat3(modelMatrix);
    vRotX = normalize(m3[0]);
    vRotY = normalize(m3[1]);
    vRotZ = normalize(m3[2]);
    vNormalW = normalize(m3 * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const PLANET_3D_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uStarPos;
  uniform vec3 uStarColor;
  uniform vec3 uAtmoColor;
  uniform float uAtmoDensity;
  uniform float uPopNorm;
  uniform float uWaterPct;
  uniform float uCraterStrength;
  uniform float uSeed;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec3 vViewDir;
  varying vec3 vLocalDir;
  varying vec3 vRotX;
  varying vec3 vRotY;
  varying vec3 vRotZ;

  float hash2(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  vec3 hash33p(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
  }

  // Fast 3D Voronoi crater height profile for real terminator shadows on airless worlds (Ceres/Moon/Mercury)
  float planetCraterLayer(vec3 p, float density, float depth, float rimH) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    float h = 0.0;
    for (int z = -1; z <= 1; z++) {
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          vec3 nb = vec3(float(x), float(y), float(z));
          vec3 rnd = hash33p(i + nb);
          if (rnd.x > density) continue;
          vec3 center = nb + 0.16 + 0.68 * rnd;
          vec3 diff = center - f;
          float rad = 0.22 + 0.24 * rnd.y;
          float d2 = dot(diff, diff);
          float maxR = rad * 1.28;
          if (d2 >= maxR * maxR) continue;
          float t = sqrt(d2) / rad;
          float bowl = t < 0.80 ? -depth * (1.0 - (t / 0.80) * (t / 0.80)) : 0.0;
          float rim = rimH * exp(-pow((t - 0.90) / 0.16, 2.0));
          h += bowl + rim;
        }
      }
    }
    return h;
  }

  float planetCraterHeight(vec3 p) {
    float c1 = planetCraterLayer(p * 4.4, 0.62, 0.42, 0.14);
    float c2 = planetCraterLayer(p * 11.2 + vec3(5.3, -3.7, 8.1), 0.76, 0.22, 0.075);
    return c1 + c2;
  }

  void main() {
    vec3 Ngeom = normalize(vNormalW);
    vec3 N = Ngeom;
    vec3 V = normalize(vViewDir);
    vec3 L = normalize(uStarPos - vWorldPos);

    float craterAO = 1.0;
    if (uCraterStrength > 0.01) {
      vec3 seedOff = vec3(fract(uSeed * 0.0137) * 23.0, fract(uSeed * 0.0293) * 19.0, fract(uSeed * 0.0419) * 29.0);
      vec3 cp = vLocalDir + seedOff * 0.05;
      float h0 = planetCraterHeight(cp);
      float eps = 0.0085;
      vec3 gLocal = vec3(
        planetCraterHeight(cp + vec3(eps, 0.0, 0.0)) - h0,
        planetCraterHeight(cp + vec3(0.0, eps, 0.0)) - h0,
        planetCraterHeight(cp + vec3(0.0, 0.0, eps)) - h0
      ) / eps;
      vec3 gW = vRotX * gLocal.x + vRotY * gLocal.y + vRotZ * gLocal.z;
      gW -= Ngeom * dot(gW, Ngeom);
      N = normalize(Ngeom - gW * 0.095 * uCraterStrength);
      craterAO = clamp(1.0 + min(0.0, h0) * 0.55 * uCraterStrength, 0.52, 1.0);
    }

    vec3 albedo = texture2D(uMap, vUv).rgb * craterAO;
    float ndl = dot(N, L);
    float macroNdl = dot(Ngeom, L);
    float diff = smoothstep(-0.16, 0.88, ndl);
    if (uCraterStrength > 0.01) {
      // Crisp airless terminator with deep shadowed crater bowls on the dusk limb
      float airlessDiff = smoothstep(-0.06, 0.82, ndl) * smoothstep(-0.14, 0.14, macroNdl);
      diff = mix(diff, airlessDiff, uCraterStrength);
    }

    // Subtle ocean/ice specular glint (suppressed on dry cratered regolith)
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 28.0) * (0.06 + uWaterPct * 0.34) * (1.0 - uCraterStrength * 0.85) * smoothstep(0.0, 0.25, ndl);

    // Atmospheric Fresnel rim glow on sunlit limb
    float fresnel = pow(1.0 - max(dot(Ngeom, V), 0.0), 3.0);
    float sunRim = smoothstep(-0.28, 0.55, macroNdl);
    vec3 atmoGlow = uAtmoColor * fresnel * uAtmoDensity * (0.16 + 0.84 * sunRim);

    // Night-side organic colony city lights on inhabited worlds (3D spherical clusters, land-masked)
    float nightMask = smoothstep(0.08, -0.22, macroNdl);
    vec3 cityCol = vec3(0.0);
    if (uPopNorm > 0.01 && nightMask > 0.01) {
      // Mask out oceans (blue-dominant albedo on water worlds) and extreme polar ice caps
      float blueExcess = albedo.b - max(albedo.r, albedo.g) * 1.08;
      float oceanMask = smoothstep(0.01, 0.08, blueExcess) * smoothstep(0.04, 0.18, uWaterPct);
      float polarMask = 1.0 - smoothstep(0.76, 0.90, abs(vLocalDir.y));
      float landMask = clamp((1.0 - oceanMask) * polarMask, 0.0, 1.0);

      if (landMask > 0.02) {
        vec3 seedShift = vec3(fract(uSeed * 0.0173) * 17.0, fract(uSeed * 0.0317) * 13.0, fract(uSeed * 0.0471) * 19.0);
        vec3 sp = vLocalDir + seedShift * 0.04;

        // Tier 1: Macro metropolitan region envelope (smooth circular hubs)
        vec3 pM = sp * 11.5;
        vec3 iM = floor(pM);
        vec3 fM = fract(pM);
        float metroEnv = 0.0;
        for (int z = -1; z <= 1; z++) {
          for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
              vec3 nb = vec3(float(x), float(y), float(z));
              vec3 rnd = hash33p(iM + nb);
              if (rnd.x > 0.42 + uPopNorm * 0.28) continue;
              vec3 d = nb + 0.2 + 0.6 * rnd - fM;
              metroEnv = max(metroEnv, exp(-dot(d, d) * 6.5));
            }
          }
        }

        // Tier 2: Individual bright urban cores & glowing town clusters (smooth round points, zero squares)
        vec3 pC = sp * 46.0;
        vec3 iC = floor(pC);
        vec3 fC = fract(pC);
        float cityCores = 0.0;
        float cityHalo = 0.0;
        for (int z = -1; z <= 1; z++) {
          for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
              vec3 nb = vec3(float(x), float(y), float(z));
              vec3 rnd = hash33p(iC + nb + vec3(19.1, 7.3, 31.7));
              if (rnd.x > 0.35 + uPopNorm * 0.42) continue;
              vec3 d = nb + 0.18 + 0.64 * rnd - fC;
              float d2 = dot(d, d);
              cityCores += exp(-d2 * 34.0) * (0.55 + 0.45 * rnd.y);
              cityHalo += exp(-d2 * 9.5) * 0.28;
            }
          }
        }

        // Tier 3: Fine suburban / highway sparkle dots
        vec3 pS = sp * 115.0;
        vec3 iS = floor(pS);
        vec3 fS = fract(pS);
        vec3 rndS = hash33p(iS + vec3(41.2, 13.9, 5.7));
        vec3 dS = (0.22 + 0.56 * rndS) - fS;
        float fineDots = exp(-dot(dS, dS) * 28.0) * step(0.42 - uPopNorm * 0.20, rndS.z);

        float intensity = metroEnv * (cityCores * 0.92 + cityHalo * 0.42 + fineDots * 0.55);
        intensity *= landMask * nightMask * (0.45 + uPopNorm * 0.75);
        vec3 warmAmber = vec3(1.0, 0.72, 0.30);
        vec3 brightCore = vec3(1.0, 0.92, 0.70);
        cityCol = mix(warmAmber, brightCore, clamp(cityCores * 0.75, 0.0, 1.0)) * min(intensity, 1.35);
      }
    }

    vec3 ambient = mix(vec3(0.055, 0.068, 0.105), vec3(0.018, 0.020, 0.026), uCraterStrength);
    vec3 lit = albedo * (ambient + uStarColor * diff * 1.18)
             + uStarColor * spec
             + atmoGlow
             + cityCol;

    gl_FragColor = vec4(lit, 1.0);
  }
`;

const RING_3D_VERT = /* glsl */ `
  varying vec3 vLocal;
  varying vec3 vWorldPos;
  void main() {
    vLocal = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const RING_3D_FRAG = /* glsl */ `
  uniform float uInner;
  uniform float uOuter;
  uniform vec3 uColor;
  uniform vec3 uStarPos;
  uniform vec3 uPlanetPos;
  uniform float uPlanetRad;
  uniform float uSeed;
  varying vec3 vLocal;
  varying vec3 vWorldPos;

  void main() {
    float r = length(vLocal.xy);
    float t = clamp((r - uInner) / max(0.001, uOuter - uInner), 0.0, 1.0);
    float s = fract(uSeed * 0.0137) * 6.2831;
    float cassiniCenter = 0.58 + 0.06 * sin(s * 1.7);
    float enckeCenter = 0.84 + 0.03 * cos(s * 2.3);

    // Distinct C-ring (crepe), bright B-ring, Cassini Division, A-ring + Encke Gap, delicate outer F-ring
    float cRing = smoothstep(0.0, 0.07, t) * (1.0 - smoothstep(0.20, 0.27, t)) * 0.28;
    float bRing = smoothstep(0.20, 0.26, t) * (1.0 - smoothstep(cassiniCenter - 0.038, cassiniCenter - 0.012, t)) * 0.90;
    float aRing = smoothstep(cassiniCenter + 0.014, cassiniCenter + 0.042, t) * (1.0 - smoothstep(0.90, 0.935, t)) * 0.66;
    float fRing = exp(-pow((t - 0.965) / 0.010, 2.0)) * 0.40;
    float enckeGap = 1.0 - 0.84 * exp(-pow((t - enckeCenter) / 0.011, 2.0));

    float r1 = 0.78 + 0.22 * sin(t * 50.0 + s);
    float r2 = 0.86 + 0.14 * cos(t * 136.0 - s * 1.9);
    float r3 = 0.92 + 0.08 * sin(t * 290.0 + s * 3.1);
    float ringlets = r1 * r2 * r3;

    float alpha = clamp((cRing + bRing + aRing * enckeGap + fRing) * ringlets * 0.86, 0.0, 0.90);
    if (alpha < 0.015) discard;

    // Real 3D planet shadow cast onto the ring plane (with soft penumbra)
    vec3 toStar = normalize(uStarPos - vWorldPos);
    vec3 oc = vWorldPos - uPlanetPos;
    float b = dot(oc, toStar);
    float c = dot(oc, oc) - uPlanetRad * uPlanetRad;
    float disc = b * b - c;
    float shadow = (disc > 0.0 && b < 0.0)
      ? mix(1.0, 0.10, smoothstep(0.0, 0.18, sqrt(disc) / max(0.05, uPlanetRad)))
      : 1.0;

    float radialBright = mix(0.68, 1.14, clamp(bRing * 1.1 + aRing * 0.65, 0.0, 1.0)) * (0.88 + 0.18 * r2);
    vec3 radialTint = mix(uColor * vec3(0.84, 0.80, 0.78), uColor * vec3(1.06, 1.05, 1.08), smoothstep(0.18, 0.55, t));
    vec3 col = radialTint * radialBright * shadow;
    gl_FragColor = vec4(col, alpha);
  }
`;

const BELT_DUST_FRAG = /* glsl */ `
  uniform float uInner;
  uniform float uOuter;
  uniform vec3 uColor;
  uniform float uSeed;
  uniform float uOpacity;
  varying vec3 vLocal;

  void main() {
    float r = length(vLocal.xy);
    float t = clamp((r - uInner) / max(0.001, uOuter - uInner), 0.0, 1.0);
    float env = smoothstep(0.0, 0.20, t) * (1.0 - smoothstep(0.80, 1.0, t));
    float gap1 = 1.0 - 0.58 * exp(-pow((t - 0.38) / 0.05, 2.0));
    float gap2 = 1.0 - 0.45 * exp(-pow((t - 0.68) / 0.04, 2.0));
    float ang = atan(vLocal.y, vLocal.x);
    float wisp = 0.72 + 0.28 * sin(ang * 5.0 + t * 18.0 + uSeed) * cos(ang * 9.0 - t * 11.0);
    float a = env * gap1 * gap2 * wisp * uOpacity;
    if (a < 0.004) discard;
    gl_FragColor = vec4(uColor, a);
  }
`;

const STARGATE_PORTAL_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const STARGATE_PORTAL_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float ang = atan(p.y, p.x);
    float swirl = sin(ang * 4.0 - r * 10.0 + uTime * 3.8) * 0.5 + 0.5;
    float ripple = sin(r * 16.0 - uTime * 4.5) * 0.5 + 0.5;
    float rim = smoothstep(0.55, 0.98, r);
    vec3 col = mix(vec3(0.05, 0.45, 0.85), vec3(0.45, 0.95, 1.0), swirl * 0.5 + ripple * 0.3 + rim * 0.5);
    float a = (0.38 + 0.32 * swirl + 0.28 * rim) * (1.0 - smoothstep(0.92, 1.0, r));
    gl_FragColor = vec4(col * 1.35, a);
  }
`;

const ECM_DOME_VERT = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;
  void main() {
    vLocalPos = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ECM_DOME_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;
  void main() {
    float ndv = abs(dot(normalize(vNormalW), normalize(vViewDir)));
    float fresnel = pow(1.0 - ndv, 2.2);
    float scan = 0.5 + 0.5 * sin(vLocalPos.y * 18.0 - uTime * 3.2);
    float pulse = 0.65 + 0.35 * sin(uTime * 2.0);
    float a = clamp((fresnel * 0.55 + scan * 0.14) * pulse, 0.0, 0.65);
    vec3 col = mix(vec3(0.52, 0.30, 0.96), vec3(0.84, 0.62, 1.0), fresnel);
    gl_FragColor = vec4(col, a);
  }
`;

const COMET_TAIL_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const COMET_TAIL_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uSpeed;
  uniform float uIsIon;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vViewDir;

  void main() {
    // vUv.y = 0 at comet head, 1 at far tail tip
    float along = clamp(vUv.y, 0.0, 1.0);
    // Soft volumetric falloff at silhouette edges so no cone walls ever show
    float ndv = abs(dot(normalize(vNormalW), normalize(vViewDir)));
    float softEdge = pow(ndv, mix(1.65, 2.15, uIsIon));

    float fadeIn = smoothstep(0.0, 0.11, along);
    float fadeOut = pow(1.0 - along, mix(1.65, 1.95, uIsIon));

    // Fine plasma rays for ion tail vs sweeping striae for dust tail
    float ang = vUv.x * 6.2831853;
    float w1 = sin(ang * mix(4.0, 7.0, uIsIon) + along * 8.0 - uTime * uSpeed) * 0.5 + 0.5;
    float w2 = sin(ang * mix(9.0, 15.0, uIsIon) - along * 14.0 - uTime * uSpeed * 1.4) * 0.5 + 0.5;
    float w3 = sin(ang * 3.0 + along * 4.5 - uTime * uSpeed * 0.65) * 0.5 + 0.5;
    float rays = pow(w1 * 0.45 + w2 * 0.35 + w3 * 0.20, mix(1.0, 1.45, uIsIon));
    float wisps = mix(0.48, 0.28, uIsIon) + mix(0.52, 0.72, uIsIon) * rays;

    float alpha = softEdge * fadeIn * fadeOut * wisps * uOpacity;
    if (alpha < 0.004) discard;

    vec3 col = mix(uColor * 1.45, uColor * 0.65, along);
    gl_FragColor = vec4(col, alpha);
  }
`;

function createSmoothDisplacedSphere(
  radius: number,
  widthSegs: number,
  heightSegs: number,
  scaleX: number,
  scaleY: number,
  scaleZ: number,
  dispFn: (nx: number, ny: number, nz: number) => number,
): THREE.SphereGeometry {
  const geo = new THREE.SphereGeometry(radius, widthSegs, heightSegs);
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;

  const evalPos = (nx: number, ny: number, nz: number): [number, number, number] => {
    const r = radius * dispFn(nx, ny, nz);
    return [nx * r * scaleX, ny * r * scaleY, nz * r * scaleZ];
  };

  const eps = 0.015;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.max(1e-5, Math.hypot(vx, vy, vz));
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    const [px, py, pz] = evalPos(nx, ny, nz);
    pos.setXYZ(i, px, py, pz);

    // Build orthonormal tangent basis on unit sphere for exact seamless analytical normal
    let tx: number, ty: number, tz: number;
    if (Math.abs(ny) < 0.95) {
      const tl = Math.hypot(nz, nx);
      tx = -nz / tl;
      ty = 0;
      tz = nx / tl;
    } else {
      tx = 1;
      ty = 0;
      tz = 0;
    }
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;

    const d1x = nx + tx * eps;
    const d1y = ny + ty * eps;
    const d1z = nz + tz * eps;
    const l1 = Math.hypot(d1x, d1y, d1z);
    const [p1x, p1y, p1z] = evalPos(d1x / l1, d1y / l1, d1z / l1);

    const d2x = nx + bx * eps;
    const d2y = ny + by * eps;
    const d2z = nz + bz * eps;
    const l2 = Math.hypot(d2x, d2y, d2z);
    const [p2x, p2y, p2z] = evalPos(d2x / l2, d2y / l2, d2z / l2);

    const u1x = p1x - px, u1y = p1y - py, u1z = p1z - pz;
    const u2x = p2x - px, u2y = p2y - py, u2z = p2z - pz;
    // Cross(u2, u1) points outward
    let fnx = u2y * u1z - u2z * u1y;
    let fny = u2z * u1x - u2x * u1z;
    let fnz = u2x * u1y - u2y * u1x;
    const fl = Math.max(1e-6, Math.hypot(fnx, fny, fnz));
    fnx /= fl;
    fny /= fl;
    fnz /= fl;
    // Ensure outward orientation
    if (fnx * nx + fny * ny + fnz * nz < 0) {
      fnx = -fnx;
      fny = -fny;
      fnz = -fnz;
    }
    norm.setXYZ(i, fnx, fny, fnz);
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  return geo;
}

const ASTEROID_ROCK_VERT = /* glsl */ `
  uniform float uInvRadius;
  varying vec3 vUnitPos;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec3 vRotX;
  varying vec3 vRotY;
  varying vec3 vRotZ;
  void main() {
    vUnitPos = position * uInvRadius;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    mat3 m3 = mat3(modelMatrix);
    vRotX = normalize(m3[0]);
    vRotY = normalize(m3[1]);
    vRotZ = normalize(m3[2]);
    vNormalW = normalize(m3 * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Photorealistic 3-scale 3D Voronoi cratered regolith shader (Eros / Ida / Phobos grade, 0 MB VRAM)
const ASTEROID_ROCK_FRAG = /* glsl */ `
  uniform vec3 uStarPos;
  uniform vec3 uStarColor;
  uniform float uSeed;
  uniform vec3 uColorDark;
  uniform vec3 uColorLight;
  uniform float uIsIcy;
  uniform vec3 uFrostColor;
  uniform vec3 uComaTint;
  uniform float uMetalness;
  varying vec3 vUnitPos;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec3 vRotX;
  varying vec3 vRotY;
  varying vec3 vRotZ;

  float hash31a(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  vec3 hash33a(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
  }

  float vnoise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash31a(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31a(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31a(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31a(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31a(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31a(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31a(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31a(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
  }

  // Returns (heightDelta, rimEjectaMask) for one 3D Voronoi crater scale
  vec2 craterScale(vec3 p, float density, float depth, float rimH) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    float h = 0.0;
    float ejecta = 0.0;
    for (int z = -1; z <= 1; z++) {
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          vec3 nb = vec3(float(x), float(y), float(z));
          vec3 rnd = hash33a(i + nb);
          if (rnd.x > density) continue;
          vec3 center = nb + 0.14 + 0.72 * rnd;
          vec3 diff = center - f;
          float rad = 0.20 + 0.26 * rnd.y;
          float d2 = dot(diff, diff);
          float maxR = rad * 1.32;
          if (d2 >= maxR * maxR) continue;
          float t = sqrt(d2) / rad;
          float bowl = t < 0.78 ? -depth * (1.0 - (t / 0.78) * (t / 0.78)) : 0.0;
          float rim = rimH * exp(-pow((t - 0.90) / 0.15, 2.0));
          h += bowl + rim;
          // Subtle bright dusty ejecta around younger craters
          if (rnd.z > 0.62) {
            ejecta = max(ejecta, exp(-pow((t - 0.96) / 0.26, 2.0)) * 0.55);
          }
        }
      }
    }
    return vec2(h, ejecta);
  }

  vec2 evalRegolith(vec3 p) {
    // 3 scales of impact craters: large basins, medium Eros/Ida pockmarks, dense micro-pits
    vec2 c1 = craterScale(p * 2.15, 0.44, 0.52, 0.14);
    vec2 c2 = craterScale(p * 5.20 + vec3(6.1, -4.3, 9.7), 0.68, 0.28, 0.085);
    vec2 c3 = craterScale(p * 12.6 + vec3(-8.4, 11.2, -3.5), 0.78, 0.13, 0.038);
    // Fine dusty regolith grain & rocky striations
    float grain = (vnoise3(p * 26.0) - 0.5) * 0.055 + (vnoise3(p * 58.0) - 0.5) * 0.025;
    return vec2(c1.x + c2.x + c3.x + grain, max(c1.y, max(c2.y, c3.y)));
  }

  void main() {
    vec3 seedOff = vec3(
      fract(uSeed * 0.0137) * 19.0,
      fract(uSeed * 0.0293) * 23.0,
      fract(uSeed * 0.0419) * 17.0
    );
    vec3 p = vUnitPos + seedOff;

    vec2 r0 = evalRegolith(p);
    float h0 = r0.x;
    float ejecta = r0.y;

    float eps = 0.012;
    vec3 gradLocal = vec3(
      evalRegolith(p + vec3(eps, 0.0, 0.0)).x - h0,
      evalRegolith(p + vec3(0.0, eps, 0.0)).x - h0,
      evalRegolith(p + vec3(0.0, 0.0, eps)).x - h0
    ) / eps;

    vec3 nGeom = normalize(vNormalW);
    vec3 gradW = vRotX * gradLocal.x + vRotY * gradLocal.y + vRotZ * gradLocal.z;
    gradW -= nGeom * dot(gradW, nGeom);
    vec3 n = normalize(nGeom - gradW * 0.135);

    vec3 L = normalize(uStarPos - vWorldPos);
    vec3 V = normalize(cameraPosition - vWorldPos);

    float ndl = dot(n, L);
    float macroNdl = dot(nGeom, L);

    // Matte powdery regolith scattering (Lommel-Seeliger / Oren-Nayar inspired, zero plastic sheen)
    float ndv = max(0.08, dot(n, V));
    float sunLit = max(0.0, ndl);
    float dustyDiff = pow(sunLit, 0.86) * (0.72 + 0.34 / (sunLit + ndv + 0.25));
    // Crisp dark terminator shadow so craters on the night limb plunge into deep black shadow
    float termMask = smoothstep(-0.14, 0.22, macroNdl);
    float cavityAO = clamp(1.0 + min(0.0, h0) * 1.15, 0.38, 1.0);

    // Regional dust albedo variation + brighter crater rims & ejecta
    float macroVar = vnoise3(p * 1.85);
    float fineVar = vnoise3(p * 14.0);
    vec3 albedo = mix(uColorDark, uColorLight, clamp(macroVar * 0.65 + fineVar * 0.35 + h0 * 0.32, 0.0, 1.0));
    albedo = mix(albedo, uColorLight * 1.24, ejecta * 0.55);

    // Subtle icy frost patches on outer centaurs/comets + metallic glint on M-type Fe-Ni asteroids
    float specAmt = 0.0;
    vec3 specTint = uStarColor;
    vec3 H = normalize(L + V);
    if (uIsIcy > 0.5) {
      float frost = smoothstep(0.54, 0.78, vnoise3(p * 4.5 - seedOff * 0.4) + ejecta * 0.38);
      albedo = mix(albedo, uFrostColor, frost * 0.56);
      specAmt = max(specAmt, pow(max(0.0, dot(n, H)), 24.0) * frost * 0.20 * termMask);
    }
    if (uMetalness > 0.05) {
      float metSpec = pow(max(0.0, dot(n, H)), 18.0) * uMetalness * 0.34 * termMask;
      specAmt += metSpec;
      specTint = mix(uStarColor, uColorLight * 1.2, 0.5);
    }

    vec3 col = albedo * cavityAO * (vec3(0.016, 0.018, 0.024) + uStarColor * dustyDiff * termMask * 1.12)
             + specTint * specAmt;

    // Optional sunlit chemical coma Fresnel rim glow (non-zero only for comets)
    if (dot(uComaTint, uComaTint) > 0.001) {
      float fresnel = pow(1.0 - max(0.0, dot(n, V)), 2.7);
      float macroSun = smoothstep(-0.20, 0.65, macroNdl);
      col += uComaTint * fresnel * (0.04 + 0.68 * macroSun);
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * Natural elongated, gently curved Eros/Ida/Phobos-style asteroid geometry with broad impact basins
 * and exact seamless analytical normals (zero faceted seams).
 */
function createNaturalAsteroidGeometry(
  radius: number,
  widthSegs: number,
  heightSegs: number,
  seed: number,
): THREE.SphereGeometry {
  const rand = seededRand(seed * 97 + 13);
  const sx = 1.44 + rand() * 0.40;
  const sy = 0.72 + rand() * 0.20;
  const sz = 0.66 + rand() * 0.22;
  const bendY = (rand() - 0.5) * 0.34;
  const bendZ = (rand() - 0.5) * 0.26;
  const taper = (rand() - 0.5) * 0.22;
  const phase = rand() * Math.PI * 2;

  // 3 broad macro impact saddle basins (like Psyche on Eros / Stickney on Phobos)
  const basins: { dx: number; dy: number; dz: number; depth: number; invW2: number }[] = [];
  for (let b = 0; b < 3; b++) {
    const th = rand() * Math.PI * 2;
    const ph = (rand() - 0.5) * Math.PI * 0.85;
    basins.push({
      dx: Math.cos(ph) * Math.cos(th),
      dy: Math.sin(ph),
      dz: Math.cos(ph) * Math.sin(th),
      depth: 0.14 + rand() * 0.12,
      invW2: 2.2 + rand() * 2.4,
    });
  }

  const geo = new THREE.SphereGeometry(radius, widthSegs, heightSegs);
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;

  const evalPos = (nx: number, ny: number, nz: number): [number, number, number] => {
    // Broad geological facets (low frequency, natural rocky planes instead of blobby sine waves)
    let disp =
      0.94 +
      0.085 * Math.sin(nx * 2.1 + ny * 1.8 + phase) * Math.cos(nz * 2.3 - nx * 1.4 + phase * 0.6) +
      0.042 * Math.sin(ny * 3.9 - nz * 3.5 + phase * 1.3);

    // Carve broad smooth macro impact basins
    for (let b = 0; b < basins.length; b++) {
      const ba = basins[b];
      const dot = nx * ba.dx + ny * ba.dy + nz * ba.dz;
      if (dot > 0.2) {
        const d2 = 2.0 - 2.0 * dot;
        disp -= ba.depth * Math.exp(-d2 * ba.invW2);
      }
    }

    const taperFactor = 1.0 + taper * nx;
    const px = nx * radius * disp * sx;
    const py = ny * radius * disp * sy * taperFactor + bendY * (nx * nx - 0.33) * radius;
    const pz = nz * radius * disp * sz * taperFactor + bendZ * (nx * nx - 0.33) * radius;
    return [px, py, pz];
  };

  const eps = 0.015;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.max(1e-5, Math.hypot(vx, vy, vz));
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    const [px, py, pz] = evalPos(nx, ny, nz);
    pos.setXYZ(i, px, py, pz);

    let tx: number, ty: number, tz: number;
    if (Math.abs(ny) < 0.95) {
      const tl = Math.hypot(nz, nx);
      tx = -nz / tl;
      ty = 0;
      tz = nx / tl;
    } else {
      tx = 1;
      ty = 0;
      tz = 0;
    }
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;

    const d1x = nx + tx * eps, d1y = ny + ty * eps, d1z = nz + tz * eps;
    const l1 = Math.hypot(d1x, d1y, d1z);
    const [p1x, p1y, p1z] = evalPos(d1x / l1, d1y / l1, d1z / l1);

    const d2x = nx + bx * eps, d2y = ny + by * eps, d2z = nz + bz * eps;
    const l2 = Math.hypot(d2x, d2y, d2z);
    const [p2x, p2y, p2z] = evalPos(d2x / l2, d2y / l2, d2z / l2);

    const u1x = p1x - px, u1y = p1y - py, u1z = p1z - pz;
    const u2x = p2x - px, u2y = p2y - py, u2z = p2z - pz;
    let fnx = u2y * u1z - u2z * u1y;
    let fny = u2z * u1x - u2x * u1z;
    let fnz = u2x * u1y - u2y * u1x;
    const fl = Math.max(1e-6, Math.hypot(fnx, fny, fnz));
    fnx /= fl;
    fny /= fl;
    fnz /= fl;
    if (fnx * nx + fny * ny + fnz * nz < 0) {
      fnx = -fnx;
      fny = -fny;
      fnz = -fnz;
    }
    norm.setXYZ(i, fnx, fny, fnz);
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  return geo;
}

interface CometChemistryPalette {
  name: string;
  innerComaRgb: [number, number, number];
  outerComaRgb: [number, number, number];
  ionTailHex: number;
  dustTailHex: number;
  orbitHex: number;
  nucleusDarkHex: number;
  nucleusLightHex: number;
  frostHex: number;
}

function getCometChemistryPalette(seed: number): CometChemistryPalette {
  const idx = Math.abs(Math.floor(seed * 19 + 7)) % 5;
  switch (idx) {
    case 0:
      // C2 + CN diatomic carbon & cyanogen (emerald-green coma, electric-blue ion tail, rosy-ivory dust)
      return {
        name: 'C₂ / CN Carbon-Rich',
        innerComaRgb: [0.36, 1.0, 0.72],
        outerComaRgb: [0.14, 0.84, 0.54],
        ionTailHex: 0x38bdf8,
        dustTailHex: 0xebbca8,
        orbitHex: 0x34d399,
        nucleusDarkHex: 0x1c1f24,
        nucleusLightHex: 0x525a64,
        frostHex: 0x9ef0d8,
      };
    case 1:
      // CO+ + Silicate dust (Hale-Bopp style: bright ivory-cyan coma, vivid royal-blue ion tail, golden-cream dust)
      return {
        name: 'CO⁺ / Silicate Dust',
        innerComaRgb: [0.84, 0.96, 1.0],
        outerComaRgb: [0.36, 0.72, 1.0],
        ionTailHex: 0x3b82f6,
        dustTailHex: 0xfce19c,
        orbitHex: 0x60a5fa,
        nucleusDarkHex: 0x2b231e,
        nucleusLightHex: 0x736355,
        frostHex: 0xd8ecff,
      };
    case 2:
      // H2O + CO+ plasma (Hyakutake style: luminous turquoise coma, icy-cyan ion streamers, silver-blue dust)
      return {
        name: 'H₂O / Turquoise Plasma',
        innerComaRgb: [0.64, 0.98, 1.0],
        outerComaRgb: [0.18, 0.78, 0.92],
        ionTailHex: 0x22d3ee,
        dustTailHex: 0xb8d6ea,
        orbitHex: 0x22d3ee,
        nucleusDarkHex: 0x202c38,
        nucleusLightHex: 0x627c94,
        frostHex: 0xc2f2ff,
      };
    case 3:
      // Na + Tholin organics (NEOWISE style: warm pale-gold coma, amber dust fan, cobalt-violet ion tail)
      return {
        name: 'Na / Tholin Organics',
        innerComaRgb: [1.0, 0.92, 0.72],
        outerComaRgb: [0.95, 0.62, 0.34],
        ionTailHex: 0x6382ff,
        dustTailHex: 0xf5be72,
        orbitHex: 0xfbbf24,
        nucleusDarkHex: 0x33201b,
        nucleusLightHex: 0x825a48,
        frostHex: 0xf2dfd0,
      };
    default:
      // NH3 + CN (jade-emerald coma, lavender-blue ion tail, soft silver-cream dust)
      return {
        name: 'NH₃ / Cyanogen',
        innerComaRgb: [0.42, 0.98, 0.64],
        outerComaRgb: [0.16, 0.76, 0.60],
        ionTailHex: 0x818cf8,
        dustTailHex: 0xd8dde8,
        orbitHex: 0x6ee7b7,
        nucleusDarkHex: 0x24222d,
        nucleusLightHex: 0x5f5c70,
        frostHex: 0xc9e8e0,
      };
  }
}

function createAsteroidRockMaterial(
  radius: number,
  seed: number,
  isIcy: boolean,
  starPos: THREE.Vector3,
  starColor: THREE.Vector3,
): THREE.ShaderMaterial {
  const paletteRoll = Math.abs(Math.floor(seed * 37 + 11)) % 5;
  let darkCol: THREE.Color;
  let lightCol: THREE.Color;
  let frostCol = new THREE.Color(0xcce6fa);
  let metalness = 0.0;

  if (isIcy) {
    if (paletteRoll % 2 === 0) {
      // Icy slate-blue Centaur / KBO with bright water-ice frost
      darkCol = new THREE.Color(0x283c4f);
      lightCol = new THREE.Color(0x96c4e4);
      frostCol = new THREE.Color(0xd2f0ff);
    } else {
      // Reddish tholin KBO (Arrokoth / Sedna-like) with methane-pink frost
      darkCol = new THREE.Color(0x4d2d28);
      lightCol = new THREE.Color(0xb87a68);
      frostCol = new THREE.Color(0xf2dce4);
    }
  } else if (paletteRoll === 0) {
    // S-type silicate (Eros / Ida warm sandy-ochre terracotta)
    darkCol = new THREE.Color(0x5e422d);
    lightCol = new THREE.Color(0xc8a27c);
  } else if (paletteRoll === 1) {
    // C-type carbonaceous (Bennu / Ryugu deep matte charcoal-obsidian)
    darkCol = new THREE.Color(0x1b1a1e);
    lightCol = new THREE.Color(0x524e4c);
  } else if (paletteRoll === 2) {
    // M-type metallic Fe-Ni (Psyche cool steely-silver with metallic sheen)
    darkCol = new THREE.Color(0x464e59);
    lightCol = new THREE.Color(0xbcc4cf);
    metalness = 0.55;
  } else if (paletteRoll === 3) {
    // D/P-type outer Trojan (deep rusty reddish-mahogany)
    darkCol = new THREE.Color(0x4d2520);
    lightCol = new THREE.Color(0xb06652);
  } else {
    // V-type basaltic (Vesta-like bright pale chalk-ash)
    darkCol = new THREE.Color(0x5b5852);
    lightCol = new THREE.Color(0xd6d0c4);
  }

  return new THREE.ShaderMaterial({
    vertexShader: ASTEROID_ROCK_VERT,
    fragmentShader: ASTEROID_ROCK_FRAG,
    uniforms: {
      uInvRadius: { value: 1.0 / Math.max(0.01, radius) },
      uStarPos: { value: starPos.clone() },
      uStarColor: { value: starColor.clone() },
      uSeed: { value: seed },
      uColorDark: { value: darkCol },
      uColorLight: { value: lightCol },
      uIsIcy: { value: isIcy ? 1.0 : 0.0 },
      uFrostColor: { value: frostCol },
      uComaTint: { value: new THREE.Vector3(0, 0, 0) },
      uMetalness: { value: metalness },
    },
  });
}

function createCometNucleusMaterial(
  radius: number,
  seed: number,
  chem: CometChemistryPalette,
  starPos: THREE.Vector3,
  starColor: THREE.Vector3,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: ASTEROID_ROCK_VERT,
    fragmentShader: ASTEROID_ROCK_FRAG,
    uniforms: {
      uInvRadius: { value: 1.0 / Math.max(0.01, radius) },
      uStarPos: { value: starPos.clone() },
      uStarColor: { value: starColor.clone() },
      uSeed: { value: seed },
      uColorDark: { value: new THREE.Color(chem.nucleusDarkHex) },
      uColorLight: { value: new THREE.Color(chem.nucleusLightHex) },
      uIsIcy: { value: 1.0 },
      uFrostColor: { value: new THREE.Color(chem.frostHex) },
      uComaTint: {
        value: new THREE.Vector3(chem.innerComaRgb[0], chem.innerComaRgb[1], chem.innerComaRgb[2]),
      },
      uMetalness: { value: 0.0 },
    },
  });
}

function createRadialGlowTexture(rgb: [number, number, number], sharp = false): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const r = Math.round(rgb[0] * 255);
    const g = Math.round(rgb[1] * 255);
    const b = Math.round(rgb[2] * 255);
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, `rgba(255, 255, 255, 0.95)`);
    grad.addColorStop(sharp ? 0.18 : 0.28, `rgba(${r}, ${g}, ${b}, 0.72)`);
    grad.addColorStop(sharp ? 0.52 : 0.62, `rgba(${r}, ${g}, ${b}, 0.18)`);
    grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function seededRand(seed: number): () => number {
  let s = (seed | 0) ^ 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Interactive 3D Living Star System Orrery powered by Three.js.
 * Combines procedural planet equirectangular textures, animated stars/black holes/pulsars,
 * 3D instanced asteroid & Kuiper belts, dual-tail comets, and live 3D orbital infrastructure
 * (Stargate, Orbital Starbase, ECM dome, and real Quaternius 3D stationed fleet models).
 */
export class SystemOrreryRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: OrreryCallbacks;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(44, 2, 0.1, 450);
  private readonly systemRoot = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();

  private sys: StarSystemView | null = null;
  private orbitContext: OrreryOrbitContext = { fleets: [], empireColors: [] };
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private simTime = 0;
  private paused = false;
  private active = false;
  private buildGeneration = 0;

  // Dynamic animated entities
  private starShaderMats: THREE.ShaderMaterial[] = [];
  private starSpinGroups: THREE.Group[] = [];
  private starGroup: THREE.Group | null = null;
  private star1Pivot: THREE.Group | null = null;
  private star2Pivot: THREE.Group | null = null;
  private pulsarJets: THREE.Group | null = null;
  private starLight1: THREE.PointLight | null = null;
  private starLight2: THREE.PointLight | null = null;
  private planets: OrbitingPlanetEntry[] = [];
  private belts: OrbitingBeltEntry[] = [];
  private loneAsteroids: OrbitingLoneAsteroidEntry[] = [];
  private intraMissionVisuals: IntraMissionVisual[] = [];
  private majorOrbitLines: THREE.Object3D[] = [];
  private minorOrbitLines: THREE.Object3D[] = [];
  private orbitPathsMode: OrreryOrbitPathsMode = 'major';
  private detailScale = 3;
  private focusedLoneIdx: number | null = null;
  private ships: OrbitingShipEntry[] = [];
  private stargatePortalMat: THREE.ShaderMaterial | null = null;
  private stargateRingGroup: THREE.Group | null = null;
  private starbaseGroup: THREE.Group | null = null;
  private ecmDomeMat: THREE.ShaderMaterial | null = null;
  private pickables: {
    mesh: THREE.Object3D;
    kind: 'star' | 'star2' | 'planet' | 'moon' | 'fleet' | 'belt' | 'loneAsteroid';
    index: number;
    moonIndex?: number;
    label: string;
  }[] = [];
  private disposableTextures: THREE.Texture[] = [];
  private disposableGeos: THREE.BufferGeometry[] = [];
  private disposableMats: THREE.Material[] = [];

  // Smooth orbital camera state
  private yaw = 0.55;
  private pitch = 0.52;
  private dist = 42;
  private targetYaw = 0.55;
  private targetPitch = 0.52;
  private targetDist = 42;
  private focusPos = new THREE.Vector3(0, 0, 0);
  private desiredFocusPos = new THREE.Vector3(0, 0, 0);
  private focusTarget: OrreryFocusTarget = 'overview';

  // Pointer interaction state
  private dragging = false;
  private dragMoved = false;
  private lastPtrX = 0;
  private lastPtrY = 0;

  constructor(canvas: HTMLCanvasElement, callbacks: OrreryCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this.scene.background = new THREE.Color(0x040710);
    this.scene.add(this.systemRoot);

    // Subtle ambient + hemisphere fill so shadowed planet/asteroid rims stay legible without washing out starlight
    this.scene.add(new THREE.AmbientLight(0x3a4d75, 0.24));
    this.scene.add(new THREE.HemisphereLight(0x88b4ff, 0x101828, 0.14));
    this.addBackdropStarfield();
    this.bindPointerEvents();
  }

  private ensureRenderer(): THREE.WebGLRenderer | null {
    if (this.renderer) return this.renderer;
    try {
      const r = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance',
      });
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.toneMappingExposure = 1.12;
      configureGltfLoaderRenderer(r);
      // Subtle IBL reflections so metallic titanium & gold thermal foil gleam realistically in space
      const pmrem = new THREE.PMREMGenerator(r);
      const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      this.scene.environment = envTex;
      this.scene.environmentIntensity = 0.68;
      pmrem.dispose();
      this.renderer = r;
      return r;
    } catch (err) {
      console.warn('[Orrery3D] Failed to initialize Three.js WebGLRenderer:', err);
      return null;
    }
  }

  private addBackdropStarfield(): void {
    const count = 2200;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const rand = seededRand(424242);
    const col = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const u = rand() * 2 - 1;
      const theta = rand() * Math.PI * 2;
      const rad = 140 + rand() * 80;
      const s = Math.sqrt(1 - u * u);
      positions[i * 3] = rad * s * Math.cos(theta);
      positions[i * 3 + 1] = rad * u;
      positions[i * 3 + 2] = rad * s * Math.sin(theta);

      const temp = rand();
      const bright = 0.38 + Math.pow(rand(), 2.0) * 0.62;
      if (temp < 0.32) col.setRGB(0.68 * bright, 0.82 * bright, 1.0 * bright);
      else if (temp < 0.72) col.setRGB(0.92 * bright, 0.95 * bright, 1.0 * bright);
      else col.setRGB(1.0 * bright, 0.84 * bright, 0.62 * bright);
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.75,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      sizeAttenuation: true,
      depthWrite: false,
    });
    const pts = new THREE.Points(geo, mat);
    this.scene.add(pts);
  }

  private bindPointerEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.dragMoved = false;
      this.lastPtrX = e.clientX;
      this.lastPtrY = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (this.dragging) {
        const dx = e.clientX - this.lastPtrX;
        const dy = e.clientY - this.lastPtrY;
        if (Math.hypot(dx, dy) > 2) this.dragMoved = true;
        this.lastPtrX = e.clientX;
        this.lastPtrY = e.clientY;
        this.targetYaw -= dx * 0.0065;
        this.targetPitch = Math.max(-1.38, Math.min(1.42, this.targetPitch + dy * 0.0065));
        return;
      }

      const hit = this.pickAt(e.clientX, e.clientY);
      this.canvas.style.cursor = hit ? 'pointer' : 'grab';
      this.callbacks.onHoverChange?.(hit ? hit.label : null);
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (!this.dragMoved) {
        const hit = this.pickAt(e.clientX, e.clientY);
        if (hit) {
          if (hit.kind === 'fleet') {
            this.callbacks.onInspectFleet?.(hit.index);
          } else if (hit.kind === 'star') {
            this.focusOn('star');
          } else if (hit.kind === 'star2') {
            this.focusOn('star2');
          } else if (hit.kind === 'moon') {
            this.focusOn({ bodyIdx: hit.index, moonIdx: hit.moonIndex ?? 0 });
          } else if (hit.kind === 'loneAsteroid') {
            this.focusOnLoneAsteroid(hit.index);
          } else if (hit.kind === 'belt') {
            const belt = this.belts.find((b) => b.bodyIndex === hit.index);
            if (belt && hit.hitPoint) {
              const worldAng = Math.atan2(hit.hitPoint.z, hit.hitPoint.x);
              belt.focusAngle = worldAng - this.simTime * belt.speed;
            }
            this.focusOn({ bodyIdx: hit.index, moonIdx: null });
          } else {
            this.focusOn({ bodyIdx: hit.index, moonIdx: null });
          }
        }
      }
    });

    this.canvas.addEventListener('dblclick', (e) => {
      const hit = this.pickAt(e.clientX, e.clientY);
      if (!hit) {
        this.focusOn('overview');
        return;
      }
      if (hit.kind === 'fleet') {
        this.callbacks.onInspectFleet?.(hit.index);
      } else if (hit.kind === 'loneAsteroid') {
        this.focusOnLoneAsteroid(hit.index);
      } else if (hit.kind === 'star' || hit.kind === 'star2') {
        this.callbacks.onInspectBody(hit.kind);
      } else if (hit.kind === 'moon') {
        this.callbacks.onInspectBody({ bodyIdx: hit.index, moonIdx: hit.moonIndex ?? 0 });
      } else {
        this.callbacks.onInspectBody({ bodyIdx: hit.index, moonIdx: null });
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.14 : 1 / 1.14;
        const isMoon =
          typeof this.focusTarget === 'object' && this.focusTarget.moonIdx !== null;
        const isBeltOrComet =
          typeof this.focusTarget === 'object' &&
          this.focusTarget.moonIdx === null &&
          (this.belts.some((b) => b.bodyIndex === (this.focusTarget as { bodyIdx: number }).bodyIdx) ||
            this.planets.some(
              (p) =>
                p.bodyIndex === (this.focusTarget as { bodyIdx: number }).bodyIdx &&
                (p.body.bodyType === 'Comet' || p.body.bodyType === 'MinorAsteroid'),
            ));
        const minDist =
          this.focusedLoneIdx !== null
            ? 0.65
            : this.focusTarget === 'overview'
              ? 8
              : isMoon || isBeltOrComet
                ? 0.85
                : 2.1;
        this.targetDist = Math.max(minDist, Math.min(95, this.targetDist * factor));
      },
      { passive: false },
    );
  }

  private pickAt(
    clientX: number,
    clientY: number,
  ): {
    kind: 'star' | 'star2' | 'planet' | 'moon' | 'fleet' | 'belt' | 'loneAsteroid';
    index: number;
    moonIndex?: number;
    label: string;
    hitPoint?: THREE.Vector3;
  } | null {
    if (this.pickables.length === 0) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const meshes = this.pickables.map((p) => p.mesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;

    // Prefer discrete objects (stars, planets, moons, comets, fleets) over wide belt toruses
    let bestBelt: { entry: SystemOrreryRenderer['pickables'][number]; pt: THREE.Vector3 } | null = null;
    for (const h of hits) {
      const entry = this.pickables.find((p) => p.mesh === h.object);
      if (!entry) continue;
      if (entry.kind !== 'belt') {
        return { ...entry, hitPoint: h.point.clone() };
      }
      if (!bestBelt) {
        bestBelt = { entry, pt: h.point.clone() };
      }
    }
    if (bestBelt) {
      return { ...bestBelt.entry, hitPoint: bestBelt.pt };
    }
    return null;
  }

  public setSystem(
    sys: StarSystemView | null,
    animate = true,
    orbitContext?: OrreryOrbitContext,
  ): void {
    this.sys = sys;
    this.orbitContext = orbitContext ?? { fleets: [], empireColors: [] };
    this.clearSystemScene();

    if (!sys || !animate) {
      this.stop();
      return;
    }

    if (!this.ensureRenderer()) return;
    this.buildSystemScene(sys, this.orbitContext);

    // Start on a dramatic angled overview of the star system
    this.focusTarget = 'overview';
    this.yaw = 0.55;
    this.pitch = 0.52;
    this.dist = 42;
    this.targetYaw = 0.55;
    this.targetPitch = 0.52;
    this.targetDist = 42;
    this.focusPos.set(0, 0, 0);
    this.desiredFocusPos.set(0, 0, 0);
    this.callbacks.onFocusChange?.('System Overview', 'overview');

    this.active = true;
    this.lastFrameMs = performance.now();
    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  public focusOn(target: OrreryFocusTarget): void {
    this.focusedLoneIdx = null;
    this.focusTarget = target;
    if (target === 'overview') {
      this.targetDist = 42;
      this.targetPitch = Math.max(0.32, Math.min(0.85, this.targetPitch));
      this.callbacks.onFocusChange?.('System Overview', 'overview');
    } else if (target === 'star') {
      this.targetDist = 7.5;
      this.callbacks.onFocusChange?.(
        `${this.sys?.star.spectralClass ?? 'Primary'} Host Star`,
        'star',
      );
    } else if (target === 'star2') {
      this.targetDist = 6.5;
      this.callbacks.onFocusChange?.(
        `${this.sys?.companionStar?.spectralClass ?? 'Companion'} Star B`,
        'star2',
      );
    } else {
      const entry = this.planets.find((p) => p.bodyIndex === target.bodyIdx);
      if (entry) {
        if (target.moonIdx !== null) {
          const moon = entry.moons[target.moonIdx];
          if (moon) {
            this.targetDist = Math.max(1.25, moon.visualRadius * 7.5);
            this.targetPitch = 0.28;
            this.callbacks.onFocusChange?.(`${moon.name} (${moon.bodyType} Moon)`, target);
            return;
          }
        }
        const isPrimary = this.sys && target.bodyIdx === this.sys.primaryIndex;
        const hasInfra =
          isPrimary &&
          (entry.body.liveState?.hasStargate ||
            entry.body.liveState?.hasStarbase ||
            this.ships.length > 0);
        this.targetDist =
          entry.body.bodyType === 'MinorAsteroid'
            ? 1.45
            : entry.body.bodyType === 'Comet'
              ? 2.2
              : Math.max(3.1, entry.visualRadius * (hasInfra ? 5.8 : 4.6));
        this.targetPitch =
          entry.body.bodyType === 'Comet' || entry.body.bodyType === 'MinorAsteroid' ? 0.24 : 0.36;
        this.callbacks.onFocusChange?.(
          `${isPrimary ? '★ ' : ''}${entry.body.name} (${entry.body.bodyType})`,
          target,
        );
        return;
      }
      const belt = this.belts.find((b) => b.bodyIndex === target.bodyIdx);
      if (belt) {
        this.targetDist = belt.isKuiper ? 4.2 : 3.2;
        this.targetPitch = 0.30;
        this.callbacks.onFocusChange?.(
          `${belt.body.name} (${belt.body.orbitAu.toFixed(1)} AU)`,
          target,
        );
      }
    }
  }

  public focusPrimaryWorld(): void {
    if (!this.sys) return;
    this.focusOn({ bodyIdx: this.sys.primaryIndex, moonIdx: null });
  }

  private focusOnLoneAsteroid(idx: number): void {
    const ast = this.loneAsteroids[idx];
    if (!ast) return;
    this.focusTarget = 'overview';
    this.focusedLoneIdx = idx;
    this.targetDist = 1.45;
    this.targetPitch = 0.24;
    this.callbacks.onFocusChange?.(ast.label, 'overview');
  }

  public togglePaused(): boolean {
    this.paused = !this.paused;
    return this.paused;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public setOrbitPathsMode(mode: OrreryOrbitPathsMode): void {
    this.orbitPathsMode = mode;
    this.applyOrbitPathsVisibility();
  }

  public getOrbitPathsMode(): OrreryOrbitPathsMode {
    return this.orbitPathsMode;
  }

  public setDetailScale(level: number): void {
    this.detailScale = Math.max(1, Math.min(4, Math.round(level)));
    this.applyOrbitPathsVisibility();
  }

  public getDetailScale(): number {
    return this.detailScale;
  }

  private applyOrbitPathsVisibility(): void {
    const showMajor = this.orbitPathsMode !== 'off';
    const showMinor = this.orbitPathsMode === 'all';
    for (const line of this.majorOrbitLines) line.visible = showMajor;
    for (const line of this.minorOrbitLines) line.visible = showMinor;

    // Enforce Mass-Scale detail tier visibility on bodies & moons in 3D Orrery
    for (const p of this.planets) {
      const tier = p.body.detailTier ?? 1;
      const bodyVisible = p.bodyIndex === this.sys?.primaryIndex || tier <= this.detailScale;
      p.pivot.visible = bodyVisible;
      if (p.orbitLine) {
        const isMinor = p.body.bodyType === 'MinorAsteroid';
        p.orbitLine.visible = bodyVisible && (isMinor ? showMinor : showMajor);
      }
      for (const m of p.moons) {
        const mVis = bodyVisible && m.detailTier <= this.detailScale;
        m.pivot.visible = mVis;
        m.orbitLine.visible = mVis && showMajor;
      }
    }
  }

  public getFocusTarget(): OrreryFocusTarget {
    return this.focusTarget;
  }

  public capturePngBlob(): Promise<Blob | null> {
    if (!this.renderer || !this.sys) return Promise.resolve(null);
    this.resizeIfNeeded();
    this.updateScene(this.simTime, 0.016);
    this.renderer.render(this.scene, this.camera);
    return new Promise((resolve) => {
      this.canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
  }

  public stop(): void {
    this.active = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    cancelWorldsmithBackgroundBakes();
  }

  private clearSystemScene(): void {
    this.buildGeneration++;
    cancelWorldsmithBackgroundBakes();
    while (this.systemRoot.children.length > 0) {
      this.systemRoot.remove(this.systemRoot.children[0]);
    }
    for (const t of this.disposableTextures) t.dispose();
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
    this.disposableTextures = [];
    this.disposableGeos = [];
    this.disposableMats = [];
    this.starShaderMats = [];
    this.starSpinGroups = [];
    this.planets = [];
    this.belts = [];
    this.loneAsteroids = [];
    this.intraMissionVisuals = [];
    this.majorOrbitLines = [];
    this.minorOrbitLines = [];
    this.focusedLoneIdx = null;
    this.ships = [];
    this.pickables = [];
    this.starGroup = null;
    this.star1Pivot = null;
    this.star2Pivot = null;
    this.pulsarJets = null;
    this.starLight1 = null;
    this.starLight2 = null;
    this.stargatePortalMat = null;
    this.stargateRingGroup = null;
    this.starbaseGroup = null;
    this.ecmDomeMat = null;
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.disposableGeos.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.disposableMats.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.disposableTextures.push(t);
    return t;
  }

  private buildStarMesh(star: StarView, radius: number, label: string, kind: 'star' | 'star2'): THREE.Group {
    const group = new THREE.Group();

    if (star.starKind === 'BlackHole') {
      // True 3D Schwarzschild gravitational-lensing raymarch bounding sphere
      const bhScale = radius * 0.38;
      const bhGeo = this.trackGeo(new THREE.SphereGeometry(bhScale * 7.2, 32, 24));
      const bhMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: BLACKHOLE_VERT,
          fragmentShader: BLACKHOLE_FRAG,
          uniforms: {
            uTime: { value: 0 },
            uScale: { value: bhScale },
          },
          transparent: true,
          side: THREE.BackSide,
          depthWrite: false,
        }),
      );
      this.starShaderMats.push(bhMat);
      const bhMesh = new THREE.Mesh(bhGeo, bhMat);
      bhMesh.renderOrder = 2;
      group.add(bhMesh);

      // Subtle warm outer accretion haze
      const photonTex = this.trackTex(createRadialGlowTexture([1.0, 0.58, 0.22], true));
      const photonSprite = new THREE.Sprite(
        this.trackMat(
          new THREE.SpriteMaterial({
            map: photonTex,
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthWrite: false,
            opacity: 0.32,
          }),
        ),
      );
      photonSprite.scale.set(radius * 5.2, radius * 5.2, 1);
      group.add(photonSprite);
    } else {
      const geo = this.trackGeo(new THREE.SphereGeometry(radius, 36, 36));
      const mat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: STAR_VERT,
          fragmentShader: STAR_FRAG,
          uniforms: {
            uColor: { value: new THREE.Color(star.colorRgb[0], star.colorRgb[1], star.colorRgb[2]) },
            uTime: { value: 0 },
            uSeed: { value: (star.seed % 1000) * 0.01 },
            uTempK: { value: star.tempK },
            uStarKind: { value: starKindToFloat(star.starKind) },
          },
        }),
      );
      this.starShaderMats.push(mat);
      const spinGroup = new THREE.Group();
      spinGroup.add(new THREE.Mesh(geo, mat));
      group.add(spinGroup);
      this.starSpinGroups.push(spinGroup);

      attachStarCoronaAndProminences(
        group,
        spinGroup,
        star,
        radius,
        false,
        (g) => this.trackGeo(g),
        (m) => this.trackMat(m),
        this.starShaderMats,
      );

      // Compact soft outer corona halo (tight falloff + NormalBlending so binary stars never flash/brighten each other)
      const haloTex = this.trackTex(createRadialGlowTexture(star.colorRgb, true));
      const haloSprite = new THREE.Sprite(
        this.trackMat(
          new THREE.SpriteMaterial({
            map: haloTex,
            blending: THREE.NormalBlending,
            transparent: true,
            depthWrite: false,
            opacity: star.starKind === 'BrownDwarf' ? 0.22 : 0.38,
          }),
        ),
      );
      haloSprite.scale.set(radius * 3.8, radius * 3.8, 1);
      group.add(haloSprite);

      if (star.starKind === 'Pulsar') {
        const jets = new THREE.Group();
        const coneGeo = this.trackGeo(new THREE.ConeGeometry(radius * 0.56, radius * 8.0, 28, 1, true));
        const jetMat = this.trackMat(
          new THREE.ShaderMaterial({
            vertexShader: PROMINENCE_VERT,
            fragmentShader: PULSAR_JET_FRAG,
            uniforms: { uTime: { value: 0 } },
            transparent: true,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        );
        this.starShaderMats.push(jetMat);
        const topJet = new THREE.Mesh(coneGeo, jetMat);
        topJet.position.y = radius * 4.0;
        topJet.rotation.x = Math.PI;
        const botJet = new THREE.Mesh(coneGeo, jetMat);
        botJet.position.y = -radius * 4.0;
        jets.add(topJet, botJet);
        jets.rotation.z = 0.42;
        group.add(jets);
        this.pulsarJets = jets;
      }
    }

    // Invisible click hit sphere
    const hitMesh = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(Math.max(radius * 1.45, 1.2), 16, 16)),
      this.trackMat(new THREE.MeshBasicMaterial({ visible: false })),
    );
    group.add(hitMesh);
    this.pickables.push({ mesh: hitMesh, kind, index: 0, label });

    return group;
  }

  private buildOrbitLine(
    radius: number,
    eccentricity: number,
    inclination: number,
    ascNode: number,
    colorHex: number,
    opacity: number,
  ): THREE.LineLoop {
    const segs = 128;
    const pts: THREE.Vector3[] = [];
    const b = radius * Math.sqrt(Math.max(0.05, 1 - eccentricity * eccentricity));
    const c = radius * eccentricity;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const lx = Math.cos(a) * radius - c;
      const lz = Math.sin(a) * b;
      const y = lz * Math.sin(inclination);
      const z = lz * Math.cos(inclination);
      const cosN = Math.cos(ascNode);
      const sinN = Math.sin(ascNode);
      pts.push(new THREE.Vector3(lx * cosN - z * sinN, y, lx * sinN + z * cosN));
    }
    const geo = this.trackGeo(new THREE.BufferGeometry().setFromPoints(pts));
    const mat = this.trackMat(
      new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity }),
    );
    return new THREE.LineLoop(geo, mat);
  }

  private buildAsteroidBelt(
    bodyIndex: number,
    body: SystemBodyView,
    orbitRadius: number,
    isKuiper: boolean,
    seed: number,
  ): void {
    const count = isKuiper ? 1500 : 1150;
    const rand = seededRand(seed);
    const beltGroup = new THREE.Group();
    const halfWidth = isKuiper ? 1.85 : 1.08;
    const maxY = isKuiper ? 0.52 : 0.28;

    // Deformed craggy space-rock geometry (organic potato/faceted asteroid instead of uniform dodecahedron)
    const geo = this.trackGeo(new THREE.IcosahedronGeometry(1, 1));
    const gPos = geo.attributes.position;
    for (let vi = 0; vi < gPos.count; vi++) {
      const vx = gPos.getX(vi);
      const vy = gPos.getY(vi);
      const vz = gPos.getZ(vi);
      const len = Math.max(0.001, Math.hypot(vx, vy, vz));
      const nx = vx / len;
      const ny = vy / len;
      const nz = vz / len;
      const lump =
        0.86 +
        0.22 * Math.sin(nx * 3.1 + ny * 2.4 + seed * 0.1) * Math.cos(nz * 2.9 - nx * 1.7) +
        0.10 * Math.cos(ny * 5.3 + nz * 4.7);
      gPos.setXYZ(vi, vx * lump * 1.15, vy * lump * 0.82, vz * lump * 0.96);
    }
    geo.computeVertexNormals();

    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: isKuiper ? 0.72 : 0.90,
        metalness: isKuiper ? 0.08 : 0.16,
      }),
    );
    const inst = new THREE.InstancedMesh(geo, mat, count);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const ang = rand() * Math.PI * 2;
      // Radial distribution with subtle Kirkwood / Kuiper resonant gaps
      let tNorm = (rand() + rand()) * 0.5;
      if (Math.abs(tNorm - 0.38) < 0.032) {
        tNorm += tNorm < 0.38 ? -0.045 : 0.045;
      } else if (Math.abs(tNorm - 0.68) < 0.025) {
        tNorm += tNorm < 0.68 ? -0.035 : 0.035;
      }
      const r = orbitRadius + (tNorm * 2.0 - 1.0) * halfWidth;
      const y = (rand() + rand() - 1.0) * maxY;
      dummy.position.set(Math.cos(ang) * r, y, Math.sin(ang) * r);
      dummy.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
      const s = (isKuiper ? 0.045 : 0.040) + Math.pow(rand(), 3.2) * (isKuiper ? 0.16 : 0.14);
      dummy.scale.set(
        s * (0.68 + rand() * 0.65),
        s * (0.55 + rand() * 0.55),
        s * (0.68 + rand() * 0.65),
      );
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);

      const shade = 0.55 + rand() * 0.55;
      const kindRoll = rand();
      if (isKuiper) {
        if (kindRoll > 0.80) {
          // Reddish tholin / Pluto-like KBO
          col.setRGB(0.76 * shade, 0.56 * shade, 0.48 * shade);
        } else {
          // Frost-white & pale methane/water ice
          col.setRGB(0.68 * shade, 0.82 * shade, 0.96 * shade);
        }
      } else {
        if (kindRoll > 0.82) {
          // Metallic M-type
          col.setRGB(0.80 * shade, 0.78 * shade, 0.74 * shade);
        } else if (kindRoll > 0.38) {
          // Silicate S-type
          col.setRGB(0.74 * shade, 0.63 * shade, 0.51 * shade);
        } else {
          // Dark carbonaceous C-type
          col.setRGB(0.42 * shade, 0.40 * shade, 0.39 * shade);
        }
      }
      inst.setColorAt(i, col);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    beltGroup.add(inst);

    // 6 Hero larger dwarf planetoids / major asteroids (smooth organic rocky shapes)
    const heroCount = 6;
    const heroGeo = this.trackGeo(
      createSmoothDisplacedSphere(1, 24, 18, 1.12, 0.88, 0.96, (nx, ny, nz) => {
        return (
          0.90 +
          0.14 * Math.sin(nx * 2.8 + ny * 3.2 + seed) * Math.cos(nz * 3.1 - ny * 2.0) +
          0.055 * Math.sin(nx * 6.2 - nz * 5.6)
        );
      }),
    );
    for (let hi = 0; hi < heroCount; hi++) {
      const hAng = (hi / heroCount) * Math.PI * 2 + rand() * 0.6;
      const hR = orbitRadius + (rand() - 0.5) * halfWidth * 1.1;
      const hY = (rand() - 0.5) * maxY * 0.6;
      const hScale = (isKuiper ? 0.22 : 0.18) + rand() * 0.12;
      const hMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: isKuiper
            ? hi % 3 === 0
              ? 0xc4957e
              : 0xbcd8ee
            : hi % 2 === 0
              ? 0x9b8977
              : 0x76726e,
          roughness: isKuiper ? 0.68 : 0.88,
          metalness: isKuiper ? 0.06 : 0.14,
        }),
      );
      const hMesh = new THREE.Mesh(heroGeo, hMat);
      hMesh.position.set(Math.cos(hAng) * hR, hY, Math.sin(hAng) * hR);
      hMesh.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
      hMesh.scale.setScalar(hScale);
      beltGroup.add(hMesh);
    }

    // Subtle translucent zodiacal dust ring so belts are legible from overview without looking muddy
    const dustGeo = this.trackGeo(
      new THREE.RingGeometry(
        Math.max(0.5, orbitRadius - halfWidth * 1.05),
        orbitRadius + halfWidth * 1.05,
        128,
        1,
      ),
    );
    const dustMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: RING_3D_VERT,
        fragmentShader: BELT_DUST_FRAG,
        uniforms: {
          uInner: { value: Math.max(0.5, orbitRadius - halfWidth * 1.05) },
          uOuter: { value: orbitRadius + halfWidth * 1.05 },
          uColor: { value: new THREE.Color(isKuiper ? 0x6ba6d8 : 0xb39a7d) },
          uSeed: { value: seed },
          uOpacity: { value: isKuiper ? 0.11 : 0.09 },
        },
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const dustRing = new THREE.Mesh(dustGeo, dustMat);
    dustRing.rotation.x = Math.PI * 0.5;
    beltGroup.add(dustRing);

    // Invisible torus hit mesh so the user can click & zoom right into any section of the belt
    const hitGeo = this.trackGeo(new THREE.TorusGeometry(orbitRadius, halfWidth * 0.82, 10, 64));
    hitGeo.rotateX(Math.PI * 0.5);
    const hitMesh = new THREE.Mesh(
      hitGeo,
      this.trackMat(new THREE.MeshBasicMaterial({ visible: false })),
    );
    beltGroup.add(hitMesh);

    // Apply realistic individual belt tilt relative to ecliptic
    beltGroup.rotation.z = body.inclinationRad ?? 0;
    this.systemRoot.add(beltGroup);
    this.pickables.push({
      mesh: hitMesh,
      kind: 'belt',
      index: bodyIndex,
      label: `${body.name} · ${isKuiper ? 'Kuiper Belt' : 'Asteroid Belt'} (${body.orbitAu.toFixed(1)} AU) — click to zoom`,
    });
    this.belts.push({
      bodyIndex,
      body,
      group: beltGroup,
      orbitRadius,
      halfWidth,
      speed: isKuiper ? 0.015 : 0.032,
      isKuiper,
      focusAngle: 0.72,
    });
  }

  private buildOrbitalInfrastructure(
    parentPivot: THREE.Group,
    planetRadius: number,
    body: SystemBodyView,
    ctx: OrreryOrbitContext,
    _gen: number,
  ): void {
    const ls = body.liveState;
    if (!ls) return;

    const ownerColor = new THREE.Color(ls.ownerColor || '#38bdf8');

    // 1. Hard-SF 3D Stargate: sleek dark-titanium structural ring + gold conduit rail + 8 emitter clamps + swirling portal
    if (ls.hasStargate) {
      const gateGroup = new THREE.Group();
      const gateR = Math.max(0.22, planetRadius * 0.27);
      const gateHullMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x262d38,
          metalness: 0.88,
          roughness: 0.32,
        }),
      );
      const gateGoldMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xc9922e,
          metalness: 0.94,
          roughness: 0.24,
        }),
      );
      const gateGlowMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x7dd3fc,
          emissive: 0x38bdf8,
          emissiveIntensity: 1.5,
          metalness: 0.2,
          roughness: 0.2,
        }),
      );

      // Slim dark-titanium outer structural ring
      gateGroup.add(
        new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(gateR, gateR * 0.055, 14, 48)), gateHullMat),
      );
      // Inner concentric gold thermal/energy conduit ring
      gateGroup.add(
        new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(gateR * 0.91, gateR * 0.018, 10, 48)), gateGoldMat),
      );

      // 8 industrial clamp pylons with razor-thin cyan emitter slits
      const clampGeo = this.trackGeo(new THREE.BoxGeometry(gateR * 0.14, gateR * 0.16, gateR * 0.14));
      const slitGeo = this.trackGeo(new THREE.BoxGeometry(gateR * 0.09, gateR * 0.03, gateR * 0.15));
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const clamp = new THREE.Mesh(clampGeo, gateHullMat);
        clamp.position.set(Math.cos(a) * gateR, Math.sin(a) * gateR, 0);
        clamp.rotation.z = a;
        gateGroup.add(clamp);

        const slit = new THREE.Mesh(slitGeo, gateGlowMat);
        slit.position.set(Math.cos(a) * (gateR * 0.95), Math.sin(a) * (gateR * 0.95), 0);
        slit.rotation.z = a;
        gateGroup.add(slit);
      }

      // Animated vortex disc inside the Stargate
      const portalGeo = this.trackGeo(new THREE.CircleGeometry(gateR * 0.90, 36));
      const portalMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: STARGATE_PORTAL_VERT,
          fragmentShader: STARGATE_PORTAL_FRAG,
          uniforms: { uTime: { value: 0 } },
          transparent: true,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      this.stargatePortalMat = portalMat;
      gateGroup.add(new THREE.Mesh(portalGeo, portalMat));

      const gateDist = planetRadius * 2.48;
      gateGroup.position.set(gateDist, planetRadius * 0.22, 0.35);
      gateGroup.rotation.y = -0.55;
      parentPivot.add(gateGroup);
      this.stargateRingGroup = gateGroup;
    }

    // 2. Hard-SF Modular Orbital Starbase (scaled by tier 1..5: titanium truss, centrifuge rings, gold radiators & viewport lights)
    if (ls.hasStarbase) {
      const tier = Math.max(1, Math.min(5, ctx.starbaseTier ?? 2));
      const sbScale = 0.15 + tier * 0.032;
      const sb = new THREE.Group();

      const sbHullMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x262d38,
          metalness: 0.86,
          roughness: 0.34,
        }),
      );
      const sbArmorMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x525d6e,
          metalness: 0.48,
          roughness: 0.56,
        }),
      );
      const sbGoldMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xc9922e,
          metalness: 0.94,
          roughness: 0.24,
        }),
      );
      const sbFactionMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: ownerColor,
          emissive: ownerColor,
          emissiveIntensity: 0.55,
          metalness: 0.45,
          roughness: 0.3,
        }),
      );
      const sbLightMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xe0f2fe,
          emissive: 0x7dd3fc,
          emissiveIntensity: 1.5,
          metalness: 0.1,
          roughness: 0.2,
        }),
      );

      // Central industrial truss spine & armored command citadel
      sb.add(
        new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.11 * sbScale, 0.15 * sbScale, 2.2 * sbScale, 12)),
          sbHullMat,
        ),
      );
      const citadel = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.28 * sbScale, 0.24 * sbScale, 0.55 * sbScale, 8)),
        sbArmorMat,
      );
      citadel.position.y = 0.28 * sbScale;
      sb.add(citadel);

      // Primary centrifuge habitat ring + thin lit viewport band
      const habRing = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(0.76 * sbScale, 0.075 * sbScale, 10, 32)),
        sbArmorMat,
      );
      habRing.rotation.x = Math.PI * 0.5;
      sb.add(habRing);

      const habWindow = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(0.76 * sbScale, 0.018 * sbScale, 8, 32)),
        sbLightMat,
      );
      habWindow.rotation.x = Math.PI * 0.5;
      habWindow.position.y = 0.06 * sbScale;
      sb.add(habWindow);

      // Tier >= 3 adds a secondary lower counter-ring + faction collar
      if (tier >= 3) {
        const lowerRing = new THREE.Mesh(
          this.trackGeo(new THREE.TorusGeometry(0.56 * sbScale, 0.055 * sbScale, 8, 28)),
          sbHullMat,
        );
        lowerRing.rotation.x = Math.PI * 0.5;
        lowerRing.position.y = -0.34 * sbScale;
        sb.add(lowerRing);
      }

      const factionCollar = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(0.30 * sbScale, 0.025 * sbScale, 8, 24)),
        sbFactionMat,
      );
      factionCollar.rotation.x = Math.PI * 0.5;
      factionCollar.position.y = 0.42 * sbScale;
      sb.add(factionCollar);

      // 4 structural docking spokes + 4 thin gold thermal-foil radiator wings
      const spokeGeo = this.trackGeo(new THREE.BoxGeometry(1.52 * sbScale, 0.05 * sbScale, 0.07 * sbScale));
      const sp1 = new THREE.Mesh(spokeGeo, sbHullMat);
      const sp2 = new THREE.Mesh(spokeGeo, sbHullMat);
      sp2.rotation.y = Math.PI * 0.5;
      sb.add(sp1, sp2);

      const radGeo = this.trackGeo(new THREE.BoxGeometry(0.95 * sbScale, 0.02 * sbScale, 0.24 * sbScale));
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
        const rad = new THREE.Mesh(radGeo, sbGoldMat);
        rad.position.set(Math.cos(a) * 0.72 * sbScale, -0.68 * sbScale, Math.sin(a) * 0.72 * sbScale);
        rad.rotation.y = -a;
        sb.add(rad);
      }

      sb.position.set(-planetRadius * 1.98, planetRadius * 0.46, -planetRadius * 0.55);
      parentPivot.add(sb);
      this.starbaseGroup = sb;
    }

    // 3. 3D Holographic ECM Jammer Energy Dome
    if (ls.hasJammer) {
      const ecmGeo = this.trackGeo(new THREE.SphereGeometry(planetRadius * 1.38, 32, 24));
      const ecmMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: ECM_DOME_VERT,
          fragmentShader: ECM_DOME_FRAG,
          uniforms: { uTime: { value: 0 } },
          transparent: true,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      this.ecmDomeMat = ecmMat;
      parentPivot.add(new THREE.Mesh(ecmGeo, ecmMat));
    }

    // 4. Hard-SF 3D Procedural Ship Models (dark titanium, ceramic armor, gold radiators, soft plasma thrusters)
    const orbitingFleets = ctx.fleets.slice(0, 18);
    orbitingFleets.forEach((fl, idx) => {
      const empHex = ctx.empireColors[fl.emp - 1] ?? ls.ownerColor ?? '#38bdf8';
      const empCol = new THREE.Color(empHex);
      const shipGroup = new THREE.Group();
      // Keep ships on clean non-colliding orbits clear of moons & Stargate
      const orbitR = planetRadius * (1.55 + (idx % 4) * 0.26 + Math.floor(idx / 4) * 0.16);
      const angle = (idx / Math.max(1, orbitingFleets.length)) * Math.PI * 2 + idx * 0.45;
      const inclination = ((idx % 5) - 2) * 0.24;
      const ascNode = idx * 1.15;
      const speed = 0.26 + (idx % 3) * 0.07;

      const built = buildHardSfShipMesh(
        fl.type,
        empCol,
        (g) => this.trackGeo(g),
        (m) => this.trackMat(m),
      );
      shipGroup.add(built.group);

      // Upgrade seamlessly to the sculpted multi-material PBR .glb model when available
      const pbrScale =
        fl.type === 'battleship' ? 0.36 : fl.type === 'col' ? 0.28 : fl.type === 'cruiser' || fl.type === 'freight' ? 0.25 : 0.21;
      const genAtStart = this.buildGeneration;
      void loadRacePbrShip(fl.type, 'humanoids').then((pbrModel) => {
        if (!pbrModel || genAtStart !== this.buildGeneration) return;
        shipGroup.remove(built.group);
        pbrModel.scale.setScalar(pbrScale);
        shipGroup.add(pbrModel);
      });

      // Soft volumetric additive plasma thruster plume (no sharp opaque cone!)
      const pLen = 0.20 * built.plumeScale;
      const pRad = 0.036 * built.plumeScale;
      const plumeGeo = this.trackGeo(new THREE.ConeGeometry(pRad, pLen, 12, 1, true));
      plumeGeo.rotateX(-Math.PI * 0.5); // Apex points aft (-Z), open base sits at thruster nozzle
      const plumeMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: PROMINENCE_VERT,
          fragmentShader: THRUSTER_PLUME_FRAG,
          uniforms: {
            uTime: { value: 0 },
            uColor: { value: new THREE.Color(0x38bdf8).lerp(empCol, 0.28) },
          },
          transparent: true,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      this.starShaderMats.push(plumeMat);
      const plume = new THREE.Mesh(plumeGeo, plumeMat);
      plume.position.z = built.nozzleZ - pLen * 0.48;
      shipGroup.add(plume);

      // Clickable hit sphere for the ship
      const hitMesh = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(0.24, 10, 10)),
        this.trackMat(new THREE.MeshBasicMaterial({ visible: false })),
      );
      shipGroup.add(hitMesh);

      const hpPct = fl.maxPower > 0 ? Math.round((fl.power / fl.maxPower) * 100) : 100;
      const shipLabel = `Fleet F#${fl.id} · ${fl.type.toUpperCase()} · ${hpPct}% HP (click for 3D Ship View)`;
      this.pickables.push({ mesh: hitMesh, kind: 'fleet', index: fl.id, label: shipLabel });

      parentPivot.add(shipGroup);
      this.ships.push({
        fleet: fl,
        group: shipGroup,
        orbitR,
        angle,
        speed,
        inclination,
        ascNode,
        hitMesh,
      });
    });
  }

  private buildSystemScene(sys: StarSystemView, ctx: OrreryOrbitContext): void {
    const gen = this.buildGeneration;

    // 1. Subtle ecliptic reference rings
    const eclipticRadii = [8, 16, 24, 32];
    for (const r of eclipticRadii) {
      const eLine = this.buildOrbitLine(r, 0, 0, 0, 0x38bdf8, 0.06);
      this.systemRoot.add(eLine);
      this.majorOrbitLines.push(eLine);
    }

    // 2. Host star(s) + real PointLight illumination
    this.starGroup = new THREE.Group();
    this.systemRoot.add(this.starGroup);

    const isBinary = Boolean(sys.companionStar);
    const star1R = sys.star.starKind === 'BlackHole' ? 1.55 : isBinary ? 1.45 : 1.85;
    this.star1Pivot = this.buildStarMesh(
      sys.star,
      star1R,
      `${sys.star.spectralClass} Host Star (${Math.round(sys.star.tempK)} K)`,
      'star',
    );
    this.starGroup.add(this.star1Pivot);

    const star1Col = new THREE.Color(sys.star.colorRgb[0], sys.star.colorRgb[1], sys.star.colorRgb[2]);
    this.starLight1 = new THREE.PointLight(star1Col, 4.2, 240, 0.22);
    this.star1Pivot.add(this.starLight1);

    if (sys.companionStar) {
      this.star2Pivot = this.buildStarMesh(
        sys.companionStar,
        1.05,
        `${sys.companionStar.spectralClass} Companion Star B (${Math.round(sys.companionStar.tempK)} K)`,
        'star2',
      );
      this.starGroup.add(this.star2Pivot);
      const star2Col = new THREE.Color(
        sys.companionStar.colorRgb[0],
        sys.companionStar.colorRgb[1],
        sys.companionStar.colorRgb[2],
      );
      this.starLight2 = new THREE.PointLight(star2Col, 2.2, 180, 0.28);
      this.star2Pivot.add(this.starLight2);
    }

    // 3. Orbiting planets, belts, moons, rings, comets, minor asteroids, and living orbital infrastructure
    const nonCometBodies = sys.bodies
      .map((body, idx) => ({ body, idx }))
      .filter((item) => item.body.bodyType !== 'Comet' && item.body.bodyType !== 'MinorAsteroid')
      .sort((a, b) => a.body.orbitAu - b.body.orbitAu);

    const maxLogAu = Math.max(
      ...sys.bodies.map((b) => Math.log10(Math.max(0.08, b.orbitAu) + 0.15)),
      0.5,
    );
    const minLogAu = Math.log10(0.08 + 0.15);
    const minOrbitR = isBinary ? 5.8 : 4.6;
    const baseMaxOrbitR = 32.0;

    const rawOrbitR = (au: number): number => {
      const logV = Math.log10(Math.max(0.08, au) + 0.15);
      const t = Math.max(0, Math.min(1, (logV - minLogAu) / Math.max(0.01, maxLogAu - minLogAu)));
      return minOrbitR + t * (baseMaxOrbitR - minOrbitR);
    };

    const estimateVisualRadius = (body: SystemBodyView, idx: number): number => {
      if (body.bodyType === 'MinorAsteroid') return body.detailTier <= 3 ? 0.16 : 0.105;
      if (body.bodyType === 'Comet') return 0.24;
      if (body.bodyType === 'GasGiant') return 1.15;
      if (body.bodyType === 'IceGiant') return 0.88;
      if (idx === sys.primaryIndex) return 0.78;
      return Math.max(0.32, Math.min(0.72, 0.34 + Math.log10(Math.max(0.4, body.radiusEarth) + 1) * 0.42));
    };

    const estimateHalfFootprint = (body: SystemBodyView, idx: number): number => {
      if (body.bodyType === 'KuiperBelt') return 2.1;
      if (body.bodyType === 'AsteroidBelt') return 1.45;
      const vr = estimateVisualRadius(body, idx);
      const moonCount = Math.min(4, body.moons?.length ?? 0);
      let extent = vr * (body.hasRings ? 2.65 : 1.35);
      if (moonCount > 0) {
        extent = Math.max(extent, vr * (body.hasRings ? 2.65 : 1.75) + (moonCount - 1) * vr * 0.55 + 0.3);
      }
      if (idx === sys.primaryIndex && (body.liveState?.hasStargate || ctx.fleets.length > 0)) {
        extent = Math.max(extent, vr * 2.75);
      }
      return extent;
    };

    // Enforce collision-free radial clearance between every adjacent planet/belt orbit
    const resolvedOrbitR = new Map<number, number>();
    let prevOuterEdge = isBinary ? 4.2 : 3.2;
    for (const { body, idx } of nonCometBodies) {
      const footprint = estimateHalfFootprint(body, idx);
      const isBelt = body.bodyType === 'AsteroidBelt' || body.bodyType === 'KuiperBelt';
      const eccMargin = isBelt ? 0.0 : 0.75;
      const desired = rawOrbitR(body.orbitAu);
      const minAllowed = prevOuterEdge + footprint + eccMargin + 0.85;
      const finalR = Math.max(desired, minAllowed);
      resolvedOrbitR.set(idx, finalR);
      prevOuterEdge = finalR + footprint + eccMargin;
    }

    const starColorVec = new THREE.Vector3(sys.star.colorRgb[0], sys.star.colorRgb[1], sys.star.colorRgb[2]);

    sys.bodies.forEach((body, idx) => {
      const orbitR = resolvedOrbitR.get(idx) ?? rawOrbitR(body.orbitAu);

      if (body.bodyType === 'AsteroidBelt' || body.bodyType === 'KuiperBelt') {
        this.buildAsteroidBelt(idx, body, orbitR, body.bodyType === 'KuiperBelt', body.seed);
        return;
      }

      const isPrimary = idx === sys.primaryIndex;
      const isComet = body.bodyType === 'Comet';
      const isMinorAst = body.bodyType === 'MinorAsteroid';
      const rand = seededRand(body.seed + idx * 17);
      const eccentricity =
        body.eccentricity > 0
          ? body.eccentricity
          : isComet
            ? 0.44 + rand() * 0.26
            : 0.015 + rand() * 0.025;
      const inclination =
        body.inclinationRad !== undefined && body.inclinationRad !== 0
          ? body.inclinationRad
          : isComet
            ? (rand() > 0.5 ? 1 : -1) * (0.18 + rand() * 0.42)
            : (rand() - 0.5) * 0.08;
      const ascNode = rand() * Math.PI * 2;

      // Orbit path line
      const cometChem = isComet ? getCometChemistryPalette(body.seed) : null;
      const orbitColor = isPrimary
        ? 0x38bdf8
        : cometChem
          ? cometChem.orbitHex
          : isMinorAst
            ? body.icePct > 0.2
              ? 0x7dd3fc
              : 0x94a3b8
            : 0x64748b;
      const orbitOpacity = isPrimary ? 0.52 : isComet ? 0.34 : isMinorAst ? 0.18 : 0.22;
      const pLine = this.buildOrbitLine(
        orbitR,
        eccentricity,
        inclination,
        ascNode,
        orbitColor,
        orbitOpacity,
      );
      this.systemRoot.add(pLine);
      if (isMinorAst) {
        this.minorOrbitLines.push(pLine);
      } else {
        this.majorOrbitLines.push(pLine);
      }

      const pivot = new THREE.Group();
      this.systemRoot.add(pivot);

      const visualRadius = estimateVisualRadius(body, idx);

      let mesh: THREE.Mesh;
      let planetMat: THREE.ShaderMaterial | undefined;

      if (isMinorAst) {
        const isIcy = body.icePct > 0.2;
        const aGeo = this.trackGeo(createNaturalAsteroidGeometry(visualRadius, 48, 36, body.seed));
        const aMat = this.trackMat(
          createAsteroidRockMaterial(
            visualRadius,
            body.seed,
            isIcy,
            new THREE.Vector3(0, 0, 0),
            starColorVec,
          ),
        );
        mesh = new THREE.Mesh(aGeo, aMat);
        pivot.add(mesh);

        const hitMesh = new THREE.Mesh(
          this.trackGeo(new THREE.SphereGeometry(0.58, 10, 10)),
          this.trackMat(new THREE.MeshBasicMaterial({ visible: false })),
        );
        pivot.add(hitMesh);
        this.pickables.push({
          mesh: hitMesh,
          kind: 'planet',
          index: idx,
          label: `${body.name} (${body.orbitAu.toFixed(2)} AU)`,
        });

        this.planets.push({
          bodyIndex: idx,
          body,
          orbitRadius: orbitR,
          eccentricity,
          inclination,
          ascendingNode: ascNode,
          baseAngle: body.orbitAngleRad,
          angularSpeed: 0.9 / Math.pow(Math.max(2.2, orbitR * 0.35), 1.15),
          visualRadius,
          pivot,
          mesh,
          hitMesh,
          planetMat: aMat,
          orbitLine: pLine,
          moons: [],
        });
        return;
      }

      if (isComet) {
        // Bilobed 67P-style cratered comet nucleus with chemistry-driven coma & dual tails
        const cometSeed = body.seed;
        const chem = cometChem ?? getCometChemistryPalette(cometSeed);
        const nucGeo = this.trackGeo(
          createSmoothDisplacedSphere(visualRadius, 64, 48, 1.38, 0.88, 0.94, (nx, ny, nz) => {
            const neckPinch = 1.0 - 0.24 * Math.exp(-Math.pow((nx - 0.14) / 0.34, 2.0));
            const lobeBlend = 1.0 / (1.0 + Math.exp(-(nx - 0.14) * 5.5));
            const lobeScale = 1.06 * (1.0 - lobeBlend) + 0.84 * lobeBlend;
            const crag =
              1.0 +
              0.085 * Math.sin(nx * 3.8 + ny * 2.9 + cometSeed) * Math.cos(nz * 4.1 - ny * 2.4) +
              0.042 * Math.sin(nx * 7.6 - nz * 6.8 + cometSeed * 0.3) +
              0.018 * Math.cos(ny * 12.0 + nx * 11.0);
            return neckPinch * lobeScale * crag;
          }),
        );
        planetMat = this.trackMat(
          createCometNucleusMaterial(
            visualRadius,
            cometSeed,
            chem,
            new THREE.Vector3(0, 0, 0),
            starColorVec,
          ),
        );
        mesh = new THREE.Mesh(nucGeo, planetMat);
        pivot.add(mesh);

        // Tight inner chemical coma + delicate outer halo (preserves crisp cratered nucleus up close)
        const innerComaTex = this.trackTex(createRadialGlowTexture(chem.innerComaRgb, true));
        const innerComa = new THREE.Sprite(
          this.trackMat(
            new THREE.SpriteMaterial({
              map: innerComaTex,
              blending: THREE.AdditiveBlending,
              transparent: true,
              depthWrite: false,
              opacity: 0.58,
            }),
          ),
        );
        innerComa.scale.set(0.95, 0.95, 1);
        pivot.add(innerComa);

        const outerComaTex = this.trackTex(createRadialGlowTexture(chem.outerComaRgb, false));
        const outerComa = new THREE.Sprite(
          this.trackMat(
            new THREE.SpriteMaterial({
              map: outerComaTex,
              blending: THREE.AdditiveBlending,
              transparent: true,
              depthWrite: false,
              opacity: 0.28,
            }),
          ),
        );
        outerComa.scale.set(1.9, 1.9, 1);
        pivot.add(outerComa);

        // Volumetric soft-edged dual anti-solar tails (flaring outward from head along +Z)
        const tailGroup = new THREE.Group();

        // 1. Straight slender plasma ion tail (rayed streamers, color driven by comet chemistry)
        const ionLen = 5.8;
        const ionGeo = this.trackGeo(new THREE.CylinderGeometry(0.42, 0.10, ionLen, 32, 16, true));
        ionGeo.rotateX(Math.PI * 0.5);
        ionGeo.translate(0, 0, ionLen * 0.5 + 0.04);
        const ionMat = this.trackMat(
          new THREE.ShaderMaterial({
            vertexShader: COMET_TAIL_VERT,
            fragmentShader: COMET_TAIL_FRAG,
            uniforms: {
              uColor: { value: new THREE.Color(chem.ionTailHex) },
              uTime: { value: 0 },
              uOpacity: { value: 0.64 },
              uSpeed: { value: 4.5 },
              uIsIon: { value: 1.0 },
            },
            transparent: true,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        );
        this.starShaderMats.push(ionMat);
        tailGroup.add(new THREE.Mesh(ionGeo, ionMat));

        // 2. Gracefully curved silicate/organic dust tail (bent along +X as Z increases)
        const dustLen = 4.9;
        const dustGeo = this.trackGeo(new THREE.CylinderGeometry(0.92, 0.14, dustLen, 32, 20, true));
        dustGeo.rotateX(Math.PI * 0.5);
        dustGeo.translate(0, 0, dustLen * 0.5 + 0.06);
        const dPos = dustGeo.attributes.position;
        for (let vi = 0; vi < dPos.count; vi++) {
          const dz = dPos.getZ(vi);
          const frac = Math.max(0, dz / dustLen);
          dPos.setX(vi, dPos.getX(vi) + frac * frac * 1.45 + frac * 0.24);
        }
        dustGeo.computeVertexNormals();
        const dustMat = this.trackMat(
          new THREE.ShaderMaterial({
            vertexShader: COMET_TAIL_VERT,
            fragmentShader: COMET_TAIL_FRAG,
            uniforms: {
              uColor: { value: new THREE.Color(chem.dustTailHex) },
              uTime: { value: 0 },
              uOpacity: { value: 0.38 },
              uSpeed: { value: 1.9 },
              uIsIon: { value: 0.0 },
            },
            transparent: true,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        );
        this.starShaderMats.push(dustMat);
        tailGroup.add(new THREE.Mesh(dustGeo, dustMat));
        pivot.add(tailGroup);

        const hitMesh = new THREE.Mesh(
          this.trackGeo(new THREE.SphereGeometry(0.85, 12, 12)),
          this.trackMat(new THREE.MeshBasicMaterial({ visible: false })),
        );
        pivot.add(hitMesh);
        this.pickables.push({
          mesh: hitMesh,
          kind: 'planet',
          index: idx,
          label: `${body.name} · ${chem.name} Comet (${body.orbitAu.toFixed(2)} AU)`,
        });

        this.planets.push({
          bodyIndex: idx,
          body,
          orbitRadius: orbitR,
          eccentricity,
          inclination,
          ascendingNode: ascNode,
          baseAngle: body.orbitAngleRad,
          angularSpeed: (rand() < 0.30 ? -1 : 1) * (0.18 + rand() * 0.16),
          visualRadius,
          pivot,
          mesh,
          hitMesh,
          planetMat,
          orbitLine: pLine,
          moons: [],
          cometTailGroup: tailGroup,
        });
        return;
      }

      // Tier 1 (<15ms): Pre-baked Worldsmith atlas WebP if present; else async Worldsmith GPU equirect bake
      const geo = this.trackGeo(new THREE.SphereGeometry(visualRadius, 36, 28));
      const cachedCanvas = getCachedWorldsmithEquirect(body, sys.star, 512, 256);
      const cachedAtlas = getCachedAtlasImage('equirect', body.worldType);
      const initSource: HTMLCanvasElement | HTMLImageElement = cachedCanvas ?? cachedAtlas ?? (() => {
        const c = document.createElement('canvas');
        c.width = 64;
        c.height = 32;
        const c2d = c.getContext('2d');
        if (c2d) {
          c2d.fillStyle = getWorldsmithSwatch(body.worldType, body.bodyType);
          c2d.fillRect(0, 0, c.width, c.height);
        }
        return c;
      })();
      const tex = this.trackTex(new THREE.Texture(initSource));
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.needsUpdate = true;

      if (!cachedCanvas && !cachedAtlas) {
        const gen = this.buildGeneration;
        const applyTex = (src: HTMLImageElement | HTMLCanvasElement) => {
          if (gen !== this.buildGeneration || !planetMat) return;
          // WebGL2 immutable texStorage2D cannot resize 64x32 -> 512x256 in place; create a fresh THREE.Texture!
          const fresh = this.trackTex(new THREE.Texture(src));
          fresh.colorSpace = THREE.SRGBColorSpace;
          fresh.wrapS = THREE.RepeatWrapping;
          fresh.needsUpdate = true;
          planetMat.uniforms.uMap.value = fresh;
        };
        loadWorldsmithAtlasImage('equirect', body.worldType).then((atlasImg) => {
          if (gen !== this.buildGeneration) return;
          if (atlasImg) {
            applyTex(atlasImg);
            return;
          }
          bakeWorldsmithEquirect(body, sys.star, 512, 256, 'orrery')
            .then((baked) => {
              if (baked) applyTex(baked);
            })
            .catch((err) => {
              console.error(`[Worldsmith] Orrery planet texture bake failed for "${body.name}" (${body.worldType}):`, err);
            });
        });
      }

      planetMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: PLANET_3D_VERT,
          fragmentShader: PLANET_3D_FRAG,
          uniforms: {
            uMap: { value: tex },
            uStarPos: { value: new THREE.Vector3(0, 0, 0) },
            uStarColor: { value: starColorVec.clone() },
            uAtmoColor: {
              value: new THREE.Color(body.atmoColorRgb[0], body.atmoColorRgb[1], body.atmoColorRgb[2]),
            },
            uAtmoDensity: { value: body.atmoDensity },
            uPopNorm: { value: body.liveState?.popNorm ?? 0 },
            uWaterPct: { value: body.waterPct },
            uCraterStrength: {
              value:
                body.bodyType === 'Dwarf' || body.bodyType === 'Rock'
                  ? 1.0
                  : body.atmoDensity < 0.08 &&
                      body.bodyType !== 'GasGiant' &&
                      body.bodyType !== 'IceGiant'
                    ? 0.65
                    : 0.0,
            },
            uSeed: { value: body.seed },
          },
        }),
      );
      mesh = new THREE.Mesh(geo, planetMat);
      mesh.rotation.z = (rand() - 0.5) * 0.42;
      pivot.add(mesh);

      // Planetary rings (Saturn/Cassini-grade multi-band with live 3D planet shadow)
      let ringMat: THREE.ShaderMaterial | undefined;
      if (body.hasRings) {
        const inner = visualRadius * Math.max(1.25, body.ringInner);
        const outer = visualRadius * Math.min(2.6, Math.max(body.ringOuter, 1.85));
        const ringGeo = this.trackGeo(new THREE.RingGeometry(inner, outer, 128, 1));
        ringMat = this.trackMat(
          new THREE.ShaderMaterial({
            vertexShader: RING_3D_VERT,
            fragmentShader: RING_3D_FRAG,
            uniforms: {
              uInner: { value: inner },
              uOuter: { value: outer },
              uColor: {
                value: new THREE.Color(body.ringColorRgb[0], body.ringColorRgb[1], body.ringColorRgb[2]),
              },
              uStarPos: { value: new THREE.Vector3(0, 0, 0) },
              uPlanetPos: { value: new THREE.Vector3(0, 0, 0) },
              uPlanetRad: { value: visualRadius },
              uSeed: { value: body.seed },
            },
            transparent: true,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        );
        const ringMesh = new THREE.Mesh(ringGeo, ringMat);
        ringMesh.rotation.x = Math.PI * 0.5 + 0.34;
        ringMesh.rotation.y = 0.22;
        pivot.add(ringMesh);
      }

      // Orbiting 3D moons (spherical major moons + irregular captured Phobos/Deimos rocks)
      const moonEntries: OrbitingPlanetEntry['moons'] = [];
      const moons = body.moons ?? [];
      moons.slice(0, 6).forEach((m, mi) => {
        const mPivot = new THREE.Group();
        const mOrbitR = visualRadius * (body.hasRings ? 2.65 : 1.75) + mi * visualRadius * 0.52;
        const mRad = m.isIrregular
          ? Math.max(0.045, Math.min(0.075, visualRadius * 0.11))
          : Math.max(0.08, Math.min(0.18, visualRadius * 0.22));
        let mMesh: THREE.Mesh;
        let mShaderMat: THREE.ShaderMaterial | undefined;
        if (m.isIrregular) {
          const mGeo = this.trackGeo(createNaturalAsteroidGeometry(mRad, 32, 24, m.seed));
          mShaderMat = this.trackMat(
            createAsteroidRockMaterial(
              mRad,
              m.seed,
              m.icePct > 0.2,
              new THREE.Vector3(0, 0, 0),
              starColorVec,
            ),
          );
          mMesh = new THREE.Mesh(mGeo, mShaderMat);
        } else {
          // Moons in wide Orrery: use pre-baked Worldsmith atlas WebP if present, else Worldsmith swatch color (0ms GPU cost)
          const swatchHex = getWorldsmithSwatch(m.worldType, m.bodyType);
          const mGeo = this.trackGeo(new THREE.SphereGeometry(mRad, 18, 14));
          const mAtlas = getCachedAtlasImage('equirect', m.worldType);
          const mMat = this.trackMat(
            new THREE.MeshStandardMaterial({
              color: mAtlas ? new THREE.Color(0xffffff) : new THREE.Color(swatchHex),
              map: mAtlas ? (() => { const t = this.trackTex(new THREE.Texture(mAtlas)); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.needsUpdate = true; return t; })() : null,
              roughness: 0.85,
            }),
          );
          if (!mAtlas) {
            const gen = this.buildGeneration;
            loadWorldsmithAtlasImage('equirect', m.worldType).then((img) => {
              if (!img || gen !== this.buildGeneration) return;
              const t = this.trackTex(new THREE.Texture(img));
              t.colorSpace = THREE.SRGBColorSpace;
              t.wrapS = THREE.RepeatWrapping;
              t.needsUpdate = true;
              mMat.map = t;
              mMat.color.setHex(0xffffff);
              mMat.needsUpdate = true;
            });
          }
          mMesh = new THREE.Mesh(mGeo, mMat);
        }
        mPivot.add(mMesh);

        // Clickable hit sphere for the moon
        const mHitMesh = new THREE.Mesh(
          this.trackGeo(new THREE.SphereGeometry(Math.max(mRad * 2.2, 0.30), 10, 10)),
          this.trackMat(new THREE.MeshBasicMaterial({ visible: false })),
        );
        mPivot.add(mHitMesh);
        this.pickables.push({
          mesh: mHitMesh,
          kind: 'moon',
          index: idx,
          moonIndex: mi,
          label: `${m.name} · ${m.isIrregular ? 'Captured Moon' : `${m.bodyType} Moon`} of ${body.name}`,
        });

        pivot.add(mPivot);

        // Faint moon orbit ring
        const mLine = this.buildOrbitLine(mOrbitR, 0, 0.14 + mi * 0.08, mi * 0.8, 0x94a3b8, 0.16);
        pivot.add(mLine);
        this.majorOrbitLines.push(mLine);

        moonEntries.push({
          name: m.name,
          bodyType: m.bodyType,
          detailTier: m.detailTier ?? 2,
          visualRadius: mRad,
          pivot: mPivot,
          orbitLine: mLine,
          orbitR: mOrbitR,
          angle: m.orbitAngleRad,
          speed: 0.45 + mi * 0.18,
          inclination: 0.14 + mi * 0.08,
          mesh: mMesh,
          mat: mShaderMat,
        });
      });

      // Living Orbital Infrastructure & 3D Ships around Primary World!
      if (isPrimary) {
        this.buildOrbitalInfrastructure(pivot, visualRadius, body, ctx, gen);
      }

      // Clickable hit sphere (generous radius for effortless clicking)
      const hitMesh = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(Math.max(visualRadius * 1.45, 0.85), 14, 14)),
        this.trackMat(new THREE.MeshBasicMaterial({ visible: false })),
      );
      pivot.add(hitMesh);
      const fleetBadge = isPrimary && ctx.fleets.length > 0 ? ` · ${ctx.fleets.length} fleets` : '';
      this.pickables.push({
        mesh: hitMesh,
        kind: 'planet',
        index: idx,
        label: `${isPrimary ? '★ ' : ''}${body.name} · ${body.bodyType} (${body.orbitAu.toFixed(2)} AU${fleetBadge})`,
      });

      // Kepler-inspired angular speed (inner worlds move faster)
      const angularSpeed = 0.42 / Math.pow(Math.max(0.25, body.orbitAu), 0.58);

      this.planets.push({
        bodyIndex: idx,
        body,
        orbitRadius: orbitR,
        eccentricity,
        inclination,
        ascendingNode: ascNode,
        baseAngle: body.orbitAngleRad,
        angularSpeed: Math.min(0.85, Math.max(0.04, angularSpeed)),
        visualRadius,
        pivot,
        mesh,
        hitMesh,
        planetMat,
        ringMat,
        orbitLine: pLine,
        moons: moonEntries,
      });
    });

    // Build visible 3D Hohmann transfer arcs & flying expedition ships for active intra-system missions
    const primaryEntry = this.planets.find((p) => p.bodyIndex === sys.primaryIndex);
    if (primaryEntry) {
      let mIdx = 0;
      for (const targetEntry of this.planets) {
        const ls = targetEntry.body.liveState;
        if (!ls || !ls.inboundMissionOwner || ls.inboundMissionOwner <= 0) continue;
        const empHex = ctx.empireColors[ls.inboundMissionOwner - 1] ?? '#38bdf8';
        const empCol = new THREE.Color(empHex);

        // Curved transfer arc geometry (32 segments updated dynamically each frame)
        const segs = 32;
        const linePositions = new Float32Array((segs + 1) * 3);
        const arcGeo = this.trackGeo(new THREE.BufferGeometry());
        arcGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
        const arcMat = this.trackMat(
          new THREE.LineBasicMaterial({
            color: empCol,
            transparent: true,
            opacity: 0.72,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        );
        const arcLine = new THREE.Line(arcGeo, arcMat);
        this.systemRoot.add(arcLine);

        // Sleek 3D colonizer / expedition craft with glowing thruster plume
        const shipGroup = new THREE.Group();
        const hullGeo = this.trackGeo(new THREE.ConeGeometry(0.16, 0.56, 8));
        hullGeo.rotateX(Math.PI * 0.5); // Nose points along +Z for lookAt()
        const hullMat = this.trackMat(
          new THREE.MeshStandardMaterial({
            color: 0xe2e8f0,
            emissive: empCol,
            emissiveIntensity: 0.55,
            roughness: 0.35,
            metalness: 0.65,
          }),
        );
        shipGroup.add(new THREE.Mesh(hullGeo, hullMat));

        const collarGeo = this.trackGeo(new THREE.TorusGeometry(0.15, 0.035, 8, 16));
        const collarMat = this.trackMat(new THREE.MeshBasicMaterial({ color: empCol }));
        const collar = new THREE.Mesh(collarGeo, collarMat);
        collar.position.z = -0.14;
        shipGroup.add(collar);

        const thrustTex = this.trackTex(createRadialGlowTexture([0.55, 0.92, 1.0], true));
        const thrustSprite = new THREE.Sprite(
          this.trackMat(
            new THREE.SpriteMaterial({
              map: thrustTex,
              blending: THREE.AdditiveBlending,
              transparent: true,
              depthWrite: false,
              opacity: 0.95,
            }),
          ),
        );
        thrustSprite.position.z = -0.34;
        thrustSprite.scale.set(0.75, 0.75, 1);
        shipGroup.add(thrustSprite);

        this.systemRoot.add(shipGroup);
        this.intraMissionVisuals.push({
          originPlanet: primaryEntry,
          targetPlanet: targetEntry,
          line: arcLine,
          linePositions,
          shipGroup,
          phaseOffset: (mIdx * 0.31) % 1.0,
        });
        mIdx++;
      }
    }

    this.applyOrbitPathsVisibility();
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (!this.active || !this.sys || !this.renderer) return;

    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameMs) * 0.001));
    this.lastFrameMs = now;
    if (!this.paused) {
      this.simTime += dt;
    }

    this.resizeIfNeeded();
    this.updateScene(this.simTime, dt);
    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame(this.tick);
  };

  private resizeIfNeeded(): void {
    if (!this.renderer) return;
    const w = Math.max(1, this.canvas.clientWidth || 780);
    const h = Math.max(1, this.canvas.clientHeight || 420);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const needResize =
      Math.abs(this.canvas.width - Math.round(w * dpr)) > 1 ||
      Math.abs(this.canvas.height - Math.round(h * dpr)) > 1;
    if (needResize) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
  }

  private updateScene(t: number, dt: number): void {
    // 1. Animate star shaders, binary orbit & pulsar jets
    for (const m of this.starShaderMats) {
      m.uniforms.uTime.value = t;
    }
    for (const sg of this.starSpinGroups) {
      sg.rotation.y = t * 0.085;
    }
    const primaryStarPos = new THREE.Vector3(0, 0, 0);
    if (this.star1Pivot && this.star2Pivot) {
      const binAng = t * 0.42;
      this.star1Pivot.position.set(Math.cos(binAng) * 1.75, 0, Math.sin(binAng) * 1.75);
      this.star2Pivot.position.set(-Math.cos(binAng) * 2.25, 0, -Math.sin(binAng) * 2.25);
      primaryStarPos.copy(this.star1Pivot.position);
    }
    if (this.pulsarJets) {
      this.pulsarJets.rotation.y = t * 3.8;
    }

    // 2. Rotate asteroid & Kuiper belts prograde (matching planet orbital direction)
    for (const b of this.belts) {
      b.group.rotation.y = -t * b.speed;
    }

    // 2b. Orbit & tumble lone/rogue minor asteroids
    for (const a of this.loneAsteroids) {
      const ang = a.baseAngle + t * a.angularSpeed * 0.45;
      const bSemi = a.orbitRadius * Math.sqrt(Math.max(0.1, 1 - a.eccentricity * a.eccentricity));
      const cOff = a.orbitRadius * a.eccentricity;
      const lx = Math.cos(ang) * a.orbitRadius - cOff;
      const lz = Math.sin(ang) * bSemi;
      const y = lz * Math.sin(a.inclination);
      const z = lz * Math.cos(a.inclination);
      const cosN = Math.cos(a.ascendingNode);
      const sinN = Math.sin(a.ascendingNode);
      a.pivot.position.set(lx * cosN - z * sinN, y, lx * sinN + z * cosN);
      a.mesh.rotation.x = t * a.tumbleX;
      a.mesh.rotation.y = t * a.tumbleY;
    }

    // 3. Update planets, moons & comet tails
    for (const p of this.planets) {
      const ang = p.baseAngle + t * p.angularSpeed * 0.45;
      const bSemi = p.orbitRadius * Math.sqrt(Math.max(0.05, 1 - p.eccentricity * p.eccentricity));
      const cOff = p.orbitRadius * p.eccentricity;
      const lx = Math.cos(ang) * p.orbitRadius - cOff;
      const lz = Math.sin(ang) * bSemi;
      const y = lz * Math.sin(p.inclination);
      const z = lz * Math.cos(p.inclination);
      const cosN = Math.cos(p.ascendingNode);
      const sinN = Math.sin(p.ascendingNode);
      p.pivot.position.set(lx * cosN - z * sinN, y, lx * sinN + z * cosN);

      p.mesh.rotation.y = t * 0.32;
      if (p.planetMat) {
        p.planetMat.uniforms.uStarPos.value.copy(primaryStarPos);
      }
      if (p.ringMat) {
        p.ringMat.uniforms.uStarPos.value.copy(primaryStarPos);
        p.ringMat.uniforms.uPlanetPos.value.copy(p.pivot.position);
      }

      if (p.cometTailGroup) {
        // Orient comet dual tails directly away from host star
        const away = p.pivot.position.clone().sub(primaryStarPos).normalize();
        const target = p.pivot.position.clone().add(away);
        p.cometTailGroup.lookAt(target);
      }

      for (const m of p.moons) {
        const ma = m.angle + t * m.speed;
        m.pivot.position.set(
          Math.cos(ma) * m.orbitR,
          Math.sin(ma) * m.orbitR * Math.sin(m.inclination),
          Math.sin(ma) * m.orbitR * Math.cos(m.inclination),
        );
        m.mesh.rotation.y = t * 0.5;
        if (m.mat) {
          m.mat.uniforms.uStarPos.value.copy(primaryStarPos);
        }
      }
    }

    // 3b. Animate active intra-system Hohmann transfer arcs & expedition ships
    if (this.intraMissionVisuals.length > 0) {
      const p0 = new THREE.Vector3();
      const p1 = new THREE.Vector3();
      const ctrl = new THREE.Vector3();
      const tmpA = new THREE.Vector3();
      const tmpB = new THREE.Vector3();
      const evalBez = (u: number, out: THREE.Vector3): THREE.Vector3 => {
        const inv = 1 - u;
        out.set(
          inv * inv * p0.x + 2 * inv * u * ctrl.x + u * u * p1.x,
          inv * inv * p0.y + 2 * inv * u * ctrl.y + u * u * p1.y,
          inv * inv * p0.z + 2 * inv * u * ctrl.z + u * u * p1.z,
        );
        return out;
      };
      for (const mv of this.intraMissionVisuals) {
        p0.copy(mv.originPlanet.pivot.position);
        p1.copy(mv.targetPlanet.pivot.position);
        const dir0 = tmpA.copy(p0).normalize();
        const dir1 = tmpB.copy(p1).normalize();
        ctrl.copy(dir0).add(dir1);
        if (ctrl.lengthSq() < 0.02) {
          ctrl.set(-dir0.z, 0, dir0.x);
        }
        ctrl.normalize().multiplyScalar((p0.length() + p1.length()) * 0.56);
        ctrl.y = (p0.y + p1.y) * 0.5 + 0.85;

        const posArr = mv.linePositions;
        const segs = posArr.length / 3 - 1;
        for (let k = 0; k <= segs; k++) {
          evalBez(k / segs, tmpA);
          posArr[k * 3] = tmpA.x;
          posArr[k * 3 + 1] = tmpA.y;
          posArr[k * 3 + 2] = tmpA.z;
        }
        const posAttr = mv.line.geometry.getAttribute('position') as THREE.BufferAttribute;
        posAttr.needsUpdate = true;

        // Smoothly cruise the expedition craft along the transfer arc toward the target planet
        const u = 0.08 + ((t * 0.18 + mv.phaseOffset) % 0.86);
        evalBez(u, tmpA);
        evalBez(Math.min(0.99, u + 0.02), tmpB);
        mv.shipGroup.position.copy(tmpA);
        mv.shipGroup.lookAt(tmpB);
      }
    }

    // 4. Animate Stargate, Starbase, ECM dome & orbiting 3D ships
    if (this.stargatePortalMat) {
      this.stargatePortalMat.uniforms.uTime.value = t;
    }
    if (this.stargateRingGroup) {
      this.stargateRingGroup.rotation.z = t * 0.35;
    }
    if (this.starbaseGroup) {
      this.starbaseGroup.rotation.y = t * 0.45;
    }
    if (this.ecmDomeMat) {
      this.ecmDomeMat.uniforms.uTime.value = t;
    }

    for (const s of this.ships) {
      const a = s.angle + t * s.speed;
      const aNext = a + 0.05;
      const posAt = (ang: number): THREE.Vector3 => {
        const lx = Math.cos(ang) * s.orbitR;
        const lz = Math.sin(ang) * s.orbitR;
        const y = lz * Math.sin(s.inclination);
        const z = lz * Math.cos(s.inclination);
        const cn = Math.cos(s.ascNode);
        const sn = Math.sin(s.ascNode);
        return new THREE.Vector3(lx * cn - z * sn, y, lx * sn + z * cn);
      };
      const curPos = posAt(a);
      const nextPos = posAt(aNext);
      s.group.position.copy(curPos);
      // Point ship nose along its orbital velocity vector
      const worldNext = s.group.parent ? s.group.parent.localToWorld(nextPos.clone()) : nextPos;
      s.group.lookAt(worldNext);
    }

    // 5. Smooth camera fly-to & orbital tracking
    if (this.focusedLoneIdx !== null && this.loneAsteroids[this.focusedLoneIdx]) {
      this.desiredFocusPos.copy(this.loneAsteroids[this.focusedLoneIdx].pivot.position);
    } else if (this.focusTarget === 'overview') {
      this.desiredFocusPos.set(0, 0, 0);
    } else if (this.focusTarget === 'star' && this.star1Pivot) {
      this.desiredFocusPos.copy(this.star1Pivot.position);
    } else if (this.focusTarget === 'star2' && this.star2Pivot) {
      this.desiredFocusPos.copy(this.star2Pivot.position);
    } else if (typeof this.focusTarget === 'object') {
      const ft = this.focusTarget;
      const entry = this.planets.find((p) => p.bodyIndex === ft.bodyIdx);
      if (entry) {
        if (ft.moonIdx !== null && entry.moons[ft.moonIdx]) {
          entry.pivot.updateMatrixWorld(true);
          entry.moons[ft.moonIdx].pivot.getWorldPosition(this.desiredFocusPos);
        } else {
          this.desiredFocusPos.copy(entry.pivot.position);
        }
      } else {
        const belt = this.belts.find((b) => b.bodyIndex === ft.bodyIdx);
        if (belt) {
          const worldAng = belt.focusAngle + t * belt.speed;
          this.desiredFocusPos.set(
            Math.cos(worldAng) * belt.orbitRadius,
            0,
            Math.sin(worldAng) * belt.orbitRadius,
          );
        }
      }
    }

    const lerpK = 1 - Math.exp(-Math.max(0.016, dt) * 6.5);
    this.focusPos.lerp(this.desiredFocusPos, lerpK);
    this.yaw += (this.targetYaw - this.yaw) * lerpK;
    this.pitch += (this.targetPitch - this.pitch) * lerpK;
    this.dist += (this.targetDist - this.dist) * lerpK;

    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const camX = this.focusPos.x + Math.sin(this.yaw) * cp * this.dist;
    const camY = this.focusPos.y + sp * this.dist;
    const camZ = this.focusPos.z + Math.cos(this.yaw) * cp * this.dist;
    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(this.focusPos);
  }
}

/**
 * Unified Interactive 3D Three.js Object Preview for the System View Bodies tab & Expand view.
 * Shares 100% of the shaders, meshes, lighting, and textures with SystemOrreryRenderer so every
 * star, planet (with 2048x1024 surface, Saturn-grade rings & moons), comet, minor asteroid,
 * irregular moon, and 3D instanced Asteroid/Kuiper Belt matches the 3D Orrery identically —
 * with full drag-to-orbit and scroll-to-zoom controls.
 */
export class IsolatedObject3DRenderer {
  private readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40, 1.4, 0.05, 200);
  private readonly root = new THREE.Group();

  private rafId: number | null = null;
  private spinPaused = false;
  private lastFrameMs = 0;
  private simTime = 0;
  private active = false;
  private currentTarget: ProceduralTarget | null = null;

  private animatedMats: THREE.ShaderMaterial[] = [];
  private spinMesh: THREE.Object3D | null = null;
  private starSpinGroup: THREE.Group | null = null;
  private beltGroup: THREE.Group | null = null;
  private beltSpeed = 0.025;
  private pulsarJets: THREE.Group | null = null;
  private orbitingMoons: {
    pivot: THREE.Group;
    mesh: THREE.Mesh;
    orbitR: number;
    angle: number;
    speed: number;
    inclination: number;
  }[] = [];

  private disposableGeos: THREE.BufferGeometry[] = [];
  private disposableMats: THREE.Material[] = [];
  private disposableTextures: THREE.Texture[] = [];
  private readonly wsPreview: WorldsmithPreviewHost;

  // Smooth orbital camera
  private yaw = 0.35;
  private pitch = 0.24;
  private dist = 4.2;
  private targetYaw = 0.35;
  private targetPitch = 0.24;
  private targetDist = 4.2;
  private minDist = 1.6;
  private maxDist = 24;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.wsPreview = new WorldsmithPreviewHost(canvas);
    this.scene.background = new THREE.Color(0x050811);
    this.scene.add(this.root);
    this.scene.add(new THREE.AmbientLight(0x3a4d75, 0.26));
    this.scene.add(new THREE.HemisphereLight(0x88b4ff, 0x101828, 0.14));
    this.addBackdropStars();
    this.bindPointerEvents();
  }

  private ensureRenderer(): THREE.WebGLRenderer | null {
    if (this.renderer) return this.renderer;
    try {
      const r = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.toneMappingExposure = 1.12;
      configureGltfLoaderRenderer(r);
      // Subtle IBL reflections so metallic titanium & gold thermal foil gleam realistically in space
      const pmrem = new THREE.PMREMGenerator(r);
      const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      this.scene.environment = envTex;
      this.scene.environmentIntensity = 0.68;
      pmrem.dispose();
      this.renderer = r;
      return r;
    } catch {
      return null;
    }
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.disposableGeos.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.disposableMats.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.disposableTextures.push(t);
    return t;
  }

  private addBackdropStars(): void {
    const count = 420;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const rand = seededRand(90210);
    for (let i = 0; i < count; i++) {
      const u = rand() * 2 - 1;
      const theta = rand() * Math.PI * 2;
      const rad = 60 + rand() * 45;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      pos[i * 3] = rad * s * Math.cos(theta);
      pos[i * 3 + 1] = rad * u;
      pos[i * 3 + 2] = rad * s * Math.sin(theta);
      const b = 0.45 + rand() * 0.55;
      col[i * 3] = b * (0.85 + rand() * 0.15);
      col[i * 3 + 1] = b * (0.88 + rand() * 0.12);
      col[i * 3 + 2] = b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.32,
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.scene.add(new THREE.Points(geo, mat));
  }

  private bindPointerEvents(): void {
    this.canvas.style.cursor = 'grab';
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.canvas.style.cursor = 'grabbing';
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.targetYaw -= dx * 0.0075;
      this.targetPitch = Math.max(-1.35, Math.min(1.35, this.targetPitch + dy * 0.0065));
    });
    const endDrag = (e: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.canvas.style.cursor = 'grab';
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
        this.targetDist = Math.max(this.minDist, Math.min(this.maxDist, this.targetDist * factor));
      },
      { passive: false },
    );
  }

  private clearScene(): void {
    while (this.root.children.length > 0) {
      this.root.remove(this.root.children[0]);
    }
    for (const t of this.disposableTextures) t.dispose();
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
    this.disposableTextures = [];
    this.disposableGeos = [];
    this.disposableMats = [];
    this.animatedMats = [];
    this.spinMesh = null;
    this.starSpinGroup = null;
    this.beltGroup = null;
    this.pulsarJets = null;
    this.orbitingMoons = [];
  }

  private pauseThreeLoopOnly(): void {
    this.active = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public setTarget(target: ProceduralTarget | null, animate = true): void {
    this.currentTarget = target;
    this.clearScene();

    if (!target) {
      this.wsPreview.hide();
      this.stop();
      return;
    }

    // 3-Tier Progressive LOD for all Worldsmith bodies (planets, dwarfs, regular moons, belts):
    //   Stage 1 (0ms):  Interactive 3D sphere on Three.js using Worldsmith atlas WebP / swatch + rings
    //   Stage 2 (auto): Full live Worldsmith WebGL2 cross-fading in seamlessly (0ms if already in system stash!)
    const isWsBody = target.kind === 'body' && isWorldsmithBody(target.body);
    const isWsMoon = target.kind === 'moon' && isWorldsmithBody(target.moon);
    if (isWsBody || isWsMoon) {
      const wsBody = target.kind === 'body' ? target.body : target.moon;
      if (this.ensureRenderer()) {
        this.buildWorldsmithStage1Scene(wsBody, target.star);
        this.active = animate;
        this.lastFrameMs = performance.now();
        this.resizeIfNeeded();
        this.updateScene(this.simTime, 0.016);
        this.renderer?.render(this.scene, this.camera);
        if (animate && this.rafId === null) {
          this.rafId = requestAnimationFrame(this.tick);
        }
      }
      this.wsPreview.show(wsBody, target.star, () => {
        // Once live Worldsmith has cross-faded in, pause Three.js Stage 1 loop so Worldsmith owns 100% GPU
        this.pauseThreeLoopOnly();
      });
      return;
    }

    this.wsPreview.hide();
    if (!this.ensureRenderer()) return;
    this.buildTargetScene(target);

    this.active = animate;
    this.lastFrameMs = performance.now();
    this.resizeIfNeeded();
    this.updateScene(this.simTime, 0.016);
    this.renderer?.render(this.scene, this.camera);

    if (animate && this.rafId === null) {
      this.rafId = requestAnimationFrame(this.tick);
    } else if (!animate) {
      this.stop();
    }
  }

  private buildWorldsmithStage1Scene(body: SystemBodyView | MoonView, star: StarView): void {
    // Non-spherical Worldsmith families (belts, megastructures, shattered worlds) should not be wrapped onto a sphere in Stage 1
    const NON_SPHERICAL = new Set([
      'asteroids',
      'ring-world',
      'dyson-swarm',
      'noetic-loom',
      'crescent',
      'broken',
      'shattered',
      'shrouded',
    ]);
    if (body.worldType && NON_SPHERICAL.has(body.worldType)) {
      this.setCameraPreset(0.32, 0.24, 4.1, 2.0, 18);
      return;
    }

    const keyStarPos = new THREE.Vector3(16, 6.5, 14);
    const starColVec = new THREE.Vector3(star.colorRgb[0], star.colorRgb[1], star.colorRgb[2]);
    const starCol = new THREE.Color(star.colorRgb[0], star.colorRgb[1], star.colorRgb[2]);
    const light = new THREE.PointLight(starCol, 4.4, 120, 0.15);
    light.position.copy(keyStarPos);
    this.root.add(light);

    const pRad = 1.18;
    const pGeo = this.trackGeo(new THREE.SphereGeometry(pRad, 48, 36));
    const cachedAtlas = getCachedAtlasImage('equirect', body.worldType);
    const cachedBake = getCachedWorldsmithEquirect(body, star, 512, 256);
    const initSource: HTMLCanvasElement | HTMLImageElement = cachedBake ?? cachedAtlas ?? (() => {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 32;
      const c2d = c.getContext('2d');
      if (c2d) {
        c2d.fillStyle = getWorldsmithSwatch(body.worldType, body.bodyType);
        c2d.fillRect(0, 0, c.width, c.height);
      }
      return c;
    })();
    const tex = this.trackTex(new THREE.Texture(initSource));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.needsUpdate = true;

    const ls = 'liveState' in body ? body.liveState : null;
    const pMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: PLANET_3D_VERT,
        fragmentShader: PLANET_3D_FRAG,
        uniforms: {
          uMap: { value: tex },
          uStarPos: { value: keyStarPos.clone() },
          uStarColor: { value: starColVec.clone() },
          uAtmoColor: {
            value: new THREE.Color(body.atmoColorRgb[0], body.atmoColorRgb[1], body.atmoColorRgb[2]),
          },
          uAtmoDensity: { value: body.atmoDensity },
          uPopNorm: { value: ls?.popNorm ?? 0 },
          uWaterPct: { value: body.waterPct },
          uCraterStrength: { value: 0.0 },
          uSeed: { value: body.seed },
        },
      }),
    );

    if (!cachedBake && !cachedAtlas) {
      const targetRef = this.currentTarget;
      loadWorldsmithAtlasImage('equirect', body.worldType).then((img) => {
        if (!img || this.currentTarget !== targetRef) return;
        // WebGL2 immutable texStorage2D cannot resize 64x32 -> 512x256 in place; assign a fresh THREE.Texture!
        const fresh = this.trackTex(new THREE.Texture(img));
        fresh.colorSpace = THREE.SRGBColorSpace;
        fresh.wrapS = THREE.RepeatWrapping;
        fresh.needsUpdate = true;
        pMat.uniforms.uMap.value = fresh;
      });
    }
    const pMesh = new THREE.Mesh(pGeo, pMat);
    this.root.add(pMesh);
    this.spinMesh = pMesh;

    if ('hasRings' in body && body.hasRings) {
      const inner = pRad * Math.max(1.28, body.ringInner);
      const outer = pRad * Math.min(2.65, Math.max(body.ringOuter, 1.9));
      const ringGeo = this.trackGeo(new THREE.RingGeometry(inner, outer, 96, 1));
      const ringMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: RING_3D_VERT,
          fragmentShader: RING_3D_FRAG,
          uniforms: {
            uInner: { value: inner },
            uOuter: { value: outer },
            uColor: {
              value: new THREE.Color(body.ringColorRgb[0], body.ringColorRgb[1], body.ringColorRgb[2]),
            },
            uStarPos: { value: keyStarPos.clone() },
            uPlanetPos: { value: new THREE.Vector3(0, 0, 0) },
            uPlanetRad: { value: pRad },
            uSeed: { value: body.seed },
          },
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.rotation.x = Math.PI * 0.5 + 0.32;
      ringMesh.rotation.y = 0.2;
      this.root.add(ringMesh);
    }

    const hasRings = 'hasRings' in body && body.hasRings;
    this.setCameraPreset(0.32, 0.24, hasRings ? 6.0 : 4.1, 2.0, 18);
  }

  public prepareWorldsmithBody(body: SystemBodyView | MoonView, star: StarView): void {
    this.wsPreview.prepareBody(body, star);
  }

  public prewarmWorldsmith(): void {
    this.wsPreview.prewarm();
  }

  public setSpinPaused(paused: boolean): void {
    this.spinPaused = paused;
    this.wsPreview.setSpinPaused(paused);
  }

  public isSpinPaused(): boolean {
    return this.spinPaused;
  }

  public stop(): void {
    this.active = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.wsPreview.hide();
  }

  public capturePngBlob(): Promise<Blob | null> {
    if (this.wsPreview.isActive()) {
      return this.wsPreview.capturePngBlob();
    }
    if (!this.renderer || !this.currentTarget) return Promise.resolve(null);
    this.resizeIfNeeded();
    this.updateScene(this.simTime, 0.016);
    this.renderer.render(this.scene, this.camera);
    return new Promise((resolve) => {
      this.canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
  }

  private buildStarObject(star: StarView, radius: number): THREE.Group {
    const group = new THREE.Group();
    if (star.starKind === 'BlackHole') {
      // True 3D Schwarzschild gravitational-lensing raymarch bounding sphere
      const bhScale = radius * 0.40;
      const bhGeo = this.trackGeo(new THREE.SphereGeometry(bhScale * 7.2, 36, 28));
      const bhMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: BLACKHOLE_VERT,
          fragmentShader: BLACKHOLE_FRAG,
          uniforms: {
            uTime: { value: 0 },
            uScale: { value: bhScale },
          },
          transparent: true,
          side: THREE.BackSide,
          depthWrite: false,
        }),
      );
      this.animatedMats.push(bhMat);
      const bhMesh = new THREE.Mesh(bhGeo, bhMat);
      bhMesh.renderOrder = 2;
      group.add(bhMesh);

      const photonTex = this.trackTex(createRadialGlowTexture([1.0, 0.58, 0.22], true));
      const photonSprite = new THREE.Sprite(
        this.trackMat(
          new THREE.SpriteMaterial({
            map: photonTex,
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthWrite: false,
            opacity: 0.28,
          }),
        ),
      );
      photonSprite.scale.set(radius * 5.4, radius * 5.4, 1);
      group.add(photonSprite);
    } else {
      const geo = this.trackGeo(new THREE.SphereGeometry(radius, 48, 36));
      const mat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: STAR_VERT,
          fragmentShader: STAR_FRAG,
          uniforms: {
            uColor: { value: new THREE.Color(star.colorRgb[0], star.colorRgb[1], star.colorRgb[2]) },
            uTime: { value: 0 },
            uSeed: { value: (star.seed % 1000) * 0.01 },
            uTempK: { value: star.tempK },
            uStarKind: { value: starKindToFloat(star.starKind) },
          },
        }),
      );
      this.animatedMats.push(mat);
      const spinGroup = new THREE.Group();
      spinGroup.add(new THREE.Mesh(geo, mat));
      group.add(spinGroup);
      this.starSpinGroup = spinGroup;

      attachStarCoronaAndProminences(
        group,
        spinGroup,
        star,
        radius,
        true,
        (g) => this.trackGeo(g),
        (m) => this.trackMat(m),
        this.animatedMats,
      );

      const haloRgb: [number, number, number] =
        star.starKind === 'WhiteDwarf' || star.starKind === 'Pulsar'
          ? [0.68, 0.88, 1.0]
          : star.colorRgb;
      const haloTex = this.trackTex(createRadialGlowTexture(haloRgb, true));
      const haloSprite = new THREE.Sprite(
        this.trackMat(
          new THREE.SpriteMaterial({
            map: haloTex,
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthWrite: false,
            opacity:
              star.starKind === 'WhiteDwarf'
                ? 0.78
                : star.starKind === 'Pulsar'
                  ? 0.62
                  : star.starKind === 'BrownDwarf'
                    ? 0.22
                    : 0.46,
          }),
        ),
      );
      const haloScale = star.starKind === 'WhiteDwarf' ? 5.2 : 4.2;
      haloSprite.scale.set(radius * haloScale, radius * haloScale, 1);
      group.add(haloSprite);

      if (star.starKind === 'Pulsar') {
        const jets = new THREE.Group();
        const coneGeo = this.trackGeo(new THREE.ConeGeometry(radius * 0.50, radius * 6.5, 28, 1, true));
        const jetMat = this.trackMat(
          new THREE.ShaderMaterial({
            vertexShader: PROMINENCE_VERT,
            fragmentShader: PULSAR_JET_FRAG,
            uniforms: { uTime: { value: 0 } },
            transparent: true,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        );
        this.animatedMats.push(jetMat);
        const topJet = new THREE.Mesh(coneGeo, jetMat);
        topJet.position.y = radius * 3.25;
        topJet.rotation.x = Math.PI;
        const botJet = new THREE.Mesh(coneGeo, jetMat);
        botJet.position.y = -radius * 3.25;
        jets.add(topJet, botJet);
        jets.rotation.z = 0.38;
        group.add(jets);
        this.pulsarJets = jets;
      }
    }
    return group;
  }

  private buildTargetScene(target: ProceduralTarget): void {
    const keyStarPos = new THREE.Vector3(-16, 6.5, 13);

    if (target.kind === 'star') {
      const sObj = this.buildStarObject(target.star, 1.35);
      this.root.add(sObj);
      this.setCameraPreset(0.32, 0.24, target.star.starKind === 'BlackHole' ? 6.6 : 5.5, 2.2, 16);
      return;
    }

    const starCol = new THREE.Color(
      target.star.colorRgb[0],
      target.star.colorRgb[1],
      target.star.colorRgb[2],
    );
    const starColVec = new THREE.Vector3(
      target.star.colorRgb[0],
      target.star.colorRgb[1],
      target.star.colorRgb[2],
    );

    if (target.kind === 'moon') {
      const light = new THREE.PointLight(starCol, 4.4, 120, 0.15);
      light.position.copy(keyStarPos);
      this.root.add(light);

      const m = target.moon;
      if (!m.isIrregular) {
        throw new Error(`[Worldsmith] Regular moon "${m.name}" must be rendered via WorldsmithPreviewHost.`);
      }
      const geo = this.trackGeo(createNaturalAsteroidGeometry(1.02, 64, 48, m.seed));
      const mat = this.trackMat(
        createAsteroidRockMaterial(1.02, m.seed, m.icePct > 0.2, keyStarPos, starColVec),
      );
      const mesh = new THREE.Mesh(geo, mat);
      this.root.add(mesh);
      this.spinMesh = mesh;
      this.setCameraPreset(0.35, 0.20, 3.8, 1.8, 12);
      return;
    }

    const body = target.body;

    // 1. Asteroid Belt & Kuiper Belt: exact same 3D instanced rocks + hero dwarf planetoids + subtle dust ring!
    if (body.bodyType === 'AsteroidBelt' || body.bodyType === 'KuiperBelt') {
      const isKuiper = body.bodyType === 'KuiperBelt';
      const orbitRadius = isKuiper ? 6.2 : 5.4;
      const halfWidth = isKuiper ? 1.85 : 1.18;
      const maxY = isKuiper ? 0.50 : 0.28;
      const count = isKuiper ? 1600 : 1250;
      const rand = seededRand(body.seed);

      // Central host star light + subtle star core in center of the belt
      const centerLight = new THREE.PointLight(starCol, 4.6, 120, 0.18);
      this.root.add(centerLight);
      const starCore = this.buildStarObject(target.star, 0.58);
      this.root.add(starCore);

      const beltGroup = new THREE.Group();
      const geo = this.trackGeo(new THREE.IcosahedronGeometry(1, 1));
      const gPos = geo.attributes.position;
      for (let vi = 0; vi < gPos.count; vi++) {
        const vx = gPos.getX(vi);
        const vy = gPos.getY(vi);
        const vz = gPos.getZ(vi);
        const len = Math.max(0.001, Math.hypot(vx, vy, vz));
        const nx = vx / len;
        const ny = vy / len;
        const nz = vz / len;
        const lump =
          0.86 +
          0.22 * Math.sin(nx * 3.1 + ny * 2.4 + body.seed * 0.1) * Math.cos(nz * 2.9 - nx * 1.7) +
          0.10 * Math.cos(ny * 5.3 + nz * 4.7);
        gPos.setXYZ(vi, vx * lump * 1.15, vy * lump * 0.82, vz * lump * 0.96);
      }
      geo.computeVertexNormals();

      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: isKuiper ? 0.72 : 0.90,
          metalness: isKuiper ? 0.08 : 0.16,
        }),
      );
      const inst = new THREE.InstancedMesh(geo, mat, count);
      const dummy = new THREE.Object3D();
      const col = new THREE.Color();

      for (let i = 0; i < count; i++) {
        const ang = rand() * Math.PI * 2;
        let tNorm = (rand() + rand()) * 0.5;
        if (Math.abs(tNorm - 0.38) < 0.032) {
          tNorm += tNorm < 0.38 ? -0.045 : 0.045;
        } else if (Math.abs(tNorm - 0.68) < 0.025) {
          tNorm += tNorm < 0.68 ? -0.035 : 0.035;
        }
        const r = orbitRadius + (tNorm * 2.0 - 1.0) * halfWidth;
        const y = (rand() + rand() - 1.0) * maxY;
        dummy.position.set(Math.cos(ang) * r, y, Math.sin(ang) * r);
        dummy.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
        const s = (isKuiper ? 0.042 : 0.038) + Math.pow(rand(), 3.2) * (isKuiper ? 0.16 : 0.14);
        dummy.scale.set(
          s * (0.68 + rand() * 0.65),
          s * (0.55 + rand() * 0.55),
          s * (0.68 + rand() * 0.65),
        );
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);

        const shade = 0.55 + rand() * 0.55;
        const kindRoll = rand();
        if (isKuiper) {
          if (kindRoll > 0.80) col.setRGB(0.76 * shade, 0.56 * shade, 0.48 * shade);
          else col.setRGB(0.68 * shade, 0.82 * shade, 0.96 * shade);
        } else {
          if (kindRoll > 0.82) col.setRGB(0.80 * shade, 0.78 * shade, 0.74 * shade);
          else if (kindRoll > 0.38) col.setRGB(0.74 * shade, 0.63 * shade, 0.51 * shade);
          else col.setRGB(0.42 * shade, 0.40 * shade, 0.39 * shade);
        }
        inst.setColorAt(i, col);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      beltGroup.add(inst);

      // 6 smooth hero dwarf planetoids inside the belt
      const heroGeo = this.trackGeo(
        createSmoothDisplacedSphere(1, 24, 18, 1.12, 0.88, 0.96, (nx, ny, nz) => {
          return (
            0.90 +
            0.14 * Math.sin(nx * 2.8 + ny * 3.2 + body.seed) * Math.cos(nz * 3.1 - ny * 2.0) +
            0.055 * Math.sin(nx * 6.2 - nz * 5.6)
          );
        }),
      );
      for (let hi = 0; hi < 6; hi++) {
        const hAng = (hi / 6) * Math.PI * 2 + rand() * 0.5;
        const hR = orbitRadius + (rand() - 0.5) * halfWidth * 1.1;
        const hY = (rand() - 0.5) * maxY * 0.55;
        const hScale = (isKuiper ? 0.22 : 0.18) + rand() * 0.12;
        const hMat = this.trackMat(
          new THREE.MeshStandardMaterial({
            color: isKuiper
              ? hi % 3 === 0
                ? 0xc4957e
                : 0xbcd8ee
              : hi % 2 === 0
                ? 0x9b8977
                : 0x76726e,
            roughness: isKuiper ? 0.68 : 0.88,
            metalness: isKuiper ? 0.06 : 0.14,
          }),
        );
        const hMesh = new THREE.Mesh(heroGeo, hMat);
        hMesh.position.set(Math.cos(hAng) * hR, hY, Math.sin(hAng) * hR);
        hMesh.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
        hMesh.scale.setScalar(hScale);
        beltGroup.add(hMesh);
      }

      // Delicate zodiacal dust veil with Kirkwood/Kuiper gaps
      const dustGeo = this.trackGeo(
        new THREE.RingGeometry(
          Math.max(0.5, orbitRadius - halfWidth * 1.05),
          orbitRadius + halfWidth * 1.05,
          128,
          1,
        ),
      );
      const dustMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: RING_3D_VERT,
          fragmentShader: BELT_DUST_FRAG,
          uniforms: {
            uInner: { value: Math.max(0.5, orbitRadius - halfWidth * 1.05) },
            uOuter: { value: orbitRadius + halfWidth * 1.05 },
            uColor: { value: new THREE.Color(isKuiper ? 0x6ba6d8 : 0xb39a7d) },
            uSeed: { value: body.seed },
            uOpacity: { value: isKuiper ? 0.10 : 0.085 },
          },
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      const dustRing = new THREE.Mesh(dustGeo, dustMat);
      dustRing.rotation.x = Math.PI * 0.5;
      beltGroup.add(dustRing);

      beltGroup.rotation.z = body.inclinationRad ?? 0;
      this.root.add(beltGroup);
      this.beltGroup = beltGroup;
      this.beltSpeed = isKuiper ? 0.018 : 0.032;
      this.setCameraPreset(0.42, 0.48, isKuiper ? 15.8 : 13.4, 2.2, 34);
      return;
    }

    // Standard directional key starlight for isolated single bodies
    const light = new THREE.PointLight(starCol, 4.4, 120, 0.15);
    light.position.copy(keyStarPos);
    this.root.add(light);

    // 2. Comet: cratered bilobed 67P nucleus + chemistry-driven coma + dual curved tails
    if (body.bodyType === 'Comet') {
      const cometSeed = body.seed;
      const chem = getCometChemistryPalette(cometSeed);
      const nucGeo = this.trackGeo(
        createSmoothDisplacedSphere(0.52, 64, 48, 1.38, 0.88, 0.94, (nx, ny, nz) => {
          const neckPinch = 1.0 - 0.24 * Math.exp(-Math.pow((nx - 0.14) / 0.34, 2.0));
          const lobeBlend = 1.0 / (1.0 + Math.exp(-(nx - 0.14) * 5.5));
          const lobeScale = 1.06 * (1.0 - lobeBlend) + 0.84 * lobeBlend;
          const crag =
            1.0 +
            0.085 * Math.sin(nx * 3.8 + ny * 2.9 + cometSeed) * Math.cos(nz * 4.1 - ny * 2.4) +
            0.042 * Math.sin(nx * 7.6 - nz * 6.8 + cometSeed * 0.3) +
            0.018 * Math.cos(ny * 12.0 + nx * 11.0);
          return neckPinch * lobeScale * crag;
        }),
      );
      const nucMat = this.trackMat(
        createCometNucleusMaterial(0.52, cometSeed, chem, keyStarPos, starColVec),
      );
      const nucMesh = new THREE.Mesh(nucGeo, nucMat);
      this.root.add(nucMesh);
      this.spinMesh = nucMesh;

      const innerComaTex = this.trackTex(createRadialGlowTexture(chem.innerComaRgb, true));
      const innerComa = new THREE.Sprite(
        this.trackMat(
          new THREE.SpriteMaterial({
            map: innerComaTex,
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthWrite: false,
            opacity: 0.56,
          }),
        ),
      );
      innerComa.scale.set(2.1, 2.1, 1);
      this.root.add(innerComa);

      const outerComaTex = this.trackTex(createRadialGlowTexture(chem.outerComaRgb, false));
      const outerComa = new THREE.Sprite(
        this.trackMat(
          new THREE.SpriteMaterial({
            map: outerComaTex,
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthWrite: false,
            opacity: 0.26,
          }),
        ),
      );
      outerComa.scale.set(4.1, 4.1, 1);
      this.root.add(outerComa);

      // Dual tails pointing away from keyStarPos (colored by comet chemistry)
      const tailGroup = new THREE.Group();
      const ionLen = 9.2;
      const ionGeo = this.trackGeo(new THREE.CylinderGeometry(0.82, 0.22, ionLen, 32, 16, true));
      ionGeo.rotateX(Math.PI * 0.5);
      ionGeo.translate(0, 0, ionLen * 0.5 + 0.1);
      const ionMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: COMET_TAIL_VERT,
          fragmentShader: COMET_TAIL_FRAG,
          uniforms: {
            uColor: { value: new THREE.Color(chem.ionTailHex) },
            uTime: { value: 0 },
            uOpacity: { value: 0.65 },
            uSpeed: { value: 4.5 },
            uIsIon: { value: 1.0 },
          },
          transparent: true,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      this.animatedMats.push(ionMat);
      tailGroup.add(new THREE.Mesh(ionGeo, ionMat));

      const dustLen = 7.6;
      const dustGeo = this.trackGeo(new THREE.CylinderGeometry(1.75, 0.28, dustLen, 32, 20, true));
      dustGeo.rotateX(Math.PI * 0.5);
      dustGeo.translate(0, 0, dustLen * 0.5 + 0.12);
      const dPos = dustGeo.attributes.position;
      for (let vi = 0; vi < dPos.count; vi++) {
        const dz = dPos.getZ(vi);
        const frac = Math.max(0, dz / dustLen);
        dPos.setX(vi, dPos.getX(vi) + frac * frac * 2.2 + frac * 0.35);
      }
      dustGeo.computeVertexNormals();
      const dustMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: COMET_TAIL_VERT,
          fragmentShader: COMET_TAIL_FRAG,
          uniforms: {
            uColor: { value: new THREE.Color(chem.dustTailHex) },
            uTime: { value: 0 },
            uOpacity: { value: 0.38 },
            uSpeed: { value: 1.9 },
            uIsIon: { value: 0.0 },
          },
          transparent: true,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      this.animatedMats.push(dustMat);
      tailGroup.add(new THREE.Mesh(dustGeo, dustMat));

      const awayDir = keyStarPos.clone().negate().normalize();
      tailGroup.lookAt(awayDir);
      this.root.add(tailGroup);

      this.setCameraPreset(0.18, 0.18, 4.4, 1.5, 16);
      return;
    }

    // 3. Individual Minor Asteroid / Centaur: Eros/Ida-grade cratered 3D space rock
    if (body.bodyType === 'MinorAsteroid') {
      const isIcy = body.icePct > 0.2;
      const aGeo = this.trackGeo(createNaturalAsteroidGeometry(1.02, 64, 48, body.seed));
      const aMat = this.trackMat(
        createAsteroidRockMaterial(1.02, body.seed, isIcy, keyStarPos, starColVec),
      );
      const aMesh = new THREE.Mesh(aGeo, aMat);
      this.root.add(aMesh);
      this.spinMesh = aMesh;
      this.setCameraPreset(0.32, 0.22, 3.8, 1.7, 12);
      return;
    }

    // 4. All other bodies (planets, dwarfs, belts) are owned 100% by WorldsmithPreviewHost in setTarget().
    throw new Error(
      `[Worldsmith] Body "${body.name}" (${body.bodyType}) must be rendered via WorldsmithPreviewHost.`,
    );
  }

  private setCameraPreset(yaw: number, pitch: number, dist: number, minD: number, maxD: number): void {
    this.yaw = yaw;
    this.pitch = pitch;
    this.dist = dist;
    this.targetYaw = yaw;
    this.targetPitch = pitch;
    this.targetDist = dist;
    this.minDist = minD;
    this.maxDist = maxD;
  }

  private resizeIfNeeded(): void {
    if (!this.renderer) return;
    const w = this.canvas.clientWidth || 320;
    const h = this.canvas.clientHeight || 240;
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas.width !== Math.round(w * pr) || this.canvas.height !== Math.round(h * pr)) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / Math.max(1, h);
      this.camera.updateProjectionMatrix();
    }
  }

  private updateScene(t: number, dt: number): void {
    for (const m of this.animatedMats) {
      m.uniforms.uTime.value = t;
    }
    if (this.spinMesh && !this.spinPaused) {
      // Match Worldsmith's calm planetary rotation speed (~0.05 rad/s) so Stage 1 -> Stage 2 has no speed jump
      this.spinMesh.rotation.y = t * 0.05;
    }
    if (this.starSpinGroup) {
      this.starSpinGroup.rotation.y = t * 0.085;
    }
    if (this.beltGroup) {
      this.beltGroup.rotation.y = -t * this.beltSpeed;
    }
    if (this.pulsarJets) {
      this.pulsarJets.rotation.y = t * 3.8;
    }
    for (const m of this.orbitingMoons) {
      const a = m.angle + t * m.speed;
      m.pivot.position.set(
        Math.cos(a) * m.orbitR,
        Math.sin(a) * m.orbitR * Math.sin(m.inclination),
        Math.sin(a) * m.orbitR * Math.cos(m.inclination),
      );
      m.mesh.rotation.y = t * 0.45;
    }

    const lerpK = 1 - Math.exp(-Math.max(0.016, dt) * 8.0);
    this.yaw += (this.targetYaw - this.yaw) * lerpK;
    this.pitch += (this.targetPitch - this.pitch) * lerpK;
    this.dist += (this.targetDist - this.dist) * lerpK;

    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    this.camera.position.set(
      Math.sin(this.yaw) * cp * this.dist,
      sp * this.dist,
      Math.cos(this.yaw) * cp * this.dist,
    );
    this.camera.lookAt(0, 0, 0);
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (!this.active || !this.currentTarget || !this.renderer) return;
    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameMs) * 0.001));
    this.lastFrameMs = now;
    this.simTime += dt;

    this.resizeIfNeeded();
    this.updateScene(this.simTime, dt);
    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame(this.tick);
  };
}
