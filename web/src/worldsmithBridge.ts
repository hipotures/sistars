import type { BodyType, MoonView, StarView, SystemBodyView } from './types';

// Bridge between SI-Stars and the vendored headless Worldsmith engine
// (Upstream: https://github.com/ovidiuvio/worldsmith, MIT License, Copyright (c) 2026 Ovidiu Ionescu).
// No silent fallback for planets: any load or WebGL2 error is surfaced explicitly.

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
  load: (typeId: string, seed: number, overrides?: Record<string, unknown> | null) => Promise<boolean>;
  start: () => void;
  stop: () => void;
  setQuality: (q: 'low' | 'medium' | 'high' | 'ultra' | 'max') => void;
  setSun: (azimuthDeg: number | null, elevationDeg: number | null) => void;
  capture: () => string | null;
  invalidate: () => void;
  dispose: () => void;
}

interface WorldsmithGlobal {
  VERSION: string;
  embed: {
    createViewer: (
      canvas: HTMLCanvasElement,
      opts?: {
        quality?: 'low' | 'medium' | 'high' | 'ultra' | 'max';
        animate?: boolean;
        onError?: (err: unknown, phase?: string) => void;
        onProgress?: (p: number) => void;
        onShown?: (spec: unknown) => void;
      },
    ) => WorldsmithViewer;
    bakeEquirect: (
      typeId: string,
      seed: number,
      overrides?: Record<string, unknown> | null,
      opts?: { width?: number; height?: number; quality?: 'orrery' | 'low' | 'medium' | 'high'; clouds?: boolean; cancellable?: boolean; waitForViewer?: boolean },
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
  }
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
    const base = ((import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/').replace(/\/?$/, '/');
    const url = `${base}vendor/worldsmith/worldsmith-engine.js`;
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
  };
  if ('hasRings' in body) {
    overrides.rings = { enabled: !!body.hasRings };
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

export function cancelWorldsmithBackgroundBakes(): void {
  window.WS?.embed?.cancelBackgroundBakes?.();
}

/**
 * Live Worldsmith WebGL2 viewer overlay mounted next to a host canvas (used by IsolatedObject3DRenderer
 * for 100% of planets, dwarfs, regular moons, and asteroid/Kuiper belts).
 */
export class WorldsmithPreviewHost {
  private readonly hostCanvas: HTMLCanvasElement;
  private wsCanvas: HTMLCanvasElement | null = null;
  private statusPill: HTMLDivElement | null = null;
  private errorBox: HTMLDivElement | null = null;
  private viewer: WorldsmithViewer | null = null;
  private active = false;
  private loadSeq = 0;

  constructor(hostCanvas: HTMLCanvasElement) {
    this.hostCanvas = hostCanvas;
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
      c.style.zIndex = '2';
      c.style.borderRadius = 'inherit';
      parent.appendChild(c);
      this.wsCanvas = c;

      const status = document.createElement('div');
      status.className = 'worldsmith-status-pill';
      status.style.position = 'absolute';
      status.style.left = '12px';
      status.style.bottom = '12px';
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
      err.style.zIndex = '3';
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
    return this.active;
  }

  public show(body: SystemBodyView | MoonView, star: StarView): void {
    this.active = true;
    const seq = ++this.loadSeq;
    const canvas = this.ensureElements();
    this.clearError();
    this.setStatus(`Worldsmith: loading ${formatWorldTypeTitle(body.worldType, body.bodyType)}…`);
    canvas.style.display = 'block';
    this.hostCanvas.style.visibility = 'hidden';

    let params: { typeId: string; seed: number; overrides: Record<string, unknown> };
    try {
      params = resolveWorldsmithParams(body, star);
    } catch (err) {
      this.setStatus(null);
      this.showError(err instanceof Error ? err.message : String(err));
      return;
    }

    ensureWorldsmithLoaded()
      .then((ws) => {
        if (!this.active || seq !== this.loadSeq) return;
        if (!this.viewer || this.viewer.engine.lost) {
          this.viewer?.dispose();
          this.viewer = ws.embed.createViewer(canvas, {
            quality: 'low',
            animate: true,
            onProgress: (p) => {
              if (!this.active) return;
              if (p >= 0.995) {
                this.setStatus(null);
              } else {
                const pct = Math.max(1, Math.round(p * 100));
                this.setStatus(`Worldsmith: baking GPU shaders (${pct}%)…`);
              }
            },
            onShown: () => {
              if (!this.active) return;
              this.setStatus(null);
            },
            onError: (err, phase) => {
              this.setStatus(null);
              const text = err instanceof Error ? err.message : String(err);
              this.showError(`${phase ? `[${phase}] ` : ''}${text}`);
            },
          });
        }
        this.viewer.start();
        return this.viewer.load(params.typeId, params.seed, params.overrides);
      })
      .catch((err) => {
        if (!this.active || seq !== this.loadSeq) return;
        this.setStatus(null);
        this.showError(err instanceof Error ? err.message : String(err));
      });
  }

  public hide(): void {
    this.active = false;
    this.loadSeq++;
    this.viewer?.stop();
    cancelWorldsmithBackgroundBakes();
    this.setStatus(null);
    if (this.wsCanvas) this.wsCanvas.style.display = 'none';
    this.clearError();
    this.hostCanvas.style.visibility = 'visible';
  }

  public capturePngBlob(): Promise<Blob | null> {
    if (!this.active || !this.viewer) return Promise.resolve(null);
    const dataUrl = this.viewer.capture();
    if (!dataUrl) return Promise.resolve(null);
    return fetch(dataUrl)
      .then((r) => r.blob())
      .catch(() => null);
  }

  public dispose(): void {
    this.hide();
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
