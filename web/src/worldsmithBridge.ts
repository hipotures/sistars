import type { BodyType, MoonView, StarView, SystemBodyView } from './types';

// Bridge between SI-Stars and the vendored headless Worldsmith engine
// (Upstream: https://github.com/ovidiuvio/worldsmith, MIT License, Copyright (c) 2026 Ovidiu Ionescu).
// Implements 3-tier progressive LOD:
//   Tier 1 (<15ms): Pre-baked Worldsmith 101-world atlas WebP (equirect + thumb) or swatch preview
//   Tier 2 (auto):  Live interactive Worldsmith WebGL2 scene cross-fading in seamlessly (no HD button)
//   Tier 3 (0ms):   Per-system VRAM stash (kept resident while browsing the same star system, cleared on switch)

export interface WorldsmithTypeInfo {
  id: string;
  name: string;
  category: string;
  family: string;
  swatch: string;
  description: string;
}

export interface WorldsmithViewer {
  engine: {
    canvas: HTMLCanvasElement;
    spec: Record<string, unknown> | null;
    settings: Record<string, unknown>;
    quality: { id: string; label: string };
    lost: boolean;
    broken: boolean;
  };
  load: (
    typeId: string,
    seed: number,
    overrides?: Record<string, unknown> | null,
    loadOpts?: { hold?: boolean; stash?: boolean; keepCamera?: boolean },
  ) => Promise<boolean>;
  start: () => void;
  stop: () => void;
  clearStash: () => void;
  isStashed: (typeId: string, seed: number) => boolean;
  getDiagnostics: () => {
    rendererName: string;
    slowCompiler: boolean;
    bakerTimings: Record<string, number> | null;
    shaders: unknown;
    warmDraws: string[];
    pendingAtLayout?: string[];
    queuedBeforeBase?: number;
    newShaders: string[];
    stashCount: number;
  };
  queuePrewarm: (type: string, seed: number, overrides: Record<string, unknown>) => void;
  pumpPrewarm: () => boolean;
  setQuality: (q: 'low' | 'medium' | 'high' | 'ultra' | 'max') => void;
  setSun: (azimuthDeg: number | null, elevationDeg: number | null) => void;
  capture: () => string | null;
  invalidate: () => void;
  dispose: () => void;
}

interface WorldsmithGlobal {
  VERSION: string;
  gen?: {
    createSpec: (
      typeId: string,
      seed: number,
      overrides?: Record<string, unknown>,
    ) => {
      description?: string;
      physical?: {
        density?: number;
        pressureBar?: number;
        dayHours?: number;
        tidallyLocked?: boolean;
        atmosphere?: Array<{ gas: string; formula?: string; pct: number }>;
      };
      game?: {
        summary?: string;
        habitability?: number;
        hazards?: Array<string | { name?: string; label?: string; severity?: number | string; level?: number | string }>;
        resources?: Array<string | { name?: string; abundance?: number }>;
      };
    };
  };
  embed: {
    createViewer: (
      canvas: HTMLCanvasElement,
      opts?: {
        quality?: 'low' | 'medium' | 'high' | 'ultra' | 'max';
        keptWorlds?: number;
        animate?: boolean;
        hidePrevious?: boolean;
        onError?: (err: unknown, phase?: string) => void;
        onProgress?: (p: number) => void;
        onShown?: (spec: unknown) => void;
      },
    ) => WorldsmithViewer;
    bakeEquirect: (
      typeId: string,
      seed: number,
      overrides?: Record<string, unknown> | null,
      opts?: {
        width?: number;
        height?: number;
        quality?: 'orrery' | 'low' | 'medium' | 'high';
        clouds?: boolean;
        cancellable?: boolean;
        waitForViewer?: boolean;
      },
    ) => Promise<HTMLCanvasElement | null>;
    renderThumbnail: (
      typeId: string,
      seed: number,
      overrides?: Record<string, unknown> | null,
      opts?: { size?: number; quality?: 'low' | 'medium' | 'high'; cancellable?: boolean },
    ) => Promise<HTMLCanvasElement | null>;
    cancelBackgroundBakes: () => void;
    listTypes: () => WorldsmithTypeInfo[];
    getType: (id: string) => WorldsmithTypeInfo | null;
  };
}

declare global {
  interface Window {
    WS?: WorldsmithGlobal;
    worldsmithLog?: string[];
  }
}

function vendorBaseUrl(): string {
  const base = ((import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/').replace(/\/?$/, '/');
  return `${base}vendor/worldsmith/`;
}

let loadPromise: Promise<WorldsmithGlobal> | null = null;

/**
 * Loads /vendor/worldsmith/worldsmith-engine.js once and returns window.WS.
 * Throws on failure — never falls back silently.
 */
export function ensureWorldsmithLoaded(): Promise<WorldsmithGlobal> {
  if (window.WS?.embed) return Promise.resolve(window.WS);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise<WorldsmithGlobal>((resolve, reject) => {
    const url = `${vendorBaseUrl()}worldsmith-engine.js`;
    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.onload = () => {
      if (window.WS?.embed) {
        resolve(window.WS);
      } else {
        loadPromise = null;
        reject(new Error(`Worldsmith engine loaded from ${url}, but window.WS.embed was not initialized.`));
      }
    };
    script.onerror = () => {
      loadPromise = null;
      reject(new Error(`Failed to load Worldsmith engine bundle from ${url}.`));
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}

// ---- Pre-baked Worldsmith 101-world Atlas (generated by /vendor/worldsmith/bake-atlas.html) ----
let atlasManifestPromise: Promise<Set<string> | null> | null = null;
const atlasImgCache = new Map<string, HTMLImageElement | null>();
const atlasImgInFlight = new Map<string, Promise<HTMLImageElement | null>>();

function ensureAtlasManifest(): Promise<Set<string> | null> {
  if (atlasManifestPromise) return atlasManifestPromise;
  const url = `${vendorBaseUrl()}atlas/manifest.json`;
  atlasManifestPromise = fetch(url)
    .then((r) => (r.ok ? r.json() : null))
    .then((data: { types?: string[] } | null) => {
      if (data && Array.isArray(data.types) && data.types.length > 0) {
        return new Set(data.types);
      }
      return null;
    })
    .catch(() => null);
  return atlasManifestPromise;
}

/**
 * Loads a pre-baked Worldsmith atlas WebP ('equirect' 512x256 or 'thumb' 128x128) if present.
 * Returns null cleanly when the optional atlas folder has not been baked yet (zero 404 spam).
 */
export function loadWorldsmithAtlasImage(
  kind: 'equirect' | 'thumb',
  worldType: string | undefined,
): Promise<HTMLImageElement | null> {
  if (!worldType) return Promise.resolve(null);
  const key = `${kind}:${worldType}`;
  if (atlasImgCache.has(key)) return Promise.resolve(atlasImgCache.get(key) ?? null);
  const pending = atlasImgInFlight.get(key);
  if (pending) return pending;

  const job = ensureAtlasManifest()
    .then((types) => {
      if (!types || !types.has(worldType)) {
        atlasImgCache.set(key, null);
        return null;
      }
      return new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          atlasImgCache.set(key, img);
          resolve(img);
        };
        img.onerror = () => {
          atlasImgCache.set(key, null);
          resolve(null);
        };
        img.src = `${vendorBaseUrl()}atlas/${kind}/${worldType}.webp`;
      });
    })
    .finally(() => {
      atlasImgInFlight.delete(key);
    });

  atlasImgInFlight.set(key, job);
  return job;
}

export function getCachedAtlasImage(
  kind: 'equirect' | 'thumb',
  worldType: string | undefined,
): HTMLImageElement | null {
  if (!worldType) return null;
  return atlasImgCache.get(`${kind}:${worldType}`) ?? null;
}

/**
 * Returns true for every body that Worldsmith owns 100% (all planets, dwarfs, regular moons, belts).
 * Stars, Comets, MinorAsteroids, and irregular moons stay on SI-Stars' own Three.js renderers.
 */
export function isWorldsmithBody(body: SystemBodyView | MoonView): boolean {
  if ('isIrregular' in body && body.isIrregular) return false;
  return body.bodyType !== 'Comet' && body.bodyType !== 'MinorAsteroid';
}

export function formatWorldTypeTitle(worldType: string | undefined, fallbackBodyType: BodyType): string {
  if (!worldType) return fallbackBodyType;
  const info = window.WS?.embed?.getType(worldType);
  if (info?.name) return info.name;
  return worldType
    .split('-')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

export function resolveWorldsmithParams(
  body: SystemBodyView | MoonView,
  star: StarView,
): { typeId: string; seed: number; overrides: Record<string, unknown> } {
  const typeId = body.worldType;
  if (!typeId) {
    throw new Error(
      `[Worldsmith] Missing worldType on "${body.name}" (bodyType=${body.bodyType}). ` +
        `Rebuild WASM engine so system_gen.rs populates worldType.`,
    );
  }
  const seed = Math.max(1, (body.seed >>> 0) % 999_999);
  const overrides: Record<string, unknown> = {
    star: {
      temperature: Math.round(Math.max(1800, Math.min(30000, star.tempK || 5778))),
    },
    shading: {
      // Disable heavy on-zoom close-up shader variant compilation (prevents GPU freeze when zooming in)
      closeup: false,
    },
    // Skip Worldsmith's decorative terra-moons shader (68s compile stall on NVIDIA OpenGL ES 3.2;
    // SI-Stars already lists and renders each real moon individually).
    moons: [],
  };
  if ('hasRings' in body) {
    overrides.rings = { enabled: !!body.hasRings };
    overrides.gas = { rings: { enabled: !!body.hasRings } };
  }
  return { typeId, seed, overrides };
}

// ---- LRU caches for equirectangular maps (Orrery) & thumbnails (UI) ----
const MAX_EQUIRECT_CACHE = 48;
const MAX_THUMB_CACHE = 120;
const equirectCache = new Map<string, HTMLCanvasElement>();
const equirectInFlight = new Map<string, Promise<HTMLCanvasElement | null>>();
const thumbCache = new Map<string, HTMLCanvasElement>();
const thumbInFlight = new Map<string, Promise<HTMLCanvasElement | null>>();

function lruSet<V>(map: Map<string, V>, key: string, val: V, max: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) {
    const first = map.keys().next().value;
    if (first !== undefined) map.delete(first);
  }
}

export function getCachedWorldsmithEquirect(
  body: SystemBodyView | MoonView,
  star: StarView,
  width: number,
  height: number,
): HTMLCanvasElement | null {
  if (!body.worldType) return null;
  const key = `${body.worldType}:${body.seed >>> 0}:${Math.round(star.tempK)}:${width}x${height}`;
  return equirectCache.get(key) ?? null;
}

export function bakeWorldsmithEquirect(
  body: SystemBodyView | MoonView,
  star: StarView,
  width = 512,
  height = 256,
  quality: 'orrery' | 'low' | 'medium' | 'high' = 'orrery',
): Promise<HTMLCanvasElement | null> {
  const { typeId, seed, overrides } = resolveWorldsmithParams(body, star);
  const key = `${typeId}:${body.seed >>> 0}:${Math.round(star.tempK)}:${width}x${height}`;
  const cached = equirectCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = equirectInFlight.get(key);
  if (pending) return pending;

  const job = ensureWorldsmithLoaded()
    .then((ws) =>
      ws.embed.bakeEquirect(typeId, seed, overrides, {
        width,
        height,
        quality,
        cancellable: true,
        waitForViewer: false,
      }),
    )
    .then((canvas) => {
      if (canvas) lruSet(equirectCache, key, canvas, MAX_EQUIRECT_CACHE);
      return canvas;
    })
    .finally(() => {
      equirectInFlight.delete(key);
    });

  equirectInFlight.set(key, job);
  return job;
}

export function renderWorldsmithThumbnail(
  body: SystemBodyView | MoonView,
  star: StarView,
  size = 96,
): Promise<HTMLCanvasElement | null> {
  const { typeId, seed, overrides } = resolveWorldsmithParams(body, star);
  const key = `${typeId}:${body.seed >>> 0}:${Math.round(star.tempK)}:${size}`;
  const cached = thumbCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = thumbInFlight.get(key);
  if (pending) return pending;

  const job = ensureWorldsmithLoaded()
    .then((ws) => ws.embed.renderThumbnail(typeId, seed, overrides, { size, quality: 'low', cancellable: true }))
    .then((canvas) => {
      if (canvas) lruSet(thumbCache, key, canvas, MAX_THUMB_CACHE);
      return canvas;
    })
    .finally(() => {
      thumbInFlight.delete(key);
    });

  thumbInFlight.set(key, job);
  return job;
}

export function getCachedWorldsmithThumbnail(
  body: SystemBodyView | MoonView,
  star: StarView,
): HTMLCanvasElement | null {
  if (!body.worldType) return null;
  const prefix = `${body.worldType}:${body.seed >>> 0}:${Math.round(star.tempK)}:`;
  for (const [k, v] of thumbCache.entries()) {
    if (k.startsWith(prefix)) return v;
  }
  return null;
}

export function getWorldsmithSwatch(worldType: string | undefined, fallbackBodyType: BodyType): string {
  if (worldType) {
    const info = window.WS?.embed?.getType(worldType);
    if (info?.swatch) return info.swatch;
  }
  switch (fallbackBodyType) {
    case 'Terrestrial': return '#3f86c4';
    case 'Oceanic': return '#1f5f9e';
    case 'Desert': return '#d6a05a';
    case 'Ice': return '#a9d4e8';
    case 'Volcanic': return '#e2561c';
    case 'GasGiant': return '#d8b48a';
    case 'IceGiant': return '#4a8fd4';
    case 'AsteroidBelt':
    case 'KuiperBelt': return '#9a8a7a';
    default: return '#8c8884';
  }
}

export interface WorldsmithSurveyData {
  summary: string;
  density: number | null;
  pressureBar: number | null;
  dayHours: number | null;
  tidallyLocked: boolean;
  atmosphere: Array<{ gas: string; formula: string | null; pct: number }>;
  hazards: Array<{ name: string; severe: boolean }>;
  resources: Array<{ name: string; abundance: number | null }>;
}

const GAS_NAMES: Record<string, string> = {
  N2: 'Nitrogen', O2: 'Oxygen', CO2: 'Carbon dioxide', Ar: 'Argon', H2O: 'Water vapour',
  CH4: 'Methane', H2: 'Hydrogen', He: 'Helium', NH3: 'Ammonia', SO2: 'Sulfur dioxide',
  H2S: 'Hydrogen sulfide', CO: 'Carbon monoxide', Ne: 'Neon', Na: 'Sodium', K: 'Potassium',
  C2H6: 'Ethane', C2H2: 'Acetylene', C2H4: 'Ethylene', C3H8: 'Propane', HCN: 'Hydrogen cyanide',
  SiO: 'Silicon monoxide', SiO2: 'Silica vapour', TiO: 'Titanium oxide', VO: 'Vanadium oxide',
  Xe: 'Xenon', Kr: 'Krypton', NO: 'Nitric oxide', NO2: 'Nitrogen dioxide', N2O: 'Nitrous oxide',
  O3: 'Ozone', HCl: 'Hydrogen chloride', HF: 'Hydrogen fluoride', Cl2: 'Chlorine',
  H2SO4: 'Sulfuric acid', PH3: 'Phosphine', Fe: 'Iron vapour', Mg: 'Magnesium',
  S2: 'Sulfur', S8: 'Sulfur', NH4SH: 'Ammonium hydrosulfide',
};

const surveyCache = new Map<string, WorldsmithSurveyData>();

function subDigits(s: string): string {
  return s.replace(/(?<=[A-Za-z)])\d+/g, (d) =>
    [...d].map((c) => '₀₁₂₃₄₅₆₇₈₉'[Number(c)] ?? c).join(''),
  );
}

/**
 * Generates Worldsmith's full planetary survey (summary, atmosphere chemistry, hazards, exotic resources,
 * pressure/density/day length) deterministically on CPU (<1ms, cached).
 */
export async function getWorldsmithSurvey(
  body: SystemBodyView | MoonView,
  star: StarView,
): Promise<WorldsmithSurveyData | null> {
  if (!body.worldType || !isWorldsmithBody(body)) return null;
  const { typeId, seed, overrides } = resolveWorldsmithParams(body, star);
  const key = `${typeId}:${seed}:${Math.round(star.tempK)}`;
  const cached = surveyCache.get(key);
  if (cached) return cached;

  const ws = await ensureWorldsmithLoaded();
  if (!ws.gen?.createSpec) return null;
  const spec = ws.gen.createSpec(typeId, seed, overrides);
  const phys = spec.physical ?? {};
  const game = spec.game ?? {};

  const atmosphere = Array.isArray(phys.atmosphere)
    ? phys.atmosphere
        .filter((g) => g && Number.isFinite(+g.pct) && +g.pct > 0)
        .sort((a, b) => +b.pct - +a.pct)
        .slice(0, 6)
        .map((g) => {
          const raw = String(g.gas);
          const name = GAS_NAMES[raw] ?? raw;
          const formula = g.formula ? subDigits(String(g.formula)) : GAS_NAMES[raw] ? subDigits(raw) : null;
          return { gas: name, formula, pct: +g.pct };
        })
    : [];

  const hazards = Array.isArray(game.hazards)
    ? game.hazards.map((z) => {
        const name = typeof z === 'string' ? z : z?.name || z?.label || String(z);
        const lvl = typeof z === 'object' && z ? z.severity ?? z.level : null;
        const severe =
          (typeof lvl === 'number' && lvl >= 4) ||
          /^(severe|extreme|lethal|critical)$/i.test(String(lvl ?? ''));
        return { name, severe };
      })
    : [];

  const resources = Array.isArray(game.resources)
    ? game.resources.map((r) => {
        const name = typeof r === 'string' ? r : r?.name || String(r);
        const ab =
          typeof r === 'object' && r && typeof r.abundance === 'number' && Number.isFinite(r.abundance)
            ? Math.max(0, Math.min(5, Math.round(r.abundance)))
            : null;
        return { name, abundance: ab };
      })
    : [];

  const out: WorldsmithSurveyData = {
    summary: game.summary || spec.description || '',
    density: typeof phys.density === 'number' && Number.isFinite(phys.density) ? phys.density : null,
    pressureBar: typeof phys.pressureBar === 'number' && Number.isFinite(phys.pressureBar) ? phys.pressureBar : null,
    dayHours: typeof phys.dayHours === 'number' && Number.isFinite(phys.dayHours) ? phys.dayHours : null,
    tidallyLocked: !!phys.tidallyLocked,
    atmosphere,
    hazards,
    resources,
  };
  if (surveyCache.size > 160) surveyCache.clear();
  surveyCache.set(key, out);
  return out;
}

export function cancelWorldsmithBackgroundBakes(): void {
  window.WS?.embed?.cancelBackgroundBakes?.();
}

// ---- Per-system VRAM stash lifecycle ----
let activeSystemId: number | null = null;
const previewHosts = new Set<WorldsmithPreviewHost>();

/**
 * Call whenever the player opens or switches to a star system.
 * Planets in the same system stay resident in Worldsmith's VRAM stash (0ms revisit);
 * switching to a DIFFERENT star system automatically clears the stash.
 */
export function setActiveWorldsmithSystem(systemId: number | null): void {
  if (systemId === activeSystemId) return;
  activeSystemId = systemId;
  for (const host of previewHosts) {
    host.clearSystemStash();
  }
}

/**
 * Progressive live Worldsmith WebGL2 viewer overlay mounted next to IsolatedObject3DRenderer.
 * Stage 1 (0ms) remains visible on the host canvas while Stage 2 (live Worldsmith) compiles/bakes
 * in the background; once ready, Worldsmith smoothly cross-fades in and caches in the system stash.
 */
export class WorldsmithPreviewHost {
  private readonly hostCanvas: HTMLCanvasElement;
  private wsCanvas: HTMLCanvasElement | null = null;
  private statusPill: HTMLDivElement | null = null;
  private errorBox: HTMLDivElement | null = null;
  private viewer: WorldsmithViewer | null = null;
  private active = false;
  private liveRevealed = false;
  private spinPaused = false;
  private loadSeq = 0;
  private warmTimer: number | null = null;
  private warmTarget: ReturnType<typeof resolveWorldsmithParams> | null = null;
  private requestedAt = 0;
  private fromStash = false;
  private debounceTimer: number | null = null;
  private onLiveReadyCb: (() => void) | null = null;

  constructor(hostCanvas: HTMLCanvasElement) {
    this.hostCanvas = hostCanvas;
    previewHosts.add(this);
  }

  private ensureElements(): HTMLCanvasElement {
    const parent = this.hostCanvas.parentElement;
    if (!parent) {
      throw new Error('[Worldsmith] Preview canvas has no parent container.');
    }
    if (!this.wsCanvas) {
      const style = window.getComputedStyle(parent);
      if (style.position === 'static') {
        parent.style.position = 'relative';
      }
      const c = document.createElement('canvas');
      c.className = 'worldsmith-preview-canvas';
      c.style.position = 'absolute';
      c.style.inset = '0';
      c.style.width = '100%';
      c.style.height = '100%';
      c.style.display = 'none';
      c.style.opacity = '0';
      c.style.transition = 'opacity 280ms ease';
      c.style.pointerEvents = 'none';
      c.style.zIndex = '2';
      c.style.borderRadius = 'inherit';
      parent.appendChild(c);
      this.wsCanvas = c;

      const status = document.createElement('div');
      status.className = 'worldsmith-status-pill';
      status.style.position = 'absolute';
      status.style.right = '12px';
      status.style.top = '12px';
      status.style.zIndex = '3';
      status.style.display = 'none';
      status.style.padding = '5px 10px';
      status.style.borderRadius = '6px';
      status.style.background = 'rgba(8, 12, 22, 0.82)';
      status.style.border = '1px solid rgba(148, 163, 184, 0.25)';
      status.style.color = '#cbd5e1';
      status.style.fontFamily = 'monospace';
      status.style.fontSize = '11px';
      status.style.pointerEvents = 'none';
      parent.appendChild(status);
      this.statusPill = status;

      const err = document.createElement('div');
      err.className = 'worldsmith-error-overlay';
      err.style.position = 'absolute';
      err.style.inset = '0';
      err.style.display = 'none';
      err.style.zIndex = '4';
      err.style.background = 'rgba(15, 10, 18, 0.92)';
      err.style.color = '#fca5a5';
      err.style.fontFamily = 'monospace';
      err.style.fontSize = '12px';
      err.style.padding = '16px';
      err.style.whiteSpace = 'pre-wrap';
      err.style.overflow = 'auto';
      parent.appendChild(err);
      this.errorBox = err;
    }
    return this.wsCanvas;
  }

  private showError(msg: string): void {
    console.error('[Worldsmith]', msg);
    if (this.errorBox) {
      this.errorBox.textContent = `Worldsmith WebGL2 Error:\n${msg}`;
      this.errorBox.style.display = 'block';
    }
  }

  private setStatus(msg: string | null): void {
    if (!this.statusPill) return;
    if (msg) {
      this.statusPill.textContent = msg;
      this.statusPill.style.display = 'block';
    } else {
      this.statusPill.style.display = 'none';
    }
  }

  private clearError(): void {
    if (this.errorBox) {
      this.errorBox.style.display = 'none';
      this.errorBox.textContent = '';
    }
  }

  public isActive(): boolean {
    return this.active && this.liveRevealed;
  }

  public clearSystemStash(): void {
    this.viewer?.clearStash();
  }

  public setSpinPaused(paused: boolean): void {
    this.spinPaused = paused;
    if (this.viewer) {
      this.viewer.engine.settings.animate = !paused;
      this.viewer.invalidate();
    }
  }

  public isSpinPaused(): boolean {
    return this.spinPaused;
  }

  private reveal(canvas: HTMLCanvasElement): void {
    if (!this.active || !this.viewer) return;
    const shownMs = Math.round(performance.now() - this.requestedAt);
    this.liveRevealed = true;
    this.setStatus(null);
    canvas.style.opacity = '1';
    canvas.style.pointerEvents = 'auto';
    this.onLiveReadyCb?.();
    const d = this.viewer.getDiagnostics();
    const spec = this.viewer.engine.spec;
    // Snapshot primitives now. DevTools collapses nested objects on bulk copy.
    const line = JSON.stringify({
      type: spec?.typeId,
      seed: spec?.seed,
      shownMs,
      fromStash: this.fromStash,
      slowCompiler: d.slowCompiler,
      stashCount: d.stashCount,
      bakerTimings: this.fromStash ? null : d.bakerTimings,
      pendingAtLayout: this.fromStash ? undefined : d.pendingAtLayout,
      queuedBeforeBase: this.fromStash ? undefined : d.queuedBeforeBase,
      warmDraws: d.warmDraws.filter(label => label.startsWith(`${spec?.typeId}#${spec?.seed}/`) || !label.includes('#')),
      newShaders: d.newShaders,
    });
    const history = window.worldsmithLog ??= [];
    history.push(line);
    if (history.length > 100) history.shift();
    console.info('[Worldsmith Shown] ' + line);
  }

  public prepareBody(body: SystemBodyView | MoonView, star: StarView): void {
    if ((this.active && !this.liveRevealed) || !body.worldType || !isWorldsmithBody(body)) return;
    this.warmTarget = resolveWorldsmithParams(body, star);
    if (!this.viewer) this.prewarm();
    else this.pumpWarmup();
  }

  private pumpWarmup(): void {
    if (!this.viewer || (this.active && !this.liveRevealed)) return;
    if (this.warmTarget) {
      const { typeId, seed, overrides } = this.warmTarget;
      this.warmTarget = null;
      this.viewer.queuePrewarm(typeId, seed, overrides);
    }
    if (!this.viewer.pumpPrewarm() || this.warmTimer !== null) return;
    this.warmTimer = window.setTimeout(() => {
      this.warmTimer = null;
      this.pumpWarmup();
    }, 100);
  }

  /**
   * Prepare shader programs and exercise common terrain draws while the viewer is idle.
   */
  public prewarm(): void {
    if (this.viewer || this.active) return;
    const canvas = this.ensureElements();
    ensureWorldsmithLoaded()
      .then((ws) => {
        if (this.viewer) return;
        this.viewer = ws.embed.createViewer(canvas, {
          quality: 'low',
          keptWorlds: 6,
          animate: true,
          hidePrevious: true,
          onProgress: (p) => {
            if (!this.active || this.liveRevealed) return;
            if (p >= 0.995) {
              this.setStatus(null);
            } else {
              const pct = Math.max(1, Math.round(p * 100));
              this.setStatus(`Worldsmith: refining 3D detail (${pct}%)…`);
            }
          },
          onShown: () => this.reveal(canvas),
          onError: (err, phase) => {
            this.setStatus(null);
            const text = err instanceof Error ? err.message : String(err);
            this.showError(`${phase ? `[${phase}] ` : ''}${text}`);
          },
        });
        this.pumpWarmup();
      })
      .catch(() => {
        // Silent during background prewarm; real errors surface loudly in show()
      });
  }

  public show(body: SystemBodyView | MoonView, star: StarView, onLiveReady?: () => void): void {
    this.warmTarget = null;
    this.requestedAt = performance.now();
    // Prevent a previous load revealing its canvas during the debounce interval.
    this.viewer?.stop();
    this.active = true;
    this.liveRevealed = false;
    this.onLiveReadyCb = onLiveReady ?? null;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const seq = ++this.loadSeq;
    const canvas = this.ensureElements();
    this.clearError();

    // Keep Stage 1 hostCanvas visible & interactive until Stage 2 live Worldsmith finishes!
    this.hostCanvas.style.visibility = 'visible';
    canvas.style.display = 'block';
    canvas.style.opacity = '0';
    canvas.style.pointerEvents = 'none';

    let params: { typeId: string; seed: number; overrides: Record<string, unknown> };
    try {
      params = resolveWorldsmithParams(body, star);
    } catch (err) {
      this.setStatus(null);
      this.showError(err instanceof Error ? err.message : String(err));
      return;
    }

    const alreadyStashed = !!this.viewer?.isStashed(params.typeId, params.seed);
    this.fromStash = alreadyStashed;
    const delayMs = alreadyStashed ? 0 : 90;
    if (!alreadyStashed) {
      this.setStatus(`Worldsmith: refining ${formatWorldTypeTitle(body.worldType, body.bodyType)}…`);
    } else {
      this.setStatus(null);
    }

    const startLoad = () => {
      if (!this.active || seq !== this.loadSeq) return;
      ensureWorldsmithLoaded()
        .then((ws) => {
          if (!this.active || seq !== this.loadSeq) return;
          if (!this.viewer || this.viewer.engine.lost) {
            this.viewer?.dispose();
            this.viewer = ws.embed.createViewer(canvas, {
              quality: 'low',
              keptWorlds: 6,
              animate: true,
              hidePrevious: true,
              onProgress: (p) => {
                if (!this.active || this.liveRevealed) return;
                if (p >= 0.995) {
                  this.setStatus(null);
                } else {
                  const pct = Math.max(1, Math.round(p * 100));
                  this.setStatus(`Worldsmith: refining 3D detail (${pct}%)…`);
                }
              },
              onShown: () => this.reveal(canvas),
              onError: (err, phase) => {
                this.setStatus(null);
                const text = err instanceof Error ? err.message : String(err);
                this.showError(`${phase ? `[${phase}] ` : ''}${text}`);
              },
            });
          }
          this.viewer.engine.settings.animate = !this.spinPaused;
          this.viewer.start();
          return this.viewer.load(params.typeId, params.seed, params.overrides, { hold: false, stash: true });
        })
        .catch((err) => {
          if (!this.active || seq !== this.loadSeq) return;
          this.setStatus(null);
          this.showError(err instanceof Error ? err.message : String(err));
        });
    };

    if (delayMs === 0) {
      startLoad();
    } else {
      this.debounceTimer = window.setTimeout(() => {
        this.debounceTimer = null;
        startLoad();
      }, delayMs);
    }
  }

  public hide(): void {
    this.active = false;
    this.liveRevealed = false;
    this.onLiveReadyCb = null;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.loadSeq++;
    this.viewer?.stop();
    cancelWorldsmithBackgroundBakes();
    this.setStatus(null);
    if (this.wsCanvas) {
      this.wsCanvas.style.opacity = '0';
      this.wsCanvas.style.pointerEvents = 'none';
      this.wsCanvas.style.display = 'none';
    }
    this.clearError();
    this.hostCanvas.style.visibility = 'visible';
  }

  public capturePngBlob(): Promise<Blob | null> {
    if (!this.active || !this.liveRevealed || !this.viewer) return Promise.resolve(null);
    const dataUrl = this.viewer.capture();
    if (!dataUrl) return Promise.resolve(null);
    return fetch(dataUrl)
      .then((r) => r.blob())
      .catch(() => null);
  }

  public dispose(): void {
    this.hide();
    if (this.warmTimer !== null) window.clearTimeout(this.warmTimer);
    previewHosts.delete(this);
    this.viewer?.dispose();
    this.viewer = null;
    this.wsCanvas?.remove();
    this.wsCanvas = null;
    this.statusPill?.remove();
    this.statusPill = null;
    this.errorBox?.remove();
    this.errorBox = null;
  }
}
