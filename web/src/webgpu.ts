import type { CombatFxView, JumpFxView, ScannerFieldSettings, WormholeView } from './types';

export interface CameraUniformData {
  offX: number;
  offY: number;
  scale: number;
  zoom: number;
  viewportW: number;
  viewportH: number;
  denseFactor: number;
  invCrustNorm: number;
  planetCount: number;
  worldW: number;
  worldH: number;
  timeSec: number;
  galaxyShape: number; // 0=spiral, 1=random, 2=ring, 3=clusters, 4=elliptical, 5=irregular
  panX: number;
  panY: number;
  galaxySeed: number;
  diffractionMode: number; // 0=off, 1=hubble 4-pt, 2=jwst 6-pt
}

export interface BgStarSpec {
  x: number;
  y: number;
  r: number;
  a: number;
  depth: number;
  temp: number;
  phase: number;
}

class DynamicGpuBuffer {
  private buffer: GPUBuffer | null = null;
  private byteCapacity = 0;

  constructor(
    private readonly device: GPUDevice,
    private readonly usage: GPUBufferUsageFlags,
  ) {}

  public upload(data: Float32Array, byteLength = data.byteLength): GPUBuffer | null {
    if (byteLength === 0) return this.buffer;
    const aligned = (byteLength + 3) & ~3;
    if (!this.buffer || aligned > this.byteCapacity) {
      this.buffer?.destroy();
      let nextCap = Math.max(256, this.byteCapacity);
      while (nextCap < aligned) {
        nextCap = Math.ceil(nextCap * 1.5);
      }
      this.byteCapacity = (nextCap + 3) & ~3;
      this.buffer = this.device.createBuffer({
        size: this.byteCapacity,
        usage: this.usage | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.buffer, 0, data.buffer, data.byteOffset, aligned);
    return this.buffer;
  }

  public get gpuBuffer(): GPUBuffer | null {
    return this.buffer;
  }

  public destroy(): void {
    this.buffer?.destroy();
    this.buffer = null;
    this.byteCapacity = 0;
  }
}

function parseHexRgba(hex: string, out: Float32Array, offset: number): void {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length !== 6) {
    out[offset] = 0.22;
    out[offset + 1] = 0.74;
    out[offset + 2] = 0.97;
    out[offset + 3] = 1.0;
    return;
  }
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  out[offset] = Number.isNaN(r) ? 0.22 : r / 255;
  out[offset + 1] = Number.isNaN(g) ? 0.74 : g / 255;
  out[offset + 2] = Number.isNaN(b) ? 0.97 : b / 255;
  out[offset + 3] = 1.0;
}

const COMMON_WGSL = /* wgsl */ `
struct CameraUniforms {
  offX: f32,
  offY: f32,
  scale: f32,
  zoom: f32,
  viewportW: f32,
  viewportH: f32,
  denseFactor: f32,
  invCrustNorm: f32,
  planetCount: f32,
  worldW: f32,
  worldH: f32,
  timeSec: f32,
  galaxyShape: f32,
  panX: f32,
  panY: f32,
  galaxySeed: f32,
  diffractionMode: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
};

struct EmpirePalette {
  colors: array<vec4<f32>, 17>,
};

struct EmpireRanges {
  ranges: array<vec4<f32>, 17>, // .x = scannerRange, .y = flightRange, .z = ecmRange, .w = ecmStrength
};

struct FieldUniforms {
  empireMask: u32,     // bit i (0..15) => empire (i + 1) enabled
  eqMode: u32,         // 0 = gap, 1 = none
  contourMode: u32,    // 0 = hidden, 1 = outer, 2 = subtle, 3 = full
  contourOpacity: f32, // 0.0 .. 0.80
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<uniform> palette: EmpirePalette;
@group(0) @binding(2) var<uniform> empRanges: EmpireRanges;
@group(0) @binding(3) var<uniform> fieldCfg: FieldUniforms;

var<private> QUAD: array<vec2<f32>, 6> = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0),
  vec2<f32>( 1.0, -1.0),
  vec2<f32>(-1.0,  1.0),
  vec2<f32>(-1.0,  1.0),
  vec2<f32>( 1.0, -1.0),
  vec2<f32>( 1.0,  1.0),
);

fn screenToClip(px: vec2<f32>) -> vec4<f32> {
  let x = (px.x / max(1.0, cam.viewportW)) * 2.0 - 1.0;
  let y = 1.0 - (px.y / max(1.0, cam.viewportH)) * 2.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

// Analytical telescope diffraction spikes: 1.0 = Hubble 4-pt cross, 2.0 = JWST 6-pt hex + faint horizontal strut
fn evalDiffractionSpikes(localPx: vec2<f32>, spikeLen: f32, mode: f32) -> vec3<f32> {
  if (mode < 0.5) {
    return vec3<f32>(0.0);
  }
  let invLen = 1.0 / max(2.0, spikeLen);
  let rDist = length(localPx);
  // Subtle spectral dispersion shimmer along outer spike length
  let dispPhase = rDist * invLen * 5.2;
  let dispersion = mix(
    vec3<f32>(1.0),
    vec3<f32>(0.92 + 0.22 * sin(dispPhase), 0.96 + 0.14 * sin(dispPhase + 2.1), 1.04 + 0.22 * sin(dispPhase + 4.2)),
    smoothstep(0.18, 0.92, rDist * invLen) * 0.55
  );

  if (mode < 1.5) {
    // Hubble 4-point orthogonal spider vanes (0° & 90°)
    let ax = abs(localPx.x);
    let ay = abs(localPx.y);
    let rayH = exp(-ay * 2.15) * exp(-ax * invLen * 1.65);
    let rayV = exp(-ax * 2.15) * exp(-ay * invLen * 1.65);
    return dispersion * (rayH + rayV) * 0.68;
  }

  // JWST 6-point hexagonal primary mirror spikes (90°, +30°, -30°) + fainter horizontal secondary strut (0°)
  let ax = abs(localPx.x);
  let ay = abs(localPx.y);
  let rayV = exp(-ax * 2.35) * exp(-ay * invLen * 1.42);
  let c30 = 0.8660254;
  let s30 = 0.5;
  let p1Along = abs(localPx.x * c30 + localPx.y * s30);
  let p1Perp = abs(-localPx.x * s30 + localPx.y * c30);
  let p2Along = abs(localPx.x * c30 - localPx.y * s30);
  let p2Perp = abs(localPx.x * s30 + localPx.y * c30);
  let rayD1 = exp(-p1Perp * 2.35) * exp(-p1Along * invLen * 1.48);
  let rayD2 = exp(-p2Perp * 2.35) * exp(-p2Along * invLen * 1.48);
  let rayHStrut = exp(-ay * 2.8) * exp(-ax * invLen * 2.6) * 0.34;
  return dispersion * (rayV + rayD1 + rayD2 + rayHStrut) * 0.72;
}

fn worldToScreen(w: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(cam.offX + w.x * cam.scale, cam.offY + w.y * cam.scale);
}

fn empireColor(idx: f32) -> vec3<f32> {
  let i = u32(clamp(round(idx), 0.0, 16.0));
  return palette.colors[i].rgb;
}
`;

const GALAXY_DENSITY_WGSL =
  COMMON_WGSL +
  /* wgsl */ `
struct DensityOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) weight: f32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @location(0) worldPos: vec2<f32>,
) -> DensityOut {
  let corner = QUAD[vid];
  let invW = 1.0 / max(1.0, cam.worldW);
  let invH = 1.0 / max(1.0, cam.worldH);
  // Map [0..1] world coordinates into [0.12..0.88] so texture borders stay strictly 0.0
  let norm = vec2<f32>(worldPos.x * invW, worldPos.y * invH) * 0.76 + vec2<f32>(0.12);
  let splatRad = vec2<f32>(0.095, 0.095 * (cam.worldW / max(1.0, cam.worldH)));
  let p = norm + corner * splatRad;
  let clip = vec2<f32>(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0);
  let sampleCount = min(cam.planetCount, 16384.0);
  var out: DensityOut;
  out.pos = vec4<f32>(clip, 0.0, 1.0);
  out.uv = corner;
  out.weight = 14.0 / max(45.0, sampleCount);
  return out;
}

@fragment
fn fs_main(in: DensityOut) -> @location(0) vec4<f32> {
  let d2 = dot(in.uv, in.uv);
  if (d2 >= 1.0) {
    discard;
  }
  let tight = exp(-d2 * 9.5) * (1.0 - d2);
  let broad = exp(-d2 * 2.8) * (1.0 - d2);
  return vec4<f32>(tight * in.weight, broad * in.weight, 0.0, 0.0);
}
`;

const COSMIC_BG_WGSL =
  COMMON_WGSL +
  /* wgsl */ `
@group(1) @binding(0) var densityTex: texture_2d<f32>;
@group(1) @binding(1) var densitySampler: sampler;

struct CosmicOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) vid: u32) -> CosmicOut {
  var p = vec2<f32>(-1.0, -1.0);
  if (vid == 1u) {
    p = vec2<f32>(3.0, -1.0);
  } else if (vid == 2u) {
    p = vec2<f32>(-1.0, 3.0);
  }
  var out: CosmicOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

// Smooth C2-continuous 2D Simplex Noise (triangular lattice: zero axis-aligned seams)
fn mod289_3(x: vec3<f32>) -> vec3<f32> {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

fn mod289_2(x: vec2<f32>) -> vec2<f32> {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

fn permute3(x: vec3<f32>) -> vec3<f32> {
  return mod289_3(((x * 34.0) + vec3<f32>(1.0)) * x);
}

fn snoise2(v: vec2<f32>) -> f32 {
  let C = vec4<f32>(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  var i = floor(v + vec2<f32>(dot(v, C.yy)));
  let x0 = v - i + vec2<f32>(dot(i, C.xx));
  let i1 = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), x0.x > x0.y);
  var x12 = x0.xyxy + C.xxzz;
  x12 = vec4<f32>(x12.xy - i1, x12.zw);
  i = mod289_2(i);
  let p = permute3(
    permute3(vec3<f32>(i.y) + vec3<f32>(0.0, i1.y, 1.0))
      + vec3<f32>(i.x) + vec3<f32>(0.0, i1.x, 1.0),
  );
  var m = max(vec3<f32>(0.5) - vec3<f32>(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), vec3<f32>(0.0));
  m = m * m;
  m = m * m;
  let x = 2.0 * fract(p * C.www) - vec3<f32>(1.0);
  let h = abs(x) - vec3<f32>(0.5);
  let ox = floor(x + vec3<f32>(0.5));
  let a0 = x - ox;
  m = m * (vec3<f32>(1.79284291400159) - 0.85373472095314 * (a0 * a0 + h * h));
  let g = vec3<f32>(
    a0.x * x0.x + h.x * x0.y,
    a0.y * x12.x + h.y * x12.y,
    a0.z * x12.z + h.z * x12.w,
  );
  return 0.5 + 0.5 * clamp(130.0 * dot(m, g), -1.0, 1.0);
}

fn fbm5(p0: vec2<f32>) -> f32 {
  var p = p0;
  var v = 0.0;
  var a = 0.5;
  let rot = mat2x2<f32>(0.80, -0.60, 0.60, 0.80);
  for (var i: u32 = 0u; i < 5u; i = i + 1u) {
    v = v + a * snoise2(p);
    p = rot * p * 2.02 + vec2<f32>(7.3, -5.1);
    a = a * 0.5;
  }
  return v;
}

fn fbm3(p0: vec2<f32>) -> f32 {
  var p = p0;
  var v = 0.0;
  var a = 0.54;
  let rot = mat2x2<f32>(0.80, -0.60, 0.60, 0.80);
  for (var i: u32 = 0u; i < 3u; i = i + 1u) {
    v = v + a * snoise2(p);
    p = rot * p * 2.04 + vec2<f32>(-4.7, 6.1);
    a = a * 0.5;
  }
  return v;
}

// 6-octave billowy cloud fBm for natural wispy gas clouds & feathery dark dust (zero marbling)
fn fbm6(p0: vec2<f32>) -> f32 {
  var p = p0;
  var v = 0.0;
  var a = 0.5;
  var norm = 0.0;
  let rot = mat2x2<f32>(0.80, -0.60, 0.60, 0.80);
  for (var i: u32 = 0u; i < 6u; i = i + 1u) {
    v = v + a * snoise2(p);
    norm = norm + a;
    p = rot * p * 2.07 + vec2<f32>(11.3, -8.7);
    a = a * 0.53;
  }
  return v / max(0.001, norm);
}

@fragment
fn fs_main(in: CosmicOut) -> @location(0) vec4<f32> {
  // Convert DPR-independent CSS pixel coordinate to normalized world-space UV
  let screenPx = in.uv * vec2<f32>(cam.viewportW, cam.viewportH);
  let worldPos = (screenPx - vec2<f32>(cam.offX, cam.offY)) / max(1e-5, cam.scale);
  let invWorld = vec2<f32>(1.0 / max(1.0, cam.worldW), 1.0 / max(1.0, cam.worldH));
  let worldUv = worldPos * invWorld;
  let aspect = cam.worldW / max(1.0, cam.worldH);

  // Small bounded seed offset for organic procedural filaments
  let seedOff = vec2<f32>(cam.galaxySeed * 0.17, cam.galaxySeed * -0.13);
  let pIso = (worldUv - vec2<f32>(0.5)) * vec2<f32>(aspect, 1.0);

  // Domain-warped 2D Simplex FBM for silky cosmic gas and dust lanes
  let q = vec2<f32>(
    fbm5(pIso * 2.4 + seedOff),
    fbm5(pIso * 2.4 + seedOff + vec2<f32>(5.2, 1.3)),
  );
  let warpUv = worldUv + (q - vec2<f32>(0.5)) * 0.045;
  let fbmMain = fbm5(pIso * 3.8 + q * 1.6 + seedOff * 0.5);
  let fbmFine = fbm5(pIso * 8.5 - q * 1.2 - seedOff * 0.35);

  // Sample zero-padded density texture (world [0..1] mapped to [0.12..0.88])
  let texUv = warpUv * 0.76 + vec2<f32>(0.12);
  let inTex = step(0.0, texUv.x) * step(texUv.x, 1.0) * step(0.0, texUv.y) * step(texUv.y, 1.0);
  let dens = textureSampleLevel(densityTex, densitySampler, clamp(texUv, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * inTex;

  // Smooth exponential saturation (zero hard clipping even on 100k-star galaxies)
  let tightArm = 1.0 - exp(-dens.r * 1.45);
  let broadHalo = 1.0 - exp(-dens.g * 1.05);

  // Soft radial distance from galactic center
  let rCenter = length(pIso * vec2<f32>(1.15, 1.25));
  let coreBulge = exp(-rCenter * rCenter * 8.5);
  let outerFade = exp(-rCenter * rCenter * 1.55);

  // Base deep-space cosmos (dark navy-obsidian with ultra-subtle cosmic web)
  let baseVoid = vec3<f32>(0.015, 0.023, 0.044);
  let cosmicWeb = vec3<f32>(0.022, 0.038, 0.074) * smoothstep(0.28, 0.86, fbmMain) * (0.24 + 0.42 * outerFade);

  // Shape-tailored Hubble-style nebula palettes (luminous continuum + dark dust lanes)
  let shape = u32(round(cam.galaxyShape));
  var armColA = vec3<f32>(0.15, 0.32, 0.62);  // electric sapphire-blue outer spiral starlight
  var armColB = vec3<f32>(0.34, 0.22, 0.34);  // warm dusty lavender-rose arm wisps
  var coreCol = vec3<f32>(0.68, 0.52, 0.36);  // luminous creamy peach-ivory galactic bulge
  var h2Col = vec3<f32>(0.88, 0.26, 0.44);    // iconic Hubble crimson-pink H-II star nurseries
  var coreWeight = 0.62;
  var h2Weight = 0.32;

  if (shape == 2u) {
    armColA = vec3<f32>(0.06, 0.23, 0.35);
    armColB = vec3<f32>(0.22, 0.12, 0.36);
    coreCol = vec3<f32>(0.08, 0.12, 0.24);
    h2Col = vec3<f32>(0.76, 0.22, 0.48);
    coreWeight = 0.08;
    h2Weight = 0.20;
  } else if (shape == 3u) {
    armColA = vec3<f32>(0.07, 0.22, 0.36);
    armColB = vec3<f32>(0.28, 0.13, 0.25);
    coreCol = vec3<f32>(0.18, 0.15, 0.26);
    h2Col = vec3<f32>(0.80, 0.26, 0.40);
    coreWeight = 0.12;
    h2Weight = 0.24;
  } else if (shape == 4u) {
    armColA = vec3<f32>(0.14, 0.17, 0.28);
    armColB = vec3<f32>(0.30, 0.20, 0.18);
    coreCol = vec3<f32>(0.46, 0.34, 0.22);
    coreWeight = 0.58;
    h2Weight = 0.06;
  } else if (shape == 5u) {
    // Irregular starburst galaxy (LMC / NGC 4449): vivid young sapphire-cyan clouds & strong H-II knots
    armColA = vec3<f32>(0.08, 0.24, 0.44);
    armColB = vec3<f32>(0.28, 0.14, 0.38);
    coreCol = vec3<f32>(0.16, 0.20, 0.34);
    h2Col = vec3<f32>(0.88, 0.24, 0.46);
    coreWeight = 0.06;
    h2Weight = 0.42;
  } else if (shape == 1u) {
    armColA = vec3<f32>(0.07, 0.17, 0.30);
    armColB = vec3<f32>(0.18, 0.11, 0.28);
    coreCol = vec3<f32>(0.14, 0.16, 0.26);
    coreWeight = 0.10;
    h2Weight = 0.12;
  }

  let colorMix = smoothstep(0.28, 0.74, q.x * 0.65 + fbmFine * 0.35);
  let armHue = mix(armColA, armColB, colorMix);

  // Luminous gas clouds hugging the real stellar density + localized crimson H-II star-forming knots
  let wispMask = smoothstep(0.18, 0.86, fbmMain * 0.72 + fbmFine * 0.28);
  let h2Field = snoise2(pIso * 16.5 + q * 2.2 + seedOff * 0.8);
  let h2Detail = snoise2(pIso * 34.0 - q * 1.5);
  let h2KnotsMacro = smoothstep(0.68, 0.90, h2Field) * smoothstep(0.45, 0.85, h2Detail) * smoothstep(0.18, 0.75, tightArm);

  // Smoothly dim unresolved-star continuum & bright core as camera zooms in
  // (macro view = luminous Hubble glow; zoomed-in view = dark deep space for crisp stars & fleets)
  let zoomNebulaDim = mix(1.0, 0.22, smoothstep(1.6, 8.0, cam.zoom));
  let zoomCoreDim = mix(1.0, 0.08, smoothstep(1.4, 5.5, cam.zoom));

  // Multi-octave billowy cloud fBm for localized M42-like H-II clouds & feathery dark dust
  // Uniform branch on cam.zoom => zero GPU divergence and zero cost in macro view!
  let detailFade = smoothstep(1.5, 4.2, cam.zoom);
  var h2Filaments = vec3<f32>(0.0);
  var microDustCarve = 0.0;
  var h2MacroFade = 1.0;

  if (detailFade > 0.004) {
    // Very gentle organic domain offset (small amplitude = soft wispy clouds, NEVER paint marbling)
    let mildWarp = vec2<f32>(
      fbm3(pIso * 10.5 + seedOff * 0.7) - 0.5,
      fbm3(pIso * 10.5 + seedOff * 0.7 + vec2<f32>(4.3, -2.9)) - 0.5,
    ) * 0.42;

    // Localized H-II nursery pockets (clean dark space everywhere between pockets)
    let cloudBroad = fbm6(pIso * 15.0 + mildWarp + seedOff * 0.45);
    var cloudFine = fbm6(pIso * 34.0 - mildWarp * 0.65 + vec2<f32>(-3.1, 5.7));

    let microFade = smoothstep(5.5, 16.0, cam.zoom);
    if (microFade > 0.004) {
      let cloudMicro = fbm6(pIso * 78.0 + mildWarp * 0.8 + vec2<f32>(8.4, -6.2));
      cloudFine = mix(cloudFine, cloudFine * 0.62 + cloudMicro * 0.38, microFade);
    }

    // Feathery cloud density inside localized H-II pockets (breaks smooth blobs into fluffy tattered clouds)
    let h2Pocket = smoothstep(0.62, 0.89, h2Field + (cloudBroad - 0.5) * 0.22) * smoothstep(0.16, 0.72, tightArm);
    let h2OuterHalo = smoothstep(0.46, 0.82, h2Field + (cloudBroad - 0.5) * 0.26) * smoothstep(0.12, 0.68, tightArm);
    let billow = smoothstep(0.34, 0.78, cloudBroad * 0.58 + cloudFine * 0.42);
    let softVeil = h2Pocket * billow;

    // Internal 3D-like cloud sculpting & luminous core depth
    let cloudRelief = smoothstep(0.28, 0.84, cloudFine);
    let denseHeart = smoothstep(0.38, 0.86, softVeil) * smoothstep(0.40, 0.82, cloudFine);
    let brightPin = pow(clamp(denseHeart, 0.0, 1.0), 2.1);

    // Subtle regional spectral variety across the galaxy (Orion crimson/blue, Carina amber/rose, M78 reflection blue)
    let nebTint = snoise2(pIso * 5.2 + seedOff * 1.4);
    let warmRust = vec3<f32>(0.68, 0.30, 0.16);
    let midEmit = mix(h2Col, vec3<f32>(0.82, 0.38, 0.26), smoothstep(0.55, 0.88, nebTint) * 0.48);
    let innerCore = mix(vec3<f32>(0.44, 0.72, 0.98), vec3<f32>(0.76, 0.88, 1.0), brightPin * 0.65);

    let outerDustGlow = h2OuterHalo * smoothstep(0.30, 0.80, cloudBroad) * (1.0 - smoothstep(0.35, 0.78, softVeil));
    let midLayer = smoothstep(0.14, 0.74, softVeil) * (0.55 + 0.65 * cloudRelief);
    let nebulaCloudCol = warmRust * outerDustGlow * 0.34
                       + midEmit * midLayer * 0.72
                       + innerCore * (denseHeart * 0.78 + brightPin * 0.58);

    // Subtle controlled brightness so stars, fleets & scanners stay crystal clear
    let zoomCloudAtten = mix(1.0, 0.84, smoothstep(6.0, 22.0, cam.zoom));
    h2Filaments = nebulaCloudCol * max(0.24, h2Weight * 1.55) * detailFade * zoomCloudAtten;

    // Feathery, clumpy dark molecular dust clouds + subtle warm amber-brown rim around dense dust
    let dustClumpNoise = fbm6(pIso * 22.0 + mildWarp * 0.75 + vec2<f32>(6.3, -4.1));
    let dustMicroNoise = fbm3(pIso * 54.0 - mildWarp * 0.5 + vec2<f32>(-7.2, 3.8));
    let dustVal = dustClumpNoise * 0.72 + dustMicroNoise * 0.28;
    let dustPatch = smoothstep(0.56, 0.82, dustVal);
    let dustWarmRim = smoothstep(0.42, 0.60, dustVal) * (1.0 - dustPatch);
    let dustArmEnv = smoothstep(0.18, 0.72, tightArm) * smoothstep(0.44, 0.80, fbmMain);
    microDustCarve = dustPatch * dustArmEnv * detailFade;
    h2Filaments = h2Filaments + vec3<f32>(0.24, 0.11, 0.05) * dustWarmRim * dustArmEnv * detailFade * 0.55;

    // Smoothly dissolve macro H-II blob into the detailed feathered cloud
    h2MacroFade = 1.0 - detailFade * 0.88;
  }

  // For Elliptical galaxies (shape == 4): add a sharp de Vaucouleurs cuspy luminous nucleus
  var ellipNucleus = vec3<f32>(0.0);
  if (shape == 4u) {
    let rSafe = max(0.001, rCenter);
    let sersicHalo = exp(-pow(rSafe, 0.58) * 3.8);
    let sharpCore = exp(-rCenter * rCenter * 75.0);
    ellipNucleus = (vec3<f32>(0.42, 0.34, 0.24) * sersicHalo * 0.42
                  + vec3<f32>(0.92, 0.84, 0.72) * sharpCore * 0.42) * zoomCoreDim;
  }

  // For Spiral galaxies (shape == 0): add luminous creamy nucleus + milky unresolved-star continuum
  var spiralCore = vec3<f32>(0.0);
  var spiralContinuum = vec3<f32>(0.0);
  if (shape == 0u) {
    let nuc = exp(-rCenter * rCenter * 68.0);
    let innerBar = exp(-rCenter * rCenter * 15.0) * smoothstep(0.15, 0.85, tightArm);
    spiralCore = (vec3<f32>(0.94, 0.82, 0.68) * nuc * 0.28
                + vec3<f32>(0.56, 0.40, 0.28) * innerBar * 0.18) * zoomCoreDim;
    let outerBlueMask = smoothstep(0.14, 0.42, rCenter);
    let armBlue = mix(vec3<f32>(0.42, 0.36, 0.38), vec3<f32>(0.20, 0.44, 0.86), outerBlueMask);
    spiralContinuum = armBlue * (tightArm * (0.24 + 0.20 * wispMask) + broadHalo * 0.13) * zoomNebulaDim;
  }

  let rawNebula = (armHue * (broadHalo * 0.24 + tightArm * wispMask * 0.30)
                 + h2Col * h2KnotsMacro * h2Weight * h2MacroFade) * zoomNebulaDim
                 + h2Filaments
                 + spiralContinuum
                 + coreCol * coreBulge * coreWeight * 0.68 * (0.68 + 0.32 * fbmMain) * zoomCoreDim
                 + spiralCore
                 + ellipNucleus;
  // Soft filmic shoulder prevents the galactic core from ever clipping to flat white
  let nebulaGlow = rawNebula / (vec3<f32>(1.0) + rawNebula * 0.48);

  // Rusty-umber absorbing dust filaments carving Hubble-like contrast through spiral arms
  let dustWarp = pIso * 7.2 + q * 2.8 + seedOff * 0.6;
  let dustN1 = 1.0 - abs(snoise2(dustWarp));
  let dustN2 = 1.0 - abs(snoise2(dustWarp * 2.15 - q * 1.4));
  let dustFilament = pow(clamp(dustN1 * 0.65 + dustN2 * 0.35, 0.0, 1.0), 2.4);
  let dustBand = smoothstep(0.06, 0.20, rCenter) * (1.0 - smoothstep(0.36, 0.62, rCenter));
  let dustMask = smoothstep(0.42, 0.86, dustFilament) * smoothstep(0.14, 0.78, tightArm * 0.7 + broadHalo * 0.3);
  var col = baseVoid + cosmicWeb + nebulaGlow;
  let dustStrength = select(0.34, 0.58 * (0.45 + 0.55 * dustBand), shape == 0u);
  let dustCol = select(vec3<f32>(0.032, 0.022, 0.018), vec3<f32>(0.11, 0.042, 0.024), shape == 0u);
  col = mix(col, dustCol, clamp(dustMask * dustStrength, 0.0, 0.72));
  if (microDustCarve > 0.002) {
    col = mix(col, vec3<f32>(0.018, 0.013, 0.015), clamp(microDustCarve * 0.78, 0.0, 0.72));
  }

  // Subtle screen-space vignette so edges feel deep and focused
  let uvCenter = in.uv - vec2<f32>(0.5);
  let vig = 1.0 - dot(uvCenter, uvCenter) * 0.35;
  col = col * vig;

  // Per-pixel PCG triangular dither to eliminate 8-bit banding on dark cosmic gradients
  let px = vec2<u32>(in.pos.xy);
  var h = px.x * 1664525u + px.y * 1013904223u + 1013904223u;
  h = (h ^ (h >> 16u)) * 2246822519u;
  h = (h ^ (h >> 13u)) * 3266489917u;
  h = h ^ (h >> 16u);
  let n1 = f32(h & 0xffffu) / 65535.0;
  let n2 = f32(h >> 16u) / 65535.0;
  let tri = (n1 + n2 - 1.0) * (1.25 / 255.0);
  col = clamp(col + vec3<f32>(tri), vec3<f32>(0.0), vec3<f32>(1.0));

  return vec4<f32>(col, 1.0);
}
`;

const BG_STARS_WGSL =
  COMMON_WGSL +
  /* wgsl */ `
struct BgOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) radiusPx: f32,
  @location(2) alpha: f32,
  @location(3) color: vec3<f32>,
  @location(4) sparkle: f32,
  @location(5) quadRad: f32,
};

fn spectralTint(t: f32) -> vec3<f32> {
  if (t < 0.32) {
    return mix(vec3<f32>(0.64, 0.80, 1.0), vec3<f32>(0.88, 0.94, 1.0), t / 0.32);
  } else if (t < 0.68) {
    return mix(vec3<f32>(0.88, 0.94, 1.0), vec3<f32>(1.0, 0.96, 0.86), (t - 0.32) / 0.36);
  }
  return mix(vec3<f32>(1.0, 0.96, 0.86), vec3<f32>(1.0, 0.78, 0.56), (t - 0.68) / 0.32);
}

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @location(0) star0: vec4<f32>, // [normX, normY, radiusPx, alpha]
  @location(1) star1: vec4<f32>, // [depth, temp, phase, pad]
) -> BgOut {
  let depth = star1.x;
  let vw = max(1.0, cam.viewportW);
  let vh = max(1.0, cam.viewportH);

  // Seamless parallax pan + gentle zoom depth expansion
  let zoomDelta = log2(max(0.5, cam.zoom));
  let zoomScale = 1.0 + zoomDelta * depth * 0.22;
  let centered = (star0.xy - vec2<f32>(0.5)) * zoomScale + vec2<f32>(0.5);
  let panShift = vec2<f32>(cam.panX / vw, cam.panY / vh) * depth;
  let wrapped = fract(centered + panShift + vec2<f32>(100.0));

  let center = wrapped * vec2<f32>(vw, vh);
  let rad = star0.z * (0.9 + 0.14 * clamp(zoomDelta, -0.5, 2.5) * depth);
  let hasSparkle = select(0.0, 1.0, cam.diffractionMode > 0.5 && depth > 0.22 && star0.z > 1.75);
  let spikeMult = select(2.9, select(5.8, 7.6, cam.diffractionMode > 1.5), hasSparkle > 0.5);
  let quadHalf = max(2.8, rad * spikeMult);
  let corner = QUAD[vid];
  let localPx = corner * quadHalf;

  let twinkle = 0.82 + 0.18 * sin(cam.timeSec * (1.1 + depth * 2.6) + star1.z);

  var out: BgOut;
  out.pos = screenToClip(center + localPx);
  out.localPx = localPx;
  out.radiusPx = rad;
  out.alpha = star0.w * twinkle;
  out.color = spectralTint(star1.y);
  out.sparkle = hasSparkle;
  out.quadRad = quadHalf;
  return out;
}

@fragment
fn fs_main(in: BgOut) -> @location(0) vec4<f32> {
  let d = length(in.localPx);
  if (d >= in.quadRad) {
    discard;
  }
  let r = max(0.45, in.radiusPx);
  let core = exp(-(d * d) / (r * r * 0.65));
  let halo = exp(-d / (r * 1.15)) * 0.32;
  var rgb = mix(in.color, vec3<f32>(1.0), clamp(core * 0.6, 0.0, 0.6));
  var intensity = core + halo;

  if (in.sparkle > 0.5 && cam.diffractionMode > 0.5) {
    let spk = evalDiffractionSpikes(in.localPx, r * select(3.2, 4.5, cam.diffractionMode > 1.5), cam.diffractionMode);
    let spkLum = max(spk.r, max(spk.g, spk.b));
    intensity = intensity + spkLum * 0.85;
    rgb = mix(rgb, mix(in.color, vec3<f32>(1.0), 0.45) * spk / max(0.001, spkLum), clamp(spkLum * 0.85, 0.0, 0.85));
  }

  let edgeFade = 1.0 - smoothstep(in.quadRad * 0.56, in.quadRad * 0.98, d);
  let a = clamp(intensity * edgeFade * in.alpha, 0.0, 1.0);
  if (a < 0.008) {
    discard;
  }
  return vec4<f32>(rgb, a);
}
`;

const PLANETARY_NEBULA_WGSL =
  COMMON_WGSL +
  /* wgsl */ `
struct PNebOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,         // rotated local quad coord in [-1..1]
  @location(1) pxRad: f32,
  @location(2) kind: f32,             // 0=Ring/Helix, 1=Bipolar/Dumbbell, 2=CatEye/Shells, 3=Torn SNR
  @location(3) hasCore: f32,          // 1.0 = central white dwarf, 0.0 = disrupted / empty core
  @location(4) paletteVar: f32,
  @location(5) seed: f32,
};

fn pnMod289_3(x: vec3<f32>) -> vec3<f32> {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

fn pnMod289_2(x: vec2<f32>) -> vec2<f32> {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

fn pnPermute3(x: vec3<f32>) -> vec3<f32> {
  return pnMod289_3(((x * 34.0) + vec3<f32>(1.0)) * x);
}

fn pnNoise(v: vec2<f32>) -> f32 {
  let C = vec4<f32>(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  var i = floor(v + vec2<f32>(dot(v, C.yy)));
  let x0 = v - i + vec2<f32>(dot(i, C.xx));
  let i1 = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), x0.x > x0.y);
  var x12 = x0.xyxy + C.xxzz;
  x12 = vec4<f32>(x12.xy - i1, x12.zw);
  i = pnMod289_2(i);
  let p = pnPermute3(
    pnPermute3(vec3<f32>(i.y) + vec3<f32>(0.0, i1.y, 1.0))
      + vec3<f32>(i.x) + vec3<f32>(0.0, i1.x, 1.0),
  );
  var m = max(vec3<f32>(0.5) - vec3<f32>(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), vec3<f32>(0.0));
  m = m * m;
  m = m * m;
  let x = 2.0 * fract(p * C.www) - vec3<f32>(1.0);
  let h = abs(x) - vec3<f32>(0.5);
  let ox = floor(x + vec3<f32>(0.5));
  let a0 = x - ox;
  m = m * (vec3<f32>(1.79284291400159) - 0.85373472095314 * (a0 * a0 + h * h));
  let g = vec3<f32>(
    a0.x * x0.x + h.x * x0.y,
    a0.y * x12.x + h.y * x12.y,
    a0.z * x12.z + h.z * x12.w,
  );
  return 0.5 + 0.5 * clamp(130.0 * dot(m, g), -1.0, 1.0);
}

fn pnFbm4(p0: vec2<f32>) -> f32 {
  var p = p0;
  var v = 0.0;
  var a = 0.52;
  var norm = 0.0;
  let rot = mat2x2<f32>(0.80, -0.60, 0.60, 0.80);
  for (var i: u32 = 0u; i < 4u; i = i + 1u) {
    v = v + a * pnNoise(p);
    norm = norm + a;
    p = rot * p * 2.06 + vec2<f32>(5.7, -4.3);
    a = a * 0.52;
  }
  return v / max(0.001, norm);
}

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @location(0) a0: vec4<f32>, // [worldX, worldY, radiusWorld, angle]
  @location(1) a1: vec4<f32>, // [kind, hasCore, paletteVar, seed]
) -> PNebOut {
  var out: PNebOut;
  let centerPx = worldToScreen(a0.xy);
  let pxRad = a0.z * cam.scale;

  // Vertex-stage frustum & macro-LOD culling (0 fragment cost when zoomed out or off-screen)
  if (
    pxRad < 6.0 ||
    cam.zoom < 2.2 ||
    centerPx.x + pxRad < 0.0 ||
    centerPx.x - pxRad > cam.viewportW ||
    centerPx.y + pxRad < 0.0 ||
    centerPx.y - pxRad > cam.viewportH
  ) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uv = vec2<f32>(0.0);
    out.pxRad = 0.0;
    out.kind = 0.0;
    out.hasCore = 0.0;
    out.paletteVar = 0.0;
    out.seed = 0.0;
    return out;
  }

  let corner = QUAD[vid];
  let c = cos(a0.w);
  let s = sin(a0.w);
  let rotCorner = vec2<f32>(corner.x * c - corner.y * s, corner.x * s + corner.y * c);

  out.pos = screenToClip(centerPx + rotCorner * pxRad);
  out.uv = corner;
  out.pxRad = pxRad;
  out.kind = a1.x;
  out.hasCore = a1.y;
  out.paletteVar = a1.z;
  out.seed = a1.w;
  return out;
}

@fragment
fn fs_main(in: PNebOut) -> @location(0) vec4<f32> {
  let rRaw = length(in.uv);
  if (rRaw >= 1.0) {
    discard;
  }

  // Smooth fade-in only at close zoom (completely invisible in macro/mid galaxy view!)
  let zoomVis = smoothstep(6.5, 24.0, in.pxRad) * smoothstep(2.2, 5.2, cam.zoom);
  if (zoomVis < 0.004) {
    discard;
  }

  let sOff = vec2<f32>(in.seed * 7.31, in.seed * -5.17);
  let nBroad = pnFbm4(in.uv * 3.1 + sOff);
  let nFine = pnFbm4(in.uv * 7.4 - sOff * 0.7 + vec2<f32>(nBroad * 0.45));
  let turb = (nBroad - 0.5) * 0.16 + (nFine - 0.5) * 0.08;
  let wispy = smoothstep(0.24, 0.84, nBroad * 0.55 + nFine * 0.45);
  let edgeFade = 1.0 - smoothstep(0.68, 0.98, rRaw);

  // Spectral palette variations (O-III teal/cyan, H-alpha crimson, N-II/S-II amber-gold, He-II sapphire)
  var innerCol = vec3<f32>(0.14, 0.78, 0.86);   // O-III cyan-teal
  var midCol = vec3<f32>(0.88, 0.64, 0.24);     // transition gold-amber
  var outerCol = vec3<f32>(0.90, 0.22, 0.36);   // H-alpha crimson
  if (in.paletteVar > 0.66) {
    innerCol = vec3<f32>(0.24, 0.62, 0.98);     // sapphire-blue ionized core
    midCol = vec3<f32>(0.62, 0.32, 0.88);       // violet-magenta transition
    outerCol = vec3<f32>(0.94, 0.36, 0.26);     // warm orange-red outer shell
  } else if (in.paletteVar > 0.33) {
    innerCol = vec3<f32>(0.16, 0.86, 0.64);     // emerald-mint O-III
    midCol = vec3<f32>(0.36, 0.72, 0.92);       // sky-cyan veil
    outerCol = vec3<f32>(0.86, 0.24, 0.48);     // rose-crimson rim
  }

  let kind = u32(round(in.kind));
  var col = vec3<f32>(0.0);

  if (kind == 0u) {
    // 0: Ring / Helix Nebula (M57 / NGC 7293 "Eye of God")
    let p = in.uv * vec2<f32>(1.0, 1.22);
    let ang = atan2(p.y, p.x);
    let radialStreaks = 0.72 + 0.28 * pnNoise(vec2<f32>(ang * 5.5 + in.seed, length(p) * 3.5));
    let r = length(p) + turb * 0.75;
    let outerRing = exp(-pow((r - 0.56) / 0.14, 2.0)) * (0.58 + 0.52 * wispy) * radialStreaks;
    let midRing = exp(-pow((r - 0.44) / 0.12, 2.0)) * (0.55 + 0.45 * nFine);
    let innerFill = exp(-pow(r / 0.40, 2.0)) * (0.34 + 0.30 * nBroad);
    col = innerCol * innerFill * 0.62 + midCol * midRing * 0.58 + outerCol * outerRing * 0.82;
  } else if (kind == 1u) {
    // 1: Bipolar / Dumbbell / Butterfly Nebula (M27 / NGC 6302)
    let p = in.uv;
    let l1 = length((p - vec2<f32>(0.30, 0.0)) * vec2<f32>(1.15, 0.86)) + turb * 0.7;
    let l2 = length((p + vec2<f32>(0.30, 0.0)) * vec2<f32>(1.15, 0.86)) + turb * 0.7;
    let lobeShell = (exp(-pow((l1 - 0.32) / 0.12, 2.0)) + exp(-pow((l2 - 0.32) / 0.12, 2.0))) * (0.55 + 0.55 * wispy);
    let lobeGlow = (exp(-l1 * l1 * 5.5) + exp(-l2 * l2 * 5.5)) * (0.42 + 0.36 * nBroad);
    let waist = exp(-p.x * p.x * 28.0) * exp(-p.y * p.y * 8.0) * (0.5 + 0.5 * nFine);
    col = innerCol * lobeGlow * 0.56 + outerCol * lobeShell * 0.74 + midCol * waist * 0.55;
  } else if (kind == 2u) {
    // 2: Cat's Eye / Concentric Twisted Shells (NGC 6543)
    let p1 = in.uv * vec2<f32>(1.0, 1.38);
    let p2 = vec2<f32>(in.uv.x * 0.78 - in.uv.y * 0.62, in.uv.x * 0.62 + in.uv.y * 0.78) * vec2<f32>(1.0, 1.32);
    let r1 = length(p1) + turb * 0.6;
    let r2 = length(p2) + turb * 0.6;
    let innerShell = exp(-pow((r1 - 0.30) / 0.085, 2.0)) * (0.65 + 0.45 * nFine);
    let outerShell = exp(-pow((r2 - 0.54) / 0.11, 2.0)) * (0.52 + 0.58 * wispy);
    let coreMist = exp(-rRaw * rRaw * 6.5) * (0.35 + 0.30 * nBroad);
    col = innerCol * (innerShell * 0.85 + coreMist * 0.42) + outerCol * outerShell * 0.72 + midCol * innerShell * outerShell * 0.9;
  } else {
    // 3: Torn Supernova Remnant (disrupted shell, NO central star — Veil / SN 1006 / Cas A)
    let p = in.uv * vec2<f32>(1.0, 1.08);
    let ang = atan2(p.y, p.x);
    // Asymmetric blowout gaps where the blast tore open the shell
    let gap1 = smoothstep(-0.35, 0.55, sin(ang + in.seed * 2.1));
    let gap2 = smoothstep(-0.55, 0.40, cos(ang * 2.0 - in.seed * 1.3));
    let blowout = clamp(gap1 * 0.75 + gap2 * 0.45, 0.08, 1.0);
    let r = length(p) + (nBroad - 0.5) * 0.24 + (nFine - 0.5) * 0.12;
    let shockFront = exp(-pow((r - 0.56) / 0.10, 2.0)) * blowout * smoothstep(0.20, 0.82, nFine);
    let trailingWisp = exp(-pow((r - 0.45) / 0.16, 2.0)) * blowout * smoothstep(0.28, 0.86, nBroad) * 0.55;
    // Empty dark cavity inside the blast wave
    let cavity = smoothstep(0.18, 0.42, rRaw);
    col = (innerCol * shockFront * 0.72 + outerCol * (shockFront * 0.52 + trailingWisp * 0.68) + midCol * shockFront * nFine * 0.42) * cavity;
  }

  // Optional central white dwarf / hot remnant star (only when star was NOT disrupted!)
  if (in.hasCore > 0.5) {
    let pxDist = rRaw * in.pxRad;
    let wdCore = exp(-(pxDist * pxDist) / 2.2) * 1.15;
    let wdHalo = exp(-pxDist / 3.8) * 0.32;
    let spkVis = smoothstep(14.0, 42.0, in.pxRad);
    let spkCol = evalDiffractionSpikes(in.uv * in.pxRad, max(8.0, in.pxRad * 0.34), cam.diffractionMode) * 0.65 * spkVis;
    col = col + vec3<f32>(0.78, 0.92, 1.0) * (wdCore + wdHalo) + vec3<f32>(0.82, 0.94, 1.0) * spkCol;
  }

  // Soft controlled intensity so stars, fleets & scanner fields remain crystal clear
  let finalRgb = col * edgeFade * zoomVis * 0.56;
  let lum = max(finalRgb.r, max(finalRgb.g, finalRgb.b));
  if (lum < 0.003) {
    discard;
  }
  return vec4<f32>(finalRgb, 1.0);
}
`;

const SIGNAL_FIELD_WGSL =
  COMMON_WGSL +
  /* wgsl */ `
struct SignalVertOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) empIdx: f32,
  @location(2) strength: f32,
};

struct SignalFragOut {
  @location(0) f0: vec4<f32>, // empires 0..3 scanner
  @location(1) f1: vec4<f32>, // empires 4..5 scanner (.rg), empires 4..5 jammer (.ba)
  @location(2) j0: vec4<f32>, // empires 0..3 jammer
};

@vertex
fn vs_signal(
  @builtin(vertex_index) vid: u32,
  @location(0) worldPos: vec2<f32>,
  @location(1) meta0: vec4<f32>, // [owner, factories, hab, flags(bit0=gate, bit1=ecm)]
) -> SignalVertOut {
  var out: SignalVertOut;
  let ownerU = u32(round(meta0.x));
  if (ownerU == 0u || ownerU > 6u) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uv = vec2<f32>(0.0);
    out.empIdx = -1.0;
    out.strength = 0.0;
    return out;
  }

  let empIdx = ownerU - 1u;
  if ((fieldCfg.empireMask & (1u << empIdx)) == 0u) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uv = vec2<f32>(0.0);
    out.empIdx = -1.0;
    out.strength = 0.0;
    return out;
  }

  let rad = empRanges.ranges[ownerU].x * cam.scale;
  let center = worldToScreen(worldPos);
  if (
    rad < 1.5 ||
    center.x + rad < 0.0 ||
    center.x - rad > cam.viewportW ||
    center.y + rad < 0.0 ||
    center.y - rad > cam.viewportH
  ) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uv = vec2<f32>(0.0);
    out.empIdx = -1.0;
    out.strength = 0.0;
    return out;
  }

  let corner = QUAD[vid];
  out.pos = screenToClip(center + corner * rad);
  out.uv = corner;
  out.empIdx = f32(empIdx);
  out.strength = 1.0;
  return out;
}

@vertex
fn vs_jammer(
  @builtin(vertex_index) vid: u32,
  @location(0) worldPos: vec2<f32>,
  @location(1) meta0: vec4<f32>, // [owner, factories, hab, flags(bit0=gate, bit1=ecm)]
) -> SignalVertOut {
  var out: SignalVertOut;
  let ownerU = u32(round(meta0.x));
  let flags = u32(round(meta0.w));
  if (ownerU == 0u || ownerU > 6u || (flags & 2u) == 0u) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uv = vec2<f32>(0.0);
    out.empIdx = -1.0;
    out.strength = 0.0;
    return out;
  }

  let empIdx = ownerU - 1u;
  let ecmRange = empRanges.ranges[ownerU].z;
  let ecmStrength = empRanges.ranges[ownerU].w;
  let rad = ecmRange * cam.scale;
  let center = worldToScreen(worldPos);
  if (
    ecmStrength <= 0.001 ||
    rad < 1.5 ||
    center.x + rad < 0.0 ||
    center.x - rad > cam.viewportW ||
    center.y + rad < 0.0 ||
    center.y - rad > cam.viewportH
  ) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uv = vec2<f32>(0.0);
    out.empIdx = -1.0;
    out.strength = 0.0;
    return out;
  }

  let corner = QUAD[vid];
  out.pos = screenToClip(center + corner * rad);
  out.uv = corner;
  out.empIdx = f32(empIdx);
  out.strength = ecmStrength;
  return out;
}

@fragment
fn fs_signal(in: SignalVertOut) -> SignalFragOut {
  let d = length(in.uv);
  if (d >= 1.0 || in.empIdx < -0.5) {
    discard;
  }
  let s = max(0.0, 1.0 - d);
  let emp = u32(round(in.empIdx));

  var f0 = vec4<f32>(0.0);
  var f1 = vec4<f32>(0.0);
  if (emp == 0u) {
    f0.r = s;
  } else if (emp == 1u) {
    f0.g = s;
  } else if (emp == 2u) {
    f0.b = s;
  } else if (emp == 3u) {
    f0.a = s;
  } else if (emp == 4u) {
    f1.r = s;
  } else if (emp == 5u) {
    f1.g = s;
  }

  var out: SignalFragOut;
  out.f0 = f0;
  out.f1 = f1;
  out.j0 = vec4<f32>(0.0);
  return out;
}

@fragment
fn fs_jammer(in: SignalVertOut) -> SignalFragOut {
  let d = length(in.uv);
  if (d >= 1.0 || in.empIdx < -0.5) {
    discard;
  }
  let j = max(0.0, 1.0 - d) * in.strength;
  let emp = u32(round(in.empIdx));

  var f1 = vec4<f32>(0.0);
  var j0 = vec4<f32>(0.0);
  if (emp == 0u) {
    j0.r = j;
  } else if (emp == 1u) {
    j0.g = j;
  } else if (emp == 2u) {
    j0.b = j;
  } else if (emp == 3u) {
    j0.a = j;
  } else if (emp == 4u) {
    f1.b = j;
  } else if (emp == 5u) {
    f1.a = j;
  }

  var out: SignalFragOut;
  out.f0 = vec4<f32>(0.0);
  out.f1 = f1;
  out.j0 = j0;
  return out;
}
`;

const SIGNAL_COMPOSITE_WGSL =
  COMMON_WGSL +
  /* wgsl */ `
@group(1) @binding(0) var signalTex0: texture_2d<f32>;
@group(1) @binding(1) var signalTex1: texture_2d<f32>;
@group(1) @binding(2) var fieldSampler: sampler;
@group(1) @binding(3) var jamTex0: texture_2d<f32>;

struct FullscreenOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) vid: u32) -> FullscreenOut {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  let p = pos[vid];
  var out: FullscreenOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn sampleSignals(uv: vec2<f32>) -> array<f32, 6> {
  let raw0 = textureSampleLevel(signalTex0, fieldSampler, uv, 0.0);
  let raw1 = textureSampleLevel(signalTex1, fieldSampler, uv, 0.0);
  let jam0 = textureSampleLevel(jamTex0, fieldSampler, uv, 0.0);
  var raw = array<f32, 6>(raw0.r, raw0.g, raw0.b, raw0.a, raw1.r, raw1.g);
  var jam = array<f32, 6>(jam0.r, jam0.g, jam0.b, jam0.a, raw1.b, raw1.a);

  var out: array<f32, 6>;
  for (var i: u32 = 0u; i < 6u; i = i + 1u) {
    let enabled = (fieldCfg.empireMask & (1u << i)) != 0u;
    // Faction-aware ECM: jammer of empire E never suppresses E, only enemy empires
    var enemyJam: f32 = 0.0;
    for (var j: u32 = 0u; j < 6u; j = j + 1u) {
      if (j != i) {
        enemyJam = max(enemyJam, jam[j]);
      }
    }
    out[i] = select(0.0, max(0.0, clamp(raw[i], 0.0, 1.0) - enemyJam), enabled);
  }
  return out;
}

@fragment
fn fs_composite(in: FullscreenOut) -> @location(0) vec4<f32> {
  // Smooth 5-tap prefilter (1.5 px) + wide central-difference gradient (3.5 px):
  // eliminates rgba16float quantization staircases at extreme zoom (10x-40x)
  // while keeping V-fold-free gradients on A = B equilibrium seams.
  const FILTER_PX: f32 = 1.5;
  const GRAD_PX: f32 = 3.5;
  let invW = 1.0 / max(1.0, cam.viewportW);
  let invH = 1.0 / max(1.0, cam.viewportH);

  let fDx = vec2<f32>(FILTER_PX * invW, 0.0);
  let fDy = vec2<f32>(0.0, FILTER_PX * invH);
  let gDx = vec2<f32>(GRAD_PX * invW, 0.0);
  let gDy = vec2<f32>(0.0, GRAD_PX * invH);

  var sigC = sampleSignals(in.uv);
  var sigFR = sampleSignals(in.uv + fDx);
  var sigFL = sampleSignals(in.uv - fDx);
  var sigFU = sampleSignals(in.uv + fDy);
  var sigFD = sampleSignals(in.uv - fDy);

  var sigGR = sampleSignals(in.uv + gDx);
  var sigGL = sampleSignals(in.uv - gDx);
  var sigGU = sampleSignals(in.uv + gDy);
  var sigGD = sampleSignals(in.uv - gDy);

  var sig: array<f32, 6>;
  var gradX: array<f32, 6>;
  var gradY: array<f32, 6>;
  let invSpan = 1.0 / (2.0 * GRAD_PX);
  for (var i: u32 = 0u; i < 6u; i = i + 1u) {
    sig[i] = (sigC[i] * 2.0 + sigFR[i] + sigFL[i] + sigFU[i] + sigFD[i]) * (1.0 / 6.0);
    gradX[i] = (sigGR[i] - sigGL[i]) * invSpan;
    gradY[i] = (sigGU[i] - sigGD[i]) * invSpan;
  }

  var top1Val: f32 = 0.0;
  var top1Idx: u32 = 0u;
  var top2Val: f32 = 0.0;
  var top2Idx: u32 = 0u;

  for (var i: u32 = 0u; i < 6u; i = i + 1u) {
    let v = sig[i];
    if (v > top1Val) {
      top2Val = top1Val;
      top2Idx = top1Idx;
      top1Val = v;
      top1Idx = i;
    } else if (v > top2Val) {
      top2Val = v;
      top2Idx = i;
    }
  }

  const THRESH: f32 = 0.015;

  let g1 = max(length(vec2<f32>(gradX[top1Idx], gradY[top1Idx])), 2e-5);
  let g2 = max(length(vec2<f32>(gradX[top2Idx], gradY[top2Idx])), 2e-5);
  let dist1Px = (top1Val - THRESH) / g1;
  let dist2Px = (top2Val - THRESH) / g2;

  let inside1 = smoothstep(-0.75, 0.75, dist1Px);
  let inside2 = smoothstep(-0.75, 0.75, dist2Px);

  // Fill strictly from top1 (zero RGB mixing) with restrained translucent veil so the galaxy shines through
  let top1Col = empireColor(f32(top1Idx + 1u));
  let baseTint = smoothstep(0.0, 0.08, top1Val) * 0.032;
  // The signal is the max of per-planet cones, so its slope breaks where two cones meet and the
  // glow shows ridges ("waves"). The glow (only) uses a wider 8-tap average of the same empire's
  // signal; contours and borders keep the sharp value.
  const GLOW_R: f32 = 10.0;
  let gx = GLOW_R * invW;
  let gy = GLOW_R * invH;
  var glowSum = top1Val * 2.0;
  var gOff = array<vec2<f32>, 8>(
    vec2<f32>(gx, 0.0), vec2<f32>(-gx, 0.0), vec2<f32>(0.0, gy), vec2<f32>(0.0, -gy),
    vec2<f32>(0.7071 * gx, 0.7071 * gy), vec2<f32>(-0.7071 * gx, 0.7071 * gy),
    vec2<f32>(0.7071 * gx, -0.7071 * gy), vec2<f32>(-0.7071 * gx, -0.7071 * gy),
  );
  for (var k: u32 = 0u; k < 8u; k = k + 1u) {
    var gs = sampleSignals(in.uv + gOff[k]);
    glowSum = glowSum + gs[top1Idx];
  }
  let glowVal = glowSum * 0.1;
  let radialGlow = pow(glowVal, 2.3) * 0.28;
  var fillA = inside1 * clamp(baseTint + radialGlow, 0.0, 0.38);

  // Equilibrium line (A = B): wide central-difference gradient with fixed (top1Idx, top2Idx)
  if (fieldCfg.eqMode == 0u && top2Val > 0.001) {
    let diffR = sigGR[top1Idx] - sigGR[top2Idx];
    let diffL = sigGL[top1Idx] - sigGL[top2Idx];
    let diffU = sigGU[top1Idx] - sigGU[top2Idx];
    let diffD = sigGD[top1Idx] - sigGD[top2Idx];
    let eqGradLen = length(vec2<f32>(diffR - diffL, diffU - diffD) * invSpan);
    if (eqGradLen >= 2e-5) {
      let eqDistPx = (top1Val - top2Val) / eqGradLen;
      let gapMask = smoothstep(0.55, 1.85, eqDistPx);
      fillA = fillA * mix(1.0, gapMask, inside2);
    }
  }

  // Dither the soft fill: on the dark background an 8-bit target leaves visible bands in the
  // radial glow. Static interleaved-gradient noise of about one output step hides them.
  if (fillA > 0.003) {
    // Triangular noise (sum of two decorrelated patterns, range -1..1) of one 8-bit step on the
    // brightest channel: breaks the 1-level staircases into an invisible grain.
    // Integer hash (PCG-style) per pixel: unstructured white noise, unlike gradient noise which
    // leaves a faint diagonal hatch.
    let px = vec2<u32>(in.pos.xy);
    var h = px.x * 1664525u + px.y * 1013904223u + 374761393u;
    h = (h ^ (h >> 16u)) * 2246822519u;
    h = (h ^ (h >> 13u)) * 3266489917u;
    h = h ^ (h >> 16u);
    let n1 = f32(h & 0xffffu) / 65535.0;
    let n2 = f32(h >> 16u) / 65535.0;
    let tri = n1 + n2 - 1.0;
    let peak = max(max(top1Col.r, top1Col.g), max(top1Col.b, 0.2));
    fillA = clamp(fillA + tri * (1.5 / 255.0) / peak, 0.0, 1.0);
  }

  var outRgb = top1Col;
  var outA = fillA;

  // Antialiased ~1 px range contours using the same smooth central-difference gradients
  if (fieldCfg.contourMode != 0u && fieldCfg.contourOpacity > 0.001) {
    if (fieldCfg.contourMode == 1u) {
      // Outer only: draw contour only where zone meets empty space
      let hasSig1 = smoothstep(0.003, 0.015, top1Val);
      let line1 = (1.0 - smoothstep(0.42, 1.32, abs(dist1Px))) * hasSig1;
      let outerMask = 1.0 - smoothstep(-0.5, 1.0, dist2Px);
      let cA = line1 * outerMask * fieldCfg.contourOpacity;
      if (cA > 0.001) {
        let combA = cA + outA * (1.0 - cA);
        outRgb = (top1Col * cA + outRgb * outA * (1.0 - cA)) / max(0.001, combA);
        outA = combA;
      }
    } else {
      // Subtle / Full everywhere: uniform isoline across entire perimeter for each enabled empire
      var bestA: f32 = 0.0;
      var bestCol = vec3<f32>(0.0);
      for (var i: u32 = 0u; i < 6u; i = i + 1u) {
        let v = sig[i];
        if (v > 0.002) {
          let g = max(length(vec2<f32>(gradX[i], gradY[i])), 2e-5);
          let linePx = abs(v - THRESH) / g;
          let hasSig = smoothstep(0.003, 0.015, v);
          let stroke = (1.0 - smoothstep(0.42, 1.32, linePx)) * hasSig;
          let cA = stroke * fieldCfg.contourOpacity;
          if (cA > bestA + 0.001 || (abs(cA - bestA) <= 0.001 && i == top1Idx && cA > 0.0)) {
            bestA = cA;
            bestCol = empireColor(f32(i + 1u));
          }
        }
      }
      if (bestA > 0.001) {
        let combA = bestA + outA * (1.0 - bestA);
        outRgb = (bestCol * bestA + outRgb * outA * (1.0 - bestA)) / max(0.001, combA);
        outA = combA;
      }
    }
  }

  if (outA < 0.003) {
    discard;
  }
  return vec4<f32>(outRgb, outA);
}
`;

const PLANET_FOW_BINDINGS_WGSL = /* wgsl */ `
@group(1) @binding(0) var signalTex0: texture_2d<f32>;
@group(1) @binding(1) var signalTex1: texture_2d<f32>;
@group(1) @binding(2) var fieldSampler: sampler;

fn isLensActive() -> bool {
  return (fieldCfg.empireMask & 0x8000u) == 0u;
}

fn isPointScanned(worldPos: vec2<f32>) -> bool {
  let sp = worldToScreen(worldPos);
  let uv = sp / vec2<f32>(max(1.0, cam.viewportW), max(1.0, cam.viewportH));
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return false;
  }
  let s0 = textureSampleLevel(signalTex0, fieldSampler, uv, 0.0);
  let s1 = textureSampleLevel(signalTex1, fieldSampler, uv, 0.0);
  let maxSig = max(max(max(s0.r, s0.g), max(s0.b, s0.a)), max(s1.r, s1.g));
  return maxSig > 0.004;
}
`;

const PLANET_CORE_WGSL =
  COMMON_WGSL +
  PLANET_FOW_BINDINGS_WGSL +
  /* wgsl */ `
struct PlanetOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) coreRad: f32,
  @location(2) color: vec3<f32>,
  @location(3) alphaMul: f32,
  @location(4) flags: f32, // bit0 = hasGate, bit2 = hasGarrison
  @location(5) quadRad: f32,
};

fn starHash(p: vec2<f32>) -> vec2<f32> {
  let k = vec2<f32>(0.3183099, 0.3678794);
  let q = p * k + k.yx;
  let h1 = fract(sin(dot(q, vec2<f32>(127.1, 311.7))) * 43758.5453);
  let h2 = fract(sin(dot(q, vec2<f32>(269.5, 183.3))) * 43758.5453);
  return vec2<f32>(h1, h2);
}

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @location(0) worldPos: vec2<f32>,
  @location(1) meta0: vec4<f32>, // [owner, factories, hab, flags]
  @location(2) crustSum: f32,
) -> PlanetOut {
  let owner = meta0.x;
  let ownerU = u32(round(owner));
  let factories = meta0.y;
  let hab = meta0.z;
  let rawFlags = u32(round(meta0.w));
  let inMask = ownerU > 0u && ((fieldCfg.empireMask & (1u << (ownerU - 1u))) != 0u);
  let ownerVisible = ownerU > 0u && (!isLensActive() || inMask || isPointScanned(worldPos));
  let hasGate = ownerVisible && (rawFlags & 1u) != 0u;
  let hasGarrison = ownerVisible && (rawFlags & 4u) != 0u;
  let isUnowned = !ownerVisible;

  var r: f32;
  var col: vec3<f32>;
  var aMul: f32 = 1.0;
  var hasStarSpike = false;

  if (!isUnowned) {
    let lod = clamp((cam.zoom - 1.35) / 2.2, 0.0, 1.0);
    let dense = cam.planetCount >= 1000.0;
    let farR = select(min(4.2, 2.0 + sqrt(max(0.0, factories)) * 0.14), min(2.6, 1.15 + sqrt(max(0.0, factories)) * 0.08), dense);
    let nearR = min(7.5, 2.8 + sqrt(max(0.0, factories)) * 0.24) * cam.denseFactor;
    r = mix(farR, nearR, lod);
    col = empireColor(owner);
  } else {
    // Astronomical star population: power-law luminosity + warm bulge / cool blue spiral arm tints
    let sh = starHash(worldPos);
    let lum = pow(sh.x, 2.7);
    let spikeThresh = select(0.92, 0.962, cam.planetCount >= 2000.0);
    hasStarSpike = cam.diffractionMode > 0.5 && sh.x > spikeThresh;
    let invW = 1.0 / max(1.0, cam.worldW);
    let invH = 1.0 / max(1.0, cam.worldH);
    let relC = vec2<f32>(worldPos.x * invW - 0.5, worldPos.y * invH - 0.5);
    let coreProx = exp(-dot(relC, relC) * 14.0);

    // Warm golden-ivory older population in galactic core; rich sapphire-blue O/B/A in outer arms
    let outerRim = smoothstep(0.18, 0.46, length(relC));
    let tempRoll = clamp(sh.y + coreProx * 0.44 - outerRim * 0.26, 0.0, 1.0);
    if (tempRoll < 0.36) {
      col = mix(vec3<f32>(0.50, 0.76, 1.0), vec3<f32>(0.84, 0.93, 1.0), tempRoll / 0.36);
    } else if (tempRoll < 0.72) {
      col = mix(vec3<f32>(0.84, 0.93, 1.0), vec3<f32>(1.0, 0.94, 0.82), (tempRoll - 0.36) / 0.36);
    } else {
      col = mix(vec3<f32>(1.0, 0.94, 0.82), vec3<f32>(1.0, 0.76, 0.54), (tempRoll - 0.72) / 0.28);
    }

    let ultraDense = clamp(log2(max(1.0, cam.planetCount / 10000.0)) / 3.3219, 0.0, 1.0);
    let isDenseGal = cam.planetCount >= 5000.0;
    if (isDenseGal) {
      // Smoothly transition from far starlight pinpoints to near tactical size as zoom increases,
      // with higher zoom threshold for 50k-100k galaxies so there is NEVER a sudden pop at zoom=4.0.
      let nearStart = mix(3.2, 8.5, ultraDense);
      let nearEnd = mix(7.5, 20.0, ultraDense);
      let nearBlend = smoothstep(nearStart, nearEnd, cam.zoom);

      let crowd = ultraDense * (1.0 - smoothstep(1.4, 9.0, cam.zoom));
      let lumAdj = mix(lum, pow(lum, 1.5), crowd);
      let farR = mix(0.65, 2.15, lumAdj) * mix(1.0, 0.52, crowd);
      let farA = mix(0.28, 0.92, lumAdj * 0.78 + coreProx * 0.22) * mix(1.0, 0.32 + lumAdj * 0.48, crowd);

      let nearR = (1.65 + hab * 1.65 + lum * 1.1) * cam.denseFactor;
      let nearA = min(1.0, 0.34 + crustSum * cam.invCrustNorm * 0.66);

      r = mix(farR, nearR, nearBlend);
      aMul = mix(farA, nearA, nearBlend);
    } else {
      r = (2.2 + hab * 2.2 + lum * 1.4) * cam.denseFactor;
      aMul = min(1.0, 0.34 + crustSum * cam.invCrustNorm * 0.66);
    }
  }

  let basePad = select(r * 1.9 + 2.4, r * 2.35 + 2.2, isUnowned);
  let spikePad = select(0.0, max(12.0, r * select(6.2, 8.6, cam.diffractionMode > 1.5)), hasStarSpike);
  let pad = max(max(basePad, spikePad), select(select(0.0, 5.0, hasGarrison), 5.4, hasGate));
  let quadRad = r + pad;
  let corner = QUAD[vid];
  let center = worldToScreen(worldPos);
  let localPx = corner * quadRad;

  var out: PlanetOut;
  out.pos = screenToClip(center + localPx);
  out.localPx = localPx;
  out.coreRad = r;
  out.color = col;
  out.alphaMul = aMul;
  out.flags = select(0.0, 1.0, hasGate) + select(0.0, 4.0, hasGarrison) + select(0.0, 8.0, isUnowned) + select(0.0, 16.0, hasStarSpike);
  out.quadRad = quadRad;
  return out;
}

@fragment
fn fs_main(in: PlanetOut) -> @location(0) vec4<f32> {
  let dist = length(in.localPx);
  if (dist >= in.quadRad) {
    discard;
  }
  let fl = u32(round(in.flags));
  let edgeFade = 1.0 - smoothstep(in.quadRad * 0.56, in.quadRad * 0.98, dist);

  // Unowned stars: soft astronomical starlight core + gentle exponential halo (+ optional telescope diffraction spikes)
  if ((fl & 8u) != 0u) {
    let r = max(0.55, in.coreRad);
    let core = exp(-(dist * dist) / (r * r * 0.82));
    let halo = exp(-dist / (r * 1.45)) * 0.34;
    var intensity = core + halo;
    var rgb = mix(in.color, vec3<f32>(1.0, 0.99, 0.98), clamp(core * 0.62, 0.0, 0.62));
    if ((fl & 16u) != 0u && cam.diffractionMode > 0.5) {
      let spkLen = max(8.0, in.quadRad * 0.58);
      let spk = evalDiffractionSpikes(in.localPx, spkLen, cam.diffractionMode);
      let spkLum = max(spk.r, max(spk.g, spk.b));
      intensity = intensity + spkLum * 0.92;
      let spkTint = mix(in.color, vec3<f32>(1.0), 0.38) * spk / max(0.001, spkLum);
      rgb = mix(rgb, spkTint, clamp(spkLum * 0.9, 0.0, 0.9));
    }
    let alpha = clamp(intensity * edgeFade * in.alphaMul, 0.0, 1.0);
    if (alpha < 0.008) {
      discard;
    }
    return vec4<f32>(rgb, alpha);
  }

  // Colonized systems with smooth zoom LOD:
  // - Macro galaxy view: pure jewel-like starlight gently tinted with empire color (preserves Hubble beauty!)
  // - Zoomed-in tactical view: crisp ownership ring, Stargate ring & garrison pip fade in smoothly
  let tacticalLod = smoothstep(1.4, 3.2, cam.zoom);
  let starR = max(0.85, in.coreRad * mix(0.72, 0.44, tacticalLod));
  let starCore = exp(-(dist * dist) / (starR * starR * 0.85));
  let corona = exp(-dist / max(1.1, in.coreRad * mix(1.05, 0.85, tacticalLod))) * mix(0.36, 0.42, tacticalLod);
  let ownRing = (1.0 - smoothstep(0.42, 1.10, abs(dist - in.coreRad))) * 0.78 * tacticalLod;

  var alpha = clamp(max((starCore + corona) * edgeFade, ownRing), 0.0, 1.0) * in.alphaMul;
  let tintMix = mix(0.58, 0.72, tacticalLod);
  let starCol = mix(in.color, vec3<f32>(1.0, 0.99, 0.96), clamp(starCore * tintMix + (1.0 - tacticalLod) * 0.22, 0.0, 0.82));
  var rgb = mix(starCol, in.color * 1.10, clamp(ownRing * 0.85, 0.0, 0.85));

  if ((fl & 1u) != 0u) {
    let gateVis = smoothstep(1.15, 2.6, cam.zoom);
    if (gateVis > 0.01) {
      let ringDist = abs(dist - (in.coreRad + 2.6));
      let ringAlpha = (1.0 - smoothstep(0.48, 1.20, ringDist)) * gateVis * 0.88;
      if (ringAlpha > 0.01) {
        let gateCol = vec3<f32>(0.133, 0.827, 0.933);
        let outA = ringAlpha + alpha * (1.0 - ringAlpha);
        rgb = (gateCol * ringAlpha + rgb * alpha * (1.0 - ringAlpha)) / max(0.001, outA);
        alpha = outA;
      }
    }
  }

  // Subtle orbital garrison pip at top-right rim of the star (fades in when zooming in)
  if ((fl & 4u) != 0u) {
    let pipVis = smoothstep(1.3, 2.6, cam.zoom);
    if (pipVis > 0.01) {
      let pipOffset = (in.coreRad + 2.0) * 0.7071;
      let pipCenter = vec2<f32>(pipOffset, -pipOffset);
      let pipD = length(in.localPx - pipCenter);
      let pipBorder = (1.0 - smoothstep(1.7, 2.3, pipD)) * pipVis;
      let pipCore = 1.0 - smoothstep(0.9, 1.4, pipD);
      if (pipBorder > 0.01) {
        let pipCol = mix(vec3<f32>(0.05, 0.09, 0.16), vec3<f32>(0.95, 0.98, 1.0), pipCore);
        let outA = pipBorder + alpha * (1.0 - pipBorder);
        rgb = (pipCol * pipBorder + rgb * alpha * (1.0 - pipBorder)) / max(0.001, outA);
        alpha = outA;
      }
    }
  }

  if (alpha < 0.01) {
    discard;
  }
  return vec4<f32>(rgb, alpha);
}
`;

const DEBRIS_WGSL =
  COMMON_WGSL +
  PLANET_FOW_BINDINGS_WGSL +
  /* wgsl */ `
struct DebrisOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) glowTier: f32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @location(0) debrisData: vec3<f32>,
) -> DebrisOut {
  if (isLensActive() && !isPointScanned(debrisData.xy)) {
    var emptyOut: DebrisOut;
    emptyOut.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    emptyOut.localPx = vec2<f32>(0.0);
    emptyOut.glowTier = 0.0;
    return emptyOut;
  }
  // Smooth log-tier glow (0.0 for <50 kT, ~0.45 for 500 kT, ~0.8 for 3000 kT, 1.0 for >=10000 kT)
  let totalKt = max(debrisData.z, 1.0);
  let glowTier = clamp((log2(totalKt) - 4.5) / 9.0, 0.0, 1.0);
  let quadHalf = mix(9.0, 18.0, glowTier);
  let corner = QUAD[vid];
  let localPx = corner * quadHalf;
  let center = worldToScreen(debrisData.xy);
  var out: DebrisOut;
  out.pos = screenToClip(center + localPx);
  out.localPx = localPx;
  out.glowTier = glowTier;
  return out;
}

@fragment
fn fs_main(in: DebrisOut) -> @location(0) vec4<f32> {
  // Keep 4-point ✦ sparkle crisp at a readable base size; scale luminous glow halo by mass tier
  let p = abs(in.localPx);
  let d = length(p);
  let tier = in.glowTier;
  let starScale = mix(1.0, 1.25, tier);
  let sp = p / starScale;
  let starDist = pow(max(sp.x, 0.0001), 0.58) + pow(max(sp.y, 0.0001), 0.58);
  let star = 1.0 - smoothstep(2.45, 3.05, starDist);
  let core = 1.0 - smoothstep(0.6, mix(2.0, 3.2, tier), d);

  let haloDecay = mix(0.42, 0.16, tier);
  let haloStrength = mix(0.24, 0.78, tier);
  let halo = exp(-d * haloDecay) * haloStrength;
  let alpha = clamp(max(star * mix(0.84, 1.0, tier), halo), 0.0, 1.0);
  if (alpha < 0.02) {
    discard;
  }
  let dimViolet = vec3<f32>(0.68, 0.46, 0.94);
  let richViolet = vec3<f32>(0.82, 0.56, 1.0);
  let coreWhite = vec3<f32>(1.0, 0.96, 1.0);
  let baseCol = mix(dimViolet, richViolet, tier);
  let rgb = mix(baseCol, coreWhite, clamp(core * mix(0.65, 1.0, tier), 0.0, 1.0));
  return vec4<f32>(rgb, alpha);
}
`;

const FLEET_LINES_WGSL =
  COMMON_WGSL +
  PLANET_FOW_BINDINGS_WGSL +
  /* wgsl */ `
struct LineOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec4<f32>,
  @location(1) worldPos: vec2<f32>,
  @location(2) ownFleet: f32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @location(0) pos: vec2<f32>,
  @location(1) targetPos: vec2<f32>,
  @location(2) fleetInfo: vec3<f32>, // [emp, typeCode, flags]
) -> LineOut {
  let worldP = select(pos, targetPos, vid == 1u);
  let flags = u32(fleetInfo.z);
  let fType = u32(round(fleetInfo.y));
  let empU = u32(round(fleetInfo.x));
  let inMask = empU > 0u && ((fieldCfg.empireMask & (1u << (empU - 1u))) != 0u);
  let fleetVisible = !isLensActive() || inMask || isPointScanned(pos);

  // Skip trajectory lines for orbiting/docked fleets or fleets hidden outside active scanner lens
  if ((flags & 4u) != 0u || !fleetVisible) {
    var emptyOut: LineOut;
    emptyOut.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    emptyOut.color = vec4<f32>(0.0);
    emptyOut.worldPos = vec2<f32>(0.0);
    emptyOut.ownFleet = 0.0;
    return emptyOut;
  }

  var col: vec4<f32>;
  if ((flags & 1u) != 0u) {
    col = vec4<f32>(0.973, 0.443, 0.443, 0.45);
  } else if (fType == 4u) {
    col = vec4<f32>(0.753, 0.518, 0.988, 0.16);
  } else {
    col = vec4<f32>(1.0, 1.0, 1.0, 0.09);
  }

  var out: LineOut;
  out.pos = screenToClip(worldToScreen(worldP));
  out.color = col;
  out.worldPos = worldP;
  out.ownFleet = select(0.0, 1.0, inMask);
  return out;
}

@fragment
fn fs_main(in: LineOut) -> @location(0) vec4<f32> {
  if (isLensActive() && in.ownFleet < 0.5 && !isPointScanned(in.worldPos)) {
    discard;
  }
  return in.color;
}
`;

const FLEET_ICONS_WGSL =
  COMMON_WGSL +
  PLANET_FOW_BINDINGS_WGSL +
  /* wgsl */ `
struct FleetOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) fType: f32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @location(0) pos: vec2<f32>,
  @location(2) fleetInfo: vec3<f32>, // [emp, typeCode, flags]
) -> FleetOut {
  let empU = u32(round(fleetInfo.x));
  let inMask = empU > 0u && ((fieldCfg.empireMask & (1u << (empU - 1u))) != 0u);
  if (isLensActive() && !inMask && !isPointScanned(pos)) {
    var emptyOut: FleetOut;
    emptyOut.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    emptyOut.localPx = vec2<f32>(0.0);
    emptyOut.color = vec3<f32>(0.0);
    emptyOut.fType = 0.0;
    return emptyOut;
  }
  let corner = QUAD[vid];
  let localPx = corner * 6.5;
  var out: FleetOut;
  out.pos = screenToClip(worldToScreen(pos) + localPx);
  out.localPx = localPx;
  out.color = empireColor(fleetInfo.x);
  out.fType = fleetInfo.y;
  return out;
}

@fragment
fn fs_main(in: FleetOut) -> @location(0) vec4<f32> {
  let p = in.localPx;
  let ft = u32(round(in.fType));

  if (ft == 2u) {
    // Battleship: diamond
    let d = abs(p.x) + abs(p.y);
    let a = 1.0 - smoothstep(4.8, 5.8, d);
    if (a < 0.02) { discard; }
    return vec4<f32>(in.color, a);
  } else if (ft == 3u) {
    // Bomber: circle with red rim
    let d = length(p);
    let fillA = 1.0 - smoothstep(3.8, 4.7, d);
    let rimA = 1.0 - smoothstep(0.45, 1.1, abs(d - 4.5));
    let outA = max(fillA, rimA);
    if (outA < 0.02) { discard; }
    let rimCol = vec3<f32>(0.973, 0.443, 0.443);
    let rgb = mix(in.color, rimCol, rimA);
    return vec4<f32>(rgb, outA);
  } else if (ft == 1u) {
    // Cruiser: upward triangle (0,-5), (-4.2,3.5), (4.2,3.5)
    let inY = p.y >= -5.0 && p.y <= 3.5;
    let halfW = ((p.y + 5.0) / 8.5) * 4.2;
    if (!inY || abs(p.x) > halfW + 0.4) { discard; }
    let edge = min(min(3.5 - p.y, p.y + 5.0), halfW - abs(p.x));
    let a = smoothstep(-0.4, 0.6, edge);
    if (a < 0.02) { discard; }
    return vec4<f32>(in.color, a);
  } else if (ft == 4u) {
    // Freighter: square
    let d = max(abs(p.x), abs(p.y));
    let a = 1.0 - smoothstep(2.4, 3.1, d);
    if (a < 0.02) { discard; }
    return vec4<f32>(in.color, a);
  } else {
    // Colonizer: small dot
    let d = length(p);
    let a = 1.0 - smoothstep(2.4, 3.3, d);
    if (a < 0.02) { discard; }
    return vec4<f32>(in.color, a);
  }
}
`;

const DYNAMIC_LINES_WGSL =
  COMMON_WGSL +
  PLANET_FOW_BINDINGS_WGSL +
  /* wgsl */ `
struct DynLineOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec4<f32>,
  @location(1) worldPos: vec2<f32>,
};

@vertex
fn vs_main(
  @location(0) worldPos: vec2<f32>,
  @location(1) color: vec4<f32>,
) -> DynLineOut {
  var out: DynLineOut;
  out.pos = screenToClip(worldToScreen(worldPos));
  out.color = color;
  out.worldPos = worldPos;
  return out;
}

@fragment
fn fs_main(in: DynLineOut) -> @location(0) vec4<f32> {
  if (isLensActive() && !isPointScanned(in.worldPos)) {
    discard;
  }
  return in.color;
}
`;

const ALPHA_BLEND: GPUBlendState = {
  color: {
    srcFactor: 'src-alpha',
    dstFactor: 'one-minus-src-alpha',
    operation: 'add',
  },
  alpha: {
    srcFactor: 'one',
    dstFactor: 'one-minus-src-alpha',
    operation: 'add',
  },
};

const MAX_BLEND: GPUBlendState = {
  color: {
    srcFactor: 'one',
    dstFactor: 'one',
    operation: 'max',
  },
  alpha: {
    srcFactor: 'one',
    dstFactor: 'one',
    operation: 'max',
  },
};

const ADD_BLEND: GPUBlendState = {
  color: {
    srcFactor: 'one',
    dstFactor: 'one',
    operation: 'add',
  },
  alpha: {
    srcFactor: 'one',
    dstFactor: 'one',
    operation: 'add',
  },
};

export class WebGpuGalaxyBackend {
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly format: GPUTextureFormat;

  private readonly cameraUniformBuf: GPUBuffer;
  private readonly paletteUniformBuf: GPUBuffer;
  private readonly rangesUniformBuf: GPUBuffer;
  private readonly fieldUniformBuf: GPUBuffer;
  private readonly cameraData = new Float32Array(20);
  private readonly paletteData = new Float32Array(17 * 4);
  private readonly rangesData = new Float32Array(17 * 4);
  private readonly fieldRawBuf = new ArrayBuffer(16);
  private readonly fieldU32 = new Uint32Array(this.fieldRawBuf);
  private readonly fieldF32 = new Float32Array(this.fieldRawBuf);
  private readonly sharedBindGroup: GPUBindGroup;
  private readonly fieldTexBindGroupLayout: GPUBindGroupLayout;
  private readonly fieldSampler: GPUSampler;

  private readonly galaxyDensityTex: GPUTexture;
  private readonly galaxyDensityBindGroup: GPUBindGroup;
  private lastGalaxyLayoutKey = '';

  private readonly bgStarsBuf: GPUBuffer;
  private readonly bgStarCount: number;
  public lastDrawnInstances = 0;
  private readonly planetaryNebulaGpuBuf: DynamicGpuBuffer;
  private planetaryNebulaCount = 0;

  private readonly planetsGpuBuf: DynamicGpuBuffer;
  private readonly fleetsGpuBuf: DynamicGpuBuffer;
  private readonly debrisGpuBuf: DynamicGpuBuffer;
  private readonly dynamicLinesGpuBuf: DynamicGpuBuffer;
  private dynamicLinesCpu = new Float32Array(1024 * 6);

  // Offscreen rgba16float signal & faction-aware ECM jammer field textures
  private fieldW = 0;
  private fieldH = 0;
  private signalTex0: GPUTexture | null = null;
  private signalTex1: GPUTexture | null = null;
  private jamTex0: GPUTexture | null = null;
  private fieldTexBindGroup: GPUBindGroup | null = null;

  private readonly galaxyDensityPipeline: GPURenderPipeline;
  private readonly cosmicBgPipeline: GPURenderPipeline;
  private readonly bgStarsPipeline: GPURenderPipeline;
  private readonly planetaryNebulaPipeline: GPURenderPipeline;
  private readonly signalFieldPipeline: GPURenderPipeline;
  private readonly ecmJammerPipeline: GPURenderPipeline;
  private readonly signalCompositePipeline: GPURenderPipeline;
  private readonly planetCorePipeline: GPURenderPipeline;
  private readonly debrisPipeline: GPURenderPipeline;
  private readonly fleetLinesPipeline: GPURenderPipeline;
  private readonly fleetIconsPipeline: GPURenderPipeline;
  private readonly dynamicLinesPipeline: GPURenderPipeline;

  private lastEmpireColorsKey = '';
  private lastRangesKey = '';
  private lastUploadedVersion = -1;
  private lastPlanetCount = 0;
  private lastFleetCount = 0;
  private lastDebrisCount = 0;

  public static async create(
    canvas: HTMLCanvasElement,
    bgStars: BgStarSpec[],
    onDeviceLost: () => void,
  ): Promise<WebGpuGalaxyBackend | null> {
    if (typeof navigator === 'undefined' || !navigator.gpu) {
      return null;
    }
    try {
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: 'high-performance',
      });
      if (!adapter) return null;

      const device = await adapter.requestDevice();
      const context = canvas.getContext('webgpu');
      if (!context) {
        device.destroy();
        return null;
      }

      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({
        device,
        format,
        alphaMode: 'premultiplied',
      });

      device.lost.then(() => {
        onDeviceLost();
      });
      let uncapturedErrors = 0;
      device.addEventListener('uncapturederror', (ev) => {
        console.warn('[WebGPU] uncaptured error:', ev.error);
        uncapturedErrors++;
        if (uncapturedErrors >= 3) {
          onDeviceLost();
        }
      });

      return new WebGpuGalaxyBackend(device, context, format, bgStars);
    } catch {
      return null;
    }
  }

  private constructor(
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    bgStars: BgStarSpec[],
  ) {
    this.device = device;
    this.context = context;
    this.format = format;

    this.cameraUniformBuf = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.paletteUniformBuf = device.createBuffer({
      size: 17 * 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.rangesUniformBuf = device.createBuffer({
      size: 17 * 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.fieldUniformBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // Index 0 = neutral gray
    this.paletteData[0] = 0.58;
    this.paletteData[1] = 0.643;
    this.paletteData[2] = 0.722;
    this.paletteData[3] = 1.0;

    const bindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });

    this.sharedBindGroup = device.createBindGroup({
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.cameraUniformBuf } },
        { binding: 1, resource: { buffer: this.paletteUniformBuf } },
        { binding: 2, resource: { buffer: this.rangesUniformBuf } },
        { binding: 3, resource: { buffer: this.fieldUniformBuf } },
      ],
    });

    this.fieldSampler = device.createSampler({
      minFilter: 'linear',
      magFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.fieldTexBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
      ],
    });

    const pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [bindGroupLayout],
    });
    const compositePipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [bindGroupLayout, this.fieldTexBindGroupLayout],
    });

    // World-space galaxy star-density texture (updated only when galaxy layout changes)
    this.galaxyDensityTex = device.createTexture({
      size: [256, 192],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const densityBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
      ],
    });
    this.galaxyDensityBindGroup = device.createBindGroup({
      layout: densityBindGroupLayout,
      entries: [
        { binding: 0, resource: this.galaxyDensityTex.createView() },
        { binding: 1, resource: this.fieldSampler },
      ],
    });
    const cosmicBgPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [bindGroupLayout, densityBindGroupLayout],
    });

    // Static multi-layer parallax background stars buffer (8 floats per star)
    this.bgStarCount = bgStars.length;
    const bgArr = new Float32Array(this.bgStarCount * 8);
    for (let i = 0; i < this.bgStarCount; i++) {
      const o = i * 8;
      bgArr[o] = bgStars[i].x;
      bgArr[o + 1] = bgStars[i].y;
      bgArr[o + 2] = bgStars[i].r;
      bgArr[o + 3] = bgStars[i].a;
      bgArr[o + 4] = bgStars[i].depth;
      bgArr[o + 5] = bgStars[i].temp;
      bgArr[o + 6] = bgStars[i].phase;
      bgArr[o + 7] = 0;
    }
    this.bgStarsBuf = device.createBuffer({
      size: bgArr.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.bgStarsBuf, 0, bgArr);

    // Dynamic growable GPU buffers
    this.planetsGpuBuf = new DynamicGpuBuffer(device, GPUBufferUsage.VERTEX);
    this.fleetsGpuBuf = new DynamicGpuBuffer(device, GPUBufferUsage.VERTEX);
    this.debrisGpuBuf = new DynamicGpuBuffer(device, GPUBufferUsage.VERTEX);
    this.dynamicLinesGpuBuf = new DynamicGpuBuffer(device, GPUBufferUsage.VERTEX);
    this.planetaryNebulaGpuBuf = new DynamicGpuBuffer(device, GPUBufferUsage.VERTEX);

    // 0a. Galactic star-density splat pipeline (offscreen 256x192 rgba16float)
    const densityMod = device.createShaderModule({ code: GALAXY_DENSITY_WGSL });
    this.galaxyDensityPipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: densityMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 7 * 4,
            stepMode: 'instance',
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
          },
        ],
      },
      fragment: {
        module: densityMod,
        entryPoint: 'fs_main',
        targets: [{ format: 'rgba16float', blend: ADD_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    // 0b. Procedural cosmic nebula & galactic dust backdrop pipeline
    const cosmicMod = device.createShaderModule({ code: COSMIC_BG_WGSL });
    this.cosmicBgPipeline = device.createRenderPipeline({
      layout: cosmicBgPipelineLayout,
      vertex: {
        module: cosmicMod,
        entryPoint: 'vs_fullscreen',
      },
      fragment: {
        module: cosmicMod,
        entryPoint: 'fs_main',
        targets: [{ format }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    // 1. Multi-layer parallax background stars pipeline
    const bgMod = device.createShaderModule({ code: BG_STARS_WGSL });
    this.bgStarsPipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: bgMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 32,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: bgMod,
        entryPoint: 'fs_main',
        targets: [{ format, blend: ALPHA_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    // 1b. Instanced Planetary Nebulae & Disrupted Supernova Remnants (additive deep-sky jewels)
    const pNebMod = device.createShaderModule({ code: PLANETARY_NEBULA_WGSL });
    this.planetaryNebulaPipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: pNebMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 32,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: pNebMod,
        entryPoint: 'fs_main',
        targets: [{ format, blend: ADD_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    // 2. Smooth 2-pass scanner signal + faction-aware ECM jammer field (MRT rgba16float)
    const signalMod = device.createShaderModule({ code: SIGNAL_FIELD_WGSL });
    const signalVertexBuffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: 7 * 4,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x2' },
          { shaderLocation: 1, offset: 8, format: 'float32x4' },
        ],
      },
    ];
    this.signalFieldPipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: signalMod,
        entryPoint: 'vs_signal',
        buffers: signalVertexBuffers,
      },
      fragment: {
        module: signalMod,
        entryPoint: 'fs_signal',
        targets: [
          { format: 'rgba16float', blend: MAX_BLEND },
          {
            format: 'rgba16float',
            blend: MAX_BLEND,
            writeMask: GPUColorWrite.RED | GPUColorWrite.GREEN,
          },
          { format: 'rgba16float', writeMask: 0 },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    this.ecmJammerPipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: signalMod,
        entryPoint: 'vs_jammer',
        buffers: signalVertexBuffers,
      },
      fragment: {
        module: signalMod,
        entryPoint: 'fs_jammer',
        targets: [
          { format: 'rgba16float', writeMask: 0 },
          {
            format: 'rgba16float',
            blend: MAX_BLEND,
            writeMask: GPUColorWrite.BLUE | GPUColorWrite.ALPHA,
          },
          { format: 'rgba16float', blend: MAX_BLEND },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    const compositeMod = device.createShaderModule({ code: SIGNAL_COMPOSITE_WGSL });
    this.signalCompositePipeline = device.createRenderPipeline({
      layout: compositePipelineLayout,
      vertex: {
        module: compositeMod,
        entryPoint: 'vs_fullscreen',
      },
      fragment: {
        module: compositeMod,
        entryPoint: 'fs_composite',
        targets: [{ format, blend: ALPHA_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    // 3. Planet core + Stargate ring pipeline
    const coreMod = device.createShaderModule({ code: PLANET_CORE_WGSL });
    this.planetCorePipeline = device.createRenderPipeline({
      layout: compositePipelineLayout,
      vertex: {
        module: coreMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 7 * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x2' },
              { shaderLocation: 1, offset: 8, format: 'float32x4' },
              { shaderLocation: 2, offset: 24, format: 'float32' },
            ],
          },
        ],
      },
      fragment: {
        module: coreMod,
        entryPoint: 'fs_main',
        targets: [{ format, blend: ALPHA_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    // 4. Debris fields pipeline
    const debrisMod = device.createShaderModule({ code: DEBRIS_WGSL });
    this.debrisPipeline = device.createRenderPipeline({
      layout: compositePipelineLayout,
      vertex: {
        module: debrisMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 3 * 4,
            stepMode: 'instance',
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
        ],
      },
      fragment: {
        module: debrisMod,
        entryPoint: 'fs_main',
        targets: [{ format, blend: ALPHA_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    // 5. Fleet route lines pipeline (instanced directly from fleetsBuf!)
    const fleetLinesMod = device.createShaderModule({ code: FLEET_LINES_WGSL });
    this.fleetLinesPipeline = device.createRenderPipeline({
      layout: compositePipelineLayout,
      vertex: {
        module: fleetLinesMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 7 * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x2' },
              { shaderLocation: 1, offset: 8, format: 'float32x2' },
              { shaderLocation: 2, offset: 16, format: 'float32x3' },
            ],
          },
        ],
      },
      fragment: {
        module: fleetLinesMod,
        entryPoint: 'fs_main',
        targets: [{ format, blend: ALPHA_BLEND }],
      },
      primitive: { topology: 'line-list' },
    });

    // 6. Fleet icons pipeline (instanced directly from fleetsBuf!)
    const fleetIconsMod = device.createShaderModule({ code: FLEET_ICONS_WGSL });
    this.fleetIconsPipeline = device.createRenderPipeline({
      layout: compositePipelineLayout,
      vertex: {
        module: fleetIconsMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 7 * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x2' },
              { shaderLocation: 2, offset: 16, format: 'float32x3' },
            ],
          },
        ],
      },
      fragment: {
        module: fleetIconsMod,
        entryPoint: 'fs_main',
        targets: [{ format, blend: ALPHA_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    // 7. Dynamic lines pipeline (wormholes, jump FX, combat lasers — FoW-clipped in Civ Mode)
    const dynLinesMod = device.createShaderModule({ code: DYNAMIC_LINES_WGSL });
    this.dynamicLinesPipeline = device.createRenderPipeline({
      layout: compositePipelineLayout,
      vertex: {
        module: dynLinesMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 6 * 4,
            stepMode: 'vertex',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x2' },
              { shaderLocation: 1, offset: 8, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: dynLinesMod,
        entryPoint: 'fs_main',
        targets: [{ format, blend: ALPHA_BLEND }],
      },
      primitive: { topology: 'line-list' },
    });
  }

  public reconfigure(): void {
    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: 'premultiplied',
    });
  }

  private ensurePalette(empireColors: string[]): void {
    const key = empireColors.join(',');
    if (key === this.lastEmpireColorsKey) return;
    this.lastEmpireColorsKey = key;
    const maxEmp = Math.min(16, empireColors.length);
    for (let i = 0; i < maxEmp; i++) {
      parseHexRgba(empireColors[i], this.paletteData, (i + 1) * 4);
    }
    this.device.queue.writeBuffer(this.paletteUniformBuf, 0, this.paletteData);
  }

  private buildDynamicLines(
    wormholes: WormholeView[],
    jumpFx: JumpFxView[],
    combatFx: CombatFxView[],
  ): number {
    const neededVerts = (wormholes.length + jumpFx.length + combatFx.length) * 2;
    if (neededVerts === 0) return 0;
    const neededFloats = neededVerts * 6;
    if (neededFloats > this.dynamicLinesCpu.length) {
      this.dynamicLinesCpu = new Float32Array(Math.ceil(neededFloats * 1.5));
    }

    const buf = this.dynamicLinesCpu;
    let f = 0;
    const pushLine = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      r: number,
      g: number,
      b: number,
      a: number,
    ): void => {
      buf[f++] = x1;
      buf[f++] = y1;
      buf[f++] = r;
      buf[f++] = g;
      buf[f++] = b;
      buf[f++] = a;
      buf[f++] = x2;
      buf[f++] = y2;
      buf[f++] = r;
      buf[f++] = g;
      buf[f++] = b;
      buf[f++] = a;
    };

    for (let i = 0; i < wormholes.length; i++) {
      const wh = wormholes[i];
      pushLine(wh.x1, wh.y1, wh.x2, wh.y2, 0.851, 0.275, 0.937, 0.28);
    }

    const tmp = new Float32Array(4);
    for (let i = 0; i < jumpFx.length; i++) {
      const jx = jumpFx[i];
      parseHexRgba(jx.col, tmp, 0);
      pushLine(jx.x1, jx.y1, jx.x2, jx.y2, tmp[0], tmp[1], tmp[2], 0.9);
    }

    for (let i = 0; i < combatFx.length; i++) {
      const cx = combatFx[i];
      pushLine(cx.x1, cx.y1, cx.x2, cx.y2, 1.0, 1.0, 1.0, 0.95);
    }

    this.dynamicLinesGpuBuf.upload(buf, f * 4);
    return f / 6;
  }

  private ensureRanges(empireRanges: [number, number, number, number][]): void {
    const key = empireRanges
      .map((r) => `${Math.round(r[0])}:${Math.round(r[1])}:${Math.round(r[2])}:${Math.round(r[3] * 100)}`)
      .join(',');
    if (key === this.lastRangesKey) return;
    this.lastRangesKey = key;
    const maxEmp = Math.min(16, empireRanges.length);
    for (let i = 0; i < maxEmp; i++) {
      const off = (i + 1) * 4;
      this.rangesData[off] = empireRanges[i][0];
      this.rangesData[off + 1] = empireRanges[i][1];
      this.rangesData[off + 2] = empireRanges[i][2];
      this.rangesData[off + 3] = empireRanges[i][3];
    }
    this.device.queue.writeBuffer(this.rangesUniformBuf, 0, this.rangesData);
  }

  private ensureFieldTextures(cssW: number, cssH: number): void {
    const maxDim = this.device.limits.maxTextureDimension2D;
    const fw = Math.max(1, Math.min(maxDim, Math.round(cssW)));
    const fh = Math.max(1, Math.min(maxDim, Math.round(cssH)));
    if (fw === this.fieldW && fh === this.fieldH && this.signalTex0 && this.signalTex1 && this.jamTex0) {
      return;
    }

    this.signalTex0?.destroy();
    this.signalTex1?.destroy();
    this.jamTex0?.destroy();

    this.fieldW = fw;
    this.fieldH = fh;
    this.signalTex0 = this.device.createTexture({
      size: [fw, fh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.signalTex1 = this.device.createTexture({
      size: [fw, fh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.jamTex0 = this.device.createTexture({
      size: [fw, fh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.fieldTexBindGroup = this.device.createBindGroup({
      layout: this.fieldTexBindGroupLayout,
      entries: [
        { binding: 0, resource: this.signalTex0.createView() },
        { binding: 1, resource: this.signalTex1.createView() },
        { binding: 2, resource: this.fieldSampler },
        { binding: 3, resource: this.jamTex0.createView() },
      ],
    });
  }

  public render(
    cam: CameraUniformData,
    empireColors: string[],
    empireRanges: [number, number, number, number][],
    planetsBuf: Float32Array,
    fleetsBuf: Float32Array,
    debrisBuf: Float32Array,
    wormholes: WormholeView[],
    jumpFx: JumpFxView[],
    combatFx: CombatFxView[],
    dataVersion: number,
    fieldSettings: ScannerFieldSettings,
  ): void {
    // 1. Upload camera uniform (64 bytes), empire palette, real ranges & scanner field config
    this.cameraData[0] = cam.offX;
    this.cameraData[1] = cam.offY;
    this.cameraData[2] = cam.scale;
    this.cameraData[3] = cam.zoom;
    this.cameraData[4] = cam.viewportW;
    this.cameraData[5] = cam.viewportH;
    this.cameraData[6] = cam.denseFactor;
    this.cameraData[7] = cam.invCrustNorm;
    this.cameraData[8] = cam.planetCount;
    this.cameraData[9] = cam.worldW;
    this.cameraData[10] = cam.worldH;
    this.cameraData[11] = cam.timeSec;
    this.cameraData[12] = cam.galaxyShape;
    this.cameraData[13] = cam.panX;
    this.cameraData[14] = cam.panY;
    this.cameraData[15] = cam.galaxySeed;
    this.cameraData[16] = cam.diffractionMode;
    this.cameraData[17] = 0;
    this.cameraData[18] = 0;
    this.cameraData[19] = 0;
    this.device.queue.writeBuffer(this.cameraUniformBuf, 0, this.cameraData);
    this.ensurePalette(empireColors);
    this.ensureRanges(empireRanges);

    const contourCode =
      fieldSettings.contourMode === 'hidden'
        ? 0
        : fieldSettings.contourMode === 'outer'
          ? 1
          : fieldSettings.contourMode === 'subtle'
            ? 2
            : 3;
    this.fieldU32[0] = fieldSettings.empireMask >>> 0;
    this.fieldU32[1] = fieldSettings.equilibriumMode === 'gap' ? 0 : 1;
    this.fieldU32[2] = contourCode;
    this.fieldF32[3] = Math.max(0, Math.min(0.8, fieldSettings.contourOpacity));
    this.device.queue.writeBuffer(this.fieldUniformBuf, 0, this.fieldRawBuf);

    // 2. Direct zero-copy uploads ONLY when simulation data version changed (0 MB upload during paused pan/zoom!)
    let planetCount = this.lastPlanetCount;
    let fleetCount = this.lastFleetCount;
    let debrisCount = this.lastDebrisCount;
    if (dataVersion !== this.lastUploadedVersion) {
      this.lastUploadedVersion = dataVersion;
      planetCount = Math.floor(planetsBuf.length / 7);
      fleetCount = Math.floor(fleetsBuf.length / 7);
      debrisCount = Math.floor(debrisBuf.length / 3);
      this.lastPlanetCount = planetCount;
      this.lastFleetCount = fleetCount;
      this.lastDebrisCount = debrisCount;

      if (planetCount > 0) this.planetsGpuBuf.upload(planetsBuf, planetCount * 7 * 4);
      if (fleetCount > 0) this.fleetsGpuBuf.upload(fleetsBuf, fleetCount * 7 * 4);
      if (debrisCount > 0) this.debrisGpuBuf.upload(debrisBuf, debrisCount * 3 * 4);
    }

    const pBuf = planetCount > 0 ? this.planetsGpuBuf.gpuBuffer : null;
    const fBuf = fleetCount > 0 ? this.fleetsGpuBuf.gpuBuffer : null;
    const dBuf = debrisCount > 0 ? this.debrisGpuBuf.gpuBuffer : null;
    const dynLineVerts = this.buildDynamicLines(wormholes, jumpFx, combatFx);

    // 3. Encode Pass 1 (offscreen signal field MRT) + main render pass (Pass 2 composite + entities)
    const currentTex = this.context.getCurrentTexture();
    this.ensureFieldTextures(cam.viewportW, cam.viewportH);

    const encoder = this.device.createCommandEncoder();

    // Pass 0: Update world-space galactic star-density texture ONLY when galaxy layout changes
    if (pBuf && planetCount > 0) {
      const p0x = Math.round(planetsBuf[0] ?? 0);
      const p0y = Math.round(planetsBuf[1] ?? 0);
      const midOff = Math.floor(planetCount * 0.5) * 7;
      const pmx = Math.round(planetsBuf[midOff] ?? 0);
      const pmy = Math.round(planetsBuf[midOff + 1] ?? 0);
      const layoutKey = `${planetCount}:${Math.round(cam.worldW)}:${Math.round(cam.worldH)}:${cam.galaxyShape}:${p0x},${p0y}:${pmx},${pmy}`;
      if (layoutKey !== this.lastGalaxyLayoutKey) {
        this.lastGalaxyLayoutKey = layoutKey;
        this.rebuildPlanetaryNebulae(planetsBuf, planetCount, cam.worldW, cam.worldH, cam.galaxySeed);
        const densityPass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: this.galaxyDensityTex.createView(),
              clearValue: { r: 0, g: 0, b: 0, a: 0 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
        });
        densityPass.setBindGroup(0, this.sharedBindGroup);
        densityPass.setVertexBuffer(0, pBuf);
        densityPass.setPipeline(this.galaxyDensityPipeline);
        densityPass.draw(6, Math.min(planetCount, 16384));
        densityPass.end();
      }
    }

    // Pass 1: Accumulate scanner signal cones + active ECM jammer cones into MRT rgba16float targets
    if (
      pBuf &&
      planetCount > 0 &&
      this.signalTex0 &&
      this.signalTex1 &&
      this.jamTex0 &&
      fieldSettings.empireMask !== 0
    ) {
      const hasAnyJammer = empireRanges.some((r) => r[2] > 0 && r[3] > 0);
      const signalPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: this.signalTex0.createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
          {
            view: this.signalTex1.createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
          {
            view: this.jamTex0.createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      signalPass.setBindGroup(0, this.sharedBindGroup);
      signalPass.setVertexBuffer(0, pBuf);
      signalPass.setPipeline(this.signalFieldPipeline);
      signalPass.draw(6, planetCount);
      if (hasAnyJammer) {
        signalPass.setPipeline(this.ecmJammerPipeline);
        signalPass.draw(6, planetCount);
      }
      signalPass.end();
    }

    const view = currentTex.createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view,
          clearValue: { r: 0.02, g: 0.031, b: 0.059, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });

    pass.setBindGroup(0, this.sharedBindGroup);

    // Layer 0a: Procedural deep-space nebula & galactic dust lanes aligned to real star structure
    pass.setPipeline(this.cosmicBgPipeline);
    pass.setBindGroup(1, this.galaxyDensityBindGroup);
    pass.draw(3);

    // Layer 0b: Multi-layer parallax starfield
    if (this.bgStarCount > 0) {
      pass.setPipeline(this.bgStarsPipeline);
      pass.setVertexBuffer(0, this.bgStarsBuf);
      pass.draw(6, this.bgStarCount);
    }

    // Layer 0c: Planetary Nebulae (with white dwarf) & Disrupted Supernova Remnants (empty core)
    if (this.planetaryNebulaCount > 0 && this.planetaryNebulaGpuBuf.gpuBuffer) {
      pass.setPipeline(this.planetaryNebulaPipeline);
      pass.setVertexBuffer(0, this.planetaryNebulaGpuBuf.gpuBuffer);
      pass.draw(6, this.planetaryNebulaCount);
    }

    // Layer 1 (Pass 2): Smooth signal field composite, equilibrium line & antialiased isolines
    if (pBuf && planetCount > 0 && this.fieldTexBindGroup && fieldSettings.empireMask !== 0) {
      pass.setPipeline(this.signalCompositePipeline);
      pass.setBindGroup(1, this.fieldTexBindGroup);
      pass.draw(3);
    }

    // Bind scanner signal textures at @group(1) for Fog-of-War Empire Lens filtering
    if (this.fieldTexBindGroup) {
      pass.setBindGroup(1, this.fieldTexBindGroup);

      // Layer 2: Dynamic lines (wormhole links, jump FX, combat lasers — FoW-clipped in Civ Mode)
      if (dynLineVerts > 0 && this.dynamicLinesGpuBuf.gpuBuffer) {
        pass.setPipeline(this.dynamicLinesPipeline);
        pass.setVertexBuffer(0, this.dynamicLinesGpuBuf.gpuBuffer);
        pass.draw(dynLineVerts);
      }

      // Layer 3: Debris fields
      if (dBuf && debrisCount > 0) {
        pass.setPipeline(this.debrisPipeline);
        pass.setVertexBuffer(0, dBuf);
        pass.draw(6, debrisCount);
      }

      // Layer 4: Planet cores & Stargate rings
      if (pBuf && planetCount > 0) {
        pass.setPipeline(this.planetCorePipeline);
        pass.setVertexBuffer(0, pBuf);
        pass.draw(6, planetCount);
      }

      // Layer 5 & 6: Fleet route lines & fleet icons
      if (fBuf && fleetCount > 0) {
        pass.setPipeline(this.fleetLinesPipeline);
        pass.setVertexBuffer(0, fBuf);
        pass.draw(2, fleetCount);

        pass.setPipeline(this.fleetIconsPipeline);
        pass.setVertexBuffer(0, fBuf);
        pass.draw(6, fleetCount);
      }
    }

    this.lastDrawnInstances =
      this.bgStarCount +
      this.planetaryNebulaCount +
      planetCount +
      fleetCount +
      debrisCount +
      Math.floor(dynLineVerts / 2);

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private rebuildPlanetaryNebulae(
    planetsBuf: Float32Array,
    planetCount: number,
    worldW: number,
    worldH: number,
    galaxySeed: number,
  ): void {
    if (planetCount <= 0 || worldW <= 0 || worldH <= 0) {
      this.planetaryNebulaCount = 0;
      return;
    }

    // Deterministic Mulberry32 PRNG keyed by galaxy seed + star count
    let s = ((Math.round(galaxySeed * 10000) ^ (planetCount * 2654435761)) >>> 0) || 1;
    const rand = (): number => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const targetCount = Math.max(4, Math.min(34, Math.round(Math.sqrt(planetCount) * 0.32)));
    const minSpacing = 140.0;
    const minSpacingSq = minSpacing * minSpacing;

    // Collect real astrophysically consistent host stars from engine flags:
    // bit 3 (8) = WhiteDwarf (true host of Planetary Nebulae)
    // bit 4 (16) = Pulsar / Neutron Star (true core of Supernova Remnants)
    const whiteDwarfs: number[] = [];
    const pulsars: number[] = [];
    for (let i = 0; i < planetCount; i++) {
      const fl = Math.round(planetsBuf[i * 7 + 5]);
      if ((fl & 8) !== 0) whiteDwarfs.push(i);
      else if ((fl & 16) !== 0) pulsars.push(i);
    }

    const placedX: number[] = [];
    const placedY: number[] = [];
    const out = new Float32Array(targetCount * 8);
    let count = 0;
    const maxAttempts = targetCount * 16;

    for (let attempt = 0; attempt < maxAttempts && count < targetCount; attempt++) {
      const roll = rand();
      let wx = 0;
      let wy = 0;
      let kind = 0;
      let hasCore = 1.0;
      let radiusWorld = 8.0;

      if (roll < 0.55 && whiteDwarfs.length > 0) {
        // True Planetary Nebula anchored ONLY on an actual White Dwarf (DA2..DA7)
        const idx = whiteDwarfs[Math.floor(rand() * whiteDwarfs.length)];
        wx = planetsBuf[idx * 7];
        wy = planetsBuf[idx * 7 + 1];
        const kRoll = rand();
        kind = kRoll < 0.44 ? 0 : kRoll < 0.76 ? 1 : 2;
        hasCore = 1.0;
        radiusWorld = 5.0 + rand() * 6.0; // 10..22 ly diameter
      } else if (roll < 0.72 && pulsars.length > 0) {
        // Core-collapse Supernova Remnant anchored ONLY on an actual Pulsar (PSR-xxx)
        const idx = pulsars[Math.floor(rand() * pulsars.length)];
        wx = planetsBuf[idx * 7];
        wy = planetsBuf[idx * 7 + 1];
        kind = 3;
        hasCore = 1.0;
        radiusWorld = 24.0 + rand() * 26.0; // 48..100 ly diameter
      } else {
        // Disrupted Supernova Remnant (Type Ia / blown-out shell — NO central star!)
        const idx = Math.floor(rand() * planetCount);
        const baseX = planetsBuf[idx * 7];
        const baseY = planetsBuf[idx * 7 + 1];
        const shiftAng = rand() * Math.PI * 2;
        const shiftDist = 34.0 + rand() * 52.0;
        wx = Math.max(worldW * 0.05, Math.min(worldW * 0.95, baseX + Math.cos(shiftAng) * shiftDist));
        wy = Math.max(worldH * 0.05, Math.min(worldH * 0.95, baseY + Math.sin(shiftAng) * shiftDist));
        kind = 3;
        hasCore = 0.0;
        radiusWorld = 28.0 + rand() * 30.0; // 56..116 ly diameter (Veil Nebula scale)
      }

      let tooClose = false;
      for (let j = 0; j < count; j++) {
        const dx = wx - placedX[j];
        const dy = wy - placedY[j];
        if (dx * dx + dy * dy < minSpacingSq) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const o = count * 8;
      out[o] = wx;
      out[o + 1] = wy;
      out[o + 2] = radiusWorld;
      out[o + 3] = rand() * Math.PI * 2;
      out[o + 4] = kind;
      out[o + 5] = hasCore;
      out[o + 6] = rand();
      out[o + 7] = 1.0 + rand() * 40.0;

      placedX.push(wx);
      placedY.push(wy);
      count++;
    }

    this.planetaryNebulaCount = count;
    if (count > 0) {
      this.planetaryNebulaGpuBuf.upload(out, count * 8 * 4);
    }
  }

  public dispose(): void {
    this.planetsGpuBuf.destroy();
    this.fleetsGpuBuf.destroy();
    this.debrisGpuBuf.destroy();
    this.dynamicLinesGpuBuf.destroy();
    this.planetaryNebulaGpuBuf.destroy();
    this.bgStarsBuf.destroy();
    this.cameraUniformBuf.destroy();
    this.paletteUniformBuf.destroy();
    this.rangesUniformBuf.destroy();
    this.fieldUniformBuf.destroy();
    this.galaxyDensityTex.destroy();
    this.signalTex0?.destroy();
    this.signalTex1?.destroy();
    this.jamTex0?.destroy();
    this.device.destroy();
  }
}
