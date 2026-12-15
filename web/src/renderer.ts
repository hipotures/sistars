import type {
  CombatFxView,
  FleetView,
  GalaxyShape,
  HudSnapshot,
  JumpFxView,
  MapSelection,
  RenderFrame,
  ScannerFieldSettings,
} from './types';
import { type BgStarSpec, WebGpuGalaxyBackend } from './webgpu';

export type RenderBackendName = 'WebGPU' | 'Canvas2D';

export type HitTarget =
  | { kind: 'planet'; index: number }
  | { kind: 'fleet'; index: number }
  | { kind: 'wormhole'; index: number }
  | { kind: 'debris'; index: number }
  | null;

export const PLANET_STRIDE = 7; // [x, y, owner, factories, hab, hasGate, crustSum]
export const FLEET_STRIDE = 7;  // [x, y, targetX, targetY, emp, typeCode, flags]
export const DEBRIS_STRIDE = 3; // [x, y, totalKt]

const MAX_VISIBLE_PLANET_LABELS = 250;

function galaxyShapeCode(shape: GalaxyShape): number {
  switch (shape) {
    case 'spiral':
      return 0;
    case 'random':
      return 1;
    case 'ring':
      return 2;
    case 'clusters':
      return 3;
    case 'elliptical':
      return 4;
    case 'irregular':
      return 5;
    default:
      return 0;
  }
}

function generateParallaxStars(): BgStarSpec[] {
  // Deterministic Mulberry32 PRNG so the starfield is crisp and reproducible
  let seed = 0x51a7a123;
  const rand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const stars: BgStarSpec[] = [];
  const layers: { count: number; depth: number; rMin: number; rMax: number; aMin: number; aMax: number }[] = [
    { count: 920, depth: 0.055, rMin: 0.55, rMax: 1.15, aMin: 0.12, aMax: 0.34 },
    { count: 520, depth: 0.145, rMin: 0.95, rMax: 1.75, aMin: 0.22, aMax: 0.52 },
    { count: 160, depth: 0.28, rMin: 1.45, rMax: 2.45, aMin: 0.38, aMax: 0.76 },
  ];

  for (const layer of layers) {
    for (let i = 0; i < layer.count; i++) {
      // Bias slightly toward faint stars within each layer for natural astronomy distribution
      const sizeT = Math.pow(rand(), 1.65);
      stars.push({
        x: rand(),
        y: rand(),
        r: layer.rMin + sizeT * (layer.rMax - layer.rMin),
        a: layer.aMin + Math.pow(rand(), 1.2) * (layer.aMax - layer.aMin),
        depth: layer.depth * (0.85 + rand() * 0.3),
        temp: rand(),
        phase: rand() * Math.PI * 2,
      });
    }
  }
  return stars;
}

interface ViewportTransform {
  scale: number;
  offX: number;
  offY: number;
}

function hexToRgbTuple(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '56,189,248';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '56,189,248';
  return `${r},${g},${b}`;
}

export class GalaxyRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private fallbackCtx: CanvasRenderingContext2D | null = null;
  private fallbackToOverlay = false;
  private gpuBackend: WebGpuGalaxyBackend | null = null;
  private lastCanvasDrawnInstances = 0;

  private worldW: number;
  private worldH: number;
  private cssW = window.innerWidth;
  private cssH = window.innerHeight;
  private dpr = 1;
  private readonly bgStars: BgStarSpec[];
  private readonly startTimeMs = performance.now();
  private readonly glowSpriteCache = new Map<string, HTMLCanvasElement>();
  private combatFx: (CombatFxView & { maxTtl: number })[] = [];
  private jumpFx: JumpFxView[] = [];
  private hasSelectionPulse = false;
  private zoom = 1.0;
  private panX = 0;
  private panY = 0;

  // Reusable scratch buffer for visible planet label culling (avoids per-frame allocation)
  private readonly visiblePlanetIndices = new Int32Array(MAX_VISIBLE_PLANET_LABELS);

  public static async create(
    canvas: HTMLCanvasElement,
    overlayCanvas: HTMLCanvasElement,
    worldW: number,
    worldH: number,
  ): Promise<GalaxyRenderer> {
    const renderer = new GalaxyRenderer(canvas, overlayCanvas, worldW, worldH);
    await renderer.initBackend();
    return renderer;
  }

  private constructor(
    canvas: HTMLCanvasElement,
    overlayCanvas: HTMLCanvasElement,
    worldW: number,
    worldH: number,
  ) {
    this.canvas = canvas;
    this.overlayCanvas = overlayCanvas;
    const octx = overlayCanvas.getContext('2d');
    if (!octx) {
      throw new Error('Failed to acquire 2D overlay canvas context');
    }
    this.overlayCtx = octx;
    this.worldW = worldW;
    this.worldH = worldH;

    this.bgStars = generateParallaxStars();

    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.visualViewport?.addEventListener('resize', () => this.resize());
  }

  private async initBackend(): Promise<void> {
    const gpu = await WebGpuGalaxyBackend.create(this.canvas, this.bgStars, () => {
      // Automatic fallback if WebGPU device is lost at runtime
      this.gpuBackend = null;
      this.ensureCanvas2dFallback();
    });
    if (gpu) {
      this.gpuBackend = gpu;
    } else {
      this.ensureCanvas2dFallback();
    }
  }

  private ensureCanvas2dFallback(): void {
    if (this.fallbackCtx) return;
    const ctx = this.canvas.getContext('2d');
    if (ctx) {
      this.fallbackCtx = ctx;
      this.fallbackToOverlay = false;
    } else {
      // A <canvas> previously bound to 'webgpu' cannot return a '2d' context per HTML spec.
      // Fall back to rendering the base galaxy layer onto overlayCtx and make the stale WebGPU
      // canvas transparent (using opacity:0 instead of visibility:hidden so wheel/pointer events still work).
      this.fallbackCtx = this.overlayCtx;
      this.fallbackToOverlay = true;
      this.canvas.style.opacity = '0';
    }
  }

  public get backendName(): RenderBackendName {
    return this.gpuBackend ? 'WebGPU' : 'Canvas2D';
  }

  public get drawnInstanceCount(): number {
    return this.gpuBackend ? this.gpuBackend.lastDrawnInstances : this.lastCanvasDrawnInstances;
  }

  public get hasActiveFx(): boolean {
    return this.jumpFx.length > 0 || this.combatFx.length > 0 || this.hasSelectionPulse;
  }

  public resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.dpr = dpr;
    this.cssW = cssW;
    this.cssH = cssH;

    const bufW = Math.round(cssW * dpr);
    const bufH = Math.round(cssH * dpr);
    if (this.canvas.width !== bufW || this.canvas.height !== bufH) {
      this.canvas.width = bufW;
      this.canvas.height = bufH;
    }
    if (this.overlayCanvas.width !== bufW || this.overlayCanvas.height !== bufH) {
      this.overlayCanvas.width = bufW;
      this.overlayCanvas.height = bufH;
    }
    this.gpuBackend?.reconfigure();
  }

  public clearFx(): void {
    this.combatFx = [];
    this.jumpFx = [];
  }

  public ingestFx(hud: HudSnapshot): void {
    if (hud.newCombatFx.length > 0) {
      for (const fx of hud.newCombatFx) {
        const ttl = Math.max(fx.ttl, 26);
        this.combatFx.push({ ...fx, ttl, maxTtl: ttl });
      }
      if (this.combatFx.length > 50) {
        this.combatFx.splice(0, this.combatFx.length - 50);
      }
    }
    if (hud.newJumpFx.length > 0) {
      this.jumpFx.push(...hud.newJumpFx);
      if (this.jumpFx.length > 25) {
        this.jumpFx.splice(0, this.jumpFx.length - 25);
      }
    }
  }

  public setWorldSize(worldW: number, worldH: number): void {
    if (this.worldW !== worldW || this.worldH !== worldH) {
      this.worldW = worldW;
      this.worldH = worldH;
      this.resetCamera();
    }
  }

  public resetCamera(): void {
    this.zoom = 1.0;
    this.panX = 0;
    this.panY = 0;
  }

  public getCameraState(): { zoom: number; panX: number; panY: number } {
    return { zoom: this.zoom, panX: this.panX, panY: this.panY };
  }

  public setCameraState(state: { zoom: number; panX: number; panY: number }): void {
    this.zoom = state.zoom;
    this.panX = state.panX;
    this.panY = state.panY;
  }

  public panBy(dx: number, dy: number): void {
    this.panX += dx;
    this.panY += dy;
  }

  public focusOnWorldRegion(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    rightInsetPx = 0,
  ): void {
    const base = this.getBaseTransform();
    const padTop = this.getHudTopHeight() + 24;
    const padBot = 46;
    const padLeft = 36;
    const padRight = Math.max(36, rightInsetPx + 24);
    const visW = Math.max(120, this.cssW - padLeft - padRight);
    const visH = Math.max(120, this.cssH - padTop - padBot);

    const spanX = Math.max(140, (maxX - minX) * 2.6);
    const spanY = Math.max(140, (maxY - minY) * 2.6);
    const desiredScale = Math.min(visW / spanX, visH / spanY);
    const maxZoom = this.getMaxZoom();
    this.zoom = Math.max(1.2, Math.min(maxZoom * 0.5, desiredScale / base.scale));

    const newScale = base.scale * this.zoom;
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const targetScreenX = padLeft + visW * 0.5;
    const targetScreenY = padTop + visH * 0.5;

    this.panX = targetScreenX - cx * newScale - base.offX;
    this.panY = targetScreenY - cy * newScale - base.offY;
  }

  private getMaxZoom(): number {
    // Scale max zoom with galaxy physical span so 100k-star galaxies zoom to the same deep detail as small maps
    return Math.max(40.0, (Math.max(this.worldW, this.worldH) / 800) * 40.0);
  }

  public zoomAt(clientX: number, clientY: number, factor: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const before = this.getTransform();
    const wx = (mx - before.offX) / before.scale;
    const wy = (my - before.offY) / before.scale;

    this.zoom = Math.max(0.6, Math.min(this.getMaxZoom(), this.zoom * factor));

    const base = this.getBaseTransform();
    const newScale = base.scale * this.zoom;
    this.panX = mx - wx * newScale - base.offX;
    this.panY = my - wy * newScale - base.offY;
  }

  private getHudTopHeight(): number {
    const hudEl = document.querySelector('header.hud-top');
    return hudEl ? Math.ceil(hudEl.getBoundingClientRect().bottom) : 54;
  }

  private getBaseTransform(): ViewportTransform {
    const padTop = this.getHudTopHeight() + 10;
    const isNarrow = this.cssW <= 768;
    const padBot = isNarrow ? 20 : 34;
    const padX = isNarrow ? 12 : 24;
    const availW = Math.max(1, this.cssW - padX * 2);
    const availH = Math.max(1, this.cssH - padTop - padBot);
    const scale = Math.min(availW / this.worldW, availH / this.worldH);
    return {
      scale,
      offX: (this.cssW - this.worldW * scale) / 2,
      offY: padTop + (availH - this.worldH * scale) / 2,
    };
  }

  private getTransform(): ViewportTransform {
    const base = this.getBaseTransform();
    const scale = base.scale * this.zoom;
    return {
      scale,
      offX: base.offX + this.panX,
      offY: base.offY + this.panY,
    };
  }

  public hitTest(clientX: number, clientY: number, frame: RenderFrame): HitTarget {
    const rect = this.canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const { scale, offX, offY } = this.getTransform();

    let best: HitTarget = null;
    let bestScore = Infinity;

    // 1. Planets (18px radius, fast AABB reject for 100k+ stars)
    const planetCount = Math.floor(frame.planetsBuf.length / PLANET_STRIDE);
    for (let i = 0; i < planetCount; i++) {
      const off = i * PLANET_STRIDE;
      const dx = offX + frame.planetsBuf[off] * scale - mx;
      if (dx < -18 || dx > 18) continue;
      const dy = offY + frame.planetsBuf[off + 1] * scale - my;
      if (dy < -18 || dy > 18) continue;
      const d = Math.hypot(dx, dy);
      if (d <= 18 && d < bestScore) {
        bestScore = d;
        best = { kind: 'planet', index: i };
      }
    }

    // 2. Fleets (14px radius, slight priority boost so moving fleets near planets are clickable)
    const fleetCount = Math.floor(frame.fleetsBuf.length / FLEET_STRIDE);
    for (let i = 0; i < fleetCount; i++) {
      const off = i * FLEET_STRIDE;
      const dx = offX + frame.fleetsBuf[off] * scale - mx;
      if (dx < -14 || dx > 14) continue;
      const dy = offY + frame.fleetsBuf[off + 1] * scale - my;
      if (dy < -14 || dy > 14) continue;
      const d = Math.hypot(dx, dy);
      if (d <= 14 && d - 3 < bestScore) {
        bestScore = d - 3;
        best = { kind: 'fleet', index: i };
      }
    }

    // 3. Wormholes (both endpoints, 16px radius)
    for (let i = 0; i < frame.hud.wormholes.length; i++) {
      const wh = frame.hud.wormholes[i];
      const d1 = Math.hypot(offX + wh.x1 * scale - mx, offY + wh.y1 * scale - my);
      const d2 = Math.hypot(offX + wh.x2 * scale - mx, offY + wh.y2 * scale - my);
      const d = Math.min(d1, d2);
      if (d <= 16 && d < bestScore) {
        bestScore = d;
        best = { kind: 'wormhole', index: i };
      }
    }

    // 4. Debris fields (12px radius)
    const debrisCount = Math.floor(frame.debrisBuf.length / DEBRIS_STRIDE);
    for (let i = 0; i < debrisCount; i++) {
      const off = i * DEBRIS_STRIDE;
      const dx = offX + frame.debrisBuf[off] * scale;
      const dy = offY + frame.debrisBuf[off + 1] * scale;
      const d = Math.hypot(dx - mx, dy - my);
      if (d <= 12 && d < bestScore) {
        bestScore = d;
        best = { kind: 'debris', index: i };
      }
    }

    return best;
  }

  private getGlowSprite(rgb: string): HTMLCanvasElement {
    let sprite = this.glowSpriteCache.get(rgb);
    if (sprite) return sprite;
    const size = 64;
    sprite = document.createElement('canvas');
    sprite.width = size;
    sprite.height = size;
    const sctx = sprite.getContext('2d');
    if (sctx) {
      const half = size * 0.5;
      const grad = sctx.createRadialGradient(half, half, 1, half, half, half);
      grad.addColorStop(0, `rgba(${rgb}, 0.16)`);
      grad.addColorStop(1, `rgba(${rgb}, 0)`);
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, size, size);
    }
    this.glowSpriteCache.set(rgb, sprite);
    return sprite;
  }

  private getDenseFactor(planetCount: number): number {
    const base =
      planetCount >= 5000
        ? 0.55
        : planetCount >= 450
          ? 0.72
          : planetCount >= 220
            ? 0.85
            : 1.0;
    const mobileScale = this.cssW < 640 ? 0.72 : 1.0;
    return base * mobileScale;
  }

  private planetRadius(owner: number, factories: number, hab: number, denseFactor: number): number {
    return (owner > 0 ? Math.min(13, 4 + Math.sqrt(factories) * 0.45) : 3 + hab * 2.5) * denseFactor;
  }

  public draw(
    frame: RenderFrame,
    crustRichness: number,
    selection: MapSelection,
    hovered: HitTarget,
    selectedFleet: FleetView | null,
    dataVersion = 0,
    fieldSettings: ScannerFieldSettings = {
      equilibriumMode: 'gap',
      contourMode: 'subtle',
      contourOpacity: 0.22,
      empireMask: 0xffff,
    },
    galaxyShape: GalaxyShape = 'spiral',
  ): void {
    const { hud, planetsBuf, fleetsBuf, debrisBuf } = frame;
    const transform = this.getTransform();
    const planetCount = Math.floor(planetsBuf.length / PLANET_STRIDE);
    const denseFactor = this.getDenseFactor(planetCount);
    const invCrustNorm = 1.0 / (crustRichness * 4);
    const empColors = hud.empires.map((emp) => emp.color);
    const empRanges: [number, number, number, number][] = hud.empires.map((emp) => [
      emp.loadout.scannerRange * (emp.prt === 'PRT_SS' ? 1.25 : 1.0),
      Math.max(emp.loadout.rangeCol, emp.loadout.rangeCruiser),
      emp.loadout.ecmJammerRange,
      emp.loadout.ecmJammerStrength,
    ]);

    const timeSec = (performance.now() - this.startTimeMs) * 0.001;
    const p0x = planetsBuf[0] ?? 1.0;
    const p0y = planetsBuf[1] ?? 1.0;
    const galaxySeed = (Math.sin(p0x * 0.0173 + p0y * 0.0291 + planetCount * 0.13) * 0.5 + 0.5) * 100.0;

    if (this.gpuBackend) {
      try {
        this.gpuBackend.render(
          {
            offX: transform.offX,
            offY: transform.offY,
            scale: transform.scale,
            zoom: this.zoom,
            viewportW: this.cssW,
            viewportH: this.cssH,
            denseFactor,
            invCrustNorm,
            planetCount,
            worldW: this.worldW,
            worldH: this.worldH,
            timeSec,
            galaxyShape: galaxyShapeCode(galaxyShape),
            panX: this.panX,
            panY: this.panY,
            galaxySeed,
            diffractionMode:
              fieldSettings.diffractionMode === 'hubble'
                ? 1
                : fieldSettings.diffractionMode === 'jwst'
                  ? 2
                  : 0,
          },
          empColors,
          empRanges,
          planetsBuf,
          fleetsBuf,
          debrisBuf,
          hud.wormholes,
          this.jumpFx,
          this.combatFx,
          dataVersion,
          fieldSettings,
        );
      } catch (err) {
        console.warn('[WebGPU] render failed, falling back to Canvas2D:', err);
        this.gpuBackend = null;
        this.ensureCanvas2dFallback();
      }
    }
    if (!this.gpuBackend && this.fallbackCtx) {
      this.drawCanvas2dBase(
        this.fallbackCtx,
        frame,
        transform,
        denseFactor,
        invCrustNorm,
        empColors,
        empRanges,
        fieldSettings,
      );
    }

    // Lightweight 2D overlay: #ID labels (<= 250 visible planets), selection/hover outlines,
    // fuel range circles, wormhole endpoints, combat rings, selected fleet trajectory, scale bar.
    this.drawOverlay(
      frame,
      transform,
      denseFactor,
      selection,
      hovered,
      selectedFleet,
      empRanges,
      fieldSettings.empireMask,
    );

    // Advance ephemeral FX TTLs once per frame
    for (let i = this.jumpFx.length - 1; i >= 0; i--) {
      this.jumpFx[i].ttl--;
      if (this.jumpFx[i].ttl <= 0) this.jumpFx.splice(i, 1);
    }
    for (let i = this.combatFx.length - 1; i >= 0; i--) {
      this.combatFx[i].ttl--;
      if (this.combatFx[i].ttl <= 0) this.combatFx.splice(i, 1);
    }
  }

  private drawCanvas2dBase(
    ctx: CanvasRenderingContext2D,
    frame: RenderFrame,
    transform: ViewportTransform,
    denseFactor: number,
    invCrustNorm: number,
    empColors: string[],
    empRanges: [number, number, number, number][],
    fieldSettings: ScannerFieldSettings,
  ): void {
    const { hud, planetsBuf, fleetsBuf, debrisBuf } = frame;
    this.lastCanvasDrawnInstances =
      this.bgStars.length +
      Math.floor(planetsBuf.length / PLANET_STRIDE) +
      Math.floor(fleetsBuf.length / FLEET_STRIDE) +
      Math.floor(debrisBuf.length / DEBRIS_STRIDE) +
      hud.wormholes.length;
    const W = this.cssW;
    const H = this.cssH;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (!this.fallbackToOverlay) {
      ctx.clearRect(0, 0, W, H);
    }

    // Deep-space gradient + multi-layer parallax starfield (Canvas2D fallback)
    const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.5, 20, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
    bgGrad.addColorStop(0, '#0a1326');
    bgGrad.addColorStop(0.55, '#060b17');
    bgGrad.addColorStop(1, '#03060d');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    const zoomDelta = Math.log2(Math.max(0.5, this.zoom));
    for (let i = 0; i < this.bgStars.length; i += 2) {
      const s = this.bgStars[i];
      const zScale = 1.0 + zoomDelta * s.depth * 0.22;
      const nx = (((s.x - 0.5) * zScale + 0.5 + (this.panX / Math.max(1, W)) * s.depth) % 1 + 1) % 1;
      const ny = (((s.y - 0.5) * zScale + 0.5 + (this.panY / Math.max(1, H)) * s.depth) % 1 + 1) % 1;
      const rgb = s.temp < 0.35 ? '175, 212, 255' : s.temp < 0.72 ? '235, 242, 255' : '255, 224, 180';
      ctx.fillStyle = `rgba(${rgb}, ${s.a.toFixed(2)})`;
      ctx.fillRect(nx * W, ny * H, s.r, s.r);
    }

    const { scale, offX, offY } = transform;
    const sx = (x: number) => offX + x * scale;
    const sy = (y: number) => offY + y * scale;
    const empRgbs = hud.empires.map((emp) => hexToRgbTuple(emp.color));
    const glowSprites = empRgbs.map((rgb) => this.getGlowSprite(rgb));
    const planetCount = Math.floor(planetsBuf.length / PLANET_STRIDE);

    // Empire scanner fields (respecting empireMask and contour settings)
    const showContours = fieldSettings.contourMode !== 'hidden' && fieldSettings.contourOpacity > 0.001;
    if (fieldSettings.empireMask !== 0) {
      for (let i = 0; i < planetCount; i++) {
        const off = i * PLANET_STRIDE;
        const owner = Math.round(planetsBuf[off + 2]);
        if (owner === 0) continue;
        const empIdx = owner - 1;
        if ((fieldSettings.empireMask & (1 << empIdx)) === 0) continue;
        const rangeLy = empRanges[empIdx]?.[0] ?? 0;
        const rad = rangeLy * scale;
        if (rad < 1.5) continue;
        const px = sx(planetsBuf[off]);
        const py = sy(planetsBuf[off + 1]);
        if (px + rad < 0 || px - rad > W || py + rad < 0 || py - rad > H) continue;
        const sprite = glowSprites[empIdx];
        if (sprite) {
          ctx.drawImage(sprite, px - rad, py - rad, rad * 2, rad * 2);
        }
        if (showContours) {
          ctx.beginPath();
          ctx.arc(px, py, rad, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${empRgbs[empIdx] ?? '56,189,248'}, ${fieldSettings.contourOpacity * 0.75})`;
          ctx.lineWidth = 1.0;
          ctx.stroke();
        }
      }
    }

    // Wormhole links
    for (let i = 0; i < hud.wormholes.length; i++) {
      const wh = hud.wormholes[i];
      ctx.beginPath();
      ctx.moveTo(sx(wh.x1), sy(wh.y1));
      ctx.lineTo(sx(wh.x2), sy(wh.y2));
      ctx.strokeStyle = 'rgba(217, 70, 239, 0.25)';
      ctx.lineWidth = 1.0;
      ctx.setLineDash([5, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Debris fields (4-point ✦ sparkle with mass-scaled glow halo)
    const debrisCount = Math.floor(debrisBuf.length / DEBRIS_STRIDE);
    if (debrisCount > 0) {
      for (let i = 0; i < debrisCount; i++) {
        const off = i * DEBRIS_STRIDE;
        const dx = sx(debrisBuf[off]);
        const dy = sy(debrisBuf[off + 1]);
        const totalKt = Math.max(1, debrisBuf[off + 2] ?? 10);
        const tier = Math.max(0, Math.min(1, (Math.log2(totalKt) - 4.5) / 9.0));
        const r = 6.2 + tier * 2.0;
        const inner = 1.7 + tier * 0.5;
        const haloR = 7.0 + tier * 11.0;
        const haloA = 0.18 + tier * 0.36;
        const g = ctx.createRadialGradient(dx, dy, 1, dx, dy, haloR);
        g.addColorStop(0, `rgba(216, 180, 254, ${haloA.toFixed(2)})`);
        g.addColorStop(1, 'rgba(192, 132, 252, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(dx, dy, haloR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = tier > 0.6 ? '#d8b4fe' : '#c084fc';
        ctx.beginPath();
        ctx.moveTo(dx, dy - r);
        ctx.lineTo(dx + inner, dy - inner);
        ctx.lineTo(dx + r, dy);
        ctx.lineTo(dx + inner, dy + inner);
        ctx.lineTo(dx, dy + r);
        ctx.lineTo(dx - inner, dy + inner);
        ctx.lineTo(dx - r, dy);
        ctx.lineTo(dx - inner, dy - inner);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(dx, dy, 1.3 + tier * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Planets
    const fastDotMode = planetCount >= 5000 && this.zoom < 4.0;
    for (let i = 0; i < planetCount; i++) {
      const off = i * PLANET_STRIDE;
      const px = sx(planetsBuf[off]);
      const py = sy(planetsBuf[off + 1]);
      if (px < -30 || px > W + 30 || py < -30 || py > H + 30) continue;

      const rawOwner = Math.round(planetsBuf[off + 2]);
      const ownerVisible =
        rawOwner > 0 && (fieldSettings.empireMask & (1 << (rawOwner - 1))) !== 0;
      const owner = ownerVisible ? rawOwner : 0;
      const factories = planetsBuf[off + 3];
      const hab = planetsBuf[off + 4];
      const pFlags = Math.round(planetsBuf[off + 5]);
      const hasGate = (pFlags & 1) !== 0;
      const hasGarrison = (pFlags & 4) !== 0;
      const crustSum = planetsBuf[off + 6];

      if (fastDotMode && owner === 0) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.fillRect(px - 0.75, py - 0.75, 1.5, 1.5);
        continue;
      }

      const r = this.planetRadius(owner, factories, hab, denseFactor);
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      if (owner > 0) {
        ctx.fillStyle = empColors[owner - 1] ?? '#94a3b8';
      } else {
        const alpha = Math.min(1, 0.3 + crustSum * invCrustNorm * 0.7);
        ctx.fillStyle = `rgba(148, 163, 184, ${alpha})`;
      }
      ctx.fill();

      if (owner > 0 && hasGate) {
        ctx.beginPath();
        ctx.arc(px, py, r + 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.lineWidth = 1.0;
      }

      if (owner > 0 && hasGarrison) {
        const pipOff = (r + 2.4) * 0.7071;
        ctx.beginPath();
        ctx.arc(px + pipOff, py - pipOff, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = '#0c1628';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px + pipOff, py - pipOff, 1.3, 0, Math.PI * 2);
        ctx.fillStyle = '#f8fafc';
        ctx.fill();
      }
    }

    // Jump FX
    for (let i = 0; i < this.jumpFx.length; i++) {
      const jx = this.jumpFx[i];
      ctx.beginPath();
      ctx.moveTo(sx(jx.x1), sy(jx.y1));
      ctx.lineTo(sx(jx.x2), sy(jx.y2));
      ctx.strokeStyle = jx.col;
      ctx.lineWidth = 2.0;
      ctx.stroke();
      ctx.lineWidth = 1.0;
    }

    // Fleets
    const fleetCount = Math.floor(fleetsBuf.length / FLEET_STRIDE);
    for (let i = 0; i < fleetCount; i++) {
      const off = i * FLEET_STRIDE;
      const fx = sx(fleetsBuf[off]);
      const fy = sy(fleetsBuf[off + 1]);
      if (fx < -20 || fx > W + 20 || fy < -20 || fy > H + 20) continue;

      const tx = sx(fleetsBuf[off + 2]);
      const ty = sy(fleetsBuf[off + 3]);
      const emp = fleetsBuf[off + 4];
      const fType = fleetsBuf[off + 5];
      const hunting = (fleetsBuf[off + 6] & 1) !== 0;
      const orbiting = (fleetsBuf[off + 6] & 4) !== 0;

      if (!orbiting) {
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(tx, ty);
        ctx.strokeStyle = hunting
          ? 'rgba(248, 113, 113, 0.45)'
          : fType === 4
            ? 'rgba(192,132,252,0.16)'
            : 'rgba(255,255,255,0.09)';
        ctx.stroke();
      }

      ctx.fillStyle = empColors[emp - 1] ?? '#e2e8f0';
      if (fType === 2) {
        ctx.beginPath();
        ctx.moveTo(fx, fy - 5.5);
        ctx.lineTo(fx + 5.5, fy);
        ctx.lineTo(fx, fy + 5.5);
        ctx.lineTo(fx - 5.5, fy);
        ctx.closePath();
        ctx.fill();
      } else if (fType === 3) {
        ctx.beginPath();
        ctx.arc(fx, fy, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#f87171';
        ctx.stroke();
      } else if (fType === 1) {
        ctx.beginPath();
        ctx.moveTo(fx, fy - 5);
        ctx.lineTo(fx - 4.2, fy + 3.5);
        ctx.lineTo(fx + 4.2, fy + 3.5);
        ctx.closePath();
        ctx.fill();
      } else if (fType === 4) {
        ctx.fillRect(fx - 2.8, fy - 2.8, 5.6, 5.6);
      } else {
        ctx.beginPath();
        ctx.arc(fx, fy, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Combat FX lasers
    for (let i = 0; i < this.combatFx.length; i++) {
      const fx = this.combatFx[i];
      ctx.beginPath();
      ctx.moveTo(sx(fx.x1), sy(fx.y1));
      ctx.lineTo(sx(fx.x2), sy(fx.y2));
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.0;
      ctx.stroke();
      ctx.lineWidth = 1.0;
    }
  }

  private drawOverlay(
    frame: RenderFrame,
    transform: ViewportTransform,
    denseFactor: number,
    selection: MapSelection,
    hovered: HitTarget,
    selectedFleet: FleetView | null,
    empRanges: [number, number, number, number][],
    empireMask: number,
  ): void {
    const ctx = this.overlayCtx;
    const W = this.cssW;
    const H = this.cssH;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (!this.fallbackToOverlay) {
      ctx.clearRect(0, 0, W, H);
    }

    const { hud, planetsBuf, debrisBuf } = frame;
    const { scale, offX, offY } = transform;
    const sx = (x: number) => offX + x * scale;
    const sy = (y: number) => offY + y * scale;

    const selectedPlanet = selection?.kind === 'planet' ? selection.index : -1;
    const hoveredPlanet = hovered?.kind === 'planet' ? hovered.index : -1;
    const selectedWormhole = selection?.kind === 'wormhole' ? selection.index : -1;
    const hoveredWormhole = hovered?.kind === 'wormhole' ? hovered.index : -1;
    const selectedDebris = selection?.kind === 'debris' ? selection.index : -1;
    const hoveredDebris = hovered?.kind === 'debris' ? hovered.index : -1;
    this.hasSelectionPulse = selection !== null;

    // Slow, calm ~1.6s radar pulse for the currently selected object so it's effortless to spot
    const nowSec = performance.now() * 0.001;
    const pulseWave = (nowSec * 0.62) % 1.0; // 0..1 expanding ping
    const blinkAlpha = 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(nowSec * 3.8));
    const drawSelectionBeacon = (cx: number, cy: number, baseR: number, rgb = '255,255,255'): void => {
      // 1. Gently blinking primary ring
      ctx.beginPath();
      ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${rgb}, ${blinkAlpha.toFixed(3)})`;
      ctx.lineWidth = 2.0;
      ctx.stroke();

      // 2. Slow expanding outer radar ping
      const pingR = baseR + 2 + pulseWave * 16;
      const pingA = (1.0 - pulseWave) * 0.72;
      ctx.beginPath();
      ctx.arc(cx, cy, pingR, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${rgb}, ${pingA.toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // 3. Subtle 4-way tactical crosshair ticks
      const t0 = baseR + 4;
      const t1 = baseR + 9;
      ctx.beginPath();
      ctx.moveTo(cx - t1, cy);
      ctx.lineTo(cx - t0, cy);
      ctx.moveTo(cx + t0, cy);
      ctx.lineTo(cx + t1, cy);
      ctx.moveTo(cx, cy - t1);
      ctx.lineTo(cx, cy - t0);
      ctx.moveTo(cx, cy + t0);
      ctx.lineTo(cx, cy + t1);
      ctx.strokeStyle = `rgba(${rgb}, ${(blinkAlpha * 0.85).toFixed(3)})`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.lineWidth = 1.0;
    };

    // Fog-of-War helper for overlay FX (wormholes & combat shockwaves) when Civ Mode / Empire Lens is active
    const lensActive = (empireMask & 0x8000) === 0;
    const planetCountTotal = Math.floor(planetsBuf.length / PLANET_STRIDE);
    const isWorldPointScanned = (wx: number, wy: number): boolean => {
      if (!lensActive) return true;
      for (let i = 0; i < planetCountTotal; i++) {
        const off = i * PLANET_STRIDE;
        const owner = Math.round(planetsBuf[off + 2]);
        if (owner <= 0) continue;
        if ((empireMask & (1 << (owner - 1))) === 0) continue;
        const range = empRanges[owner]?.[0] ?? 0;
        if (range <= 0) continue;
        const dx = wx - planetsBuf[off];
        const dy = wy - planetsBuf[off + 1];
        if (dx * dx + dy * dy <= range * range) return true;
      }
      return false;
    };

    // 1. Wormhole portal rings & selection/hover highlight (<= 5 pairs, negligible cost)
    for (let i = 0; i < hud.wormholes.length; i++) {
      const wh = hud.wormholes[i];
      const v1 = isWorldPointScanned(wh.x1, wh.y1);
      const v2 = isWorldPointScanned(wh.x2, wh.y2);
      if (!v1 && !v2) continue;
      const isSel = i === selectedWormhole;
      const isHov = i === hoveredWormhole;
      const x1 = sx(wh.x1);
      const y1 = sy(wh.y1);
      const x2 = sx(wh.x2);
      const y2 = sy(wh.y2);

      if ((isSel || isHov) && v1 && v2) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = isSel ? 'rgba(240, 171, 252, 0.85)' : 'rgba(240, 171, 252, 0.5)';
        ctx.lineWidth = isSel ? 2.2 : 1.2;
        ctx.setLineDash([5, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      const endpoints: [number, number, boolean][] = [
        [x1, y1, v1],
        [x2, y2, v2],
      ];
      for (const [wx, wy, vis] of endpoints) {
        if (!vis) continue;
        if (isSel) {
          drawSelectionBeacon(wx, wy, 12, '240,171,252');
        } else {
          ctx.beginPath();
          ctx.arc(wx, wy, 9, 0, Math.PI * 2);
          ctx.strokeStyle = '#d946ef';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(wx, wy, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#f0abfc';
        ctx.fill();
      }
      ctx.lineWidth = 1.0;
    }

    // 2. Combat explosion shockwave rings (<= 35 active, FoW-filtered in Civ Mode)
    for (let i = 0; i < this.combatFx.length; i++) {
      const fx = this.combatFx[i];
      if (!isWorldPointScanned(fx.mx, fx.my)) continue;
      ctx.beginPath();
      ctx.arc(sx(fx.mx), sy(fx.my), Math.max(0.5, (11 - fx.ttl) * 2.1), 0, Math.PI * 2);
      ctx.strokeStyle = fx.col;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.lineWidth = 1.0;

    // 3. Planet #ID labels ONLY when visible planets in viewport <= 250 (early-abort at 251!)
    const planetCount = Math.floor(planetsBuf.length / PLANET_STRIDE);
    let visibleCount = 0;
    let tooMany = false;
    if (this.zoom >= 2.2) {
      for (let i = 0; i < planetCount; i++) {
        const off = i * PLANET_STRIDE;
        const px = offX + planetsBuf[off] * scale;
        if (px < 0 || px > W) continue;
        const py = offY + planetsBuf[off + 1] * scale;
        if (py < 0 || py > H) continue;
        if (visibleCount >= MAX_VISIBLE_PLANET_LABELS) {
          tooMany = true;
          break;
        }
        this.visiblePlanetIndices[visibleCount++] = i;
      }

      if (!tooMany && visibleCount > 0) {
        const labelAlpha = Math.min(1, (this.zoom - 2.2) / 1.0) * 0.72;
        ctx.font = '10px monospace';
        ctx.fillStyle = `rgba(203, 213, 225, ${labelAlpha.toFixed(3)})`;
        for (let k = 0; k < visibleCount; k++) {
          const i = this.visiblePlanetIndices[k];
          const off = i * PLANET_STRIDE;
          const px = offX + planetsBuf[off] * scale;
          const py = offY + planetsBuf[off + 1] * scale;
          const r = this.planetRadius(
            planetsBuf[off + 2],
            planetsBuf[off + 3],
            planetsBuf[off + 4],
            denseFactor,
          );
          ctx.fillText(`#${i + 1}`, px + r + 4, py + 3);
        }
      }
    }

    // 4. Selected & hovered planet rings + fuel range projection
    const drawPlanetHighlight = (idx: number, isSelected: boolean): void => {
      if (idx < 0 || idx >= planetCount) return;
      const off = idx * PLANET_STRIDE;
      const px = sx(planetsBuf[off]);
      const py = sy(planetsBuf[off + 1]);
      const owner = planetsBuf[off + 2];
      const r = this.planetRadius(owner, planetsBuf[off + 3], planetsBuf[off + 4], denseFactor);

      if (isSelected) {
        drawSelectionBeacon(px, py, r + 7, '255,255,255');
      } else {
        ctx.beginPath();
        ctx.arc(px, py, r + 7, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.lineWidth = 1.0;
      }

      if (owner > 0) {
        const emp = hud.empires[owner - 1];
        if (emp) {
          const rgb = hexToRgbTuple(emp.color);
          const colRad = emp.loadout.rangeCol * scale;
          ctx.beginPath();
          ctx.arc(px, py, colRad, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${rgb}, ${isSelected ? 0.55 : 0.28})`;
          ctx.setLineDash([6, 4]);
          ctx.lineWidth = 1.2;
          ctx.stroke();

          const capRad = emp.loadout.rangeBattleship * scale;
          if (Math.abs(capRad - colRad) > 12) {
            ctx.beginPath();
            ctx.arc(px, py, capRad, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${rgb}, ${isSelected ? 0.3 : 0.14})`;
            ctx.setLineDash([3, 5]);
            ctx.lineWidth = 1.0;
            ctx.stroke();
          }
          ctx.setLineDash([]);
        }
      }
    };

    if (hoveredPlanet >= 0 && hoveredPlanet !== selectedPlanet) {
      drawPlanetHighlight(hoveredPlanet, false);
    }
    if (selectedPlanet >= 0) {
      drawPlanetHighlight(selectedPlanet, true);
    }

    // 5. Selected / hovered debris highlight
    const debrisCount = Math.floor(debrisBuf.length / DEBRIS_STRIDE);
    const drawDebrisHighlight = (idx: number, isSelected: boolean): void => {
      if (idx < 0 || idx >= debrisCount) return;
      const off = idx * DEBRIS_STRIDE;
      const dx = sx(debrisBuf[off]);
      const dy = sy(debrisBuf[off + 1]);
      if (isSelected) {
        drawSelectionBeacon(dx, dy, 10, '233,213,255');
      } else {
        ctx.beginPath();
        ctx.arc(dx, dy, 7, 0, Math.PI * 2);
        ctx.strokeStyle = '#e9d5ff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.lineWidth = 1.0;
      }
    };
    if (hoveredDebris >= 0 && hoveredDebris !== selectedDebris) {
      drawDebrisHighlight(hoveredDebris, false);
    }
    if (selectedDebris >= 0) {
      drawDebrisHighlight(selectedDebris, true);
    }

    // 6. Selected fleet live highlight & trajectory
    if (selectedFleet) {
      const fx = sx(selectedFleet.x);
      const fy = sy(selectedFleet.y);
      const tOff = selectedFleet.target * PLANET_STRIDE;
      const isSalvageOut = selectedFleet.salvageMode === 1;
      const hasSteer =
        (isSalvageOut || selectedFleet.hunting || selectedFleet.whRoute >= 0) &&
        Number.isFinite(selectedFleet.steerX);
      if (!selectedFleet.orbiting && (hasSteer || tOff + 1 < planetsBuf.length)) {
        const tx = sx(hasSteer ? selectedFleet.steerX : planetsBuf[tOff]);
        const ty = sy(hasSteer ? selectedFleet.steerY : planetsBuf[tOff + 1]);
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(tx, ty);
        ctx.strokeStyle = isSalvageOut
          ? '#c084fc'
          : selectedFleet.hunting
            ? '#f87171'
            : selectedFleet.whRoute >= 0
              ? '#e879f9'
              : '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      drawSelectionBeacon(fx, fy, 10, '255,255,255');
    }

    // 6b. Dynamic battle shockwaves, plasma flashes & spark bursts (WebGPU + 2D overlay)
    if (this.combatFx.length > 0) {
      ctx.save();
      for (let i = 0; i < this.combatFx.length; i++) {
        const fx = this.combatFx[i];
        const x1 = sx(fx.x1);
        const y1 = sy(fx.y1);
        const x2 = sx(fx.x2);
        const y2 = sy(fx.y2);
        if (
          Math.max(x1, x2) < -30 ||
          Math.min(x1, x2) > W + 30 ||
          Math.max(y1, y2) < -30 ||
          Math.min(y1, y2) > H + 30
        ) {
          continue;
        }
        const progress = Math.max(0, Math.min(1, 1 - fx.ttl / Math.max(1, fx.maxTtl)));
        const fade = Math.pow(1 - progress, 1.35);

        // Glowing plasma beam during initial exchange
        if (progress < 0.58) {
          const beamAlpha = (1 - progress / 0.58) * 0.92;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.strokeStyle = `rgba(255, 168, 76, ${(beamAlpha * 0.45).toFixed(3)})`;
          ctx.lineWidth = 3.4;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.strokeStyle = `rgba(255, 250, 235, ${beamAlpha.toFixed(3)})`;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        // Expanding fiery shockwave ring at impact point
        const shockR = 3.5 + progress * 20.0;
        ctx.beginPath();
        ctx.arc(x2, y2, shockR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 152, 62, ${(fade * 0.85).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, 2.0 * (1 - progress * 0.6));
        ctx.stroke();

        // Secondary inner electric-white shock ring
        const innerR = 2.0 + progress * 11.5;
        ctx.beginPath();
        ctx.arc(x2, y2, innerR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(196, 238, 255, ${(fade * 0.7).toFixed(3)})`;
        ctx.lineWidth = 1.0;
        ctx.stroke();

        // Incandescent impact flash & radial sparks
        if (progress < 0.48) {
          const flashFade = 1 - progress / 0.48;
          const flashR = 9.0 * (0.45 + 0.55 * flashFade);
          const grad = ctx.createRadialGradient(x2, y2, 0, x2, y2, flashR);
          grad.addColorStop(0, `rgba(255, 252, 238, ${(flashFade * 0.95).toFixed(3)})`);
          grad.addColorStop(0.45, `rgba(255, 168, 68, ${(flashFade * 0.55).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(255, 90, 20, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x2, y2, flashR, 0, Math.PI * 2);
          ctx.fill();

          const sparkIn = 2.5 + progress * 8.0;
          const sparkOut = sparkIn + 5.0 * flashFade;
          ctx.strokeStyle = `rgba(255, 232, 175, ${(flashFade * 0.88).toFixed(3)})`;
          ctx.lineWidth = 1.1;
          for (let s = 0; s < 4; s++) {
            const ang = (s * Math.PI) / 2 + 0.42 + (i % 5) * 0.25;
            const ca = Math.cos(ang);
            const sa = Math.sin(ang);
            ctx.beginPath();
            ctx.moveTo(x2 + ca * sparkIn, y2 + sa * sparkIn);
            ctx.lineTo(x2 + ca * sparkOut, y2 + sa * sparkOut);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    // 7. Cartographic scale bar
    this.drawScaleBar(ctx, scale);
  }

  private drawScaleBar(ctx: CanvasRenderingContext2D, scale: number): void {
    const candidates = [
      0.5, 1, 2, 5, 10, 20, 25, 50, 100, 150, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000,
    ];
    let ly = candidates[0];
    let bestErr = Infinity;
    for (const c of candidates) {
      const px = c * scale;
      const err = Math.abs(px - 120);
      if (err < bestErr) {
        bestErr = err;
        ly = c;
      }
    }
    const barW = Math.max(48, Math.min(200, Math.round(ly * scale)));
    const theme = document.documentElement.dataset.theme || 'tactical';
    const x = this.cssW <= 768 ? 10 : 16;
    const y = Math.round(this.getHudTopHeight() + 10);
    const boxW = Math.max(barW + 24, 130);
    const boxH = 34;

    const drawRoundedRect = (rx: number, ry: number, rw: number, rh: number, rad: number): void => {
      ctx.beginPath();
      ctx.moveTo(rx + rad, ry);
      ctx.lineTo(rx + rw - rad, ry);
      ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + rad);
      ctx.lineTo(rx + rw, ry + rh - rad);
      ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - rad, ry + rh);
      ctx.lineTo(rx + rad, ry + rh);
      ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - rad);
      ctx.lineTo(rx, ry + rad);
      ctx.quadraticCurveTo(rx, ry, rx + rad, ry);
      ctx.closePath();
    };

    if (theme === 'atlas') {
      ctx.fillStyle = 'rgba(9, 11, 23, 0.80)';
      ctx.strokeStyle = 'rgba(226, 185, 111, 0.34)';
      ctx.lineWidth = 1;
      drawRoundedRect(x, y, boxW, boxH, 6);
      ctx.fill();
      ctx.stroke();
    } else if (theme === 'glass') {
      ctx.fillStyle = 'rgba(9, 14, 28, 0.56)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      drawRoundedRect(x, y, boxW, boxH, 10);
      ctx.fill();
      ctx.stroke();
    } else {
      // Tactical CIC: subtle 45° chamfered corners
      const c = 7;
      ctx.fillStyle = 'rgba(7, 11, 20, 0.82)';
      ctx.strokeStyle = 'rgba(92, 200, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + boxW - c, y);
      ctx.lineTo(x + boxW, y + c);
      ctx.lineTo(x + boxW, y + boxH);
      ctx.lineTo(x + c, y + boxH);
      ctx.lineTo(x, y + boxH - c);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    const bx = x + 12;
    const by = y + 22;
    ctx.strokeStyle = theme === 'atlas' ? '#e2b96f' : theme === 'glass' ? 'rgba(226, 232, 240, 0.78)' : '#5cc8ff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(bx, by - 5);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + barW, by);
    ctx.lineTo(bx + barW, by - 5);
    ctx.moveTo(bx + barW * 0.5, by - 3);
    ctx.lineTo(bx + barW * 0.5, by);
    ctx.stroke();

    ctx.font = '600 10px monospace';
    ctx.fillStyle = theme === 'atlas' ? '#f5efe3' : '#e2e8f0';
    ctx.textAlign = 'left';
    ctx.fillText('0', bx - 2, y + 12);
    ctx.textAlign = 'right';
    ctx.fillText(`${ly} ly`, bx + barW + 2, y + 12);

    ctx.fillStyle = theme === 'atlas' ? '#b8a88a' : '#7c8ea8';
    ctx.fillText(`${this.zoom.toFixed(1)}x`, x + boxW - 8, y + 31);
    ctx.textAlign = 'left';
    ctx.lineWidth = 1.0;
  }
}

export function drawPowerChart(
  canvas: HTMLCanvasElement,
  powerHistory: number[][],
  colors: string[],
): number {
  const ctx = canvas.getContext('2d');
  if (!ctx) return 50;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (powerHistory.length < 2) return 50;

  let maxVal = 50;
  for (const pt of powerHistory) {
    for (const val of pt) {
      if (val > maxVal) maxVal = val;
    }
  }

  for (let emp = 0; emp < colors.length; emp++) {
    ctx.beginPath();
    ctx.strokeStyle = colors[emp];
    ctx.lineWidth = 2;
    powerHistory.forEach((pt, idx) => {
      const val = pt[emp] ?? 0;
      const x = (idx / (powerHistory.length - 1)) * (canvas.width - 16) + 8;
      const y = canvas.height - 8 - (val / maxVal) * (canvas.height - 16);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  return maxVal;
}
